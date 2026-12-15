import assert from "node:assert/strict";
import test from "node:test";
import { migrateSkinIds, resolveSkinId } from "./skin-id.ts";

test("maps the retired baseball skin id onto home-run-king", () => {
  assert.equal(resolveSkinId("barry-bonds"), "home-run-king");
});

test("leaves current skin ids unchanged", () => {
  assert.equal(resolveSkinId("home-run-king"), "home-run-king");
  assert.equal(resolveSkinId("default"), "default");
});

test("migrates a saved owned-skin list once", () => {
  const first = migrateSkinIds(["sunset", "barry-bonds", "galaxy"]);
  assert.equal(first.changed, true);
  assert.deepEqual(first.ids, ["sunset", "home-run-king", "galaxy"]);

  const second = migrateSkinIds(first.ids);
  assert.equal(second.changed, false);
  assert.deepEqual(second.ids, first.ids);
});
