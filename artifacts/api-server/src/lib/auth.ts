import crypto from "crypto";
import type { Request } from "express";
import { queryOne } from "./db";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ExistsCheck = (userId: string) => Promise<boolean>;

const SECRET = process.env["SESSION_SECRET"];
if (!SECRET) {
  throw new Error("SESSION_SECRET environment variable is required for auth tokens.");
}

function hmac(userId: string): string {
  return crypto.createHmac("sha256", SECRET as string).update(userId).digest("hex");
}

/** Issue a signed auth token for a user. Token format: `<userId>.<hmac>`. */
export function signToken(userId: string): string {
  return `${userId}.${hmac(userId)}`;
}

/** Verify a token and return the user id it belongs to, or null if invalid. */
export function verifyToken(token: string | undefined | null): string | null {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const userId = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = hmac(userId);
  if (sig.length !== expected.length) return null;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  } catch {
    return null;
  }
  return userId;
}

async function userRowExists(userId: string): Promise<boolean> {
  if (!UUID_PATTERN.test(userId)) return false;
  const row = await queryOne<{ id: string }>(`SELECT id FROM vm_users WHERE id = $1`, [userId]);
  return row !== null;
}

let existsCheck: ExistsCheck = userRowExists;

/**
 * Lookup tests authenticate fixture ids that are not database rows.
 * Production always uses the vm_users lookup. Pass null to restore it.
 */
export function setAuthUserExistsForTests(check: ExistsCheck | null): void {
  existsCheck = check ?? userRowExists;
}

/**
 * True when the account row still exists.
 * HMAC tokens stay valid after a delete. Authenticated routes must treat a
 * missing row as signed out.
 */
export async function userStillExists(userId: string): Promise<boolean> {
  return existsCheck(userId);
}

/**
 * Derive the authenticated user id from X-Auth-Token.
 * Returns null when the signature is bad or the user row is already gone.
 */
export async function getAuthUserId(req: Request): Promise<string | null> {
  const userId = verifyToken(req.header("x-auth-token"));
  if (!userId) return null;
  if (!(await userStillExists(userId))) return null;
  return userId;
}
