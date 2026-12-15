import AsyncStorage from "@react-native-async-storage/async-storage";
import { getAuthHeaders } from "@/context/ServerContext";
import { AI_FEATURE_DISABLED_BETA, SKIN_AI_ENABLED } from "@/utils/ai-features";
import { COIN_PURCHASES_ENABLED } from "@/utils/commerce-features";
import { configuredEndpoints } from "@/utils/endpoint-config";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { displaySkinName, migrateSkinIds, resolveSkinId } from "@/utils/skin-id";

export type BubbleShape = "rounded" | "pill" | "sharp";

export type SkinTheme = {
  id: string;
  name: string;
  description: string;
  emoji: string;
  price: number;
  category: string;
  creator: "official" | "ai";
  tags: string[];
  sentBubble: [string, string];
  receivedBubble: string;
  chatBackground: [string, string];
  accentColor: string;
  textOnSent: string;
  textOnReceived: string;
  bubbleShape: BubbleShape;
  glowColor?: string | null;
  owned?: boolean;
  isNew?: boolean;
};

export const OFFICIAL_SKINS: SkinTheme[] = [
  {
    id: "default",
    name: "ZIVR Default",
    description: "The classic ZIVR blue. Clean, sharp, reliable.",
    emoji: "💬",
    price: 0,
    category: "minimal",
    creator: "official",
    tags: ["classic", "blue", "default"],
    sentBubble: ["#0A84FF", "#0066CC"],
    receivedBubble: "#E5E5EA",
    chatBackground: ["#F2F2F7", "#E5E5EA"],
    accentColor: "#0A84FF",
    textOnSent: "#FFFFFF",
    textOnReceived: "#1C1C1E",
    bubbleShape: "rounded",
    glowColor: null,
    owned: true,
  },
  {
    id: "midnight",
    name: "Midnight",
    description: "Deep indigo darkness. For those late-night conversations.",
    emoji: "🌙",
    price: 0,
    category: "minimal",
    creator: "official",
    tags: ["dark", "purple", "night"],
    sentBubble: ["#5E5CE6", "#3A38A8"],
    receivedBubble: "#2C2C3E",
    chatBackground: ["#0D0D1A", "#1A1A2E"],
    accentColor: "#BF5AF2",
    textOnSent: "#FFFFFF",
    textOnReceived: "#E0E0FF",
    bubbleShape: "rounded",
    glowColor: "#5E5CE644",
    owned: true,
  },
  {
    id: "sunset",
    name: "Sunset Drive",
    description: "Warm orange-to-pink horizon. Golden hour energy all day.",
    emoji: "🌅",
    price: 199,
    category: "nature",
    creator: "official",
    tags: ["warm", "orange", "pink", "sunset"],
    sentBubble: ["#FF6B35", "#FF2D55"],
    receivedBubble: "#FFF0E8",
    chatBackground: ["#FF9500", "#FF2D55"],
    accentColor: "#FF6B35",
    textOnSent: "#FFFFFF",
    textOnReceived: "#3D1A0A",
    bubbleShape: "rounded",
    glowColor: "#FF6B3555",
    isNew: false,
  },
  {
    id: "forest",
    name: "Deep Forest",
    description: "Lush greens and earthy tones. Breathe in the nature.",
    emoji: "🌲",
    price: 199,
    category: "nature",
    creator: "official",
    tags: ["green", "nature", "earth"],
    sentBubble: ["#32D74B", "#1A8A2A"],
    receivedBubble: "#E8F5E9",
    chatBackground: ["#1B4332", "#2D6A4F"],
    accentColor: "#32D74B",
    textOnSent: "#FFFFFF",
    textOnReceived: "#1B4332",
    bubbleShape: "rounded",
    glowColor: "#32D74B33",
  },
  {
    id: "galaxy",
    name: "Galaxy Brain",
    description: "Deep space vibes. Nebula gradients and cosmic accents.",
    emoji: "🌌",
    price: 299,
    category: "space",
    creator: "official",
    tags: ["space", "dark", "purple", "cosmic"],
    sentBubble: ["#BF5AF2", "#9D4EDD"],
    receivedBubble: "#1A0A2E",
    chatBackground: ["#03001C", "#1A0A2E"],
    accentColor: "#64D2FF",
    textOnSent: "#FFFFFF",
    textOnReceived: "#E0CCFF",
    bubbleShape: "rounded",
    glowColor: "#BF5AF255",
    isNew: true,
  },
  {
    id: "gold-rush",
    name: "Sunset Gold",
    description: "Premium gold and champagne. Because you deserve the best.",
    emoji: "🏆",
    price: 299,
    category: "luxury",
    creator: "official",
    tags: ["gold", "luxury", "premium"],
    sentBubble: ["#D4AF37", "#B8860B"],
    receivedBubble: "#FFF8E7",
    chatBackground: ["#1A1200", "#2D2000"],
    accentColor: "#FFD60A",
    textOnSent: "#1A1200",
    textOnReceived: "#2D2000",
    bubbleShape: "rounded",
    glowColor: "#D4AF3766",
  },
  {
    id: "retro-wave",
    name: "Retro Wave",
    description: "80s synth vibes. Hot pink, electric blue, grid lines.",
    emoji: "🕹️",
    price: 199,
    category: "retro",
    creator: "official",
    tags: ["retro", "80s", "neon", "pink"],
    sentBubble: ["#FF2D85", "#C9006B"],
    receivedBubble: "#1A0030",
    chatBackground: ["#0D0025", "#1A0035"],
    accentColor: "#00F5FF",
    textOnSent: "#FFFFFF",
    textOnReceived: "#FF9FE5",
    bubbleShape: "sharp",
    glowColor: "#FF2D8566",
    isNew: true,
  },
  {
    id: "grand-slam",
    name: "Grand Slam",
    description:
      "Bases loaded under the stadium lights. Grand-slam energy for every chat.",
    emoji: "⚾",
    price: 0,
    category: "sports",
    creator: "official",
    tags: ["baseball", "sports", "grand-slam", "stadium"],
    sentBubble: ["#347248", "#2C6840"],
    receivedBubble: "#F4F1E8",
    chatBackground: ["#07071C", "#28245C"],
    accentColor: "#2C6840",
    textOnSent: "#FFFFFF",
    textOnReceived: "#07071C",
    bubbleShape: "rounded",
    glowColor: "#34724844",
    owned: true,
    isNew: true,
  },
];

