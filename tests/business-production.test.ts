import assert from "node:assert/strict";
import test from "node:test";
import { calculateProductionPlan, PRODUCTION_RECIPES } from "../src/business-production.js";
import { findMarketProduct } from "../src/market-data.js";
import { findInventoryItem } from "../src/inventory-data.js";

test("bread production consumes exact ingredients and calculates batch duration", () => {
  const recipe = PRODUCTION_RECIPES.find((item) => item.id === "panaderia-pan");
  const plan = calculateProductionPlan(recipe, 3, 2, 50);
  assert.ok(plan);
  assert.deepEqual(plan.inputs, [{ itemId: "harina", quantity: 6 }, { itemId: "levadura", quantity: 3 }]);
  assert.deepEqual(plan.output, { itemId: "pan", quantity: 12 });
  assert.equal(plan.durationSeconds, 900);
});

test("production rejects invalid batch sizes and output stack overflow", () => {
  const recipe = PRODUCTION_RECIPES.find((item) => item.id === "taller-reparaciones");
  assert.equal(calculateProductionPlan(recipe, 0, 0, 100), null);
  assert.equal(calculateProductionPlan(recipe, 11, 0, 100), null);
  assert.equal(calculateProductionPlan(recipe, 2, 99, 100), null);
});

test("unknown recipes cannot create inventory", () => { assert.equal(calculateProductionPlan(undefined, 1, 0, 100), null); });

test("every production ingredient can be procured from the local market catalog", () => {
  for (const recipe of PRODUCTION_RECIPES) {
    for (const input of recipe.inputs) assert.ok(findMarketProduct(input.itemId), `${input.itemId} must be purchasable`);
  }
});

test("expanded workshop recipes have valid purchasable inputs and stack-safe outputs", () => {
  for (const id of ["taller-herramientas", "ladrillera-ladrillos", "carpinteria-mueble"]) {
    const recipe = PRODUCTION_RECIPES.find((item) => item.id === id);
    assert.ok(recipe, id + " must exist");
    for (const input of recipe.inputs) assert.ok(findMarketProduct(input.itemId), input.itemId + " must be purchasable");
    const plan = calculateProductionPlan(recipe, 1, 0, recipe.output.itemId === "kit-herramientas" ? 5 : 100);
    assert.ok(plan, id + " must produce a valid first batch");
  }
});

test("every production recipe produces a registered inventory item", () => {
  for (const recipe of PRODUCTION_RECIPES) {
    assert.ok(findInventoryItem(recipe.output.itemId), `${recipe.id} output must exist in inventory`);
  }
});
