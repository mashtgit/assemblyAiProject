import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../config.js";
import { prisma } from "../db/client.js";
import { authGuard } from "../auth/middleware.js";
import { signSession, verifySession } from "../auth/session.js";
import {
  buildGoogleAuthUrl,
  exchangeCodeForIdToken,
  verifyGoogleIdToken,
} from "../auth/google.js";

export interface AuthRoutesOptions {
  config: Config;
}

const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (app, { config }) => {
  // DEV vs PROD: разные домены в проде (Pages ↔ Railway) требуют SameSite=None+Secure,
  // на http://localhost SameSite=None без Secure блокируется браузером.
  const isSecure = config.frontendUrl.startsWith("https://");
  const sessionCookie = {
    name: "session" as const,
    options: {
      httpOnly: true,
      secure: isSecure,
      sameSite: isSecure ? ("none" as const) : ("lax" as const),
      path: "/",
      maxAge: config.sessionTtlSeconds,
    },
  };

  // Шаг 1: редирект на Google.
  // ponytail: state не проверяется — логин-CSRF низкого риска; добавить
  // state-cookie при необходимости жёстче.
  app.get(
    "/auth/google",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (_req, reply) => {
      reply.redirect(buildGoogleAuthUrl(config.google, ""));
    },
  );

  // Шаг 2: колбэк — обмен code на id_token, upsert user, session cookie.
  app.get(
    "/auth/google/callback",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const { code } = req.query as { code?: string };
    if (!code) {
      return reply.code(400).send({ error: "missing code" });
    }
    try {
      const idToken = await exchangeCodeForIdToken(config.google, code);
      const profile = await verifyGoogleIdToken(config.google, idToken);
      const user = await prisma.user.upsert({
        where: { googleId: profile.googleId },
        update: { email: profile.email, name: profile.name, avatarUrl: profile.avatarUrl },
        create: {
          googleId: profile.googleId,
          email: profile.email,
          name: profile.name,
          avatarUrl: profile.avatarUrl,
        },
      });
      const token = signSession({ userId: user.id }, config.sessionSecret, config.sessionTtlSeconds);
      reply.setCookie(sessionCookie.name, token, sessionCookie.options);
      return reply.redirect(`${config.frontendUrl}/dashboard`);
    } catch (err) {
      app.log.error(err, "google auth callback failed");
      return reply.redirect(`${config.frontendUrl}/login?error=google_auth_failed`);
    }
  });

  // Текущий пользователь (для фронта).
  app.get("/auth/me", async (req, reply) => {
    const token = req.cookies?.[sessionCookie.name];
    if (!token) return reply.code(401).send({ error: "unauthorized" });
    try {
      const payload = verifySession(token, config.sessionSecret);
      const user = await prisma.user.findUnique({ where: { id: payload.userId } });
      if (!user) return reply.code(401).send({ error: "unauthorized" });
      return { user };
    } catch {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  // Выход: чистим cookie.
  app.post("/auth/logout", async (_req, reply) => {
    reply.clearCookie(sessionCookie.name, sessionCookie.options);
    return reply.code(204).send();
  });

  // Проверка guard: требует валидную сессию.
  app.get(
    "/auth/me/protected",
    { preHandler: authGuard({ secret: config.sessionSecret }) },
    async (req) => {
      const user = await prisma.user.findUnique({ where: { id: req.userId! } });
      return { user };
    }
  );
};

export default authRoutes;
