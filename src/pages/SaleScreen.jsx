import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import UpcConflictModal from "../components/UpcConflictModal";
import NoUpcModal from "../components/NoUpcModal";

const REWARD_THRESHOLD = 100;

export default function SaleScreen() {
  const navigate = useNavigate();

  // Customer state
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerConfirmed, setCustomerConfirmed] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);

  // Cart state
  const [cart, setCart] = useState([]);
  const [barcodeBuffer, setBarcodeBuffer] = useState("");
  const [lastScanned, setLastScanned] = useState(null);
  const [scanError, setScanError] = useState(null);

  // Duplicate UPC conflict
  const [conflictProducts, setConflictProducts] = useState(null);

  // No-UPC item picker
  const [showNoUpcModal, setShowNoUpcModal] = useState(false);

  // Checkout state
  const [showConfirmation, setShowConfirmation] = useState(false);
  const [rewardReady, setRewardReady] = useState(false);
  const [rewardRedeemed, setRewardRedeemed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saleComplete, setSaleComplete] = useState(false);
  const [completedTransaction, setCompletedTransaction] = useState(null);

  // Sales tax — percentage configured in the Admin panel
  const [taxRate, setTaxRate] = useState(0);

  // Promo code
  const [promoInput, setPromoInput] = useState("");
  const [promo, setPromo] = useState(null); // validated { code, discount_type, value, description }
  const [promoError, setPromoError] = useState(null);
  const [promoChecking, setPromoChecking] = useState(false);

  const barcodeRef = useRef("");
  const barcodeTimer = useRef(null);
  const customerInputRef = useRef(null);

  useEffect(() => {
    invoke("get_sales_tax_rate").then(setTaxRate).catch(() => {});
  }, []);

  // Check if customer has enough points for a reward
  useEffect(() => {
    if (selectedCustomer && selectedCustomer.local_points >= REWARD_THRESHOLD) {
      setRewardReady(true);
    } else {
      setRewardReady(false);
    }
  }, [selectedCustomer]);

  // USB barcode scanner: captures rapid keystrokes ending in Enter
  const handleKeyDown = useCallback(
    (e) => {
      if (!customerConfirmed || showConfirmation || saleComplete) return;
      // Don't swallow typing in form fields (e.g. the promo code input)
      if (e.target.tagName === "INPUT") return;

      if (e.key === "Enter") {
        clearTimeout(barcodeTimer.current);
        const scanned = barcodeRef.current.trim();
        barcodeRef.current = "";
        setBarcodeBuffer("");
        if (scanned.length > 0) {
          handleBarcodeScan(scanned);
        }
      } else if (e.key.length === 1) {
        barcodeRef.current += e.key;
        setBarcodeBuffer(barcodeRef.current);
        clearTimeout(barcodeTimer.current);
        barcodeTimer.current = setTimeout(() => {
          barcodeRef.current = "";
          setBarcodeBuffer("");
        }, 100);
      }
    },
    [customerConfirmed, showConfirmation, saleComplete]
  );

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  async function handleBarcodeScan(upc) {
    setScanError(null);
    try {
      const products = await invoke("get_products_by_upc", { upc });
      if (products.length === 0) {
        setScanError(`No product found for barcode: ${upc}`);
        return;
      }
      if (products.length === 1) {
        addToCart(products[0]);
        setLastScanned(products[0]);
      } else {
        setConflictProducts(products);
      }
    } catch (err) {
      setScanError(String(err));
    }
  }

  function addToCart(product) {
    setCart((prev) => {
      const existing = prev.find((i) => i.product_id === product.id);
      if (existing) {
        return prev.map((i) =>
          i.product_id === product.id
            ? { ...i, quantity: i.quantity + 1 }
            : i
        );
      }
      return [
        ...prev,
        {
          product_id: product.id,
          name: product.name,
          upc: product.upc,
          sale_price: product.sale_price,
          quantity: 1,
        },
      ];
    });
  }

  function adjustQuantity(product_id, delta) {
    setCart((prev) =>
      prev
        .map((i) =>
          i.product_id === product_id
            ? { ...i, quantity: i.quantity + delta }
            : i
        )
        .filter((i) => i.quantity > 0)
    );
  }

  function removeItem(product_id) {
    setCart((prev) => prev.filter((i) => i.product_id !== product_id));
  }

  const subtotal = cart.reduce((s, i) => s + i.sale_price * i.quantity, 0);
  // Discount preview mirrors the server math (which is authoritative)
  const discount = promo
    ? Math.min(
        Math.round(
          (promo.discount_type === "percent" ? subtotal * promo.value / 100 : promo.value) * 100
        ) / 100,
        subtotal
      )
    : 0;
  // Tax is charged on the discounted amount — rate is a percentage (e.g. 4.712)
  const tax = Math.round((subtotal - discount) * (taxRate / 100) * 100) / 100;
  const total = subtotal - discount + tax;

  async function applyPromo() {
    const code = promoInput.trim();
    if (!code) return;
    setPromoError(null);
    setPromoChecking(true);
    try {
      const v = await invoke("validate_promo_code", { code, subtotal });
      setPromo(v);
      setPromoInput("");
    } catch (err) {
      setPromoError(String(err));
    } finally {
      setPromoChecking(false);
    }
  }

  function clearPromo() {
    setPromo(null);
    setPromoError(null);
  }

  function handleCheckout() {
    setShowConfirmation(true);
  }

  // Customer search
  useEffect(() => {
    if (customerQuery.length < 1) {
      setCustomerResults([]);
      setShowDropdown(false);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const results = await invoke("search_customers", { query: customerQuery });
        setCustomerResults(results);
        setShowDropdown(true);
      } catch (_) {}
    }, 150);
    return () => clearTimeout(t);
  }, [customerQuery]);

  function selectCustomer(c) {
    setSelectedCustomer(c);
    setCustomerQuery(c.nickname);
    setShowDropdown(false);
  }

  function confirmCustomer() {
    setCustomerConfirmed(true);
  }

  function skipCustomer() {
    setSelectedCustomer(null);
    setCustomerConfirmed(true);
  }

  async function handleSubmitSale() {
    setSubmitting(true);
    try {
      const txn = await invoke("submit_transaction", {
        transaction: {
          customer_id: selectedCustomer ? selectedCustomer.id : null,
          items: cart,
          tax,
          reward_redeemed: rewardRedeemed,
          promo_code: promo ? promo.code : null,
        },
      });

      setCompletedTransaction(txn);
      setSaleComplete(true);
    } catch (err) {
      setScanError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  // ── SALE COMPLETE SCREEN ──────────────────────────────────────────────────
  if (saleComplete && completedTransaction) {
    return (
      <div className="flex flex-col min-h-screen bg-slate-900 text-white items-center justify-center gap-6 overflow-y-auto py-10">
        <div className="w-20 h-20 rounded-full bg-green-500/20 border-4 border-green-500 flex items-center justify-center">
          <svg className="w-10 h-10 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h2 className="text-3xl font-bold text-green-400">Sale Complete</h2>
        <div className="bg-slate-800 rounded-2xl p-8 w-96 text-center space-y-2">
          <p className="text-slate-400 text-sm">Transaction #{completedTransaction.id}</p>
          <p className="text-4xl font-bold text-white">${completedTransaction.total.toFixed(2)}</p>
          {selectedCustomer && (
            <p className="text-amber-400 text-sm mt-2">
              +{completedTransaction.points_earned.toFixed(1)} points earned
            </p>
          )}
        </div>
        <button
          onClick={() => navigate("/")}
          className="mt-4 px-10 py-4 bg-green-600 hover:bg-green-500 rounded-xl text-lg font-semibold transition"
        >
          New Sale
        </button>
      </div>
    );
  }

  // ── CONFIRMATION SCREEN ───────────────────────────────────────────────────
  if (showConfirmation) {
    return (
      <div className="flex flex-col h-screen bg-slate-900 text-white">
        <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
          <h2 className="text-xl font-bold text-amber-400">Confirm Sale</h2>
          {selectedCustomer && (
            <span className="text-sm text-slate-300">
              Customer: <span className="text-amber-300 font-semibold">{selectedCustomer.nickname}</span>
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-8 py-6 space-y-3">
          {cart.map((item) => (
            <div key={item.product_id} className="flex justify-between items-center bg-slate-800 rounded-xl px-5 py-4">
              <div>
                <p className="font-semibold">{item.name}</p>
                <p className="text-slate-400 text-sm">
                  {item.quantity} × ${item.sale_price.toFixed(2)}
                </p>
              </div>
              <p className="text-lg font-bold text-white">
                ${(item.sale_price * item.quantity).toFixed(2)}
              </p>
            </div>
          ))}
        </div>

        {/* Reward notification */}
        {rewardReady && (
          <div className="mx-8 mb-4 bg-amber-500/20 border border-amber-500 rounded-xl px-6 py-4">
            <p className="text-amber-300 font-semibold text-center">
              🎉 This customer has reached a free reward threshold!
            </p>
            <p className="text-slate-300 text-sm text-center mt-1">
              Would they like to redeem their free reward today?
            </p>
            <div className="flex gap-3 mt-3 justify-center">
              <button
                onClick={() => setRewardRedeemed(true)}
                className={`px-5 py-2 rounded-lg font-semibold transition ${
                  rewardRedeemed
                    ? "bg-amber-500 text-white"
                    : "bg-slate-700 hover:bg-amber-600 text-slate-200"
                }`}
              >
                Yes, Redeem
              </button>
              <button
                onClick={() => setRewardRedeemed(false)}
                className={`px-5 py-2 rounded-lg font-semibold transition ${
                  !rewardRedeemed
                    ? "bg-slate-600 text-white"
                    : "bg-slate-700 hover:bg-slate-600 text-slate-400"
                }`}
              >
                No Thanks
              </button>
            </div>
          </div>
        )}

        {/* Totals */}
        <div className="px-8 py-4 bg-slate-800 border-t border-slate-700 space-y-1">
          <div className="flex justify-between text-slate-400">
            <span>Subtotal</span>
            <span>${subtotal.toFixed(2)}</span>
          </div>
          {discount > 0 && (
            <div className="flex justify-between text-teal-300">
              <span>Discount ({promo.code})</span>
              <span>−${discount.toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between text-slate-400">
            <span>Tax{taxRate > 0 ? ` (${taxRate}%)` : ""}</span>
            <span>${tax.toFixed(2)}</span>
          </div>
          <div className="flex justify-between text-2xl font-bold text-white pt-2 border-t border-slate-600">
            <span>Total</span>
            <span>${total.toFixed(2)}</span>
          </div>
        </div>

        <div className="px-8 py-5 bg-slate-900 flex gap-4">
          <button
            onClick={() => setShowConfirmation(false)}
            className="flex-1 py-4 bg-slate-700 hover:bg-slate-600 rounded-xl text-lg font-semibold transition"
          >
            Go Back
          </button>
          <button
            onClick={handleSubmitSale}
            disabled={submitting}
            className="flex-1 py-4 bg-green-600 hover:bg-green-500 disabled:opacity-50 rounded-xl text-lg font-bold transition"
          >
            {submitting ? "Processing..." : "Confirm & Complete"}
          </button>
        </div>
      </div>
    );
  }

  // ── CUSTOMER SELECTION ────────────────────────────────────────────────────
  if (!customerConfirmed) {
    return (
      <div className="flex flex-col h-screen bg-slate-900 text-white">
        <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
          <h2 className="text-xl font-bold text-amber-400">New Sale — Find Customer</h2>
          <button
            onClick={() => navigate("/")}
            className="text-slate-400 hover:text-white text-sm border border-slate-600 px-3 py-1 rounded transition"
          >
            Cancel
          </button>
        </div>

        <div className="flex flex-col items-center justify-center flex-1 gap-6 overflow-y-auto py-8">
          <p className="text-slate-400">Search for a loyalty customer, or skip to proceed as guest.</p>

          <div className="relative w-96">
            <input
              ref={customerInputRef}
              autoFocus
              type="text"
              value={customerQuery}
              onChange={(e) => setCustomerQuery(e.target.value)}
              placeholder="Type customer nickname..."
              className="w-full bg-slate-700 border border-slate-600 focus:border-amber-500 rounded-xl px-4 py-3 text-white outline-none text-lg"
            />
            {showDropdown && customerResults.length > 0 && (
              <ul className="absolute top-full left-0 right-0 mt-1 bg-slate-700 border border-slate-600 rounded-xl overflow-hidden shadow-xl z-10">
                {customerResults.map((c) => (
                  <li
                    key={c.id}
                    onClick={() => selectCustomer(c)}
                    className="px-4 py-3 hover:bg-slate-600 cursor-pointer flex justify-between items-center"
                  >
                    <div>
                      <p className="font-semibold">{c.nickname}</p>
                      {c.full_name && (
                        <p className="text-sm text-slate-400">{c.full_name}</p>
                      )}
                    </div>
                    <span className="text-amber-400 text-sm font-semibold">
                      {c.local_points.toFixed(0)} pts
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex gap-4">
            <button
              onClick={confirmCustomer}
              disabled={!selectedCustomer}
              className="px-8 py-3 bg-amber-600 hover:bg-amber-500 disabled:opacity-30 disabled:cursor-not-allowed rounded-xl font-semibold transition"
            >
              OK
            </button>
            <button
              onClick={skipCustomer}
              className="px-8 py-3 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold transition"
            >
              Skip (Guest)
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── SCANNING / CART ───────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white">
      {conflictProducts && (
        <UpcConflictModal
          products={conflictProducts}
          onSelect={(p) => {
            setConflictProducts(null);
            addToCart(p);
            setLastScanned(p);
          }}
          onCancel={() => setConflictProducts(null)}
        />
      )}
      {showNoUpcModal && (
        <NoUpcModal
          onSelect={(p) => {
            setShowNoUpcModal(false);
            addToCart(p);
            setLastScanned(p);
          }}
          onCancel={() => setShowNoUpcModal(false)}
        />
      )}
      {/* Header */}
      <div className="flex items-center justify-between px-8 py-4 bg-slate-800 border-b border-slate-700">
        <div className="flex items-center gap-4">
          <h2 className="text-xl font-bold text-amber-400">Sale in Progress</h2>
          {selectedCustomer && (
            <span className="bg-amber-500/20 text-amber-300 text-sm px-3 py-1 rounded-full">
              {selectedCustomer.nickname} — {selectedCustomer.local_points.toFixed(0)} pts
            </span>
          )}
        </div>
        <button
          onClick={() => navigate("/")}
          className="text-slate-400 hover:text-white text-sm border border-slate-600 px-3 py-1 rounded transition"
        >
          Cancel
        </button>
      </div>

      {/* Last scanned */}
      <div className="px-8 py-3 bg-slate-800/50 border-b border-slate-700 min-h-[52px]">
        {lastScanned ? (
          <p className="text-green-400 text-sm">
            ✓ Scanned: <span className="font-semibold text-white">{lastScanned.name}</span>
            <span className="text-slate-400 ml-2">${lastScanned.sale_price.toFixed(2)}</span>
          </p>
        ) : (
          <p className="text-slate-500 text-sm">Waiting for scan...</p>
        )}
        {scanError && (
          <p className="text-red-400 text-sm mt-1">{scanError}</p>
        )}
      </div>

      {/* Cart */}
      <div className="flex-1 overflow-y-auto px-8 py-4 space-y-2">
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-slate-600 gap-3">
            <svg className="w-16 h-16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2 9m12-9l2 9M9 21h6" />
            </svg>
            <p className="text-lg">No items scanned yet</p>
          </div>
        ) : (
          cart.map((item) => (
            <div
              key={item.product_id}
              className="flex items-center justify-between bg-slate-800 rounded-xl px-5 py-3 gap-4"
            >
              <div className="flex-1">
                <p className="font-semibold">{item.name}</p>
                <p className="text-slate-400 text-sm">${item.sale_price.toFixed(2)} each</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => adjustQuantity(item.product_id, -1)}
                  className="w-8 h-8 bg-slate-700 hover:bg-slate-600 rounded-lg font-bold text-lg flex items-center justify-center transition"
                >
                  −
                </button>
                <span className="w-8 text-center font-bold text-lg">{item.quantity}</span>
                <button
                  onClick={() => adjustQuantity(item.product_id, 1)}
                  className="w-8 h-8 bg-slate-700 hover:bg-slate-600 rounded-lg font-bold text-lg flex items-center justify-center transition"
                >
                  +
                </button>
              </div>
              <p className="w-20 text-right font-bold text-white">
                ${(item.sale_price * item.quantity).toFixed(2)}
              </p>
              <button
                onClick={() => removeItem(item.product_id)}
                className="text-slate-500 hover:text-red-400 transition ml-2"
              >
                ✕
              </button>
            </div>
          ))
        )}
      </div>

      {/* Reward banner */}
      {rewardReady && (
        <div className="mx-8 mb-2 bg-amber-500/20 border border-amber-500 rounded-xl px-5 py-3 text-center">
          <p className="text-amber-300 font-semibold">
            🎉 {selectedCustomer.nickname} has a free reward available!
          </p>
        </div>
      )}

      {/* Promo code */}
      <div className="px-8 py-3 bg-slate-800/60 border-t border-slate-700">
        {promo ? (
          <div className="flex items-center gap-3 text-sm">
            <span className="bg-teal-500/20 text-teal-300 px-3 py-1.5 rounded-full font-semibold">
              {promo.code} — {promo.discount_type === "percent" ? `${promo.value}% off` : `$${promo.value.toFixed(2)} off`}
            </span>
            {promo.description && <span className="text-slate-500 text-xs">{promo.description}</span>}
            <button onClick={clearPromo} className="text-slate-500 hover:text-red-400 transition ml-auto text-sm">
              Remove
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <input
              type="text"
              value={promoInput}
              onChange={(e) => { setPromoInput(e.target.value.toUpperCase()); setPromoError(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyPromo(); } }}
              placeholder="Promo code…"
              className="w-56 bg-slate-700 border border-slate-600 focus:border-teal-500 rounded-lg px-3 py-2 text-white text-sm outline-none font-mono uppercase"
            />
            <button
              onClick={applyPromo}
              disabled={promoChecking || !promoInput.trim() || cart.length === 0}
              className="px-4 py-2 bg-slate-700 hover:bg-teal-700 border border-slate-600 hover:border-teal-500 rounded-lg text-sm font-semibold transition disabled:opacity-40"
            >
              {promoChecking ? "Checking…" : "Apply"}
            </button>
            {promoError && <span className="text-red-400 text-sm">{promoError}</span>}
          </div>
        )}
      </div>

      {/* Total & checkout */}
      <div className="px-8 py-5 bg-slate-800 border-t border-slate-700">
        <div className="flex items-center justify-between mb-4">
          <div>
            <p className="text-slate-400 text-sm">{cart.reduce((s, i) => s + i.quantity, 0)} item(s)</p>
            <div className="text-slate-400 text-sm space-y-0.5 my-1">
              <p>Subtotal ${subtotal.toFixed(2)}
                {discount > 0 && <span className="text-teal-300"> − ${discount.toFixed(2)} promo</span>}
                <span> + ${tax.toFixed(2)} tax{taxRate > 0 ? ` (${taxRate}%)` : ""}</span>
              </p>
            </div>
            <p className="text-3xl font-bold text-white">${total.toFixed(2)}</p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowNoUpcModal(true)}
              className="flex items-center gap-2 px-4 py-3 bg-slate-700 hover:bg-slate-600 border border-slate-600 hover:border-amber-500 rounded-xl text-sm font-semibold text-slate-300 transition"
            >
              <svg className="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
              No Barcode
            </button>
            <button
              onClick={handleCheckout}
              disabled={cart.length === 0}
              className="px-10 py-4 bg-green-600 hover:bg-green-500 disabled:opacity-30 disabled:cursor-not-allowed rounded-xl text-lg font-bold transition"
            >
              Checkout →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
