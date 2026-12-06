use sqlx::{sqlite::SqlitePoolOptions, SqlitePool};
use std::fs;
use tauri::{AppHandle, Manager};

pub async fn init_db(app: &AppHandle) -> Result<SqlitePool, sqlx::Error> {
    let app_dir = app
        .path()
        .app_data_dir()
        .expect("Failed to resolve app data dir");

    fs::create_dir_all(&app_dir).expect("Failed to create app data directory");
    fs::create_dir_all(app_dir.join("thumbnails")).expect("Failed to create thumbnails directory");

    let db_path = app_dir.join("golf_pos.db");
    let db_url = format!("sqlite://{}?mode=rwc", db_path.to_string_lossy());

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect(&db_url)
        .await?;

    run_migrations(&pool).await?;

    Ok(pool)
}

pub async fn run_migrations(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "PRAGMA journal_mode=WAL;
         PRAGMA foreign_keys=ON;"
    )
    .execute(pool)
    .await?;

    // Products table — sale_price is public, no auth needed to read.
    // Apparel catalog: each size/color variant is its own row with its own
    // UPC/SKU (barcodes are per-variant in the real world).
    // Text attribute columns are free-text so new values never require a
    // schema change. Columns mirror the store's Shopify export where one
    // exists there: name=Product, active=Status, category=Category,
    // product_type=Product Type, gender=Sex, brand=Vendor, channel=Channel,
    // catalogs=Catalogs, inventory=Inventory.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS products (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            sku           TEXT UNIQUE,
            upc           TEXT,
            name          TEXT NOT NULL,
            description   TEXT,
            brand         TEXT,
            category      TEXT,
            product_type  TEXT,
            gender        TEXT,
            size          TEXT,
            color         TEXT,
            material      TEXT,
            style         TEXT,
            channel       TEXT,
            catalogs      TEXT,
            inventory     INTEGER NOT NULL DEFAULT 0,
            keywords      TEXT,
            thumbnail     TEXT,
            active        INTEGER NOT NULL DEFAULT 1,
            sale_price    REAL NOT NULL DEFAULT 0.0,
            last_modified TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Trigger to auto-update last_modified on products
    sqlx::query(
        "CREATE TRIGGER IF NOT EXISTS products_last_modified
         AFTER UPDATE ON products
         BEGIN
             UPDATE products SET last_modified = datetime('now') WHERE id = NEW.id;
         END"
    )
    .execute(pool)
    .await?;

    // Cost table — admin protected. Wholesale cost per item.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS product_costs (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            cost_per_unit REAL NOT NULL DEFAULT 0.0,
            last_modified TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Customers table
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS customers (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            nickname      TEXT NOT NULL UNIQUE,
            full_name     TEXT,
            phone         TEXT,
            email         TEXT,
            local_points  REAL NOT NULL DEFAULT 0.0,
            created_at    TEXT NOT NULL DEFAULT (datetime('now')),
            last_modified TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Loyalty rewards log
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS loyalty_events (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
            event_type    TEXT NOT NULL CHECK(event_type IN ('earn','redeem','adjust')),
            points        REAL NOT NULL,
            note          TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Transactions — discount is the dollar amount taken off the subtotal by
    // promo_code (tax is charged on the discounted amount).
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS transactions (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_id   INTEGER REFERENCES customers(id),
            subtotal      REAL NOT NULL,
            discount      REAL NOT NULL DEFAULT 0.0,
            promo_code    TEXT,
            tax           REAL NOT NULL DEFAULT 0.0,
            total         REAL NOT NULL,
            points_earned REAL NOT NULL DEFAULT 0.0,
            reward_redeemed INTEGER NOT NULL DEFAULT 0,
            voided        INTEGER NOT NULL DEFAULT 0,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Additive upgrade for databases created before promo support
    for col in ["discount REAL NOT NULL DEFAULT 0.0", "promo_code TEXT"] {
        let _ = sqlx::query(&format!("ALTER TABLE transactions ADD COLUMN {col}"))
            .execute(pool)
            .await;
    }

    // Promo codes — local ones created in Admin, plus codes pulled from a
    // sync provider (source = provider name, external_id = provider's id).
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS promo_codes (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            code          TEXT NOT NULL UNIQUE COLLATE NOCASE,
            description   TEXT,
            discount_type TEXT NOT NULL CHECK(discount_type IN ('percent','fixed')),
            value         REAL NOT NULL,
            active        INTEGER NOT NULL DEFAULT 1,
            starts_at     TEXT,
            ends_at       TEXT,
            source        TEXT NOT NULL DEFAULT 'local',
            external_id   TEXT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Transaction line items
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS transaction_items (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
            product_id     INTEGER NOT NULL REFERENCES products(id),
            quantity       INTEGER NOT NULL,
            sale_price     REAL NOT NULL
        )"
    )
    .execute(pool)
    .await?;

    // Product activity log — append-only event history for analytics.
    // event_type: 'created'      — product row first inserted
    //             'modified'     — product row updated
    //             'price_lookup' — product scanned in Price Lookup (not purchased)
    //             'purchased'    — product sold as part of a transaction
    //
    // quantity and sale_price are populated for 'purchased' and optionally 'price_lookup'.
    // transaction_id links back to the transactions table for 'purchased' events.
    // Rows are never updated; new rows are always appended.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS product_activity_log (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id     INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            event_type     TEXT NOT NULL CHECK(event_type IN ('created','modified','price_lookup','purchased')),
            quantity       INTEGER,
            sale_price     REAL,
            transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
            created_at     TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Indexes to keep analytics queries fast across potentially large log tables.
    // Per-product history (e.g. "all events for product X").
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_pal_product ON product_activity_log(product_id)"
    )
    .execute(pool)
    .await?;

    // Event-type + time-series (e.g. "daily scan counts", "monthly sales by type").
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_pal_type_ts ON product_activity_log(event_type, created_at)"
    )
    .execute(pool)
    .await?;

    // Date-range scans without filtering by type (e.g. "all activity this week").
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_pal_ts ON product_activity_log(created_at)"
    )
    .execute(pool)
    .await?;

    // Admin config — stores hashed password and store-wide settings.
    // sales_tax_rate is a percentage (e.g. 4.712 for Oahu's combined GET
    // surcharge rate) applied to the cart subtotal at checkout.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS admin_config (
            id            INTEGER PRIMARY KEY CHECK(id = 1),
            password_hash TEXT NOT NULL,
            preferred_backup_drive TEXT,
            password_is_custom INTEGER NOT NULL DEFAULT 0,
            sales_tax_rate REAL NOT NULL DEFAULT 0.0
        )"
    )
    .execute(pool)
    .await?;

    // Seed a default admin password of 'admin' if not set.
    // (bcrypt of "admin" — the hash inherited from the original project was a
    // placeholder that matched no password at all.)
    sqlx::query(
        "INSERT OR IGNORE INTO admin_config (id, password_hash)
         VALUES (1, '$2b$12$Q.DDkeun3hfEqwQiFgfhIu180FZNWSiJMkodkmWXcdVDy.g./rYa.')"
    )
    .execute(pool)
    .await?;

    // Repair installs that still carry the old bogus seed: as long as the
    // user has never set their own password, refresh the hash so 'admin'
    // genuinely works. Never touches a customized password.
    sqlx::query(
        "UPDATE admin_config
         SET password_hash = '$2b$12$Q.DDkeun3hfEqwQiFgfhIu180FZNWSiJMkodkmWXcdVDy.g./rYa.'
         WHERE id = 1 AND password_is_custom = 0"
    )
    .execute(pool)
    .await?;

    // ── Vendor-agnostic sync layer ────────────────────────────────────────────
    // The POS is the source of truth; external platforms (Shopify today,
    // anything else tomorrow) plug in through these three tables. Nothing
    // provider-specific lives in the core tables.

    // Single-row connection config for the currently linked provider.
    // Two auth modes: a static access token (legacy Shopify custom apps,
    // `shpat_…`) OR client_id + client_secret (new Dev Dashboard apps, which
    // exchange them for short-lived tokens cached in cached_token).
    // Credentials live in the local admin-gated database; swap in OS-keychain
    // encryption later if the store wants defense in depth.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS sync_config (
            id               INTEGER PRIMARY KEY CHECK(id = 1),
            provider         TEXT NOT NULL DEFAULT 'shopify',
            store_domain     TEXT,
            access_token     TEXT,
            client_id        TEXT,
            client_secret    TEXT,
            cached_token     TEXT,
            token_expires_at INTEGER,
            last_modified    TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    // Additive upgrades for databases created by v0.2.x before these columns
    // existed (errors ignored — the column is already there on fresh installs).
    for col in [
        "client_id TEXT",
        "client_secret TEXT",
        "cached_token TEXT",
        "token_expires_at INTEGER",
    ] {
        let _ = sqlx::query(&format!("ALTER TABLE sync_config ADD COLUMN {col}"))
            .execute(pool)
            .await;
    }

    // Maps local products to a provider's IDs (e.g. Shopify variant IDs).
    // One row per (product, provider) so several providers can coexist and
    // dropping a provider is just deleting its rows.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS product_external_ids (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id     INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
            provider       TEXT NOT NULL,
            external_id    TEXT NOT NULL,
            last_synced_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(provider, external_id),
            UNIQUE(product_id, provider)
        )"
    )
    .execute(pool)
    .await?;

    // Append-only history of sync runs for the admin Sync tab.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS sync_log (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            provider       TEXT NOT NULL,
            direction      TEXT NOT NULL CHECK(direction IN ('pull','push')),
            entity         TEXT NOT NULL,
            status         TEXT NOT NULL CHECK(status IN ('ok','error')),
            message        TEXT,
            items_affected INTEGER NOT NULL DEFAULT 0,
            started_at     TEXT NOT NULL,
            finished_at    TEXT NOT NULL DEFAULT (datetime('now'))
        )"
    )
    .execute(pool)
    .await?;

    Ok(())
}
