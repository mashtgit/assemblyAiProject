import { Headset, Phone, PhoneIncoming } from "lucide-react";

const STATS = [
  { label: "Активные кампании", value: "0", icon: Headset },
  { label: "Всего звонков", value: "0", icon: Phone },
  { label: "Входящие сегодня", value: "0", icon: PhoneIncoming },
];

export default function DashboardOverview() {
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Обзор</h1>
      <div className="grid sm:grid-cols-3 gap-4 mb-8">
        {STATS.map(({ label, value, icon: Icon }) => (
          <div key={label} className="p-5 rounded-xl border border-slate-200 bg-white">
            <Icon className="w-5 h-5 text-primary mb-3" />
            <p className="text-2xl font-bold">{value}</p>
            <p className="text-sm text-slate-500">{label}</p>
          </div>
        ))}
      </div>
      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-slate-400">
        Подключите Twilio и создайте первую кампанию, чтобы увидеть статистику.
      </div>
    </div>
  );
}