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
let app: typeof import("../app.ts").default;
let dbPool: typeof import("../lib/db.ts").default;
let query: typeof import("../lib/db.ts").query;
let queryOne: typeof import("../lib/db.ts").queryOne;
let signToken: typeof import("../lib/auth.ts").signToken;
let verifyToken: typeof import("../lib/auth.ts").verifyToken;
let hashRecoveryCode: typeof import("../lib/recovery-code.ts").hashRecoveryCode;
let ensureModerationRecordsSurviveUserDelete: typeof import("../lib/delete-account.ts").ensureModerationRecordsSurviveUserDelete;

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
  const hasEmail = await columnExists("vm_users", "email");
  const hasOwner = await columnExists("vm_users", "owner_user_id");
  const columns = ["display_name", "username", "phone", "push_token", "recovery_code_hash", "account_type", "token_claimed"];
  const values: unknown[] = [
    unique,
    opts.username === undefined ? unique : opts.username,
    opts.phone ?? null,
    opts.pushToken ?? null,
    hash,
    opts.accountType ?? "standard",
    true,
  ];
  if (hasEmail) {
    columns.push("email");
    values.push(opts.email ?? null);
  }
  if (hasOwner) {
    columns.push("owner_user_id");
    values.push(opts.ownerUserId ?? null);
  }
  const placeholders = values.map((_, index) => `$${index + 1}`).join(", ");
  const row = await queryOne<{ id: string }>(
    `INSERT INTO vm_users (${columns.join(", ")})
     VALUES (${placeholders})
     RETURNING id`,
    values,
  );
  assert.ok(row);
  return row.id;
}

