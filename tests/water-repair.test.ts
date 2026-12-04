import assert from "node:assert/strict";
import test from "node:test";
import { settleWaterRepair } from "../src/water-repair.js";

test("repair consumes fuel and spare parts only for credited work", () => {
  const result = settleWaterRepair({
    requiredWork: 10, completedWork: 2, requestedWork: 5,
    fuelAvailable: 20, sparePartsAvailable: 3,
    fuelPerWork: 2, sparePartsPerWork: 1
  });
  assert.equal(result.workApplied, 3);
  assert.equal(result.completedWork, 5);
  assert.equal(result.remainingWork, 5);
  assert.equal(result.fuelConsumed, 6);
  assert.equal(result.sparePartsConsumed, 3);
  assert.equal(result.fuelRemaining, 14);
  assert.equal(result.sparePartsRemaining, 0);
  assert.equal(result.completed, false);
  assert.equal(result.blockedBy, "spare_parts");
});

test("incident completes exactly at required work", () => {
  const result = settleWaterRepair({
    requiredWork: 4, completedWork: 3, requestedWork: 5,
    fuelAvailable: 100, sparePartsAvailable: 100,
    fuelPerWork: 5, sparePartsPerWork: 2
  });
  assert.equal(result.workApplied, 1);
  assert.equal(result.completedWork, 4);
  assert.equal(result.remainingWork, 0);
  assert.equal(result.completed, true);
  assert.equal(result.fuelConsumed, 5);
  assert.equal(result.sparePartsConsumed, 2);
});

test("no work is credited when either required resource is unavailable", () => {
  const result = settleWaterRepair({
    requiredWork: 8, completedWork: 1, requestedWork: 4,
    fuelAvailable: 100, sparePartsAvailable: 0,
    fuelPerWork: 3, sparePartsPerWork: 1
  });
  assert.equal(result.workApplied, 0);
  assert.equal(result.completedWork, 1);
  assert.equal(result.sparePartsConsumed, 0);
  assert.equal(result.blockedBy, "spare_parts");
});

test("zero-cost resources do not block work and invalid inputs are clamped", () => {
  const result = settleWaterRepair({
    requiredWork: 3.9, completedWork: -5, requestedWork: 9,
    fuelAvailable: Number.NaN, sparePartsAvailable: 0,
    fuelPerWork: 0, sparePartsPerWork: 0
  });
  assert.equal(result.completedWork, 3);
  assert.equal(result.workApplied, 3);
  assert.equal(result.completed, true);
});
