import AsyncStorage from "@react-native-async-storage/async-storage";
import { scheduleLocalNotification } from "@/utils/notifications";
import {
  buildLiveMessageNotification,
  buildMissedMessageNotifications,
  type NotificationMessage,
} from "@/utils/notification-policy";
import { BETA_CHAT_ID, queueFeedbackSubmission } from "@/utils/betaFeedback";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  encryptMessage,
  decryptMessage,
  hashPasscode,
  generateEncryptionKey,
} from "@/utils/crypto";
import { Alert } from "react-native";
import { router } from "expo-router";
import {
  useServer,
  type MessageDelivery,
  type MessageReactionEvent,
  type ServerMessage,
  type ServerUser,
  type ServerCheckInBroadcast,
  type ServerCheckInGroup,
  type ServerCheckInReply,
} from "@/context/ServerContext";
import { useProfile } from "@/context/ProfileContext";
import {
  mergeCheckinBroadcasts,
  migrateLegacyCheckins,
  shouldMarkCheckinRepliesRead,
} from "@/utils/checkin-state";
import {
  applyReactionWrites,
  hasServerMessage,
  localFieldsFromServerMessage,
  reactionPostId,
  reactionsAfterFailedToggle,
  sameReactions,
  toggleReaction,
  type ReactionWrite,
} from "@/utils/message-reactions";
import {
  endMediaSend,
  imageMediaFromParts,
  serverSendDisposition,
  tryBeginMediaSend,
  type ServerImageMedia,
} from "@/utils/message-outbox";
import {
  imageAttachmentFromServerMedia,
  messagePreviewText,
  reviveCachedMessage,
  reviveChatListTime,
  timestampFromRecord,
} from "@/utils/message-time";

export type AudioAttachment = {
  uri: string;
  name: string;
  duration?: number;
  startTime?: number;
  endTime?: number;
};

export type ImageAttachment = {
  uri: string;
  width?: number;
  height?: number;
  security: "none" | "password" | "single-view" | "timed";
  password?: string;
  viewAfter?: number;
  viewedBy?: string[];
  /** Present only while a server send is being prepared. Never persisted. */
  base64?: string;
  mimeType?: string;
};

export type MessageFormatting = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontSize?: "sm" | "md" | "lg" | "xl";
  textColor?: string;
  backgroundGifUrl?: string;
};

export type MusicPlayMode = "once" | "loop" | "delayed";

export type MusicAttachment = {
  id: string;
  title: string;
  artist: string;
  genre: string;
  mood: string;
  colors: [string, string];
  emoji: string;
  duration: number;
  uri?: string;
  artworkUrl?: string;
  clipStart: number;
  clipEnd: number;
  playMode: MusicPlayMode;
  delaySeconds?: number;
};

export type SelfDestructConfig = {
  duration: number;
  shieldText?: string;
  shieldGifUrl?: string;
};

export type Message = {
  id: string;
  chatId: string;
  text: string;
  senderId: string;
  timestamp: number;
  audioAttachment?: AudioAttachment;
  imageAttachment?: ImageAttachment;
  musicAttachment?: MusicAttachment;
  formatting?: MessageFormatting;
  reactions?: Record<string, string[]>;
  /**
   * Sender's client id (`message:send` localId). Reaction fanout calls this `clientId`.
   * On the sending phone `id` stays this value; the other phone's `id` is the server uuid.
   */
  localId?: string;
  /** `vm_messages.id` learned from the send echo or a reaction payload. */
  serverMessageId?: string;
  read?: boolean;
  deliveredAt?: number;
  deleted?: boolean;
  editedAt?: number;
  selfDestruct?: SelfDestructConfig;
  /** Set when the message was auto-translated before sending */
  wasTranslated?: boolean;
  translatedTo?: string;
  /** The original text before auto-translation */
  originalText?: string;
  /** Image upload failed. The bubble stays so the sender can retry. */
  sendFailed?: boolean;
};

export type ChatSortMode =
  | "recent"
  | "unread"
  | "alphabetical"
  | "oldest"
  | "pinned-first";

export type Chat = {
  id: string;
  type: "direct" | "group" | "checkin";
  name: string;
  participantIds: string[];
  lastMessage?: string;
  lastMessageTime?: number;
  lastAudio?: AudioAttachment;
  createdAt: number;
  isPinned?: boolean;
  isMuted?: boolean;
  unreadCount?: number;
  avatar?: string;
  description?: string;
  isEncrypted?: boolean;
  encryptionKey?: string;
  passcodeHash?: string;
  passcodeSalt?: string;
  recoveryEmail?: string;
  passcodeHint?: string;
  isServerChat?: boolean;
  notificationSound?: string;
  readReceiptsEnabled?: boolean;
  typingEmoji?: string;
  /** Language code of the recipient — triggers auto-translate on send */
  recipientLanguage?: string;
};

export type CheckInGroup = {
  id: string;
  name: string;
  memberIds: string[];
  createdAt: number;
  anonymous: boolean;
  description?: string;
  creatorId?: string;
  memberCount?: number;
  isServerGroup?: boolean;
};

export type BroadcastDeadline = {
  timestamp: number;
  label: string;
};

export type CheckInBroadcast = {
  id: string;
  groupId: string;
  senderId: string;
  text: string;
  audioAttachment?: AudioAttachment;
  timestamp: number;
  replies: Record<string, CheckInReply[]>;
  privateSideChats: Record<string, Message[]>;
  deadline?: number;
  myReply?: string;
  isServerBroadcast?: boolean;
  progress?: { total: number; replied: number };
};

export type CheckInReply = {
  id: string;
  clientId?: string;
  memberId: string;
  text: string;
  audioAttachment?: AudioAttachment;
  timestamp: number;
  read?: boolean;
};

export type Contact = {
  id: string;
  name: string;
  phone?: string;
  avatar?: string;
  status?: string;
  lastSeen?: number;
  isOnline?: boolean;
  /** True when this contact is a registered ZIVR user. */
  hasApp?: boolean;
};

export type SearchFilter = {
  query?: string;
  startDate?: number;
  endDate?: number;
  startTime?: string;
  endTime?: string;
  chatId?: string;
  senderId?: string;
};

export type PdfExportStyle = "legal" | "business" | "personal";
export type PdfExportAppendix = {
  format: "summary" | "bullets";
  content: string;
  sourceTruncated?: boolean;
};
export type PdfExportPrivacy = {
  showParticipantNames?: boolean;
  excludedMessageIds?: string[];
};
export type PdfExportMessage = Pick<Message, "id" | "senderId" | "timestamp" | "text" | "audioAttachment" | "imageAttachment" | "deleted"> & {
  senderName?: string;
};
export type PdfExportOptions = {
  style?: PdfExportStyle;
  messages?: PdfExportMessage[];
  appendix?: PdfExportAppendix;
  scopeLabel?: string;
  sourceLabel?: string;
  privacy?: PdfExportPrivacy;
};

const STORAGE_KEYS = {
  CHATS: "@zivr_chats",
  MESSAGES: "@zivr_messages",
  CHECKIN_GROUPS: "@zivr_checkin_groups",
  BROADCASTS: "@zivr_broadcasts",
  CONTACTS: "@zivr_contacts",
  ME: "@zivr_me",
  SORT_MODE: "@zivr_sort_mode",
  PENDING_CHECKINS: "@zivr_pending_checkins",
};
const scopedStorageKey = (key: string, userId: string | null) => userId ? `${key}:${userId}` : key;

const SIMULATE_REPLIES = [
  "All good on my end! 👍",
  "Checked in ✓",
  "Here! Everything's fine",
  "Will update you shortly",
  "Running a bit late but on it 🏃",
  "Present and accounted for 👋",
  "Doing great, thanks for checking!",
  "All good here!",
  "On it! 🔥",
  "Just saw this — I'm good",
  "Yes, still on track",
  "👍 Got it!",
  "Confirmed ✓",
  "I'm in!",
  "Copy that 📋",
  "Good here, no issues",
  "Solid, thanks for checking in",
  "Yep, all systems go 🚀",
];

const NOW = Date.now();
const SEED_GROUP_ID = "seed-rcv-group-1";
const SEED_BROADCAST_ID = "seed-rcv-broadcast-1";

const SEED_RECEIVED_GROUP: CheckInGroup = {
  id: SEED_GROUP_ID,
  name: "Weekend Warriors",
  memberIds: ["me", "c2", "c3", "c4"],
  createdAt: NOW - 86400000,
  anonymous: false,
  creatorId: "c1",
};

const SEED_RECEIVED_BROADCAST: CheckInBroadcast = {
  id: SEED_BROADCAST_ID,
  groupId: SEED_GROUP_ID,
  senderId: "c1",
  text: "Hey team! Quick check-in — what's everyone up to this weekend? Got a group hike planned 🏔️ Let me know if you're in or have other plans.",
  timestamp: NOW - 3600000,
  replies: {
    c2: [{ id: "seed-r1", memberId: "c2", text: "I'm in! Let's do it 🏔️", timestamp: NOW - 3400000, read: false }],
    c3: [{ id: "seed-r2", memberId: "c3", text: "Sounds amazing, count me in!", timestamp: NOW - 3000000, read: false }],
  },
  privateSideChats: {},
  myReply: undefined,
};

const SAMPLE_CONTACTS: Contact[] = [
  { id: "me", name: "You", isOnline: true, hasApp: true },
  {
    id: "c1",
    name: "Sarah Johnson",
    status: "Always up for an adventure",
    isOnline: true,
    lastSeen: Date.now() - 60000,
    hasApp: true,
  },
  {
    id: "c2",
    name: "Mike Chen",
    status: "Living life to the fullest",
    isOnline: false,
    lastSeen: Date.now() - 3600000,
    hasApp: true,
  },
  {
    id: "c3",
    name: "Emma Williams",
    status: "Coffee and code",
    isOnline: true,
    lastSeen: Date.now() - 120000,
    hasApp: true,
  },
  {
    id: "c4",
    name: "James Brown",
    status: "Making music every day",
    isOnline: false,
    lastSeen: Date.now() - 86400000,
    hasApp: true,
  },
  {
    id: "c5",
    name: "Lisa Martinez",
    status: "Spreading good vibes",
    isOnline: true,
    lastSeen: Date.now() - 300000,
    hasApp: true,
  },
  {
    id: "c6",
    name: "David Kim",
    status: "Building something great",
    isOnline: false,
    lastSeen: Date.now() - 7200000,
    hasApp: true,
  },
  {
    id: "c7",
    name: "Zoe Thompson",
    status: "Music is my therapy",
    isOnline: true,
    lastSeen: Date.now() - 30000,
    hasApp: true,
  },
  {
    id: "zivr-team",
    name: "ZIVR Team",
    status: "Reading your feedback 👀",
    isOnline: true,
    hasApp: true,
  },
];

const BETA_CHAT: Chat = {
  id: BETA_CHAT_ID,
  type: "direct",
  name: "ZIVR Beta Feedback",
  participantIds: ["me", "zivr-team"],
  createdAt: 0,
  isPinned: true,
  unreadCount: 0,
  description: "Send bugs, issues and feedback directly to the ZIVR team",
  lastMessage: "👋 Welcome to the ZIVR Beta! Send us any bugs or feedback here.",
  lastMessageTime: Date.now() - 500,
};

const BETA_WELCOME_MSG: Message = {
  id: "beta-welcome-msg-1",
  chatId: BETA_CHAT_ID,
  text: "👋 Welcome to the ZIVR Beta!\n\nThis is your direct line to the ZIVR team. Send us any bugs, issues, or feedback you find — we read every message and use your reports to make the app better.\n\nThank you for testing ZIVR! 🚀",
  senderId: "zivr-team",
  timestamp: Date.now() - 500,
  read: true,
};

