import { Router, type Request, type Response } from "express";
import { query, queryOne } from "../lib/db";
import { signToken, getAuthUserId } from "../lib/auth";
import {
  ACCOUNT_FROZEN,
  ACCOUNT_FROZEN_MESSAGE,
  AGE_CONFIRMATION_MESSAGE,
  AGE_CONFIRMATION_REQUIRED,
  CHILD_ACCOUNTS_DISABLED,
  CHILD_ACCOUNTS_DISABLED_MESSAGE,
  childAccountsEnabled,
  isFrozenChild,
  loadFreezeSubject,
} from "../lib/child-accounts";
import { deleteUserAccount } from "../lib/delete-account";
import { normalizePreferredLanguage } from "./user-language";
import { createRecoveryCode, hashRecoveryCode } from "../lib/recovery-code";
import { SlidingWindowRateLimiter, clientIp } from "../lib/recover-email";
import { AGENT_FIND_EXCLUSION, planUserFind } from "../lib/user-find";

const router = Router();

const USER_SELECT = `
  id,
  display_name        AS "displayName",
  username,
  phone,
  avatar,
  status_message      AS "statusMessage",
  preferred_language  AS "preferredLanguage",
  is_online           AS "isOnline",
  last_seen           AS "lastSeen",
  account_type        AS "accountType"
`;

type StoredUser = {
  id: string;
  displayName: string | null;
  username: string | null;
  phone: string | null;
  avatar: string | null;
  statusMessage: string | null;
  preferredLanguage: string | null;
  isOnline: boolean;
  lastSeen: number | string | null;
  accountType: string | null;
};

type PublicUser = Pick<StoredUser, "id" | "displayName" | "username" | "avatar" | "statusMessage">;

type LookupDb = {
  query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
  queryOne: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T | null>;
};

const defaultLookupDb: LookupDb = { query, queryOne };
let lookupDb: LookupDb = defaultLookupDb;

/** Fixture hook for lookup tests. Pass null to restore the pg helpers. */
export function setUserLookupDbForTests(db: LookupDb | null): void {
  lookupDb = db ?? defaultLookupDb;
}

const LOOKUP_LIMIT = { windowMs: 60_000, max: 30 };
let lookupIpLimiter = new SlidingWindowRateLimiter([LOOKUP_LIMIT]);
let lookupUserLimiter = new SlidingWindowRateLimiter([LOOKUP_LIMIT]);

/** Clears the in-memory lookup counters. Tests only. */
export function resetUserLookupRateLimitsForTests(): void {
  lookupIpLimiter = new SlidingWindowRateLimiter([LOOKUP_LIMIT]);
  lookupUserLimiter = new SlidingWindowRateLimiter([LOOKUP_LIMIT]);
}

function visibleUser(user: StoredUser, viewerId: string): StoredUser | PublicUser {
  if (user.id === viewerId) return user;
  return {
    id: user.id,
    displayName: user.displayName,
    username: user.username,
    avatar: user.avatar,
    statusMessage: user.statusMessage,
  };
}

async function requireLookupUser(req: Request, res: Response): Promise<string | null> {
  const authUserId = await getAuthUserId(req);
  if (!authUserId) {
    res.status(401).json({ error: "Invalid or missing auth token" });
    return null;
  }
  return authUserId;
}

function allowLookup(req: Request, res: Response, userId: string): boolean {
  const ip = lookupIpLimiter.hit(clientIp(req));
  if (!ip.allowed) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(ip.retryAfterMs / 1000))));
    res.status(429).json({ error: "Too many requests" });
    return false;
  }
  const user = lookupUserLimiter.hit(userId);
  if (!user.allowed) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(user.retryAfterMs / 1000))));
    res.status(429).json({ error: "Too many requests" });
    return false;
  }
  return true;
}

