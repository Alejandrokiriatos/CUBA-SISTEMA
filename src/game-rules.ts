const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

/**
 * Calculate battery state after elapsed real-time minutes.
 * Prototype balance:
 * - idle powered-on phone: one percentage point every six minutes;
 * - charging while switched off: +5 percentage points per minute;
 * - charging while switched on: +3 percentage points per minute.
 */
export function calculateBatteryPercent(
  currentPercent: number,
  elapsedMinutes: number,
  poweredOn: boolean,
  charging = false,
  batteryDrainFactor = 1
): number {
  const current = clamp(currentPercent, 0, 100);
  const elapsed = Math.max(0, Number.isFinite(elapsedMinutes) ? elapsedMinutes : 0);

  if (charging) {
    const chargeRate = poweredOn ? 3 : 5;
    return clamp(current + elapsed * chargeRate, 0, 100);
  }

  if (!poweredOn) return current;
  const drainFactor = clamp(batteryDrainFactor, 0.25, 2);
  return clamp(current - (elapsed / 6) * drainFactor, 0, 100);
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
