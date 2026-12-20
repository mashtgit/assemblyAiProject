import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../../auth/middleware.js";
import type { Config } from "../../../config.js";
import { prisma } from "../../../db/client.js";
import { addDays, zonedWallToUtc } from "../services/slots.js";
import { requireMembership } from "../services/membership.js";
import { moduleDenied } from "../services/policy.js";
import type { BusinessConfig } from "../../templates/index.js";

export type JournalEvent = {
  id: string;
  type: "call" | "appointment";
  at: string;
  title: string;
  subtitle: string | null;
  meta?: Record<string, unknown>;
};

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

// The journal is a persisted event log (Task 8): rows snapshot their display
// data in metadata at event time, so events survive source-row deletion.
export const journalRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/journal", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }
    const denied = await moduleDenied(membership, req.userId!, "journal", "read");
    if (denied) return reply.code(404).send(denied);

    const userId = req.userId!;
    const businessCount = await prisma.business.count({
      where: { members: { some: { userId } } },
    });

    const timeZone = (membership.business.config as BusinessConfig | null)?.timezone ?? "UTC";
    const queryDays = Number((req.query as { days?: unknown }).days);
    const days = Number.isInteger(queryDays) && queryDays > 0 ? queryDays : 30;
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(now);
    const part = (type: string) => parts.find((item) => item.type === type)!.value;
    const today = `${part("year")}-${part("month")}-${part("day")}`;
    const gte = zonedWallToUtc(addDays(today, -days), "00:00", timeZone);

    const rows = await prisma.activity.findMany({
      where: {
        businessId,
        occurredAt: { gte, lte: now },
        entityType: { in: ["call", "appointment"] },
      },
      orderBy: { occurredAt: "desc" },
      take: 200,
    });

    const events: JournalEvent[] = rows.map((row) => {
      const meta = (row.metadata ?? {}) as Record<string, unknown>;
      if (row.entityType === "call") {
        return {
          id: row.id,
          type: "call" as const,
          at: row.occurredAt.toISOString(),
          title: str(meta.callerName) ?? str(meta.from) ?? "Call",
          subtitle: str(meta.agentName),
          meta: {
            direction: str(meta.direction),
            status: str(meta.status),
            durationSeconds: typeof meta.durationSeconds === "number" ? meta.durationSeconds : null,
          },
        };
      }
      return {
        id: row.id,
        type: "appointment" as const,
        at: row.occurredAt.toISOString(),
        title: str(meta.contactName) ?? "Appointment",
        subtitle: str(meta.serviceName) ?? str(meta.employeeName),
        meta: {
          status: str(meta.status),
          employee: str(meta.employeeName),
          service: str(meta.serviceName),
        },
      };
    });

    return { events, businessCount };
  });
};
