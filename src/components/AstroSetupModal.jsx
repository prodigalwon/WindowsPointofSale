import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Shown on first launch when Astro Loyalty credentials are not yet configured.
 * `onDismiss` is called when the user either saves successfully or skips.
 */
export default function AstroSetupModal({ onDismiss }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null); // null | "ok" | "fail"

  async function handleSave(e) {
    e.preventDefault();
    setError("");
    setTestResult(null);
    if (!username.trim() || !password.trim() || !clientId.trim()) {
      setError("All three fields are required.");
      return;
    }

    setBusy(true);
    try {
      await invoke("astro_save_config", {
        username: username.trim(),
        password,
        clientId: clientId.trim(),
      });

      // Verify the credentials immediately
      setTesting(true);
      try {
        await invoke("astro_test_auth");
        setTestResult("ok");
        // Short pause so the user sees the success state, then dismiss
        setTimeout(() => onDismiss(), 1200);
      } catch (testErr) {
        setTestResult("fail");
        setError(`Credentials saved but authentication failed: ${testErr}`);
      } finally {
        setTesting(false);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-slate-800 border border-slate-600 rounded-2xl shadow-2xl p-8 w-[480px] space-y-6">

        {/* Header */}
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-amber-500/20 border-2 border-amber-500 flex items-center justify-center shrink-0">
            <svg className="w-6 h-6 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
            </svg>
          </div>
          <div>
            <h2 className="text-xl font-bold text-white">Connect Astro Loyalty</h2>
            <p className="text-slate-400 text-sm mt-0.5">
              Enter your Astro API credentials to enable loyalty rewards.
            </p>
          </div>
        </div>

        {/* Form */}
        <form onSubmit={handleSave} className="space-y-4">
          <div className="space-y-1">
            <label className="text-slate-300 text-sm font-medium">Username</label>
            <input
              type="text"
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Astro account username"
              className="w-full px-4 py-2.5 bg-slate-700 border border-slate-600 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 transition"
            />
          </div>

          <div className="space-y-1">
            <label className="text-slate-300 text-sm font-medium">Password</label>
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Astro account password"
              className="w-full px-4 py-2.5 bg-slate-700 border border-slate-600 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 transition"
            />
          </div>

          <div className="space-y-1">
            <label className="text-slate-300 text-sm font-medium">Client ID</label>
            <input
              type="text"
              autoComplete="off"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Provided by Astro Loyalty"
              className="w-full px-4 py-2.5 bg-slate-700 border border-slate-600 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-amber-500 transition"
            />
          </div>

          {/* Status feedback */}
          {error && (
            <div className="flex items-start gap-2 px-4 py-3 bg-red-900/40 border border-red-700 rounded-xl text-red-300 text-sm">
              <svg className="w-4 h-4 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
              <span>{error}</span>
            </div>
          )}

          {testResult === "ok" && (
            <div className="flex items-center gap-2 px-4 py-3 bg-green-900/40 border border-green-700 rounded-xl text-green-300 text-sm">
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
              Connected to Astro Loyalty successfully.
            </div>
          )}

          {/* Buttons */}
          <div className="flex gap-3 pt-1">
            <button
              type="submit"
              disabled={busy || testing}
              className="flex-1 py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold text-white transition"
            >
              {testing ? "Verifying…" : busy ? "Saving…" : "Save & Connect"}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              disabled={busy || testing}
              className="px-6 py-3 bg-slate-700 hover:bg-slate-600 disabled:opacity-50 rounded-xl font-semibold text-slate-300 transition"
            >
              Skip
            </button>
          </div>
        </form>

        <p className="text-slate-500 text-xs text-center">
          Credentials are encrypted with Windows DPAPI and stored locally.
          You can update them later in Admin → Settings.
        </p>

      </div>
    </div>
  );
}
