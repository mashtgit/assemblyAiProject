import type { BusinessConfig, BusinessStatus, IndustryKey } from "./business-config.js";

export const INDUSTRIES: IndustryKey[] = ["beauty_salon", "auto_service"];

const statuses: BusinessStatus[] = [
  { key: "booked", label: "Booked", kind: "active" },
  { key: "done", label: "Done", kind: "completed" },
  { key: "cancelled", label: "Cancelled", kind: "cancelled" },
];

export const INDUSTRY_TEMPLATES: Record<IndustryKey, Omit<BusinessConfig, "timezone">> = {
  beauty_salon: {
    statuses,
    workingHours: {
      mon: [{ start: "09:00", end: "18:00" }],
      tue: [{ start: "09:00", end: "18:00" }],
      wed: [{ start: "09:00", end: "18:00" }],
      thu: [{ start: "09:00", end: "18:00" }],
      fri: [{ start: "09:00", end: "18:00" }],
      sat: [{ start: "10:00", end: "15:00" }],
      sun: [],
    },
    modules: { vehicles: false },
  },
  auto_service: {
    statuses,
    workingHours: {
      mon: [{ start: "08:00", end: "17:00" }],
      tue: [{ start: "08:00", end: "17:00" }],
      wed: [{ start: "08:00", end: "17:00" }],
      thu: [{ start: "08:00", end: "17:00" }],
      fri: [{ start: "08:00", end: "17:00" }],
      sat: [{ start: "09:00", end: "13:00" }],
      sun: [],
    },
    modules: { vehicles: true },
  },
};

export function templateConfig(industry: IndustryKey, timezone: string): BusinessConfig {
  return { ...structuredClone(INDUSTRY_TEMPLATES[industry]), timezone };
}
