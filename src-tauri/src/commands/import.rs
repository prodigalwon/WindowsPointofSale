use crate::models::NewProduct;
use crate::AppState;
use calamine::{open_workbook_auto, Reader};
use serde::{Deserialize, Serialize};
use tauri::State;

/// Strip all non-digit characters from a UPC string.
fn scrub_upc(raw: &str) -> String {
    raw.chars().filter(|c| c.is_ascii_digit()).collect()
}

// ── Sheet preview types ──────────────────────────────────────────────────────

/// Raw sheet data returned to the frontend before any column mapping.
/// Headers keep their original casing from the spreadsheet.
#[derive(Debug, Serialize)]
pub struct RawSheetData {
    pub headers: Vec<String>,
    /// All data rows as string arrays — parallel to `headers`.
    pub rows: Vec<Vec<String>>,
    pub total_rows: usize,
}

/// Read an Excel/ODS workbook's first sheet into (headers, rows) of strings.
fn load_sheet_calamine(path: &std::path::Path) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
    let mut workbook =
        open_workbook_auto(path).map_err(|e| format!("Failed to open file: {e}"))?;

    let sheet_name = workbook
        .sheet_names()
        .first()
        .ok_or("No sheets found in workbook")?
        .clone();

    let sheet = workbook
        .worksheet_range(&sheet_name)
        .map_err(|e| format!("Failed to read sheet: {e}"))?;

    let mut iter = sheet.rows();
    let headers: Vec<String> = match iter.next() {
        Some(row) => row.iter().map(|c| c.to_string().trim().to_string()).collect(),
        None => return Ok((vec![], vec![])),
    };
    let rows: Vec<Vec<String>> = iter
        .map(|row| row.iter().map(|c| c.to_string().trim().to_string()).collect())
        .filter(|row: &Vec<String>| row.iter().any(|c| !c.is_empty()))
        .collect();
    Ok((headers, rows))
}

/// Read a CSV file into (headers, rows) of strings.
/// calamine does NOT handle CSV — this uses a real CSV parser, so quoted
/// fields, embedded commas, and a UTF-8 BOM (Shopify exports) all work.
fn load_sheet_csv(path: &std::path::Path) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .from_path(path)
        .map_err(|e| format!("Failed to open CSV: {e}"))?;

    let mut all: Vec<Vec<String>> = Vec::new();
    for rec in reader.records() {
        let rec = rec.map_err(|e| format!("Failed to read CSV row: {e}"))?;
        all.push(rec.iter().map(|c| c.trim().to_string()).collect());
    }

    let mut iter = all.into_iter();
    let mut headers = match iter.next() {
        Some(h) => h,
        None => return Ok((vec![], vec![])),
    };
    // Strip a UTF-8 BOM from the first header cell if present
    if let Some(first) = headers.first_mut() {
        if let Some(stripped) = first.strip_prefix('\u{feff}') {
            *first = stripped.to_string();
        }
    }
    let rows: Vec<Vec<String>> = iter
        .filter(|row| row.iter().any(|c| !c.is_empty()))
        .collect();
    Ok((headers, rows))
}

/// Load any supported sheet by extension. An unknown or missing extension
/// (seen with some macOS file pickers / renamed exports) falls back to trying
/// CSV, then Excel, instead of refusing the file outright.
fn load_sheet(path: &std::path::Path) -> Result<(Vec<String>, Vec<Vec<String>>), String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    match ext.as_str() {
        "csv" | "tsv" | "txt" => load_sheet_csv(path),
        "xlsx" | "xls" | "ods" | "xlsm" => load_sheet_calamine(path),
        _ => load_sheet_csv(path).or_else(|csv_err| {
            load_sheet_calamine(path).map_err(|xl_err| {
                format!(
                    "Could not read this file as CSV ({csv_err}) or as a spreadsheet ({xl_err}). \
                     Supported formats: .csv, .xlsx, .xls, .ods"
                )
            })
        }),
    }
}

