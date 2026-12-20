export function dayKey(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(iso));
  const values: Record<string, string> = {};
  for (const part of parts) values[part.type] = part.value;
  return `${values.year}-${values.month}-${values.day}`;
}

export function formatSlotLabel(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const wallAsUtc = Date.UTC(
    value("year"), value("month") - 1, value("day"),
    value("hour"), value("minute"), value("second"),
  );
  return wallAsUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** UTC instant → "YYYY-MM-DDTHH:mm" wall time in the zone (for datetime-local inputs). */
export function isoToLocalInputValue(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const value = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}:${value("minute")}`;
}

/**
 * datetime-local input value → ISO instant in the zone. When the value is
 * unchanged from the original instant's wall time, the original instant is
 * returned verbatim so seconds/milliseconds survive an edit round-trip.
 */
export function inputValueToIso(value: string, timeZone: string, originalIso?: string | null): string | null {
  if (!value) return null;
  if (originalIso && value === isoToLocalInputValue(originalIso, timeZone)) return originalIso;
  return zonedDateTimeToIso(value, timeZone);
}

export function zonedDateTimeToIso(value: string, timeZone: string): string {
  const [date, time] = value.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const firstOffset = zoneOffsetMs(new Date(guess), timeZone);
  const resolved = guess - firstOffset;
  // The initial guess can sit on the other side of a DST transition.
  const offset = zoneOffsetMs(new Date(resolved), timeZone);
  return new Date(offset === firstOffset ? resolved : guess - offset).toISOString();
}
