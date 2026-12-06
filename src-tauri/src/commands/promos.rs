//! Promo / discount codes.
//!
//! Codes come from two places: created locally in Admin → Settings, or pulled
//! from the sync provider (source = provider name). Validation and the actual
//! discount math happen server-side so the checkout UI can never apply a
//! stale or forged discount.

use crate::models::PromoCode;
use crate::AppState;
use serde::Serialize;
use tauri::State;

#[tauri::command]
pub async fn list_promo_codes(state: State<'_, AppState>) -> Result<Vec<PromoCode>, String> {
    sqlx::query_as::<_, PromoCode>(
        "SELECT * FROM promo_codes ORDER BY active DESC, code",
    )
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_promo_code(
    code: String,
    description: Option<String>,
    discount_type: String,
    value: f64,
    state: State<'_, AppState>,
) -> Result<i64, String> {
    let code = code.trim().to_uppercase();
    if code.is_empty() {
        return Err("Code is required".to_string());
    }
    if !matches!(discount_type.as_str(), "percent" | "fixed") {
        return Err("Discount type must be percent or fixed".to_string());
    }
    if value <= 0.0 || (discount_type == "percent" && value > 100.0) {
        return Err("Enter a positive value (percent codes: at most 100)".to_string());
    }

    let result = sqlx::query(
        "INSERT INTO promo_codes (code, description, discount_type, value) VALUES (?, ?, ?, ?)",
    )
    .bind(&code)
    .bind(description.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(&discount_type)
    .bind(value)
    .execute(&state.db)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE") {
            format!("A code named {code} already exists")
        } else {
            e.to_string()
        }
    })?;
    Ok(result.last_insert_rowid())
}

#[tauri::command]
pub async fn set_promo_code_active(
    id: i64,
    active: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    sqlx::query("UPDATE promo_codes SET active = ? WHERE id = ?")
        .bind(active as i64)
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_promo_code(id: i64, state: State<'_, AppState>) -> Result<(), String> {
    sqlx::query("DELETE FROM promo_codes WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct PromoValidation {
    pub code: String,
    pub description: Option<String>,
    pub discount_type: String,
    pub value: f64,
    /// Dollar discount for the given subtotal, rounded to cents and capped
    /// at the subtotal.
    pub discount_amount: f64,
}

/// Compute the dollar discount a promo row gives on a subtotal.
pub fn discount_for(discount_type: &str, value: f64, subtotal: f64) -> f64 {
    let raw = match discount_type {
        "percent" => subtotal * value / 100.0,
        _ => value,
    };
    (raw.clamp(0.0, subtotal) * 100.0).round() / 100.0
}

/// Look up an ACTIVE, in-window promo code. Case-insensitive.
pub async fn find_valid_code(
    db: &sqlx::SqlitePool,
    code: &str,
) -> Result<PromoCode, String> {
    let row: Option<PromoCode> = sqlx::query_as(
        "SELECT * FROM promo_codes WHERE code = ? COLLATE NOCASE",
    )
    .bind(code.trim())
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;

    let promo = row.ok_or("Unknown promo code")?;
    if promo.active == 0 {
        return Err("That promo code is not active".to_string());
    }
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S").to_string();
    // starts_at / ends_at are ISO-8601 strings; lexicographic compare works.
    if let Some(start) = &promo.starts_at {
        if !start.is_empty() && now.as_str() < start.as_str() {
            return Err("That promo code is not active yet".to_string());
        }
    }
    if let Some(end) = &promo.ends_at {
        if !end.is_empty() && now.as_str() > end.as_str() {
            return Err("That promo code has expired".to_string());
        }
    }
    Ok(promo)
}

#[tauri::command]
pub async fn validate_promo_code(
    code: String,
    subtotal: f64,
    state: State<'_, AppState>,
) -> Result<PromoValidation, String> {
    let promo = find_valid_code(&state.db, &code).await?;
    Ok(PromoValidation {
        discount_amount: discount_for(&promo.discount_type, promo.value, subtotal),
        code: promo.code,
        description: promo.description,
        discount_type: promo.discount_type,
        value: promo.value,
    })
}
