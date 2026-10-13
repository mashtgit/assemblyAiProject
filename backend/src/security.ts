import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";

export const RATE_LIMIT_MAX = 300;
export const RATE_LIMIT_WINDOW = "1 minute";
export const AUTH_RATE_LIMIT_MAX = 30;

// Twilio шлёт вебхуки пачками + WS-хендшейк нельзя душить лимитом.
// План писал allowList как список URL — у rate-limit allowList это IP/функция,
// поэтому оборачиваем префиксы в функцию (технически корректный эквивалент).
export const SKIP_RATE_LIMIT_PREFIXES = [
  "/twilio/voice",
  "/twilio/status",
  "/twilio/recording-callback",
  "/twilio/transcript",
  "/media-stream",
];

export function shouldSkipRateLimit(url: string): boolean {
  const path = url.split("?")[0].replace(/\/$/, "") || "/";
  return SKIP_RATE_LIMIT_PREFIXES.some(
    (p) => path === p || path.startsWith(p + "/"),
  );
}

export async function registerSecurity(
  app: FastifyInstance,
  opts?: { max?: number; timeWindow?: string },
): Promise<void> {
  // ponytail: Pages (callmax.pages.dev) грузит <audio> с Railway — helmet по
  // умолчанию шлёт CORP same-origin и браузер блочит 200 OK (ERR_BLOCKED_BY_RESPONSE).
  // cross-origin чинит Play; остальное (куки-авторизация) не меняется.
  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } });
  await app.register(rateLimit, {
    max: opts?.max ?? RATE_LIMIT_MAX,
    timeWindow: opts?.timeWindow ?? RATE_LIMIT_WINDOW,
    allowList: (req) => shouldSkipRateLimit(req.url ?? ""),
  });
}
