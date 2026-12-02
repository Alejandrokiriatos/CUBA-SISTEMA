import assert from "node:assert/strict";
import test from "node:test";

import { PROVINCES, findLocality } from "../src/world-data.js";
import { calculateBatteryPercent, getTravelDurationSeconds } from "../src/game-rules.js";

test("the initial national catalogue has 15 provinces and Isla de la Juventud", () => {
  assert.equal(PROVINCES.length, 16);
  assert.ok(PROVINCES.some((province) => province.id === "isla-de-la-juventud"));
});

test("province and locality identifiers are unique", () => {
  const provinceIds = PROVINCES.map((province) => province.id);
  assert.equal(new Set(provinceIds).size, provinceIds.length);

  const localityIds = PROVINCES.flatMap((province) =>
    province.localities.map((locality) => locality.id)
  );
  assert.equal(new Set(localityIds).size, localityIds.length);
});

test("every registered province has at least one selectable locality", () => {
  for (const province of PROVINCES) {
    assert.ok(province.name.length > 0, province.id);
    assert.ok(province.localities.length > 0, province.id);
    for (const locality of province.localities) {
      assert.ok(locality.id.length > 0, province.id);
      assert.ok(locality.name.length > 0, locality.id);
    }
  }
});

test("findLocality returns a valid province/locality pair and rejects unknown IDs", () => {
  const destination = findLocality("la-habana", "vedado");
  assert.equal(destination?.province.name, "La Habana");
  assert.equal(destination?.locality.name, "Vedado");
  assert.equal(findLocality("no-existe", "vedado"), null);
  assert.equal(findLocality("la-habana", "no-existe"), null);
});

test("local trips take 15 seconds and interprovincial trips take at most 60 seconds", () => {
  assert.equal(getTravelDurationSeconds("la-habana", "la-habana"), 15);
  assert.equal(getTravelDurationSeconds("la-habana", "matanzas"), 60);
  assert.equal(getTravelDurationSeconds("pinar-del-rio", "isla-de-la-juventud"), 60);
});

test("phone battery consumption is persistent, bounded, and pauses while powered off", () => {
  assert.equal(calculateBatteryPercent(100, 6, true), 99);
  assert.equal(calculateBatteryPercent(100, 30, true), 95);
  assert.equal(calculateBatteryPercent(54, 60, false), 54);
  assert.equal(calculateBatteryPercent(2, 60, true), 0);
  assert.equal(calculateBatteryPercent(150, 0, false), 100);
  assert.equal(calculateBatteryPercent(-8, 0, false), 0);
  assert.equal(calculateBatteryPercent(60, -10, true), 60);
  assert.equal(calculateBatteryPercent(60, Number.NaN, true), 60);
});

test("phone charging increases battery and respects the 100 percent cap", () => {
  assert.equal(calculateBatteryPercent(20, 2, false, true), 30);
  assert.equal(calculateBatteryPercent(20, 2, true, true), 26);
  assert.equal(calculateBatteryPercent(98, 3, false, true), 100);
  assert.equal(calculateBatteryPercent(90, 0, false, true), 90);
});


test("weak electrical stability slows phone charging without disconnecting the charger", () => {
  assert.equal(calculateBatteryPercent(20, 1, false, true, 1), 25);
  assert.equal(calculateBatteryPercent(20, 1, false, true, 0.5), 22.5);
  assert.equal(calculateBatteryPercent(20, 1, false, true, 0.2), 21);
  assert.equal(calculateBatteryPercent(20, 1, false, true, 0), 21);
});
