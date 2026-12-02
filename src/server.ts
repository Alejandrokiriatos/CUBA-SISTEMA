import Fastify from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { resolve } from "node:path";
import argon2 from "argon2";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db, audit } from "./database.js";
import { calculateBatteryPercent, getTravelDurationSeconds } from "./game-rules.js";
import { findInventoryItem } from "./inventory-data.js";
import { PUBLIC_COMPANIES, findJobOffer, getJobWorkplaceInstruction, isJobWorkplaceValid } from "./job-data.js";
import { MARKET_PRODUCTS, findMarketProduct } from "./market-data.js";
import { PROVINCES } from "./world-data.js";
import { weatherConditionLabel } from "./infrastructure-rules.js";
import {
  calculateDepotFuelUnload,
  calculateFuelDelivery,
  calculateFuelDepotRestock,
  calculateTerminalFuelLoad
} from "./infrastructure-topology.js";
import { applyInfrastructureRepair, applyPreventiveInfrastructureMaintenance, initializeAllLocalityInfrastructure, processAllLocalityInfrastructure, processLocalityInfrastructure, setLocalityWeatherCondition } from "./infrastructure-simulation.js";
import { JOB_TALENT_TREES, calculateJobProgressAward, findJobTalent, jobLevelFromXp } from "./job-talents.js";
import { configureBusinessAutomation, createManualSupplierOrder, getActiveBusinessTalentRank, getBusinessAutomationSnapshot, hasBusinessTalent, processAllBusinessAutomations, processBusinessAutomation } from "./business-automation.js";

const app = Fastify({ logger: true, bodyLimit: 16_384 });
const PORT = Number(process.env.PORT ?? 3000);
const COOKIE_NAME = "cuba_session";
const SESSION_DAYS = 14;
const secureCookie = process.env.NODE_ENV === "production";

await app.register(cookie);
await app.register(fastifyStatic, { root: resolve("public"), prefix: "/" });

// Seed the full provincial/locality catalogue so the world simulation runs even before a player visits each place.
initializeAllLocalityInfrastructure();

type AccountRow = { id: string; email: string; created_at: string };
type CharacterRow = { id: string; display_name: string; province_id: string; locality_id: string };

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const now = () => new Date().toISOString();

function getProvinceFuelDepotLocality(provinceId: string) {
  const province = PROVINCES.find((item) => item.id === provinceId);
  return province?.localities.find((locality) => locality.kind === "capital")
    ?? province?.localities[0]
    ?? null;
}

function getJobProgressSummary(characterId: string, jobId: string) {
  const tree = JOB_TALENT_TREES[jobId];
  if (!tree) return null;
  const timestamp = now();
  db.prepare(`INSERT OR IGNORE INTO player_job_progress
    (character_id, job_id, experience_xp, talent_points, updated_at)
    VALUES (?, ?, 0, 0, ?)`)
    .run(characterId, jobId, timestamp);
  const progress = db.prepare(`SELECT experience_xp, talent_points
    FROM player_job_progress WHERE character_id = ? AND job_id = ?`)
    .get(characterId, jobId) as { experience_xp: number; talent_points: number };
  const ranks = db.prepare(`SELECT talent_id, rank FROM player_job_talents
    WHERE character_id = ? AND job_id = ?`)
    .all(characterId, jobId) as { talent_id: string; rank: number }[];
  const rankById = new Map(ranks.map((item) => [item.talent_id, item.rank]));
  const level = jobLevelFromXp(progress.experience_xp);
  return {
    jobId,
    title: tree.title,
    description: tree.description,
    experienceXp: progress.experience_xp,
    level,
    xpIntoLevel: progress.experience_xp % 100,
    xpForNextLevel: 100,
    talentPoints: progress.talent_points,
    talents: tree.talents.map((talent) => {
      const rank = rankById.get(talent.id) ?? 0;
      const requiredRank = talent.requires ? (rankById.get(talent.requires.talentId) ?? 0) : 0;
      const prerequisiteMet = !talent.requires || requiredRank >= talent.requires.rank;
      return {
        ...talent,
        implemented: talent.implemented !== false,
        rank,
        prerequisiteMet,
        requiredTalentRank: talent.requires ? requiredRank : null,
        canUpgrade: talent.implemented !== false && rank < talent.maxRank && prerequisiteMet && progress.talent_points >= talent.pointCost
      };
    })
  };
}

function getSession(token?: string) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT a.id, a.email, a.created_at
    FROM sessions s JOIN accounts a ON a.id = s.account_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(token), now()) as AccountRow | undefined;
  if (!row) return null;
  const character = db.prepare("SELECT id, display_name, province_id, locality_id FROM characters WHERE account_id = ?")
    .get(row.id) as CharacterRow | undefined;
  return { account: { id: row.id, email: row.email, createdAt: row.created_at }, character: character ?? null };
}

function issueSession(reply: any, accountId: string) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  db.prepare("INSERT INTO sessions (token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
    .run(hashToken(token), accountId, expires, now());
  reply.setCookie(COOKIE_NAME, token, {
    path: "/", httpOnly: true, secure: secureCookie, sameSite: "lax",
    expires: new Date(expires)
  });
  return getSession(token);
}

app.get("/api/health", async () => ({ ok: true, service: "cuba-sistema-api", version: "0.1.0" }));

app.post<{ Body: { email?: string; password?: string } }>("/api/auth/register", async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const password = String(request.body?.password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
    return reply.code(400).send({ error: "Introduce un correo válido." });
  if (password.length < 10 || password.length > 128)
    return reply.code(400).send({ error: "La contraseña debe tener entre 10 y 128 caracteres." });
  if (db.prepare("SELECT 1 FROM accounts WHERE email = ?").get(email))
    return reply.code(409).send({ error: "Ya existe una cuenta con ese correo." });

  const accountId = randomUUID();
  const characterId = randomUUID();
  const passwordHash = await argon2.hash(password);
  const timestamp = now();
  const create = db.transaction(() => {
    db.prepare("INSERT INTO accounts (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(accountId, email, passwordHash, timestamp);
    db.prepare("INSERT INTO characters (id, account_id, display_name, province_id, locality_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(characterId, accountId, "Nuevo ciudadano", "la-habana", "centro-habana", timestamp);
    db.prepare("INSERT INTO player_phones (character_id, model_id, battery_percent, last_battery_update, is_powered_on) VALUES (?, ?, 100, ?, 1)")
      .run(characterId, "basico-01", timestamp);
    audit(accountId, "account.registered");
    audit(accountId, "character.created", { characterId });
  });
  try { create(); } catch (error) {
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo crear la cuenta. Comprueba si el correo ya está registrado." });
  }
  const session = issueSession(reply, accountId);
  return reply.code(201).send(session);
});

app.post<{ Body: { email?: string; password?: string } }>("/api/auth/login", async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const password = String(request.body?.password ?? "");
  const row = db.prepare("SELECT id, password_hash FROM accounts WHERE email = ?").get(email) as
    { id: string; password_hash: string } | undefined;
  if (!row || !(await argon2.verify(row.password_hash, password)))
    return reply.code(401).send({ error: "Correo o contraseña incorrectos." });
  const session = issueSession(reply, row.id);
  audit(row.id, "account.login");
  return session;
});

app.get("/api/auth/me", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  return session;
});

app.post("/api/auth/logout", async (request, reply) => {
  const token = request.cookies[COOKIE_NAME];
  if (token) {
    const session = getSession(token);
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
    if (session) {
      const remaining = db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE account_id = ? AND expires_at > ?")
        .get(session.account.id, now()) as { count: number };
      if (remaining.count === 0 && session.character) {
        db.prepare("DELETE FROM player_presence WHERE character_id = ?").run(session.character.id);
      }
      audit(session.account.id, "account.logout");
    }
  }
  reply.clearCookie(COOKIE_NAME, { path: "/" });
  return { ok: true };
});

app.patch<{ Body: { displayName?: string } }>("/api/character", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const displayName = String(request.body?.displayName ?? "").trim();
  if (displayName.length < 3 || displayName.length > 24)
    return reply.code(400).send({ error: "El nombre debe tener entre 3 y 24 caracteres." });
  db.prepare("UPDATE characters SET display_name = ? WHERE account_id = ?")
    .run(displayName, session.account.id);
  audit(session.account.id, "character.renamed");
  return getSession(request.cookies[COOKIE_NAME]);
});

app.get("/api/world/summary", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  if (session.character) refreshTravel(session.character.id);
  const character = session.character
    ? db.prepare("SELECT province_id FROM characters WHERE id = ?")
        .get(session.character.id) as { province_id: string } | undefined
    : undefined;
  const cutoff = new Date(Date.now() - 45_000).toISOString();
  const activePlayers = character
    ? db.prepare("SELECT COUNT(*) AS count FROM player_presence WHERE province_id = ? AND last_seen >= ?")
        .get(character.province_id, cutoff) as { count: number }
    : { count: 0 };

  return {
    country: "CUBA: SISTEMA",
    status: "prototipo",
    provinces: 16,
    activePlayers: activePlayers.count,
    presenceScope: "province",
    message: "El servidor registra la presencia activa por localidad. La sincronización de movimiento en tiempo real se incorporará en una fase posterior."
  };
});


app.get("/api/world/provinces", async (request, reply) => {
  if (!getSession(request.cookies[COOKIE_NAME]))
    return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const { PROVINCES } = await import("./world-data.js");
  return { country: "CUBA: SISTEMA", provinceCount: PROVINCES.length, provinces: PROVINCES };
});

app.get("/api/world/location", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const { findLocality } = await import("./world-data.js");
  const character = session.character;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  const place = findLocality(character.province_id, character.locality_id);
  if (!place) return reply.code(500).send({ error: "La ubicación guardada no existe en el catálogo." });
  return { province: place.province, locality: place.locality };
});

app.get("/api/world/services", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  return {
    provinceId: services.province_id,
    localityId: services.locality_id,
    electricityAvailable: Boolean(services.electricity_available),
    electricityStabilityPercent: services.electricity_stability_percent,
    gridHealthPercent: services.grid_health_percent,
    electricityDemandPercent: services.demand_percent,
    powerSystem: {
      plantName: services.power_plant_name,
      plantType: services.power_plant_type,
      capacityMw: services.power_capacity_mw,
      outputMw: services.power_output_mw,
      loadMw: services.power_load_mw,
      supplyPercent: services.power_supply_percent,
      conditionPercent: services.power_condition_percent,
      fuelReserveHours: services.power_fuel_reserve_hours,
      fuelCapacityHours: services.power_fuel_capacity_hours
    },
    communityEnergyLoad: {
      baseLocalLoadMw: services.base_local_load_mw,
      additionalLoadMw: services.community_energy_load_mw,
      businessLoadMw: services.community_business_load_mw,
      playerLoadMw: services.community_player_load_mw,
      publicShopLoadMw: services.community_public_shop_load_mw,
      localBusinesses: services.community_local_business_count,
      digitalBusinesses: services.community_digital_business_count,
      activePlayers: services.community_active_player_count,
      publicShops: services.community_public_shop_count
    },
    localGrid: {
      substationName: services.substation_name,
      feederName: services.feeder_name,
      transformerName: services.transformer_name,
      healthPercent: services.distribution_health_percent,
      substationHealthPercent: services.substation_health_percent,
      feederHealthPercent: services.feeder_health_percent,
      transformerHealthPercent: services.transformer_health_percent
    },
    mobileNetworkAvailable: Boolean(services.mobile_network_available),
    internetAvailable: Boolean(services.internet_available),
    internetQualityPercent: services.internet_quality_percent,
    internetMode: services.network_mode,
    downloadMbps: services.download_mbps,
    latencyMs: services.latency_ms,
    towerHealthPercent: services.tower_health_percent,
    backhaulHealthPercent: services.backhaul_health_percent,
    towerBackupPercent: services.tower_backup_percent,
    telecomProvider: {
      name: services.telecom_provider_name,
      backboneName: services.telecom_backbone_name,
      backboneHealthPercent: services.telecom_backbone_health_percent,
      capacityGbps: services.telecom_capacity_gbps,
      estimatedLoadGbps: services.telecom_estimated_load_gbps,
      businessLoadGbps: services.telecom_business_load_gbps,
      playerLoadGbps: services.telecom_player_load_gbps,
      publicShopLoadGbps: services.telecom_public_shop_load_gbps,
      localBusinesses: services.telecom_local_business_count,
      digitalBusinesses: services.telecom_digital_business_count,
      activePlayers: services.telecom_active_player_count,
      publicShops: services.telecom_public_shop_count,
      loadPercent: services.telecom_load_percent,
      congestionFactor: services.telecom_congestion_factor,
      congestionLatencyPenaltyMs: services.telecom_congestion_latency_ms,
      latencyFloorMs: services.telecom_latency_floor_ms,
      accessNodeName: services.access_node_name,
      towerName: services.tower_name,
      towerCount: services.tower_count,
      fiberRouteKm: services.fiber_route_km
    },
    environment: {
      condition: services.condition,
      label: weatherConditionLabel(services.condition),
      temperatureC: services.temperature_c,
      humidityPercent: services.humidity_percent,
      windKmh: services.wind_kmh,
      rainfallMmPerHour: services.rainfall_mm_per_hour
    },
    environmentalImpact: services.environmental_impact,
    outageReason: services.outage_reason,
    updatedAt: services.updated_at
  };
});

app.get("/api/world/service-alerts", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para continuar." });

  refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character)
    return reply.code(404).send({ error: "Personaje no encontrado." });

  const incidents = db.prepare(`SELECT id, service_type, title, description,
      required_work, completed_work, status, created_at, resolved_at
    FROM locality_service_incidents
    WHERE province_id = ? AND locality_id = ?
    ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END,
      COALESCE(resolved_at, created_at) DESC
    LIMIT 12`)
    .all(character.province_id, character.locality_id) as Array<{
      id: string; service_type: "electricity" | "mobile_network"; title: string;
      description: string; required_work: number; completed_work: number;
      status: "open" | "resolved"; created_at: string; resolved_at: string | null;
    }>;

  return {
    provinceId: character.province_id,
    localityId: character.locality_id,
    alerts: incidents.map((incident) => ({
      id: incident.id,
      serviceType: incident.service_type,
      serviceLabel: incident.service_type === "electricity" ? "Electricidad" : "Telecomunicaciones",
      title: incident.title,
      description: incident.description,
      requiredWork: incident.required_work,
      completedWork: incident.completed_work,
      progressPercent: Math.min(100, Math.round(incident.completed_work / incident.required_work * 100)),
      status: incident.status,
      statusLabel: incident.status === "resolved"
        ? "Servicio restaurado"
        : incident.completed_work > 0 ? "Reparación en curso" : "Pendiente de reparación",
      createdAt: incident.created_at,
      resolvedAt: incident.resolved_at
    }))
  };
});

app.get("/api/world/fuel-logistics", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para consultar la logística." });

  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character)
    return reply.code(404).send({ error: "Personaje no encontrado." });

  const depotLocality = getProvinceFuelDepotLocality(character.province_id);
  const atDepot = Boolean(depotLocality && character.locality_id === depotLocality.id);

  const depot = db.prepare(`SELECT depot_name, stock_hours, capacity_hours
    FROM province_fuel_depots WHERE province_id = ?`)
    .get(character.province_id) as {
      depot_name: string; stock_hours: number; capacity_hours: number;
    } | undefined;
  const plant = db.prepare(`SELECT plant_name, fuel_reserve_hours, fuel_capacity_hours
    FROM province_power_systems WHERE province_id = ?`)
    .get(character.province_id) as {
      plant_name: string; fuel_reserve_hours: number; fuel_capacity_hours: number;
    } | undefined;
  if (!depot || !plant)
    return reply.code(503).send({ error: "La logística provincial todavía no está inicializada." });

  const employment = db.prepare("SELECT job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { job_id: string } | undefined;
  const shift = db.prepare("SELECT id, job_id, started_at FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; job_id: string; started_at: string } | undefined;
  const elapsedSeconds = shift
    ? Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000))
    : 0;
  const alreadyDelivered = shift
    ? Boolean(db.prepare("SELECT 1 FROM province_fuel_deliveries WHERE shift_id = ?").get(shift.id))
    : false;
  const qualified = employment?.job_id === "transportista-combustible"
    && shift?.job_id === "transportista-combustible";
  const terminal = db.prepare(`SELECT id, province_id, locality_id, terminal_name, stock_hours, capacity_hours
    FROM national_fuel_terminals WHERE id = 'terminal-importacion-matanzas'`)
    .get() as {
      id: string; province_id: string; locality_id: string; terminal_name: string;
      stock_hours: number; capacity_hours: number;
    } | undefined;
  const atTerminal = Boolean(terminal && character.province_id === terminal.province_id
    && character.locality_id === terminal.locality_id);
  const cargo = db.prepare("SELECT fuel_hours FROM player_fuel_cargo WHERE character_id = ?")
    .get(session.character.id) as { fuel_hours: number } | undefined;
  const cargoHours = cargo?.fuel_hours ?? 0;
  const alreadyLoadedThisShift = shift
    ? Boolean(db.prepare("SELECT 1 FROM fuel_terminal_loads WHERE shift_id = ?").get(shift.id))
    : false;
  const alreadyUnloadedThisShift = shift
    ? Boolean(db.prepare("SELECT 1 FROM fuel_depot_deliveries WHERE shift_id = ?").get(shift.id))
    : false;
  const loadCapacity = Math.max(0, Math.min(24, terminal?.stock_hours ?? 0, 24 - cargoHours));
  const unloadCapacity = Math.max(0, Math.min(cargoHours, depot.capacity_hours - depot.stock_hours));
  const canLoadCargo = Boolean(qualified && atTerminal && elapsedSeconds >= 60
    && !alreadyLoadedThisShift && loadCapacity > 0 && travel.status !== "in_transit");
  const canUnloadCargo = Boolean(qualified && atDepot && elapsedSeconds >= 60
    && !alreadyUnloadedThisShift && unloadCapacity > 0 && travel.status !== "in_transit");
  const loadReason = travel.status === "in_transit"
    ? "No puedes cargar combustible mientras viajas."
    : !qualified
      ? "Necesitas el empleo y turno activo de transportista de combustible."
      : !atTerminal
        ? "Debes acudir al terminal nacional de importación en Matanzas."
        : alreadyLoadedThisShift
          ? "Ya cargaste combustible durante este turno."
          : elapsedSeconds < 60
            ? "Completa un minuto de turno para cargar el camión."
            : !terminal || terminal.stock_hours <= 0
              ? "El terminal nacional no tiene combustible disponible."
              : cargoHours >= 24
                ? "El camión ya lleva su carga máxima de 24 horas."
                : "Puedes cargar hasta " + loadCapacity + " horas.";
  const unloadReason = travel.status === "in_transit"
    ? "No puedes descargar combustible mientras viajas."
    : !qualified
      ? "Necesitas el empleo y turno activo de transportista de combustible."
      : !atDepot
        ? "Debes acudir al depósito de la capital provincial de destino."
        : !cargoHours
          ? "El camión está vacío; recoge combustible en el terminal de Matanzas."
          : alreadyUnloadedThisShift
            ? "Ya descargaste combustible durante este turno."
            : elapsedSeconds < 60
              ? "Completa un minuto de turno para descargar."
              : unloadCapacity <= 0
                ? "El depósito provincial está lleno."
                : "Puedes descargar hasta " + unloadCapacity + " horas.";
  const recentDeliveries = db.prepare(`SELECT d.id, d.fuel_hours, d.delivered_at, c.display_name
    FROM province_fuel_deliveries d
    JOIN characters c ON c.id = d.character_id
    WHERE d.province_id = ?
    ORDER BY d.delivered_at DESC
    LIMIT 8`)
    .all(character.province_id) as {
      id: string; fuel_hours: number; delivered_at: string; display_name: string;
    }[];
  const maxDeliveryHours = Math.max(0, Math.min(
    24, depot.stock_hours, Math.floor(plant.fuel_capacity_hours - plant.fuel_reserve_hours)
  ));
  const canDeliver = Boolean(qualified && atDepot && elapsedSeconds >= 60 && !alreadyDelivered
    && travel.status !== "in_transit" && maxDeliveryHours > 0);
  const reason = travel.status === "in_transit"
    ? "No puedes entregar combustible mientras estás viajando."
    : !qualified
      ? "Necesitas el empleo de transportista de combustible y un turno activo."
      : !atDepot
        ? "Debes estar en el depósito de la capital de tu provincia."
        : alreadyDelivered
        ? "Ya entregaste combustible durante este turno."
        : elapsedSeconds < 60
          ? "Completa al menos un minuto de turno antes de cargar el transporte."
          : depot.stock_hours <= 0
            ? "El depósito provincial no tiene combustible disponible."
            : maxDeliveryHours <= 0
              ? "La reserva de la central ya está llena."
              : "Puedes preparar una entrega de hasta " + maxDeliveryHours + " horas de reserva.";

  return {
    provinceId: character.province_id,
    localityId: character.locality_id,
    depotLocalityId: depotLocality?.id ?? null,
    depotLocalityName: depotLocality?.name ?? "Depósito provincial",
    atDepot,
    depotName: depot.depot_name,
    depotStockHours: depot.stock_hours,
    depotCapacityHours: depot.capacity_hours,
    plantName: plant.plant_name,
    plantFuelReserveHours: plant.fuel_reserve_hours,
    plantFuelCapacityHours: plant.fuel_capacity_hours,
    maxDeliveryHours,
    canDeliver,
    reason,
    terminalName: terminal?.terminal_name ?? "Terminal no disponible",
    terminalProvinceId: terminal?.province_id ?? null,
    terminalLocalityId: terminal?.locality_id ?? null,
    terminalStockHours: terminal?.stock_hours ?? 0,
    terminalCapacityHours: terminal?.capacity_hours ?? 0,
    atTerminal,
    cargoHours,
    loadCapacityHours: loadCapacity,
    unloadCapacityHours: unloadCapacity,
    canLoadCargo,
    canUnloadCargo,
    loadReason,
    unloadReason,
    alreadyLoadedThisShift,
    alreadyUnloadedThisShift,
    recentDeliveries: recentDeliveries.map((delivery) => ({
      id: delivery.id,
      characterName: delivery.display_name,
      fuelHours: delivery.fuel_hours,
      deliveredAt: delivery.delivered_at
    }))
  };
});

