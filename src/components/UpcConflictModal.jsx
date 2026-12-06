const FIELD_LABELS = [
  { key: "brand",       label: "Brand" },
  { key: "category",    label: "Category" },
  { key: "product_type", label: "Type" },
  { key: "gender",      label: "Gender" },
  { key: "size",        label: "Size" },
  { key: "color",       label: "Color" },
  { key: "material",    label: "Material" },
  { key: "style",       label: "Style #" },
  { key: "sku",         label: "SKU" },
  { key: "keywords",    label: "Keywords" },
  { key: "description", label: "Description" },
];

export default function UpcConflictModal({ products, onSelect, onCancel }) {
  // Fields where at least two products differ
  const diffFields = new Set(
    FIELD_LABELS
      .map((f) => f.key)
      .concat(["sale_price"])
      .filter((key) => {
        const vals = products.map((p) => p[key] ?? null);
        return vals.some((v) => v !== vals[0]);
      })
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-slate-800 border border-amber-500 rounded-2xl shadow-2xl w-full max-w-[95vw] max-h-[90vh] overflow-y-auto p-6 space-y-5">

        {/* Header */}
        <div>
          <h3 className="text-xl font-bold text-amber-400">Duplicate UPC — Select the Correct Product</h3>
          <p className="text-slate-400 text-sm mt-1">
            Multiple products share UPC{" "}
            <span className="font-mono text-white">{products[0]?.upc}</span>.{" "}
            Highlighted fields differ between products.
          </p>
        </div>

        {/* Product cards */}
        <div className="flex gap-4 overflow-x-auto pb-2">
          {products.map((p) => (
            <div key={p.id} className="bg-slate-700 rounded-xl p-5 flex flex-col gap-3 shrink-0">

              {/* Select button + Name */}
              <div className="flex items-center gap-3">
                <button
                  onClick={() => onSelect(p)}
                  className="shrink-0 px-4 py-2 bg-green-600 hover:bg-green-500 rounded-xl font-semibold transition text-sm"
                >
                  Select
                </button>
                <div className={`flex-1 font-bold px-3 py-2 rounded-lg ${
                  diffFields.has("name")
                    ? "bg-amber-500/20 border border-amber-500/60 text-amber-200"
                    : "text-white"
                }`}>
                  {p.name}
                </div>
              </div>

              {/* Field rows — only show fields where at least one product has a value */}
              <div className="space-y-1.5 text-sm flex-1">
                {FIELD_LABELS.filter(({ key }) =>
                  products.some((pr) => pr[key] != null && pr[key] !== "")
                ).map(({ key, label }) => (
                  <div
                    key={key}
                    className={`flex gap-2 px-3 py-1.5 rounded-lg ${
                      diffFields.has(key)
                        ? "bg-amber-500/20 border border-amber-500/50"
                        : "bg-slate-600/50"
                    }`}
                  >
                    <span className="text-slate-400 w-20 shrink-0">{label}</span>
                    <span className={diffFields.has(key) ? "text-amber-200 font-semibold" : "text-white"}>
                      {p[key] ?? "—"}
                    </span>
                  </div>
                ))}
              </div>

              {/* Price */}
              <div className={`text-center py-3 rounded-lg ${
                diffFields.has("sale_price")
                  ? "bg-amber-500/20 border-2 border-amber-500"
                  : "bg-slate-600"
              }`}>
                <p className="text-slate-400 text-xs mb-0.5">Sale Price</p>
                <p className={`text-3xl font-bold ${
                  diffFields.has("sale_price") ? "text-amber-300" : "text-green-400"
                }`}>
                  ${p.sale_price.toFixed(2)}
                </p>
              </div>


            </div>
          ))}
        </div>

        {/* Cancel */}
        {onCancel && (
          <button
            onClick={onCancel}
            className="w-full py-2 bg-slate-700 hover:bg-slate-600 rounded-xl text-sm font-semibold transition text-slate-300"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
