import type { FastifyPluginAsync } from "fastify";
import { authGuard } from "../../auth/middleware.js";
import type { Config } from "../../config.js";
import { prisma } from "../../db/client.js";
import { addDays, zonedWallToUtc } from "../../appointments/slots.js";
import { requireMembership } from "../services/membership.js";
import type { BusinessConfig } from "../templates/index.js";

export type JournalEvent = {
  id: string;
  type: "call" | "appointment";
  at: string;
  title: string;
  subtitle: string | null;
  meta?: Record<string, unknown>;
};

export const journalRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  const guard = authGuard({ secret: config.sessionSecret });

  app.get("/api/businesses/:businessId/journal", { preHandler: guard }, async (req, reply) => {
    const { businessId } = req.params as { businessId: string };
    const membership = await requireMembership(businessId, req.userId!);
    if (!membership) {
      return reply.code(404).send({ error: "business not found" });
    }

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

    const calls = [
      ...await prisma.call.findMany({
        where: { userId, createdAt: { gte }, agent: { is: { businessId } } },
        include: { agent: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
      ...(businessCount === 1 ? await prisma.call.findMany({
        where: { userId, createdAt: { gte }, agent: { is: { businessId: null } } },
        include: { agent: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
        take: 200,
      }) : []),
    ];
    const appointments = await prisma.appointment.findMany({
      where: { businessId, startsAt: { gte, lte: now } },
      include: { contact: true, employee: true, service: true },
      orderBy: { startsAt: "desc" },
    });

    const events: JournalEvent[] = [
      ...calls.map((call) => ({
        id: call.id,
        type: "call" as const,
        at: call.createdAt.toISOString(),
        title: call.callerName || call.from,
        subtitle: call.agent?.name ?? null,
        meta: {
          direction: call.direction,
          status: call.status,
          durationSeconds: call.durationSeconds,
        },
      })),
      ...appointments.map((appointment) => ({
        id: appointment.id,
        type: "appointment" as const,
        at: appointment.startsAt.toISOString(),
        title: appointment.contact.name,
        subtitle: appointment.service?.name ?? appointment.employee?.name ?? null,
        meta: {
          status: appointment.status,
          employee: appointment.employee?.name ?? null,
          service: appointment.service?.name ?? null,
        },
      })),
    ].sort((a, b) => b.at.localeCompare(a.at));

    return { events, businessCount };
  });
};
