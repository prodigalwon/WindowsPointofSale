import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

const EMPTY_FORM = { nickname: "", full_name: "", phone: "", email: "" };
const EMPTY_EDIT_FORM = { nickname: "", full_name: "", phone: "", email: "", astro_id: "" };

// ── icons ────────────────────────────────────────────────────────────────────
function CheckIcon() {
  return (
    <svg className="w-16 h-16 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
    </svg>
  );
}
function XIcon({ size = "w-16 h-16" }) {
  return (
    <svg className={`${size} text-red-400`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}
function Spinner() {
  return (
    <svg className="animate-spin w-6 h-6 text-amber-400" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}

export default function CustomerManager() {
  const [customers, setCustomers] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editForm, setEditForm] = useState(EMPTY_EDIT_FORM);
  const [editingId, setEditingId] = useState(null);
  const [editErrors, setEditErrors] = useState({});
  const [editMsg, setEditMsg] = useState(null);
  const [search, setSearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [loyaltyHistory, setLoyaltyHistory] = useState([]);

  // Create-path state machine
  // "idle" | "checking" | "exists" | "submitting" | "success" | "error"
  const [createStatus, setCreateStatus] = useState("idle");
  const [createErrors, setCreateErrors] = useState({});
  const [createError, setCreateError] = useState("");
  const [existingMatch, setExistingMatch] = useState(null);

  useEffect(() => { loadCustomers(); }, []);

  async function loadCustomers() {
    try {
      setCustomers(await invoke("get_all_customers"));
    } catch (_) {}
  }

  async function loadHistory(id) {
    try {
      setLoyaltyHistory(await invoke("get_loyalty_history", { customerId: id }));
    } catch (_) {}
  }

  // ── CREATE ──────────────────────────────────────────────────────────────────
  function validateCreate() {
    const e = {};
    if (!form.nickname.trim()) e.nickname = "Nickname is required.";
    return e;
  }

  async function handleCreate(e) {
    e.preventDefault();
    const errs = validateCreate();
    if (Object.keys(errs).length > 0) { setCreateErrors(errs); return; }
    setCreateErrors({});

    const nameParts = form.full_name.trim().split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || form.nickname.trim();
    const lastName  = nameParts.slice(1).join(" ") || null;

    // Step 1 — duplicate check
    setCreateStatus("checking");
    try {
      const match = await invoke("astro_search_customer_by_name", {
        firstName,
        lastName,
      });
      if (match) {
        setExistingMatch(match);
        setCreateStatus("exists");
        return;
      }
    } catch (_) {
      // Astro not configured or unavailable — proceed without check
    }

    // Step 2 — create
    setCreateStatus("submitting");
    try {
      await invoke("astro_add_customer", {
        nickname:  form.nickname.trim(),
        firstName,
        lastName:  lastName ?? "",
        email:     form.email.trim()  || null,
        phone:     form.phone.trim()  || null,
      });
      setCreateStatus("success");
      setForm(EMPTY_FORM);
      loadCustomers();
    } catch (err) {
      setCreateStatus("error");
      setCreateError(String(err));
    }
  }

  // ── EDIT ────────────────────────────────────────────────────────────────────
  async function handleEdit(e) {
    e.preventDefault();
    setEditMsg(null);
    if (!editForm.nickname.trim()) {
      setEditErrors({ nickname: "Nickname is required." });
      return;
    }
    setEditErrors({});
    try {
      await invoke("update_customer", {
        id: editingId,
        customer: {
          nickname:  editForm.nickname.trim(),
          full_name: editForm.full_name.trim() || null,
          phone:     editForm.phone.trim()     || null,
          email:     editForm.email.trim()     || null,
          astro_id:  editForm.astro_id.trim()  || null,
        },
      });
      setEditMsg("Customer updated.");
      setEditingId(null);
      setEditForm(EMPTY_EDIT_FORM);
      loadCustomers();
    } catch (err) {
      setEditMsg(`Error: ${err}`);
    }
  }

  function startEdit(c) {
    setEditingId(c.id);
    setEditForm({
      nickname:  c.nickname,
      full_name: c.full_name  ?? "",
      phone:     c.phone      ?? "",
      email:     c.email      ?? "",
      astro_id:  c.astro_id   ?? "",
    });
    setEditErrors({});
    setEditMsg(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditForm(EMPTY_EDIT_FORM);
    setEditErrors({});
    setEditMsg(null);
  }

  async function viewCustomer(c) {
    setSelectedCustomer(c);
    await loadHistory(c.id);
  }

  const filtered = customers.filter(
    (c) =>
      c.nickname.toLowerCase().includes(search.toLowerCase()) ||
      (c.full_name ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (c.phone ?? "").includes(search)
  );

  // ── FIELD HELPERS ───────────────────────────────────────────────────────────
  const createField = (label, key, type = "text", required = false) => (
    <div className="flex flex-col gap-1">
      <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">
        {label}{required && <span className="text-red-400 ml-1">*</span>}
      </label>
      <input
        type={type}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        disabled={createStatus === "checking" || createStatus === "submitting"}
        className={`bg-slate-700 border ${createErrors[key] ? "border-red-500" : "border-slate-600"} focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm disabled:opacity-50`}
      />
      {createErrors[key] && <p className="text-red-400 text-xs">{createErrors[key]}</p>}
    </div>
  );

  const editField = (label, key, type = "text") => (
    <div className="flex flex-col gap-1">
      <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">{label}</label>
      <input
        type={type}
        value={editForm[key]}
        onChange={(e) => setEditForm((f) => ({ ...f, [key]: e.target.value }))}
        className={`bg-slate-700 border ${editErrors[key] ? "border-red-500" : "border-slate-600"} focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm`}
      />
      {editErrors[key] && <p className="text-red-400 text-xs">{editErrors[key]}</p>}
    </div>
  );

  // ── CUSTOMER DETAIL VIEW ─────────────────────────────────────────────────────
  if (selectedCustomer) {
    return (
      <div className="p-8 space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-xl font-bold text-white">{selectedCustomer.nickname}</h3>
            {selectedCustomer.full_name && (
              <p className="text-slate-400">{selectedCustomer.full_name}</p>
            )}
          </div>
          <button
            onClick={() => setSelectedCustomer(null)}
            className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-lg text-sm transition"
          >
            ← Back
          </button>
        </div>

        <div className="grid grid-cols-3 gap-4">
          <div className="bg-slate-800 rounded-xl p-5 text-center">
            <p className="text-slate-400 text-sm">Local Points</p>
            <p className="text-3xl font-bold text-amber-400">{selectedCustomer.local_points.toFixed(1)}</p>
          </div>
          <div className="bg-slate-800 rounded-xl p-5 text-center">
            <p className="text-slate-400 text-sm">Phone</p>
            <p className="text-lg font-semibold">{selectedCustomer.phone ?? "—"}</p>
          </div>
          <div className="bg-slate-800 rounded-xl p-5 text-center">
            <p className="text-slate-400 text-sm">Astro ID</p>
            <p className="text-lg font-semibold font-mono">{selectedCustomer.astro_id ?? "—"}</p>
          </div>
        </div>

        <div className="bg-slate-800 rounded-2xl p-6">
          <h4 className="font-semibold text-slate-300 mb-4">Loyalty History</h4>
          {loyaltyHistory.length === 0 ? (
            <p className="text-slate-500 text-sm">No loyalty events yet.</p>
          ) : (
            <div className="space-y-2">
              {loyaltyHistory.map((ev) => (
                <div key={ev.id} className="flex justify-between items-center bg-slate-700 rounded-xl px-4 py-3 text-sm">
                  <div>
                    <span className={`font-semibold mr-2 ${ev.event_type === "earn" ? "text-green-400" : ev.event_type === "redeem" ? "text-amber-400" : "text-blue-400"}`}>
                      {ev.event_type.toUpperCase()}
                    </span>
                    {ev.note && <span className="text-slate-400">{ev.note}</span>}
                  </div>
                  <div className="text-right">
                    <p className={ev.event_type === "earn" ? "text-green-400" : "text-amber-400"}>
                      {ev.event_type === "earn" ? "+" : "-"}{ev.points.toFixed(1)} pts
                    </p>
                    <p className="text-slate-500 text-xs">{ev.created_at.slice(0, 16)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── MAIN VIEW ────────────────────────────────────────────────────────────────
  return (
    <div className="p-8 space-y-8">

      {/* ── EDIT FORM ── */}
      {editingId && (
        <div className="bg-slate-800 rounded-2xl p-6">
          <h3 className="text-lg font-bold text-amber-400 mb-5">Edit Customer</h3>
          <form onSubmit={handleEdit} className="grid grid-cols-2 gap-4">
            {editField("Nickname *", "nickname")}
            {editField("Full Name", "full_name")}
            {editField("Phone", "phone", "tel")}
            {editField("Email", "email", "email")}
            {editField("Astro Loyalty ID", "astro_id")}

            {editMsg && (
              <div className={`col-span-2 text-sm text-center ${editMsg.startsWith("Error") ? "text-red-400" : "text-green-400"}`}>
                {editMsg}
              </div>
            )}

            <div className="col-span-2 flex gap-3">
              <button type="submit" className="flex-1 py-3 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold transition">
                Update Customer
              </button>
              <button type="button" onClick={cancelEdit} className="px-6 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition">
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ── CREATE FORM ── */}
      {!editingId && (
        <div className="bg-slate-800 rounded-2xl p-6">
          <h3 className="text-lg font-bold text-amber-400 mb-5">Add New Customer</h3>

          {/* SUCCESS */}
          {createStatus === "success" && (
            <div className="flex flex-col items-center gap-4 py-8">
              <CheckIcon />
              <p className="text-green-400 text-xl font-semibold">Customer added successfully.</p>
              <button
                onClick={() => setCreateStatus("idle")}
                className="mt-2 px-8 py-3 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold transition"
              >
                Add Another
              </button>
            </div>
          )}

          {/* EXISTS */}
          {createStatus === "exists" && (
            <div className="flex flex-col items-center gap-4 py-8">
              <div className="w-16 h-16 rounded-full bg-amber-500/20 border-2 border-amber-500 flex items-center justify-center">
                <svg className="w-8 h-8 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M12 4a8 8 0 100 16 8 8 0 000-16z" />
                </svg>
              </div>
              <p className="text-amber-300 text-xl font-semibold">Customer already exists.</p>
              {existingMatch && (
                <p className="text-slate-400 text-sm">
                  {[existingMatch.first_name, existingMatch.last_name].filter(Boolean).join(" ")}
                  {existingMatch.astro_customer_id ? ` · Astro ID ${existingMatch.astro_customer_id}` : ""}
                </p>
              )}
              <button
                onClick={() => { setCreateStatus("idle"); setExistingMatch(null); }}
                className="mt-2 px-10 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
              >
                OK
              </button>
            </div>
          )}

          {/* ERROR */}
          {createStatus === "error" && (
            <div className="flex flex-col items-center gap-4 py-8">
              <XIcon />
              <p className="text-red-400 text-xl font-semibold">Failed to add customer.</p>
              <p className="text-slate-400 text-sm text-center max-w-sm">{createError}</p>
              <button
                onClick={() => setCreateStatus("idle")}
                className="mt-2 px-8 py-3 bg-red-700 hover:bg-red-600 rounded-xl font-semibold transition"
              >
                Try Again
              </button>
            </div>
          )}

          {/* FORM (idle / checking / submitting) */}
          {(createStatus === "idle" || createStatus === "checking" || createStatus === "submitting") && (
            <form onSubmit={handleCreate} className="grid grid-cols-2 gap-4">
              {createField("Nickname", "nickname", "text", true)}
              {createField("Full Name", "full_name")}
              {createField("Phone", "phone", "tel")}
              {createField("Email", "email", "email")}

              <div className="col-span-2">
                <button
                  type="submit"
                  disabled={createStatus === "checking" || createStatus === "submitting"}
                  className="w-full py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl font-semibold transition flex items-center justify-center gap-2"
                >
                  {createStatus === "checking" && <><Spinner /> Checking…</>}
                  {createStatus === "submitting" && <><Spinner /> Creating…</>}
                  {createStatus === "idle" && "Create Customer"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* ── CUSTOMER LIST ── */}
      <div className="bg-slate-800 rounded-2xl p-6">
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-lg font-bold text-slate-200">Customers ({customers.length})</h3>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter..."
            className="bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm w-48"
          />
        </div>

        <div className="space-y-2">
          {filtered.map((c) => (
            <div key={c.id} className="flex items-center justify-between bg-slate-700 rounded-xl px-5 py-3">
              <div className="flex-1 cursor-pointer" onClick={() => viewCustomer(c)}>
                <p className="font-semibold hover:text-amber-300 transition">{c.nickname}</p>
                {c.full_name && <p className="text-slate-400 text-xs">{c.full_name}</p>}
              </div>
              <span className="text-amber-400 font-semibold mr-6">{c.local_points.toFixed(0)} pts</span>
              <div className="flex gap-2">
                <button onClick={() => viewCustomer(c)} className="px-3 py-1 bg-slate-600 hover:bg-slate-500 rounded-lg text-sm transition">View</button>
                <button onClick={() => startEdit(c)} className="px-3 py-1 bg-slate-600 hover:bg-amber-600 rounded-lg text-sm transition">Edit</button>
              </div>
            </div>
          ))}
          {filtered.length === 0 && (
            <p className="text-slate-500 text-center py-6">No customers found.</p>
          )}
        </div>
      </div>
    </div>
  );
}
