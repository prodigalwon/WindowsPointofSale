//! Vendor-agnostic sync layer.
//!
//! The POS database is the source of truth and knows nothing about any
//! particular e-commerce platform. Each provider (Shopify today) implements
//! two things against the generic plumbing in this module:
//!   • a connection test
//!   • a product pull that upserts into `products` and records the provider's
//!     IDs in `product_external_ids`
//!
//! To support a new platform later, add a `pull_<provider>` function and a
//! match arm in `sync_pull_products` — the schema, log, and UI stay the same.

use crate::AppState;
use serde::Serialize;
use serde_json::Value;
use tauri::State;

const PROVIDERS: &[&str] = &["shopify"];
const SHOPIFY_API_VERSION: &str = "2024-10";

// ── Config ────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct SyncStatus {
    pub provider: String,
    pub store_domain: Option<String>,
    pub configured: bool,
    /// "token" (static access token) or "client" (client ID + secret)
    pub auth_mode: Option<String>,
    pub available_providers: Vec<String>,
}

fn has(v: &Option<String>) -> bool {
    v.as_deref().map_or(false, |s| !s.trim().is_empty())
}

#[tauri::command]
pub async fn get_sync_status(state: State<'_, AppState>) -> Result<SyncStatus, String> {
    let row: Option<(String, Option<String>, Option<String>, Option<String>, Option<String>)> =
        sqlx::query_as(
            "SELECT provider, store_domain, access_token, client_id, client_secret
             FROM sync_config WHERE id = 1",
        )
        .fetch_optional(&state.db)
        .await
        .map_err(|e| e.to_string())?;

    let (provider, store_domain, token, client_id, client_secret) = match row {
        Some(r) => r,
        None => ("shopify".to_string(), None, None, None, None),
    };

    let auth_mode = if has(&client_id) && has(&client_secret) {
        Some("client".to_string())
    } else if has(&token) {
        Some("token".to_string())
    } else {
        None
    };

    Ok(SyncStatus {
        provider,
        store_domain,
        configured: auth_mode.is_some(),
        auth_mode,
        available_providers: PROVIDERS.iter().map(|s| s.to_string()).collect(),
    })
}

/// Normalize a store domain: strip scheme/trailing slash; a bare handle
/// becomes `<handle>.myshopify.com` for the shopify provider.
fn normalize_domain(raw: &str, provider: &str) -> String {
    let d = raw
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_lowercase();
    if provider == "shopify" && !d.contains('.') && !d.is_empty() {
        format!("{d}.myshopify.com")
    } else {
        d
    }
}

