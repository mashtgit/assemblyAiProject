import { describe, expect, it } from "vitest";
import { eligibleEmployees, serviceIdsOf } from "./employee-filter";
import type { Employee } from "./types";

const emp = (id: string, serviceIds: string[]): Employee => ({
  id, businessId: "b1", name: id, specialization: null,
  services: serviceIds.map((serviceId) => ({ serviceId })),
  createdAt: "", updatedAt: "",
});

describe("serviceIdsOf", () => {
  it("reads ids from the services links", () => {
    expect(serviceIdsOf(emp("e", ["s1", "s2"]))).toEqual(["s1", "s2"]);
  });
});

describe("eligibleEmployees", () => {
  const all = [emp("unbound", []), emp("manicurist", ["s1"]), emp("hairdresser", ["s2"])];

  it("hides unavailable (unbound) employees when no service is selected", () => {
    expect(eligibleEmployees(all, "").map((e) => e.id)).toEqual(["manicurist", "hairdresser"]);
  });
  it("keeps only employees bound to the selected service", () => {
    expect(eligibleEmployees(all, "s1").map((e) => e.id)).toEqual(["manicurist"]);
  });
  it("never returns an unbound (not available) employee", () => {
    expect(eligibleEmployees(all, "s2").map((e) => e.id)).toEqual(["hairdresser"]);
    expect(eligibleEmployees(all, "").some((e) => e.id === "unbound")).toBe(false);
  });
});
