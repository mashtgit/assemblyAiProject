import {
  BarChart3,
  Cpu,
  Headset,
  Home,
  LogOut,
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  Settings,
} from "lucide-react";
import { Link, NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../../lib/auth";

const NAV = [
  { to: "/dashboard", label: "Обзор", icon: BarChart3 },
  { to: "/dashboard/numbers", label: "Номера", icon: Phone },
  { to: "/dashboard/models", label: "Models", icon: Cpu },
  { to: "/dashboard/inbound", label: "Inbound", icon: PhoneIncoming },
  { to: "/dashboard/outbound", label: "Outbound", icon: PhoneOutgoing },
  { to: "/dashboard/analytics", label: "Статистика", icon: BarChart3 },
  { to: "/dashboard/settings", label: "Настройки", icon: Settings },
];

export default function DashboardLayout() {
  const { user, logout } = useAuth();

  return (
    <div className="min-h-screen flex bg-surface">
      <aside className="w-60 shrink-0 bg-ink text-white flex flex-col">
        <Link to="/" className="h-16 flex items-center gap-2 px-4 border-b border-white/10 font-semibold hover:bg-white/5">
          <Headset className="w-6 h-6 text-primary" />
          CallCenter AI
        </Link>
        <nav className="flex-1 py-4 px-3 space-y-1">
          <NavLink
            to="/"
            className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors text-slate-400 hover:text-white hover:bg-white/5"
          >
            <Home className="w-4 h-4" />
            Главная
          </NavLink>
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/dashboard"}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                  isActive ? "bg-white/10 text-white" : "text-slate-400 hover:text-white hover:bg-white/5"
                }`
              }
            >
              <Icon className="w-4 h-4" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="p-4 border-t border-white/10 flex items-center gap-3">
          {user?.avatarUrl ? (
            <img src={user.avatarUrl} alt="" className="w-8 h-8 rounded-full" />
          ) : (
            <div className="w-8 h-8 rounded-full bg-primary grid place-items-center text-xs font-bold">
              {user?.email?.[0]?.toUpperCase()}
            </div>
          )}
          <div className="flex-1 min-w-0">
            <p className="text-sm truncate">{user?.name ?? "Пользователь"}</p>
            <p className="text-xs text-slate-400 truncate">{user?.email}</p>
          </div>
          <button
            onClick={logout}
            title="Выйти"
            aria-label="Выйти"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 border border-white/10 hover:border-white/20 transition-colors cursor-pointer text-sm"
          >
            <LogOut className="w-4 h-4" />
            <span>Выйти</span>
          </button>
        </div>
      </aside>

      <main className="flex-1 p-8 overflow-auto">
        <Outlet />
      </main>
    </div>
  );
}