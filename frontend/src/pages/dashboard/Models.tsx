import { useEffect, useState } from "react";
import { Button } from "../../theme";
import { api } from "../../lib/api";

type LlmRow = { id: string; name: string; modelId: string; baseUrl: string; apiKeyLast4: string | null; hasKey: boolean };

export default function Models() {
  const [rows, setRows] = useState<LlmRow[]>([]);
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    try {
      const r = await api.getLlmModels();
      setRows(r.models);
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function create() {
    setErr("");
    try {
      await api.createLlmModel({ name: name.trim(), modelId: modelId.trim(), baseUrl: baseUrl.trim(), apiKey: apiKey.trim() });
      setName("");
      setModelId("");
      setBaseUrl("");
      setApiKey("");
      await load();
    } catch (e) {
      setErr(String((e as Error).message));
    }
  }

  async function del(id: string) {
    setErr("");
    try {
      await api.deleteLlmModel(id);
      await load();
    } catch (e) {
      setErr(String((e as Error).message));
    }
  }

  if (loading) return <div className="p-6 text-slate-400">Загрузка...</div>;

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Models</h1>
      </div>
      {err && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>}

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
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    Моделей пока нет. Добавьте ниже.
                  </td>
                </tr>
              ) : (
                rows.map((m) => (
                  <tr key={m.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-medium">{m.name}</td>
                    <td className="px-4 py-2">
                      <span className="inline-flex px-2 py-0.5 rounded bg-slate-100 text-xs font-mono">{m.modelId}</span>
                    </td>
                    <td className="px-4 py-2 font-mono text-xs truncate max-w-[220px]">{m.baseUrl}</td>
                    <td className="px-4 py-2 font-mono text-xs">{m.apiKeyLast4 ? `****${m.apiKeyLast4}` : "—"}</td>
                    <td className="px-4 py-2 text-right">
                      <Button size="sm" variant="ghost" onClick={() => del(m.id)}>
                        Удалить
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <details className="rounded-xl border border-slate-200 bg-white p-5" open={rows.length === 0}>
        <summary className="font-semibold cursor-pointer">Добавить OpenAI-совместимую модель</summary>
        <div className="grid sm:grid-cols-2 gap-4 mt-4">
          <div>
            <label className="block text-sm font-medium mb-1">Name</label>
            <input placeholder="My GPT-4o" value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Model ID</label>
            <input placeholder="gpt-5-mini" value={modelId} onChange={(e) => setModelId(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium mb-1">Base URL</label>
            <input placeholder="https://api.openai.com/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
            <p className="text-xs text-slate-400 mt-1">https + публичный домен, loopback запрещён</p>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-sm font-medium mb-1">API key</label>
            <input type="password" placeholder="sk-..." value={apiKey} onChange={(e) => setApiKey(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
        </div>
        <div className="flex gap-2 mt-4">
          <Button size="sm" onClick={create} disabled={!name.trim() || !modelId.trim() || !baseUrl.trim() || !apiKey.trim()}>
            Сохранить
          </Button>
        </div>
        <p className="text-xs text-slate-400 mt-2">write-only, GET отдаст ****abcd — ключ не читается обратно</p>
        <p className="text-xs text-slate-400 mt-3">LLM Gateway: https://llm-gateway.assemblyai.com/v1 + ключ AAI (этап 2)</p>
      </details>
    </div>
  );
}
