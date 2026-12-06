import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";

// ── Product field definitions ─────────────────────────────────────────────────

const PRODUCT_FIELDS = [
  { key: "name",          label: "Product Name", required: true  },
  { key: "brand",         label: "Brand / Vendor"                },
  { key: "upc",           label: "UPC"                           },
  { key: "sku",           label: "SKU"                           },
  { key: "category",      label: "Category"                      },
  { key: "product_type",  label: "Product Type"                  },
  { key: "gender",        label: "Sex / Gender"                  },
  { key: "size",          label: "Size"                          },
  { key: "color",         label: "Color"                         },
  { key: "material",      label: "Material"                      },
  { key: "style",         label: "Style #"                       },
  { key: "channel",       label: "Channel"                       },
  { key: "catalogs",      label: "Catalogs"                      },
  { key: "inventory",     label: "Inventory"                     },
  { key: "status",        label: "Status"                        },
  { key: "description",   label: "Description"                   },
  { key: "keywords",      label: "Keywords"                      },
  { key: "sale_price",    label: "Sale Price"                    },
  { key: "cost_per_unit", label: "Cost / Unit"                   },
];

const PRICE_FIELDS = new Set(["sale_price", "cost_per_unit"]);

// ── Gender normalisation ──────────────────────────────────────────────────────
// Maps an arbitrary string from the spreadsheet to an internal gender value.
// If nothing matches the raw value is kept as-is (the DB has no CHECK
// constraint so unknown values won't cause an error).

const GENDER_RULES = [
  { keywords: ["women", "ladies", "lady", "female", "wmn", "wmns", "w's"], value: "womens" },
  { keywords: ["unisex", "all gender"],                                    value: "unisex" },
  { keywords: ["youth", "junior", "kids", "boys", "girls"],                value: "youth"  },
  { keywords: ["men", "male", "m's"],                                      value: "mens"   },
];

function normalizeGender(raw) {
  const lower = raw.toLowerCase();
  for (const rule of GENDER_RULES) {
    if (rule.keywords.some((kw) => lower.includes(kw))) return rule.value;
  }
  return raw; // pass through unrecognised values unchanged
}

// ── Auto-detect mapping from Excel header names ───────────────────────────────

function autoDetect(headers) {
  const result = {};
  const used   = new Set();
  const lower  = headers.map((h) => h.toLowerCase());

  const match = (fieldKey, patterns) => {
    if (used.has(fieldKey)) return;
    for (const [i, h] of lower.entries()) {
      if (result[i]) continue;
      if (patterns.some((p) => h.includes(p))) {
        result[i] = fieldKey;
        used.add(fieldKey);
        return;
      }
    }
  };

  // "product type" before name's bare "product", and "catalogs" before
  // "category", so Shopify export headers map unambiguously.
  match("product_type",  ["product type", "prod type", "item type"]);
  match("name",          ["product name", "item name", "product title", "title"]);
  match("name",          ["name", "item", "product"]);
  match("upc",           ["upc", "barcode", "ean", "gtin", "bar code"]);
  match("sku",           ["sku", "item #", "item number", "item no"]);
  match("brand",         ["brand", "manufacturer", "vendor", "mfr", "supplier"]);
  match("style",         ["style #", "style number", "style no", "style"]);
  match("catalogs",      ["catalogs", "catalog"]);
  match("category",      ["category", "dept", "department", "section"]);
  match("channel",       ["channel"]);
  match("gender",        ["gender", "sex", "mens/womens", "men/women"]);
  match("size",          ["size", "sz"]);
  match("color",         ["color", "colour", "colorway"]);
  match("material",      ["material", "fabric", "composition"]);
  match("inventory",     ["inventory", "qty", "quantity", "stock", "on hand"]);
  match("status",        ["status"]);
  match("description",   ["description", "desc", "detail", "notes"]);
  match("sale_price",    ["retail price", "sale price", "retail", "msrp", "srp", "price"]);
  match("cost_per_unit", ["cost per unit", "unit cost", "cost price", "cost", "wholesale", "dealer"]);
  match("keywords",      ["keywords", "tags", "search terms"]);

  return result;
}

