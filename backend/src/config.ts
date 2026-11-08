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
  aaiEndpointHost: string;
  nodeEnv: string; // "production" on Railway; debug endpoints gated off there
  assemblyAiApiKey: string; // optional at runtime, required for Voice Agent publish/call
  publicBaseUrl: string; // e.g. https://backend-callmax-env.up.railway.app (for TwiML Stream url)
  twilioApiBase: string; // e.g. https://api.twilio.com (or eu)
  callmaxTwilio: {
    accountSid: string; // CALLMAX_TWILIO_ACCOUNT_SID — app-owned pool account
    authToken: string; // CALLMAX_TWILIO_AUTH_TOKEN — empty = pool disabled
  };
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function optional(name: string, fallback = ""): string {
  return process.env[name] ?? fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl: required("DATABASE_URL"),
    sessionSecret: required("SESSION_SECRET"),
    sessionTtlSeconds: Number(env.SESSION_TTL_SECONDS ?? 60 * 60 * 24 * 7),
    frontendUrl: required("FRONTEND_URL"),
    google: {
      clientId: required("GOOGLE_CLIENT_ID"),
      clientSecret: required("GOOGLE_CLIENT_SECRET"),
      redirectUri: required("GOOGLE_REDIRECT_URI"),
    },
    aaiEndpointHost: env.AAI_ENDPOINT_HOST ?? "agents.us.assemblyai.com",
    nodeEnv: env.NODE_ENV ?? "development",
    assemblyAiApiKey: env.ASSEMBLYAI_API_KEY ?? env.AAI_API_KEY ?? "",
    publicBaseUrl: env.PUBLIC_BASE_URL ?? (() => { throw new Error("Missing required env var: PUBLIC_BASE_URL"); })(),
    twilioApiBase: env.TWILIO_API_BASE ?? "https://api.twilio.com",
    callmaxTwilio: {
      accountSid: optional("CALLMAX_TWILIO_ACCOUNT_SID"),
      authToken: optional("CALLMAX_TWILIO_AUTH_TOKEN"),
    },
  };
}