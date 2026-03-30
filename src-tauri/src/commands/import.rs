use crate::commands::products::calculate_cost_per_unit;
use crate::models::NewProduct;
use crate::AppState;
use calamine::{open_workbook_auto, Data, Reader};
use serde::{Deserialize, Serialize};
use tauri::State;

// ── Weight extraction from product names ─────────────────────────────────────

/// Parsed weight result.
struct ExtractedWeight {
    clean_name: String,
    value: String,    // just the number, e.g. "4" or "2.82"
    base_unit: String, // "pounds" or "oz"
}

/// Try to parse a weight token like "4#", "2.2#", "12oz", "5lb", "5lbs".
/// Returns (number_str, base_unit) on success.
fn parse_weight_token(token: &str) -> Option<(&str, &'static str)> {
    let lower = token.to_lowercase();

    let (num_part_len, unit) = if lower.ends_with('#') {
        (token.len() - 1, "pounds")
    } else if lower.ends_with("lbs") {
        (token.len() - 3, "pounds")
    } else if lower.ends_with("lb") {
        (token.len() - 2, "pounds")
    } else if lower.ends_with("oz") {
        (token.len() - 2, "oz")
    } else {
        return None;
    };

    let num_str = &token[..num_part_len];
    let _: f64 = num_str.parse().ok()?; // validate it's a number
    Some((num_str, unit))
}

