import assert from "node:assert/strict";
import test from "node:test";
import {
  formatChatListTime,
  formatMessageTime,
  imageAttachmentFromServerMedia,
  localMessageFromServer,
} from "./message-time.ts";
import {
  endMediaSend,
  imageMediaFromParts,
  removeOutboxEntry,
  restMessageBody,
  serverSendDisposition,
  socketMessagePayload,
  tryBeginMediaSend,
  upsertOutboxEntry,
  type MessageOutboxEntry,
} from "./message-outbox.ts";

const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("formatMessageTime accepts numeric strings that Date would reject", () => {
  const fromString = formatMessageTime("1793663279877");
  const fromNumber = formatMessageTime(1793663279877);
  assert.equal(fromString, fromNumber);
  assert.notEqual(fromString, "");
  assert.equal(fromString.includes("Invalid"), false);
  assert.equal(Number.isNaN(new Date("1793663279877").getTime()), true);
});

test("formatMessageTime leaves unparseable values blank", () => {
  assert.equal(formatMessageTime("not-a-date"), "");
  assert.equal(formatMessageTime(undefined), "");
  assert.equal(formatMessageTime(0), "");
  assert.equal(formatMessageTime(8_640_000_000_000_001), "");
});

test("formatMessageTime accepts ISO, decimal, and falls back when Intl returns Invalid Date", () => {
  const iso = formatMessageTime("2026-11-03T23:47:59.877Z");
  const decimal = formatMessageTime("1793663279877.0");
  const numeric = formatMessageTime(1793663279877);
  assert.equal(iso.includes("Invalid"), false);
  assert.equal(decimal, numeric);
  assert.notEqual(decimal, "");
  const original = Date.prototype.toLocaleTimeString;
  Date.prototype.toLocaleTimeString = () => "Invalid Date";
  try {
    const fallback = formatMessageTime(1793663279877);
    assert.equal(fallback.includes("Invalid"), false);
    assert.match(fallback, /\d/);
  } finally {
    Date.prototype.toLocaleTimeString = original;
  }
});

test("formatChatListTime never renders Invalid Date for a bigint string", () => {
  const listed = formatChatListTime("1793663279877", 1793663279877 + 5 * 60 * 1000);
  assert.equal(listed, "5m");
  assert.equal(formatChatListTime("not-a-date"), "");
  assert.equal(formatChatListTime(undefined), "");
});

test("media rows keep a timestamp from created_at or sentAt when createdAt is missing", () => {
  const prepared = imageMediaFromParts({ base64: TINY_PNG, mimeType: "image/png", security: "none" });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const fromSnake = localMessageFromServer({
    id: "server-2",
    chatId: "chat-1",
    senderId: "user-2",
    text: "",
    type: "image",
    created_at: "1793663279877",
    media: prepared.media,
  });
  assert.equal(fromSnake.timestamp, 1793663279877);
  assert.equal(formatMessageTime(fromSnake.timestamp).includes("Invalid"), false);
  const fromSentAt = localMessageFromServer({
    id: "server-3",
    chatId: "chat-1",
    senderId: "user-2",
    type: "image",
    sentAt: "2026-11-03T23:47:59.877Z",
    media: prepared.media,
  });
  assert.equal(fromSentAt.timestamp, Date.parse("2026-11-03T23:47:59.877Z"));
  assert.equal(fromSentAt.imageAttachment?.uri, prepared.media.dataUrl);
});

test("a second image send is ignored while an upload is in flight", () => {
  const gate = { busy: false };
  assert.equal(tryBeginMediaSend(gate), true);
  assert.equal(tryBeginMediaSend(gate), false);
  assert.equal(gate.busy, true);
  endMediaSend(gate);
  assert.equal(tryBeginMediaSend(gate), true);
});

test("failed image uploads stay retryable and terminal text sends are dropped", () => {
  assert.equal(serverSendDisposition({ ok: true }, true), "save");
  assert.equal(serverSendDisposition({ ok: false, retryable: true }, true), "failed");
  assert.equal(serverSendDisposition({ ok: false, retryable: false }, true), "failed");
  assert.equal(serverSendDisposition({ ok: false, retryable: false, suppressed: true }, true), "drop");
  assert.equal(serverSendDisposition({ ok: false, retryable: false }, false), "drop");
  assert.equal(serverSendDisposition({ ok: false, retryable: true }, false), "save");
});

test("outbox entries keep image media with the text fields", () => {
  const prepared = imageMediaFromParts({
    base64: TINY_PNG,
    mimeType: "image/png",
    security: "none",
    width: 12,
    height: 8,
  });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const entry: MessageOutboxEntry = {
    chatId: "chat-1",
    text: "",
    localId: "local-1",
    ownerUserId: "user-1",
    media: prepared.media,
  };
  const queued = upsertOutboxEntry([], entry);
  assert.equal(queued.length, 1);
  assert.equal(queued[0]?.text, "");
  assert.equal(queued[0]?.media?.kind, "image");
  assert.equal(queued[0]?.media?.dataUrl.startsWith("data:image/png;base64,"), true);
  assert.deepEqual(removeOutboxEntry(queued, "user-1", "local-1"), []);
});

test("image-only and image+caption use the same media data URL on socket and REST", () => {
  const prepared = imageMediaFromParts({ base64: TINY_PNG, mimeType: "image/png", security: "none" });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const imageOnly = socketMessagePayload({ chatId: "chat-1", text: "", localId: "local-1", media: prepared.media });
  assert.equal(imageOnly.type, "image");
  assert.equal(imageOnly.text, "");
  assert.equal(imageOnly.media?.dataUrl, prepared.media.dataUrl);
  const captioned = restMessageBody({ text: "look", localId: "local-2", media: prepared.media });
  assert.equal(captioned.type, "image");
  assert.equal(captioned.text, "look");
  assert.equal(captioned.clientId, "local-2");
  assert.equal(captioned.media?.dataUrl, prepared.media.dataUrl);
  assert.deepEqual(restMessageBody({ text: "hello", localId: "local-3" }), {
    text: "hello",
    type: "text",
    clientId: "local-3",
  });
});

test("inbound server media becomes the bubble imageAttachment", () => {
  const prepared = imageMediaFromParts({ base64: TINY_PNG, mimeType: "image/png", security: "none" });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const local = localMessageFromServer({
    id: "server-1",
    chatId: "chat-1",
    senderId: "user-2",
    text: "",
    type: "image",
    createdAt: "1793663279877",
    media: prepared.media,
  });
  assert.equal(local.timestamp, 1793663279877);
  assert.equal(local.imageAttachment?.uri, prepared.media.dataUrl);
  assert.equal(imageAttachmentFromServerMedia(null), undefined);
});
