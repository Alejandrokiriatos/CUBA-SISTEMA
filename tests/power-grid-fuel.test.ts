import assert from "node:assert/strict";
import test from "node:test";
import { settlePowerFuelTank } from "../src/power-grid-fuel.js";

const base = {
  capacityLiters: 200,
  fuelLiters: 100,
  consumptionLitersPerHour: 10,
  lastSettledAt: "2026-12-03T00:00:00.000Z"
};

test("an online generator consumes tank fuel by elapsed time", () => {
  const result = settlePowerFuelTank(base, true, "2026-12-03T02:00:00.000Z");
  assert.equal(result.consumedLiters, 20);
  assert.equal(result.fuelLiters, 80);
  assert.equal(result.fuelPercent, 40);
});

test("offline and maintenance generators do not consume fuel", () => {
  const result = settlePowerFuelTank(base, false, "2026-12-03T02:00:00.000Z");
  assert.equal(result.consumedLiters, 0);
  assert.equal(result.fuelLiters, 100);
});

test("fuel consumption cannot exceed the remaining tank quantity", () => {
  const result = settlePowerFuelTank({ ...base, fuelLiters: 3 }, true, "2026-12-03T02:00:00.000Z");
  assert.equal(result.consumedLiters, 3);
  assert.equal(result.fuelLiters, 0);
  assert.equal(result.fuelPercent, 0);
});

test("elapsed catch-up is capped and future timestamps never add fuel", () => {
  const old = settlePowerFuelTank(base, true, "2027-01-03T00:00:00.000Z");
  assert.equal(old.elapsedHours, 168);
  assert.equal(old.fuelLiters, 0);
  const future = settlePowerFuelTank(
    { ...base, lastSettledAt: "2026-12-04T00:00:00.000Z" },
    true,
    "2026-12-03T02:00:00.000Z"
  );
  assert.equal(future.elapsedHours, 0);
  assert.equal(future.fuelLiters, 100);
});
