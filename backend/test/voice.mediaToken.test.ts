import { describe, expect, it } from "vitest";
import { createMediaStreamToken, verifyMediaStreamToken } from "../src/voice/mediaToken.js";

describe("Twilio media-stream token", () => {
  const secret = "a-strong-session-secret";
  const now = 1_800_000_000_000;

  it("binds the token to call, agent and expiry", () => {
    const token = createMediaStreamToken("call-1", "agent-1", secret, now, 60);
    expect(verifyMediaStreamToken(token, "call-1", "agent-1", secret, now + 59_000)).toBe(true);
    expect(verifyMediaStreamToken(token, "call-2", "agent-1", secret, now)).toBe(false);
    expect(verifyMediaStreamToken(token, "call-1", "agent-2", secret, now)).toBe(false);
    expect(verifyMediaStreamToken(token, "call-1", "agent-1", "wrong-secret", now)).toBe(false);
  });

  it("rejects expired and malformed tokens", () => {
    const token = createMediaStreamToken("call-1", "agent-1", secret, now, 60);
    expect(verifyMediaStreamToken(token, "call-1", "agent-1", secret, now + 60_001)).toBe(false);
    expect(verifyMediaStreamToken("", "call-1", "agent-1", secret, now)).toBe(false);
    expect(verifyMediaStreamToken("not-a-token", "call-1", "agent-1", secret, now)).toBe(false);
  });
});
