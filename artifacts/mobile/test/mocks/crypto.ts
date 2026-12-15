export const LOCKED_ON_DEVICE_PREVIEW = "Locked on this device";
export const LEGACY_LOCK_NOTICE_TITLE = "Locked chats on this device";
export const LEGACY_LOCK_NOTICE_KEY = "@zivr_legacy_lock_notice_v1";
export const legacyLockNoticeBody = () => "";
export const createPasscodeSalt = async () => "salt";
export const hashPasscode = async () => "";
export const writeLockedTexts = async () => {};
export const readLockedTexts = async () => null;
export const deleteLockedTexts = async () => {};
export const messagesForAsyncStorage = (messages: unknown) => messages;
export const chatsForAsyncStorage = (chats: unknown) => chats;
export const applyLockedTexts = (messages: unknown) => messages;
export const migrateLegacyDeviceLocks = (chats: unknown, messages: unknown) => ({
  chats,
  messages,
  changed: false,
  noticeChatNames: [] as string[],
});
