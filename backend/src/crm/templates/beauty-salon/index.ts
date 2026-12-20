import type { BusinessStatus } from "../../core/settings/business-config.js";
import { CORE_MODULE_KEYS } from "../../core/settings/business-config.js";
import type { TemplateDefinition } from "../types.js";
import { BEAUTY_SALON_SERVICES } from "./services.js";

function defaultStatuses(): BusinessStatus[] {
  return [
    { key: "booked", label: "Booked", kind: "active" },
    { key: "done", label: "Done", kind: "completed" },
    { key: "cancelled", label: "Cancelled", kind: "cancelled" },
  ];
}

export const BEAUTY_SALON_TEMPLATE: TemplateDefinition = {
  key: "beauty_salon",
  label: "Beauty salon",
  defaultConfig: () => ({
    statuses: defaultStatuses(),
    schedule: {
      daysOff: [],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: {},
      closedDates: [],
    },
  }),
  services: BEAUTY_SALON_SERVICES,
  modules: CORE_MODULE_KEYS,
};
