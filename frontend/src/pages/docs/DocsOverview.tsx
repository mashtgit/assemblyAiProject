import { BookOpen } from "lucide-react";
import { Link } from "react-router-dom";

export default function DocsOverview() {
  return (
    <div className="max-w-4xl mx-auto px-4 py-16">
      <div className="flex items-center gap-3 mb-8">
        <BookOpen className="w-8 h-8 text-primary" />
        <h1 className="text-3xl font-bold">Документация</h1>
      </div>
      <p className="text-slate-500 mb-12">
        Введение в CallCenter AI: как работает платформа и с чего начать.
      </p>

      <div className="space-y-6">
        <section className="p-6 rounded-xl border border-slate-200">
          <h2 className="font-semibold mb-2">Что такое CallCenter AI?</h2>
          <p className="text-sm text-slate-500">
            Платформа для колл-центров: подключаете свой Twilio-аккаунт, создаёте голосовых
            ИИ-агентов и кампании обзвона. Все звонки обрабатываются автоматически, а вы
            получаете статистику и записи.
          </p>
        </section>

        <section className="p-6 rounded-xl border border-slate-200">
          <h2 className="font-semibold mb-2">Как это работает</h2>
          <ol className="text-sm text-slate-500 list-decimal list-inside space-y-2">
            <li>Войдите через Google и создайте аккаунт.</li>
            <li>Подключите Twilio через Twilio Connect — без передачи ключей.</li>
            <li>Создайте кампанию: список номеров, расписание, сценарий агента.</li>
            <li>Запустите обзвон и следите за статистикой в дашборде.</li>
          </ol>
        </section>

        <Link
          to="/docs/getting-started"
          className="inline-flex items-center gap-2 text-primary font-medium hover:underline"
        >
          Перейти к быстрому старту →
        </Link>
      </div>
    </div>
  );
}