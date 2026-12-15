import Anthropic from "@anthropic-ai/sdk";
import { childAccountsEnabled } from "./child-accounts";

/**
 * Beta rule: child chat text is not sent to any AI provider.
 * A missing key does not fall back to another provider, and the placeholder
 * keys used by older call sites are treated as absent.
 */
const ABSENT_KEYS = new Set(["", "placeholder", "dummy"]);

export type AnthropicMessage = {
  content: Array<{ type: string; text?: string }>;
};

export type AnthropicClient = {
  messages: {
    create: (body: Record<string, unknown>) => Promise<AnthropicMessage>;
  };
};

let clientForTests: AnthropicClient | null = null;

/** Test hook. Pass null to use the real client again. */
export function setAnthropicClientForTests(client: AnthropicClient | null): void {
  clientForTests = client;
}

export function anthropicApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env["AI_INTEGRATIONS_ANTHROPIC_API_KEY"];
  if (raw == null) return null;
  const key = raw.trim();
  if (ABSENT_KEYS.has(key)) return null;
  return key;
}

/**
 * Child chat text may reach Anthropic only when the freeze is lifted and a
 * real key is configured. Otherwise the caller returns before any request.
 */
export function childContentAiAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return childAccountsEnabled(env) && anthropicApiKey(env) != null;
}

/**
 * Optional chat-export appendix. Off unless CHAT_EXPORT_AI_APPENDIX is
 * exactly "true" or "1", and still off when no real key is configured.
 */
function flagOn(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = env[name];
  return raw === "true" || raw === "1";
}

export function chatExportAiAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return flagOn(env, "CHAT_EXPORT_AI_APPENDIX") && anthropicApiKey(env) != null;
}

/**
 * Skin generation. Off unless SKIN_AI_GENERATION is exactly "true" or "1",
 * and still off when no real key is configured. No other provider is used.
 */
export function skinAiGenerationAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return flagOn(env, "SKIN_AI_GENERATION") && anthropicApiKey(env) != null;
}

export const AI_FEATURE_DISABLED_BETA = "AI_FEATURE_DISABLED_BETA";

export function anthropicClient(env: NodeJS.ProcessEnv = process.env): AnthropicClient {
  if (clientForTests) return clientForTests;
  const key = anthropicApiKey(env);
  if (!key) {
    throw new Error("Anthropic key is not configured");
  }
  return new Anthropic({
    apiKey: key,
    baseURL: env["AI_INTEGRATIONS_ANTHROPIC_BASE_URL"],
  }) as unknown as AnthropicClient;
}
