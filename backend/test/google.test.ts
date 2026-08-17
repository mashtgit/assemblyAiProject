import { describe, expect, it } from "vitest";
import { buildGoogleAuthUrl, normalizeProfile } from "../src/auth/google.js";

describe("google", () => {
  const cfg = {
    clientId: "client-123",
    redirectUri: "http://localhost:3000/auth/google/callback",
  };

  it("builds an auth url with required params", () => {
    const url = new URL(buildGoogleAuthUrl(cfg, "state-xyz"));
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("redirect_uri")).toBe(cfg.redirectUri);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("state-xyz");
    expect(url.searchParams.get("scope")).toContain("openid");
  });

  it("normalizes Google id_token claims into a profile", () => {
    const profile = normalizeProfile({
      sub: "g-42",
      email: "user@example.com",
      name: "Jane Doe",
      picture: "https://example.com/avatar.png",
    });
    expect(profile).toEqual({
      googleId: "g-42",
      email: "user@example.com",
      name: "Jane Doe",
      avatarUrl: "https://example.com/avatar.png",
    });
  });

  it("tolerates missing name and picture", () => {
    const profile = normalizeProfile({ sub: "g-7", email: "x@y.com" });
    expect(profile.name).toBeNull();
    expect(profile.avatarUrl).toBeNull();
  });
});
