/**
 * Hydraulic routing across configurable pipe segments.
 * Values are simulation parameters, not official utility telemetry.
 */
export type WaterPipeSegment = {
  id: string;
  fromNode: string;
  toNode: string;
  capacityM3PerHour: number;
  conditionPercent: number;
  leakagePercent: number;
  valveOpen: boolean;
  active: boolean;
};

export type WaterPipeRouteResult = {
  reachable: boolean;
  path: string[];
  requestedM3: number;
  deliveredM3: number;
  lostM3: number;
  blockedBy: string | null;
  bottleneckCapacityM3PerHour: number;
};

export function routeWaterThroughSegments(input: {
  sourceNode: string;
  destinationNode: string;
  requestedM3: number;
  elapsedHours: number;
  segments: WaterPipeSegment[];
}): WaterPipeRouteResult {
  const requestedM3 = nonNegative(input.requestedM3);
  const elapsedHours = clamp(finite(input.elapsedHours), 0, 168);
  if (!input.sourceNode || !input.destinationNode || input.sourceNode === input.destinationNode) {
    const deliveredM3 = input.sourceNode === input.destinationNode ? requestedM3 : 0;
    return result(deliveredM3, requestedM3, [], null, Number.POSITIVE_INFINITY);
  }

  const outgoing = new Map<string, WaterPipeSegment[]>();
  for (const segment of input.segments) {
    if (!segment.active) continue;
    const list = outgoing.get(segment.fromNode) ?? [];
    list.push(segment);
    outgoing.set(segment.fromNode, list);
  }

  // Breadth-first search finds the shortest available directed route.
  const queue: Array<{ node: string; path: WaterPipeSegment[]; visited: Set<string> }> = [
    { node: input.sourceNode, path: [], visited: new Set([input.sourceNode]) }
  ];
  let closedBlock: string | null = null;
  while (queue.length) {
    const current = queue.shift()!;
    for (const segment of outgoing.get(current.node) ?? []) {
      if (!segment.valveOpen || finite(segment.conditionPercent) <= 0 || nonNegative(segment.capacityM3PerHour) <= 0) {
        closedBlock ??= segment.id;
        continue;
      }
      if (current.visited.has(segment.toNode)) continue;
      const path = [...current.path, segment];
      if (segment.toNode === input.destinationNode) {
        const capacity = Math.min(...path.map(s => nonNegative(s.capacityM3PerHour))) * elapsedHours;
        const transportable = Math.min(requestedM3, capacity);
        const deliveryFactor = path.reduce((factor, s) =>
          factor * clamp(finite(s.conditionPercent), 0, 100) / 100
            * (1 - clamp(finite(s.leakagePercent), 0, 100) / 100), 1);
        const deliveredM3 = transportable * deliveryFactor;
        return result(deliveredM3, requestedM3, path.map(s => s.id), null, capacity,
          transportable - deliveredM3);
      }
      const visited = new Set(current.visited);
      visited.add(segment.toNode);
      queue.push({ node: segment.toNode, path, visited });
    }
  }
  return result(0, requestedM3, [], closedBlock, 0);
}

function result(deliveredM3: number, requestedM3: number, path: string[],
  blockedBy: string | null, bottleneckCapacityM3PerHour: number, lostOverride?: number): WaterPipeRouteResult {
  const lostM3 = lostOverride ?? 0;
  return {
    reachable: deliveredM3 > 0 || requestedM3 === 0,
    path,
    requestedM3: round(requestedM3),
    deliveredM3: round(deliveredM3),
    lostM3: round(lostM3),
    blockedBy,
    bottleneckCapacityM3PerHour: Number.isFinite(bottleneckCapacityM3PerHour)
      ? round(bottleneckCapacityM3PerHour) : 0
  };
}
function finite(value: number): number { return Number.isFinite(value) ? value : 0; }
function nonNegative(value: number): number { return Math.max(0, finite(value)); }
function clamp(value: number, min: number, max: number): number { return Math.min(max, Math.max(min, value)); }
function round(value: number): number { return Math.round(value * 1000) / 1000; }
