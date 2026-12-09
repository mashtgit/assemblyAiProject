export type StatusKind = "active" | "completed" | "cancelled";
export type BusinessStatus = { key: string; label: string; kind: StatusKind };
export type DayRange = { start: string; end: string }; // "HH:MM"
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type BusinessConfig = {
  timezone: string; // IANA
  statuses: BusinessStatus[];
  workingHours: Record<Weekday, DayRange[]>;
  modules: { vehicles: boolean };
};
export type IndustryKey = "beauty_salon" | "auto_service";

export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
