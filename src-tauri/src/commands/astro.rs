//! Astro Loyalty API client.
//! Authentication uses short-lived bearer tokens (30-minute TTL).
//! Credentials are persisted in the `astro_config` DB table.
//! The active token is cached in memory inside `AstroAuth`, which is
//! stored in AppState and shared (via Clone) with the background sync worker.

use crate::secret;
use crate::AppState;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::sync::Mutex;
use zeroize::Zeroizing;

const ASTRO_BASE_URL: &str = "https://api.astroloyalty.com/api/json";

// ---------------------------------------------------------------------------
// Token cache — wrapped in Arc<Mutex> so AstroAuth is Clone + Send
// ---------------------------------------------------------------------------

pub struct AstroTokenCache {
    token: Option<String>,
    expires_at: Option<Instant>,
}

impl AstroTokenCache {
    pub fn new() -> Self {
        Self {
            token: None,
            expires_at: None,
        }
    }

    fn is_valid(&self) -> bool {
        match (&self.token, &self.expires_at) {
            (Some(_), Some(exp)) => Instant::now() < *exp,
            _ => false,
        }
    }
}

// ---------------------------------------------------------------------------
// AstroAuth — clonable auth handle shared between AppState and sync worker
// ---------------------------------------------------------------------------

/// Clonable handle that bundles DB access + token cache.
/// Clone is cheap (Arc refcount bump).
#[derive(Clone)]
pub struct AstroAuth {
    pub cache: Arc<Mutex<AstroTokenCache>>,
    pub db: SqlitePool,
}

impl AstroAuth {
    pub fn new(db: SqlitePool) -> Self {
        Self {
            cache: Arc::new(Mutex::new(AstroTokenCache::new())),
            db,
        }
    }

    /// Return a valid bearer token, refreshing if expired.
    pub async fn get_token(&self) -> Result<String, String> {
        // Fast path: return cached token if still valid
        {
            let cache = self.cache.lock().await;
            if cache.is_valid() {
                return Ok(cache.token.clone().unwrap());
            }
        }

        // Slow path: read encrypted blobs from DB, decrypt, authenticate
        let row: Option<(Vec<u8>, Vec<u8>, Vec<u8>)> = sqlx::query_as(
            "SELECT username_enc, password_enc, client_id_enc FROM astro_config WHERE id = 1",
        )
        .fetch_optional(&self.db)
        .await
        .map_err(|e| e.to_string())?;

        let (username_enc, password_enc, client_id_enc) =
            row.ok_or_else(|| "Astro API credentials not configured".to_string())?;

        // Decrypt — Zeroizing<String> zeroes memory when dropped
        let username = Zeroizing::new(
            String::from_utf8(secret::decrypt(&username_enc)?)
                .map_err(|e| format!("username decode error: {}", e))?,
        );
        let password = Zeroizing::new(
            String::from_utf8(secret::decrypt(&password_enc)?)
                .map_err(|e| format!("password decode error: {}", e))?,
        );
        let client_id = Zeroizing::new(
            String::from_utf8(secret::decrypt(&client_id_enc)?)
                .map_err(|e| format!("client_id decode error: {}", e))?,
        );

        let response = Client::new()
            .post(format!("{}/token/", ASTRO_BASE_URL))
            .form(&[
                ("username", username.as_str()),
                ("password", password.as_str()),
                ("grant_type", "password"),
                ("client_id", client_id.as_str()),
            ])
            .send()
            .await
            .map_err(|e| format!("Token request failed: {}", e))?;

        // Plaintext credentials are no longer needed — drop and zero them now
        drop(username);
        drop(password);
        drop(client_id);

        if !response.status().is_success() {
            return Err(format!(
                "Astro token endpoint returned HTTP {}",
                response.status()
            ));
        }

        let body_text = response
            .text()
            .await
            .map_err(|e| format!("Failed to read token response: {}", e))?;

        let token_resp: TokenResponse = serde_json::from_str(&body_text)
            .map_err(|_| {
                // Try to extract an error message from the response
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body_text) {
                    // Check every plausible error field
                    let msg = v.get("error_description")
                        .or_else(|| v.get("error"))
                        .or_else(|| v.get("message"))
                        .or_else(|| v.get("status_messsage"))
                        .or_else(|| v.get("status_message"))
                        .and_then(|m| m.as_str());
                    match msg {
                        Some(m) => format!("Authentication failed: {}", m),
                        None => format!("Authentication failed. Response: {}",
                            &body_text[..body_text.len().min(500)]),
                    }
                } else {
                    format!("Authentication failed. Raw response: {}",
                        &body_text[..body_text.len().min(500)])
                }
            })?;

