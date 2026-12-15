import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

/**
 * Report-time copy of a reported message, for every report reason.
 *
 * `sender_id`, `chat_id`, and `message_id` are plain uuid values with no
 * foreign key. `report_id` references `content_reports` ON DELETE RESTRICT,
 * so deleting the report cannot drop this row.
 *
 * Admin report views may return `body` and `media_ref` for non-CSAM reports
 * only. No other route reads this table. CSAM bytes stay out of every response.
 */

/** SHA-256 hex of the verbatim body and media reference, separated by NUL. */
export function evidenceSha256(body: string | null, mediaRef: string | null): string {
  return createHash("sha256")
    .update(body ?? "", "utf8")
    .update("\0")
    .update(mediaRef ?? "", "utf8")
    .digest("hex");
}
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
       (report_id, body, media_ref, sender_id, chat_id, message_id, message_created_at, snapshot_at, evidence_sha256)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.reportId,
      input.body,
      input.mediaRef,
      input.senderId,
      input.chatId,
      input.messageId,
      input.messageCreatedAt,
      input.snapshotAt,
      evidenceSha256(input.body, input.mediaRef),
    ],
  );
}