interface MessagingContextValue {
  myId: string;
  contacts: Contact[];
  chats: Chat[];
  messages: Record<string, Message[]>;
  checkInGroups: CheckInGroup[];
  broadcasts: CheckInBroadcast[];
  sortMode: ChatSortMode;
  setSortMode: (mode: ChatSortMode) => Promise<void>;
  /** Register the chat currently on screen so incoming messages skip the unread increment. */
  setActiveChatId: (id: string | null) => void;
  sendMessage: (chatId: string, text: string, audio?: AudioAttachment, image?: ImageAttachment, formatting?: MessageFormatting, music?: MusicAttachment, selfDestruct?: SelfDestructConfig) => Promise<boolean>;
  /** Resend a photo whose upload failed. Ignored while another upload is in flight. */
  retryMessage: (chatId: string, messageId: string) => Promise<void>;
  markImageViewed: (chatId: string, messageId: string) => Promise<void>;
  /** Pull durable server history, including images, into the open chat. */
  syncServerChat: (chatId: string) => Promise<void>;
  createDirectChat: (contactId: string) => Promise<string>;
  createServerDirectChat: (serverUser: ServerUser) => Promise<{ chatId: string; approval?: "pending" | "blocked"; error?: string }>;
  createGroupChat: (name: string, participantIds: string[], description?: string) => Promise<string>;
  createCheckInGroup: (name: string, memberIds: string[], anonymous?: boolean) => Promise<string>;
  sendBroadcast: (groupId: string, text: string, audio?: AudioAttachment) => Promise<string>;
  replyToBroadcast: (broadcastId: string, text: string, audio?: AudioAttachment) => Promise<void>;
  replyToReceivedBroadcast: (broadcastId: string, text: string) => Promise<void>;
  sendPrivateSideChat: (broadcastId: string, memberId: string, text: string, audio?: AudioAttachment) => Promise<void>;
  markBroadcastRepliesRead: (broadcastId: string) => Promise<void>;
  getReceivedBroadcasts: () => Array<{ broadcast: CheckInBroadcast; group: CheckInGroup; sender: Contact | undefined }>;
  getBroadcastReplyStats: (broadcastId: string) => { total: number; replied: number; pending: string[] };
  editMessage: (chatId: string, messageId: string, newText: string) => Promise<void>;
  addReaction: (chatId: string, messageId: string, emoji: string) => Promise<void>;
  markChatRead: (chatId: string) => Promise<void>;
  deleteChat: (chatId: string) => Promise<void>;
  deleteMessage: (chatId: string, messageId: string) => Promise<void>;
  pinChat: (chatId: string) => Promise<void>;
  muteChat: (chatId: string) => Promise<void>;
  setNotificationSound: (chatId: string, sound: string) => Promise<void>;
  setReadReceiptsEnabled: (chatId: string, enabled: boolean) => Promise<void>;
  setChatTypingEmoji: (chatId: string, emoji: string) => Promise<void>;
  setChatRecipientLanguage: (chatId: string, lang: string | undefined) => Promise<void>;
  addMemberToCheckIn: (groupId: string, memberId: string) => Promise<void>;
  removeMemberFromCheckIn: (groupId: string, memberId: string) => Promise<void>;
  getContactById: (id: string) => Contact | undefined;
  updateContacts: (contacts: Contact[]) => Promise<void>;
  getChatMessages: (chatId: string) => Message[];
  /** Replace a chat's messages wholesale (e.g. cloud-backup restore) and persist. */
  replaceChatMessages: (chatId: string, msgs: Message[]) => Promise<void>;
  getBroadcastsForGroup: (groupId: string) => CheckInBroadcast[];
  setChatPasscode: (chatId: string, passcode: string, recoveryEmail?: string, hint?: string) => Promise<void>;
  removeChatPasscode: (chatId: string) => Promise<void>;
  verifyChatPasscode: (chatId: string, passcode: string) => boolean;
  enableChatEncryption: (chatId: string) => Promise<string>;
  disableChatEncryption: (chatId: string) => Promise<void>;
  getDecryptedMessages: (chatId: string) => Message[];
  searchMessages: (filter: SearchFilter) => Array<Message & { chatName: string }>;
  generateChatPdfHtml: (chatId: string, options?: PdfExportOptions) => string;
}

const MessagingContext = createContext<MessagingContextValue | null>(null);

function genId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
}

function imageForLocalCache(image: ImageAttachment): ImageAttachment {
  if (!image.base64 && !image.mimeType) return image;
  const cached: ImageAttachment = { ...image };
  delete cached.base64;
  delete cached.mimeType;
  return cached;
}

/** Server row → local message, keeping reaction ids and the image data URL. */
function inboundMessageFromServer(msg: ServerMessage, fallbackNow = false): Message {
  const parsed = timestampFromRecord(msg);
  const timestamp = Number.isFinite(parsed) && parsed > 0 ? parsed : (fallbackNow ? Date.now() : 0);
  const base = localFieldsFromServerMessage({
    id: msg.id,
    chatId: msg.chatId,
    text: typeof msg.text === "string" ? msg.text : "",
    senderId: msg.senderId,
    createdAt: Number.isFinite(timestamp) ? timestamp : 0,
    localId: msg.localId,
    clientId: msg.clientId,
    reactions: msg.reactions,
  });
  const imageAttachment = imageAttachmentFromServerMedia(msg.media);
  return imageAttachment ? { ...base, imageAttachment } : base;
}

function inboundPreview(msg: ServerMessage, message: Message): { preview: string; timestamp: number } {
  const preview = messagePreviewText(message);
  return {
    preview: preview || (typeof msg.text === "string" ? msg.text : ""),
    timestamp: message.timestamp,
  };
}

function fromServerCheckinGroup(group: ServerCheckInGroup): CheckInGroup {
  return {
    id: group.id,
    name: group.name,
    description: group.description ?? undefined,
    memberIds: group.memberIds,
    memberCount: group.memberCount,
    createdAt: group.createdAt,
    anonymous: group.anonymous,
    creatorId: group.creatorId,
    isServerGroup: true,
  };
}

function fromServerCheckinBroadcast(
  broadcast: ServerCheckInBroadcast,
  currentUserId: string,
): CheckInBroadcast {
  const ownReplies = broadcast.replies[currentUserId] ?? [];
  return {
    id: broadcast.id,
    groupId: broadcast.groupId,
    senderId: broadcast.senderId,
    text: broadcast.text,
    audioAttachment: broadcast.audioAttachment as AudioAttachment | undefined,
    timestamp: broadcast.timestamp,
    deadline: broadcast.deadline,
    replies: broadcast.replies as Record<string, CheckInReply[]>,
    privateSideChats: {},
    myReply: ownReplies[ownReplies.length - 1]?.text,
    isServerBroadcast: true,
    progress: broadcast.progress,
  };
}

