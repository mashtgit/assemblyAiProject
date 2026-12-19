export type StatusKind = "active" | "completed" | "cancelled";
export type BusinessStatus = { key: string; label: string; kind: StatusKind };
export type DayRange = { start: string; end: string }; // "HH:MM"
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
/** Local wall-clock "HH:MM" in the business timezone. */
export type DayHours = { openTime: string; closeTime: string; breakStart?: string; breakEnd?: string };
/** Local date "YYYY-MM-DD" the business is closed on (no timezone conversion). */
export type ClosedDate = { date: string; note?: string };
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
  /** auto_service only: car makes the business can service (absent = unrestricted). */
  makes?: string[];
};
export type IndustryKey = "beauty_salon" | "auto_service";

export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
