import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  type CryptoProvider,
  LEGACY_LOCK_MESSAGE,
  LOCKED_ON_DEVICE_PREVIEW,
  applyLockedTexts,
  chatsForAsyncStorage,
  createDeviceLock,
  isLegacyCryptoJsCiphertext,
  messagesForAsyncStorage,
  migrateLegacyDeviceLocks,
} from "./crypto.ts";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(mobileRoot, "../..");

const FORBIDDEN_PACKAGES = [
  "crypto-js",
  "@types/crypto-js",
  "libsodium",
  "libsodium-wrappers",
  "tweetnacl",
  "node-forge",
  "aes-js",
  "sjcl",
  "elliptic",
  "bcryptjs",
  "@noble/",
];

function installFailingMathRandom(): () => void {
  const original = Math.random;
  Math.random = () => {
    throw new Error("Math.random called");
  };
  return () => {
    Math.random = original;
  };
}

function fixtureProvider(store: Map<string, string>, digests: string[]): CryptoProvider {
  return {
    randomBytes(byteCount: number): Uint8Array {
      const bytes = new Uint8Array(byteCount);
      for (let index = 0; index < byteCount; index += 1) {
        bytes[index] = (index * 17 + 3) & 0xff;
      }
      return bytes;
    },
    async sha256Hex(value: string): Promise<string> {
      digests.push(value);
      return `hex:${value}`;
    },
    async secureGet(key: string): Promise<string | null> {
      return store.has(key) ? store.get(key)! : null;
    },
    async secureSet(key: string, value: string): Promise<void> {
      assert.match(key, /^[A-Za-z0-9._-]+$/);
      store.set(key, value);
    },
    async secureDelete(key: string): Promise<void> {
      store.delete(key);
    },
  };
}

test("lock and unlock round trip keeps plaintext out of the async-storage copy", async () => {
  const restore = installFailingMathRandom();
  try {
    const store = new Map<string, string>();
    const lock = createDeviceLock(fixtureProvider(store, []));
    const messages = [
      { id: "m1", text: "hello locked", originalText: "hola" },
      { id: "m2", text: "second line" },
    ];
    await lock.writeLockedTexts("chat-1", messages);
    const atRest = messagesForAsyncStorage({ "chat-1": messages }, new Set(["chat-1"]));
    const serialized = JSON.stringify(atRest);
    assert.equal(serialized.includes("hello locked"), false);
    assert.equal(serialized.includes("hola"), false);
    assert.equal(serialized.includes("second line"), false);
    assert.equal(atRest["chat-1"][0].text, "");
    assert.equal(atRest["chat-1"][0].originalText, undefined);

    const stored = await lock.readLockedTexts("chat-1");
    const unlocked = applyLockedTexts(atRest["chat-1"], stored);
    assert.equal(unlocked[0].text, "hello locked");
    assert.equal(unlocked[0].originalText, "hola");
    assert.equal(unlocked[1].text, "second line");

    await lock.deleteLockedTexts("chat-1");
    assert.equal(await lock.readLockedTexts("chat-1"), null);
    assert.equal(store.size, 0);
  } finally {
    restore();
  }
});

test("locked text round trips when it is larger than one secure-store item", async () => {
  const restore = installFailingMathRandom();
  try {
    const store = new Map<string, string>();
    const lock = createDeviceLock(fixtureProvider(store, []));
    const text = `é${"secret-phrase-".repeat(400)}`;
    await lock.writeLockedTexts("chat/odd id", [{ id: "m", text }]);
    const count = Number(store.get("zivr.lock.chat_odd_id.count"));
    assert.ok(count > 1);
    for (const [key, value] of store) {
      if (key.endsWith(".count")) continue;
      assert.ok(new TextEncoder().encode(value).byteLength <= 1600);
    }
    const stored = await lock.readLockedTexts("chat/odd id");
    assert.equal(stored?.m.text, text);
  } finally {
    restore();
  }
});

test("passcode salt comes from the provider and the hash is a single digest", async () => {
  const restore = installFailingMathRandom();
  try {
    const digests: string[] = [];
    const lock = createDeviceLock(fixtureProvider(new Map(), digests));
    const salt = await lock.createPasscodeSalt();
    assert.match(salt, /^[0-9a-f]{32}$/);
    const hash = await lock.hashPasscode("1234", salt);
    assert.deepEqual(digests, [`1234${salt}`]);
    assert.equal(hash, `hex:1234${salt}`);
    assert.equal(await lock.hashPasscode("1234", salt), hash);
    assert.notEqual(await lock.hashPasscode("1234", `${salt}x`), hash);
  } finally {
    restore();
  }
});