/// Opens a native file picker, reads the first sheet, and returns the raw
/// headers + rows so the frontend can do its own column mapping.
#[tauri::command]
pub async fn pick_and_preview_excel() -> Result<Option<RawSheetData>, String> {
    let path = rfd::FileDialog::new()
        .set_title("Select Product Spreadsheet")
        .add_filter("Spreadsheet", &["xlsx", "xls", "ods", "csv"])
        .pick_file();

    let path = match path {
        Some(p) => p,
        None => return Ok(None),
    };

    let (headers, rows) = load_sheet(&path)?;
    let total_rows = rows.len();
    Ok(Some(RawSheetData { headers, rows, total_rows }))
}

/// A single row of parsed import data returned to the frontend for preview.
/// Field names line up with the store's Shopify export headers where one
/// exists: name=Product, status=Status, inventory=Inventory, category=Category,
/// channel=Channel, catalogs=Catalogs, gender=Sex, product_type=Product Type,
/// brand=Vendor.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ImportRow {
    pub name: Option<String>,
    pub upc: Option<String>,
    pub sku: Option<String>,
    pub brand: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub product_type: Option<String>,
    pub gender: Option<String>,
    pub size: Option<String>,
    pub color: Option<String>,
    pub material: Option<String>,
    pub style: Option<String>,
    #[serde(default)]
    pub channel: Option<String>,
    #[serde(default)]
    pub catalogs: Option<String>,
    #[serde(default)]
    pub inventory: Option<i64>,
    /// Raw status string from the sheet (e.g. Shopify "active" / "draft" / "archived").
    #[serde(default)]
    pub status: Option<String>,
    pub description: Option<String>,
    pub sale_price: Option<f64>,
    pub cost_per_unit: Option<f64>,
}

/// Shopify-style status string → active flag. Unknown/missing → active.
fn status_to_active(status: &Option<String>) -> i64 {
    match status.as_deref().map(|s| s.trim().to_lowercase()) {
        Some(s) if s == "draft" || s == "archived" || s == "inactive" || s == "0" => 0,
        _ => 1,
    }
}

/// Open a native file picker and parse the selected file.
/// Returns parsed rows for the frontend to preview before committing.
#[tauri::command]
pub async fn pick_and_parse_file() -> Result<Vec<ImportRow>, String> {
    let path = rfd::FileDialog::new()
        .set_title("Select Price Sheet or Product List")
        .add_filter("Spreadsheet / PDF", &["xlsx", "xls", "ods", "csv", "pdf"])
        .pick_file();

    let path = match path {
        Some(p) => p,
        None => return Ok(vec![]), // user cancelled
    };

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    match ext.as_str() {
        "pdf" => parse_pdf(&path),
        _ => {
            let (headers, rows) = load_sheet(&path)?;
            Ok(map_string_rows(&headers, &rows))
        }
    }
}

