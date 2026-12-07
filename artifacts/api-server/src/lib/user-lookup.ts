import type { Request, Response } from "express";
import { getAuthUserId } from "./auth";
import { logger } from "./logger";
import {
  SlidingWindowRateLimiter,
  type RateLimitRule,
} from "./recover-email";

/**
 * Directory lookup limits. Unset env vars use these defaults; production env
 * is not required to change. Invalid values fall back to the default.
 *
 *   USER_LOOKUP_WINDOW_MS           60000
 *   USER_LOOKUP_ANON_IP_LIMIT       30     unauthenticated requests per IP
 *   USER_LOOKUP_IP_LIMIT            600    authenticated requests per IP
 *   USER_LOOKUP_USER_LIMIT          120    authenticated requests per user
 *   USER_LOOKUP_PHONE_WINDOW_MS     60000
 *   USER_LOOKUP_PHONE_ANON_IP_LIMIT 5
 *   USER_LOOKUP_PHONE_IP_LIMIT      5
 *   USER_LOOKUP_PHONE_USER_LIMIT    5
 *
 * Find People sends a request per keystroke, so the signed-in user budget
 * allows a short burst of name searches. Phone is not a client feature, so
 * its budget is much smaller. Limits are in-process. Production runs one
 * Render instance, which matches that.
 */
export type UserLookupLimitConfig = {
  windowMs: number;
  anonIp: number;
  ip: number;
  user: number;
  phoneWindowMs: number;
  phoneAnonIp: number;
  phoneIp: number;
  phoneUser: number;
};

export type LookupRow = {
  id: string;
  displayName: string | null;
  username: string | null;
  phone: string | null;
  avatar: string | null;
  statusMessage: string | null;
  preferredLanguage: string | null;
  isOnline: boolean;
  lastSeen: number | null;
  accountType: string | null;
};

export type PublicLookupUser = {
  id: string;
  displayName: string | null;
  username: string | null;
  avatar: string | null;
  statusMessage: string | null;
  preferredLanguage: string | null;
  phone?: string | null;
  accountType?: string | null;
  isOnline?: boolean;
  lastSeen?: number | null;
};

const DEFAULTS: UserLookupLimitConfig = {
  windowMs: 60_000,
  anonIp: 30,
  ip: 600,
  user: 120,
  phoneWindowMs: 60_000,
  phoneAnonIp: 5,
  phoneIp: 5,
  phoneUser: 5,
};

export type UserLookupRoute = "GET /api/users/find" | "GET /api/users/:id";

type LookupLimiters = {
  anonIp: SlidingWindowRateLimiter;
  ip: SlidingWindowRateLimiter;
  user: SlidingWindowRateLimiter;
  phoneAnonIp: SlidingWindowRateLimiter;
  phoneIp: SlidingWindowRateLimiter;
  phoneUser: SlidingWindowRateLimiter;
};

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.floor(value);
}

export function userLookupLimitConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): UserLookupLimitConfig {
  return {
    windowMs: positiveInt(env["USER_LOOKUP_WINDOW_MS"], DEFAULTS.windowMs),
    anonIp: positiveInt(env["USER_LOOKUP_ANON_IP_LIMIT"], DEFAULTS.anonIp),
    ip: positiveInt(env["USER_LOOKUP_IP_LIMIT"], DEFAULTS.ip),
    user: positiveInt(env["USER_LOOKUP_USER_LIMIT"], DEFAULTS.user),
    phoneWindowMs: positiveInt(env["USER_LOOKUP_PHONE_WINDOW_MS"], DEFAULTS.phoneWindowMs),
    phoneAnonIp: positiveInt(env["USER_LOOKUP_PHONE_ANON_IP_LIMIT"], DEFAULTS.phoneAnonIp),
    phoneIp: positiveInt(env["USER_LOOKUP_PHONE_IP_LIMIT"], DEFAULTS.phoneIp),
    phoneUser: positiveInt(env["USER_LOOKUP_PHONE_USER_LIMIT"], DEFAULTS.phoneUser),
  };
}

function rule(windowMs: number, max: number): RateLimitRule[] {
  return [{ windowMs, max }];
}

export function createUserLookupLimiters(
  config: UserLookupLimitConfig,
  now: () => number = Date.now,
): LookupLimiters {
  return {
    anonIp: new SlidingWindowRateLimiter(rule(config.windowMs, config.anonIp), now),
    ip: new SlidingWindowRateLimiter(rule(config.windowMs, config.ip), now),
    user: new SlidingWindowRateLimiter(rule(config.windowMs, config.user), now),
    phoneAnonIp: new SlidingWindowRateLimiter(rule(config.phoneWindowMs, config.phoneAnonIp), now),
    phoneIp: new SlidingWindowRateLimiter(rule(config.phoneWindowMs, config.phoneIp), now),
    phoneUser: new SlidingWindowRateLimiter(rule(config.phoneWindowMs, config.phoneUser), now),
  };
}

