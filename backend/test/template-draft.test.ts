import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveTemplateModules,
  validateTemplateModules,
} from "../src/admin/services/template-draft.js";
import { INDUSTRY_TEMPLATES } from "../src/crm/settings/industry-templates.js";
import { validateTemplateConfig } from "../src/crm/settings/validators.js";

// Registry rows shared by derive and validate: sortOrder drives output order.
const CRM_MODULES = [
  { key: "contacts", sortOrder: 10 },
  { key: "staff", sortOrder: 20 },
  { key: "services", sortOrder: 30 },
  { key: "appointments", sortOrder: 40 },
  { key: "journal", sortOrder: 50 },
  { key: "treatments", sortOrder: 60 },
  { key: "vehicles", sortOrder: 70 },
  { key: "repair_orders", sortOrder: 80 },
];

const BEAUTY_MODULES = [
  "contacts",
  "staff",
  "services",
  "appointments",
  "journal",
  "treatments",
];

const { tx } = vi.hoisted(() => ({
  tx: {
    crmModule: { findMany: vi.fn() },
    industryModule: { findMany: vi.fn() },
    planModule: { findMany: vi.fn() },
  },
}));

function mockFacts(compatible: string[], entitled: string[]): void {
  tx.crmModule.findMany.mockResolvedValue(CRM_MODULES);
  tx.industryModule.findMany.mockResolvedValue(
    compatible.map((moduleKey) => ({ moduleKey })),
  );
  tx.planModule.findMany.mockResolvedValue(entitled.map((moduleKey) => ({ moduleKey })));
}

const client = tx as unknown as Prisma.TransactionClient;

beforeEach(() => {
  for (const model of Object.values(tx)) {
    for (const fn of Object.values(model)) (fn as { mockReset: () => void }).mockReset();
  }
});

describe("validateTemplateConfig", () => {
  it("accepts a timezone-less industry template config", () => {
    expect(validateTemplateConfig(INDUSTRY_TEMPLATES.beauty_salon)).toBeNull();
  });

  it("rejects the legacy modules key", () => {
    expect(
      validateTemplateConfig({ ...INDUSTRY_TEMPLATES.beauty_salon, modules: {} }),
    ).toMatchObject({ code: "legacy_modules", field: "modules" });
  });

  it("still rejects an empty status list", () => {
    expect(
      validateTemplateConfig({ ...INDUSTRY_TEMPLATES.beauty_salon, statuses: [] }),
    ).toMatchObject({ code: "empty_statuses" });
  });
});

describe("deriveTemplateModules", () => {
  it("returns the industry x default-plan intersection in sort order", async () => {
    mockFacts(BEAUTY_MODULES, [...BEAUTY_MODULES, "vehicles"]);

    await expect(deriveTemplateModules(client, "beauty_salon")).resolves.toEqual(
      BEAUTY_MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
    );
  });

  it("excludes modules the default plan does not entitle", async () => {
    mockFacts(BEAUTY_MODULES, ["contacts", "staff"]);

    await expect(deriveTemplateModules(client, "beauty_salon")).resolves.toEqual([
      { moduleKey: "contacts", enabled: true },
      { moduleKey: "staff", enabled: true },
    ]);
  });
});

describe("validateTemplateModules", () => {
  beforeEach(() => {
    mockFacts(BEAUTY_MODULES, [...BEAUTY_MODULES, "vehicles", "repair_orders"]);
  });

  it("rejects a non-array payload", async () => {
    await expect(validateTemplateModules(client, "beauty_salon", {})).resolves.toMatchObject({
      code: "invalid_template_modules",
    });
  });

  it("rejects an empty set", async () => {
    await expect(validateTemplateModules(client, "beauty_salon", [])).resolves.toMatchObject({
      code: "empty_template_modules",
    });
  });

  it("rejects an unknown module", async () => {
    await expect(
      validateTemplateModules(client, "beauty_salon", [{ moduleKey: "missing", enabled: true }]),
    ).resolves.toMatchObject({ code: "unknown_module", field: "missing" });
  });

  it("rejects a module incompatible with the industry", async () => {
    await expect(
      validateTemplateModules(client, "beauty_salon", [{ moduleKey: "vehicles", enabled: true }]),
    ).resolves.toMatchObject({ code: "module_incompatible", field: "vehicles" });
  });

  it("rejects a module the default plan does not entitle", async () => {
    mockFacts(BEAUTY_MODULES, ["contacts"]);

    await expect(
      validateTemplateModules(client, "beauty_salon", [
        { moduleKey: "contacts", enabled: true },
        { moduleKey: "treatments", enabled: true },
      ]),
    ).resolves.toMatchObject({ code: "module_not_entitled", field: "treatments" });
  });

  it("rejects duplicate module keys", async () => {
    await expect(
      validateTemplateModules(client, "beauty_salon", [
        { moduleKey: "contacts", enabled: true },
        { moduleKey: "contacts", enabled: false },
      ]),
    ).resolves.toMatchObject({ code: "duplicate_template_module" });
  });

  it("rejects a set with nothing enabled", async () => {
    await expect(
      validateTemplateModules(client, "beauty_salon", [
        { moduleKey: "contacts", enabled: false },
      ]),
    ).resolves.toMatchObject({ code: "no_enabled_template_module" });
  });

  it("accepts a complete compatible set", async () => {
    await expect(
      validateTemplateModules(
        client,
        "beauty_salon",
        BEAUTY_MODULES.map((moduleKey) => ({ moduleKey, enabled: true })),
      ),
    ).resolves.toBeNull();
  });
});
