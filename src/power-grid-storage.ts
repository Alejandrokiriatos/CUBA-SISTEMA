/**
 * Finite-energy shared grid storage for Cuba Drak.
 *
 * Power is expressed in kW and stored energy in kWh. A positive lastFlowKw
 * means the battery was discharging to the grid; a negative value means it
 * was charging from generation surplus. Efficiency is applied on both paths.
 */
export const POWER_STORAGE_TICK_SECONDS = 30;
export const MAX_STORAGE_CATCHUP_HOURS = 168;

export type PowerStorageState = {
  capacityKwh: number;
  energyKwh: number;
  efficiencyPercent: number;
  lastFlowKw: number;
  lastSettledAt: string;
};

export type PowerStorageSettlement = {
  capacityKwh: number;
  energyKwh: number;
  energyPercent: number;
  elapsedHours: number;
  energyDeltaKwh: number;
  settledFlowKw: number;
  lastSettledAt: string;
};

export function settlePowerStorage(
  state: PowerStorageState,
  nowIso: string
): PowerStorageSettlement {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new Error("INVALID_STORAGE_SETTLEMENT_TIME");

  const capacityKwh = Math.max(0, finite(state.capacityKwh));
  const energyBefore = Math.min(capacityKwh, Math.max(0, finite(state.energyKwh)));
  const previousMs = Date.parse(state.lastSettledAt);
  const elapsedHours = Math.min(
    MAX_STORAGE_CATCHUP_HOURS,
    Number.isFinite(previousMs) ? Math.max(0, (nowMs - previousMs) / 3_600_000) : 0
  );
  const efficiency = clamp(finite(state.efficiencyPercent), 1, 100) / 100;
  const flowKw = finite(state.lastFlowKw);
  const energyDeltaKwh = flowKw >= 0
    ? -(flowKw * elapsedHours / efficiency)
    : (-flowKw * elapsedHours * efficiency);
  const energyKwh = roundKwh(clamp(energyBefore + energyDeltaKwh, 0, capacityKwh));

  return {
    capacityKwh,
    energyKwh,
    energyPercent: capacityKwh > 0 ? roundPercent(energyKwh / capacityKwh * 100) : 0,
    elapsedHours: roundHours(elapsedHours),
    energyDeltaKwh: roundKwh(energyKwh - energyBefore),
    settledFlowKw: flowKw,
    lastSettledAt: nowIso
  };
}

/**
 * Calculates a flow that can be sustained through the next server tick.
 * Positive flow discharges; negative flow charges. It never promises more
 * than the configured power limit or the available kWh in this tick.
 */
export function limitPowerStorageFlow(
  energyKwh: number,
  capacityKwh: number,
  efficiencyPercent: number,
  requestedFlowKw: number,
  tickSeconds = POWER_STORAGE_TICK_SECONDS
): number {
  const capacity = Math.max(0, finite(capacityKwh));
  const energy = clamp(finite(energyKwh), 0, capacity);
  const requested = finite(requestedFlowKw);
  const tickHours = Math.max(1, finite(tickSeconds)) / 3600;
  const efficiency = clamp(finite(efficiencyPercent), 1, 100) / 100;

  if (requested > 0) {
    const sustainableOutputKw = energy * efficiency / tickHours;
    return roundKw(Math.min(requested, sustainableOutputKw));
  }
  if (requested < 0) {
    const availableRoomKwh = Math.max(0, capacity - energy);
    const sustainableChargeKw = availableRoomKwh / (efficiency * tickHours);
    return -roundKw(Math.min(-requested, sustainableChargeKw));
  }
  return 0;
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundKwh(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundPercent(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundHours(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundKw(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}
