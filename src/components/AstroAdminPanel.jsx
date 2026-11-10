import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

function Spinner() {
  return (
    <svg className="animate-spin w-5 h-5 text-amber-400" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}

export default function AstroAdminPanel() {
  // Credentials
  const [configStatus, setConfigStatus] = useState(null);
  const [showCredForm, setShowCredForm] = useState(false);
  const [credUsername, setCredUsername] = useState("");
  const [credPassword, setCredPassword] = useState("");
  const [credClientId, setCredClientId] = useState("");
  const [credBusy, setCredBusy] = useState(false);
  const [credMsg, setCredMsg] = useState(null); // { type: "ok"|"err", text }

  // Sync
  const [syncStatus, setSyncStatus] = useState("idle");
  const [syncResult, setSyncResult] = useState(null);
  const [syncError, setSyncError] = useState("");

  useEffect(() => {
    invoke("astro_get_config_status").then(setConfigStatus).catch(() => {});
  }, []);

  async function handleSaveCredentials(e) {
    e.preventDefault();
    if (!credUsername.trim() || !credPassword.trim() || !credClientId.trim()) {
      setCredMsg({ type: "err", text: "All three fields are required." });
      return;
    }
    setCredBusy(true);
    setCredMsg(null);
    try {
      await invoke("astro_save_config", {
        username: credUsername.trim(),
        password: credPassword,
        clientId: credClientId.trim(),
      });
      // Verify immediately
      await invoke("astro_test_auth");
      setCredMsg({ type: "ok", text: "Connected to Astro successfully." });
      setShowCredForm(false);
      setCredPassword("");
      invoke("astro_get_config_status").then(setConfigStatus).catch(() => {});
    } catch (err) {
      setCredMsg({ type: "err", text: String(err) });
    } finally {
      setCredBusy(false);
    }
  }

  async function handleSyncAll() {
    setSyncStatus("syncing");
    setSyncResult(null);
    setSyncError("");
    try {
      const result = await invoke("astro_sync_all_customers");
      setSyncResult(result);
      setSyncStatus("done");
    } catch (err) {
      setSyncError(String(err));
      setSyncStatus("error");
    }
  }

  return (
    <div className="p-8 space-y-8">
      {/* Credentials */}
      <div className="bg-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold text-amber-400">Astro API Credentials</h3>
            {configStatus?.configured ? (
              <p className="text-slate-400 text-sm mt-1">
                Connected as <span className="text-white font-semibold">{configStatus.username}</span>
                {configStatus.client_id && <span className="text-slate-500"> (client: {configStatus.client_id})</span>}
              </p>
            ) : (
              <p className="text-amber-400 text-sm mt-1">Not configured — enter your Astro API credentials to enable loyalty features.</p>
            )}
          </div>
          <button
            onClick={() => { setShowCredForm((v) => !v); setCredMsg(null); }}
            className="px-4 py-2 bg-slate-700 hover:bg-slate-600 border border-slate-600 hover:border-amber-500 rounded-lg text-sm font-semibold text-slate-300 transition"
          >
            {showCredForm ? "Cancel" : configStatus?.configured ? "Update Credentials" : "Configure"}
          </button>
        </div>

        {credMsg && (
          <div className={`flex items-center gap-2 px-4 py-3 rounded-xl text-sm ${
            credMsg.type === "ok"
              ? "bg-green-500/10 border border-green-500/50 text-green-300"
              : "bg-red-500/10 border border-red-500/50 text-red-300"
          }`}>
            {credMsg.type === "ok" ? (
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            ) : (
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            )}
            <span>{credMsg.text}</span>
          </div>
        )}

        {showCredForm && (
          <form onSubmit={handleSaveCredentials} className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-slate-400 text-xs font-semibold">Username</label>
                <input type="text" autoComplete="off" value={credUsername}
                  onChange={(e) => setCredUsername(e.target.value)}
                  placeholder="Astro username"
                  className="px-3 py-2 bg-slate-700 border border-slate-600 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 text-sm" />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-slate-400 text-xs font-semibold">Password</label>
                <input type="password" autoComplete="new-password" value={credPassword}
                  onChange={(e) => setCredPassword(e.target.value)}
                  placeholder="Astro password"
                  className="px-3 py-2 bg-slate-700 border border-slate-600 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 text-sm" />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-slate-400 text-xs font-semibold">Client ID</label>
                <input type="text" autoComplete="off" value={credClientId}
                  onChange={(e) => setCredClientId(e.target.value)}
                  placeholder="Provided by Astro"
                  className="px-3 py-2 bg-slate-700 border border-slate-600 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 text-sm" />
              </div>
            </div>
            <button type="submit" disabled={credBusy}
              className="px-6 py-2.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold text-sm transition">
              {credBusy ? "Verifying…" : "Save & Test Connection"}
            </button>
            <p className="text-slate-500 text-xs">Credentials are encrypted with Windows DPAPI and stored locally.</p>
          </form>
        )}
      </div>

      {/* Sync All */}
      <div className="bg-slate-800 rounded-2xl p-6 space-y-4">
        <div>
          <h3 className="text-lg font-bold text-amber-400">Sync All Customers from Astro</h3>
          <p className="text-slate-400 text-sm mt-1">
            Pulls the latest loyalty status from Astro for every customer with an Astro ID and
            refreshes the local cache. Run this if local data looks stale.
          </p>
        </div>

        <button
          onClick={handleSyncAll}
          disabled={syncStatus === "syncing"}
          className="flex items-center gap-2 px-6 py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold transition"
        >
          {syncStatus === "syncing" ? (
            <><Spinner /> Syncing…</>
          ) : (
            <>
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M4 4v5h.582M20 20v-5h-.581M5.635 19A9 9 0 1118.364 5" />
              </svg>
              Sync All Customers
            </>
          )}
        </button>

        {syncStatus === "done" && syncResult && (
          <div className="flex items-center gap-3 bg-green-500/10 border border-green-500/50 rounded-xl px-5 py-4">
            <svg className="w-6 h-6 text-green-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            <p className="text-green-300 font-semibold">
              Synced {syncResult.synced} of {syncResult.total} customers successfully.
            </p>
          </div>
        )}

        {syncStatus === "error" && (
          <div className="flex items-center gap-3 bg-red-500/10 border border-red-500/50 rounded-xl px-5 py-4">
            <svg className="w-6 h-6 text-red-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
            <p className="text-red-300">{syncError}</p>
          </div>
        )}
      </div>

      {/* Product Map info card */}
      <div className="bg-slate-800 rounded-2xl p-6 space-y-2">
        <h3 className="text-lg font-bold text-amber-400">Astro Product Map</h3>
        <p className="text-slate-400 text-sm">
          Maps local products to Astro item codes for frequent-buyer tracking.
          When a product has an entry here, its Astro item code is used instead
          of the UPC/SKU when posting sales. Product mapping management coming soon.
        </p>
        <p className="text-slate-500 text-xs font-mono">table: astro_product_map</p>
      </div>

      {/* Internal loyalty info card */}
      <div className="bg-slate-800 rounded-2xl p-6 space-y-2">
        <h3 className="text-lg font-bold text-amber-400">Internal Loyalty Programs</h3>
        <p className="text-slate-400 text-sm">
          the store's own buy-X-get-1-free framework for products not covered by Astro
          (e.g. house-brand food, accessories). Punch cards track qualifying purchases
          per customer per program. Program management and threshold configuration coming soon.
        </p>
        <p className="text-slate-500 text-xs font-mono">
          tables: internal_loyalty_programs · internal_loyalty_punches
        </p>
      </div>
    </div>
  );
}
