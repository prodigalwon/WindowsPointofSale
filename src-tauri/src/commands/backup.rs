use chrono::{Local, NaiveTime, TimeZone};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

const BACKUP_HOUR: u32 = 18; // 6 PM

// ── Public types ─────────────────────────────────────────────────────────────

#[derive(Clone, Serialize)]
pub struct DriveInfo {
    /// Stable id saved as the preferred drive. Windows: "E". macOS: volume name.
    pub letter: String,
    /// Directory the backup file is written into. Windows: "E:\\". macOS: "/Volumes/NAME".
    pub root: String,
    /// Human-readable location for the UI. Windows: "E:". macOS: "/Volumes/NAME".
    pub location: String,
    pub label: String,  // volume label, or "USB Drive" if blank
    pub free_gb: f64,   // free space rounded to 1 decimal
}

#[derive(Clone, Serialize)]
pub struct BackupResult {
    pub success: bool,
    pub path: Option<String>,
    pub message: String,
    /// "success" | "no-drive" | "drive-error" | "needs-selection"
    pub kind: String,
    /// Populated when kind == "needs-selection" or kind == "drive-error"
    pub drives: Vec<DriveInfo>,
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/// Query all removable drives with label and free space via PowerShell.
#[cfg(windows)]
fn find_drives() -> Vec<DriveInfo> {
    let output = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "Get-WmiObject -Query \
             'SELECT DeviceID,VolumeName,FreeSpace FROM Win32_LogicalDisk WHERE DriveType=2' \
             | ForEach-Object { \"$($_.DeviceID)|$($_.VolumeName)|$($_.FreeSpace)\" }",
        ])
        .output();

    match output {
        Ok(out) => {
            let text = String::from_utf8_lossy(&out.stdout);
            text.lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty())
                .filter_map(|line| {
                    let parts: Vec<&str> = line.splitn(3, '|').collect();
                    if parts.len() < 3 {
                        return None;
                    }
                    let device_id = parts[0].trim(); // "E:"
                    let vol_name = parts[1].trim();
                    let free_bytes: u64 = parts[2].trim().parse().unwrap_or(0);
                    let letter = device_id.trim_end_matches(':').to_string();
                    let root = format!("{}\\", device_id);
                    Some(DriveInfo {
                        letter,
                        root,
                        location: device_id.to_string(),
                        label: if vol_name.is_empty() {
                            "USB Drive".to_string()
                        } else {
                            vol_name.to_string()
                        },
                        free_gb: (free_bytes as f64 / 1_073_741_824.0 * 10.0).round() / 10.0,
                    })
                })
                .collect()
        }
        Err(_) => vec![],
    }
}

/// Run `diskutil info <target>` and return its text output.
#[cfg(target_os = "macos")]
fn diskutil_info(target: &str) -> Option<String> {
    let out = std::process::Command::new("diskutil")
        .args(["info", target])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Value of a `Key:   value` line in diskutil output.
#[cfg(target_os = "macos")]
fn diskutil_field<'a>(info: &'a str, key: &str) -> Option<&'a str> {
    info.lines().find_map(|l| {
        let (k, v) = l.trim().split_once(':')?;
        (k.trim() == key).then(|| v.trim())
    })
}

/// List external / removable volumes mounted under /Volumes.
#[cfg(target_os = "macos")]
fn find_drives() -> Vec<DriveInfo> {
    let Ok(entries) = std::fs::read_dir("/Volumes") else {
        return vec![];
    };
    entries
        .filter_map(|e| e.ok())
        .filter_map(|entry| {
            // The boot volume appears as a symlink to "/" — skip it.
            if entry.file_type().ok()?.is_symlink() {
                return None;
            }
            let root = entry.path().to_string_lossy().to_string();
            let info = diskutil_info(&root)?;

            if diskutil_field(&info, "Protocol") == Some("Disk Image") {
                return None; // a mounted .dmg, not a real drive
            }
            let external = diskutil_field(&info, "Device Location") == Some("External")
                || diskutil_field(&info, "Removable Media") == Some("Removable");
            if !external {
                return None;
            }

            // e.g. "Volume Free Space:  15.5 GB (15523456789 Bytes) (exactly ...)"
            let free_bytes: u64 = diskutil_field(&info, "Volume Free Space")
                .or_else(|| diskutil_field(&info, "Container Free Space"))
                .and_then(|v| v.split('(').nth(1))
                .and_then(|v| v.split_whitespace().next())
                .and_then(|n| n.parse().ok())
                .unwrap_or(0);

            let name = entry.file_name().to_string_lossy().to_string();
            Some(DriveInfo {
                letter: name.clone(),
                location: root.clone(),
                root,
                label: if name.is_empty() { "USB Drive".to_string() } else { name },
                free_gb: (free_bytes as f64 / 1_073_741_824.0 * 10.0).round() / 10.0,
            })
        })
        .collect()
}

