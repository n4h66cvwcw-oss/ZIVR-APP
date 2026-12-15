import { Feather, Ionicons } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  Alert,
  FlatList,
  Image,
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
import {
  AI_GRADIENTS,
  displayGradientName,
  useProfile,
  type CaptureGuardType,
} from "@/context/ProfileContext";
import { useServer } from "@/context/ServerContext";
import { useParental } from "@/context/ParentalContext";
import { ContactCardWidget } from "@/components/ContactCardWidget";
import { EmojiPickerModal } from "@/components/EmojiPickerModal";
import { NOTIFICATION_SOUNDS, getSoundLabel } from "@/utils/notifications";
import { LANGUAGES, getLanguageByCode } from "@/utils/languages";
import { CHILD_ACCOUNTS_ENABLED } from "@/utils/child-accounts";
import { deletionBlockedByChildren, type LinkedChild } from "@/utils/account-deletion";

const GUARD_TYPES: { type: CaptureGuardType; icon: string; label: string }[] = [
  { type: "ai_gradient", icon: "color-palette",    label: "Gradient Background" },
  { type: "custom_image", icon: "image",            label: "Image / GIF" },
  { type: "custom_text",  icon: "text",             label: "Custom Text" },
  { type: "custom_sound", icon: "musical-notes",    label: "Sound" },
];

