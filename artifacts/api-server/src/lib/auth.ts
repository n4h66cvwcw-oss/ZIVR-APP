import crypto from "crypto";
import type { Request } from "express";
import { queryOne } from "./db";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

/**
 * True when `vm_users` still has this id.
 * HMAC tokens stay valid after a delete (they are a pure signature of the id).
 * Authenticated routes must treat a missing row as signed out.
 */
export async function userStillExists(userId: string): Promise<boolean> {
  if (!UUID_PATTERN.test(userId)) return false;
  const row = await queryOne<{ id: string }>(`SELECT id FROM vm_users WHERE id = $1`, [userId]);
  return row !== null;
}

/**
 * Derive the authenticated user id from a request's X-Auth-Token header.
 * Returns null when the signature is bad OR the user row is already gone.
 */
export async function getAuthUserId(req: Request): Promise<string | null> {
  const userId = verifyToken(req.header("x-auth-token"));
  if (!userId) return null;
  if (!(await userStillExists(userId))) return null;
  return userId;
}
