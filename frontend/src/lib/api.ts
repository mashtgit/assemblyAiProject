import type { User } from "../types";

// Базовый URL бэкенда. В dev — относительный (vite proxy /api → localhost:3000).
// В проде задаётся при сборке (CF Pages): VITE_API_URL=https://api.example.com
const API_BASE = import.meta.env.VITE_API_URL ?? "";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  me: () => request<{ user: User }>("/auth/me"),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  googleLoginUrl: () => `${API_BASE}/auth/google`,
};