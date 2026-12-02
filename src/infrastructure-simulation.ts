import { randomUUID } from "node:crypto";
import { db } from "./database.js";
import { PROVINCES } from "./world-data.js";
import {
  calculateUtilityTick,
  generateLocalWeather,
  type WeatherCondition,
  type WeatherSnapshot
} from "./infrastructure-rules.js";

const SIMULATED_HOUR_MS = 60_000;
const MAX_CATCH_UP_HOURS = 24;
const iso = (value: number | Date = Date.now()) => new Date(value).toISOString();

type InfrastructureRow = {
  province_id: string;
  locality_id: string;
  electricity_available: number;
  mobile_network_available: number;
  outage_reason: string;
  updated_at: string;
};

type EnvironmentRow = {
  province_id: string;
  locality_id: string;
  condition: WeatherCondition;
  temperature_c: number;
  humidity_percent: number;
  wind_kmh: number;
  rainfall_mm_per_hour: number;
  updated_at: string;
};

function toWeatherSnapshot(row: EnvironmentRow): WeatherSnapshot {
  return {
    condition: row.condition,
    temperatureC: row.temperature_c,
    humidityPercent: row.humidity_percent,
    windKmh: row.wind_kmh,
    rainfallMmPerHour: row.rainfall_mm_per_hour
  };
}

type MetricsRow = {
  province_id: string;
  locality_id: string;
  grid_health_percent: number;
  tower_health_percent: number;
  backhaul_health_percent: number;
  tower_backup_percent: number;
  demand_percent: number;
  last_simulated_at: string;
  updated_at: string;
};

