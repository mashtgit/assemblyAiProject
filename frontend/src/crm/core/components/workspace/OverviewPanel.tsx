import { useCallback, useEffect, useRef, useState } from "react";
import { Bot } from "lucide-react";
import { api, type Agent } from "../../../../lib/api";
import { Button } from "../../../../theme";
import { crmApi } from "../../api";
import type { Business, CrmAgent } from "../../types";

/**
 * Workspace overview: the agents assignment panel moved as-is from the old
 * CrmBusiness page (business-scoped state resets via the businessId key in
 * Workspace).
 */
export default function OverviewPanel({
  business,
  businessCount,
}: {
  business: Business;
  businessCount: number;
}) {
  const businessId = business.id;
  const [agents, setAgents] = useState<CrmAgent[]>([]);
  const [unassignedCount, setUnassignedCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const requestId = useRef(0);
  const currentBusinessId = useRef(businessId);
  currentBusinessId.current = businessId;

  const load = useCallback(async () => {
    if (currentBusinessId.current !== businessId) return;
    const id = ++requestId.current;
    const stale = () => id !== requestId.current || currentBusinessId.current !== businessId;
    setAgents([]);
    setUnassignedCount(0);
    setLoadedFor(null);
    setBusy(null);
    setLoading(true);
    setError("");
    try {
      const [all, assigned] = await Promise.all([
        api.getAgents(),
        crmApi.listBusinessAgents(businessId),
      ]);
      if (stale()) return;
      const unassigned = all.agents.filter(
        (agent) => (agent as Agent & { businessId: string | null }).businessId === null,
      ).map((agent): CrmAgent => ({
        id: agent.id,
        name: agent.name,
        businessId: null,
        direction: agent.direction,
        status: agent.status,
      }));
      setAgents([...assigned.agents, ...unassigned]);
      setUnassignedCount(assigned.unassignedCount);
      setLoadedFor(businessId);
    } catch (e) {
      if (!stale()) setError(String((e as Error).message));
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    void load();
    return () => { requestId.current += 1; };
  }, [load]);

  async function setAssignment(agentId: string, assign: boolean) {
    const operationId = requestId.current;
    const stale = () => operationId !== requestId.current || currentBusinessId.current !== businessId;
    setBusy(agentId);
    setError("");
    try {
      await crmApi.assignAgent(businessId, agentId, assign);
      if (!stale()) await load();
    } catch (e) {
      if (!stale()) setError(String((e as Error).message));
    } finally {
      if (!stale()) setBusy(null);
    }
  }

  const visible = loadedFor === businessId && !loading;

  return (
    <section aria-labelledby="business-agents-title" className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="business-agents-title" className="flex items-center gap-2 font-semibold">
          <Bot className="h-5 w-5 text-slate-500" aria-hidden="true" /> Agents
        </h2>
        {visible && businessCount > 1 && unassignedCount > 0 && (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
            {unassignedCount} unassigned
          </span>
        )}
      </div>
      {visible && businessCount > 1 && unassignedCount > 0 && (
        <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          Unassigned agents are excluded from this journal while you have multiple businesses.
        </p>
      )}
      {loading && <p className="text-sm text-slate-400">Loading agents...</p>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {visible && !error && agents.length === 0 && (
        <p className="text-sm text-slate-400">No agents available</p>
      )}
      <div className="grid gap-2 md:grid-cols-2">
        {visible && agents.map((agent) => {
          const unassigned = agent.businessId === null;
          return (
            <div
              key={agent.id}
              className={`flex items-center justify-between gap-3 rounded-lg border p-3 ${
                unassigned && businessCount > 1 ? "border-amber-300 bg-amber-50" : "border-slate-200"
              }`}
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{agent.name}</p>
                <p className="text-xs text-slate-500">{unassigned ? "Unassigned" : "Assigned"}</p>
              </div>
              <Button
                size="sm"
                variant={unassigned ? "primary" : "secondary"}
                disabled={busy !== null}
                onClick={() => void setAssignment(agent.id, unassigned)}
              >
                {busy === agent.id ? "Saving..." : unassigned ? "Assign" : "Unassign"}
              </Button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
