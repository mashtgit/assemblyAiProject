import { Navigate, Route, Routes, useParams } from "react-router-dom";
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
import RequirePlatformAdmin from "./admin/RequirePlatformAdmin";
import AdminRoutes from "./admin/AdminRoutes";
import MyBusinesses from "./crm/core/pages/MyBusinesses";
import CreateBusiness from "./crm/core/pages/CreateBusiness";
import Workspace from "./crm/core/pages/Workspace";

// Старый адрес /dashboard/crm/:businessId — параметр не интерполируется в
// <Navigate to>, поэтому отдельный компонент.
function LegacyBusinessRedirect() {
  const { businessId } = useParams();
  return <Navigate to={`/businesses/${businessId}/crm`} replace />;
}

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
            {/* старые адреса CRM — на новые маршруты */}
            <Route path="/dashboard/crm" element={<Navigate to="/businesses" replace />} />
            <Route path="/dashboard/crm/:businessId" element={<LegacyBusinessRedirect />} />
            {/* старые адреса — на Agents */}
            <Route path="/dashboard/inbound" element={<Navigate to="/dashboard/agents" replace />} />
            <Route path="/dashboard/campaigns" element={<Navigate to="/dashboard/agents" replace />} />
            <Route path="/dashboard/analytics" element={<Analytics />} />
            <Route path="/dashboard/settings" element={<Settings />} />
            {/* контексты бизнеса: My Businesses, Create New CRM, Workspace */}
            <Route path="/businesses" element={<MyBusinesses />} />
            <Route path="/businesses/new" element={<CreateBusiness />} />
            <Route path="/businesses/:businessId/crm/*" element={<Workspace />} />
          </Route>

          {/* Super Admin — свой layout, без dashboard-сайдбара */}
          <Route
            path="/admin/*"
            element={
              <RequirePlatformAdmin>
                <AdminRoutes />
              </RequirePlatformAdmin>
            }
          />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}