app.post<{ Body: { fuelHours?: number; idempotencyKey?: string } }>(
  "/api/jobs/fuel-cargo/load",
  async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character)
      return reply.code(401).send({ error: "Inicia sesión para cargar combustible." });

    const fuelHours = request.body?.fuelHours;
    const idempotencyKey = String(request.body?.idempotencyKey ?? "").trim();
    if (!Number.isSafeInteger(fuelHours) || Number(fuelHours) < 1 || Number(fuelHours) > 24)
      return reply.code(400).send({ error: "La carga debe estar entre 1 y 24 horas." });
    if (idempotencyKey.length < 8 || idempotencyKey.length > 120)
      return reply.code(400).send({ error: "La clave de operación no es válida." });

    const previous = db.prepare(`SELECT id, character_id, terminal_id, fuel_hours, loaded_at
      FROM fuel_terminal_loads WHERE idempotency_key = ?`)
      .get(idempotencyKey) as {
        id: string; character_id: string; terminal_id: string; fuel_hours: number; loaded_at: string;
      } | undefined;
    if (previous) {
      if (previous.character_id !== session.character.id)
        return reply.code(409).send({ error: "La clave de operación ya fue utilizada." });
      return {
        ok: true, duplicate: true, loadId: previous.id,
        terminalId: previous.terminal_id, fuelHoursLoaded: previous.fuel_hours,
        loadedAt: previous.loaded_at
      };
    }

    const travel = refreshTravel(session.character.id);
    if (travel.status === "in_transit")
      return reply.code(409).send({ error: "No puedes cargar combustible mientras viajas." });
    const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
      .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
    if (!character)
      return reply.code(404).send({ error: "Personaje no encontrado." });

    const employment = db.prepare("SELECT job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
      .get(session.character.id) as { job_id: string } | undefined;
    if (employment?.job_id !== "transportista-combustible")
      return reply.code(403).send({ error: "Necesitas el empleo de transportista de combustible." });

    const shift = db.prepare("SELECT id, job_id, started_at FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
      .get(session.character.id) as { id: string; job_id: string; started_at: string } | undefined;
    if (!shift || shift.job_id !== employment.job_id)
      return reply.code(409).send({ error: "Debes iniciar un turno de logística energética." });
    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000));
    if (elapsedSeconds < 60)
      return reply.code(409).send({ error: "Completa al menos un minuto de turno antes de cargar el camión." });

    const terminal = db.prepare(`SELECT id, province_id, locality_id, stock_hours
      FROM national_fuel_terminals WHERE id = 'terminal-importacion-matanzas'`)
      .get() as { id: string; province_id: string; locality_id: string; stock_hours: number } | undefined;
    if (!terminal)
      return reply.code(503).send({ error: "El terminal nacional de combustible no está disponible." });
    if (character.province_id !== terminal.province_id || character.locality_id !== terminal.locality_id)
      return reply.code(409).send({ error: "Debes acudir al terminal nacional de importación en Matanzas." });

    const loadId = randomUUID();
    const loadedAt = now();
    let loaded: { fuelHours: number; terminalStockHours: number; cargoHours: number };
    try {
      const load = db.transaction(() => {
        const currentShift = db.prepare("SELECT job_id, status FROM player_work_shifts WHERE id = ? AND character_id = ?")
          .get(shift.id, session.character!.id) as { job_id: string; status: string } | undefined;
        if (!currentShift || currentShift.status !== "active" || currentShift.job_id !== employment.job_id)
          throw new Error("FUEL_LOAD_SHIFT_INVALID");
        if (db.prepare("SELECT 1 FROM fuel_terminal_loads WHERE shift_id = ?").get(shift.id))
          throw new Error("FUEL_LOAD_SHIFT_USED");

        const currentTerminal = db.prepare("SELECT stock_hours FROM national_fuel_terminals WHERE id = ?")
          .get(terminal.id) as { stock_hours: number } | undefined;
        if (!currentTerminal) throw new Error("FUEL_TERMINAL_MISSING");
        const currentCargo = db.prepare("SELECT fuel_hours FROM player_fuel_cargo WHERE character_id = ?")
          .get(session.character!.id) as { fuel_hours: number } | undefined;
        const result = calculateTerminalFuelLoad(
          Number(fuelHours), currentTerminal.stock_hours, currentCargo?.fuel_hours ?? 0, 24
        );
        if (result.movedHours <= 0) {
          if (currentTerminal.stock_hours <= 0) throw new Error("FUEL_TERMINAL_EMPTY");
          throw new Error("TRUCK_CARGO_FULL");
        }

        db.prepare("UPDATE national_fuel_terminals SET stock_hours = ?, updated_at = ? WHERE id = ?")
          .run(result.sourceRemainingHours, loadedAt, terminal.id);
        db.prepare(`INSERT INTO player_fuel_cargo (character_id, fuel_hours, loaded_at, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(character_id) DO UPDATE SET
            fuel_hours = excluded.fuel_hours,
            loaded_at = excluded.loaded_at,
            updated_at = excluded.updated_at`)
          .run(session.character!.id, result.destinationStockHours, loadedAt, loadedAt);
        db.prepare(`INSERT INTO fuel_terminal_loads
          (id, idempotency_key, shift_id, character_id, terminal_id, fuel_hours, loaded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(loadId, idempotencyKey, shift.id, session.character!.id,
            terminal.id, result.movedHours, loadedAt);
        return {
          fuelHours: result.movedHours,
          terminalStockHours: result.sourceRemainingHours,
          cargoHours: result.destinationStockHours
        };
      });
      loaded = load();
    } catch (error) {
      if (error instanceof Error && error.message === "FUEL_LOAD_SHIFT_INVALID")
        return reply.code(409).send({ error: "Tu turno de logística ya no está activo." });
      if (error instanceof Error && error.message === "FUEL_LOAD_SHIFT_USED")
        return reply.code(409).send({ error: "Ya cargaste combustible durante este turno." });
      if (error instanceof Error && error.message === "FUEL_TERMINAL_EMPTY")
        return reply.code(409).send({ error: "El terminal nacional no tiene combustible disponible." });
      if (error instanceof Error && error.message === "TRUCK_CARGO_FULL")
        return reply.code(409).send({ error: "El camión ya lleva su carga máxima de 24 horas." });
      if (error instanceof Error && error.message === "FUEL_TERMINAL_MISSING")
        return reply.code(503).send({ error: "El terminal nacional no está disponible." });
      request.log.error(error);
      return reply.code(409).send({ error: "No se pudo cargar el combustible." });
    }

    audit(session.account.id, "fuel.terminal_loaded", {
      loadId, fuelHours: loaded.fuelHours, terminalId: terminal.id, shiftId: shift.id
    });
    return {
      ok: true, duplicate: false, loadId,
      fuelHoursLoaded: loaded.fuelHours,
      terminalStockHours: loaded.terminalStockHours,
      cargoHours: loaded.cargoHours,
      loadedAt
    };
  }
);

app.post<{ Body: { idempotencyKey?: string } }>(
  "/api/jobs/fuel-cargo/unload",
  async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character)
      return reply.code(401).send({ error: "Inicia sesión para descargar combustible." });

    const idempotencyKey = String(request.body?.idempotencyKey ?? "").trim();
    if (idempotencyKey.length < 8 || idempotencyKey.length > 120)
      return reply.code(400).send({ error: "La clave de operación no es válida." });

    const previous = db.prepare(`SELECT id, character_id, province_id, fuel_hours, delivered_at
      FROM fuel_depot_deliveries WHERE idempotency_key = ?`)
      .get(idempotencyKey) as {
        id: string; character_id: string; province_id: string; fuel_hours: number; delivered_at: string;
      } | undefined;
    if (previous) {
      if (previous.character_id !== session.character.id)
        return reply.code(409).send({ error: "La clave de operación ya fue utilizada." });
      return {
        ok: true, duplicate: true, deliveryId: previous.id,
        provinceId: previous.province_id, fuelHoursDelivered: previous.fuel_hours,
        deliveredAt: previous.delivered_at
      };
    }

    const travel = refreshTravel(session.character.id);
    if (travel.status === "in_transit")
      return reply.code(409).send({ error: "No puedes descargar combustible mientras viajas." });
    const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
      .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
    if (!character)
      return reply.code(404).send({ error: "Personaje no encontrado." });
    const depotLocality = getProvinceFuelDepotLocality(character.province_id);
    if (!depotLocality || character.locality_id !== depotLocality.id)
      return reply.code(409).send({ error: "Debes descargar en el depósito de la capital de la provincia de destino." });

    const employment = db.prepare("SELECT job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
      .get(session.character.id) as { job_id: string } | undefined;
    if (employment?.job_id !== "transportista-combustible")
      return reply.code(403).send({ error: "Necesitas el empleo de transportista de combustible." });
    const shift = db.prepare("SELECT id, job_id, started_at FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
      .get(session.character.id) as { id: string; job_id: string; started_at: string } | undefined;
    if (!shift || shift.job_id !== employment.job_id)
      return reply.code(409).send({ error: "Debes iniciar un turno de logística en el depósito de destino." });
    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000));
    if (elapsedSeconds < 60)
      return reply.code(409).send({ error: "Completa al menos un minuto de turno antes de descargar." });

    const deliveryId = randomUUID();
    const deliveredAt = now();
    let unloaded: { fuelHours: number; depotStockHours: number; cargoHours: number };
    try {
      const unload = db.transaction(() => {
        const currentShift = db.prepare("SELECT job_id, status FROM player_work_shifts WHERE id = ? AND character_id = ?")
          .get(shift.id, session.character!.id) as { job_id: string; status: string } | undefined;
        if (!currentShift || currentShift.status !== "active" || currentShift.job_id !== employment.job_id)
          throw new Error("FUEL_UNLOAD_SHIFT_INVALID");
        if (db.prepare("SELECT 1 FROM fuel_depot_deliveries WHERE shift_id = ?").get(shift.id))
          throw new Error("FUEL_UNLOAD_SHIFT_USED");

        const depot = db.prepare("SELECT stock_hours, capacity_hours FROM province_fuel_depots WHERE province_id = ?")
          .get(character.province_id) as { stock_hours: number; capacity_hours: number } | undefined;
        const cargo = db.prepare("SELECT fuel_hours FROM player_fuel_cargo WHERE character_id = ?")
          .get(session.character!.id) as { fuel_hours: number } | undefined;
        if (!depot) throw new Error("FUEL_DEPOT_MISSING");
        if (!cargo || cargo.fuel_hours <= 0) throw new Error("FUEL_TRUCK_EMPTY");

        const result = calculateDepotFuelUnload(cargo.fuel_hours, depot.stock_hours, depot.capacity_hours);
        if (result.movedHours <= 0) throw new Error("FUEL_DEPOT_FULL");
        db.prepare("UPDATE province_fuel_depots SET stock_hours = ?, updated_at = ? WHERE province_id = ?")
          .run(result.destinationStockHours, deliveredAt, character.province_id);
        if (result.sourceRemainingHours > 0) {
          db.prepare("UPDATE player_fuel_cargo SET fuel_hours = ?, updated_at = ? WHERE character_id = ?")
            .run(result.sourceRemainingHours, deliveredAt, session.character!.id);
        } else {
          db.prepare("DELETE FROM player_fuel_cargo WHERE character_id = ?")
            .run(session.character!.id);
        }
        db.prepare(`INSERT INTO fuel_depot_deliveries
          (id, idempotency_key, shift_id, character_id, province_id, fuel_hours, delivered_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(deliveryId, idempotencyKey, shift.id, session.character!.id,
            character.province_id, result.movedHours, deliveredAt);
        return {
          fuelHours: result.movedHours,
          depotStockHours: result.destinationStockHours,
          cargoHours: result.sourceRemainingHours
        };
      });
      unloaded = unload();
    } catch (error) {
      if (error instanceof Error && error.message === "FUEL_UNLOAD_SHIFT_INVALID")
        return reply.code(409).send({ error: "Tu turno de logística ya no está activo." });
      if (error instanceof Error && error.message === "FUEL_UNLOAD_SHIFT_USED")
        return reply.code(409).send({ error: "Ya descargaste combustible durante este turno." });
      if (error instanceof Error && error.message === "FUEL_DEPOT_MISSING")
        return reply.code(503).send({ error: "El depósito provincial no está disponible." });
      if (error instanceof Error && error.message === "FUEL_TRUCK_EMPTY")
        return reply.code(409).send({ error: "El camión no lleva combustible para descargar." });
      if (error instanceof Error && error.message === "FUEL_DEPOT_FULL")
        return reply.code(409).send({ error: "El depósito de destino está lleno." });
      request.log.error(error);
      return reply.code(409).send({ error: "No se pudo descargar el combustible." });
    }

    audit(session.account.id, "fuel.depot_restocked_by_player", {
      deliveryId, provinceId: character.province_id, fuelHours: unloaded.fuelHours, shiftId: shift.id
    });
    return {
      ok: true, duplicate: false, deliveryId,
      provinceId: character.province_id,
      fuelHoursDelivered: unloaded.fuelHours,
      depotStockHours: unloaded.depotStockHours,
      truckCargoRemainingHours: unloaded.cargoHours,
      deliveredAt
    };
  }
);

app.post<{ Body: { fuelHours?: number } }>("/api/admin/national-fuel/import", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Importación de combustible no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const fuelHours = request.body?.fuelHours;
  if (!Number.isSafeInteger(fuelHours) || Number(fuelHours) < 1 || Number(fuelHours) > 2400)
    return reply.code(400).send({ error: "La importación debe ser de 1 a 2400 horas." });
  const terminal = db.prepare("SELECT stock_hours, capacity_hours FROM national_fuel_terminals WHERE id = 'terminal-importacion-matanzas'")
    .get() as { stock_hours: number; capacity_hours: number } | undefined;
  if (!terminal)
    return reply.code(503).send({ error: "El terminal de importación no está inicializado." });
  const result = calculateFuelDepotRestock(Number(fuelHours), terminal.stock_hours, terminal.capacity_hours);
  if (result.addedHours <= 0)
    return reply.code(409).send({ error: "El terminal nacional está lleno." });
  const importedAt = now();
  db.prepare("UPDATE national_fuel_terminals SET stock_hours = ?, updated_at = ? WHERE id = 'terminal-importacion-matanzas'")
    .run(result.stockAfterHours, importedAt);
  audit(null, "fuel.national_terminal_imported", { fuelHours: result.addedHours });
  return { ok: true, importedHours: result.addedHours, terminalStockHours: result.stockAfterHours, importedAt };
});

app.get("/api/world/infrastructure-overview", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para continuar." });

  refreshTravel(session.character.id);
  const { PROVINCES } = await import("./world-data.js");
  const provinces = PROVINCES.map((province) => {
    const localities = province.localities.map((locality) => {
      const services = getLocalityInfrastructure(province.id, locality.id);
      return {
        id: locality.id,
        name: locality.name,
        kind: locality.kind,
        electricityAvailable: Boolean(services.electricity_available),
        electricityStabilityPercent: services.electricity_stability_percent,
        gridHealthPercent: services.grid_health_percent,
        mobileNetworkAvailable: Boolean(services.mobile_network_available),
        internetAvailable: Boolean(services.internet_available),
        internetQualityPercent: services.internet_quality_percent,
        networkMode: services.network_mode,
        towerBackupPercent: services.tower_backup_percent,
        weatherLabel: weatherConditionLabel(services.condition),
        temperatureC: services.temperature_c,
        outageReason: services.outage_reason
      };
    });
    const first = getLocalityInfrastructure(province.id, province.localities[0].id);
    const depot = db.prepare("SELECT stock_hours FROM province_fuel_depots WHERE province_id = ?")
      .get(province.id) as { stock_hours: number } | undefined;
    const electricityOnline = localities.filter((place) => place.electricityAvailable).length;
    const internetOnline = localities.filter((place) => place.internetAvailable).length;
    return {
      id: province.id,
      name: province.name,
      region: province.region,
      localityCount: localities.length,
      electricityOnline,
      electricityOutages: localities.length - electricityOnline,
      internetOnline,
      internetOutages: localities.length - internetOnline,
      powerSystem: {
        plantName: first.power_plant_name,
        capacityMw: first.power_capacity_mw,
        outputMw: first.power_output_mw,
        loadMw: first.power_load_mw,
        supplyPercent: first.power_supply_percent,
        fuelReserveHours: first.power_fuel_reserve_hours,
        fuelDepotStockHours: depot?.stock_hours ?? 0,
        conditionPercent: first.power_condition_percent
      },
      telecomProvider: {
        name: first.telecom_provider_name,
        backboneHealthPercent: first.telecom_backbone_health_percent,
        capacityGbps: first.telecom_capacity_gbps
      },
      localities
    };
  });

  return {
    updatedAt: now(),
    summary: {
      provinceCount: provinces.length,
      localityCount: provinces.reduce((sum, province) => sum + province.localityCount, 0),
      electricityOnline: provinces.reduce((sum, province) => sum + province.electricityOnline, 0),
      internetOnline: provinces.reduce((sum, province) => sum + province.internetOnline, 0),
      electricityOutages: provinces.reduce((sum, province) => sum + province.electricityOutages, 0),
      internetOutages: provinces.reduce((sum, province) => sum + province.internetOutages, 0)
    },
    provinces
  };
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  electricityAvailable?: boolean;
  mobileNetworkAvailable?: boolean;
  reason?: string;
} }>("/api/admin/locality-services", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Control de infraestructura no habilitado." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "");
  const localityId = String(request.body?.localityId ?? "");
  if (!provinceId || !localityId)
    return reply.code(400).send({ error: "Debes indicar provincia y localidad." });
  if (request.body?.electricityAvailable !== undefined && typeof request.body.electricityAvailable !== "boolean")
    return reply.code(400).send({ error: "electricityAvailable debe ser booleano." });
  if (request.body?.mobileNetworkAvailable !== undefined && typeof request.body.mobileNetworkAvailable !== "boolean")
    return reply.code(400).send({ error: "mobileNetworkAvailable debe ser booleano." });
  if (request.body?.electricityAvailable === undefined && request.body?.mobileNetworkAvailable === undefined)
    return reply.code(400).send({ error: "No se indicó ningún servicio que modificar." });

  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad no existe." });

  const current = getLocalityInfrastructure(provinceId, localityId);
  const electricityAvailable = request.body.electricityAvailable ?? Boolean(current.electricity_available);
  const mobileNetworkAvailable = request.body.mobileNetworkAvailable ?? Boolean(current.mobile_network_available);
  const timestamp = now();

  if (!current.electricity_available && electricityAvailable)
    applyInfrastructureRepair(provinceId, localityId, "electricity", timestamp);
  if (!current.mobile_network_available && mobileNetworkAvailable)
    applyInfrastructureRepair(provinceId, localityId, "mobile_network", timestamp);

  if (current.electricity_available && !electricityAvailable) {
    const activeChargers = db.prepare(`SELECT pc.character_id
      FROM player_phone_charging pc
      JOIN characters c ON c.id = pc.character_id
      WHERE c.province_id = ? AND c.locality_id = ? AND pc.is_charging = 1`)
      .all(provinceId, localityId) as { character_id: string }[];

    // Settle all charging accrued before the outage, then disconnect each charger.
    for (const charger of activeChargers) updatePhoneBattery(charger.character_id);
    for (const charger of activeChargers) {
      db.prepare("UPDATE player_phone_charging SET is_charging = 0, updated_at = ? WHERE character_id = ?")
        .run(timestamp, charger.character_id);
    }
  }

  const remainingReason = db.prepare("SELECT outage_reason FROM locality_infrastructure WHERE province_id = ? AND locality_id = ?")
    .get(provinceId, localityId) as { outage_reason: string } | undefined;
  const suppliedReason = String(request.body.reason ?? "").trim().slice(0, 120);
  const reasonParts = String(remainingReason?.outage_reason || "")
    .split(" · ")
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => electricityAvailable ? !part.startsWith("Electricidad:") : true)
    .filter((part) => mobileNetworkAvailable ? !part.startsWith("Internet:") : true);
  if (!electricityAvailable && !reasonParts.some((part) => part.startsWith("Electricidad:"))) {
    reasonParts.push("Electricidad: " + (suppliedReason || "Interrupción administrativa del suministro."));
  }
  if (!mobileNetworkAvailable && !reasonParts.some((part) => part.startsWith("Internet:"))) {
    reasonParts.push("Internet: " + (suppliedReason || "Interrupción administrativa de la red móvil."));
  }
  const reason = electricityAvailable && mobileNetworkAvailable ? "" : [...new Set(reasonParts)].join(" · ");

  db.prepare(`INSERT INTO locality_infrastructure
    (province_id, locality_id, electricity_available, mobile_network_available, outage_reason, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(province_id, locality_id) DO UPDATE SET
      electricity_available = excluded.electricity_available,
      mobile_network_available = excluded.mobile_network_available,
      outage_reason = excluded.outage_reason,
      updated_at = excluded.updated_at`)
    .run(provinceId, localityId, electricityAvailable ? 1 : 0, mobileNetworkAvailable ? 1 : 0, reason, timestamp);

  if (current.electricity_available && !electricityAvailable) {
    db.prepare(`INSERT OR IGNORE INTO locality_service_incidents
      (id, province_id, locality_id, service_type, title, description, required_work, completed_work, status, created_at)
      VALUES (?, ?, ?, 'electricity', ?, ?, 3, 0, 'open', ?)`)
      .run(randomUUID(), provinceId, localityId, "Avería en la red eléctrica",
        reason || "Interrupción del suministro eléctrico.", timestamp);
  } else if (!current.electricity_available && electricityAvailable) {
    db.prepare("UPDATE locality_service_incidents SET status = 'resolved', resolved_at = ? WHERE province_id = ? AND locality_id = ? AND service_type = 'electricity' AND status = 'open'")
      .run(timestamp, provinceId, localityId);
  }

  if (current.mobile_network_available && !mobileNetworkAvailable) {
    db.prepare(`INSERT OR IGNORE INTO locality_service_incidents
      (id, province_id, locality_id, service_type, title, description, required_work, completed_work, status, created_at)
      VALUES (?, ?, ?, 'mobile_network', ?, ?, 3, 0, 'open', ?)`)
      .run(randomUUID(), provinceId, localityId, "Avería en la red móvil",
        reason || "Interrupción de la conectividad móvil.", timestamp);
  } else if (!current.mobile_network_available && mobileNetworkAvailable) {
    db.prepare("UPDATE locality_service_incidents SET status = 'resolved', resolved_at = ? WHERE province_id = ? AND locality_id = ? AND service_type = 'mobile_network' AND status = 'open'")
      .run(timestamp, provinceId, localityId);
  }

  audit(null, "locality.infrastructure_changed", {
    provinceId, localityId, electricityAvailable, mobileNetworkAvailable, reason
  });

  return {
    ok: true, provinceId, localityId, electricityAvailable, mobileNetworkAvailable,
    outageReason: reason, updatedAt: timestamp
  };
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  condition?: string;
  durationSimulatedHours?: number;
}>}>("/api/admin/locality-weather", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Control ambiental no habilitado." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "");
  const localityId = String(request.body?.localityId ?? "");
  const condition = String(request.body?.condition ?? "") as
    "clear" | "cloudy" | "rain" | "storm" | "heatwave";
  const durationSimulatedHours = request.body?.durationSimulatedHours ?? 4;
  const allowedConditions = ["clear", "cloudy", "rain", "storm", "heatwave"];
  if (!provinceId || !localityId || !allowedConditions.includes(condition))
    return reply.code(400).send({ error: "Indica una localidad válida y una condición ambiental admitida." });
  if (!Number.isSafeInteger(durationSimulatedHours) || Number(durationSimulatedHours) < 1 || Number(durationSimulatedHours) > 24)
    return reply.code(400).send({ error: "La duración debe ser de 1 a 24 horas simuladas." });

  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad no existe." });

  const weather = setLocalityWeatherCondition(provinceId, localityId, condition, now(), Number(durationSimulatedHours));
  const services = getLocalityInfrastructure(provinceId, localityId);
  audit(null, "locality.environment_forced", {
    provinceId, localityId, condition, temperatureC: weather.temperatureC,
    windKmh: weather.windKmh, rainfallMmPerHour: weather.rainfallMmPerHour
  });
  return {
    ok: true,
    provinceId,
    localityId,
    forcedUntil: weather.forcedUntil,
    durationSimulatedHours: weather.durationSimulatedHours,
    environment: {
      condition: services.condition,
      label: weatherConditionLabel(services.condition),
      temperatureC: services.temperature_c,
      humidityPercent: services.humidity_percent,
      windKmh: services.wind_kmh,
      rainfallMmPerHour: services.rainfall_mm_per_hour
    },
    electricityAvailable: Boolean(services.electricity_available),
    internetAvailable: Boolean(services.internet_available),
    internetQualityPercent: services.internet_quality_percent,
    impact: services.environmental_impact
  };
});

app.post<{ Body: {
  provinceId?: string;
  fuelHours?: number;
}>}>("/api/admin/province-fuel-depot/restock", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Control de depósitos de combustible no habilitado." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "");
  const fuelHours = request.body?.fuelHours;
  if (!PROVINCES.some((province) => province.id === provinceId))
    return reply.code(400).send({ error: "La provincia indicada no existe." });
  if (!Number.isSafeInteger(fuelHours) || Number(fuelHours) < 1 || Number(fuelHours) > 240)
    return reply.code(400).send({ error: "fuelHours debe ser un número entero entre 1 y 240." });

  const depot = db.prepare(`SELECT depot_name, stock_hours, capacity_hours
    FROM province_fuel_depots WHERE province_id = ?`)
    .get(provinceId) as { depot_name: string; stock_hours: number; capacity_hours: number } | undefined;
  if (!depot)
    return reply.code(404).send({ error: "No existe un depósito energético en esa provincia." });

  const shipment = calculateFuelDepotRestock(
    Number(fuelHours), depot.stock_hours, depot.capacity_hours
  );
  if (shipment.addedHours <= 0)
    return reply.code(409).send({ error: "El depósito provincial está lleno; no admite más combustible." });

  const timestamp = now();
  db.prepare(`UPDATE province_fuel_depots SET stock_hours = ?, updated_at = ?
    WHERE province_id = ?`)
    .run(shipment.stockAfterHours, timestamp, provinceId);
  audit(null, "province.fuel_depot_restocked", {
    provinceId, fuelHoursAdded: shipment.addedHours, requestedHours: shipment.requestedHours
  });
  return {
    ok: true,
    provinceId,
    depotName: depot.depot_name,
    fuelHoursAdded: shipment.addedHours,
    depotStockHours: shipment.stockAfterHours,
    depotCapacityHours: depot.capacity_hours,
    updatedAt: timestamp
  };
});

app.post<{ Body: {
  provinceId?: string;
  fuelHours?: number;
}>}>("/api/admin/province-power/refuel", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Control de generación eléctrica no habilitado." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "");
  const fuelHours = request.body?.fuelHours;
  const { PROVINCES } = await import("./world-data.js");
  if (!PROVINCES.some((province) => province.id === provinceId))
    return reply.code(400).send({ error: "La provincia indicada no existe." });
  if (!Number.isSafeInteger(fuelHours) || Number(fuelHours) < 1 || Number(fuelHours) > 240)
    return reply.code(400).send({ error: "fuelHours debe ser un número entero entre 1 y 240." });

  const timestamp = now();
  const result = db.prepare(`UPDATE province_power_systems
    SET fuel_reserve_hours = MIN(fuel_capacity_hours, fuel_reserve_hours + ?), updated_at = ?
    WHERE province_id = ?`)
    .run(Number(fuelHours), timestamp, provinceId);
  if (result.changes !== 1)
    return reply.code(404).send({ error: "No existe una central eléctrica registrada para esa provincia." });

  const plant = db.prepare(`SELECT plant_name, fuel_reserve_hours, fuel_capacity_hours,
      condition_percent FROM province_power_systems WHERE province_id = ?`)
    .get(provinceId) as {
      plant_name: string; fuel_reserve_hours: number; fuel_capacity_hours: number; condition_percent: number;
    };
  audit(null, "province.power_refueled", { provinceId, fuelHoursAdded: fuelHours });
  return {
    ok: true,
    provinceId,
    plantName: plant.plant_name,
    fuelReserveHours: plant.fuel_reserve_hours,
    fuelCapacityHours: plant.fuel_capacity_hours,
    conditionPercent: plant.condition_percent
  };
});

app.post("/api/world/location", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  return reply.code(410).send({
    error: "Los cambios directos de ubicación están deshabilitados. Utiliza el sistema de viajes para desplazarte."
  });
});



const PHONE_MODELS = [
  { id: "basico-01", name: "Móvil Básico", tier: "Económico", apps: ["Llamadas", "Contactos", "SMS", "Ajustes"] }
];

type LocalityInfrastructureRow = ReturnType<typeof processLocalityInfrastructure>;

function getLocalityInfrastructure(provinceId: string, localityId: string): LocalityInfrastructureRow {
  return processLocalityInfrastructure(provinceId, localityId);
}

const LOCAL_ATM_LOCATIONS = [
  { provinceId: "pinar-del-rio", localityId: "pinar-del-rio-ciudad", name: "Cajero Provincial · Pinar del Río" },
  { provinceId: "artemisa", localityId: "artemisa-ciudad", name: "Cajero Provincial · Artemisa" },
  { provinceId: "la-habana", localityId: "centro-habana", name: "Cajero Banco Metropolitano · Centro Habana" },
  { provinceId: "mayabeque", localityId: "san-jose-lajas", name: "Cajero Provincial · San José de las Lajas" },
  { provinceId: "matanzas", localityId: "matanzas-ciudad", name: "Cajero Provincial · Matanzas" },
  { provinceId: "cienfuegos", localityId: "cienfuegos-ciudad", name: "Cajero Provincial · Cienfuegos" },
  { provinceId: "villa-clara", localityId: "santa-clara", name: "Cajero Provincial · Santa Clara" },
  { provinceId: "sancti-spiritus", localityId: "sancti-spiritus-ciudad", name: "Cajero Provincial · Sancti Spíritus" },
  { provinceId: "ciego-de-avila", localityId: "ciego-avila-ciudad", name: "Cajero Provincial · Ciego de Ávila" },
  { provinceId: "camaguey", localityId: "camaguey-ciudad", name: "Cajero Provincial · Camagüey" },
  { provinceId: "las-tunas", localityId: "las-tunas-ciudad", name: "Cajero Provincial · Las Tunas" },
  { provinceId: "holguin", localityId: "holguin-ciudad", name: "Cajero Provincial · Holguín" },
  { provinceId: "granma", localityId: "bayamo", name: "Cajero Provincial · Bayamo" },
  { provinceId: "santiago-de-cuba", localityId: "santiago-ciudad", name: "Cajero Provincial · Santiago de Cuba" },
  { provinceId: "guantanamo", localityId: "guantanamo-ciudad", name: "Cajero Provincial · Guantánamo" },
  { provinceId: "isla-de-la-juventud", localityId: "nueva-gerona", name: "Cajero Municipal · Nueva Gerona" }
];

function findLocalAtm(provinceId: string, localityId: string) {
  return LOCAL_ATM_LOCATIONS.find((atm) =>
    atm.provinceId === provinceId && atm.localityId === localityId
  ) ?? null;
}

function isWorldAdmin(request: { headers: Record<string, string | string[] | undefined> }): boolean {
  const expected = process.env.WORLD_ADMIN_TOKEN;
  const supplied = request.headers["x-world-admin-token"];
  if (!expected || typeof supplied !== "string") return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}
function updatePhoneBattery(characterId: string) {
  let phone = db.prepare("SELECT * FROM player_phones WHERE character_id = ?").get(characterId) as
    { character_id: string; model_id: string; battery_percent: number; last_battery_update: string; is_powered_on: number } | undefined;
  if (!phone) {
    db.prepare("INSERT INTO player_phones (character_id, model_id, battery_percent, last_battery_update, is_powered_on) VALUES (?, 'basico-01', 100, ?, 1)")
      .run(characterId, now());
    phone = db.prepare("SELECT * FROM player_phones WHERE character_id = ?").get(characterId) as typeof phone;
  }
  if (!phone) throw new Error("No se pudo inicializar el teléfono.");

  const travelStatus = refreshTravel(characterId);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(characterId) as { province_id: string; locality_id: string } | undefined;
  const atStarterHome = travelStatus.status !== "in_transit"
    && character?.province_id === "la-habana"
    && character.locality_id === "centro-habana";
  const infrastructure = character
    ? getLocalityInfrastructure(character.province_id, character.locality_id)
    : null;
  const powerAvailable = Boolean(infrastructure?.electricity_available);
  const charger = db.prepare("SELECT is_charging FROM player_phone_charging WHERE character_id = ?")
    .get(characterId) as { is_charging: number } | undefined;
  let charging = Boolean(charger?.is_charging) && Boolean(atStarterHome) && powerAvailable;

  if (charger?.is_charging && (!atStarterHome || !powerAvailable)) {
    db.prepare("UPDATE player_phone_charging SET is_charging = 0, updated_at = ? WHERE character_id = ?")
      .run(now(), characterId);
    charging = false;
  }

  const lastUpdate = new Date(phone.last_battery_update).getTime();
  const elapsedMinutes = Number.isFinite(lastUpdate)
    ? Math.max(0, (Date.now() - lastUpdate) / 60_000)
    : 0;
  const chargeEfficiency = powerAvailable
    ? Math.max(0.2, Math.min(1, Number(infrastructure?.electricity_stability_percent ?? 100) / 100))
    : 1;
  const remaining = calculateBatteryPercent(
    phone.battery_percent, elapsedMinutes, Boolean(phone.is_powered_on), charging, chargeEfficiency
  );
  const powered = remaining > 0 && phone.is_powered_on ? 1 : 0;

  if (charging && remaining >= 100) {
    charging = false;
    db.prepare("UPDATE player_phone_charging SET is_charging = 0, updated_at = ? WHERE character_id = ?")
      .run(now(), characterId);
  }

  db.prepare("UPDATE player_phones SET battery_percent = ?, last_battery_update = ?, is_powered_on = ? WHERE character_id = ?")
    .run(remaining, now(), powered, characterId);

  return {
    ...phone,
    battery_percent: remaining,
    is_powered_on: powered,
    is_charging: charging ? 1 : 0,
    can_charge: Boolean(atStarterHome) && powerAvailable && remaining < 100,
    power_available: powerAvailable,
    charge_reason: travelStatus.status === "in_transit"
      ? "No puedes cargar mientras estás viajando."
      : !atStarterHome
        ? "Por ahora solo puedes cargar en tu vivienda inicial de Centro Habana."
        : !powerAvailable
          ? "Apagón: el suministro eléctrico de tu localidad está interrumpido."
          : remaining >= 100
            ? "La batería ya está al máximo."
            : (infrastructure?.electricity_stability_percent ?? 100) < 40
              ? "Suministro muy inestable: el teléfono carga a velocidad reducida."
              : (infrastructure?.electricity_stability_percent ?? 100) < 70
                ? "Tensión variable: el cargador funciona más despacio."
                : "Cargador doméstico disponible."
  };
}

