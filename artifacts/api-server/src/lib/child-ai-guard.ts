import { logger } from "./logger.ts";

/** Account types that may use external AI. Anything else fails closed. */
export const NON_CHILD_ACCOUNT_TYPES = ["standard", "parent", "agent"] as const;

const CHILD_ACCOUNT_TYPES = new Set(["child", "minor", "under-13", "under13"]);

export type AiParticipantRole = "requester" | "sender" | "member";

export type AiParticipant = {
  accountType: string | null;
  role: AiParticipantRole;
  /** The user id was requested but no row exists. */
  missing?: boolean;
};

export type AiSkipReason = "requesting-user" | "sender" | "chat-member" | "unknown-account";

export type AiDecision =
  | { allow: true }
  | { allow: false; reason: AiSkipReason };

export type AiPath =
  | "content-scan"
  | "suggest-reply"
  | "translate"
  | "chat-export-summary"
  | "skins"
  | "agent-webhook"
  | "agent-events"
  | "agent-chats";

/**
 * True when this account must not have chat text sent to an AI provider.
 * Null, blank, and unrecognized types are treated as a child.
 */
export function accountBlocksExternalAi(accountType: string | null | undefined): boolean {
  if (typeof accountType !== "string") return true;
  const value = accountType.trim().toLowerCase();
  if (!value) return true;
  if (CHILD_ACCOUNT_TYPES.has(value)) return true;
  return !(NON_CHILD_ACCOUNT_TYPES as readonly string[]).includes(value);
}

export function isKnownChildAccount(accountType: string | null | undefined): boolean {
  if (typeof accountType !== "string") return false;
  return CHILD_ACCOUNT_TYPES.has(accountType.trim().toLowerCase());
}

/**
 * SQL predicate matching accountBlocksExternalAi. `alias` is the vm_users alias.
 */
export function blockedAccountSql(alias: string): string {
  return `(
    ${alias}.account_type IS NULL
    OR btrim(${alias}.account_type) = ''
    OR lower(btrim(${alias}.account_type)) IN ('child', 'minor', 'under-13', 'under13')
    OR lower(btrim(${alias}.account_type)) NOT IN ('standard', 'parent', 'agent')
  )`;
}

export function decideExternalAi(people: readonly AiParticipant[]): AiDecision {
  if (people.length === 0 || people.some((person) => person.missing)) {
    return { allow: false, reason: "unknown-account" };
  }
  const requester = people.find((person) => person.role === "requester");
  if (requester && accountBlocksExternalAi(requester.accountType)) {
    return { allow: false, reason: "requesting-user" };
  }
  const sender = people.find((person) => person.role === "sender");
  if (sender && accountBlocksExternalAi(sender.accountType)) {
    return { allow: false, reason: "sender" };
  }
  if (people.some((person) => accountBlocksExternalAi(person.accountType))) {
    return { allow: false, reason: "chat-member" };
  }
  return { allow: true };
}

/** Log that an AI call was skipped. Never include message text. */
export function logChildAiSkip(path: AiPath, reason: AiSkipReason): void {
  logger.info({ event: "child_ai_skipped", path, reason }, "child_ai_skipped");
}

type KeywordSeverity = "low" | "medium" | "high";

const KEYWORD_RULES: ReadonlyArray<{ severity: KeywordSeverity; terms: readonly string[] }> = [
  { severity: "high", terms: ["grooming", "send nudes", "don't tell your parents", "dont tell your parents"] },
  { severity: "medium", terms: ["kill yourself", "kys"] },
  { severity: "low", terms: ["shut up", "loser"] },
];

/**
 * Local keyword check used when the AI safety scan must not run.
 * The matched term is not returned, so callers cannot log it.
 */
export function keywordSafetyMatch(text: string): { severity: KeywordSeverity } | null {
  const haystack = text.toLowerCase();
  let found: KeywordSeverity | null = null;
  const rank: Record<KeywordSeverity, number> = { low: 1, medium: 2, high: 3 };
  for (const rule of KEYWORD_RULES) {
    if (!rule.terms.some((term) => haystack.includes(term))) continue;
    if (!found || rank[rule.severity] > rank[found]) found = rule.severity;
  }
  return found ? { severity: found } : null;
}
