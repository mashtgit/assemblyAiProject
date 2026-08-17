import { Chrome, Headset } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { Button } from "../theme";

export default function Login() {
  const { status } = useAuth();
  const error = new URLSearchParams(window.location.search).get("error");

  return (
    <div className="min-h-[70vh] grid place-items-center px-4">
      <div className="w-full max-w-sm text-center">
        <div className="flex items-center justify-center gap-2 mb-6">
          <Headset className="w-8 h-8 text-primary" />
          <span className="text-xl font-bold">CallCenter AI</span>
        </div>

        <h1 className="text-2xl font-bold mb-2">Вход в аккаунт</h1>
        <p className="text-sm text-slate-500 mb-8">
          Продолжите через Google — аккаунт создастся автоматически.
        </p>

        {error && (
          <p className="mb-4 text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-4 py-2">
            Не удалось войти. Попробуйте ещё раз.
          </p>
        )}

        {status === "loading" ? (
          <p className="text-slate-400">Проверяем сессию…</p>
        ) : (
          <a href={api.googleLoginUrl()} className="block">
            <Button size="lg" className="w-full" variant="secondary">
              <Chrome className="w-5 h-5" />
              Войти через Google
            </Button>
          </a>
        )}

        <p className="mt-8 text-xs text-slate-400">
          Нажимая «Войти», вы соглашаетесь с условиями использования.
        </p>
        <p className="mt-2 text-sm">
          <Link to="/" className="text-primary hover:underline">← На главную</Link>
        </p>
      </div>
    </div>
  );
}