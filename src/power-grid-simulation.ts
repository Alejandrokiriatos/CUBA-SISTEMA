/**
 * Deterministic provincial electricity dispatch for Cuba Drak.
 * All MW values and circuit priorities are gameplay configuration, not
 * claims about the real allocation of Cuba's national grid.
 */
export type PowerGenerator = {
  id: string;
  availableMw: number;
  fuelPercent: number;
  equipmentConditionPercent: number;
  online: boolean;
};

export type PowerCircuit = {
  id: string;
  demandMw: number;
  priority: number; // Higher values are served first.
  essential?: boolean;
};

export type CircuitDispatch = {
  circuitId: string;
  demandMw: number;
  suppliedMw: number;
  suppliedPercent: number;
  status: "normal" | "restricted" | "outage";
};

export type ProvincialPowerDispatch = {
  generationAvailableMw: number;
  totalDemandMw: number;
  suppliedMw: number;
  deficitMw: number;
  coveragePercent: number;
  circuits: CircuitDispatch[];
};

/** Validate and clamp equipment/fuel condition before calculating generation. */
export function calculateGeneratorOutput(generator: PowerGenerator): number {
  if (!generator.online) return 0;
  const available = finiteNonNegative(generator.availableMw);
  const fuel = clampPercent(generator.fuelPercent) / 100;
  const condition = clampPercent(generator.equipmentConditionPercent) / 100;
  // Fuel below 10% progressively limits output; an empty reserve stops it.
  const fuelFactor = fuel === 0 ? 0 : fuel < 10 ? fuel / 10 : 1;
  return roundMw(available * fuelFactor * condition);
}

/**
 * Dispatches generation to circuits in priority order. Equal priorities are
 * resolved by circuit id, making results deterministic across server nodes.
 * A circuit may be partially supplied; it is never falsely marked normal.
 */
export function dispatchProvincialPower(
  generators: PowerGenerator[],
  circuits: PowerCircuit[]
): ProvincialPowerDispatch {
  const generationAvailableMw = roundMw(
    generators.reduce((sum, generator) => sum + calculateGeneratorOutput(generator), 0)
  );
  const totalDemandMw = roundMw(circuits.reduce((sum, circuit) => sum + finiteNonNegative(circuit.demandMw), 0));
  let remainingMw = generationAvailableMw;

  const ordered = [...circuits].sort((a, b) =>
    Number(Boolean(b.essential)) - Number(Boolean(a.essential))
    || b.priority - a.priority
    || a.id.localeCompare(b.id)
  );

  const allocations = new Map<string, CircuitDispatch>();
  for (const circuit of ordered) {
    const demandMw = finiteNonNegative(circuit.demandMw);
    const suppliedMw = roundMw(Math.min(demandMw, remainingMw));
    remainingMw = roundMw(Math.max(0, remainingMw - suppliedMw));
    const suppliedPercent = demandMw === 0 ? 100 : Math.round(suppliedMw / demandMw * 100);
    allocations.set(circuit.id, {
      circuitId: circuit.id,
      demandMw,
      suppliedMw,
      suppliedPercent,
      status: suppliedPercent >= 99 ? "normal" : suppliedPercent > 0 ? "restricted" : "outage"
    });
  }

  const dispatched = circuits.map((circuit) => allocations.get(circuit.id)!);
  const suppliedMw = roundMw(dispatched.reduce((sum, item) => sum + item.suppliedMw, 0));
  return {
    generationAvailableMw,
    totalDemandMw,
    suppliedMw,
    deficitMw: roundMw(Math.max(0, totalDemandMw - suppliedMw)),
    coveragePercent: totalDemandMw === 0 ? 100 : Math.round(suppliedMw / totalDemandMw * 100),
    circuits: dispatched
  };
}

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function roundMw(value: number): number {
  return Math.round(value * 1000) / 1000;
}
