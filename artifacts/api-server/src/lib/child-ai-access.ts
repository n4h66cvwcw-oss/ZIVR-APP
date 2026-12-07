import { query, queryOne } from "./db.ts";
import {
  decideExternalAi,
  isKnownChildAccount,
  type AiDecision,
  type AiParticipant,
} from "./child-ai-guard.ts";

type AccountRow = { id: string; accountType: string | null };

export type ExternalAiAssessment = AiDecision & { childIds: string[] };

/**
 * One guard for every path that would send chat text to an outside model
 * or to an agent connector. Unknown rows and unknown types fail closed.
 */
export async function assessExternalAi(input: {
  requesterId?: string | null;
  senderId?: string | null;
  chatId?: string | null;
}): Promise<ExternalAiAssessment> {
  const requesterId = input.requesterId ?? null;
  const senderId = input.senderId ?? null;
  const chatId = input.chatId ?? null;

  if (!chatId && !requesterId && !senderId) {
    return { allow: false, reason: "unknown-account", childIds: [] };
  }

  if (chatId) {
    const members = await query<AccountRow>(
      `SELECT u.id, u.account_type AS "accountType"
         FROM vm_chat_members cm
         JOIN vm_users u ON u.id = cm.user_id
        WHERE cm.chat_id = $1`,
      [chatId],
    );
    if (members.length === 0) {
      return { allow: false, reason: "unknown-account", childIds: [] };
    }
    const byId = new Map(members.map((row) => [row.id, row.accountType]));
    const people: AiParticipant[] = members.map((row) => ({
      accountType: row.accountType,
      role: row.id === requesterId ? "requester" : row.id === senderId ? "sender" : "member",
    }));
    if (requesterId && !byId.has(requesterId)) {
      const row = await queryOne<AccountRow>(
        `SELECT id, account_type AS "accountType" FROM vm_users WHERE id = $1`,
        [requesterId],
      );
      people.push({
        accountType: row?.accountType ?? null,
        role: "requester",
        missing: !row,
      });
    }
    if (senderId && senderId !== requesterId && !byId.has(senderId)) {
      const row = await queryOne<AccountRow>(
        `SELECT id, account_type AS "accountType" FROM vm_users WHERE id = $1`,
        [senderId],
      );
      people.push({
        accountType: row?.accountType ?? null,
        role: "sender",
        missing: !row,
      });
    }
    const childIds = members
      .filter((row) => isKnownChildAccount(row.accountType))
      .map((row) => row.id);
    const decision = decideExternalAi(people);
    return decision.allow ? { allow: true, childIds } : { ...decision, childIds };
  }

  const ids = [requesterId, senderId].filter((id): id is string => !!id);
  const rows = await query<AccountRow>(
    `SELECT id, account_type AS "accountType" FROM vm_users WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  const byId = new Map(rows.map((row) => [row.id, row.accountType]));
  const people: AiParticipant[] = [];
  if (requesterId) {
    people.push({
      accountType: byId.get(requesterId) ?? null,
      role: "requester",
      missing: !byId.has(requesterId),
    });
  }
  if (senderId && senderId !== requesterId) {
    people.push({
      accountType: byId.get(senderId) ?? null,
      role: "sender",
      missing: !byId.has(senderId),
    });
  }
  const decision = decideExternalAi(people);
  const childIds = rows.filter((row) => isKnownChildAccount(row.accountType)).map((row) => row.id);
  return decision.allow ? { allow: true, childIds } : { ...decision, childIds };
}
