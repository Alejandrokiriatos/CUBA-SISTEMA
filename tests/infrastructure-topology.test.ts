import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateBackboneWear,
  calculateFuelDelivery,
  calculateFuelDepotRestock,
  calculateProviderCongestion,
  calculateDistributionHealth,
  calculateDistributionWear,
  calculatePowerDispatch,
  createLocalGridProfile,
  createLocalTelecomProfile,
  createProvincePowerProfile,
  createProvinceTelecomProfile
} from "../src/infrastructure-topology.js";

const localities = [
  { id: "centro", name: "Centro", kind: "capital" as const },
  { id: "playa", name: "Playa", kind: "city" as const },
  { id: "bauta", name: "Bauta", kind: "town" as const }
];

test("each province receives one generation profile sized for its connected localities", () => {
  const profile = createProvincePowerProfile("la-habana", "La Habana", localities);
  assert.equal(profile.plantType, "termica-mixta");
  assert.ok(profile.capacityMw > 0);
  assert.ok(profile.capacityMw > 22 + 15 + 7);
  assert.ok(profile.fuelReserveHours > 0);
  assert.ok(profile.fuelReserveHours < profile.fuelCapacityHours);
});

test("the island province uses a hybrid diesel profile", () => {
  const profile = createProvincePowerProfile("isla-de-la-juventud", "Isla de la Juventud", localities);
  assert.equal(profile.plantType, "diesel-hibrida");
  assert.match(profile.plantName, /híbrida/i);
});

test("generation dispatch covers normal demand and consumes fuel in proportion to output", () => {
  const dispatch = calculatePowerDispatch({
    capacityMw: 100,
    conditionPercent: 90,
    fuelReserveHours: 120,
    fuelCapacityHours: 160,
    totalLoadMw: 65
  });
  assert.equal(dispatch.outputMw, 65);
  assert.equal(dispatch.supplyPercent, 100);
  assert.ok(dispatch.fuelConsumedHours > 0);
  assert.ok(dispatch.fuelConsumedHours < 1);
});

test("a low fuel reserve derates generation and an empty reserve stops thermal generation", () => {
  const low = calculatePowerDispatch({
    capacityMw: 100,
    conditionPercent: 100,
    fuelReserveHours: 12,
    fuelCapacityHours: 160,
    totalLoadMw: 80
  }, 0);
  const empty = calculatePowerDispatch({
    capacityMw: 100,
    conditionPercent: 100,
    fuelReserveHours: 0,
    fuelCapacityHours: 160,
    totalLoadMw: 80
  }, 0);
  assert.equal(low.availableCapacityMw, 50);
  assert.equal(low.supplyPercent, 63);
  assert.equal(empty.outputMw, 0);
  assert.equal(empty.supplyPercent, 0);
});

test("local substations, feeders and transformers have separately calculated storm wear", () => {
  const clear = calculateDistributionWear(8, 0, 45, false);
  const storm = calculateDistributionWear(90, 45, 95, true);
  assert.ok(storm.substation > clear.substation);
  assert.ok(storm.feeder > clear.feeder);
  assert.ok(storm.transformer > clear.transformer);
});

test("distribution integrity weights the three local grid assets and stays bounded", () => {
  assert.equal(calculateDistributionHealth(100, 100, 100), 100);
  assert.equal(calculateDistributionHealth(0, 0, 0), 0);
  assert.equal(calculateDistributionHealth(100, 50, 100), 80);
});

test("provincial fiber backbones take more damage in severe weather", () => {
  const calm = calculateBackboneWear(8, 0, false);
  const storm = calculateBackboneWear(90, 45, true);
  assert.equal(calm, 0);
  assert.ok(storm > 0);
});

test("provider and local grid/tower topology are stable and identifiable", () => {
  const firstProvider = createProvinceTelecomProfile("la-habana", "La Habana", 5);
  const secondProvider = createProvinceTelecomProfile("la-habana", "La Habana", 5);
  assert.deepEqual(firstProvider, secondProvider);
  assert.ok(firstProvider.capacityGbps > 0);
  assert.ok(firstProvider.latencyFloorMs >= 18);

  const grid = createLocalGridProfile("La Habana", "Centro Habana", "capital");
  const telecom = createLocalTelecomProfile("La Habana", "Centro Habana", "centro-habana");
  assert.match(grid.substationName, /Centro Habana/);
  assert.equal(grid.baseLoadMw, 22);
  assert.match(telecom.accessNodeName, /Centro Habana/);
  assert.ok(telecom.fiberRouteKm > 0);
  assert.ok(telecom.towerCount >= 1);
});


test("provider congestion reduces quality and increases network latency after load exceeds safe capacity", () => {
  const normal = calculateProviderCongestion(4, 10);
  const congested = calculateProviderCongestion(12, 10);
  const severe = calculateProviderCongestion(30, 10);
  assert.equal(normal.loadPercent, 40);
  assert.equal(normal.qualityFactor, 1);
  assert.equal(normal.latencyPenaltyMs, 0);
  assert.ok(congested.loadPercent > normal.loadPercent);
  assert.ok(congested.qualityFactor < normal.qualityFactor);
  assert.ok(congested.latencyPenaltyMs > 0);
  assert.ok(severe.qualityFactor >= 0.45);
});


test("fuel deliveries are limited by cargo, depot stock and plant capacity", () => {
  const ordinary = calculateFuelDelivery(24, 80, 40, 240);
  assert.equal(ordinary.deliveredHours, 24);
  assert.equal(ordinary.depotStockAfterHours, 56);
  assert.equal(ordinary.plantReserveAfterHours, 64);

  const lowStock = calculateFuelDelivery(24, 7, 40, 240);
  assert.equal(lowStock.deliveredHours, 7);
  assert.equal(lowStock.depotStockAfterHours, 0);

  const nearlyFull = calculateFuelDelivery(24, 80, 235, 240);
  assert.equal(nearlyFull.deliveredHours, 5);
  assert.equal(nearlyFull.plantReserveAfterHours, 240);

  const full = calculateFuelDelivery(24, 80, 240, 240);
  assert.equal(full.deliveredHours, 0);
});


test("fuel depot restocking respects shipment limits and storage capacity", () => {
  const partial = calculateFuelDepotRestock(120, 400, 480);
  assert.deepEqual(partial, {
    requestedHours: 120,
    addedHours: 80,
    stockAfterHours: 480
  });

  const normal = calculateFuelDepotRestock(24, 100, 720);
  assert.equal(normal.addedHours, 24);
  assert.equal(normal.stockAfterHours, 124);

  const full = calculateFuelDepotRestock(24, 720, 720);
  assert.equal(full.addedHours, 0);
  assert.equal(full.stockAfterHours, 720);
});
