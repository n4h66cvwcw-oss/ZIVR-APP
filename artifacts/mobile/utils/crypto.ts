/**
 * On-device chat lock.
 *
 * Every random byte, digest, and secure-store read or write for that lock
 * goes through `CryptoProvider`. The app uses `createOsProvider()` in this
 * file (expo-crypto + expo-secure-store). Swap that one function to change
 * the backend later. Callers should use the exported functions, not the OS
 * modules.
 *
 * Random bytes use expo-crypto `getRandomValues` (the OS generator). This
 * module does not call synchronous `getRandomBytes`: in this SDK that helper
 * substitutes an insecure generator while the remote debugger is attached.
 * If `getRandomValues` is missing or throws, salt creation throws.
 *
 * This Expo SDK's expo-crypto exposes OS digests and OS random bytes. It does
 * not expose AES, so locked message text is not run through a hand-rolled
 * cipher. Plaintext for a locked chat is kept out of AsyncStorage and stored
 * in expo-secure-store, which is the phone keystore (iOS Keychain, Android
 * Keystore). Items are stored WHEN_UNLOCKED_THIS_DEVICE_ONLY so they stay on
 * this phone.
 *
 * Passcodes are one SHA-256 over `passcode + salt`. expo-crypto has no
 * PBKDF2, scrypt, or Argon2. The hash only checks the on-device passcode
 * gate. It is not a key for message text. A short numeric passcode can be
 * guessed quickly if the hash is copied off the device. Message text for a
 * locked chat does not depend on that hash.
 *
 * The digest input matches the previous SHA-256(passcode + salt) hex digest,
 * so an existing passcode hash still verifies.
 */

export type CryptoProvider = {
  /** OS random bytes. Throw if the generator is missing. Never fall back. */
  randomBytes(byteCount: number): Uint8Array;
  /** Lowercase hex SHA-256 of a UTF-8 string. */
  sha256Hex(value: string): Promise<string>;
  secureGet(key: string): Promise<string | null>;
  secureSet(key: string, value: string): Promise<void>;
  secureDelete(key: string): Promise<void>;
};

export type LockableMessage = {
  id: string;
  text: string;
  originalText?: string;
};

export type LockableChat = {
  id: string;
  name: string;
  isEncrypted?: boolean;
  encryptionKey?: string;
  isServerChat?: boolean;
  lastMessage?: string;
};

export type LockedTextMap = Record<string, { text: string; originalText?: string }>;

export const LOCKED_ON_DEVICE_PREVIEW = "Locked on this device";

/** Shown in place of a local message whose old ciphertext cannot be opened. */
export const LEGACY_LOCK_MESSAGE =
  "This message was locked on this device by an older version and can't be opened here.";

export const LEGACY_LOCK_NOTICE_TITLE = "Locked chats on this device";

export const LEGACY_LOCK_NOTICE_KEY = "@zivr_legacy_lock_notice_v1";

/** Under the iOS SecureStore 2048-byte item limit. */
const SECURE_CHUNK_BYTES = 1600;

const SECURE_RANDOM_ERROR = "Secure randomness is unavailable";

export function legacyLockNoticeBody(chatNames: readonly string[]): string {
  const names = chatNames.length > 0 ? ` (${chatNames.join(", ")})` : "";
  return `Message text locked on this device by an older version can't be opened here${names}. Those local copies were removed. Chats saved on ZIVR will load the server copy the next time they sync.`;
}

/**
 * Old passphrase-AES ciphertext starts with the base64 of the OpenSSL
 * "Salted__" header. Used only to recognize local copies this build cannot
 * open. This does not decrypt them.
 */
export function isLegacyCryptoJsCiphertext(value: string | undefined | null): boolean {
  if (!value || value.length < 24) return false;
  return /^U2FsdGVkX1[A-Za-z0-9+/]+=*$/.test(value);
}

export function messagesForAsyncStorage<T extends LockableMessage>(
  messages: Record<string, T[]>,
  lockedChatIds: ReadonlySet<string>,
): Record<string, T[]> {
  const next: Record<string, T[]> = {};
  for (const [chatId, list] of Object.entries(messages)) {
    next[chatId] = lockedChatIds.has(chatId)
      ? list.map((message) => ({ ...message, text: "", originalText: undefined }))
      : list;
  }
  return next;
}