export function MessagingProvider({ children }: { children: React.ReactNode }) {
  const {
    serverUserId,
    onNewMessage,
    sendServerMessage,
    postMessageReaction,
    onMessageReaction,
    fetchMessages,
    getOrCreateDirectChat,
    onReadReceipt,
    fetchUserChats,
    translateMessage,
    onMessageBlocked,
    onContactRequest,
    fetchCheckInGroups,
    fetchCheckInBroadcasts,
    markCheckInBroadcastsRead,
    createCheckInGroup: createServerCheckInGroup,
    sendCheckinBroadcast,
    replyToCheckin,
    onCheckinBroadcast,
    onCheckinReply,
    onCheckinProgress,
  } = useServer();
  const { profile } = useProfile();
  const myId = serverUserId ?? "me";
  const [contacts, setContactsState] = useState<Contact[]>(SAMPLE_CONTACTS);
  const [chats, setChats] = useState<Chat[]>([]);
  const [messages, setMessages] = useState<Record<string, Message[]>>({});
  const [checkInGroups, setCheckInGroups] = useState<CheckInGroup[]>([]);
  const [broadcasts, setBroadcasts] = useState<CheckInBroadcast[]>([]);
  const [sortMode, setSortModeState] = useState<ChatSortMode>("recent");

  const sentLocalIds = useRef<Set<string>>(new Set());
  // localId -> server uuid, filled when the message:new echo arrives before state does.
  const serverIdsByLocalId = useRef<Map<string, string>>(new Map());
  // Blocks a second photo send until the in-flight upload settles.
  const imageUploadGate = useRef({ busy: false });
  // Bytes for a failed photo, kept off the message cache so retry can resubmit.
  const failedMediaRef = useRef<Map<string, ServerImageMedia>>(new Map());
  // localId -> server createdAt, when the echo arrives before the optimistic row is saved.
  const pendingEchoTimestamps = useRef<Map<string, number>>(new Map());
  const pendingReactionWrites = useRef<ReactionWrite[]>([]);
  const refreshServerReactionsRef = useRef<(chatId: string) => void>(() => {});
  // Synchronous guard: message IDs that have already been dispatched into state.
  // Updated atomically at the top of the onNewMessage handler so that two
  // rapid deliveries of the same server ID (e.g. socket auto-reconnect +
  // missed_messages replay arriving before a re-render) are both caught even
  // before React has had a chance to commit and run effects.
  const seenMessageIds = useRef<Set<string>>(new Set());
  // Messages that arrive before AsyncStorage hydration completes are buffered
  // here and replayed once hydration finishes, preventing a race where a
  // setMessages(loadedSnapshot) call would silently overwrite them.
  const hydrationComplete = useRef(false);
  const preHydrationBuffer = useRef<Array<{ msg: ServerMessage; delivery: MessageDelivery }>>([]);
  const chatsRef = useRef(chats);
  const messagesRef = useRef(messages);
  const broadcastsRef = useRef(broadcasts);
  const readInFlightRef = useRef<Set<string>>(new Set());
  const missedNotificationMessages = useRef<NotificationMessage[]>([]);
  const missedNotificationFlushScheduled = useRef(false);
  useEffect(() => { chatsRef.current = chats; }, [chats]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  useEffect(() => { broadcastsRef.current = broadcasts; }, [broadcasts]);

  // Always-current server user id without stale closure captures.
  const serverUserIdRef = useRef(serverUserId);
  useEffect(() => { serverUserIdRef.current = serverUserId; }, [serverUserId]);
  const checkinIdentityRef = useRef<string | null>(serverUserId);
  const checkinCacheHydratedRef = useRef<Promise<void>>(Promise.resolve());
  const pendingCheckinsRef = useRef<Record<string, string>>({});
  const reconciledClientIdsRef = useRef<Set<string>>(new Set());

  // The root layout seeds this from the verified route before socket startup,
  // while the chat screen keeps it current during in-app navigation.
  const activeChatIdRef = useRef<string | null>(null);
  const setActiveChatId = useCallback((id: string | null) => {
    activeChatIdRef.current = id;
    if (id) refreshServerReactionsRef.current(id);
  }, []);

  useEffect(() => {
    loadData();
  }, []);

  // Never let a previous account's check-in snapshot survive an identity
  // switch. The server-scoped cache is only hydrated for the active account.
  useEffect(() => {
    checkinIdentityRef.current = serverUserId;
    pendingCheckinsRef.current = {};
    reconciledClientIdsRef.current.clear();
    setCheckInGroups([]);
    setBroadcasts([]);
    if (!serverUserId) return;
    let cancelled = false;
    const scopedGroupsKey = scopedStorageKey(STORAGE_KEYS.CHECKIN_GROUPS, serverUserId);
    const scopedBroadcastsKey = scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserId);
    const migrationMarkerKey = `${STORAGE_KEYS.CHECKIN_GROUPS}:migrated:${serverUserId}`;
    const hydrateCache = (async () => {
      const marker = await AsyncStorage.getItem(migrationMarkerKey);
      if (!marker) {
        // Safe ownership rule: only records already marked server-backed and
        // explicitly owned by this identity may move; all legacy/local data
        // stays in the old unscoped cache and is never uploaded.
        const [legacyGroupsRaw, legacyBroadcastsRaw, scopedGroupsRaw, scopedBroadcastsRaw] =
          await Promise.all([
            AsyncStorage.getItem(STORAGE_KEYS.CHECKIN_GROUPS),
            AsyncStorage.getItem(STORAGE_KEYS.BROADCASTS),
            AsyncStorage.getItem(scopedGroupsKey),
            AsyncStorage.getItem(scopedBroadcastsKey),
          ]);
        try {
          const legacyGroups = legacyGroupsRaw ? JSON.parse(legacyGroupsRaw) as CheckInGroup[] : [];
          const legacyBroadcasts = legacyBroadcastsRaw ? JSON.parse(legacyBroadcastsRaw) as CheckInBroadcast[] : [];
          const migration = migrateLegacyCheckins(legacyGroups, legacyBroadcasts, serverUserId);
          const scopedGroups = scopedGroupsRaw ? JSON.parse(scopedGroupsRaw) as CheckInGroup[] : [];
          const scopedBroadcasts = scopedBroadcastsRaw ? JSON.parse(scopedBroadcastsRaw) as CheckInBroadcast[] : [];
          await Promise.all([
            AsyncStorage.setItem(scopedGroupsKey, JSON.stringify([...scopedGroups, ...migration.groups])),
            AsyncStorage.setItem(scopedBroadcastsKey, JSON.stringify(mergeCheckinBroadcasts(scopedBroadcasts, migration.broadcasts))),
          ]);
        } catch {
          // Corrupt legacy data remains untouched and cannot be attributed.
        }
        await AsyncStorage.setItem(migrationMarkerKey, "1");
      }
      return Promise.all([
        AsyncStorage.getItem(scopedGroupsKey),
        AsyncStorage.getItem(scopedBroadcastsKey),
        AsyncStorage.getItem(scopedStorageKey(STORAGE_KEYS.PENDING_CHECKINS, serverUserId)),
      ]);
    })();
    checkinCacheHydratedRef.current = hydrateCache.then(() => {});
    hydrateCache.then(([groupsRaw, broadcastsRaw, pendingRaw]) => {
      if (cancelled) return;
      try {
        if (groupsRaw) setCheckInGroups(JSON.parse(groupsRaw) as CheckInGroup[]);
        if (broadcastsRaw) setBroadcasts(JSON.parse(broadcastsRaw) as CheckInBroadcast[]);
        if (pendingRaw) {
          const pending = JSON.parse(pendingRaw) as Record<string, string>;
          pendingCheckinsRef.current = Object.fromEntries(
            Object.entries(pending).filter(([, clientId]) => !reconciledClientIdsRef.current.has(clientId)),
          );
        }
      } catch {
        // A corrupt cache is ignored; the server snapshot remains authoritative.
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [serverUserId]);

  const pendingOperationClientId = useCallback((operation: string): string => {
    const existing = pendingCheckinsRef.current[operation];
    if (existing) return existing;
    const clientId = genId();
    pendingCheckinsRef.current[operation] = clientId;
    const userId = serverUserIdRef.current;
    if (userId) {
      AsyncStorage.setItem(
        scopedStorageKey(STORAGE_KEYS.PENDING_CHECKINS, userId),
        JSON.stringify(pendingCheckinsRef.current),
      ).catch(() => {});
    }
    return clientId;
  }, []);

  const clearPendingOperation = useCallback((operation: string) => {
    delete pendingCheckinsRef.current[operation];
    const userId = serverUserIdRef.current;
    if (userId) {
      AsyncStorage.setItem(
        scopedStorageKey(STORAGE_KEYS.PENDING_CHECKINS, userId),
        JSON.stringify(pendingCheckinsRef.current),
      ).catch(() => {});
    }
  }, []);

  const reconcilePendingClientIds = useCallback((clientIds: Array<string | undefined>) => {
    const ids = new Set(clientIds.filter((id): id is string => Boolean(id)));
    if (!ids.size) return;
    ids.forEach((id) => reconciledClientIdsRef.current.add(id));
    let changed = false;
    for (const [operation, clientId] of Object.entries(pendingCheckinsRef.current)) {
      if (!ids.has(clientId)) continue;
      delete pendingCheckinsRef.current[operation];
      changed = true;
    }
    if (changed && serverUserIdRef.current) {
      AsyncStorage.setItem(
        scopedStorageKey(STORAGE_KEYS.PENDING_CHECKINS, serverUserIdRef.current),
        JSON.stringify(pendingCheckinsRef.current),
      ).catch(() => {});
    }
  }, []);

  function reactionWritesForKnownMessage(msg: ServerMessage): ReactionWrite[] {
    const clientId = msg.localId ?? msg.clientId;
    if (clientId) {
      return [{
        kind: "link",
        chatId: msg.chatId,
        localId: clientId,
        serverId: msg.id,
        reactions: msg.reactions,
      }];
    }
    if (!msg.reactions) return [];
    return [{ kind: "snapshot", chatId: msg.chatId, messageId: msg.id, reactions: msg.reactions }];
  }

  function commitReactionWrites(writes: ReactionWrite[]) {
    if (!writes.length) return;
    const next = applyReactionWrites(messagesRef.current, writes);
    if (next === messagesRef.current) return;
    messagesRef.current = next;
    setMessages(next);
    AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(next)).catch(() => {});
  }

  function queueOrCommitReactionWrites(writes: ReactionWrite[]) {
    if (!writes.length) return;
    if (!hydrationComplete.current) {
      pendingReactionWrites.current.push(...writes);
      return;
    }
    commitReactionWrites(writes);
  }

  function clearSendFailure(chatId: string, localId: string) {
    const list = messagesRef.current[chatId];
    if (!list) return;
    let changed = false;
    const updatedList = list.map((message) => {
      const matches = message.id === localId || message.localId === localId;
      if (!matches || !message.sendFailed) return message;
      changed = true;
      failedMediaRef.current.delete(message.id);
      return { ...message, sendFailed: undefined };
    });
    if (!changed) return;
    const updated = { ...messagesRef.current, [chatId]: updatedList };
    messagesRef.current = updated;
    setMessages(updated);
    AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated)).catch(() => {});
  }

  function adoptServerTimestamp(msg: ServerMessage) {
    const ts = timestampFromRecord(msg);
    const clientId = msg.localId ?? msg.clientId;
    if (!(Number.isFinite(ts) && ts > 0)) return;
    if (clientId) pendingEchoTimestamps.current.set(clientId, ts);
    const list = messagesRef.current[msg.chatId];
    if (!list?.length) return;
    let changed = false;
    const next = list.map((message) => {
      const matches = message.id === msg.id
        || message.serverMessageId === msg.id
        || (!!clientId && (message.id === clientId || message.localId === clientId));
      if (!matches) return message;
      const local = timestampFromRecord(message);
      if (Number.isFinite(local) && local > 0) return message;
      changed = true;
      return { ...message, timestamp: ts };
    });
    if (!changed) return;
    const updated = { ...messagesRef.current, [msg.chatId]: next };
    messagesRef.current = updated;
    setMessages(updated);
    AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated)).catch(() => {});
    setChats((prev) => {
      const chatsNext = prev.map((chat) => {
        if (chat.id !== msg.chatId) return chat;
        const current = timestampFromRecord({ timestamp: chat.lastMessageTime });
        if (Number.isFinite(current) && current >= ts) return chat;
        return { ...chat, lastMessageTime: ts };
      });
      AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(chatsNext)).catch(() => {});
      return chatsNext;
    });
  }

  useEffect(() => {
    const unsub = onNewMessage((msg, delivery: MessageDelivery = "live") => {
      const clientId = msg.localId ?? msg.clientId;
      const isOwnEcho = Boolean(clientId && sentLocalIds.current.has(clientId));
      if (isOwnEcho && clientId) {
        sentLocalIds.current.delete(clientId);
        serverIdsByLocalId.current.set(clientId, msg.id);
        clearSendFailure(msg.chatId, clientId);
      }
      // The sender's copy keeps the localId as `id`. The echo, a later replay,
      // and a reaction fanout all have to land on that row instead of inserting
      // a second bubble with the server uuid.
      if (isOwnEcho || hasServerMessage(messagesRef.current, msg.chatId, msg.id, clientId)) {
        seenMessageIds.current.add(msg.id);
        adoptServerTimestamp(msg);
        queueOrCommitReactionWrites(reactionWritesForKnownMessage(msg));
        return;
      }
      // If storage hydration hasn't finished yet, buffer the message so that
      // the upcoming setMessages(loadedSnapshot) call cannot silently overwrite
      // it. The buffer is drained synchronously at the end of loadData().
      if (!hydrationComplete.current) {
        if (msg.reactions && seenMessageIds.current.has(msg.id)) {
          queueOrCommitReactionWrites(reactionWritesForKnownMessage(msg));
          return;
        }
        preHydrationBuffer.current.push({ msg, delivery });
        return;
      }
      // Atomically mark this server ID as seen. If it was already in the set
      // (e.g. both socket auto-reconnect and missed_messages replay delivered it
      // before the next render), bail out immediately so neither setMessages nor
      // setChats run a second time. A replay that includes reactions still applies them.
      if (seenMessageIds.current.has(msg.id)) {
        queueOrCommitReactionWrites(reactionWritesForKnownMessage(msg));
        return;
      }
      seenMessageIds.current.add(msg.id);
      const chatId = msg.chatId;
      const newMsg: Message = inboundMessageFromServer(msg, true);
      const { preview, timestamp } = inboundPreview(msg, newMsg);
      setMessages((prev) => {
        const existing = prev[chatId] || [];
        if (existing.some((m) => m.id === msg.id)) return prev;
        const updated = { ...prev, [chatId]: [...existing, newMsg] };
        AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated)).catch(() => {});
        return updated;
      });

      if (delivery === "missed") {
        missedNotificationMessages.current.push({
          chatId,
          senderId: msg.senderId,
          senderName: msg.senderName,
          text: preview,
        });

        if (!missedNotificationFlushScheduled.current) {
          missedNotificationFlushScheduled.current = true;
          Promise.resolve().then(() => {
            missedNotificationFlushScheduled.current = false;
            const pending = missedNotificationMessages.current;
            missedNotificationMessages.current = [];
            const requests = buildMissedMessageNotifications(pending, chatsRef.current);
            requests.forEach((request) => {
              scheduleLocalNotification(request.title, request.body, request.sound).catch(() => {});
            });
          });
        }
      }

      setChats((prev) => {
        const chat = prev.find((c) => c.id === chatId);
        if (delivery === "live") {
          const request = buildLiveMessageNotification({
            chatId,
            senderId: msg.senderId,
            senderName: msg.senderName,
            text: preview,
          }, chat);
          if (request) {
            scheduleLocalNotification(request.title, request.body, request.sound).catch(() => {});
          }
        }
        // Messages the current user sent, and messages in the currently open
        // chat, should not increment the unread badge. The chat screen's own
        // markChatRead effect handles clearing any residual count when the user
        // enters a chat, so we only need to guard the increment here.
        const isOwnMessage = !!serverUserIdRef.current && msg.senderId === serverUserIdRef.current;
        const isActiveChat = activeChatIdRef.current === chatId;
        const shouldCount = !isOwnMessage && !isActiveChat;
        if (!chat) {
          const placeholder: Chat = {
            id: chatId,
            type: "direct",
            name: msg.senderName || "Unknown",
            participantIds: [msg.senderId],
            createdAt: timestamp,
            unreadCount: shouldCount ? 1 : 0,
            lastMessage: preview,
            lastMessageTime: timestamp,
            isServerChat: true,
          };
          const updated = [placeholder, ...prev];
          AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(updated)).catch(() => {});
          return updated;
        }
        const updated = prev.map((c) =>
          c.id === chatId
            ? {
                ...c,
                lastMessage: preview,
                lastMessageTime: timestamp,
                unreadCount: shouldCount ? (c.unreadCount || 0) + 1 : (c.unreadCount || 0),
              }
            : c
        );
        AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    });
    return unsub;
  }, [onNewMessage]);

  useEffect(() => {
    const unsub = onMessageReaction((event: MessageReactionEvent) => {
      queueOrCommitReactionWrites([{
        kind: "snapshot",
        chatId: event.chatId,
        messageId: event.messageId,
        clientId: event.clientId,
        reactions: event.reactions,
      }]);
    });
    return unsub;
  }, [onMessageReaction]);

  useEffect(() => {
    refreshServerReactionsRef.current = (chatId: string) => {
      const chat = chatsRef.current.find((item) => item.id === chatId);
      if (!chat?.isServerChat) return;
      void fetchMessages(chatId).then((remote) => {
        if (activeChatIdRef.current !== chatId || remote.length === 0) return;
        const writes: ReactionWrite[] = [];
        for (const msg of remote) {
          if (!msg.reactions) continue;
          writes.push({
            kind: "snapshot",
            chatId,
            messageId: msg.id,
            clientId: msg.clientId ?? msg.localId,
            reactions: msg.reactions,
          });
        }
        commitReactionWrites(writes);
      }).catch(() => {});
    };
  }, [fetchMessages]);

  // Surface parental contact-approval blocks: a message the server refused to
  // deliver is removed from local state (it was added optimistically) and the
  // child sees a "waiting for parent approval" (or blocked) alert.
  useEffect(() => {
    const unsub = onMessageBlocked((data) => {
      const { chatId, localId } = data;
      if (localId) {
        sentLocalIds.current.delete(localId);
        setMessages((prev) => {
          const chatMsgs = prev[chatId] || [];
          const filtered = chatMsgs.filter((m) => m.id !== localId);
          if (filtered.length === chatMsgs.length) return prev;
          const updated = { ...prev, [chatId]: filtered };
          AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated)).catch(() => {});
          // Revert the chat's last-message preview to the last delivered message
          setChats((prevChats) => {
            const last = filtered[filtered.length - 1];
            const updatedChats = prevChats.map((c) =>
              c.id === chatId
                ? { ...c, lastMessage: last?.text ?? "", lastMessageTime: last?.timestamp }
                : c
            );
            AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(updatedChats)).catch(() => {});
            return updatedChats;
          });
          return updated;
        });
      }
      Alert.alert(
        data.status === "blocked"
          ? "Contact blocked"
          : data.status === "group_limit"
            ? "Group unavailable"
            : "Waiting for parent approval",
        data.message
      );
    });
    return unsub;
  }, [onMessageBlocked]);

  // In-app parent notification: a child tried to chat with someone new
  useEffect(() => {
    const unsub = onContactRequest((data) => {
      Alert.alert(
        "New contact request",
        `${data.childName} wants to chat with ${data.contactName}. Review the request in Parental Controls.`
      );
    });
    return unsub;
  }, [onContactRequest]);

  useEffect(() => {
    if (!serverUserId) return;
    fetchUserChats(serverUserId).then((serverChats) => {
      if (!serverChats.length) return;
      setChats((prev) => {
        const merged = [...prev];
        let changed = false;
        for (const sc of serverChats) {
          const serverTime = sc.lastMessageAt && sc.lastMessageAt > 0 ? sc.lastMessageAt : 0;
          const existingIndex = merged.findIndex((c) => c.id === sc.id);
          if (existingIndex >= 0) {
            const current = merged[existingIndex];
            if (!current || !(serverTime > (current.lastMessageTime ?? 0))) continue;
            merged[existingIndex] = {
              ...current,
              lastMessageTime: serverTime,
              lastMessage: sc.lastMessage?.trim() ? sc.lastMessage : "📷 Photo",
            };
            changed = true;
            continue;
          }
          const members = sc.members ?? [];
          const otherMembers = members.filter((m) => m.id !== serverUserId);
          const chatName =
            sc.type === "direct"
              ? (otherMembers[0]?.displayName ?? sc.name ?? "Chat")
              : (sc.name ?? "Group");
          merged.push({
            id: sc.id,
            type: sc.type,
            name: chatName,
            participantIds: members.map((m) => m.id),
            createdAt: serverTime || Date.now(),
            unreadCount: 0,
            isServerChat: true,
            ...(serverTime ? {
              lastMessageTime: serverTime,
              lastMessage: sc.lastMessage?.trim() ? sc.lastMessage : "📷 Photo",
            } : {}),
          });
          changed = true;
        }
        if (!changed) return prev;
        AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(merged)).catch(() => {});
        return merged;
      });
    }).catch(() => {});
  }, [serverUserId, fetchUserChats]);

  // Server-backed check-ins replace the old local/simulated path for
  // authenticated accounts. AsyncStorage remains a cache for offline launch,
  // while REST and Socket.IO are the source of truth whenever available.
  useEffect(() => {
    if (!serverUserId) return;
    let cancelled = false;
    checkinCacheHydratedRef.current.then(() => Promise.all([fetchCheckInGroups(), fetchCheckInBroadcasts()])).then(([groupsResult, broadcastsResult]) => {
      if (cancelled) return;
      if (groupsResult.ok) {
        setCheckInGroups((previous) => {
          const localOnly = previous.filter((item) => !item.isServerGroup);
          const nextGroups = [...groupsResult.data.map(fromServerCheckinGroup), ...localOnly];
          AsyncStorage.setItem(
            scopedStorageKey(STORAGE_KEYS.CHECKIN_GROUPS, serverUserId),
            JSON.stringify(nextGroups),
          ).catch(() => {});
          return nextGroups;
        });
      }
      if (broadcastsResult.ok) {
        setBroadcasts((previous) => {
          broadcastsResult.data.forEach((broadcast) => {
            reconcilePendingClientIds([
              broadcast.clientId,
              ...Object.values(broadcast.replies).flat().map((reply) => reply.clientId),
            ]);
          });
          const localOnly = previous.filter((item) => !item.isServerBroadcast);
          const nextBroadcasts = mergeCheckinBroadcasts(
            localOnly,
            broadcastsResult.data.map((broadcast) => fromServerCheckinBroadcast(broadcast, serverUserId)),
          );
          AsyncStorage.setItem(
            scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserId),
            JSON.stringify(nextBroadcasts),
          ).catch(() => {});
          return nextBroadcasts;
        });
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [serverUserId, fetchCheckInGroups, fetchCheckInBroadcasts, reconcilePendingClientIds]);

  useEffect(() => {
    if (!serverUserId) return;
    const unsubBroadcast = onCheckinBroadcast((serverBroadcast) => {
      reconcilePendingClientIds([
        serverBroadcast.clientId,
        ...Object.values(serverBroadcast.replies).flat().map((reply) => reply.clientId),
      ]);
      const incoming = fromServerCheckinBroadcast(serverBroadcast, serverUserId);
      setBroadcasts((previous) => {
        const updated = mergeCheckinBroadcasts(previous, [incoming]);
        AsyncStorage.setItem(scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserId), JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    });
    const unsubReply = onCheckinReply((reply: ServerCheckInReply) => {
      reconcilePendingClientIds([reply.clientId]);
      if (!reply.broadcastId) return;
      setBroadcasts((previous) => {
        const updated = previous.map((broadcast) => {
          if (broadcast.id !== reply.broadcastId) return broadcast;
          const existing = broadcast.replies[reply.memberId] ?? [];
          if (existing.some((item) => item.id === reply.id)) return broadcast;
          const nextReply: CheckInReply = {
            id: reply.id,
            clientId: reply.clientId,
            memberId: reply.memberId,
            text: reply.text,
            audioAttachment: reply.audioAttachment as AudioAttachment | undefined,
            timestamp: reply.timestamp,
            read: reply.read,
          };
          return {
            ...broadcast,
            replies: {
              ...broadcast.replies,
              [reply.memberId]: [...existing, nextReply].sort((a, b) => a.timestamp - b.timestamp),
            },
            myReply: reply.memberId === serverUserId ? reply.text : broadcast.myReply,
          };
        });
        AsyncStorage.setItem(scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserId), JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    });
    const unsubProgress = onCheckinProgress((progress) => {
      setBroadcasts((previous) => previous.map((broadcast) =>
        broadcast.id === progress.broadcastId
          ? {
              ...broadcast,
              progress: {
                total: Math.max(broadcast.progress?.total ?? 0, progress.total),
                replied: Math.max(broadcast.progress?.replied ?? 0, progress.replied),
              },
            }
          : broadcast
      ));
    });
    return () => {
      unsubBroadcast();
      unsubReply();
      unsubProgress();
    };
  }, [serverUserId, onCheckinBroadcast, onCheckinReply, onCheckinProgress, reconcilePendingClientIds]);

  useEffect(() => {
    const unsub = onReadReceipt((data) => {
      setMessages((prev) => {
        const chatMsgs = prev[data.chatId];
        if (!chatMsgs) return prev;
        const updated = {
          ...prev,
          [data.chatId]: chatMsgs.map((m) =>
            m.senderId === "me" || m.senderId === serverUserId
              ? { ...m, read: true, deliveredAt: data.readAt }
              : m
          ),
        };
        AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated)).catch(() => {});
        return updated;
      });
    });
    return unsub;
  }, [onReadReceipt, serverUserId]);

  async function loadData() {
    try {
      const [chatsStr, messagesStr, groupsStr, broadcastsStr, sortStr, contactsStr] =
        await Promise.all([
          AsyncStorage.getItem(STORAGE_KEYS.CHATS),
          AsyncStorage.getItem(STORAGE_KEYS.MESSAGES),
          AsyncStorage.getItem(STORAGE_KEYS.CHECKIN_GROUPS),
          AsyncStorage.getItem(STORAGE_KEYS.BROADCASTS),
          AsyncStorage.getItem(STORAGE_KEYS.SORT_MODE),
          AsyncStorage.getItem(STORAGE_KEYS.CONTACTS),
        ]);

      if (contactsStr) {
        const saved: Contact[] = JSON.parse(contactsStr);
        const hasMe = saved.some((c) => c.id === "me");
        setContactsState(hasMe ? saved : [SAMPLE_CONTACTS[0], ...saved]);
      }

      let hydratedChats: Chat[];
      if (chatsStr) {
        const loadedChats: Chat[] = JSON.parse(chatsStr);
        const hasBetaChat = loadedChats.some((c) => c.id === BETA_CHAT_ID);
        const finalChats = (hasBetaChat ? loadedChats : [BETA_CHAT, ...loadedChats]).map((chat) => {
          const lastMessageTime = reviveChatListTime(chat.lastMessageTime);
          return lastMessageTime === chat.lastMessageTime ? chat : { ...chat, lastMessageTime };
        });
        hydratedChats = finalChats;
        setChats(finalChats);
        if (!hasBetaChat) {
          await AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(finalChats));
        }
      } else {
        hydratedChats = [BETA_CHAT];
        setChats(hydratedChats);
        await AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(hydratedChats));
      }

      // Collect the persisted message snapshot; do NOT call setMessages yet —
      // we wait until after the buffer drain below so a single state update
      // includes any messages that arrived during AsyncStorage hydration.
      let finalMsgs: Record<string, Message[]>;
      if (messagesStr) {
        const loadedMsgs: Record<string, Message[]> = JSON.parse(messagesStr);
        for (const [chatId, list] of Object.entries(loadedMsgs)) {
          loadedMsgs[chatId] = list.map((item) => reviveCachedMessage(item));
        }
        if (!loadedMsgs[BETA_CHAT_ID]) {
          loadedMsgs[BETA_CHAT_ID] = [BETA_WELCOME_MSG];
          await AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(loadedMsgs));
        }
        finalMsgs = loadedMsgs;
      } else {
        finalMsgs = { [BETA_CHAT_ID]: [BETA_WELCOME_MSG] };
        await AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(finalMsgs));
      }

      if (!serverUserIdRef.current && groupsStr) {
        const loadedGroups: CheckInGroup[] = JSON.parse(groupsStr);
        const hasSeed = loadedGroups.some((g) => g.id === SEED_GROUP_ID);
        setCheckInGroups(hasSeed ? loadedGroups : [SEED_RECEIVED_GROUP, ...loadedGroups]);
        if (!hasSeed) {
          await AsyncStorage.setItem(STORAGE_KEYS.CHECKIN_GROUPS, JSON.stringify([SEED_RECEIVED_GROUP, ...loadedGroups]));
        }
      } else if (!serverUserIdRef.current) {
        setCheckInGroups([SEED_RECEIVED_GROUP]);
        await AsyncStorage.setItem(STORAGE_KEYS.CHECKIN_GROUPS, JSON.stringify([SEED_RECEIVED_GROUP]));
      }

      if (!serverUserIdRef.current && broadcastsStr) {
        const loadedBroadcasts: CheckInBroadcast[] = JSON.parse(broadcastsStr);
        const hasSeedBroadcast = loadedBroadcasts.some((b) => b.id === SEED_BROADCAST_ID);
        setBroadcasts(hasSeedBroadcast ? loadedBroadcasts : [SEED_RECEIVED_BROADCAST, ...loadedBroadcasts]);
        if (!hasSeedBroadcast) {
          await AsyncStorage.setItem(STORAGE_KEYS.BROADCASTS, JSON.stringify([SEED_RECEIVED_BROADCAST, ...loadedBroadcasts]));
        }
      } else if (!serverUserIdRef.current) {
        setBroadcasts([SEED_RECEIVED_BROADCAST]);
        await AsyncStorage.setItem(STORAGE_KEYS.BROADCASTS, JSON.stringify([SEED_RECEIVED_BROADCAST]));
      }

      if (sortStr) setSortModeState(sortStr as ChatSortMode);

      // ── Finalize message state (synchronous from here to the end) ──────────
      // 1. Populate seenMessageIds from everything already persisted so that
      //    replays of those messages are silently ignored going forward.
      Object.values(finalMsgs).forEach((msgs) =>
        msgs.forEach((m) => seenMessageIds.current.add(m.id))
      );

      // 2. Drain messages that arrived while we were awaiting AsyncStorage.
      //    Merge them into finalMsgs so the single setMessages call below
      //    includes both persisted and buffered messages.
      const buffered = preHydrationBuffer.current.splice(0);
      const bufferedForChats: ServerMessage[] = [];
      const bufferedMissedNotifications: NotificationMessage[] = [];
      for (const { msg, delivery } of buffered) {
        const clientId = msg.localId ?? msg.clientId;
        if (seenMessageIds.current.has(msg.id) || hasServerMessage(finalMsgs, msg.chatId, msg.id, clientId)) {
          seenMessageIds.current.add(msg.id);
          finalMsgs = applyReactionWrites(finalMsgs, reactionWritesForKnownMessage(msg));
          continue;
        }
        seenMessageIds.current.add(msg.id);
        const chatId = msg.chatId;
        const existing = finalMsgs[chatId] || [];
        const newMsg: Message = inboundMessageFromServer(msg, true);
        finalMsgs = { ...finalMsgs, [chatId]: [...existing, newMsg] };
        bufferedForChats.push(msg);
        if (delivery === "missed") {
          bufferedMissedNotifications.push({
            chatId,
            senderId: msg.senderId,
            senderName: msg.senderName,
            text: inboundPreview(msg, newMsg).preview,
          });
        }
      }

      // Use the just-hydrated snapshot directly. React refs still contain the
      // pre-hydration state until the next render, which could otherwise turn
      // muted or silent replay notifications into default notifications.
      buildMissedMessageNotifications(bufferedMissedNotifications, hydratedChats)
        .forEach((request) => {
          scheduleLocalNotification(request.title, request.body, request.sound).catch(() => {});
        });

      // 3. Commit messages state (single call covers both persisted + buffered).
      setMessages(finalMsgs);
      // Persist the merged snapshot so buffered messages survive app restarts.
      if (bufferedForChats.length) {
        AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(finalMsgs)).catch(() => {});
      }

      // 4. Apply chat-list updates for any genuinely new buffered messages.
      if (bufferedForChats.length) {
        setChats((prev) => {
          let updated = prev;
          for (const msg of bufferedForChats) {
            const chatId = msg.chatId;
            const isOwnMessage = !!serverUserIdRef.current && msg.senderId === serverUserIdRef.current;
            const isActiveChat = activeChatIdRef.current === chatId;
            const shouldCount = !isOwnMessage && !isActiveChat;
            const chat = updated.find((c) => c.id === chatId);
            const incoming = inboundMessageFromServer(msg, true);
            const { preview, timestamp } = inboundPreview(msg, incoming);
            if (!chat) {
              const placeholder: Chat = {
                id: chatId,
                type: "direct",
                name: msg.senderName || "Unknown",
                participantIds: [msg.senderId],
                createdAt: timestamp,
                unreadCount: shouldCount ? 1 : 0,
                lastMessage: preview,
                lastMessageTime: timestamp,
                isServerChat: true,
              };
              updated = [placeholder, ...updated];
            } else {
              updated = updated.map((c) =>
                c.id === chatId
                  ? {
                      ...c,
                      lastMessage: preview,
                      lastMessageTime: timestamp,
                      unreadCount: shouldCount ? (c.unreadCount || 0) + 1 : (c.unreadCount || 0),
                    }
                  : c
              );
            }
          }
          AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(updated)).catch(() => {});
          return updated;
        });
      }

      // Reactions and send-echo id links that arrived during hydration.
      finalMsgs = applyReactionWrites(finalMsgs, pendingReactionWrites.current.splice(0));
      messagesRef.current = finalMsgs;

      // 5. Open the gate — from now on the handler processes messages directly.
      hydrationComplete.current = true;
    } catch (e) {
      console.error("Error loading data:", e);
      // Open the gate first so the handler can process new messages normally.
      hydrationComplete.current = true;
      // Drain any messages that were buffered before the error by dispatching
      // them through the normal handler path (seenMessageIds + state updates).
      const bufferedOnError = preHydrationBuffer.current.splice(0);
      for (const { msg } of bufferedOnError) {
        const clientId = msg.localId ?? msg.clientId;
        if (seenMessageIds.current.has(msg.id)) {
          queueOrCommitReactionWrites(reactionWritesForKnownMessage(msg));
          continue;
        }
        seenMessageIds.current.add(msg.id);
        const chatId = msg.chatId;
        const newMsg: Message = inboundMessageFromServer(msg, true);
        const { preview, timestamp } = inboundPreview(msg, newMsg);
        if (hasServerMessage(messagesRef.current, chatId, msg.id, clientId)) {
          queueOrCommitReactionWrites(reactionWritesForKnownMessage(msg));
          continue;
        }
        setMessages((prev) => {
          const existing = prev[chatId] || [];
          if (existing.some((m) => m.id === msg.id)) return prev;
          const updated = { ...prev, [chatId]: [...existing, newMsg] };
          AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated)).catch(() => {});
          return updated;
        });
        const isOwnMessage = !!serverUserIdRef.current && msg.senderId === serverUserIdRef.current;
        const isActiveChat = activeChatIdRef.current === chatId;
        const shouldCount = !isOwnMessage && !isActiveChat;
        setChats((prev) => {
          const chat = prev.find((c) => c.id === chatId);
          if (!chat) {
            const placeholder: Chat = {
              id: chatId,
              type: "direct",
              name: msg.senderName || "Unknown",
              participantIds: [msg.senderId],
              createdAt: timestamp,
              unreadCount: shouldCount ? 1 : 0,
              lastMessage: preview,
              lastMessageTime: timestamp,
              isServerChat: true,
            };
            const updated = [placeholder, ...prev];
            AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(updated)).catch(() => {});
            return updated;
          }
          const updated = prev.map((c) =>
            c.id === chatId
              ? {
                  ...c,
                  lastMessage: preview,
                  lastMessageTime: timestamp,
                  unreadCount: shouldCount ? (c.unreadCount || 0) + 1 : (c.unreadCount || 0),
                }
              : c
          );
          AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(updated)).catch(() => {});
          return updated;
        });
      }
      commitReactionWrites(pendingReactionWrites.current.splice(0));
    }
  }

  async function saveChats(updated: Chat[]) {
    setChats(updated);
    await AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(updated));
  }

  async function saveMessages(updated: Record<string, Message[]>) {
    messagesRef.current = updated;
    setMessages(updated);
    await AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated));
  }

  async function saveCheckInGroups(updated: CheckInGroup[]) {
    setCheckInGroups(updated);
    await AsyncStorage.setItem(
      scopedStorageKey(STORAGE_KEYS.CHECKIN_GROUPS, serverUserIdRef.current),
      JSON.stringify(updated),
    );
  }

  async function saveBroadcasts(updated: CheckInBroadcast[]) {
    setBroadcasts(updated);
    await AsyncStorage.setItem(
      scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserIdRef.current),
      JSON.stringify(updated),
    );
  }

  const setSortMode = useCallback(async (mode: ChatSortMode) => {
    setSortModeState(mode);
    await AsyncStorage.setItem(STORAGE_KEYS.SORT_MODE, mode);
  }, []);

  const getContactById = useCallback(
    (id: string) => contacts.find((c) => c.id === id),
    [contacts]
  );

  const updateContacts = useCallback(async (newContacts: Contact[]) => {
    const hasMe = newContacts.some((c) => c.id === "me");
    const final = hasMe ? newContacts : [SAMPLE_CONTACTS[0], ...newContacts];
    setContactsState(final);
    await AsyncStorage.setItem(STORAGE_KEYS.CONTACTS, JSON.stringify(final));
  }, []);

  const getChatMessages = useCallback(
    (chatId: string) => messages[chatId] || [],
    [messages]
  );

  const replaceChatMessages = useCallback(async (chatId: string, msgs: Message[]) => {
    const updated = { ...messagesRef.current, [chatId]: msgs };
    messagesRef.current = updated;
    setMessages(updated);
    try {
      await AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated));
    } catch { /* non-fatal — state is updated; persist retried on next write */ }
    // Keep the chat preview in sync with the restored history
    const last = msgs[msgs.length - 1];
    if (last) {
      setChats((prev) => {
        const next = prev.map((c) =>
          c.id === chatId ? { ...c, lastMessage: last.text, lastMessageTime: last.timestamp } : c
        );
        AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(next)).catch(() => {});
        return next;
      });
    }
  }, []);

  const getDecryptedMessages = useCallback(
    (chatId: string): Message[] => {
      const chat = chats.find((c) => c.id === chatId);
      const msgs = messages[chatId] || [];
      if (!chat?.isEncrypted || !chat.encryptionKey) return msgs;
      return msgs.map((m) => ({
        ...m,
        text: decryptMessage(m.text, chat.encryptionKey!),
        originalText: m.originalText
          ? decryptMessage(m.originalText, chat.encryptionKey!)
          : undefined,
      }));
    },
    [chats, messages]
  );

  const getBroadcastsForGroup = useCallback(
    (groupId: string) => broadcasts.filter((b) => b.groupId === groupId),
    [broadcasts]
  );

  const searchMessages = useCallback(
    (filter: SearchFilter): Array<Message & { chatName: string }> => {
      const results: Array<Message & { chatName: string }> = [];
      for (const [chatId, msgs] of Object.entries(messages)) {
        const chat = chats.find((c) => c.id === chatId);
        if (!chat) continue;
        if (filter.chatId && filter.chatId !== chatId) continue;

        for (const msg of msgs) {
          if (msg.deleted) continue;

          const decryptedText =
            chat.isEncrypted && chat.encryptionKey
              ? decryptMessage(msg.text, chat.encryptionKey)
              : msg.text;

          if (filter.query) {
            const q = filter.query.toLowerCase();
            if (!decryptedText.toLowerCase().includes(q)) continue;
          }

          if (filter.startDate && msg.timestamp < filter.startDate) continue;
          if (filter.endDate && msg.timestamp > filter.endDate) continue;

          if (filter.startTime || filter.endTime) {
            const msgDate = new Date(msg.timestamp);
            const msgMinutes = msgDate.getHours() * 60 + msgDate.getMinutes();
            if (filter.startTime) {
              const [h, m] = filter.startTime.split(":").map(Number);
              if (msgMinutes < h * 60 + m) continue;
            }
            if (filter.endTime) {
              const [h, m] = filter.endTime.split(":").map(Number);
              if (msgMinutes > h * 60 + m) continue;
            }
          }

          if (filter.senderId && msg.senderId !== filter.senderId) continue;

          results.push({ ...msg, text: decryptedText, chatName: chat.name });
        }
      }
      return results.sort((a, b) => b.timestamp - a.timestamp);
    },
    [messages, chats]
  );

  const generateChatPdfHtml = useCallback(
    (chatId: string, options: PdfExportOptions = {}): string => {
      const chat = chats.find((c) => c.id === chatId);
      if (!chat) return "<p>Chat not found</p>";
      const style = options.style ?? "personal";
      const allMsgs: PdfExportMessage[] = (options.messages ?? getDecryptedMessages(chatId))
        .filter((message) => !message.deleted)
        .sort((a, b) => a.timestamp - b.timestamp);
      const showParticipantNames = options.privacy?.showParticipantNames !== false;
      const excludedMessageIds = new Set(options.privacy?.excludedMessageIds ?? []);
      const excludedMessages = allMsgs.filter((message) => excludedMessageIds.has(message.id));
      const msgs = allMsgs.filter((message) => !excludedMessageIds.has(message.id));
      const isRedacted = !showParticipantNames || excludedMessages.length > 0;
      const escapeHtml = (value: unknown) => String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
      const escapedChatName = escapeHtml(showParticipantNames ? chat.name : "Private conversation");

      const rows = allMsgs
        .map((m) => {
          const sender = contacts.find((c) => c.id === m.senderId);
          const name = showParticipantNames
            ? m.senderName || sender?.name || m.senderId
            : "[Participant name redacted]";
          const date = new Date(m.timestamp);
          const dateStr = date.toLocaleDateString("en-US", {
            year: "numeric",
            month: "long",
            day: "numeric",
          });
          const timeStr = date.toLocaleTimeString("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          });
          const isMe = m.senderId === myId;
          const isExcluded = excludedMessageIds.has(m.id);
          if (isExcluded) {
            return `
          <tr class="${isMe ? "mine " : ""}redacted-row">
            <td>${escapeHtml(dateStr)}</td>
            <td>${escapeHtml(timeStr)}</td>
            <td>${escapeHtml(name)}</td>
            <td><span class="redacted-label">Message excluded from this privacy-redacted copy</span><div class="message-id">ID: ${escapeHtml(m.id)}</div></td>
          </tr>`;
          }
          const audioNote = m.audioAttachment
            ? `<div class="attachment">${showParticipantNames ? `Audio attachment: ${escapeHtml(m.audioAttachment.name)}` : "Audio attachment (name redacted)"}</div>`
            : m.imageAttachment
            ? `<div class="attachment">Image attachment</div>`
            : "";
          return `
          <tr class="${isMe ? "mine" : ""}">
            <td>${escapeHtml(dateStr)}</td>
            <td>${escapeHtml(timeStr)}</td>
            <td>${escapeHtml(name)}</td>
            <td>${escapeHtml(m.text || "")}${audioNote}<div class="message-id">ID: ${escapeHtml(m.id)}</div></td>
          </tr>`;
        })
        .join("");

      const baseStyleCopy = {
        legal: {
          title: "Message Record",
          subtitle: "A formatted export for review. This document does not certify authenticity, completeness, or legal admissibility.",
          className: "legal",
        },
        business: {
          title: "Conversation Brief",
          subtitle: "A clear, chronological conversation export for working reference.",
          className: "business",
        },
        personal: {
          title: "Message Thread",
          subtitle: "A personal copy of this conversation.",
          className: "personal",
        },
      }[style];
      const styleCopy = isRedacted
        ? {
            ...baseStyleCopy,
            title: "Redacted Message Copy",
            subtitle: "A privacy-redacted copy for sharing. It is not an original record and does not certify authenticity, completeness, or legal admissibility.",
          }
        : baseStyleCopy;
      const appendix = options.appendix
        ? `<section class="appendix">
            <h2>${options.appendix.format === "summary" ? "AI Summary" : "AI Key Points"}</h2>
            <p class="appendix-note">Generated only at your request. Review this AI-generated text alongside the messages; it may be incomplete or inaccurate.</p>
            <div class="appendix-content">${escapeHtml(options.appendix.content).replace(/\n/g, "<br>")}</div>
            ${options.appendix.sourceTruncated ? '<p class="appendix-note">The AI appendix used the most recent portion of the selected export because of length limits.</p>' : ""}
          </section>`
        : "";

      return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${escapedChatName} — ${styleCopy.title}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, Arial, sans-serif; margin: 0; padding: 26px; color: #172033; background: #f5f7fb; }
  .header { padding: 24px; margin-bottom: 20px; border-radius: 14px; }
  .header h1 { margin: 0 0 6px; font-size: 23px; }
  .header p { margin: 0; font-size: 13px; line-height: 1.5; }
  .metadata { margin-top: 14px; font-size: 11px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 18px; }
  table { width: 100%; border-collapse: collapse; background: #fff; overflow: hidden; }
  th { padding: 10px 12px; font-size: 10px; text-transform: uppercase; letter-spacing: .7px; text-align: left; }
  td { padding: 10px 12px; font-size: 13px; line-height: 1.42; vertical-align: top; border-bottom: 1px solid #e7ebf1; }
  .attachment, .message-id { font-size: 11px; margin-top: 4px; color: #697386; }
  .message-id { opacity: .75; }
  .privacy-notice { margin: 0 0 20px; padding: 14px 16px; border: 1px solid #b36b00; border-radius: 10px; background: #fff5df; color: #5c3900; font-size: 12px; line-height: 1.5; }
  .privacy-notice strong { display: block; margin-bottom: 3px; font-size: 11px; letter-spacing: .7px; text-transform: uppercase; }
  .redacted-row { background: #fff8eb; }
  .redacted-label { color: #875400; font-style: italic; }
  .appendix { margin-top: 22px; padding: 20px; background: #fff; border-radius: 12px; }
  .appendix h2 { margin: 0 0 8px; font-size: 17px; }
  .appendix-note { margin: 0 0 12px; font-size: 11px; line-height: 1.45; color: #697386; }
  .appendix-content { font-size: 13px; line-height: 1.6; white-space: normal; }
  .footer { text-align: center; margin-top: 22px; font-size: 10px; color: #7b8492; }
  body.legal { font-family: Georgia, "Times New Roman", serif; background: #fff; color: #111; }
  .legal .header { border: 1px solid #222; border-radius: 0; background: #fff; }
  .legal .header p { color: #333; }
  .legal table { border: 1px solid #222; }
  .legal th { background: #ececec; border-bottom: 1px solid #222; }
  .legal td { border-right: 1px solid #d0d0d0; border-bottom: 1px solid #d0d0d0; }
  .legal .appendix { border: 1px solid #222; border-radius: 0; }
  .business .header { background: #12305d; color: #fff; }
  .business th { background: #e8eff8; color: #17365f; }
  .business tr.mine { background: #f5f9ff; }
  .business .appendix { border-left: 4px solid #1b75bb; }
  .personal .header { background: linear-gradient(135deg, #0a84ff, #7357d9); color: #fff; }
  .personal th { background: #f0f1f8; color: #5f6373; }
  .personal tr.mine { background: #f4f8ff; }
  .personal .appendix { border-left: 4px solid #7357d9; }
</style>
</head>
<body class="${styleCopy.className}">
  <div class="header">
    <h1>${escapedChatName} — ${styleCopy.title}</h1>
    <p>${styleCopy.subtitle}</p>
    <div class="metadata">
      <span><strong>Exported:</strong> ${escapeHtml(new Date().toLocaleString("en-US"))}</span>
      <span><strong>Messages:</strong> ${isRedacted ? `${msgs.length} included of ${allMsgs.length}` : msgs.length}</span>
      <span><strong>Scope:</strong> ${escapeHtml(options.scopeLabel ?? "Whole thread")}</span>
      <span><strong>Source:</strong> ${escapeHtml(options.sourceLabel ?? "Messages available on this device")}</span>
      ${isRedacted ? `<span><strong>Privacy:</strong> Redacted copy — ${!showParticipantNames ? "participant names hidden" : "participant names shown"}${excludedMessages.length ? `; ${excludedMessages.length} message${excludedMessages.length === 1 ? "" : "s"} excluded` : ""}.</span>` : ""}
    </div>
  </div>
  ${isRedacted ? `<div class="privacy-notice"><strong>Privacy-redacted copy</strong>This PDF has been modified for sharing. It is not an original record. ${!showParticipantNames ? "Participant names are hidden. " : ""}${excludedMessages.length ? `${excludedMessages.length} message${excludedMessages.length === 1 ? "" : "s"} ${excludedMessages.length === 1 ? "is" : "are"} excluded below without its text.` : ""}</div>` : ""}
  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Time</th>
        <th>Sender</th>
        <th>Message</th>
      </tr>
    </thead>
    <tbody>${rows || '<tr><td colspan="4" style="text-align:center;padding:32px;color:#999;">No messages selected for export</td></tr>'}</tbody>
  </table>
  ${appendix}
  <div class="footer">Generated by ZIVR. Handle exported conversation content with care.</div>
</body>
</html>`;
    },
    [chats, contacts, myId, getDecryptedMessages]
  );

  const createDirectChat = useCallback(
    async (contactId: string): Promise<string> => {
      const existing = chats.find(
        (c) =>
          c.type === "direct" &&
          c.participantIds.includes(contactId) &&
          c.participantIds.includes(myId)
      );
      if (existing) return existing.id;

      const id = genId();
      const contact = contacts.find((c) => c.id === contactId);
      const newChat: Chat = {
        id,
        type: "direct",
        name: contact?.name || "Unknown",
        participantIds: [myId, contactId],
        createdAt: Date.now(),
        unreadCount: 0,
      };
      await saveChats([newChat, ...chats]);
      return id;
    },
    [chats, contacts, myId]
  );

  const createServerDirectChat = useCallback(
    async (serverUser: ServerUser): Promise<{ chatId: string; approval?: "pending" | "blocked"; error?: string }> => {
      const existing = chats.find(
        (c) => c.isServerChat && c.participantIds.includes(serverUser.id)
      );
      if (existing) return { chatId: existing.id };

      if (!serverUserId) return { chatId: "" };

      const result = await getOrCreateDirectChat(serverUserId, serverUser.id);
      const chatId = result.chatId;
      if (!chatId) return { chatId: "", approval: result.approval, error: result.error };

      const contact: Contact = {
        id: serverUser.id,
        name: serverUser.displayName,
        phone: serverUser.phone,
        avatar: serverUser.avatar,
        status: serverUser.statusMessage,
        isOnline: serverUser.isOnline,
        lastSeen: serverUser.lastSeen,
      };

      const updatedContacts = contacts.some((c) => c.id === serverUser.id)
        ? contacts
        : [...contacts, contact];
      setContactsState(updatedContacts);
      await AsyncStorage.setItem(STORAGE_KEYS.CONTACTS, JSON.stringify(updatedContacts));

      const newChat: Chat = {
        id: chatId,
        type: "direct",
        name: serverUser.displayName,
        participantIds: [serverUserId, serverUser.id],
        createdAt: Date.now(),
        unreadCount: 0,
        avatar: serverUser.avatar,
        isServerChat: true,
      };
      await saveChats([newChat, ...chats]);
      return { chatId };
    },
    [chats, contacts, serverUserId, getOrCreateDirectChat]
  );

  const createGroupChat = useCallback(
    async (name: string, participantIds: string[], description?: string): Promise<string> => {
      const id = genId();
      const newChat: Chat = {
        id,
        type: "group",
        name,
        participantIds: [myId, ...participantIds],
        createdAt: Date.now(),
        unreadCount: 0,
        description,
      };
      await saveChats([newChat, ...chats]);
      return id;
    },
    [chats, myId]
  );

  const createCheckInGroup = useCallback(
    async (name: string, memberIds: string[], anonymous = false): Promise<string> => {
      if (serverUserId) {
        const serverGroup = await createServerCheckInGroup({ name, memberIds, anonymous });
        if (!serverGroup) return "";
        const group = fromServerCheckinGroup(serverGroup);
        await saveCheckInGroups([group, ...checkInGroups.filter((item) => item.id !== group.id)]);
        return group.id;
      }
      const id = genId();
      const group: CheckInGroup = {
        id,
        name,
        memberIds,
        anonymous,
        createdAt: Date.now(),
      };
      await saveCheckInGroups([group, ...checkInGroups]);
      return id;
    },
    [checkInGroups, serverUserId, createServerCheckInGroup]
  );

  const markImageViewed = useCallback(
    async (chatId: string, messageId: string) => {
      const chatMessages = messages[chatId] || [];
      const updated = chatMessages.map((m) => {
        if (m.id !== messageId || !m.imageAttachment) return m;
        const img = m.imageAttachment;
        const viewedBy = [...(img.viewedBy ?? []), myId];
        if (img.security === "single-view") {
          return { ...m, imageAttachment: { ...img, viewedBy, uri: "" } };
        }
        return { ...m, imageAttachment: { ...img, viewedBy } };
      });
      await saveMessages({ ...messages, [chatId]: updated });
    },
    [messages, myId, saveMessages]
  );

  const sendMessage = useCallback(
    async (chatId: string, text: string, audio?: AudioAttachment, image?: ImageAttachment, formatting?: MessageFormatting, music?: MusicAttachment, selfDestruct?: SelfDestructConfig) => {
      const uploadingImage = Boolean(image);
      if (uploadingImage && !tryBeginMediaSend(imageUploadGate.current)) return false;
      try {
      const id = genId();
      const chat = chats.find((c) => c.id === chatId);

      // Auto-translate if the chat has a recipient language set and message is plain text
      let finalText = text;
      let wasTranslated = false;
      if (text && chat?.recipientLanguage && !audio && !image && !music) {
        const sourceLang = profile.primaryLanguage ?? "English";
        if (chat.recipientLanguage.toLowerCase() !== sourceLang.toLowerCase()) {
          try {
            const translated = await translateMessage(text, chat.recipientLanguage, sourceLang);
            if (translated && translated !== text) {
              finalText = translated;
              wasTranslated = true;
            }
          } catch {
            // translation failed — send original silently
          }
        }
      }

      const storedText =
        chat?.isEncrypted && chat.encryptionKey
          ? encryptMessage(finalText, chat.encryptionKey)
          : finalText;

      let serverMedia: ServerImageMedia | undefined;
      if (chat?.isServerChat && serverUserId && image) {
        if (!image.base64 && !image.uri.startsWith("data:image/")) {
          Alert.alert("Message not delivered", "Could not read that photo. Try choosing it again.");
          return false;
        }
        const prepared = imageMediaFromParts({
          dataUrl: image.uri.startsWith("data:image/") ? image.uri : undefined,
          base64: image.base64,
          mimeType: image.mimeType,
          width: image.width,
          height: image.height,
          security: image.security,
          password: image.password,
          viewAfter: image.viewAfter,
        });
        if (!prepared.ok) {
          Alert.alert("Message not delivered", prepared.error);
          return false;
        }
        serverMedia = prepared.media;
      }

      const localImage = image ? imageForLocalCache(image) : undefined;
      const msg: Message = {
        id,
        localId: id,
        chatId,
        text: storedText,
        senderId: myId,
        timestamp: Date.now(),
        audioAttachment: audio,
        imageAttachment: localImage,
        musicAttachment: music,
        formatting,
        selfDestruct,
        read: false,
        wasTranslated: wasTranslated || undefined,
        translatedTo: wasTranslated ? chat?.recipientLanguage : undefined,
        originalText: wasTranslated
          ? (chat?.isEncrypted && chat.encryptionKey
              ? encryptMessage(text, chat.encryptionKey)
              : text)
          : undefined,
      };

      if (chat?.isServerChat && serverUserId && (finalText.trim() || serverMedia)) {
        sentLocalIds.current.add(id);
        const result = await sendServerMessage(chatId, serverUserId, finalText, id, serverMedia);
        const disposition = serverSendDisposition(result, Boolean(serverMedia));
        if (result.ok === false && result.code === "auth") {
          Alert.alert("Session needs recovery", result.error, [
            { text: "Cancel", style: "cancel" },
            { text: "Recover", onPress: () => router.push("/onboarding?recover=1" as never) },
          ]);
        } else if (disposition === "drop" && result.ok === false && !result.suppressed) {
          Alert.alert("Message not delivered", result.error);
        }
        if (disposition === "drop") {
          sentLocalIds.current.delete(id);
          return false;
        }
        if (disposition === "failed" && serverMedia) {
          failedMediaRef.current.set(id, serverMedia);
          msg.sendFailed = true;
        }
      }

      const linkedServerId = serverIdsByLocalId.current.get(id);
      if (linkedServerId) msg.serverMessageId = linkedServerId;
      const echoedAt = pendingEchoTimestamps.current.get(id);
      if (echoedAt && echoedAt > 0) msg.timestamp = echoedAt;
      else if (!(msg.timestamp > 0)) msg.timestamp = Date.now();

      const base = messagesRef.current;
      const chatMessages = base[chatId] || [];
      const updatedMessages = { ...base, [chatId]: [...chatMessages.filter((m) => m.id !== id), msg] };
      await saveMessages(updatedMessages);

      const previewText = chat?.isEncrypted
        ? "🔐 Encrypted message"
        : finalText || (music ? `${music.emoji} ${music.title} — ${music.artist}` : audio ? "🎵 Audio message" : image ? "📷 Photo" : "");
      const updatedChats = chats.map((c) =>
        c.id === chatId
          ? { ...c, lastMessage: previewText, lastMessageTime: msg.timestamp, lastAudio: audio }
          : c
      );
      await saveChats(updatedChats);

      if (chatId === BETA_CHAT_ID && text) {
        const senderName = contacts.find((c) => c.id === myId)?.name ?? "Beta Tester";
        queueFeedbackSubmission(text, senderName, msg.timestamp).catch(() => {});
      }
      return true;
      } finally {
        if (uploadingImage) endMediaSend(imageUploadGate.current);
      }
    },
    [chats, messages, myId, contacts, profile.primaryLanguage, translateMessage, sendServerMessage, serverUserId]
  );

  const retryMessage = useCallback(
    async (chatId: string, messageId: string) => {
      if (!tryBeginMediaSend(imageUploadGate.current)) return;
      try {
        const target = messagesRef.current[chatId]?.find((message) => message.id === messageId);
        const media = failedMediaRef.current.get(messageId);
        if (!target?.sendFailed || !target.imageAttachment) return;
        if (!media) {
          Alert.alert("Couldn't retry", "That photo isn't on this device anymore. Choose it again.");
          return;
        }
        const chat = chatsRef.current.find((item) => item.id === chatId);
        if (!chat?.isServerChat || !serverUserId) return;
        const plain = chat.isEncrypted && chat.encryptionKey
          ? decryptMessage(target.text, chat.encryptionKey)
          : target.text;
        const localId = target.localId ?? target.id;
        sentLocalIds.current.add(localId);
        const result = await sendServerMessage(chatId, serverUserId, plain, localId, media);
        if (serverSendDisposition(result, true) !== "save") return;
        failedMediaRef.current.delete(messageId);
        const list = messagesRef.current[chatId] ?? [];
        await saveMessages({
          ...messagesRef.current,
          [chatId]: list.map((message) =>
            message.id === messageId ? { ...message, sendFailed: undefined } : message
          ),
        });
      } finally {
        endMediaSend(imageUploadGate.current);
      }
    },
    [serverUserId, sendServerMessage]
  );

  const syncServerChat = useCallback(async (chatId: string) => {
    const rows = await fetchMessages(chatId);
    if (!rows.length) return;
    // Commit against messagesRef, same as reaction writes. A functional setMessages
    // would race the history reaction refresh and drop either photos or reactions.
    const prev = messagesRef.current;
    const existing = prev[chatId] ?? [];
    let nextList = existing;
    const additions: Message[] = [];
    let changed = false;
    for (const row of rows) {
      const clientId = row.localId ?? row.clientId;
      const incoming = inboundMessageFromServer(row);
      const matchIndex = nextList.findIndex((message) =>
        message.id === row.id
        || message.serverMessageId === row.id
        || (!!clientId && (message.id === clientId || message.localId === clientId))
      );
      const additionMatch = additions.some((message) =>
        message.id === row.id
        || (!!clientId && (message.id === clientId || message.localId === clientId))
      );
      seenMessageIds.current.add(row.id);
      if (matchIndex >= 0) {
        const current = nextList[matchIndex];
        const localTs = timestampFromRecord(current);
        const needsTime = !(Number.isFinite(localTs) && localTs > 0) && incoming.timestamp > 0;
        const needsImage = !current.imageAttachment && !!incoming.imageAttachment;
        if (needsTime || needsImage) {
          if (nextList === existing) nextList = existing.slice();
          nextList[matchIndex] = {
            ...current,
            ...(needsImage ? { imageAttachment: incoming.imageAttachment } : {}),
            ...(needsTime ? { timestamp: incoming.timestamp } : {}),
          };
          changed = true;
        }
        continue;
      }
      if (additionMatch) continue;
      additions.push(incoming);
    }
    const merged = additions.length || changed
      ? [...nextList, ...additions].sort((a, b) => a.timestamp - b.timestamp)
      : nextList;
    const base = merged === existing ? prev : { ...prev, [chatId]: merged };
    const writes = rows.flatMap((row) => reactionWritesForKnownMessage(row));
    const updated = applyReactionWrites(base, writes);
    if (updated === prev) return;
    messagesRef.current = updated;
    setMessages(updated);
    AsyncStorage.setItem(STORAGE_KEYS.MESSAGES, JSON.stringify(updated)).catch(() => {});
    if (!additions.length && !changed) return;
    const newest = merged[merged.length - 1];
    if (!newest) return;
    setChats((prevChats) => {
      const chatsNext = prevChats.map((chat) => {
        if (chat.id !== chatId) return chat;
        if ((chat.lastMessageTime ?? 0) >= newest.timestamp) return chat;
        return {
          ...chat,
          lastMessage: messagePreviewText(newest),
          lastMessageTime: newest.timestamp,
        };
      });
      AsyncStorage.setItem(STORAGE_KEYS.CHATS, JSON.stringify(chatsNext)).catch(() => {});
      return chatsNext;
    });
  }, [fetchMessages]);

  const simulateMemberReplies = useCallback(
    (broadcastId: string, memberIds: string[]) => {
      memberIds.forEach((memberId, index) => {
        if (Math.random() < 0.25) return;
        const delay = (4 + index * 5 + Math.random() * 6) * 1000;
        setTimeout(() => {
          const reply: CheckInReply = {
            id: genId(),
            memberId,
            text: SIMULATE_REPLIES[Math.floor(Math.random() * SIMULATE_REPLIES.length)],
            timestamp: Date.now(),
            read: false,
          };
          setBroadcasts((prev) => {
            const updated = prev.map((b) =>
              b.id === broadcastId
                ? { ...b, replies: { ...b.replies, [memberId]: [...(b.replies[memberId] || []), reply] } }
                : b
            );
            AsyncStorage.setItem(STORAGE_KEYS.BROADCASTS, JSON.stringify(updated));
            return updated;
          });
        }, delay);
      });
    },
    []
  );

  const sendBroadcast = useCallback(
    async (groupId: string, text: string, audio?: AudioAttachment): Promise<string> => {
      const group = checkInGroups.find((item) => item.id === groupId);
      if (serverUserId) {
        // The server persists first and broadcasts the canonical UUID. The
        // client id makes reconnect/retry idempotent without trusting a user id.
        const operation = `broadcast:${JSON.stringify({ groupId, text, audio: audio ?? null })}`;
        const clientId = pendingOperationClientId(operation);
        const persisted = await sendCheckinBroadcast({
          groupId,
          text,
          audioAttachment: audio,
          clientId,
        });
        clearPendingOperation(operation);
        const canonical = fromServerCheckinBroadcast(persisted, serverUserId);
        setBroadcasts((previous) => {
          const withoutDuplicate = previous.filter((item) => item.id !== canonical.id && item.id !== clientId);
          const updated = [canonical, ...withoutDuplicate];
          AsyncStorage.setItem(
            scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserIdRef.current),
            JSON.stringify(updated),
          ).catch(() => {});
          return updated;
        });
        return canonical.id;
      }
      const id = genId();
      const broadcast: CheckInBroadcast = {
        id,
        groupId,
        senderId: myId,
        text,
        audioAttachment: audio,
        timestamp: Date.now(),
        replies: {},
        privateSideChats: {},
      };
      await saveBroadcasts([broadcast, ...broadcasts]);
      if (group) {
        simulateMemberReplies(id, group.memberIds.filter((m) => m !== myId));
      }
      return id;
    },
    [broadcasts, myId, checkInGroups, simulateMemberReplies, serverUserId, sendCheckinBroadcast, pendingOperationClientId, clearPendingOperation]
  );

  const replyToReceivedBroadcast = useCallback(
    async (broadcastId: string, text: string) => {
      if (serverUserId) {
        const operation = `reply:${JSON.stringify({ broadcastId, text })}`;
        const clientId = pendingOperationClientId(operation);
        const persisted = await replyToCheckin({ broadcastId, text, clientId });
        clearPendingOperation(operation);
        setBroadcasts((prev) => {
          const updated = prev.map((broadcast) => {
          if (broadcast.id !== broadcastId) return broadcast;
          const existing = broadcast.replies[persisted.memberId] ?? [];
          if (existing.some((item) => item.id === persisted.id)) {
            return { ...broadcast, myReply: persisted.text };
          }
          const reply: CheckInReply = {
            id: persisted.id,
            clientId: persisted.clientId,
            memberId: persisted.memberId,
            text: persisted.text,
            audioAttachment: persisted.audioAttachment as AudioAttachment | undefined,
            timestamp: persisted.timestamp,
            read: persisted.read,
          };
          return {
            ...broadcast,
            myReply: persisted.text,
            replies: { ...broadcast.replies, [persisted.memberId]: [...existing, reply] },
          };
          });
          AsyncStorage.setItem(
            scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserIdRef.current),
            JSON.stringify(updated),
          ).catch(() => {});
          return updated;
        });
        return;
      }
      setBroadcasts((prev) => {
        const updated = prev.map((b) =>
          b.id === broadcastId ? { ...b, myReply: text } : b
        );
        AsyncStorage.setItem(STORAGE_KEYS.BROADCASTS, JSON.stringify(updated));
        return updated;
      });
    },
    [serverUserId, replyToCheckin, pendingOperationClientId, clearPendingOperation]
  );

  const markBroadcastRepliesRead = useCallback(async (broadcastId: string) => {
    const userId = serverUserIdRef.current;
    const target = broadcastsRef.current.find((broadcast) => broadcast.id === broadcastId);
    if (
      readInFlightRef.current.has(broadcastId) ||
      !shouldMarkCheckinRepliesRead(target, userId)
    ) return;
    readInFlightRef.current.add(broadcastId);
    try {
      await markCheckInBroadcastsRead(broadcastId);
      setBroadcasts((previous) => {
        const current = previous.find((broadcast) => broadcast.id === broadcastId);
        if (!shouldMarkCheckinRepliesRead(current, userId)) return previous;
        const updated = previous.map((broadcast) => {
          if (broadcast.id !== broadcastId) return broadcast;
          const replies: Record<string, CheckInReply[]> = {};
          for (const [memberId, memberReplies] of Object.entries(broadcast.replies)) {
            replies[memberId] = memberReplies.map((reply) => ({ ...reply, read: true }));
          }
          return { ...broadcast, replies };
        });
        AsyncStorage.setItem(
          scopedStorageKey(STORAGE_KEYS.BROADCASTS, userId),
          JSON.stringify(updated),
        ).catch(() => {});
        return updated;
      });
    } finally {
      readInFlightRef.current.delete(broadcastId);
    }
  }, [markCheckInBroadcastsRead]);

  const getReceivedBroadcasts = useCallback(() => {
    return broadcasts
      .filter((b) => b.senderId !== myId)
      .map((b) => {
        const group = checkInGroups.find((g) => g.id === b.groupId);
        const sender = SAMPLE_CONTACTS.find((c) => c.id === b.senderId);
        return { broadcast: b, group: group!, sender };
      })
      .filter((item) => item.group !== undefined)
      .sort((a, b) => b.broadcast.timestamp - a.broadcast.timestamp);
  }, [broadcasts, checkInGroups, myId]);

  const getBroadcastReplyStats = useCallback(
    (broadcastId: string) => {
      const broadcast = broadcasts.find((b) => b.id === broadcastId);
      if (!broadcast) return { total: 0, replied: 0, pending: [] };
      const group = checkInGroups.find((g) => g.id === broadcast.groupId);
      if (!group) return { total: 0, replied: 0, pending: [] };
      const members = group.memberIds.filter((m) => m !== myId);
      const replied = members.filter((m) => (broadcast.replies[m]?.length ?? 0) > 0);
      const pending = members.filter((m) => !broadcast.replies[m]?.length);
      return { total: members.length, replied: replied.length, pending };
    },
    [broadcasts, checkInGroups, myId]
  );

  const replyToBroadcast = useCallback(
    async (broadcastId: string, text: string, audio?: AudioAttachment) => {
      if (serverUserId) {
        const operation = `reply:${JSON.stringify({ broadcastId, text, audio: audio ?? null })}`;
        const clientId = pendingOperationClientId(operation);
        const persisted = await replyToCheckin({ broadcastId, text, audioAttachment: audio, clientId });
        clearPendingOperation(operation);
        setBroadcasts((prev) => {
          const updated = prev.map((broadcast) => {
          if (broadcast.id !== broadcastId) return broadcast;
          const existing = broadcast.replies[persisted.memberId] ?? [];
          if (existing.some((item) => item.id === persisted.id)) return broadcast;
          const reply: CheckInReply = {
            id: persisted.id,
            clientId: persisted.clientId,
            memberId: persisted.memberId,
            text: persisted.text,
            audioAttachment: persisted.audioAttachment as AudioAttachment | undefined,
            timestamp: persisted.timestamp,
            read: persisted.read,
          };
          return {
            ...broadcast,
            replies: { ...broadcast.replies, [persisted.memberId]: [...existing, reply] },
          };
          });
          AsyncStorage.setItem(
            scopedStorageKey(STORAGE_KEYS.BROADCASTS, serverUserIdRef.current),
            JSON.stringify(updated),
          ).catch(() => {});
          return updated;
        });
        return;
      }
      const id = genId();
      const reply: CheckInReply = {
        id,
        memberId: myId,
        text,
        audioAttachment: audio,
        timestamp: Date.now(),
        read: false,
      };
      const updatedBroadcasts = broadcasts.map((b) =>
        b.id === broadcastId
          ? { ...b, replies: { ...b.replies, [myId]: [...(b.replies[myId] || []), reply] } }
          : b
      );
      await saveBroadcasts(updatedBroadcasts);
    },
    [broadcasts, myId, serverUserId, replyToCheckin, pendingOperationClientId, clearPendingOperation]
  );

  const sendPrivateSideChat = useCallback(
    async (broadcastId: string, memberId: string, text: string, audio?: AudioAttachment) => {
      const id = genId();
      const msg: Message = {
        id,
        chatId: `side_${broadcastId}_${memberId}`,
        text,
        senderId: myId,
        timestamp: Date.now(),
        audioAttachment: audio,
      };
      const updatedBroadcasts = broadcasts.map((b) =>
        b.id === broadcastId
          ? {
              ...b,
              privateSideChats: {
                ...b.privateSideChats,
                [memberId]: [...(b.privateSideChats[memberId] || []), msg],
              },
            }
          : b
      );
      await saveBroadcasts(updatedBroadcasts);
    },
    [broadcasts, myId]
  );

  const addReaction = useCallback(
    async (chatId: string, messageId: string, emoji: string) => {
      const chatMessages = messagesRef.current[chatId] || [];
      const target = chatMessages.find((m) => m.id === messageId);
      if (!target) return;
      const previous = target.reactions;
      const optimistic = toggleReaction(previous, myId, emoji);
      const postId = reactionPostId(
        {
          id: target.id,
          serverMessageId: target.serverMessageId ?? serverIdsByLocalId.current.get(target.id),
        },
        messageId,
      );
      const next = {
        ...messagesRef.current,
        [chatId]: chatMessages.map((m) =>
          m.id === messageId ? { ...m, reactions: optimistic } : m
        ),
      };
      await saveMessages(next);
      const chat = chatsRef.current.find((item) => item.id === chatId);
      if (!chat?.isServerChat) return;
      let result: MessageReactionEvent | null = null;
      try {
        result = await postMessageReaction(chatId, postId, emoji);
      } catch {
        result = null;
      }
      if (!result?.reactions) {
        const current = messagesRef.current[chatId]?.find((m) => m.id === messageId)?.reactions;
        const restored = reactionsAfterFailedToggle(current, optimistic, previous);
        if (sameReactions(restored, current)) return;
        await saveMessages({
          ...messagesRef.current,
          [chatId]: (messagesRef.current[chatId] ?? []).map((m) => {
            if (m.id !== messageId) return m;
            if (!restored) {
              const { reactions: _removed, ...rest } = m;
              return rest;
            }
            return { ...m, reactions: restored };
          }),
        });
        return;
      }
      queueOrCommitReactionWrites([{
        kind: "snapshot",
        chatId: result.chatId || chatId,
        messageId: result.messageId || postId,
        clientId: result.clientId,
        reactions: result.reactions,
      }]);
    },
    [myId, postMessageReaction]
  );

  const editMessage = useCallback(
    async (chatId: string, messageId: string, newText: string) => {
      const chatMessages = messages[chatId] || [];
      const now = Date.now();
      const updated = chatMessages.map((m) => {
        if (m.id !== messageId) return m;
        if (m.senderId !== myId) return m;
        if (now - m.timestamp > 90000) return m;
        return { ...m, text: newText.trim(), editedAt: now };
      });
      const editedMsg = updated.find((m) => m.id === messageId);
      const updatedChats = chats.map((c) => {
        if (c.id !== chatId) return c;
        const isLast = chatMessages[chatMessages.length - 1]?.id === messageId;
        return isLast ? { ...c, lastMessage: editedMsg?.text ?? c.lastMessage } : c;
      });
      await saveMessages({ ...messages, [chatId]: updated });
      await saveChats(updatedChats);
    },
    [messages, chats, myId]
  );

  const markChatRead = useCallback(
    async (chatId: string) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, unreadCount: 0 } : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const deleteChat = useCallback(
    async (chatId: string) => {
      const updatedChats = chats.filter((c) => c.id !== chatId);
      const updatedMessages = { ...messages };
      delete updatedMessages[chatId];
      await saveChats(updatedChats);
      await saveMessages(updatedMessages);
    },
    [chats, messages]
  );

  const deleteMessage = useCallback(
    async (chatId: string, messageId: string) => {
      const chatMessages = messages[chatId] || [];
      const updated = chatMessages.map((m) =>
        m.id === messageId ? { ...m, text: "", deleted: true } : m
      );
      await saveMessages({ ...messages, [chatId]: updated });
    },
    [messages]
  );

  const pinChat = useCallback(
    async (chatId: string) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, isPinned: !c.isPinned } : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const muteChat = useCallback(
    async (chatId: string) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, isMuted: !c.isMuted } : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const setNotificationSound = useCallback(
    async (chatId: string, sound: string) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, notificationSound: sound } : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const setReadReceiptsEnabled = useCallback(
    async (chatId: string, enabled: boolean) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, readReceiptsEnabled: enabled } : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const setChatTypingEmoji = useCallback(
    async (chatId: string, emoji: string) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, typingEmoji: emoji } : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const setChatRecipientLanguage = useCallback(
    async (chatId: string, lang: string | undefined) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, recipientLanguage: lang } : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const setChatPasscode = useCallback(
    async (chatId: string, passcode: string, recoveryEmail?: string, hint?: string) => {
      const salt = genId();
      const hash = hashPasscode(passcode + salt);
      const updatedChats = chats.map((c) =>
        c.id === chatId
          ? { ...c, passcodeHash: hash, passcodeSalt: salt, recoveryEmail, passcodeHint: hint }
          : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const removeChatPasscode = useCallback(
    async (chatId: string) => {
      const updatedChats = chats.map((c) =>
        c.id === chatId
          ? { ...c, passcodeHash: undefined, passcodeSalt: undefined, recoveryEmail: undefined, passcodeHint: undefined }
          : c
      );
      await saveChats(updatedChats);
    },
    [chats]
  );

  const verifyChatPasscode = useCallback(
    (chatId: string, passcode: string): boolean => {
      const chat = chats.find((c) => c.id === chatId);
      if (!chat?.passcodeHash || !chat.passcodeSalt) return true;
      const hash = hashPasscode(passcode + chat.passcodeSalt);
      return hash === chat.passcodeHash;
    },
    [chats]
  );

  const enableChatEncryption = useCallback(
    async (chatId: string): Promise<string> => {
      const key = generateEncryptionKey();
      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, isEncrypted: true, encryptionKey: key } : c
      );
      await saveChats(updatedChats);

      const chatMessages = messages[chatId] || [];
      const encryptedMessages = chatMessages.map((m) => ({
        ...m,
        text: m.text ? encryptMessage(m.text, key) : m.text,
        originalText: m.originalText ? encryptMessage(m.originalText, key) : m.originalText,
      }));
      await saveMessages({ ...messages, [chatId]: encryptedMessages });
      return key;
    },
    [chats, messages]
  );

  const disableChatEncryption = useCallback(
    async (chatId: string) => {
      const chat = chats.find((c) => c.id === chatId);
      if (!chat?.encryptionKey) return;

      const chatMessages = messages[chatId] || [];
      const decryptedMessages = chatMessages.map((m) => ({
        ...m,
        text: m.text ? decryptMessage(m.text, chat.encryptionKey!) : m.text,
        originalText: m.originalText ? decryptMessage(m.originalText, chat.encryptionKey!) : m.originalText,
      }));
      await saveMessages({ ...messages, [chatId]: decryptedMessages });

      const updatedChats = chats.map((c) =>
        c.id === chatId ? { ...c, isEncrypted: false, encryptionKey: undefined } : c
      );
      await saveChats(updatedChats);
    },
    [chats, messages]
  );

  const addMemberToCheckIn = useCallback(
    async (groupId: string, memberId: string) => {
      const updated = checkInGroups.map((g) =>
        g.id === groupId
          ? { ...g, memberIds: g.memberIds.includes(memberId) ? g.memberIds : [...g.memberIds, memberId] }
          : g
      );
      await saveCheckInGroups(updated);
    },
    [checkInGroups]
  );

  const removeMemberFromCheckIn = useCallback(
    async (groupId: string, memberId: string) => {
      const updated = checkInGroups.map((g) =>
        g.id === groupId
          ? { ...g, memberIds: g.memberIds.filter((id) => id !== memberId) }
          : g
      );
      await saveCheckInGroups(updated);
    },
    [checkInGroups]
  );

  const value = useMemo(
    () => ({
      myId,
      contacts,
      chats,
      messages,
      checkInGroups,
      broadcasts,
      sortMode,
      setSortMode,
      setActiveChatId,
      sendMessage,
      retryMessage,
      markImageViewed,
      syncServerChat,
      createDirectChat,
      createServerDirectChat,
      createGroupChat,
      createCheckInGroup,
      sendBroadcast,
      replyToBroadcast,
      replyToReceivedBroadcast,
      sendPrivateSideChat,
      markBroadcastRepliesRead,
      getReceivedBroadcasts,
      getBroadcastReplyStats,
      editMessage,
      addReaction,
      markChatRead,
      deleteChat,
      deleteMessage,
      pinChat,
      muteChat,
      setNotificationSound,
      setReadReceiptsEnabled,
      setChatTypingEmoji,
      setChatRecipientLanguage,
      addMemberToCheckIn,
      removeMemberFromCheckIn,
      getContactById,
      updateContacts,
      getChatMessages,
      replaceChatMessages,
      getBroadcastsForGroup,
      setChatPasscode,
      removeChatPasscode,
      verifyChatPasscode,
      enableChatEncryption,
      disableChatEncryption,
      getDecryptedMessages,
      searchMessages,
      generateChatPdfHtml,
    }),
    [
      contacts,
      chats,
      messages,
      checkInGroups,
      broadcasts,
      sortMode,
      setSortMode,
      setActiveChatId,
      sendMessage,
      retryMessage,
      markImageViewed,
      syncServerChat,
      createDirectChat,
      createServerDirectChat,
      createGroupChat,
      createCheckInGroup,
      sendBroadcast,
      replyToBroadcast,
      replyToReceivedBroadcast,
      sendPrivateSideChat,
      markBroadcastRepliesRead,
      getReceivedBroadcasts,
      getBroadcastReplyStats,
      editMessage,
      addReaction,
      markChatRead,
      deleteChat,
      deleteMessage,
      pinChat,
      muteChat,
      setNotificationSound,
      setReadReceiptsEnabled,
      setChatTypingEmoji,
      setChatRecipientLanguage,
      addMemberToCheckIn,
      removeMemberFromCheckIn,
      getContactById,
      updateContacts,
      getChatMessages,
      replaceChatMessages,
      getBroadcastsForGroup,
      setChatPasscode,
      removeChatPasscode,
      verifyChatPasscode,
      enableChatEncryption,
      disableChatEncryption,
      getDecryptedMessages,
      searchMessages,
      generateChatPdfHtml,
    ]
  );

  return (
    <MessagingContext.Provider value={value}>
      {children}
    </MessagingContext.Provider>
  );
}

export function useMessaging() {
  const ctx = useContext(MessagingContext);
  if (!ctx) throw new Error("useMessaging must be used within MessagingProvider");
  return ctx;
}
