import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateAutomaticDemandChance,
  calculateSimulationTicksDue,
  calculateWholesaleUnitCost
} from "../src/business-rules.js";

test("local market demand can improve through commercial talent ranks", () => {
  assert.equal(calculateAutomaticDemandChance("consumible", 0), 0.28);
  assert.equal(calculateAutomaticDemandChance("consumible", 1), 0.34);
  assert.equal(calculateAutomaticDemandChance("material", 2), 0.26);
  assert.equal(calculateAutomaticDemandChance("herramienta", 3), 0.26);
  assert.equal(calculateAutomaticDemandChance("consumible", 99), 0.65);
  assert.equal(calculateAutomaticDemandChance("consumible", Number.NaN), 0.28);
});

test("warehouse procurement talent reduces wholesale cost by three percent per rank", () => {
  assert.equal(calculateWholesaleUnitCost(10_000, 0), 6_000);
  assert.equal(calculateWholesaleUnitCost(10_000, 1), 5_820);
  assert.equal(calculateWholesaleUnitCost(10_000, 3), 5_460);
  assert.equal(calculateWholesaleUnitCost(10_000, 99), 5_460);
  assert.equal(calculateWholesaleUnitCost(-4, 0), 1);
});

test("business simulation processes only complete ticks and caps catch-up", () => {
  const start = "2026-12-02T00:00:00.000Z";
  const startMs = new Date(start).getTime();
  assert.equal(calculateSimulationTicksDue(start, startMs + 59_999), 0);
  assert.equal(calculateSimulationTicksDue(start, startMs + 120_000), 2);
  assert.equal(calculateSimulationTicksDue(start, startMs + 3_600_000), 24);
  assert.equal(calculateSimulationTicksDue(start, startMs - 10_000), 0);
  assert.equal(calculateSimulationTicksDue("bad-date", startMs + 60_000), 0);
});
