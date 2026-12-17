import type { BusinessConfig, BusinessStatus, IndustryKey } from "./business-config.js";

export const INDUSTRIES: IndustryKey[] = ["beauty_salon", "auto_service"];

/** Услуги, с которыми новый бизнес стартует из коробки (создаются в applyTemplate, не в config). */
export const INDUSTRY_SERVICES: Record<IndustryKey, Array<{ name: string; durationMinutes: number }>> = {
  beauty_salon: [
    { name: "Women's haircut", durationMinutes: 60 },
    { name: "Men's haircut", durationMinutes: 30 },
    { name: "Blow-dry & styling", durationMinutes: 45 },
    { name: "Root coloring", durationMinutes: 90 },
    { name: "Full hair coloring", durationMinutes: 120 },
    { name: "Manicure", durationMinutes: 45 },
    { name: "Gel manicure", durationMinutes: 60 },
    { name: "Pedicure", durationMinutes: 60 },
    { name: "Eyebrow shaping", durationMinutes: 30 },
  ],
  auto_service: [],
};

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
  },
};

export function templateConfig(industry: IndustryKey, timezone: string): BusinessConfig {
  return { ...structuredClone(INDUSTRY_TEMPLATES[industry]), timezone };
}
