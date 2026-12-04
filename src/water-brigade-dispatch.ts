/**
 * Dispatch rules for the public water company's NPC repair brigades.
 * This is an abstract backend simulation: no visible NPC/3D routines.
 */
export type WaterRepairOrder = {
  id: string;
  provinceId: string;
  localityId: string;
  priority: "low" | "normal" | "high" | "critical";
  status: "open" | "assigned" | "in_progress" | "completed";
  requiredWorkers: number;
  createdAt: string;
};

export type WaterBrigade = {
  id: string;
  provinceId: string;
  localityId: string;
  workersAvailable: number;
  shiftActive: boolean;
  operatingPercent: number;
};

export type WaterDispatch = {
  orderId: string;
  brigadeId: string;
  workersAssigned: number;
  travelMinutes: number;
  estimatedArrivalAt: string;
  reason: string;
};

const PRIORITY_WEIGHT = { critical: 4, high: 3, normal: 2, low: 1 } as const;

/** Selects one eligible local brigade per open order; callers persist the result atomically. */
export function dispatchWaterRepairOrders(input: {
  orders: WaterRepairOrder[];
  brigades: WaterBrigade[];
  now: string;
  maxAssignments?: number;
}): WaterDispatch[] {
  const nowMs = Date.parse(input.now);
  if (!Number.isFinite(nowMs)) return [];
  const maxAssignments = Math.max(0, Math.min(100, Math.floor(input.maxAssignments ?? 20)));
  const alreadyAssigned = new Set(input.orders
    .filter(order => order.status !== "open")
    .map(order => order.id));
  const capacity = new Map(input.brigades.map(brigade => [
    brigade.id,
    brigade.shiftActive && brigade.operatingPercent >= 25
      ? Math.max(0, Math.min(20, Math.floor(brigade.workersAvailable * brigade.operatingPercent / 100)))
      : 0
  ]));
  const ordered = [...input.orders]
    .filter(order => order.status === "open" && !alreadyAssigned.has(order.id))
    .sort((a, b) => PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
      || Date.parse(a.createdAt) - Date.parse(b.createdAt)
      || a.id.localeCompare(b.id));
  const result: WaterDispatch[] = [];
  for (const order of ordered) {
    if (result.length >= maxAssignments) break;
    const brigade = input.brigades
      .filter(item => item.provinceId === order.provinceId
        && item.localityId === order.localityId
        && (capacity.get(item.id) ?? 0) >= Math.max(1, Math.min(10, Math.floor(order.requiredWorkers))))
      .sort((a, b) => (capacity.get(b.id) ?? 0) - (capacity.get(a.id) ?? 0)
        || a.id.localeCompare(b.id))[0];
    if (!brigade) continue;
    const workersAssigned = Math.max(1, Math.min(10, Math.floor(order.requiredWorkers)));
    capacity.set(brigade.id, (capacity.get(brigade.id) ?? 0) - workersAssigned);
    // Same-locality work has a short abstract dispatch delay; this is gameplay pacing.
    const travelMinutes = 3 + Math.max(0, 100 - Math.min(100, brigade.operatingPercent)) / 10;
    const arrival = new Date(nowMs + travelMinutes * 60_000).toISOString();
    result.push({
      orderId: order.id,
      brigadeId: brigade.id,
      workersAssigned,
      travelMinutes,
      estimatedArrivalAt: arrival,
      reason: order.priority === "critical"
        ? "Prioridad crítica: servicio esencial afectado."
        : "Brigada local disponible en turno."
    });
  }
  return result;
}
