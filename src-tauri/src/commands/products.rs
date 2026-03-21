use crate::models::{NewProduct, Product, ProductCost};
use crate::AppState;
use tauri::State;

/// Derive cost-per-oz (or cost-per-fl-oz / cost-per-each) automatically:
/// - "each"   → sale_price (the price IS per unit)
/// - "oz"     → sale_price ÷ weight_oz
/// - "pounds" → sale_price ÷ (weight_lbs × 16)   (converts to oz)
/// - "fl_oz"  → sale_price ÷ weight_fl_oz
/// - anything else → None
pub fn calculate_cost_per_unit(sale_price: f64, weight: Option<&str>, base_unit: Option<&str>) -> Option<f64> {
    match base_unit {
        Some("each") => Some(sale_price),
        Some("oz") | Some("fl_oz") => {
            let w: f64 = weight?.split_whitespace().next()?.parse().ok()?;
            if w > 0.0 { Some(sale_price / w) } else { None }
        }
        Some("pounds") => {
            let w: f64 = weight?.split_whitespace().next()?.parse().ok()?;
            let oz = w * 16.0;
            if oz > 0.0 { Some(sale_price / oz) } else { None }
        }
        _ => None,
    }
}

#[tauri::command]
pub async fn get_product_by_upc(
    upc: String,
    state: State<'_, AppState>,
) -> Result<Option<Product>, String> {
    let stripped = upc.trim_start_matches('0');
    let stripped = if stripped.is_empty() { "0" } else { stripped };

    sqlx::query_as::<_, Product>(
        "SELECT * FROM products WHERE (upc = ? OR upc = ?) AND active = 1 LIMIT 1",
    )
    .bind(&upc)
    .bind(stripped)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_products_by_upc(
    upc: String,
    state: State<'_, AppState>,
) -> Result<Vec<Product>, String> {
    let stripped = upc.trim_start_matches('0');
    let stripped = if stripped.is_empty() { "0" } else { stripped };

    sqlx::query_as::<_, Product>(
        "SELECT * FROM products WHERE (upc = ? OR upc = ?) AND active = 1 ORDER BY id",
    )
    .bind(&upc)
    .bind(stripped)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_product_by_id(
    id: i64,
    state: State<'_, AppState>,
) -> Result<Option<Product>, String> {
    sqlx::query_as::<_, Product>("SELECT * FROM products WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_products(
    query: String,
    state: State<'_, AppState>,
) -> Result<Vec<Product>, String> {
    let pattern = format!("%{}%", query);
    let stripped = query.trim_start_matches('0');
    let stripped = if stripped.is_empty() { "0" } else { stripped };

    sqlx::query_as::<_, Product>(
        "SELECT * FROM products
         WHERE active = 1
           AND (name LIKE ? OR upc LIKE ? OR sku LIKE ? OR brand LIKE ?
            OR flavor LIKE ? OR weight LIKE ? OR format LIKE ?
            OR category LIKE ? OR description LIKE ? OR keywords LIKE ?
            OR upc = ? OR upc = ?)
         ORDER BY name
         LIMIT 50",
    )
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .bind(&query)
    .bind(stripped)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_product(
    product: NewProduct,
    state: State<'_, AppState>,
) -> Result<i64, String> {
    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    let result = sqlx::query(
        "INSERT INTO products (sku, upc, name, description, brand, flavor, weight, format, category, base_unit, keywords, thumbnail, active, sale_price)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let product_id = result.last_insert_rowid();

    if let Some(cost) = calculate_cost_per_unit(
        product.sale_price,
        product.weight.as_deref(),
        product.base_unit.as_deref(),
    ) {
        sqlx::query(
            "INSERT INTO product_costs (product_id, cost_per_unit) VALUES (?, ?)",
        )
        .bind(product_id)
        .bind(cost)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(product_id)
}

#[tauri::command]
pub async fn update_product(
    id: i64,
    product: NewProduct,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    sqlx::query(
        "UPDATE products SET
            sku=?, upc=?, name=?, description=?, brand=?, flavor=?,
            weight=?, format=?, category=?, base_unit=?, keywords=?, thumbnail=?, active=?, sale_price=?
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
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(cost) = calculate_cost_per_unit(
        product.sale_price,
        product.weight.as_deref(),
        product.base_unit.as_deref(),
    ) {
        let existing: Option<(i64,)> =
            sqlx::query_as("SELECT id FROM product_costs WHERE product_id = ?")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|e| e.to_string())?;

        if existing.is_some() {
            sqlx::query(
                "UPDATE product_costs SET cost_per_unit=?, last_modified=datetime('now') WHERE product_id=?",
            )
            .bind(cost)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        } else {
            sqlx::query(
                "INSERT INTO product_costs (product_id, cost_per_unit) VALUES (?, ?)",
            )
            .bind(id)
            .bind(cost)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_product(id: i64, state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query("DELETE FROM products WHERE id=?")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// Admin-only: get cost for a product
#[tauri::command]
pub async fn get_product_cost(
    product_id: i64,
    state: State<'_, AppState>,
) -> Result<Option<ProductCost>, String> {
    sqlx::query_as::<_, ProductCost>(
        "SELECT * FROM product_costs WHERE product_id = ?",
    )
    .bind(product_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Returns all active products that have no UPC (barcode-less items).
#[tauri::command]
pub async fn get_products_without_upc(state: State<'_, AppState>) -> Result<Vec<Product>, String> {
    sqlx::query_as::<_, Product>(
        "SELECT * FROM products WHERE (upc IS NULL OR upc = '') AND active = 1 ORDER BY name",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

// Admin: returns all products including inactive
#[tauri::command]
pub async fn get_all_products(state: State<'_, AppState>) -> Result<Vec<Product>, String> {
    sqlx::query_as::<_, Product>("SELECT * FROM products ORDER BY name")
        .fetch_all(&state.db)
        .await
        .map_err(|e| e.to_string())
}
