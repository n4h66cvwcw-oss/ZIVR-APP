import { Router } from "express";
import pool, { query, queryOne } from "../lib/db";
import { getAuthUserId } from "../lib/auth";
import { isUuid } from "../lib/moderation";
import { sendModerationNotice } from "../lib/mailer";
import { retainCsamReport } from "../lib/csam";
import { disconnectUser, emitMessageRemoved } from "../lib/message-events";
import { insertReportSnapshot } from "../lib/report-snapshot";

const router = Router();

const REPORT_REASONS = new Set(["spam", "harassment", "inappropriate", "csam", "other"]);
const DETAILS_MAX = 2000;

router.post("/reports", async (req, res) => {
  try {
    const authUserId = await getAuthUserId(req);
    if (!authUserId) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }

    const body = req.body as {
      reportedUserId?: string;
      messageId?: string | null;
      chatId?: string | null;
      reason?: string;
      details?: string | null;
    };
    const reason = body.reason?.trim();
    if (!reason || !REPORT_REASONS.has(reason)) {
      res.status(400).json({ error: "reason must be spam, harassment, inappropriate, csam, or other" });
      return;
    }
    if (!isUuid(body.reportedUserId)) {
      res.status(400).json({ error: "reportedUserId is required" });
      return;
    }
    if (body.reportedUserId === authUserId) {
      res.status(400).json({ error: "You can't report yourself" });
      return;
    }
    const messageId = body.messageId ?? null;
    const chatId = body.chatId ?? null;
    if (messageId !== null && !isUuid(messageId)) {
      res.status(400).json({ error: "messageId is invalid" });
      return;
    }
    if (chatId !== null && !isUuid(chatId)) {
      res.status(400).json({ error: "chatId is invalid" });
      return;
    }
    const details = body.details?.trim() || null;
    if (details && details.length > DETAILS_MAX) {
      res.status(400).json({ error: "details is too long" });
      return;
    }

    const reported = await queryOne<{ id: string; handle: string | null }>(
      `SELECT id, COALESCE(username, display_name) AS handle FROM vm_users WHERE id = $1`,
      [body.reportedUserId],
    );
    if (!reported) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    if (reason === "csam") {
      const outcome = await retainCsamReport({
        reporterId: authUserId,
        reportedUserId: body.reportedUserId,
        messageId,
        chatId,
        details,
      });
      if (!outcome.ok) {
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }
      for (const hidden of outcome.hiddenMessages) {
        await emitMessageRemoved(hidden.chatId, hidden.messageId);
      }
      disconnectUser(body.reportedUserId);
      console.info("[moderation] csam report locked account", {
        reportId: outcome.reportId,
        reporterId: authUserId,
        reportedUserId: body.reportedUserId,
        messageId: outcome.resolvedMessageId,
        chatId: outcome.resolvedChatId,
      });
      sendModerationNotice({
        reportId: outcome.reportId,
        reporterId: authUserId,
        reporterHandle: null,
        reportedUserId: body.reportedUserId,
        reportedHandle: null,
        messageId: outcome.resolvedMessageId,
        chatId: outcome.resolvedChatId,
        reason: "csam",
        details: null,
        createdAt: outcome.createdAt,
      });
      res.status(201).json({
        report: {
          id: outcome.reportId,
          status: outcome.status,
          createdAt: outcome.createdAt,
        },
      });
      return;
    }

    const reporter = await queryOne<{ handle: string | null }>(
      `SELECT COALESCE(username, display_name) AS handle FROM vm_users WHERE id = $1`,
      [authUserId],
    );

    const createdAt = Date.now();
    const client = await pool.connect();
    let reportId = "";
    let reportStatus = "open";
    let reportCreatedAt = createdAt;
    let resolvedMessageId: string | null = messageId;
    let resolvedChatId: string | null = chatId;
    let resolvedSnapshotChatId: string | null = chatId;
    try {
      await client.query("BEGIN");
      let snapshotBody: string | null = null;
      let mediaRef: string | null = null;
      let senderId: string | null = body.reportedUserId;
      let messageCreatedAt: number | null = null;
      if (messageId) {
        const hasMedia = await client.query(
          `SELECT 1
             FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'vm_messages'
              AND column_name = 'media'`,
        );
        const mediaSelect = (hasMedia.rowCount ?? 0) > 0 ? "media::text" : "NULL::text";
        const found = await client.query<{
          id: string;
          chat_id: string;
          sender_id: string | null;
          text: string;
          created_at: string | number;
          media_ref: string | null;
        }>(
          `SELECT id, chat_id, sender_id, text, created_at, ${mediaSelect} AS media_ref
             FROM vm_messages
            WHERE id = $1 AND deleted_at IS NULL
            FOR UPDATE`,
          [messageId],
        );
        const message = found.rows[0];
        if (!message) {
          await client.query("ROLLBACK");
          res.status(404).json({ error: "Message not found" });
          return;
        }
        if (message.sender_id && message.sender_id !== body.reportedUserId) {
          await client.query("ROLLBACK");
          res.status(400).json({ error: "messageId does not belong to reportedUserId" });
          return;
        }
        resolvedMessageId = message.id;
        resolvedChatId = chatId ?? message.chat_id;
        snapshotBody = message.text;
        mediaRef = message.media_ref;
        senderId = message.sender_id ?? body.reportedUserId;
        messageCreatedAt = Number(message.created_at);
        resolvedSnapshotChatId = message.chat_id;
      }
      const inserted = await client.query<{ id: string; status: string; created_at: string | number }>(
        `INSERT INTO content_reports
           (reporter_id, reported_user_id, message_id, chat_id, reason, details, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'open', $7)
         RETURNING id, status, created_at`,
        [authUserId, body.reportedUserId, resolvedMessageId, resolvedChatId, reason, details, createdAt],
      );
      const report = inserted.rows[0];
      if (!report) {
        await client.query("ROLLBACK");
        res.status(500).json({ error: "Could not save report" });
        return;
      }
      await insertReportSnapshot(client, {
        reportId: report.id,
        body: snapshotBody,
        mediaRef,
        senderId,
        chatId: resolvedSnapshotChatId,
        messageId: resolvedMessageId,
        messageCreatedAt,
        snapshotAt: createdAt,
      });
      await client.query("COMMIT");
      reportId = report.id;
      reportStatus = report.status;
      reportCreatedAt = Number(report.created_at);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    console.info("[moderation] new content report", {
      reportId,
      reporterId: authUserId,
      reportedUserId: body.reportedUserId,
      messageId: resolvedMessageId,
      chatId: resolvedChatId,
      reason,
    });
    // TODO: ops must review open reports within 24 hours (App Store Guideline 1.2).
    sendModerationNotice({
      reportId,
      reporterId: authUserId,
      reporterHandle: reporter?.handle ?? null,
      reportedUserId: body.reportedUserId,
      reportedHandle: reported.handle,
      messageId: resolvedMessageId,
      chatId: resolvedChatId,
      reason,
      details,
      createdAt: reportCreatedAt,
    });

    res.status(201).json({
      report: {
        id: reportId,
        status: reportStatus,
        createdAt: reportCreatedAt,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.post("/blocks", async (req, res) => {
  try {
    const authUserId = await getAuthUserId(req);
    if (!authUserId) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }
    const userId = (req.body as { userId?: string }).userId;
    if (!isUuid(userId)) {
      res.status(400).json({ error: "userId is required" });
      return;
    }
    if (userId === authUserId) {
      res.status(400).json({ error: "You can't block yourself" });
      return;
    }
    const exists = await queryOne<{ id: string }>(`SELECT id FROM vm_users WHERE id = $1`, [userId]);
    if (!exists) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    await query(
      `INSERT INTO user_blocks (blocker_id, blocked_id, created_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
      [authUserId, userId, Date.now()],
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.delete("/blocks/:userId", async (req, res) => {
  try {
    const authUserId = await getAuthUserId(req);
    if (!authUserId) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }
    const { userId } = req.params;
    if (!isUuid(userId)) {
      res.status(400).json({ error: "userId is invalid" });
      return;
    }
    await query(
      `DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2`,
      [authUserId, userId],
    );
    res.status(204).end();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

router.get("/blocks", async (req, res) => {
  try {
    const authUserId = await getAuthUserId(req);
    if (!authUserId) {
      res.status(401).json({ error: "Invalid or missing auth token" });
      return;
    }
    const blocks = await query(
      `SELECT b.blocked_id AS "userId",
              u.display_name AS "displayName",
              u.username,
              u.avatar,
              b.created_at AS "createdAt"
         FROM user_blocks b
         JOIN vm_users u ON u.id = b.blocked_id
        WHERE b.blocker_id = $1
        ORDER BY b.created_at DESC`,
      [authUserId],
    );
    res.json({
      blocks: blocks.map((row) => {
        const block = row as { createdAt: string | number };
        return { ...block, createdAt: Number(block.createdAt) };
      }),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "error" });
  }
});

export default router;
