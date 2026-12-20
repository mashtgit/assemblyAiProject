import type { Prisma } from "@prisma/client";

// Auto-service rows must be cleared around the core appointment delete so the
// Appointment.vehicleId FK is freed before the vehicle itself is removed.
export async function cleanupBeforeAppointments(tx: Prisma.TransactionClient, businessId: string): Promise<void> {
  await tx.repairOrder.deleteMany({ where: { businessId } });
}

export async function cleanupAfterAppointments(tx: Prisma.TransactionClient, businessId: string): Promise<void> {
  await tx.vehicle.deleteMany({ where: { businessId } });
}
