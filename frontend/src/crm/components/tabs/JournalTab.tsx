import { useEffect, useState } from "react";
import { CalendarDays, Phone } from "lucide-react";
import { crmApi } from "../../api";
import { groupByDay, summarize } from "../../journal";
import { formatSlotLabel } from "../../time";
import type { Business, JournalEvent, StatusKind } from "../../types";

export default function JournalTab({ business }: { business: Business }) {
  const [events, setEvents] = useState<JournalEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const timeZone = business.config.timezone;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    crmApi.getJournal(business.id, 30)
      .then((result) => {
        if (active) setEvents(result.events);
      })
      .catch((e) => {
        if (active) setError(String((e as Error).message));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [business.id]);

  const statusKinds: Record<string, StatusKind> = Object.fromEntries(
    business.config.statuses.map((status) => [status.key, status.kind]),
  );
  const summary = summarize(events, statusKinds);
  const groups = groupByDay(events, timeZone);
  const cards = [
    ["Calls", summary.calls],
    ["Appointments", summary.appointments],
    ["Completed", summary.completed],
    ["Cancelled", summary.cancelled],
  ] as const;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-sm text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-semibold">{value}</p>
          </div>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-400">Loading journal...</p>}
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {!loading && !error && events.length === 0 && (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
          No journal events in the last 30 days
        </p>
      )}

      {!error && groups.map((group) => (
        <section key={group.day}>
          <h3 className="mb-2 text-sm font-semibold text-slate-500">{group.day}</h3>
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {group.events.map((event) => {
              const Icon = event.type === "call" ? Phone : CalendarDays;
              return (
                <article key={`${event.type}:${event.id}`} className="flex items-start gap-3 p-4">
                  <span className="rounded-lg bg-slate-100 p-2 text-slate-600">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{event.title}</p>
                    {event.subtitle && <p className="mt-0.5 text-sm text-slate-500">{event.subtitle}</p>}
                  </div>
                  <time className="shrink-0 text-sm text-slate-500" dateTime={event.at}>
                    {formatSlotLabel(event.at, timeZone)}
                  </time>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
