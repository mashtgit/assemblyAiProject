import { useState, type ReactNode, type FormEvent } from "react";
import { NavLink } from "react-router-dom";
import { clearAdminToken, getAdminToken, setAdminToken } from "./api";

/**
 * Platform-admin gate for /admin/*. The backend compares a static bearer
 * token (ADMIN_TOKEN), so the UI asks for it once per session; an ordinary
 * user without the token sees only this form — no admin content.
 */
export default function RequirePlatformAdmin({ children }: { children: ReactNode }) {
  const [token, setToken] = useState(getAdminToken());
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");

  if (!token) {
    function submit(e: FormEvent) {
      e.preventDefault();
      if (!draft.trim()) {
        setError("token is required");
        return;
      }
      setAdminToken(draft.trim());
      setToken(draft.trim());
      setDraft("");
      setError("");
    }

    return (
      <div className="min-h-screen grid place-items-center bg-surface px-4">
        <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6">
          <h1 className="text-lg font-semibold mb-2">Platform admin access required</h1>
          <p className="text-sm text-slate-500 mb-4">
            This area is limited to platform administrators. Enter the admin token to continue.
          </p>
          {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
          <input
            aria-label="Admin token"
            type="password"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm mb-4"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-dark"
          >
            Continue
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-surface">
      <aside className="w-60 shrink-0 bg-ink text-white flex flex-col">
        <div className="h-16 flex items-center px-4 border-b border-white/10 font-semibold">Super Admin</div>
        <nav className="flex-1 p-3 space-y-1" aria-label="Admin">
          <AdminNavLinks />
        </nav>
        <button
          type="button"
          onClick={() => { clearAdminToken(); setToken(""); }}
          className="m-3 rounded-lg px-3 py-2 text-left text-sm text-white/70 hover:bg-white/10"
        >
          Sign out of admin
        </button>
      </aside>
      <main className="flex-1 p-6">{children}</main>
    </div>
  );
}

const ADMIN_LINKS = [
  { to: "/admin", label: "Templates", end: true },
  { to: "/admin/industries", label: "Industries", end: false },
  { to: "/admin/modules", label: "Modules", end: false },
  { to: "/admin/plans", label: "Plans", end: false },
];

function AdminNavLinks() {
  return (
    <>
      {ADMIN_LINKS.map((link) => (
        <NavLink
          key={link.to}
          to={link.to}
          end={link.end}
          className={({ isActive }) =>
            `block rounded-lg px-3 py-2 text-sm ${isActive ? "bg-white/15 font-medium" : "text-white/70 hover:bg-white/10"}`
          }
        >
          {link.label}
        </NavLink>
      ))}
    </>
  );
}