/// Commit a previewed set of import rows into the products database.
/// Rows with no name are skipped.
#[tauri::command]
pub async fn commit_import(
    rows: Vec<ImportRow>,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let mut inserted = 0;

    for row in rows {
        let name = match &row.name {
            Some(n) if !n.trim().is_empty() => n.trim().to_string(),
            _ => continue,
        };

        let product = NewProduct {
            sku: row.sku.filter(|s| !s.trim().is_empty()),
            upc: row.upc.map(|s| scrub_upc(&s)).filter(|s| !s.is_empty()),
            name,
            description: row.description.filter(|s| !s.trim().is_empty()),
            brand: row.brand.filter(|s| !s.trim().is_empty()),
            category: row.category.filter(|s| !s.trim().is_empty()),
            product_type: row.product_type.filter(|s| !s.trim().is_empty()),
            gender: row.gender.filter(|s| !s.trim().is_empty()),
            size: row.size.filter(|s| !s.trim().is_empty()),
            color: row.color.filter(|s| !s.trim().is_empty()),
            material: row.material.filter(|s| !s.trim().is_empty()),
            style: row.style.filter(|s| !s.trim().is_empty()),
            channel: row.channel.filter(|s| !s.trim().is_empty()),
            catalogs: row.catalogs.filter(|s| !s.trim().is_empty()),
            inventory: row.inventory.unwrap_or(0),
            keywords: None,
            thumbnail: None,
            active: status_to_active(&row.status),
            sale_price: row.sale_price.unwrap_or(0.0),
        };

        let result = sqlx::query(
            "INSERT OR IGNORE INTO products
             (sku, upc, name, description, brand, category, product_type, gender, size, color,
              material, style, channel, catalogs, inventory, active, sale_price)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&product.sku)
        .bind(&product.upc)
        .bind(&product.name)
        .bind(&product.description)
        .bind(&product.brand)
        .bind(&product.category)
        .bind(&product.product_type)
        .bind(&product.gender)
        .bind(&product.size)
        .bind(&product.color)
        .bind(&product.material)
        .bind(&product.style)
        .bind(&product.channel)
        .bind(&product.catalogs)
        .bind(product.inventory)
        .bind(product.active)
        .bind(product.sale_price)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

        let product_id = result.last_insert_rowid();

        if result.rows_affected() > 0 {
            // Store wholesale cost if the sheet provided one
            if let Some(cost) = row.cost_per_unit {
                let _ = sqlx::query(
                    "INSERT OR IGNORE INTO product_costs (product_id, cost_per_unit) VALUES (?, ?)",
                )
                .bind(product_id)
                .bind(cost)
                .execute(&state.db)
                .await;
            }
            inserted += 1;
        }
    }

    Ok(inserted)
}

/// Update sale prices for existing products by UPC match.
/// Used when importing a price-only update sheet.
#[tauri::command]
pub async fn update_prices_from_import(
    rows: Vec<ImportRow>,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let mut updated = 0;

    for row in rows {
        let Some(raw_upc) = &row.upc else { continue };
        let upc = scrub_upc(raw_upc);
        if upc.is_empty() { continue; }
        let Some(price) = row.sale_price else { continue };

        let result = sqlx::query(
            "UPDATE products SET sale_price=?, last_modified=datetime('now') WHERE upc=?",
        )
        .bind(price)
        .bind(&upc)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

        if result.rows_affected() > 0 {
            updated += 1;
        }
    }

    Ok(updated)
}

/// Correct/update existing product records by UPC match.
/// Every field present in the row (except UPC itself) is overwritten.
/// Rows without a UPC are skipped. Returns the number of records updated.
#[tauri::command]
pub async fn update_products_from_import(
    rows: Vec<ImportRow>,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let mut updated = 0;

    for row in rows {
        let Some(raw_upc) = &row.upc else { continue };
        let upc = scrub_upc(raw_upc);
        if upc.is_empty() { continue; }

        // Build SET clauses dynamically — only include fields that are present
        let mut sets: Vec<String> = Vec::new();
        let mut vals: Vec<String> = Vec::new();

        macro_rules! push_field {
            ($field:expr, $col:literal) => {
                if let Some(v) = &$field {
                    let v = v.trim();
                    if !v.is_empty() {
                        sets.push(format!("{} = ?", $col));
                        vals.push(v.to_string());
                    }
                }
            };
        }

        push_field!(row.name,         "name");
        push_field!(row.sku,          "sku");
        push_field!(row.brand,        "brand");
        push_field!(row.category,     "category");
        push_field!(row.product_type, "product_type");
        push_field!(row.gender,       "gender");
        push_field!(row.size,         "size");
        push_field!(row.color,        "color");
        push_field!(row.material,     "material");
        push_field!(row.style,        "style");
        push_field!(row.channel,      "channel");
        push_field!(row.catalogs,     "catalogs");
        push_field!(row.description,  "description");

        if let Some(inv) = row.inventory {
            sets.push("inventory = ?".to_string());
            vals.push(inv.to_string());
        }
        if row.status.as_ref().map_or(false, |s| !s.trim().is_empty()) {
            sets.push("active = ?".to_string());
            vals.push(status_to_active(&row.status).to_string());
        }
        if let Some(price) = row.sale_price {
            sets.push("sale_price = ?".to_string());
            vals.push(price.to_string());
        }

        if sets.is_empty() { continue; }

        sets.push("last_modified = datetime('now')".to_string());

        let sql = format!("UPDATE OR IGNORE products SET {} WHERE upc = ?", sets.join(", "));

        let mut query = sqlx::query(&sql);
        for v in &vals {
            query = query.bind(v);
        }
        query = query.bind(&upc);

        let result = query.execute(&state.db).await.map_err(|e| e.to_string())?;
        if result.rows_affected() > 0 {
            // Upsert wholesale cost if the sheet provided one
            if let Some(cost) = row.cost_per_unit {
                let product_id: Option<i64> = sqlx::query_scalar(
                    "SELECT id FROM products WHERE upc = ?",
                )
                .bind(&upc)
                .fetch_optional(&state.db)
                .await
                .ok()
                .flatten();

                if let Some(pid) = product_id {
                    let _ = sqlx::query(
                        "DELETE FROM product_costs WHERE product_id = ?",
                    )
                    .bind(pid)
                    .execute(&state.db)
                    .await;
                    let _ = sqlx::query(
                        "INSERT INTO product_costs (product_id, cost_per_unit) VALUES (?, ?)",
                    )
                    .bind(pid)
                    .bind(cost)
                    .execute(&state.db)
                    .await;
                }
            }

            updated += 1;
        }
    }

    Ok(updated)
}

