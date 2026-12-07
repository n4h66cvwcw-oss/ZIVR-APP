export class ServerOriginError extends Error {
  constructor(message = "EXPO_PUBLIC_DOMAIN is not set") {
    super(message);
    this.name = "ServerOriginError";
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function isDevRuntime(): boolean {
  return typeof __DEV__ !== "undefined" && __DEV__ === true;
}

function stripProtocol(value: string): string {
  return value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/+$/, "");
}

function withoutTrailingSlash(url: URL): string {
  return url.toString().replace(/\/$/, "");
}

/** https stays. Other http hosts are upgraded. localhost http is dev-only. */
export function resolveApiBase(input: {
  apiUrl?: string | null;
  domain?: string | null;
  dev: boolean;
}): string | null {
  const apiUrl = input.apiUrl?.trim();
  if (apiUrl) return normalizeExplicitApiUrl(apiUrl, input.dev);
  const domain = input.domain?.trim();
  if (!domain) return null;
  const host = stripProtocol(domain);
  if (!host || /[\s/]/.test(host) || host.includes("@")) return null;
  return `https://${host}/api`;
}

function normalizeExplicitApiUrl(raw: string, dev: boolean): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const local = LOCAL_HOSTS.has(host);
  if (url.protocol === "http:" && local) return dev ? withoutTrailingSlash(url) : null;
  if (url.protocol === "http:") {
    url.protocol = "https:";
    return withoutTrailingSlash(url);
  }
  if (url.protocol === "https:") return withoutTrailingSlash(url);
  return null;
}

/** Socket.IO origin: wss for https, ws only for a dev localhost API. */
export function resolveSocketUrl(input: {
  apiUrl?: string | null;
  domain?: string | null;
  dev: boolean;
}): string | null {
  const api = resolveApiBase(input);
  if (!api) return null;
  const url = new URL(api);
  const ws = url.protocol === "https:" ? "wss:" : "ws:";
  return `${ws}//${url.host}`;
}

/** Release builds have no localhost skin server. Dev may use it. */
export function resolveSkinApiBase(domain: string | null | undefined, dev: boolean): string | null {
  const trimmed = domain?.trim();
  if (!trimmed) return dev ? "http://localhost:3001" : null;
  const host = stripProtocol(trimmed);
  if (!host || /[\s/]/.test(host) || host.includes("@")) return null;
  return `https://${host}/api-server`;
}
