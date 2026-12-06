import assert from "node:assert/strict";
import test from "node:test";
import {
  HOUSEHOLD_BASE_LOAD_KW,
  settleHouseholdElectricityMeter
} from "../src/household-electric-meter.js";

test("household meter accumulates fictional kWh while the local circuit has power", () => {
  const reading = settleHouseholdElectricityMeter({
    billingPeriod: "2026-12",
    periodConsumptionKwh: 12.5,
    cumulativeConsumptionKwh: 84.25,
    lastSettledAt: "2026-12-05T10:00:00.000Z"
  }, true, "2026-12-05T12:00:00.000Z");

  assert.equal(reading.consumedKwh, HOUSEHOLD_BASE_LOAD_KW * 2);
  assert.equal(reading.periodConsumptionKwh, 12.86);
  assert.equal(reading.cumulativeConsumptionKwh, 84.61);
});

test("household meter does not consume electricity during an in-game outage", () => {
  const reading = settleHouseholdElectricityMeter({
    billingPeriod: "2026-12",
    periodConsumptionKwh: 12.5,
    cumulativeConsumptionKwh: 84.25,
    lastSettledAt: "2026-12-05T10:00:00.000Z"
  }, false, "2026-12-05T12:00:00.000Z");

  assert.equal(reading.consumedKwh, 0);
  assert.equal(reading.periodConsumptionKwh, 12.5);
  assert.equal(reading.cumulativeConsumptionKwh, 84.25);
});

test("billing period resets on a new month while lifetime consumption remains", () => {
  const reading = settleHouseholdElectricityMeter({
    billingPeriod: "2026-11",
    periodConsumptionKwh: 99.75,
    cumulativeConsumptionKwh: 420.5,
    lastSettledAt: "2026-11-30T23:00:00.000Z"
  }, true, "2026-12-01T00:00:00.000Z");

  assert.equal(reading.billingPeriod, "2026-12");
  assert.equal(reading.periodConsumptionKwh, HOUSEHOLD_BASE_LOAD_KW);
  assert.equal(reading.cumulativeConsumptionKwh, 420.68);
});

test("meter settlement ignores negative elapsed time and caps long inactive gaps", () => {
  const previous = {
    billingPeriod: "2026-12",
    periodConsumptionKwh: 1,
    cumulativeConsumptionKwh: 2,
    lastSettledAt: "2026-12-05T12:00:00.000Z"
  };
  const futureSkew = settleHouseholdElectricityMeter(previous, true, "2026-12-05T11:00:00.000Z");
  assert.equal(futureSkew.consumedKwh, 0);

  const longGap = settleHouseholdElectricityMeter(previous, true, "2026-12-08T12:00:00.000Z");
  assert.equal(longGap.elapsedHours, 12);
  assert.equal(longGap.consumedKwh, 2.16);
});


test("frequent short readings preserve the household meter's fractional kWh", () => {
  let reading = {
    billingPeriod: "2026-12",
    periodConsumptionKwh: 0,
    cumulativeConsumptionKwh: 0,
    lastSettledAt: "2026-12-05T00:00:00.000Z"
  };
  for (let step = 1; step <= 120; step += 1) {
    const nextTime = new Date(Date.parse(reading.lastSettledAt) + 30_000).toISOString();
    const settled = settleHouseholdElectricityMeter(reading, true, nextTime);
    reading = {
      billingPeriod: settled.billingPeriod,
      periodConsumptionKwh: settled.periodConsumptionKwh,
      cumulativeConsumptionKwh: settled.cumulativeConsumptionKwh,
      lastSettledAt: settled.lastSettledAt
    };
  }
  assert.ok(Math.abs(reading.periodConsumptionKwh - HOUSEHOLD_BASE_LOAD_KW) < 0.00001);
});
