// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TemplatesPage from "./TemplatesPage";

type Version = {
  id: string;
  version: number;
  lifecycle: string;
  config: unknown;
  modules: { moduleKey: string; enabled: boolean }[];
};

const CONTACTS = [{ moduleKey: "contacts", enabled: true }];

function publishedV1(): Version {
  return { id: "tv1", version: 1, lifecycle: "published", config: {}, modules: CONTACTS };
}

function draftV2(): Version {
  return { id: "tv2", version: 2, lifecycle: "draft", config: {}, modules: [...CONTACTS, { moduleKey: "staff", enabled: true }] };
}

function templateRow(versions: Version[]) {
  return {
    id: "t1",
    key: "beauty-basic",
    name: "Beauty Basic",
    industryKey: "beauty_salon",
    lifecycle: versions[0]?.lifecycle ?? "draft",
    version: versions[0]?.version ?? null,
    versionId: versions[0]?.id ?? null,
    versions,
  };
}

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

beforeEach(() => {
  sessionStorage.setItem("callmax.adminToken", "test-admin-token");
});

describe("TemplatesPage", () => {
  it("creates a draft version and publishes or archives a specific version", async () => {
    let versions: Version[] = [publishedV1()];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/admin/templates") && method === "GET") {
        return json({ templates: [templateRow(versions)] });
      }
      if (url.endsWith("/api/admin/templates/t1/versions") && method === "POST") {
        // The admin list returns newest version first, like the backend.
        versions = [draftV2(), ...versions];
        return json({ version: draftV2() });
      }
      if (url.endsWith("/api/admin/templates/t1/versions/tv2/publish") && method === "PATCH") {
        versions = versions.map((v) => (v.id === "tv2" ? { ...v, lifecycle: "published" } : v));
        return json({ version: { ...draftV2(), lifecycle: "published" } });
      }
      if (url.endsWith("/api/admin/templates/t1/versions/tv2/archive") && method === "PATCH") {
        versions = versions.map((v) => (v.id === "tv2" ? { ...v, lifecycle: "archived" } : v));
        return json({ version: { ...draftV2(), lifecycle: "archived" } });
      }
      return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TemplatesPage />);
    expect(await screen.findByText(/Beauty Basic/)).toBeTruthy();

    // v1 is published: no Publish button, but Archive is available.
    expect(screen.queryByRole("button", { name: /^publish$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^archive$/i })).toBeTruthy();
    expect(screen.getByText(/v1 · published/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^new version$/i }));
    expect(await screen.findByText(/v2 · draft/)).toBeTruthy();
    const createCall = fetchMock.mock.calls.find(
      ([u, i]) => String(u).endsWith("/api/admin/templates/t1/versions") && (i?.method ?? "GET") === "POST",
    );
    expect(createCall).toBeTruthy();
    expect((createCall?.[1] as RequestInit | undefined)?.body).toBe("{}");

    // Only the draft has a Publish button; the published v1 does not.
    fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
    expect(await screen.findByText(/v2 · published/)).toBeTruthy();
    const publishCall = fetchMock.mock.calls.find(([u]) =>
      String(u).endsWith("/api/admin/templates/t1/versions/tv2/publish"),
    );
    expect(publishCall).toBeTruthy();
    expect((publishCall?.[1] as RequestInit | undefined)?.method).toBe("PATCH");
    const headers = (publishCall?.[1] as RequestInit | undefined)?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-admin-token");

    // Both are published now: two Archive buttons, newest version first.
    expect(screen.getAllByRole("button", { name: /^archive$/i })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: /^archive$/i })[0]);
    expect(await screen.findByText(/v2 · archived/)).toBeTruthy();
    const archiveCall = fetchMock.mock.calls.find(([u]) =>
      String(u).endsWith("/api/admin/templates/t1/versions/tv2/archive"),
    );
    expect(archiveCall).toBeTruthy();

    // An archived version can no longer be published or archived again.
    expect(screen.queryByRole("button", { name: /^publish$/i })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^archive$/i })).toHaveLength(1);
    expect(screen.getByText(/modules: 1/)).toBeTruthy();
  });

  it("shows a friendly industry label and posts the raw key on create", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/admin/templates") && method === "GET") {
        return json({ templates: [templateRow([publishedV1()])] });
      }
      if (url.endsWith("/api/admin/templates") && method === "POST") {
        return json({ template: templateRow([publishedV1()]) });
      }
      return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TemplatesPage />);
    expect(await screen.findByText(/Beauty Basic/)).toBeTruthy();
    expect(screen.getAllByText("Beauty salon").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("beauty_salon")).toBeNull();

    fireEvent.change(screen.getByLabelText(/^key$/i), { target: { value: "beauty-basic" } });
    fireEvent.change(screen.getByLabelText(/^name$/i), { target: { value: "Beauty Basic" } });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));

    await waitFor(() => {
      const createCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u).endsWith("/api/admin/templates") && (i?.method ?? "GET") === "POST",
      );
      expect(createCall).toBeTruthy();
      expect(JSON.parse((createCall?.[1] as RequestInit | undefined)?.body as string)).toEqual({
        key: "beauty-basic",
        name: "Beauty Basic",
        industryKey: "beauty_salon",
      });
    });
  });

  it("shows the server error when the template key already exists", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/admin/templates") && method === "GET") {
        return json({ templates: [] });
      }
      if (url.endsWith("/api/admin/templates") && method === "POST") {
        return { ok: false, status: 409, json: async () => ({ error: "template key already exists" }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TemplatesPage />);
    fireEvent.change(await screen.findByLabelText(/^key$/i), { target: { value: "beauty-basic" } });
    fireEvent.change(screen.getByLabelText(/^name$/i), { target: { value: "Beauty Basic" } });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));

    expect(await screen.findByText(/already exists/i)).toBeTruthy();
    expect((screen.getByRole("button", { name: /^create$/i }) as HTMLButtonElement).disabled).toBe(false);
  });
});
