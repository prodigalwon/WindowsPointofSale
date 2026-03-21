use crate::models::ProductWithIngredients;
use crate::AppState;
use sqlx::QueryBuilder;
use tauri::State;

#[tauri::command]
pub async fn get_product_ingredients(
    state: State<'_, AppState>,
    product_id: i64,
) -> Result<Option<String>, String> {
    let row: Option<(String,)> = sqlx::query_as(
        "SELECT ingredients FROM product_ingredients WHERE product_id = ?",
    )
    .bind(product_id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(row.map(|(s,)| s))
}

#[tauri::command]
pub async fn set_product_ingredients(
    state: State<'_, AppState>,
    product_id: i64,
    ingredients: String,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO product_ingredients (product_id, ingredients)
         VALUES (?, ?)
         ON CONFLICT(product_id) DO UPDATE
             SET ingredients   = excluded.ingredients,
                 last_modified = datetime('now')",
    )
    .bind(product_id)
    .bind(ingredients)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Search active products by ingredient keywords.
/// `include` — comma-separated terms that MUST appear in the ingredient list.
/// `exclude` — comma-separated terms that must NOT appear.
/// Matching is case-insensitive. Only products that have an ingredient entry are searched.
#[tauri::command]
pub async fn search_by_ingredients(
    state: State<'_, AppState>,
    include: Vec<String>,
    exclude: Vec<String>,
) -> Result<Vec<ProductWithIngredients>, String> {
    let mut qb: QueryBuilder<sqlx::Sqlite> = QueryBuilder::new(
        "SELECT p.id, p.sku, p.upc, p.name, p.description, p.brand, p.flavor,
                p.weight, p.format, p.category, p.base_unit, p.keywords,
                p.thumbnail, p.active, p.sale_price, p.last_modified,
                pi.ingredients
         FROM products p
         JOIN product_ingredients pi ON p.id = pi.product_id
         WHERE p.active = 1",
    );

    for term in &include {
        let t = term.trim();
        if t.is_empty() {
            continue;
        }
        let pattern = format!("%{}%", t.to_lowercase());
        qb.push(" AND LOWER(pi.ingredients) LIKE ");
        qb.push_bind(pattern);
    }

    for term in &exclude {
        let t = term.trim();
        if t.is_empty() {
            continue;
        }
        let pattern = format!("%{}%", t.to_lowercase());
        qb.push(" AND LOWER(pi.ingredients) NOT LIKE ");
        qb.push_bind(pattern);
    }

    qb.push(" ORDER BY p.name LIMIT 200");

    qb.build_query_as::<ProductWithIngredients>()
        .fetch_all(&state.db)
        .await
        .map_err(|e| e.to_string())
}
