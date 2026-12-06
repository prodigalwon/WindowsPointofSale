import { useState, useEffect, useMemo, useRef } from "react";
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

function money(v) {
  const sign = v < 0 ? "−" : "";
  const abs = Math.abs(v);
  const str = abs >= 1000
    ? abs.toLocaleString("en-US", { maximumFractionDigits: 0 })
    : abs.toFixed(2);
  return `${sign}$${str}`;
}

// ── Discount model ────────────────────────────────────────────────────────────
//
// Baseline (from real sales in the selected period):
//   U0 = units sold, P = average sale price, C = average unit cost
//   m  = share of units expected to sell under the promo (prefilled from the
//        share of units historically bought in multi-item transactions)
//
// With a multi-buy discount d, promo-eligible volume responds with constant
// price elasticity ε:   Up(d) = U0·m·(1−d)^(−ε)
// Non-promo units are held flat (conservative).
//
//   profit(d)  = U0(1−m)(P−C) + Up(d)·(P(1−d) − C)
//   revenue(d) = U0(1−m)P     + Up(d)·P(1−d)
//
// The promo segment has a closed-form optimum: P(1−d*) = C·ε/(ε−1)
//   →  d* = 1 − (ε/(ε−1))·(C/P), clamped to [0, D_MAX]

const D_MAX = 0.6; // model discounts up to 60%

function buildCurve(U0, P, C, m, eps) {
  const singles = U0 * (1 - m);
  const multi0 = U0 * m;
  const pts = [];
  for (let i = 0; i <= 60; i++) {
    const d = i / 100;
    const up = multi0 * Math.pow(1 - d, -eps);
    pts.push({
      d,
      profit: singles * (P - C) + up * (P * (1 - d) - C),
      revenue: singles * P + up * P * (1 - d),
      units: singles + up,
    });
  }
  let dStar = 1 - (eps / (eps - 1)) * (C / P);
  dStar = Math.min(Math.max(dStar, 0), D_MAX);
  return { pts, dStar };
}

// ── Chart ─────────────────────────────────────────────────────────────────────

const W = 860, H = 330;
const PAD = { l: 64, r: 110, t: 24, b: 44 };
const CW = W - PAD.l - PAD.r;
const CH = H - PAD.t - PAD.b;

const GREEN = "#22c55e";
const GRAY  = "#94a3b8";
const AMBER = "#f59e0b";

