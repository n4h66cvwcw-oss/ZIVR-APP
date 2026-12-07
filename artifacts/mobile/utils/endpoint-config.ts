/** Single public setting for REST, sockets, and skins. */
export const API_ORIGIN_ENV = "EXPO_PUBLIC_API_ORIGIN";

export class EndpointConfigError extends Error {
  constructor(message = `${API_ORIGIN_ENV} must be an https origin`) {
    super(message);
    this.name = "EndpointConfigError";
  }
}

export type AppEndpoints = {
  origin: string;
  apiBase: string;
  socketUrl: string;
  skinBase: string;
};

/** Accept only an https origin with no userinfo, path, query, or hash. */
export function readApiOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  return url.origin;
}

export function endpointsFromOrigin(origin: string): AppEndpoints {
  const url = new URL(origin);
  return {
    origin: url.origin,
    apiBase: `${url.origin}/api`,
    socketUrl: `wss://${url.host}`,
    skinBase: `${url.origin}/api`,
  };
}

export function resolveEndpoints(raw: string | null | undefined): AppEndpoints | null {
  const origin = readApiOrigin(raw);
  if (!origin) return null;
  return endpointsFromOrigin(origin);
}

export function assertHttpsApiOrigin(raw: string | null | undefined): string {
  const origin = readApiOrigin(raw);
  if (!origin) throw new EndpointConfigError();
  return origin;
}

/**
 * Read the inlined Expo setting. Access it as a direct property so Metro
 * bakes the value into the bundle.
 */
export function configuredEndpoints(): AppEndpoints | null {
  return resolveEndpoints(process.env.EXPO_PUBLIC_API_ORIGIN);
}

export function requireConfiguredEndpoints(): AppEndpoints {
  const endpoints = configuredEndpoints();
  if (!endpoints) throw new EndpointConfigError();
  return endpoints;
}
