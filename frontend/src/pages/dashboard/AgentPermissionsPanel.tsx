import { useEffect, useState } from "react";
import { Button } from "../../theme";
import { api } from "../../lib/api";

// Mirror of backend `crm/agent/tools/registry.ts` CRM_TOOL_NAMES (order matters
// for the saved payload). Unchecked = not granted (deny-by-default).
const CRM_TOOL_NAMES = [
  "get_business",
  "list_contacts",
  "create_contact",
  "list_services",
  "list_slots",
  "create_appointment",
  "reschedule_appointment",
  "cancel_appointment",
  "get_vehicle",
] as const;

export default function AgentPermissionsPanel({
  agentId,
  agentName,
  onClose,
}: {
  agentId: string;
  agentName?: string;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    api.getAgentPermissions(agentId)
      .then((r) => { if (active) setSelected(new Set(r.actions)); })
      .catch((e) => { if (active) setError(String((e as Error).message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [agentId]);

  function toggle(tool: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(tool);
      else next.delete(tool);
      return next;
    });
  }

  async function save() {
    setSaving(true);
    setError("");
    try {
      await api.updateAgentPermissions(agentId, CRM_TOOL_NAMES.filter((n) => selected.has(n)));
      setSaved(true);
      onClose();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="agent-permissions-title" className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 id="agent-permissions-title" className="mb-1 font-semibold">
        CRM tool permissions{agentName ? ` — ${agentName}` : ""}
      </h3>
      <p className="mb-3 text-sm text-slate-500">
        Tools this agent may use on its bound business. Unchecked tools are denied.
      </p>
      {saved && <div className="mb-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">Permissions saved</div>}
      {error && <div className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading ? (
        <p className="text-sm text-slate-400">Loading permissions...</p>
      ) : error ? (
        <Button size="sm" variant="secondary" onClick={onClose}>Close</Button>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {CRM_TOOL_NAMES.map((tool) => (
              <label key={tool} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={tool}
                  checked={selected.has(tool)}
                  onChange={(e) => toggle(tool, e.target.checked)}
                />
                <span className="font-mono text-xs">{tool}</span>
              </label>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <Button size="sm" loading={saving} onClick={() => void save()}>Save permissions</Button>
            <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
          </div>
        </>
      )}
    </section>
  );
}
