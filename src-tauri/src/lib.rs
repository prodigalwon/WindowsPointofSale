mod commands;
mod db;
#[cfg(windows)]
mod dpapi;
mod secret;
mod models;

use sqlx::SqlitePool;
use tauri::Manager;

pub struct AppState {
    pub db: SqlitePool,
    pub astro: commands::astro::AstroAuth,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_handle = app.handle().clone();
            let db = tauri::async_runtime::block_on(async {
                db::init_db(&app_handle)
                    .await
                    .expect("Failed to initialize database")
            });
            let astro = commands::astro::AstroAuth::new(db.clone());
            let worker_db = db.clone();
            let worker_astro = astro.clone();
            app.manage(AppState {
                db,
                astro,
            });

            // Start the 6 PM daily backup scheduler
            commands::backup::start_backup_scheduler(app.handle().clone());

            // Start the Astro Loyalty sync worker
            commands::astro_sync::start_sync_worker(worker_db, worker_astro);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Products
            commands::products::get_product_by_upc,
            commands::products::get_products_by_upc,
            commands::products::get_product_by_id,
            commands::products::search_products,
            commands::products::get_all_products,
            commands::products::create_product,
            commands::products::update_product,
            commands::products::delete_product,
            commands::products::get_product_cost,
            commands::products::get_products_without_upc,
            // Customers
            commands::customers::search_customers,
            commands::customers::get_customer_by_id,
            commands::customers::get_all_customers,
            commands::customers::create_customer,
            commands::customers::update_customer,
            commands::customers::add_loyalty_points,
            commands::customers::redeem_loyalty_points,
            commands::customers::get_loyalty_history,
            // Sales
            commands::sales::submit_transaction,
            commands::sales::get_reward_threshold,
            commands::sales::get_recent_transactions,
            // Admin
            commands::admin::check_password_set,
            commands::admin::verify_admin_password,
            commands::admin::set_admin_password,
            // Backup
            commands::backup::list_removable_drives,
            commands::backup::backup_to_flash_drive,
            commands::backup::backup_to_specific_drive,
            commands::backup::retry_scheduled_backup,
            commands::backup::format_and_retry_backup,
            // Database
            commands::database::export_database,
            commands::database::import_database_backup,
            commands::database::wipe_database,
            // Import
            commands::import::pick_and_preview_excel,
            commands::import::pick_and_parse_file,
            commands::import::commit_import,
            commands::import::update_prices_from_import,
            commands::import::update_products_from_import,
            // Analytics
            commands::analytics::get_housekeeping_report,
            commands::analytics::get_product_analytics,
            commands::analytics::get_top_customers,
            commands::analytics::get_customer_analytics,
            commands::analytics::get_product_purchase_history,
            // Ingredients
            commands::ingredients::get_product_ingredients,
            commands::ingredients::set_product_ingredients,
            commands::ingredients::search_by_ingredients,
            // Astro
            commands::astro::astro_save_config,
            commands::astro::astro_get_config_status,
            commands::astro::astro_test_auth,
            commands::astro::astro_get_customer_status,
            commands::astro::astro_search_customer,
            commands::astro::astro_search_customer_by_name,
            commands::astro::astro_add_customer,
            commands::astro::astro_link_customer,
            commands::astro::astro_queue_sale,
            commands::astro::astro_sync_all_customers,
            commands::astro::astro_get_checkout_loyalty,
            // Transactions
            commands::transactions::search_transactions,
            commands::transactions::void_transaction,
            commands::transactions::remove_transaction_item,
            // Merge
            commands::merge::get_duplicate_products,
            commands::merge::merge_products,
            commands::merge::get_duplicates_by_upc,
            // Thumbnails
            commands::thumbnails::get_thumbnails_dir,
            commands::thumbnails::pick_product_thumbnail,
            commands::thumbnails::import_thumbnails_from_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
