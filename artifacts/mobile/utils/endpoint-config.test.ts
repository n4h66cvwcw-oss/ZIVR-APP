import assert from "node:assert/strict";
import test from "node:test";
import {
  assertHttpsApiOrigin,
  resolveEndpoints,
} from "./endpoint-config.ts";

const ORIGIN = "https://api.zivrapp.com";

test("REST, socket, and skins share one https origin", () => {
  const endpoints = resolveEndpoints(`${ORIGIN}/`);
  assert.ok(endpoints);
  assert.equal(endpoints.origin, ORIGIN);
  assert.equal(endpoints.apiBase, `${ORIGIN}/api`);
  assert.equal(endpoints.socketUrl, "wss://api.zivrapp.com");
  assert.equal(endpoints.skinBase, endpoints.apiBase);
  assert.equal(assertHttpsApiOrigin(`  ${ORIGIN}  `), ORIGIN);
});

test("missing or non-https origins fail closed", () => {
  assert.equal(resolveEndpoints(undefined), null);
  assert.equal(resolveEndpoints(""), null);
  assert.equal(resolveEndpoints("http://api.zivrapp.com"), null);
  assert.equal(resolveEndpoints("https://user:secret@api.zivrapp.com"), null);
  assert.equal(resolveEndpoints("https://api.zivrapp.com/api"), null);
  assert.throws(() => assertHttpsApiOrigin(undefined), /https origin/);
  assert.throws(() => assertHttpsApiOrigin("http://api.zivrapp.com"), /https origin/);
});
