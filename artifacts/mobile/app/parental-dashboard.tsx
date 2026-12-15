import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useColorScheme,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Colors from "@/constants/colors";
import {
  useParental,
  type ChildAccount,
  type ContentAlertThreshold,
} from "@/context/ParentalContext";
import { Avatar } from "@/components/Avatar";
import { CHILD_ACCOUNTS_ENABLED } from "@/utils/child-accounts";

const DAYS = [
  { key: "mon", label: "M" },
  { key: "tue", label: "T" },
  { key: "wed", label: "W" },
  { key: "thu", label: "T" },
  { key: "fri", label: "F" },
  { key: "sat", label: "S" },
  { key: "sun", label: "S" },
];

function ChildCard({
  child,
  colors,
  onPress,
}: {
  child: ChildAccount;
  colors: typeof Colors.dark;
  onPress: () => void;
}) {
  const hasAlerts = child.unflaggedCount > 0;
  return (
    <Pressable
      style={[styles.childCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
      onPress={onPress}
    >
      <Avatar
        name={child.displayName}
        size={50}
      />
      <View style={styles.childInfo}>
        <Text style={[styles.childName, { color: colors.text }]}>{child.displayName}</Text>
        <Text style={[styles.childSub, { color: colors.textSecondary }]}>
          {child.isOnline ? "🟢 Online" : "⚫ Offline"}
          {child.username ? `  •  @${child.username}` : ""}
        </Text>
      </View>
      {hasAlerts && (
        <View style={styles.flagBadge}>
          <Text style={styles.flagBadgeText}>{child.unflaggedCount}</Text>
        </View>
      )}
      <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
    </Pressable>
  );
}

export default function ParentalDashboard() {
  const isDark = useColorScheme() === "dark";
  const colors = isDark ? Colors.dark : Colors.light;
  const insets = useSafeAreaInsets();
  const {
    children,
    loadChildren,
    createChildAccount,
    loadAlertPreference,
    updateAlertPreference,
  } = useParental();

  const [showAddChild, setShowAddChild] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUsername, setNewUsername] = useState("");
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [alertThreshold, setAlertThreshold] = useState<ContentAlertThreshold>("medium");
  const [loadingAlertThreshold, setLoadingAlertThreshold] = useState(true);
  const [savingAlertThreshold, setSavingAlertThreshold] = useState(false);

  useEffect(() => {
    void loadChildren();
    void loadAlertPreference()
      .then(setAlertThreshold)
      .finally(() => setLoadingAlertThreshold(false));
  }, [loadAlertPreference, loadChildren]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadChildren();
    setRefreshing(false);
  }, [loadChildren]);

  const handleAddChild = async () => {
    if (!CHILD_ACCOUNTS_ENABLED) {
      Alert.alert("Child accounts are turned off.");
      return;
    }
    if (!newName.trim()) {
      Alert.alert("Name required", "Please enter a display name for the child account.");
      return;
    }
    setAdding(true);
    const id = await createChildAccount({
      displayName: newName.trim(),
      username: newUsername.trim() || undefined,
    });
    setAdding(false);
    if (id) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setShowAddChild(false);
      setNewName("");
      setNewUsername("");
    } else {
      Alert.alert("Error", "Could not create child account. The username may already be taken.");
    }
  };

  const handleAlertThresholdChange = async (next: ContentAlertThreshold) => {
    if (next === alertThreshold || loadingAlertThreshold || savingAlertThreshold) return;
    const previous = alertThreshold;
    setAlertThreshold(next);
    setSavingAlertThreshold(true);
    try {
      await updateAlertPreference(next);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {
      setAlertThreshold(previous);
      Alert.alert("Error", "Could not save alert preferences.");
    } finally {
      setSavingAlertThreshold(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 8, backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
        <Pressable onPress={() => router.back()} hitSlop={12}>
          <Ionicons name="arrow-back" size={24} color={colors.text} />
        </Pressable>
        <Text style={[styles.headerTitle, { color: colors.text }]}>Family Controls</Text>
        {CHILD_ACCOUNTS_ENABLED && (
          <Pressable onPress={() => setShowAddChild(true)} hitSlop={12} accessibilityLabel="Add Child Account">
            <Ionicons name="person-add-outline" size={24} color="#6C63FF" />
          </Pressable>
        )}
      </View>

      {/* Info banner */}
      <View style={[styles.banner, { backgroundColor: "#6C63FF18", borderColor: "#6C63FF30" }]}>
        <Ionicons name="shield-checkmark-outline" size={18} color="#6C63FF" />
        <Text style={[styles.bannerText, { color: colors.textSecondary }]}>
          Monitor activity, set screen time, and approve contacts for your kids.
        </Text>
      </View>

      <View style={[styles.alertPreferenceCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={styles.alertPreferenceHeading}>
          <View style={styles.alertPreferenceIcon}>
            <Ionicons name="notifications-outline" size={18} color="#6C63FF" />
          </View>
          <View style={styles.alertPreferenceCopy}>
            <Text style={[styles.alertPreferenceTitle, { color: colors.text }]}>
              Safety alert notifications
            </Text>
            <Text style={[styles.alertPreferenceDescription, { color: colors.textSecondary }]}>
              Choose which flagged messages send a push notification to you.
            </Text>
          </View>
        </View>
        <View style={styles.alertThresholdOptions}>
          {([
            { value: "all", label: "All", description: "Low, medium & high" },
            { value: "medium", label: "Medium+", description: "Medium & high" },
            { value: "high", label: "High only", description: "High severity" },
          ] as const).map((option) => {
            const selected = alertThreshold === option.value;
            return (
              <Pressable
                key={option.value}
                testID={`alert-threshold-${option.value}`}
                style={[
                  styles.alertThresholdOption,
                  { borderColor: selected ? "#6C63FF" : colors.border },
                  selected && styles.alertThresholdOptionSelected,
                  (loadingAlertThreshold || savingAlertThreshold) && styles.alertThresholdOptionDisabled,
                ]}
                onPress={() => void handleAlertThresholdChange(option.value)}
                disabled={loadingAlertThreshold || savingAlertThreshold}
              >
                <Text style={[styles.alertThresholdLabel, { color: selected ? "#6C63FF" : colors.text }]}>
                  {option.label}
                </Text>
                <Text style={[styles.alertThresholdDescription, { color: colors.textSecondary }]}>
                  {option.description}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[styles.alertPreferenceFootnote, { color: colors.textSecondary }]}>
          Medium+ is the default. You can change this anytime.
        </Text>
      </View>

      {/* Children list */}
      <FlatList
        data={children}
        keyExtractor={(c) => c.id}
        contentContainerStyle={{ padding: 16, gap: 12 }}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Ionicons name="people-outline" size={48} color={colors.textSecondary} />
            <Text style={[styles.emptyTitle, { color: colors.text }]}>No child accounts yet</Text>
            <Text style={[styles.emptySub, { color: colors.textSecondary }]}>
              {CHILD_ACCOUNTS_ENABLED
                ? "Tap the + button to add your first child."
                : "Child accounts are turned off."}
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <ChildCard
            child={item}
            colors={colors}
            onPress={() => router.push(`/parental/${item.id}` as never)}
          />
        )}
      />

      {/* Add child modal */}
      {CHILD_ACCOUNTS_ENABLED && (
      <Modal visible={showAddChild} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: colors.surface }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>Add Child Account</Text>
            <Text style={[styles.modalSub, { color: colors.textSecondary }]}>
              Create a monitored account for your child. You'll be able to set screen time, approve contacts, and review flagged messages.
            </Text>

            <Text style={[styles.label, { color: colors.textSecondary }]}>Display Name *</Text>
            <TextInput
              style={[styles.input, { backgroundColor: colors.background, borderColor: colors.border, color: colors.text }]}
              value={newName}
              onChangeText={setNewName}
              placeholder="e.g. Emma"
              placeholderTextColor={colors.textSecondary}
            />

            <Text style={[styles.label, { color: colors.textSecondary }]}>Username (optional)</Text>
            <TextInput
              style={[styles.input, { backgroundColor: colors.background, borderColor: colors.border, color: colors.text }]}
              value={newUsername}
              onChangeText={setNewUsername}
              placeholder="e.g. emma_2014"
              placeholderTextColor={colors.textSecondary}
              autoCapitalize="none"
            />

            <View style={styles.modalButtons}>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: colors.background }]}
                onPress={() => { setShowAddChild(false); setNewName(""); setNewUsername(""); }}
              >
                <Text style={[styles.modalBtnText, { color: colors.textSecondary }]}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, styles.modalBtnPrimary, { opacity: adding ? 0.6 : 1 }]}
                onPress={handleAddChild}
                disabled={adding}
              >
                <Text style={styles.modalBtnPrimaryText}>{adding ? "Creating…" : "Create Account"}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      )}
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
    borderBottomWidth: 1,
  },
  headerTitle: { fontSize: 18, fontWeight: "700" },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    margin: 16,
    marginBottom: 0,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerText: { fontSize: 13, flex: 1, lineHeight: 18 },
  alertPreferenceCard: {
    marginHorizontal: 16,
    marginTop: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    gap: 12,
  },
  alertPreferenceHeading: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  alertPreferenceIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "#6C63FF18",
    alignItems: "center",
    justifyContent: "center",
  },
  alertPreferenceCopy: { flex: 1, gap: 3 },
  alertPreferenceTitle: { fontSize: 15, fontWeight: "700" },
  alertPreferenceDescription: { fontSize: 13, lineHeight: 18 },
  alertThresholdOptions: { flexDirection: "row", gap: 8 },
  alertThresholdOption: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 5,
    alignItems: "center",
    gap: 3,
  },
  alertThresholdOptionSelected: { backgroundColor: "#6C63FF12" },
  alertThresholdOptionDisabled: { opacity: 0.55 },
  alertThresholdLabel: { fontSize: 13, fontWeight: "700", textAlign: "center" },
  alertThresholdDescription: { fontSize: 10, textAlign: "center" },
  alertPreferenceFootnote: { fontSize: 11, lineHeight: 15 },
  childCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  childInfo: { flex: 1 },
  childName: { fontSize: 16, fontWeight: "600" },
  childSub: { fontSize: 13, marginTop: 2 },
  flagBadge: {
    backgroundColor: "#FF6B6B",
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 6,
  },
  flagBadgeText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  empty: { alignItems: "center", paddingTop: 80, gap: 12 },
  emptyTitle: { fontSize: 18, fontWeight: "600" },
  emptySub: { fontSize: 14, textAlign: "center", lineHeight: 20 },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  modalCard: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    gap: 12,
  },
  modalTitle: { fontSize: 20, fontWeight: "700" },
  modalSub: { fontSize: 14, lineHeight: 20 },
  label: { fontSize: 12, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.5 },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    fontSize: 16,
  },
  modalButtons: { flexDirection: "row", gap: 10, marginTop: 8 },
  modalBtn: { flex: 1, padding: 14, borderRadius: 12, alignItems: "center" },
  modalBtnText: { fontSize: 15, fontWeight: "600" },
  modalBtnPrimary: { backgroundColor: "#6C63FF" },
  modalBtnPrimaryText: { color: "#fff", fontSize: 15, fontWeight: "700" },
});
