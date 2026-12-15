import assert from "node:assert/strict";
import test from "node:test";
import { migrateSkinIds, resolveSkinId } from "./skin-id.ts";

test("maps both retired baseball skin ids onto grand-slam", () => {
  assert.equal(resolveSkinId("barry-bonds"), "grand-slam");
  assert.equal(resolveSkinId("home-run-king"), "grand-slam");
});

test("leaves the current skin id unchanged", () => {
  assert.equal(resolveSkinId("grand-slam"), "grand-slam");
  assert.equal(resolveSkinId("default"), "default");
});

test("migrates a saved owned-skin list once", () => {
  const first = migrateSkinIds(["sunset", "barry-bonds", "home-run-king", "galaxy"]);
  assert.equal(first.changed, true);
  assert.deepEqual(first.ids, ["sunset", "grand-slam", "grand-slam", "galaxy"]);

  const second = migrateSkinIds(first.ids);
  assert.equal(second.changed, false);
  assert.deepEqual(second.ids, first.ids);
});
