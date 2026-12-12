import { describe, expect, it } from "vitest";
import config from "../vite.config";

type ProxyEntry = { target?: string; changeOrigin?: boolean; rewrite?: (path: string) => string };

const proxy = (config as { server: { proxy: Record<string, ProxyEntry> } }).server.proxy;

describe("dev proxy", () => {
  it("keeps the /api prefix so dev matches prod route paths", () => {
    expect(proxy["/api"]).toBeDefined();
    expect(proxy["/api"].target).toBe("http://localhost:3000");
    // Stripping /api would send /api/businesses to /businesses — the backend
    // only serves /api/*, so every CRM request 404s in dev.
    expect(proxy["/api"].rewrite).toBeUndefined();
  });

  it("proxies /auth unchanged (backend serves /auth/* without a prefix)", () => {
    expect(proxy["/auth"]).toBeDefined();
    expect(proxy["/auth"].rewrite).toBeUndefined();
  });
});
