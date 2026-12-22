import { describe, expect, it } from "vitest";
import { coreToolDefinitions } from "../src/crm/core/agent/tools/core-tools.js";
import { listCrmTools } from "../src/crm/core/agent/tools/registry.js";
import { CRM_TOOL_SCHEMAS } from "../src/voice/shared/tools/index.js";

const NAMES = [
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
];

/** The existing voice schema wording/parameter sets, preserved verbatim. */
const EXPECTED: Record<string, { description: string; properties: Record<string, unknown>; required?: string[] }> = {
  get_business: {
    description:
      "Get basic information about the business the caller is speaking with, including the car makes and fuel types it services (auto service).",
    properties: {},
  },
  get_business_hours: {
    description:
      "Get business working hours and closed dates; use it to answer questions like are you open on Jan 1?",
    properties: {
      date: { type: "string", description: "Single local day in YYYY-MM-DD format" },
      from: { type: "string", description: "Start of a local date range in YYYY-MM-DD format" },
      to: { type: "string", description: "End of a local date range in YYYY-MM-DD format" },
    },
  },
  list_contacts: {
    description: "Search or list known contacts (clients) of the business.",
    properties: {
      q: { type: "string", description: "Optional search text matched against contact name or phone" },
    },
  },
  create_contact: {
    description: "Save a new contact (client) to the business address book.",
    properties: {
      firstName: { type: "string", description: "Contact's first name (required)" },
      lastName: { type: "string", description: "Contact's last name" },
      phone: { type: "string", description: "Phone number in international format, e.g. +14155550123" },
      note: { type: "string", description: "Optional note about the contact" },
    },
    required: ["firstName", "phone"],
  },
  update_contact: {
    description: "Update an existing contact (client) profile.",
    properties: {
      contactId: { type: "string", description: "Contact id to update" },
      firstName: { type: "string", description: "New first name" },
      lastName: { type: "string", description: "New last name" },
      phone: { type: "string", description: "New phone number in international format" },
      note: { type: "string", description: "New note" },
    },
    required: ["contactId"],
  },
  list_services: {
    description: "List the services offered by the business.",
    properties: {},
  },
  list_employees: {
    description:
      "List the business's employees and their availability. available=false means the employee has no assigned services and must not be offered to the customer.",
    properties: {},
  },
  list_slots: {
    description: "List free appointment slots for an employee on a given day.",
    properties: {
      day: { type: "string", description: "Day in YYYY-MM-DD format" },
      employeeId: { type: "string", description: "Employee id to check availability for" },
      serviceId: { type: "string", description: "Optional service id; its duration defines the slot length" },
    },
    required: ["day", "employeeId"],
  },
  create_appointment: {
    description:
      "Book an appointment for a contact at the given start time. For auto service, vehicleId and serviceId (from list_services) are required and the vehicle make and fuel type must be serviced by the business.",
    properties: {
      contactId: { type: "string", description: "Contact id from list_contacts" },
      startsAt: { type: "string", description: "Appointment start as ISO 8601 date-time" },
      endsAt: {
        type: "string",
        description: "Appointment end as ISO 8601 date-time; derived from the service duration when omitted",
      },
      serviceId: { type: "string", description: "Service id from list_services; required for auto service" },
      employeeId: { type: "string", description: "Optional employee id" },
      vehicleId: { type: "string", description: "Vehicle id from get_vehicle/create_vehicle; required for auto service" },
      status: { type: "string", description: "Optional appointment status key; defaults to booked" },
      note: { type: "string", description: "Optional note" },
    },
    required: ["contactId", "startsAt"],
  },
  reschedule_appointment: {
    description: "Move an existing appointment to a new start time.",
    properties: {
      appointmentId: { type: "string", description: "Appointment id to reschedule" },
      startsAt: { type: "string", description: "New start as ISO 8601 date-time" },
      endsAt: {
        type: "string",
        description: "Optional new end as ISO 8601 date-time; keeps the previous duration when omitted",
      },
    },
    required: ["appointmentId", "startsAt"],
  },
  cancel_appointment: {
    description: "Cancel an existing appointment.",
    properties: {
      appointmentId: { type: "string", description: "Appointment id to cancel" },
    },
    required: ["appointmentId"],
  },
  get_vehicle: {
    description: "Find business vehicles, optionally by license plate or contact.",
    properties: {
      plate: { type: "string", description: "License plate to search for" },
      contactId: { type: "string", description: "Optional contact id the vehicle belongs to" },
      vehicleId: { type: "string", description: "Optional exact vehicle id" },
    },
  },
  create_vehicle: {
    description: "Save a vehicle for a contact (auto service). The make and fuel type must be ones the business services.",
    properties: {
      contactId: { type: "string", description: "Owner contact id" },
      make: { type: "string", description: "Car make, e.g. Toyota" },
      model: { type: "string", description: "Car model" },
      fuel: { type: "string", description: "Fuel type, e.g. Gasoline" },
      plate: { type: "string", description: "Optional license plate" },
    },
    required: ["contactId", "make", "model", "fuel"],
  },
  update_vehicle: {
    description: "Update an existing vehicle (auto service).",
    properties: {
      vehicleId: { type: "string", description: "Vehicle id to update" },
      contactId: { type: "string", description: "New owner contact id" },
      make: { type: "string", description: "New car make (must be serviced by the business)" },
      model: { type: "string", description: "New car model" },
      fuel: { type: "string", description: "New fuel type (must be serviced by the business)" },
      plate: { type: "string", description: "New license plate" },
    },
    required: ["vehicleId"],
  },
};

describe("CRM tool schemas (composed from core + templates)", () => {
  it("exposes the existing 14 tool names in order", () => {
    expect(CRM_TOOL_SCHEMAS.map((s) => s.function.name)).toEqual(NAMES);
  });

  it("derives one schema per composed definition, in the same order", () => {
    expect(listCrmTools().map((t) => t.name)).toEqual(NAMES);
    expect(CRM_TOOL_SCHEMAS).toHaveLength(NAMES.length);
  });

  it("keeps create_appointment auto wording and an optional vehicleId", () => {
    const schema = CRM_TOOL_SCHEMAS.find((s) => s.function.name === "create_appointment")!;
    expect(schema.function.description).toBe(EXPECTED.create_appointment.description);
    expect(schema.function.parameters.properties).toHaveProperty("vehicleId");
    expect(schema.function.parameters.required).toEqual(["contactId", "startsAt"]);
  });

  it("mentions the car makes in the get_business description", () => {
    const schema = CRM_TOOL_SCHEMAS.find((s) => s.function.name === "get_business")!;
    expect(schema.function.description).toContain("car makes and fuel types it services");
  });

  it("matches the existing parameter sets for every tool", () => {
    for (const [name, expected] of Object.entries(EXPECTED)) {
      const schema = CRM_TOOL_SCHEMAS.find((s) => s.function.name === name);
      expect(schema, name).toBeDefined();
      expect(schema!.function.description, name).toBe(expected.description);
      expect(schema!.function.parameters.properties, name).toEqual(expected.properties);
      expect(schema!.function.parameters.required ?? [], name).toEqual(expected.required ?? []);
    }
  });

  it("keeps the core create_appointment neutral and without vehicleId", () => {
    const core = coreToolDefinitions.find((t) => t.name === "create_appointment")!;
    expect(core.description).toBe("Book an appointment for a contact at the given start time.");
    expect(core.parameters).not.toHaveProperty("vehicleId");
  });
});
