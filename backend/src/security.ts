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

function originAllowed(origin: string, frontendOrigin: { origin: string; isLocal: boolean }): boolean {
  if (origin === frontendOrigin.origin) return true;
  if (!frontendOrigin.isLocal) return false;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

export async function registerSecurity(
  app: FastifyInstance,
  opts?: { max?: number; timeWindow?: string; frontendUrl?: string },
): Promise<void> {
  // CSRF: the session cookie is SameSite=None in prod (Pages ↔ Railway are
  // different sites), so browsers attach it cross-site. CORS only stops
  // reading responses, not sending simple (form) POSTs. Reject mutating
  // requests whose Origin is present but not the frontend's. Requests with
  // no Origin (curl, Twilio webhooks) are server-to-server and pass.
  if (opts?.frontendUrl) {
    let frontendOrigin: { origin: string; isLocal: boolean } | null = null;
    try {
      const u = new URL(opts.frontendUrl);
      frontendOrigin = { origin: u.origin, isLocal: u.hostname === "localhost" || u.hostname === "127.0.0.1" };
    } catch {
      // Unparsable frontendUrl: skip the check rather than lock everyone out,
      // but never silently — a disabled CSRF guard must be visible in logs.
      console.warn(JSON.stringify({ event: "security_origin_check_disabled", reason: "unparsable frontendUrl" }));
    }
    if (frontendOrigin) {
      const allowed = frontendOrigin;
      app.addHook("onRequest", async (req, reply) => {
        if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
        const origin = req.headers.origin;
        if (origin && !originAllowed(origin, allowed)) {
          await reply.code(403).send({ error: "forbidden origin" });
        }
      });
    }
  }
  // ponytail: Pages (callmax.pages.dev) грузит <audio> с Railway — helmet по
  // умолчанию шлёт CORP same-origin и браузер блочит 200 OK (ERR_BLOCKED_BY_RESPONSE).
  // cross-origin чинит Play; остальное (куки-авторизация) не меняется.
  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } });
  await app.register(rateLimit, {
    max: opts?.max ?? RATE_LIMIT_MAX,
    timeWindow: opts?.timeWindow ?? RATE_LIMIT_WINDOW,
    allowList: (req) => shouldSkipRateLimit(req.url ?? ""),
  });

  // CSP report collector for the Pages report-only policy (frontend/public/_headers).
  // Browsers POST application/csp-report (legacy) or application/reports+json;
  // both are unauthenticated by design and only logged (truncated). The global
  // rate limit above applies.
  for (const contentType of ["application/csp-report", "application/reports+json"]) {
    app.addContentTypeParser(contentType, { parseAs: "string" }, (_req, body, done) => {
      try {
        done(null, JSON.parse(body as string));
      } catch {
        done(null, {});
      }
    });
  }
  app.post("/csp-report", async (req, reply) => {
    const report = (req.body ?? {}) as Record<string, unknown>;
    const inner = (report["csp-report"] ?? report) as Record<string, unknown>;
    const pick = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");
    app.log.warn({
      event: "csp_report",
      documentUri: pick(inner["document-uri"]),
      violatedDirective: pick(inner["violated-directive"]),
      blockedUri: pick(inner["blocked-uri"]),
    }, "CSP report");
    return reply.code(204).send();
  });
}
