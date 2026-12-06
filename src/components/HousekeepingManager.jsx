import { useState, useEffect, useCallback } from "react";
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

function relativeDate(isoStr) {
  if (!isoStr) return null;
  const diffMs  = Date.now() - new Date(isoStr.replace(" ", "T")).getTime();
  const diffDays = Math.floor(diffMs / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 30)  return `${diffDays}d ago`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo ago`;
  return `${Math.floor(diffDays / 365)}yr ago`;
}

// ── Period filter control (shared UI pattern) ─────────────────────────────────

function PeriodFilter({ allTime, onAllTimeChange, num, onNumChange, unit, onUnitChange, onApply, loading }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={allTime}
          onChange={(e) => onAllTimeChange(e.target.checked)}
          className="w-4 h-4 accent-amber-400"
        />
        <span className="text-sm font-semibold text-slate-300">All Time</span>
      </label>

      <span className="text-slate-500 text-sm">or past</span>

      <input
        type="number"
        min="1"
        value={num}
        onChange={(e) => onNumChange(e.target.value)}
        disabled={allTime}
        className="w-20 bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none disabled:opacity-35 disabled:cursor-not-allowed"
      />

      <select
        value={unit}
        onChange={(e) => onUnitChange(e.target.value)}
        disabled={allTime}
        className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none disabled:opacity-35 disabled:cursor-not-allowed"
      >
        <option value="days">days</option>
        <option value="weeks">weeks</option>
        <option value="months">months</option>
        <option value="years">years</option>
      </select>

      <button
        onClick={onApply}
        disabled={loading}
        className="px-5 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-40 rounded-lg text-sm font-semibold transition"
      >
        {loading ? "Loading…" : "Apply"}
      </button>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function HousekeepingManager() {
  const [allTime, setAllTime]   = useState(true);
  const [num, setNum]           = useState("30");
  const [unit, setUnit]         = useState("days");
  const [rows, setRows]         = useState(null);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState(null);
  const [search, setSearch]     = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const since = computeSince(allTime, num, unit);
      const data = await invoke("get_housekeeping_report", { since });
      setRows(data);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [allTime, num, unit]);

  // Load on mount with All Time default
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = (rows ?? []).filter((r) => {
    const q = search.toLowerCase();
    return (
      r.name.toLowerCase().includes(q) ||
      (r.brand ?? "").toLowerCase().includes(q) ||
      (r.category ?? "").toLowerCase().includes(q) ||
      (r.sku ?? "").toLowerCase().includes(q) ||
      (r.upc ?? "").includes(search)
    );
  });

  const neverSold   = filtered.filter((r) => !r.last_sold_at).length;
  const periodLabel = allTime ? "all time" : `past ${num} ${unit}`;

  return (
    <div className="p-8 space-y-5">
      {/* Header */}
      <div>
        <h3 className="text-lg font-bold text-amber-400">Housekeeping</h3>
        <p className="text-slate-400 text-sm mt-1">
          Products sorted by oldest last sale first. Counts reflect the selected time window.
          Last-sold and last-scanned dates are always all-time.
        </p>
      </div>

      {/* Filter controls */}
      <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5 space-y-3">
        <p className="text-sm font-semibold text-slate-300">Time Window</p>
        <PeriodFilter
          allTime={allTime} onAllTimeChange={setAllTime}
          num={num}         onNumChange={setNum}
          unit={unit}       onUnitChange={setUnit}
          onApply={load}    loading={loading}
        />
      </div>

      {error && (
        <div className="text-red-400 text-sm bg-red-500/10 border border-red-500/40 rounded-xl px-5 py-3">
          {error}
        </div>
      )}

      {rows !== null && (
        <>
          {/* Summary bar */}
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500" />
              <span className="text-slate-300 text-sm">
                <span className="font-bold text-white">{neverSold}</span> products never sold
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-400" />
              <span className="text-slate-300 text-sm">
                <span className="font-bold text-white">{filtered.length}</span> total products
              </span>
            </div>
            <span className="text-slate-500 text-xs">
              Sales / scans counts: {periodLabel}
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by name, brand, UPC…"
              className="ml-auto bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-sm text-white outline-none w-64"
            />
          </div>

          {/* Column headers */}
          <div className="bg-slate-800 rounded-2xl overflow-hidden">
            <div className="grid grid-cols-[1fr_100px_110px_110px_80px_80px_80px] gap-0 px-5 py-2 border-b border-slate-700 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <span>Product</span>
              <span className="text-center">Status</span>
              <span className="text-center">Last Sold</span>
              <span className="text-center">Last Scanned</span>
              <span className="text-center">Sales</span>
              <span className="text-center">Scans</span>
              <span className="text-right">Price</span>
            </div>

            <div className="divide-y divide-slate-700/60">
              {filtered.length === 0 && (
                <p className="text-slate-500 text-sm text-center py-8">No products found.</p>
              )}

              {filtered.map((r) => {
                const neverSoldRow = !r.last_sold_at;
                return (
                  <div
                    key={r.id}
                    className={`grid grid-cols-[1fr_100px_110px_110px_80px_80px_80px] gap-0 px-5 py-3 text-sm items-center transition ${
                      neverSoldRow
                        ? "bg-red-500/5 hover:bg-red-500/10"
                        : "hover:bg-slate-700/40"
                    }`}
                  >
                    {/* Product name + sub-info */}
                    <div>
                      <div className="flex items-center gap-2">
                        {neverSoldRow && (
                          <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                        )}
                        <p className="font-semibold text-white truncate">{r.name}</p>
                      </div>
                      <p className="text-slate-500 text-xs mt-0.5">
                        {[r.brand, r.category?.replace(/_/g, " "), r.size, r.color]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>

                    {/* Status */}
                    <div className="text-center">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                        r.active
                          ? "bg-green-500/20 text-green-300"
                          : "bg-slate-600 text-slate-400"
                      }`}>
                        {r.active ? "Active" : "Inactive"}
                      </span>
                    </div>

                    {/* Last sold */}
                    <div className="text-center">
                      {neverSoldRow ? (
                        <span className="text-red-400 font-semibold text-xs">Never sold</span>
                      ) : (
                        <span className="text-slate-300 text-xs">
                          {relativeDate(r.last_sold_at)}
                        </span>
                      )}
                    </div>

                    {/* Last scanned */}
                    <div className="text-center text-slate-400 text-xs">
                      {r.last_scanned_at ? relativeDate(r.last_scanned_at) : <span className="text-slate-600">—</span>}
                    </div>

                    {/* Sales count */}
                    <div className="text-center">
                      <span className={`font-bold ${r.total_sales > 0 ? "text-green-400" : "text-slate-600"}`}>
                        {r.total_sales}
                      </span>
                    </div>

                    {/* Scans count */}
                    <div className="text-center">
                      <span className={`font-bold ${r.total_scans > 0 ? "text-teal-400" : "text-slate-600"}`}>
                        {r.total_scans}
                      </span>
                    </div>

                    {/* Price */}
                    <div className="text-right text-slate-300 font-mono text-sm">
                      ${r.sale_price.toFixed(2)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
