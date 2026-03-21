use crate::commands::products::calculate_cost_per_unit;
use crate::models::NewProduct;
use crate::AppState;
use calamine::{open_workbook_auto, Data, Reader};
use serde::{Deserialize, Serialize};
use tauri::State;

/// Raw sheet data returned to the frontend before any column mapping.
/// Headers keep their original casing from the spreadsheet.
#[derive(Debug, Serialize)]
pub struct RawSheetData {
    pub headers: Vec<String>,
    /// All data rows as string arrays — parallel to `headers`.
    pub rows: Vec<Vec<String>>,
    pub total_rows: usize,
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

    let mut workbook =
        open_workbook_auto(&path).map_err(|e| format!("Failed to open file: {e}"))?;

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
        None => {
            return Ok(Some(RawSheetData {
                headers: vec![],
                rows: vec![],
                total_rows: 0,
            }))
        }
    };

    let rows: Vec<Vec<String>> = iter
        .map(|row| row.iter().map(|c| c.to_string().trim().to_string()).collect())
        .filter(|row: &Vec<String>| row.iter().any(|c| !c.is_empty()))
        .collect();

    let total_rows = rows.len();
    Ok(Some(RawSheetData { headers, rows, total_rows }))
}

/// A single row of parsed import data returned to the frontend for preview.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ImportRow {
    pub name: Option<String>,
    pub upc: Option<String>,
    pub sku: Option<String>,
    pub brand: Option<String>,
    pub flavor: Option<String>,
    pub weight: Option<String>,
    pub format: Option<String>,
    pub category: Option<String>,
    pub description: Option<String>,
    pub sale_price: Option<f64>,
    pub cost_per_unit: Option<f64>,
}

/// Open a native Windows file picker and parse the selected file.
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
        "xlsx" | "xls" | "ods" => parse_excel(&path),
        "csv" => parse_csv(&path),
        "pdf" => parse_pdf(&path),
        _ => Err(format!("Unsupported file type: .{}", ext)),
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

        let sale_price = row.sale_price.unwrap_or(0.0);

        let product = NewProduct {
            sku: row.sku.filter(|s| !s.trim().is_empty()),
            upc: row.upc.filter(|s| !s.trim().is_empty()),
            name,
            description: row.description.filter(|s| !s.trim().is_empty()),
            brand: row.brand.filter(|s| !s.trim().is_empty()),
            flavor: row.flavor.filter(|s| !s.trim().is_empty()),
            weight: row.weight.filter(|s| !s.trim().is_empty()),
            format: row.format.filter(|s| !s.trim().is_empty()),
            category: row.category.filter(|s| !s.trim().is_empty()),
            base_unit: None,
            keywords: None,
            thumbnail: None,
            active: 1,
            sale_price,
        };

        let result = sqlx::query(
            "INSERT INTO products
             (sku, upc, name, description, brand, flavor, weight, format, category, sale_price)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&product.sku)
        .bind(&product.upc)
        .bind(&product.name)
        .bind(&product.description)
        .bind(&product.brand)
        .bind(&product.flavor)
        .bind(&product.weight)
        .bind(&product.format)
        .bind(&product.category)
        .bind(product.sale_price)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

        let product_id = result.last_insert_rowid();

        if result.rows_affected() > 0 {
            if let Some(cost) = calculate_cost_per_unit(
                product.sale_price,
                product.weight.as_deref(),
                product.base_unit.as_deref(),
            ) {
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
        let Some(upc) = &row.upc else { continue };
        let Some(price) = row.sale_price else { continue };

        let result = sqlx::query(
            "UPDATE products SET sale_price=?, last_modified=datetime('now') WHERE upc=?",
        )
        .bind(price)
        .bind(upc)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;

        if result.rows_affected() > 0 {
            updated += 1;
        }
    }

    Ok(updated)
}

// ── PARSERS ──────────────────────────────────────────────────────────────────

