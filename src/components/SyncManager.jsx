import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

const PROVIDER_LABELS = { shopify: "Shopify" };

export default function SyncManager() {
  // Connection status / form
  const [status, setStatus] = useState(null); // { provider, store_domain, configured, available_providers }
  const [provider, setProvider] = useState("shopify");
  const [domain, setDomain] = useState("");
  const [token, setToken] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  // "client" = Client ID + Secret (new Shopify apps); "token" = legacy shpat_ token
  const [authMode, setAuthMode] = useState("client");
  const [editing, setEditing] = useState(false);

  // Action feedback
  const [busy, setBusy] = useState(null); // "save" | "test" | "pull" | "disconnect" | null
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);

  // History
  const [log, setLog] = useState([]);

  async function loadStatus() {
    try {
      const s = await invoke("get_sync_status");
      setStatus(s);
      setProvider(s.provider);
      setDomain(s.store_domain ?? "");
      if (s.auth_mode) setAuthMode(s.auth_mode);
      setEditing(!s.configured);
    } catch (_) {}
  }

  async function loadLog() {
    try {
      setLog(await invoke("get_sync_log", { limit: 25 }));
    } catch (_) {}
  }

  useEffect(() => { loadStatus(); loadLog(); }, []);

  function clearFeedback() { setMsg(null); setError(null); }

  async function handleSave(e) {
    e.preventDefault();
    clearFeedback();
    setBusy("save");
    try {
      await invoke("save_sync_config", {
        provider,
        storeDomain: domain,
        accessToken: authMode === "token" ? token : "",
        clientId: authMode === "client" ? clientId : "",
        clientSecret: authMode === "client" ? clientSecret : "",
      });
      setToken("");
      setClientSecret("");
      setMsg("Connection saved. Use Test Connection to verify it.");
      await loadStatus();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleTest() {
    clearFeedback();
    setBusy("test");
    try {
      setMsg(await invoke("test_sync_connection"));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
    }
  }

  async function handlePull() {
    clearFeedback();
    setBusy("pull");
    try {
      const s = await invoke("sync_pull_products");
      setMsg(
        `Pull complete: ${s.created} product(s) created, ${s.updated} updated ` +
        `(${s.pages} page(s) fetched).`
      );
      loadLog();
    } catch (err) {
      setError(String(err));
      loadLog();
    } finally {
      setBusy(null);
    }
  }

  async function handleDisconnect() {
    if (!confirm("Disconnect this store? Product links are kept so reconnecting won't duplicate products.")) return;
    clearFeedback();
    setBusy("disconnect");
    try {
      await invoke("clear_sync_config", { wipeMappings: false });
      setMsg("Disconnected.");
      setToken("");
      await loadStatus();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
    }
  }

  const providerLabel = PROVIDER_LABELS[provider] ?? provider;

  return (
    <div className="p-8 space-y-5">
      {/* Header */}
      <div>
        <h3 className="text-lg font-bold text-amber-400">Store Sync</h3>
        <p className="text-slate-400 text-sm mt-1">
          Link an e-commerce platform and pull its catalog into the POS. This POS is the
          source of truth and is platform-agnostic — Shopify is just the first connector,
          and it can be swapped for another vendor later without touching your data.
        </p>
      </div>

      {/* Connection card */}
      <div className="bg-slate-800 border border-slate-700 rounded-2xl p-6 space-y-5 max-w-2xl">
        {status?.configured && !editing ? (
          <>
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="w-3 h-3 rounded-full bg-green-400" />
                <div>
                  <p className="font-semibold text-white">
                    {PROVIDER_LABELS[status.provider] ?? status.provider} connected
                  </p>
                  <p className="text-slate-400 text-sm font-mono">{status.store_domain}</p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => { setEditing(true); clearFeedback(); }}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-lg text-sm font-semibold transition"
                >
                  Edit
                </button>
                <button
                  onClick={handleDisconnect}
                  disabled={busy !== null}
                  className="px-4 py-2 bg-slate-700 hover:bg-red-800 rounded-lg text-sm font-semibold transition disabled:opacity-50"
                >
                  Disconnect
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 border-t border-slate-700 pt-4">
              <button
                onClick={handleTest}
                disabled={busy !== null}
                className="px-5 py-3 bg-slate-700 hover:bg-slate-600 border border-slate-600 hover:border-amber-500 rounded-xl text-sm font-semibold transition disabled:opacity-50"
              >
                {busy === "test" ? "Testing…" : "Test Connection"}
              </button>
              <button
                onClick={handlePull}
                disabled={busy !== null}
                className="px-5 py-3 bg-green-600 hover:bg-green-500 rounded-xl text-sm font-bold transition disabled:opacity-50"
              >
                {busy === "pull" ? "Pulling catalog…" : `Pull Products from ${PROVIDER_LABELS[status.provider] ?? status.provider}`}
              </button>
              <button
                onClick={async () => {
                  clearFeedback();
                  setBusy("discounts");
                  try {
                    const s = await invoke("sync_pull_discounts");
                    setMsg(`Discount pull complete: ${s.imported} code(s) imported, ${s.skipped} unsupported type(s) skipped.`);
                    loadLog();
                  } catch (err) {
                    setError(String(err));
                    loadLog();
                  } finally {
                    setBusy(null);
                  }
                }}
                disabled={busy !== null}
                className="px-5 py-3 bg-teal-700 hover:bg-teal-600 rounded-xl text-sm font-bold transition disabled:opacity-50"
              >
                {busy === "discounts" ? "Pulling codes…" : "Pull Discount Codes"}
              </button>
              <button
                disabled
                title="Coming soon — local sales will push inventory changes back to the platform"
                className="px-5 py-3 bg-slate-700/50 border border-slate-700 rounded-xl text-sm font-semibold text-slate-500 cursor-not-allowed"
              >
                Push Inventory (coming soon)
              </button>
            </div>

            <p className="text-slate-500 text-xs">
              Pulling matches products by their {providerLabel} ID, then SKU, then barcode —
              re-running a pull updates rather than duplicates. Products that exist only in
              the POS are never touched.
            </p>
          </>
        ) : (
          <form onSubmit={handleSave} className="space-y-4">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Platform</label>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none w-60"
              >
                {(status?.available_providers ?? ["shopify"]).map((p) => (
                  <option key={p} value={p}>{PROVIDER_LABELS[p] ?? p}</option>
                ))}
              </select>
              <p className="text-slate-500 text-xs">More platforms can be added here later.</p>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Store Domain</label>
              <input
                type="text"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="your-store.myshopify.com"
                className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none font-mono"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Credentials</label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setAuthMode("client")}
                  className={`px-4 py-2 rounded-lg text-xs font-semibold transition border ${
                    authMode === "client"
                      ? "bg-amber-600/20 border-amber-500 text-amber-300"
                      : "bg-slate-700 border-slate-600 text-slate-400 hover:text-white"
                  }`}
                >
                  Client ID + Secret (new Shopify apps)
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode("token")}
                  className={`px-4 py-2 rounded-lg text-xs font-semibold transition border ${
                    authMode === "token"
                      ? "bg-amber-600/20 border-amber-500 text-amber-300"
                      : "bg-slate-700 border-slate-600 text-slate-400 hover:text-white"
                  }`}
                >
                  Access Token (legacy)
                </button>
              </div>
            </div>

            {authMode === "client" ? (
              <>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Client ID</label>
                  <input
                    type="text"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder="from the app's settings page"
                    className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none font-mono"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Client Secret</label>
                  <input
                    type="password"
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                    placeholder={status?.configured ? "•••••••• (enter to replace)" : "from the app's settings page"}
                    className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none font-mono"
                  />
                  <p className="text-slate-500 text-xs">
                    Copy both values from the app's settings in Shopify. The POS exchanges them for
                    short-lived access tokens automatically (renewed every 24 hours). The app needs the{" "}
                    <span className="text-slate-300">read_products</span> and{" "}
                    <span className="text-slate-300">read_inventory</span> scopes (plus{" "}
                    <span className="text-slate-300">read_discounts</span> to pull promo codes), and must belong to
                    the same Shopify organization as the store. Credentials are stored only in this
                    POS's local database.
                  </p>
                </div>
              </>
            ) : (
              <div className="flex flex-col gap-1">
                <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Admin API Access Token</label>
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder={status?.configured ? "•••••••• (enter to replace)" : "shpat_…"}
                  className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none font-mono"
                />
                <p className="text-slate-500 text-xs">
                  For stores with an older admin-created custom app: Settings → Apps and sales
                  channels → Develop apps → your app → API credentials → Admin API access token
                  (visible once, after the app is installed). The token is stored only in this
                  POS's local database.
                </p>
              </div>
            )}

            <div className="flex gap-3">
              <button
                type="submit"
                disabled={busy !== null}
                className="px-6 py-3 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold text-sm transition disabled:opacity-50"
              >
                {busy === "save" ? "Saving…" : "Save Connection"}
              </button>
              {status?.configured && (
                <button
                  type="button"
                  onClick={() => { setEditing(false); clearFeedback(); }}
                  className="px-6 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold text-sm transition"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        )}

        {msg && (
          <div className="bg-green-500/10 border border-green-500 rounded-xl px-4 py-3 text-green-300 text-sm">
            ✓ {msg}
          </div>
        )}
        {error && (
          <div className="bg-red-500/10 border border-red-500/60 rounded-xl px-4 py-3 text-red-300 text-sm">
            {error}
          </div>
        )}
      </div>

      {/* Sync history */}
      <div className="bg-slate-800 border border-slate-700 rounded-2xl p-6 space-y-3 max-w-4xl">
        <div className="flex items-center justify-between">
          <h4 className="font-bold text-slate-200">Sync History</h4>
          <button
            onClick={loadLog}
            className="px-3 py-1.5 bg-slate-700 hover:bg-slate-600 rounded-lg text-xs font-semibold transition"
          >
            Refresh
          </button>
        </div>
        {log.length === 0 ? (
          <p className="text-slate-500 text-sm">No syncs have run yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700 text-xs text-slate-500 uppercase tracking-wider">
                  <th className="py-2 px-3 text-left">When</th>
                  <th className="py-2 px-3 text-left">Platform</th>
                  <th className="py-2 px-3 text-left">Action</th>
                  <th className="py-2 px-3 text-left">Result</th>
                  <th className="py-2 px-3 text-right">Items</th>
                </tr>
              </thead>
              <tbody>
                {log.map((r) => (
                  <tr key={r.id} className="border-b border-slate-700/50">
                    <td className="py-1.5 px-3 text-slate-400 text-xs whitespace-nowrap">{r.finished_at}</td>
                    <td className="py-1.5 px-3 text-slate-300">{PROVIDER_LABELS[r.provider] ?? r.provider}</td>
                    <td className="py-1.5 px-3 text-slate-300">{r.direction} {r.entity}</td>
                    <td className={`py-1.5 px-3 text-xs ${r.status === "ok" ? "text-green-400" : "text-red-400"}`}>
                      {r.status === "ok" ? "✓ " : "✕ "}{r.message ?? r.status}
                    </td>
                    <td className="py-1.5 px-3 text-right text-white font-semibold">{r.items_affected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
