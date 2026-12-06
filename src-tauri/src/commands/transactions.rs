use crate::models::{TransactionDetail, TransactionItemDetail};
use crate::AppState;
use tauri::State;

const POINTS_PER_DOLLAR: f64 = 1.0;
const REWARD_THRESHOLD: f64 = 100.0;

#[derive(sqlx::FromRow)]
struct TxRow {
    id: i64,
    customer_id: Option<i64>,
    customer_name: Option<String>,
    subtotal: f64,
    discount: f64,
    promo_code: Option<String>,
    tax: f64,
    total: f64,
    points_earned: f64,
    reward_redeemed: i64,
    voided: i64,
    created_at: String,
}

async fn load_items(
    transaction_id: i64,
    pool: &sqlx::SqlitePool,
) -> Result<Vec<TransactionItemDetail>, String> {
    sqlx::query_as::<_, TransactionItemDetail>(
        "SELECT ti.id, ti.transaction_id, ti.product_id,
                COALESCE(p.name, '[deleted product]') AS product_name,
                p.upc AS product_upc,
                ti.quantity, ti.sale_price
         FROM transaction_items ti
         LEFT JOIN products p ON ti.product_id = p.id
         WHERE ti.transaction_id = ?
         ORDER BY ti.id",
    )
    .bind(transaction_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())
}

fn tx_row_to_detail(row: TxRow, items: Vec<TransactionItemDetail>) -> TransactionDetail {
    TransactionDetail {
        id: row.id,
        customer_id: row.customer_id,
        customer_name: row.customer_name,
        subtotal: row.subtotal,
        discount: row.discount,
        promo_code: row.promo_code,
        tax: row.tax,
        total: row.total,
        points_earned: row.points_earned,
        reward_redeemed: row.reward_redeemed,
        voided: row.voided,
        created_at: row.created_at,
        items,
    }
}

