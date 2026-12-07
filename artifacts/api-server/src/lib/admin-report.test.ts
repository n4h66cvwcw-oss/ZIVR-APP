import assert from "node:assert/strict";
import test from "node:test";
import { presentAdminReport, type AdminReportRow } from "./admin-report.ts";

const secret = "preserved-body-must-stay-out-of-admin-json";
const details = "preserved-details-must-stay-out-of-admin-json";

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
    message_text: secret,
    message_type: "image",
    ...extra,
  };
}

test("csam admin reports are metadata only", () => {
  const presented = presentAdminReport(row("csam"));
  assert.deepEqual(presented, {
    id: "report-1",
    reporterId: "reporter-1",
    reportedUserId: "reported-1",
    createdAt: 1711929600000,
    status: "open",
  });
  const encoded = JSON.stringify(presented);
  assert.equal(encoded.includes(secret), false);
  assert.equal(encoded.includes(details), false);
  assert.equal(encoded.includes("message-1"), false);
  assert.equal(encoded.includes("image"), false);
});

test("other admin reports still include the message text", () => {
  const presented = presentAdminReport(row("spam"));
  assert.equal(presented.reason, "spam");
  assert.equal(presented.details, details);
  assert.equal(presented.message?.text, secret);
  assert.equal(presented.message?.type, "image");
});
