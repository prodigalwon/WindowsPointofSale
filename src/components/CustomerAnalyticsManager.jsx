import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";

// ── Helpers ────────────────────────────────────────────────────────────────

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

function fmt$(v) {
  return "$" + v.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fmtDate(str) {
  if (!str) return "—";
  return str.slice(0, 10);
}

function customerLabel(c) {
  return c.full_name ? `${c.nickname} (${c.full_name})` : c.nickname;
}

/** Bucket one customer's raw data points → Map<bucketKey, {spend, visits}> */
function bucketCustomer(rawPoints, approxDays) {
  const map = new Map();
  for (const pt of rawPoints) {
    const key = getBucket(pt.day, approxDays);
    if (!map.has(key)) map.set(key, { spend: 0, visits: 0 });
    const b = map.get(key);
    if (pt.event_type === "spend")  b.spend  += pt.value;
    if (pt.event_type === "visits") b.visits += pt.value;
  }
  return map;
}

/** Build chart-ready { labels, series } for the given metric. */
function buildChartData(customerDataMap, customers, metric, allTime, num, unit) {
  const n = parseInt(num) || 1;
  let approxDays = Infinity;
  if (!allTime) {
    if (unit === "days")   approxDays = n;
    if (unit === "weeks")  approxDays = n * 7;
    if (unit === "months") approxDays = n * 30;
    if (unit === "years")  approxDays = n * 365;
  }

  const bucketed = new Map();
  for (const c of customers) {
    bucketed.set(c.id, bucketCustomer(customerDataMap[c.id] ?? [], approxDays));
  }

  const labelSet = new Set();
  for (const m of bucketed.values()) for (const k of m.keys()) labelSet.add(k);
  const labels = [...labelSet].sort();

  const series = customers.map((c, ci) => {
    const m = bucketed.get(c.id);
    const values = labels.map((l) => {
      const b = m.get(l);
      if (!b) return 0;
      if (metric === "spend")  return b.spend;
      if (metric === "visits") return b.visits;
      if (metric === "avg")    return b.visits > 0 ? b.spend / b.visits : 0;
      return 0;
    });
    return { customerId: c.id, customerName: customerLabel(c), colorIdx: ci, values };
  });

  return { labels, series };
}

// ── Palette ────────────────────────────────────────────────────────────────

const PALETTE = [
  "#f59e0b", // amber
  "#22c55e", // green
  "#14b8a6", // teal
  "#8b5cf6", // violet
  "#f43f5e", // rose
  "#3b82f6", // blue
  "#fb923c", // orange
];

// ── SVG Line Chart ─────────────────────────────────────────────────────────

const W = 820, H = 300;
const PAD = { l: 72, r: 20, t: 20, b: 60 };
const CW = W - PAD.l - PAD.r;
const CH = H - PAD.t - PAD.b;

function yPx(v, maxVal) {
  return PAD.t + CH - (v / Math.max(maxVal, 1)) * CH;
}

function Chart({ labels, series, metric }) {
  if (!labels.length || !series.length) return (
    <div className="flex items-center justify-center h-40 text-slate-500 text-sm">
      No data for this period.
    </div>
  );

  const maxVal = Math.max(1, ...series.flatMap((s) => s.values));
  const yTicks = Array.from({ length: 5 }, (_, i) =>
    Math.round((maxVal * (i + 1)) / 5 * 100) / 100
  );
  const xOf     = (i) => PAD.l + (i / Math.max(labels.length - 1, 1)) * CW;
  const maxLbls = Math.floor(CW / 60);
  const step    = Math.max(1, Math.ceil(labels.length / maxLbls));

  function fmtY(v) {
    if (metric === "visits") return String(Math.round(v));
    if (v >= 1000) return "$" + (v / 1000).toFixed(1) + "k";
    return "$" + v.toFixed(0);
  }

  const LEGEND_ROW_H = 18;
  const LEGEND_COL_W = 260;
  const cols      = Math.max(1, Math.floor(W / LEGEND_COL_W));
  const legendRows = Math.ceil(series.length / cols);
  const legendH    = legendRows * LEGEND_ROW_H;
  const totalH     = H + legendH;

  return (
    <svg viewBox={`0 0 ${W} ${totalH}`} className="w-full h-auto">
      {/* Grid + Y labels */}
      {[0, ...yTicks].map((v) => {
        const y = yPx(v, maxVal);
        return (
          <g key={v}>
            <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y}
              stroke={v === 0 ? "#475569" : "#1e293b"} strokeWidth={1} />
            <text x={PAD.l - 6} y={y + 4} textAnchor="end" fill="#64748b" fontSize={10}>
              {fmtY(v)}
            </text>
          </g>
        );
      })}
      <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={PAD.t + CH} stroke="#475569" strokeWidth={1} />

      {/* Lines */}
      {series.map((s, si) => {
        const color = PALETTE[s.colorIdx % PALETTE.length];
        const pts   = s.values.map((v, i) => `${xOf(i)},${yPx(v, maxVal)}`).join(" ");
        return (
          <g key={si}>
            <polyline points={pts} fill="none" stroke={color} strokeWidth={2.5}
              strokeLinejoin="round" strokeLinecap="round" />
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

      {/* Legend */}
      {series.map((s, si) => {
        const col   = si % cols;
        const row   = Math.floor(si / cols);
        const lx    = col * LEGEND_COL_W + 10;
        const ly    = H + row * LEGEND_ROW_H + 12;
        const color = PALETTE[s.colorIdx % PALETTE.length];
        return (
          <g key={si} transform={`translate(${lx}, ${ly})`}>
            <line x1={0} y1={0} x2={16} y2={0} stroke={color} strokeWidth={2.5} strokeLinecap="round" />
            <circle cx={8} cy={0} r={3} fill={color} stroke="#0f172a" strokeWidth={1.5} />
            <text x={22} y={4} fill="#94a3b8" fontSize={9}>{s.customerName}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ── Period Filter ──────────────────────────────────────────────────────────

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

// ── Main Component ─────────────────────────────────────────────────────────

const MAX_CUSTOMERS  = PALETTE.length;
const TOP_N_OPTIONS  = [10, 25, 50];
const METRIC_OPTIONS = [
  { key: "spend",  label: "Total Spend" },
  { key: "visits", label: "Visit Frequency" },
  { key: "avg",    label: "Avg Per Visit" },
];

export default function CustomerAnalyticsManager() {
  // Period filter
  const [allTime, setAllTime] = useState(false);
  const [num, setNum]         = useState("30");
  const [unit, setUnit]       = useState("days");

  // Top spenders leaderboard
  const [topN, setTopN]               = useState(10);
  const [topCustomers, setTopCustomers] = useState([]);
  const [leaderLoading, setLeaderLoading] = useState(false);
  const [leaderError, setLeaderError]     = useState(null);

  // Customer search (to add to chart directly)
  const [searchQuery, setSearchQuery]     = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [showDropdown, setShowDropdown]   = useState(false);
  const searchTimer = useRef(null);
  const dropdownRef = useRef(null);

  // Selected customers for chart comparison
  const [selectedCustomers, setSelectedCustomers] = useState([]);
  const [customerData, setCustomerData]           = useState({});

  // Active chart metric
  const [metric, setMetric] = useState("spend");

  // Chart loading/error
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError]     = useState(null);

  const selectedCustomersRef = useRef(selectedCustomers);
  useEffect(() => { selectedCustomersRef.current = selectedCustomers; }, [selectedCustomers]);

  // ── Load leaderboard whenever filter or topN changes ─────────────────
  useEffect(() => {
    setLeaderLoading(true);
    setLeaderError(null);
    const since = computeSince(allTime, num, unit);
    invoke("get_top_customers", { since, limit: topN })
      .then((data) => { setTopCustomers(data); setLeaderLoading(false); })
      .catch((err)  => { setLeaderError(String(err)); setLeaderLoading(false); });
  }, [allTime, num, unit, topN]);

  // ── Reload chart data when period changes ────────────────────────────
  useEffect(() => {
    const customers = selectedCustomersRef.current;
    if (!customers.length) return;
    setChartLoading(true);
    setChartError(null);
    const since = computeSince(allTime, num, unit);
    Promise.all(
      customers.map((c) =>
        invoke("get_customer_analytics", { customerId: c.id, since }).then((d) => [c.id, d])
      )
    )
      .then((entries) => { setCustomerData(Object.fromEntries(entries)); setChartLoading(false); })
      .catch((err)    => { setChartError(String(err)); setChartLoading(false); });
  }, [allTime, num, unit]);

  // ── Add a customer to the chart ──────────────────────────────────────
  async function addCustomer(c) {
    if (selectedCustomers.find((s) => s.id === c.id)) return;
    if (selectedCustomers.length >= MAX_CUSTOMERS) return;
    setSelectedCustomers((prev) => [...prev, c]);
    setChartError(null);
    try {
      const since = computeSince(allTime, num, unit);
      const data  = await invoke("get_customer_analytics", { customerId: c.id, since });
      setCustomerData((prev) => ({ ...prev, [c.id]: data }));
    } catch (err) {
      setChartError(String(err));
    }
  }

  function removeCustomer(id) {
    setSelectedCustomers((prev) => prev.filter((c) => c.id !== id));
    setCustomerData((prev) => { const n = { ...prev }; delete n[id]; return n; });
  }

  // ── Customer search ──────────────────────────────────────────────────
  function handleSearchInput(val) {
    setSearchQuery(val);
    setShowDropdown(true);
    clearTimeout(searchTimer.current);
    if (!val.trim()) { setSearchResults([]); return; }
    searchTimer.current = setTimeout(async () => {
      try {
        const results = await invoke("search_customers", { query: val });
        setSearchResults(results.slice(0, 10));
      } catch (_) {}
    }, 200);
  }

  async function handleSelectFromSearch(c) {
    setSearchQuery(""); setSearchResults([]); setShowDropdown(false);
    await addCustomer(c);
  }

  useEffect(() => {
    function handle(e) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target))
        setShowDropdown(false);
    }
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, []);

  // ── Chart data ───────────────────────────────────────────────────────
  const { labels, series } = selectedCustomers.length
    ? buildChartData(customerData, selectedCustomers, metric, allTime, num, unit)
    : { labels: [], series: [] };

  // Summary stats for each selected customer (prefer leaderboard data if available,
  // otherwise compute from raw time-series for customers found via search)
  const selectedSummaries = selectedCustomers.map((c) => {
    const fromLeader = topCustomers.find((tc) => tc.id === c.id);
    if (fromLeader) return fromLeader;
    const raw = customerData[c.id] ?? [];
    let spend = 0, visits = 0;
    for (const pt of raw) {
      if (pt.event_type === "spend")  spend  += pt.value;
      if (pt.event_type === "visits") visits += pt.value;
    }
    return { ...c, total_spend: spend, visit_count: visits, avg_per_visit: visits > 0 ? spend / visits : 0 };
  });

  return (
    <div className="p-8 space-y-6">
      {/* Header + Period Filter */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-lg font-bold text-amber-400">Customer Analytics</h3>
          <p className="text-slate-400 text-sm mt-1">
            Top spenders, visit frequency, and spend trends over time.
          </p>
        </div>
        <PeriodFilter
          allTime={allTime} onAllTimeChange={setAllTime}
          num={num}         onNumChange={setNum}
          unit={unit}       onUnitChange={setUnit}
        />
      </div>

      {/* Top Spenders Leaderboard */}
      <div className="bg-slate-800 border border-slate-700 rounded-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-700">
          <h4 className="font-semibold text-slate-200">Top Spenders</h4>
          <div className="flex items-center gap-2">
            <span className="text-slate-400 text-sm">Show top</span>
            {TOP_N_OPTIONS.map((n) => (
              <button
                key={n}
                onClick={() => setTopN(n)}
                className={`px-3 py-1 rounded-lg text-sm font-semibold transition ${
                  topN === n
                    ? "bg-amber-500/20 text-amber-400 border border-amber-500/40"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        {leaderLoading && (
          <div className="flex items-center justify-center h-24 text-slate-400 text-sm">Loading…</div>
        )}
        {leaderError && (
          <div className="px-6 py-4 text-red-400 text-sm">{leaderError}</div>
        )}
        {!leaderLoading && !leaderError && topCustomers.length === 0 && (
          <div className="flex items-center justify-center h-24 text-slate-500 text-sm">
            No customer transactions found in this period.
          </div>
        )}
        {!leaderLoading && !leaderError && topCustomers.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-slate-500 text-xs uppercase tracking-wider border-b border-slate-700">
                  <th className="px-6 py-3 text-left w-10">#</th>
                  <th className="px-4 py-3 text-left">Customer</th>
                  <th className="px-4 py-3 text-right">Total Spent</th>
                  <th className="px-4 py-3 text-right">Visits</th>
                  <th className="px-4 py-3 text-right">Avg / Visit</th>
                  <th className="px-4 py-3 text-right">First Visit</th>
                  <th className="px-4 py-3 text-right">Last Visit</th>
                  <th className="px-4 py-3 text-center w-20">Chart</th>
                </tr>
              </thead>
              <tbody>
                {topCustomers.map((c, i) => {
                  const alreadyIdx = selectedCustomers.findIndex((s) => s.id === c.id);
                  const already    = alreadyIdx !== -1;
                  const color      = already ? PALETTE[alreadyIdx % PALETTE.length] : null;
                  return (
                    <tr key={c.id} className="border-b border-slate-700/50 hover:bg-slate-700/30 transition">
                      <td className="px-6 py-3 text-slate-500 font-mono text-xs">{i + 1}</td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-white">{c.nickname}</p>
                        {c.full_name && <p className="text-slate-400 text-xs">{c.full_name}</p>}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-green-400 font-semibold">
                        {fmt$(c.total_spend)}
                      </td>
                      <td className="px-4 py-3 text-right text-white">{c.visit_count}</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-300">
                        {fmt$(c.avg_per_visit)}
                      </td>
                      <td className="px-4 py-3 text-right text-slate-400 text-xs">
                        {fmtDate(c.first_visit)}
                      </td>
                      <td className="px-4 py-3 text-right text-slate-400 text-xs">
                        {fmtDate(c.last_visit)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <button
                          onClick={() => already ? removeCustomer(c.id) : addCustomer(c)}
                          disabled={!already && selectedCustomers.length >= MAX_CUSTOMERS}
                          title={already ? "Remove from chart" : "Add to chart"}
                          className={`w-7 h-7 rounded-full text-sm font-bold transition flex items-center justify-center mx-auto ${
                            already
                              ? "border-2"
                              : "bg-slate-700 hover:bg-amber-600 text-slate-300 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed"
                          }`}
                          style={already ? { borderColor: color, color, background: color + "22" } : {}}
                        >
                          {already ? "✓" : "+"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Customer Search */}
      <div className="relative" ref={dropdownRef}>
        <label className="text-xs font-semibold uppercase tracking-wider text-slate-400 block mb-1">
          Add Customer to Chart
        </label>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => handleSearchInput(e.target.value)}
          onFocus={() => searchQuery.trim() && setShowDropdown(true)}
          placeholder={
            selectedCustomers.length >= MAX_CUSTOMERS
              ? "Maximum customers reached"
              : "Search by nickname, name, phone…"
          }
          disabled={selectedCustomers.length >= MAX_CUSTOMERS}
          className="w-full bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none text-sm disabled:opacity-40 disabled:cursor-not-allowed"
        />
        {showDropdown && searchResults.length > 0 && (
          <div className="absolute z-20 top-full mt-1 w-full bg-slate-800 border border-slate-600 rounded-xl shadow-xl overflow-hidden">
            {searchResults.map((c) => {
              const already = !!selectedCustomers.find((s) => s.id === c.id);
              return (
                <button
                  key={c.id}
                  onMouseDown={() => !already && handleSelectFromSearch(c)}
                  className={`w-full text-left px-4 py-3 transition flex justify-between items-center ${
                    already ? "opacity-40 cursor-not-allowed" : "hover:bg-slate-700"
                  }`}
                >
                  <div>
                    <p className="text-sm font-semibold text-white">{c.nickname}</p>
                    {c.full_name && <p className="text-xs text-slate-400">{c.full_name}</p>}
                  </div>
                  {already && <span className="text-xs text-slate-500">Added</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected customer chips */}
      {selectedCustomers.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selectedCustomers.map((c, ci) => {
            const color = PALETTE[ci % PALETTE.length];
            return (
              <div
                key={c.id}
                className="flex items-center gap-2 px-3 py-1.5 rounded-full border text-sm font-medium"
                style={{ borderColor: color + "66", background: color + "18", color }}
              >
                <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: color }} />
                <span className="truncate max-w-48">{customerLabel(c)}</span>
                <button
                  onClick={() => removeCustomer(c.id)}
                  className="ml-1 opacity-60 hover:opacity-100 transition text-base leading-none"
                >
                  ×
                </button>
              </div>
            );
          })}
          {selectedCustomers.length > 1 && (
            <button
              onClick={() => { setSelectedCustomers([]); setCustomerData({}); }}
              className="px-3 py-1.5 rounded-full border border-slate-600 text-slate-400 hover:text-white text-xs transition"
            >
              Clear all
            </button>
          )}
        </div>
      )}

      {/* Chart panel */}
      {selectedCustomers.length > 0 && (
        <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5 space-y-4">
          {/* Metric tabs */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-slate-400 uppercase tracking-wider mr-2">Metric</span>
            {METRIC_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                onClick={() => setMetric(opt.key)}
                className={`px-4 py-2 rounded-lg text-sm font-semibold transition ${
                  metric === opt.key
                    ? "bg-amber-500/20 text-amber-400 border border-amber-500/40"
                    : "bg-slate-700 text-slate-400 hover:text-white border border-transparent"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Per-customer summary stats */}
          <div className="flex flex-wrap gap-5">
            {selectedSummaries.map((c, ci) => {
              const color = PALETTE[ci % PALETTE.length];
              return (
                <div key={c.id} className="flex items-start gap-2">
                  <span className="w-2.5 h-2.5 rounded-full mt-1 flex-shrink-0" style={{ background: color }} />
                  <div>
                    <p className="text-xs text-slate-400 mb-0.5">{customerLabel(c)}</p>
                    <div className="flex flex-wrap gap-3 text-sm">
                      <span className="text-green-400 font-mono font-semibold">{fmt$(c.total_spend)}</span>
                      <span className="text-slate-300">{c.visit_count} visits</span>
                      <span className="text-slate-500">{fmt$(c.avg_per_visit)}/visit</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="border-t border-slate-700 pt-4">
            {chartLoading && (
              <div className="flex items-center justify-center h-40 text-slate-400 text-sm">Loading…</div>
            )}
            {chartError && (
              <div className="text-red-400 text-sm bg-red-500/10 border border-red-500/40 rounded-xl px-5 py-3">
                {chartError}
              </div>
            )}
            {!chartLoading && !chartError && (
              <Chart labels={labels} series={series} metric={metric} />
            )}
          </div>
        </div>
      )}

      {selectedCustomers.length === 0 && !leaderLoading && topCustomers.length > 0 && (
        <div className="flex items-center justify-center h-20 text-slate-500 text-sm border border-slate-700 border-dashed rounded-2xl">
          Click + on any customer above, or search by name, to add them to the chart.
        </div>
      )}
    </div>
  );
}
