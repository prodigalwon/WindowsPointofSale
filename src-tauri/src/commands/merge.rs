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

/// Merges a group of duplicate product records:
///   1. INSERTs a brand-new product row with the caller-supplied `product` fields.
///   2. Reassigns all transaction_items and activity_log rows from every source ID → new ID.
///   3. Copies product_costs from the first source that has one (if the new row needs it).
///   4. Copies product_ingredients from the first source that has one (if needed).
///   5. Sets every source product to active = 0 WITHOUT changing any other field,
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

    // 1. Insert the new merged product record (always active)
    let new_id: i64 = sqlx::query_scalar(
        "INSERT INTO products
            (sku, upc, name, description, brand, flavor, weight, format, category,
             base_unit, keywords, thumbnail, active, sale_price, last_modified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, datetime('now'))
         RETURNING id",
    )
    .bind(&product.sku)
    .bind(&product.upc)
    .bind(&product.name)
    .bind(&product.description)
    .bind(&product.brand)
    .bind(&product.flavor)
    .bind(&product.weight)
    .bind(&product.format)
    .bind(&product.category)
    .bind(&product.base_unit)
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

    // 4. Copy product_ingredients from the first source that has one
    let mut ingredients_assigned = false;
    for &src_id in &source_ids {
        if ingredients_assigned {
            break;
        }
        let has_ingredients: bool = sqlx::query_scalar(
            "SELECT COUNT(*) > 0 FROM product_ingredients WHERE product_id = ?",
        )
        .bind(src_id)
        .fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;

        if has_ingredients {
            sqlx::query(
                "INSERT INTO product_ingredients (product_id, ingredients, last_modified)
                 SELECT ?, ingredients, last_modified FROM product_ingredients WHERE product_id = ?",
            )
            .bind(new_id).bind(src_id)
            .execute(&mut *tx).await.map_err(|e| e.to_string())?;
            ingredients_assigned = true;
        }
    }

    // 5. Deactivate all source records — preserve every other field for reporting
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
