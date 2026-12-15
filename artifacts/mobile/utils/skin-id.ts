/** Previous ids for this skin. Resolve them so a saved selection still applies. */
export const LEGACY_SKIN_IDS: Record<string, string> = {
  "barry-bonds": "grand-slam",
  "home-run-king": "grand-slam",
};

export function resolveSkinId(id: string): string {
  return LEGACY_SKIN_IDS[id] ?? id;
}

/** Display names that may already be saved. Never show the old string. */
const SKIN_NAME_ALIASES: Record<string, string> = {
  "Gold Rush": "Sunset Gold",
  "Golden Hour": "Sunset Gold",
};

export function displaySkinName(name: string): string {
  return SKIN_NAME_ALIASES[name] ?? name;
}

export function migrateSkinIds(ids: readonly string[]): { ids: string[]; changed: boolean } {
  const migrated = ids.map((id) => resolveSkinId(id));
  return {
    ids: migrated,
    changed: migrated.some((id, index) => id !== ids[index]),
  };
}
