/**
 * Persistent generator fuel-tank accounting.
 *
 * Litres are gameplay inventory units. This module does not assume real
 * consumption rates for Cuban generating stations; administrators configure
 * each unit's tank size and hourly burn rate for the simulation.
 */
export type PowerFuelTankState = {
  capacityLiters: number;
  fuelLiters: number;
  consumptionLitersPerHour: number;
  lastSettledAt: string;
};

export type PowerFuelSettlement = {
  capacityLiters: number;
  fuelLiters: number;
  fuelPercent: number;
  consumedLiters: number;
  elapsedHours: number;
  lastSettledAt: string;
};

export const MAX_FUEL_CATCHUP_HOURS = 168;

export function settlePowerFuelTank(
  state: PowerFuelTankState,
  generatorOnline: boolean,
  nowIso: string
): PowerFuelSettlement {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new Error("INVALID_FUEL_SETTLEMENT_TIME");

  const capacityLiters = Math.max(0, finite(state.capacityLiters));
  const fuelBefore = Math.min(capacityLiters, Math.max(0, finite(state.fuelLiters)));
  const previousMs = Date.parse(state.lastSettledAt);
  const rawElapsedHours = Number.isFinite(previousMs)
    ? Math.max(0, (nowMs - previousMs) / 3_600_000)
    : 0;
  const elapsedHours = Math.min(MAX_FUEL_CATCHUP_HOURS, rawElapsedHours);
  const rate = Math.max(0, finite(state.consumptionLitersPerHour));
  const consumedLiters = generatorOnline
    ? Math.min(fuelBefore, rate * elapsedHours)
    : 0;
  const fuelLiters = roundLiters(Math.max(0, fuelBefore - consumedLiters));

  return {
    capacityLiters,
    fuelLiters,
    fuelPercent: capacityLiters > 0 ? roundPercent(fuelLiters / capacityLiters * 100) : 0,
    consumedLiters: roundLiters(consumedLiters),
    elapsedHours: roundHours(elapsedHours),
    lastSettledAt: nowIso
  };
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function roundLiters(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundPercent(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundHours(value: number): number {
  return Math.round(value * 1000) / 1000;
}
