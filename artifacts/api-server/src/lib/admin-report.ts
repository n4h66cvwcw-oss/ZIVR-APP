export type AdminReportRow = {
  id: string;
  reporter_id: string | null;
  reported_user_id: string | null;
  status: string;
  created_at: string | number;
  reason: string;
  details: string | null;
  message_id: string | null;
  chat_id: string | null;
  snapshot_body: string | null;
  media_ref: string | null;
  evidence_sha256: string | null;
};

export type AdminReportResponse = {
  id: string;
  reporterId: string | null;
  reportedUserId: string | null;
  createdAt: number;
  status: string;
  reason?: string;
  details?: string | null;
  messageId?: string | null;
  chatId?: string | null;
  /** Report-time snapshot text. Non-CSAM admin views only. */
  body?: string | null;
  /** Report-time snapshot media reference. Non-CSAM admin views only. */
  mediaRef?: string | null;
  /** SHA-256 of the retained bytes. CSAM admin views only. Not the bytes. */
  evidenceSha256?: string | null;
};

/**
 * Non-CSAM admin views show the report-time snapshot body and media reference
 * for that one message. CSAM views are metadata plus `evidenceSha256`. Body,
 * media, reporter details, and message ids are omitted for CSAM even if a
 * query selected them. Live `vm_messages` text is never used here.
 */
export function presentAdminReport(row: AdminReportRow): AdminReportResponse {
  const createdAt = Number(row.created_at);
  if (row.reason === "csam") {
    return {
      id: row.id,
      reporterId: row.reporter_id,
      reportedUserId: row.reported_user_id,
      createdAt,
      status: row.status,
      evidenceSha256: row.evidence_sha256,
    };
  }
  return {
    id: row.id,
    reporterId: row.reporter_id,
    reportedUserId: row.reported_user_id,
    createdAt,
    status: row.status,
    reason: row.reason,
    details: row.details,
    messageId: row.message_id,
    chatId: row.chat_id,
    body: row.snapshot_body,
    mediaRef: row.media_ref,
  };
}
