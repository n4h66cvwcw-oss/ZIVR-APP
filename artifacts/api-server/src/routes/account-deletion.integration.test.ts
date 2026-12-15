import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import test from "node:test";
import { Pool } from "pg";

process.env["SESSION_SECRET"] ??= "account-deletion-test-secret";

const runId = `ad-${crypto.randomUUID().slice(0, 8)}`;
const schemaName = `account_deletion_${crypto.randomUUID().replaceAll("-", "")}`;
const originalDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(originalDatabaseUrl, "DATABASE_URL is required for account-deletion integration tests");

const adminPool = new Pool({ connectionString: originalDatabaseUrl });
let baseUrl = "";
let server: http.Server;
let dbPool: typeof import("../lib/db.ts").default;
let query: typeof import("../lib/db.ts").query;
let queryOne: typeof import("../lib/db.ts").queryOne;
let signToken: typeof import("../lib/auth.ts").signToken;
let verifyToken: typeof import("../lib/auth.ts").verifyToken;
let hashRecoveryCode: typeof import("../lib/recovery-code.ts").hashRecoveryCode;

type UserOpts = {
  username?: string | null;
  phone?: string | null;
  email?: string | null;
  pushToken?: string | null;
  recoveryCode?: string | null;
  accountType?: string;
  ownerUserId?: string | null;
};

async function createUser(label: string, opts: UserOpts = {}) {
  const unique = `${runId}-${label}-${crypto.randomUUID().slice(0, 6)}`;
  const hash = opts.recoveryCode ? hashRecoveryCode(opts.recoveryCode) : null;
  const row = await queryOne<{ id: string }>(
    `INSERT INTO vm_users (
       display_name, username, phone, email, push_token, recovery_code_hash,
       account_type, token_claimed, owner_user_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8)
     RETURNING id`,
    [
      unique,
      opts.username === undefined ? unique : opts.username,
      opts.phone ?? null,
      opts.email ?? null,
      opts.pushToken ?? null,
      hash,
      opts.accountType ?? "standard",
      opts.ownerUserId ?? null,
    ],
  );
  assert.ok(row);
  return row.id;
}

async function count(sql: string, params: unknown[] = []) {
  const row = await queryOne<{ n: number }>(sql, params);
  return Number(row?.n ?? 0);
}

function api(method: string, path: string, token: string | null, body?: Record<string, unknown>) {
  return fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-auth-token": token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function deleteAccount(userId: string, token: string | null, body: Record<string, unknown>) {
  return api("DELETE", `/users/${userId}`, token, body);
}

test.before(async () => {
  await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
  const isolatedUrl = new URL(originalDatabaseUrl);
  isolatedUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  process.env["DATABASE_URL"] = isolatedUrl.toString();

  const [appModule, dbModule, authModule, migrateModule, recoveryModule] = await Promise.all([
    import("../app.ts"),
    import("../lib/db.ts"),
    import("../lib/auth.ts"),
    import("../lib/migrate.ts"),
    import("../lib/recovery-code.ts"),
  ]);
  dbPool = dbModule.default;
  query = dbModule.query;
  queryOne = dbModule.queryOne;
  signToken = authModule.signToken;
  verifyToken = authModule.verifyToken;
  hashRecoveryCode = recoveryModule.hashRecoveryCode;
  await migrateModule.migrate();
  server = http.createServer(appModule.default);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await dbPool.end();
  await adminPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  await adminPool.end();
});

