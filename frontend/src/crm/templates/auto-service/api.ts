import { businessPath, enc, request, send, withQuery } from "../../core/api";
import type { RepairOrder, Vehicle } from "./types";

type VehicleData = { contactId: string; make: string; model: string; fuel: string | null; plate?: string | null };
type RepairOrderData = {
  contactId: string;
  vehicleId: string;
  number: string;
  status?: string;
  appointmentId?: string | null;
  complaint?: string | null;
  workSummary?: string | null;
};

export const autoServiceApi = {
  listVehicles: (businessId: string, contactId?: string) =>
    request<{ vehicles: Vehicle[] }>(withQuery(`${businessPath(businessId)}/vehicles`, { contactId })),
  createVehicle: (businessId: string, data: VehicleData) =>
    request<{ vehicle: Vehicle }>(`${businessPath(businessId)}/vehicles`, send("POST", data)),
  updateVehicle: (businessId: string, id: string, data: Partial<VehicleData>) =>
    request<{ vehicle: Vehicle }>(`${businessPath(businessId)}/vehicles/${enc(id)}`, send("PUT", data)),
  deleteVehicle: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/vehicles/${enc(id)}`, { method: "DELETE" }),

  listRepairOrders: (businessId: string, contactId?: string) =>
    request<{ repairOrders: RepairOrder[] }>(withQuery(`${businessPath(businessId)}/repair-orders`, { contactId })),
  createRepairOrder: (businessId: string, data: RepairOrderData) =>
    request<{ repairOrder: RepairOrder }>(`${businessPath(businessId)}/repair-orders`, send("POST", data)),
  updateRepairOrder: (businessId: string, id: string, data: Partial<RepairOrderData>) =>
    request<{ repairOrder: RepairOrder }>(`${businessPath(businessId)}/repair-orders/${enc(id)}`, send("PUT", data)),
  deleteRepairOrder: (businessId: string, id: string) =>
    request<{ ok: true }>(`${businessPath(businessId)}/repair-orders/${enc(id)}`, { method: "DELETE" }),
};
