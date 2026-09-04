import { Plug } from "lucide-react";
import { Button } from "../../theme";

export default function Settings() {
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold mb-6">Settings</h1>
      <div className="p-6 rounded-xl border border-slate-200 bg-white">
        <h2 className="font-semibold mb-2">Twilio connection</h2>
        <p className="text-sm text-slate-500 mb-4">
          Link your Twilio account via Twilio Connect — secure OAuth, keys are never
          shared with the platform.
        </p>
        <Button size="sm" variant="secondary" disabled>
          <Plug className="w-4 h-4" /> Connect Twilio (soon)
        </Button>
      </div>
    </div>
  );
}