import test from "node:test";
import assert from "node:assert/strict";
import { calculatePublicSupplyTravelProfile } from "../src/public-supply-logistics.js";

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
