const ADULT_ACCOUNT_TYPES = new Set(["standard", "parent", "agent"]);

/**
 * Hide suggest-reply and translate when the signed-in account is a child
 * or the account type is still unknown, and when any chat member is treated
 * as a child. Known adult accounts in a chat that is not flagged may use AI.
 */
export function shouldHideChatAi(input: {
  myAccountType?: string | null;
  hasChildMember?: boolean;
}): boolean {
  if (input.hasChildMember) return true;
  if (typeof input.myAccountType !== "string") return true;
  const value = input.myAccountType.trim().toLowerCase();
  return !ADULT_ACCOUNT_TYPES.has(value);
}
