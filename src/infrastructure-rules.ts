export type WeatherCondition = "clear" | "cloudy" | "rain" | "storm" | "heatwave";

export type WeatherSnapshot = {
  condition: WeatherCondition;
  temperatureC: number;
  humidityPercent: number;
  windKmh: number;
  rainfallMmPerHour: number;
};

export type UtilityState = {
  gridHealthPercent: number;
  towerHealthPercent: number;
  backhaulHealthPercent: number;
  towerBackupPercent: number;
  electricityAvailable: boolean;
  mobileNetworkAvailable: boolean;
};

export type UtilityTickResult = UtilityState & {
  demandPercent: number;
  gridDamage: number;
  towerDamage: number;
  backhaulDamage: number;
  electricityOutage: boolean;
  mobileNetworkOutage: boolean;
  internetOutage: boolean;
  internetQualityPercent: number;
  internetAvailable: boolean;
  networkMode: "5G" | "4G" | "3G" | "EDGE" | "OFF";
  latencyMs: number;
  downloadMbps: number;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));

function stableRoll(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4_294_967_296;
}

/**
 * Fictional local weather for the game world. One real minute is one
 * simulated hour; each weather pattern normally lasts four simulated hours.
 * This is a gameplay simulation, not a real-world weather forecast.
 */
export function generateLocalWeather(
  provinceId: string,
  localityId: string,
  timestampMs: number
): WeatherSnapshot {
  const safeTime = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const simulatedHour = Math.floor(safeTime / 60_000);
  const hourOfDay = ((simulatedHour % 24) + 24) % 24;
  const weatherCycle = Math.floor(simulatedHour / 4);
  const roll = stableRoll(provinceId + ":" + localityId + ":" + weatherCycle);
  const detail = stableRoll(localityId + ":" + provinceId + ":" + weatherCycle + ":detail");
  const daytimeCurve = Math.sin(((hourOfDay - 8) / 24) * Math.PI * 2);
  const baseline = 26 + daytimeCurve * 4.5;

  let condition: WeatherCondition;
  if (roll < 0.11) condition = "storm";
  else if (roll < 0.33) condition = "rain";
  else if (roll < 0.53) condition = "cloudy";
  else if (roll < 0.65) condition = "heatwave";
  else condition = "clear";

  const temperatureC = condition === "heatwave"
    ? baseline + 6 + detail * 2
    : condition === "storm" || condition === "rain"
      ? baseline - 1.5 + detail * 2
      : baseline + detail * 1.5;
  const humidityPercent = condition === "storm" ? 92 + detail * 7
    : condition === "rain" ? 82 + detail * 13
      : condition === "cloudy" ? 68 + detail * 17
        : condition === "heatwave" ? 38 + detail * 24
          : 48 + detail * 25;
  const windKmh = condition === "storm" ? 58 + detail * 38
    : condition === "rain" ? 18 + detail * 26
      : condition === "cloudy" ? 9 + detail * 22
        : condition === "heatwave" ? 5 + detail * 13
          : 4 + detail * 15;
  const rainfallMmPerHour = condition === "storm" ? 20 + detail * 35
    : condition === "rain" ? 5 + detail * 16
      : condition === "cloudy" ? detail * 2
        : 0;

  return {
    condition,
    temperatureC: Math.round(clamp(temperatureC, 16, 41) * 10) / 10,
    humidityPercent: Math.round(clamp(humidityPercent, 20, 100)),
    windKmh: Math.round(clamp(windKmh, 0, 120) * 10) / 10,
    rainfallMmPerHour: Math.round(clamp(rainfallMmPerHour, 0, 60) * 10) / 10
  };
}

export function weatherConditionLabel(condition: WeatherCondition): string {
  return condition === "storm" ? "Tormenta eléctrica"
    : condition === "rain" ? "Lluvia"
      : condition === "cloudy" ? "Nublado"
        : condition === "heatwave" ? "Calor intenso"
          : "Despejado";
}

