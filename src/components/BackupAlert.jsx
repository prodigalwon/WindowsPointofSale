import { useState, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

// alert states: null | "no-drive" | "select-drive" | "drive-error" | "success" | "error"

export default function BackupAlert() {
  const [alert, setAlert] = useState(null);
  const [message, setMessage] = useState("");
  const [driveOptions, setDriveOptions] = useState([]);  // populated for "select-drive"
  const [activeDriveRoot, setActiveDriveRoot] = useState(null); // drive to format
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const unlisten = [];

    listen("backup-no-drive", () => {
      setAlert("no-drive");
      setMessage("No flash drive detected. Please insert a drive to complete the daily backup.");
    }).then((u) => unlisten.push(u));

    listen("backup-success", (e) => {
      setAlert("success");
      setMessage(e.payload.message);
    }).then((u) => unlisten.push(u));

    listen("backup-drive-error", (e) => {
      setAlert("drive-error");
      setMessage(e.payload.message);
      if (e.payload.drives?.length > 0) {
        setActiveDriveRoot(e.payload.drives[0].root);
      }
    }).then((u) => unlisten.push(u));

    // Scheduler emits this when 2+ drives are connected and none matches the preference
    listen("backup-select-drive", (e) => {
      setAlert("select-drive");
      setDriveOptions(e.payload);
      setMessage("Multiple drives are connected. Select which one to use for today's backup.");
    }).then((u) => unlisten.push(u));

    return () => unlisten.forEach((u) => u());
  }, []);

  // Route a BackupResult to the right state
  function applyResult(result) {
    if (result.success) {
      setAlert("success");
      setMessage(result.message);
    } else if (result.kind === "needs-selection") {
      setAlert("select-drive");
      setDriveOptions(result.drives);
      setMessage("Multiple drives are connected. Select which one to use.");
    } else if (result.kind === "drive-error") {
      setAlert("drive-error");
      setMessage(result.message);
      if (result.drives?.length > 0) setActiveDriveRoot(result.drives[0].root);
    } else {
      // no-drive or unknown
      setAlert("no-drive");
      setMessage(result.message);
    }
  }

  // "Try Again" from no-drive screen — re-runs auto selection
  async function handleRetry() {
    setBusy(true);
    try {
      applyResult(await invoke("retry_scheduled_backup"));
    } catch (err) {
      setMessage(String(err));
    } finally {
      setBusy(false);
    }
  }

  // User picks a specific drive from the select-drive screen
  async function handleDriveSelect(drive) {
    setBusy(true);
    try {
      applyResult(
        await invoke("backup_to_specific_drive", { drive_root: drive.root })
      );
    } catch (err) {
      setMessage(String(err));
    } finally {
      setBusy(false);
    }
  }

  // "Format Drive & Retry" from the drive-error screen
  async function handleFormatAndRetry() {
    setBusy(true);
    try {
      applyResult(
        await invoke("format_and_retry_backup", { drive_root: activeDriveRoot })
      );
    } catch (err) {
      setMessage(String(err));
    } finally {
      setBusy(false);
    }
  }

  // "Use Another Drive" — re-scan; routes to whichever screen makes sense
  async function handleUseAnotherDrive() {
    setActiveDriveRoot(null);
    setBusy(true);
    try {
      applyResult(await invoke("retry_scheduled_backup"));
    } catch (err) {
      setMessage(String(err));
    } finally {
      setBusy(false);
    }
  }

  function handleDismiss() {
    setAlert(null);
    setMessage("");
    setDriveOptions([]);
    setActiveDriveRoot(null);
  }

  if (!alert) return null;

  const isWarning = alert !== "success";
  const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    + " · " + new Date().toLocaleDateString();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-slate-800 border border-slate-600 rounded-2xl shadow-2xl p-8 w-[500px] space-y-5">

        {/* Icon + title */}
        <div className="flex items-center gap-4">
          {isWarning ? (
            <div className="w-12 h-12 rounded-full bg-amber-500/20 border-2 border-amber-500 flex items-center justify-center shrink-0">
              <svg className="w-6 h-6 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
              </svg>
            </div>
          ) : (
            <div className="w-12 h-12 rounded-full bg-green-500/20 border-2 border-green-500 flex items-center justify-center shrink-0">
              <svg className="w-6 h-6 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
          )}
          <div>
            <h3 className="text-lg font-bold text-white">
              {alert === "no-drive"     && "Daily Backup — Drive Not Found"}
              {alert === "select-drive" && "Daily Backup — Select Drive"}
              {alert === "drive-error"  && "Daily Backup — Drive Error"}
              {alert === "error"        && "Daily Backup — Error"}
              {alert === "success"      && "Daily Backup Complete"}
            </h3>
            <p className="text-slate-400 text-sm mt-1">{timestamp}</p>
          </div>
        </div>

        {/* Message */}
        <p className="text-slate-300 text-sm leading-relaxed">{message}</p>

        {/* ── No-drive instructions ── */}
        {alert === "no-drive" && (
          <ol className="text-slate-400 text-sm space-y-1 list-decimal list-inside">
            <li>Insert a USB flash drive into the computer.</li>
            <li>Click <span className="text-white font-semibold">Try Again</span> below.</li>
            <li>Or click <span className="text-white font-semibold">Skip</span> to skip today's backup.</li>
          </ol>
        )}

        {/* ── Drive picker ── */}
        {alert === "select-drive" && (
          <div className="space-y-2">
            {driveOptions.map((drive) => (
              <button
                key={drive.root}
                onClick={() => handleDriveSelect(drive)}
                disabled={busy}
                className="w-full flex items-center justify-between px-4 py-3 bg-slate-700 hover:bg-green-800 border border-slate-600 hover:border-green-500 rounded-xl text-sm transition disabled:opacity-50"
              >
                <span className="font-semibold text-white">{drive.label}</span>
                <span className="text-slate-400">{drive.location} &nbsp;·&nbsp; {drive.free_gb} GB free</span>
              </button>
            ))}
          </div>
        )}

        {/* ── Drive-error explanation ── */}
        {alert === "drive-error" && (
          <div className="bg-slate-700/50 border border-slate-600 rounded-xl p-4 space-y-3">
            <p className="text-amber-300 text-sm font-semibold">
              The drive may be full or corrupted.
            </p>
            <ul className="text-slate-400 text-sm space-y-2">
              <li>
                <span className="text-red-300 font-semibold">Format Drive & Retry</span>
                {" — "}erases the drive and backs up immediately.
              </li>
              <li>
                <span className="text-amber-300 font-semibold">Use Another Drive</span>
                {" — "}eject this drive, insert a different one, then try again.
              </li>
            </ul>
          </div>
        )}

        {/* ── Buttons ── */}
        <div className="flex gap-3 pt-1">

          {alert === "no-drive" && (
            <>
              <button
                onClick={handleRetry}
                disabled={busy}
                className="flex-1 py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold transition"
              >
                {busy ? "Checking..." : "Try Again"}
              </button>
              <button
                onClick={handleDismiss}
                className="px-6 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
              >
                Skip
              </button>
            </>
          )}

          {alert === "select-drive" && (
            <button
              onClick={handleDismiss}
              className="flex-1 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
            >
              Skip Today's Backup
            </button>
          )}

          {alert === "drive-error" && (
            <>
              <button
                onClick={handleFormatAndRetry}
                disabled={busy || !activeDriveRoot}
                className="flex-1 py-3 bg-red-700 hover:bg-red-600 disabled:opacity-50 rounded-xl font-semibold transition"
              >
                {busy ? "Formatting..." : "Format Drive & Retry"}
              </button>
              <button
                onClick={handleUseAnotherDrive}
                disabled={busy}
                className="flex-1 py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold transition"
              >
                Use Another Drive
              </button>
            </>
          )}

          {alert === "success" && (
            <button
              onClick={handleDismiss}
              className="flex-1 py-3 bg-green-600 hover:bg-green-500 rounded-xl font-semibold transition"
            >
              Done
            </button>
          )}

          {alert === "error" && (
            <button
              onClick={handleDismiss}
              className="px-6 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
            >
              Ignore
            </button>
          )}

        </div>
      </div>
    </div>
  );
}
