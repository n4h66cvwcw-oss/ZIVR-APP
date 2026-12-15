import { Feather, Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as MailComposer from "expo-mail-composer";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import * as FileSystem from "expo-file-system/legacy";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useColorScheme,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Colors from "@/constants/colors";
import { useMessaging, type PdfExportAppendix, type PdfExportMessage, type PdfExportStyle } from "@/context/MessagingContext";
import { useProfile } from "@/context/ProfileContext";
import { useServer } from "@/context/ServerContext";
import { EXPORT_AI_SUMMARY_ENABLED, TRANSLATE_AI_ENABLED } from "@/utils/ai-features";
import { shouldHideChatAi } from "@/utils/chat-ai";
import { PasscodeModal } from "@/components/PasscodeModal";
import { EmojiPickerModal } from "@/components/EmojiPickerModal";
import { NOTIFICATION_SOUNDS, getSoundLabel } from "@/utils/notifications";
import { LANGUAGES, getLanguageByCode } from "@/utils/languages";
import { leaveDirectChatAfterBlock, useUserSafety } from "@/hooks/useUserSafety";
import { isServerUuid } from "@/utils/safety";

export default function ChatSettingsScreen() {
  const { id, selectedIds } = useLocalSearchParams<{ id: string; selectedIds?: string }>();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === "dark";
  const colors = isDark ? Colors.dark : Colors.light;
  const insets = useSafeAreaInsets();
  const {
    chats,
    setChatPasscode,
    removeChatPasscode,
    verifyChatPasscode,
    enableChatEncryption,
    disableChatEncryption,
    generateChatPdfHtml,
    getChatMessages,
    getDecryptedMessages,
    getContactById,
    replaceChatMessages,
    deleteChat,
    pinChat,
    myId,
    muteChat,
    setNotificationSound,
    setReadReceiptsEnabled,
    setChatTypingEmoji,
    setChatRecipientLanguage,
  } = useMessaging();

  const { profile } = useProfile();
  const { promptReport, promptBlock, isBlocked, reportSheet } = useUserSafety();
  const {
    serverUserId,
    exportServerChatAsText,
    exportServerChat,
    summarizeChatForExport,
    fetchServerUser,
    backupLocalChat,
    listBackups,
    restoreBackup,
    deleteBackup,
  } = useServer();

  const chat = chats.find((c) => c.id === id);
  const [selfAccountType, setSelfAccountType] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!serverUserId) {
      setSelfAccountType(null);
      return;
    }
    let active = true;
    fetchServerUser(serverUserId).then((user) => {
      if (active) setSelfAccountType(user?.accountType ?? null);
    }).catch(() => {
      if (active) setSelfAccountType(null);
    });
    return () => { active = false; };
  }, [serverUserId, fetchServerUser]);
  const hideChatAi = shouldHideChatAi({
    myAccountType: selfAccountType,
    hasChildMember: chat?.hasChildMember,
  });
  const topPad = Platform.OS === "web" ? Math.max(insets.top, 67) : insets.top;

  const [showSetPasscode, setShowSetPasscode] = useState(false);
  const [showTypingEmojiPicker, setShowTypingEmojiPicker] = useState(false);
  const [showVerifyOld, setShowVerifyOld] = useState(false);
  const [newPasscode, setNewPasscode] = useState("");
  const [newPasscodeRepeat, setNewPasscodeRepeat] = useState("");
  const [recoveryEmail, setRecoveryEmail] = useState(chat?.recoveryEmail || "");
  const [hint, setHint] = useState(chat?.passcodeHint || "");
  const [passcodeStep, setPasscodeStep] = useState<"enter" | "repeat">("enter");
  const [exporting, setExporting] = useState(false);
  const [exportingText, setExportingText] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [lastBackedUpAt, setLastBackedUpAt] = useState<number | null>(null);
  const [showSoundPicker, setShowSoundPicker] = useState(false);
  const [showTranslatePicker, setShowTranslatePicker] = useState(false);
  const [showPdfExportOptions, setShowPdfExportOptions] = useState(false);
  const [pdfScope, setPdfScope] = useState<"whole" | "selected">("whole");
  const [pdfStyle, setPdfStyle] = useState<PdfExportStyle>("personal");
  const [pdfAppendix, setPdfAppendix] = useState<"none" | "summary" | "bullets">("none");
  const [aiExportConsent, setAiExportConsent] = useState(false);
  const [pdfPrivacyReview, setPdfPrivacyReview] = useState(false);
  const [pdfShowParticipantNames, setPdfShowParticipantNames] = useState(true);
  const [pdfExcludedMessageIds, setPdfExcludedMessageIds] = useState<string[]>([]);
  const [pdfLocalMessages, setPdfLocalMessages] = useState<PdfExportMessage[]>([]);
  const [pdfResolvedMessages, setPdfResolvedMessages] = useState<PdfExportMessage[]>([]);
  const [pdfSourceLabel, setPdfSourceLabel] = useState("Messages available on this device");
  const [pdfLoadingMessages, setPdfLoadingMessages] = useState(false);
  const [pdfFullHistoryAvailable, setPdfFullHistoryAvailable] = useState(true);
  const selectedMessageIds = typeof selectedIds === "string"
    ? selectedIds.split(",").filter(Boolean)
    : [];

  const recipientLang = chat?.recipientLanguage
    ? getLanguageByCode(chat.recipientLanguage)
    : undefined;

  // Load last backup timestamp on mount
  useEffect(() => {
    if (!serverUserId || !chat) return;
    listBackups().then((backups) => {
      const match = backups.find((b) => b.localChatId === id);
      if (match) setLastBackedUpAt(match.backedUpAt);
    });
  }, [id, serverUserId]);

  if (!chat) return null;

  const hasPasscode = !!chat.passcodeHash;

  // Export full history as a .txt file and share it
  const handleExportText = async () => {
    setExportingText(true);
    try {
      let text: string | null = null;

      if (chat.isServerChat) {
        // Fetch ALL messages from server (no pagination limit)
        text = await exportServerChatAsText(id);
      }

      if (!text) {
        // Fall back to locally-loaded messages
        const msgs = getChatMessages(id);
        const lines = [
          `ZIVR Chat Export`,
          `Chat: ${chat.name}`,
          `Exported: ${new Date().toISOString()}`,
          `Messages: ${msgs.length}`,
          "─".repeat(60),
          "",
          ...msgs.map((m) => {
            const d = new Date(m.timestamp);
            const time = d.toLocaleString("en-US", {
              month: "short", day: "numeric", year: "numeric",
              hour: "2-digit", minute: "2-digit",
            });
            const label = m.senderId === "me" ? "You" : m.text;
            return m.audioAttachment
              ? `[${time}] ${label}: [Voice Message]`
              : m.imageAttachment
              ? `[${time}] ${label}: [Image]`
              : `[${time}] ${label}: ${m.text}`;
          }),
        ];
        text = lines.join("\n");
      }

      const filename = `zivr-${chat.name.replace(/[^a-z0-9]/gi, "-").toLowerCase()}-${Date.now()}.txt`;
      const uri = `${FileSystem.cacheDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(uri, text, { encoding: FileSystem.EncodingType.UTF8 });
      await Sharing.shareAsync(uri, {
        mimeType: "text/plain",
        dialogTitle: `${chat.name} — Message History`,
        UTI: "public.plain-text",
      });
    } catch {
      Alert.alert("Export failed", "Could not export messages. Please try again.");
    } finally {
      setExportingText(false);
    }
  };

  // Back up local chat messages (as JSON blob) to the server
  const handleCloudBackup = async () => {
    if (!serverUserId) {
      Alert.alert("Not connected", "You need a server account to use cloud backup.");
      return;
    }
    setBackingUp(true);
    try {
      const msgs = getChatMessages(id);
      const payload = JSON.stringify(msgs);
      const ok = await backupLocalChat({
        localChatId: id,
        chatName: chat.name,
        encryptedData: payload,
        messageCount: msgs.length,
      });
      if (ok) {
        const now = Date.now();
        setLastBackedUpAt(now);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Alert.alert("Backup saved ✓", `${msgs.length} messages backed up to your ZIVR account.`);
      } else {
        Alert.alert("Backup failed", "Could not save backup. Please try again.");
      }
    } catch {
      Alert.alert("Backup failed", "An unexpected error occurred.");
    } finally {
      setBackingUp(false);
    }
  };

  // Restore messages from cloud backup
  const handleRestoreBackup = async () => {
    Alert.alert(
      "Restore from backup?",
      "This will reload your messages from the last cloud backup. Current local messages will be replaced.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Restore",
          onPress: async () => {
            setRestoring(true);
            try {
              const data = await restoreBackup(id);
              if (!data) {
                Alert.alert("No backup found", "There is no cloud backup for this chat.");
                return;
              }
              const msgs = JSON.parse(data) as unknown[];
              if (!Array.isArray(msgs)) throw new Error("Invalid backup data");
              await replaceChatMessages(id, msgs as Parameters<typeof replaceChatMessages>[1]);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              Alert.alert("Restored ✓", `${msgs.length} messages restored from backup.`);
            } catch {
              Alert.alert("Restore failed", "Could not restore backup. The data may be corrupted.");
            } finally {
              setRestoring(false);
            }
          },
        },
      ]
    );
  };

  const handleToggleEncryption = async () => {
    if (chat.isEncrypted) {
      Alert.alert(
        "Remove device lock",
        "Message text on this device will be stored as plain text.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Disable",
            style: "destructive",
            onPress: async () => {
              await disableChatEncryption(id);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            },
          },
        ]
      );
    } else {
      try {
        await enableChatEncryption(id);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Alert.alert(
          "Chat locked",
          "This chat is now locked on this device.",
          [{ text: "Got it" }]
        );
      } catch (e: any) {
        Alert.alert("Could not lock this chat", e?.message || "Could not lock this chat. Please try again.");
      }
    }
  };

  const handleRemovePasscode = () => {
    Alert.alert("Remove Passcode", "Are you sure you want to remove the passcode lock?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          await removeChatPasscode(id);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        },
      },
    ]);
  };

  const handleSavePasscode = async () => {
    if (newPasscode.length < 4) {
      Alert.alert("Invalid passcode", "Please enter at least 4 digits.");
      return;
    }
    if (newPasscode !== newPasscodeRepeat) {
      Alert.alert("Passcodes don't match", "Please try again.");
      setNewPasscodeRepeat("");
      setPasscodeStep("enter");
      return;
    }
    await setChatPasscode(id, newPasscode, recoveryEmail || undefined, hint || undefined);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setShowSetPasscode(false);
    setNewPasscode("");
    setNewPasscodeRepeat("");
    setPasscodeStep("enter");
  };

  const openPdfExportOptions = async () => {
    setPdfScope(selectedMessageIds.length > 0 ? "selected" : "whole");
    setPdfStyle("personal");
    setPdfAppendix("none");
    setAiExportConsent(false);
    setPdfPrivacyReview(false);
    setPdfShowParticipantNames(true);
    setPdfExcludedMessageIds([]);
    const localMessages = getDecryptedMessages(id);
    setPdfLocalMessages(localMessages);
    setPdfResolvedMessages(localMessages);
    setPdfSourceLabel("Messages available on this device");
    setPdfFullHistoryAvailable(!chat.isServerChat);
    setShowPdfExportOptions(true);

    if (!chat.isServerChat) return;
    setPdfLoadingMessages(true);
    const serverExport = await exportServerChat(id);
    if (serverExport) {
      setPdfResolvedMessages(serverExport.messages.map((message) => ({
        id: message.id,
        senderId: message.senderId,
        senderName: message.senderName,
        text: message.type === "text" ? message.text : `[${message.type} attachment]`,
        timestamp: typeof message.createdAt === "number" ? message.createdAt : Number(message.createdAt),
      })));
      setPdfSourceLabel("Complete history available from ZIVR");
      setPdfFullHistoryAvailable(true);
    } else {
      setPdfFullHistoryAvailable(false);
    }
    setPdfLoadingMessages(false);
  };

  const handleExportPDF = async () => {
    if (pdfScope === "selected" && selectedMessageIds.length === 0) {
      Alert.alert("No messages selected", "Return to the chat and select at least one message to export.");
      return;
    }
    if (pdfAppendix !== "none" && !aiExportConsent) {
      Alert.alert("Confirm AI appendix", "Please confirm that the selected export text may be sent to ZIVR's AI service.");
      return;
    }
    if (pdfLoadingMessages) {
      Alert.alert("Preparing messages", "Wait for the complete message list to finish loading before generating the PDF.");
      return;
    }
    if (pdfScope === "whole" && chat.isServerChat && !pdfFullHistoryAvailable) {
      Alert.alert(
        "Full history unavailable",
        "ZIVR could not retrieve the complete thread. Reconnect and reopen PDF export rather than sharing an unreviewed partial copy."
      );
      return;
    }

    setExporting(true);
    try {
      const exportMessages = pdfScope === "selected"
        ? pdfLocalMessages.filter((message) => selectedMessageIds.includes(message.id))
        : pdfResolvedMessages;
      if (pdfScope === "selected") {
        if (exportMessages.length !== selectedMessageIds.length) {
          Alert.alert("Selected messages unavailable", "One or more selected messages are no longer available. Return to the chat and select them again.");
          return;
        }
      }

      const privacy = pdfPrivacyReview
        ? {
            showParticipantNames: pdfShowParticipantNames,
            excludedMessageIds: pdfExcludedMessageIds,
          }
        : undefined;
      const showParticipantNames = privacy?.showParticipantNames !== false;
      const excludedMessageIds = new Set(privacy?.excludedMessageIds ?? []);
      const messagesForAppendix: PdfExportMessage[] = exportMessages;
      const messagesForAi = messagesForAppendix.filter((message) => !excludedMessageIds.has(message.id));
      let appendix: PdfExportAppendix | undefined;
      let appendixUnavailable = false;
      if (EXPORT_AI_SUMMARY_ENABLED && pdfAppendix !== "none" && !hideChatAi) {
        const aiResult = await summarizeChatForExport({
          chatName: showParticipantNames ? chat.name : "Private conversation",
          chatId: chat.id,
          format: pdfAppendix,
          messages: messagesForAi
            .filter((message) => !!message.text?.trim())
            .map((message) => ({
              senderName: showParticipantNames
                ? message.senderName || (message.senderId === "me" ? profile.displayName : message.senderId)
                : "[Participant name redacted]",
              text: message.text,
              timestamp: message.timestamp,
            })),
        });
        if (aiResult) {
          appendix = { format: pdfAppendix, content: aiResult.appendix, sourceTruncated: aiResult.sourceTruncated };
        } else {
          appendixUnavailable = true;
        }
      }

      const html = generateChatPdfHtml(id, {
        style: pdfStyle,
        messages: exportMessages,
        appendix,
        scopeLabel: pdfScope === "selected" ? `${selectedMessageIds.length} selected message${selectedMessageIds.length === 1 ? "" : "s"}` : "Whole thread",
        sourceLabel: pdfScope === "selected" ? "Selected messages available on this device" : pdfSourceLabel,
        privacy,
      });
      const { uri } = await Print.printToFileAsync({ html });
      await Sharing.shareAsync(uri, {
        mimeType: "application/pdf",
        dialogTitle: `${chat.name} — ${pdfStyle === "legal" ? "Message Record" : pdfStyle === "business" ? "Conversation Brief" : "Message Thread"}`,
        UTI: "com.adobe.pdf",
      });
      setShowPdfExportOptions(false);
      if (appendixUnavailable) {
        Alert.alert("PDF exported", "The PDF was created without the optional AI appendix because it could not be generated.");
      }
    } catch (e) {
      Alert.alert("Export failed", "Could not generate PDF. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  const handleSendRecoveryEmail = async () => {
    if (!chat.recoveryEmail) {
      Alert.alert("No recovery email set", "Please set a recovery email first.");
      return;
    }
    const available = await MailComposer.isAvailableAsync();
    if (!available) {
      Alert.alert(
        "Recovery Code",
        "Your passcode hint: " + (chat.passcodeHint || "No hint set.\n\nNote: For security, we cannot display the actual passcode. Please use your hint or reset the passcode."),
        [{ text: "OK" }]
      );
      return;
    }
    await MailComposer.composeAsync({
      recipients: [chat.recoveryEmail],
      subject: "ZIVR — Chat Passcode Recovery",
      body: `Hi,\n\nYou requested passcode recovery for your ZIVR chat "${chat.name}".\n\nYour passcode hint: ${chat.passcodeHint || "No hint set."}\n\nIf you cannot remember your passcode, open ZIVR → Chat Settings → Reset Passcode.\n\nZIVR Team`,
    });
  };

  const handleDeleteChat = () => {
    Alert.alert(
      "Delete Chat",
      "This will permanently delete all messages. This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            await deleteChat(id);
            router.replace("/");
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: topPad,
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Pressable onPress={() => router.back()} style={styles.backBtn} hitSlop={12}>
          <Ionicons name="chevron-back" size={26} color={colors.primary} />
          <Text style={[styles.backText, { color: colors.primary }]}>Back</Text>
        </Pressable>
        <Text style={[styles.headerTitle, { color: colors.text }]}>Chat Settings</Text>
        <View style={{ width: 80 }} />
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.chatName, { color: colors.text }]}>{chat.name}</Text>
        <Text style={[styles.chatType, { color: colors.textSecondary }]}>
          {chat.type === "direct" ? "Direct Message" : "Group Chat"}
        </Text>

        <SectionHeader title="Security" colors={colors} />

        <SettingRow
          icon="lock-closed-outline"
          label="Lock chat on this device"
          subtitle={chat.isEncrypted ? "Locked on this device" : "Lock message text stored on this device"}
          colors={colors}
          right={
            <Switch
              value={!!chat.isEncrypted}
              onValueChange={handleToggleEncryption}
              trackColor={{ false: colors.border, true: colors.primary + "80" }}
              thumbColor={chat.isEncrypted ? colors.primary : colors.textTertiary}
            />
          }
        />

        <SettingRow
          icon="keypad-outline"
          label={hasPasscode ? "Change Passcode" : "Set Passcode Lock"}
          subtitle={hasPasscode ? "Tap to change your 4-6 digit passcode" : "Protect this chat with a passcode"}
          colors={colors}
          onPress={() => {
            setPasscodeStep("enter");
            setNewPasscode("");
            setNewPasscodeRepeat("");
            setShowSetPasscode(true);
          }}
        />

        {hasPasscode && (
          <>
            <SettingRow
              icon="mail-outline"
              label="Send Recovery Email"
              subtitle={chat.recoveryEmail ? `Recovery sent to ${chat.recoveryEmail.replace(/(.{2}).*(@.*)/, "$1***$2")}` : "No recovery email set"}
              colors={colors}
              onPress={handleSendRecoveryEmail}
            />
            <SettingRow
              icon="lock-open-outline"
              label="Remove Passcode"
              subtitle="Unlock this chat for everyone"
              colors={colors}
              onPress={handleRemovePasscode}
              danger
            />
          </>
        )}

        <SectionHeader title="Export & Backup" colors={colors} />

        <SettingRow
          icon="document-text-outline"
          label={exportingText ? "Exporting…" : "Export as Text File"}
          subtitle="Full message history as a shareable .txt file"
          colors={colors}
          onPress={handleExportText}
          disabled={exportingText}
        />

        <SettingRow
          icon="document-outline"
          label={exporting ? "Generating PDF..." : "Export to PDF"}
          subtitle={selectedMessageIds.length > 0 ? `${selectedMessageIds.length} selected message${selectedMessageIds.length === 1 ? "" : "s"} ready to export` : "Choose scope, style, and optional AI appendix"}
          colors={colors}
          onPress={openPdfExportOptions}
          disabled={exporting}
        />

        <SettingRow
          icon={backingUp ? "cloud-upload-outline" : "cloud-upload-outline"}
          label={backingUp ? "Backing up…" : "Back Up to Cloud"}
          subtitle={
            lastBackedUpAt
              ? `Last backed up ${new Date(lastBackedUpAt).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
              : serverUserId
              ? "Save a copy of messages to your ZIVR account"
              : "Sign in to a ZIVR account to enable backup"
          }
          colors={colors}
          onPress={handleCloudBackup}
          disabled={backingUp || !serverUserId}
        />

        {lastBackedUpAt !== null && (
          <SettingRow
            icon={restoring ? "cloud-download-outline" : "cloud-download-outline"}
            label={restoring ? "Restoring…" : "Restore from Backup"}
            subtitle="Reload messages from your last cloud backup"
            colors={colors}
            onPress={handleRestoreBackup}
            disabled={restoring}
          />
        )}

        <SectionHeader title="Organization" colors={colors} />

        <SettingRow
          icon={chat.isPinned ? "pin" : "pin-outline"}
          label={chat.isPinned ? "Unpin Chat" : "Pin to Top"}
          subtitle={chat.isPinned ? "Remove from pinned" : "Always show at the top"}
          colors={colors}
          onPress={() => pinChat(id)}
        />

        <SectionHeader title="Notifications" colors={colors} />

        <SettingRow
          icon={chat.isMuted ? "notifications-off-outline" : "notifications-outline"}
          label={chat.isMuted ? "Unmute Chat" : "Mute Chat"}
          subtitle={chat.isMuted ? "Notifications are silenced" : "Receive alerts for new messages"}
          colors={colors}
          right={
            <Switch
              value={!chat.isMuted}
              onValueChange={() => { Haptics.selectionAsync(); muteChat(id); }}
              trackColor={{ false: colors.border, true: colors.primary + "80" }}
              thumbColor={!chat.isMuted ? colors.primary : colors.textTertiary}
            />
          }
        />

        <SettingRow
          icon="musical-note-outline"
          label="Notification Sound"
          subtitle={getSoundLabel(chat.notificationSound ?? "default")}
          colors={colors}
          onPress={() => setShowSoundPicker(true)}
        />

        <SettingRow
          icon="checkmark-done-outline"
          label="Read Receipts"
          subtitle={chat.readReceiptsEnabled !== false ? "Others can see when you've read their messages" : "Read receipts are hidden"}
          colors={colors}
          right={
            <Switch
              value={chat.readReceiptsEnabled !== false}
              onValueChange={(v) => { Haptics.selectionAsync(); setReadReceiptsEnabled(id, v); }}
              trackColor={{ false: colors.border, true: colors.primary + "80" }}
              thumbColor={chat.readReceiptsEnabled !== false ? colors.primary : colors.textTertiary}
            />
          }
        />

        <SettingRow
          icon="happy-outline"
          label="My Typing Indicator"
          subtitle={
            chat.typingEmoji
              ? `Using ${chat.typingEmoji} (chat override)`
              : profile.typingEmoji
              ? `Using ${profile.typingEmoji} (from profile)`
              : "Animated dots (default)"
          }
          colors={colors}
          onPress={() => setShowTypingEmojiPicker(true)}
        />

        {TRANSLATE_AI_ENABLED && !hideChatAi && <SectionHeader title="Auto-Translate" colors={colors} />}

        {!TRANSLATE_AI_ENABLED && (
          <>
            <SectionHeader title="Auto-Translate" colors={colors} />
            <Text style={{ color: colors.textSecondary, fontSize: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
              Translation isn't available in the beta.
            </Text>
          </>
        )}

        {TRANSLATE_AI_ENABLED && !hideChatAi && <SettingRow
          icon="language-outline"
          label="Recipient's Language"
          subtitle={
            recipientLang
              ? `${recipientLang.flag} Translating to ${recipientLang.name}`
              : "Off — tap to enable auto-translate"
          }
          colors={colors}
          onPress={() => setShowTranslatePicker(true)}
        />}

        {TRANSLATE_AI_ENABLED && !hideChatAi && recipientLang && (
          <SettingRow
            icon="close-circle-outline"
            label="Disable Auto-Translate"
            subtitle="Stop translating messages in this chat"
            colors={colors}
            onPress={async () => {
              await setChatRecipientLanguage(id, undefined);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            }}
          />
        )}

        <SectionHeader title="Safety" colors={colors} />

        {chat.type === "direct" && (() => {
          const otherId = chat.participantIds.find((participantId) => participantId !== myId);
          if (!otherId || !isServerUuid(otherId)) return null;
          const name = getContactById(otherId)?.name ?? chat.name;
          return (
            <>
              <SettingRow
                icon="flag-outline"
                label="Report user"
                subtitle="Send a report to ZIVR moderators"
                colors={colors}
                onPress={() => promptReport({ reportedUserId: otherId, name, chatId: id })}
              />
              <SettingRow
                icon={isBlocked(otherId) ? "lock-open-outline" : "ban-outline"}
                label={isBlocked(otherId) ? "Unblock user" : "Block user"}
                subtitle={isBlocked(otherId) ? "Allow messages from this person again" : "Hide their messages and stop this chat"}
                colors={colors}
                onPress={() => promptBlock(otherId, name, { onBlocked: leaveDirectChatAfterBlock })}
                danger={!isBlocked(otherId)}
              />
            </>
          );
        })()}

        {chat.type === "group" && (
          <SettingRow
            icon="flag-outline"
            label="Report a message"
            subtitle="Long-press a message in the chat to report it"
            colors={colors}
          />
        )}

        <SectionHeader title="Danger Zone" colors={colors} />

        <SettingRow
          icon="trash-outline"
          label="Delete Chat"
          subtitle="Permanently delete all messages"
          colors={colors}
          onPress={handleDeleteChat}
          danger
        />
      </ScrollView>
      {reportSheet}

      <EmojiPickerModal
        visible={showTypingEmojiPicker}
        current={chat.typingEmoji ?? profile.typingEmoji ?? ""}
        title="My Typing Indicator — This Chat"
        onClose={() => setShowTypingEmojiPicker(false)}
        onSelect={(emoji) => setChatTypingEmoji(id, emoji)}
      />

      <Modal visible={showTranslatePicker} animationType="slide" presentationStyle="pageSheet" transparent>
        <Pressable style={styles.soundPickerOverlay} onPress={() => setShowTranslatePicker(false)}>
          <Pressable style={[styles.soundPickerSheet, { backgroundColor: colors.surface }]}>
            <View style={[styles.soundPickerHandle, { backgroundColor: colors.border }]} />
            <Text style={[styles.soundPickerTitle, { color: colors.text }]}>Recipient's Language</Text>
            <Text style={[styles.soundPickerSubtitle, { color: colors.textSecondary }]}>
              Your messages will be auto-translated before sending.
            </Text>
            <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
              {LANGUAGES.map((lang) => {
                const selected = chat?.recipientLanguage === lang.code;
                return (
                  <Pressable
                    key={lang.code}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setChatRecipientLanguage(id, lang.code);
                      setShowTranslatePicker(false);
                    }}
                    style={({ pressed }) => [
                      styles.soundRow,
                      { backgroundColor: selected ? colors.primary + "14" : "transparent", opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View style={[styles.soundIcon, { backgroundColor: selected ? colors.primary + "20" : colors.surfaceSecondary, width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" }]}>
                      <Text style={{ fontSize: 22 }}>{lang.flag}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.soundLabel, { color: selected ? colors.primary : colors.text }]}>{lang.name}</Text>
                      <Text style={[styles.soundDesc, { color: colors.textSecondary }]}>{lang.nativeName}</Text>
                    </View>
                    {selected && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={showSoundPicker} animationType="slide" presentationStyle="pageSheet" transparent>
        <Pressable style={styles.soundPickerOverlay} onPress={() => setShowSoundPicker(false)}>
          <Pressable style={[styles.soundPickerSheet, { backgroundColor: colors.surface }]}>
            <View style={[styles.soundPickerHandle, { backgroundColor: colors.border }]} />
            <Text style={[styles.soundPickerTitle, { color: colors.text }]}>Notification Sound</Text>
            {NOTIFICATION_SOUNDS.map((sound) => {
              const selected = (chat.notificationSound ?? "default") === sound.id;
              return (
                <Pressable
                  key={sound.id}
                  onPress={() => {
                    Haptics.selectionAsync();
                    setNotificationSound(id, sound.id);
                    setShowSoundPicker(false);
                  }}
                  style={({ pressed }) => [
                    styles.soundRow,
                    { backgroundColor: selected ? colors.primary + "14" : "transparent", opacity: pressed ? 0.7 : 1 },
                  ]}
                >
                  <View style={[styles.soundIcon, { backgroundColor: selected ? colors.primary + "20" : colors.surfaceSecondary }]}>
                    <Ionicons name={sound.icon as any} size={18} color={selected ? colors.primary : colors.textSecondary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.soundLabel, { color: selected ? colors.primary : colors.text }]}>{sound.label}</Text>
                    <Text style={[styles.soundDesc, { color: colors.textSecondary }]}>{sound.description}</Text>
                  </View>
                  {selected && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
                </Pressable>
              );
            })}
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={showSetPasscode} animationType="slide" presentationStyle="pageSheet">
        <View style={[styles.modalContainer, { backgroundColor: colors.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
            <Pressable onPress={() => setShowSetPasscode(false)}>
              <Text style={[styles.cancelText, { color: colors.primary }]}>Cancel</Text>
            </Pressable>
            <Text style={[styles.modalTitle, { color: colors.text }]}>Set Passcode</Text>
            <Pressable onPress={handleSavePasscode}>
              <Text style={[styles.saveText, { color: colors.primary, fontFamily: "Inter_600SemiBold" }]}>
                Save
              </Text>
            </Pressable>
          </View>

          <ScrollView style={styles.modalContent} keyboardShouldPersistTaps="handled">
            <View style={[styles.inputSection, { backgroundColor: colors.surface }]}>
              <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
                {passcodeStep === "enter" ? "NEW PASSCODE (4-6 DIGITS)" : "REPEAT PASSCODE"}
              </Text>
              <TextInput
                style={[styles.passcodeInput, { color: colors.text, borderColor: colors.border }]}
                value={passcodeStep === "enter" ? newPasscode : newPasscodeRepeat}
                onChangeText={(v) => {
                  const digits = v.replace(/\D/g, "").slice(0, 6);
                  if (passcodeStep === "enter") setNewPasscode(digits);
                  else setNewPasscodeRepeat(digits);
                }}
                placeholder="••••••"
                placeholderTextColor={colors.textTertiary}
                secureTextEntry
                keyboardType="number-pad"
                maxLength={6}
                autoFocus
              />
              {passcodeStep === "enter" && newPasscode.length >= 4 && (
                <Pressable
                  style={[styles.nextBtn, { backgroundColor: colors.primary }]}
                  onPress={() => setPasscodeStep("repeat")}
                >
                  <Text style={styles.nextBtnText}>Next</Text>
                </Pressable>
              )}
            </View>

            <View style={[styles.inputSection, { backgroundColor: colors.surface, marginTop: 16 }]}>
              <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>RECOVERY EMAIL (OPTIONAL)</Text>
              <TextInput
                style={[styles.textInput, { color: colors.text, borderColor: colors.border }]}
                value={recoveryEmail}
                onChangeText={setRecoveryEmail}
                placeholder="your@email.com"
                placeholderTextColor={colors.textTertiary}
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>

            <View style={[styles.inputSection, { backgroundColor: colors.surface, marginTop: 16 }]}>
              <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>PASSCODE HINT (OPTIONAL)</Text>
              <TextInput
                style={[styles.textInput, { color: colors.text, borderColor: colors.border }]}
                value={hint}
                onChangeText={setHint}
                placeholder="e.g. My favorite year"
                placeholderTextColor={colors.textTertiary}
              />
            </View>

            <Text style={[styles.infoText, { color: colors.textTertiary }]}>
              The passcode is hashed and stored locally. We never have access to your passcode.
              If you forget it, use your recovery email or hint to reset.
            </Text>
          </ScrollView>
        </View>
      </Modal>

      <Modal
        visible={showPdfExportOptions}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowPdfExportOptions(false)}
      >
        <View style={[styles.pdfModal, { backgroundColor: colors.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
            <Pressable onPress={() => setShowPdfExportOptions(false)}>
              <Text style={[styles.cancelText, { color: colors.primary }]}>Cancel</Text>
            </Pressable>
            <Text style={[styles.modalTitle, { color: colors.text }]}>Export PDF</Text>
            <View style={{ width: 52 }} />
          </View>
          <ScrollView contentContainerStyle={styles.pdfModalContent}>
            <Text style={[styles.pdfIntro, { color: colors.textSecondary }]}>
              Choose what to include and how the PDF should be formatted. Exported content is shared using your device's normal PDF share sheet.
            </Text>

            <Text style={[styles.pdfSectionTitle, { color: colors.textTertiary }]}>MESSAGES</Text>
            <View style={[styles.pdfCard, { backgroundColor: colors.surface }]}>
              <PdfOption
                label="Whole thread"
                subtitle={
                  chat.isServerChat
                    ? pdfLoadingMessages
                      ? "Loading the complete history from ZIVR…"
                      : pdfFullHistoryAvailable
                        ? "Complete history loaded and ready for review"
                        : "Complete history unavailable — reconnect and reopen export"
                    : "Messages available on this device"
                }
                selected={pdfScope === "whole"}
                disabled={chat.isServerChat && (pdfLoadingMessages || !pdfFullHistoryAvailable)}
                colors={colors}
                onPress={() => setPdfScope("whole")}
              />
              <PdfOption
                label="Selected messages"
                subtitle={selectedMessageIds.length ? `${selectedMessageIds.length} message${selectedMessageIds.length === 1 ? "" : "s"} selected in this chat` : "Select messages from the chat screen first"}
                selected={pdfScope === "selected"}
                disabled={!selectedMessageIds.length}
                colors={colors}
                onPress={() => setPdfScope("selected")}
              />
            </View>

            <Text style={[styles.pdfSectionTitle, { color: colors.textTertiary }]}>FORMAT</Text>
            <View style={[styles.pdfCard, { backgroundColor: colors.surface }]}>
              <PdfOption
                label="Legal"
                subtitle="Plain record layout with message IDs and export details"
                selected={pdfStyle === "legal"}
                colors={colors}
                onPress={() => setPdfStyle("legal")}
              />
              <PdfOption
                label="Business"
                subtitle="Clean, structured format for working reference"
                selected={pdfStyle === "business"}
                colors={colors}
                onPress={() => setPdfStyle("business")}
              />
              <PdfOption
                label="Personal"
                subtitle="Friendly, easy-to-read conversation format"
                selected={pdfStyle === "personal"}
                colors={colors}
                onPress={() => setPdfStyle("personal")}
              />
            </View>

            <Text style={[styles.pdfSectionTitle, { color: colors.textTertiary }]}>PRIVACY REVIEW (OPTIONAL)</Text>
            <View style={[styles.pdfCard, { backgroundColor: colors.surface }]}>
              {pdfLoadingMessages && (
                <View style={styles.pdfLoadingReview}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.pdfOptionLabel, { color: colors.text }]}>Loading the review set</Text>
                    <Text style={[styles.pdfOptionSubtitle, { color: colors.textSecondary }]}>
                      Privacy controls will appear after the complete server history is ready.
                    </Text>
                  </View>
                </View>
              )}
              {!pdfLoadingMessages && (
                <>
              <View style={[styles.pdfPrivacyToggle, { borderBottomColor: colors.border }]}>
                <View style={styles.pdfPrivacyIcon}>
                  <Ionicons name="shield-checkmark-outline" size={20} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.pdfOptionLabel, { color: colors.text }]}>Review for privacy before sharing</Text>
                  <Text style={[styles.pdfOptionSubtitle, { color: colors.textSecondary }]}>
                    Hide participant names or leave out individual messages without changing this chat.
                  </Text>
                </View>
                <Switch
                  testID="pdf-privacy-review-toggle"
                  value={pdfPrivacyReview}
                  onValueChange={(value) => {
                    Haptics.selectionAsync();
                    setPdfPrivacyReview(value);
                  }}
                  trackColor={{ false: colors.border, true: colors.primary + "80" }}
                  thumbColor={pdfPrivacyReview ? colors.primary : colors.textTertiary}
                />
              </View>

              {pdfPrivacyReview && (
                <>
                  <View style={styles.pdfPrivacyToggle}>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.pdfOptionLabel, { color: colors.text }]}>Show participant names</Text>
                      <Text style={[styles.pdfOptionSubtitle, { color: colors.textSecondary }]}>
                        {pdfShowParticipantNames ? "Names will appear in the PDF." : "Names and the conversation title will be replaced."}
                      </Text>
                    </View>
                    <Switch
                      testID="pdf-show-participant-names-toggle"
                      value={pdfShowParticipantNames}
                      onValueChange={(value) => {
                        Haptics.selectionAsync();
                        setPdfShowParticipantNames(value);
                      }}
                      trackColor={{ false: colors.border, true: colors.primary + "80" }}
                      thumbColor={pdfShowParticipantNames ? colors.primary : colors.textTertiary}
                    />
                  </View>

                  <View style={[styles.pdfExcludedSection, { borderTopColor: colors.border }]}>
                    <Text style={[styles.pdfOptionLabel, { color: colors.text }]}>Messages to exclude</Text>
                    <Text style={[styles.pdfOptionSubtitle, { color: colors.textSecondary }]}>
                      Tap a message to exclude its text from the shared PDF.
                    </Text>
                    {(() => {
                      const reviewMessages = (pdfScope === "selected" ? pdfLocalMessages : pdfResolvedMessages)
                        .filter((message) => !message.deleted)
                        .filter((message) => pdfScope === "whole" || selectedMessageIds.includes(message.id))
                        .sort((a, b) => a.timestamp - b.timestamp);
                      if (!reviewMessages.length) {
                        return (
                          <Text style={[styles.pdfEmptyReview, { color: colors.textTertiary }]}>
                            No messages are available for review on this device.
                          </Text>
                        );
                      }
                      return reviewMessages.map((message) => {
                        const excluded = pdfExcludedMessageIds.includes(message.id);
                        const sender = message.senderId === "me"
                          ? profile.displayName
                          : getContactById(message.senderId)?.name ?? message.senderId ?? "Participant";
                        const preview = message.text?.trim() || (message.audioAttachment ? "Audio message" : message.imageAttachment ? "Image message" : "Attachment");
                        return (
                          <Pressable
                            key={message.id}
                            testID={`pdf-exclude-message-${message.id}`}
                            onPress={() => {
                              Haptics.selectionAsync();
                              setPdfExcludedMessageIds((current) =>
                                current.includes(message.id)
                                  ? current.filter((messageId) => messageId !== message.id)
                                  : [...current, message.id]
                              );
                            }}
                            style={({ pressed }) => [
                              styles.pdfMessageReviewRow,
                              { borderTopColor: colors.border, opacity: pressed ? 0.7 : 1 },
                            ]}
                          >
                            <Ionicons
                              name={excluded ? "checkbox" : "square-outline"}
                              size={21}
                              color={excluded ? colors.primary : colors.textTertiary}
                            />
                            <View style={{ flex: 1 }}>
                              <Text style={[styles.pdfReviewSender, { color: colors.text }]} numberOfLines={1}>{sender}</Text>
                              <Text style={[styles.pdfReviewPreview, { color: colors.textSecondary }]} numberOfLines={2}>{preview}</Text>
                            </View>
                            <Text style={[styles.pdfReviewDate, { color: colors.textTertiary }]}>
                              {new Date(message.timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                            </Text>
                          </Pressable>
                        );
                      });
                    })()}
                  </View>
                </>
              )}
                </>
              )}
            </View>

            <Text style={[styles.pdfSectionTitle, { color: colors.textTertiary }]}>OPTIONAL AI APPENDIX</Text>
            {!EXPORT_AI_SUMMARY_ENABLED ? (
              <Text style={{ color: colors.textSecondary, fontSize: 14, paddingHorizontal: 4, paddingBottom: 12 }}>
                An AI summary isn't available in the beta.
              </Text>
            ) : (
            <View style={[styles.pdfCard, { backgroundColor: colors.surface }]}>
              <PdfOption label="None" subtitle="Export messages only" selected={pdfAppendix === "none"} colors={colors} onPress={() => setPdfAppendix("none")} />
              <PdfOption label="Summary" subtitle="Add a concise AI-generated overview" selected={pdfAppendix === "summary"} colors={colors} onPress={() => setPdfAppendix("summary")} />
              <PdfOption label="Key points" subtitle="Add AI-generated bullet points" selected={pdfAppendix === "bullets"} colors={colors} onPress={() => setPdfAppendix("bullets")} />
            </View>

            )}

            {EXPORT_AI_SUMMARY_ENABLED && pdfAppendix !== "none" && (
              <Pressable
                style={[styles.aiConsent, { backgroundColor: colors.primary + "10", borderColor: colors.primary + "35" }]}
                onPress={() => setAiExportConsent((value) => !value)}
              >
                <Ionicons
                  name={aiExportConsent ? "checkbox" : "square-outline"}
                  size={22}
                  color={colors.primary}
                />
                <Text style={[styles.aiConsentText, { color: colors.textSecondary }]}>
                  I understand that the export's text will be sent to ZIVR's AI service to generate this optional appendix.
                </Text>
              </Pressable>
            )}

            <Pressable
              style={[styles.pdfExportButton, { backgroundColor: colors.primary, opacity: exporting ? 0.6 : 1 }]}
              disabled={exporting || pdfLoadingMessages || (pdfScope === "whole" && chat.isServerChat && !pdfFullHistoryAvailable)}
              onPress={handleExportPDF}
              testID="pdf-generate-button"
            >
              <Ionicons name="share-outline" size={19} color="#fff" />
              <Text style={styles.pdfExportButtonText}>{exporting ? "Generating PDF…" : "Generate PDF"}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

function PdfOption({
  label,
  subtitle,
  selected,
  disabled,
  colors,
  onPress,
}: {
  label: string;
  subtitle: string;
  selected: boolean;
  disabled?: boolean;
  colors: any;
  onPress: () => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.pdfOption,
        { borderBottomColor: colors.border, opacity: disabled ? 0.45 : pressed ? 0.7 : 1 },
      ]}
    >
      <View style={{ flex: 1 }}>
        <Text style={[styles.pdfOptionLabel, { color: selected ? colors.primary : colors.text }]}>{label}</Text>
        <Text style={[styles.pdfOptionSubtitle, { color: colors.textSecondary }]}>{subtitle}</Text>
      </View>
      <Ionicons name={selected ? "radio-button-on" : "radio-button-off"} size={21} color={selected ? colors.primary : colors.textTertiary} />
    </Pressable>
  );
}

function SectionHeader({ title, colors }: { title: string; colors: any }) {
  return (
    <Text style={[styles.sectionHeader, { color: colors.textTertiary }]}>{title.toUpperCase()}</Text>
  );
}

function SettingRow({
  icon,
  label,
  subtitle,
  colors,
  onPress,
  right,
  danger,
  disabled,
}: {
  icon: string;
  label: string;
  subtitle: string;
  colors: any;
  onPress?: () => void;
  right?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      style={({ pressed }) => [
        styles.settingRow,
        { backgroundColor: colors.surface, opacity: pressed ? 0.7 : disabled ? 0.5 : 1 },
      ]}
    >
      <View style={[styles.settingIcon, { backgroundColor: danger ? "#FF453A20" : colors.primary + "18" }]}>
        <Ionicons
          name={icon as any}
          size={20}
          color={danger ? "#FF453A" : colors.primary}
        />
      </View>
      <View style={styles.settingContent}>
        <Text style={[styles.settingLabel, { color: danger ? "#FF453A" : colors.text }]}>{label}</Text>
        <Text style={[styles.settingSubtitle, { color: colors.textSecondary }]}>{subtitle}</Text>
      </View>
      {right || (onPress && !right && <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />)}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    justifyContent: "space-between",
  },
  backBtn: { flexDirection: "row", alignItems: "center" },
  backText: { fontSize: 16, fontFamily: "Inter_400Regular" },
  headerTitle: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  content: { paddingTop: 24, paddingBottom: 48, gap: 4 },
  chatName: {
    fontSize: 24,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
    marginBottom: 4,
  },
  chatType: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginBottom: 24,
  },
  sectionHeader: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 0.5,
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 6,
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
    marginHorizontal: 16,
    marginBottom: 2,
    borderRadius: 14,
  },
  settingIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  settingContent: { flex: 1 },
  settingLabel: { fontSize: 15, fontFamily: "Inter_500Medium" },
  settingSubtitle: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  modalContainer: { flex: 1 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  cancelText: { fontSize: 16, fontFamily: "Inter_400Regular" },
  saveText: { fontSize: 16 },
  modalContent: { flex: 1, padding: 20 },
  inputSection: {
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  inputLabel: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 0.5,
  },
  passcodeInput: {
    fontSize: 28,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
    borderBottomWidth: 2,
    paddingVertical: 8,
    letterSpacing: 12,
  },
  textInput: {
    fontSize: 16,
    fontFamily: "Inter_400Regular",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 8,
  },
  nextBtn: {
    alignSelf: "flex-end",
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 20,
  },
  nextBtnText: {
    color: "#FFF",
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  infoText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    lineHeight: 18,
    textAlign: "center",
    marginTop: 24,
    paddingHorizontal: 20,
  },
  pdfModal: { flex: 1 },
  pdfModalContent: { padding: 20, paddingBottom: 42 },
  pdfIntro: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    lineHeight: 19,
    marginBottom: 18,
  },
  pdfSectionTitle: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 0.6,
    marginTop: 18,
    marginBottom: 7,
    paddingHorizontal: 4,
  },
  pdfCard: {
    borderRadius: 14,
    overflow: "hidden",
  },
  pdfOption: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pdfOptionLabel: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  pdfOptionSubtitle: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 3, lineHeight: 16 },
  pdfPrivacyToggle: {
    minHeight: 72,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  pdfLoadingReview: {
    minHeight: 82,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 14,
  },
  pdfPrivacyIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(10,132,255,0.10)",
  },
  pdfExcludedSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 15,
    paddingTop: 13,
    paddingBottom: 4,
  },
  pdfEmptyReview: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    paddingVertical: 14,
  },
  pdfMessageReviewRow: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 12,
    paddingTop: 10,
  },
  pdfReviewSender: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  pdfReviewPreview: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2, lineHeight: 16 },
  pdfReviewDate: { fontSize: 11, fontFamily: "Inter_400Regular", alignSelf: "flex-start", paddingTop: 2 },
  aiConsent: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    marginTop: 12,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  aiConsentText: { flex: 1, fontSize: 12, fontFamily: "Inter_400Regular", lineHeight: 18 },
  pdfExportButton: {
    marginTop: 24,
    minHeight: 50,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 8,
  },
  pdfExportButtonText: { color: "#fff", fontSize: 16, fontFamily: "Inter_600SemiBold" },
  soundPickerOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "flex-end",
  },
  soundPickerSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingBottom: 40,
    paddingTop: 12,
    gap: 2,
  },
  soundPickerHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 16,
  },
  soundPickerTitle: {
    fontSize: 17,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
    marginBottom: 4,
  },
  soundPickerSubtitle: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginBottom: 12,
    paddingHorizontal: 8,
  },
  soundRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  soundIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  soundLabel: { fontSize: 15, fontFamily: "Inter_500Medium" },
  soundDesc: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 1 },
});
