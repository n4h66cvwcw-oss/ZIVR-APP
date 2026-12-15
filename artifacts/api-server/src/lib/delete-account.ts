import crypto from "crypto";
import type { PoolClient } from "pg";
import {
  ACCOUNT_FROZEN,
  ACCOUNT_FROZEN_MESSAGE,
  isFrozenChild,
} from "./child-accounts";
import { withTransaction } from "./db";
import { hashRecoveryCode } from "./recovery-code";

/**
 * Orphaned-child plan
 * -------------------
 * `vm_parent_child` is ON DELETE CASCADE on both user ids, but that only
 * removes the link row. A bare `DELETE FROM vm_users` of a parent would leave
 * the child `vm_users` rows in place — username, phone, messages, recovery
 * hash and all — with no parent. Those orphans are still personal accounts.
 *
 * We do not detach-and-notify. A detached child would keep personal data on
 * the server, and nothing in this flow would delete it afterwards.
 *
 * Beta rule: child cascade deletion is refused. `deleteChildAccounts: true`
 * returns 409 CHILD_DELETION_DISABLED and writes nothing. A parent who still
 * has linked children cannot delete their own account, with the same code.
 * Under-13 purge is a later legal process, after a snapshot. A child deleting
 * their own account does not delete the parent; the link row disappears with
 * the child.
 *
 * Agent sub-profiles (`account_type = 'agent'` and `owner_user_id`, when that
 * column exists on a later branch) are the owner's bots, not separate people.
 * They are deleted with the owner and do not require `deleteChildAccounts`.
 */
export const DELETE_CONFIRMATION = "DELETE";

const GROUP_MESSAGE_TOMBSTONE = "";

/**
 * Tables that must outlive the account. On the live API branch these are
 * added by draft PR #27 (`content_reports`, `csam_evidence`), not by this
 * port, so each name is existence-checked. User foreign keys are nulled and
 * retargeted to ON DELETE SET NULL. The row is never deleted.
 * `csam_evidence` snapshot columns (`message_id`, `chat_id`, `sender_id`,
 * `body`, `media_ref`) have no user foreign key and are left as stored.
 * `content_report_snapshots.report_id` is ON DELETE RESTRICT, so this
 * delete must never remove a `content_reports` row. Only the user foreign
 * keys on `content_reports` and `csam_evidence` are nulled. Snapshot rows
 * are not updated: `sender_id` there is a plain uuid, not a live user link.
 * `report_access_log` is append-only. An UPDATE or DELETE is rejected by
 * its trigger, so this delete never touches those rows. `user_blocks` is
 * intentionally absent and cascades away with the account.
 * This delete pairs with PR #27: that branch is moving `content_reports`
 * user foreign keys to nullable ON DELETE SET NULL, which matches the
 * retarget here.
 */
const PRESERVED_TABLES = [
  "content_reports",
  "csam_reports",
  "ncmec_reports",
  "csam_evidence",
  "evidence_holds",
  "legal_holds",
] as const;

/**
 * Left completely alone. `content_report_snapshots.report_id` is ON DELETE
 * RESTRICT, so rewriting that foreign key or deleting `content_reports`
 * would either drop the snapshot or make the user delete fail.
 * `report_access_log` rejects UPDATE and DELETE, so nulling `admin_user_id`
 * would abort the account delete.
 */
const UNTOUCHED_TABLES = new Set(["content_report_snapshots", "report_access_log"]);

export type ChildSummary = {
  id: string;
  displayName: string;
  username: string | null;
};

export type DeleteAccountInput = {
  userId: string;
  confirmation?: unknown;
  recoveryCode?: unknown;
  deleteChildAccounts?: unknown;
};

export type DeleteAccountResult =
  | { ok: true }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409;
      error: string;
      code?: "LEGAL_HOLD" | "CHILD_DELETION_DISABLED" | "ACCOUNT_FROZEN";
      /** Set when a hold froze the account instead of deleting it. The transaction commits. */
      outcome?: "disabled_legal_hold";
      children?: ChildSummary[];
    };

/**
 * Legal hold response. HTTP 409, code LEGAL_HOLD, body status
 * disabled_legal_hold. The account is frozen and its data stays.
 */
export const LEGAL_HOLD_STATUS = "disabled_legal_hold";

type DeleteFailure = Extract<DeleteAccountResult, { ok: false }>;

