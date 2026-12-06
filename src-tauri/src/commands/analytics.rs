use crate::models::{ActivityDataPoint, CustomerDataPoint, CustomerSummary, HousekeepingRow, ProductPurchaseRecord, PromoBaseline};
use crate::AppState;
use tauri::State;

/// Distinct product categories present in the catalog (for analytics filters).
#[tauri::command]
pub async fn get_product_categories(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT category FROM products
         WHERE category IS NOT NULL AND category != ''
         ORDER BY category",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Aggregated baseline sales for one category over a period — the inputs the
/// promo-discount optimizer needs. Voided transactions are excluded.
///
/// `multi_units` counts units sold in transactions containing 2+ units of the
/// category (the purchases a multi-buy promo would have applied to).
/// Cost sums come from product_costs where present; the frontend fills the gap
/// for units without cost data using an assumed margin.
#[tauri::command]
pub async fn get_promo_baseline(
    state: State<'_, AppState>,
    category: String,
    since: Option<String>,
) -> Result<PromoBaseline, String> {
    sqlx::query_as::<_, PromoBaseline>(
        "WITH cat_items AS (
             SELECT ti.transaction_id, ti.quantity, ti.sale_price, pc.cost_per_unit
             FROM transaction_items ti
             JOIN transactions t ON ti.transaction_id = t.id
             JOIN products p     ON ti.product_id = p.id
             LEFT JOIN product_costs pc ON pc.product_id = p.id
             WHERE t.voided = 0
               AND p.category = ?
               AND (? IS NULL OR t.created_at >= ?)
         ),
         per_txn AS (
             SELECT transaction_id, SUM(quantity) AS txn_units
             FROM cat_items GROUP BY transaction_id
         )
         SELECT
             COALESCE(SUM(ci.quantity), 0)                                   AS units_sold,
             COALESCE(SUM(ci.quantity * ci.sale_price), 0.0)                 AS revenue,
             COALESCE(SUM(CASE WHEN ci.cost_per_unit IS NOT NULL
                               THEN ci.quantity END), 0)                     AS units_with_cost,
             COALESCE(SUM(CASE WHEN ci.cost_per_unit IS NOT NULL
                               THEN ci.quantity * ci.cost_per_unit END), 0.0) AS cost_total,
             COALESCE(SUM(CASE WHEN pt.txn_units >= 2
                               THEN ci.quantity END), 0)                     AS multi_units,
             COUNT(DISTINCT ci.transaction_id)                               AS transaction_count
         FROM cat_items ci
         JOIN per_txn pt ON ci.transaction_id = pt.transaction_id",
    )
    .bind(&category)
    .bind(&since)
    .bind(&since)
    .fetch_one(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Returns every product alongside its all-time last-sold timestamp and
/// windowed sale / scan counts.
///
/// Sales data comes from the transactions + transaction_items tables (voided
/// transactions are excluded).  Scan data comes from product_activity_log
/// (price-lookup events logged by the PriceLookup screen).
///
/// `since` — ISO-8601 datetime string e.g. "2024-06-01 00:00:00".
///           Pass `None` for all-time.
#[tauri::command]
pub async fn get_housekeeping_report(
    state: State<'_, AppState>,
    since: Option<String>,
) -> Result<Vec<HousekeepingRow>, String> {
    sqlx::query_as::<_, HousekeepingRow>(
        "WITH sales AS (
             SELECT
                 ti.product_id,
                 MAX(t.created_at) AS last_sold_at,
                 SUM(CASE WHEN (? IS NULL OR t.created_at >= ?)
                          THEN ti.quantity ELSE 0 END) AS total_sales
             FROM transaction_items ti
             JOIN transactions t ON ti.transaction_id = t.id
             WHERE t.voided = 0
             GROUP BY ti.product_id
         ),
         scans AS (
             SELECT
                 product_id,
                 MAX(created_at) AS last_scanned_at,
                 SUM(CASE WHEN (? IS NULL OR created_at >= ?)
                          THEN 1 ELSE 0 END) AS total_scans
             FROM product_activity_log
             WHERE event_type = 'price_lookup'
             GROUP BY product_id
         )
         SELECT
             p.id, p.sku, p.upc, p.name, p.brand, p.category, p.gender,
             p.size, p.color, p.active, p.sale_price,
             s.last_sold_at,
             sc.last_scanned_at,
             COALESCE(s.total_sales, 0)  AS total_sales,
             COALESCE(sc.total_scans, 0) AS total_scans
         FROM products p
         LEFT JOIN sales  s  ON p.id = s.product_id
         LEFT JOIN scans  sc ON p.id = sc.product_id
         ORDER BY
             CASE WHEN s.last_sold_at IS NULL THEN 0 ELSE 1 END ASC,
             s.last_sold_at ASC,
             p.name ASC",
    )
    .bind(&since)
    .bind(&since)
    .bind(&since)
    .bind(&since)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Returns daily event counts for a single product for the analytics chart.
///
/// "purchased" rows come from transaction_items (non-voided transactions).
/// "price_lookup" rows come from product_activity_log.
///
/// The frontend buckets these daily rows into weeks/months as needed.
#[tauri::command]
pub async fn get_product_analytics(
    state: State<'_, AppState>,
    product_id: i64,
    since: Option<String>,
) -> Result<Vec<ActivityDataPoint>, String> {
    sqlx::query_as::<_, ActivityDataPoint>(
        "SELECT date(t.created_at)  AS day,
                'units_sold'        AS event_type,
                SUM(ti.quantity)    AS count
         FROM transaction_items ti
         JOIN transactions t ON ti.transaction_id = t.id
         WHERE ti.product_id = ?
           AND t.voided = 0
           AND (? IS NULL OR t.created_at >= ?)
         GROUP BY date(t.created_at)

         UNION ALL

         SELECT date(t.created_at)      AS day,
                'transaction_count'     AS event_type,
                COUNT(DISTINCT t.id)    AS count
         FROM transaction_items ti
         JOIN transactions t ON ti.transaction_id = t.id
         WHERE ti.product_id = ?
           AND t.voided = 0
           AND (? IS NULL OR t.created_at >= ?)
         GROUP BY date(t.created_at)

         UNION ALL

         SELECT date(created_at) AS day,
                'price_lookup'   AS event_type,
                COUNT(*)         AS count
         FROM product_activity_log
         WHERE product_id = ?
           AND event_type = 'price_lookup'
           AND (? IS NULL OR created_at >= ?)
         GROUP BY date(created_at)

         ORDER BY day ASC",
    )
    .bind(product_id)
    .bind(&since)
    .bind(&since)
    .bind(product_id)
    .bind(&since)
    .bind(&since)
    .bind(product_id)
    .bind(&since)
    .bind(&since)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Returns the top N customers by total spend within the given time window.
/// Each row includes visit count and average spend per visit.
/// Guest transactions (customer_id IS NULL) are excluded.
#[tauri::command]
pub async fn get_top_customers(
    state: State<'_, AppState>,
    since: Option<String>,
    limit: i64,
) -> Result<Vec<CustomerSummary>, String> {
    sqlx::query_as::<_, CustomerSummary>(
        "SELECT
             c.id,
             c.nickname,
             c.full_name,
             COUNT(DISTINCT t.id)                                           AS visit_count,
             COALESCE(SUM(t.total), 0.0)                                   AS total_spend,
             COALESCE(SUM(t.total) / NULLIF(COUNT(DISTINCT t.id), 0), 0.0) AS avg_per_visit,
             MIN(t.created_at)                                              AS first_visit,
             MAX(t.created_at)                                              AS last_visit
         FROM customers c
         JOIN transactions t ON t.customer_id = c.id
         WHERE t.voided = 0
           AND (? IS NULL OR t.created_at >= ?)
         GROUP BY c.id
         ORDER BY total_spend DESC
         LIMIT ?",
    )
    .bind(&since)
    .bind(&since)
    .bind(limit)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Returns every purchase of a product — who bought it, when, and how many.
/// Useful for product recalls. Includes guest transactions (customer_id NULL).
/// Ordered most-recent first.
#[tauri::command]
pub async fn get_product_purchase_history(
    state: State<'_, AppState>,
    product_id: i64,
    since: Option<String>,
) -> Result<Vec<ProductPurchaseRecord>, String> {
    sqlx::query_as::<_, ProductPurchaseRecord>(
        "SELECT
             t.id           AS transaction_id,
             t.customer_id,
             c.nickname,
             c.full_name,
             c.phone,
             c.email,
             ti.quantity,
             t.created_at   AS purchased_at
         FROM transaction_items ti
         JOIN transactions t ON ti.transaction_id = t.id
         LEFT JOIN customers c ON t.customer_id = c.id
         WHERE ti.product_id = ?
           AND t.voided = 0
           AND (? IS NULL OR t.created_at >= ?)
         ORDER BY t.created_at DESC",
    )
    .bind(product_id)
    .bind(&since)
    .bind(&since)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

/// Returns daily spend and visit-count data points for a single customer.
/// The frontend buckets these into weeks/months as needed.
#[tauri::command]
pub async fn get_customer_analytics(
    state: State<'_, AppState>,
    customer_id: i64,
    since: Option<String>,
) -> Result<Vec<CustomerDataPoint>, String> {
    sqlx::query_as::<_, CustomerDataPoint>(
        "SELECT date(t.created_at)      AS day,
                'spend'                 AS event_type,
                CAST(SUM(t.total) AS REAL) AS value
         FROM transactions t
         WHERE t.customer_id = ?
           AND t.voided = 0
           AND (? IS NULL OR t.created_at >= ?)
         GROUP BY date(t.created_at)

         UNION ALL

         SELECT date(t.created_at)         AS day,
                'visits'                   AS event_type,
                CAST(COUNT(*) AS REAL)     AS value
         FROM transactions t
         WHERE t.customer_id = ?
           AND t.voided = 0
           AND (? IS NULL OR t.created_at >= ?)
         GROUP BY date(t.created_at)

         ORDER BY day ASC",
    )
    .bind(customer_id)
    .bind(&since)
    .bind(&since)
    .bind(customer_id)
    .bind(&since)
    .bind(&since)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}
