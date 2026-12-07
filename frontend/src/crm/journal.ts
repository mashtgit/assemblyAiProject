import { dayKey } from "./time";
import type { JournalEvent, StatusKind } from "./types";

const DEFAULT_STATUS_KINDS: Record<string, StatusKind> = {
  done: "completed",
  cancelled: "cancelled",
};

export function groupByDay(
  events: JournalEvent[],
  timeZone: string,
): { day: string; events: JournalEvent[] }[] {
  const groups = new Map<string, JournalEvent[]>();
  for (const event of events) {
    const day = dayKey(event.at, timeZone);
    const group = groups.get(day);
    if (group) group.push(event);
    else groups.set(day, [event]);
  }
  return Array.from(groups, ([day, dayEvents]) => ({ day, events: dayEvents }));
}

export function summarize(
  events: JournalEvent[],
  statusKinds?: Record<string, StatusKind>,
): { calls: number; appointments: number; completed: number; cancelled: number } {
  const summary = { calls: 0, appointments: 0, completed: 0, cancelled: 0 };
  const kinds = statusKinds ?? DEFAULT_STATUS_KINDS;
  for (const event of events) {
    if (event.type === "call") {
      summary.calls += 1;
      continue;
    }
    summary.appointments += 1;
    const status = event.meta?.status;
    const kind = status ? kinds[status] : undefined;
    if (kind === "completed") summary.completed += 1;
    if (kind === "cancelled") summary.cancelled += 1;
  }
  return summary;
}
