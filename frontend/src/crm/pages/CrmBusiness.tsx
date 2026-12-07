import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Bot, CalendarDays, Settings, UserCog, Users } from "lucide-react";
import { useParams } from "react-router-dom";
import { api, type Agent } from "../../lib/api";
import { Button } from "../../theme";
import { crmApi, industryLabel } from "../api";
import JournalTab from "../components/tabs/JournalTab";
import ParamsTab from "../components/tabs/ParamsTab";
import type { Business, CrmAgent } from "../types";

const TABS = [
  { id: "journal", label: "Journal", icon: BookOpen },
  { id: "contacts", label: "Contacts", icon: Users },
  { id: "staff", label: "Staff", icon: UserCog },
  { id: "appointments", label: "Appointments", icon: CalendarDays },
  { id: "params", label: "Params", icon: Settings },
] as const;
type TabId = (typeof TABS)[number]["id"];

function PlaceholderTab({ title }: { title: string }) {
  return (
    <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-400">
      {title} will be available in the next step
    </p>
  );
}

export default function CrmBusiness() {
  const { businessId } = useParams();
  const [business, setBusiness] = useState<Business | null>(null);
  const [businessCount, setBusinessCount] = useState(0);
  const [activeTab, setActiveTab] = useState<TabId>("journal");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [agents, setAgents] = useState<CrmAgent[]>([]);
  const [unassignedCount, setUnassignedCount] = useState(0);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentsError, setAgentsError] = useState("");
  const [agentBusy, setAgentBusy] = useState<string | null>(null);
  const [agentsBusinessId, setAgentsBusinessId] = useState<string | null>(null);
  const agentsRequestId = useRef(0);
  const currentBusinessId = useRef(businessId);
  currentBusinessId.current = businessId;

  useEffect(() => {
    if (!businessId) return;
    let active = true;
    setLoading(true);
    setError("");
    setBusiness(null);
    crmApi.listBusinesses()
      .then((result) => {
        if (!active) return;
        setBusinessCount(result.businesses.length);
        const found = result.businesses.find((item) => item.id === businessId);
        if (found) setBusiness(found);
        else setError("Business not found");
      })
      .catch((e) => {
        if (active) setError(String((e as Error).message));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [businessId]);

  const loadAgents = useCallback(async () => {
    if (!businessId || currentBusinessId.current !== businessId) return;
    const requestId = ++agentsRequestId.current;
    const isStale = () => requestId !== agentsRequestId.current || currentBusinessId.current !== businessId;
    setAgents([]);
    setUnassignedCount(0);
    setAgentsBusinessId(null);
    setAgentBusy(null);
    setAgentsLoading(true);
    setAgentsError("");
    try {
      const [all, assigned] = await Promise.all([
        api.getAgents(),
        crmApi.listBusinessAgents(businessId),
      ]);
      if (isStale()) return;
      const unassigned = all.agents.filter((agent) =>
        (agent as Agent & { businessId: string | null }).businessId === null
      ).map((agent): CrmAgent => ({
        id: agent.id,
        name: agent.name,
        businessId: null,
        direction: agent.direction,
        status: agent.status,
      }));
      setAgents([...assigned.agents, ...unassigned]);
      setUnassignedCount(assigned.unassignedCount);
      setAgentsBusinessId(businessId);
    } catch (e) {
      if (!isStale()) setAgentsError(String((e as Error).message));
    } finally {
      if (!isStale()) setAgentsLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    setAgents([]);
    setUnassignedCount(0);
    setAgentsBusinessId(null);
    setAgentBusy(null);
    setAgentsError("");
    void loadAgents();
    return () => { agentsRequestId.current += 1; };
  }, [loadAgents]);

  async function setAssignment(agentId: string, assign: boolean) {
    if (!businessId) return;
    const operationId = agentsRequestId.current;
    const isStale = () => operationId !== agentsRequestId.current || currentBusinessId.current !== businessId;
    setAgentBusy(agentId);
    setAgentsError("");
    try {
      await crmApi.assignAgent(businessId, agentId, assign);
      if (!isStale()) await loadAgents();
    } catch (e) {
      if (!isStale()) setAgentsError(String((e as Error).message));
    } finally {
      if (!isStale()) setAgentBusy(null);
    }
  }

  const agentsVisible = agentsBusinessId === businessId && !agentsLoading;

  if (loading) return <p className="text-sm text-slate-400">Loading business...</p>;
  if (error || !business) return <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error || "Business not found"}</div>;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">{business.name}</h1>
        <p className="mt-1 text-sm text-slate-500">{industryLabel(business.industry)}</p>
      </header>

      <section aria-labelledby="business-agents-title" className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="business-agents-title" className="flex items-center gap-2 font-semibold">
            <Bot className="h-5 w-5 text-slate-500" aria-hidden="true" /> Agents
          </h2>
          {agentsVisible && businessCount > 1 && (
            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
              {unassignedCount} unassigned
            </span>
          )}
        </div>
        {agentsVisible && businessCount > 1 && unassignedCount > 0 && (
          <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
            Unassigned agents are excluded from this journal while you have multiple businesses.
          </p>
        )}
        {agentsLoading && <p className="text-sm text-slate-400">Loading agents...</p>}
        {agentsError && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{agentsError}</div>}
        {agentsVisible && !agentsError && agents.length === 0 && (
          <p className="text-sm text-slate-400">No agents available</p>
        )}
        <div className="grid gap-2 md:grid-cols-2">
          {agentsVisible && agents.map((agent) => {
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
                  disabled={agentBusy !== null}
                  onClick={() => void setAssignment(agent.id, unassigned)}
                >
                  {agentBusy === agent.id ? "Saving..." : unassigned ? "Assign" : "Unassign"}
                </Button>
              </div>
            );
          })}
        </div>
      </section>

      <nav aria-label="Business sections" className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                activeTab === tab.id ? "bg-primary text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" /> {tab.label}
            </button>
          );
        })}
      </nav>

      <main>
        {activeTab === "journal" && <JournalTab business={business} />}
        {activeTab === "contacts" && <PlaceholderTab title="Contacts" />}
        {activeTab === "staff" && <PlaceholderTab title="Staff" />}
        {activeTab === "appointments" && <PlaceholderTab title="Appointments" />}
        {activeTab === "params" && <ParamsTab business={business} onUpdated={setBusiness} />}
      </main>
    </div>
  );
}
