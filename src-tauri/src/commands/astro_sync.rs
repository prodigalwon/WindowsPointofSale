//! Astro Loyalty background sync worker.
//!
//! Spawned once at startup; polls `astro_sync_queue` every 15 seconds.
//! For each pending entry whose backoff window has elapsed, it executes
//! the queued Astro API call, then dispatches operation-specific post-processing:
//!
//! | operation               | on success                                              |
//! |-------------------------|---------------------------------------------------------|
//! | addCustomer/            | promote pending_customers row → customers, pull cache   |
//! | addTransactionBatch/    | write astro_transaction_log rows, pull cache            |
//! | addOfferRedemptionOnly/ | write astro_offer_redemptions rows, pull cache          |
//! | addPointsByDollar/      | write astro_points_log row, pull cache                  |
//! | (anything else)         | pull customer cache                                     |
//!
//! Backoff formula: `min(30 * 2^retry_count, 3600)` seconds — computed in
//! Rust because SQLite's `^` operator is bitwise XOR, not exponentiation.

use crate::commands::astro::{upsert_customer_cache, AstroAuth};
use sqlx::SqlitePool;

const POLL_INTERVAL_SECS: u64 = 15;
const MAX_BACKOFF_SECS: i64 = 3600;
const BASE_BACKOFF_SECS: i64 = 30;

// ---------------------------------------------------------------------------
// Queue row — fetched from astro_sync_queue
// ---------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct QueueEntry {
    id: i64,
    operation: String,
    customer_id: i64,
    payload_json: String,
    sale_id: Option<String>,
    retry_count: i64,
    last_attempted_at: Option<String>,
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/// Spawn the sync worker as a background Tokio task.
/// `db` and `astro` are both cheap to clone (pool + Arc).
pub fn start_sync_worker(db: SqlitePool, astro: AstroAuth) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(POLL_INTERVAL_SECS)).await;
            run_sync_pass(&db, &astro).await;
        }
    });
}

// ---------------------------------------------------------------------------
// Single poll pass
// ---------------------------------------------------------------------------

async fn run_sync_pass(db: &SqlitePool, astro: &AstroAuth) {
    let entries: Vec<QueueEntry> = match sqlx::query_as(
        "SELECT id, operation, customer_id, payload_json, sale_id, retry_count, last_attempted_at
         FROM astro_sync_queue
         WHERE status = 'pending'
         ORDER BY id ASC",
    )
    .fetch_all(db)
    .await
    {
        Ok(rows) => rows,
        Err(e) => {
            eprintln!("[astro_sync] Failed to fetch queue: {}", e);
            return;
        }
    };

    let now_utc = chrono::Utc::now();

    for entry in entries {
        let backoff_secs = BASE_BACKOFF_SECS
            .saturating_mul(
                1_i64
                    .checked_shl(entry.retry_count.min(30) as u32)
                    .unwrap_or(i64::MAX),
            )
            .min(MAX_BACKOFF_SECS);

        if let Some(ref attempted_at_str) = entry.last_attempted_at {
            if let Ok(last) = chrono::DateTime::parse_from_rfc3339(attempted_at_str).or_else(|_| {
                chrono::NaiveDateTime::parse_from_str(attempted_at_str, "%Y-%m-%d %H:%M:%S")
                    .map(|ndt| ndt.and_utc().fixed_offset())
            }) {
                let elapsed = (now_utc - last.with_timezone(&chrono::Utc)).num_seconds();
                if elapsed < backoff_secs {
                    continue;
                }
            }
        }

        process_entry(db, astro, &entry).await;
    }
}

// ---------------------------------------------------------------------------
// Process a single queue entry
// ---------------------------------------------------------------------------

