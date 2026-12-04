import test from "node:test";
import assert from "node:assert/strict";
import { dispatchPublicMaintenanceOrders } from "../src/public-maintenance-dispatch.js";

const brigade = {
  id: "brigada-centro", provinceId: "la-habana", localityId: "centro-habana",
  workersAvailable: 6, shiftActive: true, operatingPercent: 100
};

test("dispatches critical orders first and does not overbook brigade capacity", () => {
  const result = dispatchPublicMaintenanceOrders({
    now: "2026-12-04T12:00:00.000Z", brigades: [brigade],
    orders: [
      { id: "normal", provinceId: "la-habana", localityId: "centro-habana", priority: "normal", status: "open", requiredWorkers: 4, createdAt: "2026-12-04T10:00:00Z" },
      { id: "critical", provinceId: "la-habana", localityId: "centro-habana", priority: "critical", status: "open", requiredWorkers: 4, createdAt: "2026-12-04T11:00:00Z" }
    ]
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].orderId, "critical");
});

test("dispatches open and already-started orders", () => {
  const result = dispatchPublicMaintenanceOrders({
    now: "2026-12-04T12:00:00.000Z", brigades: [brigade],
    orders: [
      { id: "started", provinceId: "la-habana", localityId: "centro-habana", priority: "normal", status: "in_progress", requiredWorkers: 1, createdAt: "2026-12-04T09:00:00Z" }
    ]
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].orderId, "started");
});

test("scales available assignments by the company's operating capacity", () => {
  const orders = ["a", "b", "c"].map(id => ({
    id, provinceId: "la-habana", localityId: "centro-habana",
    priority: "normal" as const, status: "open" as const,
    requiredWorkers: 1, createdAt: "2026-12-04T10:00:00Z"
  }));
  const result = dispatchPublicMaintenanceOrders({
    now: "2026-12-04T12:00:00Z", orders,
    brigades: [{ ...brigade, workersAvailable: 4, operatingPercent: 50 }]
  });
  assert.equal(result.length, 2);
});

test("does not dispatch outside locality, off shift, or below critical operating capacity", () => {
  const order = { id: "w1", provinceId: "la-habana", localityId: "centro-habana", priority: "high" as const, status: "open" as const, requiredWorkers: 2, createdAt: "2026-12-04T10:00:00Z" };
  assert.equal(dispatchPublicMaintenanceOrders({ now: "2026-12-04T12:00:00Z", orders: [order], brigades: [{ ...brigade, shiftActive: false }] }).length, 0);
  assert.equal(dispatchPublicMaintenanceOrders({ now: "2026-12-04T12:00:00Z", orders: [order], brigades: [{ ...brigade, operatingPercent: 20 }] }).length, 0);
  assert.equal(dispatchPublicMaintenanceOrders({ now: "2026-12-04T12:00:00Z", orders: [order], brigades: [{ ...brigade, localityId: "playa" }] }).length, 0);
});

test("dispatches at most the requested number and returns an arrival estimate", () => {
  const orders = ["a", "b"].map(id => ({ id, provinceId: "la-habana", localityId: "centro-habana", priority: "normal" as const, status: "open" as const, requiredWorkers: 2, createdAt: "2026-12-04T10:00:00Z" }));
  const result = dispatchPublicMaintenanceOrders({ now: "2026-12-04T12:00:00Z", orders, brigades: [brigade], maxAssignments: 1 });
  assert.equal(result.length, 1);
  assert.ok(Date.parse(result[0].estimatedArrivalAt) > Date.parse("2026-12-04T12:00:00Z"));
});
