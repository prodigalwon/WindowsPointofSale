import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

function fmt(dateStr) {
  if (!dateStr) return "—";
  const d = new Date(dateStr.replace(" ", "T") + "Z");
  return d.toLocaleString();
}

export default function TransactionsManager() {
  const [query, setQuery]       = useState("");
  const [since, setSince]       = useState("");
  const [results, setResults]   = useState([]);
  const [loading, setLoading]   = useState(false);
  const [expanded, setExpanded] = useState(null);
  const [msg, setMsg]           = useState(null);
  const [error, setError]       = useState(null);

  useEffect(() => { load("", ""); }, []);

  async function load(q, s) {
    setLoading(true);
    setMsg(null);
    setError(null);
    try {
      const data = await invoke("search_transactions", {
        query: q,
        since: s || null,
      });
      setResults(data);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  function handleSearch(e) {
    e?.preventDefault();
    load(query, since);
  }

  async function handleVoid(txn) {
    if (!confirm(`Void transaction #${txn.id} ($${txn.total.toFixed(2)})?\n\nThis will reverse any loyalty points earned.`)) return;
    setMsg(null); setError(null);
    try {
      await invoke("void_transaction", { transactionId: txn.id });
      setMsg(`Transaction #${txn.id} voided.`);
      load(query, since);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleRemoveItem(item, txn) {
    const lineTotal = (item.sale_price * item.quantity).toFixed(2);
    if (!confirm(`Remove "${item.product_name}" ($${lineTotal}) from Transaction #${txn.id}?\n\nTotals and points will be adjusted.`)) return;
    setMsg(null); setError(null);
    try {
      await invoke("remove_transaction_item", { itemId: item.id });
      setMsg(`Item removed from Transaction #${txn.id}.`);
      load(query, since);
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <div className="p-8 space-y-5">
      {/* Search bar */}
      <div className="bg-slate-800 rounded-2xl p-6 space-y-4">
        <h3 className="text-lg font-bold text-amber-400">Transaction Lookup</h3>
        <form onSubmit={handleSearch} className="flex gap-3 flex-wrap">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by transaction # or customer name…"
            className="flex-1 min-w-[220px] bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-2.5 text-white outline-none text-sm"
          />
          <div className="flex items-center gap-2">
            <label className="text-xs text-slate-400 whitespace-nowrap">Since</label>
            <input
              type="date"
              value={since}
              onChange={(e) => setSince(e.target.value)}
              className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-3 py-2.5 text-white outline-none text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="px-6 py-2.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold text-sm transition"
          >
            {loading ? "Searching…" : "Search"}
          </button>
          {(query || since) && (
            <button
              type="button"
              onClick={() => { setQuery(""); setSince(""); load("", ""); }}
              className="px-4 py-2.5 bg-slate-700 hover:bg-slate-600 rounded-xl text-sm font-semibold transition"
            >
              Clear
            </button>
          )}
        </form>

        {msg   && <div className="bg-green-500/10 border border-green-500 rounded-xl px-4 py-3 text-green-300 text-sm">{msg}</div>}
        {error && <div className="bg-red-500/10 border border-red-500 rounded-xl px-4 py-3 text-red-300 text-sm">{error}</div>}
      </div>

      {/* Results */}
      <div className="space-y-2">
        {results.length === 0 && !loading && (
          <p className="text-slate-500 text-center py-10">No transactions found.</p>
        )}

        {results.map((txn) => {
          const isOpen = expanded === txn.id;
          return (
            <div
              key={txn.id}
              className={`bg-slate-800 border rounded-2xl overflow-hidden transition ${
                txn.voided ? "border-red-900/60" : "border-slate-700"
              }`}
            >
              {/* Transaction header row */}
              <div
                className="flex items-center gap-4 px-5 py-4 cursor-pointer hover:bg-slate-700/40 transition"
                onClick={() => setExpanded(isOpen ? null : txn.id)}
              >
                <div className="flex-1 grid grid-cols-[auto_1fr_auto_auto_auto] items-center gap-4">
                  {/* ID */}
                  <span className="text-slate-400 font-mono text-sm">#{txn.id}</span>

                  {/* Customer + date */}
                  <div>
                    <p className="font-semibold text-white text-sm">
                      {txn.customer_name ?? "Guest"}
                    </p>
                    <p className="text-slate-500 text-xs">{fmt(txn.created_at)}</p>
                  </div>

                  {/* Item count */}
                  <span className="text-slate-400 text-xs whitespace-nowrap">
                    {txn.items.length} item{txn.items.length !== 1 ? "s" : ""}
                  </span>

                  {/* Total */}
                  <span className={`font-bold text-sm ${txn.voided ? "line-through text-slate-500" : "text-green-400"}`}>
                    ${txn.total.toFixed(2)}
                  </span>

                  {/* Badges */}
                  <div className="flex gap-2 items-center">
                    {txn.voided === 1 && (
                      <span className="text-xs px-2 py-0.5 bg-red-900/50 border border-red-700 text-red-400 rounded-full font-semibold">
                        VOIDED
                      </span>
                    )}
                    {txn.reward_redeemed === 1 && (
                      <span className="text-xs px-2 py-0.5 bg-amber-900/40 border border-amber-700 text-amber-400 rounded-full">
                        reward
                      </span>
                    )}
                  </div>
                </div>

                {/* Expand arrow */}
                <svg
                  className={`w-4 h-4 text-slate-500 transition-transform ${isOpen ? "rotate-180" : ""}`}
                  fill="none" stroke="currentColor" viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </div>

              {/* Expanded detail */}
              {isOpen && (
                <div className="border-t border-slate-700 px-5 py-4 space-y-4">
                  {/* Items table */}
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-slate-500 text-xs border-b border-slate-700">
                        <th className="text-left py-1.5 font-semibold">Product</th>
                        <th className="text-left py-1.5 font-semibold">UPC</th>
                        <th className="text-right py-1.5 font-semibold">Qty</th>
                        <th className="text-right py-1.5 font-semibold">Unit Price</th>
                        <th className="text-right py-1.5 font-semibold">Line Total</th>
                        <th className="py-1.5" />
                      </tr>
                    </thead>
                    <tbody>
                      {txn.items.map((item) => (
                        <tr key={item.id} className="border-b border-slate-700/50">
                          <td className="py-2 text-white">{item.product_name}</td>
                          <td className="py-2 text-slate-400 font-mono text-xs">{item.product_upc ?? "—"}</td>
                          <td className="py-2 text-right text-slate-300">{item.quantity}</td>
                          <td className="py-2 text-right text-slate-300">${item.sale_price.toFixed(2)}</td>
                          <td className="py-2 text-right text-slate-200 font-semibold">
                            ${(item.sale_price * item.quantity).toFixed(2)}
                          </td>
                          <td className="py-2 pl-3 text-right">
                            {txn.voided === 0 && txn.items.length > 1 && (
                              <button
                                onClick={() => handleRemoveItem(item, txn)}
                                className="text-xs px-2.5 py-1 bg-slate-700 hover:bg-red-800 border border-slate-600 hover:border-red-600 rounded-lg text-slate-300 hover:text-red-200 transition"
                              >
                                Remove
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {/* Totals + actions */}
                  <div className="flex items-end justify-between gap-4">
                    <div className="text-sm space-y-1">
                      <p className="text-slate-400">
                        Subtotal: <span className="text-white">${txn.subtotal.toFixed(2)}</span>
                        {txn.discount > 0 && (
                          <> · Promo{txn.promo_code ? ` (${txn.promo_code})` : ""}:{" "}
                          <span className="text-teal-300">−${txn.discount.toFixed(2)}</span></>
                        )}
                        {txn.tax > 0 && (
                          <> · Tax: <span className="text-white">${txn.tax.toFixed(2)}</span></>
                        )}
                        {" · "}Points earned: <span className="text-amber-300">{txn.points_earned.toFixed(1)}</span>
                      </p>
                      {txn.customer_name && (
                        <p className="text-slate-500 text-xs">Customer: {txn.customer_name}</p>
                      )}
                    </div>

                    {txn.voided === 0 && (
                      <button
                        onClick={() => handleVoid(txn)}
                        className="px-5 py-2 bg-red-900/60 hover:bg-red-800 border border-red-700 hover:border-red-500 rounded-xl text-sm font-semibold text-red-300 hover:text-red-100 transition"
                      >
                        Void Transaction
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
