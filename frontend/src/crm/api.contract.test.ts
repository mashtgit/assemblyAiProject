import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { crmApi } from "./api";
import type { BusinessConfig } from "./types";

// Canonical CRM API contract (v1). The JSON block below is the committed
// snapshot: update it only together with an intentional, recorded contract delta.
const snapshotPath = fileURLToPath(
  new URL("../../../docs/crm-api-contract-v1.md", import.meta.url),
);

function loadSnapshot(): Record<string, string> {
  const doc = readFileSync(snapshotPath, "utf8");
  const match = doc.match(/```json\n([\s\S]*?)```/);
  if (!match) throw new Error("crm-api-contract-v1.md: JSON snapshot block not found");
  return JSON.parse(match[1]) as Record<string, string>;
}

const captured: Record<string, string> = {};
let lastRequest = "";

vi.stubGlobal(
  "fetch",
  vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    lastRequest = `${init?.method ?? "GET"} ${String(input)}`;
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
    } as unknown as Response;
  }),
);

async function call<K extends keyof typeof crmApi>(
  name: K,
  fn: () => Promise<unknown>,
): Promise<void> {
  lastRequest = "";
  await fn();
  captured[name] = lastRequest;
}

async function invokeAll(): Promise<void> {
  await call("listBusinesses", () => crmApi.listBusinesses());
  await call("listTemplates", () => crmApi.listTemplates());
  await call("createBusiness", () => crmApi.createBusiness({ name: "N", industry: "beauty_salon" }));
  await call("updateBusiness", () => crmApi.updateBusiness("b1", { name: "N" }));
  await call("updateConfig", () => crmApi.updateConfig("b1", {} as BusinessConfig));
  await call("deleteBusiness", () => crmApi.deleteBusiness("b1"));
  await call("listModules", () => crmApi.listModules("b1"));
  await call("listBusinessAgents", () => crmApi.listBusinessAgents("b1"));
  await call("assignAgent", () => crmApi.assignAgent("b1", "a1", true));
  await call("listContacts", () => crmApi.listContacts("b1", "q"));
  await call("createContact", () => crmApi.createContact("b1", { name: "C", phone: "+1" }));
  await call("updateContact", () => crmApi.updateContact("b1", "c1", { name: "C" }));
  await call("deleteContact", () => crmApi.deleteContact("b1", "c1"));
  await call("listEmployees", () => crmApi.listEmployees("b1"));
  await call("createEmployee", () => crmApi.createEmployee("b1", { name: "E" }));
  await call("updateEmployee", () => crmApi.updateEmployee("b1", "e1", { name: "E" }));
  await call("deleteEmployee", () => crmApi.deleteEmployee("b1", "e1"));
  await call("listServices", () => crmApi.listServices("b1"));
  await call("createService", () => crmApi.createService("b1", { name: "S", durationMinutes: 30 }));
  await call("updateService", () => crmApi.updateService("b1", "s1", { name: "S" }));
  await call("deleteService", () => crmApi.deleteService("b1", "s1"));
  await call("listVehicles", () => crmApi.listVehicles("b1", "ct1"));
  await call("createVehicle", () =>
    crmApi.createVehicle("b1", { contactId: "ct1", make: "M", model: "X" }),
  );
  await call("updateVehicle", () => crmApi.updateVehicle("b1", "v1", { make: "M" }));
  await call("deleteVehicle", () => crmApi.deleteVehicle("b1", "v1"));
  await call("listTreatments", () => crmApi.listTreatments("b1", "ct1"));
  await call("createTreatment", () => crmApi.createTreatment("b1", { contactId: "ct1" }));
  await call("updateTreatment", () => crmApi.updateTreatment("b1", "tr1", { notes: "n" }));
  await call("deleteTreatment", () => crmApi.deleteTreatment("b1", "tr1"));
  await call("listRepairOrders", () => crmApi.listRepairOrders("b1", "ct1"));
  await call("createRepairOrder", () =>
    crmApi.createRepairOrder("b1", { contactId: "ct1", vehicleId: "v1", number: "N1" }),
  );
  await call("updateRepairOrder", () => crmApi.updateRepairOrder("b1", "ro1", { status: "done" }));
  await call("deleteRepairOrder", () => crmApi.deleteRepairOrder("b1", "ro1"));
  await call("listAppointments", () => crmApi.listAppointments("b1", { status: "booked" }));
  await call("createAppointment", () =>
    crmApi.createAppointment("b1", {
      contactId: "ct1",
      status: "booked",
      startsAt: "2026-12-09T10:00:00.000Z",
      endsAt: "2026-12-09T11:00:00.000Z",
    }),
  );
  await call("updateAppointment", () => crmApi.updateAppointment("b1", "ap1", { status: "booked" }));
  await call("deleteAppointment", () => crmApi.deleteAppointment("b1", "ap1"));
  await call("listSlots", () => crmApi.listSlots("b1", "2026-12-09", "e1"));
  await call("getJournal", () => crmApi.getJournal("b1", 7));
}

describe("crmApi contract v1", () => {
  it("exposes exactly the 39 committed method names", async () => {
    const snapshot = loadSnapshot();
    await invokeAll();
    expect(Object.keys(snapshot)).toHaveLength(39);
    expect(Object.keys(crmApi).sort()).toEqual(Object.keys(snapshot).sort());
  });

  it("calls exactly the committed path for every method", async () => {
    const snapshot = loadSnapshot();
    await invokeAll();
    for (const [name, expected] of Object.entries(snapshot)) {
      expect(captured[name], `path for ${name}`).toBe(expected);
    }
  });
});
