import assert from "node:assert/strict";
import test from "node:test";
import { advanceWaterNetwork, calculateWaterSectorState } from "../src/water-system.js";

const base = {
  storageCapacityM3: 100,
  storedVolumeM3: 50,
  sourceCapacityM3PerDay: 1_000,
  dailyDemandM3: 500,
  pumpPowerKw: 25,
  backupPowerKw: 0,
  energyKwhPerM3: 1,
  networkConditionPercent: 100,
  electricityAvailable: true,
  elapsedHours: 24
};

test("powered pumps replenish storage and meet daily demand", () => {
  const result = advanceWaterNetwork(base);
  assert.equal(result.dailyProductionCapacityM3, 600);
  assert.equal(result.producedM3, 600);
  assert.equal(result.deliveredM3, 500);
  assert.equal(result.storedVolumeM3, 100);
  assert.equal(result.supplyCoveragePercent, 100);
  assert.equal(result.status, "stable");
});

test("an outage drains reservoir storage and reduces pressure", () => {
  const result = advanceWaterNetwork({
    ...base,
    electricityAvailable: false,
    elapsedHours: 12
  });
  assert.equal(result.dailyProductionCapacityM3, 0);
  assert.equal(result.producedM3, 0);
  assert.equal(result.deliveredM3, 50);
  assert.equal(result.storedVolumeM3, 0);
  assert.equal(result.unmetDemandM3, 200);
  assert.equal(result.waterAvailable, false);
  assert.equal(result.status, "outage");
});

test("backup power partially operates the water pump during a blackout", () => {
  const result = advanceWaterNetwork({
    ...base,
    electricityAvailable: false,
    backupPowerKw: 5,
    storedVolumeM3: 0,
    elapsedHours: 24
  });
  assert.equal(result.backupActive, true);
  assert.equal(result.dailyProductionCapacityM3, 120);
  assert.equal(result.deliveredM3, 120);
  assert.equal(result.unmetDemandM3, 380);
  assert.equal(result.waterAvailable, true);
  assert.equal(result.status, "restricted");
});

test("network condition and storage limits are respected", () => {
  const result = advanceWaterNetwork({
    ...base,
    networkConditionPercent: 50,
    storageCapacityM3: 20,
    storedVolumeM3: 500,
    elapsedHours: 24
  });
  assert.equal(result.dailyProductionCapacityM3, 300);
  assert.equal(result.storedVolumeM3, 20);
  assert.equal(result.waterPressurePercent, 42);
  assert.equal(result.supplyCoveragePercent, 64);
});

test("invalid values cannot create water or negative reservoir volume", () => {
  const result = advanceWaterNetwork({
    ...base,
    storageCapacityM3: -5,
    storedVolumeM3: -10,
    sourceCapacityM3PerDay: Number.NaN,
    pumpPowerKw: Number.NaN,
    networkConditionPercent: 100
  });
  assert.equal(result.storedVolumeM3, 0);
  assert.equal(result.producedM3, 0);
  assert.equal(result.deliveredM3, 0);
  assert.equal(result.waterAvailable, false);
});


test("a neighborhood valve can isolate a sector while another sector remains supplied", () => {
  const closed = calculateWaterSectorState({
    localityWaterAvailable: true,
    localityPressurePercent: 90,
    localityCoveragePercent: 100,
    pipeConditionPercent: 100,
    valveOpen: false
  });
  assert.equal(closed.waterAvailable, false);
  assert.equal(closed.waterPressurePercent, 0);
  assert.equal(closed.status, "outage");

  const damaged = calculateWaterSectorState({
    localityWaterAvailable: true,
    localityPressurePercent: 90,
    localityCoveragePercent: 100,
    pipeConditionPercent: 40,
    valveOpen: true
  });
  assert.equal(damaged.waterAvailable, true);
  assert.equal(damaged.waterPressurePercent, 36);
  assert.equal(damaged.supplyCoveragePercent, 40);
  assert.equal(damaged.status, "low_pressure");
});

test("sector faults cannot create water when the locality main network is down", () => {
  const state = calculateWaterSectorState({
    localityWaterAvailable: false,
    localityPressurePercent: 100,
    localityCoveragePercent: 100,
    pipeConditionPercent: 100,
    valveOpen: true
  });
  assert.equal(state.waterAvailable, false);
  assert.equal(state.status, "outage");
});
