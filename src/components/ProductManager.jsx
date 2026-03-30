import { useState, useEffect, useRef, useCallback } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";

// ── ComboBox — free-text input with dropdown suggestions ─────────────────────
function ComboBox({ value, onChange, options, placeholder, hasError }) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);

  // Close when clicking outside
  useEffect(() => {
    function handler(e) {
      if (!wrapperRef.current?.contains(e.target)) setOpen(false);
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const suggestions = options.filter(
    (o) => !value || o.toLowerCase().includes(value.toLowerCase())
  );

  return (
    <div className="relative" ref={wrapperRef}>
      <input
        type="text"
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        className={`w-full bg-slate-700 border ${
          hasError ? "border-red-500" : "border-slate-600"
        } focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm`}
      />
      {open && suggestions.length > 0 && (
        <ul className="absolute z-30 w-full mt-1 bg-slate-800 border border-slate-600 rounded-lg shadow-xl max-h-52 overflow-y-auto">
          {suggestions.map((opt) => (
            <li
              key={opt}
              onMouseDown={() => { onChange(opt); setOpen(false); }}
              className="px-3 py-2 text-sm text-slate-200 hover:bg-amber-600 cursor-pointer"
            >
              {opt}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const FORMATS = ["canned", "kibble", "freeze_dried", "frozen", "broth", "treat", "leashes_collars", "bottle", "toy", "dehydrated", "topper", "other"];
const CATEGORIES = ["food", "treat", "sundry"];
const BASE_UNITS = ["pounds", "fl_oz", "oz", "each"];

const EMPTY_FORM = {
  sku: "", upc: "", name: "", description: "", brand: "", flavor: "",
  weight: "", format: "", category: "", base_unit: "", keywords: "", thumbnail: "", active: 1, sale_price: "",
  ingredients: "",
};

/// Resolve a thumbnail value to a renderable src URL.
/// Handles: null/empty → null, old base64 data URLs → pass through, new filenames → asset URL.
function resolveThumbnail(value, dir) {
  if (!value) return null;
  if (value.startsWith("data:")) return value; // legacy base64
  if (!dir) return null;
  return convertFileSrc(dir + "/" + value);
}

export default function ProductManager() {
  const [products, setProducts] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [errors, setErrors] = useState({});
  const [msg, setMsg] = useState(null);
  const [search, setSearch] = useState("");
  // { type: "found" | "new", text: string } — result of last scan
  const [scanStatus, setScanStatus] = useState(null);
  const [copyingFrom, setCopyingFrom] = useState(null); // product name being copied

  const barcodeRef = useRef("");
  const barcodeTimer = useRef(null);
  const formRef = useRef(null);
  const [thumbnailsDir, setThumbnailsDir] = useState("");

  useEffect(() => {
    loadProducts();
    invoke("get_thumbnails_dir").then(setThumbnailsDir).catch(() => {});
  }, []);

  async function loadProducts() {
    try {
      setProducts(await invoke("get_all_products"));
    } catch (_) {}
  }

  // ── Global scanner ────────────────────────────────────────────────────────
  // Fires when no form element is focused. On scan:
  //   • UPC found in DB  → loads that product into the edit form
  //   • UPC not in DB    → clears form, pre-fills the UPC field, shows banner
  const handleKeyDown = useCallback((e) => {
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "Enter") {
      clearTimeout(barcodeTimer.current);
      const scanned = barcodeRef.current.trim();
      barcodeRef.current = "";
      if (scanned.length > 0) handleScanLookup(scanned);
    } else if (e.key.length === 1) {
      barcodeRef.current += e.key;
      clearTimeout(barcodeTimer.current);
      barcodeTimer.current = setTimeout(() => { barcodeRef.current = ""; }, 100);
    }
  }, []); // stable — handleScanLookup only uses stable setters / invoke

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  async function handleScanLookup(upc) {
    setScanStatus(null);
    setSearch(""); // always clear the filter so the product list stays visible
    try {
      const product = await invoke("get_product_by_upc", { upc });
      if (product) {
        startEdit(product);
        setScanStatus({ type: "found", text: `Loaded: ${product.name}` });
      } else {
        // Not in DB — pre-fill UPC so the user can add it immediately
        setEditingId(null);
        setForm({ ...EMPTY_FORM, upc });
        setErrors({});
        setMsg(null);
        setScanStatus({
          type: "new",
          text: `UPC ${upc} not found — fill in the details below to create it.`,
        });
        formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } catch (_) {}
  }

  // ── Manual search-bar lookup (text-typed UPC or name) ────────────────────
  const searchTimer = useRef(null);
  function handleSearchChange(val) {
    setSearch(val);
    // If it looks like a full UPC (all digits, 8–14 chars), auto-load it
    clearTimeout(searchTimer.current);
    if (/^\d{8,14}$/.test(val.trim())) {
      searchTimer.current = setTimeout(() => handleScanLookup(val.trim()), 400);
    }
  }

  // ── Form validation ───────────────────────────────────────────────────────
  function validate() {
    const e = {};
    if (!form.name.trim()) e.name = "Name is required.";
    if (form.sale_price === "" || isNaN(parseFloat(form.sale_price)))
      e.sale_price = "Sale price must be a number.";
    if (form.upc && isNaN(parseInt(form.upc)))
      e.upc = "UPC must be an integer.";
    if (form.sku && isNaN(parseInt(form.sku)))
      e.sku = "SKU must be an integer.";
    return e;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setMsg(null);
    const e2 = validate();
    if (Object.keys(e2).length > 0) { setErrors(e2); return; }
    setErrors({});

    const payload = {
      sku: form.sku ? String(parseInt(form.sku)) : null,
      upc: form.upc ? String(parseInt(form.upc)) : null,
      name: form.name.trim(),
      description: form.description.trim() || null,
      brand: form.brand.trim() || null,
      flavor: form.flavor.trim() || null,
      weight: form.weight.trim() || null,
      format: form.format || null,
      category: form.category || null,
      base_unit: form.base_unit || null,
      keywords: form.keywords.trim() || null,
      thumbnail: form.thumbnail || null,
      active: form.active,
      sale_price: parseFloat(form.sale_price),
    };

    try {
      let productId;
      if (editingId) {
        await invoke("update_product", { id: editingId, product: payload });
        productId = editingId;
        setMsg("Product updated.");
      } else {
        productId = await invoke("create_product", { product: payload });
        setMsg("Product created.");
      }
      if (form.ingredients.trim()) {
        await invoke("set_product_ingredients", {
          productId,
          ingredients: form.ingredients.trim(),
        });
      }
      setForm(EMPTY_FORM);
      setEditingId(null);
      setCopyingFrom(null);
      setScanStatus(null);
      loadProducts();
    } catch (err) {
      setMsg(`Error: ${err}`);
    }
  }

  async function startEdit(p) {
    setEditingId(p.id);
    setErrors({});
    setMsg(null);
    let ingredients = "";
    try {
      ingredients = (await invoke("get_product_ingredients", { productId: p.id })) ?? "";
    } catch (_) {}
    setForm({
      sku: p.sku ?? "",
      upc: p.upc ?? "",
      name: p.name,
      description: p.description ?? "",
      brand: p.brand ?? "",
      flavor: p.flavor ?? "",
      weight: p.weight ?? "",
      format: p.format ?? "",
      category: p.category ?? "",
      base_unit: p.base_unit ?? "",
      keywords: p.keywords ?? "",
      thumbnail: p.thumbnail ?? "",
      active: p.active ?? 1,
      sale_price: String(p.sale_price),
      ingredients,
    });
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function startCopy(p) {
    setEditingId(null);
    setCopyingFrom(p.name);
    setErrors({});
    setMsg(null);
    setScanStatus(null);
    let ingredients = "";
    try {
      ingredients = (await invoke("get_product_ingredients", { productId: p.id })) ?? "";
    } catch (_) {}
    setForm({
      sku: "",           // clear — must be unique
      upc: "",           // clear — user fills in the new barcode
      name: p.name,
      description: p.description ?? "",
      brand: p.brand ?? "",
      flavor: p.flavor ?? "",
      weight: p.weight ?? "",
      format: p.format ?? "",
      category: p.category ?? "",
      base_unit: p.base_unit ?? "",
      keywords: p.keywords ?? "",
      thumbnail: p.thumbnail ?? "",
      active: p.active ?? 1,
      sale_price: String(p.sale_price),
      ingredients,
    });
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function cancelEdit() {
    setEditingId(null);
    setCopyingFrom(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setMsg(null);
    setScanStatus(null);
  }

  async function handleDelete(id) {
    if (!confirm("Delete this product?")) return;
    try {
      await invoke("delete_product", { id });
      if (editingId === id) cancelEdit();
      loadProducts();
    } catch (err) {
      setMsg(`Error: ${err}`);
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  const field = (label, key, type = "text", required = false) => (
    <div className="flex flex-col gap-1">
      <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">
        {label}{required && <span className="text-red-400 ml-1">*</span>}
      </label>
      <input
        type={type}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={`bg-slate-700 border ${errors[key] ? "border-red-500" : "border-slate-600"} focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm`}
      />
      {errors[key] && <p className="text-red-400 text-xs">{errors[key]}</p>}
    </div>
  );

  // Distinct existing values for combobox suggestions
  const distinct = (key) =>
    [...new Set(products.map((p) => p[key]).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" })
    );

  const normalizeUpc = (s) => s.replace(/^0+/, "") || "0";
  const filtered = products.filter((p) => {
    const q = search.toLowerCase();
    return (
      (p.name ?? "").toLowerCase().includes(q) ||
      (p.brand ?? "").toLowerCase().includes(q) ||
      (p.flavor ?? "").toLowerCase().includes(q) ||
      (p.weight ?? "").toLowerCase().includes(q) ||
      (p.format ?? "").toLowerCase().includes(q) ||
      (p.category ?? "").toLowerCase().includes(q) ||
      (p.description ?? "").toLowerCase().includes(q) ||
      (p.keywords ?? "").toLowerCase().includes(q) ||
      (p.sku ?? "").toLowerCase().includes(q) ||
      (p.upc ?? "").includes(search) ||
      normalizeUpc(p.upc ?? "").includes(normalizeUpc(search))
    );
  });

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="p-8 space-y-6">

      {/* ── Scan / search bar ── */}
      <div className="bg-slate-800/60 border border-slate-700 rounded-2xl px-6 py-5 space-y-3">
        <div className="flex items-center gap-3">
          {/* barcode icon */}
          <svg className="w-5 h-5 text-amber-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
              d="M4 7V5a1 1 0 011-1h2M4 17v2a1 1 0 001 1h2m10-16h2a1 1 0 011 1v2m0 10v2a1 1 0 01-1 1h-2
                 M7 8v8M10 8v8M13 8v8M16 8v8" />
          </svg>
          <p className="text-sm font-semibold text-slate-300">Find or Load a Product</p>
        </div>

        <div className="flex gap-3">
          <input
            type="text"
            value={search}
            onChange={(e) => handleSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && search.trim().length > 0) {
                clearTimeout(searchTimer.current);
                const val = search.trim();
                setSearch("");
                handleScanLookup(val);
              }
            }}
            placeholder="Type name, brand, or UPC — or scan a barcode while this is focused"
            className="flex-1 bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none text-sm"
          />
          {search && (
            <button
              onClick={() => { setSearch(""); clearTimeout(searchTimer.current); }}
              className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-xl text-sm font-semibold transition"
            >
              Clear
            </button>
          )}
        </div>

        <p className="text-slate-500 text-xs">
          Scan any barcode when <span className="text-slate-400">no field is focused</span> — the product loads automatically.
          Typing a full UPC (8–14 digits) also triggers a lookup.
        </p>
      </div>

      {/* ── Scan result banner ── */}
      {scanStatus && (
        <div className={`flex items-center justify-between rounded-xl px-5 py-3 text-sm font-semibold ${
          scanStatus.type === "found"
            ? "bg-green-500/10 border border-green-500 text-green-300"
            : "bg-amber-500/10 border border-amber-500 text-amber-300"
        }`}>
          <span>{scanStatus.type === "found" ? "✓ " : "→ "}{scanStatus.text}</span>
          <button onClick={() => setScanStatus(null)} className="ml-4 text-slate-400 hover:text-white transition text-base leading-none">✕</button>
        </div>
      )}

      {/* ── Product form ── */}
      <div className="bg-slate-800 rounded-2xl p-6" ref={formRef}>
        <h3 className="text-lg font-bold text-amber-400 mb-5">
          {editingId ? "Edit Product" : copyingFrom ? `Copy of "${copyingFrom}"` : "Add New Product"}
        </h3>

        <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-4">
          {field("Product Name", "name", "text", true)}

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Brand</label>
            <ComboBox
              value={form.brand}
              onChange={(v) => setForm((f) => ({ ...f, brand: v }))}
              options={distinct("brand")}
              placeholder="Type or select…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Flavor</label>
            <ComboBox
              value={form.flavor}
              onChange={(v) => setForm((f) => ({ ...f, flavor: v }))}
              options={distinct("flavor")}
              placeholder="Type or select…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Weight</label>
            <ComboBox
              value={form.weight}
              onChange={(v) => setForm((f) => ({ ...f, weight: v }))}
              options={distinct("weight")}
              placeholder="e.g. 12, 5.5…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Base Unit</label>
            <select
              value={form.base_unit}
              onChange={(e) => setForm((f) => ({ ...f, base_unit: e.target.value }))}
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm"
            >
              <option value="">— Select —</option>
              {BASE_UNITS.map((u) => <option key={u} value={u}>{u.replace(/_/g, " ")}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Format</label>
            <select
              value={form.format}
              onChange={(e) => setForm((f) => ({ ...f, format: e.target.value }))}
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm"
            >
              <option value="">— Select —</option>
              {FORMATS.map((f) => <option key={f} value={f}>{f.replace(/_/g, " ")}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Category</label>
            <select
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm"
            >
              <option value="">— Select —</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          {/* Active / Inactive toggle */}
          <div className="flex flex-col gap-1 justify-center">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Status</label>
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, active: f.active ? 0 : 1 }))}
              className={`flex items-center gap-3 px-4 py-2 rounded-lg border font-semibold text-sm transition ${
                form.active
                  ? "bg-green-500/20 border-green-500 text-green-300"
                  : "bg-slate-700 border-slate-600 text-slate-400"
              }`}
            >
              <span className={`w-3 h-3 rounded-full ${form.active ? "bg-green-400" : "bg-slate-500"}`} />
              {form.active ? "Active" : "Inactive"}
            </button>
          </div>

          {/* UPC — scanner-aware: Enter is blocked so scanner doesn't submit the form */}
          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">
              UPC
              <span className="text-slate-500 normal-case font-normal ml-2">— click field, then scan</span>
            </label>
            <input
              type="text"
              value={form.upc}
              onChange={(e) => setForm((f) => ({ ...f, upc: e.target.value }))}
              onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
              placeholder="Click here, then scan barcode…"
              className={`bg-slate-700 border ${errors.upc ? "border-red-500" : "border-slate-600"} focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm`}
            />
            {errors.upc && <p className="text-red-400 text-xs">{errors.upc}</p>}
          </div>

          {field("SKU (integer)", "sku")}
          {field("Sale Price ($)", "sale_price", "text", true)}

          {/* Cost per oz — read-only, auto-calculated */}
          {(() => {
            const price = parseFloat(form.sale_price);
            if (!form.base_unit || isNaN(price)) return null;
            let label, value;
            if (form.base_unit === "each") {
              label = "Cost per Unit (auto)";
              value = `$${price.toFixed(4)}`;
            } else if (form.base_unit === "fl_oz") {
              const w = parseFloat(form.weight);
              label = "Cost per fl oz (auto)";
              value = (!isNaN(w) && w > 0) ? `$${(price / w).toFixed(4)}` : "— enter weight above";
            } else {
              // "oz" or "pounds" — always show cost per oz
              const w = parseFloat(form.weight);
              const oz = form.base_unit === "pounds" ? w * 16 : w;
              label = "Cost per oz (auto)";
              value = (!isNaN(oz) && oz > 0) ? `$${(price / oz).toFixed(4)}` : "— enter weight above";
            }
            return (
              <div className="flex flex-col gap-1">
                <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">{label}</label>
                <div className="bg-slate-700/50 border border-slate-600 rounded-lg px-3 py-2 text-slate-300 text-sm font-mono">
                  {value}
                </div>
              </div>
            );
          })()}

          {/* Thumbnail */}
          <div className="col-span-2 flex flex-col gap-2">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Thumbnail</label>
            <div className="flex items-center gap-4">
              {form.thumbnail && (
                <img src={resolveThumbnail(form.thumbnail, thumbnailsDir)} alt="thumbnail" className="w-16 h-16 object-cover rounded-lg border border-slate-600" />
              )}
              {editingId ? (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const filename = await invoke("pick_product_thumbnail", { productId: editingId });
                      if (filename) setForm((f) => ({ ...f, thumbnail: filename }));
                    } catch (err) { setMsg(`Thumbnail error: ${err}`); }
                  }}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 border border-slate-600 rounded-lg text-sm text-slate-300 transition"
                >
                  {form.thumbnail ? "Change Image" : "Choose Image"}
                </button>
              ) : (
                <span className="text-slate-500 text-xs">Save the product first, then add a thumbnail.</span>
              )}
              {form.thumbnail && (
                <button type="button" onClick={() => setForm((f) => ({ ...f, thumbnail: "" }))}
                  className="text-slate-500 hover:text-red-400 text-sm transition">Remove</button>
              )}
            </div>
          </div>

          <div className="col-span-2 flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Description</label>
            <textarea
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              rows={2}
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm resize-none"
            />
          </div>

          <div className="col-span-2 flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">
              Keywords
              <span className="text-slate-500 normal-case font-normal ml-2">— comma-separated, used for search</span>
            </label>
            <textarea
              value={form.keywords}
              onChange={(e) => setForm((f) => ({ ...f, keywords: e.target.value }))}
              rows={2}
              placeholder="e.g. grain-free, salmon, senior, joint health"
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm resize-none"
            />
          </div>

          <div className="col-span-2 flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">
              Ingredients
              <span className="text-slate-500 normal-case font-normal ml-2">— comma-separated, used for ingredient search</span>
            </label>
            <textarea
              value={form.ingredients}
              onChange={(e) => setForm((f) => ({ ...f, ingredients: e.target.value }))}
              rows={3}
              placeholder="e.g. Chicken, Chicken Broth, Chicken Liver, Brown Rice, Carrots"
              className="bg-slate-700 border border-teal-800 focus:border-teal-500 rounded-lg px-3 py-2 text-white outline-none text-sm resize-none"
            />
          </div>

          {msg && (
            <div className={`col-span-2 text-sm text-center ${msg.startsWith("Error") ? "text-red-400" : "text-green-400"}`}>
              {msg}
            </div>
          )}

          <div className="col-span-2 flex gap-3">
            <button
              type="submit"
              className="flex-1 py-3 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold transition"
            >
              {editingId ? "Update Product" : "Create Product"}
            </button>
            {(editingId || copyingFrom) && (
              <button
                type="button"
                onClick={cancelEdit}
                className="px-6 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>

      {/* ── Product list ── */}
      <div className="bg-slate-800 rounded-2xl p-6">
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-lg font-bold text-slate-200">All Products ({products.length})</h3>
          <p className="text-slate-500 text-xs">Use the search bar above to filter</p>
        </div>

        <div className="space-y-2">
          {filtered.map((p) => (
            <div
              key={p.id}
              className={`flex items-center justify-between rounded-xl px-5 py-3 transition ${
                editingId === p.id
                  ? "bg-amber-500/10 border border-amber-500/40"
                  : "bg-slate-700"
              }`}
            >
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <p className="font-semibold">{p.name}</p>
                  {!p.active && (
                    <span className="text-xs px-2 py-0.5 bg-slate-600 text-slate-400 rounded-full">Inactive</span>
                  )}
                </div>
                <p className="text-slate-400 text-xs">
                  {p.brand && `${p.brand} · `}
                  {p.format && `${p.format.replace(/_/g, " ")} · `}
                  {p.upc ? `UPC: ${p.upc}` : "no UPC"}
                </p>
              </div>
              <p className={`font-bold mr-6 ${p.active ? "text-green-400" : "text-slate-500"}`}>${p.sale_price.toFixed(2)}</p>
              <div className="flex gap-2">
                <button
                  onClick={() => startEdit(p)}
                  className={`px-3 py-1 rounded-lg text-sm transition ${
                    editingId === p.id
                      ? "bg-amber-600 text-white"
                      : "bg-slate-600 hover:bg-amber-600"
                  }`}
                >
                  {editingId === p.id ? "Editing" : "Edit"}
                </button>
                <button
                  onClick={() => startCopy(p)}
                  className="px-3 py-1 bg-slate-600 hover:bg-teal-700 rounded-lg text-sm transition"
                  title="Copy product — clears UPC/SKU so you can enter new ones"
                >
                  Copy
                </button>
                <button
                  onClick={() => handleDelete(p.id)}
                  className="px-3 py-1 bg-slate-600 hover:bg-red-700 rounded-lg text-sm transition"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
          {filtered.length === 0 && (
            <p className="text-slate-500 text-center py-6">No products found.</p>
          )}
        </div>
      </div>
    </div>
  );
}
