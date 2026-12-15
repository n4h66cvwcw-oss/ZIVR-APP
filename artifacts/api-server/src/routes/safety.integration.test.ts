import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import test from "node:test";
import { Pool } from "pg";
import { io, type Socket } from "socket.io-client";
import { evidenceSha256 } from "../lib/report-snapshot.ts";

process.env["SESSION_SECRET"] ??= "safety-test-secret";
delete process.env["SMTP_HOST"];

type ReportRow = {
  id: string;
  reporter_id: string;
  reported_user_id: string;
  message_id: string | null;
  chat_id: string | null;
  reason: string;
  details: string | null;
  status: string;
};

const runId = `safety-${crypto.randomUUID().slice(0, 8)}`;
const schemaName = `safety_test_${crypto.randomUUID().replaceAll("-", "")}`;
const originalDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(originalDatabaseUrl, "DATABASE_URL is required for safety integration tests");
const adminPool = new Pool({ connectionString: originalDatabaseUrl });

let baseUrl = "";
let server: http.Server;
let dbPool: typeof import("../lib/db.ts").default;
let query: typeof import("../lib/db.ts").query;
let queryOne: typeof import("../lib/db.ts").queryOne;
let signToken: typeof import("../lib/auth.ts").signToken;
let setModerationMailerForTests: typeof import("../lib/mailer.ts").setModerationMailerForTests;
let dispatchDueMessages: typeof import("./scheduled-messages.ts").dispatchDueMessages;
let deliverSubProfileMessage: typeof import("../lib/agent-delivery.ts").deliverSubProfileMessage;
let createCalendarProposal: typeof import("../lib/agent-delivery.ts").createCalendarProposal;
let respondToCalendarProposal: typeof import("../lib/agent-delivery.ts").respondToCalendarProposal;
const notices: Array<{
  reportId: string;
  reason: string;
  reporterId: string;
  reportedUserId: string;
  reporterHandle: string | null;
  reportedHandle: string | null;
  details: string | null;
  messageId: string | null;
  chatId: string | null;
}> = [];
let formatModerationNotice: typeof import("../lib/mailer.ts").formatModerationNotice;
let mailerShouldThrow = false;
const userIds: string[] = [];
const sockets: Socket[] = [];

