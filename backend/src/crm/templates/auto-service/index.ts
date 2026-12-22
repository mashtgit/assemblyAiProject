import type { BusinessStatus } from "../../core/settings/business-config.js";
import { CORE_MODULE_KEYS } from "../../core/settings/business-config.js";
import type { TemplateDefinition } from "../types.js";
import { autoServiceAgentTools } from "./agent-tools.js";
import { autoAppointmentHooks } from "./appointment-hooks.js";
import { cleanupAfterAppointments, cleanupBeforeAppointments } from "./cleanup.js";
import { readFuelTypes, readMakes, validateAutoServiceConfig } from "./config.js";
import { AUTO_SERVICE_FUEL_TYPES } from "./fuel.js";
import { AUTO_SERVICE_MAKES } from "./make.js";
import { repairOrdersRoutes } from "./routes/repair-orders.routes.js";
import { vehiclesRoutes } from "./routes/vehicles.routes.js";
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
    fuelTypes: [...AUTO_SERVICE_FUEL_TYPES],
  }),
  services: AUTO_SERVICE_SERVICES,
  modules: [...CORE_MODULE_KEYS, "vehicles", "repair_orders"],
  routes: [vehiclesRoutes, repairOrdersRoutes],
  cleanupBeforeAppointments,
  cleanupAfterAppointments,
  validateConfig: validateAutoServiceConfig,
  businessInfo: ({ config }) => ({ makes: readMakes(config) ?? [], fuelTypes: readFuelTypes(config) ?? [] }),
  agentTools: autoServiceAgentTools,
  extendAgentTools: {
    get_business: {
      descriptionSuffix: ", including the car makes and fuel types it services (auto service).",
    },
    create_appointment: {
      descriptionSuffix:
        " For auto service, vehicleId and serviceId (from list_services) are required and the vehicle make and fuel type must be serviced by the business.",
      parameters: {
        vehicleId: { type: "string", description: "Vehicle id from get_vehicle/create_vehicle; required for auto service" },
      },
    },
  },
  appointments: autoAppointmentHooks,
};