fn parse_excel(path: &std::path::Path) -> Result<Vec<ImportRow>, String> {
    let mut workbook =
        open_workbook_auto(path).map_err(|e| format!("Failed to open file: {e}"))?;

    let sheet_names = workbook.sheet_names().to_vec();
    let sheet_name = sheet_names
        .first()
        .ok_or("No sheets found in workbook")?
        .clone();

    let sheet = workbook
        .worksheet_range(&sheet_name)
        .map_err(|e| format!("Failed to read sheet: {e}"))?;

    let mut rows_iter = sheet.rows();

    // First row = headers
    let headers: Vec<String> = match rows_iter.next() {
        Some(row) => row
            .iter()
            .map(|c| c.to_string().trim().to_lowercase())
            .collect(),
        None => return Ok(vec![]),
    };

    let col = |names: &[&str]| -> Option<usize> {
        names.iter().find_map(|n| {
            headers
                .iter()
                .position(|h| h.contains(n))
        })
    };

    // Map header columns to our fields — flexible matching
    let idx_name        = col(&["product name", "name", "item name", "item", "product"]);
    let idx_upc         = col(&["upc", "barcode", "ean", "upc code", "bar code"]);
    let idx_sku         = col(&["sku", "item #", "item number", "sku #", "item no"]);
    let idx_brand       = col(&["brand", "manufacturer", "vendor", "mfr"]);
    let idx_flavor      = col(&["flavor", "flavour", "variety", "scent"]);
    let idx_weight      = col(&["weight", "size", "oz", "lbs", "net wt"]);
    let idx_format      = col(&["format", "form", "type", "product type"]);
    let idx_category    = col(&["category", "cat", "dept", "department", "section"]);
    let idx_description = col(&["description", "desc", "detail", "notes"]);
    let idx_sale_price  = col(&["sale price", "retail", "retail price", "price", "msrp", "srp"]);
    let idx_cost        = col(&["cost", "unit cost", "cost per unit", "wholesale", "dealer"]);

    let mut results = Vec::new();

    for row in rows_iter {
        let cell = |idx: Option<usize>| -> Option<String> {
            idx.and_then(|i| row.get(i))
                .map(|c| c.to_string().trim().to_string())
                .filter(|s| !s.is_empty() && s != "N/A" && s != "-")
        };

        let parse_price = |c: &Data| -> Option<f64> {
            match c {
                Data::Float(f) => Some(*f),
                Data::Int(n) => Some(*n as f64),
                Data::String(s) => s.replace(['$', ',', ' '], "").parse::<f64>().ok(),
                _ => None,
            }
        };

        let sale_price = idx_sale_price
            .and_then(|i| row.get(i))
            .and_then(parse_price);

        let cost_per_unit = idx_cost
            .and_then(|i| row.get(i))
            .and_then(parse_price);

        // Skip completely empty rows
        if cell(idx_name).is_none() && cell(idx_upc).is_none() {
            continue;
        }

        results.push(ImportRow {
            name: cell(idx_name),
            upc: cell(idx_upc),
            sku: cell(idx_sku),
            brand: cell(idx_brand),
            flavor: cell(idx_flavor),
            weight: cell(idx_weight),
            format: cell(idx_format),
            category: cell(idx_category),
            description: cell(idx_description),
            sale_price,
            cost_per_unit,
        });
    }

    Ok(results)
}

fn parse_csv(path: &std::path::Path) -> Result<Vec<ImportRow>, String> {
    // Treat CSV as a single-sheet Excel via calamine
    parse_excel(path)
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
            flavor: None,
            weight: extract_weight_from_line(line),
            format: None,
            category: None,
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

fn extract_weight_from_line(line: &str) -> Option<String> {
    let lower = line.to_lowercase();
    for token in lower.split_whitespace() {
        if token.ends_with("oz") || token.ends_with("lb") || token.ends_with("lbs") || token.ends_with("kg") {
            return Some(token.to_string());
        }
    }
    // Also check "X oz" / "X lb" patterns (two tokens)
    let words: Vec<&str> = lower.split_whitespace().collect();
    for i in 0..words.len().saturating_sub(1) {
        if words[i].parse::<f64>().is_ok()
            && matches!(words[i + 1], "oz" | "lb" | "lbs" | "kg" | "g")
        {
            return Some(format!("{} {}", words[i], words[i + 1]));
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
