import assert from "node:assert/strict";
import test from "node:test";
import {
  blockedUsersFromBody,
  contentReportFromBody,
  createBlock,
  createReport,
  directChatHiddenByBlock,
  fetchBlocks,
  messageHiddenForBlocker,
  removeBlock,
  reportRequestBody,
} from "./safety.ts";

test("direct chats with a blocked participant are hidden only for the blocker", () => {
  const blocked = new Set(["user-b"]);
  assert.equal(directChatHiddenByBlock("direct", ["me", "user-b"], "me", blocked), true);
  assert.equal(directChatHiddenByBlock("direct", ["me", "user-c"], "me", blocked), false);
  assert.equal(directChatHiddenByBlock("group", ["me", "user-b", "user-c"], "me", blocked), false);
  assert.equal(messageHiddenForBlocker("user-b", blocked), true);
  assert.equal(messageHiddenForBlocker("user-c", blocked), false);
});

test("report bodies keep server uuids and drop local ids", () => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const messageId = "22222222-2222-4222-8222-222222222222";
  const body = reportRequestBody({
    reportedUserId: userId,
    messageId,
    chatId: "local-chat",
    reason: "harassment",
    details: "  repeated insults  ",
  });
  assert.deepEqual(body, {
    reportedUserId: userId,
    messageId,
    reason: "harassment",
    details: "repeated insults",
  });
});

test("csam is a report reason the client can submit", () => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const body = reportRequestBody({
    reportedUserId: userId,
    reason: "csam",
    details: "  ",
  });
  assert.equal(body.reason, "csam");
  assert.equal("details" in body, false);
});

test("report, block, unblock, and block list match the live API shapes", async () => {
  const reportBody = {
    report: { id: "33333333-3333-4333-8333-333333333333", status: "open", createdAt: 10 },
  };
  assert.deepEqual(contentReportFromBody(reportBody), reportBody.report);
  assert.equal(contentReportFromBody({ ok: true }), null);

  const blocksBody = {
    blocks: [{
      userId: "11111111-1111-4111-8111-111111111111",
      displayName: "Sam",
      username: "sam",
      avatar: null,
      createdAt: "20",
    }],
  };
  assert.deepEqual(blockedUsersFromBody(blocksBody), [{
    userId: "11111111-1111-4111-8111-111111111111",
    displayName: "Sam",
    username: "sam",
    avatar: null,
    createdAt: 20,
  }]);
  assert.equal(blockedUsersFromBody({ users: [] }), null);

  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const path = String(url);
    if (path.endsWith("/reports")) {
      return new Response(JSON.stringify(reportBody), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (init?.method === "POST") {
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return new Response(JSON.stringify(blocksBody), { status: 200, headers: { "content-type": "application/json" } });
  };
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const reported = await createReport("https://api.example/api", { "X-Auth-Token": "t" }, {
      reportedUserId: "11111111-1111-4111-8111-111111111111",
      reason: "spam",
    });
    assert.equal(reported.ok, true);
    if (reported.ok) assert.equal(reported.report.status, "open");
    const blocked = await createBlock("https://api.example/api", {}, "11111111-1111-4111-8111-111111111111");
    assert.deepEqual(blocked, { ok: true });
    const unblocked = await removeBlock("https://api.example/api", {}, "11111111-1111-4111-8111-111111111111");
    assert.deepEqual(unblocked, { ok: true });
    const listed = await fetchBlocks("https://api.example/api", {});
    assert.equal(listed?.[0]?.createdAt, 20);
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(calls, [
    "POST https://api.example/api/reports",
    "POST https://api.example/api/blocks",
    "DELETE https://api.example/api/blocks/11111111-1111-4111-8111-111111111111",
    "GET https://api.example/api/blocks",
  ]);
});
