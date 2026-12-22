import type { Appointment, BusinessConfig } from "../../core/types";

export interface Vehicle {
  id: string;
  businessId: string;
  contactId: string;
  make: string;
  model: string;
  fuel: string | null;
  plate: string | null;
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

export type AutoServiceAppointment = Appointment & { vehicleId: string | null };

export type AutoServiceConfig = BusinessConfig & { makes?: string[]; fuelTypes?: string[] };