/// Other platforms (e.g. Linux dev builds): no removable-drive support.
#[cfg(not(any(windows, target_os = "macos")))]
fn find_drives() -> Vec<DriveInfo> {
    vec![]
}

#[cfg(not(any(windows, target_os = "macos")))]
fn format_drive(_drive_root: &str) -> Result<String, String> {
    Err("Drive formatting is not supported on this platform".to_string())
}

/// Preferred-drive id for a drive root chosen in the UI.
fn drive_id_from_root(root: &str) -> String {
    #[cfg(windows)]
    {
        root.chars().next().unwrap_or('E').to_string()
    }
    #[cfg(not(windows))]
    {
        std::path::Path::new(root)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| root.to_string())
    }
}

/// Quick-format a removable drive to FAT32 labelled BACKUP.
/// Returns the root to write to afterwards (on macOS the mount path changes).
#[cfg(windows)]
fn format_drive(drive_root: &str) -> Result<String, String> {
    let letter = drive_root.chars().next().unwrap_or('E');
    let ps_cmd = format!(
        "Format-Volume -DriveLetter '{letter}' -FileSystem FAT32 \
         -NewFileSystemLabel 'BACKUP' -Force -Confirm:$false"
    );
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", &ps_cmd])
        .output()
        .map_err(|e| format!("Could not run format command: {e}"))?;
    if !out.status.success() {
        return Err(command_error(&out));
    }
    Ok(drive_root.to_string())
}

#[cfg(target_os = "macos")]
fn format_drive(drive_root: &str) -> Result<String, String> {
    // Safety: only ever erase a volume we ourselves identified as external.
    if !find_drives().iter().any(|d| d.root == drive_root) {
        return Err("that drive is not a connected removable drive".to_string());
    }
    let info = diskutil_info(drive_root).ok_or("drive is no longer available")?;
    let device = diskutil_field(&info, "Device Identifier")
        .ok_or("could not identify the drive")?
        .to_string();

    let out = std::process::Command::new("diskutil")
        .args(["eraseVolume", "FAT32", "BACKUP", &device])
        .output()
        .map_err(|e| format!("Could not run format command: {e}"))?;
    if !out.status.success() {
        return Err(command_error(&out));
    }

    // The volume remounts under its new name (normally /Volumes/BACKUP).
    diskutil_info(&device)
        .as_deref()
        .and_then(|i| diskutil_field(i, "Mount Point"))
        .filter(|m| !m.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "drive was formatted but did not remount".to_string())
}

#[cfg(any(windows, target_os = "macos"))]
fn command_error(out: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !stderr.trim().is_empty() {
        stderr.trim().to_string()
    } else {
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }
}

/// Copy the live DB file to `drive_root`.
fn copy_db_to_drive(app: &AppHandle, drive_root: &str) -> Result<String, String> {
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("golf_pos.db");

    if !db_path.exists() {
        return Err("Database file not found.".to_string());
    }

    let timestamp = Local::now().format("%Y%m%d_%H%M%S");
    let dest = PathBuf::from(drive_root).join(format!("golf_pos_backup_{}.db", timestamp));

    std::fs::copy(&db_path, &dest).map_err(|e| format!("Copy failed: {e}"))?;

    Ok(dest.to_string_lossy().to_string())
}

