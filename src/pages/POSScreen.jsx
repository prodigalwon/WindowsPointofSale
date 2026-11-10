import { useNavigate } from "react-router-dom";

export default function POSScreen() {
  const navigate = useNavigate();

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">
      {/* Header */}
      <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
        <h1 className="text-2xl font-bold tracking-wide text-amber-400">Pro Shop POS</h1>
        <button
          onClick={() => navigate("/admin")}
          className="text-sm text-slate-400 hover:text-white border border-slate-600 hover:border-slate-400 px-3 py-1 rounded transition"
        >
          Admin
        </button>
      </div>

      {/* Main content */}
      <div className="flex flex-col items-center justify-center flex-1 gap-10 overflow-y-auto py-10">
        {/* Ready to scan indicator */}
        <div className="flex flex-col items-center gap-4">
          <div className="w-24 h-24 rounded-full bg-green-500/20 border-4 border-green-500 flex items-center justify-center animate-pulse">
            <svg className="w-10 h-10 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M12 4v1m0 14v1M4.22 4.22l.7.7m12.02 12.02.7.7M1 12h1m18 0h1M4.22 19.78l.7-.7M19.08 4.92l-.7.7" />
              <circle cx="12" cy="12" r="4" strokeWidth={2} />
            </svg>
          </div>
          <p className="text-4xl font-light tracking-widest text-slate-300 uppercase">
            Ready to Scan
          </p>
          <p className="text-slate-500 text-sm">Scan a barcode or choose an option below</p>
        </div>

        {/* Action buttons */}
        <div className="flex gap-6">
          <button
            onClick={() => navigate("/price-lookup")}
            className="flex flex-col items-center gap-3 px-10 py-8 bg-slate-700 hover:bg-slate-600 border border-slate-600 hover:border-amber-500 rounded-2xl transition group"
          >
            <svg className="w-10 h-10 text-amber-400 group-hover:scale-110 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
            </svg>
            <span className="text-lg font-semibold text-slate-200">Price Lookup</span>
          </button>

          <button
            onClick={() => navigate("/ingredient-search")}
            className="flex flex-col items-center gap-3 px-10 py-8 bg-slate-700 hover:bg-slate-600 border border-slate-600 hover:border-teal-400 rounded-2xl transition group"
          >
            <svg className="w-10 h-10 text-teal-400 group-hover:scale-110 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
            </svg>
            <span className="text-lg font-semibold text-slate-200">Ingredient Search</span>
          </button>

          <button
            onClick={() => navigate("/sale")}
            className="flex flex-col items-center gap-3 px-10 py-8 bg-green-700 hover:bg-green-600 border border-green-600 hover:border-green-400 rounded-2xl transition group"
          >
            <svg className="w-10 h-10 text-green-200 group-hover:scale-110 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2 9m12-9l2 9M9 21h6" />
            </svg>
            <span className="text-lg font-semibold text-white">Begin Sale</span>
          </button>
        </div>
      </div>

      {/* Footer */}
      <div className="px-8 py-3 bg-slate-800 border-t border-slate-700 text-center text-slate-500 text-xs">
        Pro Shop POS • Golf Apparel Point of Sale
      </div>
    </div>
  );
}