// ── Transform raw rows → ImportRow[] using user mapping ───────────────────────

function applyMapping(rawRows, mapping) {
  return rawRows
    .map((row) => {
      const ir = {};
      for (const [colIdx, fieldKey] of Object.entries(mapping)) {
        const raw = row[parseInt(colIdx)] ?? "";
        if (!raw.trim()) continue;
        if (PRICE_FIELDS.has(fieldKey)) {
          const num = parseFloat(raw.replace(/[$,\s]/g, ""));
          if (!isNaN(num)) ir[fieldKey] = num;
        } else if (fieldKey === "inventory") {
          const n = parseInt(raw.replace(/,/g, ""), 10);
          if (!isNaN(n)) ir[fieldKey] = n;
        } else if (fieldKey === "gender") {
          ir[fieldKey] = normalizeGender(raw.trim());
        } else if (fieldKey === "upc") {
          ir[fieldKey] = raw.replace(/\D/g, ""); // digits only
        } else {
          ir[fieldKey] = raw.trim();
        }
      }
      return ir;
    })
    .filter((r) => r.name && String(r.name).trim().length > 0);
}

// ── Transform for correct mode — requires UPC, not name ──────────────────────

function applyMappingCorrect(rawRows, mapping) {
  return rawRows
    .map((row) => {
      const ir = {};
      for (const [colIdx, fieldKey] of Object.entries(mapping)) {
        const raw = row[parseInt(colIdx)] ?? "";
        if (!raw.trim()) continue;
        if (PRICE_FIELDS.has(fieldKey)) {
          const num = parseFloat(raw.replace(/[$,\s]/g, ""));
          if (!isNaN(num)) ir[fieldKey] = num;
        } else if (fieldKey === "inventory") {
          const n = parseInt(raw.replace(/,/g, ""), 10);
          if (!isNaN(n)) ir[fieldKey] = n;
        } else if (fieldKey === "gender") {
          ir[fieldKey] = normalizeGender(raw.trim());
        } else if (fieldKey === "upc") {
          ir[fieldKey] = raw.replace(/\D/g, ""); // digits only
        } else {
          ir[fieldKey] = raw.trim();
        }
      }
      return ir;
    })
    .filter((r) => r.upc && String(r.upc).trim().length > 0);
}

// ── Field chip ────────────────────────────────────────────────────────────────

function FieldChip({ label, required, onMouseDown, small = false, ghost = false }) {
  return (
    <div
      onMouseDown={onMouseDown}
      className={`flex items-center gap-1 px-2.5 rounded-lg font-semibold select-none transition
        ${small ? "py-0.5 text-xs" : "py-1.5 text-xs"}
        ${ghost ? "cursor-grabbing shadow-2xl opacity-90" : "cursor-grab"}
        ${required
          ? "bg-amber-500/20 border border-amber-500 text-amber-200"
          : "bg-slate-600 border border-slate-500 text-slate-200"
        }`}
    >
      {label}
      {required && <span className="text-amber-400 ml-0.5">*</span>}
    </div>
  );
}

// ── Confirmation modal ────────────────────────────────────────────────────────