// ── PARSERS ──────────────────────────────────────────────────────────────────

/// Map raw string rows (from CSV or a spreadsheet) onto ImportRows using
/// flexible header matching.
fn map_string_rows(raw_headers: &[String], rows: &[Vec<String>]) -> Vec<ImportRow> {
    let headers: Vec<String> = raw_headers.iter().map(|h| h.trim().to_lowercase()).collect();

    let col = |names: &[&str]| -> Option<usize> {
        names.iter().find_map(|n| {
            headers
                .iter()
                .position(|h| h.contains(n))
        })
    };

    // Map header columns to our fields — flexible matching.
    // "product type" is checked before "name"'s bare "product" pattern, and
    // "catalogs" before "category", so Shopify exports map unambiguously.
    let idx_product_type = col(&["product type", "prod type", "item type"]);
    // Bare "product" must not capture a "Product Type" column
    let idx_name = col(&["product name", "title", "name", "item name", "item"])
        .or_else(|| headers.iter().position(|h| h.contains("product") && !h.contains("type")));
    let idx_upc         = col(&["upc", "barcode", "ean", "upc code", "bar code"]);
    let idx_sku         = col(&["sku", "item #", "item number", "sku #", "item no"]);
    let idx_brand       = col(&["brand", "manufacturer", "vendor", "mfr"]);
    let idx_catalogs    = col(&["catalogs", "catalog"]);
    let idx_category    = col(&["category", "dept", "department", "section"]);
    let idx_channel     = col(&["channel"]);
    let idx_gender      = col(&["gender", "sex", "mens/womens", "men/women"]);
    let idx_size        = col(&["size", "sz"]);
    let idx_color       = col(&["color", "colour", "colorway"]);
    let idx_material    = col(&["material", "fabric", "composition"]);
    let idx_style       = col(&["style", "style #", "style number", "style no", "fit"]);
    let idx_inventory   = col(&["inventory", "qty", "quantity", "stock", "on hand"]);
    let idx_status      = col(&["status"]);
    let idx_description = col(&["description", "desc", "detail", "notes"]);
    let idx_sale_price  = col(&["sale price", "retail", "retail price", "price", "msrp", "srp"]);
    let idx_cost        = col(&["cost", "unit cost", "cost per unit", "wholesale", "dealer"]);

    let mut results = Vec::new();

    for row in rows {
        let cell = |idx: Option<usize>| -> Option<String> {
            idx.and_then(|i| row.get(i))
                .map(|c| c.trim().to_string())
                .filter(|s| !s.is_empty() && s != "N/A" && s != "-")
        };

        let parse_price = |idx: Option<usize>| -> Option<f64> {
            cell(idx).and_then(|s| s.replace(['$', ',', ' '], "").parse::<f64>().ok())
        };

        let sale_price    = parse_price(idx_sale_price);
        let cost_per_unit = parse_price(idx_cost);
        let inventory = cell(idx_inventory)
            .and_then(|s| s.replace(',', "").trim().parse::<f64>().ok())
            .map(|f| f as i64);

        // Skip completely empty rows
        if cell(idx_name).is_none() && cell(idx_upc).is_none() {
            continue;
        }

        results.push(ImportRow {
            name: cell(idx_name),
            upc: cell(idx_upc).map(|s| scrub_upc(&s)).filter(|s| !s.is_empty()),
            sku: cell(idx_sku),
            brand: cell(idx_brand),
            category: cell(idx_category),
            product_type: cell(idx_product_type),
            gender: cell(idx_gender),
            size: cell(idx_size),
            color: cell(idx_color),
            material: cell(idx_material),
            style: cell(idx_style),
            channel: cell(idx_channel),
            catalogs: cell(idx_catalogs),
            inventory,
            status: cell(idx_status),
            description: cell(idx_description),
            sale_price,
            cost_per_unit,
        });
    }

    results
}

