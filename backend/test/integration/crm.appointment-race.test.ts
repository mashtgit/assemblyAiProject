import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppointment } from "../../src/crm/core/services/appointments.js";
import { testDatabaseUrl } from "./setup";

const backendDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaCli = fileURLToPath(new URL("../../node_modules/prisma/build/index.js", import.meta.url));

const url = testDatabaseUrl();
// This test drives the service layer, whose global Prisma client must point
// at the same isolated DB — only the integration config sets that env.
const describeWithDb = url && process.env.DATABASE_URL === url ? describe : describe.skip;

describeWithDb("appointment double-booking race", () => {
  let prisma: PrismaClient;
  let businessId = "";
  let contactId = "";
  let employeeId = "";
  let userId = "";

  beforeAll(async () => {
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: backendDir,
      env: { ...process.env, DATABASE_URL: url! },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url: url! } }, log: [] });
    const user = await prisma.user.create({
      data: { email: `race-${Date.now()}@example.test`, googleId: `race-${Date.now()}` },
    });
    userId = user.id;
    const business = await prisma.business.create({
      data: {
        userId,
        name: "Race Salon",
        industry: "beauty_salon",
        config: {
          timezone: "UTC",
          statuses: [{ key: "booked", label: "Booked", kind: "active", isFinal: false, sortOrder: 1 }],
          schedule: {
            daysOff: ["sun"],
            hours: { openTime: "09:00", closeTime: "18:00" },
            dayOverrides: {},
            closedDates: [],
          },
        },
      },
    });
    businessId = business.id;
    // findConflict reads the business config through a BusinessMember row;
    // without it the status filter is empty and no conflict is ever seen.
    await prisma.businessMember.create({ data: { businessId, userId, role: "owner" } });
    contactId = (await prisma.contact.create({
      data: { businessId, name: "Racer", firstName: "Racer", phone: `+1555${String(Date.now()).slice(-7)}` },
    })).id;
    employeeId = (await prisma.employee.create({ data: { businessId, name: "Stylist" } })).id;
  }, 120_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.appointment.deleteMany({ where: { businessId } });
      await prisma.employee.deleteMany({ where: { businessId } });
      await prisma.contact.deleteMany({ where: { businessId } });
      await prisma.business.deleteMany({ where: { id: businessId } });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.$disconnect();
    }
  });

  it("allows exactly one of many concurrent creates for the same employee slot", async () => {
    const attempt = () => createAppointment({
      businessId,
      actor: { kind: "user", id: userId },
      body: {
        contactId,
        employeeId,
        status: "booked",
        startsAt: "2027-01-15T10:00:00.000Z",
        endsAt: "2027-01-15T11:00:00.000Z",
      },
    });
    const results = await Promise.all([attempt(), attempt(), attempt(), attempt(), attempt(), attempt()]);
    const succeeded = results.filter((r) => r.ok);
    const rejected = results.filter((r) => !r.ok);
    expect(succeeded).toHaveLength(1);
    expect(rejected.every((r) => !r.ok && r.error.code === "slot_taken")).toBe(true);
  }, 60_000);
});
