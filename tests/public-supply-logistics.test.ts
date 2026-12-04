import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateMarketWarehouseDispatch,
  calculatePublicSupplyTravelProfile
} from "../src/public-supply-logistics.js";

test("healthy company and truck preserve the base route time", () => {
  const profile = calculatePublicSupplyTravelProfile({
    baseTravelSeconds: 120,
    originOperatingPercent: 100,
    destinationOperatingPercent: 100,
    vehicleConditionPercent: 100
  });
  assert.equal(profile.durationSeconds, 120);
  assert.equal(profile.routeOperatingPercent, 100);
  assert.equal(profile.vehicleConditionPercent, 100);
  assert.equal(profile.vehicleFuelCostPercent, 2);
});

test("weak company capacity and truck condition increase delivery delay and fuel cost", () => {
  const healthy = calculatePublicSupplyTravelProfile({
    baseTravelSeconds: 1800,
    originOperatingPercent: 100,
    destinationOperatingPercent: 100,
    vehicleConditionPercent: 100
  });
  const degraded = calculatePublicSupplyTravelProfile({
    baseTravelSeconds: 1800,
    originOperatingPercent: 45,
    destinationOperatingPercent: 70,
    vehicleConditionPercent: 40
  });
  assert.ok(degraded.durationSeconds > healthy.durationSeconds);
  assert.ok(degraded.vehicleFuelCostPercent > healthy.vehicleFuelCostPercent);
  assert.equal(degraded.routeOperatingPercent, 45);
});

test("invalid and extreme inputs are bounded safely", () => {
  const profile = calculatePublicSupplyTravelProfile({
    baseTravelSeconds: Number.NaN,
    originOperatingPercent: Number.NaN,
    destinationOperatingPercent: 150,
    vehicleConditionPercent: -20
  });
  assert.equal(profile.durationSeconds, 40);
  assert.ok(profile.vehicleFuelCostPercent >= 1);
  assert.ok(profile.vehicleFuelCostPercent <= 35);
});

test("wholesale dispatch replenishes a shelf only after its reorder threshold", () => {
  const input = {
    shelfStock: 10, productStartingStock: 20, shelfCapacityRatio: 2,
    targetStockRatio: 1.5, reorderRatio: 0.5, warehouseStock: 100,
    warehouseCapacity: 100, reserveRatio: 0.2
  };
  const plan = calculateMarketWarehouseDispatch(input);
  assert.deepEqual(plan, {
    reorderAt: 10, targetStock: 30, shelfCapacity: 40, requiredUnits: 20,
    reserveFloor: 20, availableUnits: 80, deliveryUnits: 20,
    shortageUnits: 0, shouldDispatch: true
  });
  assert.equal(calculateMarketWarehouseDispatch({ ...input, shelfStock: 11 })?.deliveryUnits, 0);
});

test("wholesale dispatch never consumes the protected warehouse reserve", () => {
  const plan = calculateMarketWarehouseDispatch({
    shelfStock: 0, productStartingStock: 20, shelfCapacityRatio: 2,
    targetStockRatio: 1.5, reorderRatio: 0.5, warehouseStock: 25,
    warehouseCapacity: 100, reserveRatio: 0.2
  });
  assert.equal(plan?.reserveFloor, 20);
  assert.equal(plan?.availableUnits, 5);
  assert.equal(plan?.deliveryUnits, 5);
  assert.equal(plan?.shortageUnits, 25);
});

test("invalid wholesale stock and reserve settings are rejected", () => {
  const input = {
    shelfStock: 0, productStartingStock: 20, shelfCapacityRatio: 2,
    targetStockRatio: 1.5, reorderRatio: 0.5, warehouseStock: 25,
    warehouseCapacity: 100, reserveRatio: 0.2
  };
  assert.equal(calculateMarketWarehouseDispatch({ ...input, warehouseStock: -1 }), null);
  assert.equal(calculateMarketWarehouseDispatch({ ...input, reserveRatio: 1 }), null);
});
