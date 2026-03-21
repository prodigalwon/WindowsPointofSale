import { HashRouter, Routes, Route } from "react-router-dom";
import POSScreen from "./pages/POSScreen";
import SaleScreen from "./pages/SaleScreen";
import PriceLookup from "./pages/PriceLookup";
import AdminScreen from "./pages/AdminScreen";
import IngredientSearch from "./pages/IngredientSearch";
import BackupAlert from "./components/BackupAlert";

export default function App() {
  return (
    <HashRouter>
      <BackupAlert />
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
