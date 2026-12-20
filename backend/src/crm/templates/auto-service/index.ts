import type { BusinessStatus } from "../../core/settings/business-config.js";
import { CORE_MODULE_KEYS } from "../../core/settings/business-config.js";
import type { TemplateDefinition } from "../types.js";
import { autoAppointmentHooks } from "./appointment-hooks.js";
import { AUTO_SERVICE_MAKES, readMakes, validateAutoServiceConfig } from "./config.js";
import { AUTO_SERVICE_SERVICES } from "./services.js";

function defaultStatuses(): BusinessStatus[] {
  return [
    { key: "booked", label: "Booked", kind: "active" },
    { key: "done", label: "Done", kind: "completed" },
    { key: "cancelled", label: "Cancelled", kind: "cancelled" },
  ];
}

export const AUTO_SERVICE_TEMPLATE: TemplateDefinition = {
  key: "auto_service",
  label: "Auto service",
  defaultConfig: () => ({
    statuses: defaultStatuses(),
    schedule: {
      daysOff: [],
      hours: { openTime: "08:00", closeTime: "17:00" },
      dayOverrides: {},
      closedDates: [],
    },
    makes: [...AUTO_SERVICE_MAKES],
  }),
  services: AUTO_SERVICE_SERVICES,
  modules: [...CORE_MODULE_KEYS, "vehicles", "repair_orders"],
  validateConfig: validateAutoServiceConfig,
  businessInfo: ({ config }) => ({ makes: readMakes(config) ?? [] }),
  appointments: autoAppointmentHooks,
};
