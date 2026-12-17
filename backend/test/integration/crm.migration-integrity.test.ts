import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./setup";

const backendDir = fileURLToPath(new URL("../../", import.meta.url));
const prismaCli = fileURLToPath(new URL("../../node_modules/prisma/build/index.js", import.meta.url));

const ORIGINAL_TABLES = [
  "User",
  "TwilioAccount",
  "PhoneNumber",
  "SaasNumber",
  "CarrierForwardCode",
  "ExternalLlmModel",
  "GatewayLlmModel",
  "TtsConfig",
  "Agent",
  "Call",
  "Business",
  "BusinessMember",
  "Contact",
  "Employee",
  "Service",
  "Vehicle",
  "Appointment",
];

const NEW_TABLES = ["Specialization", "StaffSpecialization", "AppointmentStatus"];

const ORIGINAL_COLUMNS: Record<string, string[]> = {
  Appointment: [
    "businessId",
    "contactId",
    "employeeId",
    "serviceId",
    "vehicleId",
    "status",
    "startsAt",
    "endsAt",
    "source",
    "note",
  ],
  Employee: ["businessId", "name", "specialization"],
  Service: ["businessId", "name", "durationMinutes"],
  Vehicle: ["businessId", "contactId", "make", "model", "plate"],
  Business: ["userId", "name", "industry", "config"],
  Contact: ["businessId", "name", "phone", "note"],
};

const CRM_TABLES = [
  "Business",
  "BusinessMember",
  "Contact",
  "Employee",
  "Service",
  "Vehicle",
  "Appointment",
];

const url = testDatabaseUrl();
const describeWithDb = url ? describe : describe.skip;

describeWithDb("CRM core migration integrity", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: backendDir,
      env: { ...process.env, DATABASE_URL: url! },
      stdio: "pipe",
    });
    prisma = new PrismaClient({ datasources: { db: { url: url! } }, log: [] });
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  async function columnNames(table: string): Promise<string[]> {
    const rows = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
      "select column_name from information_schema.columns where table_schema = 'public' and table_name = $1",
      table,
    );
    return rows.map((r) => r.column_name);
  }

  it("has version-scoped template lifecycle and module defaults", async () => {
    expect(await columnNames("CrmTemplateVersion")).toContain("lifecycle");
    expect(await columnNames("CrmTemplateModule")).toContain("versionId");
  });

  it("removes legacy template-level lifecycle fields", async () => {
    expect(await columnNames("CrmTemplate")).not.toContain("lifecycle");
    expect(await columnNames("CrmTemplateModule")).not.toContain("templateId");
  });

  it("backfills seeded versions as published with their industry module defaults", async () => {
    const versions = await prisma.$queryRawUnsafe<{ id: string; templateId: string; lifecycle: string }[]>(
      `SELECT id, "templateId", lifecycle FROM "CrmTemplateVersion" ORDER BY id`,
    );
    expect(versions).toEqual([
      { id: "tplv_auto_service_1", templateId: "tpl_auto_service", lifecycle: "published" },
      { id: "tplv_beauty_salon_1", templateId: "tpl_beauty_salon", lifecycle: "published" },
    ]);
    const modules = await prisma.$queryRawUnsafe<{ versionId: string; moduleKey: string; enabled: boolean }[]>(
      `SELECT "versionId", "moduleKey", enabled FROM "CrmTemplateModule" ORDER BY "versionId", "moduleKey"`,
    );
    const byVersion = (vid: string) => modules.filter((m) => m.versionId === vid).map((m) => m.moduleKey);
    expect(byVersion("tplv_beauty_salon_1")).toEqual(
      ["appointments", "contacts", "journal", "services", "staff"],
    );
    expect(byVersion("tplv_auto_service_1")).toEqual(
      ["appointments", "contacts", "journal", "repair_orders", "services", "staff", "vehicles"],
    );
    expect(modules.every((m) => m.enabled)).toBe(true);
  });

  it("purges the removed treatments module from every registry table", async () => {
    const tables = ["CrmModule", "IndustryModule", "PlanModule", "BusinessModule", "CrmTemplateModule"];
    for (const table of tables) {
      const column = table === "CrmModule" ? "key" : "moduleKey";
      const rows = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `select count(*)::int as n from "${table}" where "${column}" = 'treatments'`,
      );
      expect(rows[0].n, `${table} treatments rows`).toBe(0);
    }
  });

  it("keys CrmTemplateModule by (versionId, moduleKey)", async () => {
    const rows = await prisma.$queryRawUnsafe<{ col: string }[]>(
      `SELECT a.attname AS col FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = '"CrmTemplateModule"'::regclass AND i.indisprimary
       ORDER BY array_position(i.indkey, a.attnum)`,
    );
    expect(rows.map((r) => r.col)).toEqual(["versionId", "moduleKey"]);
  });

  it("keeps all 17 original tables", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const names = rows.map((r) => r.table_name);
    for (const table of ORIGINAL_TABLES) {
      expect(names, `table ${table}`).toContain(table);
    }
  });

  it("keeps the original columns of the CRM tables", async () => {
    for (const [table, columns] of Object.entries(ORIGINAL_COLUMNS)) {
      const rows = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
        "select column_name from information_schema.columns where table_schema = 'public' and table_name = $1",
        table,
      );
      const names = rows.map((r) => r.column_name);
      for (const column of columns) {
        expect(names, `${table}.${column}`).toContain(column);
      }
    }
  });

  it("creates the 3 new CRM tables", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const names = rows.map((r) => r.table_name);
    for (const table of NEW_TABLES) {
      expect(names, `table ${table}`).toContain(table);
    }
  });

  it("drops the unused ServiceCategory table", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    expect(rows.map((r) => r.table_name)).not.toContain("ServiceCategory");
  });

  it("adds a nullable Call.businessId", async () => {
    const rows = await prisma.$queryRawUnsafe<{ is_nullable: string; data_type: string }[]>(
      "select is_nullable, data_type from information_schema.columns where table_schema = 'public' and table_name = 'Call' and column_name = 'businessId'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].is_nullable).toBe("YES");
    expect(rows[0].data_type).toBe("text");
  });

  it("leaves the original CRM tables empty on a fresh apply", async () => {
    for (const table of CRM_TABLES) {
      const rows = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `select count(*)::int as n from "${table}"`,
      );
      expect(rows[0].n, `${table} row count`).toBe(0);
    }
  });
});
