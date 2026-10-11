import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

// request() is module-private — exercise it through api.me() with stubbed fetch.
describe("api error mapping", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  function stubError(status: number, body: unknown) {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), { status }),
    ) as unknown as typeof fetch;
  }

  it("attaches code/field/httpStatus from the backend body", async () => {
    stubError(400, { error: "name empty", code: "required", field: "name" });
    const err = await api.me().catch((e) => e) as Error & { code?: string; field?: string; httpStatus?: number };
    expect(err.message).toContain("HTTP 400");
    expect(err.message).toContain("name empty");
    expect(err.code).toBe("required");
    expect(err.field).toBe("name");
    expect(err.httpStatus).toBe(400);
  });

  it("falls back to HTTP status on non-JSON bodies", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response("upstream down", { status: 502 }),
    ) as unknown as typeof fetch;
    const err = await api.me().catch((e) => e) as Error & { httpStatus?: number };
    expect(err.message).toContain("HTTP 502");
    expect(err.httpStatus).toBe(502);
  });

  it("passes through successful responses", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ user: { id: "u1" } }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(api.me()).resolves.toMatchObject({ user: { id: "u1" } });
  });
});

describe("bulkDeleteCalls", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("POSTs ids and returns deleted/warnings", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ deleted: 2, ids: ["c1", "c2"], warnings: [], skipped: [] }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(api.bulkDeleteCalls(["c1", "c2"])).resolves.toMatchObject({ deleted: 2 });
    const [url, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/api/calls/bulk-delete");
    expect(init.method).toBe("POST");
    expect(String(init.body)).toContain("c1");
  });
});