class DeleteAccountAbort extends Error {
  constructor(readonly result: DeleteFailure) {
    super(result.error);
    this.name = "DeleteAccountAbort";
  }
}

type DeleteContext = {
  confirmation?: unknown;
  recoveryCode?: unknown;
  deleteChildAccounts: boolean;
  /** Child and agent deletes are already authorized by the owner's confirm. */
  authorizedByOwner: boolean;
  seen: Set<string>;
};

function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Refusing to quote identifier: ${name}`);
  }
  return `"${name}"`;
}

function asStringList(value: unknown): string[] {
  let items = value;
  if (typeof items === "string") {
    try {
      items = JSON.parse(items) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(items)) return [];
  return items.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function recoveryCodeMatches(storedHash: string, provided: string): boolean {
  const actual = Buffer.from(hashRecoveryCode(provided.trim()));
  const expected = Buffer.from(storedHash);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

async function tableExists(client: PoolClient, table: string): Promise<boolean> {
  const result = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema()
          AND c.relname = $1
          AND c.relkind = 'r'
     ) AS ok`,
    [table],
  );
  return result.rows[0]?.ok === true;
}

async function columnExists(client: PoolClient, table: string, column: string): Promise<boolean> {
  const result = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = $1
          AND column_name = $2
     ) AS ok`,
    [table, column],
  );
  return result.rows[0]?.ok === true;
}

type ForeignKey = {
  conname: string;
  referencedTable: string;
  columns: string[];
  referencedColumns: string[];
};

async function listForeignKeys(client: PoolClient, table: string): Promise<ForeignKey[]> {
  const result = await client.query<{
    conname: string;
    referenced_table: string;
    columns: unknown;
    referenced_columns: unknown;
  }>(
    `SELECT con.conname AS conname,
            frel.relname AS referenced_table,
            COALESCE((
              SELECT json_agg(att.attname::text ORDER BY k.ord)
                FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute att
                  ON att.attrelid = con.conrelid AND att.attnum = k.attnum
            ), '[]'::json) AS columns,
            COALESCE((
              SELECT json_agg(att.attname::text ORDER BY k.ord)
                FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute att
                  ON att.attrelid = con.confrelid AND att.attnum = k.attnum
            ), '[]'::json) AS referenced_columns
       FROM pg_constraint con
       JOIN pg_class rel ON rel.oid = con.conrelid
       JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
       JOIN pg_class frel ON frel.oid = con.confrelid
      WHERE con.contype = 'f'
        AND nsp.nspname = current_schema()
        AND rel.relname = $1`,
    [table],
  );
  return result.rows.flatMap((row) => {
    const columns = asStringList(row.columns);
    const referencedColumns = asStringList(row.referenced_columns);
    if (!row.conname || !row.referenced_table || columns.length === 0 || referencedColumns.length === 0) {
      return [];
    }
    return [{
      conname: row.conname,
      referencedTable: row.referenced_table,
      columns,
      referencedColumns,
    }];
  });
}

/**
 * Make every foreign key on a preserved table ON DELETE SET NULL and drop
 * NOT NULL, so deleting the user (or their messages) cannot remove the row.
 * Returns the column names that reference `vm_users`.
 */
async function loosenPreservedTable(client: PoolClient, table: string): Promise<string[]> {
  if (UNTOUCHED_TABLES.has(table)) return [];
  if (!(await tableExists(client, table))) return [];
  const schemaResult = await client.query<{ schema: string | null }>(`SELECT current_schema() AS schema`);
  const schema = schemaResult.rows[0]?.schema;
  if (!schema) throw new Error("No schema on the search path");
  const qualified = `${quoteIdent(schema)}.${quoteIdent(table)}`;
  const userColumns: string[] = [];
  for (const fk of await listForeignKeys(client, table)) {
    // Only user ids are cleared. A restrict FK to content_reports, or a
    // message/chat link, is left as the moderation schema defined it.
    if (fk.referencedTable !== "vm_users") continue;
    for (const column of fk.columns) {
      await client.query(`ALTER TABLE ${qualified} ALTER COLUMN ${quoteIdent(column)} DROP NOT NULL`);
    }
    userColumns.push(...fk.columns);
    await client.query(`ALTER TABLE ${qualified} DROP CONSTRAINT ${quoteIdent(fk.conname)}`);
    const cols = fk.columns.map(quoteIdent).join(", ");
    const refCols = fk.referencedColumns.map(quoteIdent).join(", ");
    await client.query(
      `ALTER TABLE ${qualified}
         ADD CONSTRAINT ${quoteIdent(fk.conname)}
         FOREIGN KEY (${cols})
         REFERENCES ${quoteIdent(schema)}.${quoteIdent(fk.referencedTable)} (${refCols})
         ON DELETE SET NULL`,
    );
  }
  return [...new Set(userColumns)];
}

/** Startup hook: fix preserved-table FKs when those tables already exist. */
export async function ensureModerationRecordsSurviveUserDelete(): Promise<void> {
  await withTransaction(async (client) => {
    for (const table of PRESERVED_TABLES) {
      await loosenPreservedTable(client, table);
    }
  });
}

async function nullPreservedUserReferences(client: PoolClient, userId: string): Promise<void> {
  const schemaResult = await client.query<{ schema: string | null }>(`SELECT current_schema() AS schema`);
  const schema = schemaResult.rows[0]?.schema;
  if (!schema) throw new Error("No schema on the search path");
  for (const table of PRESERVED_TABLES) {
    const columns = await loosenPreservedTable(client, table);
    for (const column of columns) {
      await client.query(
        `UPDATE ${quoteIdent(schema)}.${quoteIdent(table)}
            SET ${quoteIdent(column)} = NULL
          WHERE ${quoteIdent(column)} = $1`,
        [userId],
      );
    }
  }
}

async function reactionsColumnIsJson(client: PoolClient): Promise<boolean> {
  const result = await client.query<{ udt: string | null }>(
    `SELECT udt_name AS udt
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'vm_messages'
        AND column_name = 'reactions'`,
  );
  const udt = result.rows[0]?.udt;
  return udt === "json" || udt === "jsonb";
}

/**
 * Remove this user's personal message data before the user row goes away
 * (`sender_id` is ON DELETE SET NULL, which would otherwise keep the text).
 *
 * Direct (and any non-group) chats: delete the user's message rows, including
 * inline media. Drop the direct chat when the other member is already gone
 * or the chat would be empty.
 * Group chats: keep the row so other people's thread stays intact, clear the
 * text and inline media, and leave `sender_id` to be nulled by the user delete.
 * Reactions are a JSON map of emoji → user ids and are not a foreign key, so
 * this user's id is removed from every message.
 */
async function scrubMessages(client: PoolClient, userId: string): Promise<void> {
  if (await reactionsColumnIsJson(client)) {
    await client.query(
      `UPDATE vm_messages AS m
          SET reactions = scrubbed.reactions
         FROM (
           SELECT src.id,
                  COALESCE(
                    (
                      SELECT jsonb_object_agg(entry.key, entry.kept)
                        FROM (
                          SELECT key,
                                 COALESCE(
                                   (
                                     SELECT jsonb_agg(to_jsonb(elem))
                                       FROM jsonb_array_elements_text(
                                         CASE
                                           WHEN jsonb_typeof(value) = 'array' THEN value
                                           ELSE '[]'::jsonb
                                         END
                                       ) AS elem
                                      WHERE elem IS DISTINCT FROM $1::text
                                   ),
                                   '[]'::jsonb
                                 ) AS kept
                            FROM jsonb_each(
                              CASE
                                WHEN jsonb_typeof(src.reactions::jsonb) = 'object' THEN src.reactions::jsonb
                                ELSE '{}'::jsonb
                              END
                            )
                        ) AS entry
                       WHERE jsonb_array_length(entry.kept) > 0
                    ),
                    '{}'::jsonb
                  ) AS reactions
             FROM vm_messages AS src
            WHERE src.reactions IS NOT NULL
              AND src.reactions::text LIKE '%' || $1 || '%'
         ) AS scrubbed
        WHERE m.id = scrubbed.id`,
      [userId],
    );
  }

  const hasMedia = await columnExists(client, "vm_messages", "media");
  const sets = ["text = $2"];
  if (hasMedia) sets.push("media = NULL");
  await client.query(
    `UPDATE vm_messages AS m
        SET ${sets.join(", ")}
       FROM vm_chats AS c
      WHERE m.chat_id = c.id
        AND c.type = 'group'
        AND m.sender_id = $1`,
    [userId, GROUP_MESSAGE_TOMBSTONE],
  );

  await client.query(
    `DELETE FROM vm_messages AS m
      USING vm_chats AS c
      WHERE m.chat_id = c.id
        AND c.type IS DISTINCT FROM 'group'
        AND m.sender_id = $1`,
    [userId],
  );

  await client.query(
    `DELETE FROM vm_chats AS c
      WHERE c.type = 'direct'
        AND EXISTS (
          SELECT 1 FROM vm_chat_members AS mem
           WHERE mem.chat_id = c.id AND mem.user_id = $1
        )
        AND (
          NOT EXISTS (
            SELECT 1 FROM vm_chat_members AS mem
             WHERE mem.chat_id = c.id AND mem.user_id <> $1
          )
          OR NOT EXISTS (
            SELECT 1 FROM vm_messages AS msg WHERE msg.chat_id = c.id
          )
        )`,
    [userId],
  );

  // Parental flags copy the message text. Drop that copy when this user sent
  // it. The flag row stays (sender_id is ON DELETE SET NULL) unless the row
  // belongs to a child account that is itself being deleted.
  if (await tableExists(client, "vm_content_flags")) {
    await client.query(
      `UPDATE vm_content_flags SET flagged_text = '' WHERE sender_id = $1`,
      [userId],
    );
  }
}

type LinkedChild = ChildSummary & { accountType: string | null };

async function linkedChildren(client: PoolClient, userId: string): Promise<LinkedChild[]> {
  const result = await client.query<LinkedChild>(
    `SELECT u.id,
            u.display_name AS "displayName",
            u.username,
            u.account_type AS "accountType"
       FROM vm_parent_child pc
       JOIN vm_users u ON u.id = pc.child_id
      WHERE pc.parent_id = $1
      ORDER BY u.display_name
      FOR UPDATE OF u`,
    [userId],
  );
  return result.rows;
}

async function childLinkExists(client: PoolClient, userId: string): Promise<boolean> {
  const result = await client.query(`SELECT 1 FROM vm_parent_child WHERE child_id = $1 LIMIT 1`, [userId]);
  return (result.rowCount ?? 0) > 0;
}

async function ownedAgentIds(client: PoolClient, userId: string): Promise<string[]> {
  if (!(await columnExists(client, "vm_users", "owner_user_id"))) return [];
  const result = await client.query<{ id: string }>(
    `SELECT id
       FROM vm_users
      WHERE owner_user_id = $1
        AND account_type = 'agent'
      FOR UPDATE`,
    [userId],
  );
  return result.rows.map((row) => row.id);
}

async function accountOnLegalHold(
  client: PoolClient,
  userId: string,
  flag: boolean,
): Promise<boolean> {
  if (flag) return true;
  const holds = await client.query(
    `SELECT 1 FROM legal_holds WHERE user_id = $1 AND active = true LIMIT 1`,
    [userId],
  );
  if ((holds.rowCount ?? 0) > 0) return true;
  if (!(await tableExists(client, "evidence_holds"))) return false;
  if (!(await columnExists(client, "evidence_holds", "user_id"))) return false;
  const evidence = await client.query(
    `SELECT 1 FROM evidence_holds WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  return (evidence.rowCount ?? 0) > 0;
}

