import type { PoolClient } from "pg";

/**
 * Report-time copy of a reported message, for every report reason.
 *
 * `content_report_snapshots` is readable only at the database level. No API
 * route reads it, and it must not appear in admin or moderation JSON.
 * `sender_id`, `chat_id`, and `message_id` are plain uuid values with no
 * foreign key. `report_id` references `content_reports` ON DELETE RESTRICT,
 * so deleting the report cannot drop this row.
 */
export type ReportSnapshotInput = {
  reportId: string;
  /** Message text, copied verbatim. Null when the report has no message. */
  body: string | null;
  mediaRef: string | null;
  senderId: string | null;
  chatId: string | null;
  messageId: string | null;
  messageCreatedAt: number | null;
  snapshotAt: number;
};

export async function insertReportSnapshot(client: PoolClient, input: ReportSnapshotInput): Promise<void> {
  await client.query(
    `INSERT INTO content_report_snapshots
       (report_id, body, media_ref, sender_id, chat_id, message_id, message_created_at, snapshot_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.reportId,
      input.body,
      input.mediaRef,
      input.senderId,
      input.chatId,
      input.messageId,
      input.messageCreatedAt,
      input.snapshotAt,
    ],
  );
}
