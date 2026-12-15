export const REPORT_REASONS = ["spam", "harassment", "inappropriate", "csam", "other"] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

export type BlockedUser = {
  userId: string;
  displayName: string;
  username?: string | null;
  avatar?: string | null;
  createdAt: number;
};

export type ReportInput = {
  reportedUserId: string;
  messageId?: string | null;
  chatId?: string | null;
  reason: ReportReason;
  details?: string | null;
};

/** POST /api/reports returns this object. */
export type ContentReport = {
  id: string;
  status: string;
  createdAt: number;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isServerUuid(value: string | undefined | null): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function directChatHiddenByBlock(
  type: string,
  participantIds: readonly string[],
  myId: string,
  blockedIds: ReadonlySet<string>,
): boolean {
  if (type !== "direct") return false;
  return participantIds.some((id) => id !== myId && blockedIds.has(id));
}

export function messageHiddenForBlocker(senderId: string, blockedIds: ReadonlySet<string>): boolean {
  return blockedIds.has(senderId);
}

/** Drop ids that are not server uuids so a local-only chat can still report the user. */
export function reportRequestBody(input: ReportInput): ReportInput {
  return {
    reportedUserId: input.reportedUserId,
    reason: input.reason,
    ...(isServerUuid(input.messageId) ? { messageId: input.messageId } : {}),
    ...(isServerUuid(input.chatId) ? { chatId: input.chatId } : {}),
    ...(input.details?.trim() ? { details: input.details.trim() } : {}),
  };
}

type Headers = Record<string, string>;

async function readError(res: Response): Promise<string> {
  const body = await res.json().catch(() => ({})) as { error?: string };
  return body.error || "Request failed";
}

function asEpoch(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** POST /api/reports → 201 { report: { id, status, createdAt } }. */
export function contentReportFromBody(body: unknown): ContentReport | null {
  if (!body || typeof body !== "object") return null;
  const report = (body as { report?: unknown }).report;
  if (!report || typeof report !== "object") return null;
  const row = report as { id?: unknown; status?: unknown; createdAt?: unknown };
  const createdAt = asEpoch(row.createdAt);
  if (typeof row.id !== "string" || row.id.length === 0) return null;
  if (typeof row.status !== "string" || row.status.length === 0) return null;
  if (createdAt === null) return null;
  return { id: row.id, status: row.status, createdAt };
}

/** GET /api/blocks → { blocks: [{ userId, displayName, username, avatar, createdAt }] }. */
export function blockedUsersFromBody(body: unknown): BlockedUser[] | null {
  if (!body || typeof body !== "object" || !Array.isArray((body as { blocks?: unknown }).blocks)) return null;
  const blocks: BlockedUser[] = [];
  for (const item of (body as { blocks: unknown[] }).blocks) {
    if (!item || typeof item !== "object") return null;
    const row = item as {
      userId?: unknown;
      displayName?: unknown;
      username?: unknown;
      avatar?: unknown;
      createdAt?: unknown;
    };
    const createdAt = asEpoch(row.createdAt);
    if (typeof row.userId !== "string" || typeof row.displayName !== "string" || createdAt === null) return null;
    blocks.push({
      userId: row.userId,
      displayName: row.displayName,
      username: typeof row.username === "string" ? row.username : null,
      avatar: typeof row.avatar === "string" ? row.avatar : null,
      createdAt,
    });
  }
  return blocks;
}

export async function createReport(
  baseUrl: string,
  headers: Headers,
  input: ReportInput,
): Promise<{ ok: true; report: ContentReport } | { ok: false; error: string }> {
  const res = await fetch(`${baseUrl}/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(reportRequestBody(input)),
  });
  if (!res.ok) return { ok: false, error: await readError(res) };
  const report = contentReportFromBody(await res.json().catch(() => null));
  if (!report) return { ok: false, error: "Couldn't read the report response." };
  return { ok: true, report };
}

export async function createBlock(
  baseUrl: string,
  headers: Headers,
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch(`${baseUrl}/blocks`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ userId }),
  });
  if (!res.ok) return { ok: false, error: await readError(res) };
  const body = await res.json().catch(() => null) as { ok?: unknown } | null;
  if (!body || body.ok !== true) return { ok: false, error: "Couldn't read the block response." };
  return { ok: true };
}

export async function removeBlock(
  baseUrl: string,
  headers: Headers,
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch(`${baseUrl}/blocks/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    headers,
  });
  if (res.status === 204 || res.ok) return { ok: true };
  return { ok: false, error: await readError(res) };
}

export async function fetchBlocks(baseUrl: string, headers: Headers): Promise<BlockedUser[] | null> {
  const res = await fetch(`${baseUrl}/blocks`, { headers });
  if (!res.ok) return null;
  return blockedUsersFromBody(await res.json().catch(() => null));
}