async function freezeForLegalHold(
  client: PoolClient,
  user: { id: string; account_type: string | null; created_at: string | number | null },
): Promise<void> {
  await client.query(
    `UPDATE vm_users SET account_disabled = 'legal_hold' WHERE id = $1`,
    [user.id],
  );
  await client.query(
    `INSERT INTO vm_account_deletion_ledger
       (user_id, created_at, account_type, deleted_at, deleted_by, status)
     VALUES ($1, $2, $3, $4, 'user', 'disabled_legal_hold')`,
    [user.id, Number(user.created_at ?? Date.now()), user.account_type, Date.now()],
  );
}

async function deleteUserInTransaction(
  client: PoolClient,
  userId: string,
  ctx: DeleteContext,
): Promise<DeleteAccountResult> {
  if (ctx.seen.has(userId)) return { ok: true };
  ctx.seen.add(userId);

  const userResult = await client.query<{
    id: string;
    username: string | null;
    recovery_code_hash: string | null;
    account_type: string | null;
    created_at: string | number | null;
    legal_hold: boolean;
  }>(
    `SELECT id, username, recovery_code_hash, account_type, created_at, legal_hold
       FROM vm_users
      WHERE id = $1
      FOR UPDATE`,
    [userId],
  );
  const user = userResult.rows[0];
  if (!user) {
    if (ctx.authorizedByOwner) return { ok: true };
    return { ok: false, status: 404, error: "User not found" };
  }

  const children = await linkedChildren(client, userId);
  // A frozen child is never deleted or scrubbed, including their own
  // self-delete. The parent path below still returns CHILD_DELETION_DISABLED.
  if (!ctx.authorizedByOwner && isFrozenChild({
    account_type: user.account_type,
    supervised: await childLinkExists(client, userId),
  })) {
    return {
      ok: false,
      status: 403,
      error: ACCOUNT_FROZEN_MESSAGE,
      code: ACCOUNT_FROZEN,
    };
  }

  if (!ctx.authorizedByOwner) {
    const confirmation = typeof ctx.confirmation === "string" ? ctx.confirmation.trim() : "";
    const confirmed = confirmation === DELETE_CONFIRMATION
      || (user.username !== null && user.username.length > 0 && confirmation === user.username);
    if (!confirmed) {
      return { ok: false, status: 400, error: "Type DELETE to confirm account deletion." };
    }
    if (user.recovery_code_hash) {
      const provided = typeof ctx.recoveryCode === "string" ? ctx.recoveryCode : "";
      if (!provided.trim() || !recoveryCodeMatches(user.recovery_code_hash, provided)) {
        return { ok: false, status: 401, error: "Invalid recovery code" };
      }
    }
    // Hold wins over child refusal: freeze this account, leave every row, commit.
    if (await accountOnLegalHold(client, userId, user.legal_hold === true)) {
      await freezeForLegalHold(client, user);
      return {
        ok: false,
        status: 409,
        code: "LEGAL_HOLD",
        outcome: LEGAL_HOLD_STATUS,
        error: "Account deletion is on legal hold. The account is disabled and was not deleted.",
      };
    }
  }
  // Beta: never delete child accounts, and a parent who still has children
  // cannot delete their own account. Agent sub-profiles are not children.
  if ((!ctx.authorizedByOwner && (ctx.deleteChildAccounts || children.length > 0))
    || (ctx.authorizedByOwner && children.length > 0)) {
    return {
      ok: false,
      status: 409,
      code: "CHILD_DELETION_DISABLED",
      error: "Deleting child accounts is disabled. A parent with linked child accounts cannot delete their account yet.",
      children,
    };
  }

  for (const agentId of await ownedAgentIds(client, userId)) {
    const agentResult = await deleteUserInTransaction(client, agentId, {
      ...ctx,
      deleteChildAccounts: false,
      authorizedByOwner: true,
    });
    if (!agentResult.ok) return agentResult;
  }

  await scrubMessages(client, userId);
  await nullPreservedUserReferences(client, userId);

  // Sign in with Apple is not used (no Apple user id or refresh token is
  // stored). If SIWA is added, revoke that user's tokens here, before the
  // vm_users row is removed:
  //   POST https://appleid.apple.com/auth/revoke
  // There is nothing to revoke today.

  // Metadata only. deleted_by 'legal' is reserved for a later purge runbook.
  await client.query(
    `INSERT INTO vm_account_deletion_ledger
       (user_id, created_at, account_type, deleted_at, deleted_by, status)
     VALUES ($1, $2, $3, $4, 'user', 'deleted')`,
    [userId, Number(user.created_at ?? Date.now()), user.account_type, Date.now()],
  );

  await client.query(`DELETE FROM vm_users WHERE id = $1`, [userId]);
  return { ok: true };
}

export async function deleteUserAccount(input: DeleteAccountInput): Promise<DeleteAccountResult> {
  try {
    return await withTransaction(async (client) => {
      const result = await deleteUserInTransaction(client, input.userId, {
        confirmation: input.confirmation,
        recoveryCode: input.recoveryCode,
        deleteChildAccounts: input.deleteChildAccounts === true,
        authorizedByOwner: false,
        seen: new Set(),
      });
      if (!result.ok && result.outcome !== LEGAL_HOLD_STATUS) throw new DeleteAccountAbort(result);
      return result;
    });
  } catch (error) {
    if (error instanceof DeleteAccountAbort) return error.result;
    throw error;
  }
}
