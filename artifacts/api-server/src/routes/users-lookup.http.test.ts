import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import app from "../app.ts";
import { signToken } from "../lib/auth.ts";
import pool from "../lib/db.ts";
import { resetUserLookupLimitersForTests } from "../lib/user-lookup.ts";

const FIXTURE_CALLER = "fixture-lookup-caller";
let server: http.Server;
let base = "";

async function ask(
  path: string,
  init: { token?: string; forwardedFor?: string } = {},
): Promise<{ status: number; json: unknown; retryAfter: string | null }> {
  const headers: Record<string, string> = {};
  if (init.token) headers["x-auth-token"] = init.token;
  if (init.forwardedFor) headers["x-forwarded-for"] = init.forwardedFor;
  const response = await fetch(`${base}${path}`, { headers });
  const text = await response.text();
  let json: unknown = null;
  if (text) {
    try { json = JSON.parse(text) as unknown; } catch { json = text; }
  }
  return { status: response.status, json, retryAfter: response.headers.get("retry-after") };
}

test.before(async () => {
  process.env["USER_LOOKUP_ANON_IP_LIMIT"] = "2";
  process.env["USER_LOOKUP_PHONE_ANON_IP_LIMIT"] = "2";
  process.env["USER_LOOKUP_PHONE_USER_LIMIT"] = "2";
  process.env["USER_LOOKUP_PHONE_IP_LIMIT"] = "2";
  process.env["USER_LOOKUP_USER_LIMIT"] = "100";
  process.env["USER_LOOKUP_IP_LIMIT"] = "100";
  resetUserLookupLimitersForTests();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await pool.end();
});

test("unauthenticated directory lookups return 401", async () => {
  const ip = "203.0.113.21";
  const find = await ask("/api/users/find?q=ada", { forwardedFor: ip });
  assert.equal(find.status, 401);
  assert.deepEqual(find.json, { error: "Invalid or missing auth token" });

  const byId = await ask("/api/users/fixture-target-user", { forwardedFor: ip });
  assert.equal(byId.status, 401);
  assert.deepEqual(byId.json, { error: "Invalid or missing auth token" });

  const badToken = await ask("/api/users/find?q=ada", {
    token: "fixture-lookup-caller.not-a-signature",
    forwardedFor: "203.0.113.22",
  });
  assert.equal(badToken.status, 401);
});

test("a third anonymous lookup from the same IP is rate limited", async () => {
  const ip = "203.0.113.30";
  assert.equal((await ask("/api/users/find?q=a", { forwardedFor: ip })).status, 401);
  assert.equal((await ask("/api/users/fixture-target-user", { forwardedFor: ip })).status, 401);
  const limited = await ask("/api/users/find?q=b", { forwardedFor: ip });
  assert.equal(limited.status, 429);
  assert.equal(limited.json && typeof limited.json === "object" && "error" in limited.json
    ? (limited.json as { error: string }).error
    : "", "Too many requests");
  assert.ok(limited.retryAfter);
});

test("authenticated phone lookup is empty and does not echo the number", async () => {
  const token = signToken(FIXTURE_CALLER);
  const ip = "203.0.113.40";
  const exact = await ask(`/api/users/find?phone=${encodeURIComponent("+15555550100")}`, {
    token,
    forwardedFor: ip,
  });
  assert.equal(exact.status, 200);
  assert.deepEqual(exact.json, { users: [] });
  assert.equal(JSON.stringify(exact.json).includes("555"), false);

  const prefix = await ask("/api/users/find?phone=555", { token, forwardedFor: ip });
  assert.equal(prefix.status, 200);
  assert.deepEqual(prefix.json, { users: [] });

  const limited = await ask("/api/users/find?phone=%2B15555550199", { token, forwardedFor: ip });
  assert.equal(limited.status, 429);
});
