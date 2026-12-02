export function calculateAutomaticDemandChance(category: string, commercialSkillRank = 0): number {
  const baseChance = category === "consumible" ? 0.28
    : category === "material" ? 0.14
      : category === "herramienta" ? 0.08 : 0.10;
  const rank = Number.isFinite(commercialSkillRank)
    ? Math.max(0, Math.floor(commercialSkillRank))
    : 0;
  return Math.min(0.65, baseChance + rank * 0.06);
}

export function calculateWholesaleUnitCost(retailPriceCents: number, discountRank: number): number {
  const safeRetail = Number.isSafeInteger(retailPriceCents) && retailPriceCents > 0
    ? retailPriceCents
    : 1;
  const rank = Number.isFinite(discountRank) ? Math.max(0, Math.floor(discountRank)) : 0;
  const discount = Math.min(0.09, rank * 0.03);
  return Math.max(1, Math.floor(safeRetail * 0.60 * (1 - discount)));
}

export function calculateSimulationTicksDue(
  lastProcessedAt: string,
  currentTimeMs: number,
  tickMs = 60_000,
  maximumTicks = 24
): number {
  const lastProcessedMs = new Date(lastProcessedAt).getTime();
  if (!Number.isFinite(lastProcessedMs) || !Number.isFinite(currentTimeMs) || currentTimeMs <= lastProcessedMs) {
    return 0;
  }
  if (!Number.isFinite(tickMs) || tickMs <= 0) return 0;
  const cap = Number.isFinite(maximumTicks) ? Math.max(0, Math.floor(maximumTicks)) : 24;
  return Math.min(cap, Math.floor((currentTimeMs - lastProcessedMs) / tickMs));
}