async fn get_preferred_drive(db: &sqlx::SqlitePool) -> Option<String> {
    sqlx::query_scalar::<_, Option<String>>(
        "SELECT preferred_backup_drive FROM admin_config WHERE id = 1",
    )
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
    .flatten()
}

async fn save_preferred_drive(db: &sqlx::SqlitePool, letter: &str) {
    let _ = sqlx::query(
        "UPDATE admin_config SET preferred_backup_drive = ? WHERE id = 1",
    )
    .bind(letter)
    .execute(db)
    .await;
}

// ── Drive selection logic ─────────────────────────────────────────────────────

enum AutoSelect {
    Use(DriveInfo),
    NeedsSelection(Vec<DriveInfo>),
    NoDrive,
}

/// Decide which drive to use given a list of connected drives and the saved preference.
///
/// Rules:
/// - 0 drives → NoDrive
/// - 1 drive (any preference) → Use it, caller should update the preference
/// - 2+ drives, one matches preference → Use it
/// - 2+ drives, none matches preference → NeedsSelection (ask user)
fn auto_select_drive(drives: Vec<DriveInfo>, preferred: Option<String>) -> AutoSelect {
    if drives.is_empty() {
        return AutoSelect::NoDrive;
    }
    if drives.len() == 1 {
        return AutoSelect::Use(drives.into_iter().next().unwrap());
    }
    // Multiple drives — try to match preference
    if let Some(pref) = preferred {
        if let Some(pos) = drives.iter().position(|d| d.letter == pref) {
            return AutoSelect::Use(drives.into_iter().nth(pos).unwrap());
        }
    }
    // Multiple drives, no preference match → need user to choose
    AutoSelect::NeedsSelection(drives)
}