function ensureLocalityRows(provinceId: string, localityId: string, timestamp: string) {
  db.prepare(`INSERT OR IGNORE INTO locality_infrastructure
    (province_id, locality_id, electricity_available, mobile_network_available, outage_reason, updated_at)
    VALUES (?, ?, 1, 1, '', ?)`)
    .run(provinceId, localityId, timestamp);

  const initialWeather = generateLocalWeather(provinceId, localityId, new Date(timestamp).getTime());
  db.prepare(`INSERT OR IGNORE INTO locality_environment
    (province_id, locality_id, condition, temperature_c, humidity_percent, wind_kmh,
      rainfall_mm_per_hour, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      provinceId, localityId, initialWeather.condition, initialWeather.temperatureC,
      initialWeather.humidityPercent, initialWeather.windKmh,
      initialWeather.rainfallMmPerHour, timestamp
    );

  db.prepare(`INSERT OR IGNORE INTO locality_utility_metrics
    (province_id, locality_id, grid_health_percent, tower_health_percent,
      backhaul_health_percent, tower_backup_percent, demand_percent,
      last_simulated_at, updated_at)
    VALUES (?, ?, 96, 96, 96, 100, 45, ?, ?)`)
    .run(provinceId, localityId, timestamp, timestamp);
}

export function initializeAllLocalityInfrastructure(timestamp = iso()) {
  let initialized = 0;
  for (const province of PROVINCES) {
    for (const locality of province.localities) {
      ensureLocalityRows(province.id, locality.id, timestamp);
      initialized += 1;
    }
  }
  return initialized;
}

function createAutomaticIncident(
  provinceId: string,
  localityId: string,
  serviceType: "electricity" | "mobile_network",
  title: string,
  description: string,
  timestamp: string
) {
  db.prepare(`INSERT OR IGNORE INTO locality_service_incidents
    (id, province_id, locality_id, service_type, title, description,
      required_work, completed_work, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 3, 0, 'open', ?)`)
    .run(randomUUID(), provinceId, localityId, serviceType, title, description, timestamp);
}

function fixedWeather(condition: WeatherCondition): WeatherSnapshot {
  const values: Record<WeatherCondition, Omit<WeatherSnapshot, "condition">> = {
    clear: { temperatureC: 28, humidityPercent: 55, windKmh: 8, rainfallMmPerHour: 0 },
    cloudy: { temperatureC: 27, humidityPercent: 74, windKmh: 18, rainfallMmPerHour: 1 },
    rain: { temperatureC: 27, humidityPercent: 88, windKmh: 29, rainfallMmPerHour: 17 },
    storm: { temperatureC: 25, humidityPercent: 96, windKmh: 82, rainfallMmPerHour: 38 },
    heatwave: { temperatureC: 38, humidityPercent: 45, windKmh: 10, rainfallMmPerHour: 0 }
  };
  return { condition, ...values[condition] };
}

function weatherImpactDescription(weather: WeatherSnapshot): string {
  if (weather.condition === "storm")
    return "Tormenta eléctrica: el viento y los rayos castigan las líneas y las antenas.";
  if (weather.condition === "rain")
    return "Lluvia intensa: la humedad y las precipitaciones reducen la calidad de los enlaces.";
  if (weather.condition === "heatwave")
    return "Calor intenso: aumenta la demanda eléctrica y puede sobrecargar la red.";
  if (weather.condition === "cloudy")
    return "Cielo nublado: las condiciones son estables, con posibles variaciones de señal.";
  return "Tiempo despejado: las condiciones ambientales favorecen la estabilidad de los servicios.";
}

function processOneHour(
  provinceId: string,
  localityId: string,
  timestampMs: number
) {
  const timestamp = iso(timestampMs);
  const override = db.prepare(`SELECT forced_condition, forced_until FROM locality_environment
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as { forced_condition: WeatherCondition | null; forced_until: string | null } | undefined;
  const overrideUntil = new Date(override?.forced_until ?? "").getTime();
  const overrideActive = Boolean(override?.forced_condition)
    && Number.isFinite(overrideUntil)
    && overrideUntil >= timestampMs;
  const weather = overrideActive
    ? fixedWeather(override!.forced_condition!)
    : generateLocalWeather(provinceId, localityId, timestampMs);
  if (override?.forced_condition && !overrideActive) {
    db.prepare(`UPDATE locality_environment SET forced_condition = NULL, forced_until = NULL
      WHERE province_id = ? AND locality_id = ?`)
      .run(provinceId, localityId);
  }
  const infrastructure = db.prepare(`SELECT electricity_available, mobile_network_available, outage_reason
    FROM locality_infrastructure WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as Pick<InfrastructureRow,
      "electricity_available" | "mobile_network_available" | "outage_reason">;
  const previous = db.prepare(`SELECT grid_health_percent, tower_health_percent,
      backhaul_health_percent, tower_backup_percent
    FROM locality_utility_metrics WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as Pick<MetricsRow,
      "grid_health_percent" | "tower_health_percent" | "backhaul_health_percent" | "tower_backup_percent">;

  const result = calculateUtilityTick({
    gridHealthPercent: previous.grid_health_percent,
    towerHealthPercent: previous.tower_health_percent,
    backhaulHealthPercent: previous.backhaul_health_percent,
    towerBackupPercent: previous.tower_backup_percent,
    electricityAvailable: Boolean(infrastructure.electricity_available),
    mobileNetworkAvailable: Boolean(infrastructure.mobile_network_available)
  }, weather, 1);

  db.prepare(`UPDATE locality_environment SET
    condition = ?, temperature_c = ?, humidity_percent = ?, wind_kmh = ?,
    rainfall_mm_per_hour = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ?`)
    .run(
      weather.condition, weather.temperatureC, weather.humidityPercent,
      weather.windKmh, weather.rainfallMmPerHour, timestamp,
      provinceId, localityId
    );

  db.prepare(`UPDATE locality_utility_metrics SET
    grid_health_percent = ?, tower_health_percent = ?, backhaul_health_percent = ?,
    tower_backup_percent = ?, demand_percent = ?, last_simulated_at = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ?`)
    .run(
      result.gridHealthPercent, result.towerHealthPercent, result.backhaulHealthPercent,
      result.towerBackupPercent, result.demandPercent, timestamp, timestamp,
      provinceId, localityId
    );

  const reasonParts = String(infrastructure.outage_reason || "")
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean);

  if (result.electricityOutage) {
    const reason = weather.condition === "heatwave"
      ? "Demanda eléctrica elevada por calor intenso y sobrecarga de la red."
      : weather.condition === "storm"
        ? "Daños en líneas eléctricas por tormenta y viento fuerte."
        : "La salud de la red eléctrica cayó por debajo del nivel seguro.";
    reasonParts.push("Electricidad: " + reason);
    db.prepare(`UPDATE locality_infrastructure SET
      electricity_available = 0, outage_reason = ?, updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run([...new Set(reasonParts)].join(" · "), timestamp, provinceId, localityId);
    createAutomaticIncident(
      provinceId, localityId, "electricity", "Avería automática en la red eléctrica",
      reason + " La reparación de la red restablecerá el suministro para toda la localidad.",
      timestamp
    );
  }

  if (result.mobileNetworkOutage) {
    const reason = result.towerBackupPercent <= 0 && !result.electricityAvailable
      ? "La batería de respaldo de la antena se agotó durante el apagón."
      : weather.condition === "storm"
        ? "La tormenta dañó físicamente la antena de telecomunicaciones."
        : "La antena local sufrió daños y dejó de emitir señal.";
    reasonParts.push("Internet: " + reason);
    db.prepare(`UPDATE locality_infrastructure SET
      mobile_network_available = 0, outage_reason = ?, updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run([...new Set(reasonParts)].join(" · "), timestamp, provinceId, localityId);
    createAutomaticIncident(
      provinceId, localityId, "mobile_network", "Avería de antena de telecomunicaciones",
      reason + " La reparación recuperará la señal y el acceso a datos de la localidad.",
      timestamp
    );
  } else if (result.internetOutage) {
    const reason = weather.condition === "storm" || weather.condition === "rain"
      ? "El temporal dañó el enlace de fibra o el equipo de retorno de datos; la antena todavía conserva señal."
      : "El enlace de retorno de telecomunicaciones cayó por debajo del nivel operativo; puede haber señal, pero no internet.";
    reasonParts.push("Internet: " + reason);
    db.prepare(`UPDATE locality_infrastructure SET
      outage_reason = ?, updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run([...new Set(reasonParts)].join(" · "), timestamp, provinceId, localityId);
    createAutomaticIncident(
      provinceId, localityId, "mobile_network", "Avería automática del enlace de internet",
      reason + " La reparación del enlace recuperará la conexión de datos sin necesidad de que la antena pierda señal.",
      timestamp
    );
  }
}

export function processLocalityInfrastructure(
  provinceId: string,
  localityId: string,
  currentTimeMs = Date.now()
) {
  const timestamp = iso(currentTimeMs);
  ensureLocalityRows(provinceId, localityId, timestamp);

  const metrics = db.prepare(`SELECT last_simulated_at FROM locality_utility_metrics
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as Pick<MetricsRow, "last_simulated_at">;
  const lastTime = new Date(metrics.last_simulated_at).getTime();

  if (Number.isFinite(lastTime) && currentTimeMs > lastTime) {
    const due = Math.min(
      MAX_CATCH_UP_HOURS,
      Math.floor((currentTimeMs - lastTime) / SIMULATED_HOUR_MS)
    );
    for (let hour = 1; hour <= due; hour += 1) {
      processOneHour(provinceId, localityId, lastTime + hour * SIMULATED_HOUR_MS);
    }
  }

  const infrastructure = db.prepare(`SELECT * FROM locality_infrastructure
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as InfrastructureRow;
  const environment = db.prepare(`SELECT * FROM locality_environment
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as EnvironmentRow;
  const utility = db.prepare(`SELECT * FROM locality_utility_metrics
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as MetricsRow;

  const calculated = calculateUtilityTick({
    gridHealthPercent: utility.grid_health_percent,
    towerHealthPercent: utility.tower_health_percent,
    backhaulHealthPercent: utility.backhaul_health_percent,
    towerBackupPercent: utility.tower_backup_percent,
    electricityAvailable: Boolean(infrastructure.electricity_available),
    mobileNetworkAvailable: Boolean(infrastructure.mobile_network_available)
  }, toWeatherSnapshot(environment), 0);

  const outageReason = infrastructure.outage_reason
    || (!calculated.internetAvailable && calculated.mobileNetworkOutage
      ? "La conexión de datos está fuera de servicio."
      : "");

  return {
    ...infrastructure,
    ...environment,
    temperatureC: environment.temperature_c,
    humidityPercent: environment.humidity_percent,
    windKmh: environment.wind_kmh,
    rainfallMmPerHour: environment.rainfall_mm_per_hour,
    grid_health_percent: utility.grid_health_percent,
    tower_health_percent: utility.tower_health_percent,
    backhaul_health_percent: utility.backhaul_health_percent,
    tower_backup_percent: utility.tower_backup_percent,
    demand_percent: calculated.demandPercent,
    electricity_stability_percent: infrastructure.electricity_available
      ? Math.round(Math.max(0, utility.grid_health_percent - Math.max(0, calculated.demandPercent - 78) * 0.25))
      : 0,
    internet_available: calculated.internetAvailable ? 1 : 0,
    internet_quality_percent: calculated.internetQualityPercent,
    network_mode: calculated.networkMode,
    latency_ms: calculated.latencyMs,
    download_mbps: calculated.downloadMbps,
    environmental_impact: weatherImpactDescription(toWeatherSnapshot(environment)),
    outage_reason: outageReason
  };
}

export function setLocalityWeatherCondition(
  provinceId: string,
  localityId: string,
  condition: WeatherCondition,
  timestamp = iso(),
  durationSimulatedHours = 4
) {
  ensureLocalityRows(provinceId, localityId, timestamp);
  const weather = fixedWeather(condition);
  const safeDurationHours = Number.isSafeInteger(durationSimulatedHours)
    ? Math.max(1, Math.min(24, durationSimulatedHours))
    : 4;
  const forcedUntil = new Date(new Date(timestamp).getTime() + safeDurationHours * SIMULATED_HOUR_MS).toISOString();
  db.prepare(`UPDATE locality_environment SET
    condition = ?, temperature_c = ?, humidity_percent = ?, wind_kmh = ?,
    rainfall_mm_per_hour = ?, forced_condition = ?, forced_until = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ?`)
    .run(
      weather.condition, weather.temperatureC, weather.humidityPercent, weather.windKmh,
      weather.rainfallMmPerHour, condition, forcedUntil, timestamp, provinceId, localityId
    );
  db.prepare(`UPDATE locality_utility_metrics SET last_simulated_at = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ?`)
    .run(timestamp, timestamp, provinceId, localityId);
  return { ...weather, forcedUntil, durationSimulatedHours: safeDurationHours };
}

export function applyInfrastructureRepair(
  provinceId: string,
  localityId: string,
  serviceType: "electricity" | "mobile_network",
  timestamp = iso()
) {
  if (serviceType === "electricity") {
    db.prepare(`UPDATE locality_utility_metrics SET
      grid_health_percent = MAX(grid_health_percent, 78),
      tower_backup_percent = MAX(tower_backup_percent, 25),
      updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(timestamp, provinceId, localityId);
  } else {
    db.prepare(`UPDATE locality_utility_metrics SET
      tower_health_percent = MAX(tower_health_percent, 78),
      backhaul_health_percent = MAX(backhaul_health_percent, 78),
      tower_backup_percent = MAX(tower_backup_percent, 35),
      updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(timestamp, provinceId, localityId);
  }
}

export function processAllLocalityInfrastructure(): number {
  const localities = db.prepare(`SELECT province_id, locality_id
    FROM locality_infrastructure ORDER BY province_id, locality_id`)
    .all() as { province_id: string; locality_id: string }[];
  let ticks = 0;
  for (const locality of localities) {
    try {
      const before = db.prepare(`SELECT last_simulated_at FROM locality_utility_metrics
        WHERE province_id = ? AND locality_id = ?`)
        .get(locality.province_id, locality.locality_id) as { last_simulated_at?: string } | undefined;
      const previousTime = before?.last_simulated_at ? new Date(before.last_simulated_at).getTime() : Date.now();
      processLocalityInfrastructure(locality.province_id, locality.locality_id);
      const after = db.prepare(`SELECT last_simulated_at FROM locality_utility_metrics
        WHERE province_id = ? AND locality_id = ?`)
        .get(locality.province_id, locality.locality_id) as { last_simulated_at: string };
      ticks += Math.max(0, Math.floor(
        (new Date(after.last_simulated_at).getTime() - previousTime) / SIMULATED_HOUR_MS
      ));
    } catch (error) {
      console.error("[infrastructure-simulation]", locality.province_id, locality.locality_id, error);
    }
  }
  return ticks;
}
