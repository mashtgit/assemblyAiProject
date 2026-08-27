import { useEffect, useState } from "react";
import { Button } from "../../theme";
import { api } from "../../lib/api";

type PhoneRow = { id: string; phoneNumber: string; friendlyName: string | null; status: string };

export default function Numbers() {
  const [account, setAccount] = useState<{ accountSid: string; last4: string | null } | null>(null);
  const [phones, setPhones] = useState<PhoneRow[]>([]);
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [bulk, setBulk] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    try {
      const [a, p] = await Promise.all([api.getTwilioAccount(), api.getPhoneNumbers()]);
      setAccount(a.account);
      setPhones(p.phoneNumbers);
    } catch (e) {
      setErr(String((e as Error).message));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function saveAccount() {
    setErr("");
    try {
      await api.saveTwilioAccount({ accountSid: sid.trim(), authToken: token.trim() });
      setSid("");
      setToken("");
      await load();
    } catch (e) {
      setErr(String((e as Error).message));
    }
  }

  async function addNumbers() {
    setErr("");
    try {
      await api.addPhoneNumbers(bulk);
      setBulk("");
      await load();
    } catch (e) {
      setErr(String((e as Error).message));
    }
  }

  async function del(id: string) {
    setErr("");
    try {
      await api.deletePhoneNumber(id);
      await load();
    } catch (e) {
      setErr(String((e as Error).message));
    }
  }

  if (loading) return <div className="p-6 text-slate-400">Загрузка...</div>;

  return (
    <div>
      <h1 className="text-2xl font-bold mb-6">Номера</h1>
      {err && <div className="mb-4 p-3 rounded-lg bg-red-50 text-red-700 text-sm">{err}</div>}

      <div className="p-5 rounded-xl border border-slate-200 bg-white mb-6">
        <h2 className="font-semibold mb-3">Twilio Account {account ? <span className="text-xs font-normal text-emerald-600">• {account.accountSid.slice(0, 6)}... ****{account.last4}</span> : <span className="text-xs font-normal text-slate-400">• не подключен</span>}</h2>
        <div className="grid sm:grid-cols-2 gap-4 mb-3">
          <div>
            <label className="block text-sm font-medium mb-1">TWILIO_ACCOUNT_SID</label>
            <input
              placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              value={sid}
              onChange={(e) => setSid(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">TWILIO_AUTH_TOKEN</label>
            <input type="password" placeholder="****abcd" value={token} onChange={(e) => setToken(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm" />
          </div>
        </div>
        <Button size="sm" onClick={saveAccount} disabled={!sid.trim() || !token.trim()}>
          Сохранить SID/Token
        </Button>
        <p className="text-xs text-slate-400 mt-2">Токен шифруется AES-GCM (SESSION_SECRET), в GET — только ****last4</p>
      </div>

      <div className="p-5 rounded-xl border border-slate-200 bg-white mb-6">
        <label className="block text-sm font-medium mb-1">Phone numbers (каждый с новой строки, E.164)</label>
        <textarea
          placeholder={"+15551111111\n+15552222222"}
          rows={3}
          value={bulk}
          onChange={(e) => setBulk(e.target.value)}
          className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm"
        />
        <div className="flex gap-2 mt-3">
          <Button size="sm" onClick={addNumbers} disabled={!bulk.trim()}>
            Добавить номера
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
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {phones.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                    Номеров пока нет. Добавьте выше через textarea.
                  </td>
                </tr>
              ) : (
                phones.map((n) => (
                  <tr key={n.id} className="border-t border-slate-100">
                    <td className="px-4 py-2 font-mono">{n.phoneNumber}</td>
                    <td className="px-4 py-2">{n.friendlyName ?? "—"}</td>
                    <td className="px-4 py-2">
                      <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs">{n.status}</span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Button size="sm" variant="ghost" onClick={() => del(n.id)}>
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
    </div>
  );
}
