import { Plug } from "lucide-react";
import { Button } from "../../theme";

export default function Numbers() {
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Номера</h1>
      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-slate-400">
        <p className="mb-4">Подключите Twilio-аккаунт, чтобы управлять номерами.</p>
        <Button size="sm" variant="secondary" disabled>
          <Plug className="w-4 h-4" /> Подключить Twilio (скоро)
        </Button>
      </div>
    </div>
  );
}