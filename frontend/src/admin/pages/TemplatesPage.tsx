import { useCallback, useEffect, useState, type FormEvent } from "react";
import { adminApi, type AdminTemplate } from "../api";
import { industryLabel, templateOptions } from "../../crm/templates";

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<AdminTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [industryKey, setIndustryKey] = useState(() => templateOptions()[0]?.key ?? "");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    adminApi.listTemplates()
      .then((r) => setTemplates(r.templates))
      .catch((e) => setError(String((e as Error).message)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await adminApi.createTemplate({ key: key.trim(), name: name.trim(), industryKey });
      setKey("");
      setName("");
      load();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  async function transition(templateId: string, versionId: string, action: "publish" | "archive") {
    setError("");
    try {
      if (action === "publish") await adminApi.publishVersion(templateId, versionId);
      else await adminApi.archiveVersion(templateId, versionId);
      load();
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  async function newVersion(templateId: string) {
    setError("");
    try {
      await adminApi.createVersion(templateId);
      load();
    } catch (e) {
      setError(String((e as Error).message));
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Templates</h1>
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <form onSubmit={create} className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="font-semibold mb-4">Create template</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="text-sm">
            Key
            <input required value={key} onChange={(e) => setKey(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm">
            Name
            <input required value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
          </label>
          <label className="text-sm">
            Industry
            <select value={industryKey} onChange={(e) => setIndustryKey(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              {templateOptions().map((option) => (
                <option key={option.key} value={option.key}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>
        <button type="submit" disabled={busy} className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-dark disabled:opacity-50">
          {busy ? "Creating..." : "Create"}
        </button>
      </form>

      {loading && <p className="text-sm text-slate-400">Loading...</p>}
      <ul className="grid gap-3">
        {templates.map((t) => (
          <li key={t.id} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-semibold">{t.name} <span className="text-sm font-normal text-slate-500">({t.key})</span></p>
                <p className="text-xs text-slate-500">{industryLabel(t.industryKey)}</p>
              </div>
              <button type="button" onClick={() => void newVersion(t.id)} className="rounded-lg bg-slate-100 px-3 py-1.5 text-sm font-medium hover:bg-slate-200">
                New version
              </button>
            </div>
            <ul className="mt-3 grid gap-2 border-t border-slate-100 pt-3">
              {t.versions.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-3">
                  <p className="text-xs text-slate-500">
                    <span>v{v.version} · {v.lifecycle}</span>
                    <span className="ml-3">modules: {v.modules.length}</span>
                  </p>
                  <div className="flex gap-2">
                    {v.lifecycle === "draft" && (
                      <button type="button" onClick={() => void transition(t.id, v.id, "publish")} className="rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-dark">
                        Publish
                      </button>
                    )}
                    {v.lifecycle !== "archived" && (
                      <button type="button" onClick={() => void transition(t.id, v.id, "archive")} className="rounded-lg bg-slate-100 px-3 py-1.5 text-sm font-medium hover:bg-slate-200">
                        Archive
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
