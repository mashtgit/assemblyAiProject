export type IndustryKey = "beauty_salon" | "auto_service";

// Config types live in ./settings/types; re-exported here so existing imports stay valid.
import type { BusinessConfig } from "./settings/types";
export type {
  StatusKind,
  BusinessStatus,
  Weekday,
  DayRange,
  BusinessConfig,
} from "./settings/types";

export interface Business {
  id: string;
  name: string;
  industry: IndustryKey;
  config: BusinessConfig;
  createdAt: string;
  updatedAt: string;
}

export interface Contact {
  id: string;
  businessId: string;
  name: string;
  phone: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Employee {
  id: string;
  businessId: string;
  name: string;
  specialization: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Service {
  id: string;
  businessId: string;
  name: string;
  durationMinutes: number;
  createdAt: string;
  updatedAt: string;
}

export interface Vehicle {
  id: string;
  businessId: string;
  contactId: string;
  make: string;
  model: string;
  plate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TreatmentRecord {
  id: string;
  businessId: string;
  contactId: string;
  appointmentId: string | null;
  employeeId: string | null;
  serviceId: string | null;
  notes: string | null;
  performedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RepairOrder {
  id: string;
  businessId: string;
  contactId: string;
  vehicleId: string;
  appointmentId: string | null;
  number: string;
  status: string;
  complaint: string | null;
  workSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Appointment {
  id: string;
  businessId: string;
  contactId: string;
  employeeId: string | null;
  serviceId: string | null;
  vehicleId: string | null;
  status: string;
  startsAt: string;
  endsAt: string;
  source: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export type Slot = { startsAt: string; endsAt: string };

export type JournalEvent = {
  id: string;
  type: "call" | "appointment";
  at: string;
  title: string;
  subtitle: string | null;
  meta?: {
    status?: string | null;
    direction?: string;
    durationSeconds?: number | null;
    employee?: string | null;
    service?: string | null;
  };
};

export type CrmAgent = {
  id: string;
  name: string;
  businessId: string | null;
  direction?: string;
  status?: string;
};
