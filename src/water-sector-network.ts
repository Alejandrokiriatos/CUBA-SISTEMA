/**
 * Secondary water reservoirs and neighborhood pumping stations.
 *
 * All capacities, demand, pump ratings and loss factors are configurable
 * gameplay parameters. They are not measurements of real Cuban networks.
 */
export type WaterSectorNetworkInput = {
  storageCapacityM3: number;
  storedVolumeM3: number;
  mainNetworkSupplyM3: number;
  localSourceCapacityM3PerDay: number;
  pumpPowerKw: number;
  backupPowerKw: number;
  energyKwhPerM3: number;
  dailyDemandM3: number;
  pipeConditionPercent: number;
  leakageFactorPercent: number;
  electricityAvailable: boolean;
  valveOpen: boolean;
  elapsedHours: number;
};

export type WaterSectorNetworkState = {
  storedVolumeM3: number;
  receivedFromMainM3: number;
  locallyPumpedM3: number;
  grossAvailableM3: number;
  deliveredM3: number;
  leakageM3: number;
  unmetDemandM3: number;
  pressurePercent: number;
  coveragePercent: number;
  backupActive: boolean;
  waterAvailable: boolean;
  status: "stable" | "low_pressure" | "restricted" | "outage";
};

export function advanceWaterSectorNetwork(
  input: WaterSectorNetworkInput
): WaterSectorNetworkState {
  const elapsedHours = clamp(finite(input.elapsedHours), 0, 168);
  const capacity = nonNegative(input.storageCapacityM3);
  const storedBefore = Math.min(capacity, nonNegative(input.storedVolumeM3));
  const demand = nonNegative(input.dailyDemandM3) * elapsedHours / 24;
  const valveOpen = Boolean(input.valveOpen);
  const pipeConditionPercent = percent(input.pipeConditionPercent);

  // A completely failed neighborhood pipe cannot accept water from the main,
  // pump locally or empty its reserve into the household network.
  if (!valveOpen || pipeConditionPercent <= 0) {
    return {
      storedVolumeM3: round(storedBefore),
      receivedFromMainM3: 0,
      locallyPumpedM3: 0,
      grossAvailableM3: round(storedBefore),
      deliveredM3: 0,
      leakageM3: 0,
      unmetDemandM3: round(demand),
      pressurePercent: 0,
      coveragePercent: 0,
      backupActive: false,
      waterAvailable: false,
      status: "outage"
    };
  }

  const electricityAvailable = Boolean(input.electricityAvailable);
  const availablePumpPower = electricityAvailable
    ? nonNegative(input.pumpPowerKw)
    : nonNegative(input.backupPowerKw);
  const backupActive = !electricityAvailable && availablePumpPower > 0;
  const energyPerM3 = nonNegative(input.energyKwhPerM3);
  const pumpCapacity = energyPerM3 > 0
    ? availablePumpPower * elapsedHours / energyPerM3
    : 0;
  const sourceCapacity = nonNegative(input.localSourceCapacityM3PerDay)
    * elapsedHours / 24;
  const locallyPumpedM3 = Math.min(pumpCapacity, sourceCapacity);
  const receivedFromMainM3 = nonNegative(input.mainNetworkSupplyM3);
  const grossAvailableM3 = Math.min(
    capacity,
    storedBefore + receivedFromMainM3 + locallyPumpedM3
  );

  // Poor pipe condition and leaks reduce the volume that reaches households.
  const pipeFactor = pipeConditionPercent / 100;
  const leakageFactor = percent(input.leakageFactorPercent) / 100;
  const effectiveDeliveryFactor = 1 - leakageFactor;
  const maximumDeliverable = grossAvailableM3 * effectiveDeliveryFactor;
  const deliveredM3 = Math.min(demand, maximumDeliverable);
  const leakageM3 = Math.min(
    grossAvailableM3,
    Math.max(0, deliveredM3 / Math.max(effectiveDeliveryFactor, 0.000001) - deliveredM3)
  );
  const consumedGrossM3 = effectiveDeliveryFactor > 0
    ? deliveredM3 / effectiveDeliveryFactor
    : 0;
  const storedVolumeM3 = Math.max(0, grossAvailableM3 - consumedGrossM3);
  const unmetDemandM3 = Math.max(0, demand - deliveredM3);
  const coveragePercent = demand > 0 ? deliveredM3 / demand * 100 : 100;
  const storagePercent = capacity > 0 ? storedVolumeM3 / capacity * 100 : 0;
  const pressurePercent = Math.round(Math.min(
    100,
    pipeFactor * 70 + storagePercent * 0.3
  ));
  const waterAvailable = deliveredM3 > 0 || storedVolumeM3 > 0;
  const status = !waterAvailable ? "outage"
    : pressurePercent >= 65 && coveragePercent >= 90 ? "stable"
      : pressurePercent >= 25 ? "low_pressure"
        : "restricted";

  return {
    storedVolumeM3: round(storedVolumeM3),
    receivedFromMainM3: round(receivedFromMainM3),
    locallyPumpedM3: round(locallyPumpedM3),
    grossAvailableM3: round(grossAvailableM3),
    deliveredM3: round(deliveredM3),
    leakageM3: round(leakageM3),
    unmetDemandM3: round(unmetDemandM3),
    pressurePercent,
    coveragePercent: Math.round(coveragePercent),
    backupActive,
    waterAvailable,
    status
  };
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function nonNegative(value: number): number {
  return Math.max(0, finite(value));
}

function percent(value: number): number {
  return clamp(finite(value), 0, 100);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
