import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import app from "../app.ts";
import { signToken } from "../lib/auth.ts";
import pool from "../lib/db.ts";

const FIXTURE_CALLER = "fixture-ai-caller";
let server: http.Server;
let base = "";

async function post(path: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers["x-auth-token"] = token;
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json: unknown = null;
  if (text) {
    try { json = JSON.parse(text) as unknown; } catch { json = text; }
  }
  return { status: response.status, json };
}

test.before(async () => {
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

test("suggest-reply and translate require a session and a known chat", async () => {
  const token = signToken(FIXTURE_CALLER);
  const open = await post("/api/suggest-reply", { messages: [{ sender: "me", text: "fixture" }] });
  assert.equal(open.status, 401);

  const noChat = await post("/api/suggest-reply", {
    messages: [{ sender: "me", text: "fixture secret" }],
  }, token);
  assert.equal(noChat.status, 403);
  assert.equal(JSON.stringify(noChat.json).includes("fixture secret"), false);

  const translate = await post("/api/translate", {
    text: "fixture secret",
    targetLanguage: "es",
  }, token);
  assert.equal(translate.status, 403);
  assert.equal(JSON.stringify(translate.json).includes("fixture secret"), false);
});

test("skin generation and export summaries fail closed without a proven adult chat", async () => {
  const token = signToken(FIXTURE_CALLER);
  const skins = await post("/api/skins/generate", { prompt: "fixture ocean" }, token);
  assert.equal(skins.status, 403);
  const summary = await post("/api/chat-export-summary", {
    format: "summary",
    messages: [{ text: "fixture secret" }],
  }, token);
  assert.equal(summary.status, 403);
  assert.equal(JSON.stringify(summary.json).includes("fixture secret"), false);
});
