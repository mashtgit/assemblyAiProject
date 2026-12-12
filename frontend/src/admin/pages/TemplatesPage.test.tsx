// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TemplatesPage from "./TemplatesPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

beforeEach(() => {
  sessionStorage.setItem("callmax.adminToken", "test-admin-token");
});

describe("TemplatesPage", () => {
  it("lists templates and publishes a draft via the admin API", async () => {
    let lifecycle = "draft";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/admin/templates") && method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            templates: [{
              id: "t1", key: "beauty-basic", name: "Beauty Basic", industryKey: "beauty_salon",
              lifecycle, version: 1, versionId: "tv1",
            }],
          }),
        };
      }
      if (url.endsWith("/api/admin/templates/t1/publish") && method === "PATCH") {
        lifecycle = "published";
        return { ok: true, status: 200, json: async () => ({ template: { id: "t1", lifecycle } }) };
      }
      if (url.endsWith("/api/admin/templates/t1/archive") && method === "PATCH") {
        lifecycle = "archived";
        return { ok: true, status: 200, json: async () => ({ template: { id: "t1", lifecycle } }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TemplatesPage />);
    expect(await screen.findByText(/Beauty Basic/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));

    expect(await screen.findByText(/published/)).toBeTruthy();
    const publishCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/api/admin/templates/t1/publish"));
    expect(publishCall).toBeTruthy();
    expect((publishCall?.[1] as RequestInit | undefined)?.method).toBe("PATCH");
    const headers = (publishCall?.[1] as RequestInit | undefined)?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-admin-token");

    fireEvent.click(await screen.findByRole("button", { name: /^archive$/i }));
    expect(await screen.findByText(/archived/)).toBeTruthy();
    const archiveCall = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/api/admin/templates/t1/archive"));
    expect(archiveCall).toBeTruthy();
    expect((archiveCall?.[1] as RequestInit | undefined)?.method).toBe("PATCH");
    expect(screen.queryByRole("button", { name: /^publish$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^archive$/i })).toBeNull();
  });
});