const STORAGE_KEYS = {
  owned: "zivr_owned_skins",
  active: "zivr_active_skin",
  ai: "zivr_ai_skins",
  balance: "zivr_coin_balance",
};

const FREE_SKIN_IDS = new Set(
  OFFICIAL_SKINS.filter((s) => s.price === 0).map((s) => s.id)
);

type SkinContextValue = {
  activeSkin: SkinTheme;
  ownedIds: Set<string>;
  aiSkins: SkinTheme[];
  coinBalance: number;
  applySkin: (id: string) => void;
  purchaseSkin: (skin: SkinTheme) => Promise<{ success: boolean; message: string }>;
  addCoins: (amount: number) => Promise<void>;
  generateSkin: (prompt: string) => Promise<SkinTheme | null>;
  isGenerating: boolean;
  generationError: string | null;
  allSkins: SkinTheme[];
};

const SkinContext = createContext<SkinContextValue | null>(null);

export function useSkin() {
  const ctx = useContext(SkinContext);
  if (!ctx) throw new Error("useSkin must be used within SkinProvider");
  return ctx;
}

export function SkinProvider({ children }: { children: React.ReactNode }) {
  const [activeId, setActiveId] = useState("default");
  const [ownedIds, setOwnedIds] = useState<Set<string>>(new Set(FREE_SKIN_IDS));
  const [aiSkins, setAiSkins] = useState<SkinTheme[]>([]);
  const [coinBalance, setCoinBalance] = useState(500);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const [ownedRaw, activeRaw, aiRaw, balanceRaw] = await Promise.all([
          AsyncStorage.getItem(STORAGE_KEYS.owned),
          AsyncStorage.getItem(STORAGE_KEYS.active),
          AsyncStorage.getItem(STORAGE_KEYS.ai),
          AsyncStorage.getItem(STORAGE_KEYS.balance),
        ]);
        const ownedMigration = ownedRaw
          ? migrateSkinIds(JSON.parse(ownedRaw) as string[])
          : null;
        const resolvedActive = activeRaw ? resolveSkinId(activeRaw) : null;
        if (ownedMigration) {
          setOwnedIds(new Set([...FREE_SKIN_IDS, ...ownedMigration.ids]));
        }
        if (resolvedActive) setActiveId(resolvedActive);
        if (aiRaw) setAiSkins(JSON.parse(aiRaw));
        if (balanceRaw) setCoinBalance(Number(balanceRaw));
        if (ownedMigration?.changed) {
          const persisted = [...new Set(ownedMigration.ids)].filter((id) => !FREE_SKIN_IDS.has(id));
          await AsyncStorage.setItem(STORAGE_KEYS.owned, JSON.stringify(persisted));
        }
        if (activeRaw && resolvedActive && resolvedActive !== activeRaw) {
          await AsyncStorage.setItem(STORAGE_KEYS.active, resolvedActive);
        }
      } catch {}
    };
    load();
  }, []);

  const allSkins = useMemo(
    () => [...OFFICIAL_SKINS, ...aiSkins],
    [aiSkins]
  );

  const activeSkin = useMemo(
    () => allSkins.find((s) => s.id === resolveSkinId(activeId)) ?? OFFICIAL_SKINS[0],
    [allSkins, activeId]
  );

  const applySkin = useCallback(
    async (id: string) => {
      const resolved = resolveSkinId(id);
      setActiveId(resolved);
      await AsyncStorage.setItem(STORAGE_KEYS.active, resolved);
    },
    []
  );

  const purchaseSkin = useCallback(
    async (skin: SkinTheme): Promise<{ success: boolean; message: string }> => {
      if (ownedIds.has(skin.id)) return { success: true, message: "Already owned" };
      if (!COIN_PURCHASES_ENABLED && skin.price > 0) {
        return { success: false, message: "Coming soon" };
      }

      const priceCents = skin.price;
      const priceCoins = Math.ceil(priceCents / 10);

      if (coinBalance < priceCoins) {
        return { success: false, message: "Not enough ZivCoins" };
      }

      const newBalance = coinBalance - priceCoins;
      const newOwned = new Set([...ownedIds, skin.id]);
      setCoinBalance(newBalance);
      setOwnedIds(newOwned);

      await Promise.all([
        AsyncStorage.setItem(STORAGE_KEYS.balance, String(newBalance)),
        AsyncStorage.setItem(
          STORAGE_KEYS.owned,
          JSON.stringify([...newOwned].filter((id) => !FREE_SKIN_IDS.has(id)))
        ),
      ]);

      return { success: true, message: `${displaySkinName(skin.name)} unlocked!` };
    },
    [ownedIds, coinBalance]
  );

  const addCoins = useCallback(async (amount: number) => {
    const newBalance = coinBalance + amount;
    setCoinBalance(newBalance);
    await AsyncStorage.setItem(STORAGE_KEYS.balance, String(newBalance));
  }, [coinBalance]);

  const generateSkin = useCallback(async (prompt: string): Promise<SkinTheme | null> => {
    if (!SKIN_AI_ENABLED) return null;
    setIsGenerating(true);
    setGenerationError(null);
    try {
      const endpoints = configuredEndpoints();
      if (!endpoints) {
        setGenerationError("Skin generation is unavailable.");
        return null;
      }
      const headers = await getAuthHeaders();
      if (!headers["X-Auth-Token"]) {
        setGenerationError("Sign in to generate a skin.");
        return null;
      }

      const res = await fetch(`${endpoints.apiBase}/skins/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ prompt }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => null) as { code?: string } | null;
        if (res.status === 503 && body?.code === AI_FEATURE_DISABLED_BETA) return null;
        throw new Error(`HTTP ${res.status}`);
      }

      const data = (await res.json()) as { skin: SkinTheme };
      const newSkin: SkinTheme = {
        ...data.skin,
        creator: "ai",
        price: 0,
        owned: true,
      };

      const updated = [...aiSkins, newSkin];
      setAiSkins(updated);
      await AsyncStorage.setItem(STORAGE_KEYS.ai, JSON.stringify(updated));
      return newSkin;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setGenerationError(msg);
      return null;
    } finally {
      setIsGenerating(false);
    }
  }, [aiSkins]);

  const value = useMemo(
    () => ({
      activeSkin,
      ownedIds,
      aiSkins,
      coinBalance,
      applySkin,
      purchaseSkin,
      addCoins,
      generateSkin,
      isGenerating,
      generationError,
      allSkins,
    }),
    [activeSkin, ownedIds, aiSkins, coinBalance, applySkin, purchaseSkin, addCoins, generateSkin, isGenerating, generationError, allSkins]
  );

  return <SkinContext.Provider value={value}>{children}</SkinContext.Provider>;
}
