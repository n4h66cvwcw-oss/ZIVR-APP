import pool from "./db";
import { insertReportSnapshot } from "./report-snapshot";

/**
 * CSAM evidence retention.
 *
 * `csam_evidence` keeps the reported message body, media reference, and
 * snapshot ids. Access is database-level only, for legal counsel and
 * law-enforcement requests. No API route reads this table. Live foreign
 * keys use ON DELETE SET NULL so deleting a user, chat, or message cannot
 * erase the row or block self-service account deletion.
 *
 * Locking the account does not file a NCMEC / CyberTipline report.
 */

export type CsamRetainInput = {
  reporterId: string;
  reportedUserId: string;
  messageId: string | null;
  chatId: string | null;
  details: string | null;
};

export type HiddenMessage = { chatId: string; messageId: string };

export type CsamRetainResult =
  | {
      ok: true;
      reportId: string;
      status: string;
      createdAt: number;
      resolvedMessageId: string | null;
      resolvedChatId: string | null;
      hiddenMessages: HiddenMessage[];
    }
  | { ok: false; status: number; error: string };

type MessageRow = {
  id: string;
  chat_id: string;
  sender_id: string | null;
  text: string;
  type: string;
  created_at: string | number;
  media_ref: string | null;
};

export async function retainCsamReport(input: CsamRetainInput): Promise<CsamRetainResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const user = await client.query<{ id: string }>(
      `SELECT id FROM vm_users WHERE id = $1 FOR UPDATE`,
      [input.reportedUserId],
    );
    if (!user.rowCount) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, error: "User not found" };
    }

    let message: MessageRow | null = null;
    if (input.messageId) {
      const hasMedia = await client.query(
        `SELECT 1
           FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'vm_messages'
            AND column_name = 'media'`,
      );
      const mediaSelect = (hasMedia.rowCount ?? 0) > 0 ? "media::text" : "NULL::text";
      const found = await client.query<MessageRow>(
        `SELECT id, chat_id, sender_id, text, type, created_at, ${mediaSelect} AS media_ref
           FROM vm_messages
          WHERE id = $1
          FOR UPDATE`,
        [input.messageId],
      );
      message = found.rows[0] ?? null;
      if (!message) {
        await client.query("ROLLBACK");
        return { ok: false, status: 404, error: "Message not found" };
      }
      if (message.sender_id && message.sender_id !== input.reportedUserId) {
        await client.query("ROLLBACK");
        return { ok: false, status: 400, error: "messageId does not belong to reportedUserId" };
      }
    }

    const now = Date.now();
    await client.query(
      `UPDATE vm_users
          SET banned = true,
              banned_at = COALESCE(banned_at, $2)
        WHERE id = $1`,
      [input.reportedUserId, now],
    );

    const resolvedChatId = message?.chat_id ?? input.chatId;
    const resolvedMessageId = message?.id ?? null;
    // Writer only. Readers are legal counsel / law enforcement via the database.
    const senderId = message?.sender_id ?? input.reportedUserId;
    await client.query(
      `INSERT INTO csam_evidence
         (message_id, chat_id, sender_id, body, media_ref, message_created_at, reported_at, created_at,
          sender_user_id, message_ref, chat_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $3, $1, $2)`,
      [
        resolvedMessageId,
        resolvedChatId,
        senderId,
        message?.text ?? null,
        message?.media_ref ?? null,
        message ? Number(message.created_at) : null,
        now,
      ],
    );

    if (message) {
      await client.query(
        `UPDATE vm_content_flags SET flagged_text = '' WHERE message_id = $1`,
        [message.id],
      );
    }

    const hiddenMessages: HiddenMessage[] = [];
    if (message) {
      await client.query(
        `UPDATE vm_messages
            SET deleted_at = COALESCE(deleted_at, $2)
          WHERE id = $1`,
        [message.id, now],
      );
      hiddenMessages.push({ chatId: message.chat_id, messageId: message.id });
    }

    const report = await client.query<{ id: string; status: string; created_at: string | number }>(
      `INSERT INTO content_reports
         (reporter_id, reported_user_id, message_id, chat_id, reason, details, status, created_at)
       VALUES ($1, $2, $3, $4, 'csam', $5, 'open', $6)
       RETURNING id, status, created_at`,
      [input.reporterId, input.reportedUserId, resolvedMessageId, resolvedChatId, input.details, now],
    );
    const saved = report.rows[0];
    if (!saved) {
      await client.query("ROLLBACK");
      return { ok: false, status: 500, error: "Could not save report" };
    }
    await insertReportSnapshot(client, {
      reportId: saved.id,
      body: message ? message.text : null,
      mediaRef: message?.media_ref ?? null,
      senderId,
      chatId: resolvedChatId,
      messageId: resolvedMessageId,
      messageCreatedAt: message ? Number(message.created_at) : null,
      snapshotAt: now,
    });
    await client.query("COMMIT");
    return {
      ok: true,
      reportId: saved.id,
      status: saved.status,
      createdAt: Number(saved.created_at),
      resolvedMessageId,
      resolvedChatId,
      hiddenMessages,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
