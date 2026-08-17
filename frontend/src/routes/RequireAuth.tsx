import type { ReactNode } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "../lib/auth";

export default function RequireAuth({ children }: { children?: ReactNode }) {
  const { status } = useAuth();
  if (status === "loading") {
    return <div className="min-h-screen grid place-items-center text-slate-500">Загрузка…</div>;
  }
  if (status === "anonymous") return <Navigate to="/login" replace />;
  return <>{children ?? <Outlet />}</>;
}