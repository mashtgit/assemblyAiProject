import type { DayRange } from "../crm/templates/index.js";

export type Slot = { startsAt: string; endsAt: string };

function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const wallAsUtc = Date.UTC(
    value("year"), value("month") - 1, value("day"),
    value("hour"), value("minute"), value("second"),
  );
  return wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

export function zonedWallToUtc(dateStr: string, timeHHMM: string, timeZone: string): Date {
  const [year, month, day] = dateStr.split("-").map(Number);
  const [hour, minute] = timeHHMM.split(":").map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const firstOffset = zoneOffsetMs(new Date(guess), timeZone);
  const resolved = guess - firstOffset;
  // Re-check at the resolved instant: the guess may sit on the other side of a DST switch.
  const offset = zoneOffsetMs(new Date(resolved), timeZone);
  return new Date(offset === firstOffset ? resolved : guess - offset);
}

export function addDays(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function shiftTime(time: string, minutes: number): string {
  const [hour, minute] = time.split(":").map(Number);
  const total = hour * 60 + minute + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function computeFreeSlots({
  day, workingHours, busy, durationMinutes, stepMinutes = 15, timeZone = "UTC",
}: {
  day: string;
  workingHours: DayRange[];
  busy: { startsAt: Date; endsAt: Date }[];
  durationMinutes: number;
  stepMinutes?: number;
  timeZone?: string;
}): Slot[] {
  const slots: Slot[] = [];
  for (const range of workingHours) {
    const [startHour, startMinute] = range.start.split(":").map(Number);
    const [endHour, endMinute] = range.end.split(":").map(Number);
    const windowStart = startHour * 60 + startMinute;
    const windowEnd = endHour * 60 + endMinute;
    for (let offset = 0; windowStart + offset + durationMinutes <= windowEnd; offset += stepMinutes) {
      const startsAt = zonedWallToUtc(day, shiftTime(range.start, offset), timeZone);
      const endsAt = zonedWallToUtc(day, shiftTime(range.start, offset + durationMinutes), timeZone);
      // Touching a busy window counts as occupied.
      if (busy.some((b) => startsAt <= b.endsAt && endsAt >= b.startsAt)) continue;
      slots.push({ startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() });
    }
  }
  return slots;
}
