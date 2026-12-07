import assert from "node:assert/strict";
import test from "node:test";
import { resolveApiBase, resolveSkinApiBase, resolveSocketUrl } from "./server-origin.ts";

test("API traffic uses https and fails closed without a domain", () => {
  assert.equal(resolveApiBase({ domain: "api.example.test", dev: false }), "https://api.example.test/api");
  assert.equal(resolveApiBase({ domain: "https://api.example.test/", dev: false }), "https://api.example.test/api");
  assert.equal(resolveApiBase({ dev: false }), null);
  assert.equal(resolveApiBase({ apiUrl: "   ", domain: "", dev: true }), null);
});

test("non-https API URLs are upgraded, except dev localhost", () => {
  assert.equal(
    resolveApiBase({ apiUrl: "http://api.example.test/api", dev: false }),
    "https://api.example.test/api",
  );
  assert.equal(
    resolveApiBase({ apiUrl: "https://api.example.test/api", dev: false }),
    "https://api.example.test/api",
  );
  assert.equal(
    resolveApiBase({ apiUrl: "http://localhost:8080/api", dev: true }),
    "http://localhost:8080/api",
  );
  assert.equal(resolveApiBase({ apiUrl: "http://127.0.0.1:8080/api", dev: false }), null);
  assert.equal(resolveApiBase({ apiUrl: "http://user:pass@api.example.test/api", dev: true }), null);
});

test("sockets use wss, and ws only for dev localhost", () => {
  assert.equal(resolveSocketUrl({ domain: "api.example.test", dev: false }), "wss://api.example.test");
  assert.equal(
    resolveSocketUrl({ apiUrl: "http://localhost:8080/api", dev: true }),
    "ws://localhost:8080",
  );
  assert.equal(resolveSocketUrl({ dev: false }), null);
});

test("skin generation has no localhost fallback in release", () => {
  assert.equal(resolveSkinApiBase("api.example.test", false), "https://api.example.test/api-server");
  assert.equal(resolveSkinApiBase(undefined, false), null);
  assert.equal(resolveSkinApiBase(undefined, true), "http://localhost:3001");
});
