import { activeStatusKeys, type BusinessConfig } from "../crm/templates/index.js";
import { prisma } from "../db/client.js";

export type ConflictCheck = {
  businessId: string;
  employeeId: string | null;
  startsAt: Date;
  endsAt: Date;
  excludeId?: string;
};

export async function findConflict(input: ConflictCheck): Promise<boolean> {
  const { businessId, employeeId, startsAt, endsAt, excludeId } = input;
  if (employeeId === null) return false;

  const membership = await prisma.businessMember.findFirst({
    where: { businessId },
    include: { business: true },
  });
  const raw = membership?.business.config;
  const config = raw && typeof raw === "object" && Array.isArray((raw as BusinessConfig).statuses)
    ? (raw as BusinessConfig)
    : null;

  const count = await prisma.appointment.count({
    where: {
      businessId,
      employeeId: { not: null },
      status: { in: config ? activeStatusKeys(config) : [] },
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
      ...(excludeId && { id: { not: excludeId } }),
      ...(employeeId && { employeeId }),
    },
  });
  return count > 0;
}
