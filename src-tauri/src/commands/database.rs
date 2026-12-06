use crate::db::run_migrations;
use crate::AppState;
use tauri::{AppHandle, Manager, State};

/// Opens a native save dialog and copies the live SQLite DB to the chosen location.
#[tauri::command]
pub async fn export_database(app: AppHandle) -> Result<String, String> {
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("golf_pos.db");

    if !db_path.exists() {
        return Err("Database file not found.".to_string());
    }

    let save_path = rfd::FileDialog::new()
        .set_title("Export Database")
        .set_file_name("golf_pos_backup.db")
        .add_filter("SQLite Database", &["db"])
        .save_file();

    let save_path = match save_path {
        Some(p) => p,
        None => return Ok("cancelled".to_string()),
    };

    std::fs::copy(&db_path, &save_path)
        .map_err(|e| format!("Failed to copy database: {e}"))?;

    Ok(save_path.to_string_lossy().to_string())
}

#[derive(serde::Serialize)]
pub struct MergeResult {
    pub products_added: u64,
    pub products_updated: u64,
    pub costs_merged: u64,
    pub customers_added: u64,
    pub customers_updated: u64,
    pub backup_path: String,
}

/// Opens a native file picker, selects a backup .db file, and merges its
/// data into the live database using delta logic (newer wins, higher points wins).
/// Transactions and loyalty event history are intentionally not merged.
#[tauri::command]
pub async fn import_database_backup(
    state: State<'_, AppState>,
) -> Result<MergeResult, String> {
    let backup_path = rfd::FileDialog::new()
        .set_title("Select Database Backup")
        .add_filter("SQLite Database", &["db"])
        .pick_file();

    let backup_path = match backup_path {
        Some(p) => p,
        None => {
            return Err("cancelled".to_string());
        }
    };

    let backup_str = backup_path.to_string_lossy().replace('\\', "/");

    // Acquire a dedicated connection — ATTACH only persists on the same connection
    let mut conn = state.db.acquire().await.map_err(|e| e.to_string())?;

    sqlx::query(&format!("ATTACH DATABASE '{}' AS backup", backup_str))
        .execute(&mut *conn)
        .await
        .map_err(|e| format!("Failed to attach backup: {e}"))?;

    // ── Products: insert new, update if backup is newer ───────────────────
    let products_added = sqlx::query(
        "INSERT OR IGNORE INTO products
            (sku, upc, name, description, brand, category, product_type, gender, size, color, material, style, channel, catalogs, inventory, sale_price, last_modified)
         SELECT sku, upc, name, description, brand, category, product_type, gender, size, color, material, style, channel, catalogs, inventory, sale_price, last_modified
         FROM backup.products
         WHERE upc IS NOT NULL
           AND upc NOT IN (SELECT upc FROM products WHERE upc IS NOT NULL)
         UNION ALL
         SELECT sku, upc, name, description, brand, category, product_type, gender, size, color, material, style, channel, catalogs, inventory, sale_price, last_modified
         FROM backup.products
         WHERE upc IS NULL
           AND name NOT IN (SELECT name FROM products)"
    )
    .execute(&mut *conn)
    .await
    .map_err(|e| format!("Product insert failed: {e}"))?
    .rows_affected();

    let products_updated = sqlx::query(
        "UPDATE products
         SET sku           = b.sku,
             name          = b.name,
             description   = b.description,
             brand         = b.brand,
             category      = b.category,
             product_type  = b.product_type,
             gender        = b.gender,
             size          = b.size,
             color         = b.color,
             material      = b.material,
             style         = b.style,
             channel       = b.channel,
             catalogs      = b.catalogs,
             inventory     = b.inventory,
             sale_price    = b.sale_price,
             last_modified = b.last_modified
         FROM backup.products AS b
         WHERE products.upc IS NOT NULL
           AND products.upc = b.upc
           AND b.last_modified > products.last_modified"
    )
    .execute(&mut *conn)
    .await
    .map_err(|e| format!("Product update failed: {e}"))?
    .rows_affected();

    // ── Product costs: merge by matching product UPC ──────────────────────
    let costs_merged = sqlx::query(
        "INSERT OR REPLACE INTO product_costs (product_id, cost_per_unit, last_modified)
         SELECT p.id, bc.cost_per_unit, bc.last_modified
         FROM backup.product_costs bc
         JOIN backup.products bp ON bc.product_id = bp.id
         JOIN products p ON p.upc = bp.upc
         WHERE bc.last_modified > COALESCE(
             (SELECT last_modified FROM product_costs WHERE product_id = p.id),
             '1970-01-01'
         )"
    )
    .execute(&mut *conn)
    .await
    .map_err(|e| format!("Cost merge failed: {e}"))?
    .rows_affected();

    // ── Customers: insert new by nickname, update if backup is newer ──────
    let customers_added = sqlx::query(
        "INSERT OR IGNORE INTO customers
            (nickname, full_name, phone, email, local_points, created_at, last_modified)
         SELECT nickname, full_name, phone, email, local_points, created_at, last_modified
         FROM backup.customers
         WHERE nickname NOT IN (SELECT nickname FROM customers)"
    )
    .execute(&mut *conn)
    .await
    .map_err(|e| format!("Customer insert failed: {e}"))?
    .rows_affected();

    let customers_updated = sqlx::query(
        "UPDATE customers
         SET full_name     = b.full_name,
             phone         = b.phone,
             email         = b.email,
             local_points  = MAX(customers.local_points, b.local_points),
             last_modified = b.last_modified
         FROM backup.customers AS b
         WHERE customers.nickname = b.nickname
           AND b.last_modified > customers.last_modified"
    )
    .execute(&mut *conn)
    .await
    .map_err(|e| format!("Customer update failed: {e}"))?
    .rows_affected();

    sqlx::query("DETACH DATABASE backup")
        .execute(&mut *conn)
        .await
        .map_err(|e| format!("Failed to detach backup: {e}"))?;

    Ok(MergeResult {
        products_added,
        products_updated,
        costs_merged,
        customers_added,
        customers_updated,
        backup_path: backup_path.to_string_lossy().to_string(),
    })
}

/// Drops all application tables and rebuilds the schema from scratch.
/// Intended for development/testing only. All data is permanently lost.
#[tauri::command]
pub async fn wipe_database(state: State<'_, AppState>) -> Result<(), String> {
    let tables = [
        "transaction_items",
        "transactions",
        "loyalty_events",
        "product_costs",
        "product_activity_log",
        "customers",
        "products",
        "admin_config",
    ];

    for table in &tables {
        sqlx::query(&format!("DROP TABLE IF EXISTS {}", table))
            .execute(&state.db)
            .await
            .map_err(|e| format!("Failed to drop {}: {}", table, e))?;
    }

    run_migrations(&state.db)
        .await
        .map_err(|e| format!("Failed to rebuild schema: {}", e))?;

    Ok(())
}
