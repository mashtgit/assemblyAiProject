import { Navigate, Route, Routes } from "react-router-dom";
import IndustriesPage from "./pages/IndustriesPage";
import ModulesPage from "./pages/ModulesPage";
import PlansPage from "./pages/PlansPage";
import TemplatesPage from "./pages/TemplatesPage";

export default function AdminRoutes() {
  return (
    <Routes>
      <Route index element={<TemplatesPage />} />
      <Route path="industries" element={<IndustriesPage />} />
      <Route path="modules" element={<ModulesPage />} />
      <Route path="plans" element={<PlansPage />} />
      <Route path="*" element={<Navigate to="/admin" replace />} />
    </Routes>
  );
}
