import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// Fields shown in the merge comparison panel, in display order
const MERGE_FIELDS = [
  { key: "name",        label: "Name",        price: false },
  { key: "upc",         label: "UPC",         price: false },
  { key: "sku",         label: "SKU",         price: false },
  { key: "brand",       label: "Brand",       price: false },
  { key: "flavor",      label: "Flavor",      price: false },
  { key: "weight",      label: "Weight",      price: false },
  { key: "format",      label: "Format",      price: false },
  { key: "category",    label: "Category",    price: false },
  { key: "base_unit",   label: "Base Unit",   price: false },
  { key: "sale_price",  label: "Sale Price",  price: true  },
  { key: "description", label: "Description", price: false },
  { key: "keywords",    label: "Keywords",    price: false },
];

function fmt(field, product) {
  const v = product[field.key];
  if (v == null || v === "") return <span className="text-slate-600 italic">—</span>;
  if (field.price) return `$${Number(v).toFixed(2)}`;
  if (field.key === "format") return String(v).replace(/_/g, " ");
  return String(v);
}

/** The side-by-side merge panel for a pair of products. */
function MergePanel({ a, b, onMerged, onCancel }) {
  // keepId: whose product record (ID) survives in the DB
  const [keepId, setKeepId] = useState(a.id);
  // choices: for each field key, 'a' or 'b' — whose VALUE to use
  const [choices, setChoices] = useState(() => {
    const init = {};
    for (const f of MERGE_FIELDS) init[f.key] = "a";
    return init;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // When the user flips which record to keep, default all field choices to that record
  function switchKeep(id) {
    setKeepId(id);
    const side = id === a.id ? "a" : "b";
    const next = {};
    for (const f of MERGE_FIELDS) next[f.key] = side;
    setChoices(next);
  }

  async function handleMerge() {
    setLoading(true);
    setError(null);
    try {
      const deleteId = keepId === a.id ? b.id : a.id;
      // Build the merged product from choices
      const src = (side) => side === "a" ? a : b;
      const product = {
        name:        String(src(choices.name).name        ?? "").trim() || a.name,
        sku:         src(choices.sku).sku         ?? null,
        upc:         src(choices.upc).upc         ?? null,
        brand:       src(choices.brand).brand     ?? null,
        flavor:      src(choices.flavor).flavor   ?? null,
        weight:      src(choices.weight).weight   ?? null,
        format:      src(choices.format).format   ?? null,
        category:    src(choices.category).category     ?? null,
        base_unit:   src(choices.base_unit).base_unit   ?? null,
        description: src(choices.description).description ?? null,
        keywords:    src(choices.keywords).keywords     ?? null,
        thumbnail:   src(choices.thumbnail ?? "a").thumbnail ?? null,
        active:      1,
        sale_price:  Number(src(choices.sale_price).sale_price) || 0,
      };
      await invoke("merge_products", { keepId, deleteId, product });
      onMerged();
    } catch (err) {
      setError(String(err));
      setLoading(false);
    }
  }

  const keeper = keepId === a.id ? "a" : "b";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="bg-slate-800 border border-slate-600 rounded-2xl shadow-2xl w-full max-w-4xl my-8">
        {/* Header */}
        <div className="px-8 py-5 border-b border-slate-700 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold text-amber-400">Merge Duplicate Products</h3>
            <p className="text-slate-400 text-sm mt-0.5">
              Choose which record to keep, then select the best value for each field.
            </p>
          </div>
          <button onClick={onCancel} className="text-slate-400 hover:text-white text-2xl leading-none transition">×</button>
        </div>

        {/* Keep selector */}
        <div className="px-8 py-4 border-b border-slate-700 flex gap-4">
          <span className="text-sm font-semibold text-slate-400 self-center">Keep record:</span>
          {[{ p: a, side: "a" }, { p: b, side: "b" }].map(({ p, side }) => (
            <button
              key={p.id}
              onClick={() => switchKeep(p.id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl border text-sm font-semibold transition ${
                keepId === p.id
                  ? "bg-amber-500/20 border-amber-500 text-amber-300"
                  : "border-slate-600 text-slate-400 hover:border-slate-400"
              }`}
            >
              {keepId === p.id && <span className="text-amber-400">✓</span>}
              ID #{p.id} — {p.name}
              {p.weight && <span className="text-slate-500 font-normal">{p.weight}</span>}
            </button>
          ))}
        </div>

        {/* Field comparison table */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-slate-700 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-6 text-left w-32">Field</th>
                <th className="py-3 px-4 text-left">
                  ID #{a.id}
                  {keeper === "a" && <span className="ml-2 text-amber-400 normal-case font-normal tracking-normal">(kept)</span>}
                </th>
                <th className="py-3 px-4 text-left">
                  ID #{b.id}
                  {keeper === "b" && <span className="ml-2 text-amber-400 normal-case font-normal tracking-normal">(kept)</span>}
                </th>
              </tr>
            </thead>
            <tbody>
              {MERGE_FIELDS.map((field) => {
                const vA = a[field.key];
                const vB = b[field.key];
                const same = String(vA ?? "") === String(vB ?? "");
                return (
                  <tr key={field.key} className="border-b border-slate-700/50">
                    <td className="py-2 px-6 text-slate-500 font-medium whitespace-nowrap">{field.label}</td>
                    {(["a", "b"]).map((side) => {
                      const p = side === "a" ? a : b;
                      const chosen = choices[field.key] === side;
                      return (
                        <td key={side} className="py-2 px-4">
                          {same ? (
                            <span className="text-slate-400">{fmt(field, p)}</span>
                          ) : (
                            <button
                              onClick={() => setChoices((prev) => ({ ...prev, [field.key]: side }))}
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
          {error && (
            <p className="text-red-400 text-sm flex-1">{error}</p>
          )}
          {!error && (
            <p className="text-slate-500 text-sm flex-1">
              All transaction history will be reassigned to the kept record.
            </p>
          )}
          <div className="flex gap-3">
            <button onClick={onCancel}
              className="px-6 py-2.5 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold text-sm transition">
              Cancel
            </button>
            <button onClick={handleMerge} disabled={loading}
              className="px-8 py-2.5 bg-red-700 hover:bg-red-600 disabled:opacity-40 rounded-xl font-semibold text-sm transition">
              {loading ? "Merging…" : "Confirm Merge & Delete Duplicate"}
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
  const [merging, setMerging]   = useState(null); // { a: Product, b: Product }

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
          a={merging.a}
          b={merging.b}
          onMerged={handleMerged}
          onCancel={() => setMerging(null)}
        />
      )}

      <div>
        <h3 className="text-lg font-bold text-amber-400">Merge Duplicates</h3>
        <p className="text-slate-400 text-sm mt-1">
          Finds products that share a UPC. Merging reassigns all sales history to the
          surviving record and deletes the other.
        </p>
      </div>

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
                <div className="px-6 py-3 bg-slate-700/40 border-b border-slate-700 flex items-center gap-3">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">UPC</span>
                  <span className="font-mono text-amber-300 text-sm">{group[0].upc}</span>
                  <span className="text-slate-600 text-xs">·</span>
                  <span className="text-slate-400 text-xs">{group.length} records</span>
                </div>

                {/* Product rows */}
                <div className="divide-y divide-slate-700/50">
                  {group.map((product) => (
                    <div key={product.id} className="px-6 py-4 flex items-start justify-between gap-4">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-3 flex-wrap">
                          <span className="text-xs text-slate-500 font-mono">#{product.id}</span>
                          <span className="font-semibold text-white">{product.name}</span>
                          {product.brand && <span className="text-slate-400 text-sm">{product.brand}</span>}
                          {product.flavor && <span className="text-slate-400 text-sm">· {product.flavor}</span>}
                          {product.weight && <span className="text-slate-400 text-sm">· {product.weight}</span>}
                        </div>
                        <div className="flex gap-4 mt-1 flex-wrap">
                          {product.sku && (
                            <span className="text-xs text-slate-500">SKU: <span className="text-slate-300">{product.sku}</span></span>
                          )}
                          {product.format && (
                            <span className="text-xs text-slate-500">Format: <span className="text-slate-300">{product.format.replace(/_/g, " ")}</span></span>
                          )}
                          <span className="text-xs text-slate-500">Price: <span className="text-green-400">${product.sale_price.toFixed(2)}</span></span>
                          <span className={`text-xs ${product.active ? "text-green-500" : "text-slate-500"}`}>
                            {product.active ? "Active" : "Inactive"}
                          </span>
                        </div>
                      </div>

                      {/* Merge buttons — only show for pairs within this group */}
                      <div className="flex gap-2 flex-shrink-0">
                        {group
                          .filter((other) => other.id !== product.id)
                          .map((other) => (
                            <button
                              key={other.id}
                              onClick={() => setMerging({ a: product, b: other })}
                              className="px-4 py-2 bg-slate-700 hover:bg-amber-600/30 border border-slate-600 hover:border-amber-500 text-slate-300 hover:text-amber-300 rounded-lg text-xs font-semibold transition whitespace-nowrap"
                            >
                              Merge with #{other.id}
                            </button>
                          ))}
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
