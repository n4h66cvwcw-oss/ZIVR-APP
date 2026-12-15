import assert from "node:assert/strict";
import test from "node:test";
import { presentAdminReport, type AdminReportRow } from "./admin-report.ts";
import { evidenceSha256 } from "./report-snapshot.ts";

const secret = "preserved-body-must-stay-out-of-csam-admin-json";
const details = "preserved-details-must-stay-out-of-csam-admin-json";
const media = "data:image/png;base64,aaaa";

function row(reason: string, extra?: Partial<AdminReportRow>): AdminReportRow {
  return {
    id: "report-1",
    reporter_id: "reporter-1",
    reported_user_id: "reported-1",
    status: "open",
    created_at: "1711929600000",
    reason,
    details,
    message_id: "message-1",
    chat_id: "chat-1",
    snapshot_body: secret,
    media_ref: media,
    evidence_sha256: evidenceSha256(secret, media),
    ...extra,
  };
}

test("csam admin reports are metadata plus a hash", () => {
  const presented = presentAdminReport(row("csam"));
  assert.deepEqual(presented, {
    id: "report-1",
    reporterId: "reporter-1",
    reportedUserId: "reported-1",
    createdAt: 1711929600000,
    status: "open",
    evidenceSha256: evidenceSha256(secret, media),
  });
  const encoded = JSON.stringify(presented);
  assert.equal(encoded.includes(secret), false);
  assert.equal(encoded.includes(details), false);
  assert.equal(encoded.includes(media), false);
  assert.equal(encoded.includes("message-1"), false);
  assert.equal("body" in presented, false);
  assert.equal("mediaRef" in presented, false);
});

test("other admin reports show the snapshot body and media, not a live message", () => {
  const presented = presentAdminReport(row("spam"));
  assert.equal(presented.reason, "spam");
  assert.equal(presented.details, details);
  assert.equal(presented.body, secret);
  assert.equal(presented.mediaRef, media);
  assert.equal("message" in presented, false);
  assert.equal(presented.evidenceSha256, undefined);
});
