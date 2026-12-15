import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import app from "../app";

const BANNED = ["end-to-end", "E2E", "AES", "ZivCoin"];

let server: http.Server;
let port = 0;

test.before(async () => {
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  port = address.port;
});

test.after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

function request(method: string, path: string): Promise<{ status: number; location: string | string[] | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          location: res.headers.location,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

for (const [path, location] of [
  ["/privacy", "https://zivrapp.com/privacy"],
  ["/privacy/", "https://zivrapp.com/privacy"],
  ["/support", "https://zivrapp.com/support"],
  ["/support/", "https://zivrapp.com/support"],
] as const) {
  for (const method of ["GET", "HEAD"] as const) {
    test(`${method} ${path} redirects with 301`, async () => {
      const response = await request(method, path);
      assert.equal(response.status, 301);
      assert.equal(response.location, location);
      for (const phrase of BANNED) {
        assert.equal(response.body.includes(phrase), false, phrase);
      }
    });
  }
}
