import { useEffect, useState } from "react";
import { Button } from "../../theme";
import { api, type Agent, type TtsConfig, type TtsProvider } from "../../lib/api";
import NumberConnect from "../../components/NumberConnect";
import AgentPermissionsPanel from "./AgentPermissionsPanel";
import { validateE164 } from "../../lib/validators";

type PoolRow = { id: string; phoneNumber: string; label: string | null; status: string; mine: boolean };
type CarrierRow = { carrier: string; codes: { code: string; kind: string }[]; instructions: string | null };

// ponytail: display text for a forward-code kind — data comes from CarrierForwardCode.
function kindText(kind: string): string {
  if (kind === "all") return "forward all calls";
  if (kind === "busy") return "forward when busy";
  if (kind === "no-answer") return "forward on no answer";
  if (kind.endsWith("-off")) return `${kind.replace("-off", "")}: dial to turn off`;
  return kind;
}

// STT detects all of these; AAI TTS-1 can speak only the first six, so the rest
// need the Gemini pipeline (shown as a hint under the picker).
const LANGUAGES: { code: string; label: string }[] = [
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "de", label: "German" },
  { code: "fr", label: "French" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "pl", label: "Polish" },
  { code: "tr", label: "Turkish" },
  { code: "ru", label: "Russian" },
  { code: "uk", label: "Ukrainian" },
  { code: "ar", label: "Arabic" },
  { code: "hi", label: "Hindi" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "zh", label: "Chinese" },
];

