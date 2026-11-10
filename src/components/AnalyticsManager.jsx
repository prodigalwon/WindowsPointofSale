import { useState, useEffect, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";

// ── Helpers ───────────────────────────────────────────────────────────────────

function computeSince(allTime, num, unit) {
  if (allTime) return null;
  const n = Math.max(1, parseInt(num) || 1);
  const d = new Date();
  if (unit === "days")   d.setDate(d.getDate() - n);
  if (unit === "weeks")  d.setDate(d.getDate() - n * 7);
  if (unit === "months") d.setMonth(d.getMonth() - n);
  if (unit === "years")  d.setFullYear(d.getFullYear() - n);
  return d.toISOString().replace("T", " ").slice(0, 19);
}

function getBucket(dayStr, approxDays) {
  if (approxDays <= 90) return dayStr;
  if (approxDays <= 730) {
    const d = new Date(dayStr + "T00:00:00");
    const dow = d.getDay() || 7;
    d.setDate(d.getDate() - dow + 1);
    return d.toISOString().slice(0, 10);
  }
  return dayStr.slice(0, 7);
}

/** Bucket one product's raw points → Map<label, {scans, units, transactions}> */
function bucketProduct(rawPoints, approxDays) {
  const map = new Map();
  for (const pt of rawPoints) {
    const key = getBucket(pt.day, approxDays);
    if (!map.has(key)) map.set(key, { scans: 0, units: 0, transactions: 0 });
    const b = map.get(key);
    if (pt.event_type === "price_lookup")      b.scans        += pt.count;
    if (pt.event_type === "units_sold")        b.units        += pt.count;
    if (pt.event_type === "transaction_count") b.transactions += pt.count;
  }
  return map;
}

/** Build chart-ready { labels, series[] } across all products + active series. */
function buildChartData(productDataMap, products, activeSeries, allTime, num, unit) {
  const n = parseInt(num) || 1;
  let approxDays = Infinity;
  if (!allTime) {
    if (unit === "days")   approxDays = n;
    if (unit === "weeks")  approxDays = n * 7;
    if (unit === "months") approxDays = n * 30;
    if (unit === "years")  approxDays = n * 365;
  }

  // Bucket per product
  const bucketed = new Map();
  for (const p of products) {
    bucketed.set(p.id, bucketProduct(productDataMap[p.id] ?? [], approxDays));
  }

  // Union of all labels, sorted
  const labelSet = new Set();
  for (const m of bucketed.values()) for (const k of m.keys()) labelSet.add(k);
  const labels = [...labelSet].sort();

  // Build one series entry per product × activeSeries key
  // Each combination gets its own color index so lines are visually distinct
  const series = [];
  let colorIdx = 0;
  for (let pi = 0; pi < products.length; pi++) {
    const p = products[pi];
    const m = bucketed.get(p.id);
    for (const key of activeSeries) {
      series.push({
        productId:   p.id,
        productName: p.name + (p.flavor ? ` (${p.flavor})` : "") + (p.weight ? ` ${p.weight}` : ""),
        key,
        colorIdx:    colorIdx++,
        values:      labels.map((l) => m.get(l)?.[key] ?? 0),
      });
    }
  }

  return { labels, series };
}

// ── SVG Line Chart ─────────────────────────────────────────────────────────────

const PALETTE = [
  "#f59e0b", // amber
  "#22c55e", // green
  "#14b8a6", // teal
  "#8b5cf6", // violet
  "#f43f5e", // rose
  "#3b82f6", // blue
  "#fb923c", // orange
  "#ec4899", // pink
  "#06b6d4", // cyan
  "#84cc16", // lime
  "#a855f7", // purple
  "#ef4444", // red
  "#10b981", // emerald
  "#eab308", // yellow
];

const SERIES_DASH = {
  transactions: "",
  units:        "6 3",
  scans:        "2 4",
};

const SERIES_LABELS = {
  transactions: "Transactions",
  units:        "Units sold",
  scans:        "Price lookups",
};

const W = 820, H = 300;
const PAD = { l: 50, r: 20, t: 20, b: 60 };
const CW = W - PAD.l - PAD.r;
const CH = H - PAD.t - PAD.b;

function yPx(v, maxVal) {
  return PAD.t + CH - (v / Math.max(maxVal, 1)) * CH;
}

function Chart({ labels, series }) {
  if (!labels.length || !series.length) return (
    <div className="flex items-center justify-center h-40 text-slate-500 text-sm">
      No data for this period.
    </div>
  );

  const maxVal  = Math.max(1, ...series.flatMap((s) => s.values));
  const yTicks  = Array.from({ length: 5 }, (_, i) => Math.round((maxVal * (i + 1)) / 5));
  const xOf     = (i) => PAD.l + (i / Math.max(labels.length - 1, 1)) * CW;
  const maxLbls = Math.floor(CW / 60);
  const step    = Math.max(1, Math.ceil(labels.length / maxLbls));

  // Legend layout
  const LEGEND_ROW_H = 18;
  const LEGEND_COL_W = 220;
  const cols = Math.max(1, Math.floor(W / LEGEND_COL_W));
  const legendRows = Math.ceil(series.length / cols);
  const legendH = legendRows * LEGEND_ROW_H;
  const totalH = H + legendH;

  return (
    <svg viewBox={`0 0 ${W} ${totalH}`} className="w-full h-auto">
      {/* Grid + Y labels */}
      {[0, ...yTicks].map((v) => {
        const y = yPx(v, maxVal);
        return (
          <g key={v}>
            <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y}
              stroke={v === 0 ? "#475569" : "#1e293b"} strokeWidth={1} />
            <text x={PAD.l - 6} y={y + 4} textAnchor="end" fill="#64748b" fontSize={10}>{v}</text>
          </g>
        );
      })}

      <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={PAD.t + CH} stroke="#475569" strokeWidth={1} />

      {/* Lines */}
      {series.map((s, si) => {
        const color = PALETTE[s.colorIdx % PALETTE.length];
        const dash  = SERIES_DASH[s.key];
        const pts   = s.values.map((v, i) => `${xOf(i)},${yPx(v, maxVal)}`).join(" ");
        return (
          <g key={si}>
            <polyline points={pts} fill="none" stroke={color} strokeWidth={2.5}
              strokeLinejoin="round" strokeLinecap="round"
              strokeDasharray={dash || undefined} />
            {s.values.map((v, i) => (
              <circle key={i} cx={xOf(i)} cy={yPx(v, maxVal)} r={3}
                fill={color} stroke="#0f172a" strokeWidth={1.5} />
            ))}
          </g>
        );
      })}

      {/* X labels */}
      {labels.map((l, i) =>
        i % step === 0 ? (
          <text key={l} x={xOf(i)} y={H - PAD.b + 14}
            textAnchor="end" fill="#94a3b8" fontSize={9}
            transform={`rotate(-40,${xOf(i)},${H - PAD.b + 14})`}>
            {l}
          </text>
        ) : null
      )}

      {/* Legend below chart */}
      {series.map((s, si) => {
        const col   = si % cols;
        const row   = Math.floor(si / cols);
        const lx    = col * LEGEND_COL_W + 10;
        const ly    = H + row * LEGEND_ROW_H + 12;
        const color = PALETTE[s.colorIdx % PALETTE.length];
        const dash  = SERIES_DASH[s.key];
        return (
          <g key={si} transform={`translate(${lx}, ${ly})`}>
            <line x1={0} y1={0} x2={16} y2={0} stroke={color} strokeWidth={2.5}
              strokeLinecap="round" strokeDasharray={dash || undefined} />
            <circle cx={8} cy={0} r={3} fill={color} stroke="#0f172a" strokeWidth={1.5} />
            <text x={22} y={4} fill="#94a3b8" fontSize={9}>
              {s.productName} — {SERIES_LABELS[s.key]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

// ── Period filter ─────────────────────────────────────────────────────────────

function PeriodFilter({ allTime, onAllTimeChange, num, onNumChange, unit, onUnitChange }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 cursor-pointer select-none">
        <input type="checkbox" checked={allTime}
          onChange={(e) => onAllTimeChange(e.target.checked)}
          className="w-4 h-4 accent-amber-400" />
        <span className="text-sm font-semibold text-slate-300">All Time</span>
      </label>
      <span className="text-slate-500 text-sm">or past</span>
      <input type="number" min="1" value={num}
        onChange={(e) => onNumChange(e.target.value)} disabled={allTime}
        className="w-20 bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none disabled:opacity-35 disabled:cursor-not-allowed" />
      <select value={unit} onChange={(e) => onUnitChange(e.target.value)} disabled={allTime}
        className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none disabled:opacity-35 disabled:cursor-not-allowed">
        <option value="days">days</option>
        <option value="weeks">weeks</option>
        <option value="months">months</option>
        <option value="years">years</option>
      </select>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

const MAX_PRODUCTS = PALETTE.length;

export default function AnalyticsManager() {
  // Product search
  const [searchQuery, setSearchQuery]     = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [showDropdown, setShowDropdown]   = useState(false);
  const searchTimer = useRef(null);
  const dropdownRef = useRef(null);

  // Selected products list + their raw data
  const [selectedProducts, setSelectedProducts] = useState([]);
  const [productData, setProductData]           = useState({});

  // Series toggles
  const [showTransactions, setShowTransactions] = useState(true);
  const [showUnits, setShowUnits]               = useState(true);
  const [showScans, setShowScans]               = useState(false);

  // Period filter
  const [allTime, setAllTime] = useState(false);
  const [num, setNum]         = useState("30");
  const [unit, setUnit]       = useState("days");

  // Purchase history (recall view)
  const [showHistory, setShowHistory] = useState(false);
  const [historyData, setHistoryData] = useState({});
  const [historyLoading, setHistoryLoading] = useState(false);

  // Loading/error
  const [loading, setLoading] = useState(false);
  const [error, setError]     = useState(null);

  // Keep a ref to selectedProducts so the period-change effect can read it
  // without making selectedProducts a dependency (which would cause a reload loop)
  const selectedProductsRef = useRef(selectedProducts);
  useEffect(() => { selectedProductsRef.current = selectedProducts; }, [selectedProducts]);

  // ── Search ───────────────────────────────────────────────────────────────
  function handleSearchInput(val) {
    setSearchQuery(val);
    setShowDropdown(true);
    clearTimeout(searchTimer.current);
    if (!val.trim()) { setSearchResults([]); return; }
    searchTimer.current = setTimeout(async () => {
      try {
        const results = await invoke("search_products", { query: val });
        setSearchResults(results.slice(0, 10));
      } catch (_) {}
    }, 200);
  }

  async function addProduct(p) {
    if (selectedProducts.find((s) => s.id === p.id)) {
      setSearchQuery(""); setSearchResults([]); setShowDropdown(false); return;
    }
    setSearchQuery(""); setSearchResults([]); setShowDropdown(false);
    setSelectedProducts((prev) => [...prev, p]);
    setError(null);
    try {
      const since = computeSince(allTime, num, unit);
      const data  = await invoke("get_product_analytics", { productId: p.id, since });
      setProductData((prev) => ({ ...prev, [p.id]: data }));
    } catch (err) {
      setError(String(err));
    }
  }

  function removeProduct(id) {
    setSelectedProducts((prev) => prev.filter((p) => p.id !== id));
    setProductData((prev) => { const n = { ...prev }; delete n[id]; return n; });
    setHistoryData((prev) => { const n = { ...prev }; delete n[id]; return n; });
  }

  async function loadPurchaseHistory() {
    setShowHistory(true);
    setHistoryLoading(true);
    const since = computeSince(allTime, num, unit);
    try {
      const entries = await Promise.all(
        selectedProducts.map((p) =>
          invoke("get_product_purchase_history", { productId: p.id, since }).then((d) => [p.id, d])
        )
      );
      setHistoryData(Object.fromEntries(entries));
    } catch (_) {}
    setHistoryLoading(false);
  }

  // Close dropdown on outside click
  useEffect(() => {
    function handle(e) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target))
        setShowDropdown(false);
    }
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, []);

  // ── Reload all when period changes ───────────────────────────────────────
  useEffect(() => {
    const products = selectedProductsRef.current;
    if (!products.length) return;
    setLoading(true);
    setError(null);
    const since = computeSince(allTime, num, unit);
    Promise.all(
      products.map((p) =>
        invoke("get_product_analytics", { productId: p.id, since }).then((d) => [p.id, d])
      )
    )
      .then((entries) => { setProductData(Object.fromEntries(entries)); setLoading(false); })
      .catch((err)    => { setError(String(err)); setLoading(false); });
  }, [allTime, num, unit]);

  // ── Build chart data ─────────────────────────────────────────────────────
  const activeSeries = [
    showTransactions && "transactions",
    showUnits        && "units",
    showScans        && "scans",
  ].filter(Boolean);

  const { labels, series } = selectedProducts.length
    ? buildChartData(productData, selectedProducts, activeSeries, allTime, num, unit)
    : { labels: [], series: [] };

  // Totals per series key across all products
  const totals = {};
  for (const s of series) {
    totals[s.key] = (totals[s.key] ?? 0) + s.values.reduce((a, v) => a + v, 0);
  }

  return (
    <div className="p-8 space-y-5">
      {/* Header */}
      <div>
        <h3 className="text-lg font-bold text-amber-400">Sales Analytics</h3>
        <p className="text-slate-400 text-sm mt-1">
          Add up to {MAX_PRODUCTS} products to compare their trends over time.
        </p>
      </div>

      {/* Product search */}
      <div className="relative" ref={dropdownRef}>
        <label className="text-xs font-semibold uppercase tracking-wider text-slate-400 block mb-1">
          Add Product
        </label>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => handleSearchInput(e.target.value)}
          onFocus={() => searchQuery.trim() && setShowDropdown(true)}
          placeholder={selectedProducts.length >= MAX_PRODUCTS ? "Maximum products reached" : "Search by name, brand, UPC…"}
          disabled={selectedProducts.length >= MAX_PRODUCTS}
          className="w-full bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none text-sm disabled:opacity-40 disabled:cursor-not-allowed"
        />

        {showDropdown && searchResults.length > 0 && (
          <div className="absolute z-20 top-full mt-1 w-full bg-slate-800 border border-slate-600 rounded-xl shadow-xl overflow-hidden">
            {searchResults.map((p) => {
              const already = !!selectedProducts.find((s) => s.id === p.id);
              return (
                <button
                  key={p.id}
                  onMouseDown={() => !already && addProduct(p)}
                  className={`w-full text-left px-4 py-3 transition flex justify-between items-center ${
                    already ? "opacity-40 cursor-not-allowed" : "hover:bg-slate-700"
                  }`}
                >
                  <div>
                    <p className="text-sm font-semibold text-white">{p.name}</p>
                    <p className="text-xs text-slate-400">
                      {[p.brand, p.format?.replace(/_/g, " ")].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {already && <span className="text-xs text-slate-500">Added</span>}
                    <span className="text-green-400 font-mono text-sm">${p.sale_price.toFixed(2)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected product chips */}
      {selectedProducts.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selectedProducts.map((p, pi) => {
            const color = PALETTE[pi % PALETTE.length];
            return (
              <div
                key={p.id}
                className="flex items-center gap-2 px-3 py-1.5 rounded-full border text-sm font-medium"
                style={{ borderColor: color + "66", background: color + "18", color }}
              >
                <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: color }} />
                <span className="truncate max-w-48">
                  {p.name}{p.flavor ? ` · ${p.flavor}` : ""}{p.weight ? ` ${p.weight}` : ""}
                </span>
                <button
                  onClick={() => removeProduct(p.id)}
                  className="ml-1 opacity-60 hover:opacity-100 transition text-base leading-none"
                >
                  ×
                </button>
              </div>
            );
          })}
          {selectedProducts.length > 1 && (
            <button
              onClick={() => { setSelectedProducts([]); setProductData({}); }}
              className="px-3 py-1.5 rounded-full border border-slate-600 text-slate-400 hover:text-white text-xs transition"
            >
              Clear all
            </button>
          )}
        </div>
      )}

      {/* Controls */}
      {selectedProducts.length > 0 && (
        <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5 space-y-4">
          {/* Series toggles */}
          <div className="flex flex-wrap items-center gap-6">
            <p className="text-sm font-semibold text-slate-400 uppercase tracking-wider">Show</p>

            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input type="checkbox" checked={showTransactions}
                onChange={(e) => setShowTransactions(e.target.checked)}
                className="w-4 h-4 accent-amber-400" />
              <span className="flex items-center gap-2 text-sm text-slate-300">
                <span className="inline-block w-6 border-b-2 border-white/60" />
                Transaction count
              </span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input type="checkbox" checked={showUnits}
                onChange={(e) => setShowUnits(e.target.checked)}
                className="w-4 h-4 accent-green-400" />
              <span className="flex items-center gap-2 text-sm text-slate-300">
                <svg width="24" height="4" className="inline-block">
                  <line x1="0" y1="2" x2="24" y2="2" stroke="currentColor" strokeWidth="2.5"
                    strokeDasharray="6 3" strokeLinecap="round" />
                </svg>
                Units sold
              </span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input type="checkbox" checked={showScans}
                onChange={(e) => setShowScans(e.target.checked)}
                className="w-4 h-4 accent-teal-400" />
              <span className="flex items-center gap-2 text-sm text-slate-300">
                <svg width="24" height="4" className="inline-block">
                  <line x1="0" y1="2" x2="24" y2="2" stroke="currentColor" strokeWidth="2.5"
                    strokeDasharray="2 4" strokeLinecap="round" />
                </svg>
                Price lookups
              </span>
            </label>
          </div>

          {/* Period filter */}
          <div className="border-t border-slate-700 pt-4">
            <PeriodFilter
              allTime={allTime} onAllTimeChange={setAllTime}
              num={num}         onNumChange={setNum}
              unit={unit}       onUnitChange={setUnit}
            />
          </div>
        </div>
      )}

      {/* Chart area */}
      {selectedProducts.length > 0 && (
        <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5">
          {loading && (
            <div className="flex items-center justify-center h-40 text-slate-400 text-sm">Loading…</div>
          )}
          {error && (
            <div className="text-red-400 text-sm bg-red-500/10 border border-red-500/40 rounded-xl px-5 py-3">
              {error}
            </div>
          )}
          {!loading && !error && (
            <>
              {/* Totals row */}
              {activeSeries.length > 0 && (
                <div className="flex flex-wrap gap-6 mb-4">
                  {showTransactions && totals.transactions !== undefined && (
                    <div className="text-slate-400 text-sm">
                      <span className="text-white font-bold text-base">{totals.transactions ?? 0}</span>
                      {" "}total transactions
                    </div>
                  )}
                  {showUnits && totals.units !== undefined && (
                    <div className="text-slate-400 text-sm">
                      <span className="text-white font-bold text-base">{totals.units ?? 0}</span>
                      {" "}total units sold
                    </div>
                  )}
                  {showScans && totals.scans !== undefined && (
                    <div className="text-slate-400 text-sm">
                      <span className="text-white font-bold text-base">{totals.scans ?? 0}</span>
                      {" "}price lookups
                    </div>
                  )}
                  {showUnits && showTransactions && (totals.transactions ?? 0) > 0 && (
                    <div className="text-slate-500 text-sm self-center">
                      avg {((totals.units ?? 0) / totals.transactions).toFixed(1)} units/transaction
                    </div>
                  )}
                </div>
              )}

              {activeSeries.length > 0 ? (
                <Chart labels={labels} series={series} />
              ) : (
                <div className="flex items-center justify-center h-40 text-slate-500 text-sm">
                  Enable at least one data series above.
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Purchase history / recall section */}
      {selectedProducts.length > 0 && (
        <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="font-bold text-slate-200">Purchase History</h4>
              <p className="text-slate-500 text-xs mt-0.5">Who purchased these items — useful for recalls and outreach.</p>
            </div>
            <button
              onClick={loadPurchaseHistory}
              disabled={historyLoading}
              className="px-5 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl text-sm font-semibold transition"
            >
              {historyLoading ? "Loading…" : showHistory ? "Refresh" : "Show Buyers"}
            </button>
          </div>

          {showHistory && !historyLoading && selectedProducts.map((p, pi) => {
            const rows = historyData[p.id] ?? [];
            const color = PALETTE[pi % PALETTE.length];
            return (
              <div key={p.id} className="space-y-2">
                <p className="text-sm font-semibold" style={{ color }}>
                  {p.name}{p.flavor ? ` · ${p.flavor}` : ""}{p.weight ? ` ${p.weight}` : ""}
                  <span className="text-slate-500 font-normal ml-2">({rows.length} purchase{rows.length !== 1 ? "s" : ""})</span>
                </p>
                {rows.length === 0 ? (
                  <p className="text-slate-600 text-xs pl-3">No purchases in this period.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-700 text-xs text-slate-500 uppercase tracking-wider">
                          <th className="py-2 px-3 text-left">Customer</th>
                          <th className="py-2 px-3 text-left">Phone</th>
                          <th className="py-2 px-3 text-left">Email</th>
                          <th className="py-2 px-3 text-right">Qty</th>
                          <th className="py-2 px-3 text-left">Date</th>
                          <th className="py-2 px-3 text-left">Txn #</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => (
                          <tr key={i} className="border-b border-slate-700/50 hover:bg-slate-700/20">
                            <td className="py-1.5 px-3 text-white">
                              {r.nickname ?? r.full_name ?? <span className="text-slate-500 italic">Guest</span>}
                            </td>
                            <td className="py-1.5 px-3 text-slate-400 font-mono text-xs">{r.phone ?? "—"}</td>
                            <td className="py-1.5 px-3 text-slate-400 text-xs">{r.email ?? "—"}</td>
                            <td className="py-1.5 px-3 text-right text-white font-semibold">{r.quantity}</td>
                            <td className="py-1.5 px-3 text-slate-400 text-xs whitespace-nowrap">
                              {r.purchased_at?.slice(0, 16).replace("T", " ")}
                            </td>
                            <td className="py-1.5 px-3 text-slate-500 text-xs font-mono">#{r.transaction_id}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {selectedProducts.length === 0 && (
        <div className="flex items-center justify-center h-40 text-slate-500 text-sm border border-slate-700 border-dashed rounded-2xl">
          Search for a product above to view its analytics.
        </div>
      )}
    </div>
  );
}
