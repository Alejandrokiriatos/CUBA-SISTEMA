import test from "node:test";
import assert from "node:assert/strict";
import { calculateMarketWarehouseDispatch } from "../src/public-supply-logistics.js";

const base = {
  shelfStock: 10,
  productStartingStock: 100,
  shelfCapacityRatio: 2,
  targetStockRatio: 1,
  reorderRatio: 0.25,
  warehouseStock: 150,
  warehouseCapacity: 1000,
  reserveRatio: 0.3
};

test("wholesale dispatch restores a low-stock shop only up to its target", () => {
  const plan = calculateMarketWarehouseDispatch(base);
  assert.ok(plan);
  assert.equal(plan.reorderAt, 25);
  assert.equal(plan.targetStock, 100);
  assert.equal(plan.requiredUnits, 90);
  assert.equal(plan.reserveFloor, 300);
  assert.equal(plan.availableUnits, 0);
  assert.equal(plan.deliveryUnits, 0);
  assert.equal(plan.shortageUnits, 90);
});

test("dispatch never consumes the warehouse safety reserve", () => {
  const plan = calculateMarketWarehouseDispatch({
    ...base, warehouseStock: 450
  });
  assert.ok(plan);
  assert.equal(plan.availableUnits, 150);
  assert.equal(plan.deliveryUnits, 90);
  assert.equal(plan.shortageUnits, 0);
});

test("a shop above the reorder threshold is not replenished", () => {
  const plan = calculateMarketWarehouseDispatch({
    ...base, shelfStock: 26, warehouseStock: 900
  });
  assert.ok(plan);
  assert.equal(plan.deliveryUnits, 0);
  assert.equal(plan.shouldDispatch, false);
});

test("partial wholesale stock creates a real partial delivery and shortage", () => {
  const plan = calculateMarketWarehouseDispatch({
    ...base, warehouseStock: 340
  });
  assert.ok(plan);
  assert.equal(plan.availableUnits, 40);
  assert.equal(plan.deliveryUnits, 40);
  assert.equal(plan.shortageUnits, 50);
});

test("invalid quantities and impossible ratios are rejected", () => {
  assert.equal(calculateMarketWarehouseDispatch({ ...base, warehouseStock: -1 }), null);
  assert.equal(calculateMarketWarehouseDispatch({ ...base, reserveRatio: 1 }), null);
});
