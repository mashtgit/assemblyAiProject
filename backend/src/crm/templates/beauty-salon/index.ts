import type { BusinessStatus } from "../../core/settings/business-config.js";
import { CORE_MODULE_KEYS } from "../../core/settings/business-config.js";
import type { TemplateDefinition } from "../types.js";

/** Услуги, с которыми новый beauty_salon бизнес стартует из коробки. */
const SERVICES: readonly { name: string; durationMinutes: number }[] = [
  { name: "Women's haircut", durationMinutes: 60 },
  { name: "Men's haircut", durationMinutes: 30 },
  { name: "Blow-dry & styling", durationMinutes: 45 },
  { name: "Root coloring", durationMinutes: 90 },
  { name: "Full hair coloring", durationMinutes: 120 },
  { name: "Manicure", durationMinutes: 45 },
  { name: "Gel manicure", durationMinutes: 60 },
  { name: "Pedicure", durationMinutes: 60 },
  { name: "Eyebrow shaping", durationMinutes: 30 },
];

function defaultStatuses(): BusinessStatus[] {
  return [
    { key: "booked", label: "Booked", kind: "active" },
    { key: "done", label: "Done", kind: "completed" },
    { key: "cancelled", label: "Cancelled", kind: "cancelled" },
  ];
}

export const BEAUTY_SALON_TEMPLATE: TemplateDefinition = {
  key: "beauty_salon",
  label: "Beauty salon",
  defaultConfig: () => ({
    statuses: defaultStatuses(),
    schedule: {
      daysOff: [],
      hours: { openTime: "09:00", closeTime: "18:00" },
      dayOverrides: {},
      closedDates: [],
    },
  }),
  services: SERVICES,
  modules: CORE_MODULE_KEYS,
};
