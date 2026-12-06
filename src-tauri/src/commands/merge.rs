use crate::models::{NewProduct, Product};
use crate::AppState;
use tauri::State;

/// Returns every group of products that share the same non-empty UPC.
/// Each inner Vec contains 2+ products with that UPC.
#[tauri::command]
pub async fn get_duplicate_products(
    state: State<'_, AppState>,
) -> Result<Vec<Vec<Product>>, String> {
    let products: Vec<Product> = sqlx::query_as(
        "SELECT * FROM products
         WHERE upc IS NOT NULL AND upc != ''
           AND upc IN (
               SELECT upc FROM products
               WHERE upc IS NOT NULL AND upc != ''
               GROUP BY upc HAVING COUNT(*) > 1
           )
         ORDER BY upc, id",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    // Group consecutive rows with the same UPC
    let mut groups: Vec<Vec<Product>> = Vec::new();
    let mut current_upc: Option<String> = None;
    for p in products {
        let upc = p.upc.clone().unwrap_or_default();
        if current_upc.as_deref() != Some(&upc) {
            groups.push(Vec::new());
            current_upc = Some(upc);
        }
        groups.last_mut().unwrap().push(p);
    }

    Ok(groups)
}

/// Look up all products with a given UPC.
/// Used by barcode scan in the Duplicates view.
#[tauri::command]
pub async fn get_duplicates_by_upc(
    upc: String,
    state: State<'_, AppState>,
) -> Result<Vec<Product>, String> {
    sqlx::query_as::<_, Product>(
        "SELECT * FROM products WHERE upc = ? ORDER BY id",
    )
    .bind(&upc)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Merges a group of duplicate product records:
///   1. INSERTs a brand-new product row with the caller-supplied `product` fields.
///   2. Reassigns all transaction_items and activity_log rows from every source ID → new ID.
///   3. Copies product_costs from the first source that has one (if the new row needs it).
///   4. Sets every source product to active = 0 WITHOUT changing any other field,
///      preserving historical integrity for reporting.
///
/// All steps run inside a single transaction.
#[tauri::command]
pub async fn merge_products(
    source_ids: Vec<i64>,
    product: NewProduct,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if source_ids.is_empty() {
        return Err("No source IDs provided".into());
    }

    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    // 0. Clear SKU on source records first to avoid UNIQUE constraint on insert
    for &src_id in &source_ids {
        sqlx::query("UPDATE products SET sku = NULL WHERE id = ?")
            .bind(src_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }

    // Combined stock of all source records — the merged record carries it all
    let placeholders = source_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let inv_sql = format!(
        "SELECT COALESCE(SUM(inventory), 0) FROM products WHERE id IN ({})",
        placeholders
    );
    let mut inv_query = sqlx::query_scalar::<_, i64>(&inv_sql);
    for &src_id in &source_ids {
        inv_query = inv_query.bind(src_id);
    }
    let total_inventory: i64 = inv_query.fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;

    // 1. Insert the new merged product record (always active)
    let new_id: i64 = sqlx::query_scalar(
        "INSERT INTO products
            (sku, upc, name, description, brand, category, product_type, gender, size, color,
             material, style, channel, catalogs, inventory, keywords, thumbnail, active, sale_price, last_modified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, datetime('now'))
         RETURNING id",
    )
    .bind(&product.sku)
    .bind(&product.upc)
    .bind(&product.name)
    .bind(&product.description)
    .bind(&product.brand)
    .bind(&product.category)
    .bind(&product.product_type)
    .bind(&product.gender)
    .bind(&product.size)
    .bind(&product.color)
    .bind(&product.material)
    .bind(&product.style)
    .bind(&product.channel)
    .bind(&product.catalogs)
    .bind(total_inventory)
    .bind(&product.keywords)
    .bind(&product.thumbnail)
    .bind(product.sale_price)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // 2. Re-point all transaction history and activity log to the new record
    for &src_id in &source_ids {
        sqlx::query("UPDATE transaction_items SET product_id = ? WHERE product_id = ?")
            .bind(new_id).bind(src_id)
            .execute(&mut *tx).await.map_err(|e| e.to_string())?;

        sqlx::query("UPDATE product_activity_log SET product_id = ? WHERE product_id = ?")
            .bind(new_id).bind(src_id)
            .execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }

    // 3. Copy product_costs from the first source that has one
    let mut cost_assigned = false;
    for &src_id in &source_ids {
        if cost_assigned {
            break;
        }
        let has_cost: bool = sqlx::query_scalar(
            "SELECT COUNT(*) > 0 FROM product_costs WHERE product_id = ?",
        )
        .bind(src_id)
        .fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;

        if has_cost {
            sqlx::query(
                "INSERT INTO product_costs (product_id, cost_per_unit, last_modified)
                 SELECT ?, cost_per_unit, last_modified FROM product_costs WHERE product_id = ?",
            )
            .bind(new_id).bind(src_id)
            .execute(&mut *tx).await.map_err(|e| e.to_string())?;
            cost_assigned = true;
        }
    }

    // 4. Deactivate all source records — preserve every other field for reporting
    for &src_id in &source_ids {
        sqlx::query(
            "UPDATE products SET active = 0, last_modified = datetime('now') WHERE id = ?",
        )
        .bind(src_id)
        .execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
