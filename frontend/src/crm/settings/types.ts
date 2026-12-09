export type StatusKind = "active" | "completed" | "cancelled";
export type BusinessStatus = { key: string; label: string; kind: StatusKind };
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type DayRange = { start: string; end: string };
export type BusinessConfig = {
  timezone: string;
  statuses: BusinessStatus[];
  workingHours: Record<Weekday, DayRange[]>;
  modules: { vehicles: boolean };
};
