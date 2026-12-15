import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import test from "node:test";
import type { Socket } from "socket.io-client";
import { Pool } from "pg";

process.env["SESSION_SECRET"] ??= "child-accounts-test-secret";
delete process.env["CHILD_ACCOUNTS_ENABLED"];

const runId = `cf-${crypto.randomUUID().slice(0, 8)}`;
const schemaName = `child_freeze_${crypto.randomUUID().replaceAll("-", "")}`;
const originalDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(originalDatabaseUrl, "DATABASE_URL is required for child-account freeze tests");

const adminPool = new Pool({ connectionString: originalDatabaseUrl });
let baseUrl = "";
let server: http.Server;
let dbPool: typeof import("../lib/db.ts").default;
let query: typeof import("../lib/db.ts").query;
let queryOne: typeof import("../lib/db.ts").queryOne;
let signToken: typeof import("../lib/auth.ts").signToken;
let hashRecoveryCode: typeof import("../lib/recovery-code.ts").hashRecoveryCode;
let deleteUserAccount: typeof import("../lib/delete-account.ts").deleteUserAccount;
let deliverSubProfileMessage: typeof import("../lib/agent-delivery.ts").deliverSubProfileMessage;
let createCalendarProposal: typeof import("../lib/agent-delivery.ts").createCalendarProposal;
let respondToCalendarProposal: typeof import("../lib/agent-delivery.ts").respondToCalendarProposal;
let dispatchDueMessages: typeof import("./scheduled-messages.ts").dispatchDueMessages;
let io: typeof import("socket.io-client").io;
const sockets: Socket[] = [];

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

async function createUser(label: string, accountType = "standard", recoveryCode?: string) {
  const unique = `${runId}-${label}-${crypto.randomUUID().slice(0, 6)}`;
  const row = await queryOne<{ id: string }>(
    `INSERT INTO vm_users (display_name, username, account_type, token_claimed, recovery_code_hash)
     VALUES ($1, $1, $2, true, $3)
     RETURNING id`,
    [unique, accountType, recoveryCode ? hashRecoveryCode(recoveryCode) : null],
  );
  assert.ok(row);
  return { id: row.id, username: unique };
}

async function count(sql: string, params: unknown[] = []) {
  const row = await queryOne<{ n: number }>(sql, params);
  return Number(row?.n ?? 0);
}

test.before(async () => {
  await adminPool.query(`CREATE SCHEMA "${schemaName}"`);
  const isolatedUrl = new URL(originalDatabaseUrl);
  isolatedUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  process.env["DATABASE_URL"] = isolatedUrl.toString();
  delete process.env["CHILD_ACCOUNTS_ENABLED"];

  const [appModule, dbModule, authModule, migrateModule, recoveryModule, deleteModule, deliveryModule, scheduledModule, socketIo, socketModule] = await Promise.all([
    import("../app.ts"),
    import("../lib/db.ts"),
    import("../lib/auth.ts"),
    import("../lib/migrate.ts"),
    import("../lib/recovery-code.ts"),
    import("../lib/delete-account.ts"),
    import("../lib/agent-delivery.ts"),
    import("./scheduled-messages.ts"),
    import("socket.io-client"),
    import("../lib/socket.ts"),
  ]);
  dbPool = dbModule.default;
  query = dbModule.query;
  queryOne = dbModule.queryOne;
  signToken = authModule.signToken;
  hashRecoveryCode = recoveryModule.hashRecoveryCode;
  deleteUserAccount = deleteModule.deleteUserAccount;
  deliverSubProfileMessage = deliveryModule.deliverSubProfileMessage;
  createCalendarProposal = deliveryModule.createCalendarProposal;
  respondToCalendarProposal = deliveryModule.respondToCalendarProposal;
  dispatchDueMessages = scheduledModule.dispatchDueMessages;
  io = socketIo.io;
  await migrateModule.migrate();
  server = http.createServer(appModule.default);
  socketModule.attachSocket(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  for (const socket of sockets) socket.disconnect();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await dbPool.end();
  await adminPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
  await adminPool.end();
});

test("signup requires 13+ and refuses a child account type", async () => {
  const missing = await api("POST", "/users/register", null, { displayName: `${runId}-no-age` });
  assert.equal(missing.status, 400);
  const missingBody = await missing.json() as { code?: string };
  assert.equal(missingBody.code, "AGE_CONFIRMATION_REQUIRED");
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE display_name = $1`, [`${runId}-no-age`]), 0);

  const childSignup = await api("POST", "/users/register", null, {
    displayName: `${runId}-child-signup`,
    accountType: "child",
    ageConfirmed13Plus: true,
  });
  assert.equal(childSignup.status, 403);
  assert.equal((await childSignup.json() as { code?: string }).code, "CHILD_ACCOUNTS_DISABLED");
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE display_name = $1`, [`${runId}-child-signup`]), 0);

  const before = Date.now();
  const created = await api("POST", "/users/register", null, {
    displayName: `${runId}-adult`,
    username: `${runId}-adult`,
    ageConfirmed13Plus: true,
  });
  assert.equal(created.status, 200);
  const body = await created.json() as { user: { id: string }; authToken?: string };
  assert.ok(body.authToken);
  const stored = await queryOne<{ at: string | number | null }>(
    `SELECT age_confirmed_13_plus_at AS at FROM vm_users WHERE id = $1`,
    [body.user.id],
  );
  assert.ok(stored?.at != null && Number(stored.at) >= before);

  const parent = await createUser("parent", "parent");
  const usersBefore = await count(`SELECT COUNT(*)::int AS n FROM vm_users`);
  const addChild = await api("POST", "/parental/children", signToken(parent.id), {
    parentId: parent.id,
    displayName: `${runId}-new-child`,
    username: `${runId}-new-child`,
  });
  assert.equal(addChild.status, 403);
  assert.equal((await addChild.json() as { code?: string }).code, "CHILD_ACCOUNTS_DISABLED");
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users`), usersBefore);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_parent_child WHERE parent_id = $1`, [parent.id]), 0);
});

