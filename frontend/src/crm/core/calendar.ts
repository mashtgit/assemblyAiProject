import type { Weekday } from "./settings/types";

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Day cells for one month ("YYYY-MM"), Monday-first; null pads the leading gap. */
export function monthDays(month: string): (string | null)[] {
  const [year, mon] = month.split("-").map(Number);
  const startsOn = (new Date(Date.UTC(year, mon - 1, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const cells: (string | null)[] = Array(startsOn).fill(null);
  for (let day = 1; day <= count; day += 1) cells.push(`${year}-${pad2(mon)}-${pad2(day)}`);
  return cells;
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, mon - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`;
}

const WEEKDAY_KEYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Weekday key for a local "YYYY-MM-DD" date. */
export function weekdayOf(date: string): Weekday {
  const [year, month, day] = date.split("-").map(Number);
  return WEEKDAY_KEYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}
