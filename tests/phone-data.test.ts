import assert from "node:assert/strict";
import test from "node:test";
import { PHONE_MODELS, findPhoneModel } from "../src/phone-data.js";

test("phone catalogue has unique identifiers and one included starter model", () => {
  const ids = PHONE_MODELS.map((model) => model.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(PHONE_MODELS.filter((model) => model.priceCents === 0).length, 1);
  assert.equal(findPhoneModel("basico-01")?.tier, "Básico");
  assert.equal(findPhoneModel("missing-model"), null);
});

test("every phone model has valid screen and hardware specifications", () => {
  for (const model of PHONE_MODELS) {
    assert.ok(model.brand.length > 0);
    assert.ok(model.name.length > 0);
    assert.ok(model.screenWidth >= 320);
    assert.ok(model.screenHeight >= 560);
    assert.ok(model.batteryMah > 0);
    assert.ok(model.ramGb > 0);
    assert.ok(model.storageGb > 0);
    assert.ok(model.batteryDrainFactor >= 0.25 && model.batteryDrainFactor <= 2);
    assert.ok(model.apps.includes("Ajustes"));
  }
});

test("higher tiers unlock more apps and improve battery efficiency", () => {
  const basic = findPhoneModel("basico-01")!;
  const intermediate = findPhoneModel("orbe-neo")!;
  const premium = findPhoneModel("nebula-nova")!;
  assert.ok(basic.apps.length < intermediate.apps.length);
  assert.ok(intermediate.apps.length < premium.apps.length);
  assert.ok(basic.batteryDrainFactor > intermediate.batteryDrainFactor);
  assert.ok(intermediate.batteryDrainFactor > premium.batteryDrainFactor);
  assert.ok(basic.priceCents < intermediate.priceCents);
  assert.ok(intermediate.priceCents < premium.priceCents);
});