        // Cache the token; expire 60 s early so we never send a stale one
        let ttl = Duration::from_secs(token_resp.expires.saturating_sub(60));
        let mut cache = self.cache.lock().await;
        cache.token = Some(token_resp.access_token.clone());
        cache.expires_at = Some(Instant::now() + ttl);

        Ok(token_resp.access_token)
    }

    /// Invalidate the cached token (e.g. after saving new credentials).
    pub async fn invalidate_token(&self) {
        let mut cache = self.cache.lock().await;
        cache.token = None;
        cache.expires_at = None;
    }

    /// POST JSON data to an Astro endpoint using the `jsonData` form field pattern.
    pub async fn post_json(
        &self,
        endpoint: &str,
        data: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let token = self.get_token().await?;
        astro_post_json(endpoint, &token, data).await
    }
}

// ---------------------------------------------------------------------------
// Internal API shapes
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires: u64, // seconds until expiry (typically 1800)
}

// ---------------------------------------------------------------------------
// Frontend-facing types
// ---------------------------------------------------------------------------

/// Returned by `astro_get_config_status` — never includes the password.
#[derive(Debug, Serialize, Deserialize)]
pub struct AstroConfigStatus {
    pub configured: bool,
    pub username: Option<String>,
    pub client_id: Option<String>,
}

/// Returned by `astro_search_customer`.
#[derive(Debug, Serialize, Deserialize)]
pub struct AstroSearchMatch {
    pub astro_customer_id: i64,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
}

/// One reward offer being redeemed in a sale.
#[derive(Debug, Serialize, Deserialize)]
pub struct RewardRedemption {
    pub astro_program_id: i64,
    pub item_codes: Vec<String>,
    pub offer_purchase_msrp: Option<f64>,
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/// POST JSON data to an Astro endpoint using the `jsonData` form field pattern.
/// Returns the parsed response body as a JSON value.
async fn astro_post_json(
    endpoint: &str,
    token: &str,
    data: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let json_data = serde_json::to_string(&data).map_err(|e| e.to_string())?;

    let resp = Client::new()
        .post(format!("{}/{}", ASTRO_BASE_URL, endpoint))
        .header("Authorization", format!("Bearer {}", token))
        .form(&[("jsonData", &json_data)])
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }

    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("Response parse error: {}", e))
}

/// Check the Astro `status` field. Returns Ok(()) on 100, Err otherwise.
/// Some endpoints (e.g. addOfferRedemptionOnly/) use `astro_status` instead of `status`.
fn check_astro_status(body: &serde_json::Value) -> Result<(), String> {
    let code = body
        .get("status")
        .or_else(|| body.get("astro_status"))
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if code == 100 {
        return Ok(());
    }
    // The API typos "messsage" — accept all spellings
    let msg = body
        .get("status_messsage")
        .or_else(|| body.get("status_message"))
        .or_else(|| body.get("astro_status_message"))
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown error");
    Err(format!("Astro error {}: {}", code, msg))
}

// ---------------------------------------------------------------------------
// Shared cache-upsert helper — called by both astro_sync_all_customers and
// the background sync worker (astro_sync.rs).
// ---------------------------------------------------------------------------