async function columnExists(table: string, column: string) {
  const row = await queryOne<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = $1
          AND column_name = $2
     ) AS ok`,
    [table, column],
  );
  return row?.ok === true;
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

async function deleteAccount(userId: string, token: string, body: Record<string, unknown>) {
  return api("DELETE", `/users/${userId}`, token, body);
}

test.before(async () => {
  await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
  const isolatedUrl = new URL(originalDatabaseUrl);
  isolatedUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  process.env["DATABASE_URL"] = isolatedUrl.toString();

  const [appModule, dbModule, authModule, migrateModule, recoveryModule, deleteModule] = await Promise.all([
    import("../app.ts"),
    import("../lib/db.ts"),
    import("../lib/auth.ts"),
    import("../lib/migrate.ts"),
    import("../lib/recovery-code.ts"),
    import("../lib/delete-account.ts"),
  ]);
  app = appModule.default;
  dbPool = dbModule.default;
  query = dbModule.query;
  queryOne = dbModule.queryOne;
  signToken = authModule.signToken;
  verifyToken = authModule.verifyToken;
  hashRecoveryCode = recoveryModule.hashRecoveryCode;
  ensureModerationRecordsSurviveUserDelete = deleteModule.ensureModerationRecordsSurviveUserDelete;

  await migrateModule.migrate();
  server = http.createServer(app);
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

test("stock schema delete scrubs message text and drops the account", async () => {
  const code = `code-${crypto.randomUUID()}`;
  const userId = await createUser("plain", { recoveryCode: code, phone: `+1555${crypto.randomUUID().slice(0, 8)}` });
  const otherId = await createUser("plain-other");
  const chat = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, name, created_by) VALUES ('group', 'room', $1) RETURNING id`,
    [userId],
  );
  assert.ok(chat);
  await query(
    `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3)`,
    [chat.id, userId, otherId],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at)
     VALUES ($1, $2, 'my secret text', 'text', $3), ($1, $4, 'their text', 'text', $5)`,
    [chat.id, userId, Date.now(), otherId, Date.now() + 1],
  );

  const response = await deleteAccount(userId, signToken(userId), {
    confirmation: "DELETE",
    recoveryCode: code,
  });
  assert.equal(response.status, 204);
  assert.equal((await api("GET", `/users/${userId}`, null)).status, 404);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'my secret text'`), 0);
  const kept = await queryOne<{ text: string; sender_id: string }>(
    `SELECT text, sender_id FROM vm_messages WHERE chat_id = $1 AND sender_id = $2`,
    [chat.id, otherId],
  );
  assert.equal(kept?.text, "their text");
  assert.equal(kept?.sender_id, otherId);
  const tombstone = await queryOne<{ text: string; sender_id: string | null }>(
    `SELECT text, sender_id FROM vm_messages WHERE chat_id = $1 AND sender_id IS NULL`,
    [chat.id],
  );
  assert.equal(tombstone?.text, "");
  assert.equal(tombstone?.sender_id, null);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chats WHERE id = $1`, [chat.id]), 1);
  const createdBy = await queryOne<{ created_by: string | null }>(
    `SELECT created_by FROM vm_chats WHERE id = $1`,
    [chat.id],
  );
  assert.equal(createdBy?.created_by, null);
});

test("delete removes personal data, scrubs media and reactions, and drops agent profiles", async () => {
  await query(`ALTER TABLE vm_messages ADD COLUMN IF NOT EXISTS media JSONB`);
  await query(`ALTER TABLE vm_messages ADD COLUMN IF NOT EXISTS reactions JSONB`);
  await query(`ALTER TABLE vm_users ADD COLUMN IF NOT EXISTS email TEXT`);
  await query(`ALTER TABLE vm_users ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES vm_users(id) ON DELETE CASCADE`);

  const code = `code-${crypto.randomUUID()}`;
  const phone = `+1666${crypto.randomUUID().slice(0, 8)}`;
  const email = `${crypto.randomUUID()}@example.com`;
  const pushToken = `ExponentPushToken[${crypto.randomUUID()}]`;
  const username = `${runId}-owner-${crypto.randomUUID().slice(0, 6)}`;
  const userId = await createUser("owner", {
    username,
    phone,
    email,
    pushToken,
    recoveryCode: code,
  });
  const otherId = await createUser("friend");
  const agentId = await createUser("bot", { accountType: "agent", ownerUserId: userId, recoveryCode: null, username: null });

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

  const solo = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
    [userId],
  );
  assert.ok(solo);
  await query(`INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2)`, [solo.id, userId]);
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at, media)
     VALUES ($1, $2, 'solo secret', 'image', $3, '{"url":"data:image/png;base64,BBBB"}'::jsonb)`,
    [solo.id, userId, Date.now()],
  );

  const group = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, name, created_by) VALUES ('group', 'crew', $1) RETURNING id`,
    [otherId],
  );
  assert.ok(group);
  await query(
    `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3), ($1, $4)`,
    [group.id, userId, otherId, agentId],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at, media)
     VALUES ($1, $2, 'group secret', 'image', $3, '{"url":"data:image/png;base64,CCCC"}'::jsonb)`,
    [group.id, userId, Date.now()],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at, media)
     VALUES ($1, $2, 'agent secret', 'text', $3, '{"url":"data:image/png;base64,DDDD"}'::jsonb)`,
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
     VALUES ($1, 'local-1', 'Backup', 'cipher-user'), ($2, 'local-2', 'Theirs', 'cipher-other')`,
    [userId, otherId],
  );
  await query(
    `INSERT INTO vm_scheduled_messages
       (sender_id, chat_id, text, scheduled_for, status, created_at, updated_at)
     VALUES ($1, $2, 'scheduled secret', $3, 'pending', $3, $3)`,
    [userId, direct.id, now + 60_000],
  );
  const ownedGroup = await queryOne<{ id: string }>(
    `INSERT INTO vm_checkin_groups (name, creator_id) VALUES ('mine', $1) RETURNING id`,
    [userId],
  );
  const sharedGroup = await queryOne<{ id: string }>(
    `INSERT INTO vm_checkin_groups (name, creator_id) VALUES ('theirs', $1) RETURNING id`,
    [otherId],
  );
  assert.ok(ownedGroup && sharedGroup);
  await query(
    `INSERT INTO vm_checkin_group_members (group_id, user_id) VALUES ($1, $2), ($3, $2)`,
    [ownedGroup.id, userId, sharedGroup.id],
  );
  await query(
    `INSERT INTO vm_ai_export_rate_limits (user_id, window_started_at, request_count)
     VALUES ($1, $2, 1)`,
    [userId, now],
  );
  await query(
    `INSERT INTO vm_content_flags (child_id, sender_id, flagged_text)
     VALUES ($1, $2, 'flagged secret')`,
    [otherId, userId],
  );

  const token = signToken(userId);
  const response = await deleteAccount(userId, token, { confirmation: "DELETE", recoveryCode: code });
  assert.equal(response.status, 204);

  assert.equal((await api("GET", `/users/${userId}`, null)).status, 404);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE id = $1`, [agentId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE id = $1`, [otherId]), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE push_token = $1`, [pushToken]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE email = $1`, [email]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE phone = $1`, [phone]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE username = $1`, [username]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chat_backups WHERE user_id = $1`, [userId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chat_backups WHERE encrypted_data = 'cipher-other'`), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_scheduled_messages WHERE text = 'scheduled secret'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chat_members WHERE user_id = $1`, [userId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chat_members WHERE chat_id = $1 AND user_id = $2`, [group.id, otherId]), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_ai_export_rate_limits WHERE user_id = $1`, [userId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_checkin_groups WHERE id = $1`, [ownedGroup.id]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_checkin_groups WHERE id = $1`, [sharedGroup.id]), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_checkin_group_members WHERE user_id = $1`, [userId]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chats WHERE id = $1`, [solo.id]), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_chats WHERE id = $1`, [direct.id]), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'photo secret' OR text = 'solo secret' OR text = 'group secret' OR text = 'agent secret'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE media::text LIKE '%base64%'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE chat_id = $1 AND text = 'friend reply'`, [direct.id]), 1);

  const reactionRow = await queryOne<{ text: string; reactions: Record<string, string[]> }>(
    `SELECT text, reactions FROM vm_messages WHERE chat_id = $1 AND text = 'hello'`,
    [group.id],
  );
  assert.equal(reactionRow?.text, "hello");
  assert.deepEqual(reactionRow?.reactions["👍"], [otherId]);
  assert.equal(reactionRow?.reactions["🔥"], undefined);
  assert.equal(JSON.stringify(reactionRow?.reactions).includes(userId), false);

  const flag = await queryOne<{ flagged_text: string; sender_id: string | null }>(
    `SELECT flagged_text, sender_id FROM vm_content_flags WHERE child_id = $1`,
    [otherId],
  );
  assert.equal(flag?.flagged_text, "");
  assert.equal(flag?.sender_id, null);

  const foundByUsername = await api("GET", `/users/find?username=${encodeURIComponent(username)}`, null);
  assert.deepEqual(((await foundByUsername.json()) as { users: unknown[] }).users, []);
  const foundByPhone = await api("GET", `/users/find?phone=${encodeURIComponent(phone)}`, null);
  assert.deepEqual(((await foundByPhone.json()) as { users: unknown[] }).users, []);
  const recovered = await api("POST", "/users/recover", null, { recoveryCode: code });
  assert.equal(recovered.status, 401);

  assert.equal(verifyToken(token), userId);
  const patch = await api("PATCH", `/users/${userId}`, token, { displayName: "ghost" });
  assert.equal(patch.status, 401);
  const again = await deleteAccount(userId, token, { confirmation: "DELETE", recoveryCode: code });
  assert.equal(again.status, 401);
});

test("only the owner can delete, and a bad confirmation does not remove anything", async () => {
  const code = `code-${crypto.randomUUID()}`;
  const userId = await createUser("guarded", { recoveryCode: code });
  const otherId = await createUser("intruder", { recoveryCode: "other-code" });
  const keptChat = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
    [userId],
  );
  assert.ok(keptChat);
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at)
     VALUES ($1, $2, 'keep me', 'text', $3)`,
    [keptChat.id, userId, Date.now()],
  );

  assert.equal((await deleteAccount(userId, null as unknown as string, { confirmation: "DELETE", recoveryCode: code })).status, 401);
  assert.equal((await deleteAccount(userId, signToken(otherId), { confirmation: "DELETE", recoveryCode: code })).status, 401);
  assert.equal((await deleteAccount(userId, signToken(userId), { recoveryCode: code })).status, 400);
  assert.equal((await deleteAccount(userId, signToken(userId), { confirmation: "delete", recoveryCode: code })).status, 400);
  assert.equal((await deleteAccount(userId, signToken(userId), { confirmation: "DELETE", recoveryCode: "nope" })).status, 401);
  assert.equal((await api("GET", `/users/${userId}`, null)).status, 200);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'keep me'`), 1);

  const byUsername = await deleteAccount(userId, signToken(userId), {
    confirmation: (await queryOne<{ username: string }>(`SELECT username FROM vm_users WHERE id = $1`, [userId]))!.username,
    recoveryCode: code,
  });
  assert.equal(byUsername.status, 204);
  assert.equal((await api("GET", `/users/${userId}`, null)).status, 404);
});

test("linked child accounts 409 until deleteChildAccounts is true, then both are deleted", async () => {
  const code = `code-${crypto.randomUUID()}`;
  const parentId = await createUser("parent", { recoveryCode: code, accountType: "parent" });
  const childId = await createUser("kid", { accountType: "child", username: `${runId}-kid` });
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
  const missingBody = await missing.json() as { children?: Array<{ id: string; displayName: string }> };
  assert.ok(missingBody.children?.some((child) => child.id === childId));
  assert.equal((await api("GET", `/users/${parentId}`, null)).status, 200);
  assert.equal((await api("GET", `/users/${childId}`, null)).status, 200);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'child secret'`), 1);

  const asString = await deleteAccount(parentId, signToken(parentId), {
    confirmation: "DELETE",
    recoveryCode: code,
    deleteChildAccounts: "true" as unknown as true,
  });
  assert.equal(asString.status, 409);
  assert.equal((await api("GET", `/users/${childId}`, null)).status, 200);

  const removed = await deleteAccount(parentId, signToken(parentId), {
    confirmation: "DELETE",
    recoveryCode: code,
    deleteChildAccounts: true,
  });
  assert.equal(removed.status, 204);
  assert.equal((await api("GET", `/users/${parentId}`, null)).status, 404);
  assert.equal((await api("GET", `/users/${childId}`, null)).status, 404);
  assert.equal((await api("GET", `/users/${grandchildId}`, null)).status, 404);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'child secret'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_parent_child WHERE parent_id = $1 OR child_id = $1`, [parentId]), 0);
});

test("a child can delete their own account without deleting the parent", async () => {
  const parentId = await createUser("still-parent", { recoveryCode: `p-${crypto.randomUUID()}`, accountType: "parent" });
  const childId = await createUser("leaving-child", { accountType: "child" });
  await query(`INSERT INTO vm_parent_child (parent_id, child_id) VALUES ($1, $2)`, [parentId, childId]);

  const response = await deleteAccount(childId, signToken(childId), { confirmation: "DELETE" });
  assert.equal(response.status, 204);
  assert.equal((await api("GET", `/users/${childId}`, null)).status, 404);
  assert.equal((await api("GET", `/users/${parentId}`, null)).status, 200);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_parent_child WHERE child_id = $1`, [childId]), 0);
});

