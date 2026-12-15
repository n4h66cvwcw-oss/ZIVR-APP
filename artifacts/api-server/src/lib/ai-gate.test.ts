import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import {
  setAnthropicClientForTests,
  type AnthropicClient,
} from "./ai-gate.ts";
import { checkContentForChild } from "./socket.ts";
import chatExportSummary from "../routes/chatExportSummary.ts";
import skins from "../routes/skins.ts";
import suggestReply from "../routes/suggestReply.ts";
import translate from "../routes/translate.ts";

const CHILD_TEXT = "child chat text that must not be sent to any model";

type Recorded = { fetch: number; anthropic: number };

function installStubs(): { recorded: Recorded; restore: () => void } {
  const recorded: Recorded = { fetch: 0, anthropic: 0 };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    recorded.fetch += 1;
    throw new Error("outbound fetch");
  }) as typeof fetch;
  const client: AnthropicClient = {
    messages: {
      create: async () => {
        recorded.anthropic += 1;
        throw new Error("outbound anthropic");
      },
    },
  };
  setAnthropicClientForTests(client);
  return {
    recorded,
    restore: () => {
      globalThis.fetch = originalFetch;
      setAnthropicClientForTests(null);
    },
  };
}

function withEnv(values: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const key of Object.keys(values)) {
    previous.set(key, process.env[key]);
    const value = values[key];
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  return fn().finally(() => {
    for (const [key, value] of previous) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function post(router: (req: Request, res: Response, next: (err?: unknown) => void) => void, url: string, body: unknown) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const req = { method: "POST", url, body, headers: {} } as Request;
    const res = {
      statusCode: 200,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        resolve({ status: this.statusCode, body: payload });
      },
    } as Response & { statusCode: number };
    router(req, res, (err) => {
      if (err) reject(err);
      else reject(new Error(`no response for ${url}`));
    });
  });
}

test("child content makes no AI call when the key is absent", async () => {
  const { recorded, restore } = installStubs();
  try {
    await withEnv({
      AI_INTEGRATIONS_ANTHROPIC_API_KEY: undefined,
      CHILD_ACCOUNTS_ENABLED: "true",
      CHAT_EXPORT_AI_APPENDIX: "true",
    }, async () => {
      await checkContentForChild("message-1", "chat-1", "sender-1", CHILD_TEXT);
      const suggested = await post(suggestReply, "/suggest-reply", {
        messages: [{ sender: "them", text: CHILD_TEXT }],
      });
      const translated = await post(translate, "/translate", {
        text: CHILD_TEXT,
        targetLanguage: "es",
      });
      const appendix = await post(chatExportSummary, "/chat-export-summary", {
        messages: [{ senderName: "Kid", text: CHILD_TEXT }],
        format: "summary",
      });
      assert.deepEqual(suggested.body, { suggestedReply: "" });
      assert.deepEqual(translated.body, { translatedText: CHILD_TEXT, targetLanguage: "es" });
      assert.deepEqual(appendix.body, { appendix: null, sourceTruncated: false });
    });
    assert.equal(recorded.fetch, 0);
    assert.equal(recorded.anthropic, 0);
  } finally {
    restore();
  }
});

test("child content makes no AI call when child accounts are disabled", async () => {
  const { recorded, restore } = installStubs();
  try {
    await withEnv({
      AI_INTEGRATIONS_ANTHROPIC_API_KEY: "present-key",
      CHILD_ACCOUNTS_ENABLED: undefined,
      CHAT_EXPORT_AI_APPENDIX: undefined,
    }, async () => {
      await checkContentForChild("message-1", "chat-1", "sender-1", CHILD_TEXT);
      const suggested = await post(suggestReply, "/suggest-reply", {
        messages: [{ sender: "them", text: CHILD_TEXT }],
      });
      const translated = await post(translate, "/translate", {
        text: CHILD_TEXT,
        targetLanguage: "es",
      });
      const appendix = await post(chatExportSummary, "/chat-export-summary", {
        messages: [{ senderName: "Kid", text: CHILD_TEXT }],
        chatName: "family",
        format: "bullets",
      });
      assert.deepEqual(suggested.body, { suggestedReply: "" });
      assert.deepEqual(translated.body, { translatedText: CHILD_TEXT, targetLanguage: "es" });
      assert.deepEqual(appendix.body, { appendix: null, sourceTruncated: false });
    });
    assert.equal(recorded.fetch, 0);
    assert.equal(recorded.anthropic, 0);
  } finally {
    restore();
  }
});

test("skin generation makes no AI call when its flag is off", async () => {
  const { recorded, restore } = installStubs();
  try {
    await withEnv({
      AI_INTEGRATIONS_ANTHROPIC_API_KEY: "present-key",
      SKIN_AI_GENERATION: undefined,
    }, async () => {
      const generated = await post(skins, "/generate", { prompt: "a neon city skin" });
      assert.equal(generated.status, 503);
      assert.deepEqual(generated.body, {
        code: "AI_FEATURE_DISABLED_BETA",
        error: "Skin generation is not available in the beta",
      });
    });
    assert.equal(recorded.fetch, 0);
    assert.equal(recorded.anthropic, 0);
  } finally {
    restore();
  }
});

test("skin generation makes no AI call when the flag is on and the key is missing", async () => {
  const { recorded, restore } = installStubs();
  try {
    await withEnv({
      AI_INTEGRATIONS_ANTHROPIC_API_KEY: "dummy",
      SKIN_AI_GENERATION: "true",
    }, async () => {
      const generated = await post(skins, "/generate", { prompt: "a neon city skin" });
      assert.equal(generated.status, 503);
      assert.deepEqual(generated.body, {
        code: "AI_FEATURE_DISABLED_BETA",
        error: "Skin generation is not available in the beta",
      });
    });
    assert.equal(recorded.fetch, 0);
    assert.equal(recorded.anthropic, 0);
  } finally {
    restore();
  }
});

test("a configured export flag still makes no AI call without a key", async () => {
  const { recorded, restore } = installStubs();
  try {
    await withEnv({
      AI_INTEGRATIONS_ANTHROPIC_API_KEY: "placeholder",
      CHILD_ACCOUNTS_ENABLED: "true",
      CHAT_EXPORT_AI_APPENDIX: "true",
    }, async () => {
      const appendix = await post(chatExportSummary, "/chat-export-summary", {
        messages: [{ text: CHILD_TEXT }],
        format: "summary",
      });
      assert.deepEqual(appendix.body, { appendix: null, sourceTruncated: false });
    });
    assert.equal(recorded.fetch, 0);
    assert.equal(recorded.anthropic, 0);
  } finally {
    restore();
  }
});
