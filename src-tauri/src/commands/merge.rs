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

/// Merges two product records:
///   1. Reassigns all transaction_items and activity_log rows from delete_id → keep_id.
///   2. Handles product_costs and product_ingredients (move if keep has none; drop otherwise).
///   3. Updates the kept product with the caller-supplied `product` fields.
///   4. Deletes the duplicate product row.
///
/// All steps run inside a single transaction.
#[tauri::command]
pub async fn merge_products(
    keep_id: i64,
    delete_id: i64,
    product: NewProduct,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    // Re-point transaction history to the survivor
    sqlx::query("UPDATE transaction_items SET product_id = ? WHERE product_id = ?")
        .bind(keep_id).bind(delete_id)
        .execute(&mut *tx).await.map_err(|e| e.to_string())?;

    sqlx::query("UPDATE product_activity_log SET product_id = ? WHERE product_id = ?")
        .bind(keep_id).bind(delete_id)
        .execute(&mut *tx).await.map_err(|e| e.to_string())?;

    // product_costs: move only if survivor has no cost record, else discard the duplicate's
    let keep_has_cost: bool = sqlx::query_scalar(
        "SELECT COUNT(*) > 0 FROM product_costs WHERE product_id = ?",
    )
    .bind(keep_id)
    .fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;

    if keep_has_cost {
        sqlx::query("DELETE FROM product_costs WHERE product_id = ?")
            .bind(delete_id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    } else {
        sqlx::query("UPDATE product_costs SET product_id = ? WHERE product_id = ?")
            .bind(keep_id).bind(delete_id)
            .execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }

    // product_ingredients: same logic
    let keep_has_ingredients: bool = sqlx::query_scalar(
        "SELECT COUNT(*) > 0 FROM product_ingredients WHERE product_id = ?",
    )
    .bind(keep_id)
    .fetch_one(&mut *tx).await.map_err(|e| e.to_string())?;

    if keep_has_ingredients {
        sqlx::query("DELETE FROM product_ingredients WHERE product_id = ?")
            .bind(delete_id).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    } else {
        sqlx::query("UPDATE product_ingredients SET product_id = ? WHERE product_id = ?")
            .bind(keep_id).bind(delete_id)
            .execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }

    // Write the caller-chosen field values onto the survivor
    sqlx::query(
        "UPDATE products SET
            sku=?, upc=?, name=?, description=?, brand=?, flavor=?,
            weight=?, format=?, category=?, base_unit=?, keywords=?, thumbnail=?,
            active=?, sale_price=?, last_modified=datetime('now')
         WHERE id=?",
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
    .bind(product.active)
    .bind(product.sale_price)
    .bind(keep_id)
    .execute(&mut *tx).await.map_err(|e| e.to_string())?;

    // Remove the duplicate
    sqlx::query("DELETE FROM products WHERE id = ?")
        .bind(delete_id)
        .execute(&mut *tx).await.map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}
