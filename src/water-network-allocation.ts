/**
 * Deterministic multi-destination water allocation over a shared pipe graph.
 * Edge capacity is the maximum volume entering that edge during this settlement.
 * Condition and leakage reduce the volume leaving each edge. Simulation inputs,
 * not official utility telemetry.
 */
export type WaterAllocationSegment = {
  id: string; fromNode: string; toNode: string; capacityM3: number;
  conditionPercent: number; leakagePercent: number; valveOpen: boolean; active: boolean;
};
export type WaterNeighborhoodDemand = { id: string; node: string; demandM3: number; priority?: number };
export type WaterNeighborhoodAllocation = {
  neighborhoodId: string; requestedM3: number; deliveredM3: number;
  sourceUsedM3: number; lostM3: number; paths: string[][];
};
export type WaterNetworkAllocation = {
  sourceAvailableM3: number; sourceUsedM3: number; sourceRemainingM3: number;
  totalDeliveredM3: number; totalLostM3: number; neighborhoods: WaterNeighborhoodAllocation[];
};

/**
 * Allocates one settlement interval. Higher priority is served first; ties use
 * stable neighborhood id order. For each destination, all simple open paths
 * are considered shortest-first. Shared edge residual capacity and source
 * volume are consumed once, preventing branch duplication.
 */
export function allocateWaterAcrossNetwork(input: {
  sourceNode: string; sourceAvailableM3: number;
  demands: WaterNeighborhoodDemand[]; segments: WaterAllocationSegment[];
}): WaterNetworkAllocation {
  const sourceAvailableM3 = positive(input.sourceAvailableM3);
  const residual = new Map<string, number>();
  const edges = input.segments.filter(s => s.active && s.valveOpen
    && positive(s.capacityM3) > 0 && percent(s.conditionPercent) > 0)
    .slice().sort((a,b) => a.id.localeCompare(b.id));
  for (const edge of edges) residual.set(edge.id, positive(edge.capacityM3));
  const byNode = new Map<string, WaterAllocationSegment[]>();
  for (const edge of edges) {
    const list = byNode.get(edge.fromNode) ?? [];
    list.push(edge); byNode.set(edge.fromNode, list);
  }
  const ordered = input.demands.slice().sort((a,b) =>
    positive(b.priority ?? 0) - positive(a.priority ?? 0) || a.id.localeCompare(b.id));
  let sourceRemaining = sourceAvailableM3;
  const neighborhoods: WaterNeighborhoodAllocation[] = [];
  for (const demand of ordered) {
    const requestedM3 = positive(demand.demandM3);
    let need = requestedM3, sourceUsed = 0, delivered = 0, lost = 0;
    const pathsUsed: string[][] = [];
    if (demand.node === input.sourceNode) {
      const amount = Math.min(need, sourceRemaining);
      need -= amount; delivered += amount; sourceUsed += amount; sourceRemaining -= amount;
    } else {
      const paths = enumeratePaths(input.sourceNode, demand.node, byNode);
      for (const path of paths) {
        if (need <= 1e-9 || sourceRemaining <= 1e-9) break;
        let efficiency = 1, maxInput = sourceRemaining;
        for (const edge of path) {
          maxInput = Math.min(maxInput, (residual.get(edge.id) ?? 0) / efficiency);
          efficiency *= (percent(edge.conditionPercent) / 100)
            * (1 - percent(edge.leakagePercent) / 100);
        }
        if (efficiency <= 0 || maxInput <= 1e-9) continue;
        const inputForNeed = need / efficiency;
        const used = Math.min(maxInput, inputForNeed);
        if (used <= 1e-9) continue;
        let entering = used;
        for (const edge of path) {
          residual.set(edge.id, Math.max(0, (residual.get(edge.id) ?? 0) - entering));
          entering *= (percent(edge.conditionPercent) / 100)
            * (1 - percent(edge.leakagePercent) / 100);
        }
        const arrived = Math.min(need, entering);
        const actualLoss = Math.max(0, used - entering);
        sourceRemaining = Math.max(0, sourceRemaining - used);
        sourceUsed += used; delivered += arrived; lost += actualLoss; need -= arrived;
        pathsUsed.push(path.map(edge => edge.id));
      }
    }
    neighborhoods.push({
      neighborhoodId: demand.id, requestedM3: round(requestedM3),
      deliveredM3: round(delivered), sourceUsedM3: round(sourceUsed),
      lostM3: round(lost), paths: pathsUsed
    });
  }
  const sourceUsedM3 = neighborhoods.reduce((n,x)=>n+x.sourceUsedM3,0);
  const totalDeliveredM3 = neighborhoods.reduce((n,x)=>n+x.deliveredM3,0);
  const totalLostM3 = neighborhoods.reduce((n,x)=>n+x.lostM3,0);
  return { sourceAvailableM3: round(sourceAvailableM3), sourceUsedM3: round(sourceUsedM3),
    sourceRemainingM3: round(Math.max(0,sourceAvailableM3-sourceUsedM3)),
    totalDeliveredM3: round(totalDeliveredM3), totalLostM3: round(totalLostM3), neighborhoods };
}

