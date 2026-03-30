import { useState, useEffect } from "react";
import { HashRouter, Routes, Route } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import POSScreen from "./pages/POSScreen";
import SaleScreen from "./pages/SaleScreen";
import PriceLookup from "./pages/PriceLookup";
import AdminScreen from "./pages/AdminScreen";
import IngredientSearch from "./pages/IngredientSearch";
import BackupAlert from "./components/BackupAlert";
import AstroSetupModal from "./components/AstroSetupModal";

export default function App() {
  const [showAstroSetup, setShowAstroSetup] = useState(false);

  useEffect(() => {
    invoke("astro_get_config_status")
      .then((status) => {
        if (!status.configured) setShowAstroSetup(true);
      })
      .catch(() => {}); // if the call fails, don't block the app
  }, []);

  return (
    <HashRouter>
      <BackupAlert />
      {showAstroSetup && (
        <AstroSetupModal onDismiss={() => setShowAstroSetup(false)} />
      )}
      <Routes>
        <Route path="/" element={<POSScreen />} />
        <Route path="/sale" element={<SaleScreen />} />
        <Route path="/price-lookup" element={<PriceLookup />} />
        <Route path="/ingredient-search" element={<IngredientSearch />} />
        <Route path="/admin" element={<AdminScreen />} />
      </Routes>
    </HashRouter>
  );
}
