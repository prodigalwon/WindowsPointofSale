/// Astro Loyalty API client stub.
/// API credentials and base URL are not yet available.
/// All functions are wired and ready — fill in ASTRO_BASE_URL and
/// add an Authorization header once credentials are received.

use reqwest;
use serde::{Deserialize, Serialize};

const ASTRO_BASE_URL: &str = "https://api.astroloyalty.com"; // placeholder

#[derive(Debug, Serialize, Deserialize)]
pub struct AstroCustomer {
    pub id: String,
    pub name: String,
    pub points: f64,
    pub rewards_available: u32,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AstroPointsDelta {
    pub customer_id: String,
    pub points_earned: f64,
    pub reward_redeemed: bool,
}

/// Look up a customer in Astro Loyalty by their Astro ID.
/// Returns None if API is not yet configured or customer not found.
#[tauri::command]
pub async fn astro_get_customer(astro_id: String) -> Result<Option<AstroCustomer>, String> {
    if ASTRO_BASE_URL.contains("placeholder") {
        return Ok(None); // API not yet configured
    }

    let client = reqwest::Client::new();
    let url = format!("{}/customers/{}", ASTRO_BASE_URL, astro_id);

    let response = client
        .get(&url)
        // .header("Authorization", format!("Bearer {}", API_KEY))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if response.status().is_success() {
        let customer = response
            .json::<AstroCustomer>()
            .await
            .map_err(|e| e.to_string())?;
        Ok(Some(customer))
    } else {
        Ok(None)
    }
}

/// Post a loyalty delta to Astro after a completed sale.
/// Only sends points data — NO prices, costs, or financial data.
#[tauri::command]
pub async fn astro_post_sale_delta(delta: AstroPointsDelta) -> Result<(), String> {
    if ASTRO_BASE_URL.contains("placeholder") {
        return Ok(()); // API not yet configured — silently succeed
    }

    let client = reqwest::Client::new();
    let url = format!("{}/loyalty/delta", ASTRO_BASE_URL);

    client
        .post(&url)
        // .header("Authorization", format!("Bearer {}", API_KEY))
        .json(&delta)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}
