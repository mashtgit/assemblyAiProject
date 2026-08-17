import { Link } from "react-router-dom";

export default function DocsGettingStarted() {
  return (
    <div className="max-w-4xl mx-auto px-4 py-16">
      <p className="text-sm text-slate-400 mb-2">
        <Link to="/docs" className="hover:text-ink">Документация</Link> / Быстрый старт
      </p>
      <h1 className="text-3xl font-bold mb-8">Быстрый старт</h1>

      <div className="space-y-6">
        <section className="p-6 rounded-xl border border-slate-200">
          <h2 className="font-semibold mb-2">Шаг 1. Вход</h2>
          <p className="text-sm text-slate-500">
            Войдите с помощью Google — аккаунт создаётся автоматически при первом входе.
          </p>
        </section>

        <section className="p-6 rounded-xl border border-slate-200">
          <h2 className="font-semibold mb-2">Шаг 2. Подключение Twilio</h2>
          <p className="text-sm text-slate-500">
            В настройках дашборда нажмите «Подключить Twilio» — вы пройдёте OAuth-флоу и ваш
            аккаунт будет связан с платформой. API-ключи не покидают ваш Twilio-аккаунт.
          </p>
        </section>

        <section className="p-6 rounded-xl border border-slate-200">
          <h2 className="font-semibold mb-2">Шаг 3. Первая кампания</h2>
          <p className="text-sm text-slate-500">
            Создайте кампанию: загрузите список номеров, задайте расписание и опишите
            сценарий агента. Запустите — и следите за результатами в реальном времени.
          </p>
        </section>
      </div>
    </div>
  );
}