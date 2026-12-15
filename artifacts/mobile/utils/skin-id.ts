/** Previous ids for this skin. Resolve them so a saved selection still applies. */
export const LEGACY_SKIN_IDS: Record<string, string> = {
  "barry-bonds": "grand-slam",
  "home-run-king": "grand-slam",
};

export function resolveSkinId(id: string): string {
  return LEGACY_SKIN_IDS[id] ?? id;
}

export function migrateSkinIds(ids: readonly string[]): { ids: string[]; changed: boolean } {
  const migrated = ids.map((id) => resolveSkinId(id));
  return {
    ids: migrated,
    changed: migrated.some((id, index) => id !== ids[index]),
  };
}