test("delete scrubs messages and media, drops agents, credentials, and calendar proposals", async () => {
  const code = `code-${crypto.randomUUID()}`;
  const phone = `+1666${crypto.randomUUID().slice(0, 8)}`;
  const email = `${crypto.randomUUID()}@example.com`;
  const pushToken = `ExponentPushToken[${crypto.randomUUID()}]`;
  const username = `${runId}-owner`;
  const userId = await createUser("owner", { username, phone, email, pushToken, recoveryCode: code });
  const otherId = await createUser("friend");
  const agentId = await createUser("bot", {
    accountType: "agent",
    ownerUserId: userId,
    username: null,
  });

  const direct = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
    [userId],
  );
  assert.ok(direct);
  await query(
    `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3)`,
    [direct.id, userId, otherId],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at, media)
     VALUES ($1, $2, 'photo secret', 'image', $3, '{"url":"data:image/png;base64,AAAA"}'::jsonb)`,
    [direct.id, userId, Date.now()],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at)
     VALUES ($1, $2, 'friend reply', 'text', $3)`,
    [direct.id, otherId, Date.now() + 1],
  );

  const group = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, name, created_by) VALUES ('group', 'crew', $1) RETURNING id`,
    [userId],
  );
  assert.ok(group);
  await query(
    `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
    [group.id, userId, otherId, agentId],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at, media)
     VALUES ($1, $2, 'group secret', 'text', $3, '{"url":"data:image/png;base64,CCCC"}'::jsonb)`,
    [group.id, userId, Date.now()],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at)
     VALUES ($1, $2, 'agent secret', 'text', $3)`,
    [group.id, agentId, Date.now() + 1],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at, reactions)
     VALUES ($1, $2, 'hello', 'text', $3, $4::jsonb)`,
    [group.id, otherId, Date.now() + 2, JSON.stringify({ "👍": [userId, otherId], "🔥": [userId] })],
  );

  const now = Date.now();
  await query(
    `INSERT INTO vm_chat_backups (user_id, local_chat_id, chat_name, encrypted_data)
     VALUES ($1, 'local-1', 'Backup', 'cipher-user')`,
    [userId],
  );
  await query(
    `INSERT INTO vm_scheduled_messages
       (sender_id, chat_id, text, scheduled_for, status, created_at, updated_at)
     VALUES ($1, $2, 'scheduled secret', $3, 'pending', $3, $3)`,
    [userId, direct.id, now + 60_000],
  );
  await query(
    `INSERT INTO vm_agent_credentials (agent_user_id, kind, hash, secret_sealed, created_at)
     VALUES ($1, 'api_key', 'cred-hash', 'sealed-secret', $2)`,
    [agentId, now],
  );
  await query(
    `INSERT INTO vm_agent_audit (agent_user_id, action, detail, at)
     VALUES ($1, 'send', '{"text":"audit secret"}'::jsonb, $2)`,
    [agentId, now],
  );
  await query(
    `INSERT INTO vm_calendar_proposals
       (agent_user_id, owner_user_id, chat_id, title, note, starts_at, ends_at, created_at)
     VALUES ($1, $2, $3, 'calendar secret', 'bring the notes', $4, $5, $4)`,
    [agentId, userId, group.id, now + 3_600_000, now + 7_200_000],
  );

  const unauthenticatedFind = await api("GET", `/users/find?username=${encodeURIComponent(username)}`, null);
  assert.equal(unauthenticatedFind.status, 401);

  const token = signToken(userId);
  const response = await deleteAccount(userId, token, { confirmation: "DELETE", recoveryCode: code });
  assert.equal(response.status, 204);

  const lookup = await api("GET", `/users/${userId}`, signToken(otherId));
  assert.equal(lookup.status, 404);
  assert.equal((await api("GET", `/users/${userId}`, token)).status, 401);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE id = $1`, [agentId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE id = $1`, [otherId]), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE push_token = $1`, [pushToken]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE lower(email) = lower($1)`, [email]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE phone = $1`, [phone]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE username = $1`, [username]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chat_backups WHERE user_id = $1`, [userId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_scheduled_messages WHERE text = 'scheduled secret'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chat_members WHERE user_id = $1`, [userId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_agent_credentials WHERE secret_sealed = 'sealed-secret'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_agent_audit WHERE detail::text LIKE '%audit secret%'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_calendar_proposals WHERE title = 'calendar secret'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text IN ('photo secret', 'group secret', 'agent secret')`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE media::text LIKE '%base64%'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'friend reply'`), 1);

  const reactionRow = await queryOne<{ reactions: Record<string, string[]> }>(
    `SELECT reactions FROM vm_messages WHERE text = 'hello'`,
  );
  assert.deepEqual(reactionRow?.reactions["👍"], [otherId]);
  assert.equal(reactionRow?.reactions["🔥"], undefined);
  assert.equal(JSON.stringify(reactionRow?.reactions).includes(userId), false);

  const createdBy = await queryOne<{ created_by: string | null }>(
    `SELECT created_by FROM vm_chats WHERE id = $1`,
    [group.id],
  );
  assert.equal(createdBy?.created_by, null);

  const found = await api("GET", `/users/find?username=${encodeURIComponent(username)}`, signToken(otherId));
  assert.equal(found.status, 200);
  assert.deepEqual(((await found.json()) as { users: unknown[] }).users, []);
  assert.equal((await api("POST", "/users/recover", null, { recoveryCode: code })).status, 401);
  assert.equal(verifyToken(token), userId);
  assert.equal((await api("PATCH", `/users/${userId}`, token, { displayName: "ghost" })).status, 401);
  assert.equal((await deleteAccount(userId, token, { confirmation: "DELETE", recoveryCode: code })).status, 401);
});

test("only the owner can delete, and a bad confirmation leaves the account", async () => {
  const code = `code-${crypto.randomUUID()}`;
  const userId = await createUser("guarded", { recoveryCode: code });
  const otherId = await createUser("intruder");
  assert.equal((await deleteAccount(userId, null, { confirmation: "DELETE", recoveryCode: code })).status, 401);
  assert.equal((await deleteAccount(userId, signToken(otherId), { confirmation: "DELETE", recoveryCode: code })).status, 401);
  assert.equal((await deleteAccount(userId, signToken(userId), { recoveryCode: code })).status, 400);
  assert.equal((await deleteAccount(userId, signToken(userId), { confirmation: "DELETE", recoveryCode: "nope" })).status, 401);
  assert.equal((await api("GET", `/users/${userId}`, signToken(otherId))).status, 200);
});

test("linked children 409 until the explicit flag, then the whole family is deleted", async () => {
  const code = `code-${crypto.randomUUID()}`;
  const parentId = await createUser("parent", { recoveryCode: code, accountType: "parent" });
  const childId = await createUser("kid", { accountType: "child" });
  const grandchildId = await createUser("grand", { accountType: "child" });
  await query(
    `INSERT INTO vm_parent_child (parent_id, child_id) VALUES ($1, $2), ($2, $3)`,
    [parentId, childId, grandchildId],
  );
  const childChat = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
    [childId],
  );
  assert.ok(childChat);
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at)
     VALUES ($1, $2, 'child secret', 'text', $3)`,
    [childChat.id, childId, Date.now()],
  );

  const missing = await deleteAccount(parentId, signToken(parentId), { confirmation: "DELETE", recoveryCode: code });
  assert.equal(missing.status, 409);
  const body = await missing.json() as { children?: Array<{ id: string }> };
  assert.ok(body.children?.some((child) => child.id === childId));
  assert.equal((await api("GET", `/users/${childId}`, signToken(parentId))).status, 200);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'child secret'`), 1);

  const asString = await deleteAccount(parentId, signToken(parentId), {
    confirmation: "DELETE",
    recoveryCode: code,
    deleteChildAccounts: "true" as unknown as true,
  });
  assert.equal(asString.status, 409);

  const removed = await deleteAccount(parentId, signToken(parentId), {
    confirmation: "DELETE",
    recoveryCode: code,
    deleteChildAccounts: true,
  });
  assert.equal(removed.status, 204);
  const witness = await createUser("witness");
  assert.equal((await api("GET", `/users/${parentId}`, signToken(witness))).status, 404);
  assert.equal((await api("GET", `/users/${childId}`, signToken(witness))).status, 404);
  assert.equal((await api("GET", `/users/${grandchildId}`, signToken(witness))).status, 404);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'child secret'`), 0);
});