export default function Agents() {
  const [showForm, setShowForm] = useState(false);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [phones, setPhones] = useState<{ id: string; phoneNumber: string; twilioSid: string | null; source?: string }[]>([]);
  const [models, setModels] = useState<{ id: string; name: string; modelId: string }[]>([]);
  const [gatewayModels, setGatewayModels] = useState<{ modelId: string; name: string }[]>([]);
  const [ttsConfigs, setTtsConfigs] = useState<TtsConfig[]>([]);
  const [flavorVoices, setFlavorVoices] = useState<Partial<Record<TtsProvider, { id: string; name: string }[]>>>({});
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [viewJson, setViewJson] = useState<{ name: string; json: unknown } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<Agent | null>(null);
  const [permissionsAgent, setPermissionsAgent] = useState<Agent | null>(null);

  // form state
  const [name, setName] = useState("");
  const [greeting, setGreeting] = useState("");
  const [prompt, setPrompt] = useState("");
  const [voice, setVoice] = useState(""); // legacy single voice (kept synced for back-compat); per-pipeline voice lives in ttsVoices
  const [ttsVoices, setTtsVoices] = useState<Record<string, string>>({}); // per-pipeline voice keyed by TtsConfig.id | "default"
  const [ttsConfigId, setTtsConfigId] = useState("");
  const [languageCodes, setLanguageCodes] = useState<string[]>([]);
  const [keyterms, setKeyterms] = useState("");
  const [llmValue, setLlmValue] = useState(""); // gatewayId | customId (id); "" = gateway default
  const [fallbackModelIds, setFallbackModelIds] = useState<string[]>([]);
  const [circuitBreaker, setCircuitBreaker] = useState(false);
  const [defaultNumberId, setDefaultNumberId] = useState("");
  const [twilioNumber, setTwilioNumber] = useState("");
  const [reserveNumberId, setReserveNumberId] = useState("");
  const [maxConcurrent, setMaxConcurrent] = useState(1);
  const [maxDuration, setMaxDuration] = useState(180);
  const [fallback, setFallback] = useState("forward");
  const [callRecord, setCallRecord] = useState(false);
  const [callTranscript, setCallTranscript] = useState(false);
  // Stage B/C: call direction + number-connection scenarios
  const [direction, setDirection] = useState("inbound"); // inbound | outbound
  const [scenario, setScenario] = useState<"your_twilio" | "main">("your_twilio");
  const [clientNumber, setClientNumber] = useState("");
  const [forwardPoolId, setForwardPoolId] = useState("");
  const [pool, setPool] = useState<PoolRow[]>([]);
  const [carriers, setCarriers] = useState<CarrierRow[]>([]);
  const [carrierPick, setCarrierPick] = useState("");
  const [outboundSource, setOutboundSource] = useState<"own" | "callmax">("own");
  const [assigning, setAssigning] = useState(false);

  async function load() {
    try {
      const a = await api.getAgents();
      setAgents(a.agents);
    } catch (e) {
      setErr(String((e as Error).message));
      setLoading(false);
      return;
    }
    setLoading(false);
    // phones/models/gateway-models are secondary — a failure here must NOT block the list refresh (delete fix)
    // secondary load — pool + carriers join the same best-effort batch
    Promise.allSettled([api.getPhoneNumbers(), api.getLlmModels(), api.getGatewayModels(), api.getSaasNumbers(), api.getCarrierCodes(), api.getTtsConfigs(), api.getTtsVoices()]).then(([p, m, g, s, c, t, v]) => {
      if (p.status === "fulfilled") setPhones(p.value.phoneNumbers);
      if (m.status === "fulfilled") setModels(m.value.models.map((x) => ({ id: x.id, name: x.name, modelId: x.modelId })));
      if (g.status === "fulfilled") setGatewayModels(g.value.models.map((x) => ({ modelId: x.modelId, name: x.name })));
      if (s.status === "fulfilled") setPool(s.value.pool);
      if (c.status === "fulfilled") setCarriers(c.value.carriers);
      if (t.status === "fulfilled") setTtsConfigs(t.value.configs);
      if (v.status === "fulfilled") setFlavorVoices(v.value.voices);
    });
  }

  useEffect(() => { load(); }, []);

  // Fallbacks are a Gateway-only feature — never show or send them for a custom LLM.
  const gatewaySelected = llmValue === "" || gatewayModels.some((m) => m.modelId === llmValue);
  const primaryGatewayModel = llmValue || "gemini-3.6-flash";
  const gatewayFallbackOptions = gatewayModels.filter((m) => m.modelId !== primaryGatewayModel);

  function resolveLlm() {
    if (gatewayModels.some((m) => m.modelId === llmValue)) return { llmMode: "gateway" as const, llmGatewayModelId: llmValue };
    const found = models.find((x) => x.id === llmValue);
    if (found) return { llmMode: "custom" as const, externalLlmModelId: llmValue };
    // backend default: Gateway gemini-3.6-flash
    return { llmMode: "gateway" as const };
  }

  function llmValueFromAgent(a: Agent): string {
    if (a.llmMode === "gateway") return a.llmGatewayModelId ?? "";
    if (a.llmMode === "custom") return a.externalLlmModelId ?? "";
    return "";
  }

  function editAgent(a: Agent) {
    setErr("");
    setName(a.name);
    setGreeting(a.greeting);
    setPrompt(a.systemPrompt);
    setVoice("");
    // per-pipeline voice map; keep legacy `voice` readable too
    const pv = a.ttsVoices ?? {};
    const seed: Record<string, string> = {};
    for (const [k, v] of Object.entries(pv)) if (typeof v === "string" && v) seed[k] = v;
    // read per-pipeline voices (legacy `voice` column dropped; migration backfilled ttsVoices)
    setTtsVoices(seed);
    setTtsConfigId(a.ttsConfigId ?? "");
    setLanguageCodes(a.languageCodes ?? []);
    setKeyterms((a.keyterms ?? []).join(", "));
    setLlmValue(llmValueFromAgent(a));
    setFallbackModelIds(a.fallbackModelIds ?? []);
    setCircuitBreaker(a.circuitBreaker ?? false);
    setDefaultNumberId(a.defaultNumberId ?? "");
    setTwilioNumber(a.direction === "inbound" && !a.clientNumber ? (a.defaultNumber?.phoneNumber ?? "") : "");
    setReserveNumberId(a.reserveNumberId ?? "");
    setMaxConcurrent(a.maxConcurrentCalls);
    setMaxDuration(a.maxDurationSeconds);
    setFallback(a.fallbackStrategy);
    setCallRecord(a.callRecord);
    setCallTranscript(a.callTranscript);
    setDirection(a.direction ?? "inbound");
    setClientNumber(a.clientNumber ?? "");
    setScenario(a.clientNumber ? "main" : "your_twilio");
    setForwardPoolId((a.defaultNumber as { saasNumberId?: string | null } | undefined)?.saasNumberId ?? "");
    setEditingId(a.id);
    setShowForm(true);
  }

  function resetForm() {
    setName(""); setGreeting(""); setPrompt("");
    setDefaultNumberId(""); setTwilioNumber(""); setReserveNumberId("");
    setVoice(""); setTtsVoices({}); setTtsConfigId(""); setLanguageCodes([]); setKeyterms(""); setLlmValue("");
    setFallbackModelIds([]); setCircuitBreaker(false);
    setMaxConcurrent(1); setMaxDuration(180); setFallback("forward"); setCallRecord(false); setCallTranscript(false);
    setDirection("inbound"); setClientNumber(""); setScenario("your_twilio");
    setForwardPoolId(""); setCarrierPick(""); setOutboundSource("own");
    setEditingId(null);
  }

  async function save() {
    setErr("");
    const llm = resolveLlm();
    if (maxDuration < 60 || maxDuration > 10800) { setErr("maxDuration 60–10800 sec"); return; }
    if (direction === "inbound" && scenario === "main" && clientNumber.trim()) {
      try { validateE164(clientNumber.trim()); } catch (e) { setErr((e as Error).message); return; }
    }
    const mediaNotes = (r: { warning?: string; warnings?: string[]; autoEnabled?: string[]; autoDisabled?: string[] }) => [
      r.warning ?? "",
      ...(r.warnings ?? []),
      r.autoEnabled?.length ? `Auto-enabled: ${r.autoEnabled.join(", ")} (transcript needs recording).` : "",
      r.autoDisabled?.length ? `Auto-disabled: ${r.autoDisabled.join(", ")} (no transcript without recording).` : "",
    ].filter(Boolean).join(" ");
    try {
      const isYourTwilio = direction === "inbound" && scenario === "your_twilio";
      const payload = {
        name: name.trim(),
        greeting: greeting.trim(),
        systemPrompt: prompt.trim(),
        voice: pipelineVoice || voice || null,
        ttsVoices: Object.fromEntries(
          Object.entries(ttsVoices).map(([k, v]) => [k, v || null]),
        ),
        ttsConfigId: ttsConfigId || null,
        languageCodes,
        keyterms: keyterms.split(/[,\n]/).map((s) => s.trim()).filter(Boolean),
        ...llm,
        fallbackModelIds: gatewaySelected ? fallbackModelIds : [],
        circuitBreaker: gatewaySelected ? circuitBreaker : false,
        direction,
        clientNumber: direction === "inbound" && scenario === "main" ? (clientNumber.trim() || null) : null,
        defaultNumber: isYourTwilio ? (twilioNumber.trim() || null) : null,
        defaultNumberId: isYourTwilio ? null : (defaultNumberId || null),
        reserveNumberId: reserveNumberId || null,
        maxConcurrentCalls: maxConcurrent,
        maxDurationSeconds: maxDuration,
        fallbackStrategy: fallback,
        callRecord,
        callTranscript,
      };
      if (editingId) {
        const r = await api.updateAgent(editingId, payload);
        const notes = mediaNotes(r);
        if (notes) setErr(notes);
      } else {
        const r = await api.createAgent(payload);
        const notes = mediaNotes(r);
        if (notes) setErr(notes);
      }
      resetForm();
      setShowForm(false);
      await load();
    } catch (e) { setErr(String((e as Error).message)); }
  }

  // Stage B: pool pick — assign reserves the number server-side and returns the PhoneNumber id.
  async function pickPoolNumber(poolId: string) {
    setErr("");
    if (!poolId) { setForwardPoolId(""); return; }
    try {
      setAssigning(true);
      const r = await api.assignSaasNumber(poolId);
      setForwardPoolId(poolId);
      setDefaultNumberId(r.phoneNumberId);
      // optimistic: the picked row is now reserved by us — visible as "(yours)" without a refetch
      setPool(pool.map((n) => (n.id === poolId ? { ...n, status: "assigned", mine: true } : n)));
    } catch (e) {
      setErr(String((e as Error).message));
      setForwardPoolId("");
      await load();
    } finally { setAssigning(false); }
  }

  async function publish(id: string) {
    setErr("");
    try {
      const r = await api.publishAgent(id);
      if (r.warnings?.length) setErr(r.warnings.join(" "));
      await load();
    } catch (e) { setErr(String((e as Error).message)); }
  }

  async function del(a: Agent) {
    setErr("");
    try {
      await api.deleteAgent(a.id);
      if (editingId === a.id) { resetForm(); setShowForm(false); }
      await load();
    } catch (e) { setErr(String((e as Error).message)); }
  }

  async function openConfig(a: Agent) {
    setErr("");
    try {
      const r = await api.getAgent(a.id);
      const full = r.agent as Agent & { publishedConfig?: unknown; publishedAt?: string };
      const cfg = full.publishedConfig;
      if (cfg && full.status === "active") {
        setViewJson({ name: a.name, json: cfg });
        return;
      }
      // draft: show current DB config even before publish
      const draft = {
        name: full.name,
        system_prompt: full.systemPrompt,
        greeting: full.greeting,
        voice: full.ttsVoices?.[full.ttsConfigId || "default"] ?? null,
        tts: {
          provider: full.ttsConfig?.provider ?? "assemblyai",
          modelId: full.ttsConfig?.modelId ?? "assemblyai-tts-1",
        },
        languageCodes: full.languageCodes,
        keyterms: full.keyterms,
        llm: {
          mode: full.llmMode,
          model: full.llmMode === "gateway" ? full.llmGatewayModelId : full.externalLlmModelId,
          fallbackModelIds: full.fallbackModelIds ?? [],
          circuitBreaker: full.circuitBreaker ?? false,
        },
        defaultNumber: full.defaultNumber?.phoneNumber ?? null,
        reserveNumber: full.reserveNumber?.phoneNumber ?? null,
        maxConcurrentCalls: full.maxConcurrentCalls,
        maxDurationSeconds: (full as unknown as { maxDurationSeconds?: number }).maxDurationSeconds ?? 180,
        fallbackStrategy: full.fallbackStrategy,
        callRecord: full.callRecord,
        callTranscript: full.callTranscript,
        status: full.status,
        note: "draft — not activated yet",
      };
      setViewJson({ name: a.name + " (draft)", json: draft });
    } catch (e) { setErr(String((e as Error).message)); }
  }

  function downloadJson() {
    if (!viewJson) return;
    const blob = new Blob([JSON.stringify(viewJson.json, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const el = document.createElement("a");
    el.href = url; el.download = `${viewJson.name.replace(/\s+/g, "_")}_agent_${new Date().toISOString().slice(0,10)}.json`;
    el.click(); URL.revokeObjectURL(url);
  }

  if (loading) return <div className="p-6 text-slate-400">Loading...</div>;

  // derived — phone-number scenario UI
  const editingAgent = agents.find((a) => a.id === editingId);
  const editingPublished = editingAgent?.status === "active";
  const forwardNumber = pool.find((n) => n.id === forwardPoolId)?.phoneNumber ?? editingAgent?.defaultNumber?.phoneNumber ?? "";
  const poolOptions = pool.filter((n) => n.status === "free" || n.mine);
  const pickedCarrier = carriers.find((c) => c.carrier === carrierPick) ?? null;
  // Stubs (grok/cartesia) are never listed/selectable; backend has no stub rows.
  // hide the seeded "default" AAI row (duplicate of the built-in Default option); keep it visible only if an agent is already pointed at it
  const selectableTtsConfigs = ttsConfigs.filter((c) => c.provider !== "grok" && c.provider !== "cartesia" && (c.type !== "default" || c.id === ttsConfigId));
  const tts = selectableTtsConfigs.find((c) => c.id === ttsConfigId) ?? null;
  const provider: TtsProvider = tts?.provider ?? "assemblyai";
  const providerVoices = flavorVoices[provider] ?? [];
  // pipeline id keys per-pipeline voice; default pipeline keyed "default"
  const voicePipelineId = ttsConfigId || "default";
  const pipelineVoice = ttsVoices[voicePipelineId] ?? "";

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Agents</h1>
        <Button size="sm" onClick={() => { if (showForm) { resetForm(); setShowForm(false); } else setShowForm(true); }}>
          {showForm ? "Close" : "Create agent"}
        </Button>
      </div>
      {err && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>}

      {!showForm ? (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Name</th>
                  <th className="text-left px-4 py-2 font-medium">Calls</th>
                  <th className="text-left px-4 py-2 font-medium">Voice</th>
                  <th className="text-left px-4 py-2 font-medium">Status</th>
                  <th className="text-left px-4 py-2 font-medium">LLM</th>
                  <th className="text-left px-4 py-2 font-medium">Default #</th>
                  <th className="text-left px-4 py-2 font-medium">Reserve #</th>
                    <th className="text-left px-4 py-2 font-medium">Max dur.</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {agents.length === 0 ? (
                  <tr><td colSpan={9} className="px-4 py-6 text-center text-slate-400">No agents yet. Click Create agent.</td></tr>                ) : agents.map((a) => (
                  <tr key={a.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-medium">{a.name}</td>
                    <td className="px-4 py-2"><span className={`inline-flex px-2 py-0.5 rounded-full text-xs ${a.direction === "outbound" ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700"}`}>{a.direction ?? "inbound"}</span></td>
                    <td className="px-4 py-2"><span className="inline-flex px-2 py-0.5 rounded bg-slate-100 text-xs">{a.ttsVoices?.[a.ttsConfigId || "default"] ?? "Auto"}</span></td>
                    <td className="px-4 py-2">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-xs ${a.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{a.status}</span>
                    </td>
                    <td className="px-4 py-2 text-xs">{a.llmMode === "gateway" ? (() => { const g = gatewayModels.find((m) => m.modelId === a.llmGatewayModelId); return g ? `${g.name} (${g.modelId})` : (a.llmGatewayModelId ?? "gateway default"); })() : models.find((m) => m.id === a.externalLlmModelId)?.name ?? "custom"}</td>
                    <td className="px-4 py-2 font-mono text-xs">{a.defaultNumber?.phoneNumber ?? "—"}</td>
                    <td className="px-4 py-2 font-mono text-xs">{a.reserveNumber?.phoneNumber ?? "—"}</td>
                    <td className="px-4 py-2 text-center text-xs">{a.maxDurationSeconds ?? 180}s</td>
                    <td className="px-4 py-2 text-right space-x-1">
                      <Button size="sm" variant="ghost" onClick={() => openConfig(a)} title={a.status === "active" && (a as unknown as { publishedConfig?: unknown }).publishedConfig ? "Show export JSON" : "Show current draft JSON"}>
                        JSON
                      </Button>
                      {a.status !== "active" && (
                        <Button size="sm" variant="secondary" onClick={() => publish(a.id)} title="Validate the LLM and activate the agent">Activate</Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => editAgent(a)}>Edit</Button>
                      <Button size="sm" variant="ghost" onClick={() => setPermissionsAgent(a)}>Permissions</Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmDel(a)}>Delete</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {permissionsAgent && (
            <div className="p-4 border-t border-slate-200">
              <AgentPermissionsPanel
                agentId={permissionsAgent.id}
                agentName={permissionsAgent.name}
                onClose={() => setPermissionsAgent(null)}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap gap-4 p-5 border rounded-xl bg-white">
          <div className="min-w-[220px] flex-1">
            <label className="block text-sm font-medium mb-1">Agent name</label>
            <input placeholder="Support Agent" value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
          <div className="min-w-[280px] flex-1 basis-[320px]">
            <label className="block text-sm font-medium mb-1">Greeting (exact TTS wording)</label>
            <textarea placeholder="Hi, this is Riley from Acme..." rows={2} value={greeting} onChange={(e) => setGreeting(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
          <div className="min-w-[280px] flex-1 basis-[360px]">
            <label className="block text-sm font-medium mb-1">System prompt</label>
            <textarea placeholder="You are a helpful agent. Keep replies under 2 sentences. Call end_call when conversation should end per your instructions." rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
            <p className="text-xs text-slate-400 mt-1">Built-in generic <code>end_call</code> tool — no hardcoded logic. The agent calls it when <b>your</b> instructions say to end (e.g. "end the call if the product is not interesting" or "say goodbye after the plan and end")</p>
          </div>
          <div className="min-w-[220px] flex-1">
            <label className="block text-sm font-medium mb-1">Voice pipeline</label>
            <select
              value={ttsConfigId}
              onChange={(e) => setTtsConfigId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            >
              <option value="">Default (AssemblyAI TTS-1)</option>
              {selectableTtsConfigs.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.modelId})</option>)}
            </select>
            <p className="text-xs text-slate-400 mt-1">
              {provider === "gemini"
                ? "Gemini TTS speaks all languages, but the reply text is sent to Google for synthesis."
                : "AssemblyAI TTS-1 speaks en, es, de, fr, it, pt only."}
            </p>
          </div>
          <div className="min-w-[180px] flex-1">
            <label className="block text-sm font-medium mb-1">Voice</label>
            {/* per-pipeline voice; switching pipeline keeps each pipeline's own voice */}
            <select
              value={pipelineVoice}
              onChange={(e) => { const v = e.target.value; setTtsVoices((m) => ({ ...m, [voicePipelineId]: v })); setVoice(v); }}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            >
              <option value="">Auto - pick a native voice per language</option>
              {pipelineVoice && !providerVoices.some((v) => v.id === pipelineVoice) && (
                <option value={pipelineVoice}>{pipelineVoice} (unavailable for this pipeline)</option>
              )}
              {providerVoices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </div>
          <div className="min-w-[220px] flex-1">
            <label className="block text-sm font-medium mb-1">LLM</label>
            <select
              value={llmValue}
              onChange={(e) => {
                const next = e.target.value;
                setLlmValue(next);
                setFallbackModelIds((ids) => ids.filter((id) => id !== next));
              }}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            >
              <option value="">Gateway default (gemini-3.6-flash)</option>
              {gatewayModels.length > 0 && <optgroup label="LLM Gateway (AssemblyAI)">
                {gatewayModels.map((m) => <option key={m.modelId} value={m.modelId}>{m.name} ({m.modelId})</option>)}
              </optgroup>}
              {models.length > 0 && <optgroup label="Your models (/dashboard/models)">
                {models.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.modelId})</option>)}
              </optgroup>}
            </select>
            {models.length === 0 && <p className="text-xs text-slate-400 mt-1">Add your model in <a href="/dashboard/models" className="underline">Models</a></p>}
          </div>
          {gatewaySelected && (
            <div className="w-full">
              <label className="block text-sm font-medium mb-1">Fallback models (max 2)</label>
              <select
                multiple
                size={3}
                value={fallbackModelIds}
                onChange={(e) => setFallbackModelIds(Array.from(e.target.selectedOptions, (o) => o.value).slice(0, 2))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
              >
                {gatewayFallbackOptions.map((m) => <option key={m.modelId} value={m.modelId}>{m.name} ({m.modelId})</option>)}
              </select>
              <label className="flex items-center gap-2 mt-2 text-sm text-slate-600">
                <input
                  type="checkbox"
                  checked={circuitBreaker}
                  disabled={fallbackModelIds.length === 0}
                  onChange={(e) => setCircuitBreaker(e.target.checked)}
                />
                Circuit breaker (pause a failing fallback)
              </label>
              <p className="text-xs text-slate-400 mt-1">Ctrl/Cmd-click to select up to two models, used when the primary Gateway model fails.</p>
            </div>
          )}
          <div className="w-full">
            <label className="block text-sm font-medium mb-1">Supported reply languages</label>
            <div className="flex flex-wrap gap-2">
              {LANGUAGES.map((l) => {
                const on = languageCodes.includes(l.code);
                return (
                  <button
                    key={l.code}
                    type="button"
                    onClick={() => setLanguageCodes(on ? languageCodes.filter((c) => c !== l.code) : [...languageCodes, l.code])}
                    className={`px-2.5 py-1 rounded-full border text-xs ${on ? "bg-primary text-white border-primary" : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"}`}
                  >
                    {l.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-400 mt-1">Empty = all languages.</p>
          </div>
          <div className="w-full">
            <label className="block text-sm font-medium mb-1">Keyterms (STT hints)</label>
            <input
              placeholder="Acme, Promo-2026, Via Roma"
              value={keyterms}
              onChange={(e) => setKeyterms(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            />
            <p className="text-xs text-slate-400 mt-1">Comma-separated, up to 100 terms (50 chars each) — improves recognition of names and products.</p>
          </div>
          <div className="w-full flex flex-wrap items-center gap-6">
            <span className="text-sm font-medium">Call type</span>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" checked={direction === "inbound"} onChange={() => setDirection("inbound")} />
              <span>Inbound</span>
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="radio" checked={direction === "outbound"} onChange={() => setDirection("outbound")} />
              <span>Outbound</span>
              <span className="inline-flex px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-xs">coming soon</span>
            </label>
          </div>

          {direction === "inbound" ? (
            <div className="w-full p-4 rounded-lg border border-slate-200 flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium mr-2">Phone number</span>
                <Button size="sm" variant={scenario === "your_twilio" ? "secondary" : "ghost"} onClick={() => setScenario("your_twilio")}>Your Twilio</Button>
                <Button size="sm" variant={scenario === "main" ? "secondary" : "ghost"} onClick={() => setScenario("main")}>Main (forward via Callmax)</Button>
              </div>

              {scenario === "your_twilio" && (
                <>
                  <div className="min-w-[220px] flex-1 flex flex-col sm:flex-row gap-4">
                    <div className="min-w-[180px] flex-1">
                      <label className="block text-sm font-medium mb-1">Your Twilio Number</label>
                      <input
                        placeholder="+15551111111"
                        value={twilioNumber}
                        onChange={(e) => { setTwilioNumber(e.target.value); setDefaultNumberId(""); }}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-mono"
                      />
                    </div>
                    <div className="min-w-[180px] flex-1">
                      <label className="block text-sm font-medium mb-1">Reserve number</label>
                      <select value={reserveNumberId} onChange={(e) => setReserveNumberId(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm">
                        <option value="">—</option>
                        {phones.map((n) => <option key={n.id} value={n.id}>{n.phoneNumber}</option>)}
                      </select>
                    </div>
                  </div>
                  <NumberConnect
                    onAdded={(id) => setDefaultNumberId(id)}
                    phone={twilioNumber}
                    onPhoneChange={setTwilioNumber}
                    showPhone={false}
                    existingNumbers={phones}
                  />
                </>
              )}

              {scenario === "main" && (
                <>
                  <div className="flex flex-wrap gap-4">
                    <div className="min-w-[220px] flex-1 max-w-sm">
                      <label className="block text-sm font-medium mb-1">Your real number</label>
                      <input
                        placeholder="+15551234567"
                        value={clientNumber}
                        onChange={(e) => setClientNumber(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-mono"
                      />
                      <p className="text-xs text-slate-400 mt-1">Calls to this number are forwarded to the Callmax number below.</p>
                    </div>
                    <div className="min-w-[220px] flex-1 max-w-sm">
                      <label className="block text-sm font-medium mb-1">Forward number (Callmax pool)</label>
                      <select
                        value={forwardPoolId}
                        onChange={(e) => pickPoolNumber(e.target.value)}
                        disabled={assigning}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
                      >
                        <option value="">— select a free pool number —</option>
                        {poolOptions.map((n) => <option key={n.id} value={n.id}>{n.phoneNumber}{n.status === "assigned" && n.mine ? " (yours)" : ""}</option>)}
                      </select>
                      {pool.length > 0 && pool.filter((n) => n.status === "free" || n.mine).length === 0 && !forwardPoolId && (
                        <p className="text-xs text-amber-700 mt-1">No free pool numbers left — contact the administrator.</p>
                      )}
                    </div>
                  </div>

                  <div className="w-full p-3 rounded-lg bg-slate-50 text-xs text-slate-600 leading-relaxed">
                    <p><span className="font-medium">Forwarding check:</span> call your real number from a different phone — if the agent answers, forwarding works. The call will appear in Analytics.</p>
                    <p className="mt-1">Disable carrier voicemail (the carrier answers before forwarding) and iPhone Live Voicemail. Some carriers may change the caller ID.</p>
                  </div>

                  <div className="w-full">
                    <label className="block text-sm font-medium mb-1">Your carrier — forwarding codes</label>
                    <select value={carrierPick} onChange={(e) => setCarrierPick(e.target.value)} className="w-full max-w-xs px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm">
                      <option value="">— select carrier —</option>
                      {carriers.map((c) => <option key={c.carrier} value={c.carrier}>{c.carrier}</option>)}
                    </select>
                    {pickedCarrier && (pickedCarrier.codes.length > 0 || pickedCarrier.instructions) && (
                      <div className="mt-2 p-3 rounded-lg bg-slate-50 text-xs text-slate-600 leading-relaxed">
                        {pickedCarrier.codes.length > 0 && (
                          <ul className="mb-1 space-y-0.5">
                            {pickedCarrier.codes.map((c) => (
                              <li key={`${c.code}-${c.kind}`}>
                                <code className="font-mono">{c.code}</code> — {kindText(c.kind)}
                                {forwardNumber ? ` (forward to ${forwardNumber})` : ""}
                              </li>
                            ))}
                          </ul>
                        )}
                        {pickedCarrier.instructions && <p className="whitespace-pre-line">{pickedCarrier.instructions}</p>}
                      </div>
                    )}
                  </div>

                  {editingPublished && (
                    <div className="w-full p-3 rounded-lg bg-emerald-50 text-emerald-900 text-xs">
                      This agent is active. Test forwarding now: call your Main number ({clientNumber || "your number"}) from another phone — the agent should answer.
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="w-full p-4 rounded-lg border border-slate-200 flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <span className="text-sm font-medium">Outgoing number</span>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="radio" checked={outboundSource === "own"} onChange={() => setOutboundSource("own")} />
                  <span>Your Twilio</span>
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="radio" checked={outboundSource === "callmax"} onChange={() => setOutboundSource("callmax")} />
                  <span>Callmax</span>
                </label>
                <span className="inline-flex px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 text-xs">Outbound calls — coming soon</span>
              </div>
              <div className="min-w-[220px] max-w-sm">
                <label className="block text-sm font-medium mb-1">Default number</label>
                {outboundSource === "own" ? (
                  <select value={defaultNumberId} onChange={(e) => setDefaultNumberId(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm">
                    <option value="">—</option>
                    {phones.map((n) => <option key={n.id} value={n.id}>{n.phoneNumber}</option>)}
                  </select>
                ) : (
                  <select value={forwardPoolId} onChange={(e) => pickPoolNumber(e.target.value)} disabled={assigning} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm">
                    <option value="">— select a free pool number —</option>
                    {poolOptions.map((n) => <option key={n.id} value={n.id}>{n.phoneNumber}{n.status === "assigned" && n.mine ? " (yours)" : ""}</option>)}
                  </select>
                )}
              </div>
              <p className="text-xs text-slate-400">Outbound calling is not implemented yet — the choice is saved but nothing dials.</p>
            </div>
          )}
          <div className="w-[140px]">
            <label className="block text-sm font-medium mb-1">Max concurrent</label>
            <input type="number" value={maxConcurrent} min={1} max={10} onChange={(e) => setMaxConcurrent(Number(e.target.value))} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
          <div className="w-[160px]">
            <label className="block text-sm font-medium mb-1">Max duration (sec)</label>
            <input type="number" value={maxDuration} min={60} max={10800} onChange={(e) => setMaxDuration(Number(e.target.value))} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
            <p className="text-xs text-slate-400 mt-1">60–10800, auto session.end</p>
          </div>
          <div className="min-w-[180px] flex-1">
            <label className="block text-sm font-medium mb-1">Fallback when busy</label>
            <select value={fallback} onChange={(e) => setFallback(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm">
              <option value="forward">forward</option>
              <option value="agent_pool">agent_pool</option>
              <option value="queue">queue</option>
              <option value="voicemail">voicemail</option>
            </select>
          </div>
          <div className="w-full flex items-center gap-2">
            <input type="checkbox" checked={callRecord} onChange={(e) => setCallRecord(e.target.checked)} />
            <span className="text-sm">Record calls</span>
          </div>
          <div className="w-full flex items-center gap-2">
            <input type="checkbox" checked={callTranscript} onChange={(e) => setCallTranscript(e.target.checked)} />
            <span className="text-sm">Call transcript</span>
          </div>
          <p className="text-xs text-slate-400">
            Recording and transcription run on your Twilio account and bill there.
            Transcript needs recording — Record is enabled automatically; unchecking Record disables Transcript.
            Requires Twilio External storage = disabled; external/S3 recordings can't play or transcribe via sourceId.
          </p>
          <div className="w-full flex gap-2 pt-2">
            <Button size="sm" onClick={save} disabled={!name.trim() || !greeting.trim() || !prompt.trim()}>
              {editingId ? "Save changes" : "Save (draft)"}
            </Button>
            {editingId && <Button size="sm" variant="ghost" onClick={() => { resetForm(); setShowForm(false); }}>Cancel</Button>}
          </div>
          <p className="text-xs text-slate-400">
            {editingId
              ? "Saving returns the agent to draft. Click Activate in the table to validate the updated runtime and put it back into service."
              : "After Save, click Activate in the table to validate the LLM and put the agent into service."}
          </p>
        </div>
      )}
      {viewJson && (
        <div className="fixed inset-0 bg-black/40 grid place-items-center p-4 z-50" onClick={() => setViewJson(null)}>
          <div className="bg-white rounded-xl max-w-2xl w-full max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b">
              <h3 className="font-semibold">Config: {viewJson.name}</h3>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" onClick={downloadJson}>Download JSON</Button>
                <Button size="sm" variant="ghost" onClick={() => setViewJson(null)}>Close</Button>
              </div>
            </div>
            <pre className="p-4 overflow-auto text-xs bg-slate-50 flex-1">{JSON.stringify(viewJson.json, null, 2)}</pre>
            <p className="px-4 py-2 text-xs text-slate-400 border-t">Published snapshots are stored in Agent.publishedConfig; draft view shows current DB values. API keys are never included.</p>
          </div>
        </div>
      )}

      {confirmDel && (
        <div className="fixed inset-0 bg-black/40 grid place-items-center p-4 z-50" onClick={() => setConfirmDel(null)}>
          <div className="bg-white rounded-xl max-w-sm w-full p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-semibold mb-2">Delete agent “{confirmDel.name}”?</h3>
            <p className="text-sm text-slate-500 mb-4">The agent will be removed from the database. This cannot be undone.</p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirmDel(null)}>Cancel</Button>
              <Button size="sm" variant="secondary" onClick={() => { const a = confirmDel; setConfirmDel(null); del(a); }}>Delete</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
