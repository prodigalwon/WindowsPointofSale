use crate::models::{Customer, LoyaltyEvent, NewCustomer};
use crate::AppState;
use tauri::State;

#[tauri::command]
pub async fn search_customers(
    query: String,
    state: State<'_, AppState>,
) -> Result<Vec<Customer>, String> {
    let pattern = format!("%{}%", query);
    sqlx::query_as::<_, Customer>(
        "SELECT * FROM customers
         WHERE nickname LIKE ? OR full_name LIKE ? OR phone LIKE ?
         ORDER BY nickname
         LIMIT 20",
    )
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_customer_by_id(
    id: i64,
    state: State<'_, AppState>,
) -> Result<Option<Customer>, String> {
    sqlx::query_as::<_, Customer>("SELECT * FROM customers WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_customer(
    customer: NewCustomer,
    state: State<'_, AppState>,
) -> Result<i64, String> {
    let result = sqlx::query(
        "INSERT INTO customers (nickname, full_name, phone, email, astro_id)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&customer.nickname)
    .bind(&customer.full_name)
    .bind(&customer.phone)
    .bind(&customer.email)
    .bind(&customer.astro_id)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(result.last_insert_rowid())
}

#[tauri::command]
pub async fn update_customer(
    id: i64,
    customer: NewCustomer,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE customers SET nickname=?, full_name=?, phone=?, email=?, astro_id=?,
         last_modified=datetime('now') WHERE id=?",
    )
    .bind(&customer.nickname)
    .bind(&customer.full_name)
    .bind(&customer.phone)
    .bind(&customer.email)
    .bind(&customer.astro_id)
    .bind(id)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn add_loyalty_points(
    customer_id: i64,
    points: f64,
    note: Option<String>,
    state: State<'_, AppState>,
) -> Result<f64, String> {
    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    sqlx::query(
        "UPDATE customers SET local_points = local_points + ?, last_modified=datetime('now')
         WHERE id=?",
    )
    .bind(points)
    .bind(customer_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT INTO loyalty_events (customer_id, event_type, points, note)
         VALUES (?, 'earn', ?, ?)",
    )
    .bind(customer_id)
    .bind(points)
    .bind(&note)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let new_total: (f64,) =
        sqlx::query_as("SELECT local_points FROM customers WHERE id=?")
            .bind(customer_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(new_total.0)
}

#[tauri::command]
pub async fn redeem_loyalty_points(
    customer_id: i64,
    points: f64,
    note: Option<String>,
    state: State<'_, AppState>,
) -> Result<f64, String> {
    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    sqlx::query(
        "UPDATE customers SET local_points = local_points - ?, last_modified=datetime('now')
         WHERE id=?",
    )
    .bind(points)
    .bind(customer_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    sqlx::query(
        "INSERT INTO loyalty_events (customer_id, event_type, points, note)
         VALUES (?, 'redeem', ?, ?)",
    )
    .bind(customer_id)
    .bind(points)
    .bind(&note)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let new_total: (f64,) =
        sqlx::query_as("SELECT local_points FROM customers WHERE id=?")
            .bind(customer_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(new_total.0)
}

#[tauri::command]
pub async fn get_loyalty_history(
    customer_id: i64,
    state: State<'_, AppState>,
) -> Result<Vec<LoyaltyEvent>, String> {
    sqlx::query_as::<_, LoyaltyEvent>(
        "SELECT * FROM loyalty_events WHERE customer_id=? ORDER BY created_at DESC LIMIT 50",
    )
    .bind(customer_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_all_customers(state: State<'_, AppState>) -> Result<Vec<Customer>, String> {
    sqlx::query_as::<_, Customer>("SELECT * FROM customers ORDER BY nickname")
        .fetch_all(&state.db)
        .await
        .map_err(|e| e.to_string())
}
