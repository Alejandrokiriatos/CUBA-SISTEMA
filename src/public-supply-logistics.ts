export type PublicSupplyTravelInput = {
  baseTravelSeconds: number;
  originOperatingPercent: number;
  destinationOperatingPercent: number;
  vehicleConditionPercent: number;
};

export type PublicSupplyTravelProfile = {
  durationSeconds: number;
  vehicleFuelCostPercent: number;
  routeOperatingPercent: number;
  vehicleConditionPercent: number;
};

/**
 * Converts the published/prototype route duration into a game logistics ETA.
 * Company capacity and truck condition slow deliveries; the model is explicitly
 * a gameplay estimate rather than a real road-traffic prediction.
 */
export function calculatePublicSupplyTravelProfile(
  input: PublicSupplyTravelInput
): PublicSupplyTravelProfile {
  const baseSeconds = integer(input.baseTravelSeconds, 15, 604_800, 15);
  const originOperation = percent(input.originOperatingPercent);
  const destinationOperation = percent(input.destinationOperatingPercent);
  const routeOperatingPercent = Math.min(originOperation, destinationOperation);
  const vehicleConditionPercent = percent(input.vehicleConditionPercent);

  const companyDelay = 1 + (100 - routeOperatingPercent) / 100 * 0.75;
  const vehicleDelay = 1 + (100 - vehicleConditionPercent) / 100 * 0.5;
  const durationSeconds = Math.max(15, Math.min(
    604_800,
    Math.ceil(baseSeconds * companyDelay * vehicleDelay)
  ));
  const vehicleFuelCostPercent = Math.max(1, Math.min(
    35,
    1 + Math.ceil(durationSeconds / 900) + Math.ceil((100 - routeOperatingPercent) / 25)
  ));

  return {
    durationSeconds,
    vehicleFuelCostPercent,
    routeOperatingPercent,
    vehicleConditionPercent
  };
}

function percent(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

function integer(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}
