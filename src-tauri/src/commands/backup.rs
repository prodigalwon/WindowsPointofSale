use chrono::{Local, NaiveTime, TimeZone};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

const BACKUP_HOUR: u32 = 18; // 6 PM

// ── Public types ─────────────────────────────────────────────────────────────

#[derive(Clone, Serialize)]
pub struct DriveInfo {
    pub letter: String, // "E"
    pub root: String,   // "E:\\"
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

/// Copy the live DB file to `drive_root`.
fn copy_db_to_drive(app: &AppHandle, drive_root: &str) -> Result<String, String> {
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("jackie_pos.db");

    if !db_path.exists() {
        return Err("Database file not found.".to_string());
    }

    let timestamp = Local::now().format("%Y%m%d_%H%M%S");
    let dest = PathBuf::from(drive_root).join(format!("jackie_pos_backup_{}.db", timestamp));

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
    let letter = drive_root.chars().next().unwrap_or('E').to_string();
    save_preferred_drive(&state.db, &letter).await;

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
    let letter = drive_root.chars().next().unwrap_or('E');

    let ps_cmd = format!(
        "Format-Volume -DriveLetter '{letter}' -FileSystem FAT32 \
         -NewFileSystemLabel 'BACKUP' -Force -Confirm:$false"
    );

    let format_out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", &ps_cmd])
        .output()
        .map_err(|e| format!("Could not run format command: {e}"))?;

    if !format_out.status.success() {
        let stderr = String::from_utf8_lossy(&format_out.stderr);
        let stdout = String::from_utf8_lossy(&format_out.stdout);
        let detail = if !stderr.trim().is_empty() {
            stderr.trim().to_string()
        } else {
            stdout.trim().to_string()
        };
        return Ok(BackupResult {
            success: false,
            path: None,
            message: format!(
                "Could not format the drive: {}. Try inserting a different flash drive.",
                detail
            ),
            kind: "drive-error".to_string(),
            drives: vec![],
        });
    }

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
