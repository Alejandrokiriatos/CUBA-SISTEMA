import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateNetworkDelayMs,
  calculateUtilityTick,
  generateLocalWeather,
  weatherConditionLabel
} from "../src/infrastructure-rules.js";

const stableState = {
  gridHealthPercent: 96,
  towerHealthPercent: 96,
  backhaulHealthPercent: 96,
  towerBackupPercent: 100,
  electricityAvailable: true,
  mobileNetworkAvailable: true
};

const clearWeather = {
  condition: "clear" as const,
  temperatureC: 28,
  humidityPercent: 55,
  windKmh: 8,
  rainfallMmPerHour: 0
};

const stormWeather = {
  condition: "storm" as const,
  temperatureC: 25,
  humidityPercent: 96,
  windKmh: 82,
  rainfallMmPerHour: 38
};

test("local weather is deterministic for the same locality and simulated hour", () => {
  const first = generateLocalWeather("la-habana", "centro-habana", 1_800_000);
  const second = generateLocalWeather("la-habana", "centro-habana", 1_800_000);
  assert.deepEqual(first, second);
  assert.ok(first.temperatureC >= 16 && first.temperatureC <= 41);
  assert.ok(first.humidityPercent >= 0 && first.humidityPercent <= 100);
  assert.ok(first.windKmh >= 0 && first.windKmh <= 120);
  assert.ok(first.rainfallMmPerHour >= 0 && first.rainfallMmPerHour <= 60);
});

test("weather conditions have readable Spanish labels", () => {
  assert.equal(weatherConditionLabel("storm"), "Tormenta eléctrica");
  assert.equal(weatherConditionLabel("rain"), "Lluvia");
  assert.equal(weatherConditionLabel("heatwave"), "Calor intenso");
});

test("storm and high wind damage the grid, telecom tower and backhaul more than clear weather", () => {
  const clear = calculateUtilityTick(stableState, clearWeather, 1);
  const storm = calculateUtilityTick(stableState, stormWeather, 1);
  assert.ok(storm.gridDamage > clear.gridDamage);
  assert.ok(storm.towerDamage > clear.towerDamage);
  assert.ok(storm.backhaulDamage > clear.backhaulDamage);
  assert.ok(storm.gridHealthPercent < clear.gridHealthPercent);
});

test("heat waves raise electricity demand and make grid stability more fragile", () => {
  const heat = calculateUtilityTick(stableState, {
    condition: "heatwave",
    temperatureC: 38,
    humidityPercent: 44,
    windKmh: 9,
    rainfallMmPerHour: 0
  }, 1);
  const normal = calculateUtilityTick(stableState, clearWeather, 1);
  assert.ok(heat.demandPercent > normal.demandPercent);
  assert.ok(heat.gridDamage > normal.gridDamage);
});

test("a telecom tower continues providing internet for a while on backup power", () => {
  const result = calculateUtilityTick({
    ...stableState,
    electricityAvailable: false,
    towerBackupPercent: 60
  }, clearWeather, 1);
  assert.equal(result.electricityAvailable, false);
  assert.equal(result.mobileNetworkAvailable, true);
  assert.equal(result.internetAvailable, true);
  assert.ok(result.towerBackupPercent < 60);
  assert.ok(result.internetQualityPercent < 100);
  assert.ok(result.downloadMbps > 0);
});

test("the internet is lost when the tower backup is exhausted during a blackout", () => {
  const result = calculateUtilityTick({
    ...stableState,
    electricityAvailable: false,
    towerBackupPercent: 5
  }, clearWeather, 1);
  assert.equal(result.towerBackupPercent, 0);
  assert.equal(result.mobileNetworkOutage, true);
  assert.equal(result.mobileNetworkAvailable, false);
  assert.equal(result.internetAvailable, false);
  assert.equal(result.networkMode, "OFF");
});

test("storm attenuation can leave mobile service online but slow its internet", () => {
  const result = calculateUtilityTick(stableState, stormWeather, 0);
  assert.equal(result.mobileNetworkAvailable, true);
  assert.equal(result.internetAvailable, true);
  assert.ok(result.internetQualityPercent < 82);
  assert.ok(result.latencyMs > 25);
  assert.ok(result.downloadMbps < 75);
});

test("simulated network latency increases as environmental quality falls", () => {
  assert.equal(calculateNetworkDelayMs(100), 0);
  assert.equal(calculateNetworkDelayMs(85), 0);
  assert.ok(calculateNetworkDelayMs(50) > calculateNetworkDelayMs(80));
  assert.equal(calculateNetworkDelayMs(0), 1800);
});


test("a damaged backhaul can interrupt internet while mobile radio signal remains available", () => {
  const result = calculateUtilityTick({
    ...stableState,
    towerHealthPercent: 78,
    backhaulHealthPercent: 7
  }, clearWeather, 0);
  assert.equal(result.mobileNetworkOutage, false);
  assert.equal(result.mobileNetworkAvailable, true);
  assert.equal(result.internetOutage, true);
  assert.equal(result.internetAvailable, false);
  assert.equal(result.networkMode, "OFF");
});

test("a physically damaged tower removes radio signal as well as internet", () => {
  const result = calculateUtilityTick({
    ...stableState,
    towerHealthPercent: 8
  }, clearWeather, 0);
  assert.equal(result.mobileNetworkOutage, true);
  assert.equal(result.mobileNetworkAvailable, false);
  assert.equal(result.internetAvailable, false);
  assert.equal(result.networkMode, "OFF");
});


test("tower backup starts draining in the same hour that an electricity outage begins", () => {
  const result = calculateUtilityTick({
    ...stableState,
    gridHealthPercent: 13,
    towerBackupPercent: 10
  }, stormWeather, 1);
  assert.equal(result.electricityOutage, true);
  assert.equal(result.electricityAvailable, false);
  assert.equal(result.towerBackupPercent, 0);
  assert.equal(result.mobileNetworkOutage, true);
  assert.equal(result.mobileNetworkAvailable, false);
  assert.equal(result.internetAvailable, false);
});


test("a province-wide generation collapse triggers a local electrical outage", () => {
  const result = calculateUtilityTick(stableState, clearWeather, 1, 0);
  assert.equal(result.electricityOutage, true);
  assert.equal(result.electricityAvailable, false);
});

test("insufficient provincial generation accelerates grid deterioration", () => {
  const supplied = calculateUtilityTick(stableState, clearWeather, 1, 100);
  const constrained = calculateUtilityTick(stableState, clearWeather, 1, 45);
  assert.ok(constrained.gridDamage > supplied.gridDamage);
  assert.ok(constrained.gridHealthPercent < supplied.gridHealthPercent);
});
