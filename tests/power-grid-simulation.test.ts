import assert from "node:assert/strict";
import test from "node:test";
import { calculateGeneratorOutput, dispatchProvincialPower } from "../src/power-grid-simulation.js";

test("generator output accounts for fuel, equipment condition and offline state", () => {
  assert.equal(calculateGeneratorOutput({ id: "g1", availableMw: 100, fuelPercent: 80, equipmentConditionPercent: 75, online: true }), 75);
  assert.equal(calculateGeneratorOutput({ id: "g1", availableMw: 100, fuelPercent: 0, equipmentConditionPercent: 100, online: true }), 0);
  assert.equal(calculateGeneratorOutput({ id: "g1", availableMw: 100, fuelPercent: 100, equipmentConditionPercent: 100, online: false }), 0);
});

test("essential circuits receive priority when generation is insufficient", () => {
  const result = dispatchProvincialPower(
    [{ id: "plant", availableMw: 60, fuelPercent: 100, equipmentConditionPercent: 100, online: true }],
    [
      { id: "residential", demandMw: 50, priority: 1 },
      { id: "hospital", demandMw: 30, priority: 1, essential: true }
    ]
  );
  assert.equal(result.generationAvailableMw, 60);
  assert.equal(result.circuits.find((c) => c.circuitId === "hospital")?.suppliedMw, 30);
  assert.equal(result.circuits.find((c) => c.circuitId === "residential")?.suppliedMw, 30);
  assert.equal(result.deficitMw, 20);
});

test("dispatch is deterministic and reports partial supply accurately", () => {
  const input = [{ id: "plant", availableMw: 20, fuelPercent: 100, equipmentConditionPercent: 100, online: true }];
  const circuits = [
    { id: "b", demandMw: 15, priority: 2 },
    { id: "a", demandMw: 15, priority: 2 }
  ];
  const first = dispatchProvincialPower(input, circuits);
  const second = dispatchProvincialPower(input, circuits);
  assert.deepEqual(first, second);
  assert.equal(first.circuits.find((c) => c.circuitId === "a")?.status, "normal");
  assert.equal(first.circuits.find((c) => c.circuitId === "b")?.status, "restricted");
  assert.equal(first.coveragePercent, 67);
});

test("invalid and negative readings cannot create energy", () => {
  const result = dispatchProvincialPower(
    [{ id: "bad", availableMw: Number.NaN, fuelPercent: 100, equipmentConditionPercent: 100, online: true }],
    [{ id: "load", demandMw: 10, priority: 1 }]
  );
  assert.equal(result.generationAvailableMw, 0);
  assert.equal(result.circuits[0].status, "outage");
});
