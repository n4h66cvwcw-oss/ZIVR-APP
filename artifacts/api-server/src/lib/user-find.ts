/** Agents are not discoverable by phone, username, or public search. */
export const AGENT_FIND_EXCLUSION = "COALESCE(account_type, '') <> 'agent'";

export type UserFindPlan =
  | { kind: "phone-exact"; phone: string }
  | { kind: "username"; pattern: string }
  | { kind: "q"; pattern: string }
  | { kind: "none" };

/** E.164: leading +, country code 1-9, at most 15 digits total. */
const E164 = /^\+[1-9]\d{1,14}$/;

/** Escape `\`, `%`, and `_` so caller input cannot widen an ILIKE. */
function escapeIlike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * GET /users/find query plan.
 * Phone is an exact E.164 match only. Username is a prefix ILIKE and `q` is a
 * contains ILIKE on name and username. Both require 3 characters, and `%` / `_`
 * in the input are escaped. A phone query wins when more than one param is present.
 */
export function planUserFind(query: {
  phone?: string;
  username?: string;
  q?: string;
}): UserFindPlan {
  const phone = query.phone?.trim();
  if (phone) {
    if (E164.test(phone)) return { kind: "phone-exact", phone };
    return { kind: "none" };
  }
  const username = query.username?.trim();
  if (username) {
    if (username.length < 3) return { kind: "none" };
    return { kind: "username", pattern: `${escapeIlike(username)}%` };
  }
  const q = query.q?.trim();
  if (q) {
    if (q.length < 3) return { kind: "none" };
    return { kind: "q", pattern: `%${escapeIlike(q)}%` };
  }
  return { kind: "none" };
}
