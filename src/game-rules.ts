const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

/**
 * Returns the authoritative battery value after elapsed real-time minutes.
 * Prototype balance: one percentage point is consumed every six minutes
 * while the phone is powered on.
 */
export function calculateBatteryPercent(
  currentPercent: number,
  elapsedMinutes: number,
  poweredOn: boolean
): number {
  const current = clamp(currentPercent, 0, 100);
  if (!poweredOn) return current;

  const elapsed = Math.max(0, Number.isFinite(elapsedMinutes) ? elapsedMinutes : 0);
  return clamp(current - elapsed / 6, 0, 100);
}

/**
 * Local journeys are deliberately short. Interprovincial travel is capped
 * at one minute, matching the game's initial travel design target.
 */
export function getTravelDurationSeconds(
  originProvinceId: string,
  destinationProvinceId: string
): number {
  return originProvinceId === destinationProvinceId ? 15 : 60;
}
