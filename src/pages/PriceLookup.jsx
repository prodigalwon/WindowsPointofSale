import { useState, useRef, useCallback, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import UpcConflictModal from "../components/UpcConflictModal";
import NoUpcModal from "../components/NoUpcModal";

const COMPARE_FIELDS = [
  { key: "brand",     label: "Brand"    },
  { key: "flavor",    label: "Flavor"   },
  { key: "weight",    label: "Weight"   },
  { key: "base_unit", label: "Unit",    fmt: (v) => v?.replace("_", " ") },
  { key: "format",    label: "Format",  fmt: (v) => v?.replace(/_/g, " ") },
  { key: "category",  label: "Category" },
  { key: "sku",       label: "SKU"      },
  { key: "upc",       label: "UPC"      },
  { key: "keywords",  label: "Keywords" },
];

function pricePerUnit(p) {
  if (!p.base_unit) return null;
  if (p.base_unit === "each") return { cost: p.sale_price, unit: "each" };
  const w = parseFloat(p.weight);
  if (isNaN(w) || w <= 0) return null;
  if (p.base_unit === "fl_oz") return { cost: p.sale_price / w, unit: "fl oz" };
  const oz = p.base_unit === "pounds" ? w * 16 : w; // convert lbs → oz if needed
  return { cost: p.sale_price / oz, unit: "oz" };
}

function isDiff(products, key) {
  if (products.length < 2) return false;
  const vals = products.map((p) => String(p[key] ?? ""));
  return !vals.every((v) => v === vals[0]);
}

export default function PriceLookup() {
  const navigate = useNavigate();

  // All products currently in the comparison row
  const [products, setProducts] = useState([]);

  // Initial search (before any product selected)
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);

  // Add-card search
  const [addingCard, setAddingCard] = useState(false);
  const [addQuery, setAddQuery] = useState("");
  const [addResults, setAddResults] = useState([]);

  // Conflict modals
  const [conflictProducts, setConflictProducts] = useState(null);
  const [addConflicts, setAddConflicts] = useState(null);

  // No-UPC modal: "main" = initial lookup, "add" = adding a compare card
  const [noUpcMode, setNoUpcMode] = useState(null);

  const barcodeRef = useRef("");
  const barcodeTimer = useRef(null);
  const addingCardRef = useRef(false);
  useEffect(() => { addingCardRef.current = addingCard; }, [addingCard]);

  // USB scanner routing
  const handleKeyDown = useCallback((e) => {
    if (e.target.tagName === "INPUT") return;
    if (e.key === "Enter") {
      clearTimeout(barcodeTimer.current);
      const scanned = barcodeRef.current.trim();
      barcodeRef.current = "";
      if (scanned.length > 0) {
        if (addingCardRef.current) handleAddLookup(scanned);
        else handleBarcodeLookup(scanned);
      }
    } else if (e.key.length === 1) {
      barcodeRef.current += e.key;
      clearTimeout(barcodeTimer.current);
      barcodeTimer.current = setTimeout(() => { barcodeRef.current = ""; }, 100);
    }
  }, []);

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  async function handleBarcodeLookup(upc) {
    try {
      const ps = (await invoke("get_products_by_upc", { upc })).filter((p) => p.active);
      if (ps.length === 1) setProducts([ps[0]]);
      else if (ps.length > 1) setConflictProducts(ps);
    } catch (_) {}
  }

  async function handleAddLookup(upc) {
    try {
      const ps = (await invoke("get_products_by_upc", { upc })).filter((p) => p.active);
      if (ps.length === 1) { setProducts((prev) => [...prev, ps[0]]); setAddingCard(false); setAddQuery(""); setAddResults([]); }
      else if (ps.length > 1) setAddConflicts(ps);
    } catch (_) {}
  }

  function removeCard(idx) {
    setProducts((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      if (next.length === 0) setAddingCard(false);
      return next;
    });
  }

  // Initial search
  useEffect(() => {
    if (query.length < 1) { setResults([]); return; }
    const t = setTimeout(async () => {
      try { setResults((await invoke("search_products", { query })).filter((p) => p.active)); }
      catch (_) {}
    }, 200);
    return () => clearTimeout(t);
  }, [query]);

  // Add-card search
  useEffect(() => {
    if (addQuery.length < 1) { setAddResults([]); return; }
    const t = setTimeout(async () => {
      try { setAddResults((await invoke("search_products", { query: addQuery })).filter((p) => p.active)); }
      catch (_) {}
    }, 200);
    return () => clearTimeout(t);
  }, [addQuery]);

  const multiMode = products.length >= 2;

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">

      {conflictProducts && (
        <UpcConflictModal
          products={conflictProducts}
          onSelect={(p) => { setConflictProducts(null); setProducts([p]); }}
          onCancel={() => setConflictProducts(null)}
        />
      )}
      {addConflicts && (
        <UpcConflictModal
          products={addConflicts}
          onSelect={(p) => { setAddConflicts(null); setProducts((prev) => [...prev, p]); setAddingCard(false); setAddQuery(""); setAddResults([]); }}
          onCancel={() => setAddConflicts(null)}
        />
      )}
      {noUpcMode === "main" && (
        <NoUpcModal
          onSelect={(p) => { setNoUpcMode(null); setProducts([p]); }}
          onCancel={() => setNoUpcMode(null)}
        />
      )}
      {noUpcMode === "add" && (
        <NoUpcModal
          onSelect={(p) => { setNoUpcMode(null); setProducts((prev) => [...prev, p]); setAddingCard(false); setAddQuery(""); setAddResults([]); }}
          onCancel={() => setNoUpcMode(null)}
        />
      )}

      {/* Header */}
      <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
        <h2 className="text-xl font-bold text-amber-400">Price Lookup</h2>
        <div className="flex items-center gap-3">
          {products.length > 0 && (
            <button onClick={() => { setProducts([]); setAddingCard(false); setQuery(""); setResults([]); }}
              className="text-slate-400 hover:text-white text-sm border border-slate-600 px-3 py-1 rounded transition">
              Clear All
            </button>
          )}
          <button onClick={() => navigate("/")}
            className="text-slate-400 hover:text-white text-sm border border-slate-600 px-3 py-1 rounded transition">
            ← Back
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto flex flex-col gap-6 px-8 py-6">

        {/* ── No products yet: normal search ── */}
        {products.length === 0 && (
          <>
            <div className="flex items-center justify-between">
              <p className="text-slate-400 text-sm">Scan a barcode or type a product name / UPC below.</p>
              <button
                onClick={() => setNoUpcMode("main")}
                className="flex items-center gap-2 px-4 py-2 bg-slate-700 hover:bg-slate-600 border border-slate-600 hover:border-amber-500 rounded-xl text-sm font-semibold text-slate-300 transition shrink-0"
              >
                <svg className="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
                No barcode
              </button>
            </div>
            <input
              autoFocus type="text" value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && query.trim().length > 0) {
                  handleBarcodeLookup(query.trim()); setQuery(""); setResults([]);
                }
              }}
              placeholder="Search by name, UPC, or brand..."
              className="w-full bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none text-lg"
            />
            {results.length > 0 && (
              <ul className="bg-slate-800 rounded-xl overflow-hidden divide-y divide-slate-700">
                {results.map((p) => (
                  <li key={p.id} onClick={() => { setProducts([p]); setResults([]); setQuery(""); }}
                    className="px-5 py-4 hover:bg-slate-700 cursor-pointer flex justify-between items-center">
                    <div>
                      <p className="font-semibold">{p.name}</p>
                      <p className="text-slate-400 text-sm">{p.brand} {p.flavor && `· ${p.flavor}`} {p.weight && `· ${p.weight}`}</p>
                    </div>
                    <p className="text-xl font-bold text-green-400">${p.sale_price.toFixed(2)}</p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {/* ── Product cards ── */}
        {products.length > 0 && (
          <>
            {multiMode && (
              <p className="text-amber-400 text-sm font-semibold">
                Comparing {products.length} products — amber fields differ
              </p>
            )}

            {/* ── Single product view ── */}
            {!multiMode && (() => {
              const p = products[0];
              const ppu = pricePerUnit(p);
              return (
                <div className="flex flex-col gap-4 rounded-2xl p-6 bg-slate-800 w-full">
                  {/* Top bar */}
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => { setAddingCard(true); setAddQuery(""); setAddResults([]); }}
                      className="px-4 py-2 bg-slate-700 hover:bg-amber-600 border border-slate-600 hover:border-amber-500 rounded-lg text-sm font-semibold transition text-slate-200"
                    >
                      + Compare
                    </button>
                    <button onClick={() => removeCard(0)} className="text-slate-500 hover:text-white transition px-1">✕</button>
                  </div>

                  {/* Price */}
                  <div className="text-center py-4 rounded-xl bg-slate-700">
                    <p className="text-slate-400 text-xs mb-1">Sale Price</p>
                    <p className="text-6xl font-bold text-green-400">${p.sale_price.toFixed(2)}</p>
                    {ppu && (
                      <p className="text-slate-400 text-sm mt-1">${ppu.cost.toFixed(2)} / {ppu.unit}</p>
                    )}
                  </div>

                  {/* Name */}
                  <div>
                    <p className="text-2xl font-bold leading-tight">{p.name}</p>
                  </div>

                  {/* Detail fields in a 2-column grid */}
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    {COMPARE_FIELDS.map(({ key, label, fmt }) => {
                      const val = p[key];
                      if (val == null || val === "") return null;
                      const display = fmt ? (fmt(val) ?? "—") : val;
                      return (
                        <div key={key} className="flex flex-col px-3 py-2 rounded-lg bg-slate-700/60">
                          <span className="text-slate-400 text-xs">{label}</span>
                          <span className="text-white font-medium">{display}</span>
                        </div>
                      );
                    })}
                  </div>

                  {p.description && (
                    <p className="text-slate-300 text-sm">{p.description}</p>
                  )}
                </div>
              );
            })()}

            {/* ── Multi-card comparison row ── */}
            {multiMode && (
            <div className="flex gap-4 overflow-x-auto pb-2">
              {products.map((p, idx) => {
                const ppu = pricePerUnit(p);
                const priceDiff = isDiff(products, "sale_price");

                return (
                  <div key={idx} className="flex flex-col gap-3 rounded-2xl p-5 shrink-0 w-64 overflow-hidden bg-slate-800">

                    {/* Top bar: Compare + and dismiss */}
                    <div className="flex items-center justify-between gap-2">
                      <button
                        onClick={() => { setAddingCard(true); setAddQuery(""); setAddResults([]); }}
                        className="flex-1 py-2 bg-slate-700 hover:bg-amber-600 border border-slate-600 hover:border-amber-500 rounded-lg text-sm font-semibold transition text-slate-200"
                      >
                        + Compare
                      </button>
                      <button onClick={() => removeCard(idx)} className="text-slate-500 hover:text-white transition px-1">✕</button>
                    </div>

                    {/* Price */}
                    <div className={`text-center py-3 rounded-xl ${priceDiff ? "bg-amber-500/20 border-2 border-amber-500" : "bg-slate-700"}`}>
                      <p className="text-slate-400 text-xs mb-0.5">Sale Price</p>
                      <p className={`font-bold text-4xl ${priceDiff ? "text-amber-300" : "text-green-400"}`}>
                        ${p.sale_price.toFixed(2)}
                      </p>
                      {ppu && (
                        <p className={`text-sm mt-1 ${priceDiff ? "text-amber-400/80" : "text-slate-400"}`}>
                          ${ppu.cost.toFixed(2)} / {ppu.unit}
                        </p>
                      )}
                    </div>

                    {/* Name */}
                    <div>
                      <p className="font-bold leading-tight text-base">{p.name}</p>
                    </div>

                    {/* Comparable fields */}
                    <div className="flex flex-col gap-1.5 text-sm">
                      {COMPARE_FIELDS.map(({ key, label, fmt }) => {
                        const val = p[key];
                        const diff = isDiff(products, key);
                        if (!diff && (val == null || val === "")) return null;
                        const display = fmt ? (fmt(val) ?? "—") : (val ?? "—");
                        return (
                          <div key={key} className={`grid px-3 py-1.5 rounded-lg ${diff ? "bg-amber-500/20 border border-amber-500/60" : "bg-slate-700/60"}`} style={{gridTemplateColumns:"4rem 1fr"}}>
                            <span className="text-slate-400">{label}</span>
                            <span className={`break-words ${diff ? "text-amber-200 font-semibold" : "text-white"}`}>{display}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            )}

            {/* Add-card input */}
            {addingCard && (
              <div className="flex flex-col gap-3">
                <div className="flex gap-3">
                  <input
                    autoFocus type="text" value={addQuery}
                    onChange={(e) => setAddQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && addQuery.trim().length > 0) {
                        handleAddLookup(addQuery.trim()); setAddQuery(""); setAddResults([]);
                      }
                    }}
                    placeholder="Scan or search the item to compare..."
                    className="flex-1 bg-slate-700 border border-amber-500 focus:border-amber-400 rounded-xl px-4 py-3 text-white outline-none text-lg"
                  />
                  <button
                    onClick={() => setNoUpcMode("add")}
                    className="flex items-center gap-2 px-4 py-3 bg-slate-700 hover:bg-slate-600 border border-slate-600 hover:border-amber-500 rounded-xl text-sm font-semibold text-slate-300 transition shrink-0"
                  >
                    <svg className="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                        d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                    </svg>
                    No barcode
                  </button>
                </div>
                <button onClick={() => { setAddingCard(false); setAddQuery(""); setAddResults([]); }}
                  className="text-slate-400 hover:text-white text-sm text-center transition">
                  Cancel
                </button>
                {addResults.length > 0 && (
                  <ul className="bg-slate-800 rounded-xl overflow-hidden divide-y divide-slate-700">
                    {addResults.map((p) => (
                      <li key={p.id}
                        onClick={() => { setProducts((prev) => [...prev, p]); setAddingCard(false); setAddQuery(""); setAddResults([]); }}
                        className="px-5 py-4 hover:bg-slate-700 cursor-pointer flex justify-between items-center">
                        <div>
                          <p className="font-semibold">{p.name}</p>
                          <p className="text-slate-400 text-sm">{p.brand} {p.flavor && `· ${p.flavor}`} {p.weight && `· ${p.weight}`}</p>
                        </div>
                        <p className="text-xl font-bold text-green-400">${p.sale_price.toFixed(2)}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