async fn process_entry(db: &SqlitePool, astro: &AstroAuth, entry: &QueueEntry) {
    let _ = sqlx::query(
        "UPDATE astro_sync_queue SET last_attempted_at = datetime('now') WHERE id = ?",
    )
    .bind(entry.id)
    .execute(db)
    .await;

    let payload: serde_json::Value = match serde_json::from_str(&entry.payload_json) {
        Ok(v) => v,
        Err(e) => {
            record_failure(db, entry.id, &format!("Bad payload_json: {}", e)).await;
            return;
        }
    };

    let result = astro.post_json(&entry.operation, payload).await;

    match result {
        Err(e) => {
            record_failure(db, entry.id, &e).await;
        }
        Ok(body) => {
            let status = body.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
            if status != 100 {
                let msg = body
                    .get("status_messsage")
                    .or_else(|| body.get("status_message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Unknown Astro error");
                record_failure(
                    db,
                    entry.id,
                    &format!("Astro error {}: {}", status, msg),
                )
                .await;
                return;
            }

            let _ = sqlx::query(
                "UPDATE astro_sync_queue SET status = 'done' WHERE id = ?",
            )
            .bind(entry.id)
            .execute(db)
            .await;

            eprintln!(
                "[astro_sync] Entry {} (op={}, customer={}) completed",
                entry.id, entry.operation, entry.customer_id
            );

            match entry.operation.as_str() {
                "addTransactionBatch/"    => on_transaction_batch(db, astro, entry, &body).await,
                "addOfferRedemptionOnly/" => on_offer_redeemed(db, astro, entry, &body).await,
                "addPointsByDollar/"      => on_points_added(db, astro, entry, &body).await,
                _                        => refresh_customer_cache(db, astro, entry.customer_id).await,
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Operation-specific post-processing
// ---------------------------------------------------------------------------

/// addTransactionBatch/ succeeded — write per-item results to astro_transaction_log.
async fn on_transaction_batch(
    db: &SqlitePool,
    astro: &AstroAuth,
    entry: &QueueEntry,
    body: &serde_json::Value,
) {
    if let Some(items) = body.get("returnData").and_then(|v| v.as_array()) {
        for (i, item) in items.iter().enumerate() {
            let _ = sqlx::query(
                "INSERT INTO astro_transaction_log
                    (sale_id, customer_id, line_item_index,
                     astro_transaction_id, astro_program_id, astro_program_title,
                     transaction_status, transaction_status_message)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(entry.sale_id.as_deref())
            .bind(entry.customer_id)
            .bind(i as i64)
            .bind(item.get("astro_transaction_id").and_then(|v| v.as_str()))
            .bind(item.get("astro_program_id").and_then(|v| v.as_str()))
            .bind(item.get("astro_program_title").and_then(|v| v.as_str()))
            .bind(item.get("transaction_status").and_then(|v| v.as_i64()))
            .bind(item.get("transaction_status_message").and_then(|v| v.as_str()))
            .execute(db)
            .await;
        }
    }
    refresh_customer_cache(db, astro, entry.customer_id).await;
}

/// addOfferRedemptionOnly/ succeeded — write per-redemption results.
async fn on_offer_redeemed(
    db: &SqlitePool,
    astro: &AstroAuth,
    entry: &QueueEntry,
    body: &serde_json::Value,
) {
    if let Some(items) = body.get("returnData").and_then(|v| v.as_array()) {
        for (i, item) in items.iter().enumerate() {
            let _ = sqlx::query(
                "INSERT INTO astro_offer_redemptions
                    (sale_id, customer_id, redemption_index,
                     astro_reward_id, redemption_status_code, redemption_status_message)
                 VALUES (?, ?, ?, ?, ?, ?)",
            )
            .bind(entry.sale_id.as_deref())
            .bind(entry.customer_id)
            .bind(i as i64)
            .bind(item.get("astro_reward_id").and_then(|v| v.as_str()))
            .bind(item.get("redemption_status_code").and_then(|v| v.as_i64()))
            .bind(item.get("redemption_status_message").and_then(|v| v.as_str()))
            .execute(db)
            .await;
        }
    }
    refresh_customer_cache(db, astro, entry.customer_id).await;
}

/// addPointsByDollar/ succeeded — write the points event.
async fn on_points_added(
    db: &SqlitePool,
    astro: &AstroAuth,
    entry: &QueueEntry,
    body: &serde_json::Value,
) {
    if let Some(rd) = body.get("returnData") {
        let _ = sqlx::query(
            "INSERT INTO astro_points_log
                (sale_id, customer_id,
                 astro_points_transaction_id, astro_points_event_id, total_points)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(entry.sale_id.as_deref())
        .bind(entry.customer_id)
        .bind(rd.get("astro_points_transaction_id").and_then(|v| v.as_str()))
        .bind(rd.get("astro_points_event_id").and_then(|v| v.as_str()))
        .bind(rd.get("total_points").and_then(|v| v.as_i64()))
        .execute(db)
        .await;
    }
    refresh_customer_cache(db, astro, entry.customer_id).await;
}

// ---------------------------------------------------------------------------
// Record a failure (increment retry_count, store error)
// ---------------------------------------------------------------------------

async fn record_failure(db: &SqlitePool, id: i64, error: &str) {
    eprintln!("[astro_sync] Entry {} failed: {}", id, error);
    let _ = sqlx::query(
        "UPDATE astro_sync_queue
         SET retry_count = retry_count + 1,
             last_error  = ?
         WHERE id = ?",
    )
    .bind(error)
    .bind(id)
    .execute(db)
    .await;
}

// ---------------------------------------------------------------------------
// Pull customerRewardStatus/ and upsert astro_customer_cache
// ---------------------------------------------------------------------------

async fn refresh_customer_cache(db: &SqlitePool, astro: &AstroAuth, customer_id: i64) {
    let result = astro
        .post_json(
            "customerRewardStatus/",
            serde_json::json!({ "customerID": customer_id }),
        )
        .await;

    match result {
        Err(e) => {
            eprintln!(
                "[astro_sync] Cache refresh failed for customer {}: {}",
                customer_id, e
            );
        }
        Ok(body) => {
            let status = body.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
            if status != 100 {
                if status != 310 {
                    eprintln!(
                        "[astro_sync] customerRewardStatus returned status {} for customer {}",
                        status, customer_id
                    );
                }
                return;
            }

            let rd = body
                .get("returnData")
                .cloned()
                .unwrap_or(serde_json::Value::Null);

            match upsert_customer_cache(db, customer_id, &rd).await {
                Ok(_) => eprintln!("[astro_sync] Cache refreshed for customer {}", customer_id),
                Err(e) => eprintln!(
                    "[astro_sync] Cache upsert failed for customer {}: {}",
                    customer_id, e
                ),
            }
        }
    }
}
