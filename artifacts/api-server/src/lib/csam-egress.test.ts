import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { formatModerationNotice, type ModerationNotice } from "./mailer.ts";

const secret = "csam-evidence-body-must-not-leave-the-database";
const media = "data:image/png;base64,csam-media-must-not-leave";

const notice: ModerationNotice = {
  reportId: "report-1",
  reporterId: "reporter-id",
  reporterHandle: secret,
  reportedUserId: "reported-id",
  reportedHandle: media,
  messageId: "message-1",
  chatId: "chat-1",
  reason: "csam",
  details: `${secret}\n${media}`,
  createdAt: Date.parse("2026-04-01T00:00:00.000Z"),
};

test("csam moderation mail never includes the evidence body or media", () => {
  const mail = formatModerationNotice(notice);
  assert.equal(mail.subject, "CSAM report — account locked");
  assert.equal(mail.text.includes(secret), false);
  assert.equal(mail.text.includes(media), false);
  assert.equal(mail.text.includes("csam-media"), false);
  assert.match(mail.text, /report-1/);
  assert.match(mail.text, /reporter-id/);
  assert.match(mail.text, /reported-id/);
});

test("report, snapshot, mail, and admin modules do not call an AI provider", () => {
  const files = [
    new URL("./mailer.ts", import.meta.url),
    new URL("./csam.ts", import.meta.url),
    new URL("./report-snapshot.ts", import.meta.url),
    new URL("../routes/safety.ts", import.meta.url),
    new URL("../routes/admin.ts", import.meta.url),
  ];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.equal(source.includes("anthropic"), false, String(file));
    assert.equal(source.includes("messages.create"), false, String(file));
  }
});

test("the child-content AI check bails out before the model call when a csam report exists", () => {
  const source = readFileSync(new URL("./socket.ts", import.meta.url), "utf8");
  const guard = source.indexOf("reason = 'csam'");
  const call = source.indexOf("anthropic.messages.create");
  assert.ok(guard !== -1);
  assert.ok(call !== -1);
  assert.ok(guard < call);
});