let singleton: LookupLimiters | null = null;

export function userLookupLimiters(): LookupLimiters {
  if (!singleton) singleton = createUserLookupLimiters(userLookupLimitConfigFromEnv());
  return singleton;
}

/** Drop cached limiters so a test can apply env changes. */
export function resetUserLookupLimitersForTests(): void {
  singleton = null;
}

export function isPhoneLookupAttempt(phone: unknown): boolean {
  if (typeof phone === "string") return phone.trim().length > 0;
  if (Array.isArray(phone)) {
    return phone.some((item) => typeof item === "string" && item.trim().length > 0);
  }
  return false;
}

/**
 * Address the nearest proxy observed. Render appends the connecting client,
 * so the last X-Forwarded-For hop is the platform-observed address. A single
 * value is that address.
 */
export function lookupClientIp(req: {
  header(name: string): string | undefined;
  ip?: string;
  socket?: { remoteAddress?: string };
}): string {
  const forwarded = req.header("x-forwarded-for");
  const parts = forwarded?.split(",").map((part) => part.trim()).filter(Boolean) ?? [];
  const observed = parts.length > 0 ? parts[parts.length - 1] : "";
  return observed || req.ip || req.socket?.remoteAddress || "unknown";
}

export type UserLookupDecision =
  | { ok: true }
  | { ok: false; retryAfterMs: number };

export function consumeUserLookup(
  limiters: LookupLimiters,
  input: { ip: string; userId: string | null; phone: boolean },
): UserLookupDecision {
  const checks = input.userId
    ? [
        limiters.ip.hit(`ip:${input.ip}`),
        limiters.user.hit(`user:${input.userId}`),
        ...(input.phone
          ? [
              limiters.phoneIp.hit(`phone-ip:${input.ip}`),
              limiters.phoneUser.hit(`phone-user:${input.userId}`),
            ]
          : []),
      ]
    : [
        limiters.anonIp.hit(`anon:${input.ip}`),
        ...(input.phone ? [limiters.phoneAnonIp.hit(`phone-anon:${input.ip}`)] : []),
      ];
  let retryAfterMs = 0;
  for (const check of checks) {
    if (!check.allowed) retryAfterMs = Math.max(retryAfterMs, check.retryAfterMs);
  }
  if (retryAfterMs > 0) return { ok: false, retryAfterMs };
  return { ok: true };
}

/**
 * Fields safe to show for someone other than the caller.
 * Phone, account type, and presence are omitted. A child account's presence
 * is included only when that child is the caller (`row.id === viewerId`).
 */
export function presentLookupUser(row: LookupRow, viewerId: string): PublicLookupUser {
  const pub: PublicLookupUser = {
    id: row.id,
    displayName: row.displayName,
    username: row.username,
    avatar: row.avatar,
    statusMessage: row.statusMessage,
    preferredLanguage: row.preferredLanguage,
  };
  if (row.id !== viewerId) return pub;
  return {
    ...pub,
    phone: row.phone,
    accountType: row.accountType,
    isOnline: row.isOnline,
    lastSeen: row.lastSeen,
  };
}

function logLookup(fields: {
  route: UserLookupRoute;
  auth: "missing" | "ok";
  phone: "absent" | "blocked";
  status: number;
}): void {
  logger.info({ event: "user_lookup", ...fields }, "user_lookup");
}

/**
 * IP limit, then session check, then per-user limit.
 * Sends 429 or 401 and returns null when the handler must stop.
 * Does not log the phone value, the query, or the target id.
 */
export function guardUserLookup(
  req: Request,
  res: Response,
  input: { route: UserLookupRoute; phone: boolean },
): string | null {
  const userId = getAuthUserId(req);
  const decision = consumeUserLookup(userLookupLimiters(), {
    ip: lookupClientIp(req),
    userId,
    phone: input.phone,
  });
  if (!decision.ok) {
    const retryAfter = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
    logLookup({
      route: input.route,
      auth: userId ? "ok" : "missing",
      phone: input.phone ? "blocked" : "absent",
      status: 429,
    });
    res.set("Retry-After", String(retryAfter));
    res.status(429).json({ error: "Too many requests" });
    return null;
  }
  if (!userId) {
    logLookup({
      route: input.route,
      auth: "missing",
      phone: input.phone ? "blocked" : "absent",
      status: 401,
    });
    res.status(401).json({ error: "Invalid or missing auth token" });
    return null;
  }
  return userId;
}

export function logLookupResult(
  route: UserLookupRoute,
  input: { phone: boolean; status: number },
): void {
  logLookup({
    route,
    auth: "ok",
    phone: input.phone ? "blocked" : "absent",
    status: input.status,
  });
}