test("content_reports survive account deletion with nulled user foreign keys", async () => {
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
  const code = `code-${crypto.randomUUID()}`;
  const reporterId = await createUser("reporter", { recoveryCode: code });
  const reportedId = await createUser("reported", { recoveryCode: `r-${crypto.randomUUID()}` });
  const bystanderId = await createUser("bystander", { recoveryCode: `b-${crypto.randomUUID()}` });
  const filedByThem = await queryOne<{ id: string }>(
    `INSERT INTO content_reports (reporter_id, reported_user_id, reason, details)
     VALUES ($1, $2, 'harassment', 'keep this report') RETURNING id`,
    [reporterId, reportedId],
  );
  const filedAgainstThem = await queryOne<{ id: string }>(
    `INSERT INTO content_reports (reporter_id, reported_user_id, reason, details)
     VALUES ($1, $2, 'spam', 'also keep') RETURNING id`,
    [bystanderId, reporterId],
  );
  const unrelated = await queryOne<{ id: string }>(
    `INSERT INTO content_reports (reporter_id, reported_user_id, reason, details)
     VALUES ($1, $2, 'other', 'unrelated') RETURNING id`,
    [bystanderId, reportedId],
  );
  assert.ok(filedByThem && filedAgainstThem && unrelated);

  const response = await deleteAccount(reporterId, signToken(reporterId), {
    confirmation: "DELETE",
    recoveryCode: code,
  });
  assert.equal(response.status, 204);

  const asReporter = await queryOne<{ reporter_id: string | null; reported_user_id: string | null; details: string }>(
    `SELECT reporter_id, reported_user_id, details FROM content_reports WHERE id = $1`,
    [filedByThem.id],
  );
  assert.equal(asReporter?.reporter_id, null);
  assert.equal(asReporter?.reported_user_id, reportedId);
  assert.equal(asReporter?.details, "keep this report");

  const asReported = await queryOne<{ reporter_id: string | null; reported_user_id: string | null; details: string }>(
    `SELECT reporter_id, reported_user_id, details FROM content_reports WHERE id = $1`,
    [filedAgainstThem.id],
  );
  assert.equal(asReported?.reporter_id, bystanderId);
  assert.equal(asReported?.reported_user_id, null);
  assert.equal(asReported?.details, "also keep");

  const untouched = await queryOne<{ reporter_id: string; reported_user_id: string }>(
    `SELECT reporter_id, reported_user_id FROM content_reports WHERE id = $1`,
    [unrelated.id],
  );
  assert.equal(untouched?.reporter_id, bystanderId);
  assert.equal(untouched?.reported_user_id, reportedId);

  const actions = await query<{ confdeltype: string }>(
    `SELECT con.confdeltype
       FROM pg_constraint con
       JOIN pg_class rel ON rel.oid = con.conrelid
       JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
       JOIN pg_class frel ON frel.oid = con.confrelid
      WHERE con.contype = 'f'
        AND nsp.nspname = current_schema()
        AND rel.relname = 'content_reports'
        AND frel.relname = 'vm_users'`,
  );
  assert.ok(actions.length >= 2);
  assert.ok(actions.every((row) => row.confdeltype === "n"));
});

