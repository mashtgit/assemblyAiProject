export type StatusKind = "active" | "completed" | "cancelled";
export type BusinessStatus = { key: string; label: string; kind: StatusKind };
export type DayRange = { start: string; end: string }; // "HH:MM"
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
/** Local wall-clock "HH:MM" in the business timezone. */
export type DayHours = { openTime: string; closeTime: string; breakStart?: string; breakEnd?: string };
/** Inclusive local date range "YYYY-MM-DD" (no timezone conversion). */
export type ClosedDate = { dateFrom: string; dateTo: string; note?: string };
export type Schedule = {
  daysOff: Weekday[];
  hours: DayHours;
  dayOverrides: Partial<Record<Weekday, DayHours>>;
  closedDates: ClosedDate[];
};
export type BusinessConfig = {
  timezone: string; // IANA
  statuses: BusinessStatus[];
  schedule: Schedule;
};
export type IndustryKey = "beauty_salon" | "auto_service";

export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
