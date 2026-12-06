use crate::models::{NewTransaction, Transaction};
use crate::AppState;
use tauri::State;

// Points earned = 1 point per dollar spent (configurable later)
const POINTS_PER_DOLLAR: f64 = 1.0;
// Reward threshold — earn a reward at 100 points
pub const REWARD_THRESHOLD: f64 = 100.0;

#[tauri::command]
pub async fn submit_transaction(
    transaction: NewTransaction,
    state: State<'_, AppState>,
) -> Result<Transaction, String> {
    let subtotal: f64 = transaction
        .items
        .iter()
        .map(|i| i.sale_price * i.quantity as f64)
        .sum();

    // Re-validate the promo code and recompute the discount server-side —
    // the UI's preview amount is never trusted.
    let (promo_code, discount) = match transaction.promo_code.as_deref() {
        Some(code) if !code.trim().is_empty() => {
            let promo = crate::commands::promos::find_valid_code(&state.db, code).await?;
            let amount =
                crate::commands::promos::discount_for(&promo.discount_type, promo.value, subtotal);
            (Some(promo.code), amount)
        }
        _ => (None, 0.0),
    };

    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    let total = subtotal - discount + transaction.tax;
    let points_earned = total * POINTS_PER_DOLLAR;

    let result = sqlx::query(
        "INSERT INTO transactions (customer_id, subtotal, discount, promo_code, tax, total, points_earned, reward_redeemed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(transaction.customer_id)
    .bind(subtotal)
    .bind(discount)
    .bind(&promo_code)
    .bind(transaction.tax)
    .bind(total)
    .bind(points_earned)
    .bind(transaction.reward_redeemed as i64)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let transaction_id = result.last_insert_rowid();

    for item in &transaction.items {
        sqlx::query(
            "INSERT INTO transaction_items (transaction_id, product_id, quantity, sale_price)
             VALUES (?, ?, ?, ?)",
        )
        .bind(transaction_id)
        .bind(item.product_id)
        .bind(item.quantity)
        .bind(item.sale_price)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        // Decrement stock on hand. Allowed to go negative — a negative count
        // signals an inventory discrepancy rather than silently hiding it.
        sqlx::query("UPDATE products SET inventory = inventory - ? WHERE id = ?")
            .bind(item.quantity)
            .bind(item.product_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }

    // Award loyalty points to customer if present
    if let Some(customer_id) = transaction.customer_id {
        sqlx::query(
            "UPDATE customers SET local_points = local_points + ?, last_modified=datetime('now')
             WHERE id=?",
        )
        .bind(points_earned)
        .bind(customer_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query(
            "INSERT INTO loyalty_events (customer_id, event_type, points, note)
             VALUES (?, 'earn', ?, ?)",
        )
        .bind(customer_id)
        .bind(points_earned)
        .bind(format!("Transaction #{}", transaction_id))
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        if transaction.reward_redeemed {
            sqlx::query(
                "UPDATE customers SET local_points = local_points - ?, last_modified=datetime('now')
                 WHERE id=?",
            )
            .bind(REWARD_THRESHOLD)
            .bind(customer_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            sqlx::query(
                "INSERT INTO loyalty_events (customer_id, event_type, points, note)
                 VALUES (?, 'redeem', ?, 'Reward redeemed at checkout')",
            )
            .bind(customer_id)
            .bind(REWARD_THRESHOLD)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().await.map_err(|e| e.to_string())?;

    sqlx::query_as::<_, Transaction>("SELECT * FROM transactions WHERE id=?")
        .bind(transaction_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_reward_threshold() -> f64 {
    REWARD_THRESHOLD
}

#[tauri::command]
pub async fn get_recent_transactions(
    limit: i64,
    state: State<'_, AppState>,
) -> Result<Vec<Transaction>, String> {
    sqlx::query_as::<_, Transaction>(
        "SELECT * FROM transactions ORDER BY created_at DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}