function refreshTravel(characterId: string) {
  const trip = db.prepare("SELECT * FROM player_travel WHERE character_id = ?").get(characterId) as
    { destination_province_id: string; destination_locality_id: string; departure_at: string; arrival_at: string; status: string } | undefined;
  if (!trip) return { status: "idle", departureAt: null, arrivalAt: null };

  let status = trip.status;
  if (status === "in_transit" && Date.now() >= new Date(trip.arrival_at).getTime()) {
    db.prepare("UPDATE characters SET province_id = ?, locality_id = ? WHERE id = ?")
      .run(trip.destination_province_id, trip.destination_locality_id, characterId);
    db.prepare("UPDATE player_travel SET status = 'arrived' WHERE character_id = ?").run(characterId);
    status = "arrived";
  }

  return { status, departureAt: trip.departure_at, arrivalAt: trip.arrival_at };
}

app.get("/api/phone", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const phone = updatePhoneBattery(session.character.id);
  const model = PHONE_MODELS.find(item => item.id === phone.model_id) ?? PHONE_MODELS[0];
  return {
    model,
    batteryPercent: Math.round(phone.battery_percent * 10) / 10,
    poweredOn: Boolean(phone.is_powered_on),
    apps: model.apps,
    charging: Boolean(phone.is_charging),
    canCharge: Boolean(phone.can_charge) || Boolean(phone.is_charging),
    chargeReason: phone.charge_reason,
    chargeSource: phone.is_charging ? "Cargador de la vivienda inicial" : null,
    note: phone.is_charging
      ? "Cargando: +5% por minuto apagado o +3% encendido."
      : phone.battery_percent <= 0
        ? "Sin batería. Conecta el cargador en tu vivienda inicial."
        : "La batería se consume con el paso del tiempo mientras el dispositivo está encendido."
  };
});

app.post<{ Body: { charging?: boolean } }>("/api/phone/charging", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const current = updatePhoneBattery(session.character.id);
  const enabled = Boolean(request.body?.charging);
  if (enabled && !current.can_charge && !current.is_charging) {
    return reply.code(409).send({ error: current.charge_reason });
  }

  db.prepare(`INSERT INTO player_phone_charging (character_id, is_charging, source_id, updated_at)
    VALUES (?, ?, 'starter-home', ?)
    ON CONFLICT(character_id) DO UPDATE SET
      is_charging = excluded.is_charging,
      source_id = excluded.source_id,
      updated_at = excluded.updated_at`)
    .run(session.character.id, enabled ? 1 : 0, now());

  audit(session.account.id, enabled ? "phone.charging_started" : "phone.charging_stopped");
  const updated = updatePhoneBattery(session.character.id);
  return { ok: true, charging: Boolean(updated.is_charging), batteryPercent: Math.round(updated.battery_percent * 10) / 10 };
});

app.post<{ Body: { poweredOn?: boolean } }>("/api/phone/power", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const current = updatePhoneBattery(session.character.id);
  if (request.body?.poweredOn && current.battery_percent <= 0)
    return reply.code(409).send({ error: "El teléfono no tiene batería." });
  const poweredOn = Boolean(request.body?.poweredOn);
  db.prepare("UPDATE player_phones SET is_powered_on = ?, last_battery_update = ? WHERE character_id = ?")
    .run(poweredOn ? 1 : 0, now(), session.character.id);
  audit(session.account.id, poweredOn ? "phone.powered_on" : "phone.powered_off");
  return { ok: true, poweredOn };
});

app.get("/api/travel", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const status = refreshTravel(session.character.id);
  const { findLocality } = await import("./world-data.js");
  const trip = db.prepare("SELECT destination_province_id, destination_locality_id FROM player_travel WHERE character_id = ?")
    .get(session.character.id) as { destination_province_id: string; destination_locality_id: string } | undefined;
  return { ...status, destination: trip ? findLocality(trip.destination_province_id, trip.destination_locality_id) : null };
});

app.post<{ Body: { provinceId?: string; localityId?: string } }>("/api/travel", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const active = refreshTravel(session.character.id);
  if (active.status === "in_transit") return reply.code(409).send({ error: "Ya estás viajando. Espera a llegar a tu destino." });
  const provinceId = String(request.body?.provinceId ?? "");
  const localityId = String(request.body?.localityId ?? "");
  const { findLocality } = await import("./world-data.js");
  const destination = findLocality(provinceId, localityId);
  if (!destination) return reply.code(400).send({ error: "El destino no existe." });
  const origin = db.prepare("SELECT id, province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as CharacterRow | undefined;
  if (!origin) return reply.code(404).send({ error: "Personaje no encontrado." });
  if (origin.province_id === provinceId && origin.locality_id === localityId)
    return reply.code(400).send({ error: "Ya te encuentras en ese destino." });
  const activeShift = db.prepare("SELECT 1 FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id);
  if (activeShift)
    return reply.code(409).send({ error: "Finaliza tu turno antes de iniciar un viaje." });
  // Apply any charging/consumption accumulated before departure, then disconnect the home charger.
  updatePhoneBattery(origin.id);
  const durationSeconds = getTravelDurationSeconds(origin.province_id, provinceId);
  const departure = new Date();
  const arrival = new Date(departure.getTime() + durationSeconds * 1000);
  db.prepare(`INSERT INTO player_travel (character_id, origin_province_id, origin_locality_id, destination_province_id, destination_locality_id, departure_at, arrival_at, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'in_transit')
    ON CONFLICT(character_id) DO UPDATE SET origin_province_id=excluded.origin_province_id, origin_locality_id=excluded.origin_locality_id,
    destination_province_id=excluded.destination_province_id, destination_locality_id=excluded.destination_locality_id,
    departure_at=excluded.departure_at, arrival_at=excluded.arrival_at, status='in_transit'`)
    .run(origin.id, origin.province_id, origin.locality_id, provinceId, localityId, departure.toISOString(), arrival.toISOString());
  db.prepare("UPDATE player_phone_charging SET is_charging = 0, updated_at = ? WHERE character_id = ? AND is_charging = 1")
    .run(departure.toISOString(), origin.id);
  db.prepare("DELETE FROM player_presence WHERE character_id = ?").run(origin.id);
  audit(session.account.id, "travel.started", { provinceId, localityId, durationSeconds });
  return reply.code(202).send({
    status: "in_transit", durationSeconds, departureAt: departure.toISOString(),
    arrivalAt: arrival.toISOString(), destination: destination.locality.name
  });
});
const PRESENCE_TIMEOUT_MS = 45_000;

app.post("/api/presence/heartbeat", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const timestamp = now();
  const identity = db.prepare("SELECT id FROM characters WHERE account_id = ?")
    .get(session.account.id) as { id: string } | undefined;
  if (!identity) return reply.code(404).send({ error: "Personaje no encontrado." });

  const travel = refreshTravel(identity.id);
  if (travel.status === "in_transit") {
    db.prepare("DELETE FROM player_presence WHERE character_id = ?").run(identity.id);
    return { ok: true, lastSeen: timestamp, scope: "travel" };
  }

  // Reload after refreshTravel: arrival may have changed the character's locality.
  const character = db.prepare("SELECT id, province_id, locality_id FROM characters WHERE id = ?")
    .get(identity.id) as { id: string; province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const network = getLocalityInfrastructure(character.province_id, character.locality_id);
  if (!network.internet_available) {
    db.prepare("DELETE FROM player_presence WHERE character_id = ?").run(character.id);
    return reply.code(503).send({ error: "Sin conexión a internet: la presencia multijugador está temporalmente desconectada." });
  }

  db.prepare(`INSERT INTO player_presence (character_id, province_id, locality_id, last_seen)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(character_id) DO UPDATE SET
      province_id = excluded.province_id,
      locality_id = excluded.locality_id,
      last_seen = excluded.last_seen`)
    .run(character.id, character.province_id, character.locality_id, timestamp);

  // Remove abandoned presence records so the table remains compact.
  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS * 10).toISOString();
  db.prepare("DELETE FROM player_presence WHERE last_seen < ?").run(cutoff);

  return { ok: true, lastSeen: timestamp, scope: "locality" };
});

app.get("/api/presence/locality", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit") {
    return { scope: "travel", onlineCount: 0, refreshedAt: now(), players: [] };
  }

  // refreshTravel may have completed the trip; never query with the stale
  // character snapshot attached to the original session.
  const character = db.prepare("SELECT id, province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { id: string; province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const network = getLocalityInfrastructure(character.province_id, character.locality_id);
  if (!network.internet_available) {
    return reply.code(503).send({ error: "Sin conexión a internet: no se puede actualizar la presencia de la localidad." });
  }

  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const onlineCount = db.prepare(`SELECT COUNT(*) AS count
    FROM player_presence
    WHERE province_id = ? AND locality_id = ? AND last_seen >= ?`)
    .get(character.province_id, character.locality_id, cutoff) as { count: number };
  const rows = db.prepare(`SELECT c.id, c.display_name, p.last_seen
    FROM player_presence p
    JOIN characters c ON c.id = p.character_id
    WHERE p.province_id = ? AND p.locality_id = ? AND p.last_seen >= ?
    ORDER BY p.last_seen DESC
    LIMIT 30`)
    .all(character.province_id, character.locality_id, cutoff) as
    { id: string; display_name: string; last_seen: string }[];

  return {
    scope: "locality",
    onlineCount: onlineCount.count,
    refreshedAt: now(),
    players: rows.map((player) => ({
      id: player.id,
      displayName: player.display_name,
      lastSeen: player.last_seen,
      isSelf: player.id === character.id
    }))
  };
});

// Server-sent events keep the local player list fresh without polling the
// locality endpoint from every browser every few seconds.
app.get("/api/presence/stream", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para recibir presencia en tiempo real." });

  const characterId = session.character.id;
  const response = reply.raw;
  reply.hijack();
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no"
  });
  response.write("retry: 10000\n\n");

  let closed = false;
  let updateTimer: NodeJS.Timeout | null = null;
  let pingTimer: NodeJS.Timeout | null = null;
  let lastServicesSignature = "";
  let lastAlertsSignature = "";
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (updateTimer) clearInterval(updateTimer);
    if (pingTimer) clearInterval(pingTimer);
  };
  const send = (event: string, payload: unknown) => {
    if (closed || response.destroyed || response.writableEnded) return;
    response.write("event: " + event + "\n");
    response.write("data: " + JSON.stringify(payload) + "\n\n");
  };

  const publishPresence = () => {
    if (closed || response.destroyed || response.writableEnded) return;
    try {
      const travel = refreshTravel(characterId);
      if (travel.status === "in_transit") {
        send("presence", { scope: "travel", onlineCount: 0, refreshedAt: now(), players: [] });
        return;
      }

      const character = db.prepare("SELECT id, province_id, locality_id FROM characters WHERE id = ?")
        .get(characterId) as { id: string; province_id: string; locality_id: string } | undefined;
      if (!character) {
        send("network", { available: false, reason: "Personaje no encontrado." });
        cleanup();
        response.end();
        return;
      }

      const network = getLocalityInfrastructure(character.province_id, character.locality_id);
      if (!network.internet_available) {
        send("network", {
          available: false,
          reason: network.outage_reason || "La conexión a internet de la localidad está interrumpida."
        });
        cleanup();
        response.end();
        return;
      }

      const servicesSignature = JSON.stringify({
        electricity: network.electricity_available,
        mobile: network.mobile_network_available,
        internet: network.internet_available,
        internetQuality: network.internet_quality_percent,
        gridHealth: network.grid_health_percent,
        towerHealth: network.tower_health_percent,
        backhaulHealth: network.backhaul_health_percent,
        towerBackup: network.tower_backup_percent,
        demand: network.demand_percent,
        weather: network.condition,
        temperature: network.temperature_c,
        wind: network.wind_kmh,
        rainfall: network.rainfall_mm_per_hour,
        powerFuel: network.power_fuel_reserve_hours,
        powerSupply: network.power_supply_percent,
        providerLoad: network.telecom_load_percent,
        outageReason: network.outage_reason
      });
      if (servicesSignature !== lastServicesSignature) {
        lastServicesSignature = servicesSignature;
        send("services", {
          provinceId: character.province_id,
          localityId: character.locality_id,
          refreshedAt: now()
        });
      }

      const incidentCutoff = new Date(Date.now() - 10 * 60_000).toISOString();
      const incidents = db.prepare(`SELECT id, service_type, status, completed_work,
          required_work, resolved_at
        FROM locality_service_incidents
        WHERE province_id = ? AND locality_id = ?
          AND (status = 'open' OR resolved_at >= ?)
        ORDER BY created_at DESC LIMIT 12`)
        .all(character.province_id, character.locality_id, incidentCutoff) as Array<{
          id: string; service_type: string; status: string; completed_work: number;
          required_work: number; resolved_at: string | null;
        }>;
      const alertsSignature = JSON.stringify(incidents);
      if (alertsSignature !== lastAlertsSignature) {
        lastAlertsSignature = alertsSignature;
        send("alerts", {
          provinceId: character.province_id,
          localityId: character.locality_id,
          activeCount: incidents.filter((incident) => incident.status === "open").length,
          refreshedAt: now()
        });
      }

      const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
      const onlineCount = db.prepare(`SELECT COUNT(*) AS count
        FROM player_presence WHERE province_id = ? AND locality_id = ? AND last_seen >= ?`)
        .get(character.province_id, character.locality_id, cutoff) as { count: number };
      const rows = db.prepare(`SELECT c.id, c.display_name, p.last_seen
        FROM player_presence p JOIN characters c ON c.id = p.character_id
        WHERE p.province_id = ? AND p.locality_id = ? AND p.last_seen >= ?
        ORDER BY p.last_seen DESC LIMIT 30`)
        .all(character.province_id, character.locality_id, cutoff) as
        { id: string; display_name: string; last_seen: string }[];

      send("presence", {
        scope: "locality",
        onlineCount: onlineCount.count,
        refreshedAt: now(),
        players: rows.map((player) => ({
          id: player.id,
          displayName: player.display_name,
          lastSeen: player.last_seen,
          isSelf: player.id === character.id
        }))
      });
    } catch (error) {
      request.log.error(error);
      send("network", { available: false, reason: "Se perdió la actualización de presencia." });
      cleanup();
      response.end();
    }
  };

  response.on("close", cleanup);
  updateTimer = setInterval(publishPresence, 5_000);
  pingTimer = setInterval(() => {
    if (!closed && !response.destroyed && !response.writableEnded)
      response.write(": keepalive\n\n");
  }, 15_000);
  publishPresence();
});


type WalletRow = {
  character_id: string;
  cash_cents: number;
  bank_cents: number;
  updated_at: string;
};

function ensureWallet(characterId: string): WalletRow {
  db.prepare("INSERT OR IGNORE INTO player_wallets (character_id, cash_cents, bank_cents, updated_at) VALUES (?, 0, 0, ?)")
    .run(characterId, now());
  const wallet = db.prepare("SELECT * FROM player_wallets WHERE character_id = ?")
    .get(characterId) as WalletRow | undefined;
  if (!wallet) throw new Error("No se pudo inicializar la cuenta del ciudadano.");
  return wallet;
}

type MarketStockRow = {
  province_id: string;
  locality_id: string;
  shop_id: string;
  item_id: string;
  stock: number;
  unit_price_cents: number;
  updated_at: string;
};

function ensureMarketStockRow(provinceId: string, localityId: string, productId: string): MarketStockRow {
  const product = findMarketProduct(productId);
  if (!product) throw new Error("MARKET_PRODUCT_NOT_FOUND");

  db.prepare(`INSERT OR IGNORE INTO locality_market_stock
    (province_id, locality_id, shop_id, item_id, stock, unit_price_cents, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(provinceId, localityId, product.shopId, product.id, product.startingStock, product.unitPriceCents, now());

  const row = db.prepare(`SELECT province_id, locality_id, shop_id, item_id, stock, unit_price_cents, updated_at
    FROM locality_market_stock
    WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
    .get(provinceId, localityId, product.shopId, product.id) as MarketStockRow | undefined;
  if (!row) throw new Error("No se pudo consultar el inventario de la tienda.");
  return row;
}

function getCommunicationBlock(firstCharacterId: string, secondCharacterId: string) {
  const blockedByFirst = Boolean(db.prepare(`SELECT 1 FROM player_blocks
    WHERE blocker_character_id = ? AND blocked_character_id = ?`)
    .get(firstCharacterId, secondCharacterId));
  const blockedBySecond = Boolean(db.prepare(`SELECT 1 FROM player_blocks
    WHERE blocker_character_id = ? AND blocked_character_id = ?`)
    .get(secondCharacterId, firstCharacterId));
  return { blockedByFirst, blockedBySecond, blocked: blockedByFirst || blockedBySecond };
}

app.post<{ Params: { targetId: string } }>("/api/blocks/:targetId", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const targetId = request.params.targetId;
  if (!targetId || targetId === session.character.id)
    return reply.code(400).send({ error: "No puedes bloquear a ese ciudadano." });

  const target = db.prepare("SELECT id FROM characters WHERE id = ?").get(targetId);
  if (!target) return reply.code(404).send({ error: "Ese ciudadano no existe." });

  db.prepare("INSERT OR IGNORE INTO player_blocks (blocker_character_id, blocked_character_id, created_at) VALUES (?, ?, ?)")
    .run(session.character.id, targetId, now());
  audit(session.account.id, "player.blocked", { targetCharacterId: targetId });
  return { ok: true, blocked: true };
});

app.delete<{ Params: { targetId: string } }>("/api/blocks/:targetId", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const targetId = request.params.targetId;
  db.prepare("DELETE FROM player_blocks WHERE blocker_character_id = ? AND blocked_character_id = ?")
    .run(session.character.id, targetId);
  audit(session.account.id, "player.unblocked", { targetCharacterId: targetId });
  return { ok: true, blocked: false };
});

app.get("/api/jobs", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const employment = db.prepare(`SELECT company_id, job_id, status, hired_at
    FROM player_employments WHERE character_id = ? AND status = 'active'`)
    .get(session.character.id) as { company_id: string; job_id: string; status: string; hired_at: string } | undefined;

  const applications = db.prepare(`SELECT id, company_id, job_id, message, status, applied_at, reviewed_at, review_note
    FROM job_applications
    WHERE character_id = ?
    ORDER BY applied_at DESC
    LIMIT 10`)
    .all(session.character.id) as {
      id: string; company_id: string; job_id: string; message: string; status: string;
      applied_at: string; reviewed_at: string | null; review_note: string;
    }[];

  const currentOffer = employment ? findJobOffer(employment.job_id) : null;
  const jobProgress = employment ? getJobProgressSummary(session.character.id, employment.job_id) : null;
  const travelStatus = refreshTravel(session.character.id);
  const position = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  const activeShift = db.prepare("SELECT id, started_at, job_id FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; started_at: string; job_id: string } | undefined;
  const fuelDepotLocality = position
    ? getProvinceFuelDepotLocality(position.province_id)
    : null;
  const atWorkplace = isJobWorkplaceValid(
    employment?.job_id ?? "",
    position ? { provinceId: position.province_id, localityId: position.locality_id } : null,
    fuelDepotLocality?.id ?? null
  );
  const workplaceReason = employment
    ? getJobWorkplaceInstruction(employment.job_id)
    : "Necesitas un empleo activo.";
  const elapsedShiftSeconds = activeShift
    ? Math.max(0, Math.floor((Date.now() - new Date(activeShift.started_at).getTime()) / 1000))
    : 0;
  const shiftReason = !employment
    ? "Necesitas un empleo activo."
    : activeShift
      ? "Tienes un turno en curso."
      : travelStatus.status === "in_transit"
        ? "No puedes comenzar un turno mientras viajas."
        : !atWorkplace
          ? workplaceReason
          : "Puedes comenzar tu turno.";

  return {
    companies: PUBLIC_COMPANIES.map((company) => ({
      ...company,
      jobs: company.jobs.map((job) => {
        const active = db.prepare("SELECT COUNT(*) AS count FROM player_employments WHERE company_id = ? AND job_id = ? AND status = 'active'")
          .get(company.id, job.id) as { count: number };
        const pending = db.prepare("SELECT COUNT(*) AS count FROM job_applications WHERE company_id = ? AND job_id = ? AND status = 'pending'")
          .get(company.id, job.id) as { count: number };
        return {
          ...job,
          occupiedSlots: active.count,
          pendingApplications: pending.count,
          availableSlots: Math.max(0, job.slots - active.count - pending.count)
        };
      })
    })),
    employment: employment && currentOffer ? {
      companyId: employment.company_id,
      companyName: currentOffer.company.name,
      jobId: employment.job_id,
      jobTitle: currentOffer.job.title,
      salaryCentsMonthly: currentOffer.job.salaryCentsMonthly,
      hiredAt: employment.hired_at,
      status: employment.status
    } : null,
    jobProgress,
    applications: applications.map((application) => {
      const offer = findJobOffer(application.job_id);
      return {
        id: application.id,
        companyId: application.company_id,
        companyName: offer?.company.name ?? application.company_id,
        jobId: application.job_id,
        jobTitle: offer?.job.title ?? application.job_id,
        message: application.message,
        status: application.status,
        appliedAt: application.applied_at,
        reviewedAt: application.reviewed_at,
        reviewNote: application.review_note
      };
    }),
    activeShift: activeShift ? {
      id: activeShift.id,
      startedAt: activeShift.started_at,
      elapsedSeconds: elapsedShiftSeconds,
      jobId: activeShift.job_id
    } : null,
    canStartShift: Boolean(employment) && !activeShift && travelStatus.status !== "in_transit" && Boolean(atWorkplace),
    shiftReason
  };
});


