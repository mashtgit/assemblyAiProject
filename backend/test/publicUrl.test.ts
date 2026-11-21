import { describe, expect, it, vi } from "vitest";
import { assertPublicHttpsUrl, isPublicHttpsUrl } from "../src/utils/publicUrl.js";

describe("public HTTPS URL validation", () => {
  it.each([
    "http://api.example.com/v1",
    "https://localhost/v1",
    "https://127.0.0.1/v1",
    "https://127.1/v1",
    "https://10.1.2.3/v1",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/v1",
    "https://[::2]/v1",
    "https://[fc00::1]/v1",
    "https://[fec0::1]/v1",
    "https://user:pass@api.example.com/v1",
  ])("rejects non-public URL %s", (url) => {
    expect(isPublicHttpsUrl(url)).toBe(false);
  });

  it("accepts a public HTTPS URL", () => {
    expect(isPublicHttpsUrl("https://openrouter.ai/api/v1")).toBe(true);
    expect(isPublicHttpsUrl("https://8.8.8.8/v1")).toBe(true);
  });

  it("rejects a hostname that resolves to a private address", async () => {
    const lookup = vi.fn(async () => ["10.0.0.5"]);
    await expect(assertPublicHttpsUrl("https://llm.example.com/v1", lookup))
      .rejects.toThrow("public host");
  });

  it("accepts a hostname only when every resolved address is public", async () => {
    const lookup = vi.fn(async () => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]);
    await expect(assertPublicHttpsUrl("https://llm.example.com/v1", lookup))
      .resolves.toBeUndefined();
    expect(lookup).toHaveBeenCalledWith("llm.example.com");
  });
});
