use crate::AppState;
use bcrypt::{hash, verify, DEFAULT_COST};
use tauri::State;

#[tauri::command]
pub async fn check_password_set(state: State<'_, AppState>) -> Result<bool, String> {
    let row: Option<(i64,)> =
        sqlx::query_as("SELECT password_is_custom FROM admin_config WHERE id=1")
            .fetch_optional(&state.db)
            .await
            .map_err(|e| e.to_string())?;
    Ok(row.map(|(v,)| v == 1).unwrap_or(false))
}

#[tauri::command]
pub async fn verify_admin_password(
    password: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT password_hash FROM admin_config WHERE id=1")
            .fetch_optional(&state.db)
            .await
            .map_err(|e| e.to_string())?;

    match row {
        Some((hash_str,)) => {
            verify(&password, &hash_str).map_err(|e| e.to_string())
        }
        None => Ok(false),
    }
}

#[tauri::command]
pub async fn set_admin_password(
    current_password: String,
    new_password: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    // Inline verification to avoid cloning State
    let row: Option<(String, i64)> =
        sqlx::query_as("SELECT password_hash, password_is_custom FROM admin_config WHERE id=1")
            .fetch_optional(&state.db)
            .await
            .map_err(|e| e.to_string())?;

    // First-time setup (seeded default, never customized): no current
    // password is required — the login gate already shows First Time Logon.
    let verified = match row {
        Some((_, 0)) => true,
        Some((hash_str, _)) => verify(&current_password, &hash_str).map_err(|e| e.to_string())?,
        None => false,
    };

    if !verified {
        return Err("Current password is incorrect".to_string());
    }

    let new_hash = hash(&new_password, DEFAULT_COST).map_err(|e| e.to_string())?;

    sqlx::query("UPDATE admin_config SET password_hash=?, password_is_custom=1 WHERE id=1")
        .bind(new_hash)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Current sales tax rate as a percentage (e.g. 4.712 = 4.712%).
#[tauri::command]
pub async fn get_sales_tax_rate(state: State<'_, AppState>) -> Result<f64, String> {
    let row: Option<(f64,)> =
        sqlx::query_as("SELECT sales_tax_rate FROM admin_config WHERE id=1")
            .fetch_optional(&state.db)
            .await
            .map_err(|e| e.to_string())?;
    Ok(row.map(|(v,)| v).unwrap_or(0.0))
}

/// Set the sales tax rate (percentage). Admin screen only.
#[tauri::command]
pub async fn set_sales_tax_rate(
    rate: f64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if !(0.0..=100.0).contains(&rate) {
        return Err("Tax rate must be between 0 and 100".to_string());
    }
    sqlx::query("UPDATE admin_config SET sales_tax_rate=? WHERE id=1")
        .bind(rate)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