/// Search transactions by ID (numeric query), customer name/nickname, or return
/// the most-recent 100 if query is blank. Optionally filter by `since` date string.
#[tauri::command]
pub async fn search_transactions(
    query: String,
    since: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<TransactionDetail>, String> {
    let q = query.trim().to_string();
    let date_filter = since.as_deref().unwrap_or("");

    let rows: Vec<TxRow> = if q.is_empty() {
        sqlx::query_as(
            "SELECT t.id, t.customer_id, c.nickname AS customer_name,
                    t.subtotal, t.discount, t.promo_code, t.tax, t.total, t.points_earned,
                    t.reward_redeemed, t.voided, t.created_at
             FROM transactions t
             LEFT JOIN customers c ON t.customer_id = c.id
             WHERE (? = '' OR t.created_at >= ?)
             ORDER BY t.created_at DESC LIMIT 100",
        )
        .bind(date_filter)
        .bind(date_filter)
        .fetch_all(&state.db)
        .await
        .map_err(|e| e.to_string())?
    } else if let Ok(id) = q.parse::<i64>() {
        sqlx::query_as(
            "SELECT t.id, t.customer_id, c.nickname AS customer_name,
                    t.subtotal, t.discount, t.promo_code, t.tax, t.total, t.points_earned,
                    t.reward_redeemed, t.voided, t.created_at
             FROM transactions t
             LEFT JOIN customers c ON t.customer_id = c.id
             WHERE t.id = ?
             ORDER BY t.created_at DESC",
        )
        .bind(id)
        .fetch_all(&state.db)
        .await
        .map_err(|e| e.to_string())?
    } else {
        sqlx::query_as(
            "SELECT t.id, t.customer_id, c.nickname AS customer_name,
                    t.subtotal, t.discount, t.promo_code, t.tax, t.total, t.points_earned,
                    t.reward_redeemed, t.voided, t.created_at
             FROM transactions t
             LEFT JOIN customers c ON t.customer_id = c.id
             WHERE (c.nickname LIKE ? OR c.full_name LIKE ?)
               AND (? = '' OR t.created_at >= ?)
             ORDER BY t.created_at DESC LIMIT 100",
        )
        .bind(format!("%{}%", q))
        .bind(format!("%{}%", q))
        .bind(date_filter)
        .bind(date_filter)
        .fetch_all(&state.db)
        .await
        .map_err(|e| e.to_string())?
    };

    let mut results = Vec::new();
    for row in rows {
        let items = load_items(row.id, &state.db).await?;
        results.push(tx_row_to_detail(row, items));
    }
    Ok(results)
}

/// Mark a transaction as voided and reverse its loyalty points.
#[tauri::command]
pub async fn void_transaction(
    transaction_id: i64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    let row: Option<(Option<i64>, f64, i64, i64)> = sqlx::query_as(
        "SELECT customer_id, points_earned, reward_redeemed, voided
         FROM transactions WHERE id = ?",
    )
    .bind(transaction_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let (customer_id, points_earned, reward_redeemed, voided) = match row {
        Some(r) => r,
        None => return Err("Transaction not found".to_string()),
    };

    if voided == 1 {
        return Err("Transaction is already voided".to_string());
    }

    sqlx::query("UPDATE transactions SET voided = 1 WHERE id = ?")
        .bind(transaction_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // Return the voided items to stock
    sqlx::query(
        "UPDATE products
         SET inventory = inventory + (
             SELECT COALESCE(SUM(ti.quantity), 0) FROM transaction_items ti
             WHERE ti.transaction_id = ? AND ti.product_id = products.id
         )
         WHERE id IN (SELECT product_id FROM transaction_items WHERE transaction_id = ?)",
    )
    .bind(transaction_id)
    .bind(transaction_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(cust_id) = customer_id {
        // Remove points earned; restore points if reward was redeemed
        let points_back = if reward_redeemed == 1 { REWARD_THRESHOLD } else { 0.0 };
        sqlx::query(
            "UPDATE customers
             SET local_points = local_points - ? + ?, last_modified = datetime('now')
             WHERE id = ?",
        )
        .bind(points_earned)
        .bind(points_back)
        .bind(cust_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

        sqlx::query(
            "INSERT INTO loyalty_events (customer_id, event_type, points, note)
             VALUES (?, 'adjust', ?, ?)",
        )
        .bind(cust_id)
        .bind(-points_earned)
        .bind(format!("Void: Transaction #{}", transaction_id))
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    tx.commit().await.map_err(|e| e.to_string())
}

/// Remove a single item from a transaction (partial return).
/// Recalculates the transaction totals and adjusts loyalty points.
#[tauri::command]
pub async fn remove_transaction_item(
    item_id: i64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let mut tx = state.db.begin().await.map_err(|e| e.to_string())?;

    // Get item info
    let item: Option<(i64, i64, i64)> = sqlx::query_as(
        "SELECT transaction_id, product_id, quantity FROM transaction_items WHERE id = ?",
    )
    .bind(item_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let (transaction_id, product_id, item_quantity) = match item {
        Some(r) => r,
        None => return Err("Item not found".to_string()),
    };

    // Get transaction info (must not be voided)
    let tx_info: Option<(Option<i64>, f64, f64, f64)> = sqlx::query_as(
        "SELECT customer_id, points_earned, tax, discount FROM transactions WHERE id = ? AND voided = 0",
    )
    .bind(transaction_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    let (customer_id, old_points, tax, discount) = match tx_info {
        Some(r) => r,
        None => return Err("Transaction not found or is already voided".to_string()),
    };

    // Delete the item and return it to stock
    sqlx::query("DELETE FROM transaction_items WHERE id = ?")
        .bind(item_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    sqlx::query("UPDATE products SET inventory = inventory + ? WHERE id = ?")
        .bind(item_quantity)
        .bind(product_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    // Recalculate from remaining items
    let new_subtotal: f64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(sale_price * quantity), 0.0) FROM transaction_items WHERE transaction_id = ?",
    )
    .bind(transaction_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // Keep the original promo discount but never let it exceed what's left
    let new_discount = discount.min(new_subtotal);
    let new_total = new_subtotal - new_discount + tax;
    let new_points = new_total * POINTS_PER_DOLLAR;

    sqlx::query(
        "UPDATE transactions SET subtotal = ?, discount = ?, total = ?, points_earned = ? WHERE id = ?",
    )
    .bind(new_subtotal)
    .bind(new_discount)
    .bind(new_total)
    .bind(new_points)
    .bind(transaction_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;

    // Adjust customer loyalty points
    if let Some(cust_id) = customer_id {
        let points_diff = new_points - old_points;
        if points_diff.abs() > 0.001 {
            sqlx::query(
                "UPDATE customers
                 SET local_points = local_points + ?, last_modified = datetime('now')
                 WHERE id = ?",
            )
            .bind(points_diff)
            .bind(cust_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;

            sqlx::query(
                "INSERT INTO loyalty_events (customer_id, event_type, points, note)
                 VALUES (?, 'adjust', ?, ?)",
            )
            .bind(cust_id)
            .bind(points_diff)
            .bind(format!("Item removed from Transaction #{}", transaction_id))
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().await.map_err(|e| e.to_string())
}
