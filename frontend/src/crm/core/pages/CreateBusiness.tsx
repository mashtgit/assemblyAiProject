import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../../../theme";
import TimezonePicker from "../components/TimezonePicker";
import { industryLabel, templateOptions } from "../../templates";
import { crmApi, type PublishedTemplate } from "../api";

type Step = "industry" | "template" | "details" | "review";

const STEPS: { id: Step; label: string }[] = [
  { id: "industry", label: "Industry" },
  { id: "template", label: "Template" },
  { id: "details", label: "Details" },
  { id: "review", label: "Review" },
];

export default function CreateBusiness() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("industry");
  const [industry, setIndustry] = useState<string>(() => templateOptions()[0]?.key ?? "");
  const [templates, setTemplates] = useState<PublishedTemplate[]>([]);
  const [template, setTemplate] = useState<PublishedTemplate | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

  useEffect(() => {
    if (step !== "template") return;
    let active = true;
    setErr("");
    crmApi.listTemplates()
      .then((r) => {
        if (!active) return;
        const forIndustry = r.templates.filter((t) => t.industryKey === industry);
        setTemplates(forIndustry);
        setTemplate(forIndustry[0] ?? null);
      })
      .catch((e) => { if (active) setErr(String((e as Error).message)); });
    return () => { active = false; };
  }, [step, industry]);

  function nextFromIndustry() {
    setTemplate(null);
    setStep("template");
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!template?.versionId) {
      setErr("no published template for this industry");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const { business } = await crmApi.createBusiness({
        name: name.trim(),
        industry,
        timezone,
        templateVersionId: template.versionId,
      });
      navigate(`/businesses/${business.id}/crm`);
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold mb-6">Create New CRM</h1>
      {err && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>}

      <ol className="flex gap-2 mb-6 text-sm" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li
            key={s.id}
            aria-current={s.id === step ? "step" : undefined}
            className={`rounded-full px-3 py-1 ${s.id === step ? "bg-primary text-white" : "bg-slate-100 text-slate-500"}`}
          >
            {i + 1}. {s.label}
          </li>
        ))}
      </ol>

      {step === "industry" && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold mb-4">Industry</h2>
          <div className="grid gap-2">
            {templateOptions().map((option) => (
              <label key={option.key} className="flex items-center gap-3 rounded-lg border border-slate-200 p-3">
                <input
                  type="radio"
                  name="industry"
                  value={option.key}
                  checked={industry === option.key}
                  onChange={() => setIndustry(option.key)}
                />
                <span>{industryLabel(option.key)}</span>
              </label>
            ))}
          </div>
          <div className="mt-4">
            <Button size="sm" onClick={nextFromIndustry}>Continue</Button>
          </div>
        </section>
      )}

      {step === "template" && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold mb-4">Template</h2>
          {templates.length === 0 && !err && <p className="text-sm text-slate-400">Loading templates...</p>}
          <div className="grid gap-2">
            {templates.map((t) => (
              <label key={t.id} className="flex items-center gap-3 rounded-lg border border-slate-200 p-3">
                <input
                  type="radio"
                  name="template"
                  checked={template?.id === t.id}
                  onChange={() => setTemplate(t)}
                />
                <span>
                  <span className="font-medium">{t.name}</span>
                  <span className="ml-2 text-sm text-slate-500">v{t.version}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setStep("industry")}>Back</Button>
            <Button size="sm" disabled={!template} onClick={() => setStep("details")}>Continue</Button>
          </div>
        </section>
      )}

      {step === "details" && (
        <form onSubmit={(e) => { e.preventDefault(); setStep("review"); }} className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold mb-4">Details</h2>
          <label htmlFor="new-business-name" className="block text-sm font-medium mb-1">Name</label>
          <input
            id="new-business-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm mb-4"
          />
          <label htmlFor="new-business-timezone" className="block text-sm font-medium mb-1">Timezone</label>
          <TimezonePicker
            id="new-business-timezone"
            value={timezone}
            onChange={setTimezone}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
          />
          <p className="mt-1 mb-4 text-xs text-slate-500">detected from your browser — confirm or change</p>
          <div className="mt-4 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setStep("template")} type="button">Back</Button>
            <Button size="sm" type="submit" disabled={!name.trim()}>Continue</Button>
          </div>
        </form>
      )}

      {step === "review" && (
        <form onSubmit={create} className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-semibold mb-4">Review</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-slate-500">Name</dt>
            <dd className="font-medium">{name}</dd>
            <dt className="text-slate-500">Industry</dt>
            <dd>{industryLabel(industry)}</dd>
            <dt className="text-slate-500">Template</dt>
            <dd>{template?.name} (v{template?.version})</dd>
            <dt className="text-slate-500">Timezone</dt>
            <dd>{timezone}</dd>
          </dl>
          <div className="mt-4 flex gap-2">
            <Button size="sm" variant="secondary" type="button" onClick={() => setStep("details")}>Back</Button>
            <Button size="sm" type="submit" disabled={busy}>{busy ? "Creating..." : "Create business"}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
