import assert from "node:assert/strict";
import test from "node:test";
import { childAccountsEnabled, isFrozenChild } from "./child-accounts.ts";

test("child accounts stay disabled unless the flag is exactly true or 1", () => {
  assert.equal(childAccountsEnabled({} as NodeJS.ProcessEnv), false);
  assert.equal(childAccountsEnabled({ CHILD_ACCOUNTS_ENABLED: "" }), false);
  assert.equal(childAccountsEnabled({ CHILD_ACCOUNTS_ENABLED: "false" }), false);
  assert.equal(childAccountsEnabled({ CHILD_ACCOUNTS_ENABLED: "TRUE" }), false);
  assert.equal(childAccountsEnabled({ CHILD_ACCOUNTS_ENABLED: "true" }), true);
  assert.equal(childAccountsEnabled({ CHILD_ACCOUNTS_ENABLED: "1" }), true);
});

test("isFrozenChild is the single freeze decision", () => {
  const off = { CHILD_ACCOUNTS_ENABLED: "" } as NodeJS.ProcessEnv;
  const on = { CHILD_ACCOUNTS_ENABLED: "true" } as NodeJS.ProcessEnv;
  const previous = process.env["CHILD_ACCOUNTS_ENABLED"];
  process.env["CHILD_ACCOUNTS_ENABLED"] = off["CHILD_ACCOUNTS_ENABLED"];
  try {
    assert.equal(isFrozenChild({ accountType: "child" }), true);
    assert.equal(isFrozenChild({ account_type: "child" }), true);
    assert.equal(isFrozenChild({ accountType: "standard", supervised: true }), true);
    assert.equal(isFrozenChild({ accountType: "parent" }), false);
    assert.equal(isFrozenChild({ accountType: "agent" }), false);
    assert.equal(isFrozenChild({ accountType: "standard" }), false);
    assert.equal(isFrozenChild(null), false);
  } finally {
    if (previous == null) delete process.env["CHILD_ACCOUNTS_ENABLED"];
    else process.env["CHILD_ACCOUNTS_ENABLED"] = previous;
  }

  process.env["CHILD_ACCOUNTS_ENABLED"] = on["CHILD_ACCOUNTS_ENABLED"];
  try {
    assert.equal(isFrozenChild({ accountType: "child", supervised: true }), false);
  } finally {
    if (previous == null) delete process.env["CHILD_ACCOUNTS_ENABLED"];
    else process.env["CHILD_ACCOUNTS_ENABLED"] = previous;
  }
});