router.post("/register", async (req, res) => {
  try {
    const body = req.body as {
      displayName: string;
      username?: string;
      phone?: string;
      avatar?: string;
      statusMessage?: string;
      preferredLanguage?: string;
      accountType?: string;
      account_type?: string;
      ageConfirmed13Plus?: unknown;
    };
    const { displayName, username, phone, avatar, statusMessage, preferredLanguage } = body;
    const requestedType = `${body.accountType ?? body.account_type ?? ""}`.trim().toLowerCase();
    if (requestedType === "child" && !childAccountsEnabled()) {
      res.status(403).json({ error: CHILD_ACCOUNTS_DISABLED_MESSAGE, code: CHILD_ACCOUNTS_DISABLED });
      return;
    }

    if (!displayName?.trim()) {
      res.status(400).json({ error: "displayName is required" });
      return;
    }
    if (body.ageConfirmed13Plus !== true) {
      res.status(400).json({ error: AGE_CONFIRMATION_MESSAGE, code: AGE_CONFIRMATION_REQUIRED });
      return;
    }

    const clean = (s?: string) => s?.trim() || null;
    const recovery = createRecoveryCode();
    const confirmedAt = Date.now();
    const user = await queryOne<{ id: string }>(
      `INSERT INTO vm_users (
        display_name, username, phone, avatar, status_message,
        preferred_language, recovery_code_hash, recovery_code_acknowledged, token_claimed,
        age_confirmed_13_plus_at
      )
       VALUES ($1, $2, $3, $4, $5, $6, $7, false, true, $8)
       RETURNING id`,
        [
          clean(displayName),
          clean(username),
          clean(phone),
          clean(avatar),
          clean(statusMessage) ?? "Hey there! I'm on ZIVR",
          normalizePreferredLanguage(preferredLanguage),
          recovery.hash,
          confirmedAt,
        ]
    );

    res.json({
      user: { id: user!.id, displayName, username, phone },
      authToken: signToken(user!.id),
      recoveryCode: recovery.code,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    if (msg.includes("unique")) {
      res.status(409).json({ error: "Username already taken" });
    } else {
      res.status(500).json({ error: msg });
    }
  }
});

// A user ID is public data, never a credential. Tokens are issued at
// registration, through verified recovery credentials, or by an authenticated
// parent for a child account.
router.post("/recover", async (req, res) => {
  try {
    const { recoveryCode } = req.body as {
      recoveryCode?: string;
    };
    const cleanCode = recoveryCode?.trim();
    if (!cleanCode) {
      res.status(400).json({ error: "Recovery code is required" });
      return;
    }

    const user = await queryOne<{
      id: string;
      displayName: string;
      username: string | null;
      phone: string | null;
      avatar: string | null;
      statusMessage: string | null;
      preferredLanguage: string | null;
      isOnline: boolean;
      lastSeen: number;
      accountType: "child" | "parent" | null;
    }>(
      `SELECT ${USER_SELECT}
         FROM vm_users
        WHERE recovery_code_hash = $1
        LIMIT 1`,
      [hashRecoveryCode(cleanCode)]
    );
    if (!user) {
      res.status(401).json({ error: "Invalid recovery credentials" });
      return;
    }
    const disabled = await queryOne<{ account_disabled: string | null }>(
      `SELECT account_disabled FROM vm_users WHERE id = $1`,
      [user.id],
    );
    if (disabled?.account_disabled) {
      res.status(403).json({ error: "This account is disabled.", code: "ACCOUNT_FROZEN" });
      return;
    }
    const stored = await loadFreezeSubject(user.id);
    if (isFrozenChild({ accountType: user.accountType, supervised: stored?.supervised })) {
      res.status(403).json({ error: ACCOUNT_FROZEN_MESSAGE, code: ACCOUNT_FROZEN });
      return;
    }

    res.json({ user, authToken: signToken(user.id) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

/**
 * One-time upgrade for accounts created before recovery codes existed.
 * The caller must already be authenticated as this exact account; the plaintext
 * code is returned only when the server successfully writes its verifier.
 */
router.post("/:id/recovery-code", async (req, res) => {
  try {
    const { id } = req.params;
    const { rotate } = (req.body ?? {}) as { rotate?: boolean };
    const authUserId = await getAuthUserId(req);
    if (!authUserId || authUserId !== id) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }

    if (rotate) {
      const recovery = createRecoveryCode();
      const updated = await queryOne<{ id: string }>(
        `UPDATE vm_users
            SET recovery_code_hash = $1,
                recovery_code_acknowledged = false
          WHERE id = $2
        RETURNING id`,
        [recovery.hash, id]
      );
      if (!updated) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      res.json({ recoveryCode: recovery.code, acknowledgementRequired: true });
      return;
    }

    const recovery = createRecoveryCode();
    const provisioned = await queryOne<{ id: string }>(
      `UPDATE vm_users
          SET recovery_code_hash = $1,
              recovery_code_acknowledged = false
        WHERE id = $2
          AND recovery_code_hash IS NULL
      RETURNING id`,
      [recovery.hash, id]
    );
    if (provisioned) {
      res.json({ recoveryCode: recovery.code, acknowledgementRequired: true });
      return;
    }

    const existing = await queryOne<{ recoveryCodeAcknowledged: boolean | null }>(
      `SELECT recovery_code_acknowledged AS "recoveryCodeAcknowledged"
         FROM vm_users
        WHERE id = $1`,
      [id]
    );
    if (!existing) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    // Never reveal an existing code. If it was not acknowledged, the client
    // must explicitly rotate it and save the replacement.
    res.json({
      recoveryCode: null,
      acknowledgementRequired: existing.recoveryCodeAcknowledged !== true,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.post("/:id/recovery-code/acknowledge", async (req, res) => {
  try {
    const { id } = req.params;
    const authUserId = await getAuthUserId(req);
    if (!authUserId || authUserId !== id) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }
    await query(
      `UPDATE vm_users
          SET recovery_code_acknowledged = true
        WHERE id = $1
          AND recovery_code_hash IS NOT NULL`,
      [id]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.patch("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const authUserId = await getAuthUserId(req);
    if (!authUserId || authUserId !== id) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }
    const { displayName, username, phone, avatar, statusMessage, pushToken, preferredLanguage } = req.body as Record<string, string | undefined>;

    await query(
      `UPDATE vm_users SET
        display_name       = COALESCE($1, display_name),
        username           = COALESCE($2, username),
        phone              = COALESCE($3, phone),
        avatar             = COALESCE($4, avatar),
        status_message     = COALESCE($5, status_message),
        push_token         = COALESCE($6, push_token),
        preferred_language = COALESCE($7, preferred_language)
       WHERE id = $8`,
      [displayName ?? null, username ?? null, phone ?? null, avatar ?? null, statusMessage ?? null, pushToken ?? null, preferredLanguage ?? null, id]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

/**
 * Hard-delete the signed-in user's own account.
 * Requires the caller's token plus typed DELETE (or their username).
 * A recovery code is required when the account has one.
 * A legal hold returns 409 LEGAL_HOLD. Child-account deletion is refused
 * with 409 CHILD_DELETION_DISABLED, and a parent who still has children
 * cannot delete their own account.
 */
router.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const authUserId = await getAuthUserId(req);
    if (!authUserId || authUserId !== id) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }
    const body = (req.body ?? {}) as {
      confirmation?: unknown;
      recoveryCode?: unknown;
      deleteChildAccounts?: unknown;
    };
    const result = await deleteUserAccount({
      userId: id,
      confirmation: body.confirmation,
      recoveryCode: body.recoveryCode,
      deleteChildAccounts: body.deleteChildAccounts,
    });
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
        ...(result.outcome ? { status: result.outcome } : {}),
        ...(result.children ? { children: result.children } : {}),
      });
      return;
    }
    res.status(204).end();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.get("/find", async (req, res) => {
  try {
    const authUserId = await requireLookupUser(req, res);
    if (!authUserId) return;
    if (!allowLookup(req, res, authUserId)) return;

    const { phone, username, q } = req.query as Record<string, string | undefined>;
    const plan = planUserFind({ phone, username, q });
    let users: StoredUser[] = [];

    if (plan.kind === "phone-exact") {
      users = await lookupDb.query<StoredUser>(
        `SELECT ${USER_SELECT} FROM vm_users WHERE phone = $1 AND ${AGENT_FIND_EXCLUSION} LIMIT 20`,
        [plan.phone]
      );
    } else if (plan.kind === "username") {
      users = await lookupDb.query<StoredUser>(
        `SELECT ${USER_SELECT} FROM vm_users WHERE username ILIKE $1 ESCAPE '\\' AND ${AGENT_FIND_EXCLUSION} LIMIT 20`,
        [plan.pattern]
      );
    } else if (plan.kind === "q") {
      users = await lookupDb.query<StoredUser>(
        `SELECT ${USER_SELECT} FROM vm_users WHERE ${AGENT_FIND_EXCLUSION} AND (display_name ILIKE $1 ESCAPE '\\' OR username ILIKE $1 ESCAPE '\\') LIMIT 20`,
        [plan.pattern]
      );
    }

    res.json({ users: users.map((user) => visibleUser(user, authUserId)) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const authUserId = await requireLookupUser(req, res);
    if (!authUserId) return;
    if (!allowLookup(req, res, authUserId)) return;

    const user = await lookupDb.queryOne<StoredUser>(
      `SELECT ${USER_SELECT} FROM vm_users WHERE id = $1`,
      [req.params.id]
    );
    if (!user) { res.status(404).json({ error: "User not found" }); return; }
    res.json({ user: visibleUser(user, authUserId) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

export default router;
