/**
 * Deterministic provincial electricity dispatch for Cuba Drak.
 *
 * Power and demand values use kW, matching the SQLite world model. Generator
 * availability, fuel and equipment condition are explicit simulation inputs;
 * these values are not claims about real-world provincial grid telemetry.
 */
export type PowerGenerator = {
  id: string;
  capacityKw: number;
  availablePercent: number;
  fuelPercent: number;
  equipmentConditionPercent: number;
  online: boolean;
};

export type PowerCircuit = {
  id: string;
  demandKw: number;
  /** Higher values are dispatched first. Map database priority 1..5 to 5..1. */
  priority: number;
  essential?: boolean;
  backupPowerKw?: number;
};

export type CircuitDispatch = {
  circuitId: string;
  demandKw: number;
  allocatedGenerationKw: number;
  backupSupplyKw: number;
  suppliedKw: number;
  suppliedPercent: number;
  status: "normal" | "restricted" | "outage";
};

export type ProvincialPowerDispatch = {
  generationAvailableKw: number;
  totalDemandKw: number;
  suppliedKw: number;
  deficitKw: number;
  coveragePercent: number;
  circuits: CircuitDispatch[];
};

/** Calculate usable output after availability, fuel and equipment condition. */
export function calculateGeneratorOutput(generator: PowerGenerator): number {
  if (!generator.online) return 0;
  const capacity = finiteNonNegative(generator.capacityKw);
  const availability = clampPercent(generator.availablePercent) / 100;
  const fuel = clampPercent(generator.fuelPercent) / 100;
  const condition = clampPercent(generator.equipmentConditionPercent) / 100;
  return roundKw(capacity * availability * fuel * condition);
}

/**
 * Dispatches generation to circuits by essential flag, then priority, then id.
 * Each circuit's backup source is applied after grid allocation. A circuit is
 * never labelled normal when it is only partially supplied.
 */
export function dispatchProvincialPower(
  generators: PowerGenerator[],
  circuits: PowerCircuit[]
): ProvincialPowerDispatch {
  const generationAvailableKw = roundKw(
    generators.reduce((sum, generator) => sum + calculateGeneratorOutput(generator), 0)
  );
  const totalDemandKw = roundKw(circuits.reduce((sum, circuit) => sum + finiteNonNegative(circuit.demandKw), 0));
  let remainingKw = generationAvailableKw;

  const ordered = [...circuits].sort((a, b) =>
    Number(Boolean(b.essential)) - Number(Boolean(a.essential))
    || finiteNonNegative(b.priority) - finiteNonNegative(a.priority)
    || a.id.localeCompare(b.id)
  );

  const allocations = new Map<string, CircuitDispatch>();
  for (const circuit of ordered) {
    const demandKw = finiteNonNegative(circuit.demandKw);
    const allocatedGenerationKw = roundKw(Math.min(demandKw, remainingKw));
    remainingKw = roundKw(Math.max(0, remainingKw - allocatedGenerationKw));
    const backupSupplyKw = roundKw(Math.min(
      Math.max(0, demandKw - allocatedGenerationKw),
      finiteNonNegative(circuit.backupPowerKw ?? 0)
    ));
    const suppliedKw = roundKw(allocatedGenerationKw + backupSupplyKw);
    const suppliedPercent = demandKw === 0 ? 100 : Math.round(suppliedKw / demandKw * 100);
    allocations.set(circuit.id, {
      circuitId: circuit.id,
      demandKw,
      allocatedGenerationKw,
      backupSupplyKw,
      suppliedKw,
      suppliedPercent,
      status: suppliedPercent >= 99 ? "normal" : suppliedPercent > 0 ? "restricted" : "outage"
    });
  }

  const dispatched = circuits.map((circuit) => allocations.get(circuit.id)!);
  const suppliedKw = roundKw(dispatched.reduce((sum, item) => sum + item.suppliedKw, 0));
  return {
    generationAvailableKw,
    totalDemandKw,
    suppliedKw,
    deficitKw: roundKw(Math.max(0, totalDemandKw - suppliedKw)),
    coveragePercent: totalDemandKw === 0 ? 100 : Math.round(suppliedKw / totalDemandKw * 100),
    circuits: dispatched
  };
}

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function roundKw(value: number): number {
  return Math.round(value * 1000) / 1000;
}
