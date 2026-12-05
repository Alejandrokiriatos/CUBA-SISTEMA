/**
 * Local water distribution model for Cuba Drak.
 *
 * Volumes and power figures are configurable gameplay inputs, not field
 * measurements of any real Cuban water utility.
 */
export type WaterNetworkInput = {
  storageCapacityM3: number;
  storedVolumeM3: number;
  sourceCapacityM3PerDay: number;
  dailyDemandM3: number;
  pumpPowerKw: number;
  backupPowerKw: number;
  energyKwhPerM3: number;
  networkConditionPercent: number;
  electricityAvailable: boolean;
  elapsedHours: number;
};

export type WaterNetworkState = {
  storedVolumeM3: number;
  producedM3: number;
  deliveredM3: number;
  unmetDemandM3: number;
  dailyProductionCapacityM3: number;
  dailyDemandM3: number;
  waterPressurePercent: number;
  supplyCoveragePercent: number;
  waterAvailable: boolean;
  backupActive: boolean;
  status: "stable" | "low_pressure" | "restricted" | "outage";
};

export function advanceWaterNetwork(input: WaterNetworkInput): WaterNetworkState {
  const storageCapacityM3 = nonNegative(input.storageCapacityM3);
  const storedBeforeM3 = Math.min(storageCapacityM3, nonNegative(input.storedVolumeM3));
  const sourceCapacity = nonNegative(input.sourceCapacityM3PerDay);
  const dailyDemandM3 = nonNegative(input.dailyDemandM3);
  const pumpPowerKw = nonNegative(input.pumpPowerKw);
  const backupPowerKw = nonNegative(input.backupPowerKw);
  const energyKwhPerM3 = nonNegative(input.energyKwhPerM3);
  const conditionFactor = percent(input.networkConditionPercent) / 100;
  const elapsedHours = Math.min(168, nonNegative(input.elapsedHours));

  const availablePumpPowerKw = input.electricityAvailable ? pumpPowerKw : backupPowerKw;
  const backupActive = !input.electricityAvailable && availablePumpPowerKw > 0;
  const pumpingCapacityM3PerDay = energyKwhPerM3 > 0
    ? availablePumpPowerKw * 24 / energyKwhPerM3
    : 0;
  const dailyProductionCapacityM3 = roundVolume(
    Math.min(sourceCapacity, pumpingCapacityM3PerDay) * conditionFactor
  );

  const producedM3 = roundVolume(dailyProductionCapacityM3 * elapsedHours / 24);
  const demandForIntervalM3 = dailyDemandM3 * elapsedHours / 24;
  const volumeAvailableM3 = storedBeforeM3 + producedM3;
  const deliveredM3 = roundVolume(Math.min(demandForIntervalM3, volumeAvailableM3));
  const unmetDemandM3 = roundVolume(Math.max(0, demandForIntervalM3 - deliveredM3));
  // During powered operation, the tank remains a capped reserve while the
  // pump supplies the interval. During a complete outage, stored water is
  // drawn down to meet demand.
  const storedVolumeM3 = roundVolume(input.electricityAvailable
    ? Math.min(storageCapacityM3, volumeAvailableM3)
    : Math.max(0, storedBeforeM3 - deliveredM3));

  const productionCoveragePercent = dailyDemandM3 > 0
    ? Math.min(100, dailyProductionCapacityM3 / dailyDemandM3 * 100)
    : 100;
  const supplyCoveragePercent = demandForIntervalM3 > 0
    ? Math.min(100, deliveredM3 / demandForIntervalM3 * 100)
    : productionCoveragePercent;
  const storagePercent = storageCapacityM3 > 0
    ? storedVolumeM3 / storageCapacityM3 * 100
    : 0;
  const waterPressurePercent = Math.round(Math.min(
    100,
    Math.max(
      productionCoveragePercent * 0.7 + (supplyCoveragePercent >= 90 ? storagePercent * 0.3 : 0),
      // Entre ticks de liquidación (o justo después de un apagón) el intervalo es
      // cero y la producción/cobertura leen 0 aunque el depósito conserve agua.
      // La reserva actúa como piso de presión para que el apagón vacíe el tanque
      // en lugar de fingir que el agua desapareció al instante.
      storedVolumeM3 > 0 ? storagePercent * 0.3 : 0
    )
  ));
  const waterAvailable = dailyProductionCapacityM3 > 0 || storedVolumeM3 > 0;
  const status = !waterAvailable ? "outage"
    : waterPressurePercent >= 65 && supplyCoveragePercent >= 90 ? "stable"
      : waterPressurePercent >= 25 ? "low_pressure"
        : "restricted";

  return {
    storedVolumeM3,
    producedM3,
    deliveredM3,
    unmetDemandM3,
    dailyProductionCapacityM3,
    dailyDemandM3,
    waterPressurePercent,
    supplyCoveragePercent: Math.round(supplyCoveragePercent),
    waterAvailable,
    backupActive,
    status
  };
}

export type WaterSectorInput = {
  localityWaterAvailable: boolean;
  localityPressurePercent: number;
  localityCoveragePercent: number;
  pipeConditionPercent: number;
  valveOpen: boolean;
};

export type WaterSectorState = {
  waterAvailable: boolean;
  waterPressurePercent: number;
  supplyCoveragePercent: number;
  status: "stable" | "low_pressure" | "restricted" | "outage";
};

export function calculateWaterSectorState(input: WaterSectorInput): WaterSectorState {
  const condition = percent(input.pipeConditionPercent);
  const valveOpen = Boolean(input.valveOpen);
  const waterPressurePercent = valveOpen
    ? Math.round(percent(input.localityPressurePercent) * condition / 100)
    : 0;
  const supplyCoveragePercent = valveOpen
    ? Math.round(percent(input.localityCoveragePercent) * condition / 100)
    : 0;
  const waterAvailable = valveOpen && input.localityWaterAvailable && waterPressurePercent > 0;
  const status = !waterAvailable ? "outage"
    : waterPressurePercent >= 65 && supplyCoveragePercent >= 90 ? "stable"
      : waterPressurePercent >= 25 ? "low_pressure"
        : "restricted";
  return { waterAvailable, waterPressurePercent, supplyCoveragePercent, status };
}

function nonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function percent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function roundVolume(value: number): number {
  return Math.round(value * 1000) / 1000;
}
