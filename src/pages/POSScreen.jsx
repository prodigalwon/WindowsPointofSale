import { useNavigate } from "react-router-dom";

export default function POSScreen() {
  const navigate = useNavigate();

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">
      {/* Header */}
      <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
        <h1 className="text-2xl font-bold tracking-wide text-amber-400">Oahu Golf POS</h1>
        <button
          onClick={() => navigate("/admin")}
          className="text-sm text-slate-400 hover:text-white border border-slate-600 hover:border-slate-400 px-3 py-1 rounded transition"
        >
          Admin
        </button>
      </div>

      {/* Main content */}
      <div className="flex flex-col items-center justify-center flex-1 gap-10 overflow-y-auto py-10">
        {/* Store logo — drop the file at public/logo.png; hidden if missing */}
        <img
          src="/logo.png"
          alt="Oahu Golf"
          className="max-h-40 w-auto bg-white rounded-2xl px-6 py-3"
          onError={(e) => { e.currentTarget.style.display = "none"; }}
        />

        {/* Ready to scan indicator — soft radar ping behind a steady badge */}
        <div className="flex flex-col items-center gap-4">
          <div className="relative w-24 h-24">
            <span className="absolute inset-0 rounded-full bg-green-500/40 animate-ping [animation-duration:2s]" />
            <div className="relative w-24 h-24 rounded-full bg-green-500/15 border-2 border-green-500 flex items-center justify-center">
              <svg className="w-10 h-10 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8}
                  d="M4 7V5a1 1 0 011-1h2M4 17v2a1 1 0 001 1h2m10-16h2a1 1 0 011 1v2m0 10v2a1 1 0 01-1 1h-2
                     M7 8v8M10 8v8M13 8v8M16 8v8" />
              </svg>
            </div>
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
        Oahu Golf Apparel • Point of Sale
      </div>
    </div>
  );
}
