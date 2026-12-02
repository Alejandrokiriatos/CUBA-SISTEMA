import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateBackboneWear,
  calculateCommunityEnergyLoad,
  calculateCommunityNetworkLoad,
  calculateFuelDelivery,
  calculateFuelDepotRestock,
  calculateProviderCongestion,
  calculatePreventiveMaintenanceImpact,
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

  const nationalImport = calculateFuelDepotRestock(2400, 6000, 12000);
  assert.equal(nationalImport.addedHours, 2400);
  assert.equal(nationalImport.stockAfterHours, 8400);
});


test("national terminal loading is bounded by available stock and truck capacity", () => {
  const fullLoad = calculateTerminalFuelLoad(24, 500);
  assert.deepEqual(fullLoad, {
    movedHours: 24,
    sourceRemainingHours: 476,
    destinationStockHours: 24
  });

  const shortage = calculateTerminalFuelLoad(24, 7);
  assert.equal(shortage.movedHours, 7);
  assert.equal(shortage.sourceRemainingHours, 0);

  const alreadyLoaded = calculateTerminalFuelLoad(20, 100, 18, 24);
  assert.equal(alreadyLoaded.movedHours, 6);
  assert.equal(alreadyLoaded.destinationStockHours, 24);

  const emptyTerminal = calculateTerminalFuelLoad(24, 0);
  assert.equal(emptyTerminal.movedHours, 0);
});

test("truck cargo unload is bounded by the provincial depot's available storage", () => {
  const normal = calculateDepotFuelUnload(24, 300, 720);
  assert.equal(normal.movedHours, 24);
  assert.equal(normal.sourceRemainingHours, 0);
  assert.equal(normal.destinationStockHours, 324);

  const nearlyFull = calculateDepotFuelUnload(24, 715, 720);
  assert.equal(nearlyFull.movedHours, 5);
  assert.equal(nearlyFull.sourceRemainingHours, 19);
  assert.equal(nearlyFull.destinationStockHours, 720);

  const fullDepot = calculateDepotFuelUnload(24, 720, 720);
  assert.equal(fullDepot.movedHours, 0);
  assert.equal(fullDepot.sourceRemainingHours, 24);
});


test("preventive maintenance improves local and provincial assets with a bounded talent bonus", () => {
  const base = calculatePreventiveMaintenanceImpact(1);
  const specialist = calculatePreventiveMaintenanceImpact(3);
  const excessive = calculatePreventiveMaintenanceImpact(99);

  assert.deepEqual(base, {
    workPoints: 1,
    localBoostPercent: 2.5,
    regionalBoostPercent: 0.75
  });
  assert.equal(specialist.workPoints, 3);
  assert.equal(specialist.localBoostPercent, 7.5);
  assert.equal(specialist.regionalBoostPercent, 2.25);
  assert.deepEqual(excessive, specialist);
});


test("local businesses, digital businesses, active players and public shops add electric demand", () => {
  const empty = calculateCommunityEnergyLoad({
    localBusinessCount: 0,
    digitalBusinessCount: 0,
    activePlayerCount: 0,
    publicShopCount: 0
  });
  const active = calculateCommunityEnergyLoad({
    localBusinessCount: 4,
    digitalBusinessCount: 2,
    activePlayerCount: 25,
    publicShopCount: 3
  });
  assert.equal(empty.totalLoadMw, 0);
  assert.equal(active.businessLoadMw, 0.82);
  assert.equal(active.playerLoadMw, 0.3);
  assert.equal(active.publicShopLoadMw, 0.105);
  assert.equal(active.totalLoadMw, 1.225);
});

test("community electric demand clamps negative counts and floors fractional counts", () => {
  const load = calculateCommunityEnergyLoad({
    localBusinessCount: -2,
    digitalBusinessCount: 2.9,
    activePlayerCount: 1.8,
    publicShopCount: 1.4
  });
  assert.equal(load.localBusinessCount, 0);
  assert.equal(load.digitalBusinessCount, 2);
  assert.equal(load.activePlayerCount, 1);
  assert.equal(load.publicShopCount, 1);
  assert.equal(load.totalLoadMw, 0.147);
});


test("local businesses, digital businesses, active players and public shops add telecom traffic", () => {
  const load = calculateCommunityNetworkLoad({
    localBusinessCount: 4,
    digitalBusinessCount: 2,
    activePlayerCount: 25,
    publicShopCount: 3
  });
  assert.equal(load.businessLoadGbps, 0.24);
  assert.equal(load.playerLoadGbps, 0.15);
  assert.equal(load.publicShopLoadGbps, 0.036);
  assert.equal(load.baseLoadGbps, 0.18);
  assert.equal(load.totalLoadGbps, 0.606);
});

test("community network load clamps invalid counts", () => {
  const load = calculateCommunityNetworkLoad({
    localBusinessCount: -1,
    digitalBusinessCount: 1.8,
    activePlayerCount: 2.9,
    publicShopCount: -4
  });
  assert.equal(load.localBusinessCount, 0);
  assert.equal(load.digitalBusinessCount, 1);
  assert.equal(load.activePlayerCount, 2);
  assert.equal(load.publicShopCount, 0);
  assert.equal(load.totalLoadGbps, 0.262);
});
