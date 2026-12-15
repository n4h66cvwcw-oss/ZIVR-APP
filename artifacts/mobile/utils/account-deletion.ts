/**
 * Local half of in-app account deletion (Apple Guideline 5.1.1(v)).
 * The server hard-deletes the account. This module calls that API and clears
 * on-device session data only after a 2xx response.
 */

export const ACCOUNT_DELETION_CONFIRMATION = "DELETE";
export const SECURE_SERVER_IDENTITY_KEY = "@zivr_server_identity";

export type LinkedChild = {
  id: string;
  displayName: string;
  username?: string | null;
};

export type AccountDeletionResult =
  | { ok: true; cleared: true }
  | {
      ok: false;
      cleared: false;
      status: number;
      error: string;
      code?: string;
      children?: LinkedChild[];
    };

/** Refusal codes from DELETE /api/users/:id on the live API. */
export const ACCOUNT_DELETION_CODES = {
  legalHold: "LEGAL_HOLD",
  childDeletionDisabled: "CHILD_DELETION_DISABLED",
  childrenPresent: "children-present",
} as const;

const DELETION_PLAIN_MESSAGES: Record<string, string> = {
  LEGAL_HOLD: "This account can't be deleted while a legal hold is in place.",
  CHILD_DELETION_DISABLED: "Child accounts can't be deleted from the app.",
  "children-present": "This account has linked child accounts. Confirm deletion of those accounts to continue.",
};

export const RECOVERY_CODE_MISMATCH_MESSAGE = "That recovery code doesn't match. Your account was not deleted.";
export const DELETE_SIGN_IN_AGAIN_MESSAGE = "Sign in again, then try deleting your account.";
export const DELETE_FAILED_MESSAGE = "Couldn't delete your account. Nothing on this device was removed.";

export type AccountStorage = {
  getAllKeys?: () => Promise<readonly string[]>;
  multiRemove?: (keys: readonly string[]) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

export type AccountDeletionDeps = {
  fetch: typeof fetch;
  storage: AccountStorage;
  secureStore?: { deleteItem: (key: string) => Promise<void> };
};

const EXPLICIT_LOCAL_KEYS = [
  "@zivr_server_user_id",
  "@zivr_server_auth_token",
  "@zivr_previous_identity",
  "@zivr_profile",
  "@zivr_chats",
  "@zivr_messages",
  "@zivr_contacts",
  "@zivr_me",
  "@zivr_checkin_groups",
  "@zivr_broadcasts",
  "@zivr_pending_checkins",
  "@zivr_sort_mode",
  "@zivr_child_auth_tokens",
  "@zivr_parent_mode",
  "@zivr_parent_user_id",
  "@zivr_favorites",
  "@zivr_fav_groups",
  "@zivr_fav_expanded",
  "@zivr_call_history",
  "@zivr_beta_feedback_queue",
];

export function confirmationAccepted(confirmation: string, username?: string | null): boolean {
  const typed = confirmation.trim();
  if (typed === ACCOUNT_DELETION_CONFIRMATION) return true;
  return Boolean(username && username.length > 0 && typed === username);
}

/** Child accounts stay until the user explicitly opts in. The server enforces the same rule. */
export function deletionBlockedByChildren(childCount: number, deleteChildAccounts: boolean): boolean {
  return childCount > 0 && deleteChildAccounts !== true;
}

export function localAccountStorageKeys(userId: string | null): string[] {
  const keys = [...EXPLICIT_LOCAL_KEYS];
  if (userId) {
    keys.push(
      `@zivr_message_outbox:${userId}`,
      `@zivr_last_seen_message_at:${userId}`,
      `@zivr_last_caught_up_at:${userId}`,
      `@zivr_account_type:${userId}`,
      `@zivr_lock_denied:${userId}`,
      `@zivr_checkin_groups:${userId}`,
      `@zivr_broadcasts:${userId}`,
      `@zivr_pending_checkins:${userId}`,
      `@zivr_checkin_groups:migrated:${userId}`,
    );
  }
  return keys;
}

/** Used by sign-out and by a successful account deletion. Failures are swallowed per key. */
export async function clearStoredAccountData(
  storage: AccountStorage,
  userId: string | null,
  secureStore?: { deleteItem: (key: string) => Promise<void> },
): Promise<void> {
  const keys = new Set(localAccountStorageKeys(userId));
  if (storage.getAllKeys) {
    try {
      for (const key of await storage.getAllKeys()) {
        if (key.startsWith("@zivr_")) keys.add(key);
      }
    } catch {
      // The explicit list still runs.
    }
  }
  const list = [...keys];
  try {
    if (storage.multiRemove) await storage.multiRemove(list);
    else {
      for (const key of list) await storage.removeItem(key);
    }
  } catch {
    for (const key of list) {
      try {
        await storage.removeItem(key);
      } catch {
        // Keep going so one stuck key does not leave the session token behind.
      }
    }
  }
  if (secureStore) {
    try {
      await secureStore.deleteItem(SECURE_SERVER_IDENTITY_KEY);
    } catch {
      // Secure storage is unavailable on some platforms; AsyncStorage was already cleared.
    }
  }
}

function responseCode(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Plain sentences for the live delete API.
 * 409 LEGAL_HOLD, CHILD_DELETION_DISABLED, and children-present, plus 401.
 */
export function accountDeletionFailureMessage(
  status: number,
  body: { error?: unknown; code?: unknown; children?: unknown },
): { error: string; code?: string } {
  const explicit = responseCode(body.code);
  const errorText = typeof body.error === "string" ? body.error : "";
  const named = explicit && DELETION_PLAIN_MESSAGES[explicit]
    ? explicit
    : (DELETION_PLAIN_MESSAGES[errorText] ? errorText : undefined);
  if (status === 409 && named) {
    return { error: DELETION_PLAIN_MESSAGES[named], code: named };
  }
  if (status === 409 && linkedChildren(body.children)) {
    return {
      error: DELETION_PLAIN_MESSAGES["children-present"],
      code: ACCOUNT_DELETION_CODES.childrenPresent,
    };
  }
  if (status === 401) {
    if (/recovery/i.test(errorText)) {
      return { error: RECOVERY_CODE_MISMATCH_MESSAGE, ...(explicit ? { code: explicit } : {}) };
    }
    return { error: DELETE_SIGN_IN_AGAIN_MESSAGE, ...(explicit ? { code: explicit } : {}) };
  }
  const error = errorText || DELETE_FAILED_MESSAGE;
  return { error, ...(explicit ? { code: explicit } : {}) };
}

function linkedChildren(value: unknown): LinkedChild[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const children = value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { id?: unknown; displayName?: unknown; username?: unknown };
    if (typeof row.id !== "string" || typeof row.displayName !== "string") return [];
    return [{
      id: row.id,
      displayName: row.displayName,
      username: typeof row.username === "string" ? row.username : null,
    }];
  });
  return children.length > 0 ? children : undefined;
}

