use crate::models::NewProduct;
use crate::AppState;
use serde::Serialize;
use tauri::State;

/// Product with optional ingredients for the duplicates view.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ProductWithOptIngredients {
    pub id: i64,
    pub sku: Option<String>,
    pub upc: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub brand: Option<String>,
    pub flavor: Option<String>,
    pub weight: Option<String>,
    pub format: Option<String>,
    pub category: Option<String>,
    pub base_unit: Option<String>,
    pub keywords: Option<String>,
    pub thumbnail: Option<String>,
    pub active: i64,
    pub sale_price: f64,
    pub last_modified: String,
    pub ingredients: Option<String>,
}

/// Returns every group of products that share the same non-empty UPC.
/// Each inner Vec contains 2+ products with that UPC.
/// Includes ingredient data via LEFT JOIN.
#[tauri::command]
pub async fn get_duplicate_products(
    state: State<'_, AppState>,
) -> Result<Vec<Vec<ProductWithOptIngredients>>, String> {
    let products: Vec<ProductWithOptIngredients> = sqlx::query_as(
        "SELECT p.id, p.sku, p.upc, p.name, p.description, p.brand, p.flavor,
                p.weight, p.format, p.category, p.base_unit, p.keywords,
                p.thumbnail, p.active, p.sale_price, p.last_modified,
                pi.ingredients
         FROM products p
         LEFT JOIN product_ingredients pi ON p.id = pi.product_id
         WHERE p.upc IS NOT NULL AND p.upc != ''
           AND p.upc IN (
               SELECT upc FROM products
               WHERE upc IS NOT NULL AND upc != ''
               GROUP BY upc HAVING COUNT(*) > 1
           )
         ORDER BY p.upc, p.id",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    // Group consecutive rows with the same UPC
    let mut groups: Vec<Vec<ProductWithOptIngredients>> = Vec::new();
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

/// Look up all products with a given UPC, including ingredients.
/// Used by barcode scan in the Duplicates view.
#[tauri::command]
pub async fn get_duplicates_by_upc(
    upc: String,
    state: State<'_, AppState>,
) -> Result<Vec<ProductWithOptIngredients>, String> {
    let products: Vec<ProductWithOptIngredients> = sqlx::query_as(
        "SELECT p.id, p.sku, p.upc, p.name, p.description, p.brand, p.flavor,
                p.weight, p.format, p.category, p.base_unit, p.keywords,
                p.thumbnail, p.active, p.sale_price, p.last_modified,
                pi.ingredients
         FROM products p
         LEFT JOIN product_ingredients pi ON p.id = pi.product_id
         WHERE p.upc = ?
         ORDER BY p.id",
    )
    .bind(&upc)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(products)
}

/// Merges a group of duplicate product records:
///   1. INSERTs a brand-new product row with the caller-supplied `product` fields.
///   2. Reassigns all transaction_items and activity_log rows from every source ID → new ID.
///   3. Copies product_costs from the first source that has one (if the new row needs it).
///   4. Writes the caller-supplied ingredients (if any) to product_ingredients.
///   5. Sets every source product to active = 0 WITHOUT changing any other field,
///      preserving historical integrity for reporting.
///
/// All steps run inside a single transaction.
#[tauri::command]
pub async fn merge_products(
    source_ids: Vec<i64>,
    product: NewProduct,
    ingredients: Option<String>,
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

    // 4. Write ingredients for the new product (if provided)
    if let Some(ref ing) = ingredients {
        let ing = ing.trim();
        if !ing.is_empty() {
            sqlx::query(
                "INSERT INTO product_ingredients (product_id, ingredients)
                 VALUES (?, ?)",
            )
            .bind(new_id)
            .bind(ing)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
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
