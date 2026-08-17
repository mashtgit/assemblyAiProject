import { OAuth2Client } from "google-auth-library";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GoogleProfile {
  googleId: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

export function buildGoogleAuthUrl(cfg: GoogleConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function normalizeProfile(claims: {
  sub?: string;
  email?: string;
  name?: string;
  picture?: string;
}): GoogleProfile {
  if (!claims.sub || !claims.email) {
    throw new Error("google id_token missing sub or email");
  }
  return {
    googleId: claims.sub,
    email: claims.email,
    name: claims.name ?? null,
    avatarUrl: claims.picture ?? null,
  };
}

export async function verifyGoogleIdToken(
  cfg: GoogleConfig,
  idToken: string
): Promise<GoogleProfile> {
  const client = new OAuth2Client(cfg.clientId);
  const ticket = await client.verifyIdToken({ idToken, audience: cfg.clientId });
  const claims = ticket.getPayload();
  if (!claims) throw new Error("google id_token has no payload");
  return normalizeProfile(claims);
}

export async function exchangeCodeForIdToken(
  cfg: GoogleConfig,
  code: string
): Promise<string> {
  const client = new OAuth2Client(cfg.clientId, cfg.clientSecret, cfg.redirectUri);
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) throw new Error("google returned no id_token");
  return tokens.id_token;
}