test("missing secure randomness fails closed", async () => {
  const restore = installFailingMathRandom();
  try {
    const broken = createDeviceLock({
      ...fixtureProvider(new Map(), []),
      randomBytes() {
        throw new Error("CSPRNG missing");
      },
    });
    await assert.rejects(broken.createPasscodeSalt(), /Secure randomness is unavailable/);

    const short = createDeviceLock({
      ...fixtureProvider(new Map(), []),
      randomBytes() {
        return new Uint8Array(0);
      },
    });
    await assert.rejects(short.createPasscodeSalt(), /Secure randomness is unavailable/);
  } finally {
    restore();
  }
});

test("legacy locked copies are not decrypted", () => {
  const ciphertext = `U2FsdGVkX1${"A".repeat(24)}`;
  assert.equal(isLegacyCryptoJsCiphertext(ciphertext), true);
  assert.equal(isLegacyCryptoJsCiphertext("hello"), false);

  const server = migrateLegacyDeviceLocks(
    [{ id: "s", name: "Server chat", isEncrypted: true, encryptionKey: "legacy-key", isServerChat: true, lastMessage: "hidden" }],
    { s: [{ id: "m", text: ciphertext, originalText: ciphertext }] },
  );
  assert.equal(server.changed, true);
  assert.equal(server.chats[0].encryptionKey, undefined);
  assert.equal(server.chats[0].isEncrypted, true);
  assert.deepEqual(server.messages.s, []);
  assert.deepEqual(server.noticeChatNames, ["Server chat"]);

  const local = migrateLegacyDeviceLocks(
    [{ id: "l", name: "Local chat", isEncrypted: true, encryptionKey: "legacy-key", isServerChat: false, lastMessage: "secret preview" }],
    { l: [{ id: "m", text: ciphertext, originalText: "plain original" }, { id: "keep", text: "still here" }] },
  );
  assert.equal(local.messages.l[0].text, LEGACY_LOCK_MESSAGE);
  assert.equal(local.messages.l[0].originalText, "plain original");
  assert.equal(local.messages.l[1].text, "still here");
  assert.equal(JSON.stringify(local).includes(ciphertext), false);
  assert.equal(local.chats[0].encryptionKey, undefined);

  const atRest = messagesForAsyncStorage(local.messages, new Set(["l"]));
  assert.equal(JSON.stringify(atRest).includes("still here"), false);
  const storedChats = chatsForAsyncStorage(local.chats);
  assert.equal(storedChats[0].lastMessage, LOCKED_ON_DEVICE_PREVIEW);
  assert.equal(storedChats[0].encryptionKey, undefined);

  const current = migrateLegacyDeviceLocks(
    [{ id: "n", name: "New", isEncrypted: true }],
    { n: [{ id: "m", text: "already locked the new way" }] },
  );
  assert.equal(current.changed, false);
  assert.equal(current.messages.n[0].text, "already locked the new way");
});

test("crypto module source does not call Math.random", () => {
  const source = readFileSync(path.join(mobileRoot, "utils", "crypto.ts"), "utf8");
  assert.equal(source.includes("Math.random"), false);
});

test("mobile package does not depend on a JavaScript crypto library", () => {
  const packageJson = JSON.parse(readFileSync(path.join(mobileRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const names = [
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.devDependencies ?? {}),
  ];
  for (const forbidden of FORBIDDEN_PACKAGES) {
    assert.equal(
      names.some((name) => name === forbidden || name.startsWith(forbidden)),
      false,
      `package.json still depends on ${forbidden}`,
    );
  }
  assert.equal(typeof packageJson.dependencies?.["expo-crypto"], "string");
  assert.equal(typeof packageJson.dependencies?.["expo-secure-store"], "string");

  const offenders: string[] = [];
  walk(mobileRoot, (file) => {
    const relative = path.relative(mobileRoot, file);
    if (relative === "utils/crypto.test.ts") return;
    if (relative.startsWith(`node_modules${path.sep}`)) return;
    const text = readFileSync(file, "utf8");
    for (const forbidden of FORBIDDEN_PACKAGES) {
      if (text.includes(forbidden)) offenders.push(`${relative} mentions ${forbidden}`);
    }
  });
  assert.deepEqual(offenders, []);

  const lockfile = readFileSync(path.join(repoRoot, "pnpm-lock.yaml"), "utf8");
  assert.equal(lockfile.includes("crypto-js"), false);
});

function walk(directory: string, visit: (file: string) => void): void {
  for (const entry of readdirSync(directory)) {
    if (entry === "node_modules" || entry === ".expo" || entry === "dist" || entry === "coverage") continue;
    const full = path.join(directory, entry);
    const info = statSync(full);
    if (info.isDirectory()) {
      walk(full, visit);
      continue;
    }
    if (entry.endsWith(".test.ts") || entry.endsWith(".test.tsx")) continue;
    if (!/\.(ts|tsx|js|jsx|json|md)$/.test(entry)) continue;
    visit(full);
  }
}
