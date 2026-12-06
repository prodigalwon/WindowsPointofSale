# Point of Sale

A desktop point-of-sale and inventory management system built for **Oahu Golf Apparel** (forked from a pet-supply POS), powered by Tauri (Rust + React) with a local SQLite database. Designed for barcode-driven checkout workflows, customer loyalty tracking, and deep inventory analytics — no internet connection required.

Products are modeled for apparel retail: each size/color variant is its own record with its own UPC/SKU, carrying category, gender, size, color, material, and manufacturer style number.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, React Router 7, Tailwind CSS 4, Vite |
| Backend | Tauri 2, Rust, Tokio async runtime |
| Database | SQLite with WAL journaling via sqlx |
| Auth | bcrypt password hashing |
| File import | calamine (Excel/ODS), csv |
| Backups | PowerShell USB drive detection |

---

## Features

### Point of Sale

- USB barcode scanner integration with real-time input capture
- Add items by scanning UPC or manual product selection
- **Configurable sales tax** — percentage set in Admin → Settings, applied to the cart subtotal
- Customer lookup with autocomplete (search by nickname, name, or phone)
- **Loyalty points:** earn 1 point per dollar spent; redeem a reward at 100 points
- Handles **duplicate UPCs** (prompt to choose the right product) and **products without a UPC** (manual selection modal)
- Transaction completion screen with points summary

### Price Lookup

- Scan or search products by UPC, name, brand, size, color, or keyword
- Full product detail cards: brand, category, gender, size, color, material, style number, SKU
- Side-by-side product comparison with differing fields highlighted

### Product Management

- Full CRUD for products with fields: name, brand, category, product type, gender/sex, size, color, material, style number, channel, catalogs, inventory, SKU, UPC, price, keywords, description, thumbnail
- Columns mirror the store's Shopify export: Product, Status, Inventory, Category, Channel, Catalogs, Sex, Product Type, Vendor
- **Inventory tracking** — sales decrement stock; voids and item removals restore it
- **Alphanumeric SKU/UPC** — letters, numbers, and dashes accepted
- Category options: polos, t-shirts, outerwear, bottoms, dresses/skirts, headwear, footwear, gloves, belts, accessories
- Barcode scanner integration in admin for quick product lookup
- Active/inactive flag (soft delete)
- Duplicate product detection and **atomic merge** — reassigns all transaction history and costs to the surviving product

### Customer Management

- Full CRUD: nickname (unique), full name, phone, email
- View and edit loyalty point balances
- Full loyalty event history (earn / redeem / manual adjust)
- Admin manual point adjustment with notes

### Excel / CSV Import

- Supports `.xlsx`, `.xls`, `.ods`, and `.csv`
- **Raw preview** of headers and rows before mapping
- **Auto-detection** of column mappings based on header names (size, color, gender, material, style, cost, …)
- **Gender normalization:** e.g., `"Ladies"` → `womens`
- **Price parsing:** strips `$`, commas, and other formatting
- Wholesale cost column imported into `product_costs`
- Preview parsed rows before committing
- Separate **price update mode** — updates prices on existing products without touching other fields

### Inventory Housekeeping

- Per-product activity report with:
  - Last sale timestamp (all-time)
  - Last price lookup timestamp (all-time)
  - Units sold in a configurable time window
  - Price lookup count in a configurable time window
- Time window filtering: days, weeks, months, years
- Status categories: never sold, scanned but not sold, both, neither
- Identify slow-moving or obsolete stock at a glance

### Analytics & Reporting

**Sales Analytics**
- Daily chart of units sold, transaction count, and price lookups
- Automatic aggregation by day / week / month based on selected window

**Customer Analytics**
- Top customers leaderboard ranked by total spend
- Per-customer summary: visit count, total spend, average spend per visit
- Customer spending/visit timeline with daily data points

**Promo Discount Optimizer**
- Models a multi-buy discount (e.g. "buy 2+ polos, X% off") from real sales in a selected period
- Plots projected profit and revenue across the 0–60% discount range and marks the profit peak
- Adjustable assumptions: customer responsiveness (price elasticity), promo participation, assumed margin for products missing cost data

### Store Sync (vendor-agnostic)

