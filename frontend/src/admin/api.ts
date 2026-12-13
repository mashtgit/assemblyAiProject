const TOKEN_KEY = "callmax.adminToken";

export function getAdminToken(): string {
  return sessionStorage.getItem(TOKEN_KEY) ?? "";
}

export function setAdminToken(token: string): void {
  sessionStorage.setItem(TOKEN_KEY, token);
}

export function clearAdminToken(): void {
  sessionStorage.removeItem(TOKEN_KEY);
}

// Same base as crmApi/lib/api: VITE_API_URL in prod (CF Pages build), "" in dev (vite proxy).
const API_BASE = import.meta.env.VITE_API_URL ?? "";

/** Bearer-authenticated request to /api/admin/* (platform-admin guard). */
export async function adminRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
      authorization: `Bearer ${getAdminToken()}`,
    },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export type AdminTemplateVersion = {
  id: string;
  version: number;
  lifecycle: string;
  config: unknown;
  modules: { moduleKey: string; enabled: boolean }[];
};

export type AdminTemplate = {
  id: string;
  key: string;
  name: string;
  industryKey: string;
  /** Latest version's lifecycle: version state, not template state. */
  lifecycle: string;
  version: number | null;
  versionId: string | null;
  versions: AdminTemplateVersion[];
};

type TemplateModuleInput = { moduleKey: string; enabled: boolean };

/** Version row returned by create/publish/archive: no modules relation included. */
type AdminTemplateVersionSummary = Omit<AdminTemplateVersion, "modules">;

export const adminApi = {
  listTemplates: () => adminRequest<{ templates: AdminTemplate[] }>("/api/admin/templates"),
  listVersions: (id: string) =>
    adminRequest<{ versions: AdminTemplateVersion[] }>(
      `/api/admin/templates/${encodeURIComponent(id)}/versions`,
    ),
  createTemplate: (data: {
    key: string;
    name: string;
    industryKey: string;
    config?: unknown;
    modules?: TemplateModuleInput[];
  }) =>
    adminRequest<{
      template: { id: string; key: string; name: string; industryKey: string };
      version: AdminTemplateVersionSummary;
    }>("/api/admin/templates", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  createVersion: (id: string, data?: { config?: unknown; modules?: TemplateModuleInput[] }) =>
    adminRequest<{ version: AdminTemplateVersionSummary }>(
      `/api/admin/templates/${encodeURIComponent(id)}/versions`,
      { method: "POST", body: JSON.stringify(data ?? {}) },
    ),
  publishVersion: (id: string, versionId: string) =>
    adminRequest<{ version: AdminTemplateVersionSummary }>(
      `/api/admin/templates/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/publish`,
      { method: "PATCH" },
    ),
  archiveVersion: (id: string, versionId: string) =>
    adminRequest<{ version: AdminTemplateVersionSummary }>(
      `/api/admin/templates/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/archive`,
      { method: "PATCH" },
    ),
  listIndustries: () =>
    adminRequest<{ industries: { key: string; name: string }[] }>("/api/admin/industries"),
  listModules: () =>
    adminRequest<{ modules: { key: string; label: string; sortOrder: number }[] }>("/api/admin/modules"),
  listPlans: () =>
    adminRequest<{ plans: { key: string; name: string; modules: { moduleKey: string }[] }[] }>(
      "/api/admin/plans",
    ),
};
