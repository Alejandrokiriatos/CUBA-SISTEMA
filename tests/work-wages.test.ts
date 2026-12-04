import test from "node:test";
import assert from "node:assert/strict";
import { calculateWorkShiftWage } from "../src/work-wages.js";

test("one real minute credits one simulated work hour", () => {
  assert.deepEqual(calculateWorkShiftWage(420000, 60), { creditedHours: 1, hourlyRateCents: 2625, paidCents: 2625 });
});

test("a shift payout is capped at eight hours", () => {
  assert.equal(calculateWorkShiftWage(420000, 3600).paidCents, 21000);
});

test("incomplete minutes do not earn a simulated hour", () => {
  assert.equal(calculateWorkShiftWage(420000, 59).paidCents, 0);
  assert.equal(calculateWorkShiftWage(420000, 119).creditedHours, 1);
});

test("invalid salary and duration are rejected", () => {
  assert.throws(() => calculateWorkShiftWage(-1, 60), RangeError);
  assert.throws(() => calculateWorkShiftWage(420000, -1), RangeError);
  assert.throws(() => calculateWorkShiftWage(1.5, 60), RangeError);
});