/// Try to pull a weight suffix from the front or back of the product name.
///
/// Recognised patterns (case-insensitive, decimal-aware):
///   "Product 4#"     → weight "4",    base_unit "pounds"
///   "4# Product"     → weight "4",    base_unit "pounds"
///   "Product 2.2#"   → weight "2.2",  base_unit "pounds"
///   "12oz Product"   → weight "12",   base_unit "oz"
///   "Product 2.82oz" → weight "2.82", base_unit "oz"
///   "5lb Product"    → weight "5",    base_unit "pounds"
///
/// Checks the last token first, then the first token.
/// The cost_per_unit formula (calculate_cost_per_unit) handles lb→oz
/// conversion: price ÷ (weight × 16) for pounds, price ÷ weight for oz.
///
/// Returns None when neither end matches.
fn extract_weight_from_name(name: &str) -> Option<ExtractedWeight> {
    let trimmed = name.trim();

    // Try the last token first
    if let Some(last_space) = trimmed.rfind(char::is_whitespace) {
        let suffix = &trimmed[last_space + 1..];
        let prefix = trimmed[..last_space].trim();
        if !prefix.is_empty() && !suffix.is_empty() {
            if let Some((num_str, unit)) = parse_weight_token(suffix) {
                return Some(ExtractedWeight {
                    clean_name: prefix.to_string(),
                    value: num_str.to_string(),
                    base_unit: unit.to_string(),
                });
            }
        }
    }

    // Try the first token
    if let Some(first_space) = trimmed.find(char::is_whitespace) {
        let prefix = &trimmed[..first_space];
        let rest = trimmed[first_space + 1..].trim();
        if !prefix.is_empty() && !rest.is_empty() {
            if let Some((num_str, unit)) = parse_weight_token(prefix) {
                return Some(ExtractedWeight {
                    clean_name: rest.to_string(),
                    value: num_str.to_string(),
                    base_unit: unit.to_string(),
                });
            }
        }
    }

    None
}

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
    pub ingredients: Option<String>,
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

        // If weight column wasn't mapped or is empty, try extracting from name
        let has_weight = row.weight.as_ref().map_or(false, |w| !w.trim().is_empty());
        let (final_name, extracted_weight, extracted_unit) = if !has_weight {
            match extract_weight_from_name(&name) {
                Some(ew) => (ew.clean_name, Some(ew.value), Some(ew.base_unit)),
                None => (name, None, None),
            }
        } else {
            (name, None, None)
        };

        let product = NewProduct {
            sku: row.sku.filter(|s| !s.trim().is_empty()),
            upc: row.upc.map(|s| scrub_upc(&s)).filter(|s| !s.is_empty()),
            name: final_name,
            description: row.description.filter(|s| !s.trim().is_empty()),
            brand: row.brand.filter(|s| !s.trim().is_empty()),
            flavor: row.flavor.filter(|s| !s.trim().is_empty()),
            weight: row.weight.filter(|s| !s.trim().is_empty()).or(extracted_weight),
            format: row.format.filter(|s| !s.trim().is_empty()),
            category: row.category.filter(|s| !s.trim().is_empty()),
            base_unit: extracted_unit,
            keywords: None,
            thumbnail: None,
            active: 1,
            sale_price,
        };

        let result = sqlx::query(
            "INSERT OR IGNORE INTO products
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
            // Upsert ingredients if provided
            if let Some(ref ing) = row.ingredients {
                let ing = ing.trim();
                if !ing.is_empty() {
                    let _ = sqlx::query(
                        "INSERT INTO product_ingredients (product_id, ingredients)
                         VALUES (?, ?)
                         ON CONFLICT(product_id) DO UPDATE
                         SET ingredients = excluded.ingredients,
                             last_modified = datetime('now')",
                    )
                    .bind(product_id)
                    .bind(ing)
                    .execute(&state.db)
                    .await;
                }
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

        // Try extracting weight from name if weight column wasn't provided
        let has_weight = row.weight.as_ref().map_or(false, |w| !w.trim().is_empty());
        let extracted = if !has_weight {
            row.name.as_deref().and_then(extract_weight_from_name)
        } else {
            None
        };

        // Build SET clauses dynamically — only include fields that are present
        let mut sets: Vec<String> = Vec::new();
        let mut vals: Vec<String> = Vec::new();

        // If we extracted weight from name, use the cleaned name instead
        if let Some(ref ew) = extracted {
            if row.name.is_some() {
                sets.push("name = ?".to_string());
                vals.push(ew.clean_name.clone());
            }
        } else {
            if let Some(v) = &row.name {
                let v = v.trim();
                if !v.is_empty() {
                    sets.push("name = ?".to_string());
                    vals.push(v.to_string());
                }
            }
        }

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

        push_field!(row.sku,         "sku");
        push_field!(row.brand,       "brand");
        push_field!(row.flavor,      "flavor");
        push_field!(row.format,      "format");
        push_field!(row.category,    "category");
        push_field!(row.description, "description");

        // Weight: use extracted value or the mapped column
        if let Some(ref ew) = extracted {
            sets.push("weight = ?".to_string());
            vals.push(ew.value.clone());
            sets.push("base_unit = ?".to_string());
            vals.push(ew.base_unit.clone());
        } else {
            push_field!(row.weight, "weight");
        }

        let sale_price = row.sale_price;
        if let Some(price) = sale_price {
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
            // Recalculate cost_per_unit if we extracted weight
            if let Some(ref ew) = extracted {
                let effective_price: Option<f64> = if let Some(p) = sale_price {
                    Some(p)
                } else {
                    sqlx::query_scalar::<_, f64>(
                        "SELECT sale_price FROM products WHERE upc = ?",
                    )
                    .bind(&upc)
                    .fetch_optional(&state.db)
                    .await
                    .ok()
                    .flatten()
                };

                if let Some(price) = effective_price {
                    if let Some(cost) = calculate_cost_per_unit(
                        price,
                        Some(&ew.value),
                        Some(&ew.base_unit),
                    ) {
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
                }
            }

            // Upsert ingredients if provided
            if let Some(ref ing) = row.ingredients {
                let ing = ing.trim();
                if !ing.is_empty() {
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
                            "INSERT INTO product_ingredients (product_id, ingredients)
                             VALUES (?, ?)
                             ON CONFLICT(product_id) DO UPDATE
                             SET ingredients = excluded.ingredients,
                                 last_modified = datetime('now')",
                        )
                        .bind(pid)
                        .bind(ing)
                        .execute(&state.db)
                        .await;
                    }
                }
            }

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
            upc: cell(idx_upc).map(|s| scrub_upc(&s)).filter(|s| !s.is_empty()),
            sku: cell(idx_sku),
            brand: cell(idx_brand),
            flavor: cell(idx_flavor),
            weight: cell(idx_weight),
            format: cell(idx_format),
            category: cell(idx_category),
            description: cell(idx_description),
            sale_price,
            cost_per_unit,
            ingredients: None,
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
            ingredients: None,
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
