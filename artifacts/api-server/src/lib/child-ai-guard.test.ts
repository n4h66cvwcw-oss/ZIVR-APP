import assert from "node:assert/strict";
import test from "node:test";
import {
  accountBlocksExternalAi,
  decideExternalAi,
  isKnownChildAccount,
  keywordSafetyMatch,
} from "./child-ai-guard.ts";

test("unknown and child account types block external AI", () => {
  assert.equal(accountBlocksExternalAi(null), true);
  assert.equal(accountBlocksExternalAi(undefined), true);
  assert.equal(accountBlocksExternalAi(""), true);
  assert.equal(accountBlocksExternalAi("  "), true);
  assert.equal(accountBlocksExternalAi("child"), true);
  assert.equal(accountBlocksExternalAi("minor"), true);
  assert.equal(accountBlocksExternalAi("under-13"), true);
  assert.equal(accountBlocksExternalAi("mystery"), true);
  assert.equal(accountBlocksExternalAi("standard"), false);
  assert.equal(accountBlocksExternalAi("parent"), false);
  assert.equal(accountBlocksExternalAi("agent"), false);
  assert.equal(isKnownChildAccount("child"), true);
  assert.equal(isKnownChildAccount(null), false);
});

test("a child requester, sender, or member blocks, and a missing row fails closed", () => {
  assert.deepEqual(decideExternalAi([
    { role: "requester", accountType: "standard" },
    { role: "sender", accountType: "parent" },
    { role: "member", accountType: "agent" },
  ]), { allow: true });

  assert.deepEqual(decideExternalAi([
    { role: "requester", accountType: "child" },
    { role: "member", accountType: "standard" },
  ]), { allow: false, reason: "requesting-user" });

  assert.deepEqual(decideExternalAi([
    { role: "requester", accountType: "parent" },
    { role: "sender", accountType: "minor" },
  ]), { allow: false, reason: "sender" });

  assert.deepEqual(decideExternalAi([
    { role: "requester", accountType: "standard" },
    { role: "member", accountType: "under-13" },
  ]), { allow: false, reason: "chat-member" });

  assert.deepEqual(decideExternalAi([
    { role: "requester", accountType: null, missing: true },
  ]), { allow: false, reason: "unknown-account" });

  assert.deepEqual(decideExternalAi([]), { allow: false, reason: "unknown-account" });
});

test("keyword report does not echo the matched term", () => {
  const hit = keywordSafetyMatch("fixture please dont tell your parents");
  assert.deepEqual(hit, { severity: "high" });
  assert.equal(JSON.stringify(hit).includes("parents"), false);
  assert.equal(keywordSafetyMatch("fixture hello"), null);
  const ranked = keywordSafetyMatch("fixture loser and kill yourself");
  assert.equal(ranked?.severity, "medium");
});
