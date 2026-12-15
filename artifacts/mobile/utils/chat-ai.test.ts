import assert from "node:assert/strict";
import test from "node:test";
import { shouldHideChatAi } from "./chat-ai.ts";

test("child accounts and child chats hide suggest and translate", () => {
  assert.equal(shouldHideChatAi({ myAccountType: "child", hasChildMember: false }), true);
  assert.equal(shouldHideChatAi({ myAccountType: "minor", hasChildMember: false }), true);
  assert.equal(shouldHideChatAi({ myAccountType: "under-13" }), true);
  assert.equal(shouldHideChatAi({ myAccountType: "parent", hasChildMember: true }), true);
  assert.equal(shouldHideChatAi({ myAccountType: null }), true);
  assert.equal(shouldHideChatAi({ myAccountType: undefined, hasChildMember: false }), true);
});

test("a known adult chat can keep suggest and translate", () => {
  assert.equal(shouldHideChatAi({ myAccountType: "standard", hasChildMember: false }), false);
  assert.equal(shouldHideChatAi({ myAccountType: "parent" }), false);
  assert.equal(shouldHideChatAi({ myAccountType: "agent", hasChildMember: false }), false);
});
