import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { crmApi } from "../api";
import ModulesPanel from "../components/workspace/ModulesPanel";
import OverviewPanel from "../components/workspace/OverviewPanel";
import WorkspaceLayout from "../components/workspace/WorkspaceLayout";
import AppointmentsTab from "../components/tabs/AppointmentsTab";
import ContactsTab from "../components/tabs/ContactsTab";
import JournalTab from "../components/tabs/JournalTab";
import MakesTab from "../components/tabs/MakesTab";
import ParamsTab from "../components/tabs/ParamsTab";
import RepairOrdersTab from "../components/tabs/RepairOrdersTab";
import VehiclesTab from "../components/tabs/VehiclesTab";
import { EmployeesSection, ServicesSection } from "../components/tabs/StaffTab";
import type { Business } from "../types";

/**
 * Business workspace: loads the accessible businesses (UX-only guard — the
 * backend stays authoritative), then routes the module pages. Tabs are keyed
 * by businessId so switching business remounts them with clean state.
 */
export default function Workspace() {
  const { businessId } = useParams();
  const [businesses, setBusinesses] = useState<Business[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setBusinesses(null);
    setError("");
    crmApi.listBusinesses()
      .then((r) => { if (active) setBusinesses(r.businesses); })
      .catch((e) => { if (active) setError(String((e as Error).message)); });
    return () => { active = false; };
  }, [businessId]);

  function updateBusiness(next: Business) {
    setBusinesses((current) => current?.map((b) => (b.id === next.id ? next : b)) ?? current);
  }

  if (error) return <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>;
  if (!businesses) return <p className="text-sm text-slate-400">Loading business...</p>;
  const business = businesses.find((b) => b.id === businessId);
  if (!business || !businessId) {
    return <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">Business not found</div>;
  }

  return (
    <WorkspaceLayout business={business} businesses={businesses}>
      <Routes>
        <Route index element={<OverviewPanel key={businessId} business={business} businessCount={businesses.length} />} />
        <Route path="make" element={<MakesTab key={businessId} business={business} onUpdated={updateBusiness} />} />
        <Route path="contacts" element={<ContactsTab key={businessId} business={business} />} />
        <Route path="staff" element={<EmployeesSection key={businessId} businessId={businessId} />} />
        <Route path="services" element={<ServicesSection key={businessId} businessId={businessId} />} />
        <Route path="appointments" element={<AppointmentsTab key={businessId} business={business} />} />
        <Route path="vehicles" element={<VehiclesTab key={businessId} business={business} />} />
        <Route path="repair-orders" element={<RepairOrdersTab key={businessId} business={business} />} />
        <Route path="journal" element={<JournalTab key={businessId} business={business} />} />
        <Route path="settings" element={<ParamsTab key={businessId} business={business} onUpdated={updateBusiness} />} />
        <Route path="modules" element={<ModulesPanel key={businessId} businessId={businessId} />} />
        <Route path="*" element={<Navigate to="." replace />} />
      </Routes>
    </WorkspaceLayout>
  );
}
