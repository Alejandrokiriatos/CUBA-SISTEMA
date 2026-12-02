export type LocalityKind = "capital" | "city" | "town" | "island";

export type PowerLocalityInput = {
  id: string;
  name: string;
  kind: LocalityKind;
};

export type ProvincePowerProfile = {
  plantName: string;
  plantType: "termica-mixta" | "diesel-hibrida";
  capacityMw: number;
  fuelCapacityHours: number;
  fuelReserveHours: number;
  conditionPercent: number;
};

export type LocalGridProfile = {
  substationName: string;
  feederName: string;
  transformerName: string;
  baseLoadMw: number;
  substationHealthPercent: number;
  feederHealthPercent: number;
  transformerHealthPercent: number;
};

export type ProvinceTelecomProfile = {
  providerName: string;
  backboneName: string;
  capacityGbps: number;
  latencyFloorMs: number;
  backboneHealthPercent: number;
};

export type LocalTelecomProfile = {
  accessNodeName: string;
  towerName: string;
  fiberRouteKm: number;
  towerCount: number;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

function baseLoadForKind(kind: LocalityKind): number {
  return kind === "capital" ? 22
    : kind === "city" ? 15
      : kind === "island" ? 10 : 7;
}

/** Creates one province-level thermal generation profile for the fictional game world. */
export function createProvincePowerProfile(
  provinceId: string,
  provinceName: string,
  localities: PowerLocalityInput[]
): ProvincePowerProfile {
  const connectedBaseLoad = localities.reduce((total, locality) =>
    total + baseLoadForKind(locality.kind), 0);
  const island = provinceId === "isla-de-la-juventud";
  const reserve = island ? 180 : 240;
  return {
    plantName: island
      ? "Central eléctrica híbrida de Nueva Gerona"
      : "Central eléctrica provincial de " + provinceName,
    plantType: island ? "diesel-hibrida" : "termica-mixta",
    capacityMw: Math.round(connectedBaseLoad * 1.65 * 10) / 10,
    fuelCapacityHours: reserve,
    fuelReserveHours: Math.round(reserve * 0.82),
    conditionPercent: 94
  };
}

export function createLocalGridProfile(
  provinceName: string,
  localityName: string,
  localityKind: LocalityKind
): LocalGridProfile {
  const baseLoadMw = baseLoadForKind(localityKind);
  return {
    substationName: "Subestación " + localityName,
    feederName: "Alimentador " + localityName,
    transformerName: "Transformador principal " + localityName,
    baseLoadMw,
    substationHealthPercent: 95,
    feederHealthPercent: 94,
    transformerHealthPercent: 96
  };
}

export function createProvinceTelecomProfile(
  provinceId: string,
  provinceName: string,
  localityCount: number
): ProvinceTelecomProfile {
  const providers = ["TeleRed Nacional", "Nexo Móvil", "Conecta Isla", "Fibra Azul"];
  const providerName = providers[hash(provinceId) % providers.length];
  const capacityGbps = Math.round((2.5 + Math.max(1, localityCount) * 0.72) * 10) / 10;
  const latencyFloorMs = 18 + (hash(provinceId + ":latency") % 13);
  return {
    providerName,
    backboneName: "Anillo provincial de fibra · " + provinceName,
    capacityGbps,
    latencyFloorMs,
    backboneHealthPercent: 96
  };
}

export function createLocalTelecomProfile(
  provinceName: string,
  localityName: string,
  localityId: string
): LocalTelecomProfile {
  const routeHash = hash(localityId + ":fiber");
  return {
    accessNodeName: "Nodo de acceso " + localityName,
    towerName: "Estación radio " + localityName,
    fiberRouteKm: Math.round((2.5 + (routeHash % 185) / 10) * 10) / 10,
    towerCount: 1 + (routeHash % 3 === 0 ? 1 : 0)
  };
}

export type PowerDispatchInput = {
  capacityMw: number;
  conditionPercent: number;
  fuelReserveHours: number;
  fuelCapacityHours: number;
  totalLoadMw: number;
};

export type PowerDispatch = {
  availableCapacityMw: number;
  outputMw: number;
  loadMw: number;
  supplyPercent: number;
  fuelConsumedHours: number;
};

/** Dispatches generation and derives how much fuel is consumed in one simulated hour. */
export function calculatePowerDispatch(
  input: PowerDispatchInput,
  elapsedHours = 1
): PowerDispatch {
  const capacity = clamp(input.capacityMw, 0, 100_000);
  const condition = clamp(input.conditionPercent, 0, 100) / 100;
  const fuelCapacity = Math.max(1, clamp(input.fuelCapacityHours, 1, 100_000));
  const fuel = clamp(input.fuelReserveHours, 0, fuelCapacity);
  const load = clamp(input.totalLoadMw, 0, 100_000);
  const hours = clamp(elapsedHours, 0, 24);

  // The station begins derating below 24 hours of reserve and stops at zero fuel.
  const fuelFactor = fuel <= 0 ? 0 : fuel >= 24 ? 1 : Math.max(0.25, fuel / 24);
  const availableCapacityMw = capacity * condition * fuelFactor;
  const outputMw = Math.min(availableCapacityMw, load);
  const supplyPercent = load <= 0
    ? 100
    : Math.round(clamp(availableCapacityMw / load * 100, 0, 100));
  const fuelConsumedHours = capacity <= 0
    ? 0
    : (outputMw / capacity) * hours;

  return {
    availableCapacityMw: Math.round(availableCapacityMw * 10) / 10,
    outputMw: Math.round(outputMw * 10) / 10,
    loadMw: Math.round(load * 10) / 10,
    supplyPercent,
    fuelConsumedHours: Math.round(fuelConsumedHours * 1000) / 1000
  };
}

export function calculateDistributionWear(
  windKmh: number,
  rainfallMmPerHour: number,
  demandPercent: number,
  isStorm: boolean
) {
  return {
    substation: Math.max(0, Math.max(0, windKmh - 55) * 0.01 + (isStorm ? 0.16 : 0)
      + Math.max(0, demandPercent - 88) * 0.006),
    feeder: Math.max(0, Math.max(0, windKmh - 46) * 0.012
      + Math.max(0, rainfallMmPerHour - 9) * 0.007 + (isStorm ? 0.2 : 0)),
    transformer: Math.max(0, Math.max(0, demandPercent - 72) * 0.014)
  };
}

export function calculateDistributionHealth(
  substationHealthPercent: number,
  feederHealthPercent: number,
  transformerHealthPercent: number
): number {
  return Math.round(clamp(
    substationHealthPercent * 0.35
      + feederHealthPercent * 0.4
      + transformerHealthPercent * 0.25,
    0,
    100
  ) * 10) / 10;
}

export function calculateBackboneWear(
  windKmh: number,
  rainfallMmPerHour: number,
  isStorm: boolean
): number {
  return Math.max(0,
    Math.max(0, windKmh - 52) * 0.006
    + Math.max(0, rainfallMmPerHour - 12) * 0.004
    + (isStorm ? 0.12 : 0)
  );
}

export function clampInfrastructureHealth(value: number): number {
  return Math.round(clamp(value, 0, 100) * 10) / 10;
}


export type ProviderCongestion = {
  loadPercent: number;
  qualityFactor: number;
  latencyPenaltyMs: number;
};

/** Converts provincial access-network load into a quality and latency penalty. */
export function calculateProviderCongestion(
  estimatedLoadGbps: number,
  capacityGbps: number
): ProviderCongestion {
  const capacity = Math.max(0.1, clamp(capacityGbps, 0.1, 100_000));
  const loadPercent = Math.min(300, Math.round(
    Math.max(0, estimatedLoadGbps) / capacity * 100
  ));
  const overloadPercent = Math.max(0, loadPercent - 70);
  const qualityFactor = Math.round(clamp(1 - overloadPercent * 0.015, 0.45, 1) * 1000) / 1000;
  return {
    loadPercent,
    qualityFactor,
    latencyPenaltyMs: Math.round(overloadPercent * 1.6)
  };
}


export type FuelDeliveryResult = {
  requestedHours: number;
  deliveredHours: number;
  depotStockAfterHours: number;
  plantReserveAfterHours: number;
};

/** Limits each employee delivery by cargo, depot stock and remaining plant capacity. */
export function calculateFuelDelivery(
  requestedHours: number,
  depotStockHours: number,
  plantReserveHours: number,
  plantCapacityHours: number
): FuelDeliveryResult {
  const requested = Math.floor(clamp(requestedHours, 1, 24));
  const stock = Math.max(0, Math.floor(clamp(depotStockHours, 0, 1_000_000)));
  const reserve = Math.max(0, clamp(plantReserveHours, 0, 1_000_000));
  const capacity = Math.max(0, clamp(plantCapacityHours, 0, 1_000_000));
  const availableCapacity = Math.max(0, capacity - reserve);
  const deliveredHours = Math.max(0, Math.min(requested, stock, Math.floor(availableCapacity)));
  return {
    requestedHours: requested,
    deliveredHours,
    depotStockAfterHours: stock - deliveredHours,
    plantReserveAfterHours: Math.round((reserve + deliveredHours) * 1000) / 1000
  };
}


export type FuelDepotRestockResult = {
  requestedHours: number;
  addedHours: number;
  stockAfterHours: number;
};

/** Adds a shipment to a province depot without exceeding its storage capacity. */
export function calculateFuelDepotRestock(
  requestedHours: number,
  currentStockHours: number,
  capacityHours: number
): FuelDepotRestockResult {
  const requested = Math.floor(clamp(requestedHours, 1, 2400));
  const capacity = Math.max(0, Math.floor(clamp(capacityHours, 0, 1_000_000)));
  const stock = Math.max(0, Math.min(capacity,
    Math.floor(clamp(currentStockHours, 0, 1_000_000))
  ));
  const addedHours = Math.max(0, Math.min(requested, capacity - stock));
  return {
    requestedHours: requested,
    addedHours,
    stockAfterHours: stock + addedHours
  };
}


export type FuelCargoTransfer = {
  movedHours: number;
  sourceRemainingHours: number;
  destinationStockHours: number;
};

/** Calculates loading fuel from the national terminal into a transporter's truck. */
export function calculateTerminalFuelLoad(
  requestedHours: number,
  terminalStockHours: number,
  currentCargoHours = 0,
  cargoCapacityHours = 24
): FuelCargoTransfer {
  const requested = Math.floor(clamp(requestedHours, 1, 24));
  const stock = Math.max(0, Math.floor(clamp(terminalStockHours, 0, 1_000_000)));
  const cargo = Math.max(0, Math.floor(clamp(currentCargoHours, 0, cargoCapacityHours)));
  const capacity = Math.max(1, Math.floor(clamp(cargoCapacityHours, 1, 24)));
  const movedHours = Math.max(0, Math.min(requested, stock, capacity - cargo));
  return {
    movedHours,
    sourceRemainingHours: stock - movedHours,
    destinationStockHours: cargo + movedHours
  };
}

/** Calculates unloading carried fuel into a provincial depot without exceeding storage. */
export function calculateDepotFuelUnload(
  cargoHours: number,
  depotStockHours: number,
  depotCapacityHours: number
): FuelCargoTransfer {
  const cargo = Math.max(0, Math.floor(clamp(cargoHours, 0, 1_000_000)));
  const stock = Math.max(0, Math.floor(clamp(depotStockHours, 0, 1_000_000)));
  const capacity = Math.max(0, Math.floor(clamp(depotCapacityHours, 0, 1_000_000)));
  const movedHours = Math.max(0, Math.min(cargo, capacity - stock));
  return {
    movedHours,
    sourceRemainingHours: cargo - movedHours,
    destinationStockHours: stock + movedHours
  };
}


export type PreventiveMaintenanceImpact = {
  workPoints: number;
  localBoostPercent: number;
  regionalBoostPercent: number;
};

/** Limits the benefit of one preventive-maintenance action to a meaningful, bounded amount. */
export function calculatePreventiveMaintenanceImpact(workPoints: number): PreventiveMaintenanceImpact {
  const points = Math.max(1, Math.min(3, Math.floor(Number.isFinite(workPoints) ? workPoints : 1)));
  return {
    workPoints: points,
    localBoostPercent: points * 2.5,
    regionalBoostPercent: points * 0.75
  };
}


export type CommunityEnergyLoadInput = {
  localBusinessCount: number;
  digitalBusinessCount: number;
  activePlayerCount: number;
  publicShopCount: number;
};

export type CommunityEnergyLoad = CommunityEnergyLoadInput & {
  businessLoadMw: number;
  playerLoadMw: number;
  publicShopLoadMw: number;
  totalLoadMw: number;
};

/** Estimates the additional electric load created by the active local economy and players. */
export function calculateCommunityEnergyLoad(input: CommunityEnergyLoadInput): CommunityEnergyLoad {
  const localBusinessCount = Math.max(0, Math.floor(clamp(input.localBusinessCount, 0, 100_000)));
  const digitalBusinessCount = Math.max(0, Math.floor(clamp(input.digitalBusinessCount, 0, 100_000)));
  const activePlayerCount = Math.max(0, Math.floor(clamp(input.activePlayerCount, 0, 1_000_000)));
  const publicShopCount = Math.max(0, Math.floor(clamp(input.publicShopCount, 0, 100_000)));
  const businessLoadMw = localBusinessCount * 0.18 + digitalBusinessCount * 0.05;
  const playerLoadMw = activePlayerCount * 0.012;
  const publicShopLoadMw = publicShopCount * 0.035;
  const totalLoadMw = businessLoadMw + playerLoadMw + publicShopLoadMw;
  return {
    localBusinessCount,
    digitalBusinessCount,
    activePlayerCount,
    publicShopCount,
    businessLoadMw: Math.round(businessLoadMw * 1000) / 1000,
    playerLoadMw: Math.round(playerLoadMw * 1000) / 1000,
    publicShopLoadMw: Math.round(publicShopLoadMw * 1000) / 1000,
    totalLoadMw: Math.round(totalLoadMw * 1000) / 1000
  };
}


export type CommunityNetworkLoadInput = {
  localBusinessCount: number;
  digitalBusinessCount: number;
  activePlayerCount: number;
  publicShopCount: number;
};

export type CommunityNetworkLoad = CommunityNetworkLoadInput & {
  businessLoadGbps: number;
  playerLoadGbps: number;
  publicShopLoadGbps: number;
  baseLoadGbps: number;
  totalLoadGbps: number;
};

/** Estimates provincial data traffic from player presence and active economic entities. */
export function calculateCommunityNetworkLoad(input: CommunityNetworkLoadInput): CommunityNetworkLoad {
  const localBusinessCount = Math.max(0, Math.floor(clamp(input.localBusinessCount, 0, 100_000)));
  const digitalBusinessCount = Math.max(0, Math.floor(clamp(input.digitalBusinessCount, 0, 100_000)));
  const activePlayerCount = Math.max(0, Math.floor(clamp(input.activePlayerCount, 0, 1_000_000)));
  const publicShopCount = Math.max(0, Math.floor(clamp(input.publicShopCount, 0, 100_000)));
  const businessLoadGbps = localBusinessCount * 0.025 + digitalBusinessCount * 0.07;
  const playerLoadGbps = activePlayerCount * 0.006;
  const publicShopLoadGbps = publicShopCount * 0.012;
  const baseLoadGbps = 0.18;
  return {
    localBusinessCount,
    digitalBusinessCount,
    activePlayerCount,
    publicShopCount,
    businessLoadGbps: Math.round(businessLoadGbps * 1000) / 1000,
    playerLoadGbps: Math.round(playerLoadGbps * 1000) / 1000,
    publicShopLoadGbps: Math.round(publicShopLoadGbps * 1000) / 1000,
    baseLoadGbps,
    totalLoadGbps: Math.round((baseLoadGbps + businessLoadGbps + playerLoadGbps + publicShopLoadGbps) * 1000) / 1000
  };
}
