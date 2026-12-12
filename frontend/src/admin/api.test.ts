// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// Admin requests must go through the same API base as crmApi/lib/api
// (VITE_API_URL in prod). A bare relative "/api/..." hits the Pages origin
// and returns index.html, which crashes res.json() with "Unexpected token '<'".
describe("adminRequest API base", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
    sessionStorage.clear();
  });

  it("prefixes requests with VITE_API_URL and sends the bearer token", async () => {
    vi.stubEnv("VITE_API_URL", "https://api.example.com");
    vi.resetModules();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ templates: [] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    sessionStorage.setItem("callmax.adminToken", "test-token");

    const { adminApi } = await import("./api");
    await adminApi.listTemplates();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.com/api/admin/templates");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-token");
  });
});
