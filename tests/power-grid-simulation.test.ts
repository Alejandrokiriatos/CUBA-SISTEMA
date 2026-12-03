import assert from "node:assert/strict";
import test from "node:test";
import { calculateGeneratorOutput, dispatchProvincialPower } from "../src/power-grid-simulation.js";

const unit = (overrides: Partial<Parameters<typeof calculateGeneratorOutput>[0]> = {}) => ({
  id: "unit-1",
  capacityKw: 100,
  availablePercent: 80,
  fuelPercent: 75,
  equipmentConditionPercent: 90,
  online: true,
  ...overrides
});

test("generator output applies availability, fuel and equipment condition linearly", () => {
  assert.equal(calculateGeneratorOutput(unit()), 54);
  assert.equal(calculateGeneratorOutput(unit({ fuelPercent: 0 })), 0);
  assert.equal(calculateGeneratorOutput(unit({ online: false })), 0);
  assert.equal(calculateGeneratorOutput(unit({ fuelPercent: 5 })), 3.6);
});

test("essential circuits receive generation before ordinary circuits", () => {
  const result = dispatchProvincialPower(
    [unit({ capacityKw: 60, availablePercent: 100, fuelPercent: 100, equipmentConditionPercent: 100 })],
    [
      { id: "residential", demandKw: 50, priority: 5 },
      { id: "hospital", demandKw: 30, priority: 1, essential: true }
    ]
  );
  assert.equal(result.generationAvailableKw, 60);
  assert.equal(result.circuits.find((c) => c.circuitId === "hospital")?.allocatedGenerationKw, 30);
  assert.equal(result.circuits.find((c) => c.circuitId === "residential")?.allocatedGenerationKw, 30);
  assert.equal(result.deficitKw, 20);
});

test("priority breaks ties deterministically and backup power covers only the remaining demand", () => {
  const input = [unit({ capacityKw: 20, availablePercent: 100, fuelPercent: 100, equipmentConditionPercent: 100 })];
  const circuits = [
    { id: "lower", demandKw: 15, priority: 2, backupPowerKw: 3 },
    { id: "higher", demandKw: 15, priority: 5, backupPowerKw: 10 }
  ];
  const first = dispatchProvincialPower(input, circuits);
  const second = dispatchProvincialPower(input, circuits);
  assert.deepEqual(first, second);
  assert.equal(first.circuits.find((c) => c.circuitId === "higher")?.allocatedGenerationKw, 15);
  assert.equal(first.circuits.find((c) => c.circuitId === "lower")?.allocatedGenerationKw, 5);
  assert.equal(first.circuits.find((c) => c.circuitId === "lower")?.backupSupplyKw, 3);
  assert.equal(first.circuits.find((c) => c.circuitId === "lower")?.suppliedPercent, 53);
});

test("invalid values cannot create electricity", () => {
  const result = dispatchProvincialPower(
    [unit({ capacityKw: Number.NaN, availablePercent: 100, fuelPercent: 100, equipmentConditionPercent: 100 })],
    [{ id: "load", demandKw: 10, priority: 1 }]
  );
  assert.equal(result.generationAvailableKw, 0);
  assert.equal(result.circuits[0].status, "outage");
});
