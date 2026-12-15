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
  message_text: string | null;
  message_type: string | null;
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
  message?: { text: string; type: string } | null;
};

/**
 * CSAM reports leave the API as metadata only. Message body, media, reporter
 * details, and ids of the preserved content are omitted even if a query
 * accidentally selected them. Retained bytes live in `csam_evidence`, which
 * no API route reads.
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
    message: row.message_text == null && row.message_type == null
      ? null
      : { text: row.message_text ?? "", type: row.message_type ?? "text" },
  };
}
