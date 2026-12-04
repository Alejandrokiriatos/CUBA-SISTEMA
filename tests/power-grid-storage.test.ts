import assert from "node:assert/strict";
import test from "node:test";
import {
  limitPowerStorageFlow,
  settlePowerStorage,
  POWER_STORAGE_TICK_SECONDS
} from "../src/power-grid-storage.js";

const base = {
  capacityKwh: 100,
  energyKwh: 50,
  efficiencyPercent: 90,
  lastFlowKw: 20,
  lastSettledAt: "2026-12-03T00:00:00.000Z"
};

test("discharging consumes stored energy after applying efficiency losses", () => {
  const result = settlePowerStorage(base, "2026-12-03T01:00:00.000Z");
  assert.equal(result.energyDeltaKwh, -22.222222);
  assert.equal(result.energyKwh, 27.777778);
  assert.equal(result.energyPercent, 27.78);
});

test("charging stores less energy than the input due to efficiency", () => {
  const result = settlePowerStorage(
    { ...base, lastFlowKw: -20 },
    "2026-12-03T01:00:00.000Z"
  );
  assert.equal(result.energyDeltaKwh, 18);
  assert.equal(result.energyKwh, 68);
});

test("tick flow is limited by available energy or empty capacity", () => {
  const tickHours = POWER_STORAGE_TICK_SECONDS / 3600;
  const discharge = limitPowerStorageFlow(0.01, 100, 90, 1000);
  assert.ok(discharge > 0);
  assert.ok(discharge * tickHours / 0.9 <= 0.01 + 1e-9);

  const charge = limitPowerStorageFlow(99.99, 100, 90, -1000);
  assert.ok(charge < 0);
  assert.ok(-charge * tickHours * 0.9 <= 0.01 + 1e-9);
});

test("storage never charges above capacity or discharges below zero", () => {
  const empty = settlePowerStorage({ ...base, energyKwh: 2 }, "2026-12-04T00:00:00.000Z");
  assert.equal(empty.energyKwh, 0);
  const full = settlePowerStorage({ ...base, energyKwh: 99, lastFlowKw: -200 }, "2026-12-04T00:00:00.000Z");
  assert.equal(full.energyKwh, 100);
});

test("catch-up is capped at seven days and future timestamps do not create energy", () => {
  const old = settlePowerStorage(base, "2027-01-03T00:00:00.000Z");
  assert.equal(old.elapsedHours, 168);
  const future = settlePowerStorage(
    { ...base, lastSettledAt: "2026-12-04T00:00:00.000Z", lastFlowKw: -100 },
    "2026-12-03T02:00:00.000Z"
  );
  assert.equal(future.elapsedHours, 0);
  assert.equal(future.energyKwh, 50);
});