export default function ProfileScreen() {
  const colorScheme = useColorScheme();
  const isDark = colorScheme === "dark";
  const colors = isDark ? Colors.dark : Colors.light;
  const insets = useSafeAreaInsets();
  const { profile, updateProfile, resetProfile } = useProfile();
  const { serverUserId, updateServerProfile, previousUserId, switchBackToPreviousUser, fetchRecoveryEmail, updateRecoveryEmail, deleteAccount, signOut } = useServer();
  const { isParentMode, children, setParentMode, loadChildren } = useParental();
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [status, setStatus] = useState(profile.statusMessage);
  const [customText, setCustomText] = useState(profile.captureGuardText);
  const [showDefaultSoundPicker, setShowDefaultSoundPicker] = useState(false);
  const [showTypingEmojiPicker, setShowTypingEmojiPicker] = useState(false);
  const [showLanguagePicker, setShowLanguagePicker] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [savedRecoveryEmail, setSavedRecoveryEmail] = useState("");
  const [savingRecoveryEmail, setSavingRecoveryEmail] = useState(false);
  const [recoveryEmailStatus, setRecoveryEmailStatus] = useState<{ text: string; isError: boolean } | null>(null);
  const [deleteStep, setDeleteStep] = useState<null | "warn" | "confirm">(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deleteRecoveryCode, setDeleteRecoveryCode] = useState("");
  const [deleteChildAccounts, setDeleteChildAccounts] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [serverChildren, setServerChildren] = useState<LinkedChild[] | null>(null);

  useEffect(() => {
    if (!serverUserId) return;
    let cancelled = false;
    fetchRecoveryEmail().then((email) => {
      const existing = email?.trim();
      if (cancelled || !existing) return;
      setSavedRecoveryEmail(existing);
      setRecoveryEmail((current) => current || existing);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [serverUserId, fetchRecoveryEmail]);

  async function handleSaveRecoveryEmail() {
    const clean = recoveryEmail.trim();
    if (!clean || clean === savedRecoveryEmail) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setRecoveryEmailStatus({ text: "Enter a valid email address.", isError: true });
      return;
    }
    setSavingRecoveryEmail(true);
    setRecoveryEmailStatus(null);
    const ok = await updateRecoveryEmail(clean);
    setSavingRecoveryEmail(false);
    if (ok) {
      setSavedRecoveryEmail(clean);
      setRecoveryEmailStatus({ text: "Recovery email saved.", isError: false });
    } else {
      setRecoveryEmailStatus({ text: "Couldn't save recovery email. Try again later.", isError: true });
    }
  }

  const linkedChildren: LinkedChild[] = serverChildren ?? children.map((child) => ({
    id: child.id,
    displayName: child.displayName,
    username: child.username,
  }));

  function openDeleteAccount() {
    setDeleteConfirmation("");
    setDeleteRecoveryCode("");
    setDeleteChildAccounts(false);
    setDeleteError(null);
    setServerChildren(null);
    setDeleteStep("warn");
    void loadChildren();
  }

  async function leaveForOnboarding() {
    await resetProfile();
    router.replace("/onboarding");
  }

  function handleSignOut() {
    Alert.alert(
      "Sign out?",
      "This removes the account from this device. Your ZIVR account stays and can be recovered with your recovery code.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sign out",
          style: "destructive",
          onPress: () => {
            void (async () => {
              try {
                await signOut();
                await leaveForOnboarding();
              } catch {
                Alert.alert("Couldn't sign out", "Your account is still on this device.");
              }
            })();
          },
        },
      ],
    );
  }

  async function handleConfirmDelete() {
    if (deletingAccount) return;
    if (deletionBlockedByChildren(linkedChildren.length, deleteChildAccounts)) {
      setDeleteError("Turn on deletion of these child accounts, or cancel.");
      return;
    }
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      const result = await deleteAccount({
        confirmation: deleteConfirmation,
        recoveryCode: deleteRecoveryCode,
        deleteChildAccounts,
        username: profile.username,
      });
      if (!result.ok) {
        if (result.children?.length) setServerChildren(result.children);
        setDeleteError(result.error);
        return;
      }
      setDeleteStep(null);
      await leaveForOnboarding();
    } catch {
      setDeleteError("Couldn't delete your account. Nothing on this device was removed.");
    } finally {
      setDeletingAccount(false);
    }
  }

  const currentLanguage = profile.primaryLanguage
    ? (getLanguageByCode(profile.primaryLanguage) ?? LANGUAGES[0])
    : LANGUAGES[0];
  const topPad = Platform.OS === "web" ? Math.max(insets.top, 67) : insets.top;

  const selectedGradient =
    AI_GRADIENTS.find((g) => g.id === profile.captureGuardGradientId) ?? AI_GRADIENTS[0];

  const handleSaveProfile = () => {
    updateProfile({ displayName, statusMessage: status });
    if (serverUserId) {
      updateServerProfile(serverUserId, {
        displayName,
        statusMessage: status,
        avatar: profile.avatar,
      });
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const handlePickImage = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images", "livePhotos"],
      allowsEditing: false,
    });
    if (!result.canceled && result.assets.length > 0) {
      await updateProfile({
        captureGuardType: "custom_image",
        captureGuardImageUri: result.assets[0].uri,
      });
    }
  };

  const handlePickSound = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: ["audio/*"],
      copyToCacheDirectory: true,
    });
    if (!result.canceled && result.assets.length > 0) {
      await updateProfile({
        captureGuardType: "custom_sound",
        captureGuardSoundUri: result.assets[0].uri,
      });
    }
  };

  const renderGradientPreview = () => {
    if (profile.captureGuardType === "custom_image" && profile.captureGuardImageUri) {
      return (
        <Image
          source={{ uri: profile.captureGuardImageUri }}
          style={styles.guardPreview}
          resizeMode="cover"
        />
      );
    }
    return (
      <LinearGradient
        colors={selectedGradient.colors as [string, string, ...string[]]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.guardPreview}
      >
        {profile.captureGuardType === "custom_text" && (
          <Text style={styles.guardPreviewText}>
            {profile.captureGuardText || "🔒"}
          </Text>
        )}
        {profile.captureGuardType === "ai_gradient" && (
          <>
            <Text style={styles.guardPreviewEmoji}>🔒</Text>
            <Text style={styles.guardPreviewName}>{displayGradientName(selectedGradient.name)}</Text>
          </>
        )}
        {profile.captureGuardType === "custom_sound" && (
          <Ionicons name="musical-notes" size={40} color="rgba(255,255,255,0.8)" />
        )}
      </LinearGradient>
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
        <Text style={[styles.headerTitle, { color: colors.text }]}>Profile</Text>
        <Pressable onPress={handleSaveProfile}>
          <Text style={[styles.saveText, { color: colors.primary }]}>Save</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}>
        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
            SHARE MY CONTACT
          </Text>
          <View style={{ paddingVertical: 12, paddingHorizontal: 4 }}>
            <ContactCardWidget
              data={{
                name: profile.displayName || "Me",
                username: profile.username,
                avatarUri: profile.avatar,
                statusMessage: profile.statusMessage,
              }}
              compact={false}
            />
          </View>
        </View>

        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
            MY PROFILE
          </Text>
          <View style={[styles.field, { borderBottomColor: colors.border }]}>
            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Name</Text>
            <TextInput
              style={[styles.fieldInput, { color: colors.text }]}
              value={displayName}
              onChangeText={setDisplayName}
              placeholder="Display name"
              placeholderTextColor={colors.textTertiary}
            />
          </View>
          <View style={[styles.field, { borderBottomColor: "transparent" }]}>
            <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Status</Text>
            <TextInput
              style={[styles.fieldInput, { color: colors.text }]}
              value={status}
              onChangeText={setStatus}
              placeholder="Status message"
              placeholderTextColor={colors.textTertiary}
            />
          </View>
        </View>

        <Pressable
          onPress={() => router.push("/blocked-users")}
          style={[styles.section, { backgroundColor: colors.surface }]}
        >
          <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>SAFETY</Text>
          <Text style={{ color: colors.text, fontFamily: "Inter_600SemiBold", fontSize: 16, marginTop: 8 }}>Blocked users</Text>
          <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
            Review people you've blocked and unblock them. Blocking hides their messages and stops them from messaging you.
          </Text>
        </Pressable>

        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
              SCREEN CAPTURE SHIELD
            </Text>
            <Switch
              value={profile.captureGuardEnabled}
              onValueChange={(v) => updateProfile({ captureGuardEnabled: v })}
              trackColor={{ true: colors.primary }}
            />
          </View>
          <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
            Customise what appears when someone tries to screenshot or record your screen.
          </Text>

          {renderGradientPreview()}

          <Text style={[styles.fieldLabel, { color: colors.textTertiary, marginBottom: 8 }]}>
            STYLE
          </Text>
          <View style={styles.guardTypeRow}>
            {GUARD_TYPES.map((g) => {
              const active = profile.captureGuardType === g.type;
              return (
                <Pressable
                  key={g.type}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    if (g.type === "custom_image") {
                      handlePickImage();
                    } else if (g.type === "custom_sound") {
                      handlePickSound();
                    } else {
                      updateProfile({ captureGuardType: g.type });
                    }
                  }}
                  style={[
                    styles.guardTypeBtn,
                    {
                      backgroundColor: active ? colors.primary + "18" : colors.surfaceSecondary,
                      borderColor: active ? colors.primary : "transparent",
                      borderWidth: active ? 1.5 : 0,
                    },
                  ]}
                >
                  <Ionicons
                    name={g.icon as any}
                    size={18}
                    color={active ? colors.primary : colors.textSecondary}
                  />
                  <Text
                    style={[
                      styles.guardTypeText,
                      { color: active ? colors.primary : colors.textSecondary },
                    ]}
                  >
                    {g.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {profile.captureGuardType === "custom_text" && (
            <View
              style={[
                styles.textGuardInput,
                { backgroundColor: colors.surfaceSecondary, borderColor: colors.border },
              ]}
            >
              <TextInput
                style={[styles.fieldInput, { color: colors.text, flex: 1 }]}
                value={customText}
                onChangeText={setCustomText}
                onBlur={() => updateProfile({ captureGuardText: customText })}
                placeholder="Enter text or emoji..."
                placeholderTextColor={colors.textTertiary}
                multiline
              />
            </View>
          )}

          {profile.captureGuardType === "custom_sound" && profile.captureGuardSoundUri && (
            <View style={[styles.soundPill, { backgroundColor: colors.surfaceSecondary }]}>
              <Ionicons name="musical-notes" size={16} color={colors.audioAccent} />
              <Text style={[styles.soundPillText, { color: colors.text }]} numberOfLines={1}>
                Custom sound loaded
              </Text>
              <Pressable onPress={handlePickSound}>
                <Text style={[styles.changeText, { color: colors.primary }]}>Change</Text>
              </Pressable>
            </View>
          )}
        </View>

        {profile.captureGuardType === "ai_gradient" && (
          <View style={[styles.section, { backgroundColor: colors.surface }]}>
            <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
              GRADIENT BACKGROUNDS
            </Text>
            <FlatList
              data={AI_GRADIENTS}
              keyExtractor={(item) => String(item.id)}
              numColumns={3}
              scrollEnabled={false}
              columnWrapperStyle={{ gap: 8 }}
              ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
              renderItem={({ item }) => {
                const active = profile.captureGuardGradientId === item.id;
                return (
                  <Pressable
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      updateProfile({ captureGuardGradientId: item.id });
                    }}
                    style={[
                      styles.gradientThumb,
                      active && { borderColor: colors.primary, borderWidth: 3 },
                    ]}
                  >
                    <LinearGradient
                      colors={item.colors as [string, string, ...string[]]}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={StyleSheet.absoluteFill}
                    />
                    <View style={styles.gradientThumbLabel}>
                      <Text style={styles.gradientThumbText} numberOfLines={1}>
                        {displayGradientName(item.name)}
                      </Text>
                    </View>
                    {active && (
                      <View style={styles.gradientCheckmark}>
                        <Ionicons name="checkmark-circle" size={22} color="#FFF" />
                      </View>
                    )}
                  </Pressable>
                );
              }}
            />
          </View>
        )}
        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
            LANGUAGE & TRANSLATION
          </Text>
          <Pressable
            onPress={() => setShowLanguagePicker(true)}
            style={({ pressed }) => [styles.field, { borderBottomColor: "transparent", opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={[styles.fieldLabel, { color: colors.textSecondary, width: "auto", flex: 1 }]}>
              My Primary Language
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ fontSize: 18 }}>{currentLanguage.flag}</Text>
              <Text style={[styles.fieldInput, { flex: 0, color: colors.primary }]}>
                {currentLanguage.name}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
            </View>
          </Pressable>
          <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
            Used for auto-translation. Messages you send will be translated to the recipient's language automatically.
          </Text>
        </View>

        {/* Family Controls */}
        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
              FAMILY CONTROLS
            </Text>
          </View>
          {previousUserId && (
            <Pressable
              onPress={async () => {
                const ok = await switchBackToPreviousUser();
                if (ok) {
                  await setParentMode(true, previousUserId);
                  Alert.alert("Switched back", "You're now using your own account again.");
                } else {
                  Alert.alert("Switch failed", "Could not restore your previous account.");
                }
              }}
              style={({ pressed }) => [styles.field, { borderBottomColor: "transparent", opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.fieldLabel, { color: "#6C63FF", width: "auto", flex: 1, fontWeight: "600" }]}>
                Switch back to my account
              </Text>
              <Ionicons name="swap-horizontal-outline" size={18} color="#6C63FF" />
            </Pressable>
          )}
          <View style={[styles.field, { borderBottomColor: "transparent" }]}>
            <Text style={[styles.fieldLabel, { color: colors.textSecondary, width: "auto", flex: 1 }]}>
              Parent Mode
            </Text>
            <Switch
              value={isParentMode}
              onValueChange={async (v) => {
                await setParentMode(v, serverUserId ?? undefined);
                if (v) await loadChildren();
              }}
              trackColor={{ false: colors.border, true: "#6C63FF" }}
              thumbColor="#fff"
            />
          </View>
          {CHILD_ACCOUNTS_ENABLED && isParentMode && (
            <Pressable
              onPress={() => router.push("/parental-dashboard" as never)}
              style={({ pressed }) => [styles.field, { borderBottomColor: "transparent", opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.fieldLabel, { color: colors.textSecondary, width: "auto", flex: 1 }]}>
                Manage Children
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                {children.length > 0 && (
                  <Text style={[styles.fieldInput, { flex: 0, color: colors.primary }]}>
                    {children.length} child{children.length > 1 ? "ren" : ""}
                  </Text>
                )}
                <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
              </View>
            </Pressable>
          )}
          {CHILD_ACCOUNTS_ENABLED ? (
            <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
              {isParentMode
                ? "Manage child accounts, set screen time, approve contacts, and review AI-flagged content."
                : "Enable to create monitored child accounts with content filtering and screen time controls."}
            </Text>
          ) : null}
        </View>

        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
            NOTIFICATIONS
          </Text>
          <Pressable
            onPress={() => setShowDefaultSoundPicker(true)}
            style={({ pressed }) => [styles.field, { borderBottomColor: "transparent", opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={[styles.fieldLabel, { color: colors.textSecondary, width: "auto", flex: 1 }]}>
              Default Notification Sound
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={[styles.fieldInput, { flex: 0, color: colors.primary }]}>
                {getSoundLabel(profile.defaultNotificationSound ?? "default")}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
            </View>
          </Pressable>
          <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
            Applied to chats where no per-chat sound is set.
          </Text>
        </View>

        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
            TYPING INDICATOR
          </Text>
          <Pressable
            onPress={() => setShowTypingEmojiPicker(true)}
            style={({ pressed }) => [styles.field, { borderBottomColor: "transparent", opacity: pressed ? 0.7 : 1 }]}
          >
            <Text style={[styles.fieldLabel, { color: colors.textSecondary, width: "auto", flex: 1 }]}>
              My Typing Emoji
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ fontSize: 22 }}>
                {profile.typingEmoji || "···"}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
            </View>
          </Pressable>
          <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
            Others see this emoji animate when you're typing. Can be overridden per chat.
          </Text>
        </View>

        <View style={[styles.section, { backgroundColor: colors.surface }]}>
          <Text style={[styles.sectionTitle, { color: colors.textTertiary }]}>
            ACCOUNT
          </Text>
          {serverUserId ? (
            <>
              <View style={[styles.field, { borderBottomColor: colors.border }]}>
                <Ionicons name="mail-outline" size={18} color={colors.primary} />
                <TextInput
                  style={[styles.fieldInput, { color: colors.text }]}
                  value={recoveryEmail}
                  onChangeText={(text) => { setRecoveryEmail(text); setRecoveryEmailStatus(null); }}
                  placeholder="Recovery email (optional)"
                  placeholderTextColor={colors.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  textContentType="emailAddress"
                  autoComplete="email"
                  editable={!savingRecoveryEmail}
                  onSubmitEditing={handleSaveRecoveryEmail}
                  returnKeyType="done"
                  accessibilityLabel="Recovery email"
                />
                {recoveryEmail.trim() && recoveryEmail.trim() !== savedRecoveryEmail ? (
                  <Pressable
                    onPress={handleSaveRecoveryEmail}
                    disabled={savingRecoveryEmail}
                    accessibilityRole="button"
                    accessibilityLabel="Save recovery email"
                    style={({ pressed }) => ({ opacity: pressed || savingRecoveryEmail ? 0.5 : 1 })}
                  >
                    <Text style={[styles.fieldInput, { flex: 0, color: colors.primary }]}>
                      {savingRecoveryEmail ? "Saving…" : "Save"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              <Text style={[styles.sectionSubtitle, { color: recoveryEmailStatus?.isError ? "#FF453A" : colors.textSecondary }]}>
                {recoveryEmailStatus?.text ?? "Optional. Lets you get a recovery code by email if you lose this device."}
              </Text>
            </>
          ) : null}
          <Pressable
            onPress={() => router.push("/onboarding?recover=1" as never)}
            accessibilityRole="button"
            accessibilityLabel="Recover account with recovery code"
            style={({ pressed }) => [styles.field, { borderBottomColor: "transparent", opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name="key-outline" size={18} color={colors.primary} />
            <Text style={[styles.fieldLabel, { color: colors.text, width: "auto", flex: 1 }]}>
              Recover account
            </Text>
            <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
          </Pressable>
          <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
            Restore your ZIVR account on this device using the recovery code you saved when you joined. Use this if messages fail with a session that needs recovery. This does not sign you out.
          </Text>
          {serverUserId ? (
            <>
              <Pressable
                onPress={handleSignOut}
                accessibilityRole="button"
                accessibilityLabel="Sign out"
                style={({ pressed }) => [styles.field, { borderBottomColor: colors.border, opacity: pressed ? 0.7 : 1 }]}
              >
                <Ionicons name="log-out-outline" size={18} color={colors.textSecondary} />
                <Text style={[styles.fieldLabel, { color: colors.text, width: "auto", flex: 1 }]}>
                  Sign out
                </Text>
              </Pressable>
              <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
                Removes this account from this device. Your ZIVR account stays and can be recovered with your recovery code.
              </Text>
              <Pressable
                onPress={openDeleteAccount}
                accessibilityRole="button"
                accessibilityLabel="Delete account"
                style={({ pressed }) => [styles.field, { borderBottomColor: "transparent", opacity: pressed ? 0.7 : 1 }]}
              >
                <Ionicons name="trash-outline" size={18} color="#FF453A" />
                <Text style={[styles.fieldLabel, { color: "#FF453A", width: "auto", flex: 1 }]}>
                  Delete account
                </Text>
              </Pressable>
              <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
                Permanently delete your account and personal data.
              </Text>
            </>
          ) : null}
        </View>
      </ScrollView>

      <EmojiPickerModal
        visible={showTypingEmojiPicker}
        current={profile.typingEmoji ?? ""}
        title="My Global Typing Emoji"
        onClose={() => setShowTypingEmojiPicker(false)}
        onSelect={(emoji) => updateProfile({ typingEmoji: emoji || undefined })}
      />

      <Modal visible={showLanguagePicker} animationType="slide" presentationStyle="pageSheet" transparent>
        <Pressable style={styles.soundPickerOverlay} onPress={() => setShowLanguagePicker(false)}>
          <Pressable style={[styles.soundPickerSheet, { backgroundColor: colors.surface }]}>
            <View style={[styles.soundPickerHandle, { backgroundColor: colors.border }]} />
            <Text style={[styles.soundPickerTitle, { color: colors.text }]}>My Primary Language</Text>
            <ScrollView style={{ maxHeight: 400 }} showsVerticalScrollIndicator={false}>
              {LANGUAGES.map((lang) => {
                const selected = (profile.primaryLanguage ?? "en") === lang.code;
                return (
                  <Pressable
                    key={lang.code}
                    onPress={() => {
                      Haptics.selectionAsync();
                      updateProfile({
                        primaryLanguage: lang.code,
                        primaryLanguageUserId: serverUserId ?? undefined,
                      });
                      if (serverUserId) {
                        updateServerProfile(serverUserId, { preferredLanguage: lang.code });
                      }
                      setShowLanguagePicker(false);
                    }}
                    style={({ pressed }) => [
                      styles.soundRow,
                      { backgroundColor: selected ? colors.primary + "14" : "transparent", opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View style={[styles.soundIconBox, { backgroundColor: selected ? colors.primary + "20" : colors.surfaceSecondary, width: 44, height: 44, borderRadius: 12 }]}>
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

      <Modal visible={deleteStep !== null} animationType="slide" presentationStyle="pageSheet" transparent>
        <Pressable style={styles.soundPickerOverlay} onPress={() => { if (!deletingAccount) setDeleteStep(null); }}>
          <Pressable style={[styles.soundPickerSheet, { backgroundColor: colors.surface }]}>
            <View style={[styles.soundPickerHandle, { backgroundColor: colors.border }]} />
            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 520 }}>
              {deleteStep === "warn" ? (
                <>
                  <Text style={[styles.soundPickerTitle, { color: colors.text }]}>Delete account</Text>
                  <Text style={[styles.sectionSubtitle, { color: colors.textSecondary, marginTop: 0 }]}>
                    This permanently deletes your ZIVR account. Your profile, cloud backups, push registration, and any agent sub-profiles are removed. Group chats other people are in stay up, with your messages cleared and your name removed. This cannot be undone.
                  </Text>
                  <Text style={[styles.sectionSubtitle, { color: colors.textSecondary }]}>
                    If you have linked child accounts, you will be asked before those are deleted.
                  </Text>
                  <Pressable
                    onPress={() => setDeleteStep("confirm")}
                    accessibilityRole="button"
                    accessibilityLabel="Continue to confirm account deletion"
                    style={({ pressed }) => [styles.deleteButton, { backgroundColor: "#FF453A", opacity: pressed ? 0.8 : 1 }]}
                  >
                    <Text style={styles.deleteButtonText}>Continue</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Text style={[styles.soundPickerTitle, { color: colors.text }]}>Confirm deletion</Text>
                  <Text style={[styles.sectionSubtitle, { color: colors.textSecondary, marginTop: 0 }]}>
                    Type DELETE to confirm. If you saved a recovery code, enter that too.
                  </Text>
                  {linkedChildren.length > 0 ? (
                    <View style={{ gap: 8, marginBottom: 8 }}>
                      <Text style={[styles.fieldLabel, { color: colors.text, width: "auto" }]}>
                        These child accounts are linked to you
                      </Text>
                      {linkedChildren.map((child) => (
                        <Text key={child.id} style={[styles.sectionSubtitle, { color: colors.textSecondary, marginTop: 0 }]}>
                          {child.displayName}{child.username ? ` (@${child.username})` : ""}
                        </Text>
                      ))}
                      <View style={[styles.field, { borderBottomColor: "transparent" }]}>
                        <Text style={[styles.fieldLabel, { color: colors.text, width: "auto", flex: 1 }]}>
                          Also delete these child accounts
                        </Text>
                        <Switch
                          value={deleteChildAccounts}
                          onValueChange={setDeleteChildAccounts}
                          trackColor={{ false: colors.border, true: "#FF453A" }}
                          thumbColor="#fff"
                          accessibilityLabel="Also delete these child accounts"
                        />
                      </View>
                    </View>
                  ) : null}
                  <TextInput
                    value={deleteConfirmation}
                    onChangeText={setDeleteConfirmation}
                    placeholder="Type DELETE"
                    placeholderTextColor={colors.textTertiary}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    editable={!deletingAccount}
                    style={[styles.deleteInput, { color: colors.text, borderColor: colors.border }]}
                    accessibilityLabel="Type DELETE"
                  />
                  <TextInput
                    value={deleteRecoveryCode}
                    onChangeText={setDeleteRecoveryCode}
                    placeholder="Recovery code"
                    placeholderTextColor={colors.textTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!deletingAccount}
                    style={[styles.deleteInput, { color: colors.text, borderColor: colors.border }]}
                    accessibilityLabel="Recovery code"
                  />
                  {deleteError ? (
                    <Text style={[styles.sectionSubtitle, { color: "#FF453A" }]}>{deleteError}</Text>
                  ) : null}
                  <Pressable
                    onPress={() => { void handleConfirmDelete(); }}
                    disabled={deletingAccount || deletionBlockedByChildren(linkedChildren.length, deleteChildAccounts)}
                    accessibilityRole="button"
                    accessibilityLabel="Confirm delete account"
                    style={({ pressed }) => [styles.deleteButton, {
                      backgroundColor: "#FF453A",
                      opacity: pressed || deletingAccount || deletionBlockedByChildren(linkedChildren.length, deleteChildAccounts) ? 0.5 : 1,
                    }]}
                  >
                    <Text style={styles.deleteButtonText}>{deletingAccount ? "Deleting…" : "Delete account"}</Text>
                  </Pressable>
                </>
              )}
              <Pressable
                onPress={() => { if (!deletingAccount) setDeleteStep(null); }}
                accessibilityRole="button"
                accessibilityLabel="Cancel account deletion"
                style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, paddingVertical: 12 }]}
              >
                <Text style={[styles.soundLabel, { color: colors.textSecondary, textAlign: "center" }]}>Cancel</Text>
              </Pressable>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={showDefaultSoundPicker} animationType="slide" presentationStyle="pageSheet" transparent>
        <Pressable style={styles.soundPickerOverlay} onPress={() => setShowDefaultSoundPicker(false)}>
          <Pressable style={[styles.soundPickerSheet, { backgroundColor: colors.surface }]}>
            <View style={[styles.soundPickerHandle, { backgroundColor: colors.border }]} />
            <Text style={[styles.soundPickerTitle, { color: colors.text }]}>Default Notification Sound</Text>
            {NOTIFICATION_SOUNDS.map((sound) => {
              const selected = (profile.defaultNotificationSound ?? "default") === sound.id;
              return (
                <Pressable
                  key={sound.id}
                  onPress={() => {
                    Haptics.selectionAsync();
                    updateProfile({ defaultNotificationSound: sound.id });
                    setShowDefaultSoundPicker(false);
                  }}
                  style={({ pressed }) => [
                    styles.soundRow,
                    { backgroundColor: selected ? colors.primary + "14" : "transparent", opacity: pressed ? 0.7 : 1 },
                  ]}
                >
                  <View style={[styles.soundIconBox, { backgroundColor: selected ? colors.primary + "20" : colors.surfaceSecondary }]}>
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
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: { flexDirection: "row", alignItems: "center" },
  backText: { fontSize: 16, fontFamily: "Inter_400Regular" },
  headerTitle: { fontSize: 17, fontFamily: "Inter_600SemiBold" },
  saveText: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  section: {
    marginTop: 20,
    marginHorizontal: 16,
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  sectionSubtitle: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    lineHeight: 18,
    marginTop: -4,
  },
  field: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
    gap: 12,
  },
  fieldLabel: {
    fontSize: 14,
    fontFamily: "Inter_500Medium",
    width: 56,
  },
  fieldInput: {
    flex: 1,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  guardPreview: {
    width: "100%",
    height: 140,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  guardPreviewText: {
    color: "rgba(255,255,255,0.9)",
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
    paddingHorizontal: 16,
  },
  guardPreviewEmoji: {
    fontSize: 36,
    color: "rgba(255,255,255,0.9)",
  },
  guardPreviewName: {
    color: "rgba(255,255,255,0.6)",
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    letterSpacing: 2,
    textTransform: "uppercase",
    marginTop: 8,
  },
  guardTypeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  guardTypeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
  },
  guardTypeText: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
  },
  textGuardInput: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 70,
  },
  soundPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 12,
  },
  soundPillText: {
    flex: 1,
    fontSize: 14,
    fontFamily: "Inter_400Regular",
  },
  changeText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  gradientThumb: {
    flex: 1,
    height: 90,
    borderRadius: 12,
    overflow: "hidden",
    justifyContent: "flex-end",
    borderWidth: 0,
  },
  gradientThumbLabel: {
    backgroundColor: "rgba(0,0,0,0.3)",
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  gradientThumbText: {
    color: "#FFF",
    fontSize: 10,
    fontFamily: "Inter_500Medium",
  },
  gradientCheckmark: {
    position: "absolute",
    top: 6,
    right: 6,
  },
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
    marginBottom: 12,
  },
  soundRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  soundIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  soundLabel: { fontSize: 15, fontFamily: "Inter_500Medium" },
  soundDesc: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 1 },
  deleteInput: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    fontFamily: "Inter_400Regular",
    marginBottom: 10,
  },
  deleteButton: {
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 8,
  },
  deleteButtonText: {
    color: "#FFF",
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
});