pub async fn upsert_customer_cache(
    db: &SqlitePool,
    customer_id: i64,
    rd: &serde_json::Value,
) -> Result<(), sqlx::Error> {
    // s() extracts string fields; handles both string and integer values from the API
    let s = |key: &str| {
        rd.get(key).and_then(|v| {
            v.as_str()
                .map(String::from)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
        })
    };
    let i = |key: &str| rd.get(key).and_then(|v| v.as_i64());
    let j = |key: &str| rd.get(key).map(|v| v.to_string());

    sqlx::query(
        "INSERT INTO astro_customer_cache (
            customer_id,
            astro_customer_id, first_name, last_name,
            email_address, phone, address, city, state, zip,
            customer_url, astro_points_balance,
            linked_customer_ids, frequent_buyer_rewards,
            astro_offer_rewards, astro_points_eligible_rewards,
            reward_status_json, cached_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(customer_id) DO UPDATE SET
            astro_customer_id             = excluded.astro_customer_id,
            first_name                    = excluded.first_name,
            last_name                     = excluded.last_name,
            email_address                 = excluded.email_address,
            phone                         = excluded.phone,
            address                       = excluded.address,
            city                          = excluded.city,
            state                         = excluded.state,
            zip                           = excluded.zip,
            customer_url                  = excluded.customer_url,
            astro_points_balance          = excluded.astro_points_balance,
            linked_customer_ids           = excluded.linked_customer_ids,
            frequent_buyer_rewards        = excluded.frequent_buyer_rewards,
            astro_offer_rewards           = excluded.astro_offer_rewards,
            astro_points_eligible_rewards = excluded.astro_points_eligible_rewards,
            reward_status_json            = excluded.reward_status_json,
            cached_at                     = excluded.cached_at",
    )
    .bind(customer_id)
    .bind(s("astro_customer_id"))
    .bind(s("first_name"))
    .bind(s("last_name"))
    .bind(s("email_address"))
    .bind(s("phone"))
    .bind(s("address"))
    .bind(s("city"))
    .bind(s("state"))
    .bind(s("zip"))
    .bind(s("customer_url"))
    .bind(i("astroPointsBalance"))
    .bind(j("linked_customerIDs"))
    .bind(j("frequentBuyerRewards"))
    .bind(j("astroOfferRewards"))
    .bind(j("astroPointsEligibleRewards"))
    .bind(rd.to_string())
    .execute(db)
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Convenience wrapper used by Tauri commands (delegates to AstroAuth)
// ---------------------------------------------------------------------------

pub async fn get_valid_token(state: &AppState) -> Result<String, String> {
    state.astro.get_token().await
}

// ---------------------------------------------------------------------------
// Tauri commands — credential management
// ---------------------------------------------------------------------------

/// Save (or replace) Astro API credentials.
/// Each value is encrypted (DPAPI on Windows, Keychain-keyed AES on macOS) before being stored as a BLOB.
#[tauri::command]
pub async fn astro_save_config(
    username: String,
    password: String,
    client_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let username_enc = secret::encrypt(username.as_bytes())?;
    let password_enc = secret::encrypt(password.as_bytes())?;
    let client_id_enc = secret::encrypt(client_id.as_bytes())?;

    // Zero plaintext immediately after encryption
    let username = Zeroizing::new(username);
    let password = Zeroizing::new(password);
    let client_id = Zeroizing::new(client_id);
    drop(username);
    drop(password);
    drop(client_id);

    sqlx::query(
        "INSERT INTO astro_config (id, username_enc, password_enc, client_id_enc)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE
           SET username_enc  = excluded.username_enc,
               password_enc  = excluded.password_enc,
               client_id_enc = excluded.client_id_enc",
    )
    .bind(&username_enc)
    .bind(&password_enc)
    .bind(&client_id_enc)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    // Invalidate cached token so the next call re-authenticates with new creds
    state.astro.invalidate_token().await;

    Ok(())
}

/// Return configuration status. Never returns the password.
/// Decrypts username and client_id for display (neither is secret).
#[tauri::command]
pub async fn astro_get_config_status(
    state: State<'_, AppState>,
) -> Result<AstroConfigStatus, String> {
    let row: Option<(Vec<u8>, Vec<u8>)> = sqlx::query_as(
        "SELECT username_enc, client_id_enc FROM astro_config WHERE id = 1",
    )
    .fetch_optional(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(match row {
        Some((username_enc, client_id_enc)) => {
            let username = String::from_utf8(secret::decrypt(&username_enc)?)
                .unwrap_or_default();
            let client_id = String::from_utf8(secret::decrypt(&client_id_enc)?)
                .unwrap_or_default();
            AstroConfigStatus {
                configured: true,
                username: Some(username),
                client_id: Some(client_id),
            }
        }
        None => AstroConfigStatus {
            configured: false,
            username: None,
            client_id: None,
        },
    })
}

/// Test credentials by requesting a fresh token. Returns a success message.
#[tauri::command]
pub async fn astro_test_auth(state: State<'_, AppState>) -> Result<String, String> {
    // Force a fresh request by clearing the cache first
    state.astro.invalidate_token().await;

    get_valid_token(&*state).await?;
    Ok("Astro API connected successfully".to_string())
}

// ---------------------------------------------------------------------------
// Tauri commands — existing stubs updated to use real auth
// ---------------------------------------------------------------------------

/// Queue all Astro loyalty operations for a completed sale.
/// Enqueues addTransactionBatch/, addPointsByDollar/, and (if any)
/// addOfferRedemptionOnly/ entries — processed by the background sync worker.
/// Safe to call offline; entries will be retried until they succeed.
#[tauri::command]
pub async fn astro_queue_sale(
    transaction_id: i64,
    customer_id: i64,
    reward_redemptions: Vec<RewardRedemption>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    // Fetch line items with item_code = UPC ?? SKU ?? product id
    #[derive(sqlx::FromRow)]
    struct LineItem {
        item_code: String,
        quantity: i64,
    }
    let items: Vec<LineItem> = sqlx::query_as(
        "SELECT COALESCE(apm.item_code, p.upc, p.sku, CAST(p.id AS TEXT)) AS item_code,
                ti.quantity
         FROM transaction_items ti
         JOIN products p ON p.id = ti.product_id
         LEFT JOIN astro_product_map apm ON apm.product_id = p.id
         WHERE ti.transaction_id = ?",
    )
    .bind(transaction_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    let subtotal: f64 = sqlx::query_scalar("SELECT subtotal FROM transactions WHERE id = ?")
        .bind(transaction_id)
        .fetch_one(&state.db)
        .await
        .map_err(|e| e.to_string())?;

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let sale_id_str = transaction_id.to_string();

    // --- addTransactionBatch/ ------------------------------------------------
    let transactions_arr: Vec<serde_json::Value> = items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            serde_json::json!({
                "transactionID":           format!("{}-{}", transaction_id, i),
                "item_code":               item.item_code,
                "item_qty":                item.quantity,
                "item_transaction_date":   today,
            })
        })
        .collect();

    let batch_payload = serde_json::json!({
        "customerID":   customer_id,
        "saleID":       transaction_id,
        "transactions": transactions_arr,
    });

    sqlx::query(
        "INSERT INTO astro_sync_queue (operation, customer_id, sale_id, payload_json)
         VALUES ('addTransactionBatch/', ?, ?, ?)",
    )
    .bind(customer_id)
    .bind(&sale_id_str)
    .bind(serde_json::to_string(&batch_payload).map_err(|e| e.to_string())?)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    // --- addPointsByDollar/ --------------------------------------------------
    let points_payload = serde_json::json!({
        "customerID":   customer_id,
        "dollarAmount": subtotal,
    });

    sqlx::query(
        "INSERT INTO astro_sync_queue (operation, customer_id, sale_id, payload_json)
         VALUES ('addPointsByDollar/', ?, ?, ?)",
    )
    .bind(customer_id)
    .bind(&sale_id_str)
    .bind(serde_json::to_string(&points_payload).map_err(|e| e.to_string())?)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    // --- addOfferRedemptionOnly/ (one queue entry per redemption) ------------
    for redemption in &reward_redemptions {
        let item_array: Vec<serde_json::Value> = redemption
            .item_codes
            .iter()
            .map(|code| serde_json::json!({ "item_code": code }))
            .collect();

        let mut redeem_obj = serde_json::json!({ "itemArray": item_array });
        if let Some(msrp) = redemption.offer_purchase_msrp {
            redeem_obj["offer_purchase_msrp"] = serde_json::Value::from(msrp);
        }

        let offer_payload = serde_json::json!({
            "customerID":       customer_id,
            "astro_program_id": redemption.astro_program_id,
            "redemptionArray":  [redeem_obj],
        });

        sqlx::query(
            "INSERT INTO astro_sync_queue (operation, customer_id, sale_id, payload_json)
             VALUES ('addOfferRedemptionOnly/', ?, ?, ?)",
        )
        .bind(customer_id)
        .bind(&sale_id_str)
        .bind(serde_json::to_string(&offer_payload).map_err(|e| e.to_string())?)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri commands — customer management
// ---------------------------------------------------------------------------

/// Fetch a customer's full Astro loyalty status (points, frequent buyer cards,
/// earned rewards). `customer_id` is the local DB integer ID, which Astro uses
/// as their `customerID` after the customer has been linked via add/link.
/// Returns None when the customer has no Astro record (status 310).
#[tauri::command]
pub async fn astro_get_customer_status(
    customer_id: i64,
    state: State<'_, AppState>,
) -> Result<Option<serde_json::Value>, String> {
    let token = match get_valid_token(&*state).await {
        Ok(t) => t,
        Err(_) => return Ok(None), // Not configured
    };

    let body = astro_post_json(
        "customerStatus/",
        &token,
        serde_json::json!({ "customerID": customer_id }),
    )
    .await?;

    let status = body.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
    if status == 310 {
        return Ok(None); // Customer not linked to Astro
    }

    check_astro_status(&body)?;
    Ok(body.get("returnData").cloned())
}

/// Search Astro for a customer by email and/or phone.
/// Returns None when not found (status 310).
#[tauri::command]
pub async fn astro_search_customer(
    email: Option<String>,
    phone: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<AstroSearchMatch>, String> {
    let token = match get_valid_token(&*state).await {
        Ok(t) => t,
        Err(_) => return Ok(None),
    };

    let mut params = serde_json::Map::new();
    if let Some(e) = email {
        params.insert("email_address".into(), serde_json::Value::String(e));
    }
    if let Some(p) = phone {
        params.insert("phone".into(), serde_json::Value::String(p));
    }

    let body = astro_post_json(
        "searchCustomer/",
        &token,
        serde_json::Value::Object(params),
    )
    .await?;

    let status = body.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
    if status == 310 {
        return Ok(None);
    }

    check_astro_status(&body)?;

    let rd = body
        .get("returnData")
        .ok_or_else(|| "Missing returnData".to_string())?;
    let result = serde_json::from_value::<AstroSearchMatch>(rd.clone())
        .map_err(|e| format!("Parse error: {}", e))?;
    Ok(Some(result))
}

/// Search Astro for a customer by first and/or last name.
/// Returns None when not found (status 310).
/// The API returns `returnData.customerArray` — we return the first match.
#[tauri::command]
pub async fn astro_search_customer_by_name(
    first_name: Option<String>,
    last_name: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<AstroSearchMatch>, String> {
    let token = match get_valid_token(&*state).await {
        Ok(t) => t,
        Err(_) => return Ok(None),
    };

    let mut params = serde_json::Map::new();
    if let Some(f) = first_name {
        params.insert("first_name".into(), serde_json::Value::String(f));
    }
    if let Some(l) = last_name {
        params.insert("last_name".into(), serde_json::Value::String(l));
    }

    let body = astro_post_json(
        "searchCustomerByName/",
        &token,
        serde_json::Value::Object(params),
    )
    .await?;

    let status = body.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
    if status == 310 {
        return Ok(None);
    }

    check_astro_status(&body)?;

    let rd = body
        .get("returnData")
        .ok_or_else(|| "Missing returnData".to_string())?;

    // API returns { customerArray: [ { astro_customer_id, first_name, last_name }, ... ] }
    let first = rd
        .get("customerArray")
        .and_then(|arr| arr.as_array())
        .and_then(|arr| arr.first())
        .ok_or_else(|| "No customers found".to_string())?;

    let result = serde_json::from_value::<AstroSearchMatch>(first.clone())
        .map_err(|e| format!("Parse error: {}", e))?;
    Ok(Some(result))
}

/// Register a new customer.
/// Writes to local `customers` immediately (so checkout can proceed),
/// then pushes to Astro and stores the returned `astro_customer_id`.
/// Returns the new local customer id.
#[tauri::command]
pub async fn astro_add_customer(
    nickname: String,
    first_name: String,
    last_name: String,
    email: Option<String>,
    phone: Option<String>,
    state: State<'_, AppState>,
) -> Result<i64, String> {
    let full_name = format!("{} {}", first_name, last_name);

    let customer_id: i64 = sqlx::query_scalar(
        "INSERT INTO customers (nickname, full_name, phone, email)
         VALUES (?, ?, ?, ?)
         RETURNING id",
    )
    .bind(&nickname)
    .bind(&full_name)
    .bind(&email)
    .bind(&phone)
    .fetch_one(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    let mut params = serde_json::json!({
        "customerID": customer_id,
        "first_name": first_name,
        "last_name":  last_name,
    });
    if let Some(e) = &email {
        params["email_address"] = serde_json::Value::String(e.clone());
    }
    if let Some(p) = &phone {
        params["phone"] = serde_json::Value::String(p.clone());
    }

    let body = state.astro.post_json("addCustomer/", params).await
        .map_err(|e| format!("Customer saved locally (id={}) but Astro push failed: {}", customer_id, e))?;
    check_astro_status(&body)?;

    let astro_id = body
        .get("returnData")
        .and_then(|rd| rd.get("astro_customer_id"))
        .and_then(|v| v.as_i64())
        .map(|id| id.to_string())
        .ok_or_else(|| "Missing astro_customer_id in response".to_string())?;

    sqlx::query(
        "UPDATE customers SET astro_id = ?, last_modified = datetime('now') WHERE id = ?",
    )
    .bind(&astro_id)
    .bind(customer_id)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(customer_id)
}

/// Link an existing Astro customer account to a local customer record.
/// Stores the `astro_customer_id` on the local customer row.
#[tauri::command]
pub async fn astro_link_customer(
    customer_id: i64,
    astro_customer_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let token = get_valid_token(&*state).await?;

    let astro_id_num: i64 = astro_customer_id
        .parse()
        .map_err(|_| "astro_customer_id must be a number".to_string())?;

    let body = astro_post_json(
        "linkCustomer/",
        &token,
        serde_json::json!({
            "customerID": customer_id,
            "astro_customer_id": astro_id_num,
        }),
    )
    .await?;

    check_astro_status(&body)?;

    sqlx::query(
        "UPDATE customers SET astro_id = ?, last_modified = datetime('now') WHERE id = ?",
    )
    .bind(&astro_customer_id)
    .bind(customer_id)
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri commands — Astro admin / checkout
// ---------------------------------------------------------------------------

/// Pull `customerRewardStatus/` for every customer that has an Astro ID and
/// upsert the results into `astro_customer_cache`.
/// Returns `{ synced, total }` — total is how many customers have an astro_id,
/// synced is how many returned status 100.
#[tauri::command]
pub async fn astro_sync_all_customers(
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    // Ensure credentials are configured before iterating
    get_valid_token(&*state).await?;

    let customer_ids: Vec<(i64,)> = sqlx::query_as(
        "SELECT id FROM customers WHERE astro_id IS NOT NULL ORDER BY id",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    let total = customer_ids.len() as u32;
    let mut synced = 0u32;

    for (customer_id,) in customer_ids {
        let result = state
            .astro
            .post_json(
                "customerRewardStatus/",
                serde_json::json!({ "customerID": customer_id }),
            )
            .await;

        if let Ok(body) = result {
            if body.get("status").and_then(|v| v.as_i64()) == Some(100) {
                let rd = body
                    .get("returnData")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                let _ = upsert_customer_cache(&state.db, customer_id, &rd).await;
                synced += 1;
            }
        }
    }

    Ok(serde_json::json!({ "synced": synced, "total": total }))
}

/// Called at checkout when scanning is complete.
/// Makes a live `customerStatus/` call to Astro and returns the full
/// `returnData` blob.  The frontend uses `astroCardData` for frequent-buyer
/// progress and `astroOfferRewards` for available offer rewards.
/// Returns null when the customer has no Astro record (status 310).
#[tauri::command]
pub async fn astro_get_checkout_loyalty(
    customer_id: i64,
    state: State<'_, AppState>,
) -> Result<Option<serde_json::Value>, String> {
    let token = match get_valid_token(&*state).await {
        Ok(t) => t,
        Err(_) => return Ok(None),
    };

    let body = astro_post_json(
        "customerStatus/",
        &token,
        serde_json::json!({ "customerID": customer_id }),
    )
    .await?;

    let status = body.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
    if status == 310 {
        return Ok(None);
    }
    check_astro_status(&body)?;

    let rd = body
        .get("returnData")
        .cloned()
        .unwrap_or(serde_json::Value::Null);

    // Cache the response so admin/reports can use it without another API call
    {
        let s = |key: &str| {
            rd.get(key).and_then(|v| {
                v.as_str()
                    .map(String::from)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
        };
        let j = |key: &str| rd.get(key).map(|v| v.to_string());
        let _ = sqlx::query(
            "INSERT INTO astro_customer_status_cache (
                customer_id, astro_customer_id, first_name, last_name,
                email_address, phone, email_status, sms_status,
                astro_card_data, astro_points_transactions,
                customer_status_json, cached_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(customer_id) DO UPDATE SET
                astro_customer_id        = excluded.astro_customer_id,
                first_name               = excluded.first_name,
                last_name                = excluded.last_name,
                email_address            = excluded.email_address,
                phone                    = excluded.phone,
                email_status             = excluded.email_status,
                sms_status               = excluded.sms_status,
                astro_card_data          = excluded.astro_card_data,
                astro_points_transactions = excluded.astro_points_transactions,
                customer_status_json     = excluded.customer_status_json,
                cached_at                = excluded.cached_at",
        )
        .bind(customer_id)
        .bind(s("astro_customer_id"))
        .bind(s("first_name"))
        .bind(s("last_name"))
        .bind(s("email_address"))
        .bind(s("phone"))
        .bind(s("email_status"))
        .bind(s("sms_status"))
        .bind(j("astroCardData"))
        .bind(j("astroPointsTransactions"))
        .bind(rd.to_string())
        .execute(&state.db)
        .await;
    }

    Ok(Some(rd))
}
