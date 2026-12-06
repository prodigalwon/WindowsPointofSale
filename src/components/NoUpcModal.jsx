import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Modal that lists all active products without a UPC so the user can
 * select one by hand instead of scanning a barcode.
 *
 * Props:
 *   onSelect(product) — called when the user picks a product
 *   onCancel()        — called when the user dismisses the modal
 */
export default function NoUpcModal({ onSelect, onCancel }) {
  const [products, setProducts] = useState([]);
  const [filter, setFilter]     = useState("");
  const [loading, setLoading]   = useState(true);
  const inputRef = useRef(null);

  useEffect(() => {
    invoke("get_products_without_upc")
      .then(setProducts)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  // Auto-focus the filter input once loaded
  useEffect(() => {
    if (!loading) inputRef.current?.focus();
  }, [loading]);

  const filtered = products.filter((p) => {
    const q = filter.toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      (p.brand  ?? "").toLowerCase().includes(q) ||
      (p.size   ?? "").toLowerCase().includes(q) ||
      (p.color  ?? "").toLowerCase().includes(q) ||
      (p.category ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-slate-800 border border-slate-600 rounded-2xl shadow-2xl w-full max-w-lg max-h-[85vh] flex flex-col">

        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b border-slate-700">
          <h3 className="text-xl font-bold text-amber-400">No Barcode Items</h3>
          <p className="text-slate-400 text-sm mt-1">
            Select a product that doesn't have a barcode.
          </p>
          <input
            ref={inputRef}
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by name, brand, size, color…"
            className="mt-3 w-full bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-2.5 text-white outline-none text-sm"
          />
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-700/60">
          {loading && (
            <p className="text-slate-500 text-sm text-center py-8">Loading…</p>
          )}

          {!loading && filtered.length === 0 && (
            <p className="text-slate-500 text-sm text-center py-8">
              {products.length === 0
                ? "No products without a UPC found."
                : "No products match the filter."}
            </p>
          )}

          {filtered.map((p) => (
            <button
              key={p.id}
              onClick={() => onSelect(p)}
              className="w-full text-left px-6 py-4 hover:bg-slate-700 transition flex items-center justify-between gap-4"
            >
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-white truncate">{p.name}</p>
                <p className="text-slate-400 text-xs mt-0.5">
                  {[p.brand, p.category?.replace(/_/g, " "), p.size, p.color]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <span className="text-green-400 font-bold text-lg shrink-0">
                ${p.sale_price.toFixed(2)}
              </span>
            </button>
          ))}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-700">
          <button
            onClick={onCancel}
            className="w-full py-2.5 bg-slate-700 hover:bg-slate-600 rounded-xl text-sm font-semibold transition text-slate-300"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
