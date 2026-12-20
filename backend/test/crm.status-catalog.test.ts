import { describe, expect, it } from "vitest";
import type { IndustryKey } from "../src/crm/core/settings/business-config.js";
import { INDUSTRY_TEMPLATES, templateConfig } from "../src/crm/settings/industry-templates.js";
import { ACTIVE_STATUS_KEYS, statusCatalogRows } from "../src/crm/core/settings/status-catalog.js";

describe("status catalog", () => {
  it("maps every template status to an AppointmentStatus row", () => {
    const config = templateConfig("beauty_salon", "UTC");
    expect(statusCatalogRows(config)).toEqual([
      { key: "booked", label: "Booked", kind: "active", isFinal: false, sortOrder: 0 },
      { key: "done", label: "Done", kind: "completed", isFinal: true, sortOrder: 1 },
      { key: "cancelled", label: "Cancelled", kind: "cancelled", isFinal: true, sortOrder: 2 },
    ]);
  });

  it("keeps active status keys equal to the active catalog rows for every industry", () => {
    for (const industry of Object.keys(INDUSTRY_TEMPLATES) as IndustryKey[]) {
      const config = templateConfig(industry, "UTC");
      const rows = statusCatalogRows(config);
      expect(ACTIVE_STATUS_KEYS(config)).toEqual(
        rows.filter((row) => row.kind === "active").map((row) => row.key),
      );
      expect(rows.every((row) => row.isFinal === (row.kind !== "active"))).toBe(true);
    }
  });
});
