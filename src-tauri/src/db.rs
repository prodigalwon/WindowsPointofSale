use sqlx::{sqlite::SqlitePoolOptions, SqlitePool};
use std::fs;
use tauri::{AppHandle, Manager};

pub async fn init_db(app: &AppHandle) -> Result<SqlitePool, sqlx::Error> {
    let app_dir = app
        .path()
        .app_data_dir()
        .expect("Failed to resolve app data dir");

    fs::create_dir_all(&app_dir).expect("Failed to create app data directory");

    let db_path = app_dir.join("jackie_pos.db");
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

    // Products table — sale_price is public, no auth needed to read
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS products (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            sku           TEXT UNIQUE,
            upc           TEXT,
            name          TEXT NOT NULL,
            description   TEXT,
            brand         TEXT,
            flavor        TEXT,
            weight        TEXT,
            format        TEXT CHECK(format IN ('canned','kibble','freeze_dried','frozen','broth','treat','leashes_collars','bottle','toy','dehydrated','topper','other')),
            category      TEXT CHECK(category IN ('food','treat','sundry')),
            base_unit     TEXT CHECK(base_unit IN ('pounds','fl_oz','oz','each')),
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

    // Cost table — admin protected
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
            astro_id      TEXT,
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

    // Transactions
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS transactions (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_id   INTEGER REFERENCES customers(id),
            subtotal      REAL NOT NULL,
            tax           REAL NOT NULL DEFAULT 0.0,
            total         REAL NOT NULL,
            points_earned REAL NOT NULL DEFAULT 0.0,
            reward_redeemed INTEGER NOT NULL DEFAULT 0,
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

    // Product ingredients — comma-separated ingredient list per product
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS product_ingredients (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id    INTEGER NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE,
            ingredients   TEXT NOT NULL DEFAULT '',
            last_modified TEXT NOT NULL DEFAULT (datetime('now'))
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

    // Admin config — stores hashed password
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS admin_config (
            id            INTEGER PRIMARY KEY CHECK(id = 1),
            password_hash TEXT NOT NULL
        )"
    )
    .execute(pool)
    .await?;

    // Add preferred_backup_drive column if upgrading from older schema
    let _ = sqlx::query(
        "ALTER TABLE admin_config ADD COLUMN preferred_backup_drive TEXT"
    )
    .execute(pool)
    .await; // intentionally ignore error — column already exists on fresh installs

    // Track whether the user has explicitly set their own password
    // (vs the seeded default). Defaults to 0 so "First Time Logon" shows on new installs.
    let _ = sqlx::query(
        "ALTER TABLE admin_config ADD COLUMN password_is_custom INTEGER NOT NULL DEFAULT 0"
    )
    .execute(pool)
    .await;

    let _ = sqlx::query(
        "ALTER TABLE transactions ADD COLUMN voided INTEGER NOT NULL DEFAULT 0"
    )
    .execute(pool)
    .await;

    // Add keywords column if upgrading from older schema
    let _ = sqlx::query(
        "ALTER TABLE products ADD COLUMN keywords TEXT"
    )
    .execute(pool)
    .await; // intentionally ignore error — column already exists on fresh installs

    let _ = sqlx::query(
        "ALTER TABLE products ADD COLUMN base_unit TEXT"
    )
    .execute(pool)
    .await;

    let _ = sqlx::query(
        "ALTER TABLE products ADD COLUMN thumbnail TEXT"
    )
    .execute(pool)
    .await;

    let _ = sqlx::query(
        "ALTER TABLE products ADD COLUMN active INTEGER NOT NULL DEFAULT 1"
    )
    .execute(pool)
    .await;

    // Migration: remove UNIQUE constraint from upc to allow same-barcode product variants.
    // Detect by checking if the live CREATE TABLE SQL marks upc as UNIQUE.
    let schema_row: Option<(String,)> = sqlx::query_as(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='products'"
    )
    .fetch_optional(pool)
    .await?;

    let upc_is_unique = schema_row.map(|(sql,)| {
        sql.find("upc")
            .map(|p| {
                let after = &sql[p..];
                let end = after.find(',').unwrap_or(after.len());
                after[..end].contains("UNIQUE")
            })
            .unwrap_or(false)
    }).unwrap_or(false);

    if upc_is_unique {
        let mut tx = pool.begin().await?;

        sqlx::query("DROP TABLE IF EXISTS products_migrated")
            .execute(&mut *tx)
            .await?;

        sqlx::query(
            "CREATE TABLE products_migrated (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                sku           TEXT UNIQUE,
                upc           TEXT,
                name          TEXT NOT NULL,
                description   TEXT,
                brand         TEXT,
                flavor        TEXT,
                weight        TEXT,
                format        TEXT,
                category      TEXT,
                base_unit     TEXT,
                keywords      TEXT,
                thumbnail     TEXT,
                active        INTEGER NOT NULL DEFAULT 1,
                sale_price    REAL NOT NULL DEFAULT 0.0,
                last_modified TEXT NOT NULL DEFAULT (datetime('now'))
            )",
        )
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            "INSERT INTO products_migrated
                (id, sku, upc, name, description, brand, flavor, weight,
                 format, category, sale_price, last_modified)
             SELECT id, sku, upc, name, description, brand, flavor, weight,
                    format, category, sale_price, last_modified
             FROM products",
        )
        .execute(&mut *tx)
        .await?;

        sqlx::query("DROP TABLE products").execute(&mut *tx).await?;
        sqlx::query("ALTER TABLE products_migrated RENAME TO products")
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;

        sqlx::query(
            "CREATE TRIGGER IF NOT EXISTS products_last_modified
             AFTER UPDATE ON products
             BEGIN
                 UPDATE products SET last_modified = datetime('now') WHERE id = NEW.id;
             END",
        )
        .execute(pool)
        .await?;
    }

    // Migration: drop CHECK constraints on format/category/base_unit so new
    // enum values (topper, oz, …) can be added without a schema change.
    // Detect by looking for a CHECK clause on the format column in the live schema.
    let schema_row2: Option<(String,)> = sqlx::query_as(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='products'"
    )
    .fetch_optional(pool)
    .await?;

    let has_format_check = schema_row2
        .map(|(sql,)| {
            let lower = sql.to_lowercase();
            lower.contains("check(format in") || lower.contains("check (format in")
        })
        .unwrap_or(false);

    if has_format_check {
        // Use a single transaction (pins all queries to one connection,
        // avoiding the savepoint-on-wrong-connection problem).
        let mut tx = pool.begin().await?;

        // Drop any leftover temp table from a previous failed attempt
        sqlx::query("DROP TABLE IF EXISTS products_no_checks")
            .execute(&mut *tx)
            .await?;

        sqlx::query(
            "CREATE TABLE products_no_checks (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                sku           TEXT UNIQUE,
                upc           TEXT,
                name          TEXT NOT NULL,
                description   TEXT,
                brand         TEXT,
                flavor        TEXT,
                weight        TEXT,
                format        TEXT,
                category      TEXT,
                base_unit     TEXT,
                keywords      TEXT,
                thumbnail     TEXT,
                active        INTEGER NOT NULL DEFAULT 1,
                sale_price    REAL NOT NULL DEFAULT 0.0,
                last_modified TEXT NOT NULL DEFAULT (datetime('now'))
            )",
        )
        .execute(&mut *tx)
        .await?;

        // Copy only the original core columns; newer columns pick up DEFAULT values
        sqlx::query(
            "INSERT INTO products_no_checks
                (id, sku, upc, name, description, brand, flavor, weight,
                 format, category, sale_price, last_modified)
             SELECT id, sku, upc, name, description, brand, flavor, weight,
                    format, category, sale_price, last_modified
             FROM products",
        )
        .execute(&mut *tx)
        .await?;

        sqlx::query("DROP TABLE products").execute(&mut *tx).await?;
        sqlx::query("ALTER TABLE products_no_checks RENAME TO products")
            .execute(&mut *tx)
            .await?;

        tx.commit().await?;

        sqlx::query(
            "CREATE TRIGGER IF NOT EXISTS products_last_modified
             AFTER UPDATE ON products
             BEGIN
                 UPDATE products SET last_modified = datetime('now') WHERE id = NEW.id;
             END",
        )
        .execute(pool)
        .await?;
    }

    // Seed a default admin password of 'admin' if not set
    sqlx::query(
        "INSERT OR IGNORE INTO admin_config (id, password_hash)
         VALUES (1, '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewKyNiAYMxRawAey')"
    )
    .execute(pool)
    .await?;

    Ok(())
}
