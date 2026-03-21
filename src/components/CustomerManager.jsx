import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

const EMPTY_FORM = {
  nickname: "",
  full_name: "",
  phone: "",
  email: "",
  astro_id: "",
};

export default function CustomerManager() {
  const [customers, setCustomers] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [errors, setErrors] = useState({});
  const [msg, setMsg] = useState(null);
  const [search, setSearch] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [loyaltyHistory, setLoyaltyHistory] = useState([]);

  useEffect(() => {
    loadCustomers();
  }, []);

  async function loadCustomers() {
    try {
      const all = await invoke("get_all_customers");
      setCustomers(all);
    } catch (_) {}
  }

  async function loadHistory(id) {
    try {
      const h = await invoke("get_loyalty_history", { customerId: id });
      setLoyaltyHistory(h);
    } catch (_) {}
  }

  function validate() {
    const e = {};
    if (!form.nickname.trim()) e.nickname = "Nickname is required.";
    return e;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setMsg(null);
    const e2 = validate();
    if (Object.keys(e2).length > 0) { setErrors(e2); return; }
    setErrors({});

    const payload = {
      nickname: form.nickname.trim(),
      full_name: form.full_name.trim() || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      astro_id: form.astro_id.trim() || null,
    };

    try {
      if (editingId) {
        await invoke("update_customer", { id: editingId, customer: payload });
        setMsg("Customer updated.");
      } else {
        await invoke("create_customer", { customer: payload });
        setMsg("Customer created.");
      }
      setForm(EMPTY_FORM);
      setEditingId(null);
      loadCustomers();
    } catch (err) {
      setMsg(`Error: ${err}`);
    }
  }

  function startEdit(c) {
    setEditingId(c.id);
    setForm({
      nickname: c.nickname,
      full_name: c.full_name ?? "",
      phone: c.phone ?? "",
      email: c.email ?? "",
      astro_id: c.astro_id ?? "",
    });
    setErrors({});
    setMsg(null);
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

  const field = (label, key, type = "text", required = false) => (
    <div className="flex flex-col gap-1">
      <label className="text-xs text-slate-400 font-semibold uppercase tracking-wider">
        {label}{required && <span className="text-red-400 ml-1">*</span>}
      </label>
      <input
        type={type}
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={`bg-slate-700 border ${errors[key] ? "border-red-500" : "border-slate-600"} focus:border-amber-500 rounded-lg px-3 py-2 text-white outline-none text-sm`}
      />
      {errors[key] && <p className="text-red-400 text-xs">{errors[key]}</p>}
    </div>
  );

  // ── CUSTOMER DETAIL VIEW ──────────────────────────────────────────────────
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
                    <span
                      className={`font-semibold mr-2 ${
                        ev.event_type === "earn"
                          ? "text-green-400"
                          : ev.event_type === "redeem"
                          ? "text-amber-400"
                          : "text-blue-400"
                      }`}
                    >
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

  return (
    <div className="p-8 space-y-8">
      {/* Form */}
      <div className="bg-slate-800 rounded-2xl p-6">
        <h3 className="text-lg font-bold text-amber-400 mb-5">
          {editingId ? "Edit Customer" : "Add New Customer"}
        </h3>
        <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-4">
          {field("Nickname", "nickname", "text", true)}
          {field("Full Name", "full_name")}
          {field("Phone", "phone", "tel")}
          {field("Email", "email", "email")}
          {field("Astro Loyalty ID", "astro_id")}

          {msg && (
            <div className={`col-span-2 text-sm text-center ${msg.startsWith("Error") ? "text-red-400" : "text-green-400"}`}>
              {msg}
            </div>
          )}

          <div className="col-span-2 flex gap-3">
            <button
              type="submit"
              className="flex-1 py-3 bg-amber-600 hover:bg-amber-500 rounded-xl font-semibold transition"
            >
              {editingId ? "Update Customer" : "Create Customer"}
            </button>
            {editingId && (
              <button
                type="button"
                onClick={() => { setEditingId(null); setForm(EMPTY_FORM); setErrors({}); }}
                className="px-6 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Customer list */}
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
            <div
              key={c.id}
              className="flex items-center justify-between bg-slate-700 rounded-xl px-5 py-3"
            >
              <div className="flex-1 cursor-pointer" onClick={() => viewCustomer(c)}>
                <p className="font-semibold hover:text-amber-300 transition">{c.nickname}</p>
                {c.full_name && <p className="text-slate-400 text-xs">{c.full_name}</p>}
              </div>
              <span className="text-amber-400 font-semibold mr-6">
                {c.local_points.toFixed(0)} pts
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => viewCustomer(c)}
                  className="px-3 py-1 bg-slate-600 hover:bg-slate-500 rounded-lg text-sm transition"
                >
                  View
                </button>
                <button
                  onClick={() => startEdit(c)}
                  className="px-3 py-1 bg-slate-600 hover:bg-amber-600 rounded-lg text-sm transition"
                >
                  Edit
                </button>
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
