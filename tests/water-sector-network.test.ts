import assert from "node:assert/strict";
import test from "node:test";
import { advanceWaterSectorNetwork } from "../src/water-sector-network.js";

const base = {
  storageCapacityM3: 100,
  storedVolumeM3: 20,
  mainNetworkSupplyM3: 40,
  localSourceCapacityM3PerDay: 240,
  pumpPowerKw: 10,
  backupPowerKw: 2,
  energyKwhPerM3: 1,
  dailyDemandM3: 100,
  pipeConditionPercent: 100,
  leakageFactorPercent: 0,
  electricityAvailable: true,
  valveOpen: true,
  elapsedHours: 24
};

test("secondary reservoir combines main supply and local pumping", () => {
  const state = advanceWaterSectorNetwork(base);
  assert.equal(state.receivedFromMainM3, 40);
  assert.equal(state.locallyPumpedM3, 240);
  assert.equal(state.grossAvailableM3, 100);
  assert.equal(state.deliveredM3, 100);
  assert.equal(state.storedVolumeM3, 0);
  assert.equal(state.coveragePercent, 100);
  assert.equal(state.status, "stable");
});

test("backup power limits local pumping during a blackout", () => {
  const state = advanceWaterSectorNetwork({
    ...base,
    storedVolumeM3: 0,
    mainNetworkSupplyM3: 0,
    electricityAvailable: false,
    elapsedHours: 24
  });
  assert.equal(state.backupActive, true);
  assert.equal(state.locallyPumpedM3, 48);
  assert.equal(state.deliveredM3, 48);
  assert.equal(state.unmetDemandM3, 52);
});

test("damaged pipes and leaks reduce delivered water", () => {
  const state = advanceWaterSectorNetwork({
    ...base,
    storedVolumeM3: 0,
    mainNetworkSupplyM3: 100,
    localSourceCapacityM3PerDay: 0,
    pipeConditionPercent: 50,
    leakageFactorPercent: 20
  });
  assert.equal(state.grossAvailableM3, 100);
  assert.equal(state.deliveredM3, 80);
  assert.equal(state.leakageM3, 20);
  assert.equal(state.unmetDemandM3, 20);
  assert.equal(state.status, "low_pressure");
});

test("a closed neighborhood valve isolates the sector and preserves its reservoir", () => {
  const state = advanceWaterSectorNetwork({
    ...base,
    valveOpen: false
  });
  assert.equal(state.waterAvailable, false);
  assert.equal(state.deliveredM3, 0);
  assert.equal(state.storedVolumeM3, 20);
  assert.equal(state.unmetDemandM3, 100);
  assert.equal(state.status, "outage");
});

test("a fully failed neighborhood pipe blocks main and local water while preserving its reserve", () => {
  const state = advanceWaterSectorNetwork({
    ...base,
    pipeConditionPercent: 0,
    storedVolumeM3: 20,
    mainNetworkSupplyM3: 40,
    localSourceCapacityM3PerDay: 240
  });
  assert.equal(state.waterAvailable, false);
  assert.equal(state.receivedFromMainM3, 0);
  assert.equal(state.locallyPumpedM3, 0);
  assert.equal(state.deliveredM3, 0);
  assert.equal(state.storedVolumeM3, 20);
  assert.equal(state.unmetDemandM3, 100);
  assert.equal(state.status, "outage");
});

test("invalid values cannot create water or negative inventory", () => {
  const state = advanceWaterSectorNetwork({
    ...base,
    storageCapacityM3: -10,
    storedVolumeM3: Number.NaN,
    mainNetworkSupplyM3: -100,
    localSourceCapacityM3PerDay: Number.NaN,
    pumpPowerKw: -5,
    pipeConditionPercent: Number.NaN,
    leakageFactorPercent: 100
  });
  assert.equal(state.grossAvailableM3, 0);
  assert.equal(state.deliveredM3, 0);
  assert.equal(state.storedVolumeM3, 0);
  assert.equal(state.waterAvailable, false);
});