/// Shared backup execution: picks drive, copies DB, updates preference.
async fn run_backup_auto(
    app: &AppHandle,
    db: &sqlx::SqlitePool,
) -> BackupResult {
    let drives = find_drives();
    let preferred = get_preferred_drive(db).await;

    match auto_select_drive(drives, preferred) {
        AutoSelect::NoDrive => BackupResult {
            success: false,
            path: None,
            message: "No removable drive found. Please insert a flash drive and try again."
                .to_string(),
            kind: "no-drive".to_string(),
            drives: vec![],
        },

        AutoSelect::NeedsSelection(drives) => BackupResult {
            success: false,
            path: None,
            message: "Multiple drives are connected. Please select which one to use.".to_string(),
            kind: "needs-selection".to_string(),
            drives,
        },

        AutoSelect::Use(drive) => {
            save_preferred_drive(db, &drive.letter).await;
            match copy_db_to_drive(app, &drive.root) {
                Ok(dest) => BackupResult {
                    success: true,
                    path: Some(dest.clone()),
                    message: format!("Backup saved to {}", dest),
                    kind: "success".to_string(),
                    drives: vec![],
                },
                Err(e) => BackupResult {
                    success: false,
                    path: None,
                    message: e,
                    kind: "drive-error".to_string(),
                    drives: vec![drive],
                },
            }
        }
    }
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Return all currently-connected removable drives with label and free space.
#[tauri::command]
pub async fn list_removable_drives() -> Vec<DriveInfo> {
    find_drives()
}

/// Auto-select the right drive (or ask user if ambiguous) and back up.
/// Called by the admin panel's "Backup to Flash Drive Now" button.
#[tauri::command]
pub async fn backup_to_flash_drive(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<BackupResult, String> {
    Ok(run_backup_auto(&app, &state.db).await)
}

/// Back up to an explicitly chosen drive and save it as the new preference.
/// Called after the user picks a drive from the selection UI.
#[tauri::command]
pub async fn backup_to_specific_drive(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    drive_root: String,
) -> Result<BackupResult, String> {
    save_preferred_drive(&state.db, &drive_id_from_root(&drive_root)).await;

    Ok(match copy_db_to_drive(&app, &drive_root) {
        Ok(dest) => BackupResult {
            success: true,
            path: Some(dest.clone()),
            message: format!("Backup saved to {}", dest),
            kind: "success".to_string(),
            drives: vec![],
        },
        Err(e) => BackupResult {
            success: false,
            path: None,
            message: e,
            kind: "drive-error".to_string(),
            drives: vec![],
        },
    })
}

/// Retry after the user inserts a drive (called from BackupAlert "Try Again").
/// Uses the same auto-select logic as backup_to_flash_drive.
#[tauri::command]
pub async fn retry_scheduled_backup(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<BackupResult, String> {
    Ok(run_backup_auto(&app, &state.db).await)
}

/// Quick-format the specified drive to FAT32, then retry the backup.
#[tauri::command]
pub async fn format_and_retry_backup(
    app: AppHandle,
    drive_root: String,
) -> Result<BackupResult, String> {
    let drive_root = match format_drive(&drive_root) {
        Ok(new_root) => new_root,
        Err(detail) => return Ok(BackupResult {
            success: false,
            path: None,
            message: format!(
                "Could not format the drive: {}. Try inserting a different flash drive.",
                detail
            ),
            kind: "drive-error".to_string(),
            drives: vec![],
        }),
    };

    Ok(match copy_db_to_drive(&app, &drive_root) {
        Ok(dest) => BackupResult {
            success: true,
            path: Some(dest.clone()),
            message: format!("Drive formatted and backup saved to {}", dest),
            kind: "success".to_string(),
            drives: vec![],
        },
        Err(e) => BackupResult {
            success: false,
            path: None,
            message: format!(
                "Drive was formatted but backup still failed: {}. Try inserting a different drive.",
                e
            ),
            kind: "drive-error".to_string(),
            drives: vec![],
        },
    })
}

// ── Scheduled backup ──────────────────────────────────────────────────────────

fn duration_until_next_6pm() -> std::time::Duration {
    let now = Local::now();
    let target_time = NaiveTime::from_hms_opt(BACKUP_HOUR, 0, 0).unwrap();

    let today_naive = now.date_naive().and_time(target_time);
    let today_target = Local.from_local_datetime(&today_naive).unwrap();

    let target = if now < today_target {
        today_target
    } else {
        let tomorrow = now.date_naive().succ_opt().unwrap().and_time(target_time);
        Local.from_local_datetime(&tomorrow).unwrap()
    };

    (target - now)
        .to_std()
        .unwrap_or(std::time::Duration::from_secs(60))
}

pub fn start_backup_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let wait = duration_until_next_6pm();
            tokio::time::sleep(wait).await;
            run_scheduled_backup(&app).await;
            // Re-sleep ~23 h so the next iteration recalculates the exact 6 PM
            tokio::time::sleep(std::time::Duration::from_secs(23 * 3600)).await;
        }
    });
}

async fn run_scheduled_backup(app: &AppHandle) {
    // Clone the pool so we're not holding a State borrow across awaits
    let db = app.state::<AppState>().db.clone();
    let drives = find_drives();
    let preferred = get_preferred_drive(&db).await;

    match auto_select_drive(drives, preferred) {
        AutoSelect::NoDrive => {
            let _ = app.emit("backup-no-drive", ());
        }

        AutoSelect::NeedsSelection(drives) => {
            // Scheduler can't show a blocking dialog — emit an event so the
            // frontend modal can ask the user to pick and then call
            // backup_to_specific_drive directly.
            let _ = app.emit("backup-select-drive", drives);
        }

        AutoSelect::Use(drive) => {
            save_preferred_drive(&db, &drive.letter).await;
            match copy_db_to_drive(app, &drive.root) {
                Ok(dest) => {
                    let _ = app.emit(
                        "backup-success",
                        BackupResult {
                            success: true,
                            path: Some(dest.clone()),
                            message: format!("Daily backup saved to {}", dest),
                            kind: "success".to_string(),
                            drives: vec![],
                        },
                    );
                }
                Err(e) => {
                    let _ = app.emit(
                        "backup-drive-error",
                        BackupResult {
                            success: false,
                            path: None,
                            message: e,
                            kind: "drive-error".to_string(),
                            drives: vec![drive],
                        },
                    );
                }
            }
        }
    }
}