async function createUser(label: string, flags?: { admin?: boolean; banned?: boolean }) {
  const name = `${runId}-${label}-${crypto.randomUUID().slice(0, 4)}`;
  const row = await queryOne<{ id: string }>(
    `INSERT INTO vm_users (display_name, username, is_admin, banned)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [name, name, flags?.admin === true, flags?.banned === true],
  );
  assert.ok(row);
  userIds.push(row.id);
  return { id: row.id, handle: name };
}

function api(method: string, path: string, userId?: string, body?: Record<string, unknown>) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(userId ? { "x-auth-token": signToken(userId) } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function once<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), 5_000);
    socket.once(event, (value: T) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

async function connectAs(userId: string): Promise<Socket> {
  const socket = io(baseUrl, {
    path: "/api/socket.io",
    transports: ["websocket"],
    auth: { token: signToken(userId) },
    autoConnect: false,
  });
  sockets.push(socket);
  socket.connect();
  await once<void>(socket, "connect");
  const joined = once<{ userId: string }>(socket, "user:joined");
  socket.emit("user:join", userId);
  assert.equal((await joined).userId, userId);
  return socket;
}

test.before(async () => {
  await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
  const isolatedUrl = new URL(originalDatabaseUrl);
  isolatedUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  process.env["DATABASE_URL"] = isolatedUrl.toString();

  const [appModule, dbModule, authModule, migrateModule, socketModule, mailerModule, scheduledModule] = await Promise.all([
    import("../app.ts"),
    import("../lib/db.ts"),
    import("../lib/auth.ts"),
    import("../lib/migrate.ts"),
    import("../lib/socket.ts"),
    import("../lib/mailer.ts"),
    import("./scheduled-messages.ts"),
  ]);
  dbPool = dbModule.default;
  query = dbModule.query;
  queryOne = dbModule.queryOne;
  signToken = authModule.signToken;
  setModerationMailerForTests = mailerModule.setModerationMailerForTests;
  formatModerationNotice = mailerModule.formatModerationNotice;
  dispatchDueMessages = scheduledModule.dispatchDueMessages;
  const agentModule = (await import("../lib/agent-delivery.ts"));
  deliverSubProfileMessage = agentModule.deliverSubProfileMessage;
  createCalendarProposal = agentModule.createCalendarProposal;
  respondToCalendarProposal = agentModule.respondToCalendarProposal;
  setModerationMailerForTests(async (notice) => {
    notices.push({
      reportId: notice.reportId,
      reason: notice.reason,
      reporterId: notice.reporterId,
      reportedUserId: notice.reportedUserId,
      reporterHandle: notice.reporterHandle,
      reportedHandle: notice.reportedHandle,
      details: notice.details,
      messageId: notice.messageId,
      chatId: notice.chatId,
    });
    if (mailerShouldThrow) throw new Error("smtp down");
  });
  await migrateModule.migrate();
  server = http.createServer(appModule.default);
  socketModule.attachSocket(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  setModerationMailerForTests?.(null);
  sockets.forEach((socket) => socket.disconnect());
  if (userIds.length) await query(`DELETE FROM vm_users WHERE id = ANY($1::uuid[])`, [userIds]);
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await dbPool.end();
  await adminPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  await adminPool.end();
});

test("report, block, and admin moderation", async (t) => {
  const reporter = await createUser("reporter");
  const reported = await createUser("reported");
  const outsider = await createUser("outsider");
  const admin = await createUser("admin", { admin: true });

  await t.test("reports persist and email without failing when the mailer throws", async () => {
    const chat = await queryOne<{ id: string }>(
      `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
      [reporter.id],
    );
    assert.ok(chat);
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3)`,
      [chat.id, reporter.id, reported.id],
    );
    const message = await queryOne<{ id: string }>(
      `INSERT INTO vm_messages (chat_id, sender_id, text, created_at)
       VALUES ($1, $2, 'spam link', $3) RETURNING id`,
      [chat.id, reported.id, Date.now()],
    );
    assert.ok(message);

    assert.equal((await api("POST", "/api/reports", undefined, {
      reportedUserId: reported.id,
      reason: "spam",
    })).status, 401);

    mailerShouldThrow = true;
    const created = await api("POST", "/api/reports", reporter.id, {
      reportedUserId: reported.id,
      messageId: message.id,
      chatId: chat.id,
      reason: "spam",
      details: "unsolicited link",
    });
    assert.equal(created.status, 201);
    const body = await created.json() as { report: { id: string; status: string } };
    assert.equal(body.report.status, "open");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(notices.at(-1)?.reportId, body.report.id);
    assert.equal(notices.at(-1)?.reason, "spam");
    const row = await queryOne<ReportRow>(
      `SELECT id, reporter_id, reported_user_id, message_id, chat_id, reason, details, status
         FROM content_reports WHERE id = $1`,
      [body.report.id],
    );
    assert.equal(row?.reporter_id, reporter.id);
    assert.equal(row?.reported_user_id, reported.id);
    assert.equal(row?.message_id, message.id);
    assert.equal(row?.details, "unsolicited link");
    mailerShouldThrow = false;

    const patched = await api("PATCH", `/api/admin/reports/${body.report.id}`, admin.id, { status: "actioned" });
    assert.equal(patched.status, 200);
    assert.equal((await queryOne<{ status: string }>(`SELECT status FROM content_reports WHERE id = $1`, [body.report.id]))?.status, "actioned");
    assert.equal((await api("PATCH", `/api/admin/reports/${body.report.id}`, reporter.id, { status: "resolved" })).status, 403);
  });

  await t.test("blocks are private, mutual for 1:1 delivery, and filtered in history", async () => {
    const blocked = await api("POST", "/api/blocks", reporter.id, { userId: reported.id });
    assert.equal(blocked.status, 200);
    assert.equal((await api("POST", "/api/blocks", reporter.id, { userId: reporter.id })).status, 400);

    const listed = await api("GET", "/api/blocks", reporter.id);
    assert.equal(listed.status, 200);
    const listBody = await listed.json() as { blocks: Array<{ userId: string }> };
    assert.deepEqual(listBody.blocks.map((row) => row.userId), [reported.id]);
    assert.equal((await api("GET", "/api/blocks", reported.id)).status, 200);
    assert.deepEqual(((await (await api("GET", "/api/blocks", reported.id)).json()) as { blocks: unknown[] }).blocks, []);

    const refused = await api("POST", "/api/chats/direct", reported.id, {
      myUserId: reported.id,
      theirUserId: reporter.id,
    });
    assert.equal(refused.status, 403);
    const refusedBody = await refused.json() as { error: string; approval?: string };
    assert.equal(refusedBody.error, "can't message this user");
    assert.equal(refusedBody.approval, undefined);

    const direct = await queryOne<{ id: string }>(
      `SELECT c.id FROM vm_chats c
         JOIN vm_chat_members a ON a.chat_id = c.id AND a.user_id = $1
         JOIN vm_chat_members b ON b.chat_id = c.id AND b.user_id = $2
        WHERE c.type = 'direct' LIMIT 1`,
      [reporter.id, reported.id],
    );
    assert.ok(direct);
    const reporterView = await api("GET", `/api/chats/${direct.id}/messages`, reporter.id);
    const reporterMessages = ((await reporterView.json()) as { messages: Array<{ senderId: string }> }).messages;
    assert.equal(reporterMessages.some((message) => message.senderId === reported.id), false);

    const group = await queryOne<{ id: string }>(
      `INSERT INTO vm_chats (type, name, created_by) VALUES ('group', 'safety', $1) RETURNING id`,
      [outsider.id],
    );
    assert.ok(group);
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
      [group.id, reporter.id, reported.id, outsider.id],
    );
    await query(
      `INSERT INTO vm_messages (chat_id, sender_id, text, created_at) VALUES ($1, $2, 'group spam', $3)`,
      [group.id, reported.id, Date.now()],
    );
    const hidden = ((await (await api("GET", `/api/chats/${group.id}/messages`, reporter.id)).json()) as {
      messages: Array<{ text: string; hidden?: boolean }>;
    }).messages;
    assert.equal(hidden[0]?.hidden, true);
    assert.equal(hidden[0]?.text, "");
    const visible = ((await (await api("GET", `/api/chats/${group.id}/messages`, outsider.id)).json()) as {
      messages: Array<{ text: string; hidden?: boolean }>;
    }).messages;
    assert.equal(visible[0]?.text, "group spam");
    assert.equal(visible[0]?.hidden, undefined);

    const chats = ((await (await api("GET", `/api/chats/user/${reporter.id}`, reporter.id)).json()) as {
      chats: Array<{ id: string }>;
    }).chats;
    assert.equal(chats.some((chat) => chat.id === direct.id), false);

    const sender = await connectAs(reported.id);
    const blocker = await connectAs(reporter.id);
    const outsiderSocket = await connectAs(outsider.id);
    const hiddenEvent = once<{ messageId: string; senderId: string }>(blocker, "message:hidden");
    const delivered = once<{ text: string }>(outsiderSocket, "message:new");
    sender.emit("message:send", {
      chatId: group.id,
      senderId: reported.id,
      text: "live group",
      localId: "local-group",
    });
    assert.equal((await hiddenEvent).senderId, reported.id);
    assert.equal((await delivered).text, "live group");

    const refusal = once<{ status: string; message: string }>(sender, "message:blocked");
    sender.emit("message:send", {
      chatId: direct.id,
      senderId: reported.id,
      text: "should not land",
      localId: "local-direct",
    });
    const refusedSend = await refusal;
    assert.equal(refusedSend.status, "user_block");
    assert.equal(refusedSend.message, "can't message this user");
    const stored = await queryOne<{ id: string }>(
      `SELECT id FROM vm_messages WHERE chat_id = $1 AND text = 'should not land'`,
      [direct.id],
    );
    assert.equal(stored, null);

    const scheduledFor = Date.now() + 60_000;
    const refusedSchedule = await api("POST", "/api/scheduled-messages", reported.id, {
      chatId: direct.id,
      text: "send later",
      scheduledFor,
    });
    assert.equal(refusedSchedule.status, 403);
    assert.equal(((await refusedSchedule.json()) as { error: string }).error, "can't message this user");

    const due = await queryOne<{ id: string }>(
      `INSERT INTO vm_scheduled_messages
         (sender_id, chat_id, text, scheduled_for, status, created_at, updated_at)
       VALUES ($1, $2, 'overdue', $3, 'pending', $3, $3)
       RETURNING id`,
      [reported.id, direct.id, Date.now() - 1000],
    );
    assert.ok(due);
    await dispatchDueMessages({ senderId: reported.id });
    const failed = await queryOne<{ status: string; failure_reason: string | null }>(
      `SELECT status, failure_reason FROM vm_scheduled_messages WHERE id = $1`,
      [due.id],
    );
    assert.equal(failed?.status, "failed");
    assert.equal(failed?.failure_reason, "can't message this user");
    assert.equal((await queryOne(
      `SELECT id FROM vm_messages WHERE chat_id = $1 AND text = 'overdue'`,
      [direct.id],
    )), null);

    const groupDue = await queryOne<{ id: string }>(
      `INSERT INTO vm_scheduled_messages
         (sender_id, chat_id, text, scheduled_for, status, created_at, updated_at)
       VALUES ($1, $2, 'group overdue', $3, 'pending', $3, $3)
       RETURNING id`,
      [reported.id, group.id, Date.now() - 1000],
    );
    assert.ok(groupDue);
    const scheduledHidden = once<{ senderId: string }>(blocker, "message:hidden");
    const scheduledDelivered = once<{ text: string }>(outsiderSocket, "message:new");
    await dispatchDueMessages({ senderId: reported.id });
    assert.equal((await scheduledHidden).senderId, reported.id);
    assert.equal((await scheduledDelivered).text, "group overdue");

    const restDirect = await api("POST", `/api/chats/${direct.id}/messages`, reported.id, {
      text: "rest direct blocked",
      clientId: `rest-direct-${crypto.randomUUID()}`,
    });
    assert.equal(restDirect.status, 403);
    assert.equal(((await restDirect.json()) as { error: string }).error, "can't message this user");
    assert.equal(await queryOne(
      `SELECT id FROM vm_messages WHERE chat_id = $1 AND text = 'rest direct blocked'`,
      [direct.id],
    ), null);

    const restHidden = once<{ senderId: string }>(blocker, "message:hidden");
    const restDelivered = once<{ text: string }>(outsiderSocket, "message:new");
    const restGroup = await api("POST", `/api/chats/${group.id}/messages`, reported.id, {
      text: "rest group visible",
      clientId: `rest-group-${crypto.randomUUID()}`,
    });
    assert.equal(restGroup.status, 200);
    assert.equal((await restHidden).senderId, reported.id);
    assert.equal((await restDelivered).text, "rest group visible");
    const blockerHistory = ((await (await api("GET", `/api/chats/${group.id}/messages`, reporter.id)).json()) as {
      messages: Array<{ text: string; hidden?: boolean }>;
    }).messages;
    const hiddenRest = blockerHistory.find((row) => row.hidden === true && row.text === "");
    assert.ok(hiddenRest);

    assert.equal((await api("DELETE", `/api/blocks/${reported.id}`, reporter.id)).status, 204);
  });

  await t.test("admins can ban users and remove messages", async () => {
    const target = await createUser("target");
    assert.equal((await api("POST", `/api/admin/users/${target.id}/ban`, outsider.id)).status, 403);
    const banned = await api("POST", `/api/admin/users/${target.id}/ban`, admin.id);
    assert.equal(banned.status, 200);
    assert.equal((await api("GET", "/api/blocks", target.id)).status, 403);

    const socket = io(baseUrl, {
      path: "/api/socket.io",
      transports: ["websocket"],
      auth: { token: signToken(target.id) },
      autoConnect: false,
    });
    sockets.push(socket);
    socket.connect();
    await once<void>(socket, "connect");
    const error = once<{ message: string }>(socket, "error");
    socket.emit("user:join", target.id);
    assert.match((await error).message, /suspended/);

    const message = await queryOne<{ id: string; chat_id: string }>(
      `INSERT INTO vm_messages (chat_id, sender_id, text, created_at)
       SELECT id, $1, 'remove me', $2 FROM vm_chats LIMIT 1
       RETURNING id, chat_id`,
      [target.id, Date.now()],
    );
    assert.ok(message);
    const member = await connectAs(reporter.id);
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [message.chat_id, reporter.id],
    );
    member.emit("chat:join", message.chat_id);
    const removed = once<{ messageId: string }>(member, "message:removed");
    const deleted = await api("DELETE", `/api/admin/messages/${message.id}`, admin.id);
    assert.equal(deleted.status, 200);
    assert.equal((await removed).messageId, message.id);
    const history = ((await (await api("GET", `/api/chats/${message.chat_id}/messages`, reporter.id)).json()) as {
      messages: Array<{ id: string }>;
    }).messages;
    assert.equal(history.some((row) => row.id === message.id), false);
  });

  await t.test("csam report locks the account, hides the message, and redacts admin views", async () => {
    const reporter = await createUser("csam-reporter");
    const reported = await createUser("csam-reported");
    const bystander = await createUser("csam-bystander");
    const secret = `csam-body-${crypto.randomUUID()}`;
    const note = `csam-details-${crypto.randomUUID()}`;
    const chat = await queryOne<{ id: string }>(
      `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
      [reporter.id],
    );
    assert.ok(chat);
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
      [chat.id, reporter.id, reported.id, bystander.id],
    );
    const createdAt = Date.now();
    const message = await queryOne<{ id: string }>(
      `INSERT INTO vm_messages (chat_id, sender_id, text, created_at)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [chat.id, reported.id, secret, createdAt],
    );
    assert.ok(message);

    const missing = await api("POST", "/api/reports", reporter.id, {
      reportedUserId: reported.id,
      messageId: crypto.randomUUID(),
      reason: "csam",
    });
    assert.equal(missing.status, 404);
    assert.equal((await queryOne<{ banned: boolean }>(`SELECT banned FROM vm_users WHERE id = $1`, [reported.id]))?.banned, false);

    const viewer = await connectAs(bystander.id);
    const removed = once<{ messageId: string }>(viewer, "message:removed");
    const created = await api("POST", "/api/reports", reporter.id, {
      reportedUserId: reported.id,
      messageId: message.id,
      chatId: chat.id,
      reason: "csam",
      details: note,
    });
    assert.equal(created.status, 201);
    const raw = await created.text();
    assert.equal(raw.includes(secret), false);
    assert.equal(raw.includes(note), false);
    const body = JSON.parse(raw) as { report: { id: string; status: string; createdAt: number } };
    assert.equal(body.report.status, "open");
    assert.equal((await removed).messageId, message.id);

    assert.equal((await queryOne<{ banned: boolean }>(`SELECT banned FROM vm_users WHERE id = $1`, [reported.id]))?.banned, true);
    assert.equal((await api("GET", "/api/blocks", reported.id)).status, 403);
    const hidden = await queryOne<{ deleted_at: string | null }>(
      `SELECT deleted_at FROM vm_messages WHERE id = $1`,
      [message.id],
    );
    assert.ok(hidden?.deleted_at);
    const history = ((await (await api("GET", `/api/chats/${chat.id}/messages`, bystander.id)).json()) as {
      messages: Array<{ id: string; text?: string }>;
    }).messages;
    assert.equal(history.some((row) => row.id === message.id || row.text === secret), false);
    const exported = await (await api("GET", `/api/chats/${chat.id}/export`, bystander.id)).text();
    assert.equal(exported.includes(secret), false);

    const evidence = await queryOne<{
      message_id: string;
      chat_id: string;
      sender_id: string;
      body: string;
      sender_user_id: string;
    }>(
      `SELECT message_id, chat_id, sender_id, body, sender_user_id
         FROM csam_evidence WHERE message_id = $1`,
      [message.id],
    );
    assert.equal(evidence?.body, secret);
    assert.equal(evidence?.message_id, message.id);
    assert.equal(evidence?.chat_id, chat.id);
    assert.equal(evidence?.sender_id, reported.id);
    assert.equal(evidence?.sender_user_id, reported.id);
    assert.equal((await queryOne<{ body: string }>(
      `SELECT body FROM content_report_snapshots WHERE report_id = $1`,
      [body.report.id],
    ))?.body, secret);

    await new Promise((resolve) => setImmediate(resolve));
    const sent = notices.at(-1);
    assert.equal(sent?.reason, "csam");
    assert.equal(sent?.details, null);
    assert.equal(sent?.reporterHandle, null);
    assert.equal(sent?.reportedHandle, null);
    const mail = formatModerationNotice({
      reportId: sent!.reportId,
      reporterId: sent!.reporterId,
      reporterHandle: sent!.reporterHandle,
      reportedUserId: sent!.reportedUserId,
      reportedHandle: sent!.reportedHandle,
      messageId: sent!.messageId,
      chatId: sent!.chatId,
      reason: sent!.reason,
      details: sent!.details,
      createdAt: body.report.createdAt,
    });
    assert.equal(mail.subject, "CSAM report — account locked");
    assert.equal(mail.text.includes(secret), false);
    assert.equal(mail.text.includes(note), false);
    assert.match(mail.text, new RegExp(body.report.id));

    const other = await createUser("csam-spam-sender");
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [chat.id, other.id],
    );
    const visible = await queryOne<{ id: string }>(
      `INSERT INTO vm_messages (chat_id, sender_id, text, created_at)
       VALUES ($1, $2, 'ordinary spam text', $3) RETURNING id`,
      [chat.id, other.id, Date.now()],
    );
    assert.ok(visible);
    const filed = await api("POST", "/api/reports", reporter.id, {
      reportedUserId: other.id,
      messageId: visible.id,
      reason: "spam",
      details: "ordinary spam text",
    });
    assert.equal(filed.status, 201);
    const filedBody = await filed.json() as { report: { id: string } };

    assert.equal((await api("GET", "/api/admin/reports", reporter.id)).status, 403);
    assert.equal((await api("GET", `/api/admin/reports/${body.report.id}`, reporter.id)).status, 403);
    const list = await api("GET", "/api/admin/reports", admin.id);
    assert.equal(list.status, 200);
    const reports = ((await list.json()) as { reports: Array<Record<string, unknown>> }).reports;
    const csamRow = reports.find((row) => row.id === body.report.id);
    assert.deepEqual(csamRow, {
      id: body.report.id,
      reporterId: reporter.id,
      reportedUserId: reported.id,
      createdAt: body.report.createdAt,
      status: "open",
      evidenceSha256: evidenceSha256(secret, null),
    });
    assert.equal(JSON.stringify(csamRow).includes(secret), false);
    assert.equal("body" in (csamRow ?? {}), false);
    assert.equal("mediaRef" in (csamRow ?? {}), false);
    const detail = await api("GET", `/api/admin/reports/${body.report.id}`, admin.id);
    const detailBody = await detail.json() as { report: Record<string, unknown> };
    assert.deepEqual(detailBody.report, csamRow);
    const viewed = await queryOne<{ admin_user_id: string; report_id: string; viewed_at: string }>(
      `SELECT admin_user_id, report_id, viewed_at::text
         FROM report_access_log
        WHERE report_id = $1 AND admin_user_id = $2
        ORDER BY viewed_at DESC LIMIT 1`,
      [body.report.id, admin.id],
    );
    assert.equal(viewed?.admin_user_id, admin.id);
    assert.equal(viewed?.report_id, body.report.id);
    assert.ok(viewed?.viewed_at);
    const logColumns = (await query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'report_access_log'`,
    )).map((column) => column.column_name).sort();
    assert.deepEqual(logColumns, ["admin_user_id", "id", "report_id", "viewed_at"]);
    const spamDetail = await api("GET", `/api/admin/reports/${filedBody.report.id}`, admin.id);
    const spamJson = await spamDetail.json() as { report: { body?: string; mediaRef?: string | null } };
    assert.equal(spamJson.report.body, "ordinary spam text");
    assert.equal(spamJson.report.mediaRef, null);

    const joined = io(baseUrl, {
      path: "/api/socket.io",
      transports: ["websocket"],
      auth: { token: signToken(reported.id) },
      autoConnect: false,
    });
    sockets.push(joined);
    joined.connect();
    await once<void>(joined, "connect");
    const joinError = once<{ message: string }>(joined, "error");
    joined.emit("user:join", reported.id);
    assert.match((await joinError).message, /suspended/);

    const live = await createUser("live-sender");
    const peer = await createUser("live-peer");
    const liveChat = await queryOne<{ id: string }>(
      `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
      [live.id],
    );
    assert.ok(liveChat);
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3)`,
      [liveChat.id, live.id, peer.id],
    );
    const liveSocket = await connectAs(live.id);
    await query(`UPDATE vm_users SET banned = true, banned_at = $2 WHERE id = $1`, [live.id, Date.now()]);
    const ack = await new Promise<{ ok: boolean; error?: string; status?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for message:send ack")), 5_000);
      liveSocket.emit("message:send", {
        chatId: liveChat.id,
        text: "banned-send",
        localId: `banned-${crypto.randomUUID()}`,
      }, (result: { ok: boolean; error?: string; status?: string }) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
    assert.equal(ack.ok, false);
    assert.equal(ack.status, "suspended");
    assert.equal(await queryOne(`SELECT id FROM vm_messages WHERE text = 'banned-send'`), null);

    await query(`DELETE FROM vm_users WHERE id = $1`, [reported.id]);
    const reportKept = await queryOne<{ id: string; reporter_id: string | null; reported_user_id: string | null }>(
      `SELECT id, reporter_id, reported_user_id FROM content_reports WHERE id = $1`,
      [body.report.id],
    );
    assert.equal(reportKept?.id, body.report.id);
    assert.equal(reportKept?.reporter_id, reporter.id);
    assert.equal(reportKept?.reported_user_id, null);
    await query(`DELETE FROM vm_users WHERE id = $1`, [reporter.id]);
    const reportAfterReporter = await queryOne<{ id: string; reporter_id: string | null; reason: string }>(
      `SELECT id, reporter_id, reason FROM content_reports WHERE id = $1`,
      [body.report.id],
    );
    assert.equal(reportAfterReporter?.id, body.report.id);
    assert.equal(reportAfterReporter?.reporter_id, null);
    assert.equal(reportAfterReporter?.reason, "csam");
    const kept = await queryOne<{ body: string; sender_id: string; sender_user_id: string | null; message_id: string }>(
      `SELECT body, sender_id, sender_user_id, message_id FROM csam_evidence WHERE message_id = $1`,
      [message.id],
    );
    assert.equal(kept?.body, secret);
    assert.equal(kept?.sender_id, reported.id);
    assert.equal(kept?.message_id, message.id);
    assert.equal(kept?.sender_user_id, null);
    await query(`DELETE FROM vm_messages WHERE id = $1`, [message.id]);
    const afterMessageDelete = await queryOne<{ body: string; message_id: string; message_ref: string | null }>(
      `SELECT body, message_id, message_ref FROM csam_evidence WHERE message_id = $1`,
      [message.id],
    );
    assert.equal(afterMessageDelete?.body, secret);
    assert.equal(afterMessageDelete?.message_id, message.id);
    assert.equal(afterMessageDelete?.message_ref, null);
  });

  await t.test("agent sends refuse a blocked direct chat", async () => {
    const owner = await createUser("agent-owner");
    const peer = await createUser("agent-peer");
    const agent = await queryOne<{ id: string }>(
      `INSERT INTO vm_users (display_name, username, account_type, owner_user_id, profile_mode, agent_status)
       VALUES ($1, $1, 'agent', $2, 'agent', 'active') RETURNING id`,
      [`${runId}-agent-${crypto.randomUUID().slice(0, 4)}`, owner.id],
    );
    assert.ok(agent);
    userIds.push(agent.id);
    const chat = await queryOne<{ id: string }>(
      `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
      [owner.id],
    );
    assert.ok(chat);
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
      [chat.id, owner.id, peer.id, agent.id],
    );
    const startsAt = Date.now() + 60 * 60 * 1000;
    const proposed = await createCalendarProposal({
      agentUserId: agent.id,
      chatId: chat.id,
      title: "Planning",
      startsAt,
      endsAt: startsAt + 30 * 60 * 1000,
      note: null,
      clientId: `proposal-${crypto.randomUUID()}`,
    });
    assert.equal(proposed.ok, true);
    if (!proposed.ok) return;
    await query(
      `INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, $3)`,
      [owner.id, peer.id, Date.now()],
    );
    const decision = await respondToCalendarProposal({
      callerId: owner.id,
      proposalId: proposed.proposal.id,
      decision: "no",
    });
    assert.equal(decision.ok, false);
    if (decision.ok) return;
    assert.equal(decision.code, "user_block");
    assert.equal(decision.error, "can't message this user");

    const direct = await queryOne<{ id: string }>(
      `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
      [agent.id],
    );
    assert.ok(direct);
    await query(
      `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3)`,
      [direct.id, agent.id, peer.id],
    );
    await query(
      `INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, $3)`,
      [peer.id, agent.id, Date.now()],
    );
    const sent = await deliverSubProfileMessage({
      profileId: agent.id,
      actorUserId: agent.id,
      chatId: direct.id,
      clientId: `agent-send-${crypto.randomUUID()}`,
      text: "agent should not send",
      mode: "agent_api",
    });
    assert.equal(sent.ok, false);
    if (sent.ok) return;
    assert.equal(sent.code, "user_block");
    const again = await createCalendarProposal({
      agentUserId: agent.id,
      chatId: direct.id,
      title: "Blocked slot",
      startsAt,
      endsAt: startsAt + 30 * 60 * 1000,
      note: null,
      clientId: `proposal-blocked-${crypto.randomUUID()}`,
    });
    assert.equal(again.ok, false);
    if (again.ok) return;
    assert.equal(again.code, "user_block");
    assert.equal(await queryOne(
      `SELECT id FROM vm_messages WHERE text = 'agent should not send'`,
    ), null);
  });

  await t.test("every report snapshots message text that survives deletion", async () => {
    const reporter = await createUser("snap-reporter");
    const directSender = await createUser("snap-direct");
    const groupSender = await createUser("snap-group");
    const owner = await createUser("snap-owner");
    const agentName = `${runId}-snap-agent-${crypto.randomUUID().slice(0, 4)}`;
    const agent = await queryOne<{ id: string }>(
      `INSERT INTO vm_users (display_name, username, account_type, owner_user_id, profile_mode, agent_status)
       VALUES ($1, $1, 'agent', $2, 'agent', 'active') RETURNING id`,
      [agentName, owner.id],
    );
    assert.ok(agent);
    userIds.push(agent.id);

    const directBody = "direct snapshot  \nkeep";
    const groupBody = "group snapshot verbatim";
    const agentBody = "subprofile snapshot verbatim";
    const media = { kind: "image", mimeType: "image/png", dataUrl: "data:image/png;base64,aaaa" };

    async function chatWith(type: "direct" | "group", creator: string, members: string[]) {
      const chat = await queryOne<{ id: string }>(
        `INSERT INTO vm_chats (type, created_by) VALUES ($1, $2) RETURNING id`,
        [type, creator],
      );
      assert.ok(chat);
      for (const member of members) {
        await query(
          `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2)`,
          [chat.id, member],
        );
      }
      return chat.id;
    }

    const directId = await chatWith("direct", reporter.id, [reporter.id, directSender.id]);
    const groupId = await chatWith("group", reporter.id, [reporter.id, groupSender.id, directSender.id]);
    const agentChatId = await chatWith("direct", owner.id, [owner.id, agent.id]);

    const directMessage = await queryOne<{ id: string; created_at: string; media_ref: string }>(
      `INSERT INTO vm_messages (chat_id, sender_id, text, type, media, created_at)
       VALUES ($1, $2, $3, 'image', $4::jsonb, $5)
       RETURNING id, created_at::text, media::text AS media_ref`,
      [directId, directSender.id, directBody, JSON.stringify(media), Date.now()],
    );
    const groupMessage = await queryOne<{ id: string; created_at: string }>(
      `INSERT INTO vm_messages (chat_id, sender_id, text, created_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, created_at::text`,
      [groupId, groupSender.id, groupBody, Date.now()],
    );
    const agentMessage = await queryOne<{ id: string; created_at: string }>(
      `INSERT INTO vm_messages (chat_id, sender_id, text, created_at)
       VALUES ($1, $2, $3, $4)
       RETURNING id, created_at::text`,
      [agentChatId, agent.id, agentBody, Date.now()],
    );
    assert.ok(directMessage && groupMessage && agentMessage);

    const cases = [
      { reason: "harassment", reported: directSender.id, message: directMessage.id, chat: directId, body: directBody, sender: directSender.id },
      { reason: "spam", reported: groupSender.id, message: groupMessage.id, chat: groupId, body: groupBody, sender: groupSender.id },
      { reason: "other", reported: agent.id, message: agentMessage.id, chat: agentChatId, body: agentBody, sender: agent.id },
    ];
    const reportIds: string[] = [];
    for (const item of cases) {
      const created = await api("POST", "/api/reports", reporter.id, {
        reportedUserId: item.reported,
        messageId: item.message,
        chatId: item.chat,
        reason: item.reason,
        details: "reporter note",
      });
      assert.equal(created.status, 201);
      const createdBody = await created.json() as { report: { id: string } };
      reportIds.push(createdBody.report.id);
      const snap = await queryOne<{
        body: string;
        media_ref: string | null;
        sender_id: string;
        chat_id: string;
        message_id: string;
        message_created_at: string;
      }>(
        `SELECT body, media_ref, sender_id, chat_id, message_id, message_created_at::text
           FROM content_report_snapshots WHERE report_id = $1`,
        [createdBody.report.id],
      );
      assert.equal(snap?.body, item.body);
      assert.equal(snap?.sender_id, item.sender);
      assert.equal(snap?.chat_id, item.chat);
      assert.equal(snap?.message_id, item.message);
      assert.ok(snap?.message_created_at);
    }
    assert.equal((await queryOne<{ media_ref: string }>(
      `SELECT media_ref FROM content_report_snapshots WHERE report_id = $1`,
      [reportIds[0]],
    ))?.media_ref, directMessage.media_ref);

    const hiddenSnapshotKeys = new Set(["snapshot_at", "snapshotAt", "message_created_at", "messageCreatedAt", "sender_id", "snapshot", "snapshots"]);
    function keysOf(value: unknown, found: Set<string>) {
      if (Array.isArray(value)) {
        for (const item of value) keysOf(item, found);
        return;
      }
      if (value && typeof value === "object") {
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
          found.add(key);
          keysOf(child, found);
        }
      }
    }
    await query(
      `UPDATE vm_messages SET text = 'live-mutated', media = '{"kind":"replaced"}'::jsonb WHERE id = $1`,
      [directMessage.id],
    );
    const detail = await api("GET", `/api/admin/reports/${reportIds[0]}`, admin.id);
    const detailJson = await detail.json() as { report: { body?: string; mediaRef?: string | null } };
    const detailKeys = new Set<string>();
    keysOf(detailJson, detailKeys);
    for (const key of hiddenSnapshotKeys) assert.equal(detailKeys.has(key), false);
    assert.equal(detailJson.report.body, directBody);
    assert.equal(detailJson.report.mediaRef, directMessage.media_ref);
    assert.equal(JSON.stringify(detailJson).includes("live-mutated"), false);

    await query(`DELETE FROM vm_messages WHERE id = ANY($1::uuid[])`, [[directMessage.id, groupMessage.id, agentMessage.id]]);
    await query(`DELETE FROM vm_users WHERE id = ANY($1::uuid[])`, [[directSender.id, groupSender.id, agent.id, reporter.id]]);
    for (const [index, item] of cases.entries()) {
      const kept = await queryOne<{ body: string; sender_id: string; chat_id: string; message_id: string }>(
        `SELECT body, sender_id, chat_id, message_id FROM content_report_snapshots WHERE report_id = $1`,
        [reportIds[index]],
      );
      assert.equal(kept?.body, item.body);
      assert.equal(kept?.sender_id, item.sender);
      assert.equal(kept?.chat_id, item.chat);
      assert.equal(kept?.message_id, item.message);
    }
    const after = await api("GET", "/api/admin/reports", admin.id);
    const afterReports = ((await after.json()) as { reports: Array<{ id: string; body?: string | null }> }).reports;
    for (const [index, item] of cases.entries()) {
      assert.equal(afterReports.find((row) => row.id === reportIds[index])?.body, item.body);
    }
    const afterDetail = await (await api("GET", `/api/admin/reports/${reportIds[0]}`, admin.id)).json() as {
      report: { body?: string; mediaRef?: string | null };
    };
    assert.equal(afterDetail.report.body, directBody);
    assert.equal(afterDetail.report.mediaRef, directMessage.media_ref);
    const logCount = await queryOne<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM report_access_log WHERE report_id = $1 AND admin_user_id = $2`,
      [reportIds[0], admin.id],
    );
    assert.ok((logCount?.n ?? 0) >= 1);
    await assert.rejects(
      () => query(`DELETE FROM content_reports WHERE id = $1`, [reportIds[0]]),
      (err: unknown) => (err as { code?: string }).code === "23503",
    );
    await assert.rejects(
      () => query(`DELETE FROM report_access_log WHERE report_id = $1`, [reportIds[0]]),
      (err: unknown) => String((err as { message?: string }).message ?? "").includes("append-only"),
    );
    await assert.rejects(
      () => query(`UPDATE report_access_log SET viewed_at = 0 WHERE report_id = $1`, [reportIds[0]]),
      (err: unknown) => String((err as { message?: string }).message ?? "").includes("append-only"),
    );
  });
});
