import { Navigate, Route, Routes } from "react-router-dom";
import PublicLayout from "./components/layout/PublicLayout";
import DashboardLayout from "./components/layout/DashboardLayout";
import { AuthProvider } from "./lib/auth";
import RequireAnonymous from "./routes/RequireAnonymous";
import RequireAuth from "./routes/RequireAuth";
import Home from "./pages/Home";
import Login from "./pages/Login";
import DocsOverview from "./pages/docs/DocsOverview";
import DocsGettingStarted from "./pages/docs/DocsGettingStarted";
import Overview from "./pages/dashboard/Overview";
import Numbers from "./pages/dashboard/Numbers";
import Models from "./pages/dashboard/Models";
import Agents from "./pages/dashboard/Agents";
import Analytics from "./pages/dashboard/Analytics";
import Settings from "./pages/dashboard/Settings";
import CrmRoutes from "./crm/pages/CrmRoutes";

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        {/* Публичная зона: главная и доки доступны всем, включая авторизованных */}
        <Route element={<PublicLayout />}>
          <Route path="/" element={<Home />} />
          <Route path="/docs" element={<DocsOverview />} />
          <Route path="/docs/getting-started" element={<DocsGettingStarted />} />

          {/* /login — только для гостей, авторизованных уводим в dashboard */}
          <Route element={<RequireAnonymous />}>
            <Route path="/login" element={<Login />} />
          </Route>
        </Route>

        {/* Dashboard: footer нет, без сессии — редирект на /login */}
        <Route element={<RequireAuth />}>
          <Route element={<DashboardLayout />}>
            <Route path="/dashboard" element={<Overview />} />
            <Route path="/dashboard/numbers" element={<Numbers />} />
            <Route path="/dashboard/models" element={<Models />} />
            <Route path="/dashboard/agents" element={<Agents />} />
            <Route path="/dashboard/crm/*" element={<CrmRoutes />} />
            {/* старые адреса — на Agents */}
            <Route path="/dashboard/inbound" element={<Navigate to="/dashboard/agents" replace />} />
            <Route path="/dashboard/campaigns" element={<Navigate to="/dashboard/agents" replace />} />
            <Route path="/dashboard/analytics" element={<Analytics />} />
            <Route path="/dashboard/settings" element={<Settings />} />
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}