export const ACCOUNT_FROZEN = "ACCOUNT_FROZEN";
export const CHILD_ACCOUNTS_DISABLED = "CHILD_ACCOUNTS_DISABLED";

const MESSAGES: Record<string, string> = {
  [ACCOUNT_FROZEN]: "This account is frozen.",
  [CHILD_ACCOUNTS_DISABLED]: "Child accounts are turned off.",
};

/** Plain copy for a policy 403. Null for every other code. */
export function accountPolicyMessage(code: unknown): string | null {
  return typeof code === "string" ? MESSAGES[code] ?? null : null;
}

export function isAccountPolicyCode(code: unknown): boolean {
  return accountPolicyMessage(code) != null;
}