#[tauri::command]
pub async fn save_sync_config(
    provider: String,
    store_domain: String,
    access_token: String,
    client_id: String,
    client_secret: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if !PROVIDERS.contains(&provider.as_str()) {
        return Err(format!("Unknown provider: {provider}"));
    }
    let domain = normalize_domain(&store_domain, &provider);
    if domain.is_empty() {
        return Err("Store domain is required".to_string());
    }

    let token = access_token.trim();
    let cid = client_id.trim();
    let secret = client_secret.trim();
    let has_client = !cid.is_empty() && !secret.is_empty();
    if token.is_empty() && !has_client {
        return Err(
            "Enter either an access token, or a Client ID and Client Secret".to_string(),
        );
    }
    if !cid.is_empty() && secret.is_empty() {
        return Err("Client Secret is required with a Client ID".to_string());
    }

    // Saving always invalidates the cached short-lived token.
    sqlx::query(
        "INSERT INTO sync_config
            (id, provider, store_domain, access_token, client_id, client_secret,
             cached_token, token_expires_at, last_modified)
         VALUES (1, ?, ?, ?, ?, ?, NULL, NULL, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
            provider = excluded.provider,
            store_domain = excluded.store_domain,
            access_token = excluded.access_token,
            client_id = excluded.client_id,
            client_secret = excluded.client_secret,
            cached_token = NULL,
            token_expires_at = NULL,
            last_modified = datetime('now')",
    )
    .bind(&provider)
    .bind(&domain)
    .bind(if token.is_empty() { None } else { Some(token) })
    .bind(if cid.is_empty() { None } else { Some(cid) })
    .bind(if secret.is_empty() { None } else { Some(secret) })
    .execute(&state.db)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Disconnect the provider. Keeps product_external_ids history so a
/// reconnect doesn't duplicate products; pass wipe_mappings to drop those too.
#[tauri::command]
pub async fn clear_sync_config(
    wipe_mappings: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let provider: Option<String> =
        sqlx::query_scalar("SELECT provider FROM sync_config WHERE id = 1")
            .fetch_optional(&state.db)
            .await
            .map_err(|e| e.to_string())?;

    sqlx::query("DELETE FROM sync_config WHERE id = 1")
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

    if wipe_mappings {
        if let Some(p) = provider {
            sqlx::query("DELETE FROM product_external_ids WHERE provider = ?")
                .bind(&p)
                .execute(&state.db)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Resolve (provider, domain, usable access token).
///
/// Auth modes, in priority order:
/// 1. Client ID + Secret (new Shopify Dev Dashboard apps): exchanged via the
///    client-credentials grant for a ~24h token, cached in sync_config and
///    refreshed automatically a minute before expiry.
/// 2. Static access token (legacy `shpat_…` admin custom apps): used as-is.
async fn load_config(db: &sqlx::SqlitePool) -> Result<(String, String, String), String> {
    let row: Option<(
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i64>,
    )> = sqlx::query_as(
        "SELECT provider, store_domain, access_token, client_id, client_secret,
                cached_token, token_expires_at
         FROM sync_config WHERE id = 1",
    )
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;

    let (provider, domain, static_token, client_id, client_secret, cached, expires_at) =
        match row {
            Some((p, Some(d), t, ci, cs, ca, ex)) if !d.is_empty() => (p, d, t, ci, cs, ca, ex),
            _ => return Err("Sync is not configured. Enter the store credentials first.".to_string()),
        };

    // Client-credentials mode
    if has(&client_id) && has(&client_secret) {
        let now = chrono::Utc::now().timestamp();
        if let (Some(tok), Some(exp)) = (&cached, expires_at) {
            if !tok.is_empty() && exp > now + 60 {
                return Ok((provider, domain, tok.clone()));
            }
        }
        // Exchange for a fresh token
        let resp = reqwest::Client::new()
            .post(format!("https://{domain}/admin/oauth/access_token"))
            .form(&[
                ("grant_type", "client_credentials"),
                ("client_id", client_id.as_deref().unwrap_or("")),
                ("client_secret", client_secret.as_deref().unwrap_or("")),
            ])
            .send()
            .await
            .map_err(|e| format!("Could not reach the store for authentication: {e}"))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            // Surface Shopify's own error code/description — it names the
            // exact problem (invalid_client, shop_not_permitted, …).
            let detail = serde_json::from_str::<Value>(&body)
                .ok()
                .map(|v| {
                    let err = v["error"].as_str().unwrap_or("").to_string();
                    let desc = v["error_description"].as_str().unwrap_or("").to_string();
                    match (err.is_empty(), desc.is_empty()) {
                        (false, false) => format!("{err}: {desc}"),
                        (false, true) => err,
                        _ => String::new(),
                    }
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| body.chars().take(200).collect());
            let hint = if detail.contains("shop_not_permitted") {
                " — the app must belong to the store's own Shopify organization and be installed on the store."
            } else if detail.contains("invalid_client") {
                " — the Client ID or Client Secret is wrong, or the secret was rotated."
            } else {
                ""
            };
            return Err(format!("Authentication failed ({status}): {detail}{hint}"));
        }

        let body: Value = resp.json().await.map_err(|e| e.to_string())?;
        let token = body["access_token"]
            .as_str()
            .ok_or("Authentication response contained no access token")?
            .to_string();
        let expires_in = body["expires_in"].as_i64().unwrap_or(86399);

        sqlx::query(
            "UPDATE sync_config SET cached_token = ?, token_expires_at = ? WHERE id = 1",
        )
        .bind(&token)
        .bind(now + expires_in)
        .execute(db)
        .await
        .map_err(|e| e.to_string())?;

        return Ok((provider, domain, token));
    }

    // Static-token mode
    match static_token {
        Some(t) if !t.trim().is_empty() => Ok((provider, domain, t)),
        _ => Err("Sync is not configured. Enter the store credentials first.".to_string()),
    }
}

// ── Connection test ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn test_sync_connection(state: State<'_, AppState>) -> Result<String, String> {
    // Always re-authenticate from scratch: a cached token minted before a
    // scope change would otherwise keep the old permissions for up to 24h.
    let _ = sqlx::query(
        "UPDATE sync_config SET cached_token = NULL, token_expires_at = NULL WHERE id = 1",
    )
    .execute(&state.db)
    .await;

    let (provider, domain, token) = load_config(&state.db).await?;
    match provider.as_str() {
        "shopify" => {
            let url = format!("https://{domain}/admin/api/{SHOPIFY_API_VERSION}/shop.json");
            let resp = reqwest::Client::new()
                .get(&url)
                .header("X-Shopify-Access-Token", &token)
                .send()
                .await
                .map_err(|e| format!("Could not reach Shopify: {e}"))?;

            if !resp.status().is_success() {
                return Err(format!(
                    "Shopify rejected the request ({}). Check the store domain and access token.",
                    resp.status()
                ));
            }
            let body: Value = resp.json().await.map_err(|e| e.to_string())?;
            let shop_name = body["shop"]["name"].as_str().unwrap_or("(unnamed shop)");
            Ok(format!("Connected to \"{shop_name}\" at {domain}"))
        }
        other => Err(format!("Provider {other} is not implemented yet")),
    }
}

// ── Product pull ──────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Default)]
pub struct PullSummary {
    pub created: i64,
    pub updated: i64,
    pub pages: i64,
}

async fn write_log(
    db: &sqlx::SqlitePool,
    provider: &str,
    direction: &str,
    entity: &str,
    status: &str,
    message: &str,
    items: i64,
    started_at: &str,
) {
    let _ = sqlx::query(
        "INSERT INTO sync_log (provider, direction, entity, status, message, items_affected, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(provider)
    .bind(direction)
    .bind(entity)
    .bind(status)
    .bind(message)
    .bind(items)
    .bind(started_at)
    .execute(db)
    .await;
}

fn now_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

#[tauri::command]
pub async fn sync_pull_products(state: State<'_, AppState>) -> Result<PullSummary, String> {
    let (provider, domain, token) = load_config(&state.db).await?;
    let started_at = now_iso();

    let result = match provider.as_str() {
        "shopify" => pull_shopify_products(&state.db, &domain, &token).await,
        other => Err(format!("Provider {other} is not implemented yet")),
    };

    match &result {
        Ok(summary) => {
            write_log(
                &state.db, &provider, "pull", "products", "ok",
                &format!("{} created, {} updated", summary.created, summary.updated),
                summary.created + summary.updated, &started_at,
            ).await;
        }
        Err(e) => {
            write_log(&state.db, &provider, "pull", "products", "error", e, 0, &started_at).await;
        }
    }
    result
}

/// Map one Shopify variant onto the local product columns and upsert it.
/// Match precedence: existing external-ID mapping → SKU → unique UPC → insert.
async fn upsert_shopify_variant(
    db: &sqlx::SqlitePool,
    product: &Value,
    variant: &Value,
    option_names: &[(usize, String)], // (option index 1..=3, lowercased name)
) -> Result<bool /* created */, String> {
    let external_id = match variant["id"].as_i64() {
        Some(id) => id.to_string(),
        None => return Err("variant without id".to_string()),
    };

    let title = product["title"].as_str().unwrap_or("").trim().to_string();
    let vtitle = variant["title"].as_str().unwrap_or("").trim().to_string();
    let name = if vtitle.is_empty() || vtitle == "Default Title" {
        title.clone()
    } else {
        format!("{title} — {vtitle}")
    };
    if name.is_empty() {
        return Err("variant without title".to_string());
    }

    let nonempty = |v: &Value| -> Option<String> {
        v.as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
    };

    let brand        = nonempty(&product["vendor"]);
    let product_type = nonempty(&product["product_type"]);
    let keywords     = nonempty(&product["tags"]);
    let status       = product["status"].as_str().unwrap_or("active");
    let active: i64  = if status == "active" { 1 } else { 0 };

    let sku = nonempty(&variant["sku"]);
    let upc = nonempty(&variant["barcode"]);
    let sale_price: f64 = variant["price"]
        .as_str()
        .and_then(|s| s.parse().ok())
        .or_else(|| variant["price"].as_f64())
        .unwrap_or(0.0);
    let inventory: i64 = variant["inventory_quantity"].as_i64().unwrap_or(0);

    // Variant options → size / color / material by the product's option names
    let mut size: Option<String> = None;
    let mut color: Option<String> = None;
    let mut material: Option<String> = None;
    for (idx, opt_name) in option_names {
        let val = nonempty(&variant[format!("option{idx}")]);
        if val.is_none() { continue; }
        match opt_name.as_str() {
            "size" => size = val,
            "color" | "colour" => color = val,
            "material" | "fabric" => material = val,
            _ => {}
        }
    }

    // 1. Already mapped?
    let mapped: Option<i64> = sqlx::query_scalar(
        "SELECT product_id FROM product_external_ids WHERE provider = 'shopify' AND external_id = ?",
    )
    .bind(&external_id)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;

    // 2. Otherwise try SKU, then a UPC that matches exactly one product
    let existing_id: Option<i64> = match mapped {
        Some(id) => Some(id),
        None => {
            let by_sku: Option<i64> = match &sku {
                Some(s) => sqlx::query_scalar("SELECT id FROM products WHERE sku = ?")
                    .bind(s)
                    .fetch_optional(db)
                    .await
                    .map_err(|e| e.to_string())?,
                None => None,
            };
            match (by_sku, &upc) {
                (Some(id), _) => Some(id),
                (None, Some(u)) => {
                    let ids: Vec<i64> =
                        sqlx::query_scalar("SELECT id FROM products WHERE upc = ? LIMIT 2")
                            .bind(u)
                            .fetch_all(db)
                            .await
                            .map_err(|e| e.to_string())?;
                    if ids.len() == 1 { Some(ids[0]) } else { None }
                }
                _ => None,
            }
        }
    };

    let (product_id, created) = match existing_id {
        Some(id) => {
            sqlx::query(
                "UPDATE products SET
                    name=?, brand=?, product_type=?, gender=COALESCE(gender, NULL),
                    size=COALESCE(?, size), color=COALESCE(?, color),
                    material=COALESCE(?, material),
                    sku=COALESCE(?, sku), upc=COALESCE(?, upc),
                    inventory=?, keywords=COALESCE(?, keywords),
                    active=?, sale_price=?
                 WHERE id=?",
            )
            .bind(&name)
            .bind(&brand)
            .bind(&product_type)
            .bind(&size)
            .bind(&color)
            .bind(&material)
            .bind(&sku)
            .bind(&upc)
            .bind(inventory)
            .bind(&keywords)
            .bind(active)
            .bind(sale_price)
            .bind(id)
            .execute(db)
            .await
            .map_err(|e| e.to_string())?;
            (id, false)
        }
        None => {
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO products
                    (sku, upc, name, brand, product_type, size, color, material,
                     inventory, keywords, active, sale_price)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 RETURNING id",
            )
            .bind(&sku)
            .bind(&upc)
            .bind(&name)
            .bind(&brand)
            .bind(&product_type)
            .bind(&size)
            .bind(&color)
            .bind(&material)
            .bind(inventory)
            .bind(&keywords)
            .bind(active)
            .bind(sale_price)
            .fetch_one(db)
            .await
            .map_err(|e| e.to_string())?;
            (id, true)
        }
    };

    sqlx::query(
        "INSERT INTO product_external_ids (product_id, provider, external_id, last_synced_at)
         VALUES (?, 'shopify', ?, datetime('now'))
         ON CONFLICT(provider, external_id) DO UPDATE SET
            product_id = excluded.product_id,
            last_synced_at = datetime('now')
         ON CONFLICT(product_id, provider) DO UPDATE SET
            external_id = excluded.external_id,
            last_synced_at = datetime('now')",
    )
    .bind(product_id)
    .bind(&external_id)
    .execute(db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(created)
}

async fn pull_shopify_products(
    db: &sqlx::SqlitePool,
    domain: &str,
    token: &str,
) -> Result<PullSummary, String> {
    let client = reqwest::Client::new();
    let mut summary = PullSummary::default();
    let mut url = format!(
        "https://{domain}/admin/api/{SHOPIFY_API_VERSION}/products.json?limit=250"
    );

    // Hard page cap as a safety net (250 × 80 = 20k products)
    for _ in 0..80 {
        let resp = client
            .get(&url)
            .header("X-Shopify-Access-Token", token)
            .send()
            .await
            .map_err(|e| format!("Could not reach Shopify: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "Shopify rejected the request ({}). Check the store domain and access token.",
                resp.status()
            ));
        }

        // Pagination: RFC 5988 Link header with rel="next"
        let next_url = resp
            .headers()
            .get("link")
            .and_then(|v| v.to_str().ok())
            .and_then(|link| {
                link.split(',').find_map(|part| {
                    if !part.contains("rel=\"next\"") { return None; }
                    let start = part.find('<')? + 1;
                    let end = part.find('>')?;
                    Some(part[start..end].to_string())
                })
            });

        let body: Value = resp.json().await.map_err(|e| e.to_string())?;
        let products = body["products"].as_array().cloned().unwrap_or_default();
        summary.pages += 1;

        for product in &products {
            // Which option slot (1..=3) carries which attribute name
            let option_names: Vec<(usize, String)> = product["options"]
                .as_array()
                .map(|opts| {
                    opts.iter()
                        .filter_map(|o| {
                            let pos = o["position"].as_i64()? as usize;
                            let name = o["name"].as_str()?.trim().to_lowercase();
                            Some((pos, name))
                        })
                        .collect()
                })
                .unwrap_or_default();

            for variant in product["variants"].as_array().cloned().unwrap_or_default() {
                match upsert_shopify_variant(db, product, &variant, &option_names).await {
                    Ok(true) => summary.created += 1,
                    Ok(false) => summary.updated += 1,
                    Err(_) => {} // skip malformed variants, keep the pull going
                }
            }
        }

        match next_url {
            Some(u) => url = u,
            None => break,
        }
    }

    Ok(summary)
}

// ── Discount code pull ────────────────────────────────────────────────────────

#[derive(Debug, Serialize, Default)]
pub struct DiscountPullSummary {
    pub imported: i64,
    pub skipped: i64,
}

#[tauri::command]
pub async fn sync_pull_discounts(
    state: State<'_, AppState>,
) -> Result<DiscountPullSummary, String> {
    let (provider, domain, token) = load_config(&state.db).await?;
    let started_at = now_iso();

    let result = match provider.as_str() {
        "shopify" => pull_shopify_discounts(&state.db, &domain, &token).await,
        other => Err(format!("Provider {other} is not implemented yet")),
    };

    match &result {
        Ok(s) => {
            write_log(
                &state.db, &provider, "pull", "discounts", "ok",
                &format!("{} code(s) imported, {} unsupported type(s) skipped", s.imported, s.skipped),
                s.imported, &started_at,
            ).await;
        }
        Err(e) => {
            write_log(&state.db, &provider, "pull", "discounts", "error", e, 0, &started_at).await;
        }
    }
    result
}

/// Pull basic code discounts (percentage or fixed-amount off an order) via
/// the GraphQL Admin API. Complex types (free shipping, buy-X-get-Y) are
/// counted as skipped — they need cashier judgment anyway.
async fn pull_shopify_discounts(
    db: &sqlx::SqlitePool,
    domain: &str,
    token: &str,
) -> Result<DiscountPullSummary, String> {
    let query = r#"{
      codeDiscountNodes(first: 100) {
        nodes {
          id
          codeDiscount {
            __typename
            ... on DiscountCodeBasic {
              title
              status
              startsAt
              endsAt
              codes(first: 20) { nodes { code } }
              customerGets {
                value {
                  __typename
                  ... on DiscountPercentage { percentage }
                  ... on DiscountAmount { amount { amount } }
                }
              }
            }
          }
        }
      }
    }"#;

    let resp = reqwest::Client::new()
        .post(format!(
            "https://{domain}/admin/api/{SHOPIFY_API_VERSION}/graphql.json"
        ))
        .header("X-Shopify-Access-Token", token)
        .json(&serde_json::json!({ "query": query }))
        .send()
        .await
        .map_err(|e| format!("Could not reach Shopify: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Shopify rejected the request ({}). The app may be missing the read_discounts scope.",
            resp.status()
        ));
    }

    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(errors) = body["errors"].as_array() {
        if !errors.is_empty() {
            let msg = errors[0]["message"].as_str().unwrap_or("GraphQL error");
            return Err(format!(
                "Shopify error: {msg}. The app likely needs the read_discounts scope \
                 (add it, reinstall the app, then Test Connection)."
            ));
        }
    }

    let mut summary = DiscountPullSummary::default();
    let nodes = body["data"]["codeDiscountNodes"]["nodes"]
        .as_array()
        .cloned()
        .unwrap_or_default();

    for node in &nodes {
        let external_id = node["id"].as_str().unwrap_or("").to_string();
        let d = &node["codeDiscount"];
        if d["__typename"].as_str() != Some("DiscountCodeBasic") {
            summary.skipped += 1;
            continue;
        }

        let value = &d["customerGets"]["value"];
        let (discount_type, amount) = match value["__typename"].as_str() {
            Some("DiscountPercentage") => (
                "percent",
                value["percentage"].as_f64().unwrap_or(0.0) * 100.0,
            ),
            Some("DiscountAmount") => (
                "fixed",
                value["amount"]["amount"]
                    .as_str()
                    .and_then(|s| s.parse().ok())
                    .or_else(|| value["amount"]["amount"].as_f64())
                    .unwrap_or(0.0),
            ),
            _ => {
                summary.skipped += 1;
                continue;
            }
        };
        if amount <= 0.0 {
            summary.skipped += 1;
            continue;
        }

        let active = d["status"].as_str() == Some("ACTIVE");
        let title = d["title"].as_str().unwrap_or("");
        let starts_at = d["startsAt"].as_str();
        let ends_at = d["endsAt"].as_str();

        for code_node in d["codes"]["nodes"].as_array().cloned().unwrap_or_default() {
            let Some(code) = code_node["code"].as_str().filter(|c| !c.is_empty()) else {
                continue;
            };
            sqlx::query(
                "INSERT INTO promo_codes
                    (code, description, discount_type, value, active, starts_at, ends_at, source, external_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'shopify', ?)
                 ON CONFLICT(code) DO UPDATE SET
                    description = excluded.description,
                    discount_type = excluded.discount_type,
                    value = excluded.value,
                    active = excluded.active,
                    starts_at = excluded.starts_at,
                    ends_at = excluded.ends_at,
                    source = 'shopify',
                    external_id = excluded.external_id",
            )
            .bind(code)
            .bind(if title.is_empty() { None } else { Some(title) })
            .bind(discount_type)
            .bind(amount)
            .bind(active as i64)
            .bind(starts_at)
            .bind(ends_at)
            .bind(&external_id)
            .execute(db)
            .await
            .map_err(|e| e.to_string())?;
            summary.imported += 1;
        }
    }

    Ok(summary)
}

// ── Sync history ──────────────────────────────────────────────────────────────

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SyncLogRow {
    pub id: i64,
    pub provider: String,
    pub direction: String,
    pub entity: String,
    pub status: String,
    pub message: Option<String>,
    pub items_affected: i64,
    pub started_at: String,
    pub finished_at: String,
}

#[tauri::command]
pub async fn get_sync_log(
    limit: i64,
    state: State<'_, AppState>,
) -> Result<Vec<SyncLogRow>, String> {
    sqlx::query_as::<_, SyncLogRow>(
        "SELECT * FROM sync_log ORDER BY id DESC LIMIT ?",
    )
    .bind(limit.clamp(1, 200))
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}
