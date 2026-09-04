import { Button } from "../../theme";

export default function Outbound() {
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Outbound</h1>
      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-slate-400">
        <p className="mb-4">Stage 2 placeholder. Fields: agent name, system prompt, greeting, voice, LLM, targets (textarea + Upload CSV), callerId, Save/Start.</p>
        <Button size="sm" variant="secondary" disabled title="coming in stage 2">
          Configure outbound (stage 2)
        </Button>
      </div>
    </div>
  );
}
