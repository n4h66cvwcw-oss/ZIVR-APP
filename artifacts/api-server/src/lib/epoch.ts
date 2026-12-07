/**
 * Postgres BIGINT comes back from node-pg as a string. `new Date("1793663279877")`
 * is Invalid Date; the numeric epoch is the real instant.
 */
export function epochMillis(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (value instanceof Date) {
    const time = value.getTime();
    if (Number.isFinite(time) && time > 0) return time;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}
