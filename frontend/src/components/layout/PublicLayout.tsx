import { Headset, LogOut } from "lucide-react";
import { Link, Outlet } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import { Button } from "../../theme";

export default function PublicLayout() {
  const { status, user, logout } = useAuth();
  const authed = status === "authenticated";
  const isLoading = status === "loading";

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-10 bg-white/80 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2 font-semibold text-ink">
            <Headset className="w-6 h-6 text-primary" />
            CallCenter AI
          </Link>
          <nav className="flex items-center gap-2">
            <Link to="/docs" className="px-3 py-2 text-sm text-slate-600 hover:text-ink">
              Документация
            </Link>
            {isLoading ? (
              <span className="w-20 h-8 animate-pulse bg-slate-200 rounded-lg" aria-hidden />
            ) : authed && user ? (
              <>
                <span className="hidden sm:block text-sm text-slate-500">{user.email}</span>
                <Link to="/dashboard">
                  <Button size="sm">Dashboard</Button>
                </Link>
                <button
                  onClick={logout}
                  title="Выйти"
                  aria-label="Выйти"
                  className="p-2 text-slate-400 hover:text-ink rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </>
            ) : (
              <Link to="/login">
                <Button size="sm">Войти</Button>
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <Outlet />
      </main>

      <footer className="border-t border-slate-200 bg-surface">
        <div className="max-w-6xl mx-auto px-4 py-6 flex flex-col sm:flex-row gap-4 items-center justify-between text-sm text-slate-500">
          <div className="flex items-center gap-2">
            <Headset className="w-4 h-4 text-primary" />
            <span>CallCenter AI</span>
          </div>
          <nav className="flex gap-4">
            <Link to="/docs" className="hover:text-ink">Документация</Link>
            <Link to="/docs/getting-started" className="hover:text-ink">Быстрый старт</Link>
            <a href="#" className="hover:text-ink">Контакты</a>
          </nav>
          <span>© {new Date().getFullYear()} CallCenter AI</span>
        </div>
      </footer>
    </div>
  );
}