fn parse_pdf(path: &std::path::Path) -> Result<Vec<ImportRow>, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Failed to read PDF: {e}"))?;
    let text = pdf_extract::extract_text_from_mem(&bytes)
        .map_err(|e| format!("Failed to extract PDF text: {e}"))?;

    let mut rows = Vec::new();

    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }

        // Try to detect a price anywhere on the line: $X.XX or bare X.XX
        let price = extract_price_from_line(line);

        // Try to detect a UPC (12-13 consecutive digits)
        let upc = extract_upc_from_line(line);

        // The "name" is the line with price and UPC tokens stripped out
        let name = clean_name_from_line(line);

        if name.len() < 3 {
            continue; // skip junk lines
        }

        rows.push(ImportRow {
            name: Some(name),
            upc,
            sku: None,
            brand: None,
            category: None,
            product_type: None,
            gender: None,
            size: None,
            color: None,
            material: None,
            style: None,
            channel: None,
            catalogs: None,
            inventory: None,
            status: None,
            description: None,
            sale_price: price,
            cost_per_unit: None,
        });
    }

    Ok(rows)
}

fn extract_price_from_line(line: &str) -> Option<f64> {
    // Match $X.XX or X.XX patterns
    let re_patterns = [
        regex_price(line, '$'),
        regex_price(line, ' '),
    ];
    re_patterns.into_iter().flatten().next()
}

fn regex_price(line: &str, _prefix: char) -> Option<f64> {
    // Simple heuristic: find tokens that look like prices
    for token in line.split_whitespace() {
        let clean = token.trim_start_matches('$').replace(',', "");
        if let Ok(f) = clean.parse::<f64>() {
            if f > 0.0 && f < 10_000.0 && clean.contains('.') {
                return Some(f);
            }
        }
    }
    None
}

fn extract_upc_from_line(line: &str) -> Option<String> {
    for token in line.split_whitespace() {
        let digits: String = token.chars().filter(|c| c.is_ascii_digit()).collect();
        if digits.len() == 12 || digits.len() == 13 {
            return Some(digits);
        }
    }
    None
}

fn clean_name_from_line(line: &str) -> String {
    line.split_whitespace()
        .filter(|t| {
            // strip price tokens
            let clean = t.trim_start_matches('$').replace(',', "");
            if let Ok(f) = clean.parse::<f64>() {
                if f > 0.0 && f < 10_000.0 {
                    return false;
                }
            }
            // strip pure-digit UPC tokens
            let digits: String = t.chars().filter(|c| c.is_ascii_digit()).collect();
            if digits.len() >= 10 {
                return false;
            }
            true
        })
        .collect::<Vec<_>>()
        .join(" ")
}
