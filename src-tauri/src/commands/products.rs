use crate::models::{NewProduct, Product, ProductCost};
use crate::AppState;
use tauri::State;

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
            OR category LIKE ? OR product_type LIKE ? OR gender LIKE ? OR size LIKE ?
            OR color LIKE ? OR material LIKE ? OR style LIKE ? OR description LIKE ?
            OR keywords LIKE ?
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
    let result = sqlx::query(
        "INSERT INTO products (sku, upc, name, description, brand, category, product_type, gender, size, color, material, style, channel, catalogs, inventory, keywords, thumbnail, active, sale_price)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
    .bind(product.inventory)
    .bind(&product.keywords)
    .bind(&product.thumbnail)
    .bind(product.active)
    .bind(product.sale_price)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(result.last_insert_rowid())
}

#[tauri::command]
pub async fn update_product(
    id: i64,
    product: NewProduct,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE products SET
            sku=?, upc=?, name=?, description=?, brand=?, category=?, product_type=?,
            gender=?, size=?, color=?, material=?, style=?, channel=?, catalogs=?,
            inventory=?, keywords=?, thumbnail=?, active=?, sale_price=?
         WHERE id=?",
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
    .bind(product.inventory)
    .bind(&product.keywords)
    .bind(&product.thumbnail)
    .bind(product.active)
    .bind(product.sale_price)
    .bind(id)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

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