export function calculateUtilityTick(
  state: UtilityState,
  weather: WeatherSnapshot,
  elapsedHours = 1,
  powerSupplyPercent = 100
): UtilityTickResult {
  const hours = clamp(elapsedHours, 0, 24);
  const gridHealth = clamp(state.gridHealthPercent, 0, 100);
  const towerHealth = clamp(state.towerHealthPercent, 0, 100);
  const backhaulHealth = clamp(state.backhaulHealthPercent, 0, 100);
  const backup = clamp(state.towerBackupPercent, 0, 100);

  const heatDemand = Math.max(0, weather.temperatureC - 28) * 4;
  const heatwaveDemand = weather.condition === "heatwave" ? 12 : 0;
  const demandPercent = clamp(42 + heatDemand + heatwaveDemand, 25, 100);

  const gridDamagePerHour = Math.max(0, weather.rainfallMmPerHour - 4) * 0.055
    + Math.max(0, weather.windKmh - 42) * 0.075
    + Math.max(0, demandPercent - 78) * 0.075
    + Math.max(0, 72 - clamp(powerSupplyPercent, 0, 100)) * 0.035
    + (weather.condition === "storm" ? 1.25 : 0)
    - (weather.condition === "clear" ? 0.12 : 0);
  const towerDamagePerHour = Math.max(0, weather.windKmh - 48) * 0.045
    + Math.max(0, weather.rainfallMmPerHour - 8) * 0.025
    + (weather.condition === "storm" ? 0.75 : 0)
    - (weather.condition === "clear" ? 0.06 : 0);
  const backhaulDamagePerHour = Math.max(0, weather.windKmh - 45) * 0.055
    + Math.max(0, weather.rainfallMmPerHour - 10) * 0.035
    + (weather.condition === "storm" ? 0.9 : 0)
    - (weather.condition === "clear" ? 0.04 : 0);

  const gridDamage = Math.max(0, gridDamagePerHour * hours);
  const towerDamage = Math.max(0, towerDamagePerHour * hours);
  const backhaulDamage = Math.max(0, backhaulDamagePerHour * hours);
  const nextGridHealth = clamp(gridHealth - gridDamage, 0, 100);
  const nextTowerHealth = clamp(towerHealth - towerDamage, 0, 100);
  const nextBackhaulHealth = clamp(backhaulHealth - backhaulDamage, 0, 100);
  const electricityOutage = state.electricityAvailable
    && (nextGridHealth <= 12 || powerSupplyPercent <= 8);
  const electricityAvailable = state.electricityAvailable && !electricityOutage;
  // The backup battery starts draining in the same simulated hour that the grid trips.
  const nextBackup = clamp(
    backup + (electricityAvailable ? 7 : -10) * hours,
    0,
    100
  );
  // Radio coverage fails when the antenna itself is damaged or its backup battery is exhausted.
  // A damaged fiber/backhaul link can stop internet while the phone still shows radio signal.
  const mobileNetworkOutage = state.mobileNetworkAvailable && (
    nextTowerHealth <= 10
    || (!electricityAvailable && nextBackup <= 0)
  );
  const mobileNetworkAvailable = state.mobileNetworkAvailable && !mobileNetworkOutage;

  const weatherAttenuation = weather.condition === "storm" ? 0.68
    : weather.condition === "rain" ? 0.86
      : weather.condition === "cloudy" ? 0.94 : 1;
  const backupFactor = electricityAvailable
    ? 1
    : nextBackup > 0 ? 0.28 + (nextBackup / 100) * 0.72 : 0;
  const rawQuality = Math.min(nextTowerHealth, nextBackhaulHealth) * weatherAttenuation * backupFactor;
  const internetQualityPercent = mobileNetworkAvailable
    ? Math.round(clamp(rawQuality, 0, 100))
    : 0;
  const internetAvailable = mobileNetworkAvailable && nextBackhaulHealth > 8 && internetQualityPercent >= 12;
  const internetOutage = Boolean(state.mobileNetworkAvailable && !mobileNetworkOutage && !internetAvailable);
  const networkMode: UtilityTickResult["networkMode"] = !internetAvailable ? "OFF"
    : internetQualityPercent >= 82 ? "5G"
      : internetQualityPercent >= 62 ? "4G"
        : internetQualityPercent >= 35 ? "3G" : "EDGE";
  const latencyMs = internetAvailable
    ? Math.round(25 + (100 - internetQualityPercent) * 11)
    : 0;
  const downloadMbps = internetAvailable
    ? Math.round((75 * Math.pow(internetQualityPercent / 100, 2)) * 10) / 10
    : 0;

  return {
    gridHealthPercent: Math.round(nextGridHealth * 10) / 10,
    towerHealthPercent: Math.round(nextTowerHealth * 10) / 10,
    backhaulHealthPercent: Math.round(nextBackhaulHealth * 10) / 10,
    towerBackupPercent: Math.round(nextBackup * 10) / 10,
    electricityAvailable,
    mobileNetworkAvailable,
    demandPercent: Math.round(demandPercent),
    gridDamage: Math.round(gridDamage * 100) / 100,
    towerDamage: Math.round(towerDamage * 100) / 100,
    backhaulDamage: Math.round(backhaulDamage * 100) / 100,
    electricityOutage,
    mobileNetworkOutage,
    internetOutage,
    internetQualityPercent,
    internetAvailable,
    networkMode,
    latencyMs,
    downloadMbps
  };
}

export function calculateNetworkDelayMs(qualityPercent: number): number {
  const quality = clamp(qualityPercent, 0, 100);
  if (quality >= 85) return 0;
  return Math.round(Math.min(1_800, (85 - quality) * 24));
}
