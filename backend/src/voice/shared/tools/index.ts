// OpenAI nested tool schema, used by the cascade LLM (Gateway or custom).
export const END_CALL_TOOL = {
  type: "function",
  function: {
    name: "end_call",
    description:
      "End the phone call. Call this when the caller says goodbye or the conversation should end per system prompt instructions.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Reason for ending the call" },
        message: { type: "string", description: "Optional goodbye to speak before hanging up" },
      },
    },
  },
} as const;

// CRM tools (Task 9): names must match crm/agent/tools/registry.ts. Business
// scope is never an LLM argument — the trusted context supplies it.
function crmTool(name: string, description: string, properties: Record<string, unknown>, required: string[] = []) {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, ...(required.length ? { required } : {}) },
    },
  };
}

export const CRM_TOOL_SCHEMAS = [
  crmTool("get_business",
    "Get basic information about the business the caller is speaking with, including the car makes it services (auto service).",
    {}),
  crmTool("get_business_hours",
    "Get business working hours and closed dates; use it to answer questions like are you open on Jan 1?",
    {
      date: { type: "string", description: "Single local day in YYYY-MM-DD format" },
      from: { type: "string", description: "Start of a local date range in YYYY-MM-DD format" },
      to: { type: "string", description: "End of a local date range in YYYY-MM-DD format" },
    }),
  crmTool("list_contacts", "Search or list known contacts (clients) of the business.", {
    q: { type: "string", description: "Optional search text matched against contact name or phone" },
  }),
  crmTool("create_contact", "Save a new contact (client) to the business address book.", {
    firstName: { type: "string", description: "Contact's first name (required)" },
    lastName: { type: "string", description: "Contact's last name" },
    phone: { type: "string", description: "Phone number in international format, e.g. +14155550123" },
    note: { type: "string", description: "Optional note about the contact" },
  }, ["firstName", "phone"]),
  crmTool("update_contact", "Update an existing contact (client) profile.", {
    contactId: { type: "string", description: "Contact id to update" },
    firstName: { type: "string", description: "New first name" },
    lastName: { type: "string", description: "New last name" },
    phone: { type: "string", description: "New phone number in international format" },
    note: { type: "string", description: "New note" },
  }, ["contactId"]),
  crmTool("list_services", "List the services offered by the business.", {}),
  crmTool("list_employees",
    "List the business's employees and their availability. available=false means the employee has no assigned services and must not be offered to the customer.",
    {}),
  crmTool("list_slots", "List free appointment slots for an employee on a given day.", {
    day: { type: "string", description: "Day in YYYY-MM-DD format" },
    employeeId: { type: "string", description: "Employee id to check availability for" },
    serviceId: { type: "string", description: "Optional service id; its duration defines the slot length" },
  }, ["day", "employeeId"]),
  crmTool("create_appointment", "Book an appointment for a contact at the given start time. For auto service, vehicleId and serviceId (from list_services) are required and the vehicle make must be serviced by the business.", {
    contactId: { type: "string", description: "Contact id from list_contacts" },
    startsAt: { type: "string", description: "Appointment start as ISO 8601 date-time" },
    endsAt: { type: "string", description: "Appointment end as ISO 8601 date-time; derived from the service duration when omitted" },
    serviceId: { type: "string", description: "Service id from list_services; required for auto service" },
    employeeId: { type: "string", description: "Optional employee id" },
    vehicleId: { type: "string", description: "Vehicle id from get_vehicle/create_vehicle; required for auto service" },
    status: { type: "string", description: "Optional appointment status key; defaults to booked" },
    note: { type: "string", description: "Optional note" },
  }, ["contactId", "startsAt"]),
  crmTool("reschedule_appointment", "Move an existing appointment to a new start time.", {
    appointmentId: { type: "string", description: "Appointment id to reschedule" },
    startsAt: { type: "string", description: "New start as ISO 8601 date-time" },
    endsAt: { type: "string", description: "Optional new end as ISO 8601 date-time; keeps the previous duration when omitted" },
  }, ["appointmentId", "startsAt"]),
  crmTool("cancel_appointment", "Cancel an existing appointment.", {
    appointmentId: { type: "string", description: "Appointment id to cancel" },
  }, ["appointmentId"]),
  crmTool("get_vehicle", "Find business vehicles, optionally by license plate or contact.", {
    plate: { type: "string", description: "License plate to search for" },
    contactId: { type: "string", description: "Optional contact id the vehicle belongs to" },
    vehicleId: { type: "string", description: "Optional exact vehicle id" },
  }),
  crmTool("create_vehicle", "Save a vehicle for a contact (auto service). The make must be one the business services.", {
    contactId: { type: "string", description: "Owner contact id" },
    make: { type: "string", description: "Car make, e.g. Toyota" },
    model: { type: "string", description: "Car model" },
    plate: { type: "string", description: "Optional license plate" },
  }, ["contactId", "make", "model"]),
  crmTool("update_vehicle", "Update an existing vehicle (auto service).", {
    vehicleId: { type: "string", description: "Vehicle id to update" },
    contactId: { type: "string", description: "New owner contact id" },
    make: { type: "string", description: "New car make (must be serviced by the business)" },
    model: { type: "string", description: "New car model" },
    plate: { type: "string", description: "New license plate" },
  }, ["vehicleId"]),
];
