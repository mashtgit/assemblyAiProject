import type { ModuleStatus } from "../../core/types";
import type { TemplateUiDefinition } from "../types";
import AppointmentsFields from "./AppointmentsFields";
import { autoServiceApi } from "./api";
import { validateFuelTypes, validateMakes } from "./config";
import FuelTypesTab from "./FuelTypesTab";
import MakesTab from "./MakesTab";
import RepairOrdersTab from "./RepairOrdersTab";
import VehiclesSection from "./VehiclesSection";
import VehiclesTab from "./VehiclesTab";
import type { Vehicle } from "./types";

function vehiclesAllowed(modules: ModuleStatus[]): boolean {
  return modules.some((m) => m.key === "vehicles" && m.allowed);
}

export const autoService: TemplateUiDefinition = {
  key: "auto_service",
  label: "Auto service",
  validateConfig: (config) => [...validateMakes(config), ...validateFuelTypes(config)],
  nav: [{ path: "fuel-types", label: "Fuel types" }, { path: "make", label: "Make" }],
  modulePaths: { vehicles: "vehicles", repair_orders: "repair-orders" },
  routes: [
    { path: "fuel-types", component: FuelTypesTab },
    { path: "make", component: MakesTab },
    { path: "vehicles", component: VehiclesTab },
    { path: "repair-orders", component: RepairOrdersTab },
  ],
  contactSections: [VehiclesSection],
  appointments: {
    initialValues: (a) => ({ vehicleId: (a as { vehicleId?: string | null } | null)?.vehicleId ?? "" }),
    FormFields: AppointmentsFields,
    validateSubmit: (ctx) => {
      if (ctx.mode === "move") return null;
      if (!ctx.values.vehicleId) return "Select a vehicle";
      if (!ctx.serviceId) return "Select a service";
      return null;
    },
    canSubmit: (ctx) => ctx.mode === "move" || (Boolean(ctx.values.vehicleId) && Boolean(ctx.serviceId)),
    allowEmptyService: false,
    errorMessages: {
      vehicle_required: "Select a vehicle",
      service_required: "Select a service",
      vehicle_contact_mismatch: "This vehicle does not belong to the selected contact.",
      vehicle_make_not_serviceable: "This vehicle's make is not serviced by the business.",
      vehicle_fuel_not_serviceable: "This vehicle's fuel type is not serviced by the business.",
      vehicle_not_found: "The selected vehicle was not found.",
    },
    list: {
      load: async ({ business, modules }) => {
        if (!vehiclesAllowed(modules)) return { vehicles: [] };
        return autoServiceApi.listVehicles(business.id);
      },
      columns: (data, { modules }) => {
        if (!vehiclesAllowed(modules)) return [];
        const vehicles = (data as { vehicles: Vehicle[] }).vehicles ?? [];
        return [{
          header: "Vehicle",
          render: (appointment) => {
            const vehicle = vehicles.find((v) => v.id === (appointment as { vehicleId?: string | null }).vehicleId);
            return vehicle ? `${vehicle.make} ${vehicle.model}${vehicle.plate ? ` · ${vehicle.plate}` : ""}` : "—";
          },
        }];
      },
    },
  },
};
