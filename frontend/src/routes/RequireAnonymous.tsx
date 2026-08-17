import type { ReactNode } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "../lib/auth";

// Авторизованный пользователь на публичных страницах (главная/login) — редирект в dashboard.
export default function RequireAnonymous({ children }: { children?: ReactNode }) {
  const { status } = useAuth();
  if (status === "loading") {
    return <div className="min-h-screen grid place-items-center text-slate-500">Загрузка…</div>;
  }
  if (status === "authenticated") return <Navigate to="/dashboard" replace />;
  return <>{children ?? <Outlet />}</>;
}