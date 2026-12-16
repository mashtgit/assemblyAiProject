export interface Config {
  port: number;
  databaseUrl: string;
  sessionSecret: string;
  sessionTtlSeconds: number;
  frontendUrl: string;
  google: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  };
  aaiStreamingHost: string; // STT v3
  aaiTtsHost: string; // AssemblyAI TTS
  aaiLlmGatewayBaseUrl: string;
  aaiSttMode: string; // balanced | min_latency | max_accuracy
  aaiVoiceFocus: boolean;
  geminiPlatformApiKey: string; // platform-owned custom TTS; empty = disabled
  // If set, contains the service account JSON string (parsed from GEMINI_PLATFORM_API).
  geminiPlatformApiKeyJson?: string;
  nodeEnv: string; // "production" on Railway; debug endpoints gated off there
  adminToken: string; // platform admin (/api/admin/*); empty = admin API disabled
  assemblyAiApiKey: string; // optional at runtime, required for Voice Agent publish/call
  publicBaseUrl: string; // e.g. https://backend-callmax-env.up.railway.app (for TwiML Stream url)
  twilioApiBase: string; // e.g. https://api.twilio.com (or eu)
  callmaxTwilio: {
    accountSid: string; // CALLMAX_TWILIO_ACCOUNT_SID — app-owned pool account
    authToken: string; // CALLMAX_TWILIO_AUTH_TOKEN — empty = pool disabled
  };
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function optional(env: NodeJS.ProcessEnv, name: string, fallback = ""): string {
  return env[name] ?? fallback;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined) return 3000;
  if (raw === "") throw new Error("Invalid PORT: empty string");
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid PORT: ${JSON.stringify(raw)}`);
  }
  return n;
}

function parseTtlSeconds(raw: string | undefined): number {
  if (raw === undefined) return 60 * 60 * 24 * 7;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid SESSION_TTL_SECONDS: ${JSON.stringify(raw)}`);
  }
  return n;
}

const VALID_STT_MODES = new Set(["min_latency", "balanced", "max_accuracy"]);

function parseSttMode(raw: string | undefined): string {
  if (raw === undefined) return "balanced";
  if (!VALID_STT_MODES.has(raw)) {
    throw new Error(`Invalid AAI_STT_MODE: ${JSON.stringify(raw)}`);
  }
  return raw;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: parsePort(env.PORT),
    databaseUrl: required(env, "DATABASE_URL"),
    sessionSecret: required(env, "SESSION_SECRET"),
    sessionTtlSeconds: parseTtlSeconds(env.SESSION_TTL_SECONDS),
    frontendUrl: required(env, "FRONTEND_URL"),
    google: {
      clientId: required(env, "GOOGLE_CLIENT_ID"),
      clientSecret: required(env, "GOOGLE_CLIENT_SECRET"),
      redirectUri: required(env, "GOOGLE_REDIRECT_URI"),
    },
    aaiStreamingHost: env.AAI_STREAMING_HOST ?? "streaming.us.assemblyai.com",
    aaiTtsHost: env.AAI_TTS_HOST ?? "tts.us.assemblyai.com",
    aaiLlmGatewayBaseUrl: env.AAI_LLM_GATEWAY_URL ?? "https://llm-gateway.assemblyai.com/v1",
    aaiSttMode: parseSttMode(env.AAI_STT_MODE),
    aaiVoiceFocus: env.AAI_VOICE_FOCUS === "1",
    geminiPlatformApiKey: env.GEMINI_PLATFORM_API ?? "",
    // If GEMINI_PLATFORM_API is a service account JSON string, parse it;
    // otherwise treat it as a bare API key for backward compatibility.
    geminiPlatformApiKeyJson: (() => {
      const val = env.GEMINI_PLATFORM_API ?? "";
      try {
        const parsed = JSON.parse(val);
        if (parsed.client_email && parsed.private_key) return val; // service account JSON string
        return ""; // it's already a bare key
      } catch {
        return ""; // not valid JSON, treat as API key
      }
    })(),
    nodeEnv: env.NODE_ENV ?? "development",
    adminToken: env.ADMIN_TOKEN ?? "",
    assemblyAiApiKey: env.ASSEMBLYAI_API_KEY ?? env.AAI_API_KEY ?? "",
    publicBaseUrl: env.PUBLIC_BASE_URL ?? (() => { throw new Error("Missing required env var: PUBLIC_BASE_URL"); })(),
    twilioApiBase: env.TWILIO_API_BASE ?? "https://api.twilio.com",
    callmaxTwilio: {
      accountSid: optional(env, "CALLMAX_TWILIO_ACCOUNT_SID"),
      authToken: optional(env, "CALLMAX_TWILIO_AUTH_TOKEN"),
    },
  };
}