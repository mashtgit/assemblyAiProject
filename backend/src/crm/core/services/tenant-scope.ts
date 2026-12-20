import { prisma } from "../../../db/client.js";

export type BusinessContext = { businessId: string; userId: string; role: string };
export type ScopedEntity = "contact" | "employee" | "service" | "vehicle" | "appointment";

const finders: Record<ScopedEntity, (id: string, businessId: string) => Promise<unknown>> = {
  contact: (id, businessId) => prisma.contact.findFirst({ where: { id, businessId } }),
  employee: (id, businessId) => prisma.employee.findFirst({ where: { id, businessId } }),
  service: (id, businessId) => prisma.service.findFirst({ where: { id, businessId } }),
  vehicle: (id, businessId) => prisma.vehicle.findFirst({ where: { id, businessId } }),
  appointment: (id, businessId) => prisma.appointment.findFirst({ where: { id, businessId } }),
};

/**
 * True when the row exists inside ctx.businessId; a null/undefined id is an
 * unassigned reference and passes without a query. Callers keep sending the
 * existing per-entity 404 bodies, so the 28-path API contract is unchanged.
 */
export async function assertSameBusiness(
  ctx: BusinessContext,
  entity: ScopedEntity,
  id: string | null | undefined,
): Promise<boolean> {
  if (id === null || id === undefined) return true;
  return (await finders[entity](id, ctx.businessId)) !== null;
}
