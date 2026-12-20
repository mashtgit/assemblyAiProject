import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { crmApi } from "../../api";
import { getTemplateUi, industryLabel } from "../../../templates";
import type { Business } from "../../types";

// Module keys that have a core workspace page (path segment after /crm/).
const MODULE_PATHS: Record<string, string> = {
  contacts: "contacts",
  staff: "staff",
  services: "services",
  appointments: "appointments",
  journal: "journal",
};

function navClass({ isActive }: { isActive: boolean }) {
  return `shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? "bg-primary text-white" : "text-slate-600 hover:bg-slate-100"
  }`;
}

/** Module entries fetched from GET /api/businesses/:id/modules (allowed only). */
function ModuleNav({ businessId, modulePaths }: { businessId: string; modulePaths: Record<string, string> }) {
  const [modules, setModules] = useState<{ key: string; label: string }[]>([]);

  useEffect(() => {
    let active = true;
    crmApi.listModules(businessId)
      .then((result) => {
        if (!active) return;
        setModules(result.modules.filter((m) => m.allowed && modulePaths[m.key]));
      })
      .catch(() => { if (active) setModules([]); });
    return () => { active = false; };
  }, [businessId, modulePaths]);

  return (
    <>
      {modules.map((m) => (
        <NavLink key={m.key} to={`/businesses/${businessId}/crm/${modulePaths[m.key]}`} className={navClass}>
          {m.label}
        </NavLink>
      ))}
    </>
  );
}

/**
 * Workspace chrome: header with the active business, a business switcher,
 * a route back to the list, and the navigation row.
 */
export default function WorkspaceLayout({
  business,
  businesses,
  children,
}: {
  business: Business;
  businesses: Business[];
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const base = `/businesses/${business.id}/crm`;
  const template = getTemplateUi(business.industry);
  const modulePaths = { ...MODULE_PATHS, ...(template?.modulePaths ?? {}) };

  function switchBusiness(nextId: string) {
    if (nextId === business.id) return;
    // Keep the current sub-page when switching (contacts -> contacts).
    const sub = location.pathname.includes("/crm")
      ? location.pathname.slice(location.pathname.indexOf("/crm") + 4)
      : "";
    navigate(`/businesses/${nextId}/crm${sub}`);
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <NavLink to="/businesses" className="text-sm text-slate-500 hover:text-ink">
            &larr; My Businesses
          </NavLink>
          <h1 className="mt-1 text-2xl font-bold">{business.name}</h1>
          <p className="mt-1 text-sm text-slate-500">{industryLabel(business.industry)}</p>
        </div>
        <label className="text-sm text-slate-500">
          Business
          <select
            aria-label="Switch business"
            value={business.id}
            onChange={(e) => switchBusiness(e.target.value)}
            className="ml-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm"
          >
            {businesses.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </select>
        </label>
      </header>

      <nav aria-label="Workspace" className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1">
        <NavLink end to={base} className={navClass}>Overview</NavLink>
        {(template?.nav ?? []).map((entry) => (
          <NavLink key={entry.path} to={`${base}/${entry.path}`} className={navClass}>{entry.label}</NavLink>
        ))}
        <ModuleNav businessId={business.id} modulePaths={modulePaths} />
        <NavLink to={`${base}/modules`} className={navClass}>Enabled modules</NavLink>
        <NavLink to={`${base}/settings`} className={navClass}>Settings</NavLink>
      </nav>

      <main>{children}</main>
    </div>
  );
}