- Admin → Sync tab links an e-commerce platform; **Shopify is the first connector**
- Pull the Shopify catalog into the POS: title, vendor, product type, status, tags, price, barcode, SKU, inventory, and Size/Color/Material variant options
- Matching by provider ID → SKU → barcode, so repeat pulls update rather than duplicate
- Provider-agnostic schema (`sync_config`, `product_external_ids`, `sync_log`) — the POS is the source of truth and can be re-pointed at another vendor later without touching catalog or sales data

### Transaction Management

- Search transactions by ID, customer name, or date
- Full detail view: line items, prices, tax, total, points earned/redeemed, void status
- **Void transactions** (non-destructive soft delete)
- **Remove individual line items** from a transaction

### Backup & Data Safety

- **Scheduled daily backup at 6 PM** — automatically detects and writes to the last-used USB drive
- **Manual backup** — detect all connected removable drives, show label and free space, choose destination
- Preferred drive memory (persisted in `admin_config`)
- Retry and format-and-retry options for problem drives
- `BackupAlert` component shows backup status notifications in the UI

### Database Management

- Export the SQLite database as a file
- Restore from a backup file (full database import)
- Full database wipe / factory reset

### Admin Panel

- **bcrypt-hashed password** protection for all admin features
- First-time logon indicator on fresh installs
- Change password at any time
- Tab-based navigation covering all management features

---

## Data Architecture

### Database Schema

| Table | Purpose |
|---|---|
| `products` | Apparel catalog (category, gender, size, color, material, style) with soft-delete (`active` flag) |
| `product_costs` | Wholesale cost per product |
| `customers` | Customer profiles with loyalty balance |
| `loyalty_events` | Append-only loyalty history (earn / redeem / adjust) |
| `transactions` | Sale records with void flag |
| `transaction_items` | Line items per transaction |
| `product_activity_log` | Append-only event log for all product interactions |
| `admin_config` | Single-row config (password hash, preferred backup drive, sales tax rate) |
| `sync_config` | Single-row e-commerce connection (provider, store domain, access token) |
| `product_external_ids` | Maps local products to a provider's IDs (one row per product × provider) |
| `sync_log` | Append-only history of sync runs |

### Data Management Highlights

- **SQLite with WAL** — Write-Ahead Logging for concurrency safety and crash recovery
- **Foreign key constraints** enforced at the connection level
- **Append-only event log** — `product_activity_log` records every creation, modification, price lookup, and purchase, enabling full historical analytics without data loss
- **ACID transactions** — sale submission, product merges, and transaction voids are fully atomic
- **Soft deletes** — products and transactions are flagged inactive/voided rather than removed, preserving history
- **ISO-8601 UTC timestamps** throughout
- **Indexed queries** — activity log indexed on `(product_id)`, `(event_type, created_at)`, and `(created_at)` for fast analytics

### Storage Location

```
Windows: C:\Users\<user>\AppData\Roaming\com.oahugolfapparel.pos\golf_pos.db
```

No cloud sync. All data is local. Backups are file-based (USB or exported `.db` file).

---

## Application Screens

| Screen | Route | Description |
|---|---|---|
| Home | `/` | Logo, status indicator, navigation to the two main modes |
| Sale | `/sale` | Full checkout flow with barcode scanner and loyalty |
| Price Lookup | `/price-lookup` | Product info and side-by-side comparison |
| Admin | `/admin` | Password-gated management panel with all tabs |

### Admin Panel Tabs

1. **Products** — CRUD, barcode scanner, copy product
2. **Customers** — CRUD, loyalty balance, loyalty history
3. **Transactions** — Search, void, remove items
4. **Import** — Excel/CSV wizard with preview and column mapping
5. **Sync** — Link Shopify (or a future platform), pull the catalog, view sync history
6. **Duplicates** — Find and merge duplicate UPC products
7. **Housekeeping** — Inventory activity report with time-window filters
8. **Analytics** — Sales trends, top customers, promo discount optimizer
9. **Settings** — Sales tax rate
10. **Database** — Export, import, wipe
11. **Change Password** — Update admin password

---

## Development

```bash
# Install frontend dependencies
npm install

# Start development server (Tauri + Vite hot reload)
npm run tauri dev

# Production build
npm run tauri build
```

**Requirements:** Node.js, Rust toolchain, Tauri CLI v2

Window size: 1280×800 (minimum 900×600)
App identifier: `com.oahugolfapparel.pos`
