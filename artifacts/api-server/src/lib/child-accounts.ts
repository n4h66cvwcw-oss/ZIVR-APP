import type { NextFunction, Request, Response } from "express";
import { getAuthUserId } from "./auth";
import { query, queryOne } from "./db";

/** Beta default. Set to "true" or "1" when Legal lifts the child-account freeze. */
export function childAccountsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env["CHILD_ACCOUNTS_ENABLED"];
  if (raw == null || raw.trim() === "") return false;
  return raw === "true" || raw === "1";
}

export const CHILD_ACCOUNTS_DISABLED = "CHILD_ACCOUNTS_DISABLED";
export const ACCOUNT_FROZEN = "ACCOUNT_FROZEN";
export const CHILD_DELETION_DISABLED = "CHILD_DELETION_DISABLED";
export const AGE_CONFIRMATION_REQUIRED = "AGE_CONFIRMATION_REQUIRED";

export const CHILD_ACCOUNTS_DISABLED_MESSAGE = "Child accounts are disabled.";
export const ACCOUNT_FROZEN_MESSAGE = "This account is frozen.";
export const CHILD_DELETION_DISABLED_MESSAGE = "Child accounts cannot be deleted during the legal hold.";
export const AGE_CONFIRMATION_MESSAGE = "Confirm that you are 13 or older.";

export type FreezeSubject = {
  accountType?: string | null;
  account_type?: string | null;
  supervised?: boolean | null;
};

/**
 * Central freeze check. A child account (or a user linked as someone's child)
 * is frozen while {@link childAccountsEnabled} is off. Rows are not deleted.
 */
export function isFrozenChild(user: FreezeSubject | null | undefined): boolean {
  if (!user || childAccountsEnabled()) return false;
  const type = `${user.accountType ?? user.account_type ?? ""}`.trim().toLowerCase();
  return type === "child" || user.supervised === true;
}

type FreezeRow = {
  account_type: string | null;
  supervised: boolean;
};

export async function loadFreezeSubject(userId: string): Promise<FreezeRow | null> {
  return queryOne<FreezeRow>(
    `SELECT account_type,
            EXISTS (SELECT 1 FROM vm_parent_child pc WHERE pc.child_id = vm_users.id) AS supervised
       FROM vm_users
      WHERE id = $1`,
    [userId],
  );
}

export type FreezeRefusal = {
  status: 403;
  error: string;
  code: typeof ACCOUNT_FROZEN;
};

function frozenRefusal(): FreezeRefusal {
  return { status: 403, error: ACCOUNT_FROZEN_MESSAGE, code: ACCOUNT_FROZEN };
}

/** Sender is a frozen child, or the chat includes one. Nothing is inserted. */
export async function frozenMessagingBlock(chatId: string, senderId: string): Promise<FreezeRefusal | null> {
  if (childAccountsEnabled()) return null;
  const sender = await loadFreezeSubject(senderId);
  if (isFrozenChild(sender)) return frozenRefusal();
  const members = await query<FreezeRow & { id: string }>(
    `SELECT u.id, u.account_type,
            EXISTS (SELECT 1 FROM vm_parent_child pc WHERE pc.child_id = u.id) AS supervised
       FROM vm_chat_members cm
       JOIN vm_users u ON u.id = cm.user_id
      WHERE cm.chat_id = $1`,
    [chatId],
  );
  for (const member of members) {
    if (member.id === senderId) continue;
    if (isFrozenChild(member)) return frozenRefusal();
  }
  return null;
}

/** Rejects a signed-in frozen child. Requests without a token continue. */
export async function rejectFrozenChild(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = await getAuthUserId(req);
    if (!userId) {
      next();
      return;
    }
    const user = await loadFreezeSubject(userId);
    if (isFrozenChild(user)) {
      res.status(403).json({ error: ACCOUNT_FROZEN_MESSAGE, code: ACCOUNT_FROZEN });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}
