import { Button } from "../../theme";

// ponytail: mock only, no api calls in stage 1
const MOCK_NUMBERS = [
  { phoneNumber: "+15551111111", friendlyName: "Main", status: "active", agent: "Support Agent" },
  { phoneNumber: "+15552222222", friendlyName: "Sales", status: "active", agent: "—" },
  { phoneNumber: "+15553333333", friendlyName: "Reserve", status: "active", agent: "—" },
];

export default function Numbers() {
  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Номера</h1>

      <div className="p-5 rounded-xl border border-slate-200 bg-white mb-6">
        <h2 className="font-semibold mb-3">Twilio Account</h2>
        <div className="grid sm:grid-cols-2 gap-4 mb-3">
          <div>
            <label className="block text-sm font-medium mb-1">TWILIO_ACCOUNT_SID</label>
            <input
              placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              defaultValue=""
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">TWILIO_AUTH_TOKEN</label>
            <input
              type="password"
              placeholder="****abcd"
              defaultValue=""
              disabled
              title="скоро (этап 2)"
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
            />
          </div>
        </div>
        <Button size="sm" disabled title="скоро (этап 2)">
          Сохранить SID/Token
        </Button>
        <p className="text-xs text-slate-400 mt-2">Twilio: пока без сохранения (этап 2)</p>
      </div>

      <div className="p-5 rounded-xl border border-slate-200 bg-white mb-6">
        <label className="block text-sm font-medium mb-1">Phone numbers (каждый с новой строки, E.164)</label>
        <textarea
          placeholder={"+15551111111\n+15552222222"}
          rows={3}
          disabled
          title="скоро (этап 2)"
          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm disabled:opacity-60"
          defaultValue=""
        />
        <div className="flex gap-2 mt-3">
          <Button size="sm" disabled title="скоро (этап 2)">
            Добавить номера
          </Button>
          <Button size="sm" variant="secondary" disabled title="скоро (этап 2)">
            Проверить в Twilio
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left px-4 py-2 font-medium">Номер</th>
                <th className="text-left px-4 py-2 font-medium">Имя</th>
                <th className="text-left px-4 py-2 font-medium">Статус</th>
                <th className="text-left px-4 py-2 font-medium">Агент</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {MOCK_NUMBERS.map((n) => (
                <tr key={n.phoneNumber} className="border-t border-slate-100">
                  <td className="px-4 py-2 font-mono">{n.phoneNumber}</td>
                  <td className="px-4 py-2">{n.friendlyName}</td>
                  <td className="px-4 py-2">
                    <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs">{n.status}</span>
                  </td>
                  <td className="px-4 py-2">{n.agent}</td>
                  <td className="px-4 py-2 text-right">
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
    </div>
  );
}