test("frozen children cannot sign in, connect, or send, and their rows stay", async () => {
  const childCode = `child-${crypto.randomUUID()}`;
  const parentCode = `parent-${crypto.randomUUID()}`;
  const child = await createUser("held-child", "child", childCode);
  const parent = await createUser("held-parent", "parent", parentCode);
  const adult = await createUser("adult");
  await query(`INSERT INTO vm_parent_child (parent_id, child_id) VALUES ($1, $2)`, [parent.id, child.id]);
  const chat = await queryOne<{ id: string }>(
    `INSERT INTO vm_chats (type, created_by) VALUES ('direct', $1) RETURNING id`,
    [adult.id],
  );
  assert.ok(chat);
  await query(
    `INSERT INTO vm_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3)`,
    [chat.id, adult.id, child.id],
  );
  await query(
    `INSERT INTO vm_messages (chat_id, sender_id, text, type, created_at)
     VALUES ($1, $2, 'held message', 'text', $3)`,
    [chat.id, child.id, Date.now()],
  );

  const recovered = await api("POST", "/users/recover", null, { recoveryCode: childCode });
  assert.equal(recovered.status, 403);
  const recoveredBody = await recovered.json() as { code?: string; authToken?: string };
  assert.equal(recoveredBody.code, "ACCOUNT_FROZEN");
  assert.equal(recoveredBody.authToken, undefined);

  const reissued = await api("POST", `/parental/children/${child.id}/token`, signToken(parent.id));
  assert.equal(reissued.status, 403);
  const reissuedBody = await reissued.json() as { code?: string; authToken?: string };
  assert.equal(reissuedBody.code, "ACCOUNT_FROZEN");
  assert.equal(reissuedBody.authToken, undefined);

  const childToken = signToken(child.id);
  const profile = await api("GET", `/users/${child.id}`, childToken);
  assert.equal(profile.status, 403);
  assert.equal((await profile.json() as { code?: string }).code, "ACCOUNT_FROZEN");

  const socketResult = await new Promise<{ joined: boolean; code?: string }>((resolve) => {
    const socket = io(baseUrl, {
      path: "/api/socket.io",
      transports: ["websocket"],
      auth: { token: childToken },
      reconnection: false,
    });
    sockets.push(socket);
    const timer = setTimeout(() => resolve({ joined: false }), 4000);
    socket.on("user:joined", () => {
      clearTimeout(timer);
      resolve({ joined: true });
    });
    socket.on("error", (payload: { code?: string }) => {
      clearTimeout(timer);
      resolve({ joined: false, code: payload?.code });
    });
    socket.on("connect", () => {
      socket.emit("user:join", child.id);
    });
  });
  assert.equal(socketResult.joined, false);
  assert.equal(socketResult.code, "ACCOUNT_FROZEN");

  const fromChild = await api("POST", `/chats/${chat.id}/messages`, childToken, {
    text: "should-not-send",
    clientId: `child-${crypto.randomUUID()}`,
  });
  assert.equal(fromChild.status, 403);
  assert.equal((await fromChild.json() as { code?: string }).code, "ACCOUNT_FROZEN");

  const toChild = await api("POST", `/chats/${chat.id}/messages`, signToken(adult.id), {
    text: "should-not-send",
    clientId: `adult-${crypto.randomUUID()}`,
  });
  assert.equal(toChild.status, 403);
  assert.equal((await toChild.json() as { code?: string }).code, "ACCOUNT_FROZEN");

  const scheduled = await api("POST", "/scheduled-messages", signToken(adult.id), {
    chatId: chat.id,
    text: "should-not-send",
    scheduledFor: Date.now() + 60_000,
  });
  assert.equal(scheduled.status, 403);
  assert.equal((await scheduled.json() as { code?: string }).code, "ACCOUNT_FROZEN");

  const delivered = await deliverSubProfileMessage({
    profileId: child.id,
    actorUserId: adult.id,
    chatId: chat.id,
    clientId: `agent-${crypto.randomUUID()}`,
    text: "should-not-send",
    mode: "owner_send_as",
  });
  assert.equal(delivered.ok, false);
  if (!delivered.ok) assert.equal(delivered.code, "ACCOUNT_FROZEN");

  const proposed = await createCalendarProposal({
    agentUserId: adult.id,
    chatId: chat.id,
    title: "slot",
    startsAt: Date.now() + 3_600_000,
    endsAt: Date.now() + 7_200_000,
    note: null,
    clientId: `cal-${crypto.randomUUID()}`,
  });
  assert.equal(proposed.ok, false);
  if (!proposed.ok) assert.equal(proposed.code, "ACCOUNT_FROZEN");

  const proposal = await queryOne<{ id: string }>(
    `INSERT INTO vm_calendar_proposals (
       agent_user_id, owner_user_id, chat_id, title, starts_at, ends_at, created_at
     ) VALUES ($1, $1, $2, 'kept slot', $3, $4, $3)
     RETURNING id`,
    [adult.id, chat.id, Date.now() + 3_600_000, Date.now() + 7_200_000],
  );
  assert.ok(proposal);
  const decision = await respondToCalendarProposal({
    callerId: adult.id,
    proposalId: proposal.id,
    decision: "yes",
  });
  assert.equal(decision.ok, false);
  if (!decision.ok) assert.equal(decision.code, "ACCOUNT_FROZEN");
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_calendar_proposals WHERE id = $1`, [proposal.id]), 1);

  await query(
    `INSERT INTO vm_scheduled_messages (
       sender_id, chat_id, text, scheduled_for, status, created_at, updated_at
     ) VALUES ($1, $2, 'should-not-dispatch', $3, 'pending', $3, $3)`,
    [adult.id, chat.id, Date.now() - 1000],
  );
  await dispatchDueMessages({ senderId: adult.id });

  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'should-not-send'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'should-not-dispatch'`), 0);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'held message'`), 1);

  const selfDelete = await api("DELETE", `/users/${child.id}`, childToken, {
    confirmation: "DELETE",
    recoveryCode: childCode,
    deleteChildAccounts: true,
  });
  assert.equal(selfDelete.status, 403);
  assert.equal((await selfDelete.json() as { code?: string }).code, "ACCOUNT_FROZEN");
  const direct = await deleteUserAccount({
    userId: child.id,
    confirmation: "DELETE",
    recoveryCode: childCode,
    deleteChildAccounts: true,
  });
  assert.equal(direct.ok, false);
  if (!direct.ok) assert.equal(direct.code, "ACCOUNT_FROZEN");

  const parentDelete = await api("DELETE", `/users/${parent.id}`, signToken(parent.id), {
    confirmation: "DELETE",
    recoveryCode: parentCode,
    deleteChildAccounts: true,
  });
  assert.equal(parentDelete.status, 409);
  const parentBody = await parentDelete.json() as { code?: string };
  assert.equal(parentBody.code, "CHILD_DELETION_DISABLED");

  const childRow = await queryOne<{ display_name: string; username: string; account_type: string }>(
    `SELECT display_name, username, account_type FROM vm_users WHERE id = $1`,
    [child.id],
  );
  assert.equal(childRow?.display_name, child.username);
  assert.equal(childRow?.username, child.username);
  assert.equal(childRow?.account_type, "child");
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_users WHERE id = $1`, [parent.id]), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_messages WHERE text = 'held message'`), 1);
  assert.equal(await count(`SELECT COUNT(*)::int AS n FROM vm_parent_child WHERE child_id = $1`, [child.id]), 1);
});