export function chatsForAsyncStorage<
  T extends { isEncrypted?: boolean; encryptionKey?: string; lastMessage?: string },
>(chats: T[]): T[] {
  return chats.map((chat) => {
    if (!chat.isEncrypted && chat.encryptionKey === undefined) return chat;
    const stored: T = { ...chat, encryptionKey: undefined };
    if (chat.isEncrypted) stored.lastMessage = LOCKED_ON_DEVICE_PREVIEW;
    return stored;
  });
}

export function applyLockedTexts<T extends LockableMessage>(
  messages: T[],
  stored: LockedTextMap | null,
): T[] {
  if (!stored) return messages;
  return messages.map((message) => {
    const saved = stored[message.id];
    if (!saved) return message;
    return { ...message, text: saved.text, originalText: saved.originalText };
  });
}

export function migrateLegacyDeviceLocks<C extends LockableChat, M extends LockableMessage>(
  chats: C[],
  messages: Record<string, M[]>,
): {
  chats: C[];
  messages: Record<string, M[]>;
  changed: boolean;
  noticeChatNames: string[];
} {
  let changed = false;
  const noticeChatNames: string[] = [];
  const nextMessages: Record<string, M[]> = { ...messages };

  const nextChats = chats.map((chat) => {
    const legacyLock = Boolean(chat.isEncrypted && chat.encryptionKey);
    if (!legacyLock && chat.encryptionKey === undefined) return chat;
    changed = true;
    const cleared = { ...chat, encryptionKey: undefined } as C;
    if (!legacyLock) return cleared;

    const list = messages[chat.id] ?? [];
    let replaced = false;
    const kept: M[] = [];
    for (const message of list) {
      const scrubbed = scrubLegacyMessage(message, Boolean(chat.isServerChat));
      if (scrubbed === null) {
        replaced = true;
        continue;
      }
      if (scrubbed !== message) replaced = true;
      kept.push(scrubbed);
    }
    if (replaced) {
      nextMessages[chat.id] = kept;
      noticeChatNames.push(chat.name);
    }
    return cleared;
  });

  return { chats: nextChats, messages: nextMessages, changed, noticeChatNames };
}

function scrubLegacyMessage<M extends LockableMessage>(message: M, serverChat: boolean): M | null {
  const textLegacy = isLegacyCryptoJsCiphertext(message.text);
  const originalLegacy = isLegacyCryptoJsCiphertext(message.originalText);
  if (!textLegacy && !originalLegacy) return message;
  if (serverChat) return null;
  return {
    ...message,
    text: textLegacy ? LEGACY_LOCK_MESSAGE : message.text,
    originalText: originalLegacy ? undefined : message.originalText,
  };
}

