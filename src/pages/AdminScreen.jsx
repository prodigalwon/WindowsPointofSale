import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import ProductManager from "../components/ProductManager";
import CustomerManager from "../components/CustomerManager";
import ImportManager from "../components/ImportManager";
import HousekeepingManager from "../components/HousekeepingManager";
import AnalyticsManager from "../components/AnalyticsManager";
import CustomerAnalyticsManager from "../components/CustomerAnalyticsManager";
import PromoOptimizer from "../components/PromoOptimizer";
import SyncManager from "../components/SyncManager";
import TransactionsManager from "../components/TransactionsManager";
import DuplicatesManager from "../components/DuplicatesManager";

const TABS = ["Products", "Customers", "Transactions", "Import", "Sync", "Duplicates", "Housekeeping", "Analytics", "Settings", "Database", "Change Password"];

export default function AdminScreen() {
  const navigate = useNavigate();
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [activeTab, setActiveTab] = useState("Products");
  const [passwordIsSet, setPasswordIsSet] = useState(false);

  useEffect(() => {
    invoke("check_password_set")
      .then((set) => setPasswordIsSet(set))
      .catch(() => {}); // on error, leave as false (show the button)
  }, []);

  async function handleLogin(e) {
    e.preventDefault();
    setAuthError("");
    try {
      const ok = await invoke("verify_admin_password", { password });
      if (ok) {
        setAuthenticated(true);
      } else {
        setAuthError("Incorrect password.");
      }
    } catch (err) {
      setAuthError(String(err));
    }
  }

  function handleExit() {
    setAuthenticated(false);
    setPassword("");
    navigate("/");
  }

  // ── LOGIN GATE ────────────────────────────────────────────────────────────
  if (!authenticated) {
    return (
      <div className="flex flex-col h-screen bg-slate-900 text-white items-center justify-center gap-6">
        <div className="flex flex-col items-center gap-2">
          <svg className="w-12 h-12 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
          <h2 className="text-2xl font-bold text-amber-400">Admin Mode</h2>
          <p className="text-slate-400 text-sm">Enter your password to continue</p>
        </div>

        <form onSubmit={handleLogin} className="flex flex-col gap-4 w-80">
          <input
            autoFocus
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none text-lg"
          />
          {authError && (
            <p className="text-red-400 text-sm text-center">{authError}</p>
          )}
          <button
            type="submit"
            className="py-3 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold text-lg transition"
          >
            Enter Admin Mode
          </button>
          {!passwordIsSet && (
            <button
              type="button"
              onClick={() => setAuthenticated(true)}
              className="py-3 bg-slate-600 hover:bg-slate-500 rounded-xl font-semibold transition text-slate-300 border border-dashed border-slate-500"
            >
              First Time Logon
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate("/")}
            className="py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
          >
            Cancel
          </button>
        </form>
      </div>
    );
  }

  // ── ADMIN PANEL ───────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">
      <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
        <div className="flex items-center gap-3">
          <span className="bg-amber-500/20 text-amber-300 text-xs px-2 py-1 rounded font-semibold uppercase tracking-wider">
            Admin Mode
          </span>
          <h2 className="text-xl font-bold text-white">Oahu Golf POS — Admin</h2>
        </div>
        <button
          onClick={handleExit}
          className="px-4 py-2 bg-red-700 hover:bg-red-600 rounded-lg text-sm font-semibold transition"
        >
          Exit Admin → POS
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap border-b border-slate-700 bg-slate-800/50">
        {TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-6 py-3 text-sm font-semibold transition border-b-2 ${
              activeTab === tab
                ? "border-amber-400 text-amber-400"
                : "border-transparent text-slate-400 hover:text-white"
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto">
        {activeTab === "Products" && <ProductManager />}
        {activeTab === "Customers" && <CustomerManager />}
        {activeTab === "Transactions" && <TransactionsManager />}
        {activeTab === "Import" && <ImportManager />}
        {activeTab === "Sync" && <SyncManager />}
        {activeTab === "Duplicates" && <DuplicatesManager />}
        {activeTab === "Housekeeping" && <HousekeepingManager />}
        {activeTab === "Analytics" && <AnalyticsPanel />}
        {activeTab === "Settings" && <StoreSettings />}
        {activeTab === "Database" && <DatabaseTools />}
        {activeTab === "Change Password" && <ChangePassword />}
      </div>
    </div>
  );
}

function AnalyticsPanel() {
  const [subTab, setSubTab] = useState("sales");
  return (
    <div className="flex flex-col h-full">
      <div className="flex gap-1 px-8 pt-5 pb-0">
        <button
          onClick={() => setSubTab("sales")}
          className={`px-5 py-2 rounded-t-lg text-sm font-semibold transition border-b-2 ${
            subTab === "sales"
              ? "border-amber-400 text-amber-400 bg-slate-800/60"
              : "border-transparent text-slate-400 hover:text-white"
          }`}
        >
          Sales Analytics
        </button>
        <button
          onClick={() => setSubTab("customers")}
          className={`px-5 py-2 rounded-t-lg text-sm font-semibold transition border-b-2 ${
            subTab === "customers"
              ? "border-amber-400 text-amber-400 bg-slate-800/60"
              : "border-transparent text-slate-400 hover:text-white"
          }`}
        >
          Customer Analytics
        </button>
        <button
          onClick={() => setSubTab("promo")}
          className={`px-5 py-2 rounded-t-lg text-sm font-semibold transition border-b-2 ${
            subTab === "promo"
              ? "border-amber-400 text-amber-400 bg-slate-800/60"
              : "border-transparent text-slate-400 hover:text-white"
          }`}
        >
          Promo Optimizer
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">
        {subTab === "sales"     && <AnalyticsManager />}
        {subTab === "customers" && <CustomerAnalyticsManager />}
        {subTab === "promo"     && <PromoOptimizer />}
      </div>
    </div>
  );
}

function StoreSettings() {
  const [taxRate, setTaxRate] = useState("");
  const [savedRate, setSavedRate] = useState(null);
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    invoke("get_sales_tax_rate")
      .then((rate) => {
        setSavedRate(rate);
        setTaxRate(String(rate));
      })
      .catch(() => {});
  }, []);

  async function handleSave(e) {
    e.preventDefault();
    setMsg(null);
    setError(null);
    const rate = parseFloat(taxRate);
    if (isNaN(rate) || rate < 0 || rate > 100) {
      setError("Tax rate must be a number between 0 and 100.");
      return;
    }
    setSaving(true);
    try {
      await invoke("set_sales_tax_rate", { rate });
      setSavedRate(rate);
      setMsg("Sales tax rate saved. New sales will use the updated rate.");
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="p-8 space-y-5">
      <div className="bg-slate-800 rounded-2xl p-8 max-w-xl space-y-6">
        <div>
          <h3 className="text-lg font-bold text-amber-400">Store Settings</h3>
          <p className="text-slate-400 text-sm mt-1">
            Store-wide configuration applied at checkout.
          </p>
        </div>

        <form onSubmit={handleSave} className="border border-slate-700 rounded-xl p-5 space-y-4">
          <div>
            <p className="font-semibold text-slate-200">Sales Tax Rate</p>
            <p className="text-slate-400 text-sm mt-1">
              Percentage applied to the cart subtotal on every sale.
              Update this whenever the local rate changes.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="text"
              inputMode="decimal"
              value={taxRate}
              onChange={(e) => setTaxRate(e.target.value)}
              placeholder="e.g. 4.712"
              className="w-36 bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none text-lg text-right"
            />
            <span className="text-slate-300 text-lg font-semibold">%</span>
            <button
              type="submit"
              disabled={saving}
              className="ml-auto px-6 py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold transition"
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
          {savedRate !== null && (
            <p className="text-slate-500 text-xs">
              Current rate in effect: <span className="text-slate-300 font-semibold">{savedRate}%</span>
              {savedRate === 0 && " — no tax is being added at checkout."}
            </p>
          )}
          {msg && <p className="text-green-400 text-sm">✓ {msg}</p>}
          {error && <p className="text-red-400 text-sm">{error}</p>}
        </form>
      </div>

      <PromoCodesManager />
    </div>
  );
}

function PromoCodesManager() {
  const [codes, setCodes] = useState([]);
  const [form, setForm] = useState({ code: "", description: "", discount_type: "percent", value: "" });
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);

  async function load() {
    try { setCodes(await invoke("list_promo_codes")); } catch (_) {}
  }
  useEffect(() => { load(); }, []);

  async function handleCreate(e) {
    e.preventDefault();
    setMsg(null); setError(null);
    const value = parseFloat(form.value);
    if (!form.code.trim()) { setError("Code is required."); return; }
    if (isNaN(value) || value <= 0) { setError("Enter a positive discount value."); return; }
    try {
      await invoke("create_promo_code", {
        code: form.code,
        description: form.description.trim() || null,
        discountType: form.discount_type,
        value,
      });
      setMsg(`Code ${form.code.trim().toUpperCase()} created.`);
      setForm({ code: "", description: "", discount_type: "percent", value: "" });
      load();
    } catch (err) {
      setError(String(err));
    }
  }

  async function toggleActive(c) {
    try {
      await invoke("set_promo_code_active", { id: c.id, active: !c.active });
      load();
    } catch (err) { setError(String(err)); }
  }

  async function handleDelete(c) {
    if (!confirm(`Delete promo code ${c.code}?`)) return;
    try {
      await invoke("delete_promo_code", { id: c.id });
      load();
    } catch (err) { setError(String(err)); }
  }

  return (
    <div className="bg-slate-800 rounded-2xl p-8 max-w-3xl space-y-5">
      <div>
        <h3 className="text-lg font-bold text-amber-400">Promo Codes</h3>
        <p className="text-slate-400 text-sm mt-1">
          Codes the cashier can apply at checkout. Codes synced from Shopify appear here too
          (pull them from the Sync tab).
        </p>
      </div>

      {/* Create */}
      <form onSubmit={handleCreate} className="border border-slate-700 rounded-xl p-5 flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Code</label>
          <input type="text" value={form.code}
            onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
            placeholder="ALOHA10"
            className="w-36 bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none font-mono" />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Type</label>
          <select value={form.discount_type}
            onChange={(e) => setForm((f) => ({ ...f, discount_type: e.target.value }))}
            className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none">
            <option value="percent">% off</option>
            <option value="fixed">$ off</option>
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Value</label>
          <input type="text" inputMode="decimal" value={form.value}
            onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))}
            placeholder={form.discount_type === "percent" ? "10" : "5.00"}
            className="w-24 bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none text-right" />
        </div>
        <div className="flex flex-col gap-1 flex-1 min-w-40">
          <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">Description</label>
          <input type="text" value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            placeholder="optional"
            className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white text-sm outline-none" />
        </div>
        <button type="submit"
          className="px-5 py-2 bg-amber-600 hover:bg-amber-500 rounded-lg text-sm font-semibold transition">
          Add Code
        </button>
      </form>

      {msg && <p className="text-green-400 text-sm">✓ {msg}</p>}
      {error && <p className="text-red-400 text-sm">{error}</p>}

      {/* List */}
      {codes.length === 0 ? (
        <p className="text-slate-500 text-sm">No promo codes yet.</p>
      ) : (
        <div className="space-y-2">
          {codes.map((c) => (
            <div key={c.id} className="flex items-center gap-4 bg-slate-700 rounded-xl px-4 py-3">
              <span className="font-mono font-bold text-white w-32 truncate">{c.code}</span>
              <span className="text-teal-300 text-sm w-20">
                {c.discount_type === "percent" ? `${c.value}% off` : `$${c.value.toFixed(2)} off`}
              </span>
              <span className="text-slate-400 text-xs flex-1 truncate">
                {c.description ?? ""}
                {c.source !== "local" && (
                  <span className="ml-2 px-2 py-0.5 bg-slate-600 rounded-full text-slate-300">{c.source}</span>
                )}
              </span>
              <button onClick={() => toggleActive(c)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition ${
                  c.active ? "bg-green-500/20 text-green-300" : "bg-slate-600 text-slate-400"
                }`}>
                {c.active ? "Active" : "Inactive"}
              </button>
              <button onClick={() => handleDelete(c)}
                className="text-slate-500 hover:text-red-400 transition text-sm">✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DatabaseTools() {
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [mergeResult, setMergeResult] = useState(null);
  // "no-drive" | "drive-error" | null — kind of the last flash drive failure
  const [backupErrorKind, setBackupErrorKind] = useState(null);
  // Drive to target for Format & Retry
  const [activeDriveRoot, setActiveDriveRoot] = useState(null);
  // Non-null when multiple drives found and user must pick one
  const [drivePicker, setDrivePicker] = useState(null);

  function clearFeedback() {
    setMsg(null); setError(null); setMergeResult(null);
    setBackupErrorKind(null); setActiveDriveRoot(null); setDrivePicker(null);
  }

  function applyBackupResult(result) {
    if (result.success) {
      setMsg(`Backup saved to:\n${result.path}`);
      setDrivePicker(null);
    } else if (result.kind === "needs-selection") {
      setDrivePicker(result.drives);
      setError(null);
    } else {
      setError(result.message);
      setBackupErrorKind(result.kind);
      if (result.kind === "drive-error" && result.drives?.length > 0) {
        setActiveDriveRoot(result.drives[0].root);
      }
    }
  }

  async function handleExport() {
    clearFeedback(); setLoading(true);
    try {
      const result = await invoke("export_database");
      if (result !== "cancelled") setMsg(`Database exported to:\n${result}`);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleImport() {
    clearFeedback(); setLoading(true);
    try {
      const result = await invoke("import_database_backup");
      setMergeResult(result);
    } catch (err) {
      if (String(err).includes("cancelled")) return;
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleFlashBackup() {
    clearFeedback(); setLoading(true);
    try {
      applyBackupResult(await invoke("backup_to_flash_drive"));
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleDriveSelect(drive) {
    setDrivePicker(null); setError(null); setLoading(true);
    try {
      applyBackupResult(
        await invoke("backup_to_specific_drive", { drive_root: drive.root })
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleFormatAndRetry() {
    setMsg(null); setError(null); setMergeResult(null); setLoading(true);
    try {
      applyBackupResult(
        await invoke("format_and_retry_backup", { drive_root: activeDriveRoot })
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="p-8 space-y-5">
      <div className="bg-slate-800 rounded-2xl p-8 max-w-xl space-y-6">
        <div>
          <h3 className="text-lg font-bold text-amber-400">Database Tools</h3>
          <p className="text-slate-400 text-sm mt-1">
            Back up and restore the local POS database.
          </p>
        </div>

        {/* Export */}
        <div className="border border-slate-700 rounded-xl p-5 space-y-3">
          <div>
            <p className="font-semibold text-slate-200">Export Database</p>
            <p className="text-slate-400 text-sm mt-1">
              Save a copy of the live database to a drive or folder of your choice.
            </p>
          </div>
          <button
            onClick={handleExport}
            disabled={loading}
            className="flex items-center gap-3 px-5 py-3 bg-slate-700 hover:bg-amber-600 border border-slate-600 hover:border-amber-500 rounded-xl font-semibold transition disabled:opacity-50"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            {loading ? "Working..." : "Export Database..."}
          </button>
        </div>

        {/* Manual flash drive backup */}
        <div className="border border-slate-700 rounded-xl p-5 space-y-3">
          <div>
            <p className="font-semibold text-slate-200">Backup to Flash Drive</p>
            <p className="text-slate-400 text-sm mt-1">
              Immediately back up the database to a removable USB drive.
              This also runs automatically every day at 6 PM.
            </p>
          </div>

          {/* Drive picker — shown when multiple drives are connected */}
          {drivePicker ? (
            <div className="space-y-2">
              <p className="text-amber-300 text-sm font-semibold">
                Multiple drives found — select one:
              </p>
              {drivePicker.map((drive) => (
                <button
                  key={drive.root}
                  onClick={() => handleDriveSelect(drive)}
                  disabled={loading}
                  className="w-full flex items-center justify-between px-4 py-3 bg-slate-700 hover:bg-green-800 border border-slate-600 hover:border-green-500 rounded-xl text-sm transition disabled:opacity-50"
                >
                  <span className="font-semibold text-white">{drive.label}</span>
                  <span className="text-slate-400">{drive.location} &nbsp;·&nbsp; {drive.free_gb} GB free</span>
                </button>
              ))}
              <button
                onClick={clearFeedback}
                className="text-slate-500 hover:text-slate-300 text-sm transition"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={handleFlashBackup}
              disabled={loading}
              className="flex items-center gap-3 px-5 py-3 bg-slate-700 hover:bg-green-700 border border-slate-600 hover:border-green-500 rounded-xl font-semibold transition disabled:opacity-50"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" />
              </svg>
              {loading ? "Working..." : "Backup to Flash Drive Now"}
            </button>
          )}
        </div>

        {/* Import / Merge */}
        <div className="border border-slate-700 rounded-xl p-5 space-y-3">
          <div>
            <p className="font-semibold text-slate-200">Restore from Backup</p>
            <p className="text-slate-400 text-sm mt-1">
              Select a backup <span className="text-white font-mono">.db</span> file from a drive.
              Only deltas are merged — newer products and higher customer point balances win.
              Transaction history is not merged.
            </p>
          </div>
          <button
            onClick={handleImport}
            disabled={loading}
            className="flex items-center gap-3 px-5 py-3 bg-slate-700 hover:bg-blue-600 border border-slate-600 hover:border-blue-400 rounded-xl font-semibold transition disabled:opacity-50"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l4-4m0 0l4 4m-4-4v12" />
            </svg>
            {loading ? "Merging..." : "Restore from Backup..."}
          </button>
        </div>

        {/* Dev-only wipe */}
        {import.meta.env.DEV && (
          <div className="border border-dashed border-red-800 rounded-xl p-5 space-y-3">
            <div>
              <p className="font-semibold text-red-400">Wipe Database <span className="text-xs text-red-600 ml-2">DEV ONLY</span></p>
              <p className="text-slate-400 text-sm mt-1">
                Drops all tables and rebuilds the schema. Every product, customer, and transaction is permanently deleted.
              </p>
            </div>
            <button
              onClick={async () => {
                if (!confirm("WIPE EVERYTHING? This cannot be undone.")) return;
                clearFeedback(); setLoading(true);
                try {
                  await invoke("wipe_database");
                  setMsg("Database wiped and rebuilt successfully.");
                } catch (err) {
                  setError(String(err));
                } finally {
                  setLoading(false);
                }
              }}
              disabled={loading}
              className="flex items-center gap-3 px-5 py-3 bg-slate-900 hover:bg-red-900 border border-red-800 hover:border-red-500 rounded-xl font-semibold text-red-400 transition disabled:opacity-50"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              Wipe Database...
            </button>
          </div>
        )}

        {/* Feedback */}
        {msg && (
          <div className="bg-green-500/10 border border-green-500 rounded-xl px-4 py-3 text-green-300 text-sm whitespace-pre-wrap">
            ✓ {msg}
          </div>
        )}
        {mergeResult && (
          <div className="bg-blue-500/10 border border-blue-500 rounded-xl px-5 py-4 space-y-2 text-sm">
            <p className="text-blue-300 font-semibold">✓ Merge complete</p>
            <p className="text-slate-400 text-xs break-all">{mergeResult.backup_path}</p>
            <div className="grid grid-cols-2 gap-2 mt-2">
              {[
                ["Products added",    mergeResult.products_added],
                ["Products updated",  mergeResult.products_updated],
                ["Costs merged",      mergeResult.costs_merged],
                ["Customers added",   mergeResult.customers_added],
                ["Customers updated", mergeResult.customers_updated],
              ].map(([label, val]) => (
                <div key={label} className="bg-slate-700 rounded-lg px-3 py-2">
                  <p className="text-slate-400 text-xs">{label}</p>
                  <p className="text-white font-bold text-lg">{val}</p>
                </div>
              ))}
            </div>
          </div>
        )}
        {error && (
          <div className="bg-red-500/10 border border-red-500 rounded-xl px-4 py-3 text-red-300 text-sm space-y-3">
            <p>{error}</p>
            {backupErrorKind === "drive-error" && (
              <div className="flex gap-2 pt-1">
                <button
                  onClick={handleFormatAndRetry}
                  disabled={loading || !activeDriveRoot}
                  className="px-4 py-2 bg-red-800 hover:bg-red-700 disabled:opacity-50 rounded-lg text-sm font-semibold transition"
                >
                  {loading ? "Formatting..." : "Format Drive & Retry"}
                </button>
                <button
                  onClick={handleFlashBackup}
                  disabled={loading}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 disabled:opacity-50 rounded-lg text-sm font-semibold transition"
                >
                  Try Again
                </button>
              </div>
            )}
            {backupErrorKind === "no-drive" && (
              <div className="flex gap-2 pt-1">
                <p className="text-slate-400 text-xs self-center">Insert a flash drive, then:</p>
                <button
                  onClick={handleFlashBackup}
                  disabled={loading}
                  className="px-4 py-2 bg-amber-700 hover:bg-amber-600 disabled:opacity-50 rounded-lg text-sm font-semibold transition"
                >
                  Try Again
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);
  // false until the user has replaced the seeded default password
  const [passwordIsSet, setPasswordIsSet] = useState(true);

  useEffect(() => {
    invoke("check_password_set").then(setPasswordIsSet).catch(() => {});
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setMsg(null);
    setError(null);
    if (next !== confirm) {
      setError("New passwords do not match.");
      return;
    }
    if (next.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    try {
      await invoke("set_admin_password", {
        currentPassword: current,
        newPassword: next,
      });
      setMsg("Password updated successfully.");
      setCurrent(""); setNext(""); setConfirm("");
      setPasswordIsSet(true);
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <div className="flex items-center justify-center h-full">
      <form onSubmit={handleSubmit} className="flex flex-col gap-4 w-80">
        <h3 className="text-lg font-semibold text-slate-200 mb-2">
          {passwordIsSet ? "Change Admin Password" : "Set Admin Password"}
        </h3>
        {passwordIsSet ? (
          <input
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            placeholder="Current password"
            className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none"
          />
        ) : (
          <p className="text-slate-400 text-sm bg-slate-800 border border-slate-700 rounded-xl px-4 py-3">
            First-time setup — no current password needed. Choose the admin password below.
          </p>
        )}
        <input
          type="password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          placeholder="New password"
          className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none"
        />
        <input
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Confirm new password"
          className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none"
        />
        {error && <p className="text-red-400 text-sm">{error}</p>}
        {msg && <p className="text-green-400 text-sm">{msg}</p>}
        <button
          type="submit"
          className="py-3 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold transition"
        >
          Update Password
        </button>
      </form>
    </div>
  );
}