test("content_reports and csam_evidence survive with user ids nulled and snapshots kept", async () => {
  await query(`
    CREATE TABLE IF NOT EXISTS content_reports (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      reporter_id UUID NOT NULL REFERENCES vm_users(id) ON DELETE CASCADE,
      reported_user_id UUID NOT NULL REFERENCES vm_users(id) ON DELETE CASCADE,
      message_id UUID REFERENCES vm_messages(id) ON DELETE SET NULL,
      chat_id UUID REFERENCES vm_chats(id) ON DELETE SET NULL,
      reason TEXT NOT NULL,
      details TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at BIGINT NOT NULL DEFAULT (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT
    )
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS csam_evidence (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      message_id UUID,
      chat_id UUID,
      sender_id UUID,
      body TEXT,
      media_ref TEXT,
      message_created_at BIGINT,
      reported_at BIGINT NOT NULL,
      created_at BIGINT NOT NULL,
      sender_user_id UUID REFERENCES vm_users(id) ON DELETE SET NULL,
      message_ref UUID REFERENCES vm_messages(id) ON DELETE SET NULL,
      chat_ref UUID REFERENCES vm_chats(id) ON DELETE SET NULL
    )
  `);

  const code = `code-${crypto.randomUUID()}`;
  const reporterId = await createUser("reporter", { recoveryCode: code });
  const reportedId = await createUser("reported");
  const bystanderId = await createUser("bystander");
  const chat = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, created_by) VALUES ('group', $1) RETURNING id`,
    [bystanderId],
  );
  assert.ok(chat);
  const message = await queryOne<{ id: string }>(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at)
     VALUES ($1, $2, 'reported body', 'text', $3) RETURNING id`,
    [chat.id, reporterId, Date.now()],
  );
  assert.ok(message);
  const report = await queryOne<{ id: string }>(
    `INSERT INTO content_reports (reporter_id, reported_user_id, message_id, chat_id, reason, details)
     VALUES ($1, $2, $3, $4, 'csam', 'keep this report') RETURNING id`,
    [reporterId, reportedId, message.id, chat.id],
  );
  const evidence = await queryOne<{ id: string }>(
    `INSERT INTO csam_evidence (
       message_id, chat_id, sender_id, body, media_ref, message_created_at,
       reported_at, created_at, sender_user_id, message_ref, chat_ref
     ) VALUES ($1, $2, $3, 'snapshot body', 'data:image/png;base64,EVIDENCE', $4, $4, $4, $3, $1, $2)
     RETURNING id`,
    [message.id, chat.id, reporterId, Date.now()],
  );
  assert.ok(report && evidence);

  const response = await deleteAccount(reporterId, signToken(reporterId), {
    confirmation: "DELETE",
    recoveryCode: code,
  });
  assert.equal(response.status, 204);

  const keptReport = await queryOne<{
    reporter_id: string | null;
    reported_user_id: string | null;
    details: string;
  }>(
    `SELECT reporter_id, reported_user_id, details FROM content_reports WHERE id = $1`,
    [report.id],
  );
  assert.ok(keptReport);
  assert.equal(keptReport.reporter_id, null);
  assert.equal(keptReport.reported_user_id, reportedId);
  assert.equal(keptReport.details, "keep this report");

  const keptEvidence = await queryOne<{
    sender_user_id: string | null;
    sender_id: string;
    body: string;
    media_ref: string;
    message_id: string;
  }>(
    `SELECT sender_user_id, sender_id, body, media_ref, message_id
       FROM csam_evidence WHERE id = $1`,
    [evidence.id],
  );
  assert.ok(keptEvidence);
  assert.equal(keptEvidence.sender_user_id, null);
  assert.equal(keptEvidence.sender_id, reporterId);
  assert.equal(keptEvidence.body, "snapshot body");
  assert.equal(keptEvidence.media_ref, "data:image/png;base64,EVIDENCE");
  assert.equal(keptEvidence.message_id, message.id);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM content_reports WHERE id = $1`, [report.id]), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM csam_evidence WHERE id = $1`, [evidence.id]), 1);
});
