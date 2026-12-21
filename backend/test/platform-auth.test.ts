import { describe, expect, it, vi } from "vitest";
import { platformAdminGuard } from "../src/admin/services/platform-auth.js";

function mockReply() {
  const reply = {
    code: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
  };
  return reply;
}

describe("platformAdminGuard", () => {
  it("accepts the exact admin token", async () => {
    const guard = platformAdminGuard({ adminToken: "s3cr3t-token" });
    const reply = mockReply();
    await guard({ headers: { authorization: "Bearer s3cr3t-token" } } as never, reply as never);
    expect(reply.code).not.toHaveBeenCalled();
  });

  it("returns 403 (does not throw) for a non-ASCII token with the same character count but different byte length", async () => {
    const guard = platformAdminGuard({ adminToken: "s3cr3t-token" }); // 12 chars, 12 bytes
    // "s3cr3t-tokén": also 12 JS chars, but 13 UTF-8 bytes (é = 2 bytes).
    const reply = mockReply();
    await guard({ headers: { authorization: "Bearer s3cr3t-tokén" } } as never, reply as never);
    expect(reply.code).toHaveBeenCalledWith(403);
  });
});
