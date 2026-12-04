/**
 * Local mobile network site power and neighborhood quality model.
 * Provincial observations calibrate the radio access simulation; site capacity,
 * coverage and background demand are configurable game parameters.
 */
export type MobileCellSitePowerInput = {
  active: boolean;
  electricityAvailable: boolean;
  capacityMbps: number;
  subscriberCapacity: number;
  powerConsumptionKw: number;
  batteryCapacityKwh: number;
  batteryRemainingKwh: number;
  batteryChargeKw: number;
  elapsedHours: number;
};

export type MobileCellSitePowerState = {
  active: boolean;
  poweredBy: "grid" | "battery" | "none";
  batteryRemainingKwh: number;
  operationalPercent: number;
  status: "online" | "backup" | "battery_low" | "offline" | "disabled";
};

export function settleMobileCellSitePower(input: MobileCellSitePowerInput): MobileCellSitePowerState {
  const capacity = nonNegative(input.batteryCapacityKwh);
  const stored = Math.min(capacity, nonNegative(input.batteryRemainingKwh));
  const elapsed = clamp(nonNegative(input.elapsedHours), 0, 168);
  if (!input.active) {
    return { active: false, poweredBy: "none", batteryRemainingKwh: round(stored),
      operationalPercent: 0, status: "disabled" };
  }
  if (input.electricityAvailable) {
    const charged = Math.min(capacity, stored + nonNegative(input.batteryChargeKw) * elapsed);
    return { active: true, poweredBy: "grid", batteryRemainingKwh: round(charged),
      operationalPercent: 100, status: "online" };
  }
  const consumption = nonNegative(input.powerConsumptionKw);
  if (consumption === 0) {
    return { active: true, poweredBy: stored > 0 ? "battery" : "none",
      batteryRemainingKwh: round(stored), operationalPercent: 100,
      status: stored > 0 ? "backup" : "online" };
  }
  const required = consumption * elapsed;
  const availablePercent = required > 0 ? Math.min(100, stored / required * 100) : 100;
  const remaining = Math.max(0, stored - required);
  const onlineNow = elapsed === 0 ? stored > 0 : remaining > 0;
  return {
    active: onlineNow,
    poweredBy: onlineNow ? "battery" : "none",
    batteryRemainingKwh: round(remaining),
    operationalPercent: Math.round(availablePercent),
    status: onlineNow
      ? (remaining / Math.max(capacity, 0.000001) <= 0.15 ? "battery_low" : "backup")
      : "offline"
  };
}

export type MobileCellCoverage = {
  signalPercent: number;
  backgroundUsers: number;
  backgroundTrafficMbps: number;
};

export type MobileCellServiceSite = {
  active: boolean;
  capacityMbps: number;
  subscriberCapacity: number;
  signalPercent: number;
};

export type MobileNeighborhoodQuality = {
  coveragePercent: number;
  congestionPercent: number;
  activeSites: number;
  configuredSites: number;
  capacityMbps: number;
  demandMbps: number;
  connectedUsers: number;
  effectiveDownloadMbps: number;
  effectiveUploadMbps: number;
  effectiveLatencyMs: number;
  qualityFactor: number;
  qualityScore: number;
  status: "Sin cobertura" | "Saturada" | "Limitada" | "Disponible";
};

export function calculateMobileNeighborhoodQuality(input: {
  provincialDownloadMbps: number;
  provincialUploadMbps: number;
  provincialLatencyMs: number;
  provincialQualityScore: number;
  mobileNetworkAvailable: boolean;
  activeUsers: number;
  perUserDemandMbps?: number;
  coverages: MobileCellCoverage[];
  sites: MobileCellServiceSite[];
}): MobileNeighborhoodQuality {
  const pairs = input.coverages.slice(0, Math.min(input.coverages.length, input.sites.length))
    .map((coverage, index) => ({ coverage, site: input.sites[index] }));
  const configuredSites = pairs.length;
  const usable = pairs.filter(item => item.site.active
    && item.coverage.signalPercent > 0 && input.mobileNetworkAvailable);
  let uncoveredFactor = 1;
  for (const item of usable) uncoveredFactor *= 1 - percent(item.coverage.signalPercent) / 100;
  const coveragePercent = Math.round((1 - uncoveredFactor) * 100);
  const capacityMbps = usable.reduce((sum, item) =>
    sum + nonNegative(item.site.capacityMbps) * percent(item.coverage.signalPercent) / 100, 0);
  const subscriberCapacity = usable.reduce((sum, item) =>
    sum + nonNegative(item.site.subscriberCapacity) * percent(item.coverage.signalPercent) / 100, 0);
  const backgroundUsers = input.coverages.length
    ? Math.max(...input.coverages.map(item => nonNegative(item.backgroundUsers))) : 0;
  const backgroundTrafficMbps = input.coverages.length
    ? Math.max(...input.coverages.map(item => nonNegative(item.backgroundTrafficMbps))) : 0;
  const connectedUsers = backgroundUsers + nonNegative(input.activeUsers);
  const demandMbps = backgroundTrafficMbps
    + nonNegative(input.activeUsers) * nonNegative(input.perUserDemandMbps ?? 0.25);
  const trafficFactor = demandMbps > 0 ? Math.min(1, capacityMbps / demandMbps) : 1;
  const subscriberFactor = connectedUsers > 0 ? Math.min(1, subscriberCapacity / connectedUsers) : 1;
  const congestionFactor = Math.min(trafficFactor, subscriberFactor);
  const qualityFactor = input.mobileNetworkAvailable
    ? coveragePercent / 100 * congestionFactor : 0;
  const effectiveDownloadMbps = round(nonNegative(input.provincialDownloadMbps) * qualityFactor);
  const effectiveUploadMbps = round(nonNegative(input.provincialUploadMbps) * qualityFactor);
  const effectiveLatencyMs = Math.round(nonNegative(input.provincialLatencyMs)
    + (1 - congestionFactor) * 900 + (100 - coveragePercent) * 4);
  const status = !input.mobileNetworkAvailable || coveragePercent === 0 ? "Sin cobertura"
    : congestionFactor < 0.25 ? "Saturada"
      : qualityFactor < 0.55 ? "Limitada" : "Disponible";
  return {
    coveragePercent,
    congestionPercent: Math.round((1 - congestionFactor) * 100),
    activeSites: usable.length,
    configuredSites,
    capacityMbps: round(capacityMbps),
    demandMbps: round(demandMbps),
    connectedUsers: Math.round(connectedUsers),
    effectiveDownloadMbps,
    effectiveUploadMbps,
    effectiveLatencyMs,
    qualityFactor: round(qualityFactor),
    qualityScore: Math.round(Math.max(0, Math.min(100, input.provincialQualityScore)) * qualityFactor),
    status
  };
}

function nonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}
function percent(value: number): number {
  return Math.min(100, nonNegative(value));
}
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
