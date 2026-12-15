import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import express from "express";
import { setAuthUserExistsForTests, signToken } from "../lib/auth.ts";
import pool from "../lib/db.ts";
import usersRouter, { resetUserLookupRateLimitsForTests, setUserLookupDbForTests } from "./users.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const me = {
  id: ME,
  displayName: "Caller",
  username: "caller",
  phone: "+14155550100",
  avatar: "me.png",
  statusMessage: "here",
  preferredLanguage: "en",
  isOnline: true,
  lastSeen: 10,
  accountType: "parent",
};

const other = {
  id: OTHER,
  displayName: "Someone",
  username: "someone",
  phone: "+14155550199",
  avatar: "them.png",
  statusMessage: "away",
  preferredLanguage: "es",
  isOnline: true,
  lastSeen: 20,
  accountType: "child",
};

const PRIVATE = ["phone", "isOnline", "lastSeen", "accountType", "preferredLanguage"] as const;

type Call = { sql: string; params: unknown[] };

let calls: Call[] = [];
let server: http.Server;
let base = "";

function dbReturning(rows: unknown[]) {
  calls = [];
  setUserLookupDbForTests({
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      calls.push({ sql, params: params ?? [] });
      return rows as T[];
    },
    async queryOne<T>(sql: string, params?: unknown[]): Promise<T | null> {
      calls.push({ sql, params: params ?? [] });
      const id = params?.[0];
      const row = rows.find((item) => (item as { id?: string }).id === id) ?? null;
      return row as T | null;
    },
  });
}

async function hit(
  path: string,
  init: { token?: string; ip?: string } = {},
): Promise<{ status: number; json: Record<string, unknown>; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (init.token) headers["x-auth-token"] = init.token;
  if (init.ip) headers["x-forwarded-for"] = init.ip;
  const response = await fetch(`${base}${path}`, { headers });
  const json = await response.json() as Record<string, unknown>;
  return { status: response.status, json, headers: response.headers };
}

