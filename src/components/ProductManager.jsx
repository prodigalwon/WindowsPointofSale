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

const CATEGORIES = ["polos", "t_shirts", "outerwear", "bottoms", "dresses_skirts", "headwear", "footwear", "gloves", "belts", "accessories", "other"];
const GENDERS = ["mens", "womens", "unisex", "youth"];
const COMMON_SIZES = ["XS", "S", "M", "L", "XL", "XXL", "XXXL", "OSFA"];
const COMMON_TYPES = ["polo", "shirt", "hat", "shorts", "pants", "skirt", "jacket", "shoes", "glove", "belt", "accessory"];

const EMPTY_FORM = {
  sku: "", upc: "", name: "", description: "", brand: "", category: "",
  product_type: "", gender: "", size: "", color: "", material: "", style: "",
  channel: "", catalogs: "", inventory: "0",
  keywords: "", thumbnail: "", active: 1, sale_price: "",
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
  // "all" | "active" | "inactive"
  const [statusFilter, setStatusFilter] = useState("all");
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
    if (form.upc && !/^[A-Za-z0-9-]+$/.test(form.upc.trim()))
      e.upc = "UPC/PLU may only contain letters, numbers, and dashes.";
    if (form.sku && !/^[A-Za-z0-9-]+$/.test(form.sku.trim()))
      e.sku = "SKU may only contain letters, numbers, and dashes.";
    if (form.inventory !== "" && !/^-?\d+$/.test(String(form.inventory).trim()))
      e.inventory = "Inventory must be a whole number.";
    return e;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setMsg(null);
    const e2 = validate();
    if (Object.keys(e2).length > 0) { setErrors(e2); return; }
    setErrors({});

    const payload = {
      sku: form.sku.trim() || null,
      upc: form.upc.trim() || null,
      name: form.name.trim(),
      description: form.description.trim() || null,
      brand: form.brand.trim() || null,
      category: form.category || null,
      product_type: form.product_type.trim() || null,
      gender: form.gender || null,
      size: form.size.trim() || null,
      color: form.color.trim() || null,
      material: form.material.trim() || null,
      style: form.style.trim() || null,
      channel: form.channel.trim() || null,
      catalogs: form.catalogs.trim() || null,
      inventory: parseInt(form.inventory) || 0,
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
    setForm({
      sku: p.sku ?? "",
      upc: p.upc ?? "",
      name: p.name,
      description: p.description ?? "",
      brand: p.brand ?? "",
      category: p.category ?? "",
      product_type: p.product_type ?? "",
      gender: p.gender ?? "",
      size: p.size ?? "",
      color: p.color ?? "",
      material: p.material ?? "",
      style: p.style ?? "",
      channel: p.channel ?? "",
      catalogs: p.catalogs ?? "",
      inventory: String(p.inventory ?? 0),
      keywords: p.keywords ?? "",
      thumbnail: p.thumbnail ?? "",
      active: p.active ?? 1,
      sale_price: String(p.sale_price),
    });
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function startCopy(p) {
    setEditingId(null);
    setCopyingFrom(p.name);
    setErrors({});
    setMsg(null);
    setScanStatus(null);
    setForm({
      sku: "",           // clear — must be unique
      upc: "",           // clear — user fills in the new barcode
      name: p.name,
      description: p.description ?? "",
      brand: p.brand ?? "",
      category: p.category ?? "",
      product_type: p.product_type ?? "",
      gender: p.gender ?? "",
      size: p.size ?? "",
      color: p.color ?? "",
      material: p.material ?? "",
      style: p.style ?? "",
      channel: p.channel ?? "",
      catalogs: p.catalogs ?? "",
      inventory: "0", // new variant starts with its own stock count
      keywords: p.keywords ?? "",
      thumbnail: p.thumbnail ?? "",
      active: p.active ?? 1,
      sale_price: String(p.sale_price),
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
    if (statusFilter === "active" && !p.active) return false;
    if (statusFilter === "inactive" && p.active) return false;
    const q = search.toLowerCase();
    return (
      (p.name ?? "").toLowerCase().includes(q) ||
      (p.brand ?? "").toLowerCase().includes(q) ||
      (p.category ?? "").toLowerCase().includes(q) ||
      (p.product_type ?? "").toLowerCase().includes(q) ||
      (p.gender ?? "").toLowerCase().includes(q) ||
      (p.size ?? "").toLowerCase().includes(q) ||
      (p.color ?? "").toLowerCase().includes(q) ||
      (p.material ?? "").toLowerCase().includes(q) ||
      (p.style ?? "").toLowerCase().includes(q) ||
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
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Category</label>
            <select
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm"
            >
              <option value="">— Select —</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c.replace(/_/g, " ")}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Product Type</label>
            <ComboBox
              value={form.product_type}
              onChange={(v) => setForm((f) => ({ ...f, product_type: v }))}
              options={[...new Set([...COMMON_TYPES, ...distinct("product_type")])]}
              placeholder="e.g. polo, hat, shirt…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Gender / Sex</label>
            <select
              value={form.gender}
              onChange={(e) => setForm((f) => ({ ...f, gender: e.target.value }))}
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm"
            >
              <option value="">— Select —</option>
              {GENDERS.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Size</label>
            <ComboBox
              value={form.size}
              onChange={(v) => setForm((f) => ({ ...f, size: v }))}
              options={[...new Set([...COMMON_SIZES, ...distinct("size")])]}
              placeholder="e.g. M, XL, 10.5, 34x32…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Color</label>
            <ComboBox
              value={form.color}
              onChange={(v) => setForm((f) => ({ ...f, color: v }))}
              options={distinct("color")}
              placeholder="e.g. Navy, White/Hibiscus…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Material</label>
            <ComboBox
              value={form.material}
              onChange={(v) => setForm((f) => ({ ...f, material: v }))}
              options={distinct("material")}
              placeholder="e.g. Cotton, Poly blend…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Style #</label>
            <ComboBox
              value={form.style}
              onChange={(v) => setForm((f) => ({ ...f, style: v }))}
              options={distinct("style")}
              placeholder="Manufacturer style name / number…"
            />
          </div>

          {field("Inventory (on hand)", "inventory")}

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Channel</label>
            <ComboBox
              value={form.channel}
              onChange={(v) => setForm((f) => ({ ...f, channel: v }))}
              options={distinct("channel")}
              placeholder="e.g. POS, Online Store…"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Catalogs</label>
            <ComboBox
              value={form.catalogs}
              onChange={(v) => setForm((f) => ({ ...f, catalogs: v }))}
              options={distinct("catalogs")}
              placeholder="Shopify catalog(s)…"
            />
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

          {field("SKU", "sku")}
          {field("Sale Price ($)", "sale_price", "text", true)}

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
              placeholder="e.g. moisture-wicking, UPF 50, quarter-zip, tour fit"
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm resize-none"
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
          <h3 className="text-lg font-bold text-slate-200">
            Products ({filtered.length}{filtered.length !== products.length ? ` of ${products.length}` : ""})
          </h3>
          <div className="flex items-center gap-2">
            {[
              ["all", "All"],
              ["active", "Active"],
              ["inactive", "Inactive"],
            ].map(([value, label]) => (
              <button
                key={value}
                onClick={() => setStatusFilter(value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition border ${
                  statusFilter === value
                    ? "bg-amber-600/20 border-amber-500 text-amber-300"
                    : "bg-slate-700 border-slate-600 text-slate-400 hover:text-white"
                }`}
              >
                {label}
              </button>
            ))}
            <p className="text-slate-500 text-xs ml-2">Search bar above also filters</p>
          </div>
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
                  {(p.product_type || p.category) && `${(p.product_type || p.category).replace(/_/g, " ")} · `}
                  {p.size && `${p.size} · `}
                  {p.color && `${p.color} · `}
                  {p.upc ? `UPC: ${p.upc}` : "no UPC"}
                  {" · "}
                  <span className={p.inventory > 0 ? "text-slate-400" : "text-red-400"}>
                    {p.inventory ?? 0} in stock
                  </span>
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
