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


export type MarketWarehouseDispatchInput = {
  shelfStock: number; productStartingStock: number; shelfCapacityRatio: number;
  targetStockRatio: number; reorderRatio: number; warehouseStock: number;
  warehouseCapacity: number; reserveRatio: number;
};
export type MarketWarehouseDispatchPlan = {
  reorderAt: number; targetStock: number; shelfCapacity: number; requiredUnits: number;
  reserveFloor: number; availableUnits: number; deliveryUnits: number;
  shortageUnits: number; shouldDispatch: boolean;
};
/** Calculates a finite wholesale-to-retail replenishment without consuming the warehouse reserve. */
export function calculateMarketWarehouseDispatch(input: MarketWarehouseDispatchInput): MarketWarehouseDispatchPlan | null {
  const values = [input.shelfStock, input.productStartingStock, input.warehouseStock, input.warehouseCapacity];
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)
    || input.productStartingStock < 1 || input.warehouseCapacity < 1
    || !Number.isFinite(input.shelfCapacityRatio) || input.shelfCapacityRatio < 1
    || !Number.isFinite(input.targetStockRatio) || input.targetStockRatio <= 0
    || !Number.isFinite(input.reorderRatio) || input.reorderRatio < 0
    || !Number.isFinite(input.reserveRatio) || input.reserveRatio < 0 || input.reserveRatio >= 1) return null;
  const reorderAt = Math.max(1, Math.floor(input.productStartingStock * input.reorderRatio));
  const targetStock = Math.max(1, Math.floor(input.productStartingStock * input.targetStockRatio));
  const shelfCapacity = Math.max(input.productStartingStock, Math.floor(input.productStartingStock * input.shelfCapacityRatio));
  const requiredUnits = Math.max(0, Math.min(targetStock, shelfCapacity) - input.shelfStock);
  const reserveFloor = Math.ceil(input.warehouseCapacity * input.reserveRatio);
  const availableUnits = Math.max(0, input.warehouseStock - reserveFloor);
  const deliveryUnits = input.shelfStock <= reorderAt ? Math.min(requiredUnits, availableUnits) : 0;
  return { reorderAt, targetStock, shelfCapacity, requiredUnits, reserveFloor, availableUnits,
    deliveryUnits, shortageUnits: Math.max(0, requiredUnits - deliveryUnits), shouldDispatch: deliveryUnits > 0 };
}
