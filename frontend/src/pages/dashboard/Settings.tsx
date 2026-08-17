import { Plug } from "lucide-react";
import { Button } from "../../theme";

export default function Settings() {
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold mb-6">Настройки</h1>
      <div className="p-6 rounded-xl border border-slate-200 bg-white">
        <h2 className="font-semibold mb-2">Подключение Twilio</h2>
        <p className="text-sm text-slate-500 mb-4">
          Свяжите аккаунт Twilio через Twilio Connect — это безопасный OAuth, ключи не
          передаются платформе.
        </p>
        <Button size="sm" variant="secondary" disabled>
          <Plug className="w-4 h-4" /> Подключить Twilio (скоро)
        </Button>
      </div>
    </div>
  );
}