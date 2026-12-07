/**
 * Message timestamps are epoch milliseconds.
 *
 * History and socket rows often send Postgres BIGINT as a string
 * (`"1793663279877"`), a decimal (`"1793663279877.0"`), or — on media rows
 * that never picked up `createdAt` — `created_at` / `sentAt`. `new Date` of a
 * numeric string is Invalid Date. `toLocaleTimeString` can also return that
 * same string for an out-of-range instant, or when the runtime rejects the
 * locale options. Coerce first, then refuse to render "Invalid Date".
 */
const MAX_DATE_MS = 8_640_000_000_000_000;
const TIMESTAMP_KEYS = ["timestamp", "createdAt", "created_at", "sentAt", "sent_at"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function coerceEpochMillis(value: unknown): number {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : Number.NaN;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
    if (/[T:/-]/.test(trimmed)) {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return Number.NaN;
}

/** First positive, representable instant on a message or media payload. */
export function timestampFromRecord(record: unknown): number {
  const direct = positiveEpoch(readTimestamp(record));
  if (Number.isFinite(direct)) return direct;
  if (record && typeof record === "object") {
    const nested = positiveEpoch(readTimestamp((record as Record<string, unknown>)["media"]));
    if (Number.isFinite(nested)) return nested;
  }
  return Number.NaN;
}

function readTimestamp(record: unknown): unknown {
  if (!record || typeof record !== "object") return record;
  const obj = record as Record<string, unknown>;
  for (const key of TIMESTAMP_KEYS) {
    if (obj[key] == null || obj[key] === "") continue;
    if (Number.isFinite(positiveEpoch(obj[key]))) return obj[key];
  }
  return undefined;
}

function positiveEpoch(value: unknown): number {
  const parsed = coerceEpochMillis(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || Math.abs(parsed) > MAX_DATE_MS) return Number.NaN;
  const date = new Date(parsed);
  return Number.isNaN(date.getTime()) ? Number.NaN : parsed;
}

function formatClock(date: Date): string {
  try {
    const formatted = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (formatted && !/invalid/i.test(formatted)) return formatted;
  } catch {
    // Intl can throw or return "Invalid Date" for a real instant.
  }
  let hours = date.getHours();
  const minutes = date.getMinutes();
  const suffix = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return `${hours}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function formatMonthDay(date: Date): string {
  try {
    const formatted = date.toLocaleDateString([], { month: "short", day: "numeric" });
    if (formatted && !/invalid/i.test(formatted)) return formatted;
  } catch {
    // Same Intl fallback as the clock.
  }
  return `${MONTHS[date.getMonth()] ?? ""} ${date.getDate()}`.trim();
}

export function formatMessageTime(timestamp: unknown): string {
  const millis = positiveEpoch(timestamp);
  if (!Number.isFinite(millis)) return "";
  return formatClock(new Date(millis));
}

/** Chat-list preview clock. A bad value is blank, never "Invalid Date". */
export function formatChatListTime(timestamp: unknown, now = Date.now()): string {
  const millis = positiveEpoch(timestamp);
  if (!Number.isFinite(millis)) return "";
  const diff = now - millis;
  if (diff < 60000) return "now";
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m`;
  const date = new Date(millis);
  if (diff < 86400000) return formatClock(date);
  const days = Math.floor(diff / 86400000);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d`;
  return formatMonthDay(date);
}

const SECURITY = new Set(["none", "password", "single-view", "timed"]);

export type InboundImageAttachment = {
  uri: string;
  width?: number;
  height?: number;
  security: "none" | "password" | "single-view" | "timed";
  password?: string;
  viewAfter?: number;
  viewedBy?: string[];
};

export type InboundServerMessage = {
  id: string;
  chatId: string;
  senderId: string;
  senderName?: string;
  text?: string;
  type?: string;
  createdAt?: unknown;
  created_at?: unknown;
  sentAt?: unknown;
  sent_at?: unknown;
  timestamp?: unknown;
  localId?: string;
  media?: unknown;
};

export function imageAttachmentFromServerMedia(media: unknown): InboundImageAttachment | undefined {
  if (!media || typeof media !== "object") return undefined;
  const record = media as Record<string, unknown>;
  if (record["kind"] !== "image" || typeof record["dataUrl"] !== "string" || !record["dataUrl"].startsWith("data:image/")) {
    return undefined;
  }
  const security = typeof record["security"] === "string" && SECURITY.has(record["security"])
    ? record["security"] as InboundImageAttachment["security"]
    : "none";
  return {
    uri: record["dataUrl"],
    ...(typeof record["width"] === "number" ? { width: record["width"] } : {}),
    ...(typeof record["height"] === "number" ? { height: record["height"] } : {}),
    security,
    ...(typeof record["password"] === "string" ? { password: record["password"] } : {}),
    ...(typeof record["viewAfter"] === "number" ? { viewAfter: record["viewAfter"] } : {}),
    viewedBy: [],
  };
}

export function localMessageFromServer(msg: InboundServerMessage): {
  id: string;
  chatId: string;
  text: string;
  senderId: string;
  timestamp: number;
  read: boolean;
  imageAttachment?: InboundImageAttachment;
} {
  const timestamp = timestampFromRecord(msg);
  return {
    id: msg.id,
    chatId: msg.chatId,
    text: typeof msg.text === "string" ? msg.text : "",
    senderId: msg.senderId,
    timestamp: Number.isFinite(timestamp) ? timestamp : 0,
    read: false,
    imageAttachment: imageAttachmentFromServerMedia(msg.media),
  };
}

export function hasServerMessage(existing: Array<{ id: string }>, msg: { id: string; localId?: string }): boolean {
  return existing.some((item) => item.id === msg.id || (!!msg.localId && item.id === msg.localId));
}

export function messagePreviewText(message: { text?: string; imageAttachment?: unknown; type?: string }): string {
  const text = message.text?.trim();
  if (text) return text;
  if (message.imageAttachment || message.type === "image") return "📷 Photo";
  return "";
}

export function reviveCachedMessage<T extends { timestamp: unknown }>(message: T): T {
  const timestamp = timestampFromRecord(message);
  if (!Number.isFinite(timestamp)) return message;
  if (message.timestamp === timestamp) return message;
  return { ...message, timestamp };
}

export function reviveChatListTime(value: unknown): number | undefined {
  const timestamp = positiveEpoch(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}