function ConfirmModal({ rowCount, mode, onConfirm, onCancel }) {
  const isCorrect = mode === "correct";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-slate-800 border border-slate-600 rounded-2xl shadow-2xl w-full max-w-sm p-8 space-y-5">
        <div>
          <h3 className="text-xl font-bold text-white">{isCorrect ? "Confirm Update" : "Confirm Import"}</h3>
          <p className="text-slate-400 text-sm mt-2">
            This will {isCorrect ? "update" : "add"}{" "}
            <span className="text-white font-bold">{rowCount}</span>{" "}
            product{rowCount !== 1 ? "s" : ""} {isCorrect ? "by UPC match" : "to the database"}.
          </p>
          {!isCorrect && (
            <p className="text-slate-400 text-sm mt-1">
              Existing products with the same SKU will be skipped.
            </p>
          )}
        </div>
        <p className="text-amber-300 font-semibold text-sm">Are you sure you want to proceed?</p>
        <div className="flex gap-3">
          <button
            onClick={onConfirm}
            className="flex-1 py-3 bg-green-600 hover:bg-green-500 rounded-xl font-semibold transition"
          >
            Yes, Import
          </button>
          <button
            onClick={onCancel}
            className="flex-1 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function ImportManager() {
  const [mode, setMode]           = useState("new");

  // "new" mode state
  const [sheetData, setSheetData] = useState(null);
  const [mapping, setMapping]     = useState({});
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Mouse-drag state
  const [dragItem, setDragItem]   = useState(null); // { fieldKey, fromCol }
  const [dragPos,  setDragPos]    = useState({ x: 0, y: 0 });
  const [overCol,  setOverCol]    = useState(null);
  const [overBank, setOverBank]   = useState(false);

  // "price_update" mode state (legacy)
  const [legacyRows, setLegacyRows] = useState([]);

  const [loading, setLoading] = useState(false);
  const [msg, setMsg]         = useState(null);
  const [error, setError]     = useState(null);

  // Stable ref so mouse handlers always see the latest mapping/dragItem
  const mappingRef  = useRef(mapping);
  const dragItemRef = useRef(dragItem);
  useEffect(() => { mappingRef.current  = mapping;  }, [mapping]);
  useEffect(() => { dragItemRef.current = dragItem; }, [dragItem]);

  // ── Document-level mouse listeners (only active while dragging) ─────────────

  useEffect(() => {
    if (!dragItem) return;

    function onMouseMove(e) {
      setDragPos({ x: e.clientX, y: e.clientY });

      // Hit-test through the ghost (which has pointer-events:none)
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const colEl  = el?.closest("[data-col]");
      const bankEl = el?.closest("[data-bank]");

      if (colEl) {
        setOverCol(parseInt(colEl.dataset.col));
        setOverBank(false);
      } else if (bankEl) {
        setOverBank(true);
        setOverCol(null);
      } else {
        setOverCol(null);
        setOverBank(false);
      }
    }

    function onMouseUp(e) {
      const item = dragItemRef.current;
      const el   = document.elementFromPoint(e.clientX, e.clientY);
      const colEl  = el?.closest("[data-col]");
      const bankEl = el?.closest("[data-bank]");

      if (colEl && item) {
        const colIdx = parseInt(colEl.dataset.col);
        setMapping((prev) => {
          const next = { ...prev };
          if (item.fromCol !== null) delete next[item.fromCol];
          // swap if occupied and coming from a column
          if (next[colIdx] && item.fromCol !== null) {
            next[item.fromCol] = next[colIdx];
          } else {
            delete next[colIdx];
          }
          // remove fieldKey from any other column
          for (const k of Object.keys(next)) {
            if (next[k] === item.fieldKey && parseInt(k) !== colIdx) delete next[k];
          }
          next[colIdx] = item.fieldKey;
          return next;
        });
      } else if (bankEl && item?.fromCol !== null) {
        setMapping((prev) => { const n = { ...prev }; delete n[item.fromCol]; return n; });
      }

      setDragItem(null);
      setOverCol(null);
      setOverBank(false);
    }

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup",   onMouseUp);
    return () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup",   onMouseUp);
    };
  }, [dragItem]); // re-bind only when a new drag starts

  // ── Start drag ──────────────────────────────────────────────────────────────

  function startDrag(e, fieldKey, fromCol) {
    e.preventDefault();
    setDragItem({ fieldKey, fromCol });
    setDragPos({ x: e.clientX, y: e.clientY });
  }

  function removeColumnMapping(colIdx) {
    setMapping((prev) => { const n = { ...prev }; delete n[colIdx]; return n; });
  }

  // ── File picker ─────────────────────────────────────────────────────────────

  async function handlePickFile() {
    setLoading(true);
    setMsg(null);
    setError(null);
    setSheetData(null);
    setMapping({});
    setLegacyRows([]);

    try {
      if (mode === "new" || mode === "correct") {
        const data = await invoke("pick_and_preview_excel");
        if (!data) return;
        if (!data.headers.length) { setError("No data found in file."); return; }
        setSheetData(data);
        setMapping(autoDetect(data.headers));
      } else {
        const rows = await invoke("pick_and_parse_file");
        if (!rows.length) setMsg("No data found or selection was cancelled.");
        else setLegacyRows(rows);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  // ── Commit ──────────────────────────────────────────────────────────────────

  async function handleCommit() {
    setConfirmOpen(false);
    setLoading(true);
    setMsg(null);
    setError(null);
    try {
      if (mode === "new") {
        const mappedRows = applyMapping(sheetData.rows, mapping);
        const count = await invoke("commit_import", { rows: mappedRows });
        setMsg(`✓ ${count} product(s) imported.`);
        setSheetData(null);
        setMapping({});
      } else if (mode === "correct") {
        const mappedRows = applyMappingCorrect(sheetData.rows, mapping);
        const count = await invoke("update_products_from_import", { rows: mappedRows });
        setMsg(`✓ ${count} product(s) updated by UPC match.`);
        setSheetData(null);
        setMapping({});
      } else {
        const count = await invoke("update_prices_from_import", { rows: legacyRows });
        setMsg(`✓ ${count} product price(s) updated by UPC match.`);
        setLegacyRows([]);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  // ── Derived values ──────────────────────────────────────────────────────────

  const assignedKeys   = new Set(Object.values(mapping));
  const unassigned     = PRODUCT_FIELDS.filter((f) => !assignedKeys.has(f.key));
  const nameMapped     = assignedKeys.has("name");
  const upcMapped      = assignedKeys.has("upc");
  const requiredMapped = mode === "correct" ? upcMapped : nameMapped;
  const mappedRowCount = sheetData
    ? (mode === "correct" ? applyMappingCorrect(sheetData.rows, mapping) : applyMapping(sheetData.rows, mapping)).length
    : 0;
  const previewRows    = sheetData?.rows.slice(0, 6) ?? [];

  const ghostField = dragItem
    ? PRODUCT_FIELDS.find((f) => f.key === dragItem.fieldKey)
    : null;

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="p-8 space-y-5" style={{ userSelect: dragItem ? "none" : "" }}>
      {confirmOpen && (
        <ConfirmModal
          rowCount={mappedRowCount}
          mode={mode}
          onConfirm={handleCommit}
          onCancel={() => setConfirmOpen(false)}
        />
      )}

      {/* Drag ghost — follows cursor, pointer-events:none so hit-test sees through it */}
      {ghostField && (
        <div
          style={{
            position: "fixed",
            left: dragPos.x + 12,
            top:  dragPos.y + 12,
            pointerEvents: "none",
            zIndex: 9999,
          }}
        >
          <FieldChip label={ghostField.label} required={ghostField.required} ghost />
        </div>
      )}

      {/* ── Controls card ── */}
      <div className="bg-slate-800 rounded-2xl p-6 space-y-5">
        <div>
          <h3 className="text-lg font-bold text-amber-400">Import from Spreadsheet</h3>
          <p className="text-slate-400 text-sm mt-1">
            Supports <span className="text-white">.xlsx</span>,{" "}
            <span className="text-white">.xls</span>,{" "}
            <span className="text-white">.ods</span>, and{" "}
            <span className="text-white">.csv</span>. First row must be a header row.
          </p>
        </div>

        <div className="flex gap-3 flex-wrap">
          {[
            { value: "new",          label: "Add New Products"             },
            { value: "correct",      label: "Correct Records (by UPC)"    },
            { value: "price_update", label: "Update Prices Only (by UPC)"  },
          ].map(({ value, label }) => (
            <button
              key={value}
              onClick={() => { setMode(value); setSheetData(null); setLegacyRows([]); setMsg(null); setError(null); }}
              className={`px-5 py-2 rounded-lg text-sm font-semibold transition border ${
                mode === value
                  ? "bg-amber-600 border-amber-500 text-white"
                  : "bg-slate-700 border-slate-600 text-slate-300 hover:border-amber-500"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          onClick={handlePickFile}
          disabled={loading}
          className="flex items-center gap-3 px-6 py-3 bg-slate-700 hover:bg-slate-600 border border-slate-500 hover:border-amber-500 rounded-xl font-semibold transition disabled:opacity-50"
        >
          <svg className="w-5 h-5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
          </svg>
          {loading ? "Reading file…" : "Choose File…"}
        </button>

        {msg   && <div className="bg-green-500/10 border border-green-500 rounded-xl px-4 py-3 text-green-300 text-sm">{msg}</div>}
        {error && <div className="bg-red-500/10 border border-red-500 rounded-xl px-4 py-3 text-red-300 text-sm">{error}</div>}
      </div>

      {/* ── Thumbnail batch import ── */}
      <div className="bg-slate-800 rounded-2xl p-6 space-y-4">
        <div>
          <h3 className="text-lg font-bold text-amber-400">Import Thumbnails from Folder</h3>
          <p className="text-slate-400 text-sm mt-1">
            Select a folder of product images. Each filename should be the product's UPC
            (e.g. <span className="text-white font-mono">0123456789012.jpg</span>).
            Supports PNG, JPG, WEBP, GIF, BMP.
          </p>
        </div>
        <button
          onClick={async () => {
            setLoading(true); setMsg(null); setError(null);
            try {
              const count = await invoke("import_thumbnails_from_folder");
              if (count > 0) setMsg(`✓ ${count} thumbnail(s) imported.`);
              else setMsg("No matching products found in that folder.");
            } catch (err) { setError(String(err)); }
            finally { setLoading(false); }
          }}
          disabled={loading}
          className="flex items-center gap-3 px-6 py-3 bg-slate-700 hover:bg-slate-600 border border-slate-500 hover:border-amber-500 rounded-xl font-semibold transition disabled:opacity-50"
        >
          <svg className="w-5 h-5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
          </svg>
          {loading ? "Importing…" : "Choose Folder…"}
        </button>
      </div>

      {/* ── Column mapping UI (new-products & correct modes) ── */}
      {(mode === "new" || mode === "correct") && sheetData && (
        <div className="space-y-4">

          {/* Action bar */}
          <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-4 flex items-center justify-between gap-4">
            <div>
              <p className="font-bold text-slate-200">
                {sheetData.total_rows} row{sheetData.total_rows !== 1 ? "s" : ""} loaded
                {" · "}
                <span className={requiredMapped ? "text-green-400" : "text-amber-400"}>
                  {mappedRowCount} will be {mode === "correct" ? "updated" : "imported"}
                </span>
              </p>
              {!requiredMapped && (
                <p className="text-amber-400 text-xs mt-0.5">
                  {mode === "correct"
                    ? 'Drag "UPC" onto a column to enable update.'
                    : 'Drag "Product Name" onto a column to enable import.'}
                </p>
              )}
            </div>
            <button
              onClick={() => setConfirmOpen(true)}
              disabled={!requiredMapped || mappedRowCount === 0 || loading}
              className="px-8 py-3 bg-green-600 hover:bg-green-500 disabled:opacity-30 disabled:cursor-not-allowed rounded-xl font-semibold transition"
            >
              {mode === "correct" ? "Commit Updates →" : "Commit Import →"}
            </button>
          </div>

          {/* Field bank — drop here to unassign */}
          <div
            data-bank="1"
            className={`bg-slate-800 border rounded-2xl px-6 py-4 transition ${
              overBank ? "border-amber-400 bg-amber-500/5" : "border-slate-700"
            }`}
          >
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">
              Unassigned fields — drag onto a column below
              {overBank && <span className="ml-2 text-amber-400">← drop here to unassign</span>}
            </p>
            <div className="flex flex-wrap gap-2">
              {unassigned.length === 0 ? (
                <p className="text-slate-600 text-sm italic">All fields assigned.</p>
              ) : (
                unassigned.map((f) => (
                  <FieldChip
                    key={f.key}
                    label={f.label}
                    required={f.required}
                    onMouseDown={(e) => startDrag(e, f.key, null)}
                  />
                ))
              )}
            </div>
          </div>

          {/* Mapping table */}
          <div className="bg-slate-800 border border-slate-700 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="text-sm border-collapse w-max min-w-full">
                <thead>
                  {/* Row 1: Drop zones */}
                  <tr className="border-b border-slate-600">
                    <th className="py-2 px-3 text-left text-slate-500 text-xs font-semibold whitespace-nowrap w-8 sticky left-0 bg-slate-800 z-10">
                      #
                    </th>
                    {sheetData.headers.map((_, colIdx) => {
                      const assignedKey = mapping[colIdx];
                      const field       = PRODUCT_FIELDS.find((f) => f.key === assignedKey);
                      const isOver      = overCol === colIdx;

                      return (
                        <th
                          key={colIdx}
                          data-col={colIdx}
                          className={`py-2 px-2 min-w-[140px] transition ${
                            isOver ? "bg-amber-500/10" : ""
                          }`}
                        >
                          {field ? (
                            <div className="flex items-center gap-1">
                              <FieldChip
                                key={field.key}
                                label={field.label}
                                required={field.required}
                                small
                                onMouseDown={(e) => startDrag(e, field.key, colIdx)}
                              />
                              <button
                                onClick={() => removeColumnMapping(colIdx)}
                                className="text-slate-500 hover:text-red-400 transition text-xs leading-none ml-0.5"
                                title="Remove mapping"
                              >
                                ✕
                              </button>
                            </div>
                          ) : (
                            <div className={`border border-dashed rounded px-2 py-1 text-xs text-center transition ${
                              isOver
                                ? "border-amber-400 text-amber-400 bg-amber-500/10"
                                : "border-slate-600 text-slate-600"
                            }`}>
                              {isOver ? "drop here" : "← drag field"}
                            </div>
                          )}
                        </th>
                      );
                    })}
                  </tr>

                  {/* Row 2: Original Excel headers */}
                  <tr className="border-b border-slate-700 bg-slate-700/30">
                    <th className="py-2 px-3 text-slate-500 text-xs sticky left-0 bg-slate-800 z-10" />
                    {sheetData.headers.map((h, colIdx) => (
                      <th
                        key={colIdx}
                        className="py-2 px-3 text-left text-slate-400 text-xs font-normal whitespace-nowrap"
                        title={h}
                      >
                        {h || <span className="text-slate-600 italic">empty</span>}
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody>
                  {previewRows.map((row, ri) => (
                    <tr key={ri} className="border-b border-slate-700/50 hover:bg-slate-700/20">
                      <td className="py-1.5 px-3 text-slate-500 text-xs sticky left-0 bg-slate-800/80 z-10">
                        {ri + 1}
                      </td>
                      {sheetData.headers.map((_, colIdx) => (
                        <td key={colIdx} className="py-1.5 px-3 text-slate-300 text-xs whitespace-nowrap max-w-[200px] truncate">
                          {row[colIdx] || ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {sheetData.total_rows > previewRows.length && (
                    <tr>
                      <td
                        colSpan={sheetData.headers.length + 1}
                        className="py-3 px-5 text-slate-500 text-xs text-center"
                      >
                        … {sheetData.total_rows - previewRows.length} more rows (not shown in preview)
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ── Price-update legacy preview ── */}
      {mode === "price_update" && legacyRows.length > 0 && (
        <div className="bg-slate-800 border border-slate-700 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <p className="font-bold text-slate-200">{legacyRows.length} row(s) detected</p>
            <button
              onClick={() => setConfirmOpen(true)}
              disabled={loading}
              className="px-6 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-30 rounded-xl text-sm font-semibold transition"
            >
              Update {legacyRows.length} Price(s)
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700 text-slate-400 text-xs">
                  <th className="py-2 px-3 text-left">Name</th>
                  <th className="py-2 px-3 text-left">UPC</th>
                  <th className="py-2 px-3 text-left">Sale Price</th>
                </tr>
              </thead>
              <tbody>
                {legacyRows.slice(0, 10).map((r, i) => (
                  <tr key={i} className="border-b border-slate-700/50">
                    <td className="py-1.5 px-3 text-white">{r.name ?? "—"}</td>
                    <td className="py-1.5 px-3 text-slate-300 font-mono">{r.upc ?? "—"}</td>
                    <td className="py-1.5 px-3 text-green-400">{r.sale_price != null ? `$${r.sale_price.toFixed(2)}` : "—"}</td>
                  </tr>
                ))}
                {legacyRows.length > 10 && (
                  <tr>
                    <td colSpan={3} className="py-2 px-3 text-slate-500 text-xs text-center">
                      … {legacyRows.length - 10} more rows
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