test("moderation ensure retargets a CSAM-style table so a user delete cannot cascade it", async () => {
  await query(`
    CREATE TABLE IF NOT EXISTS csam_reports (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      reporter_id UUID NOT NULL REFERENCES vm_users(id) ON DELETE CASCADE,
      reported_user_id UUID NOT NULL REFERENCES vm_users(id) ON DELETE CASCADE,
      details TEXT NOT NULL
    )
  `);
  const userId = await createUser("csam-user");
  const otherId = await createUser("csam-other");
  const report = await queryOne<{ id: string }>(
    `INSERT INTO csam_reports (reporter_id, reported_user_id, details)
     VALUES ($1, $2, 'legal hold') RETURNING id`,
    [userId, otherId],
  );
  assert.ok(report);

  await ensureModerationRecordsSurviveUserDelete();
  await query(`DELETE FROM vm_users WHERE id = $1`, [userId]);

  const kept = await queryOne<{ reporter_id: string | null; reported_user_id: string; details: string }>(
    `SELECT reporter_id, reported_user_id, details FROM csam_reports WHERE id = $1`,
    [report.id],
  );
  assert.equal(kept?.reporter_id, null);
  assert.equal(kept?.reported_user_id, otherId);
  assert.equal(kept?.details, "legal hold");
});
