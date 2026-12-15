import { Router } from "express";
import { query, queryOne } from "../lib/db";
import { isUuid, requireAdmin } from "../lib/moderation";
import { presentAdminReport, type AdminReportRow } from "../lib/admin-report";
import { disconnectUser, emitMessageRemoved } from "../lib/message-events";

/**
 * Admin report views read the report-time snapshot, never live vm_messages.
 * CSAM body and media_ref are forced to NULL in SQL so they are not returned.
 * Do not select csam_evidence.
 */
const ADMIN_REPORT_FROM = `
  SELECT r.id,
         r.reporter_id,
         r.reported_user_id,
         r.status,
         r.created_at,
         r.reason,
         CASE WHEN r.reason = 'csam' THEN NULL ELSE r.details END AS details,
         CASE WHEN r.reason = 'csam' THEN NULL ELSE r.message_id END AS message_id,
         CASE WHEN r.reason = 'csam' THEN NULL ELSE r.chat_id END AS chat_id,
         CASE WHEN r.reason = 'csam' THEN NULL ELSE s.body END AS snapshot_body,
         CASE WHEN r.reason = 'csam' THEN NULL ELSE s.media_ref END AS media_ref,
         CASE WHEN r.reason = 'csam' THEN s.evidence_sha256 ELSE NULL END AS evidence_sha256
    FROM content_reports r
    LEFT JOIN content_report_snapshots s ON s.report_id = r.id
`;

async function logReportViews(adminId: string, reportIds: string[]): Promise<void> {
  if (reportIds.length === 0) return;
  await query(
    `INSERT INTO report_access_log (admin_user_id, report_id, viewed_at)
     SELECT $1, report_id, $2 FROM unnest($3::uuid[]) AS report_id`,
    [adminId, Date.now(), reportIds],
  );
}

const router = Router();

const REPORT_STATUSES = new Set(["resolved", "actioned"]);

router.post("/users/:id/ban", async (req, res) => {
  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;
    const { id } = req.params;
    if (!isUuid(id)) {
      res.status(400).json({ error: "user id is invalid" });
      return;
    }
    if (id === adminId) {
      res.status(400).json({ error: "You can't ban your own admin account" });
      return;
    }
    const bannedAt = Date.now();
    const updated = await queryOne<{ id: string }>(
      `UPDATE vm_users
          SET banned = true, banned_at = $2
        WHERE id = $1
        RETURNING id`,
      [id, bannedAt],
    );
    if (!updated) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    disconnectUser(id);
    console.info("[moderation] user banned", { userId: id, adminId, bannedAt });
    res.json({ ok: true, userId: id, bannedAt });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.delete("/messages/:id", async (req, res) => {
  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;
    const { id } = req.params;
    if (!isUuid(id)) {
      res.status(400).json({ error: "message id is invalid" });
      return;
    }
    const removedAt = Date.now();
    const message = await queryOne<{ id: string; chat_id: string }>(
      `UPDATE vm_messages
          SET deleted_at = $2
        WHERE id = $1 AND deleted_at IS NULL
        RETURNING id, chat_id`,
      [id, removedAt],
    );
    if (!message) {
      const existing = await queryOne<{ id: string }>(`SELECT id FROM vm_messages WHERE id = $1`, [id]);
      res.status(existing ? 200 : 404).json(existing ? { ok: true, alreadyDeleted: true } : { error: "Message not found" });
      return;
    }
    await emitMessageRemoved(message.chat_id, message.id);
    console.info("[moderation] message removed", { messageId: message.id, chatId: message.chat_id, adminId });
    res.json({ ok: true, messageId: message.id, chatId: message.chat_id });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.get("/reports", async (req, res) => {
  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;
    const rows = await query<AdminReportRow>(
      `${ADMIN_REPORT_FROM} ORDER BY r.created_at DESC LIMIT 200`,
    );
    await logReportViews(adminId, rows.map((row) => row.id));
    res.json({ reports: rows.map((row) => presentAdminReport(row)) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.get("/reports/:id", async (req, res) => {
  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;
    const { id } = req.params;
    if (!isUuid(id)) {
      res.status(400).json({ error: "report id is invalid" });
      return;
    }
    const row = await queryOne<AdminReportRow>(`${ADMIN_REPORT_FROM} WHERE r.id = $1`, [id]);
    if (!row) {
      res.status(404).json({ error: "Report not found" });
      return;
    }
    await logReportViews(adminId, [row.id]);
    res.json({ report: presentAdminReport(row) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.patch("/reports/:id", async (req, res) => {
  try {
    const adminId = await requireAdmin(req, res);
    if (!adminId) return;
    const { id } = req.params;
    if (!isUuid(id)) {
      res.status(400).json({ error: "report id is invalid" });
      return;
    }
    const status = (req.body as { status?: string }).status?.trim();
    if (!status || !REPORT_STATUSES.has(status)) {
      res.status(400).json({ error: "status must be resolved or actioned" });
      return;
    }
    const report = await queryOne<{ id: string; status: string }>(
      `UPDATE content_reports
          SET status = $2
        WHERE id = $1
        RETURNING id, status`,
      [id, status],
    );
    if (!report) {
      res.status(404).json({ error: "Report not found" });
      return;
    }
    console.info("[moderation] report updated", { reportId: report.id, status: report.status, adminId });
    res.json({ report: { id: report.id, status: report.status } });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

export default router;
