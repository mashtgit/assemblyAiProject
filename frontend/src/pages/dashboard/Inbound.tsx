import { useState } from "react";
import { Button } from "../../theme";

const VOICES = [
  "alba",
  "eve",
  "george",
  "jane",
  "jean",
  "mary",
  "michael",
  "anna",
  "charles",
  "paul",
  "vera",
  "giovanni",
  "lola",
  "juergen",
  "rafael",
  "estelle",
] as const;

const MOCK_NUMBERS = ["+15551111111", "+15552222222", "+15553333333"];
const MOCK_MODELS = [{ name: "My GPT-5 mini", modelId: "gpt-5-mini" }];

const MOCK_AGENTS = [
  {
    name: "Support Agent",
    voice: "alba",
    status: "draft",
    greeting: "Hi, this is Riley from Acme...",
    llm: "default",
    defaultNumber: "+15551111111",
    reserveNumber: "+15553333333",
    maxConcurrentCalls: 1,
    callRecord: true,
  },
  {
    name: "Sales Agent",
    voice: "anna",
    status: "active",
    greeting: "Hello! How can I help you today?",
    llm: "claude-sonnet-4-6",
    defaultNumber: "+15552222222",
    reserveNumber: "—",
    maxConcurrentCalls: 1,
    callRecord: false,
  },
];

export default function Inbound() {
  const [showForm, setShowForm] = useState(false);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Inbound</h1>
        <Button size="sm" onClick={() => setShowForm((v) => !v)}>
          {showForm ? "Закрыть" : "create agent"}
        </Button>
      </div>

      {!showForm ? (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Name</th>
                  <th className="text-left px-4 py-2 font-medium">Voice</th>
                  <th className="text-left px-4 py-2 font-medium">Status</th>
                  <th className="text-left px-4 py-2 font-medium">Greeting</th>
                  <th className="text-left px-4 py-2 font-medium">LLM</th>
                  <th className="text-left px-4 py-2 font-medium">Default #</th>
                  <th className="text-left px-4 py-2 font-medium">Reserve #</th>
                  <th className="text-left px-4 py-2 font-medium">Conc.</th>
                  <th className="text-left px-4 py-2 font-medium">Record</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {MOCK_AGENTS.map((a) => (
                  <tr key={a.name} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-medium">{a.name}</td>
                    <td className="px-4 py-2">
                      <span className="inline-flex px-2 py-0.5 rounded bg-slate-100 text-xs">{a.voice}</span>
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-xs ${a.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}
                      >
                        {a.status}
                      </span>
                    </td>
                    <td className="px-4 py-2 max-w-[180px] truncate" title={a.greeting}>
                      {a.greeting}
                    </td>
                    <td className="px-4 py-2 text-xs">{a.llm}</td>
                    <td className="px-4 py-2 font-mono text-xs">{a.defaultNumber}</td>
                    <td className="px-4 py-2 font-mono text-xs">{a.reserveNumber}</td>
                    <td className="px-4 py-2 text-center">{a.maxConcurrentCalls}</td>
                    <td className="px-4 py-2 text-center">{a.callRecord ? "on" : "off"}</td>
                    <td className="px-4 py-2 text-right space-x-1">
                      <Button size="sm" variant="ghost" disabled title="скоро (этап 2)">
                        Изменить
                      </Button>
                      <Button size="sm" variant="ghost" disabled title="скоро (этап 2)">
                        Удалить
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        // ponytail: no handler in stage 1 — horizontal form mock only
        <div className="flex flex-wrap gap-4 p-5 border rounded-xl bg-white">
          <div className="min-w-[220px] flex-1">
            <label className="block text-sm font-medium mb-1">Agent name</label>
            <input
              placeholder="Support Agent"
              defaultValue=""
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>

          <div className="min-w-[280px] flex-1 basis-[320px]">
            <label className="block text-sm font-medium mb-1">Greeting (точные слова для TTS)</label>
            <textarea
              placeholder="Hi, this is Riley from Acme..."
              rows={2}
              defaultValue=""
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>

          <div className="min-w-[280px] flex-1 basis-[360px]">
            <label className="block text-sm font-medium mb-1">System prompt</label>
            <textarea
              placeholder="You are a friendly... Keep replies under 2 sentences"
              rows={2}
              defaultValue=""
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>

          <div className="min-w-[180px] flex-1">
            <label className="block text-sm font-medium mb-1">Voice</label>
            <select
              defaultValue="alba"
              title="Просмотр доступен — сохранение в этапе 2"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            >
              {VOICES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <p className="text-xs text-slate-400 mt-1">16 голосов, live в этапе 2</p>
          </div>

          <div className="min-w-[220px] flex-1">
            <label className="block text-sm font-medium mb-1">LLM</label>
            <select
              defaultValue="managed"
              title="Просмотр доступен — сохранение в этапе 2"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            >
              <optgroup label="Managed">
                <option value="managed">default (AssemblyAI managed)</option>
              </optgroup>
              <optgroup label="LLM Gateway (AssemblyAI)">
                <option value="claude-sonnet-4-6">claude-sonnet-4-6</option>
                <option value="gpt-5-mini">gpt-5-mini</option>
                <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                <option value="gpt-5.2">gpt-5.2</option>
                <option value="claude-opus-4-6">claude-opus-4-6</option>
                <option value="qwen3-32b">qwen3-32b</option>
              </optgroup>
              <optgroup label="Your models (/dashboard/models)">
                {MOCK_MODELS.map((m) => (
                  <option key={m.name} value={m.modelId}>
                    {m.name} ({m.modelId})
                  </option>
                ))}
              </optgroup>
            </select>
            <p className="text-xs text-slate-400 mt-1">Gateway-модели доступны для выбора, сохранение — этап 2</p>
            <Button size="sm" variant="ghost" disabled title="скоро (этап 2)" className="mt-1">
              add your llm model
            </Button>
          </div>

          <div className="min-w-[180px] flex-1">
            <label className="block text-sm font-medium mb-1">Default number</label>
            <select
              defaultValue=""
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            >
              <option value="">—</option>
              {MOCK_NUMBERS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-[180px] flex-1">
            <label className="block text-sm font-medium mb-1">Reserve number</label>
            <select
              defaultValue=""
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            >
              <option value="">—</option>
              {MOCK_NUMBERS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>

          <div className="w-[140px]">
            <label className="block text-sm font-medium mb-1">Max concurrent</label>
            <input
              type="number"
              defaultValue={1}
              min={1}
              max={10}
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>

          <div className="min-w-[180px] flex-1">
            <label className="block text-sm font-medium mb-1">Fallback when busy</label>
            <select
              defaultValue="forward"
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            >
              <option value="forward">forward</option>
              <option value="agent_pool" disabled>
                agent_pool (этап 2)
              </option>
              <option value="queue" disabled>
                queue (этап 2)
              </option>
              <option value="voicemail" disabled>
                voicemail (этап 2)
              </option>
            </select>
          </div>

          <div className="w-full flex items-center gap-2">
            <input type="checkbox" disabled title="скоро (этап 2)" defaultChecked={false} />
            <span className="text-sm">Запись звонка (OGG/Opus, pre-signed без Auth, ffmpeg -&gt; m4a для Safari)</span>
          </div>

          <div className="w-full flex gap-2 pt-2">
            <Button size="sm" disabled title="скоро (этап 2)">
              Save (draft)
            </Button>
            <Button size="sm" disabled title="POST /v1/agents + PUT /v1/phone-numbers/{number}/agent — этап 2">
              Start / Publish
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
