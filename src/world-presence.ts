export const MAX_NEARBY_PLAYER_LIMIT = 40;
export const DEFAULT_NEARBY_PLAYER_LIMIT = 20;

export function normalizeNearbyPlayerLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return DEFAULT_NEARBY_PLAYER_LIMIT;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_NEARBY_PLAYER_LIMIT;
  return Math.max(1, Math.min(MAX_NEARBY_PLAYER_LIMIT, Math.floor(parsed)));
}