test.before(async () => {
  const app = express();
  app.use("/api/users", usersRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}`;
});

test.beforeEach(() => {
  resetUserLookupRateLimitsForTests();
  // Fixture ids are not vm_users rows. The deletion suite covers the real
  // "row is gone → 401" check. This suite still requires a valid token.
  setAuthUserExistsForTests(async () => true);
  dbReturning([other, me]);
});

test.after(async () => {
  setAuthUserExistsForTests(null);
  setUserLookupDbForTests(null);
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await pool.end();
});

test("unauthenticated user lookups return 401 and no user data", async () => {
  const find = await hit("/api/users/find?q=abc", { ip: "203.0.113.1" });
  assert.equal(find.status, 401);
  assert.deepEqual(find.json, { error: "Invalid or missing auth token" });

  const byId = await hit(`/api/users/${OTHER}`, { ip: "203.0.113.2" });
  assert.equal(byId.status, 401);
  assert.deepEqual(byId.json, { error: "Invalid or missing auth token" });

  const bad = await hit(`/api/users/${OTHER}`, { token: "not-a-token", ip: "203.0.113.3" });
  assert.equal(bad.status, 401);
  assert.deepEqual(bad.json, { error: "Invalid or missing auth token" });
  assert.equal(calls.length, 0);
  assert.equal(JSON.stringify(bad.json).includes(other.phone), false);
});

test("authenticated callers see other users without phone or presence, and their own record in full", async () => {
  const token = signToken(ME);
  const found = await hit("/api/users/find?q=some", { token, ip: "203.0.113.10" });
  assert.equal(found.status, 200);
  const users = found.json["users"] as Array<Record<string, unknown>>;
  assert.equal(users.length, 2);
  const foundOther = users.find((user) => user["id"] === OTHER)!;
  const foundSelf = users.find((user) => user["id"] === ME)!;
  assert.deepEqual(Object.keys(foundOther).sort(), ["avatar", "displayName", "id", "statusMessage", "username"]);
  for (const key of PRIVATE) assert.equal(foundOther[key], undefined);
  assert.equal(JSON.stringify(foundOther).includes(other.phone), false);
  assert.equal(foundSelf["phone"], me.phone);
  assert.equal(foundSelf["isOnline"], true);
  assert.equal(foundSelf["lastSeen"], 10);
  assert.equal(foundSelf["accountType"], "parent");

  const otherProfile = await hit(`/api/users/${OTHER}`, { token, ip: "203.0.113.11" });
  assert.equal(otherProfile.status, 200);
  const otherUser = otherProfile.json["user"] as Record<string, unknown>;
  assert.deepEqual(Object.keys(otherUser).sort(), ["avatar", "displayName", "id", "statusMessage", "username"]);
  assert.equal(JSON.stringify(otherUser).includes(other.phone), false);

  const selfProfile = await hit(`/api/users/${ME}`, { token, ip: "203.0.113.12" });
  assert.equal(selfProfile.status, 200);
  const selfUser = selfProfile.json["user"] as Record<string, unknown>;
  assert.equal(selfUser["phone"], me.phone);
  assert.equal(selfUser["isOnline"], true);
  assert.equal(selfUser["lastSeen"], 10);
  assert.equal(selfUser["accountType"], "parent");
  assert.equal(selfUser["preferredLanguage"], "en");
});

test("phone find is an exact E.164 match and q/username escape ILIKE wildcards", async () => {
  const token = signToken(ME);

  const phone = await hit("/api/users/find?phone=%2B14155550100", { token, ip: "203.0.113.20" });
  assert.equal(phone.status, 200);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /phone = \$1/);
  assert.match(calls[0]!.sql, /LIMIT 20/);
  assert.doesNotMatch(calls[0]!.sql, /regexp_replace/);
  assert.deepEqual(calls[0]!.params, ["+14155550100"]);

  calls = [];
  const fuzzy = await hit("/api/users/find?phone=4155550100", { token, ip: "203.0.113.21" });
  assert.equal(fuzzy.status, 200);
  assert.deepEqual(fuzzy.json, { users: [] });
  assert.equal(calls.length, 0);

  const short = await hit("/api/users/find?q=ab", { token, ip: "203.0.113.22" });
  assert.equal(short.status, 200);
  assert.deepEqual(short.json, { users: [] });
  assert.equal(calls.length, 0);

  await hit("/api/users/find?q=" + encodeURIComponent("100%_"), { token, ip: "203.0.113.23" });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /ESCAPE '\\'/);
  assert.match(calls[0]!.sql, /LIMIT 20/);
  assert.equal(calls[0]!.params[0], "%100\\%\\_%");

  calls = [];
  await hit("/api/users/find?username=" + encodeURIComponent("a_b%"), { token, ip: "203.0.113.24" });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /username ILIKE \$1 ESCAPE '\\'/);
  assert.equal(calls[0]!.params[0], "a\\_b\\%%");
  assert.match(calls[0]!.sql, /account_type/);
});

test("lookup routes return 429 after 30 requests per minute", async () => {
  const token = signToken(ME);
  let last = { status: 0, json: {} as Record<string, unknown> };
  for (let i = 0; i < 31; i++) {
    last = await hit("/api/users/find?q=abc", { token, ip: "198.51.100.10" });
    if (i < 30) assert.equal(last.status, 200);
  }
  assert.equal(last.status, 429);
  assert.deepEqual(last.json, { error: "Too many requests" });
  assert.equal(JSON.stringify(last.json).includes(other.phone), false);

  resetUserLookupRateLimitsForTests();
  const otherToken = signToken(OTHER);
  let byUser = { status: 0, json: {} as Record<string, unknown> };
  for (let i = 0; i < 31; i++) {
    byUser = await hit(`/api/users/${ME}`, { token: otherToken, ip: `192.0.2.${i + 1}` });
    if (i < 30) assert.equal(byUser.status, 200);
  }
  assert.equal(byUser.status, 429);
  assert.deepEqual(byUser.json, { error: "Too many requests" });
});