/**
 * DELETE /users/:id. Local session and message data are removed only when the
 * server responds 2xx. A network error, 409, or any other failure leaves
 * storage untouched.
 */
export async function performAccountDeletion(
  input: {
    apiBase: string;
    userId: string;
    authToken: string;
    confirmation: string;
    recoveryCode?: string;
    deleteChildAccounts?: boolean;
    username?: string | null;
  },
  deps: AccountDeletionDeps,
): Promise<AccountDeletionResult> {
  if (!confirmationAccepted(input.confirmation, input.username)) {
    return {
      ok: false,
      cleared: false,
      status: 400,
      error: "Type DELETE to confirm account deletion.",
    };
  }

  let response: Response;
  try {
    response = await deps.fetch(`${input.apiBase.replace(/\/$/, "")}/users/${input.userId}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Token": input.authToken,
      },
      body: JSON.stringify({
        confirmation: input.confirmation.trim(),
        deleteChildAccounts: input.deleteChildAccounts === true,
        ...(input.recoveryCode?.trim() ? { recoveryCode: input.recoveryCode.trim() } : {}),
      }),
    });
  } catch {
    return {
      ok: false,
      cleared: false,
      status: 0,
      error: "Couldn't reach ZIVR. Your account was not deleted.",
    };
  }

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as {
      error?: unknown;
      code?: unknown;
      children?: unknown;
    };
    const failure = accountDeletionFailureMessage(response.status, body);
    const children = linkedChildren(body.children);
    return {
      ok: false,
      cleared: false,
      status: response.status,
      error: failure.error,
      ...(failure.code ? { code: failure.code } : {}),
      ...(children ? { children } : {}),
    };
  }

  await clearStoredAccountData(deps.storage, input.userId, deps.secureStore);
  return { ok: true, cleared: true };
}
