import type { FastifyReply, FastifyRequest } from "fastify";
import { verifySession } from "./session.js";

// Расширение типов: request.userId доступен после guard.
declare module "fastify" {
  interface FastifyRequest {
    userId: string | null;
  }
}

export interface AuthGuardOptions {
  secret: string;
  cookieName?: string;
}

export function authGuard({ secret, cookieName = "session" }: AuthGuardOptions) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const token = req.cookies?.[cookieName];
    if (!token) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    try {
      const payload = verifySession(token, secret);
      req.userId = payload.userId;
    } catch {
      return reply.code(401).send({ error: "unauthorized" });
    }
  };
}