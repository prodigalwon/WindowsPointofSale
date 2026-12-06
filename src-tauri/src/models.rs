use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow, Clone)]
pub struct Product {
    pub id: i64,
    pub sku: Option<String>,
    pub upc: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub brand: Option<String>,
    pub category: Option<String>,
    pub product_type: Option<String>,
    pub gender: Option<String>,
    pub size: Option<String>,
    pub color: Option<String>,
    pub material: Option<String>,
    pub style: Option<String>,
    pub channel: Option<String>,
    pub catalogs: Option<String>,
    pub inventory: i64,
    pub keywords: Option<String>,
    pub thumbnail: Option<String>,
    pub active: i64,
    pub sale_price: f64,
    pub last_modified: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NewProduct {
    pub sku: Option<String>,
    pub upc: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub brand: Option<String>,
    pub category: Option<String>,
    pub product_type: Option<String>,
    pub gender: Option<String>,
    pub size: Option<String>,
    pub color: Option<String>,
    pub material: Option<String>,
    pub style: Option<String>,
    pub channel: Option<String>,
    pub catalogs: Option<String>,
    #[serde(default)]
    pub inventory: i64,
    pub keywords: Option<String>,
    pub thumbnail: Option<String>,
    pub active: i64,
    pub sale_price: f64,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct ProductCost {
    pub id: i64,
    pub product_id: i64,
    pub cost_per_unit: f64,
    pub last_modified: String,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow, Clone)]
pub struct Customer {
    pub id: i64,
    pub nickname: String,
    pub full_name: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub local_points: f64,
    pub created_at: String,
    pub last_modified: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NewCustomer {
    pub nickname: String,
    pub full_name: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct LoyaltyEvent {
    pub id: i64,
    pub customer_id: i64,
    pub event_type: String,
    pub points: f64,
    pub note: Option<String>,
    pub created_at: String,
}

/// One row in the housekeeping report — every product with aggregated activity stats.
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct HousekeepingRow {
    pub id: i64,
    pub sku: Option<String>,
    pub upc: Option<String>,
    pub name: String,
    pub brand: Option<String>,
    pub category: Option<String>,
    pub gender: Option<String>,
    pub size: Option<String>,
    pub color: Option<String>,
    pub active: i64,
    pub sale_price: f64,
    /// Absolute last-sold timestamp (ignores time window filter).
    pub last_sold_at: Option<String>,
    /// Absolute last price-lookup timestamp (ignores time window filter).
    pub last_scanned_at: Option<String>,
    /// Purchase event count within the requested time window.
    pub total_sales: i64,
    /// Price-lookup event count within the requested time window.
    pub total_scans: i64,
}

/// One aggregated data point returned by the analytics query.
/// The frontend groups these by day/week/month depending on the chosen period.
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct ActivityDataPoint {
    pub day: String,
    pub event_type: String,
    pub count: i64,
}

/// Summary row for a single customer in the top-spenders leaderboard.
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct CustomerSummary {
    pub id: i64,
    pub nickname: String,
    pub full_name: Option<String>,
    pub visit_count: i64,
    pub total_spend: f64,
    pub avg_per_visit: f64,
    pub first_visit: Option<String>,
    pub last_visit: Option<String>,
}

/// One time-series data point for a customer's spend/visit history.
/// event_type is "spend" (f64 dollar amount) or "visits" (integer count as f64).
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct CustomerDataPoint {
    pub day: String,
    pub event_type: String,
    pub value: f64,
}

/// Aggregated category sales for the promo-discount optimizer.
/// Sums are raw so the frontend can derive averages and blend in assumptions.
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct PromoBaseline {
    pub units_sold: i64,
    pub revenue: f64,
    /// Units whose product has a product_costs row.
    pub units_with_cost: i64,
    /// Σ quantity × cost_per_unit over units with cost data.
    pub cost_total: f64,
    /// Units sold in transactions containing 2+ units of the category.
    pub multi_units: i64,
    pub transaction_count: i64,
}

/// One purchase record for the recall/purchase-history view.
#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct ProductPurchaseRecord {
    pub transaction_id: i64,
    pub customer_id: Option<i64>,
    pub nickname: Option<String>,
    pub full_name: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub quantity: i64,
    pub purchased_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CartItem {
    pub product_id: i64,
    pub name: String,
    pub upc: Option<String>,
    pub sale_price: f64,
    pub quantity: i64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct NewTransaction {
    pub customer_id: Option<i64>,
    pub items: Vec<CartItem>,
    pub tax: f64,
    pub reward_redeemed: bool,
    /// Validated server-side; discount is recomputed there, never trusted.
    #[serde(default)]
    pub promo_code: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct Transaction {
    pub id: i64,
    pub customer_id: Option<i64>,
    pub subtotal: f64,
    pub discount: f64,
    pub promo_code: Option<String>,
    pub tax: f64,
    pub total: f64,
    pub points_earned: f64,
    pub reward_redeemed: i64,
    pub voided: i64,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct PromoCode {
    pub id: i64,
    pub code: String,
    pub description: Option<String>,
    pub discount_type: String,
    pub value: f64,
    pub active: i64,
    pub starts_at: Option<String>,
    pub ends_at: Option<String>,
    pub source: String,
    pub external_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, sqlx::FromRow)]
pub struct TransactionItemDetail {
    pub id: i64,
    pub transaction_id: i64,
    pub product_id: i64,
    pub product_name: String,
    pub product_upc: Option<String>,
    pub quantity: i64,
    pub sale_price: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TransactionDetail {
    pub id: i64,
    pub customer_id: Option<i64>,
    pub customer_name: Option<String>,
    pub subtotal: f64,
    pub discount: f64,
    pub promo_code: Option<String>,
    pub tax: f64,
    pub total: f64,
    pub points_earned: f64,
    pub reward_redeemed: i64,
    pub voided: i64,
    pub created_at: String,
    pub items: Vec<TransactionItemDetail>,
}
