/** Deterministic dispatch rules for public-company NPC maintenance brigades. */
export type PublicMaintenanceOrder = {
  id: string; provinceId: string; localityId: string;
  priority: "low" | "normal" | "high" | "critical";
  status: "open" | "assigned" | "in_progress" | "completed";
  requiredWorkers: number; createdAt: string;
};
export type PublicMaintenanceBrigade = {
  id: string; provinceId: string; localityId: string;
  workersAvailable: number; shiftActive: boolean; operatingPercent: number;
};
export type PublicMaintenanceDispatch = {
  orderId: string; brigadeId: string; workersAssigned: number;
  travelMinutes: number; estimatedArrivalAt: string; reason: string;
};
const PRIORITY_WEIGHT = { critical: 4, high: 3, normal: 2, low: 1 } as const;

/** Assigns active orders to local brigades without exceeding on-duty capacity. */
export function dispatchPublicMaintenanceOrders(input: {
  orders: PublicMaintenanceOrder[]; brigades: PublicMaintenanceBrigade[];
  now: string; maxAssignments?: number;
}): PublicMaintenanceDispatch[] {
  const nowMs = Date.parse(input.now);
  if (!Number.isFinite(nowMs)) return [];
  const requestedLimit = Number.isFinite(input.maxAssignments)
    ? Math.floor(input.maxAssignments as number) : 20;
  const maxAssignments = Math.max(0, Math.min(100, requestedLimit));
  const capacity = new Map<string, number>(input.brigades.map(brigade => {
    const workers = Number.isFinite(brigade.workersAvailable)
      ? Math.max(0, Math.min(100, Math.floor(brigade.workersAvailable))) : 0;
    const operation = Number.isFinite(brigade.operatingPercent)
      ? Math.max(0, Math.min(100, brigade.operatingPercent)) : 0;
    return [brigade.id, brigade.shiftActive && operation >= 25
      ? Math.max(0, Math.floor(workers * operation / 100)) : 0] as const;
  }));
  const ordered = [...input.orders]
    .filter(order => order.status === "open" || order.status === "in_progress")
    .sort((a, b) => PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
      || Date.parse(a.createdAt) - Date.parse(b.createdAt)
      || a.id.localeCompare(b.id));
  const result: PublicMaintenanceDispatch[] = [];
  for (const order of ordered) {
    if (result.length >= maxAssignments) break;
    const requiredWorkers = Number.isFinite(order.requiredWorkers)
      ? Math.max(1, Math.min(10, Math.floor(order.requiredWorkers))) : 1;
    const brigade = input.brigades
      .filter(item => item.provinceId === order.provinceId
        && item.localityId === order.localityId
        && (capacity.get(item.id) ?? 0) >= requiredWorkers)
      .sort((a, b) => (capacity.get(b.id) ?? 0) - (capacity.get(a.id) ?? 0)
        || a.id.localeCompare(b.id))[0];
    if (!brigade) continue;
    capacity.set(brigade.id, (capacity.get(brigade.id) ?? 0) - requiredWorkers);
    const operation = Number.isFinite(brigade.operatingPercent)
      ? Math.max(25, Math.min(100, brigade.operatingPercent)) : 25;
    const travelMinutes = 3 + (100 - operation) / 10;
    result.push({
      orderId: order.id, brigadeId: brigade.id, workersAssigned: requiredWorkers,
      travelMinutes,
      estimatedArrivalAt: new Date(nowMs + travelMinutes * 60_000).toISOString(),
      reason: order.priority === "critical"
        ? "Prioridad crítica: servicio esencial afectado."
        : "Brigada local disponible en turno."
    });
  }
  return result;
}
