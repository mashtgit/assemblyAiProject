import type { ModuleAction, ModuleKey } from "../../services/authorization.js";

export const CRM_TOOL_NAMES = [
  "get_business",
  "get_business_hours",
  "list_contacts",
  "create_contact",
  "update_contact",
  "list_services",
  "list_employees",
  "list_slots",
  "create_appointment",
  "reschedule_appointment",
  "cancel_appointment",
  "get_vehicle",
  "create_vehicle",
  "update_vehicle",
] as const;

export type CrmToolName = (typeof CRM_TOOL_NAMES)[number];

/** Tool -> module gate. `get_business` has no module gate; its scope still comes from the trusted context. */
export const CRM_TOOL_MODULES: Record<CrmToolName, ModuleKey | null> = {
  get_business: null,
  get_business_hours: null,
  list_contacts: "contacts",
  create_contact: "contacts",
  update_contact: "contacts",
  list_services: "services",
  list_employees: "staff",
  list_slots: "appointments",
  create_appointment: "appointments",
  reschedule_appointment: "appointments",
  cancel_appointment: "appointments",
  get_vehicle: "vehicles",
  create_vehicle: "vehicles",
  update_vehicle: "vehicles",
};

export const CRM_TOOL_ACTIONS: Record<CrmToolName, ModuleAction> = {
  get_business: "read",
  get_business_hours: "read",
  list_contacts: "read",
  create_contact: "write",
  update_contact: "write",
  list_services: "read",
  list_employees: "read",
  list_slots: "read",
  create_appointment: "write",
  reschedule_appointment: "write",
  cancel_appointment: "write",
  get_vehicle: "read",
  create_vehicle: "write",
  update_vehicle: "write",
};

export function isCrmTool(name: string): name is CrmToolName {
  return (CRM_TOOL_NAMES as readonly string[]).includes(name);
}
