import assert from "node:assert/strict";
import test from "node:test";
import { routeWaterThroughSegments, type WaterPipeSegment } from "../src/water-pipe-network.js";

const line: WaterPipeSegment[] = [
  { id: "main-a", fromNode: "plant", toNode: "junction", capacityM3PerHour: 20, conditionPercent: 100, leakagePercent: 0, valveOpen: true, active: true },
  { id: "branch-b", fromNode: "junction", toNode: "neighborhood", capacityM3PerHour: 10, conditionPercent: 80, leakagePercent: 10, valveOpen: true, active: true }
];

test("routes flow through connected segments and compounds losses", () => {
  const state = routeWaterThroughSegments({ sourceNode: "plant", destinationNode: "neighborhood", requestedM3: 100, elapsedHours: 4, segments: line });
  assert.deepEqual(state.path, ["main-a", "branch-b"]);
  assert.equal(state.bottleneckCapacityM3PerHour, 40);
  assert.equal(state.deliveredM3, 28.8);
  assert.equal(state.lostM3, 11.2);
});

test("closed valves and zero-condition pipes isolate downstream nodes", () => {
  const state = routeWaterThroughSegments({
    sourceNode: "plant", destinationNode: "neighborhood", requestedM3: 20, elapsedHours: 1,
    segments: line.map(s => s.id === "branch-b" ? { ...s, valveOpen: false } : s)
  });
  assert.equal(state.reachable, false);
  assert.equal(state.deliveredM3, 0);
  assert.equal(state.blockedBy, "branch-b");
});

test("inactive segments are ignored and cycles cannot loop forever", () => {
  const state = routeWaterThroughSegments({
    sourceNode: "plant", destinationNode: "isolated", requestedM3: 10, elapsedHours: 1,
    segments: [...line, { id: "cycle", fromNode: "junction", toNode: "plant", capacityM3PerHour: 50, conditionPercent: 100, leakagePercent: 0, valveOpen: true, active: true },
      { id: "inactive", fromNode: "junction", toNode: "isolated", capacityM3PerHour: 50, conditionPercent: 100, leakagePercent: 0, valveOpen: true, active: false }]
  });
  assert.equal(state.reachable, false);
});

test("invalid quantities are clamped and zero duration delivers nothing", () => {
  const state = routeWaterThroughSegments({ sourceNode: "plant", destinationNode: "neighborhood", requestedM3: 30, elapsedHours: -2, segments: line });
  assert.equal(state.deliveredM3, 0);
  assert.equal(state.lostM3, 30);
});
