import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Config } from "./config";
import type { Database } from "./db";
import { ApiError } from "./errors";
import { loginAttempts, sessions } from "./schema";

export const SESSION_COOKIE = "fstack-starter-session";
const MAX_AGE = 60 * 60 * 24 * 7;
const WINDOW_MS = 15 * 60 * 1000;
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

type Actor = { via: "api" | "dashboard"; csrf_token: string };
export type Env = { Variables: { actor: Actor } };

const digest = (value: string) => createHash("sha256").update(value).digest();
const equal = (got: string, wanted: string) => timingSafeEqual(digest(got), digest(wanted));

export function createAuth(db: Database, config: Config) {
  const mac = (namespace: "session" | "csrf", token: string) =>
    createHmac("sha256", config.accessKey).update(namespace + ":" + token).digest("hex");
  const cookieOptions = {
    path: "/api",
    secure: config.environment === "production",
    httpOnly: true,
    sameSite: "Strict",
  } as const;
  const allowedOrigins = new Set(config.allowedOrigins);

  async function login(c: Context<Env>, key: string) {
    const origin = c.req.header("Origin");
    if (c.req.header("Sec-Fetch-Site") === "cross-site" || (origin && !allowedOrigins.has(origin))) {
      throw new ApiError(403, "Sign in from the dashboard origin.");
    }

    const now = Date.now();
    const window = new Date(Math.floor(now / WINDOW_MS) * WINDOW_MS).toISOString();
    const token = randomBytes(32).toString("base64url");
    const result = await db.transaction(async (tx) => {
      // The key is checked before the limit, and the right key never touches the counter:
      // failures from anyone (who may share the user's address) must not lock the user out.
      // Guessing is held off by the key itself (32+ characters, see config.ts).
      if (!equal(key, config.accessKey)) {
        await tx.delete(loginAttempts).where(lt(loginAttempts.window, window));
        // Sharing the counter in MySQL makes the limit atomic across API processes.
        await tx.insert(loginAttempts).values({ window, failures: 0 }).onDuplicateKeyUpdate({
          set: { failures: sql`${loginAttempts.failures}` },
        });
        const [attempt] = await tx.select().from(loginAttempts).where(eq(loginAttempts.window, window)).for("update");
        if (attempt.failures >= 10) return "limited";
        await tx.update(loginAttempts).set({ failures: attempt.failures + 1 }).where(eq(loginAttempts.window, window));
        return "invalid";
      }
      await tx.delete(sessions).where(lt(sessions.expiresAt, new Date(now).toISOString()));
      const previous = getCookie(c, SESSION_COOKIE);
      if (previous) await tx.delete(sessions).where(eq(sessions.id, mac("session", previous)));
      await tx.insert(sessions).values({
        id: mac("session", token),
        expiresAt: new Date(now + MAX_AGE * 1000).toISOString(),
      });
      return "ok";
    }, { isolationLevel: "read committed" });
    if (result === "limited") throw new ApiError(429, "Too many attempts. Try again later.");
    if (result === "invalid") throw new ApiError(401, "That access key is not valid.");
    setCookie(c, SESSION_COOKIE, token, { ...cookieOptions, maxAge: MAX_AGE });
    return { csrf_token: mac("csrf", token) };
  }

  /**
   * Who is calling: the bearer key (it wins when the header is there) or a live dashboard
   * session. Null for no credentials, a wrong key, or an unknown or expired session.
   * CSRF is left to `requireActor`: only writes need it.
   */
  async function currentActor(c: Context<Env>): Promise<Actor | null> {
    const authorization = c.req.header("Authorization");
    if (authorization !== undefined) {
      const key = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
      return key && equal(key, config.accessKey) ? { via: "api", csrf_token: "" } : null;
    }

    const token = getCookie(c, SESSION_COOKIE);
    if (!token) return null;
    const [session] = await db.select({ id: sessions.id }).from(sessions)
      .where(and(eq(sessions.id, mac("session", token)), gt(sessions.expiresAt, new Date().toISOString())))
      .limit(1);
    return session ? { via: "dashboard", csrf_token: mac("csrf", token) } : null;
  }

  const requireActor = createMiddleware<Env>(async (c, next) => {
    const actor = await currentActor(c);
    if (!actor) {
      throw new ApiError(401, c.req.header("Authorization") !== undefined ? "Invalid access key." : "Please sign in.");
    }
    if (actor.via === "dashboard" && !SAFE.has(c.req.method) && !equal(c.req.header("X-CSRF-Token") ?? "", actor.csrf_token)) {
      throw new ApiError(403, "Your session expired. Reload the page.");
    }
    c.set("actor", actor);
    return next();
  });

  async function logout(c: Context<Env>) {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await db.delete(sessions).where(eq(sessions.id, mac("session", token)));
    deleteCookie(c, SESSION_COOKIE, cookieOptions);
  }

  return { login, logout, currentActor, requireActor };
}

export type Auth = ReturnType<typeof createAuth>;
