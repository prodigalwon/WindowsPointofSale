use crate::AppState;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

/// Return the absolute path to the thumbnails directory.
#[tauri::command]
pub async fn get_thumbnails_dir(app: AppHandle) -> Result<String, String> {
    let dir = thumbnails_dir(&app)?;
    Ok(dir.to_string_lossy().to_string())
}

/// Pick an image file and save it as the thumbnail for the given product.
/// Copies the file into {app_data}/thumbnails/{product_id}.{ext} and stores
/// just the filename in the `thumbnail` column.
#[tauri::command]
pub async fn pick_product_thumbnail(
    product_id: i64,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("Select Thumbnail Image")
        .add_filter("Images", &["png", "jpg", "jpeg", "webp", "gif", "bmp"])
        .pick_file();

    let src = match picked {
        Some(p) => p,
        None => return Ok(None),
    };

    let filename = save_thumbnail(&app, product_id, &src)?;

    sqlx::query("UPDATE products SET thumbnail = ?, last_modified = datetime('now') WHERE id = ?")
        .bind(&filename)
        .bind(product_id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

    Ok(Some(filename))
}

/// Batch import thumbnails from a folder.
/// Scans the folder for image files. Each filename (without extension) is
/// matched against product UPCs. Returns the number of products updated.
#[tauri::command]
pub async fn import_thumbnails_from_folder(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let folder = rfd::FileDialog::new()
        .set_title("Select Folder with Product Images")
        .pick_folder();

    let folder = match folder {
        Some(f) => f,
        None => return Ok(0),
    };

    let image_exts = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
    let mut updated = 0;

    let entries = fs::read_dir(&folder).map_err(|e| e.to_string())?;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }

        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_default();

        if !image_exts.contains(&ext.as_str()) {
            continue;
        }

        // Filename without extension is the UPC
        let upc = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => continue,
        };

        // Look up product by UPC
        let product_id: Option<i64> =
            sqlx::query_scalar("SELECT id FROM products WHERE upc = ? AND active = 1")
                .bind(&upc)
                .fetch_optional(&state.db)
                .await
                .map_err(|e| e.to_string())?;

        let Some(pid) = product_id else { continue };

        let filename = save_thumbnail(&app, pid, &path)?;

        sqlx::query(
            "UPDATE products SET thumbnail = ?, last_modified = datetime('now') WHERE id = ?",
        )
        .bind(&filename)
        .bind(pid)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

        updated += 1;
    }

    Ok(updated)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn thumbnails_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("thumbnails");
    Ok(dir)
}

/// Copy an image file into the thumbnails directory as `{product_id}.{ext}`.
/// Returns the filename (e.g. "42.jpg").
fn save_thumbnail(app: &AppHandle, product_id: i64, src: &Path) -> Result<String, String> {
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();

    let filename = format!("{}.{}", product_id, ext);
    let dest = thumbnails_dir(app)?.join(&filename);

    fs::copy(src, &dest).map_err(|e| format!("Failed to copy thumbnail: {}", e))?;

    Ok(filename)
}
