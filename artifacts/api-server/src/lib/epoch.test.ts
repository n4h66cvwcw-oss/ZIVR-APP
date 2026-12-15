import assert from "node:assert/strict";
import test from "node:test";
import { epochMillis } from "./epoch.ts";

test("bigint strings become epoch millis, not Invalid Date", () => {
  assert.equal(epochMillis("1793663279877"), 1793663279877);
  assert.equal(Number.isNaN(new Date("1793663279877").getTime()), true);
  assert.equal(Number.isNaN(new Date(epochMillis("1793663279877")).getTime()), false);
});

test("missing and non-numeric timestamps are zero", () => {
  assert.equal(epochMillis(null), 0);
  assert.equal(epochMillis(undefined), 0);
  assert.equal(epochMillis("not-a-date"), 0);
});