function PromoChart({ pts, dStar, peak }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const svgRef = useRef(null);

  const maxY = Math.max(...pts.map((p) => Math.max(p.profit, p.revenue)), 1);
  const minY = Math.min(0, ...pts.map((p) => p.profit));
  const xOf = (d) => PAD.l + (d / D_MAX) * CW;
  const yOf = (v) => PAD.t + CH - ((v - minY) / (maxY - minY)) * CH;

  const profitPts  = pts.map((p) => `${xOf(p.d)},${yOf(p.profit)}`).join(" ");
  const revenuePts = pts.map((p) => `${xOf(p.d)},${yOf(p.revenue)}`).join(" ");

  // Y ticks: 5 steps across the domain
  const yTicks = Array.from({ length: 5 }, (_, i) => minY + ((maxY - minY) * (i + 1)) / 5);

  function onMove(e) {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const frac = (px - PAD.l) / CW;
    if (frac < -0.02 || frac > 1.02) { setHoverIdx(null); return; }
    setHoverIdx(Math.min(60, Math.max(0, Math.round(frac * 60))));
  }

  const hover = hoverIdx != null ? pts[hoverIdx] : null;
  // Keep the tooltip inside the plot
  const tipX = hover ? Math.min(xOf(hover.d) + 10, W - 160) : 0;
  const peakX = xOf(dStar);

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      className="w-full h-auto select-none"
      onMouseMove={onMove}
      onMouseLeave={() => setHoverIdx(null)}
    >
      {/* Grid + Y labels */}
      {[minY, ...yTicks].map((v, i) => (
        <g key={i}>
          <line x1={PAD.l} y1={yOf(v)} x2={W - PAD.r} y2={yOf(v)}
            stroke="#1e293b" strokeWidth={1} />
          <text x={PAD.l - 8} y={yOf(v) + 4} textAnchor="end" fill="#64748b" fontSize={10}>
            {money(v)}
          </text>
        </g>
      ))}
      {/* Zero line (only distinct when profit goes negative) */}
      <line x1={PAD.l} y1={yOf(0)} x2={W - PAD.r} y2={yOf(0)} stroke="#475569" strokeWidth={1} />
      <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={PAD.t + CH} stroke="#475569" strokeWidth={1} />

      {/* X labels every 10% */}
      {[0, 10, 20, 30, 40, 50, 60].map((pct) => (
        <text key={pct} x={xOf(pct / 100)} y={H - PAD.b + 18}
          textAnchor="middle" fill="#94a3b8" fontSize={10}>
          {pct}%
        </text>
      ))}
      <text x={PAD.l + CW / 2} y={H - 6} textAnchor="middle" fill="#64748b" fontSize={10}>
        Discount on multi-buy polos
      </text>

      {/* Optimal-discount marker */}
      <line x1={peakX} y1={PAD.t} x2={peakX} y2={PAD.t + CH}
        stroke={AMBER} strokeWidth={1.5} strokeDasharray="4 4" />
      <circle cx={peakX} cy={yOf(peak.profit)} r={5} fill={AMBER} stroke="#0f172a" strokeWidth={2} />
      <text x={peakX} y={PAD.t - 8} textAnchor="middle" fill={AMBER} fontSize={11} fontWeight="700">
        Peak {Math.round(dStar * 100)}% → {money(peak.profit)}
      </text>

      {/* Revenue — dashed context line */}
      <polyline points={revenuePts} fill="none" stroke={GRAY} strokeWidth={2}
        strokeDasharray="6 4" strokeLinejoin="round" strokeLinecap="round" />
      {/* Profit — the headline series */}
      <polyline points={profitPts} fill="none" stroke={GREEN} strokeWidth={2.5}
        strokeLinejoin="round" strokeLinecap="round" />

      {/* Direct labels at line ends */}
      <text x={W - PAD.r + 8} y={yOf(pts[60].revenue) + 4} fill={GRAY} fontSize={11}>
        Revenue
      </text>
      <text x={W - PAD.r + 8} y={yOf(pts[60].profit) + 4} fill={GREEN} fontSize={11} fontWeight="600">
        Profit
      </text>

      {/* Hover crosshair + tooltip */}
      {hover && (
        <g pointerEvents="none">
          <line x1={xOf(hover.d)} y1={PAD.t} x2={xOf(hover.d)} y2={PAD.t + CH}
            stroke="#64748b" strokeWidth={1} />
          <circle cx={xOf(hover.d)} cy={yOf(hover.profit)} r={4}
            fill={GREEN} stroke="#0f172a" strokeWidth={2} />
          <circle cx={xOf(hover.d)} cy={yOf(hover.revenue)} r={4}
            fill={GRAY} stroke="#0f172a" strokeWidth={2} />
          <g transform={`translate(${tipX}, ${PAD.t + 8})`}>
            <rect width={150} height={64} rx={8} fill="#0f172a" stroke="#334155" />
            <text x={10} y={17} fill="#e2e8f0" fontSize={11} fontWeight="700">
              {Math.round(hover.d * 100)}% off
            </text>
            <text x={10} y={33} fill={GREEN} fontSize={10}>
              Profit {money(hover.profit)}
            </text>
            <text x={10} y={47} fill={GRAY} fontSize={10}>
              Revenue {money(hover.revenue)}
            </text>
            <text x={10} y={59} fill="#64748b" fontSize={9}>
              ~{Math.round(hover.units)} units
            </text>
          </g>
        </g>
      )}

      {/* Hit area */}
      <rect x={PAD.l} y={PAD.t} width={CW} height={CH} fill="transparent" />
    </svg>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function PromoOptimizer() {
  // Filters
  const [categories, setCategories] = useState([]);
  const [category, setCategory]     = useState("polos");
  const [allTime, setAllTime]       = useState(false);
  const [num, setNum]               = useState("90");
  const [unit, setUnit]             = useState("days");

  // Model knobs
  const [elasticity, setElasticity]       = useState(2.0);
  const [participation, setParticipation] = useState(40); // % of units sold under promo
  const [assumedMargin, setAssumedMargin] = useState(50); // % margin for units w/o cost data

  // Data
  const [baseline, setBaseline] = useState(null);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState(null);

  useEffect(() => {
    invoke("get_product_categories")
      .then((cats) => {
        setCategories(cats);
        if (cats.length && !cats.includes("polos")) setCategory(cats[0]);
      })
      .catch(() => {});
  }, []);

  // Load baseline whenever filters change
  useEffect(() => {
    setLoading(true);
    setError(null);
    const since = computeSince(allTime, num, unit);
    invoke("get_promo_baseline", { category, since })
      .then((b) => {
        setBaseline(b);
        if (b.units_sold > 0) {
          const multiShare = Math.round((b.multi_units / b.units_sold) * 100);
          // Prefill promo participation from history, floored at 25% so a store
          // with no multi-buy history still gets a usable starting point.
          setParticipation(Math.min(100, Math.max(25, multiShare)));
        }
        setLoading(false);
      })
      .catch((err) => { setError(String(err)); setLoading(false); });
  }, [category, allTime, num, unit]);

  // Derived model inputs + curve
  const model = useMemo(() => {
    if (!baseline || baseline.units_sold === 0) return null;
    const U0 = baseline.units_sold;
    const P  = baseline.revenue / U0;
    const unitsNoCost = U0 - baseline.units_with_cost;
    // Blend known costs with the assumed margin for units lacking cost data
    const C = (baseline.cost_total + unitsNoCost * P * (1 - assumedMargin / 100)) / U0;
    const m = Math.min(1, Math.max(0, participation / 100));
    const { pts, dStar } = buildCurve(U0, P, C, m, elasticity);
    const peak = pts[Math.round(dStar * 100)] ?? pts[0];
    const base = pts[0];
    return { U0, P, C, m, pts, dStar, peak, base, unitsNoCost };
  }, [baseline, elasticity, participation, assumedMargin]);

  const multiSharePct = baseline && baseline.units_sold > 0
    ? Math.round((baseline.multi_units / baseline.units_sold) * 100)
    : 0;

  const catLabel = (c) => c.replace(/_/g, " ");

  return (
    <div className="p-8 space-y-5">
      {/* Header */}
      <div>
        <h3 className="text-lg font-bold text-amber-400">Promo Discount Optimizer</h3>
        <p className="text-slate-400 text-sm mt-1">
          Uses real sales from the selected period to project how a multi-buy discount
          (e.g. "buy 2+ {catLabel(category)}, get X% off") would shift profit — and finds
          the discount where profit peaks.
        </p>
      </div>

      {/* Filters */}
      <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm font-semibold text-slate-400 uppercase tracking-wider">Category</label>
          <select value={category} onChange={(e) => setCategory(e.target.value)}
            className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none">
            {(categories.length ? categories : [category]).map((c) => (
              <option key={c} value={c}>{catLabel(c)}</option>
            ))}
          </select>

          <span className="text-slate-600 mx-1">|</span>

          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input type="checkbox" checked={allTime}
              onChange={(e) => setAllTime(e.target.checked)}
              className="w-4 h-4 accent-amber-400" />
            <span className="text-sm font-semibold text-slate-300">All Time</span>
          </label>
          <span className="text-slate-500 text-sm">or past</span>
          <input type="number" min="1" value={num}
            onChange={(e) => setNum(e.target.value)} disabled={allTime}
            className="w-20 bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none disabled:opacity-35" />
          <select value={unit} onChange={(e) => setUnit(e.target.value)} disabled={allTime}
            className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none disabled:opacity-35">
            <option value="days">days</option>
            <option value="weeks">weeks</option>
            <option value="months">months</option>
            <option value="years">years</option>
          </select>
        </div>
      </div>

      {loading && (
        <div className="flex items-center justify-center h-40 text-slate-400 text-sm">Loading…</div>
      )}
      {error && (
        <div className="text-red-400 text-sm bg-red-500/10 border border-red-500/40 rounded-xl px-5 py-3">{error}</div>
      )}

      {!loading && !error && baseline && baseline.units_sold === 0 && (
        <div className="flex items-center justify-center h-40 text-slate-500 text-sm border border-slate-700 border-dashed rounded-2xl">
          No {catLabel(category)} sales in this period — nothing to model yet.
        </div>
      )}

      {!loading && !error && model && (
        <>
          {/* Baseline stats */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              ["Units sold", model.U0.toLocaleString()],
              ["Revenue", money(baseline.revenue)],
              ["Avg price", money(model.P)],
              ["Avg cost", money(model.C)],
              ["Multi-buy share", `${multiSharePct}%`],
            ].map(([label, val]) => (
              <div key={label} className="bg-slate-800 rounded-xl px-4 py-3">
                <p className="text-slate-500 text-xs">{label}</p>
                <p className="text-white font-bold text-lg">{val}</p>
              </div>
            ))}
          </div>

          {model.C >= model.P ? (
            <div className="bg-red-500/10 border border-red-500/40 rounded-xl px-5 py-4 text-red-300 text-sm">
              Average cost ({money(model.C)}) is at or above average sale price ({money(model.P)}) —
              no discount can be profitable with these numbers. Check the cost data or the assumed
              margin below.
            </div>
          ) : (
            <>
              {/* Headline result */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="bg-amber-500/10 border border-amber-500/50 rounded-2xl px-5 py-4">
                  <p className="text-amber-400/80 text-xs font-semibold uppercase tracking-wider">Optimal discount</p>
                  <p className="text-amber-300 font-bold text-3xl mt-1">{Math.round(model.dStar * 100)}%</p>
                  <p className="text-slate-400 text-xs mt-1">
                    {model.dStar === 0
                      ? "Under these assumptions, no discount beats full price."
                      : `off when buying 2+ ${catLabel(category)}`}
                  </p>
                </div>
                <div className="bg-slate-800 rounded-2xl px-5 py-4">
                  <p className="text-slate-500 text-xs font-semibold uppercase tracking-wider">Projected profit at peak</p>
                  <p className="text-green-400 font-bold text-3xl mt-1">{money(model.peak.profit)}</p>
                  <p className="text-slate-400 text-xs mt-1">
                    vs {money(model.base.profit)} baseline
                    {model.base.profit > 0 && model.peak.profit > model.base.profit && (
                      <span className="text-green-400 font-semibold">
                        {" "}(+{(((model.peak.profit - model.base.profit) / model.base.profit) * 100).toFixed(0)}%)
                      </span>
                    )}
                  </p>
                </div>
                <div className="bg-slate-800 rounded-2xl px-5 py-4">
                  <p className="text-slate-500 text-xs font-semibold uppercase tracking-wider">Projected revenue at peak</p>
                  <p className="text-white font-bold text-3xl mt-1">{money(model.peak.revenue)}</p>
                  <p className="text-slate-400 text-xs mt-1">
                    ~{Math.round(model.peak.units).toLocaleString()} units over a comparable period
                  </p>
                </div>
              </div>

              {/* The curve */}
              <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5">
                <PromoChart pts={model.pts} dStar={model.dStar} peak={model.peak} />
                <p className="text-slate-500 text-xs mt-2">
                  Revenue keeps climbing past the peak — but every point of discount beyond{" "}
                  <span className="text-amber-400 font-semibold">{Math.round(model.dStar * 100)}%</span>{" "}
                  trades profit for top-line sales. Hover the chart to inspect any discount level.
                </p>
              </div>
            </>
          )}

          {/* Assumption knobs */}
          <div className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-5 space-y-5">
            <p className="text-sm font-semibold text-slate-400 uppercase tracking-wider">Assumptions</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Elasticity */}
              <div>
                <div className="flex justify-between items-baseline mb-1">
                  <label className="text-sm text-slate-300 font-semibold">Customer responsiveness</label>
                  <span className="text-amber-400 font-mono text-sm">{elasticity.toFixed(1)}</span>
                </div>
                <input type="range" min="1.2" max="4" step="0.1" value={elasticity}
                  onChange={(e) => setElasticity(parseFloat(e.target.value))}
                  className="w-full accent-amber-400" />
                <div className="flex justify-between text-xs text-slate-500 mt-0.5">
                  <span>Weak (1.2)</span>
                  <span>Typical apparel (~2.0)</span>
                  <span>Strong (4.0)</span>
                </div>
                <p className="text-slate-500 text-xs mt-2">
                  How much extra volume each % of discount drives (price elasticity).
                  Drag it to see how sensitive the optimum is — a robust discount works at both ends.
                </p>
              </div>

              <div className="space-y-4">
                {/* Participation */}
                <div>
                  <div className="flex justify-between items-baseline mb-1">
                    <label className="text-sm text-slate-300 font-semibold">Sales expected under the promo</label>
                    <span className="text-amber-400 font-mono text-sm">{participation}%</span>
                  </div>
                  <input type="range" min="5" max="100" step="5" value={participation}
                    onChange={(e) => setParticipation(parseInt(e.target.value))}
                    className="w-full accent-amber-400" />
                  <p className="text-slate-500 text-xs mt-1">
                    Share of {catLabel(category)} units that will sell at the discounted multi-buy price.
                    Historically {multiSharePct}% of units sold in 2+ item purchases.
                  </p>
                </div>

                {/* Assumed margin — only when cost data is incomplete */}
                {model.unitsNoCost > 0 && (
                  <div>
                    <div className="flex justify-between items-baseline mb-1">
                      <label className="text-sm text-slate-300 font-semibold">Assumed margin (missing cost data)</label>
                      <span className="text-amber-400 font-mono text-sm">{assumedMargin}%</span>
                    </div>
                    <input type="range" min="10" max="90" step="5" value={assumedMargin}
                      onChange={(e) => setAssumedMargin(parseInt(e.target.value))}
                      className="w-full accent-amber-400" />
                    <p className="text-amber-400/80 text-xs mt-1">
                      ⚠ {model.unitsNoCost.toLocaleString()} of {model.U0.toLocaleString()} units have no
                      wholesale cost on file — this margin is assumed for them. Add costs via Import for
                      a more reliable answer.
                    </p>
                  </div>
                )}
              </div>
            </div>

            <p className="text-slate-600 text-xs border-t border-slate-700 pt-3">
              Model: promo-eligible volume responds to price with constant elasticity
              (units × (1−discount)<sup>−ε</sup>); non-promo sales held flat. Projections use this
              period's actual prices, costs, and volumes. Once real promos have run, compare
              results here against actuals and adjust the responsiveness slider.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
