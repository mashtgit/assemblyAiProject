import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "../src/auth/session.js";

const SECRET = "test-secret-123";

describe("session", () => {
  it("signs and verifies a valid session", () => {
    const token = signSession({ userId: "u_1" }, SECRET, 3600);
    const payload = verifySession(token, SECRET);
    expect(payload.userId).toBe("u_1");
  });

  it("rejects a tampered token", () => {
    const token = signSession({ userId: "u_1" }, SECRET, 3600);
    const tampered = token.slice(0, -2) + "xx";
    expect(() => verifySession(tampered, SECRET)).toThrow();
  });

  it("rejects a token signed with a different secret", () => {
    const token = signSession({ userId: "u_1" }, SECRET, 3600);
    expect(() => verifySession(token, "other-secret")).toThrow();
  });

  it("rejects an expired session", () => {
    const token = signSession({ userId: "u_1" }, SECRET, -10);
    expect(() => verifySession(token, SECRET)).toThrow(/expired/i);
  });
});