app.post<{ Params: { talentId: string } }>("/api/jobs/talents/:talentId/upgrade", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const employment = db.prepare("SELECT job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { job_id: string } | undefined;
  if (!employment) return reply.code(409).send({ error: "Necesitas un empleo activo para mejorar talentos." });

  const talent = findJobTalent(employment.job_id, request.params.talentId);
  if (!talent) return reply.code(404).send({ error: "Ese talento no pertenece a tu empleo actual." });

  const current = getJobProgressSummary(session.character.id, employment.job_id);
  if (!current) return reply.code(409).send({ error: "Este empleo todavía no tiene una rama de talentos." });
  const currentTalent = current.talents.find((item) => item.id === talent.id);
  if (talent.implemented === false)
    return reply.code(409).send({ error: "Este talento todavía no está disponible en esta versión." });
  if (!currentTalent || currentTalent.rank >= talent.maxRank)
    return reply.code(409).send({ error: "Este talento ya alcanzó su rango máximo." });
  if (!currentTalent.prerequisiteMet)
    return reply.code(409).send({ error: "Debes mejorar primero el talento requerido." });
  if (current.talentPoints < talent.pointCost)
    return reply.code(409).send({ error: "No tienes puntos de talento suficientes." });

  const timestamp = now();
  try {
    const upgrade = db.transaction(() => {
      const debit = db.prepare(`UPDATE player_job_progress
        SET talent_points = talent_points - ?, updated_at = ?
        WHERE character_id = ? AND job_id = ? AND talent_points >= ?`)
        .run(talent.pointCost, timestamp, session.character!.id, employment.job_id, talent.pointCost);
      if (debit.changes !== 1) throw new Error("NOT_ENOUGH_TALENT_POINTS");

      const upgraded = db.prepare(`INSERT INTO player_job_talents
        (character_id, job_id, talent_id, rank, updated_at)
        VALUES (?, ?, ?, 1, ?)
        ON CONFLICT(character_id, job_id, talent_id) DO UPDATE SET
          rank = player_job_talents.rank + 1,
          updated_at = excluded.updated_at
        WHERE player_job_talents.rank < ?`)
        .run(session.character!.id, employment.job_id, talent.id, timestamp, talent.maxRank);
      if (upgraded.changes !== 1) throw new Error("TALENT_ALREADY_MAX");
    });
    upgrade();
  } catch (error) {
    if (error instanceof Error && error.message === "NOT_ENOUGH_TALENT_POINTS")
      return reply.code(409).send({ error: "No tienes puntos de talento suficientes." });
    if (error instanceof Error && error.message === "TALENT_ALREADY_MAX")
      return reply.code(409).send({ error: "Este talento ya alcanzó su rango máximo." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo mejorar el talento." });
  }

  audit(session.account.id, "job.talent_upgraded", { jobId: employment.job_id, talentId: talent.id });
  return { ok: true, jobProgress: getJobProgressSummary(session.character.id, employment.job_id) };
});

app.post<{ Body: {
  fuelHours?: number;
  idempotencyKey?: string;
}> }>("/api/jobs/fuel-delivery", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para realizar una entrega." });

  const fuelHours = request.body?.fuelHours;
  const idempotencyKey = String(request.body?.idempotencyKey ?? "").trim();
  if (!Number.isSafeInteger(fuelHours) || Number(fuelHours) < 1 || Number(fuelHours) > 24)
    return reply.code(400).send({ error: "La carga debe ser de 1 a 24 horas de reserva." });
  if (idempotencyKey.length < 8 || idempotencyKey.length > 120)
    return reply.code(400).send({ error: "La clave de operación no es válida." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes entregar combustible mientras estás viajando." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character)
    return reply.code(404).send({ error: "Personaje no encontrado." });

  const depotLocality = getProvinceFuelDepotLocality(character.province_id);
  if (!depotLocality || character.locality_id !== depotLocality.id) {
    return reply.code(409).send({
      error: "Debes estar en " + (depotLocality?.name ?? "el depósito de la capital")
        + " para cargar y entregar combustible."
    });
  }

  const previous = db.prepare(`SELECT id, character_id, province_id, fuel_hours, delivered_at
    FROM province_fuel_deliveries WHERE idempotency_key = ?`)
    .get(idempotencyKey) as {
      id: string; character_id: string; province_id: string; fuel_hours: number; delivered_at: string;
    } | undefined;
  if (previous) {
    if (previous.character_id !== session.character.id)
      return reply.code(409).send({ error: "La clave de operación ya fue utilizada." });
    return {
      ok: true,
      duplicate: true,
      deliveryId: previous.id,
      provinceId: previous.province_id,
      fuelHoursDelivered: previous.fuel_hours,
      deliveredAt: previous.delivered_at
    };
  }

  const employment = db.prepare("SELECT job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { job_id: string } | undefined;
  if (employment?.job_id !== "transportista-combustible")
    return reply.code(403).send({ error: "Necesitas el empleo de transportista de combustible." });

  const shift = db.prepare("SELECT id, job_id, started_at, status FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; job_id: string; started_at: string; status: string } | undefined;
  if (!shift || shift.job_id !== employment.job_id)
    return reply.code(409).send({ error: "Debes comenzar un turno de logística energética." });
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000));
  if (elapsedSeconds < 60)
    return reply.code(409).send({ error: "Completa al menos un minuto de turno antes de entregar combustible." });

  const deliveryId = randomUUID();
  const deliveredAt = now();
  let delivery: { fuelHours: number; depotStockHours: number; plantReserveHours: number };

  try {
    const deliver = db.transaction(() => {
      const currentShift = db.prepare(`SELECT id, job_id, status FROM player_work_shifts
        WHERE id = ? AND character_id = ?`)
        .get(shift.id, session.character!.id) as { id: string; job_id: string; status: string } | undefined;
      if (!currentShift || currentShift.status !== "active" || currentShift.job_id !== employment.job_id)
        throw new Error("FUEL_SHIFT_NOT_ACTIVE");
      const usedShift = db.prepare("SELECT 1 FROM province_fuel_deliveries WHERE shift_id = ?")
        .get(shift.id);
      if (usedShift) throw new Error("FUEL_SHIFT_ALREADY_USED");

      const depot = db.prepare("SELECT stock_hours FROM province_fuel_depots WHERE province_id = ?")
        .get(character.province_id) as { stock_hours: number } | undefined;
      const plant = db.prepare("SELECT fuel_reserve_hours, fuel_capacity_hours FROM province_power_systems WHERE province_id = ?")
        .get(character.province_id) as { fuel_reserve_hours: number; fuel_capacity_hours: number } | undefined;
      if (!depot || !plant) throw new Error("FUEL_LOGISTICS_UNAVAILABLE");

      const calculated = calculateFuelDelivery(
        Number(fuelHours), depot.stock_hours, plant.fuel_reserve_hours, plant.fuel_capacity_hours
      );
      if (calculated.deliveredHours <= 0) {
        if (depot.stock_hours <= 0) throw new Error("FUEL_DEPOT_EMPTY");
        throw new Error("POWER_PLANT_FULL");
      }

      db.prepare(`UPDATE province_fuel_depots SET stock_hours = ?, updated_at = ?
        WHERE province_id = ?`)
        .run(calculated.depotStockAfterHours, deliveredAt, character.province_id);
      db.prepare(`UPDATE province_power_systems SET fuel_reserve_hours = ?, updated_at = ?
        WHERE province_id = ?`)
        .run(calculated.plantReserveAfterHours, deliveredAt, character.province_id);
      db.prepare(`INSERT INTO province_fuel_deliveries
        (id, idempotency_key, shift_id, character_id, province_id, fuel_hours, delivered_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(deliveryId, idempotencyKey, shift.id, session.character!.id,
          character.province_id, calculated.deliveredHours, deliveredAt);

      return {
        fuelHours: calculated.deliveredHours,
        depotStockHours: calculated.depotStockAfterHours,
        plantReserveHours: calculated.plantReserveAfterHours
      };
    });
    delivery = deliver();
  } catch (error) {
    if (error instanceof Error && error.message === "FUEL_SHIFT_NOT_ACTIVE")
      return reply.code(409).send({ error: "Tu turno de logística ya no está activo." });
    if (error instanceof Error && error.message === "FUEL_SHIFT_ALREADY_USED")
      return reply.code(409).send({ error: "Ya realizaste una entrega durante este turno. Comienza otro turno para volver a transportar." });
    if (error instanceof Error && error.message === "FUEL_DEPOT_EMPTY")
      return reply.code(409).send({ error: "El depósito provincial se quedó sin combustible." });
    if (error instanceof Error && error.message === "POWER_PLANT_FULL")
      return reply.code(409).send({ error: "La reserva de combustible de la central está completa." });
    if (error instanceof Error && error.message === "FUEL_LOGISTICS_UNAVAILABLE")
      return reply.code(503).send({ error: "La logística energética provincial no está disponible." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar la entrega de combustible." });
  }

  audit(session.account.id, "province.fuel_delivered", {
    deliveryId, provinceId: character.province_id, fuelHours: delivery.fuelHours, shiftId: shift.id
  });
  return {
    ok: true,
    duplicate: false,
    deliveryId,
    provinceId: character.province_id,
    fuelHoursDelivered: delivery.fuelHours,
    depotStockHours: delivery.depotStockHours,
    plantReserveHours: delivery.plantReserveHours,
    deliveredAt
  };
});

app.get("/api/jobs/tasks", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const employment = db.prepare("SELECT company_id, job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { company_id: string; job_id: string } | undefined;
  const shift = db.prepare("SELECT id, job_id, started_at FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; job_id: string; started_at: string } | undefined;
  const shiftElapsedSeconds = shift
    ? Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000))
    : 0;
  const repairTalentId = employment?.job_id === "operario-electrico"
    ? "reparacion-eficiente"
    : employment?.job_id === "tecnico-telecom" ? "reparacion-red" : "";
  const repairRank = repairTalentId
    ? Number((db.prepare(`SELECT rank FROM player_job_talents
        WHERE character_id = ? AND job_id = ? AND talent_id = ?`)
        .get(session.character.id, employment!.job_id, repairTalentId) as { rank: number } | undefined)?.rank ?? 0)
    : 0;
  const workPoints = 1 + repairRank;
  const powerFuel = db.prepare(`SELECT fuel_reserve_hours FROM province_power_systems WHERE province_id = ?`)
    .get(character.province_id) as { fuel_reserve_hours: number } | undefined;

  const maintenanceServiceType = employment?.job_id === "operario-electrico" ? "electricity"
    : employment?.job_id === "tecnico-telecom" ? "mobile_network" : null;
  const alreadyMaintained = shift
    ? Boolean(db.prepare("SELECT 1 FROM player_infrastructure_maintenance WHERE shift_id = ?")
        .get(shift.id))
    : false;
  const alreadyWorkedThisShift = shift
    ? Boolean(db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?")
        .get(shift.id))
    : false;
  const maintenanceIncidentOpen = maintenanceServiceType
    ? Boolean(db.prepare(`SELECT 1 FROM locality_service_incidents
        WHERE province_id = ? AND locality_id = ? AND service_type = ? AND status = 'open'`)
        .get(character.province_id, character.locality_id, maintenanceServiceType))
    : false;
  const canPerformMaintenance = Boolean(maintenanceServiceType && shift
    && shift.job_id === employment?.job_id && shiftElapsedSeconds >= 60
    && travel.status !== "in_transit" && !alreadyMaintained
    && !alreadyWorkedThisShift && !maintenanceIncidentOpen);
  const maintenanceReason = !maintenanceServiceType
    ? "El mantenimiento preventivo está reservado a operarios eléctricos y técnicos de telecomunicaciones."
    : travel.status === "in_transit"
      ? "No puedes hacer mantenimiento mientras viajas."
      : !shift || shift.job_id !== employment?.job_id
        ? "Comienza un turno de tu especialidad para realizar mantenimiento."
        : shiftElapsedSeconds < 60
          ? "Completa al menos un minuto de turno."
          : alreadyMaintained
            ? "Ya realizaste mantenimiento preventivo durante este turno."
            : alreadyWorkedThisShift
              ? "Ya aportaste trabajo durante este turno. Comienza otro para volver a ayudar."
              : maintenanceIncidentOpen
                ? "Hay una avería abierta de tu especialidad. Atiende primero la reparación."
                : "Puedes realizar mantenimiento preventivo en esta localidad.";

  const rows = db.prepare(`SELECT id, province_id, locality_id, service_type, title, description,
      required_work, completed_work, status, created_at
    FROM locality_service_incidents
    WHERE province_id = ? AND locality_id = ? AND status = 'open'
    ORDER BY created_at ASC`)
    .all(character.province_id, character.locality_id) as {
      id: string; province_id: string; locality_id: string; service_type: string;
      title: string; description: string; required_work: number; completed_work: number;
      status: string; created_at: string;
    }[];

  return {
    locality: { provinceId: character.province_id, localityId: character.locality_id },
    inTransit: travel.status === "in_transit",
    employment: employment ? { jobId: employment.job_id, companyId: employment.company_id } : null,
    activeShiftId: shift?.id ?? null,
    maintenance: {
      eligible: Boolean(maintenanceServiceType),
      serviceType: maintenanceServiceType,
      canMaintain: canPerformMaintenance,
      workPoints,
      reason: maintenanceReason
    },
    tasks: rows.map((incident) => {
      const expectedService = employment?.job_id === "operario-electrico" ? "electricity"
        : employment?.job_id === "tecnico-telecom" ? "mobile_network" : null;
      const matchingJob = expectedService === incident.service_type;
      const generationFuelBlocked = incident.service_type === "electricity"
        && (powerFuel?.fuel_reserve_hours ?? 0) <= 0;
      const contributed = shift
        ? Boolean(db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?")
            .get(shift.id))
        : false;
      const canContribute = Boolean(shift) && matchingJob && !generationFuelBlocked && !contributed
        && shiftElapsedSeconds >= 60 && travel.status !== "in_transit";
      const reason = travel.status === "in_transit"
        ? "No puedes trabajar mientras viajas."
        : !employment
          ? "Necesitas un empleo activo."
          : !matchingJob
            ? "Tu puesto no está asignado a esta reparación."
            : generationFuelBlocked
              ? "La central está sin combustible. La reposición debe llegar antes de reactivar el suministro."
              : !shift
                ? "Comienza un turno para aportar trabajo."
                : contributed
                  ? "Ya has contribuido durante este turno."
                  : shiftElapsedSeconds < 60
                    ? "Completa al menos un minuto de turno para aportar."
                    : "Puedes aportar " + workPoints + " punto(s) de trabajo.";
      return {
        id: incident.id,
        serviceType: incident.service_type,
        title: incident.title,
        description: incident.description,
        completedWork: incident.completed_work,
        requiredWork: incident.required_work,
        workPoints,
        progressPercent: Math.min(100, Math.round(incident.completed_work / incident.required_work * 100)),
        status: incident.status,
        createdAt: incident.created_at,
        canContribute,
        reason
      };
    })
  };
});

app.post("/api/jobs/maintenance", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes hacer mantenimiento mientras viajas." });

  const employment = db.prepare("SELECT job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { job_id: string } | undefined;
  const serviceType = employment?.job_id === "operario-electrico" ? "electricity"
    : employment?.job_id === "tecnico-telecom" ? "mobile_network" : null;
  if (!serviceType)
    return reply.code(403).send({ error: "Tu empleo no permite mantenimiento de infraestructura." });

  const shift = db.prepare("SELECT id, job_id, started_at, status FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; job_id: string; started_at: string; status: string } | undefined;
  if (!shift || shift.job_id !== employment.job_id)
    return reply.code(409).send({ error: "Debes tener un turno activo de tu especialidad." });
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000));
  if (elapsedSeconds < 60)
    return reply.code(409).send({ error: "Completa al menos un minuto de turno antes de mantener la red." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character)
    return reply.code(404).send({ error: "Personaje no encontrado." });

  const repairTalentId = employment.job_id === "operario-electrico"
    ? "reparacion-eficiente" : "reparacion-red";
  const repairRank = Number((db.prepare(`SELECT rank FROM player_job_talents
    WHERE character_id = ? AND job_id = ? AND talent_id = ?`)
    .get(session.character.id, employment.job_id, repairTalentId) as { rank: number } | undefined)?.rank ?? 0);
  const workPoints = 1 + repairRank;
  const contributionId = randomUUID();
  const createdAt = now();

  try {
    const maintain = db.transaction(() => {
      const currentShift = db.prepare(`SELECT id, job_id, status FROM player_work_shifts
        WHERE id = ? AND character_id = ?`)
        .get(shift.id, session.character!.id) as { id: string; job_id: string; status: string } | undefined;
      if (!currentShift || currentShift.status !== "active" || currentShift.job_id !== employment.job_id)
        throw new Error("MAINTENANCE_SHIFT_NOT_ACTIVE");
      if (db.prepare("SELECT 1 FROM player_infrastructure_maintenance WHERE shift_id = ?").get(shift.id))
        throw new Error("MAINTENANCE_SHIFT_ALREADY_USED");
      if (db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?").get(shift.id))
        throw new Error("MAINTENANCE_SHIFT_ALREADY_WORKED");
      if (db.prepare(`SELECT 1 FROM locality_service_incidents
        WHERE province_id = ? AND locality_id = ? AND service_type = ? AND status = 'open'`)
        .get(character.province_id, character.locality_id, serviceType))
        throw new Error("MAINTENANCE_INCIDENT_OPEN");

      const result = applyPreventiveInfrastructureMaintenance(
        character.province_id, character.locality_id, serviceType, workPoints, createdAt
      );
      db.prepare(`INSERT INTO player_infrastructure_maintenance
        (id, shift_id, character_id, province_id, locality_id, service_type, work_points, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(contributionId, shift.id, session.character!.id, character.province_id,
          character.locality_id, serviceType, result.workPoints, createdAt);
      return result;
    });

    const result = maintain();
    audit(session.account.id, "world.preventive_maintenance_completed", {
      contributionId, shiftId: shift.id, serviceType, workPoints: result.workPoints,
      provinceId: character.province_id, localityId: character.locality_id
    });
    const services = getLocalityInfrastructure(character.province_id, character.locality_id);
    return {
      ok: true,
      contributionId,
      serviceType,
      workPoints: result.workPoints,
      localBoostPercent: result.localBoostPercent,
      regionalBoostPercent: result.regionalBoostPercent,
      gridHealthPercent: services.grid_health_percent,
      electricityStabilityPercent: services.electricity_stability_percent,
      towerHealthPercent: services.tower_health_percent,
      backhaulHealthPercent: services.backhaul_health_percent
    };
  } catch (error) {
    if (error instanceof Error && error.message === "MAINTENANCE_SHIFT_NOT_ACTIVE")
      return reply.code(409).send({ error: "Tu turno ya no está activo." });
    if (error instanceof Error && error.message === "MAINTENANCE_SHIFT_ALREADY_USED")
      return reply.code(409).send({ error: "Ya realizaste mantenimiento preventivo durante este turno." });
    if (error instanceof Error && error.message === "MAINTENANCE_SHIFT_ALREADY_WORKED")
      return reply.code(409).send({ error: "Ya aportaste trabajo durante este turno. Comienza otro para volver a ayudar." });
    if (error instanceof Error && error.message === "MAINTENANCE_INCIDENT_OPEN")
      return reply.code(409).send({ error: "Existe una avería abierta. Utiliza primero la tarea de reparación." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar el mantenimiento preventivo." });
  }
});

app.post<{ Params: { incidentId: string } }>("/api/jobs/tasks/:incidentId/work", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const incidentId = request.params.incidentId;
  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes aportar trabajo mientras estás viajando." });

  const employment = db.prepare("SELECT company_id, job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { company_id: string; job_id: string } | undefined;
  if (!employment) return reply.code(409).send({ error: "Necesitas un empleo activo para reparar servicios." });

  const shift = db.prepare("SELECT id, started_at, job_id, status FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; started_at: string; job_id: string; status: string } | undefined;
  if (!shift) return reply.code(409).send({ error: "Debes tener un turno activo para aportar trabajo." });
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000));
  if (elapsedSeconds < 60)
    return reply.code(409).send({ error: "Debes completar al menos un minuto de turno antes de aportar trabajo." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const expectedService = employment.job_id === "operario-electrico" ? "electricity"
    : employment.job_id === "tecnico-telecom" ? "mobile_network" : null;
  if (!expectedService)
    return reply.code(403).send({ error: "Tu puesto actual no está habilitado para reparar estos servicios." });

  const contributionId = randomUUID();
  const createdAt = now();
  let result: { completedWork: number; requiredWork: number; workPoints: number; resolved: boolean; serviceType: string };

  try {
    const contribute = db.transaction(() => {
      const activeShift = db.prepare("SELECT id, job_id, status FROM player_work_shifts WHERE id = ? AND character_id = ?")
        .get(shift.id, session.character!.id) as { id: string; job_id: string; status: string } | undefined;
      if (!activeShift || activeShift.status !== "active" || activeShift.job_id !== employment.job_id)
        throw new Error("SHIFT_NOT_ACTIVE");

      const duplicate = db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?")
        .get(shift.id);
      if (duplicate) throw new Error("SHIFT_ALREADY_CONTRIBUTED");

      const incident = db.prepare(`SELECT id, province_id, locality_id, service_type,
          required_work, completed_work, status
        FROM locality_service_incidents WHERE id = ?`)
        .get(incidentId) as {
          id: string; province_id: string; locality_id: string; service_type: string;
          required_work: number; completed_work: number; status: string;
        } | undefined;
      if (!incident || incident.status !== "open") throw new Error("INCIDENT_NOT_OPEN");
      if (incident.province_id !== character.province_id || incident.locality_id !== character.locality_id)
        throw new Error("INCIDENT_DIFFERENT_LOCALITY");
      if (incident.service_type !== expectedService)
        throw new Error("JOB_NOT_QUALIFIED");
      if (incident.service_type === "electricity") {
        const plant = db.prepare("SELECT fuel_reserve_hours FROM province_power_systems WHERE province_id = ?")
          .get(incident.province_id) as { fuel_reserve_hours: number } | undefined;
        if (!plant || plant.fuel_reserve_hours <= 0)
          throw new Error("GENERATION_NEEDS_FUEL");
      }

      const repairTalentId = employment.job_id === "operario-electrico"
        ? "reparacion-eficiente"
        : employment.job_id === "tecnico-telecom" ? "reparacion-red" : "";
      const repairRank = repairTalentId
        ? Number((db.prepare(`SELECT rank FROM player_job_talents
            WHERE character_id = ? AND job_id = ? AND talent_id = ?`)
            .get(session.character!.id, employment.job_id, repairTalentId) as { rank: number } | undefined)?.rank ?? 0)
        : 0;
      const workPoints = 1 + repairRank;

      db.prepare(`INSERT INTO player_work_contributions
        (id, shift_id, incident_id, character_id, work_points, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(contributionId, shift.id, incident.id, session.character!.id, workPoints, createdAt);

      db.prepare(`UPDATE locality_service_incidents
        SET completed_work = MIN(required_work, completed_work + ?)
        WHERE id = ? AND status = 'open'`)
        .run(workPoints, incident.id);

      const updated = db.prepare("SELECT completed_work, required_work, service_type FROM locality_service_incidents WHERE id = ?")
        .get(incident.id) as { completed_work: number; required_work: number; service_type: string };
      let resolved = false;
      if (updated.completed_work >= updated.required_work) {
        const resolution = db.prepare("UPDATE locality_service_incidents SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'")
          .run(createdAt, incident.id);
        if (resolution.changes === 1) {
          const services = getLocalityInfrastructure(incident.province_id, incident.locality_id);
          applyInfrastructureRepair(incident.province_id, incident.locality_id,
            updated.service_type as "electricity" | "mobile_network", createdAt);
          const cleanedReason = (db.prepare("SELECT outage_reason FROM locality_infrastructure WHERE province_id = ? AND locality_id = ?")
            .get(incident.province_id, incident.locality_id) as { outage_reason: string } | undefined)?.outage_reason ?? "";
          if (updated.service_type === "electricity") {
            db.prepare("UPDATE locality_infrastructure SET electricity_available = 1, outage_reason = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
              .run(Boolean(services.mobile_network_available) ? "" : cleanedReason, createdAt, incident.province_id, incident.locality_id);
          } else {
            db.prepare("UPDATE locality_infrastructure SET mobile_network_available = 1, outage_reason = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
              .run(Boolean(services.electricity_available) ? "" : cleanedReason, createdAt, incident.province_id, incident.locality_id);
          }
          resolved = true;
        }
      }
      return {
        completedWork: updated.completed_work,
        requiredWork: updated.required_work,
        workPoints,
        resolved,
        serviceType: updated.service_type
      };
    });
    result = contribute();
  } catch (error) {
    if (error instanceof Error && error.message === "SHIFT_NOT_ACTIVE")
      return reply.code(409).send({ error: "Tu turno ya no está activo." });
    if (error instanceof Error && error.message === "SHIFT_ALREADY_CONTRIBUTED")
      return reply.code(409).send({ error: "Ya aportaste trabajo durante este turno. Finalízalo y comienza otro para volver a ayudar." });
    if (error instanceof Error && error.message === "INCIDENT_NOT_OPEN")
      return reply.code(409).send({ error: "Esta incidencia ya fue resuelta o no está disponible." });
    if (error instanceof Error && error.message === "INCIDENT_DIFFERENT_LOCALITY")
      return reply.code(409).send({ error: "Debes estar en la misma localidad donde ocurrió la avería." });
    if (error instanceof Error && error.message === "GENERATION_NEEDS_FUEL")
      return reply.code(409).send({ error: "La central provincial sigue sin combustible. Primero debe completarse una reposición." });
    if (error instanceof Error && error.message === "JOB_NOT_QUALIFIED")
      return reply.code(403).send({ error: "Tu empleo no está autorizado para reparar este servicio." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar tu contribución." });
  }

  audit(session.account.id, "world.service_work_contributed", {
    incidentId, contributionId, completedWork: result.completedWork, requiredWork: result.requiredWork,
    workPoints: result.workPoints, resolved: result.resolved, serviceType: result.serviceType
  });
  return {
    ok: true,
    incidentId,
    contributionId,
    completedWork: result.completedWork,
    requiredWork: result.requiredWork,
    workPoints: result.workPoints,
    resolved: result.resolved,
    serviceType: result.serviceType
  };
});

app.post<{ Body: { jobId?: string; message?: string } }>("/api/jobs/apply", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const jobId = String(request.body?.jobId ?? "").trim();
  const message = typeof request.body?.message === "string" ? request.body.message.trim() : "";
  const offer = findJobOffer(jobId);
  if (!offer) return reply.code(404).send({ error: "La oferta de empleo no existe." });
  if (message.length > 300)
    return reply.code(400).send({ error: "La presentación no puede superar 300 caracteres." });

  const employed = db.prepare("SELECT 1 FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id);
  if (employed) return reply.code(409).send({ error: "Ya tienes un empleo activo. Renuncia antes de solicitar otro." });

  const pendingApplication = db.prepare("SELECT 1 FROM job_applications WHERE character_id = ? AND status = 'pending'")
    .get(session.character.id);
  if (pendingApplication)
    return reply.code(409).send({ error: "Ya tienes una solicitud pendiente de revisión." });

  const active = db.prepare("SELECT COUNT(*) AS count FROM player_employments WHERE company_id = ? AND job_id = ? AND status = 'active'")
    .get(offer.company.id, jobId) as { count: number };
  const pending = db.prepare("SELECT COUNT(*) AS count FROM job_applications WHERE company_id = ? AND job_id = ? AND status = 'pending'")
    .get(offer.company.id, jobId) as { count: number };
  if (active.count + pending.count >= offer.job.slots)
    return reply.code(409).send({ error: "Esta oferta ya no tiene plazas disponibles." });

  const applicationId = randomUUID();
  const appliedAt = now();
  db.prepare(`INSERT INTO job_applications
    (id, character_id, company_id, job_id, message, status, applied_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?)`)
    .run(applicationId, session.character.id, offer.company.id, jobId, message, appliedAt);

  audit(session.account.id, "job.application_submitted", { applicationId, companyId: offer.company.id, jobId });
  return reply.code(201).send({
    ok: true, applicationId, status: "pending",
    company: offer.company.name, job: offer.job.title, appliedAt
  });
});

app.post<{ Body: { applicationId?: string; decision?: string; note?: string } }>("/api/admin/jobs/review", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Revisión administrativa de empleos no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const applicationId = String(request.body?.applicationId ?? "").trim();
  const decision = String(request.body?.decision ?? "");
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "";
  if (!applicationId) return reply.code(400).send({ error: "Debes indicar la solicitud." });
  if (decision !== "approve" && decision !== "reject")
    return reply.code(400).send({ error: "La decisión debe ser approve o reject." });
  if (note.length > 200) return reply.code(400).send({ error: "La nota no puede superar 200 caracteres." });

  const application = db.prepare("SELECT * FROM job_applications WHERE id = ?")
    .get(applicationId) as {
      id: string; character_id: string; company_id: string; job_id: string; status: string;
    } | undefined;
  if (!application) return reply.code(404).send({ error: "La solicitud no existe." });
  if (application.status !== "pending")
    return reply.code(409).send({ error: "Esta solicitud ya fue revisada." });

  const offer = findJobOffer(application.job_id);
  if (!offer) return reply.code(409).send({ error: "La oferta asociada ya no está disponible." });

  const reviewedAt = now();
  try {
    const review = db.transaction(() => {
      const current = db.prepare("SELECT status FROM job_applications WHERE id = ?")
        .get(applicationId) as { status: string } | undefined;
      if (!current || current.status !== "pending") throw new Error("APPLICATION_ALREADY_REVIEWED");

      if (decision === "approve") {
        const existingJob = db.prepare("SELECT 1 FROM player_employments WHERE character_id = ? AND status = 'active'")
          .get(application.character_id);
        if (existingJob) throw new Error("CHARACTER_ALREADY_EMPLOYED");

        const active = db.prepare("SELECT COUNT(*) AS count FROM player_employments WHERE company_id = ? AND job_id = ? AND status = 'active'")
          .get(application.company_id, application.job_id) as { count: number };
        if (active.count >= offer.job.slots) throw new Error("NO_JOB_SLOTS");

        db.prepare(`INSERT INTO player_employments (character_id, company_id, job_id, status, hired_at)
          VALUES (?, ?, ?, 'active', ?)
          ON CONFLICT(character_id) DO UPDATE SET
            company_id = excluded.company_id,
            job_id = excluded.job_id,
            status = 'active',
            hired_at = excluded.hired_at,
            terminated_at = NULL`)
          .run(application.character_id, application.company_id, application.job_id, reviewedAt);
      }

      db.prepare("UPDATE job_applications SET status = ?, reviewed_at = ?, review_note = ? WHERE id = ?")
        .run(decision === "approve" ? "approved" : "rejected", reviewedAt, note, applicationId);
    });
    review();
  } catch (error) {
    if (error instanceof Error && error.message === "APPLICATION_ALREADY_REVIEWED")
      return reply.code(409).send({ error: "Esta solicitud ya fue revisada." });
    if (error instanceof Error && error.message === "CHARACTER_ALREADY_EMPLOYED")
      return reply.code(409).send({ error: "El ciudadano ya tiene un empleo activo." });
    if (error instanceof Error && error.message === "NO_JOB_SLOTS")
      return reply.code(409).send({ error: "No quedan plazas para esta oferta." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo revisar la solicitud." });
  }

  audit(null, "job.application_reviewed", { applicationId, decision, note });
  return { ok: true, applicationId, status: decision === "approve" ? "approved" : "rejected", reviewedAt };
});

app.post("/api/jobs/shift/start", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const employment = db.prepare("SELECT company_id, job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { company_id: string; job_id: string } | undefined;
  if (!employment) return reply.code(409).send({ error: "Necesitas un empleo activo para comenzar un turno." });

  const travelStatus = refreshTravel(session.character.id);
  if (travelStatus.status === "in_transit")
    return reply.code(409).send({ error: "No puedes trabajar mientras estás viajando." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  const fuelDepotLocality = character
    ? getProvinceFuelDepotLocality(character.province_id)
    : null;
  const atWorkplace = isJobWorkplaceValid(
    employment.job_id,
    character ? { provinceId: character.province_id, localityId: character.locality_id } : null,
    fuelDepotLocality?.id ?? null
  );
  if (!atWorkplace)
    return reply.code(409).send({ error: getJobWorkplaceInstruction(employment.job_id) });

  const existing = db.prepare("SELECT id FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id);
  if (existing) return reply.code(409).send({ error: "Ya tienes un turno en curso." });

  const shiftId = randomUUID();
  const startedAt = now();
  try {
    db.prepare(`INSERT INTO player_work_shifts
      (id, character_id, company_id, job_id, started_at, status)
      VALUES (?, ?, ?, ?, ?, 'active')`)
      .run(shiftId, session.character.id, employment.company_id, employment.job_id, startedAt);
  } catch (error) {
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo iniciar el turno. Comprueba si ya tienes uno activo." });
  }

  audit(session.account.id, "job.shift_started", { shiftId, jobId: employment.job_id });
  return reply.code(201).send({ ok: true, shiftId, startedAt, status: "active" });
});

app.post("/api/jobs/shift/end", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const shift = db.prepare("SELECT id, company_id, job_id, started_at FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; company_id: string; job_id: string; started_at: string } | undefined;
  if (!shift) return reply.code(409).send({ error: "No tienes un turno activo que puedas finalizar." });

  const startedAtMs = new Date(shift.started_at).getTime();
  const elapsedSeconds = Number.isFinite(startedAtMs)
    ? Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000))
    : 0;
  if (elapsedSeconds < 60)
    return reply.code(409).send({ error: "El turno debe durar al menos un minuto para registrar una hora de trabajo." });

  const offer = findJobOffer(shift.job_id);
  if (!offer) return reply.code(409).send({ error: "No se encontró la oferta vinculada al turno." });
  const creditedHours = Math.min(8, Math.floor(elapsedSeconds / 60));
  const hourlyRateCents = Math.floor(offer.job.salaryCentsMonthly / 160);
  const basePaidCents = hourlyRateCents * creditedHours;
  const productivityRank = shift.job_id === "mecanico-transporte"
    ? Number((db.prepare(`SELECT rank FROM player_job_talents
        WHERE character_id = ? AND job_id = ? AND talent_id = 'productividad-taller'`)
        .get(session.character.id, shift.job_id) as { rank: number } | undefined)?.rank ?? 0)
    : 0;
  const paidCents = Math.floor(basePaidCents * (1 + Math.min(3, productivityRank) * 0.03));
  const endedAt = now();
  const transactionId = randomUUID();
  const idempotencyKey = "wage:" + shift.id;

  let progressionAward = { experienceGained: 0, totalExperienceXp: 0, level: 1, talentPointsGained: 0 };
  try {
    const completeShift = db.transaction(() => {
      const current = db.prepare("SELECT status FROM player_work_shifts WHERE id = ? AND character_id = ?")
        .get(shift.id, session.character!.id) as { status: string } | undefined;
      if (!current || current.status !== "active") throw new Error("SHIFT_ALREADY_COMPLETED");

      const wallet = ensureWallet(session.character!.id);
      db.prepare("UPDATE player_wallets SET bank_cents = bank_cents + ?, updated_at = ? WHERE character_id = ?")
        .run(paidCents, endedAt, session.character!.id);

      db.prepare(`INSERT INTO economy_transactions
        (id, idempotency_key, kind, sender_character_id, recipient_character_id, amount_cents, note, created_at)
        VALUES (?, ?, 'grant', NULL, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, session.character!.id, paidCents,
          "Nómina · " + offer.job.title + " · " + creditedHours + " hora(s)", endedAt);

      db.prepare(`UPDATE player_work_shifts SET
        ended_at = ?, duration_seconds = ?, paid_cents = ?, status = 'completed'
        WHERE id = ? AND character_id = ? AND status = 'active'`)
        .run(endedAt, elapsedSeconds, paidCents, shift.id, session.character!.id);

      db.prepare(`INSERT OR IGNORE INTO player_job_progress
        (character_id, job_id, experience_xp, talent_points, updated_at)
        VALUES (?, ?, 0, 0, ?)`)
        .run(session.character!.id, shift.job_id, endedAt);
      const progress = db.prepare(`SELECT experience_xp FROM player_job_progress
        WHERE character_id = ? AND job_id = ?`)
        .get(session.character!.id, shift.job_id) as { experience_xp: number };
      const experienceGained = creditedHours * 25;
      const award = calculateJobProgressAward(progress.experience_xp, experienceGained);
      db.prepare(`UPDATE player_job_progress
        SET experience_xp = ?, talent_points = talent_points + ?, updated_at = ?
        WHERE character_id = ? AND job_id = ?`)
        .run(award.xp, award.talentPointsGained, endedAt, session.character!.id, shift.job_id);
      progressionAward = {
        experienceGained,
        totalExperienceXp: award.xp,
        level: award.level,
        talentPointsGained: award.talentPointsGained
      };
    });
    completeShift();
  } catch (error) {
    if (error instanceof Error && error.message === "SHIFT_ALREADY_COMPLETED")
      return reply.code(409).send({ error: "Este turno ya fue finalizado." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo cerrar el turno ni registrar la nómina." });
  }

  audit(session.account.id, "job.shift_completed", { shiftId: shift.id, creditedHours, paidCents, progressionAward });
  return {
    ok: true,
    shiftId: shift.id,
    elapsedSeconds,
    creditedHours,
    paidCents,
    progressionAward,
    endedAt
  };
});

app.post("/api/jobs/quit", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const activeShift = db.prepare("SELECT 1 FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id);
  if (activeShift)
    return reply.code(409).send({ error: "Finaliza tu turno antes de renunciar." });

  const result = db.prepare("UPDATE player_employments SET status = 'terminated', terminated_at = ? WHERE character_id = ? AND status = 'active'")
    .run(now(), session.character.id);
  if (result.changes !== 1)
    return reply.code(409).send({ error: "No tienes un empleo activo del que puedas renunciar." });

  audit(session.account.id, "job.employment_terminated");
  return { ok: true, status: "terminated" };
});

app.get("/api/inventory", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const rows = db.prepare(`SELECT item_id, quantity, updated_at
    FROM player_inventory
    WHERE character_id = ? AND quantity > 0
    ORDER BY item_id`)
    .all(session.character.id) as { item_id: string; quantity: number; updated_at: string }[];

  const items = rows.flatMap((row) => {
    const definition = findInventoryItem(row.item_id);
    return definition ? [{
      id: definition.id,
      name: definition.name,
      category: definition.category,
      icon: definition.icon,
      description: definition.description,
      stackLimit: definition.stackLimit,
      quantity: row.quantity,
      updatedAt: row.updated_at,
      transferable: definition.category !== "documento"
    }] : [];
  });

  return {
    items,
    totalUniqueItems: items.length,
    totalQuantity: items.reduce((sum, item) => sum + item.quantity, 0)
  };
});

app.post<{ Body: {
  recipientId?: string;
  itemId?: string;
  quantity?: number;
  note?: string;
  idempotencyKey?: string;
} }>("/api/inventory/transfer", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const recipientId = String(request.body?.recipientId ?? "").trim();
  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantity;
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "";
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();

  if (!recipientId || recipientId === session.character.id)
    return reply.code(400).send({ error: "Selecciona otro ciudadano como destinatario." });
  const item = findInventoryItem(itemId);
  if (!item) return reply.code(400).send({ error: "Ese objeto no existe en el catálogo." });
  if (item.category === "documento")
    return reply.code(403).send({ error: "Este documento es personal y no se puede transferir." });
  if (!Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > item.stackLimit)
    return reply.code(400).send({ error: "La cantidad no es válida para este objeto." });
  if (note.length > 120)
    return reply.code(400).send({ error: "La descripción no puede superar 120 caracteres." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de la entrega." });

  const idempotencyKey = "inventory:" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, recipient_character_id, item_id, quantity FROM inventory_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; recipient_character_id: string; item_id: string; quantity: number } | undefined;
  if (previous) {
    if (previous.recipient_character_id !== recipientId || previous.item_id !== itemId || previous.quantity !== quantity)
      return reply.code(409).send({ error: "La clave de esta entrega ya se utilizó con otros datos." });
    const stack = db.prepare("SELECT quantity FROM player_inventory WHERE character_id = ? AND item_id = ?")
      .get(session.character.id, itemId) as { quantity: number } | undefined;
    return { ok: true, replayed: true, transactionId: previous.id, remainingQuantity: stack?.quantity ?? 0 };
  }

  const isContact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(session.character.id, recipientId);
  if (!isContact) return reply.code(403).send({ error: "Solo puedes entregar objetos a un ciudadano de tu agenda." });
  if (getCommunicationBlock(session.character.id, recipientId).blocked)
    return reply.code(403).send({ error: "La entrega a este ciudadano está restringida." });

  const senderTravel = refreshTravel(session.character.id);
  const recipientTravel = refreshTravel(recipientId);
  if (senderTravel.status === "in_transit" || recipientTravel.status === "in_transit")
    return reply.code(409).send({ error: "Ambos ciudadanos deben haber llegado a su destino para intercambiar objetos." });

  // Refresh travel first, then reload both locations so a just-arrived player
  // is checked against the destination rather than the previous locality.
  const sender = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  const recipient = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(recipientId) as { province_id: string; locality_id: string } | undefined;
  if (!sender || !recipient) return reply.code(404).send({ error: "No se encontró uno de los personajes." });
  if (sender.province_id !== recipient.province_id || sender.locality_id !== recipient.locality_id)
    return reply.code(409).send({ error: "Debes estar en la misma localidad que el destinatario." });

  const receiverStack = db.prepare("SELECT quantity FROM player_inventory WHERE character_id = ? AND item_id = ?")
    .get(recipientId, itemId) as { quantity: number } | undefined;
  if ((receiverStack?.quantity ?? 0) + Number(quantity) > item.stackLimit)
    return reply.code(409).send({ error: "El destinatario no tiene espacio suficiente en esa pila." });

  const recent = db.prepare(`SELECT COUNT(*) AS count FROM inventory_transactions
    WHERE sender_character_id = ? AND created_at >= ?`)
    .get(session.character.id, new Date(Date.now() - 60_000).toISOString()) as { count: number };
  if (recent.count >= 10)
    return reply.code(429).send({ error: "Has realizado demasiadas entregas. Espera un minuto." });

  const transactionId = randomUUID();
  const timestamp = now();
  try {
    const executeTransfer = db.transaction((): { replayed: boolean; transactionId: string } => {
      // Recheck the key inside the write transaction so a simultaneous retry
      // cannot debit the same stack twice.
      const duplicate = db.prepare("SELECT id, recipient_character_id, item_id, quantity FROM inventory_transactions WHERE idempotency_key = ?")
        .get(idempotencyKey) as { id: string; recipient_character_id: string; item_id: string; quantity: number } | undefined;
      if (duplicate) {
        if (duplicate.recipient_character_id !== recipientId || duplicate.item_id !== itemId || duplicate.quantity !== quantity)
          throw new Error("IDEMPOTENCY_CONFLICT");
        return { replayed: true, transactionId: duplicate.id };
      }

      const debit = db.prepare("UPDATE player_inventory SET quantity = quantity - ?, updated_at = ? WHERE character_id = ? AND item_id = ? AND quantity >= ?")
        .run(quantity, timestamp, session.character!.id, itemId, quantity);
      if (debit.changes !== 1) throw new Error("INSUFFICIENT_ITEMS");

      const credit = db.prepare(`INSERT INTO player_inventory (character_id, item_id, quantity, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(character_id, item_id) DO UPDATE SET
          quantity = player_inventory.quantity + excluded.quantity,
          updated_at = excluded.updated_at
        WHERE player_inventory.quantity + excluded.quantity <= ?`)
        .run(recipientId, itemId, quantity, timestamp, item.stackLimit);
      if (credit.changes !== 1) throw new Error("RECIPIENT_STACK_FULL");

      db.prepare(`INSERT INTO inventory_transactions
        (id, idempotency_key, sender_character_id, recipient_character_id, item_id, quantity, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, session.character!.id, recipientId, itemId, quantity, note, timestamp);
      return { replayed: false, transactionId };
    });
    const result = executeTransfer();
    if (result.replayed) {
      const replayStack = db.prepare("SELECT quantity FROM player_inventory WHERE character_id = ? AND item_id = ?")
        .get(session.character.id, itemId) as { quantity: number } | undefined;
      return reply.code(200).send({
        ok: true, replayed: true, transactionId: result.transactionId,
        remainingQuantity: replayStack?.quantity ?? 0
      });
    }
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_ITEMS")
      return reply.code(409).send({ error: "No tienes suficientes objetos para realizar esta entrega." });
    if (error instanceof Error && error.message === "RECIPIENT_STACK_FULL")
      return reply.code(409).send({ error: "El destinatario no tiene espacio suficiente en esa pila." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de esta entrega ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar la entrega. Actualiza tu inventario e inténtalo otra vez." });
  }

  const remaining = db.prepare("SELECT quantity FROM player_inventory WHERE character_id = ? AND item_id = ?")
    .get(session.character.id, itemId) as { quantity: number } | undefined;
  audit(session.account.id, "inventory.transferred", { transactionId, recipientId, itemId, quantity });
  return reply.code(201).send({
    ok: true,
    replayed: false,
    transactionId,
    itemId,
    quantity,
    remainingQuantity: remaining?.quantity ?? 0
  });
});

app.post<{ Body: {
  characterId?: string;
  itemId?: string;
  quantity?: number;
  idempotencyKey?: string;
  note?: string;
} }>("/api/admin/inventory/grant", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Operaciones administrativas de inventario no habilitadas." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const characterId = String(request.body?.characterId ?? "").trim();
  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantity;
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "Asignación inicial";
  const item = findInventoryItem(itemId);

  if (!characterId || !db.prepare("SELECT 1 FROM characters WHERE id = ?").get(characterId))
    return reply.code(404).send({ error: "El personaje no existe." });
  if (!item) return reply.code(400).send({ error: "El objeto no existe en el catálogo." });
  if (!Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > item.stackLimit)
    return reply.code(400).send({ error: "La cantidad supera el límite de la pila." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "Debes indicar una clave de operación válida." });
  if (note.length > 120) return reply.code(400).send({ error: "La descripción no puede superar 120 caracteres." });

  const idempotencyKey = "grant:" + suppliedKey;
  const previous = db.prepare("SELECT id, recipient_character_id, item_id, quantity FROM inventory_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; recipient_character_id: string; item_id: string; quantity: number } | undefined;
  if (previous) {
    if (previous.recipient_character_id !== characterId || previous.item_id !== itemId || previous.quantity !== quantity)
      return reply.code(409).send({ error: "La clave de esta asignación ya se utilizó con otros datos." });
    const stack = db.prepare("SELECT quantity FROM player_inventory WHERE character_id = ? AND item_id = ?")
      .get(characterId, itemId) as { quantity: number } | undefined;
    return { ok: true, replayed: true, transactionId: previous.id, quantity: stack?.quantity ?? 0 };
  }

  const current = db.prepare("SELECT quantity FROM player_inventory WHERE character_id = ? AND item_id = ?")
    .get(characterId, itemId) as { quantity: number } | undefined;
  if ((current?.quantity ?? 0) + Number(quantity) > item.stackLimit)
    return reply.code(409).send({ error: "La pila actual superaría el límite permitido." });

  const transactionId = randomUUID();
  const timestamp = now();
  const grant = db.transaction(() => {
    db.prepare(`INSERT INTO player_inventory (character_id, item_id, quantity, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(character_id, item_id) DO UPDATE SET
        quantity = quantity + excluded.quantity,
        updated_at = excluded.updated_at`)
      .run(characterId, itemId, quantity, timestamp);
    db.prepare(`INSERT INTO inventory_transactions
      (id, idempotency_key, sender_character_id, recipient_character_id, item_id, quantity, note, created_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`)
      .run(transactionId, idempotencyKey, characterId, itemId, quantity, note, timestamp);
  });
  grant();
  audit(null, "inventory.admin_grant", { transactionId, characterId, itemId, quantity });
  const updated = db.prepare("SELECT quantity FROM player_inventory WHERE character_id = ? AND item_id = ?")
    .get(characterId, itemId) as { quantity: number };
  return { ok: true, replayed: false, transactionId, quantity: updated.quantity };
});

app.get("/api/market", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "El mercado local estará disponible cuando llegues a tu destino." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  const items = MARKET_PRODUCTS.map((product) => {
    const stock = ensureMarketStockRow(character.province_id, character.locality_id, product.id);
    const definition = findMarketProduct(product.id)!;
    return {
      id: product.id,
      shopId: product.shopId,
      shopName: product.shopName,
      name: product.name,
      category: product.category,
      description: product.description,
      icon: definition.icon,
      stackLimit: definition.stackLimit,
      stock: stock.stock,
      unitPriceCents: stock.unit_price_cents,
      updatedAt: stock.updated_at
    };
  });

  const purchases = db.prepare(`SELECT id, shop_id, item_id, quantity, unit_price_cents,
      total_price_cents, payment_method, created_at
    FROM market_transactions
    WHERE character_id = ?
    ORDER BY created_at DESC
    LIMIT 15`)
    .all(session.character.id) as {
      id: string; shop_id: string; item_id: string; quantity: number;
      unit_price_cents: number; total_price_cents: number; payment_method: "bank" | "cash"; created_at: string;
    }[];

  return {
    locality: { provinceId: character.province_id, localityId: character.locality_id },
    mobileNetworkAvailable: Boolean(services.mobile_network_available),
    internetAvailable: Boolean(services.internet_available),
    internetQualityPercent: services.internet_quality_percent,
    internetMode: services.network_mode,
    latencyMs: services.latency_ms,
    downloadMbps: services.download_mbps,
    shops: [...new Set(items.map((item) => item.shopId))].map((shopId) => ({
      id: shopId,
      name: items.find((item) => item.shopId === shopId)?.shopName ?? shopId,
      items: items.filter((item) => item.shopId === shopId)
    })),
    purchases: purchases.map((purchase) => ({
      id: purchase.id,
      shopId: purchase.shop_id,
      productName: findMarketProduct(purchase.item_id)?.name ?? purchase.item_id,
      itemId: purchase.item_id,
      quantity: purchase.quantity,
      unitPriceCents: purchase.unit_price_cents,
      totalPriceCents: purchase.total_price_cents,
      paymentMethod: purchase.payment_method,
      createdAt: purchase.created_at
    }))
  };
});

app.post<{ Body: {
  itemId?: string;
  quantity?: number;
  paymentMethod?: string;
  idempotencyKey?: string;
} }>("/api/market/purchase", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantity;
  const paymentMethod = String(request.body?.paymentMethod ?? "bank");
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  const product = findMarketProduct(itemId);
  if (!product) return reply.code(400).send({ error: "Este producto no está disponible en el mercado." });
  if (!Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > product.stackLimit)
    return reply.code(400).send({ error: "La cantidad no es válida para este producto." });
  if (paymentMethod !== "bank" && paymentMethod !== "cash")
    return reply.code(400).send({ error: "Selecciona un método de pago válido." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de compra." });

  const idempotencyKey = "market:" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare(`SELECT id, province_id, locality_id, shop_id, item_id,
      quantity, unit_price_cents, total_price_cents, payment_method
    FROM market_transactions WHERE idempotency_key = ?`)
    .get(idempotencyKey) as {
      id: string; province_id: string; locality_id: string; shop_id: string; item_id: string;
      quantity: number; unit_price_cents: number; total_price_cents: number; payment_method: "bank" | "cash";
    } | undefined;
  if (previous) {
    if (previous.item_id !== itemId || previous.quantity !== quantity || previous.shop_id !== product.shopId || previous.payment_method !== paymentMethod)
      return reply.code(409).send({ error: "La clave de esta compra ya se utilizó con otros datos." });
    const wallet = ensureWallet(session.character.id);
    const stock = db.prepare(`SELECT stock FROM locality_market_stock
      WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
      .get(previous.province_id, previous.locality_id, previous.shop_id, previous.item_id) as { stock: number } | undefined;
    return {
      ok: true, replayed: true, transactionId: previous.id,
      itemId, quantity, totalPriceCents: previous.total_price_cents, paymentMethod,
      bankCents: wallet.bank_cents, cashCents: wallet.cash_cents, remainingStock: stock?.stock ?? 0
    };
  }

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes comprar mientras estás viajando." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  if (!services.internet_available)
    return reply.code(503).send({ error: "No hay conexión a internet. No se ha realizado el cobro." });

  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para pagar en el mercado." });

  const stock = ensureMarketStockRow(character.province_id, character.locality_id, itemId);
  const totalPriceCents = stock.unit_price_cents * Number(quantity);
  if (!Number.isSafeInteger(totalPriceCents) || totalPriceCents < 1)
    return reply.code(400).send({ error: "El importe de la compra no es válido." });

  const recent = db.prepare("SELECT COUNT(*) AS count FROM market_transactions WHERE character_id = ? AND created_at >= ?")
    .get(session.character.id, new Date(Date.now() - 60_000).toISOString()) as { count: number };
  if (recent.count >= 10)
    return reply.code(429).send({ error: "Has realizado demasiadas compras. Espera un minuto." });

  const transactionId = randomUUID();
  const timestamp = now();
  try {
    const purchase = db.transaction((): {
      replayed: boolean;
      transactionId: string;
      remainingStock: number;
      bankCents: number;
      cashCents: number;
    } => {
      const duplicate = db.prepare(`SELECT id, item_id, quantity, total_price_cents, payment_method
        FROM market_transactions WHERE idempotency_key = ?`)
        .get(idempotencyKey) as { id: string; item_id: string; quantity: number; total_price_cents: number; payment_method: "bank" | "cash" } | undefined;
      if (duplicate) {
        if (duplicate.item_id !== itemId || duplicate.quantity !== quantity || duplicate.payment_method !== paymentMethod)
          throw new Error("IDEMPOTENCY_CONFLICT");
        const wallet = ensureWallet(session.character!.id);
        const currentStock = db.prepare(`SELECT stock FROM locality_market_stock
          WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
          .get(character.province_id, character.locality_id, product.shopId, itemId) as { stock: number } | undefined;
        return {
          replayed: true,
          transactionId: duplicate.id,
          remainingStock: currentStock?.stock ?? 0,
          bankCents: wallet.bank_cents,
          cashCents: wallet.cash_cents
        };
      }

      ensureWallet(session.character!.id);
      const debit = paymentMethod === "bank"
        ? db.prepare("UPDATE player_wallets SET bank_cents = bank_cents - ?, updated_at = ? WHERE character_id = ? AND bank_cents >= ?")
            .run(totalPriceCents, timestamp, session.character!.id, totalPriceCents)
        : db.prepare("UPDATE player_wallets SET cash_cents = cash_cents - ?, updated_at = ? WHERE character_id = ? AND cash_cents >= ?")
            .run(totalPriceCents, timestamp, session.character!.id, totalPriceCents);
      if (debit.changes !== 1) throw new Error(paymentMethod === "bank" ? "INSUFFICIENT_BANK" : "INSUFFICIENT_CASH");

      const stockDebit = db.prepare(`UPDATE locality_market_stock
        SET stock = stock - ?, updated_at = ?
        WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ? AND stock >= ?`)
        .run(quantity, timestamp, character.province_id, character.locality_id, product.shopId, itemId, quantity);
      if (stockDebit.changes !== 1) throw new Error("MARKET_OUT_OF_STOCK");

      const inventoryCredit = db.prepare(`INSERT INTO player_inventory (character_id, item_id, quantity, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(character_id, item_id) DO UPDATE SET
          quantity = player_inventory.quantity + excluded.quantity,
          updated_at = excluded.updated_at
        WHERE player_inventory.quantity + excluded.quantity <= ?`)
        .run(session.character!.id, itemId, quantity, timestamp, product.stackLimit);
      if (inventoryCredit.changes !== 1) throw new Error("INVENTORY_STACK_FULL");

      db.prepare(`INSERT INTO market_transactions
        (id, idempotency_key, character_id, province_id, locality_id, shop_id, item_id,
          quantity, unit_price_cents, total_price_cents, payment_method, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, session.character!.id, character.province_id,
          character.locality_id, product.shopId, itemId, quantity, stock.unit_price_cents,
          totalPriceCents, paymentMethod, timestamp);

      const wallet = ensureWallet(session.character!.id);
      const remainingStock = db.prepare(`SELECT stock FROM locality_market_stock
        WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
        .get(character.province_id, character.locality_id, product.shopId, itemId) as { stock: number };

      return {
        replayed: false,
        transactionId,
        remainingStock: remainingStock.stock,
        bankCents: wallet.bank_cents,
        cashCents: wallet.cash_cents
      };
    });

    const result = purchase();
    audit(session.account.id, result.replayed ? "market.purchase_replayed" : "market.purchase_completed", {
      transactionId: result.transactionId, itemId, quantity, totalPriceCents, paymentMethod
    });
    return reply.code(result.replayed ? 200 : 201).send({
      ok: true, replayed: result.replayed, transactionId: result.transactionId,
      itemId, quantity, totalPriceCents, paymentMethod,
      bankCents: result.bankCents, cashCents: result.cashCents,
      remainingStock: result.remainingStock, createdAt: timestamp
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_BANK")
      return reply.code(409).send({ error: "No tienes saldo bancario suficiente para esta compra." });
    if (error instanceof Error && error.message === "INSUFFICIENT_CASH")
      return reply.code(409).send({ error: "No tienes efectivo suficiente para esta compra." });
    if (error instanceof Error && error.message === "MARKET_OUT_OF_STOCK")
      return reply.code(409).send({ error: "La tienda no tiene existencias suficientes." });
    if (error instanceof Error && error.message === "INVENTORY_STACK_FULL")
      return reply.code(409).send({ error: "No tienes espacio suficiente para guardar esa cantidad de objetos." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de esta compra ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar la compra. Actualiza el mercado e inténtalo otra vez." });
  }
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  itemId?: string;
  stockToAdd?: number;
  unitPriceCents?: number;
} }>("/api/admin/market/restock", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Reposición administrativa del mercado no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const itemId = String(request.body?.itemId ?? "").trim();
  const stockToAdd = request.body?.stockToAdd;
  const unitPriceCents = request.body?.unitPriceCents;
  const product = findMarketProduct(itemId);

  if (!product) return reply.code(400).send({ error: "Producto de mercado no válido." });
  if (!Number.isSafeInteger(stockToAdd) || Number(stockToAdd) < 1 || Number(stockToAdd) > 10_000)
    return reply.code(400).send({ error: "La cantidad de reposición debe estar entre 1 y 10 000." });
  if (unitPriceCents !== undefined &&
      (!Number.isSafeInteger(unitPriceCents) || Number(unitPriceCents) < 1 || Number(unitPriceCents) > 100_000_000))
    return reply.code(400).send({ error: "El precio debe expresarse en centavos enteros." });

  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad no existe." });

  const current = ensureMarketStockRow(provinceId, localityId, itemId);
  const price = unitPriceCents ?? current.unit_price_cents;
  const updatedAt = now();
  db.prepare(`UPDATE locality_market_stock
    SET stock = stock + ?, unit_price_cents = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
    .run(stockToAdd, price, updatedAt, provinceId, localityId, product.shopId, itemId);

  audit(null, "market.stock_restocked", { provinceId, localityId, itemId, stockToAdd, unitPriceCents: price });
  const updated = db.prepare(`SELECT stock, unit_price_cents FROM locality_market_stock
    WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
    .get(provinceId, localityId, product.shopId, itemId) as { stock: number; unit_price_cents: number };
  return {
    ok: true, provinceId, localityId, itemId,
    stock: updated.stock, unitPriceCents: updated.unit_price_cents,
    updatedAt
  };
});

app.get("/api/atm", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const atm = findLocalAtm(character.province_id, character.locality_id);
  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  const phone = updatePhoneBattery(session.character.id);
  const available = travel.status !== "in_transit"
    && Boolean(atm)
    && Boolean(services.internet_available)
    && Boolean(phone.is_powered_on)
    && phone.battery_percent > 0;

  const reason = travel.status === "in_transit"
    ? "No puedes operar en un cajero mientras estás viajando."
    : !atm
      ? "No hay cajero automático disponible en esta localidad."
      : !services.internet_available
        ? "La conexión a internet está interrumpida en esta localidad."
        : !phone.is_powered_on || phone.battery_percent <= 0
          ? "Necesitas el teléfono encendido y con batería."
          : "Cajero disponible.";

  return {
    available,
    atm: atm ? { name: atm.name, provinceId: atm.provinceId, localityId: atm.localityId } : null,
    mobileNetworkAvailable: Boolean(services.mobile_network_available),
    internetAvailable: Boolean(services.internet_available),
    internetQualityPercent: services.internet_quality_percent,
    internetMode: services.network_mode,
    latencyMs: services.latency_ms,
    downloadMbps: services.download_mbps,
    phonePoweredOn: Boolean(phone.is_powered_on),
    batteryPercent: Math.round(phone.battery_percent * 10) / 10,
    reason
  };
});

app.post<{ Body: {
  operation?: string;
  amountCents?: number;
  idempotencyKey?: string;
} }>("/api/atm/operate", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const operation = String(request.body?.operation ?? "");
  const amountCents = request.body?.amountCents;
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();

  if (operation !== "deposit" && operation !== "withdraw")
    return reply.code(400).send({ error: "Selecciona depósito o retiro." });
  if (!Number.isSafeInteger(amountCents) || Number(amountCents) < 100 || Number(amountCents) > 100_000_000)
    return reply.code(400).send({ error: "El importe debe estar entre 1 y 1 000 000 CUP." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de la operación." });

  const idempotencyKey = "atm:" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, kind, amount_cents FROM wallet_cash_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; kind: string; amount_cents: number } | undefined;
  if (previous) {
    if (previous.kind !== operation || previous.amount_cents !== amountCents)
      return reply.code(409).send({ error: "La clave de esta operación ya se utilizó con otros datos." });
    const wallet = ensureWallet(session.character.id);
    return {
      ok: true, replayed: true, transactionId: previous.id,
      operation, amountCents: previous.amount_cents,
      cashCents: wallet.cash_cents, bankCents: wallet.bank_cents
    };
  }

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes operar en un cajero mientras estás viajando." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  const atm = findLocalAtm(character.province_id, character.locality_id);
  if (!atm) return reply.code(409).send({ error: "No hay cajero automático disponible en esta localidad." });

  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  if (!services.internet_available)
    return reply.code(503).send({ error: "La conexión a internet está interrumpida. El cajero no puede procesar la operación." });

  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para operar en el cajero." });

  const recent = db.prepare("SELECT COUNT(*) AS count FROM wallet_cash_transactions WHERE character_id = ? AND created_at >= ?")
    .get(session.character.id, new Date(Date.now() - 60_000).toISOString()) as { count: number };
  if (recent.count >= 8)
    return reply.code(429).send({ error: "Has realizado demasiadas operaciones en el cajero. Espera un minuto." });

  const transactionId = randomUUID();
  const timestamp = now();
  try {
    const executeOperation = db.transaction(() => {
      ensureWallet(session.character!.id);
      if (operation === "deposit") {
        const debit = db.prepare("UPDATE player_wallets SET cash_cents = cash_cents - ?, bank_cents = bank_cents + ?, updated_at = ? WHERE character_id = ? AND cash_cents >= ?")
          .run(amountCents, amountCents, timestamp, session.character!.id, amountCents);
        if (debit.changes !== 1) throw new Error("INSUFFICIENT_CASH");
      } else {
        const debit = db.prepare("UPDATE player_wallets SET bank_cents = bank_cents - ?, cash_cents = cash_cents + ?, updated_at = ? WHERE character_id = ? AND bank_cents >= ?")
          .run(amountCents, amountCents, timestamp, session.character!.id, amountCents);
        if (debit.changes !== 1) throw new Error("INSUFFICIENT_BANK");
      }

      db.prepare(`INSERT INTO wallet_cash_transactions
        (id, idempotency_key, character_id, kind, amount_cents, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(
          transactionId,
          idempotencyKey,
          session.character!.id,
          operation,
          amountCents,
          operation === "deposit" ? "Depósito en cajero automático" : "Retiro de efectivo",
          timestamp
        );
    });
    executeOperation();
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_CASH")
      return reply.code(409).send({ error: "No tienes suficiente efectivo para realizar este depósito." });
    if (error instanceof Error && error.message === "INSUFFICIENT_BANK")
      return reply.code(409).send({ error: "No tienes saldo bancario suficiente para retirar ese importe." });
    if (error instanceof Error && error.message.includes("UNIQUE"))
      return reply.code(409).send({ error: "La operación ya fue registrada. Actualiza tu cuenta." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar la operación del cajero." });
  }

  const wallet = ensureWallet(session.character.id);
  audit(session.account.id, operation === "deposit" ? "atm.deposit" : "atm.withdraw", {
    transactionId, amountCents
  });
  return reply.code(201).send({
    ok: true, replayed: false, transactionId,
    operation, amountCents,
    cashCents: wallet.cash_cents, bankCents: wallet.bank_cents,
    createdAt: timestamp
  });
});

app.get("/api/businesses", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const applications = db.prepare(`SELECT id, business_name, business_type, sector, description,
      status, applied_at, reviewed_at, review_note, business_id
    FROM business_applications
    WHERE applicant_character_id = ?
    ORDER BY applied_at DESC
    LIMIT 10`)
    .all(session.character.id) as {
      id: string; business_name: string; business_type: string; sector: string; description: string;
      status: string; applied_at: string; reviewed_at: string | null; review_note: string;
      business_id: string | null;
    }[];

  const memberships = db.prepare(`SELECT b.id, b.owner_character_id, b.name, b.business_type,
      b.sector, b.description, b.province_id, b.locality_id, b.status, b.created_at,
      bm.role, bw.balance_cents, owner.display_name AS owner_name
    FROM business_members bm
    JOIN player_businesses b ON b.id = bm.business_id
    JOIN business_wallets bw ON bw.business_id = b.id
    JOIN characters owner ON owner.id = b.owner_character_id
    WHERE bm.character_id = ? AND bm.status = 'active' AND b.status = 'active'
    ORDER BY b.created_at DESC`)
    .all(session.character.id) as {
      id: string; owner_character_id: string; name: string; business_type: string;
      sector: string; description: string; province_id: string; locality_id: string;
      status: string; created_at: string; role: string; balance_cents: number; owner_name: string;
    }[];

  const businesses = memberships.map((business) => {
    const canManageStaff = business.role === "owner";
    const members = db.prepare(`SELECT bm.character_id, c.display_name, bm.role, bm.joined_at
      FROM business_members bm
      JOIN characters c ON c.id = bm.character_id
      WHERE bm.business_id = ? AND bm.status = 'active'
      ORDER BY CASE bm.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 WHEN 'cashier' THEN 2 ELSE 3 END,
        c.display_name COLLATE NOCASE`)
      .all(business.id) as {
        character_id: string; display_name: string; role: string; joined_at: string;
      }[];

    const transactionQuery = business.role === "owner"
      ? db.prepare(`SELECT id, kind, amount_cents, note, created_at
          FROM business_transactions
          WHERE business_id = ?
          ORDER BY created_at DESC
          LIMIT 20`)
          .all(business.id)
      : db.prepare(`SELECT id, kind, amount_cents, note, created_at
          FROM business_transactions
          WHERE business_id = ? AND actor_character_id = ? AND kind = 'sale'
          ORDER BY created_at DESC
          LIMIT 20`)
          .all(business.id, session.character!.id);
    const transactions = transactionQuery as {
      id: string; kind: string; amount_cents: number; note: string; created_at: string;
    }[];

    const inventory = db.prepare(`SELECT bi.item_id, bi.quantity, bi.updated_at
      FROM business_inventory bi
      WHERE bi.business_id = ?
      ORDER BY bi.item_id`)
      .all(business.id) as { item_id: string; quantity: number; updated_at: string }[];

    const products = db.prepare(`SELECT bp.item_id, bp.unit_price_cents, bp.is_listed, bp.updated_at,
        COALESCE(bi.quantity, 0) AS stock
      FROM business_products bp
      LEFT JOIN business_inventory bi
        ON bi.business_id = bp.business_id AND bi.item_id = bp.item_id
      WHERE bp.business_id = ?
      ORDER BY bp.item_id`)
      .all(business.id) as {
        item_id: string; unit_price_cents: number; is_listed: number;
        updated_at: string; stock: number;
      }[];

    return {
      id: business.id,
      ownerCharacterId: business.owner_character_id,
      ownerName: business.owner_name,
      name: business.name,
      type: business.business_type,
      sector: business.sector,
      description: business.description,
      provinceId: business.province_id,
      localityId: business.locality_id,
      status: business.status,
      role: business.role,
      balanceCents: business.balance_cents,
      createdAt: business.created_at,
      permissions: {
        manageStaff: canManageStaff,
        manageFunds: business.role === "owner",
        manageBusiness: business.role === "owner",
        manageStock: business.role === "owner" || business.role === "manager",
        sellProducts: ["owner", "manager", "cashier"].includes(business.role),
        purchaseStock: ["owner", "manager"].includes(business.role)
          || (business.role === "worker" && hasBusinessTalent(business.id, "almacenero", "control-inventario"))
      },
      automation: getBusinessAutomationSnapshot(business.id),
      inventory: inventory.map((item) => {
        const definition = findInventoryItem(item.item_id);
        return {
          itemId: item.item_id,
          name: definition?.name ?? item.item_id,
          category: definition?.category ?? "material",
          icon: definition?.icon ?? "▦",
          description: definition?.description ?? "",
          stackLimit: definition?.stackLimit ?? 100,
          quantity: item.quantity,
          updatedAt: item.updated_at
        };
      }),
      supplierCatalog: MARKET_PRODUCTS.map((item) => ({
        itemId: item.id,
        name: item.name,
        category: item.category,
        suggestedRetailPriceCents: item.unitPriceCents,
        estimatedWholesaleUnitCostCents: Math.floor(item.unitPriceCents * 0.60)
      })),
      products: products.map((product) => {
        const definition = findInventoryItem(product.item_id);
        return {
          itemId: product.item_id,
          name: definition?.name ?? product.item_id,
          category: definition?.category ?? "material",
          icon: definition?.icon ?? "▦",
          description: definition?.description ?? "",
          stackLimit: definition?.stackLimit ?? 100,
          stock: product.stock,
          unitPriceCents: product.unit_price_cents,
          listed: Boolean(product.is_listed),
          updatedAt: product.updated_at
        };
      }),
      members: canManageStaff ? members.map((member) => ({
        characterId: member.character_id,
        displayName: member.display_name,
        role: member.role,
        joinedAt: member.joined_at
      })) : [],
      transactions: transactions.map((item) => ({
        id: item.id,
        kind: item.kind,
        amountCents: item.amount_cents,
        note: item.note,
        createdAt: item.created_at
      }))
    };
  });

  const invitations = db.prepare(`SELECT i.id, i.business_id, i.role, i.created_at,
      b.name AS business_name, inviter.display_name AS inviter_name
    FROM business_invitations i
    JOIN player_businesses b ON b.id = i.business_id
    JOIN characters inviter ON inviter.id = i.inviter_character_id
    WHERE i.invitee_character_id = ? AND i.status = 'pending' AND b.status = 'active'
    ORDER BY i.created_at DESC
    LIMIT 20`)
    .all(session.character.id) as {
      id: string; business_id: string; role: string; created_at: string;
      business_name: string; inviter_name: string;
    }[];

  return {
    applications: applications.map((application) => ({
      id: application.id,
      businessName: application.business_name,
      type: application.business_type,
      sector: application.sector,
      description: application.description,
      status: application.status,
      appliedAt: application.applied_at,
      reviewedAt: application.reviewed_at,
      reviewNote: application.review_note,
      businessId: application.business_id
    })),
    businesses,
    invitations: invitations.map((invitation) => ({
      id: invitation.id,
      businessId: invitation.business_id,
      businessName: invitation.business_name,
      role: invitation.role,
      inviterName: invitation.inviter_name,
      createdAt: invitation.created_at
    }))
  };
});

app.post<{ Body: {
  name?: string;
  type?: string;
  sector?: string;
  description?: string;
} }>("/api/businesses/apply", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const name = String(request.body?.name ?? "").trim().replace(/\s+/g, " ");
  const type = String(request.body?.type ?? "");
  const sector = String(request.body?.sector ?? "");
  const description = typeof request.body?.description === "string" ? request.body.description.trim() : "";

  if (name.length < 3 || name.length > 32 || /[<>\u0000-\u001f]/.test(name))
    return reply.code(400).send({ error: "El nombre del negocio debe tener entre 3 y 32 caracteres." });
  if (!["digital", "local"].includes(type))
    return reply.code(400).send({ error: "Selecciona un tipo de negocio válido." });
  if (!["commerce", "services", "production"].includes(sector))
    return reply.code(400).send({ error: "Selecciona un sector válido." });
  if (description.length < 12 || description.length > 300)
    return reply.code(400).send({ error: "Describe el negocio en entre 12 y 300 caracteres." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "Debes llegar a tu destino antes de solicitar un negocio." });

  const activeBusiness = db.prepare("SELECT 1 FROM player_businesses WHERE owner_character_id = ? AND status = 'active'")
    .get(session.character.id);
  if (activeBusiness)
    return reply.code(409).send({ error: "Ya tienes un negocio activo." });
  const pending = db.prepare("SELECT id FROM business_applications WHERE applicant_character_id = ? AND status = 'pending'")
    .get(session.character.id) as { id: string } | undefined;
  if (pending)
    return reply.code(409).send({ error: "Ya tienes una solicitud de negocio pendiente de revisión." });

  const duplicateBusiness = db.prepare("SELECT 1 FROM player_businesses WHERE name = ? COLLATE NOCASE")
    .get(name);
  const duplicateApplication = db.prepare("SELECT 1 FROM business_applications WHERE business_name = ? COLLATE NOCASE AND status = 'pending'")
    .get(name);
  if (duplicateBusiness || duplicateApplication)
    return reply.code(409).send({ error: "Ese nombre ya está reservado por otro negocio." });

  const location = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!location) return reply.code(404).send({ error: "Personaje no encontrado." });

  const applicationId = randomUUID();
  const appliedAt = now();
  db.prepare(`INSERT INTO business_applications
    (id, applicant_character_id, business_name, business_type, sector, description,
      province_id, locality_id, status, applied_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
    .run(applicationId, session.character.id, name, type, sector, description,
      location.province_id, location.locality_id, appliedAt);

  audit(session.account.id, "business.application_submitted", {
    applicationId, name, type, sector, provinceId: location.province_id, localityId: location.locality_id
  });
  return reply.code(201).send({ ok: true, applicationId, status: "pending", appliedAt });
});

app.post<{ Body: {
  applicationId?: string;
  decision?: string;
  reviewNote?: string;
} }>("/api/admin/businesses/review", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Revisión administrativa de negocios no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const applicationId = String(request.body?.applicationId ?? "").trim();
  const decision = String(request.body?.decision ?? "");
  const reviewNote = typeof request.body?.reviewNote === "string" ? request.body.reviewNote.trim() : "";
  if (!applicationId) return reply.code(400).send({ error: "Debes indicar una solicitud." });
  if (!["approve", "reject"].includes(decision))
    return reply.code(400).send({ error: "La decisión debe ser approve o reject." });
  if (reviewNote.length > 300)
    return reply.code(400).send({ error: "La nota de revisión no puede superar 300 caracteres." });

  const application = db.prepare("SELECT * FROM business_applications WHERE id = ?")
    .get(applicationId) as {
      id: string; applicant_character_id: string; business_name: string; business_type: string;
      sector: string; description: string; province_id: string; locality_id: string; status: string;
    } | undefined;
  if (!application) return reply.code(404).send({ error: "La solicitud no existe." });
  if (application.status !== "pending")
    return reply.code(409).send({ error: "Esta solicitud ya fue revisada." });

  const reviewedAt = now();
  if (decision === "reject") {
    db.prepare("UPDATE business_applications SET status = 'rejected', reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending'")
      .run(reviewedAt, reviewNote, applicationId);
    audit(null, "business.application_rejected", { applicationId, applicantCharacterId: application.applicant_character_id });
    return { ok: true, status: "rejected", reviewedAt };
  }

  const businessId = randomUUID();
  try {
    const approve = db.transaction(() => {
      const current = db.prepare("SELECT status FROM business_applications WHERE id = ?")
        .get(applicationId) as { status: string } | undefined;
      if (!current || current.status !== "pending") throw new Error("APPLICATION_ALREADY_REVIEWED");
      const exists = db.prepare("SELECT 1 FROM player_businesses WHERE owner_character_id = ? AND status = 'active'")
        .get(application.applicant_character_id);
      if (exists) throw new Error("OWNER_ALREADY_HAS_BUSINESS");
      const duplicateName = db.prepare("SELECT 1 FROM player_businesses WHERE name = ? COLLATE NOCASE")
        .get(application.business_name);
      if (duplicateName) throw new Error("BUSINESS_NAME_TAKEN");

      db.prepare(`INSERT INTO player_businesses
        (id, owner_character_id, name, business_type, sector, description,
          province_id, locality_id, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`)
        .run(businessId, application.applicant_character_id, application.business_name,
          application.business_type, application.sector, application.description,
          application.province_id, application.locality_id, reviewedAt);
      db.prepare("INSERT INTO business_members (business_id, character_id, role, status, joined_at) VALUES (?, ?, 'owner', 'active', ?)")
        .run(businessId, application.applicant_character_id, reviewedAt);
      db.prepare("INSERT INTO business_wallets (business_id, balance_cents, updated_at) VALUES (?, 0, ?)")
        .run(businessId, reviewedAt);
      db.prepare("UPDATE business_applications SET status = 'approved', business_id = ?, reviewed_at = ?, review_note = ? WHERE id = ? AND status = 'pending'")
        .run(businessId, reviewedAt, reviewNote, applicationId);
    });
    approve();
  } catch (error) {
    if (error instanceof Error && error.message === "APPLICATION_ALREADY_REVIEWED")
      return reply.code(409).send({ error: "Esta solicitud ya fue revisada." });
    if (error instanceof Error && error.message === "OWNER_ALREADY_HAS_BUSINESS")
      return reply.code(409).send({ error: "El solicitante ya tiene otro negocio activo." });
    if (error instanceof Error && error.message === "BUSINESS_NAME_TAKEN")
      return reply.code(409).send({ error: "Ese nombre ya fue registrado por otro negocio." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo aprobar la solicitud." });
  }

  audit(null, "business.application_approved", { applicationId, businessId, ownerCharacterId: application.applicant_character_id });
  return { ok: true, status: "approved", businessId, reviewedAt };
});

app.post<{ Params: { businessId: string }; Body: { inviteeCharacterId?: string; role?: string } }>(
  "/api/businesses/:businessId/invitations", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

    const businessId = request.params.businessId;
    const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
      .get(businessId, session.character.id) as { role: string } | undefined;
    if (!membership || membership.role !== "owner")
      return reply.code(403).send({ error: "Solo el propietario puede invitar personal en esta versión." });

    const inviteeId = String(request.body?.inviteeCharacterId ?? "").trim();
    const role = String(request.body?.role ?? "");
    if (!inviteeId || inviteeId === session.character.id)
      return reply.code(400).send({ error: "Selecciona otro ciudadano como empleado." });
    if (!["manager", "cashier", "worker"].includes(role))
      return reply.code(400).send({ error: "Selecciona un rol válido." });
    const contact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
      .get(session.character.id, inviteeId);
    if (!contact) return reply.code(403).send({ error: "Solo puedes invitar a ciudadanos de tu agenda." });
    if (getCommunicationBlock(session.character.id, inviteeId).blocked)
      return reply.code(403).send({ error: "No puedes invitar a este ciudadano." });

    const alreadyMember = db.prepare("SELECT 1 FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
      .get(businessId, inviteeId);
    if (alreadyMember) return reply.code(409).send({ error: "Este ciudadano ya forma parte del negocio." });
    const pendingInvite = db.prepare("SELECT 1 FROM business_invitations WHERE business_id = ? AND invitee_character_id = ? AND status = 'pending'")
      .get(businessId, inviteeId);
    if (pendingInvite) return reply.code(409).send({ error: "Ya hay una invitación pendiente para este ciudadano." });

    const business = db.prepare("SELECT name, status FROM player_businesses WHERE id = ?")
      .get(businessId) as { name: string; status: string } | undefined;
    if (!business || business.status !== "active")
      return reply.code(404).send({ error: "El negocio no está disponible." });

    const invitationId = randomUUID();
    const createdAt = now();
    db.prepare(`INSERT INTO business_invitations
      (id, business_id, inviter_character_id, invitee_character_id, role, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?)`)
      .run(invitationId, businessId, session.character.id, inviteeId, role, createdAt);
    audit(session.account.id, "business.invitation_created", { invitationId, businessId, inviteeId, role });
    return reply.code(201).send({ ok: true, invitationId, status: "pending" });
  }
);

app.patch<{ Params: { businessId: string; memberId: string }; Body: { role?: string } }>(
  "/api/businesses/:businessId/members/:memberId/role", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

    const { businessId, memberId } = request.params;
    const role = String(request.body?.role ?? "");
    if (!["manager", "cashier", "worker"].includes(role))
      return reply.code(400).send({ error: "Selecciona un rol válido." });
    const owner = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
      .get(businessId, session.character.id) as { role: string } | undefined;
    if (!owner || owner.role !== "owner")
      return reply.code(403).send({ error: "Solo el propietario puede cambiar los roles del equipo." });
    if (memberId === session.character.id)
      return reply.code(409).send({ error: "No puedes cambiar el rol del propietario." });

    const member = db.prepare("SELECT role, status FROM business_members WHERE business_id = ? AND character_id = ?")
      .get(businessId, memberId) as { role: string; status: string } | undefined;
    if (!member || member.status !== "active")
      return reply.code(404).send({ error: "El integrante no forma parte del equipo activo." });
    if (member.role === "owner")
      return reply.code(409).send({ error: "El rol del propietario no se puede modificar." });
    if (member.role === role)
      return { ok: true, businessId, memberId, role, unchanged: true };

    const updated = db.prepare("UPDATE business_members SET role = ? WHERE business_id = ? AND character_id = ? AND status = 'active' AND role <> 'owner'")
      .run(role, businessId, memberId);
    if (updated.changes !== 1)
      return reply.code(409).send({ error: "No se pudo actualizar el rol. Actualiza el equipo e inténtalo otra vez." });

    audit(session.account.id, "business.member_role_changed", {
      businessId, memberId, previousRole: member.role, role
    });
    return { ok: true, businessId, memberId, previousRole: member.role, role };
  }
);

app.delete<{ Params: { businessId: string; memberId: string } }>(
  "/api/businesses/:businessId/members/:memberId", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

    const { businessId, memberId } = request.params;
    const owner = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
      .get(businessId, session.character.id) as { role: string } | undefined;
    if (!owner || owner.role !== "owner")
      return reply.code(403).send({ error: "Solo el propietario puede retirar personal." });
    if (memberId === session.character.id)
      return reply.code(409).send({ error: "No puedes retirar al propietario del negocio." });

    const member = db.prepare("SELECT role, status FROM business_members WHERE business_id = ? AND character_id = ?")
      .get(businessId, memberId) as { role: string; status: string } | undefined;
    if (!member || member.status !== "active")
      return reply.code(404).send({ error: "El integrante no forma parte del equipo activo." });
    if (member.role === "owner")
      return reply.code(409).send({ error: "El propietario no puede ser retirado del equipo." });

    const updated = db.prepare("UPDATE business_members SET status = 'removed' WHERE business_id = ? AND character_id = ? AND status = 'active' AND role <> 'owner'")
      .run(businessId, memberId);
    if (updated.changes !== 1)
      return reply.code(409).send({ error: "No se pudo actualizar la membresía. Actualiza el equipo e inténtalo otra vez." });

    audit(session.account.id, "business.member_removed", { businessId, memberId, role: member.role });
    return { ok: true, businessId, memberId, status: "removed" };
  }
);

app.post<{ Params: { invitationId: string }; Body: { decision?: string } }>(
  "/api/business-invitations/:invitationId/respond", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

    const invitationId = request.params.invitationId;
    const decision = String(request.body?.decision ?? "");
    if (!["accept", "decline"].includes(decision))
      return reply.code(400).send({ error: "Selecciona aceptar o rechazar." });
    const invitation = db.prepare("SELECT * FROM business_invitations WHERE id = ? AND invitee_character_id = ?")
      .get(invitationId, session.character.id) as {
        id: string; business_id: string; role: string; status: string;
      } | undefined;
    if (!invitation) return reply.code(404).send({ error: "La invitación no existe." });
    if (invitation.status !== "pending")
      return reply.code(409).send({ error: "Esta invitación ya fue respondida." });

    const respondedAt = now();
    if (decision === "decline") {
      db.prepare("UPDATE business_invitations SET status = 'declined', responded_at = ? WHERE id = ? AND status = 'pending'")
        .run(respondedAt, invitationId);
      audit(session.account.id, "business.invitation_declined", { invitationId });
      return { ok: true, status: "declined" };
    }

    try {
      const accept = db.transaction(() => {
        const current = db.prepare("SELECT status FROM business_invitations WHERE id = ? AND invitee_character_id = ?")
          .get(invitationId, session.character!.id) as { status: string } | undefined;
        if (!current || current.status !== "pending") throw new Error("INVITATION_ALREADY_RESPONDED");
        const business = db.prepare("SELECT status FROM player_businesses WHERE id = ?")
          .get(invitation.business_id) as { status: string } | undefined;
        if (!business || business.status !== "active") throw new Error("BUSINESS_NOT_ACTIVE");
        const existingMembership = db.prepare("SELECT 1 FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
          .get(invitation.business_id, session.character!.id);
        if (existingMembership) throw new Error("ALREADY_MEMBER");

        db.prepare("INSERT INTO business_members (business_id, character_id, role, status, joined_at) VALUES (?, ?, ?, 'active', ?)")
          .run(invitation.business_id, session.character!.id, invitation.role, respondedAt);
        db.prepare("UPDATE business_invitations SET status = 'accepted', responded_at = ? WHERE id = ? AND status = 'pending'")
          .run(respondedAt, invitationId);
      });
      accept();
    } catch (error) {
      if (error instanceof Error && error.message === "INVITATION_ALREADY_RESPONDED")
        return reply.code(409).send({ error: "Esta invitación ya fue respondida." });
      if (error instanceof Error && error.message === "BUSINESS_NOT_ACTIVE")
        return reply.code(409).send({ error: "El negocio ya no está disponible." });
      if (error instanceof Error && error.message === "ALREADY_MEMBER")
        return reply.code(409).send({ error: "Ya formas parte de este negocio." });
      request.log.error(error);
      return reply.code(409).send({ error: "No se pudo aceptar la invitación." });
    }

    audit(session.account.id, "business.invitation_accepted", { invitationId, businessId: invitation.business_id, role: invitation.role });
    return { ok: true, status: "accepted", businessId: invitation.business_id, role: invitation.role };
  }
);

app.post<{ Params: { businessId: string }; Body: {
  amountCents?: number;
  note?: string;
  idempotencyKey?: string;
} }>("/api/businesses/:businessId/capital", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const businessId = request.params.businessId;
  const amountCents = request.body?.amountCents;
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "Capital inicial";
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  if (!Number.isSafeInteger(amountCents) || Number(amountCents) < 1 || Number(amountCents) > 100_000_000)
    return reply.code(400).send({ error: "El aporte debe ser un importe válido en centavos." });
  if (note.length > 120)
    return reply.code(400).send({ error: "La descripción no puede superar 120 caracteres." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave del aporte." });

  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || membership.role !== "owner")
    return reply.code(403).send({ error: "Solo el propietario puede aportar capital en esta versión." });
  const business = db.prepare("SELECT status FROM player_businesses WHERE id = ?")
    .get(businessId) as { status: string } | undefined;
  if (!business || business.status !== "active")
    return reply.code(404).send({ error: "El negocio no está disponible." });

  const idempotencyKey = "business-capital:" + businessId + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, amount_cents FROM business_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; amount_cents: number } | undefined;
  if (previous) {
    if (previous.amount_cents !== amountCents)
      return reply.code(409).send({ error: "La clave del aporte ya se utilizó con otro importe." });
    const wallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    const personal = ensureWallet(session.character.id);
    return {
      ok: true, replayed: true, transactionId: previous.id,
      balanceCents: wallet.balance_cents, bankCents: personal.bank_cents
    };
  }

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes aportar capital mientras viajas." });
  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para operar." });
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  if (!getLocalityInfrastructure(character.province_id, character.locality_id).internet_available)
    return reply.code(503).send({ error: "No hay conexión a internet. No se ha realizado el aporte." });

  const transactionId = randomUUID();
  const createdAt = now();
  try {
    const contribute = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, amount_cents FROM business_transactions WHERE idempotency_key = ?")
        .get(idempotencyKey) as { id: string; amount_cents: number } | undefined;
      if (duplicate) {
        if (duplicate.amount_cents !== amountCents) throw new Error("IDEMPOTENCY_CONFLICT");
        return duplicate.id;
      }
      const debit = db.prepare("UPDATE player_wallets SET bank_cents = bank_cents - ?, updated_at = ? WHERE character_id = ? AND bank_cents >= ?")
        .run(amountCents, createdAt, session.character!.id, amountCents);
      if (debit.changes !== 1) throw new Error("INSUFFICIENT_FUNDS");
      db.prepare("UPDATE business_wallets SET balance_cents = balance_cents + ?, updated_at = ? WHERE business_id = ?")
        .run(amountCents, createdAt, businessId);
      db.prepare(`INSERT INTO business_transactions
        (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
        VALUES (?, ?, ?, ?, 'capital_contribution', ?, ?, ?)`)
        .run(transactionId, idempotencyKey, businessId, session.character!.id, amountCents, note, createdAt);
      return transactionId;
    });
    const committedId = contribute();
    const replayed = committedId !== transactionId;
    const wallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    const personal = ensureWallet(session.character.id);
    audit(session.account.id, "business.capital_contributed", { businessId, transactionId: committedId, amountCents, replayed });
    return reply.code(replayed ? 200 : 201).send({
      ok: true, replayed, transactionId: committedId,
      balanceCents: wallet.balance_cents, bankCents: personal.bank_cents
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_FUNDS")
      return reply.code(409).send({ error: "No tienes saldo bancario suficiente para aportar ese capital." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave del aporte ya se utilizó con otro importe." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar el aporte de capital." });
  }
});

app.post<{ Params: { businessId: string }; Body: {
  amountCents?: number;
  note?: string;
  idempotencyKey?: string;
} }>("/api/businesses/:businessId/expenses", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const businessId = request.params.businessId;
  const amountCents = request.body?.amountCents;
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "";
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  if (!Number.isSafeInteger(amountCents) || Number(amountCents) < 1 || Number(amountCents) > 100_000_000)
    return reply.code(400).send({ error: "El gasto debe ser un importe válido en centavos." });
  if (note.length < 3 || note.length > 120)
    return reply.code(400).send({ error: "Describe el gasto en entre 3 y 120 caracteres." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave del gasto." });

  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || membership.role !== "owner")
    return reply.code(403).send({ error: "Solo el propietario puede registrar gastos en esta versión." });
  const business = db.prepare("SELECT status FROM player_businesses WHERE id = ?")
    .get(businessId) as { status: string } | undefined;
  if (!business || business.status !== "active")
    return reply.code(404).send({ error: "El negocio no está disponible." });

  const idempotencyKey = "business-expense:" + businessId + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, amount_cents, note FROM business_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; amount_cents: number; note: string } | undefined;
  if (previous) {
    if (previous.amount_cents !== amountCents || previous.note !== note)
      return reply.code(409).send({ error: "La clave del gasto ya se utilizó con otros datos." });
    const wallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    return {
      ok: true, replayed: true, transactionId: previous.id,
      balanceCents: wallet.balance_cents
    };
  }

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes registrar gastos mientras viajas." });
  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para gestionar la caja." });
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  if (!getLocalityInfrastructure(character.province_id, character.locality_id).internet_available)
    return reply.code(503).send({ error: "No hay conexión a internet. No se ha registrado el gasto." });

  const transactionId = randomUUID();
  const createdAt = now();
  try {
    const registerExpense = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, amount_cents, note FROM business_transactions WHERE idempotency_key = ?")
        .get(idempotencyKey) as { id: string; amount_cents: number; note: string } | undefined;
      if (duplicate) {
        if (duplicate.amount_cents !== amountCents || duplicate.note !== note)
          throw new Error("IDEMPOTENCY_CONFLICT");
        return duplicate.id;
      }

      const debit = db.prepare("UPDATE business_wallets SET balance_cents = balance_cents - ?, updated_at = ? WHERE business_id = ? AND balance_cents >= ?")
        .run(amountCents, createdAt, businessId, amountCents);
      if (debit.changes !== 1) throw new Error("INSUFFICIENT_BUSINESS_FUNDS");

      db.prepare(`INSERT INTO business_transactions
        (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
        VALUES (?, ?, ?, ?, 'expense', ?, ?, ?)`)
        .run(transactionId, idempotencyKey, businessId, session.character!.id, amountCents, note, createdAt);
      return transactionId;
    });
    const committedId = registerExpense();
    const replayed = committedId !== transactionId;
    const wallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    audit(session.account.id, "business.expense_registered", {
      businessId, transactionId: committedId, amountCents, note, replayed
    });
    return reply.code(replayed ? 200 : 201).send({
      ok: true, replayed, transactionId: committedId,
      balanceCents: wallet.balance_cents, createdAt
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_BUSINESS_FUNDS")
      return reply.code(409).send({ error: "La caja empresarial no tiene saldo suficiente para ese gasto." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave del gasto ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar el gasto empresarial." });
  }
});

app.post<{ Params: { businessId: string }; Body: {
  itemId?: string;
  quantity?: number;
  idempotencyKey?: string;
} }>("/api/businesses/:businessId/inventory/deposit", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const businessId = request.params.businessId;
  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantity;
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  const item = findInventoryItem(itemId);
  if (!item || item.category === "documento")
    return reply.code(400).send({ error: "Ese objeto no se puede depositar en un negocio." });
  if (!Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > item.stackLimit)
    return reply.code(400).send({ error: "La cantidad no es válida para este objeto." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave del depósito." });

  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || !["owner", "manager"].includes(membership.role))
    return reply.code(403).send({ error: "No tienes permiso para administrar el inventario del negocio." });

  const business = db.prepare("SELECT province_id, locality_id, business_type, status FROM player_businesses WHERE id = ?")
    .get(businessId) as { province_id: string; locality_id: string; business_type: string; status: string } | undefined;
  if (!business || business.status !== "active")
    return reply.code(404).send({ error: "El negocio no está disponible." });
  if (business.business_type !== "local")
    return reply.code(409).send({ error: "El inventario físico solo está habilitado para negocios locales." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes mover inventario mientras viajas." });
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character || character.province_id !== business.province_id || character.locality_id !== business.locality_id)
    return reply.code(409).send({ error: "Debes estar en la misma localidad que el negocio para depositar objetos." });

  const idempotencyKey = "business-stock:" + businessId + ":" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, item_id, quantity FROM business_inventory_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; item_id: string; quantity: number } | undefined;
  if (previous) {
    if (previous.item_id !== itemId || previous.quantity !== quantity)
      return reply.code(409).send({ error: "La clave del depósito ya se utilizó con otros datos." });
    const stock = db.prepare("SELECT quantity FROM business_inventory WHERE business_id = ? AND item_id = ?")
      .get(businessId, itemId) as { quantity: number } | undefined;
    return { ok: true, replayed: true, transactionId: previous.id, itemId, quantity, businessStock: stock?.quantity ?? 0 };
  }

  const transactionId = randomUUID();
  const timestamp = now();
  try {
    const deposit = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, item_id, quantity FROM business_inventory_transactions WHERE idempotency_key = ?")
        .get(idempotencyKey) as { id: string; item_id: string; quantity: number } | undefined;
      if (duplicate) {
        if (duplicate.item_id !== itemId || duplicate.quantity !== quantity) throw new Error("IDEMPOTENCY_CONFLICT");
        return duplicate.id;
      }

      const debit = db.prepare("UPDATE player_inventory SET quantity = quantity - ?, updated_at = ? WHERE character_id = ? AND item_id = ? AND quantity >= ?")
        .run(quantity, timestamp, session.character!.id, itemId, quantity);
      if (debit.changes !== 1) throw new Error("INSUFFICIENT_PLAYER_STOCK");

      const credit = db.prepare(`INSERT INTO business_inventory (business_id, item_id, quantity, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(business_id, item_id) DO UPDATE SET
          quantity = business_inventory.quantity + excluded.quantity,
          updated_at = excluded.updated_at
        WHERE business_inventory.quantity + excluded.quantity <= ?`)
        .run(businessId, itemId, quantity, timestamp, item.stackLimit);
      if (credit.changes !== 1) throw new Error("BUSINESS_STACK_FULL");

      db.prepare(`INSERT INTO business_inventory_transactions
        (id, idempotency_key, business_id, character_id, item_id, quantity, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, businessId, session.character!.id, itemId, quantity, timestamp);
      return transactionId;
    });
    const committedId = deposit();
    const stock = db.prepare("SELECT quantity FROM business_inventory WHERE business_id = ? AND item_id = ?")
      .get(businessId, itemId) as { quantity: number };
    audit(session.account.id, "business.inventory_deposited", { businessId, itemId, quantity, transactionId: committedId });
    return reply.code(committedId === transactionId ? 201 : 200).send({
      ok: true, replayed: committedId !== transactionId, transactionId: committedId,
      itemId, quantity, businessStock: stock.quantity
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_PLAYER_STOCK")
      return reply.code(409).send({ error: "No tienes esa cantidad de objetos en tu inventario personal." });
    if (error instanceof Error && error.message === "BUSINESS_STACK_FULL")
      return reply.code(409).send({ error: "El inventario del negocio no tiene espacio para esa cantidad." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave del depósito ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo depositar el inventario del negocio." });
  }
});

app.post<{ Params: { businessId: string }; Body: {
  itemId?: string;
  unitPriceCents?: number;
  listed?: boolean;
} }>("/api/businesses/:businessId/products", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const businessId = request.params.businessId;
  const itemId = String(request.body?.itemId ?? "").trim();
  const unitPriceCents = request.body?.unitPriceCents;
  const listed = request.body?.listed !== false;
  const item = findInventoryItem(itemId);
  if (!item || item.category === "documento")
    return reply.code(400).send({ error: "Selecciona un objeto vendible del catálogo." });
  if (!Number.isSafeInteger(unitPriceCents) || Number(unitPriceCents) < 1 || Number(unitPriceCents) > 100_000_000)
    return reply.code(400).send({ error: "El precio debe ser un importe válido en centavos." });

  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || !["owner", "manager"].includes(membership.role))
    return reply.code(403).send({ error: "No tienes permiso para administrar el catálogo del negocio." });

  const business = db.prepare("SELECT business_type, status FROM player_businesses WHERE id = ?")
    .get(businessId) as { business_type: string; status: string } | undefined;
  if (!business || business.status !== "active")
    return reply.code(404).send({ error: "El negocio no está disponible." });
  if (business.business_type !== "local")
    return reply.code(409).send({ error: "El catálogo físico solo está habilitado para negocios locales." });

  const stock = db.prepare("SELECT quantity FROM business_inventory WHERE business_id = ? AND item_id = ?")
    .get(businessId, itemId) as { quantity: number } | undefined;
  if (listed && (!stock || stock.quantity < 1))
    return reply.code(409).send({ error: "Deposita al menos una unidad en el inventario antes de publicar el producto." });

  const timestamp = now();
  db.prepare(`INSERT INTO business_products (business_id, item_id, unit_price_cents, is_listed, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(business_id, item_id) DO UPDATE SET
      unit_price_cents = excluded.unit_price_cents,
      is_listed = excluded.is_listed,
      updated_at = excluded.updated_at`)
    .run(businessId, itemId, unitPriceCents, listed ? 1 : 0, timestamp);
  audit(session.account.id, "business.product_updated", { businessId, itemId, unitPriceCents, listed });
  return { ok: true, itemId, unitPriceCents, listed, stock: stock?.quantity ?? 0, updatedAt: timestamp };
});

app.delete<{ Params: { businessId: string; itemId: string } }>("/api/businesses/:businessId/products/:itemId", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(request.params.businessId, session.character.id) as { role: string } | undefined;
  if (!membership || !["owner", "manager"].includes(membership.role))
    return reply.code(403).send({ error: "No tienes permiso para administrar el catálogo del negocio." });

  const result = db.prepare("UPDATE business_products SET is_listed = 0, updated_at = ? WHERE business_id = ? AND item_id = ?")
    .run(now(), request.params.businessId, request.params.itemId);
  if (!result.changes) return reply.code(404).send({ error: "Ese producto no está publicado por el negocio." });
  audit(session.account.id, "business.product_unlisted", { businessId: request.params.businessId, itemId: request.params.itemId });
  return { ok: true, listed: false };
});

app.get("/api/business-market", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit") return reply.code(409).send({ error: "Los negocios locales estarán visibles cuando llegues." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  const services = getLocalityInfrastructure(character.province_id, character.locality_id);

  const rows = db.prepare(`SELECT b.id AS business_id, b.name AS business_name, b.description,
      b.owner_character_id, bp.item_id, bp.unit_price_cents, bi.quantity
    FROM player_businesses b
    JOIN business_products bp ON bp.business_id = b.id AND bp.is_listed = 1
    JOIN business_inventory bi ON bi.business_id = bp.business_id AND bi.item_id = bp.item_id
    WHERE b.status = 'active' AND b.business_type = 'local'
      AND b.province_id = ? AND b.locality_id = ? AND bi.quantity > 0
    ORDER BY b.name COLLATE NOCASE, bp.item_id`)
    .all(character.province_id, character.locality_id) as {
      business_id: string; business_name: string; description: string; owner_character_id: string;
      item_id: string; unit_price_cents: number; quantity: number;
    }[];

  const purchaseRows = db.prepare(`SELECT bs.id, bs.business_id, b.name AS business_name,
      bs.item_id, bs.quantity, bs.unit_price_cents, bs.total_price_cents,
      bs.payment_method, bs.created_at
    FROM business_sales bs
    JOIN player_businesses b ON b.id = bs.business_id
    WHERE bs.buyer_character_id = ?
    ORDER BY bs.created_at DESC
    LIMIT 20`)
    .all(session.character.id) as {
      id: string; business_id: string; business_name: string; item_id: string;
      quantity: number; unit_price_cents: number; total_price_cents: number;
      payment_method: "bank" | "cash"; created_at: string;
    }[];

  return {
    locality: { provinceId: character.province_id, localityId: character.locality_id },
    mobileNetworkAvailable: Boolean(services.mobile_network_available),
    internetAvailable: Boolean(services.internet_available),
    internetQualityPercent: services.internet_quality_percent,
    internetMode: services.network_mode,
    latencyMs: services.latency_ms,
    downloadMbps: services.download_mbps,
    stores: [...new Set(rows.map((row) => row.business_id))].map((businessId) => {
      const businessRows = rows.filter((row) => row.business_id === businessId);
      const first = businessRows[0];
      return {
        businessId,
        name: first.business_name,
        description: first.description,
        isOwner: first.owner_character_id === session.character?.id,
        items: businessRows.map((row) => {
          const item = findInventoryItem(row.item_id);
          return {
            itemId: row.item_id,
            name: item?.name ?? row.item_id,
            description: item?.description ?? "",
            icon: item?.icon ?? "▦",
            category: item?.category ?? "material",
            stackLimit: item?.stackLimit ?? 100,
            unitPriceCents: row.unit_price_cents,
            stock: row.quantity
          };
        })
      };
    }),
    purchases: purchaseRows.map((purchase) => ({
      id: purchase.id,
      businessId: purchase.business_id,
      businessName: purchase.business_name,
      itemId: purchase.item_id,
      productName: findInventoryItem(purchase.item_id)?.name ?? purchase.item_id,
      quantity: purchase.quantity,
      unitPriceCents: purchase.unit_price_cents,
      totalPriceCents: purchase.total_price_cents,
      paymentMethod: purchase.payment_method,
      createdAt: purchase.created_at
    }))
  };
});

app.post<{ Body: {
  businessId?: string;
  itemId?: string;
  quantity?: number;
  paymentMethod?: string;
  idempotencyKey?: string;
} }>("/api/business-market/purchase", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const businessId = String(request.body?.businessId ?? "").trim();
  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantity;
  const paymentMethod = String(request.body?.paymentMethod ?? "bank");
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  const definition = findInventoryItem(itemId);

  if (!businessId) return reply.code(400).send({ error: "Selecciona un negocio." });
  if (!definition || definition.category === "documento")
    return reply.code(400).send({ error: "Ese producto no se puede comprar." });
  if (!Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > definition.stackLimit)
    return reply.code(400).send({ error: "La cantidad no es válida para este producto." });
  if (paymentMethod !== "bank" && paymentMethod !== "cash")
    return reply.code(400).send({ error: "Selecciona un método de pago válido." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de compra." });

  const idempotencyKey = "business-sale:" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, business_id, item_id, quantity, total_price_cents, payment_method FROM business_sales WHERE idempotency_key = ?")
    .get(idempotencyKey) as {
      id: string; business_id: string; item_id: string; quantity: number;
      total_price_cents: number; payment_method: "bank" | "cash";
    } | undefined;
  if (previous) {
    if (previous.business_id !== businessId || previous.item_id !== itemId
      || previous.quantity !== quantity || previous.payment_method !== paymentMethod)
      return reply.code(409).send({ error: "La clave de esta compra ya se utilizó con otros datos." });
    const wallet = ensureWallet(session.character.id);
    return {
      ok: true, replayed: true, transactionId: previous.id,
      totalPriceCents: previous.total_price_cents, paymentMethod,
      cashCents: wallet.cash_cents, bankCents: wallet.bank_cents
    };
  }

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes comprar mientras estás viajando." });
  const buyerLocation = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!buyerLocation) return reply.code(404).send({ error: "Personaje no encontrado." });

  const services = getLocalityInfrastructure(buyerLocation.province_id, buyerLocation.locality_id);
  if (!services.internet_available)
    return reply.code(503).send({ error: "No hay conexión a internet. No se ha realizado el cobro." });
  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para pagar." });

  const business = db.prepare(`SELECT id, owner_character_id, province_id, locality_id, status, business_type
    FROM player_businesses WHERE id = ?`)
    .get(businessId) as {
      id: string; owner_character_id: string; province_id: string; locality_id: string;
      status: string; business_type: string;
    } | undefined;
  if (!business || business.status !== "active" || business.business_type !== "local")
    return reply.code(404).send({ error: "El negocio no está disponible para compras locales." });
  const isBusinessMember = db.prepare("SELECT 1 FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id);
  if (isBusinessMember)
    return reply.code(409).send({ error: "Los integrantes no pueden comprar existencias de su propio negocio." });
  if (business.province_id !== buyerLocation.province_id || business.locality_id !== buyerLocation.locality_id)
    return reply.code(409).send({ error: "Debes estar en la misma localidad que el negocio." });

  const product = db.prepare(`SELECT bp.unit_price_cents, bi.quantity
    FROM business_products bp
    JOIN business_inventory bi ON bi.business_id = bp.business_id AND bi.item_id = bp.item_id
    WHERE bp.business_id = ? AND bp.item_id = ? AND bp.is_listed = 1`)
    .get(businessId, itemId) as { unit_price_cents: number; quantity: number } | undefined;
  if (!product || product.quantity < Number(quantity))
    return reply.code(409).send({ error: "El negocio no tiene existencias suficientes." });
  const totalPriceCents = product.unit_price_cents * Number(quantity);
  if (!Number.isSafeInteger(totalPriceCents) || totalPriceCents < 1)
    return reply.code(400).send({ error: "El importe de la compra no es válido." });

  const recent = db.prepare("SELECT COUNT(*) AS count FROM business_sales WHERE buyer_character_id = ? AND created_at >= ?")
    .get(session.character.id, new Date(Date.now() - 60_000).toISOString()) as { count: number };
  if (recent.count >= 10)
    return reply.code(429).send({ error: "Has realizado demasiadas compras a negocios. Espera un minuto." });

  const transactionId = randomUUID();
  const timestamp = now();
  try {
    const purchase = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, business_id, item_id, quantity, total_price_cents, payment_method FROM business_sales WHERE idempotency_key = ?")
        .get(idempotencyKey) as {
          id: string; business_id: string; item_id: string; quantity: number;
          total_price_cents: number; payment_method: "bank" | "cash";
        } | undefined;
      if (duplicate) {
        if (duplicate.business_id !== businessId || duplicate.item_id !== itemId
          || duplicate.quantity !== quantity || duplicate.payment_method !== paymentMethod)
          throw new Error("IDEMPOTENCY_CONFLICT");
        const wallet = ensureWallet(session.character!.id);
        return {
          transactionId: duplicate.id, replayed: true,
          totalPriceCents: duplicate.total_price_cents,
          cashCents: wallet.cash_cents, bankCents: wallet.bank_cents
        };
      }

      const debit = paymentMethod === "bank"
        ? db.prepare("UPDATE player_wallets SET bank_cents = bank_cents - ?, updated_at = ? WHERE character_id = ? AND bank_cents >= ?")
            .run(totalPriceCents, timestamp, session.character!.id, totalPriceCents)
        : db.prepare("UPDATE player_wallets SET cash_cents = cash_cents - ?, updated_at = ? WHERE character_id = ? AND cash_cents >= ?")
            .run(totalPriceCents, timestamp, session.character!.id, totalPriceCents);
      if (debit.changes !== 1) throw new Error(paymentMethod === "bank" ? "INSUFFICIENT_BANK" : "INSUFFICIENT_CASH");

      const stockDebit = db.prepare("UPDATE business_inventory SET quantity = quantity - ?, updated_at = ? WHERE business_id = ? AND item_id = ? AND quantity >= ?")
        .run(quantity, timestamp, businessId, itemId, quantity);
      if (stockDebit.changes !== 1) throw new Error("BUSINESS_OUT_OF_STOCK");

      const inventoryCredit = db.prepare(`INSERT INTO player_inventory (character_id, item_id, quantity, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(character_id, item_id) DO UPDATE SET
          quantity = player_inventory.quantity + excluded.quantity,
          updated_at = excluded.updated_at
        WHERE player_inventory.quantity + excluded.quantity <= ?`)
        .run(session.character!.id, itemId, quantity, timestamp, definition.stackLimit);
      if (inventoryCredit.changes !== 1) throw new Error("PLAYER_STACK_FULL");

      db.prepare("UPDATE business_wallets SET balance_cents = balance_cents + ?, updated_at = ? WHERE business_id = ?")
        .run(totalPriceCents, timestamp, businessId);
      db.prepare(`INSERT INTO business_sales
        (id, idempotency_key, business_id, buyer_character_id, item_id, quantity,
          unit_price_cents, total_price_cents, payment_method, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, businessId, session.character!.id, itemId,
          quantity, product.unit_price_cents, totalPriceCents, paymentMethod, timestamp);
      db.prepare(`INSERT INTO business_transactions
        (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
        VALUES (?, ?, ?, ?, 'sale', ?, ?, ?)`)
        .run(randomUUID(), "business-ledger:" + idempotencyKey, businessId, session.character!.id,
          totalPriceCents, "Venta de " + definition.name + " × " + quantity, timestamp);

      const wallet = ensureWallet(session.character!.id);
      return {
        transactionId, replayed: false, totalPriceCents,
        cashCents: wallet.cash_cents, bankCents: wallet.bank_cents
      };
    });

    const result = purchase();
    audit(session.account.id, "business.market_purchase", {
      businessId, itemId, quantity, paymentMethod, transactionId: result.transactionId, replayed: result.replayed
    });
    return reply.code(result.replayed ? 200 : 201).send({
      ok: true, ...result, businessId, itemId, quantity, paymentMethod, createdAt: timestamp
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_BANK")
      return reply.code(409).send({ error: "No tienes saldo bancario suficiente para esta compra." });
    if (error instanceof Error && error.message === "INSUFFICIENT_CASH")
      return reply.code(409).send({ error: "No tienes efectivo suficiente para esta compra." });
    if (error instanceof Error && error.message === "BUSINESS_OUT_OF_STOCK")
      return reply.code(409).send({ error: "El negocio ya no tiene existencias suficientes." });
    if (error instanceof Error && error.message === "PLAYER_STACK_FULL")
      return reply.code(409).send({ error: "No tienes espacio suficiente en tu inventario personal." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de esta compra ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar la compra al negocio." });
  }
});

app.post<{ Params: { businessId: string }; Body: {
  buyerCharacterId?: string;
  itemId?: string;
  quantity?: number;
  paymentMethod?: string;
  idempotencyKey?: string;
} }>("/api/businesses/:businessId/pos-sale", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const businessId = request.params.businessId;
  const buyerId = String(request.body?.buyerCharacterId ?? "").trim();
  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantity;
  const paymentMethod = String(request.body?.paymentMethod ?? "bank");
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  const definition = findInventoryItem(itemId);

  if (!buyerId || buyerId === session.character.id)
    return reply.code(400).send({ error: "Selecciona un cliente válido." });
  if (!definition || definition.category === "documento")
    return reply.code(400).send({ error: "Ese producto no se puede vender." });
  if (!Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > definition.stackLimit)
    return reply.code(400).send({ error: "La cantidad no es válida para este producto." });
  if (paymentMethod !== "bank" && paymentMethod !== "cash")
    return reply.code(400).send({ error: "Selecciona un método de pago válido." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de la venta." });

  const sellerMembership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!sellerMembership || !["owner", "manager", "cashier"].includes(sellerMembership.role))
    return reply.code(403).send({ error: "Tu rol no tiene permiso para cobrar ventas." });

  const idempotencyKey = "business-pos:" + businessId + ":" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, business_id, buyer_character_id, item_id, quantity, total_price_cents, payment_method FROM business_sales WHERE idempotency_key = ?")
    .get(idempotencyKey) as {
      id: string; business_id: string; buyer_character_id: string; item_id: string;
      quantity: number; total_price_cents: number; payment_method: "bank" | "cash";
    } | undefined;
  if (previous) {
    if (previous.business_id !== businessId || previous.buyer_character_id !== buyerId
      || previous.item_id !== itemId || previous.quantity !== quantity || previous.payment_method !== paymentMethod)
      return reply.code(409).send({ error: "La clave de esta venta ya se utilizó con otros datos." });
    const buyerWallet = ensureWallet(buyerId);
    return {
      ok: true, replayed: true, transactionId: previous.id,
      totalPriceCents: previous.total_price_cents, paymentMethod,
      buyerCashCents: buyerWallet.cash_cents, buyerBankCents: buyerWallet.bank_cents
    };
  }

  const business = db.prepare("SELECT owner_character_id, province_id, locality_id, business_type, status FROM player_businesses WHERE id = ?")
    .get(businessId) as {
      owner_character_id: string; province_id: string; locality_id: string;
      business_type: string; status: string;
    } | undefined;
  if (!business || business.status !== "active" || business.business_type !== "local")
    return reply.code(404).send({ error: "El negocio local no está disponible." });

  const buyerMembership = db.prepare("SELECT 1 FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, buyerId);
  if (buyerMembership)
    return reply.code(409).send({ error: "Los integrantes del negocio no pueden ser clientes de su propio POS." });

  const isContact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(session.character.id, buyerId);
  if (!isContact) return reply.code(403).send({ error: "El cliente debe estar en tu agenda antes de cobrarle." });
  if (getCommunicationBlock(session.character.id, buyerId).blocked)
    return reply.code(403).send({ error: "La comunicación con este cliente está restringida." });

  const sellerTravel = refreshTravel(session.character.id);
  const buyerTravel = refreshTravel(buyerId);
  if (sellerTravel.status === "in_transit" || buyerTravel.status === "in_transit")
    return reply.code(409).send({ error: "El vendedor y el cliente deben estar en una localidad, fuera de viaje." });

  const seller = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  const buyer = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(buyerId) as { province_id: string; locality_id: string } | undefined;
  if (!seller || !buyer) return reply.code(404).send({ error: "No se encontró al vendedor o al cliente." });
  const isAtBusiness = seller.province_id === business.province_id && seller.locality_id === business.locality_id;
  const buyerIsNearby = buyer.province_id === business.province_id && buyer.locality_id === business.locality_id;
  if (!isAtBusiness || !buyerIsNearby)
    return reply.code(409).send({ error: "El vendedor y el cliente deben estar en la localidad del negocio." });

  const services = getLocalityInfrastructure(business.province_id, business.locality_id);
  if (!services.internet_available)
    return reply.code(503).send({ error: "No hay conexión a internet para procesar la venta." });
  const sellerPhone = updatePhoneBattery(session.character.id);
  if (!sellerPhone.is_powered_on || sellerPhone.battery_percent <= 0)
    return reply.code(409).send({ error: "El terminal del negocio necesita batería y estar encendido." });
  if (paymentMethod === "bank") {
    const buyerPhone = updatePhoneBattery(buyerId);
    if (!buyerPhone.is_powered_on || buyerPhone.battery_percent <= 0)
      return reply.code(409).send({ error: "El cliente necesita el teléfono encendido y con batería para pagar con el banco." });
  }

  const product = db.prepare(`SELECT bp.unit_price_cents, bi.quantity
    FROM business_products bp
    JOIN business_inventory bi ON bi.business_id = bp.business_id AND bi.item_id = bp.item_id
    WHERE bp.business_id = ? AND bp.item_id = ? AND bp.is_listed = 1`)
    .get(businessId, itemId) as { unit_price_cents: number; quantity: number } | undefined;
  if (!product || product.quantity < Number(quantity))
    return reply.code(409).send({ error: "El negocio no tiene existencias suficientes." });
  const totalPriceCents = product.unit_price_cents * Number(quantity);
  if (!Number.isSafeInteger(totalPriceCents) || totalPriceCents < 1)
    return reply.code(400).send({ error: "El importe de la venta no es válido." });

  const recent = db.prepare("SELECT COUNT(*) AS count FROM business_transactions WHERE actor_character_id = ? AND kind = 'sale' AND created_at >= ?")
    .get(session.character.id, new Date(Date.now() - 60_000).toISOString()) as { count: number };
  if (recent.count >= 20)
    return reply.code(429).send({ error: "Has procesado demasiadas ventas. Espera un minuto." });

  const transactionId = randomUUID();
  const timestamp = now();
  try {
    const processSale = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, business_id, buyer_character_id, item_id, quantity, total_price_cents, payment_method FROM business_sales WHERE idempotency_key = ?")
        .get(idempotencyKey) as {
          id: string; business_id: string; buyer_character_id: string; item_id: string;
          quantity: number; total_price_cents: number; payment_method: "bank" | "cash";
        } | undefined;
      if (duplicate) {
        if (duplicate.business_id !== businessId || duplicate.buyer_character_id !== buyerId
          || duplicate.item_id !== itemId || duplicate.quantity !== quantity || duplicate.payment_method !== paymentMethod)
          throw new Error("IDEMPOTENCY_CONFLICT");
        const wallet = ensureWallet(buyerId);
        return {
          transactionId: duplicate.id, replayed: true,
          totalPriceCents: duplicate.total_price_cents,
          buyerCashCents: wallet.cash_cents, buyerBankCents: wallet.bank_cents
        };
      }

      ensureWallet(buyerId);
      const debit = paymentMethod === "bank"
        ? db.prepare("UPDATE player_wallets SET bank_cents = bank_cents - ?, updated_at = ? WHERE character_id = ? AND bank_cents >= ?")
            .run(totalPriceCents, timestamp, buyerId, totalPriceCents)
        : db.prepare("UPDATE player_wallets SET cash_cents = cash_cents - ?, updated_at = ? WHERE character_id = ? AND cash_cents >= ?")
            .run(totalPriceCents, timestamp, buyerId, totalPriceCents);
      if (debit.changes !== 1) throw new Error(paymentMethod === "bank" ? "INSUFFICIENT_BANK" : "INSUFFICIENT_CASH");

      const stockDebit = db.prepare("UPDATE business_inventory SET quantity = quantity - ?, updated_at = ? WHERE business_id = ? AND item_id = ? AND quantity >= ?")
        .run(quantity, timestamp, businessId, itemId, quantity);
      if (stockDebit.changes !== 1) throw new Error("BUSINESS_OUT_OF_STOCK");

      const inventoryCredit = db.prepare(`INSERT INTO player_inventory (character_id, item_id, quantity, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(character_id, item_id) DO UPDATE SET
          quantity = player_inventory.quantity + excluded.quantity,
          updated_at = excluded.updated_at
        WHERE player_inventory.quantity + excluded.quantity <= ?`)
        .run(buyerId, itemId, quantity, timestamp, definition.stackLimit);
      if (inventoryCredit.changes !== 1) throw new Error("PLAYER_STACK_FULL");

      db.prepare("UPDATE business_wallets SET balance_cents = balance_cents + ?, updated_at = ? WHERE business_id = ?")
        .run(totalPriceCents, timestamp, businessId);
      db.prepare(`INSERT INTO business_sales
        (id, idempotency_key, business_id, buyer_character_id, item_id, quantity,
          unit_price_cents, total_price_cents, payment_method, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, businessId, buyerId, itemId,
          quantity, product.unit_price_cents, totalPriceCents, paymentMethod, timestamp);
      db.prepare(`INSERT INTO business_transactions
        (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
        VALUES (?, ?, ?, ?, 'sale', ?, ?, ?)`)
        .run(randomUUID(), "business-pos-ledger:" + idempotencyKey, businessId, session.character!.id,
          totalPriceCents, "Venta POS de " + definition.name + " × " + quantity, timestamp);

      const wallet = ensureWallet(buyerId);
      return {
        transactionId, replayed: false, totalPriceCents,
        buyerCashCents: wallet.cash_cents, buyerBankCents: wallet.bank_cents
      };
    });

    const result = processSale();
    audit(session.account.id, "business.pos_sale", {
      businessId, buyerId, itemId, quantity, paymentMethod, transactionId: result.transactionId, replayed: result.replayed
    });
    return reply.code(result.replayed ? 200 : 201).send({
      ok: true, ...result, businessId, buyerId, itemId, quantity, paymentMethod, createdAt: timestamp
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_BANK")
      return reply.code(409).send({ error: "El cliente no tiene saldo bancario suficiente." });
    if (error instanceof Error && error.message === "INSUFFICIENT_CASH")
      return reply.code(409).send({ error: "El cliente no tiene efectivo suficiente." });
    if (error instanceof Error && error.message === "BUSINESS_OUT_OF_STOCK")
      return reply.code(409).send({ error: "El negocio ya no tiene existencias suficientes." });
    if (error instanceof Error && error.message === "PLAYER_STACK_FULL")
      return reply.code(409).send({ error: "El inventario del cliente no tiene espacio para ese producto." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de esta venta ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo procesar la venta desde el terminal." });
  }
});


app.patch<{
  Params: { businessId: string };
  Body: {
    autoSalesEnabled?: boolean;
    autoRestockEnabled?: boolean;
    restockThreshold?: number;
    restockQuantity?: number;
  };
}>("/api/businesses/:businessId/automation", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const businessId = request.params.businessId;
  const membership = db.prepare(`SELECT bm.role, b.business_type, b.status
    FROM business_members bm
    JOIN player_businesses b ON b.id = bm.business_id
    WHERE bm.business_id = ? AND bm.character_id = ? AND bm.status = 'active'`)
    .get(businessId, session.character.id) as {
      role: string; business_type: string; status: string;
    } | undefined;
  if (!membership || !["owner", "manager"].includes(membership.role))
    return reply.code(403).send({ error: "Solo el propietario o encargado puede configurar la automatización." });
  if (membership.business_type !== "local" || membership.status !== "active")
    return reply.code(409).send({ error: "La automatización solo está disponible en negocios locales activos." });

  const autoSalesEnabled = request.body?.autoSalesEnabled;
  const autoRestockEnabled = request.body?.autoRestockEnabled;
  const restockThreshold = Number(request.body?.restockThreshold);
  const restockQuantity = Number(request.body?.restockQuantity);
  if (typeof autoSalesEnabled !== "boolean" || typeof autoRestockEnabled !== "boolean"
    || !Number.isSafeInteger(restockThreshold) || restockThreshold < 1 || restockThreshold > 100
    || !Number.isSafeInteger(restockQuantity) || restockQuantity < 1 || restockQuantity > 100)
    return reply.code(400).send({ error: "Revisa las opciones de automatización y las cantidades configuradas." });

  if (autoRestockEnabled && !hasBusinessTalent(businessId, "almacenero", "reposicion-automatica"))
    return reply.code(409).send({ error: "Para activar la reposición automática necesitas un almacenero del equipo con ese talento desbloqueado." });

  processBusinessAutomation(businessId);
  configureBusinessAutomation(businessId, {
    autoSalesEnabled, autoRestockEnabled, restockThreshold, restockQuantity
  });
  audit(session.account.id, "business.automation_updated", {
    businessId, autoSalesEnabled, autoRestockEnabled, restockThreshold, restockQuantity
  });
  return { ok: true, automation: getBusinessAutomationSnapshot(businessId) };
});

app.post<{
  Params: { businessId: string };
  Body: { itemId?: string; quantity?: number; idempotencyKey?: string };
}>("/api/businesses/:businessId/supplier-order", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const businessId = request.params.businessId;
  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantity;
  const idempotencyKey = String(request.body?.idempotencyKey ?? "").trim();
  const membership = db.prepare(`SELECT bm.role, b.business_type, b.status
    FROM business_members bm
    JOIN player_businesses b ON b.id = bm.business_id
    WHERE bm.business_id = ? AND bm.character_id = ? AND bm.status = 'active'`)
    .get(businessId, session.character.id) as {
      role: string; business_type: string; status: string;
    } | undefined;

  const canOrder = Boolean(membership && (
    ["owner", "manager"].includes(membership.role)
    || (membership.role === "worker" && hasBusinessTalent(businessId, "almacenero", "control-inventario"))
  ));
  if (!membership || !canOrder)
    return reply.code(403).send({ error: "Tu rol o tus talentos no permiten realizar compras mayoristas." });
  if (membership.business_type !== "local" || membership.status !== "active")
    return reply.code(409).send({ error: "Las compras mayoristas solo están disponibles en negocios locales activos." });
  const inventoryControlRank = getActiveBusinessTalentRank(businessId, "almacenero", "control-inventario");
  const maximumOrderQuantity = Math.min(150, 100 + Math.max(0, inventoryControlRank - 1) * 25);
  if (!itemId || itemId.length > 80 || !Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > maximumOrderQuantity)
    return reply.code(400).send({ error: "Selecciona un producto y una cantidad entre 1 y " + maximumOrderQuantity + "." });
  if (idempotencyKey.length < 8 || idempotencyKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de esta compra." });

  processBusinessAutomation(businessId);
  try {
    const result = createManualSupplierOrder({
      businessId,
      actorCharacterId: session.character.id,
      itemId,
      quantity: Number(quantity),
      suppliedKey: idempotencyKey
    });
    audit(session.account.id, "business.supplier_order", {
      businessId, itemId, quantity, totalCostCents: result.totalCostCents, replayed: result.replayed
    });
    return reply.code(result.replayed ? 200 : 201).send(result);
  } catch (error) {
    if (error instanceof Error && error.message === "PRODUCT_NOT_AVAILABLE")
      return reply.code(404).send({ error: "Ese producto no está disponible en el catálogo mayorista." });
    if (error instanceof Error && error.message === "INSUFFICIENT_BUSINESS_FUNDS")
      return reply.code(409).send({ error: "La caja empresarial no tiene fondos suficientes para esa compra." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de esta compra ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar la compra mayorista." });
  }
});

app.get("/api/economy", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const wallet = ensureWallet(session.character.id);
  const transactions = db.prepare(`SELECT t.id, t.kind, t.sender_character_id, t.recipient_character_id,
      t.amount_cents, t.note, t.created_at,
      sender.display_name AS sender_name,
      recipient.display_name AS recipient_name
    FROM economy_transactions t
    LEFT JOIN characters sender ON sender.id = t.sender_character_id
    JOIN characters recipient ON recipient.id = t.recipient_character_id
    WHERE t.sender_character_id = ? OR t.recipient_character_id = ?
    ORDER BY t.created_at DESC
    LIMIT 30`)
    .all(session.character.id, session.character.id) as {
      id: string;
      kind: string;
      sender_character_id: string | null;
      recipient_character_id: string;
      amount_cents: number;
      note: string;
      created_at: string;
      sender_name: string | null;
      recipient_name: string;
    }[];

  const cashTransactions = db.prepare(`SELECT id, kind, amount_cents, note, created_at
    FROM wallet_cash_transactions
    WHERE character_id = ?
    ORDER BY created_at DESC
    LIMIT 30`)
    .all(session.character.id) as {
      id: string;
      kind: "deposit" | "withdraw";
      amount_cents: number;
      note: string;
      created_at: string;
    }[];

  const ledger = [
    ...transactions.map((item) => ({
      id: item.id,
      kind: item.kind,
      direction: item.sender_character_id === session.character?.id ? "outgoing"
        : item.kind === "grant" ? "credit" : "incoming",
      otherPlayer: item.sender_character_id === session.character?.id
        ? item.recipient_name
        : item.sender_name || "Administración",
      amountCents: item.amount_cents,
      note: item.note,
      createdAt: item.created_at
    })),
    ...cashTransactions.map((item) => ({
      id: item.id,
      kind: item.kind,
      direction: item.kind === "deposit" ? "incoming" : "outgoing",
      otherPlayer: "Cajero automático",
      amountCents: item.amount_cents,
      note: item.note,
      createdAt: item.created_at
    }))
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 30);

  return {
    currency: "CUP",
    cashCents: wallet.cash_cents,
    bankCents: wallet.bank_cents,
    updatedAt: wallet.updated_at,
    transactions: ledger
  };
});app.post<{ Body: {
  recipientId?: string;
  amountCents?: number;
  note?: string;
  idempotencyKey?: string;
} }>("/api/economy/transfer", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const recipientId = String(request.body?.recipientId ?? "").trim();
  const amountCents = request.body?.amountCents;
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "";
  const idempotencyInput = String(request.body?.idempotencyKey ?? "").trim();

  if (!recipientId || recipientId === session.character.id)
    return reply.code(400).send({ error: "Selecciona un destinatario válido." });
  if (!Number.isSafeInteger(amountCents) || Number(amountCents) < 1 || Number(amountCents) > 100_000_000)
    return reply.code(400).send({ error: "El importe debe ser un número entero de centavos mayor que cero." });
  if (note.length > 120)
    return reply.code(400).send({ error: "La descripción no puede superar 120 caracteres." });
  if (idempotencyInput.length < 8 || idempotencyInput.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de la operación. Inténtalo otra vez." });

  const idempotencyKey = "transfer:" + session.character.id + ":" + idempotencyInput;
  const previous = db.prepare("SELECT id, recipient_character_id, amount_cents FROM economy_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; recipient_character_id: string; amount_cents: number } | undefined;
  if (previous) {
    if (previous.recipient_character_id !== recipientId || previous.amount_cents !== amountCents)
      return reply.code(409).send({ error: "La clave de esta operación ya se utilizó con otros datos." });
    const wallet = ensureWallet(session.character.id);
    return {
      ok: true, replayed: true, transactionId: previous.id,
      amountCents: previous.amount_cents, bankCents: wallet.bank_cents
    };
  }

  const isContact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(session.character.id, recipientId);
  if (!isContact) return reply.code(403).send({ error: "Solo puedes transferir a un ciudadano de tu agenda." });
  if (getCommunicationBlock(session.character.id, recipientId).blocked)
    return reply.code(403).send({ error: "No puedes transferir a un ciudadano con comunicación restringida." });
  const recipient = db.prepare("SELECT id FROM characters WHERE id = ?").get(recipientId);
  if (!recipient) return reply.code(404).send({ error: "El destinatario no existe." });

  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para operar con el banco." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes consultar mensajes mientras estás viajando." });

  const currentCharacter = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!currentCharacter) return reply.code(404).send({ error: "Personaje no encontrado." });
  const services = getLocalityInfrastructure(currentCharacter.province_id, currentCharacter.locality_id);
  if (!services.internet_available)
    return reply.code(503).send({ error: "La conexión a internet está interrumpida en tu localidad. La transferencia no se ha enviado." });

  const cutoff = new Date(Date.now() - 60_000).toISOString();
  const recent = db.prepare(`SELECT COUNT(*) AS count FROM economy_transactions
    WHERE sender_character_id = ? AND kind = 'transfer' AND created_at >= ?`)
    .get(session.character.id, cutoff) as { count: number };
  if (recent.count >= 6)
    return reply.code(429).send({ error: "Has realizado demasiadas transferencias. Espera un minuto." });

  const transactionId = randomUUID();
  const timestamp = now();
  try {
    const executeTransfer = db.transaction(() => {
      ensureWallet(session.character!.id);
      ensureWallet(recipientId);
      const debit = db.prepare("UPDATE player_wallets SET bank_cents = bank_cents - ?, updated_at = ? WHERE character_id = ? AND bank_cents >= ?")
        .run(amountCents, timestamp, session.character!.id, amountCents);
      if (debit.changes !== 1) throw new Error("INSUFFICIENT_FUNDS");

      db.prepare("UPDATE player_wallets SET bank_cents = bank_cents + ?, updated_at = ? WHERE character_id = ?")
        .run(amountCents, timestamp, recipientId);
      db.prepare(`INSERT INTO economy_transactions
        (id, idempotency_key, kind, sender_character_id, recipient_character_id, amount_cents, note, created_at)
        VALUES (?, ?, 'transfer', ?, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, session.character!.id, recipientId, amountCents, note, timestamp);
    });
    executeTransfer();
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_FUNDS")
      return reply.code(409).send({ error: "No tienes saldo bancario suficiente para esta transferencia." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo completar la transferencia. Comprueba el saldo e inténtalo otra vez." });
  }

  const wallet = ensureWallet(session.character.id);
  audit(session.account.id, "economy.transfer", { transactionId, recipientId, amountCents });
  return reply.code(201).send({
    ok: true, replayed: false, transactionId, amountCents,
    bankCents: wallet.bank_cents, createdAt: timestamp
  });
});

app.post<{ Body: {
  characterId?: string;
  amountCents?: number;
  reason?: string;
  idempotencyKey?: string;
} }>("/api/admin/economy/grant", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Operaciones económicas administrativas no habilitadas." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const characterId = String(request.body?.characterId ?? "").trim();
  const amountCents = request.body?.amountCents;
  const reason = typeof request.body?.reason === "string" ? request.body.reason.trim() : "Asignación inicial";
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  if (!characterId) return reply.code(400).send({ error: "Debes indicar un personaje." });
  if (!Number.isSafeInteger(amountCents) || Number(amountCents) < 1 || Number(amountCents) > 100_000_000)
    return reply.code(400).send({ error: "El importe debe ser un número entero de centavos válido." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "Debes indicar una clave de operación válida." });
  if (reason.length > 120) return reply.code(400).send({ error: "El motivo no puede superar 120 caracteres." });
  if (!db.prepare("SELECT 1 FROM characters WHERE id = ?").get(characterId))
    return reply.code(404).send({ error: "El personaje no existe." });

  const idempotencyKey = "grant:" + suppliedKey;
  const previous = db.prepare("SELECT id, recipient_character_id, amount_cents FROM economy_transactions WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; recipient_character_id: string; amount_cents: number } | undefined;
  if (previous) {
    if (previous.recipient_character_id !== characterId || previous.amount_cents !== amountCents)
      return reply.code(409).send({ error: "La clave de esta operación ya se utilizó con otros datos." });
    const wallet = ensureWallet(characterId);
    return { ok: true, replayed: true, transactionId: previous.id, bankCents: wallet.bank_cents };
  }

  const transactionId = randomUUID();
  const timestamp = now();
  const grant = db.transaction(() => {
    ensureWallet(characterId);
    db.prepare("UPDATE player_wallets SET bank_cents = bank_cents + ?, updated_at = ? WHERE character_id = ?")
      .run(amountCents, timestamp, characterId);
    db.prepare(`INSERT INTO economy_transactions
      (id, idempotency_key, kind, sender_character_id, recipient_character_id, amount_cents, note, created_at)
      VALUES (?, ?, 'grant', NULL, ?, ?, ?, ?)`)
      .run(transactionId, idempotencyKey, characterId, amountCents, reason, timestamp);
  });
  grant();
  audit(null, "economy.admin_grant", { transactionId, characterId, amountCents, reason });
  return { ok: true, replayed: false, transactionId, bankCents: ensureWallet(characterId).bank_cents };
});

app.get("/api/contacts", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const contacts = db.prepare(`SELECT c.id, c.display_name, p.last_seen,
      (SELECT COUNT(*) FROM player_messages m
        WHERE m.sender_character_id = c.id
          AND m.recipient_character_id = pc.owner_character_id
          AND m.read_at IS NULL) AS unread_count,
      EXISTS(SELECT 1 FROM player_blocks b
        WHERE b.blocker_character_id = pc.owner_character_id
          AND b.blocked_character_id = c.id) AS blocked_by_you,
      EXISTS(SELECT 1 FROM player_blocks b
        WHERE b.blocker_character_id = c.id
          AND b.blocked_character_id = pc.owner_character_id) AS blocked_you
    FROM player_contacts pc
    JOIN characters c ON c.id = pc.contact_character_id
    LEFT JOIN player_presence p ON p.character_id = c.id AND p.last_seen >= ?
    WHERE pc.owner_character_id = ?
    ORDER BY c.display_name COLLATE NOCASE`)
    .all(cutoff, session.character.id) as
    {
      id: string;
      display_name: string;
      last_seen: string | null;
      unread_count: number;
      blocked_by_you: number;
      blocked_you: number;
    }[];

  return {
    contacts: contacts.map((contact) => ({
      id: contact.id,
      displayName: contact.display_name,
      online: Boolean(contact.last_seen),
      unreadCount: contact.unread_count,
      blockedByYou: Boolean(contact.blocked_by_you),
      blockedYou: Boolean(contact.blocked_you)
    }))
  };
});

app.post<{ Body: { targetCharacterId?: string } }>("/api/contacts", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const targetId = String(request.body?.targetCharacterId ?? "").trim();
  if (!targetId || targetId === session.character.id)
    return reply.code(400).send({ error: "Selecciona otro ciudadano válido." });

  const target = db.prepare("SELECT id, display_name FROM characters WHERE id = ?")
    .get(targetId) as { id: string; display_name: string } | undefined;
  if (!target) return reply.code(404).send({ error: "Ese ciudadano no existe." });

  const timestamp = now();
  const createMutualContacts = db.transaction((firstId: string, secondId: string, createdAt: string) => {
    db.prepare("INSERT OR IGNORE INTO player_contacts (owner_character_id, contact_character_id, created_at) VALUES (?, ?, ?)")
      .run(firstId, secondId, createdAt);
    db.prepare("INSERT OR IGNORE INTO player_contacts (owner_character_id, contact_character_id, created_at) VALUES (?, ?, ?)")
      .run(secondId, firstId, createdAt);
  });
  createMutualContacts(session.character.id, target.id, timestamp);

  audit(session.account.id, "contact.added", { contactCharacterId: target.id });
  return { ok: true, contact: { id: target.id, displayName: target.display_name } };
});

app.get<{ Params: { contactId: string } }>("/api/messages/:contactId", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travelStatus = refreshTravel(session.character.id);
  if (travelStatus.status === "in_transit")
    return reply.code(409).send({ error: "No puedes consultar mensajes mientras estás viajando." });

  const contactId = request.params.contactId;
  const isContact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(session.character.id, contactId);
  if (!isContact) return reply.code(403).send({ error: "Este ciudadano no está en tus contactos." });
  if (getCommunicationBlock(session.character.id, contactId).blocked)
    return reply.code(403).send({ error: "La comunicación con este ciudadano está restringida." });

  const currentCharacter = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!currentCharacter) return reply.code(404).send({ error: "Personaje no encontrado." });
  const network = getLocalityInfrastructure(currentCharacter.province_id, currentCharacter.locality_id);
  if (!network.internet_available)
    return reply.code(503).send({ error: "La conexión a internet está interrumpida en tu localidad. No puedes consultar mensajes ahora." });

  const timestamp = now();
  db.prepare(`UPDATE player_messages
    SET delivered_at = COALESCE(delivered_at, ?), read_at = ?
    WHERE sender_character_id = ? AND recipient_character_id = ? AND read_at IS NULL`)
    .run(timestamp, timestamp, contactId, session.character.id);

  const messages = db.prepare(`SELECT id, sender_character_id, recipient_character_id, body,
      sent_at, delivered_at, read_at
    FROM (
      SELECT * FROM player_messages
      WHERE (sender_character_id = ? AND recipient_character_id = ?)
         OR (sender_character_id = ? AND recipient_character_id = ?)
      ORDER BY sent_at DESC
      LIMIT 100
    )
    ORDER BY sent_at ASC`)
    .all(session.character.id, contactId, contactId, session.character.id) as
    { id: string; sender_character_id: string; recipient_character_id: string; body: string;
      sent_at: string; delivered_at: string | null; read_at: string | null }[];

  return {
    contactId,
    messages: messages.map((message) => ({
      id: message.id,
      senderId: message.sender_character_id,
      recipientId: message.recipient_character_id,
      text: message.body,
      sentAt: message.sent_at,
      deliveredAt: message.delivered_at,
      readAt: message.read_at,
      outgoing: message.sender_character_id === session.character?.id
    }))
  };
});

app.post<{ Body: { recipientId?: string; text?: string } }>("/api/messages", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const recipientId = String(request.body?.recipientId ?? "").trim();
  const body = typeof request.body?.text === "string" ? request.body.text.trim() : "";
  if (!recipientId || recipientId === session.character.id)
    return reply.code(400).send({ error: "Selecciona un contacto válido." });
  if (!body || body.length > 500)
    return reply.code(400).send({ error: "El mensaje debe tener entre 1 y 500 caracteres." });

  const isContact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(session.character.id, recipientId);
  if (!isContact) return reply.code(403).send({ error: "Agrega este ciudadano a tus contactos antes de escribirle." });
  if (getCommunicationBlock(session.character.id, recipientId).blocked)
    return reply.code(403).send({ error: "La comunicación con este ciudadano está restringida." });

  const senderTravel = refreshTravel(session.character.id);
  if (senderTravel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes enviar mensajes mientras estás viajando." });
  const recipientTravel = refreshTravel(recipientId);

  const sender = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  const recipient = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(recipientId) as { province_id: string; locality_id: string } | undefined;
  if (!sender || !recipient) return reply.code(404).send({ error: "No se encontró uno de los personajes." });

  const senderNetwork = getLocalityInfrastructure(sender.province_id, sender.locality_id);
  if (!senderNetwork.internet_available)
    return reply.code(503).send({ error: "No hay conexión a internet disponible en tu localidad." });

  const rateLimitStart = new Date(Date.now() - 60_000).toISOString();
  const recentMessages = db.prepare("SELECT COUNT(*) AS count FROM player_messages WHERE sender_character_id = ? AND sent_at >= ?")
    .get(session.character.id, rateLimitStart) as { count: number };
  if (recentMessages.count >= 12)
    return reply.code(429).send({ error: "Has enviado demasiados mensajes. Espera un minuto antes de continuar." });

  const recipientNetwork = recipientTravel.status === "in_transit"
    ? null
    : getLocalityInfrastructure(recipient.province_id, recipient.locality_id);
  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const recipientOnline = recipientTravel.status !== "in_transit"
    && db.prepare("SELECT 1 FROM player_presence WHERE character_id = ? AND last_seen >= ?")
      .get(recipientId, cutoff);
  const deliveredAt = recipientOnline && recipientNetwork?.internet_available ? now() : null;
  const messageId = randomUUID();
  const sentAt = now();

  db.prepare(`INSERT INTO player_messages
    (id, sender_character_id, recipient_character_id, body, sent_at, delivered_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(messageId, session.character.id, recipientId, body, sentAt, deliveredAt);

  audit(session.account.id, "message.sent", { messageId, recipientId });
  return {
    ok: true,
    message: {
      id: messageId,
      recipientId,
      text: body,
      sentAt,
      deliveredAt,
      status: deliveredAt ? "delivered" : "sent"
    }
  };
});

app.post<{ Body: { reportedCharacterId?: string; reason?: string; description?: string } }>("/api/reports", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const reportedCharacterId = String(request.body?.reportedCharacterId ?? "").trim();
  const reason = String(request.body?.reason ?? "");
  const description = typeof request.body?.description === "string" ? request.body.description.trim() : "";
  const allowedReasons = ["spam", "harassment", "impersonation", "cheating", "other"];

  if (!reportedCharacterId || reportedCharacterId === session.character.id)
    return reply.code(400).send({ error: "Selecciona un ciudadano válido para reportar." });
  if (!allowedReasons.includes(reason))
    return reply.code(400).send({ error: "Selecciona un motivo de reporte válido." });
  if (description.length > 500)
    return reply.code(400).send({ error: "La descripción no puede superar 500 caracteres." });

  const target = db.prepare("SELECT id FROM characters WHERE id = ?").get(reportedCharacterId);
  if (!target) return reply.code(404).send({ error: "Ese ciudadano no existe." });

  const reportId = randomUUID();
  const createdAt = now();
  db.prepare(`INSERT INTO player_reports
    (id, reporter_character_id, reported_character_id, reason, description, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(reportId, session.character.id, reportedCharacterId, reason, description, createdAt);
  audit(session.account.id, "player.reported", { reportId, reportedCharacterId, reason });

  return reply.code(201).send({ ok: true, reportId, status: "pending" });
});

app.setNotFoundHandler((request, reply) => {
  if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "Ruta API inexistente." });
  return reply.code(404).type("text/plain").send("No encontrado");
});


if (process.env.NODE_ENV !== "test") {
  const businessAutomationTimer = setInterval(() => {
    try {
      processAllBusinessAutomations();
      processAllLocalityInfrastructure();
    } catch (error) {
      app.log.error(error, "No se pudieron procesar las simulaciones económicas y de infraestructura.");
    }
  }, 60_000);
  businessAutomationTimer.unref();
}

if (process.env.NODE_ENV !== "test") {
  try {
    await app.listen({ port: PORT, host: "0.0.0.0" });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

export { app };
