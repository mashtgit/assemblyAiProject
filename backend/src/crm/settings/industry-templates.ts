import type { BusinessConfig, BusinessStatus, IndustryKey } from "../core/settings/business-config.js";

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
  auto_service: [
    { name: "Computer diagnostics", durationMinutes: 60 },
    { name: "General inspection", durationMinutes: 45 },
    { name: "Oil & filter change", durationMinutes: 30 },
    { name: "Air & cabin filter change", durationMinutes: 30 },
    { name: "Coolant replacement", durationMinutes: 60 },
    { name: "Spark plug replacement", durationMinutes: 60 },
    { name: "Brake inspection", durationMinutes: 30 },
    { name: "Brake pad replacement", durationMinutes: 90 },
    { name: "Brake disc & pad replacement", durationMinutes: 120 },
    { name: "Brake fluid replacement", durationMinutes: 45 },
    { name: "Chassis inspection", durationMinutes: 45 },
    { name: "Chassis repair", durationMinutes: 120 },
    { name: "Shock absorber replacement", durationMinutes: 120 },
    { name: "Tire replacement", durationMinutes: 45 },
    { name: "Flat tire repair", durationMinutes: 30 },
    { name: "Wheel balancing", durationMinutes: 30 },
    { name: "Wheel alignment", durationMinutes: 60 },
    { name: "Battery replacement", durationMinutes: 30 },
    { name: "Headlight & bulb replacement", durationMinutes: 30 },
    { name: "Electrical diagnostics", durationMinutes: 60 },
    { name: "Electrical repair", durationMinutes: 120 },
    { name: "A/C recharge", durationMinutes: 60 },
    { name: "A/C diagnostics", durationMinutes: 45 },
    { name: "A/C repair", durationMinutes: 120 },
    { name: "Engine diagnostics", durationMinutes: 60 },
    { name: "Engine repair", durationMinutes: 240 },
    { name: "Transmission fluid service", durationMinutes: 90 },
    { name: "Transmission repair", durationMinutes: 240 },
    { name: "Exhaust inspection", durationMinutes: 30 },
    { name: "Exhaust repair", durationMinutes: 90 },
    { name: "Painting estimate", durationMinutes: 30 },
    { name: "Painting", durationMinutes: 480 },
    { name: "Bodywork estimate", durationMinutes: 30 },
    { name: "Bodywork repair", durationMinutes: 480 },
  ],
};

/** Default car makes an auto_service business can service; owner edits them per business. */
export const AUTO_SERVICE_MAKES: string[] = [
  "Toyota",
  "Volkswagen",
  "Ford",
  "Nissan",
  "BMW",
  "Mercedes-Benz",
  "Audi",
  "Chevrolet",
  "Mazda",
  "Subaru",
  "Suzuki",
  "Mitsubishi",
  "Jeep",
  "Chinese Brands",
  "Lexus",
  "Honda",
  "Tesla",
  "Alfa Romeo",
  "Hyundai",
  "Kia",
  "Infiniti",
  "Acura",
  "Land Rover",
  "Porsche",
  "Opel",
  "Peugeot",
  "Renault",
  "Fiat",
  "Volvo",
  "Skoda",
  "Citroen",
  "MINI",
];

const statuses: BusinessStatus[] = [
  { key: "booked", label: "Booked", kind: "active" },
  { key: "done", label: "Done", kind: "completed" },
  { key: "cancelled", label: "Cancelled", kind: "cancelled" },
];

export const INDUSTRY_TEMPLATES: Record<IndustryKey, Omit<BusinessConfig, "timezone">> = {
  beauty_salon: {
    statuses,
    schedule: {
      daysOff: [],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: {},
      closedDates: [],
    },
  },
  auto_service: {
    statuses,
    schedule: {
      daysOff: [],
      hours: { openTime: "08:00", closeTime: "17:00" },
      dayOverrides: {},
      closedDates: [],
    },
    makes: AUTO_SERVICE_MAKES,
  },
};

export function templateConfig(industry: IndustryKey, timezone: string): BusinessConfig {
  return { ...structuredClone(INDUSTRY_TEMPLATES[industry]), timezone };
}
