import { useState, useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";

// Fields shown in the merge comparison panel, in display order
const MERGE_FIELDS = [
  { key: "name",        label: "Name",        price: false },
  { key: "upc",         label: "UPC",         price: false },
  { key: "sku",         label: "SKU",         price: false },
  { key: "brand",       label: "Brand",       price: false },
  { key: "category",    label: "Category",    price: false },
  { key: "product_type", label: "Type",       price: false },
  { key: "gender",      label: "Gender",      price: false },
  { key: "size",        label: "Size",        price: false },
  { key: "color",       label: "Color",       price: false },
  { key: "material",    label: "Material",    price: false },
  { key: "style",       label: "Style #",     price: false },
  { key: "channel",     label: "Channel",     price: false },
  { key: "catalogs",    label: "Catalogs",    price: false },
  { key: "sale_price",  label: "Sale Price",  price: true  },
  { key: "description", label: "Description", price: false },
  { key: "keywords",    label: "Keywords",    price: false },
];

function fmt(field, product) {
  const v = product[field.key];
  if (v == null || v === "") return <span className="text-slate-600 italic">—</span>;
  if (field.price) return `$${Number(v).toFixed(2)}`;
  if (field.key === "category") return String(v).replace(/_/g, " ");
  return String(v);
}

/** The merge panel for a group of 2+ duplicate products.
 *  Each field row shows one column per source record. Clicking a cell selects
 *  that record's value for the new merged product. A brand-new product record
 *  is created; all originals are deactivated (not deleted). */
function MergePanel({ products, onMerged, onCancel }) {
  // choices: field key → index into `products` array
  const [choices, setChoices] = useState(() => {
    const init = {};
    for (const f of MERGE_FIELDS) init[f.key] = 0;
    return init;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Pre-select all fields from a given record
  function selectAll(idx) {
    const next = {};
    for (const f of MERGE_FIELDS) next[f.key] = idx;
    setChoices(next);
  }

  async function handleMerge() {
    setLoading(true);
    setError(null);
    try {
      const src = (key) => products[choices[key]];
      const product = {
        name:        String(src("name").name        ?? "").trim() || products[0].name,
        sku:         src("sku").sku         ?? null,
        upc:         src("upc").upc         ?? null,
        brand:       src("brand").brand     ?? null,
        category:    src("category").category     ?? null,
        product_type: src("product_type").product_type ?? null,
        gender:      src("gender").gender   ?? null,
        size:        src("size").size       ?? null,
        color:       src("color").color     ?? null,
        material:    src("material").material     ?? null,
        style:       src("style").style     ?? null,
        channel:     src("channel").channel ?? null,
        catalogs:    src("catalogs").catalogs     ?? null,
        description: src("description").description ?? null,
        keywords:    src("keywords").keywords     ?? null,
        thumbnail:   products[0]?.thumbnail ?? null,
        active:      1,
        sale_price:  Number(src("sale_price").sale_price) || 0,
      };
      await invoke("merge_products", {
        sourceIds: products.map((p) => p.id),
        product,
      });
      onMerged();
    } catch (err) {
      setError(String(err));
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="bg-slate-800 border border-slate-600 rounded-2xl shadow-2xl w-full max-w-5xl my-8">
        {/* Header */}
        <div className="px-8 py-5 border-b border-slate-700 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold text-amber-400">Merge Duplicate Products</h3>
            <p className="text-slate-400 text-sm mt-0.5">
              Click any cell to select that record's value for the new merged product.
              All {products.length} originals will be deactivated — their data is preserved for reporting.
            </p>
          </div>
          <button onClick={onCancel} className="text-slate-400 hover:text-white text-2xl leading-none transition">×</button>
        </div>

        {/* Quick-select row */}
        <div className="px-8 py-3 border-b border-slate-700 flex items-center gap-3 flex-wrap">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Use all fields from:</span>
          {products.map((p, idx) => (
            <button
              key={p.id}
              onClick={() => selectAll(idx)}
              className="px-3 py-1.5 rounded-lg border border-slate-600 hover:border-amber-500 text-slate-300 hover:text-amber-300 text-xs font-semibold transition"
            >
              #{p.id} — {p.name}{p.size ? ` · ${p.size}` : ""}
            </button>
          ))}
        </div>

        {/* Field comparison table */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-slate-700 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-6 text-left w-28">Field</th>
                {products.map((p) => (
                  <th key={p.id} className="py-3 px-4 text-left whitespace-nowrap">
                    ID #{p.id}
                    {!p.active && <span className="ml-1.5 text-slate-600 normal-case font-normal tracking-normal">(inactive)</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {MERGE_FIELDS.map((field) => {
                const values = products.map((p) => String(p[field.key] ?? ""));
                const allSame = values.every((v) => v === values[0]);
                return (
                  <tr key={field.key} className="border-b border-slate-700/50">
                    <td className="py-2 px-6 text-slate-500 font-medium whitespace-nowrap">{field.label}</td>
                    {products.map((p, idx) => {
                      const chosen = choices[field.key] === idx;
                      return (
                        <td key={p.id} className="py-2 px-4">
                          {allSame ? (
                            <span className="text-slate-400">{fmt(field, p)}</span>
                          ) : (
                            <button
                              onClick={() => setChoices((prev) => ({ ...prev, [field.key]: idx }))}
                              className={`w-full text-left px-3 py-1.5 rounded-lg border transition ${
                                chosen
                                  ? "bg-amber-500/15 border-amber-500 text-amber-200 font-semibold"
                                  : "border-slate-600 text-slate-300 hover:border-slate-400"
                              }`}
                            >
                              {chosen && <span className="mr-1.5 text-amber-400">✓</span>}
                              {fmt(field, p)}
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Footer */}
        <div className="px-8 py-5 border-t border-slate-700 flex items-center justify-between gap-4">
          {error ? (
            <p className="text-red-400 text-sm flex-1">{error}</p>
          ) : (
            <p className="text-slate-500 text-sm flex-1">
              A new active record will be created with the selected values; its inventory
              is the combined stock of all {products.length} source records, which will be deactivated.
            </p>
          )}
          <div className="flex gap-3">
            <button onClick={onCancel}
              className="px-6 py-2.5 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold text-sm transition">
              Cancel
            </button>
            <button onClick={handleMerge} disabled={loading}
              className="px-8 py-2.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-40 rounded-xl font-semibold text-sm transition">
              {loading ? "Creating merged record…" : `Confirm Merge (${products.length} records → 1 new)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export default function DuplicatesManager() {
  const [groups, setGroups]     = useState(null); // null = not loaded yet
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState(null);
  const [merging, setMerging]   = useState(null); // Product[] — the whole duplicate group
  const [scanMsg, setScanMsg]   = useState(null);

  // USB barcode scanner support
  const barcodeRef = useRef("");
  const barcodeTimer = useRef(null);

  const handleKeyDown = useCallback(
    (e) => {
      if (merging) return; // don't capture while merge panel is open
      if (e.key === "Enter") {
        clearTimeout(barcodeTimer.current);
        const scanned = barcodeRef.current.trim();
        barcodeRef.current = "";
        if (scanned.length > 0) handleBarcodeScan(scanned);
      } else if (e.key.length === 1) {
        barcodeRef.current += e.key;
        clearTimeout(barcodeTimer.current);
        barcodeTimer.current = setTimeout(() => { barcodeRef.current = ""; }, 100);
      }
    },
    [merging, groups]
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  async function handleBarcodeScan(upc) {
    setScanMsg(null);
    setError(null);
    try {
      const products = await invoke("get_duplicates_by_upc", { upc });
      if (products.length === 0) {
        setScanMsg(`No products found for UPC: ${upc}`);
      } else if (products.length === 1) {
        setScanMsg(`Only one record for UPC ${upc} — no duplicates to merge.`);
      } else {
        setMerging(products);
      }
    } catch (err) {
      setError(String(err));
    }
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await invoke("get_duplicate_products");
      setGroups(data);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  function handleMerged() {
    setMerging(null);
    load(); // reload to remove the resolved group
  }

  return (
    <div className="p-8 space-y-5">
      {merging && (
        <MergePanel
          products={merging}
          onMerged={handleMerged}
          onCancel={() => setMerging(null)}
        />
      )}

      <div>
        <h3 className="text-lg font-bold text-amber-400">Merge Duplicates</h3>
        <p className="text-slate-400 text-sm mt-1">
          Finds products that share a UPC. Merging creates a new record with your chosen field values,
          reassigns all sales history to it, and deactivates the originals — preserving them for reporting.
        </p>
        <p className="text-slate-500 text-xs mt-1">
          You can also scan a barcode to jump directly to that product's duplicates.
        </p>
      </div>

      {scanMsg && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-5 py-3 text-amber-300 text-sm">{scanMsg}</div>
      )}

      <button
        onClick={load}
        disabled={loading}
        className="flex items-center gap-2 px-6 py-3 bg-slate-700 hover:bg-slate-600 border border-slate-500 hover:border-amber-500 rounded-xl font-semibold text-sm transition disabled:opacity-50"
      >
        {loading ? "Scanning…" : groups === null ? "Scan for Duplicates" : "Refresh"}
      </button>

      {error && (
        <div className="bg-red-500/10 border border-red-500/40 rounded-xl px-5 py-3 text-red-400 text-sm">{error}</div>
      )}

      {groups !== null && !loading && (
        groups.length === 0 ? (
          <div className="flex items-center justify-center h-32 text-slate-500 text-sm border border-slate-700 border-dashed rounded-2xl">
            No duplicate UPCs found.
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-slate-400 text-sm">
              Found <span className="text-white font-bold">{groups.length}</span> duplicate group{groups.length !== 1 ? "s" : ""}.
            </p>

            {groups.map((group, gi) => (
              <div key={gi} className="bg-slate-800 border border-slate-700 rounded-2xl overflow-hidden">
                {/* Group header */}
                <div className="px-6 py-3 bg-slate-700/40 border-b border-slate-700 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">UPC</span>
                    <span className="font-mono text-amber-300 text-sm">{group[0].upc}</span>
                    <span className="text-slate-600 text-xs">·</span>
                    <span className="text-slate-400 text-xs">{group.length} records</span>
                  </div>
                  <button
                    onClick={() => setMerging(group)}
                    className="px-4 py-1.5 bg-amber-600/20 hover:bg-amber-600/40 border border-amber-500/50 hover:border-amber-400 text-amber-300 hover:text-amber-200 rounded-lg text-xs font-semibold transition whitespace-nowrap"
                  >
                    Merge Group →
                  </button>
                </div>

                {/* Product rows */}
                <div className="divide-y divide-slate-700/50">
                  {group.map((product) => (
                    <div key={product.id} className="px-6 py-4">
                      <div className="flex items-center gap-3 flex-wrap">
                        <span className="text-xs text-slate-500 font-mono">#{product.id}</span>
                        <span className="font-semibold text-white">{product.name}</span>
                        {product.brand && <span className="text-slate-400 text-sm">{product.brand}</span>}
                        {product.size && <span className="text-slate-400 text-sm">· {product.size}</span>}
                        {product.color && <span className="text-slate-400 text-sm">· {product.color}</span>}
                      </div>
                      <div className="flex gap-4 mt-1 flex-wrap">
                        {product.sku && (
                          <span className="text-xs text-slate-500">SKU: <span className="text-slate-300">{product.sku}</span></span>
                        )}
                        {product.category && (
                          <span className="text-xs text-slate-500">Category: <span className="text-slate-300">{product.category.replace(/_/g, " ")}</span></span>
                        )}
                        <span className="text-xs text-slate-500">Price: <span className="text-green-400">${product.sale_price.toFixed(2)}</span></span>
                        <span className={`text-xs ${product.active ? "text-green-500" : "text-slate-500"}`}>
                          {product.active ? "Active" : "Inactive"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )
      )}
    </div>
  );
}
