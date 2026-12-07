/** Agents are not discoverable by username or public name search. */
export const AGENT_FIND_EXCLUSION = "COALESCE(account_type, '') <> 'agent'";

export type UserFindPlan =
  | { kind: "phone-blocked" }
  | { kind: "username"; pattern: string }
  | { kind: "q"; pattern: string }
  | { kind: "none" };

/**
 * GET /users/find query plan.
 * A non-empty `phone` is never a search. The official client looks people up
 * with `q` (name or @username) only, and a phone value must not become a
 * match plan, a prefix, or a multi-format candidate list.
 * Username stays a prefix ILIKE. `q` stays a contains ILIKE on name and username.
 */
export function planUserFind(query: {
  phone?: string;
  username?: string;
  q?: string;
}): UserFindPlan {
  if (query.phone?.trim()) return { kind: "phone-blocked" };
  if (query.username) {
    return { kind: "username", pattern: query.username + "%" };
  }
  if (query.q) {
    return { kind: "q", pattern: "%" + query.q + "%" };
  }
  return { kind: "none" };
}
