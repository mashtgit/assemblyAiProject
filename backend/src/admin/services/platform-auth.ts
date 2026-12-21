import { timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * Platform-admin guard for /api/admin/*: Bearer token compared in constant
 * time. An unconfigured token (empty ADMIN_TOKEN) disables the whole admin API.
 */
export function platformAdminGuard({ adminToken }: { adminToken: string }) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const tokenBuf = Buffer.from(token);
    const adminBuf = Buffer.from(adminToken);
    const matches =
      adminToken !== "" &&
      tokenBuf.length === adminBuf.length &&
      timingSafeEqual(tokenBuf, adminBuf);
    if (!matches) {
      return reply.code(403).send({ error: "forbidden" });
    }
  };
}
