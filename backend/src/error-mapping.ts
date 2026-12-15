import type { FastifyInstance } from "fastify";

/** Prisma FK violation (P2003) is an "in use" conflict, not a server error. */
export function registerErrorMapping(app: FastifyInstance): void {
  app.setErrorHandler((err, _req, reply) => {
    if ((err as { code?: string }).code === "P2003") {
      return reply.code(409).send({ error: "in use", code: "in_use" });
    }
    return reply.code((err as { statusCode?: number }).statusCode ?? 500).send(err);
  });
}
