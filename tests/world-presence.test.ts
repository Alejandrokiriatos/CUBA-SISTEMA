import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_NEARBY_PLAYER_LIMIT,
  MAX_NEARBY_PLAYER_LIMIT,
  normalizeNearbyPlayerLimit
} from "../src/world-presence.js";

test("nearby player limit uses a safe default", () => {
  assert.equal(normalizeNearbyPlayerLimit(undefined), DEFAULT_NEARBY_PLAYER_LIMIT);
  assert.equal(normalizeNearbyPlayerLimit(""), DEFAULT_NEARBY_PLAYER_LIMIT);
  assert.equal(normalizeNearbyPlayerLimit("invalid"), DEFAULT_NEARBY_PLAYER_LIMIT);
});

test("nearby player limit is an integer within server bounds", () => {
  assert.equal(normalizeNearbyPlayerLimit("7.9"), 7);
  assert.equal(normalizeNearbyPlayerLimit("0"), 1);
  assert.equal(normalizeNearbyPlayerLimit("1000"), MAX_NEARBY_PLAYER_LIMIT);
});
