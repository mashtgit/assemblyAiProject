import { Button } from "../../theme";

export default function Outbound() {
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Outbound</h1>
      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-slate-400">
        <p className="mb-4">Заглушка этапа 2. Поля: agent name, system prompt, greeting, voice, LLM, targets (textarea + Upload CSV), callerId, Save/Start.</p>
        <Button size="sm" variant="secondary" disabled title="скоро (этап 2)">
          Настроить outbound (этап 2)
        </Button>
      </div>
    </div>
  );
}
