import {
  ArrowRight,
  BarChart3,
  Headset,
  Phone,
  Plug,
  ShieldCheck,
  Users,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { Button } from "../theme";

const FEATURES = [
  {
    icon: Plug,
    title: "Подключение Twilio за минуту",
    text: "Twilio Connect (OAuth) — без хранения чужих API-ключей. Привязали аккаунт — работаете.",
  },
  {
    icon: Headset,
    title: "Голосовые ИИ-агенты",
    text: "Входящие и исходящие звонки обрабатывает агент на базе AssemblyAI: отвечает, уточняет, переводит.",
  },
  {
    icon: Users,
    title: "Кампании обзвона",
    text: "Списки номеров, расписание, персональный сценарий агента для каждой кампании.",
  },
  {
    icon: BarChart3,
    title: "Статистика и записи",
    text: "Длительность, статусы, транскрипты и записи каждого звонка — в одном дашборде.",
  },
  {
    icon: Phone,
    title: "Управление номерами",
    text: "Маршрутизация входящих, правила обработки, ваш пул номеров под контролем.",
  },
  {
    icon: ShieldCheck,
    title: "Безопасность",
    text: "Ваши ключи не касаются браузера. Всё — за сервером, данные изолированы по тенантам.",
  },
];

export default function Home() {
  const { status } = useAuth();
  const authed = status === "authenticated";
  const isLoading = status === "loading";

  return (
    <>
      {/* Секция 1: Hero */}
      <section className="bg-ink text-white">
        <div className="max-w-6xl mx-auto px-4 py-24 text-center">
          <p className="inline-block text-xs font-medium uppercase tracking-widest text-primary bg-white/5 border border-white/10 rounded-full px-3 py-1 mb-6">
            Колл-центры нового поколения
          </p>
          <h1 className="text-4xl sm:text-5xl font-bold tracking-tight mb-6">
            ИИ-агенты отвечают на звонки, <br className="hidden sm:block" />
            пока вы растёте
          </h1>
          <p className="text-lg text-slate-300 max-w-2xl mx-auto mb-10">
            Подключите свой Twilio-аккаунт, создайте кампанию обзвона — и голосовой агент
            примет входящие и обзвонит список, пока вы спите.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            {isLoading ? (
              <span className="inline-flex h-11 w-44 animate-pulse bg-white/10 rounded-lg" aria-hidden />
            ) : authed ? (
              <Link to="/dashboard">
                <Button size="lg" variant="primary">
                  Перейти в дашборд <ArrowRight className="w-4 h-4" />
                </Button>
              </Link>
            ) : (
              <Link to="/login">
                <Button size="lg" variant="primary">
                  Начать бесплатно <ArrowRight className="w-4 h-4" />
                </Button>
              </Link>
            )}
            <Link to="/docs">
              <Button size="lg" variant="secondary" className="bg-white/10 text-white hover:bg-white/20">
                Документация
              </Button>
            </Link>
          </div>
        </div>
      </section>

      {/* Секция 2: Возможности */}
      <section className="max-w-6xl mx-auto px-4 py-20">
        <h2 className="text-3xl font-bold text-center mb-4">Всё для колл-центра в одном месте</h2>
        <p className="text-slate-500 text-center max-w-2xl mx-auto mb-12">
          От подключения телефонии до аналитики каждого разговора.
        </p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <div key={title} className="p-6 rounded-xl border border-slate-200 bg-white hover:shadow-md transition-shadow">
              <Icon className="w-6 h-6 text-primary mb-4" />
              <h3 className="font-semibold mb-2">{title}</h3>
              <p className="text-sm text-slate-500">{text}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Секция 3: CTA */}
      <section className="bg-surface border-t border-slate-200">
        <div className="max-w-6xl mx-auto px-4 py-20 text-center">
          <h2 className="text-3xl font-bold mb-4">Готовы обзвонить своих клиентов?</h2>
          <p className="text-slate-500 max-w-xl mx-auto mb-10">
            Создайте аккаунт, подключите Twilio и запустите первую кампанию сегодня.
          </p>
          {isLoading ? (
            <span className="inline-flex h-11 w-44 animate-pulse bg-slate-200 rounded-lg mx-auto" aria-hidden />
          ) : authed ? (
            <Link to="/dashboard">
              <Button size="lg">Открыть дашборд</Button>
            </Link>
          ) : (
            <Link to="/login">
              <Button size="lg">Попробовать бесплатно</Button>
            </Link>
          )}
        </div>
      </section>
    </>
  );
}