export function createDeviceLock(provider: CryptoProvider) {
  function requireRandomBytes(byteCount: number): Uint8Array {
    let bytes: Uint8Array;
    try {
      bytes = provider.randomBytes(byteCount);
    } catch (error) {
      throw new Error(SECURE_RANDOM_ERROR, { cause: error });
    }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== byteCount) {
      throw new Error(SECURE_RANDOM_ERROR);
    }
    return bytes;
  }

  return {
    async createPasscodeSalt(): Promise<string> {
      return bytesToHex(requireRandomBytes(16));
    },

    async hashPasscode(passcode: string, salt: string): Promise<string> {
      const digest = await provider.sha256Hex(passcode + salt);
      return digest.toLowerCase();
    },

    async writeLockedTexts(chatId: string, messages: readonly LockableMessage[]): Promise<void> {
      const blob: LockedTextMap = {};
      for (const message of messages) {
        blob[message.id] = message.originalText
          ? { text: message.text, originalText: message.originalText }
          : { text: message.text };
      }
      const chunks = chunkUtf8(JSON.stringify(blob), SECURE_CHUNK_BYTES);
      const previous = await readChunkCount(provider, chatId);
      for (let index = 0; index < chunks.length; index += 1) {
        await provider.secureSet(securePartKey(chatId, String(index)), chunks[index]);
      }
      await provider.secureSet(securePartKey(chatId, "count"), String(chunks.length));
      if (previous !== null && previous > chunks.length) {
        for (let index = chunks.length; index < previous; index += 1) {
          await provider.secureDelete(securePartKey(chatId, String(index)));
        }
      }
    },

    async readLockedTexts(chatId: string): Promise<LockedTextMap | null> {
      const count = await readChunkCount(provider, chatId);
      if (count === null) return null;
      let json = "";
      for (let index = 0; index < count; index += 1) {
        const part = await provider.secureGet(securePartKey(chatId, String(index)));
        if (part === null) {
          throw new Error("Locked chat text on this device could not be read");
        }
        json += part;
      }
      const parsed = JSON.parse(json) as LockedTextMap;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Locked chat text on this device could not be read");
      }
      return parsed;
    },

    async deleteLockedTexts(chatId: string): Promise<void> {
      const count = await readChunkCount(provider, chatId);
      if (count === null) return;
      for (let index = 0; index < count; index += 1) {
        await provider.secureDelete(securePartKey(chatId, String(index)));
      }
      await provider.secureDelete(securePartKey(chatId, "count"));
    },
  };
}

function createOsProvider(): CryptoProvider {
  return {
    randomBytes(byteCount: number): Uint8Array {
      const Crypto = loadExpoCrypto();
      if (typeof Crypto.getRandomValues !== "function") {
        throw new Error(SECURE_RANDOM_ERROR);
      }
      const bytes = new Uint8Array(byteCount);
      Crypto.getRandomValues(bytes);
      return bytes;
    },
    async sha256Hex(value: string): Promise<string> {
      const Crypto = loadExpoCrypto();
      return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value, {
        encoding: Crypto.CryptoEncoding.HEX,
      });
    },
    async secureGet(key: string): Promise<string | null> {
      return loadSecureStore().getItemAsync(key);
    },
    async secureSet(key: string, value: string): Promise<void> {
      const SecureStore = loadSecureStore();
      await SecureStore.setItemAsync(key, value, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
    },
    async secureDelete(key: string): Promise<void> {
      await loadSecureStore().deleteItemAsync(key);
    },
  };
}

function loadExpoCrypto(): typeof import("expo-crypto") {
  // Lazy so a fixture provider can be constructed in unit tests without the native module.
  return require("expo-crypto") as typeof import("expo-crypto");
}

function loadSecureStore(): typeof import("expo-secure-store") {
  return require("expo-secure-store") as typeof import("expo-secure-store");
}

const deviceLock = createDeviceLock(createOsProvider());

export const createPasscodeSalt = deviceLock.createPasscodeSalt;
export const hashPasscode = deviceLock.hashPasscode;
export const writeLockedTexts = deviceLock.writeLockedTexts;
export const readLockedTexts = deviceLock.readLockedTexts;
export const deleteLockedTexts = deviceLock.deleteLockedTexts;

function securePartKey(chatId: string, part: string): string {
  const safe = chatId.replace(/[^A-Za-z0-9._-]/g, "_");
  return `zivr.lock.${safe}.${part}`;
}

async function readChunkCount(provider: CryptoProvider, chatId: string): Promise<number | null> {
  const raw = await provider.secureGet(securePartKey(chatId, "count"));
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) {
    throw new Error("Locked chat text on this device could not be read");
  }
  return Number(raw);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function utf8Size(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function chunkUtf8(value: string, maxBytes: number): string[] {
  if (maxBytes < 4) throw new Error("Secure store chunk size is too small");
  const chunks: string[] = [];
  let current = "";
  let size = 0;
  for (const char of value) {
    const charSize = utf8Size(char);
    if (charSize > maxBytes) throw new Error("Secure store chunk size is too small");
    if (size + charSize > maxBytes && current) {
      chunks.push(current);
      current = char;
      size = charSize;
    } else {
      current += char;
      size += charSize;
    }
  }
  chunks.push(current);
  return chunks;
}
