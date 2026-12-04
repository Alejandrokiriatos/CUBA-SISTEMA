/**
 * Water repair settlement shared by public water-company maintenance.
 *
 * A work point is only credited when its fuel and spare-parts cost can be
 * paid. Partial progress is persistent; the incident remains open until the
 * required work is reached. This is a deterministic domain rule, not a claim
 * about real Cuban utility repair costs.
 */
export type WaterRepairInput = {
  requiredWork: number;
  completedWork: number;
  requestedWork: number;
  fuelAvailable: number;
  sparePartsAvailable: number;
  fuelPerWork: number;
  sparePartsPerWork: number;
};

export type WaterRepairSettlement = {
  workApplied: number;
  completedWork: number;
  remainingWork: number;
  fuelConsumed: number;
  sparePartsConsumed: number;
  fuelRemaining: number;
  sparePartsRemaining: number;
  completed: boolean;
  blockedBy: "fuel" | "spare_parts" | null;
};

export function settleWaterRepair(input: WaterRepairInput): WaterRepairSettlement {
  const requiredWork = integer(input.requiredWork, 1, 100);
  const completedBefore = Math.min(requiredWork, integer(input.completedWork, 0, 100));
  const requested = integer(input.requestedWork, 0, 100);
  const fuelAvailable = integer(input.fuelAvailable, 0, Number.MAX_SAFE_INTEGER);
  const partsAvailable = integer(input.sparePartsAvailable, 0, Number.MAX_SAFE_INTEGER);
  const fuelPerWork = integer(input.fuelPerWork, 0, 1000);
  const partsPerWork = integer(input.sparePartsPerWork, 0, 100);

  const remaining = requiredWork - completedBefore;
  const wanted = Math.min(remaining, requested);
  const fuelLimit = fuelPerWork === 0 ? wanted : Math.floor(fuelAvailable / fuelPerWork);
  const partsLimit = partsPerWork === 0 ? wanted : Math.floor(partsAvailable / partsPerWork);
  const workApplied = Math.max(0, Math.min(wanted, fuelLimit, partsLimit));
  const fuelConsumed = workApplied * fuelPerWork;
  const sparePartsConsumed = workApplied * partsPerWork;
  const completedWork = completedBefore + workApplied;
  const completed = completedWork >= requiredWork;

  let blockedBy: WaterRepairSettlement["blockedBy"] = null;
  if (workApplied < wanted) {
    if (fuelLimit <= partsLimit) blockedBy = "fuel";
    if (partsLimit < fuelLimit) blockedBy = "spare_parts";
    if (fuelLimit === partsLimit && fuelLimit < wanted) {
      blockedBy = fuelAvailable - fuelConsumed < fuelPerWork ? "fuel" : "spare_parts";
    }
  }

  return {
    workApplied,
    completedWork,
    remainingWork: requiredWork - completedWork,
    fuelConsumed,
    sparePartsConsumed,
    fuelRemaining: fuelAvailable - fuelConsumed,
    sparePartsRemaining: partsAvailable - sparePartsConsumed,
    completed,
    blockedBy
  };
}

function integer(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.floor(value)));
}