/**
 * After the main locality reservoir has covered its non-sector demand, the
 * multipoint network may use overflow first and then draw down stored water.
 * This keeps the tank and the neighborhood network on one physical budget.
 */
export function settleMainReservoirAfterSectorAllocation(input: {
  storedAfterMainDemandM3: number;
  grossRemainingAfterMainDemandM3: number;
  sectorSourceUsedM3: number;
}) {
  const stored = positive(input.storedAfterMainDemandM3);
  const gross = positive(input.grossRemainingAfterMainDemandM3);
  const used = Math.min(gross, positive(input.sectorSourceUsedM3));
  const overflow = Math.max(0, gross - stored);
  const drawFromStorageM3 = Math.min(stored, Math.max(0, used - overflow));
  return {
    overflowM3: round(overflow),
    sourceUsedM3: round(used),
    drawFromStorageM3: round(drawFromStorageM3),
    storedRemainingM3: round(Math.max(0, stored - drawFromStorageM3))
  };
}

function enumeratePaths(source: string, target: string, graph: Map<string, WaterAllocationSegment[]>): WaterAllocationSegment[][] {
  const found: WaterAllocationSegment[][] = [];
  const queue: Array<{node:string; path:WaterAllocationSegment[]; visited:Set<string>}> =
    [{node:source,path:[],visited:new Set([source])}];
  let explored = 0;
  const maxExploredPaths = 5000;
  while(queue.length && explored < maxExploredPaths) {
    const current=queue.shift()!;
    for(const edge of graph.get(current.node) ?? []) {
      if(current.visited.has(edge.toNode)) continue;
      explored++;
      const path=[...current.path,edge];
      if(edge.toNode===target) found.push(path);
      else { const visited=new Set(current.visited); visited.add(edge.toNode); queue.push({node:edge.toNode,path,visited}); }
      if(explored >= maxExploredPaths) break;
    }
  }
  const efficiency = (path: WaterAllocationSegment[]) => path.reduce((factor, edge) =>
    factor * (percent(edge.conditionPercent) / 100) * (1 - percent(edge.leakagePercent) / 100), 1);
  const bottleneck = (path: WaterAllocationSegment[]) => Math.min(...path.map(edge => positive(edge.capacityM3)));
  return found.sort((a,b)=>efficiency(b)-efficiency(a) || bottleneck(a)-bottleneck(b)
    || a.length-b.length || a.map(x=>x.id).join("|").localeCompare(b.map(x=>x.id).join("|")));
}
function positive(value:number):number { return Number.isFinite(value)?Math.max(0,value):0; }
function percent(value:number):number { return Math.min(100,positive(value)); }
function round(value:number):number { return Math.round(value*1000)/1000; }
