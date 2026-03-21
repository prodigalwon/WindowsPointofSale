import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";

function highlightTerms(text, terms) {
  if (!terms.length) return text;
  const escaped = terms
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!escaped.length) return text;
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(regex);
  return parts.map((part, i) =>
    regex.test(part) ? (
      <mark key={i} className="bg-amber-400/30 text-amber-200 rounded px-0.5">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

function parseTerms(str) {
  return str
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export default function IngredientSearch() {
  const navigate = useNavigate();
  const [includeInput, setIncludeInput] = useState("");
  const [excludeInput, setExcludeInput] = useState("");
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  async function handleSearch() {
    const include = parseTerms(includeInput);
    const exclude = parseTerms(excludeInput);
    if (!include.length && !exclude.length) return;

    setLoading(true);
    setError(null);
    setResults(null);
    try {
      const data = await invoke("search_by_ingredients", { include, exclude });
      setResults(data);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  function handleKeyDown(e) {
    if (e.key === "Enter") handleSearch();
  }

  const includeTerms = parseTerms(includeInput);

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">
      {/* Header */}
      <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate("/")}
            className="text-slate-400 hover:text-white transition"
            aria-label="Back"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h1 className="text-xl font-bold tracking-wide text-amber-400">Ingredient Search</h1>
        </div>
      </div>

      {/* Search area */}
      <div className="px-8 pt-8 pb-4 space-y-4">
        <p className="text-slate-400 text-sm">
          Enter ingredients separated by commas. Results show only products that have ingredient data entered.
        </p>

        <div className="flex gap-4">
          {/* Include */}
          <div className="flex-1 flex flex-col gap-1">
            <label className="text-xs font-semibold uppercase tracking-wider text-green-400">
              Must Include
            </label>
            <input
              type="text"
              value={includeInput}
              onChange={(e) => setIncludeInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="e.g. chicken, beef"
              className="bg-slate-700 border border-green-700 focus:border-green-400 rounded-xl px-4 py-3 text-white outline-none text-sm placeholder-slate-500"
            />
            {includeTerms.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {includeTerms.map((t) => (
                  <span key={t} className="px-2 py-0.5 bg-green-500/20 border border-green-600 text-green-300 rounded-full text-xs">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Exclude */}
          <div className="flex-1 flex flex-col gap-1">
            <label className="text-xs font-semibold uppercase tracking-wider text-red-400">
              Must Exclude
            </label>
            <input
              type="text"
              value={excludeInput}
              onChange={(e) => setExcludeInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="e.g. corn, wheat, soy"
              className="bg-slate-700 border border-red-800 focus:border-red-400 rounded-xl px-4 py-3 text-white outline-none text-sm placeholder-slate-500"
            />
            {parseTerms(excludeInput).length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {parseTerms(excludeInput).map((t) => (
                  <span key={t} className="px-2 py-0.5 bg-red-500/20 border border-red-700 text-red-300 rounded-full text-xs">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <button
          onClick={handleSearch}
          disabled={loading || (!includeInput.trim() && !excludeInput.trim())}
          className="px-8 py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl font-semibold transition"
        >
          {loading ? "Searching…" : "Search"}
        </button>
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto px-8 pb-8 space-y-3">
        {error && (
          <div className="text-red-400 text-sm bg-red-500/10 border border-red-500/40 rounded-xl px-5 py-3">
            {error}
          </div>
        )}

        {results !== null && (
          <p className="text-slate-400 text-sm">
            {results.length === 0
              ? "No products matched."
              : `${results.length} product${results.length !== 1 ? "s" : ""} matched`}
          </p>
        )}

        {results?.map((p) => (
          <div key={p.id} className="bg-slate-800 border border-slate-700 rounded-2xl px-6 py-4 space-y-2">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-semibold text-white">{p.name}</p>
                <p className="text-slate-400 text-xs mt-0.5">
                  {[p.brand, p.flavor, p.weight, p.format?.replace(/_/g, " ")]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <p className="text-green-400 font-bold text-lg shrink-0">
                ${p.sale_price.toFixed(2)}
              </p>
            </div>

            <div className="bg-slate-900/60 rounded-lg px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Ingredients
              </p>
              <p className="text-slate-300 text-sm leading-relaxed">
                {highlightTerms(p.ingredients, includeTerms)}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
