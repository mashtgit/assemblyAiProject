import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

type ToastKind = "error" | "success" | "warn" | "info";

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  error: (message: string) => void;
  success: (message: string) => void;
  warn: (message: string) => void;
  info: (message: string) => void;
}

const ToastCtx = createContext<ToastApi | null>(null);

const AUTO_DISMISS_MS = 5000;
const MAX_VISIBLE = 5;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const push = useCallback((kind: ToastKind, message: string) => {
    const id = nextId.current++;
    setItems((prev) => {
      const next = [...prev, { id, kind, message }];
      // ponytail: ring buffer, drop oldest if over MAX_VISIBLE
      return next.length > MAX_VISIBLE ? next.slice(next.length - MAX_VISIBLE) : next;
    });
    setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, AUTO_DISMISS_MS);
  }, []);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const api = useMemo<ToastApi>(() => ({
    error: (m) => push("error", m),
    success: (m) => push("success", m),
    warn: (m) => push("warn", m),
    info: (m) => push("info", m),
  }), [push]);

  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div
        className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm"
        role="status"
        aria-live="polite"
        aria-atomic="false"
      >
        {items.map((t) => (
          <ToastView key={t.id} item={t} onDismiss={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

function ToastView({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const style = STYLE[item.kind];
  const Icon = ICON[item.kind];
  return (
    <div
      className={`flex items-start gap-2 px-3 py-2 rounded-lg shadow-lg border text-sm ${style.bg} ${style.border} ${style.text}`}
      role={item.kind === "error" ? "alert" : "status"}
    >
      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${style.icon}`} />
      <span className="flex-1 break-words">{item.message}</span>
      <button
        onClick={onDismiss}
        className="opacity-60 hover:opacity-100 cursor-pointer"
        aria-label="Dismiss"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

const STYLE: Record<ToastKind, { bg: string; border: string; text: string; icon: string }> = {
  error: { bg: "bg-red-50", border: "border-red-200", text: "text-red-800", icon: "text-red-500" },
  success: { bg: "bg-emerald-50", border: "border-emerald-200", text: "text-emerald-800", icon: "text-emerald-500" },
  warn: { bg: "bg-amber-50", border: "border-amber-200", text: "text-amber-800", icon: "text-amber-500" },
  info: { bg: "bg-sky-50", border: "border-sky-200", text: "text-sky-800", icon: "text-sky-500" },
};

const ICON: Record<ToastKind, typeof AlertCircle> = {
  error: AlertCircle,
  success: CheckCircle2,
  warn: AlertCircle,
  info: Info,
};

export function useToast(): ToastApi {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
