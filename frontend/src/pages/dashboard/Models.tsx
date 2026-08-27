import { Button } from "../../theme";

const MOCK_MODELS = [
  { name: "My GPT-5 mini", modelId: "gpt-5-mini", baseUrl: "https://api.openai.com/v1", last4: "sk-...abcd" },
  { name: "My Claude", modelId: "claude-sonnet-4-6", baseUrl: "https://api.anthropic.com/v1", last4: "sk-...1234" },
];

export default function Models() {
  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Models</h1>
        <Button size="sm" disabled title="скоро (этап 2)">
          + Добавить модель
        </Button>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden mb-6">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Name</th>
                <th className="text-left px-4 py-2 font-medium">Model ID</th>
                <th className="text-left px-4 py-2 font-medium">Base URL</th>
                <th className="text-left px-4 py-2 font-medium">API key</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {MOCK_MODELS.map((m) => (
                <tr key={m.name} className="border-t border-slate-100">
                  <td className="px-4 py-2 font-medium">{m.name}</td>
                  <td className="px-4 py-2">
                    <span className="inline-flex px-2 py-0.5 rounded bg-slate-100 text-xs font-mono">{m.modelId}</span>
                  </td>
                  <td className="px-4 py-2 font-mono text-xs truncate max-w-[220px]">{m.baseUrl}</td>
                  <td className="px-4 py-2 font-mono text-xs">{m.last4}</td>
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

      <details className="rounded-xl border border-slate-200 bg-white p-5">
        <summary className="font-semibold cursor-pointer">Добавить OpenAI-совместимую модель</summary>
        <div className="grid sm:grid-cols-2 gap-4 mt-4">
          <div>
            <label className="block text-sm font-medium mb-1">Name</label>
            <input
              placeholder="My GPT-4o"
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Model ID</label>
            <input
              placeholder="gpt-5-mini"
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium mb-1">Base URL</label>
            <input
              placeholder="https://api.openai.com/v1"
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
            <p className="text-xs text-slate-400 mt-1">https + публичный домен, loopback запрещён</p>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium mb-1">API key</label>
            <input
              type="password"
              placeholder="sk-..."
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>
        </div>
        <div className="flex gap-2 mt-4">
          <Button size="sm" disabled title="скоро (этап 2)">
            Сохранить
          </Button>
        </div>
        <p className="text-xs text-slate-400 mt-2">write-only, GET отдаст ****abcd — ключ не читается обратно</p>
        <p className="text-xs text-slate-400 mt-3">LLM Gateway: https://llm-gateway.assemblyai.com/v1 + ключ AAI (этап 2)</p>
      </details>
    </div>
  );
}
