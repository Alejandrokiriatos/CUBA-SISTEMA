import { randomUUID } from "node:crypto";
import { db } from "./database.js";
import { PROVINCES } from "./world-data.js";
import {
  calculateUtilityTick,
  generateLocalWeather,
  type WeatherCondition,
  type WeatherSnapshot
} from "./infrastructure-rules.js";
import {
  calculateBackboneWear,
  calculateCommunityEnergyLoad,
  calculateCommunityNetworkLoad,
  calculateDistributionHealth,
  calculateDistributionWear,
  calculatePowerDispatch,
  calculateProviderCongestion,
  calculatePreventiveMaintenanceImpact,
  clampInfrastructureHealth,
  createLocalGridProfile,
  createLocalTelecomProfile,
  createProvincePowerProfile,
  createProvinceTelecomProfile
} from "./infrastructure-topology.js";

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

function ensureProvinceTopologyRows(provinceId: string, timestamp: string) {
  const province = PROVINCES.find((item) => item.id === provinceId);
  if (!province) return;

  const power = createProvincePowerProfile(province.id, province.name, province.localities);
  db.prepare(`INSERT OR IGNORE INTO province_power_systems
    (province_id, plant_name, plant_type, capacity_mw, condition_percent,
      fuel_reserve_hours, fuel_capacity_hours, last_simulated_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(province.id, power.plantName, power.plantType, power.capacityMw,
      power.conditionPercent, power.fuelReserveHours, power.fuelCapacityHours, timestamp, timestamp);

  db.prepare(`INSERT OR IGNORE INTO province_fuel_depots
    (province_id, depot_name, stock_hours, capacity_hours, updated_at)
    VALUES (?, ?, 480, 720, ?)`)
    .run(province.id, "Depósito energético provincial · " + province.name, timestamp);

  if (province.id === "matanzas") {
    const terminalLocality = province.localities.find((item) => item.id === "matanzas-ciudad")
      ?? province.localities[0];
    if (terminalLocality) {
      db.prepare(`INSERT OR IGNORE INTO national_fuel_terminals
        (id, province_id, locality_id, terminal_name, stock_hours, capacity_hours, updated_at)
        VALUES ('terminal-importacion-matanzas', ?, ?, ?, 6000, 12000, ?)`)
        .run(province.id, terminalLocality.id,
          "Terminal nacional de importación de combustible · Matanzas", timestamp);
    }
  }

  const telecom = createProvinceTelecomProfile(province.id, province.name, province.localities.length);
  db.prepare(`INSERT OR IGNORE INTO province_telecom_networks
    (province_id, provider_name, backbone_name, capacity_gbps, latency_floor_ms,
      backbone_health_percent, last_simulated_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(province.id, telecom.providerName, telecom.backboneName, telecom.capacityGbps,
      telecom.latencyFloorMs, telecom.backboneHealthPercent, timestamp, timestamp);
}

function ensureLocalityTopologyRows(provinceId: string, localityId: string, timestamp: string) {
  const province = PROVINCES.find((item) => item.id === provinceId);
  const locality = province?.localities.find((item) => item.id === localityId);
  if (!province || !locality) return;

  const grid = createLocalGridProfile(province.name, locality.name, locality.kind);
  db.prepare(`INSERT OR IGNORE INTO locality_grid_topology
    (province_id, locality_id, substation_name, feeder_name, transformer_name,
      base_load_mw, substation_health_percent, feeder_health_percent,
      transformer_health_percent, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(provinceId, localityId, grid.substationName, grid.feederName,
      grid.transformerName, grid.baseLoadMw, grid.substationHealthPercent,
      grid.feederHealthPercent, grid.transformerHealthPercent, timestamp);

  const telecom = createLocalTelecomProfile(province.name, locality.name, locality.id);
  db.prepare(`INSERT OR IGNORE INTO locality_telecom_topology
    (province_id, locality_id, access_node_name, tower_name, fiber_route_km,
      tower_count, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(provinceId, localityId, telecom.accessNodeName, telecom.towerName,
      telecom.fiberRouteKm, telecom.towerCount, timestamp);
}

type LocalityEnergyActivityRow = {
  base_load_mw: number;
  demand_percent: number;
  local_business_count: number;
  digital_business_count: number;
  active_player_count: number;
  public_shop_count: number;
};

function getLocalityEnergyActivity(
  provinceId: string,
  localityId: string,
  nowMs = Date.now()
) {
  const row = db.prepare(`SELECT
      g.base_load_mw,
      COALESCE(m.demand_percent, 45) AS demand_percent,
      (SELECT COUNT(*) FROM player_businesses b
        WHERE b.province_id = g.province_id AND b.locality_id = g.locality_id
          AND b.status = 'active' AND b.business_type = 'local') AS local_business_count,
      (SELECT COUNT(*) FROM player_businesses b
        WHERE b.province_id = g.province_id AND b.locality_id = g.locality_id
          AND b.status = 'active' AND b.business_type = 'digital') AS digital_business_count,
      (SELECT COUNT(*) FROM player_presence p
        WHERE p.province_id = g.province_id AND p.locality_id = g.locality_id
          AND p.last_seen > ?) AS active_player_count,
      (SELECT COUNT(DISTINCT s.shop_id) FROM locality_market_stock s
        WHERE s.province_id = g.province_id AND s.locality_id = g.locality_id) AS public_shop_count
    FROM locality_grid_topology g
    LEFT JOIN locality_utility_metrics m
      ON m.province_id = g.province_id AND m.locality_id = g.locality_id
    WHERE g.province_id = ? AND g.locality_id = ?`)
    .get(iso(nowMs - 90_000), provinceId, localityId) as LocalityEnergyActivityRow | undefined;
  const community = calculateCommunityEnergyLoad({
    localBusinessCount: row?.local_business_count ?? 0,
    digitalBusinessCount: row?.digital_business_count ?? 0,
    activePlayerCount: row?.active_player_count ?? 0,
    publicShopCount: row?.public_shop_count ?? 0
  });
  const baseLoadMw = row
    ? row.base_load_mw * (0.55 + row.demand_percent / 100)
    : 0;
  return { ...community, baseLoadMw: Math.round(baseLoadMw * 1000) / 1000 };
}

function getProvinceLoadMw(provinceId: string): number {
  const rows = db.prepare(`SELECT
      g.locality_id, g.base_load_mw, COALESCE(m.demand_percent, 45) AS demand_percent,
      (SELECT COUNT(*) FROM player_businesses b
        WHERE b.province_id = g.province_id AND b.locality_id = g.locality_id
          AND b.status = 'active' AND b.business_type = 'local') AS local_business_count,
      (SELECT COUNT(*) FROM player_businesses b
        WHERE b.province_id = g.province_id AND b.locality_id = g.locality_id
          AND b.status = 'active' AND b.business_type = 'digital') AS digital_business_count,
      (SELECT COUNT(*) FROM player_presence p
        WHERE p.province_id = g.province_id AND p.locality_id = g.locality_id
          AND p.last_seen > ?) AS active_player_count,
      (SELECT COUNT(DISTINCT s.shop_id) FROM locality_market_stock s
        WHERE s.province_id = g.province_id AND s.locality_id = g.locality_id) AS public_shop_count
    FROM locality_grid_topology g
    LEFT JOIN locality_utility_metrics m
      ON m.province_id = g.province_id AND m.locality_id = g.locality_id
    WHERE g.province_id = ?`)
    .all(iso(Date.now() - 90_000), provinceId) as LocalityEnergyActivityRow[];
  const total = rows.reduce((sum, row) => {
    const community = calculateCommunityEnergyLoad({
      localBusinessCount: row.local_business_count,
      digitalBusinessCount: row.digital_business_count,
      activePlayerCount: row.active_player_count,
      publicShopCount: row.public_shop_count
    });
    return sum + row.base_load_mw * (0.55 + row.demand_percent / 100) + community.totalLoadMw;
  }, 0);
  return Math.max(0, Math.round(total * 1000) / 1000);
}

function getProvinceCommunityNetworkLoad(provinceId: string, nowMs = Date.now()) {
  const cutoff = iso(nowMs - 90_000);
  const row = db.prepare(`SELECT
      (SELECT COUNT(*) FROM player_businesses
        WHERE province_id = ? AND status = 'active' AND business_type = 'local') AS local_business_count,
      (SELECT COUNT(*) FROM player_businesses
        WHERE province_id = ? AND status = 'active' AND business_type = 'digital') AS digital_business_count,
      (SELECT COUNT(*) FROM player_presence
        WHERE province_id = ? AND last_seen > ?) AS active_player_count,
      (SELECT COUNT(*) FROM (
        SELECT DISTINCT locality_id, shop_id FROM locality_market_stock WHERE province_id = ?
      ) AS shops) AS public_shop_count`)
    .get(provinceId, provinceId, provinceId, cutoff, provinceId) as {
      local_business_count: number;
      digital_business_count: number;
      active_player_count: number;
      public_shop_count: number;
    };
  return calculateCommunityNetworkLoad({
    localBusinessCount: row.local_business_count,
    digitalBusinessCount: row.digital_business_count,
    activePlayerCount: row.active_player_count,
    publicShopCount: row.public_shop_count
  });
}

function advanceSharedNetworkSystems(provinceId: string, timestampMs: number) {
  const timestamp = iso(timestampMs);
  const power = db.prepare(`SELECT capacity_mw, condition_percent, fuel_reserve_hours,
      fuel_capacity_hours, last_simulated_at
    FROM province_power_systems WHERE province_id = ?`)
    .get(provinceId) as {
      capacity_mw: number; condition_percent: number; fuel_reserve_hours: number;
      fuel_capacity_hours: number; last_simulated_at: string;
    } | undefined;
  if (power && new Date(power.last_simulated_at).getTime() < timestampMs) {
    const loadMw = getProvinceLoadMw(provinceId);
    const dispatch = calculatePowerDispatch({
      capacityMw: power.capacity_mw,
      conditionPercent: power.condition_percent,
      fuelReserveHours: power.fuel_reserve_hours,
      fuelCapacityHours: power.fuel_capacity_hours,
      totalLoadMw: loadMw
    });
    const regionalWeather = generateLocalWeather(provinceId, "red-electrica-provincial", timestampMs);
    const maintenanceWear = regionalWeather.condition === "storm" ? 0.16
      : regionalWeather.condition === "heatwave" ? 0.05 : 0.025;
    const reserve = Math.max(0, power.fuel_reserve_hours - dispatch.fuelConsumedHours);
    db.prepare(`UPDATE province_power_systems SET
      condition_percent = ?, fuel_reserve_hours = ?, last_simulated_at = ?, updated_at = ?
      WHERE province_id = ? AND last_simulated_at < ?`)
      .run(clampInfrastructureHealth(power.condition_percent - maintenanceWear),
        Math.round(reserve * 1000) / 1000, timestamp, timestamp, provinceId, timestamp);
  }

  const backbone = db.prepare(`SELECT backbone_health_percent, last_simulated_at
    FROM province_telecom_networks WHERE province_id = ?`)
    .get(provinceId) as { backbone_health_percent: number; last_simulated_at: string } | undefined;
  if (backbone && new Date(backbone.last_simulated_at).getTime() < timestampMs) {
    const regionalWeather = generateLocalWeather(provinceId, "fibra-troncal-provincial", timestampMs);
    const wear = calculateBackboneWear(regionalWeather.windKmh,
      regionalWeather.rainfallMmPerHour, regionalWeather.condition === "storm");
    db.prepare(`UPDATE province_telecom_networks SET
      backbone_health_percent = ?, last_simulated_at = ?, updated_at = ?
      WHERE province_id = ? AND last_simulated_at < ?`)
      .run(clampInfrastructureHealth(backbone.backbone_health_percent - wear),
        timestamp, timestamp, provinceId, timestamp);
  }
}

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

  ensureProvinceTopologyRows(provinceId, timestamp);
  ensureLocalityTopologyRows(provinceId, localityId, timestamp);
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

  advanceSharedNetworkSystems(provinceId, timestampMs);
  const topology = db.prepare(`SELECT substation_health_percent, feeder_health_percent,
      transformer_health_percent
    FROM locality_grid_topology WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as {
      substation_health_percent: number; feeder_health_percent: number; transformer_health_percent: number;
    };
  const estimatedDemandPercent = Math.min(100,
    42 + Math.max(0, weather.temperatureC - 28) * 4 + (weather.condition === "heatwave" ? 12 : 0));
  const wear = calculateDistributionWear(weather.windKmh, weather.rainfallMmPerHour,
    estimatedDemandPercent, weather.condition === "storm");
  const substationHealth = clampInfrastructureHealth(topology.substation_health_percent - wear.substation);
  const feederHealth = clampInfrastructureHealth(topology.feeder_health_percent - wear.feeder);
  const transformerHealth = clampInfrastructureHealth(topology.transformer_health_percent - wear.transformer);
  db.prepare(`UPDATE locality_grid_topology SET substation_health_percent = ?,
    feeder_health_percent = ?, transformer_health_percent = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ?`)
    .run(substationHealth, feederHealth, transformerHealth, timestamp, provinceId, localityId);

  const distributionHealth = calculateDistributionHealth(
    substationHealth, feederHealth, transformerHealth
  );
  const powerPlant = db.prepare(`SELECT capacity_mw, condition_percent, fuel_reserve_hours,
      fuel_capacity_hours FROM province_power_systems WHERE province_id = ?`)
    .get(provinceId) as {
      capacity_mw: number; condition_percent: number; fuel_reserve_hours: number; fuel_capacity_hours: number;
    };
  const powerDispatch = calculatePowerDispatch({
    capacityMw: powerPlant.capacity_mw,
    conditionPercent: powerPlant.condition_percent,
    fuelReserveHours: powerPlant.fuel_reserve_hours,
    fuelCapacityHours: powerPlant.fuel_capacity_hours,
    totalLoadMw: getProvinceLoadMw(provinceId)
  }, 0);
  const telecom = db.prepare(`SELECT backbone_health_percent FROM province_telecom_networks WHERE province_id = ?`)
    .get(provinceId) as { backbone_health_percent: number };

  const result = calculateUtilityTick({
    gridHealthPercent: Math.min(previous.grid_health_percent, distributionHealth),
    towerHealthPercent: previous.tower_health_percent,
    backhaulHealthPercent: Math.min(previous.backhaul_health_percent, telecom.backbone_health_percent),
    towerBackupPercent: previous.tower_backup_percent,
    electricityAvailable: Boolean(infrastructure.electricity_available),
    mobileNetworkAvailable: Boolean(infrastructure.mobile_network_available)
  }, weather, 1, powerDispatch.supplyPercent);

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
    const reason = powerDispatch.supplyPercent <= 8
      ? "La central provincial no puede cubrir la demanda: el combustible o la capacidad de generación se agotó."
      : weather.condition === "heatwave"
        ? "Demanda eléctrica elevada por calor intenso y sobrecarga de la red."
        : weather.condition === "storm"
          ? "Daños en líneas y subestaciones por tormenta y viento fuerte."
          : "La salud de la red de distribución cayó por debajo del nivel seguro.";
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
    const reason = telecom.backbone_health_percent <= 8
      ? "El anillo provincial de fibra perdió continuidad; la antena conserva señal, pero no hay transporte de datos."
      : weather.condition === "storm" || weather.condition === "rain"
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

  const gridTopology = db.prepare(`SELECT * FROM locality_grid_topology
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as {
      substation_name: string; feeder_name: string; transformer_name: string; base_load_mw: number;
      substation_health_percent: number; feeder_health_percent: number; transformer_health_percent: number;
    };
  const telecomTopology = db.prepare(`SELECT * FROM locality_telecom_topology
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as {
      access_node_name: string; tower_name: string; fiber_route_km: number; tower_count: number;
    };
  const powerPlant = db.prepare(`SELECT * FROM province_power_systems WHERE province_id = ?`)
    .get(provinceId) as {
      plant_name: string; plant_type: string; capacity_mw: number; condition_percent: number;
      fuel_reserve_hours: number; fuel_capacity_hours: number;
    };
  const telecomProvider = db.prepare(`SELECT * FROM province_telecom_networks WHERE province_id = ?`)
    .get(provinceId) as {
      provider_name: string; backbone_name: string; capacity_gbps: number;
      latency_floor_ms: number; backbone_health_percent: number;
    };
  const provinceLoadMw = getProvinceLoadMw(provinceId);
  const communityEnergyLoad = getLocalityEnergyActivity(provinceId, localityId);
  const powerDispatch = calculatePowerDispatch({
    capacityMw: powerPlant.capacity_mw,
    conditionPercent: powerPlant.condition_percent,
    fuelReserveHours: powerPlant.fuel_reserve_hours,
    fuelCapacityHours: powerPlant.fuel_capacity_hours,
    totalLoadMw: provinceLoadMw
  }, 0);
  const communityNetworkLoad = getProvinceCommunityNetworkLoad(provinceId);
  const estimatedNetworkLoadGbps = communityNetworkLoad.totalLoadGbps;
  const congestion = calculateProviderCongestion(
    estimatedNetworkLoadGbps, telecomProvider.capacity_gbps
  );
  const distributionHealth = calculateDistributionHealth(
    gridTopology.substation_health_percent, gridTopology.feeder_health_percent,
    gridTopology.transformer_health_percent
  );

  const calculated = calculateUtilityTick({
    gridHealthPercent: Math.min(utility.grid_health_percent, distributionHealth),
    towerHealthPercent: utility.tower_health_percent,
    backhaulHealthPercent: Math.min(utility.backhaul_health_percent, telecomProvider.backbone_health_percent),
    towerBackupPercent: utility.tower_backup_percent,
    electricityAvailable: Boolean(infrastructure.electricity_available),
    mobileNetworkAvailable: Boolean(infrastructure.mobile_network_available)
  }, toWeatherSnapshot(environment), 0, powerDispatch.supplyPercent);

  const effectiveInternetQuality = calculated.internetAvailable
    ? Math.round(calculated.internetQualityPercent * congestion.qualityFactor)
    : 0;
  const internetAvailable = calculated.internetAvailable && effectiveInternetQuality >= 12;
  const networkMode = !internetAvailable ? "OFF"
    : effectiveInternetQuality >= 82 ? "5G"
      : effectiveInternetQuality >= 62 ? "4G"
        : effectiveInternetQuality >= 35 ? "3G" : "EDGE";
  const latencyMs = internetAvailable
    ? Math.round(calculated.latencyMs + telecomProvider.latency_floor_ms + congestion.latencyPenaltyMs)
    : 0;
  const downloadMbps = internetAvailable
    ? Math.round(calculated.downloadMbps * congestion.qualityFactor * 10) / 10
    : 0;
  const outageReason = infrastructure.outage_reason
    || (!calculated.electricityAvailable
      ? "Electricidad: la generación provincial no cubre la demanda o la red necesita reparación."
      : !internetAvailable && calculated.mobileNetworkOutage
        ? "Internet: la antena está fuera de servicio."
        : !internetAvailable && calculated.mobileNetworkAvailable
          ? "Internet: el enlace de datos o la capacidad del operador no está disponible."
          : "");

  return {
    ...infrastructure,
    ...environment,
    electricity_available: calculated.electricityAvailable ? 1 : 0,
    mobile_network_available: calculated.mobileNetworkAvailable ? 1 : 0,
    temperatureC: environment.temperature_c,
    humidityPercent: environment.humidity_percent,
    windKmh: environment.wind_kmh,
    rainfallMmPerHour: environment.rainfall_mm_per_hour,
    grid_health_percent: utility.grid_health_percent,
    tower_health_percent: utility.tower_health_percent,
    backhaul_health_percent: utility.backhaul_health_percent,
    tower_backup_percent: utility.tower_backup_percent,
    demand_percent: calculated.demandPercent,
    electricity_stability_percent: calculated.electricityAvailable
      ? Math.round(Math.max(0, Math.min(
          calculated.gridHealthPercent - Math.max(0, calculated.demandPercent - 78) * 0.25,
          powerDispatch.supplyPercent
        )))
      : 0,
    internet_available: internetAvailable ? 1 : 0,
    internet_quality_percent: effectiveInternetQuality,
    network_mode: networkMode,
    latency_ms: latencyMs,
    download_mbps: downloadMbps,
    environmental_impact: weatherImpactDescription(toWeatherSnapshot(environment)),
    outage_reason: outageReason,
    power_plant_name: powerPlant.plant_name,
    power_plant_type: powerPlant.plant_type,
    power_capacity_mw: powerPlant.capacity_mw,
    power_condition_percent: powerPlant.condition_percent,
    power_fuel_reserve_hours: powerPlant.fuel_reserve_hours,
    power_fuel_capacity_hours: powerPlant.fuel_capacity_hours,
    power_output_mw: powerDispatch.outputMw,
    power_load_mw: powerDispatch.loadMw,
    power_supply_percent: powerDispatch.supplyPercent,
    community_energy_load_mw: communityEnergyLoad.totalLoadMw,
    community_business_load_mw: communityEnergyLoad.businessLoadMw,
    community_player_load_mw: communityEnergyLoad.playerLoadMw,
    community_public_shop_load_mw: communityEnergyLoad.publicShopLoadMw,
    community_local_business_count: communityEnergyLoad.localBusinessCount,
    community_digital_business_count: communityEnergyLoad.digitalBusinessCount,
    community_active_player_count: communityEnergyLoad.activePlayerCount,
    community_public_shop_count: communityEnergyLoad.publicShopCount,
    base_local_load_mw: communityEnergyLoad.baseLoadMw,
    substation_name: gridTopology.substation_name,
    feeder_name: gridTopology.feeder_name,
    transformer_name: gridTopology.transformer_name,
    distribution_health_percent: distributionHealth,
    substation_health_percent: gridTopology.substation_health_percent,
    feeder_health_percent: gridTopology.feeder_health_percent,
    transformer_health_percent: gridTopology.transformer_health_percent,
    telecom_provider_name: telecomProvider.provider_name,
    telecom_backbone_name: telecomProvider.backbone_name,
    telecom_capacity_gbps: telecomProvider.capacity_gbps,
    telecom_backbone_health_percent: telecomProvider.backbone_health_percent,
    telecom_latency_floor_ms: telecomProvider.latency_floor_ms,
    access_node_name: telecomTopology.access_node_name,
    tower_name: telecomTopology.tower_name,
    fiber_route_km: telecomTopology.fiber_route_km,
    tower_count: telecomTopology.tower_count,
    telecom_estimated_load_gbps: estimatedNetworkLoadGbps,
    telecom_load_percent: congestion.loadPercent,
    telecom_congestion_factor: congestion.qualityFactor,
    telecom_congestion_latency_ms: congestion.latencyPenaltyMs,
    telecom_business_load_gbps: communityNetworkLoad.businessLoadGbps,
    telecom_player_load_gbps: communityNetworkLoad.playerLoadGbps,
    telecom_public_shop_load_gbps: communityNetworkLoad.publicShopLoadGbps,
    telecom_local_business_count: communityNetworkLoad.localBusinessCount,
    telecom_digital_business_count: communityNetworkLoad.digitalBusinessCount,
    telecom_active_player_count: communityNetworkLoad.activePlayerCount,
    telecom_public_shop_count: communityNetworkLoad.publicShopCount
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

export function applyPreventiveInfrastructureMaintenance(
  provinceId: string,
  localityId: string,
  serviceType: "electricity" | "mobile_network",
  workPoints = 1,
  timestamp = iso()
) {
  const impact = calculatePreventiveMaintenanceImpact(workPoints);
  const localBoost = impact.localBoostPercent;
  const regionalBoost = impact.regionalBoostPercent;

  if (serviceType === "electricity") {
    db.prepare(`UPDATE locality_utility_metrics SET
      grid_health_percent = MIN(100, grid_health_percent + ?), updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(localBoost, timestamp, provinceId, localityId);
    db.prepare(`UPDATE locality_grid_topology SET
      substation_health_percent = MIN(100, substation_health_percent + ?),
      feeder_health_percent = MIN(100, feeder_health_percent + ?),
      transformer_health_percent = MIN(100, transformer_health_percent + ?),
      updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(localBoost, localBoost, localBoost, timestamp, provinceId, localityId);
    db.prepare(`UPDATE province_power_systems SET
      condition_percent = MIN(100, condition_percent + ?), updated_at = ?
      WHERE province_id = ?`)
      .run(regionalBoost, timestamp, provinceId);
  } else {
    db.prepare(`UPDATE locality_utility_metrics SET
      tower_health_percent = MIN(100, tower_health_percent + ?),
      backhaul_health_percent = MIN(100, backhaul_health_percent + ?),
      updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(localBoost, localBoost, timestamp, provinceId, localityId);
    db.prepare(`UPDATE province_telecom_networks SET
      backbone_health_percent = MIN(100, backbone_health_percent + ?), updated_at = ?
      WHERE province_id = ?`)
      .run(regionalBoost, timestamp, provinceId);
  }

  return { ...impact, localBoostPercent: localBoost, regionalBoostPercent: regionalBoost };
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
    db.prepare(`UPDATE locality_grid_topology SET
      substation_health_percent = MAX(substation_health_percent, 78),
      feeder_health_percent = MAX(feeder_health_percent, 78),
      transformer_health_percent = MAX(transformer_health_percent, 78),
      updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(timestamp, provinceId, localityId);
    db.prepare(`UPDATE province_power_systems SET
      condition_percent = MAX(condition_percent, 78), updated_at = ?
      WHERE province_id = ?`)
      .run(timestamp, provinceId);
  } else {
    db.prepare(`UPDATE locality_utility_metrics SET
      tower_health_percent = MAX(tower_health_percent, 78),
      backhaul_health_percent = MAX(backhaul_health_percent, 78),
      tower_backup_percent = MAX(tower_backup_percent, 35),
      updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(timestamp, provinceId, localityId);
    db.prepare(`UPDATE province_telecom_networks SET
      backbone_health_percent = MAX(backbone_health_percent, 78), updated_at = ?
      WHERE province_id = ?`)
      .run(timestamp, provinceId);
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
