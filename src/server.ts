import Fastify from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { resolve } from "node:path";
import argon2 from "argon2";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db, audit } from "./database.js";
import { HOUSEHOLD_BASE_LOAD_KW, settleHouseholdElectricityMeter as calculateHouseholdElectricityMeter } from "./household-electric-meter.js";
import {
  calculatePhoneAppDownloadMs,
  calculatePhoneSmsDelayMs,
  canPhoneExchangeSms,
  findPhoneApplication,
  findPhoneModel,
  getPhoneCallQualityLabel,
  MAX_PHONE_USED_PRICE_CENTS,
  PHONE_APPLICATIONS,
  PHONE_MODELS
} from "./phone-data.js";
import { calculateBatteryPercent, getTravelDurationSeconds } from "./game-rules.js";
import { calculateWorkShiftWage } from "./work-wages.js";
import { normalizeNearbyPlayerLimit } from "./world-presence.js";
import { assessPublicEnterpriseFinancialHealth, calculatePublicEnterpriseBalance, isValidPublicEnterpriseFinanceEntry } from "./public-enterprise-finance.js";
import { settlePowerFuelTank } from "./power-grid-fuel.js";
import { limitPowerStorageFlow, settlePowerStorage } from "./power-grid-storage.js";
import { advanceWaterNetwork, calculateWaterSectorState } from "./water-system.js";
import { advanceWaterSectorNetwork } from "./water-sector-network.js";
import { routeWaterThroughSegments } from "./water-pipe-network.js";
import { settleWaterRepair } from "./water-repair.js";
import { calculateMarketWarehouseDispatch, calculatePublicSupplyTravelProfile } from "./public-supply-logistics.js";
import { dispatchPublicMaintenanceOrders } from "./public-maintenance-dispatch.js";
import { allocateWaterAcrossNetwork, settleMainReservoirAfterSectorAllocation } from "./water-network-allocation.js";
import { calculateGeneratorOutput, dispatchProvincialPower } from "./power-grid-simulation.js";
import { findInventoryItem } from "./inventory-data.js";
import { calculateProductionPlan, PRODUCTION_RECIPES } from "./business-production.js";
import { PUBLIC_COMPANIES, findJobOffer } from "./job-data.js";
import { MARKET_PRODUCTS, findMarketProduct } from "./market-data.js";
import { registerFleetRoutes } from "./fleet.js";
import { calculateMessageSendDelayMs, calculateTelecomQualityScore, parseProvinceTelecomPage, TELECOM_OBSERVATION_SOURCE } from "./telecom-data.js";
import { calculateMobileNeighborhoodQuality, settleMobileCellSitePower } from "./mobile-network-simulation.js";
import {
  calculatePublicEnterpriseOperation,
  calculatePublicEnterpriseStaffing,
  PUBLIC_ENTERPRISE_STAFFING_DEFAULTS
} from "./public-enterprise-operations.js";

const app = Fastify({ logger: true, bodyLimit: 16_384 });
const PORT = Number(process.env.PORT ?? 3000);
const COOKIE_NAME = "cuba_session";
const SESSION_DAYS = 14;
const PRESENCE_TIMEOUT_MS = 45_000;
const secureCookie = process.env.NODE_ENV === "production";

await app.register(cookie);
await app.register(fastifyStatic, { root: resolve("public"), prefix: "/" });

type AccountRow = { id: string; email: string; created_at: string };
type CharacterRow = { id: string; display_name: string; province_id: string; locality_id: string };

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const now = () => new Date().toISOString();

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

// Liveness: confirms that the HTTP process is responding.
app.get("/api/health", async () => ({ ok: true, service: "cuba-drak-api", version: "0.1.0" }));

// Readiness: verifies SQLite and the minimum schema required to accept players.
app.get("/api/ready", async (_request, reply) => {
  try {
    db.prepare("SELECT 1").get();
    const requiredTables = ["accounts", "sessions", "characters", "player_wallets", "player_phones"];
    const placeholders = requiredTables.map(() => "?").join(", ");
    const rows = db.prepare(`SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN (${placeholders})`).all(...requiredTables) as { name: string }[];
    const available = new Set(rows.map((row) => row.name));
    const missing = requiredTables.filter((name) => !available.has(name));
    if (missing.length > 0) {
      return reply.code(503).send({
        ok: false,
        service: "cuba-drak-api",
        database: "connected",
        schema: "incomplete",
        missing
      });
    }
    return {
      ok: true,
      service: "cuba-drak-api",
      database: "connected",
      schema: "ready"
    };
  } catch (error) {
    app.log.error(error, "Falló la comprobación de disponibilidad del servicio");
    return reply.code(503).send({
      ok: false,
      service: "cuba-drak-api",
      database: "unavailable"
    });
  }
});

app.post<{ Body: { email?: string; password?: string; displayName?: string } }>("/api/auth/register", async (request, reply) => {
  const email = String(request.body?.email ?? "").trim().toLowerCase();
  const password = String(request.body?.password ?? "");
  const displayName = String(request.body?.displayName ?? "Nuevo ciudadano").trim() || "Nuevo ciudadano";
  if (displayName.length < 3 || displayName.length > 24 || /[\u0000-\u001f\u007f]/.test(displayName))
    return reply.code(400).send({ error: "El nombre debe tener entre 3 y 24 caracteres." });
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
      .run(characterId, accountId, displayName, "la-habana", "centro-habana", timestamp);
    db.prepare("INSERT INTO player_phones (character_id, model_id, battery_percent, last_battery_update, is_powered_on) VALUES (?, ?, 100, ?, 1)")
      .run(characterId, "basico-01", timestamp);
    db.prepare(`INSERT INTO housing_residences
      (id, character_id, province_id, locality_id, neighborhood, street_name,
        street_number, building_name, apartment, dwelling_type, tenure_type,
        power_meter_id, water_connected, created_at, updated_at)
      VALUES (?, ?, 'la-habana', 'centro-habana', 'Centro Habana',
        'Dirección pendiente', 'S/N', '', '1', 'apartment', 'assigned', ?, 1, ?, ?)`)
      .run(randomUUID(), characterId, "MTR-" + randomUUID().slice(0, 12).toUpperCase(), timestamp, timestamp);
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
    country: "Cuba Drak",
    status: "prototipo",
    provinces: 16,
    activePlayers: activePlayers.count,
    presenceScope: "province",
    message: "El servidor registra la presencia activa por localidad. La sincronización de movimiento en tiempo real se incorporará en una fase posterior."
  };
});


app.get<{ Querystring: { limit?: string } }>("/api/world/nearby", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar ciudadanos cercanos." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return { scope: "travel", onlineCount: 0, players: [] };

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const limit = normalizeNearbyPlayerLimit(request.query?.limit);
  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const players = db.prepare(`SELECT c.id AS characterId, c.display_name AS displayName, p.last_seen AS lastSeen
    FROM player_presence p
    JOIN characters c ON c.id = p.character_id
    WHERE p.province_id = ? AND p.locality_id = ? AND p.character_id <> ? AND p.last_seen >= ?
    ORDER BY p.last_seen DESC, c.display_name COLLATE NOCASE
    LIMIT ?`)
    .all(character.province_id, character.locality_id, session.character.id, cutoff, limit) as {
      characterId: string; displayName: string; lastSeen: string;
    }[];
  const count = db.prepare(`SELECT COUNT(*) AS count
    FROM player_presence
    WHERE province_id = ? AND locality_id = ? AND character_id <> ? AND last_seen >= ?`)
    .get(character.province_id, character.locality_id, session.character.id, cutoff) as { count: number };

  return {
    scope: "locality",
    provinceId: character.province_id,
    localityId: character.locality_id,
    onlineCount: count.count,
    returnedCount: players.length,
    limit,
    players
  };
});

app.get("/api/world/provinces", async (request, reply) => {
  if (!getSession(request.cookies[COOKIE_NAME]))
    return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const { PROVINCES } = await import("./world-data.js");
  return { country: "Cuba Drak", provinceCount: PROVINCES.length, provinces: PROVINCES };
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

app.get("/api/housing", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar tu vivienda." });

  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  const home = db.prepare("SELECT * FROM housing_residences WHERE character_id = ?")
    .get(session.character.id) as {
      id: string; province_id: string; locality_id: string; neighborhood: string;
      street_name: string; street_number: string; building_name: string; apartment: string;
      dwelling_type: string; tenure_type: string; power_meter_id: string;
      water_connected: number; created_at: string; updated_at: string;
    } | undefined;
  if (!character || !home) return reply.code(404).send({ error: "No se encontró tu ficha de vivienda." });

  const { findLocality } = await import("./world-data.js");
  const homePlace = findLocality(home.province_id, home.locality_id);
  if (!homePlace) return reply.code(500).send({ error: "La dirección de tu vivienda no coincide con el catálogo del país." });
  syncLocalityPowerState(home.province_id, home.locality_id);
  const power = getLocalityInfrastructure(home.province_id, home.locality_id);
  const householdElectricityMeter = settleHouseholdElectricityMeter(
    session.character.id, home.id, Boolean(power.electricity_available)
  );
  const water = getWaterSectorSnapshot(home.province_id, home.locality_id, home.neighborhood);
  const householdWaterMeter = settleHouseholdWaterMeter(session.character.id, water);
  const currentPlace = findLocality(character.province_id, character.locality_id);
  const charger = updatePhoneBattery(session.character.id);
  const history = db.prepare(`SELECT from_province_id, from_locality_id, from_address,
      to_province_id, to_locality_id, to_address, changed_at
    FROM housing_residence_history
    WHERE character_id = ?
    ORDER BY changed_at DESC LIMIT 8`)
    .all(session.character.id) as {
      from_province_id: string; from_locality_id: string; from_address: string;
      to_province_id: string; to_locality_id: string; to_address: string; changed_at: string;
    }[];

  const address = [home.street_name, home.street_number, home.building_name, home.apartment ? "Apto. " + home.apartment : ""]
    .filter(Boolean).join(", ");
  const homeIsCurrentLocation = character.province_id === home.province_id && character.locality_id === home.locality_id;
  return {
    residence: {
      id: home.id,
      provinceId: home.province_id,
      provinceName: homePlace.province.name,
      localityId: home.locality_id,
      localityName: homePlace.locality.name,
      neighborhood: home.neighborhood,
      streetName: home.street_name,
      streetNumber: home.street_number,
      buildingName: home.building_name,
      apartment: home.apartment,
      address,
      dwellingType: home.dwelling_type,
      tenureType: home.tenure_type,
      powerMeterId: home.power_meter_id,
      waterConnected: Boolean(home.water_connected),
      updatedAt: home.updated_at,
      createdAt: home.created_at
    },
    currentLocation: {
      provinceId: character.province_id,
      localityId: character.locality_id,
      provinceName: currentPlace?.province.name ?? character.province_id,
      localityName: currentPlace?.locality.name ?? character.locality_id
    },
    homeIsCurrentLocation,
    electricityMeter: householdElectricityMeter,
    canMoveResidence: travel.status !== "in_transit" && !homeIsCurrentLocation,
    travelStatus: travel.status,
    services: {
      electricityAvailable: Boolean(power.electricity_available),
      mobileNetworkAvailable: isCharacterMobileNetworkAvailable(session.character.id, home.province_id, home.locality_id),
      networkQuality: getTelecomQualitySnapshot(home.province_id, home.locality_id, home.neighborhood),
      water: {
        connected: Boolean(home.water_connected),
        available: water.configured ? Boolean(water.waterAvailable) && Boolean(home.water_connected) : null,
        status: water.status,
        pressurePercent: water.waterPressurePercent,
        supplyCoveragePercent: water.supplyCoveragePercent,
        storedVolumeM3: water.storedVolumeM3,
        sectorConfigured: water.sectorConfigured ?? false,
        sectorNeighborhood: water.sectorNeighborhood ?? null,
        pipeConditionPercent: water.pipeConditionPercent ?? null,
        valveOpen: water.valveOpen ?? null,
        householdMeter: householdWaterMeter,
        updatedAt: water.updatedAt
      },
      outageReason: power.outage_reason,
      updatedAt: power.updated_at
    },
    charger: {
      isCharging: Boolean(charger.is_charging),
      canCharge: Boolean(charger.can_charge),
      batteryPercent: Math.round(charger.battery_percent * 10) / 10,
      reason: charger.charge_reason
    },
    history: history.map((item) => ({
      fromProvinceId: item.from_province_id,
      fromLocalityId: item.from_locality_id,
      fromAddress: item.from_address,
      toProvinceId: item.to_province_id,
      toLocalityId: item.to_locality_id,
      toAddress: item.to_address,
      changedAt: item.changed_at
    }))
  };
});

app.patch<{ Body: {
  neighborhood?: string;
  streetName?: string;
  streetNumber?: string;
  buildingName?: string;
  apartment?: string;
  dwellingType?: string;
  moveResidence?: boolean;
} }>("/api/housing/residence", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para gestionar tu vivienda." });

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes gestionar una mudanza mientras viajas." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const home = db.prepare("SELECT * FROM housing_residences WHERE character_id = ?")
    .get(session.character.id) as {
      id: string; province_id: string; locality_id: string;
      neighborhood: string; street_name: string; street_number: string;
      building_name: string; apartment: string; dwelling_type: string; tenure_type: string;
    } | undefined;
  if (!home) return reply.code(404).send({ error: "No se encontró tu vivienda. Contacta con administración." });

  const neighborhood = String(request.body?.neighborhood ?? "").trim().replace(/\s+/g, " ");
  const streetName = String(request.body?.streetName ?? "").trim().replace(/\s+/g, " ");
  const streetNumber = String(request.body?.streetNumber ?? "").trim();
  const buildingName = String(request.body?.buildingName ?? "").trim().replace(/\s+/g, " ");
  const apartment = String(request.body?.apartment ?? "").trim();
  const dwellingType = String(request.body?.dwellingType ?? "apartment");
  const moving = home.province_id !== character.province_id || home.locality_id !== character.locality_id;

  const validText = (value: string, min: number, max: number) =>
    value.length >= min && value.length <= max && !/[<>\u0000-\u001f]/.test(value);
  if (!validText(neighborhood, 2, 50))
    return reply.code(400).send({ error: "El barrio debe tener entre 2 y 50 caracteres." });
  if (!validText(streetName, 2, 60))
    return reply.code(400).send({ error: "La calle debe tener entre 2 y 60 caracteres." });
  if (!validText(streetNumber, 1, 12) || /[<>\u0000-\u001f]/.test(streetNumber))
    return reply.code(400).send({ error: "El número de la vivienda no es válido." });
  if (buildingName.length > 60 || /[<>\u0000-\u001f]/.test(buildingName))
    return reply.code(400).send({ error: "El nombre del edificio no puede superar 60 caracteres." });
  if (apartment.length < 1 || apartment.length > 12 || /[<>\u0000-\u001f]/.test(apartment))
    return reply.code(400).send({ error: "El apartamento o interior no es válido." });
  if (!["apartment", "house", "room"].includes(dwellingType))
    return reply.code(400).send({ error: "Selecciona un tipo de vivienda válido." });
  if (moving && request.body?.moveResidence !== true)
    return reply.code(409).send({ error: "Has llegado a otra localidad. Confirma que deseas trasladar tu residencia a tu ubicación actual." });

  const { findLocality } = await import("./world-data.js");
  if (!findLocality(character.province_id, character.locality_id))
    return reply.code(400).send({ error: "La localidad actual no existe en el catálogo." });

  const timestamp = now();
  const oldAddress = [home.street_name, home.street_number, home.building_name, home.apartment ? "Apto. " + home.apartment : ""]
    .filter(Boolean).join(", ");
  const newAddress = [streetName, streetNumber, buildingName, apartment ? "Apto. " + apartment : ""]
    .filter(Boolean).join(", ");
  const saveResidence = db.transaction(() => {
    if (moving || oldAddress !== newAddress || home.neighborhood !== neighborhood) {
      db.prepare(`INSERT INTO housing_residence_history
        (id, residence_id, character_id, from_province_id, from_locality_id,
          from_address, to_province_id, to_locality_id, to_address, changed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), home.id, session.character!.id, home.province_id, home.locality_id,
          oldAddress, character.province_id, character.locality_id, newAddress, timestamp);
    }
    db.prepare(`UPDATE housing_residences
      SET province_id = ?, locality_id = ?, neighborhood = ?, street_name = ?,
        street_number = ?, building_name = ?, apartment = ?, dwelling_type = ?, updated_at = ?
      WHERE character_id = ?`)
      .run(character.province_id, character.locality_id, neighborhood, streetName, streetNumber,
        buildingName, apartment, dwellingType, timestamp, session.character!.id);
    if (moving) {
      db.prepare("UPDATE player_phone_charging SET is_charging = 0, updated_at = ? WHERE character_id = ?")
        .run(timestamp, session.character!.id);
    }
  });
  saveResidence();

  audit(session.account.id, moving ? "housing.residence_moved" : "housing.address_updated", {
    previousProvinceId: home.province_id,
    previousLocalityId: home.locality_id,
    provinceId: character.province_id,
    localityId: character.locality_id,
    address: newAddress
  });
  return {
    ok: true,
    moved: moving,
    provinceId: character.province_id,
    localityId: character.locality_id,
    address: newAddress,
    updatedAt: timestamp
  };
});

app.get("/api/world/services", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  syncLocalityPowerState(character.province_id, character.locality_id);
  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  const outbox = processMessageOutbox(session.character.id);
  return {
    provinceId: services.province_id,
    localityId: services.locality_id,
    electricityAvailable: Boolean(services.electricity_available),
    mobileNetworkAvailable: isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id),
    networkQuality: getTelecomQualitySnapshot(character.province_id, character.locality_id,
      getCharacterResidenceNeighborhood(session.character.id, character.province_id, character.locality_id)),
    pendingMessages: outbox,
    outageReason: services.outage_reason,
    updatedAt: services.updated_at
  };
});

app.get("/api/world/telecom", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar las telecomunicaciones." });

  refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  syncLocalityPowerState(character.province_id, character.locality_id);
  await refreshProvinceTelecomObservations();
  const nationalMonitor = await getLiveTelecomIndex();
  const { PROVINCES } = await import("./world-data.js");
  const provinces = PROVINCES.map((province) => {
    const observation = getProvinceTelecomObservation(province.id);
    if (!observation) return {
      provinceId: province.id, provinceName: province.name,
      downloadMbps: null, uploadMbps: null, latencyMs: null, qualityScore: null, sampleCount: 0
    };
    return {
      provinceId: province.id,
      provinceName: province.name,
      downloadMbps: observation.download_mbps,
      uploadMbps: observation.upload_mbps,
      latencyMs: observation.latency_ms,
      qualityScore: calculateTelecomQualityScore({
        provinceId: province.id,
        downloadMbps: observation.download_mbps,
        uploadMbps: observation.upload_mbps,
        latencyMs: observation.latency_ms,
        sampleCount: observation.sample_count
      }),
      sampleCount: observation.sample_count,
      importedAt: observation.imported_at
    };
  });

  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  const currentProvince = PROVINCES.find((province) => province.id === character.province_id);
  return {
    current: {
      provinceId: character.province_id,
      provinceName: currentProvince?.name ?? character.province_id,
      localityId: character.locality_id,
      electricityAvailable: Boolean(services.electricity_available),
      mobileNetworkAvailable: isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id),
      networkQuality: getTelecomQualitySnapshot(character.province_id, character.locality_id,
        getCharacterResidenceNeighborhood(session.character.id, character.province_id, character.locality_id)),
      outageReason: services.outage_reason,
      updatedAt: services.updated_at
    },
    provinces,
    nationalMonitor,
    source: TELECOM_OBSERVATION_SOURCE,
    publishedAt: now()
  };
});

app.get("/api/world/public-enterprises", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar las empresas estatales." });
  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  syncLocalityPowerState(character.province_id, character.locality_id);
  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  const network = getTelecomQualitySnapshot(character.province_id, character.locality_id);
  const companies = syncPublicEnterpriseOperations(character.province_id, character.locality_id);
  const maintenanceOrders = db.prepare(`SELECT id, company_id, job_id, title, description, priority,
      required_work, completed_work, status, created_at, generator_unit_id,
      power_generation_incident_id, water_incident_id
    FROM public_enterprise_maintenance_orders
    WHERE province_id = ? AND locality_id = ? AND status IN ('open','in_progress')
    ORDER BY CASE priority WHEN 'emergency' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      created_at ASC LIMIT 30`)
    .all(character.province_id, character.locality_id);
  const supplyDeliveries = db.prepare(`SELECT d.id, d.company_id, d.origin_company_id,
      d.resource_type, d.origin_province_id, d.origin_locality_id,
      d.quantity_units, d.status, d.departure_at, d.arrival_at,
      n.display_name AS transport_staff_name
    FROM public_enterprise_supply_deliveries d
    JOIN public_enterprise_npc_staff n ON n.id = d.transport_staff_id
    WHERE d.destination_province_id = ? AND d.destination_locality_id = ?
      AND d.status IN ('in_transit','arrived')
    ORDER BY d.arrival_at, d.created_at`)
    .all(character.province_id, character.locality_id);
  const marketSupplyDeliveries = db.prepare(`SELECT d.id, d.item_id, d.shop_id,
      d.quantity_units, d.origin_province_id, d.origin_locality_id,
      d.status, d.departure_at, d.arrival_at,
      w.display_name AS warehouse_staff_name,
      r.display_name AS receiving_staff_name,
      t.display_name AS transport_staff_name
    FROM locality_market_supply_deliveries d
    JOIN public_enterprise_npc_staff w ON w.id = d.warehouse_staff_id
    LEFT JOIN public_enterprise_npc_staff r ON r.id = d.receiving_staff_id
    JOIN public_enterprise_npc_staff t ON t.id = d.transport_staff_id
    WHERE d.destination_province_id = ? AND d.destination_locality_id = ?
      AND d.status IN ('in_transit','arrived')
    ORDER BY d.arrival_at, d.created_at`)
    .all(character.province_id, character.locality_id);
  return {
    provinceId: character.province_id,
    localityId: character.locality_id,
    inTransit: travel.status === "in_transit",
    utilities: {
      electricityAvailable: Boolean(services.electricity_available),
      mobileNetworkAvailable: isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id),
      networkStatus: network.status,
      networkQualityScore: network.qualityScore
    },
    companies, maintenanceOrders, supplyDeliveries, marketSupplyDeliveries, updatedAt: now()
  };
});

app.get("/api/world/power", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar la red eléctrica." });

  await Promise.all([refreshNationalPowerFeed(), refreshProvincialPowerFeed()]);
  refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const power = syncLocalityPowerState(character.province_id, character.locality_id);
  const grid = db.prepare("SELECT * FROM province_power_grid WHERE province_id = ?")
    .get(character.province_id) as ProvincePowerGridRow | undefined;
  const infrastructure = getLocalityInfrastructure(character.province_id, character.locality_id);
  const history = db.prepare(`SELECT previous_available, current_available, mode, reason, source, created_at
    FROM power_grid_events
    WHERE province_id = ? AND locality_id = ?
    ORDER BY created_at DESC LIMIT 12`)
    .all(character.province_id, character.locality_id) as {
      previous_available: number; current_available: number; mode: string;
      reason: string; source: string; created_at: string;
    }[];
  const nationalRows = db.prepare(`SELECT date, peak_available_mw, peak_demand_mw,
      peak_deficit_mw, forecast_affected_mw, source_name, source_url, source_data_url,
      source_note, caveat
    FROM national_power_observations ORDER BY date DESC LIMIT 7`)
    .all() as {
      date: string; peak_available_mw: number; peak_demand_mw: number;
      peak_deficit_mw: number; forecast_affected_mw: number; source_name: string;
      source_url: string; source_data_url: string; source_note: string; caveat: string;
    }[];
  const provincialRows = db.prepare(`SELECT date, province_id, province_name, source_name,
      max_outage_mw, max_outage_time, share_of_national_pct, latest_outage_mw,
      latest_outage_time, latest_served_mw, latest_served_time, service_hours_min,
      service_hours_max, circuits_affected, average_outage, longest_outage_circuit,
      longest_outage_duration, highlights_json, source_posts_json, feed_updated_at
    FROM province_power_observations
    WHERE province_id = ?
    ORDER BY date DESC LIMIT 7`)
    .all(character.province_id) as {
      date: string; province_id: string; province_name: string; source_name: string;
      max_outage_mw: number | null; max_outage_time: string | null; share_of_national_pct: number | null;
      latest_outage_mw: number | null; latest_outage_time: string | null;
      latest_served_mw: number | null; latest_served_time: string | null;
      service_hours_min: number | null; service_hours_max: number | null; circuits_affected: number | null;
      average_outage: string | null; longest_outage_circuit: string | null; longest_outage_duration: string | null;
      highlights_json: string; source_posts_json: string; feed_updated_at: string;
    }[];

  const { PROVINCES, findLocality } = await import("./world-data.js");
  const place = findLocality(character.province_id, character.locality_id);
  return {
    location: {
      provinceId: character.province_id,
      provinceName: place?.province.name ?? character.province_id,
      localityId: character.locality_id,
      localityName: place?.locality.name ?? character.locality_id
    },
    power: {
      ...power,
      actualAvailability: Boolean(infrastructure.electricity_available),
      controlMode: power.mode === "manual" ? "Control manual" : power.mode === "rotational" ? "Cortes rotativos" : "Despacho por generación"
    },
    province: grid ? {
      mode: grid.default_mode,
      availableGenerationKw: power.availableGenerationKw,
      totalDemandKw: grid.total_demand_kw,
      rotationCycleMinutes: grid.rotation_cycle_minutes,
      rotationOutageMinutes: grid.rotation_outage_minutes,
      updatedAt: grid.updated_at,
      notes: grid.notes
    } : null,
    nationalReference: {
      observations: nationalRows.map((row) => ({
        date: row.date,
        peakAvailableMw: row.peak_available_mw,
        peakDemandMw: row.peak_demand_mw,
        peakDeficitMw: row.peak_deficit_mw,
        forecastAffectedMw: row.forecast_affected_mw,
        sourceNote: row.source_note
      })),
      source: nationalRows[0] ? {
        name: nationalRows[0].source_name,
        url: nationalRows[0].source_url,
        dataUrl: nationalRows[0].source_data_url,
        caveat: nationalRows[0].caveat
      } : null
    },
    provincialReference: {
      provinceId: character.province_id,
      provinceName: provincialRows[0]?.province_name ?? place?.province.name ?? character.province_id,
      coverageAvailable: provincialRows.length > 0,
      records: provincialRows.map((row) => ({
        date: row.date,
        source: row.source_name,
        maxOutageMw: row.max_outage_mw,
        maxOutageTime: row.max_outage_time,
        shareOfNationalPercent: row.share_of_national_pct,
        latestOutageMw: row.latest_outage_mw,
        latestOutageTime: row.latest_outage_time,
        latestServedMw: row.latest_served_mw,
        latestServedTime: row.latest_served_time,
        serviceHoursMin: row.service_hours_min,
        serviceHoursMax: row.service_hours_max,
        circuitsAffected: row.circuits_affected,
        averageOutage: row.average_outage,
        longestOutageCircuit: row.longest_outage_circuit,
        longestOutageDuration: row.longest_outage_duration,
        highlights: JSON.parse(row.highlights_json),
        sourcePosts: JSON.parse(row.source_posts_json),
        feedUpdatedAt: row.feed_updated_at
      })),
      source: {
        name: "El Alambique, a partir de publicaciones de las empresas eléctricas provinciales",
        url: "https://elalambique.net/datos/#provincias",
        dataUrl: PROVINCIAL_POWER_FEED_URL,
        caveat: "Cada registro cubre el día anterior y la mañana del día de la fecha hasta las 15:00 de Cuba. Los datos son reportados por cada empresa en horas distintas y con metodologías diferentes: no sumar ni ordenar provincias; comparar solo una provincia consigo misma. Pinar del Río y Guantánamo no tienen filas disponibles."
      }
    },
    eventHistory: history.map((event) => ({
      previousAvailable: Boolean(event.previous_available),
      currentAvailable: Boolean(event.current_available),
      mode: event.mode,
      reason: event.reason,
      source: event.source,
      createdAt: event.created_at
    }))
  };
});

app.get("/api/notifications", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para consultar tus avisos." });

  const serviceUnread = db.prepare(`SELECT COUNT(*) AS count FROM player_notifications
    WHERE character_id = ? AND read_at IS NULL`)
    .get(session.character.id) as { count: number };
  const deviceUnread = db.prepare(`SELECT COUNT(*) AS count FROM player_device_notifications
    WHERE character_id = ? AND read_at IS NULL`)
    .get(session.character.id) as { count: number };
  const serviceNotifications = db.prepare(`SELECT id, category, type, title, body, created_at, read_at
    FROM player_notifications WHERE character_id = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 40`)
    .all(session.character.id) as {
      id: string; category: PlayerNotificationCategory;
      type: "service_outage" | "service_restored"; title: string; body: string;
      created_at: string; read_at: string | null;
    }[];
  const deviceNotifications = db.prepare(`SELECT id, category, type, title, body, created_at, read_at
    FROM player_device_notifications WHERE character_id = ?
    ORDER BY created_at DESC, rowid DESC LIMIT 40`)
    .all(session.character.id) as {
      id: string; category: "communications" | "business"; type: string;
      title: string; body: string; created_at: string; read_at: string | null;
    }[];
  const notifications = [
    ...serviceNotifications.map((item) => ({
      id: item.id, category: item.category, type: item.type, title: item.title,
      body: item.body, createdAt: item.created_at, readAt: item.read_at
    })),
    ...deviceNotifications.map((item) => ({
      id: "device:" + item.id, category: item.category, type: item.type, title: item.title,
      body: item.body, createdAt: item.created_at, readAt: item.read_at
    }))
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40);

  return { unreadCount: serviceUnread.count + deviceUnread.count, notifications };
});

app.post<{ Params: { notificationId: string } }>("/api/notifications/:notificationId/read", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para modificar tus avisos." });

  const readAt = now();
  const notificationId = request.params.notificationId;
  const result = notificationId.startsWith("device:")
    ? db.prepare(`UPDATE player_device_notifications SET read_at = COALESCE(read_at, ?)
        WHERE id = ? AND character_id = ?`)
        .run(readAt, notificationId.slice("device:".length), session.character.id)
    : db.prepare(`UPDATE player_notifications SET read_at = COALESCE(read_at, ?)
        WHERE id = ? AND character_id = ?`)
        .run(readAt, notificationId, session.character.id);
  if (result.changes !== 1)
    return reply.code(404).send({ error: "El aviso no existe en tu bandeja." });
  return { ok: true, readAt };
});

app.post("/api/notifications/read-all", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para modificar tus avisos." });

  const readAt = now();
  const markAll = db.transaction(() => {
    const serviceChanges = db.prepare(`UPDATE player_notifications SET read_at = ?
      WHERE character_id = ? AND read_at IS NULL`).run(readAt, session.character!.id);
    const deviceChanges = db.prepare(`UPDATE player_device_notifications SET read_at = ?
      WHERE character_id = ? AND read_at IS NULL`).run(readAt, session.character!.id);
    return serviceChanges.changes + deviceChanges.changes;
  });
  return { ok: true, updatedCount: markAll(), readAt };
});

app.get("/api/world/events", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  const { findLocality } = await import("./world-data.js");
  const place = findLocality(character.province_id, character.locality_id);
  if (!place) return reply.code(500).send({ error: "No se pudo identificar la localidad." });

  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  const inTransit = travel.status === "in_transit";
  const recentCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const rows = inTransit ? [] : db.prepare(`SELECT id, service_type, title, description,
      required_work, completed_work, status, created_at, resolved_at
    FROM locality_service_incidents
    WHERE province_id = ? AND locality_id = ?
      AND (status = 'open' OR (status = 'resolved' AND resolved_at >= ?))
    ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END,
      COALESCE(resolved_at, created_at) DESC
    LIMIT 12`)
    .all(character.province_id, character.locality_id, recentCutoff) as {
      id: string;
      service_type: "electricity" | "mobile_network";
      title: string;
      description: string;
      required_work: number;
      completed_work: number;
      status: "open" | "resolved";
      created_at: string;
      resolved_at: string | null;
    }[];

  const events = rows.map((event) => {
    const serviceName = event.service_type === "electricity" ? "electricidad" : "red móvil";
    const resolved = event.status === "resolved";
    return {
      id: event.id,
      category: event.service_type,
      title: resolved
        ? (event.service_type === "electricity" ? "Electricidad restablecida" : "Red móvil restablecida")
        : event.title,
      description: resolved
        ? `El servicio de ${serviceName} ya está disponible en esta localidad.`
        : event.description,
      status: event.status,
      statusLabel: resolved ? "RESUELTA" : "INCIDENCIA ACTIVA",
      completedWork: event.completed_work,
      requiredWork: event.required_work,
      progressPercent: Math.min(100, Math.round(event.completed_work / event.required_work * 100)),
      createdAt: event.created_at,
      resolvedAt: event.resolved_at
    };
  });

  return {
    locality: {
      provinceId: character.province_id,
      provinceName: place.province.name,
      localityId: character.locality_id,
      localityName: place.locality.name
    },
    inTransit,
    publishedAt: now(),
    activeCount: events.filter((event) => event.status === "open").length,
    services: {
      electricityAvailable: Boolean(services.electricity_available),
      mobileNetworkAvailable: isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id),
      updatedAt: services.updated_at
    },
    events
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

  const reason = electricityAvailable && mobileNetworkAvailable
    ? ""
    : String(request.body.reason ?? "Incidencia del servicio").trim().slice(0, 120);

  db.prepare(`INSERT INTO locality_infrastructure
    (province_id, locality_id, electricity_available, mobile_network_available, outage_reason, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(province_id, locality_id) DO UPDATE SET
      electricity_available = excluded.electricity_available,
      mobile_network_available = excluded.mobile_network_available,
      outage_reason = excluded.outage_reason,
      updated_at = excluded.updated_at`)
    .run(provinceId, localityId, electricityAvailable ? 1 : 0, mobileNetworkAvailable ? 1 : 0, reason, timestamp);

  if (request.body?.electricityAvailable !== undefined) {
    db.prepare("UPDATE locality_power_circuits SET mode = 'manual', updated_at = ? WHERE province_id = ? AND locality_id = ?")
      .run(timestamp, provinceId, localityId);
  }

  if (current.electricity_available && !electricityAvailable) {
    db.prepare(`INSERT OR IGNORE INTO locality_service_incidents
      (id, province_id, locality_id, service_type, title, description, required_work, completed_work, status, created_at)
      VALUES (?, ?, ?, 'electricity', ?, ?, ?, 0, 'open', ?)`)
      .run(
        randomUUID(), provinceId, localityId, "Avería en la red eléctrica",
        reason || "Interrupción del suministro eléctrico.",
        getPublicServiceRepairWorkRequirement(provinceId, localityId, "electricity"), timestamp
      );
    notifyLocalityCharacters(provinceId, localityId, "electricity", "outage", reason, timestamp);
  } else if (!current.electricity_available && electricityAvailable) {
    db.prepare("UPDATE locality_service_incidents SET status = 'resolved', resolved_at = ? WHERE province_id = ? AND locality_id = ? AND service_type = 'electricity' AND status = 'open'")
      .run(timestamp, provinceId, localityId);
    notifyLocalityCharacters(provinceId, localityId, "electricity", "restored", "", timestamp);
  }

  if (current.mobile_network_available && !mobileNetworkAvailable) {
    // Messages still in the radio send window return to the handset's outbox.
    db.prepare(`UPDATE player_messages SET send_status = 'queued', send_after = NULL
      WHERE sender_character_id IN (
        SELECT id FROM characters WHERE province_id = ? AND locality_id = ?
      ) AND send_status = 'sending'`)
      .run(provinceId, localityId);

    db.prepare(`INSERT OR IGNORE INTO locality_service_incidents
      (id, province_id, locality_id, service_type, title, description, required_work, completed_work, status, created_at)
      VALUES (?, ?, ?, 'mobile_network', ?, ?, ?, 0, 'open', ?)`)
      .run(
        randomUUID(), provinceId, localityId, "Avería en la red móvil",
        reason || "Interrupción de la conectividad móvil.",
        getPublicServiceRepairWorkRequirement(provinceId, localityId, "mobile_network"), timestamp
      );
    notifyLocalityCharacters(provinceId, localityId, "mobile_network", "outage", reason, timestamp);
  } else if (!current.mobile_network_available && mobileNetworkAvailable) {
    db.prepare("UPDATE locality_service_incidents SET status = 'resolved', resolved_at = ? WHERE province_id = ? AND locality_id = ? AND service_type = 'mobile_network' AND status = 'open'")
      .run(timestamp, provinceId, localityId);
    notifyLocalityCharacters(provinceId, localityId, "mobile_network", "restored", "", timestamp);
    const localCharacters = db.prepare("SELECT id FROM characters WHERE province_id = ? AND locality_id = ?")
      .all(provinceId, localityId) as { id: string }[];
    for (const character of localCharacters) processMessageOutbox(character.id);
    for (const character of localCharacters) deliverIncomingMessages(character.id);
  }

  const publicEnterpriseOperations = syncPublicEnterpriseOperations(provinceId, localityId);
  audit(null, "locality.infrastructure_changed", {
    provinceId, localityId, electricityAvailable, mobileNetworkAvailable, reason,
    publicEnterpriseOperations: publicEnterpriseOperations.map((item) => ({
      companyId: item.id,
      operatingPercent: item.operation?.operatingPercent,
      status: item.operation?.status
    }))
  });

  return {
    ok: true, provinceId, localityId, electricityAvailable, mobileNetworkAvailable,
    publicEnterpriseOperations: publicEnterpriseOperations.map((item) => ({
      companyId: item.id,
      name: item.name,
      operatingPercent: item.operation?.operatingPercent,
      status: item.operation?.status,
      statusLabel: item.operation?.statusLabel
    })),
    outageReason: reason, updatedAt: timestamp
  };
});

app.post<{ Body: {
  companyId?: string;
  provinceId?: string;
  localityId?: string;
  staffingCoveragePercent?: number;
  fuelReservePercent?: number;
  sparePartsPercent?: number;
  equipmentConditionPercent?: number;
  notes?: string;
} }>("/api/admin/public-enterprises/resources", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de recursos públicos no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const companyId = String(request.body?.companyId ?? "").trim();
  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const staffing = request.body?.staffingCoveragePercent;
  const fuel = request.body?.fuelReservePercent;
  const spares = request.body?.sparePartsPercent;
  const equipment = request.body?.equipmentConditionPercent;
  const notes = String(request.body?.notes ?? "").trim().slice(0, 240);

  if (!PUBLIC_COMPANIES.some((company) => company.id === companyId))
    return reply.code(400).send({ error: "Selecciona una empresa estatal válida." });
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });

  for (const [label, value] of [
    ["cobertura de personal", staffing],
    ["reserva de combustible", fuel],
    ["disponibilidad de repuestos", spares],
    ["condición de equipos", equipment]
  ] as const) {
    if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 100)
      return reply.code(400).send({ error: "El porcentaje de " + label + " debe ser un entero entre 0 y 100." });
  }

  const previous = getPublicEnterpriseResourceState(companyId, provinceId, localityId);
  const timestamp = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO public_enterprise_resource_controls
      (company_id, province_id, locality_id, staffing_coverage_percent,
        fuel_reserve_percent, spare_parts_percent, equipment_condition_percent,
        notes, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(company_id, province_id, locality_id) DO UPDATE SET
        staffing_coverage_percent = excluded.staffing_coverage_percent,
        fuel_reserve_percent = excluded.fuel_reserve_percent,
        spare_parts_percent = excluded.spare_parts_percent,
        equipment_condition_percent = excluded.equipment_condition_percent,
        notes = excluded.notes,
        updated_at = excluded.updated_at`)
      .run(companyId, provinceId, localityId, staffing, fuel, spares, equipment, notes, timestamp);
    setPublicEnterpriseStockPercent(companyId, provinceId, localityId, "fuel", Number(fuel), notes);
    setPublicEnterpriseStockPercent(companyId, provinceId, localityId, "spare_parts", Number(spares), notes);

    db.prepare(`INSERT INTO public_enterprise_resource_history
      (id, company_id, province_id, locality_id,
        previous_staffing_percent, current_staffing_percent,
        previous_fuel_percent, current_fuel_percent,
        previous_spares_percent, current_spares_percent,
        previous_equipment_percent, current_equipment_percent,
        notes, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        randomUUID(), companyId, provinceId, localityId,
        previous.staffingCoveragePercent,
        getPublicEnterpriseStaffingState(companyId, provinceId, localityId, Number(staffing)).staffingCoveragePercent,
        previous.fuelReservePercent, fuel,
        previous.sparePartsPercent, spares,
        previous.equipmentConditionPercent, equipment,
        notes, timestamp
      );
  })();

  const updatedCompany = syncPublicEnterpriseOperations(provinceId, localityId)
    .find((company) => company.id === companyId);
  audit(null, "public_enterprise.resources_updated", {
    companyId, provinceId, localityId, staffing, fuel, spares, equipment
  });
  return {
    ok: true,
    companyId,
    provinceId,
    localityId,
    resources: getPublicEnterpriseResourceState(companyId, provinceId, localityId),
    operation: updatedCompany?.operation ?? null,
    updatedAt: timestamp
  };
});


app.post<{ Body: {
  companyId?: string; provinceId?: string; localityId?: string;
  movementType?: string; category?: string; amountCents?: number;
  idempotencyKey?: string; description?: string; referenceId?: string;
} }>("/api/admin/public-enterprises/finance-entry", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Contabilidad estatal no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const body = request.body ?? {};
  const companyId = String(body.companyId ?? "").trim();
  const provinceId = String(body.provinceId ?? "").trim();
  const localityId = String(body.localityId ?? "").trim();
  const movementType = String(body.movementType ?? "");
  const category = String(body.category ?? "");
  const amountCents = body.amountCents;
  const idempotencyKey = String(body.idempotencyKey ?? "").trim().slice(0, 120);
  const description = String(body.description ?? "").trim().slice(0, 240);
  const referenceId = String(body.referenceId ?? "").trim().slice(0, 120) || null;
  if (!PUBLIC_COMPANIES.some((company) => company.id === companyId))
    return reply.code(400).send({ error: "Empresa estatal no válida." });
  if (!isValidPublicEnterpriseFinanceEntry(movementType, category, Number(amountCents)))
    return reply.code(400).send({ error: "Tipo, categoría o importe contable no válido." });
  if (!idempotencyKey) return reply.code(400).send({ error: "Falta la clave de operación." });
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  const existing = db.prepare("SELECT id, company_id, province_id, locality_id, movement_type, category, amount_cents, balance_after_cents, created_at FROM public_enterprise_financial_movements WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; company_id: string; province_id: string; locality_id: string; movement_type: string; category: string; amount_cents: number; balance_after_cents: number; created_at: string } | undefined;
  if (existing) {
    const sameRequest = existing.company_id === companyId && existing.province_id === provinceId
      && existing.locality_id === localityId && existing.movement_type === movementType
      && existing.category === category && existing.amount_cents === Number(amountCents);
    if (!sameRequest) return reply.code(409).send({ error: "La clave de operación ya existe con otros datos." });
    return { ok: true, duplicate: true, movement: existing };
  }
  const timestamp = now();
  const movementId = randomUUID();
  try {
    const result = db.transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO public_enterprise_financial_accounts
        (company_id, province_id, locality_id, balance_cents, updated_at)
        VALUES (?, ?, ?, 0, ?)`).run(companyId, provinceId, localityId, timestamp);
      const account = db.prepare(`SELECT balance_cents FROM public_enterprise_financial_accounts
        WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
        .get(companyId, provinceId, localityId) as { balance_cents: number };
      const nextBalance = calculatePublicEnterpriseBalance(
        account.balance_cents, movementType as "income" | "expense", Number(amountCents)
      );
      if (nextBalance === null) throw new Error("PUBLIC_ENTERPRISE_INSUFFICIENT_FUNDS");
      db.prepare(`UPDATE public_enterprise_financial_accounts SET balance_cents = ?, updated_at = ?
        WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
        .run(nextBalance, timestamp, companyId, provinceId, localityId);
      db.prepare(`INSERT INTO public_enterprise_financial_movements
        (id, idempotency_key, company_id, province_id, locality_id, movement_type,
         category, amount_cents, balance_after_cents, description, reference_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(movementId, idempotencyKey, companyId, provinceId, localityId,
          movementType, category, Number(amountCents), nextBalance, description, referenceId, timestamp);
      return nextBalance;
    })();
    audit(null, "public_enterprise.finance_entry", {
      movementId, companyId, provinceId, localityId, movementType, category, amountCents, referenceId
    });
    return { ok: true, duplicate: false, movementId, companyId, provinceId, localityId,
      movementType, category, amountCents, balanceCents: result, createdAt: timestamp };
  } catch (error) {
    if (error instanceof Error && error.message === "PUBLIC_ENTERPRISE_INSUFFICIENT_FUNDS")
      return reply.code(409).send({ error: "Fondos insuficientes: la empresa no puede gastar más de su saldo." });
    if (String(error).includes("UNIQUE constraint failed"))
      return reply.code(409).send({ error: "La clave de operación ya fue utilizada." });
    throw error;
  }
});

app.get<{ Querystring: { companyId?: string; provinceId?: string; localityId?: string } }>(
  "/api/admin/public-enterprises/finance", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Contabilidad estatal no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const companyId = String(request.query.companyId ?? "").trim();
    const provinceId = String(request.query.provinceId ?? "").trim();
    const localityId = String(request.query.localityId ?? "").trim();
    if (companyId && !PUBLIC_COMPANIES.some((company) => company.id === companyId))
      return reply.code(400).send({ error: "Empresa estatal no válida." });
    if (Boolean(provinceId) !== Boolean(localityId))
      return reply.code(400).send({ error: "Indica provincia y localidad juntas." });
    const filters: string[] = [];
    const values: string[] = [];
    if (companyId) { filters.push("company_id = ?"); values.push(companyId); }
    if (provinceId) { filters.push("province_id = ? AND locality_id = ?"); values.push(provinceId, localityId); }
    const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
    const accounts = db.prepare(`SELECT company_id, province_id, locality_id, balance_cents, updated_at
      FROM public_enterprise_financial_accounts ${where}
      ORDER BY company_id, province_id, locality_id`).all(...values) as {
        company_id: string; province_id: string; locality_id: string; balance_cents: number; updated_at: string;
      }[];
    const accountsWithHealth = accounts.map((account) => {
      const recent = db.prepare(`SELECT
          COALESCE(SUM(CASE WHEN movement_type = 'income' THEN amount_cents ELSE 0 END), 0) AS income_cents,
          COALESCE(SUM(CASE WHEN movement_type = 'expense' THEN amount_cents ELSE 0 END), 0) AS expense_cents
        FROM public_enterprise_financial_movements
        WHERE company_id = ? AND province_id = ? AND locality_id = ?
          AND created_at >= datetime('now', '-30 days')`)
        .get(account.company_id, account.province_id, account.locality_id) as {
          income_cents: number; expense_cents: number;
        };
      return { ...account, financialHealth: assessPublicEnterpriseFinancialHealth({
        balanceCents: account.balance_cents,
        income30dCents: recent.income_cents,
        expense30dCents: recent.expense_cents
      }) };
    });
    const totals = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN movement_type = 'income' THEN amount_cents ELSE 0 END), 0) AS income_cents,
        COALESCE(SUM(CASE WHEN movement_type = 'expense' THEN amount_cents ELSE 0 END), 0) AS expense_cents,
        COUNT(*) AS movement_count
      FROM public_enterprise_financial_movements ${where}`).get(...values) as {
        income_cents: number; expense_cents: number; movement_count: number;
      };
    const movements = db.prepare(`SELECT id, company_id, province_id, locality_id, movement_type,
        category, amount_cents, balance_after_cents, description, reference_id, created_at
      FROM public_enterprise_financial_movements ${where}
      ORDER BY created_at DESC LIMIT 100`).all(...values);
    return { ok: true, accounts: accountsWithHealth, totals: { ...totals,
      net_cents: totals.income_cents - totals.expense_cents }, movements, updatedAt: now() };
  }
);

// Monetary valuation is explicit: administrators set unit prices; operational
// stock consumption then creates unpaid obligations without fabricating cash.
app.put<{ Body: { companyId?: string; resourceType?: string; unitCostCents?: number } }>(
  "/api/admin/public-enterprises/resource-prices", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Valoración de recursos no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const companyId = String(request.body?.companyId ?? "").trim();
    const resourceType = String(request.body?.resourceType ?? "");
    const unitCostCents = request.body?.unitCostCents;
    if (!PUBLIC_COMPANIES.some((company) => company.id === companyId)
      || !["fuel", "spare_parts"].includes(resourceType)
      || !Number.isSafeInteger(unitCostCents) || Number(unitCostCents) < 1
      || Number(unitCostCents) > 100_000_000)
      return reply.code(400).send({ error: "Empresa, recurso o coste unitario inválido." });
    const timestamp = now();
    db.prepare(`INSERT INTO public_enterprise_resource_prices
      (company_id, resource_type, unit_cost_cents, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(company_id, resource_type) DO UPDATE SET
        unit_cost_cents = excluded.unit_cost_cents, updated_at = excluded.updated_at`)
      .run(companyId, resourceType, Number(unitCostCents), timestamp);
    audit(null, "public_enterprise.resource_price_set", { companyId, resourceType, unitCostCents });
    return { ok: true, companyId, resourceType, unitCostCents, updatedAt: timestamp };
  }
);

app.get<{ Querystring: { companyId?: string } }>(
  "/api/admin/public-enterprises/resource-prices", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Valoración de recursos no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const companyId = String(request.query.companyId ?? "").trim();
    if (companyId && !PUBLIC_COMPANIES.some((company) => company.id === companyId))
      return reply.code(400).send({ error: "Empresa estatal no válida." });
    const prices = db.prepare(`SELECT company_id, resource_type, unit_cost_cents, updated_at
      FROM public_enterprise_resource_prices ${companyId ? "WHERE company_id = ?" : ""}
      ORDER BY company_id, resource_type`).all(...(companyId ? [companyId] : []));
    return { ok: true, prices, updatedAt: now() };
  }
);

app.get<{ Querystring: { companyId?: string; provinceId?: string; localityId?: string; status?: string } }>(
  "/api/admin/public-enterprises/cost-obligations", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Obligaciones operativas no habilitadas." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const companyId = String(request.query.companyId ?? "").trim();
    const provinceId = String(request.query.provinceId ?? "").trim();
    const localityId = String(request.query.localityId ?? "").trim();
    const status = String(request.query.status ?? "").trim();
    if (companyId && !PUBLIC_COMPANIES.some((company) => company.id === companyId))
      return reply.code(400).send({ error: "Empresa estatal no válida." });
    if (Boolean(provinceId) !== Boolean(localityId) || (status && !["unpaid", "paid"].includes(status)))
      return reply.code(400).send({ error: "Filtros de obligaciones inválidos." });
    const clauses: string[] = [], values: (string | number)[] = [];
    if (companyId) { clauses.push("company_id = ?"); values.push(companyId); }
    if (provinceId) { clauses.push("province_id = ? AND locality_id = ?"); values.push(provinceId, localityId); }
    if (status) { clauses.push("status = ?"); values.push(status); }
    const where = clauses.length ? "WHERE " + clauses.join(" AND ") : "";
    const obligations = db.prepare(`SELECT * FROM public_enterprise_cost_obligations ${where}
      ORDER BY created_at DESC LIMIT 300`).all(...values);
    const totals = db.prepare(`SELECT status, COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS amount_cents
      FROM public_enterprise_cost_obligations ${where} GROUP BY status`).all(...values);
    return { ok: true, obligations, totals, updatedAt: now() };
  }
);

app.post<{ Body: { obligationId?: string; idempotencyKey?: string } }>(
  "/api/admin/public-enterprises/cost-obligations/pay", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Pago de obligaciones no habilitado." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const obligationId = String(request.body?.obligationId ?? "").trim();
    const suppliedKey = String(request.body?.idempotencyKey ?? "").trim().slice(0, 100);
    if (!obligationId || !suppliedKey)
      return reply.code(400).send({ error: "Faltan la obligación y la clave idempotente." });
    const key = "public-cost-payment:" + suppliedKey;
    try {
      const result = db.transaction(() => {
        const obligation = db.prepare("SELECT * FROM public_enterprise_cost_obligations WHERE id = ?")
          .get(obligationId) as { id: string; company_id: string; province_id: string; locality_id: string;
            resource_type: string; reason: string; amount_cents: number; status: string;
            paid_movement_id: string | null } | undefined;
        if (!obligation) throw new Error("PUBLIC_COST_NOT_FOUND");
        const prior = db.prepare("SELECT id FROM public_enterprise_financial_movements WHERE idempotency_key = ?")
          .get(key) as { id: string } | undefined;
        if (prior) {
          if (obligation.paid_movement_id !== prior.id)
            throw new Error("PUBLIC_COST_IDEMPOTENCY_CONFLICT");
          return { replayed: true, movementId: prior.id };
        }
        if (obligation.status === "paid") throw new Error("PUBLIC_COST_ALREADY_PAID");
        db.prepare(`INSERT OR IGNORE INTO public_enterprise_financial_accounts
          (company_id, province_id, locality_id, balance_cents, updated_at) VALUES (?, ?, ?, 0, ?)`)
          .run(obligation.company_id, obligation.province_id, obligation.locality_id, now());
        const account = db.prepare(`SELECT balance_cents FROM public_enterprise_financial_accounts
          WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
          .get(obligation.company_id, obligation.province_id, obligation.locality_id) as { balance_cents: number };
        const next = calculatePublicEnterpriseBalance(account.balance_cents, "expense", obligation.amount_cents);
        if (next === null) throw new Error("PUBLIC_ENTERPRISE_INSUFFICIENT_FUNDS");
        const timestamp = now(), movementId = randomUUID();
        db.prepare(`UPDATE public_enterprise_financial_accounts SET balance_cents = ?, updated_at = ?
          WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
          .run(next, timestamp, obligation.company_id, obligation.province_id, obligation.locality_id);
        db.prepare(`INSERT INTO public_enterprise_financial_movements
          (id, idempotency_key, company_id, province_id, locality_id, movement_type, category,
           amount_cents, balance_after_cents, description, reference_id, created_at)
          VALUES (?, ?, ?, ?, ?, 'expense', ?, ?, ?, ?, ?, ?)`)
          .run(movementId, key, obligation.company_id, obligation.province_id, obligation.locality_id,
            obligation.resource_type === "fuel" ? "fuel" : "spare_parts", obligation.amount_cents,
            next, "Pago de consumo operativo: " + obligation.reason, obligation.id, timestamp);
        db.prepare("UPDATE public_enterprise_cost_obligations SET status = 'paid', paid_movement_id = ?, paid_at = ? WHERE id = ? AND status = 'unpaid'")
          .run(movementId, timestamp, obligation.id);
        return { replayed: false, movementId, balanceCents: next };
      })();
      audit(null, "public_enterprise.cost_obligation_paid", { obligationId, ...result });
      return { ok: true, obligationId, ...result };
    } catch (error) {
      if (error instanceof Error && error.message === "PUBLIC_ENTERPRISE_INSUFFICIENT_FUNDS")
        return reply.code(409).send({ error: "La empresa no tiene saldo suficiente para pagar esta obligación." });
      if (error instanceof Error && error.message === "PUBLIC_COST_NOT_FOUND")
        return reply.code(404).send({ error: "Obligación no encontrada." });
      if (error instanceof Error && error.message === "PUBLIC_COST_ALREADY_PAID")
        return reply.code(409).send({ error: "La obligación ya está pagada." });
      if (String(error).includes("UNIQUE constraint failed"))
        return reply.code(409).send({ error: "La clave idempotente ya fue utilizada." });
      throw error;
    }
  }
);

app.get<{ Querystring: { companyId?: string; provinceId?: string; localityId?: string } }>(
  "/api/admin/public-enterprises/stock", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Consulta de inventarios no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const companyId = String(request.query.companyId ?? "").trim();
    const provinceId = String(request.query.provinceId ?? "").trim();
    const localityId = String(request.query.localityId ?? "").trim();
    if (companyId && !PUBLIC_COMPANIES.some((company) => company.id === companyId))
      return reply.code(400).send({ error: "Empresa estatal no válida." });
    if (Boolean(provinceId) !== Boolean(localityId))
      return reply.code(400).send({ error: "Indica provincia y localidad juntas." });
    if (provinceId) {
      const { findLocality } = await import("./world-data.js");
      if (!findLocality(provinceId, localityId))
        return reply.code(400).send({ error: "La provincia o localidad no existe." });
    }

    const filters: string[] = [];
    const values: string[] = [];
    if (companyId) { filters.push("s.company_id = ?"); values.push(companyId); }
    if (provinceId) {
      filters.push("s.province_id = ? AND s.locality_id = ?");
      values.push(provinceId, localityId);
    }
    const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
    const stock = db.prepare("SELECT s.company_id, s.province_id, s.locality_id, s.resource_type, s.quantity_units, s.capacity_units, s.updated_at, COALESCE((SELECT SUM(d.quantity_units) FROM public_enterprise_supply_deliveries d WHERE d.company_id = s.company_id AND d.resource_type = s.resource_type AND d.destination_province_id = s.province_id AND d.destination_locality_id = s.locality_id AND d.status IN ('in_transit','arrived')), 0) AS incoming_units FROM public_enterprise_stock s " + where + " ORDER BY s.province_id, s.locality_id, s.company_id, s.resource_type")
      .all(...values) as {
        company_id: string; province_id: string; locality_id: string; resource_type: PublicEnterpriseStockType;
        quantity_units: number; capacity_units: number; updated_at: string; incoming_units: number;
      }[];
    return {
      ok: true,
      stock: stock.map((item) => ({
        companyId: item.company_id, provinceId: item.province_id, localityId: item.locality_id,
        resourceType: item.resource_type, quantityUnits: item.quantity_units,
        capacityUnits: item.capacity_units,
        percent: Math.round(item.quantity_units / item.capacity_units * 100),
        incomingUnits: item.incoming_units, updatedAt: item.updated_at
      })),
      updatedAt: now()
    };
  }
);

app.post<{ Body: {
  companyId?: string; provinceId?: string; localityId?: string; resourceType?: string;
  quantityUnits?: number; note?: string; idempotencyKey?: string;
} }>("/api/admin/public-enterprises/stock", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN) return reply.code(404).send({ error: "Gestión de inventarios no habilitada." });
  if (!isWorldAdmin(request)) return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const companyId = String(request.body?.companyId ?? "").trim();
  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const resourceType = String(request.body?.resourceType ?? "") as PublicEnterpriseStockType;
  const quantityUnits = request.body?.quantityUnits;
  const note = String(request.body?.note ?? "").trim().slice(0, 240);
  const key = String(request.body?.idempotencyKey ?? "").trim();
  if (!PUBLIC_COMPANIES.some((company) => company.id === companyId))
    return reply.code(400).send({ error: "Empresa pública no válida." });
  if (resourceType !== "fuel" && resourceType !== "spare_parts")
    return reply.code(400).send({ error: "Recurso no válido." });
  if (!Number.isSafeInteger(quantityUnits) || Number(quantityUnits) < 1 || Number(quantityUnits) > 100000)
    return reply.code(400).send({ error: "La cantidad debe ser un entero positivo." });
  if (key.length < 8 || key.length > 120) return reply.code(400).send({ error: "Clave de reposición no válida." });
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId)) return reply.code(400).send({ error: "Localidad no válida." });
  if (db.prepare("SELECT 1 FROM public_enterprise_stock_movements WHERE idempotency_key = ?").get(key))
    return { ok: true, replayed: true, stock: getPublicEnterpriseStockState(companyId, provinceId, localityId) };
  try {
    const result = db.transaction(() => changePublicEnterpriseStock(
      companyId, provinceId, localityId, resourceType, Number(quantityUnits),
      "admin_restock", note || "Reposición administrativa.", key
    ))();
    const operation = syncPublicEnterpriseOperations(provinceId, localityId)
      .find((company) => company.id === companyId)?.operation ?? null;
    audit(null, "public_enterprise.stock_restocked", { companyId, provinceId, localityId, resourceType, quantityUnits });
    return { ok: true, replayed: result.replayed, stock: getPublicEnterpriseStockState(companyId, provinceId, localityId), operation };
  } catch (error) {
    if (error instanceof Error && error.message === "PUBLIC_STOCK_CAPACITY")
      return reply.code(409).send({ error: "La reposición supera la capacidad del almacén." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar la reposición." });
  }
});


app.get<{ Querystring: { provinceId?: string; localityId?: string; status?: string } }>(
  "/api/admin/public-enterprises/supply-vehicles", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Flota de abastecimiento no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const provinceId = String(request.query.provinceId ?? "").trim();
    const localityId = String(request.query.localityId ?? "").trim();
    const status = String(request.query.status ?? "").trim();
    if (Boolean(provinceId) !== Boolean(localityId))
      return reply.code(400).send({ error: "Indica provincia y localidad juntas." });
    if (provinceId) {
      const { findLocality } = await import("./world-data.js");
      if (!findLocality(provinceId, localityId))
        return reply.code(400).send({ error: "La provincia o localidad no existe." });
    }
    if (status && !["available","in_transit","arrived","maintenance"].includes(status))
      return reply.code(400).send({ error: "Estado de vehículo no válido." });
    const vehicles = db.prepare(`SELECT sv.vehicle_id, sv.capacity_units,
        sv.current_province_id, sv.current_locality_id, sv.status, sv.updated_at,
        v.code, v.name, v.vehicle_type, v.fuel_percent, v.condition_percent, v.status AS fleet_status
      FROM public_enterprise_supply_vehicles sv
      JOIN fleet_vehicles v ON v.id = sv.vehicle_id
      WHERE (? = '' OR (sv.current_province_id = ? AND sv.current_locality_id = ?))
        AND (? = '' OR sv.status = ?)
      ORDER BY sv.current_province_id, sv.current_locality_id, v.code COLLATE NOCASE`)
      .all(provinceId, provinceId, localityId, status, status);
    return { ok: true, vehicles, updatedAt: now() };
  }
);

app.post<{ Body: {
  vehicleId?: string; provinceId?: string; localityId?: string; capacityUnits?: number;
} }>("/api/admin/public-enterprises/supply-vehicles", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Configuración de flota de abastecimiento no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const vehicleId = String(request.body?.vehicleId ?? "").trim();
  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const capacityUnits = request.body?.capacityUnits;
  if (!Number.isSafeInteger(capacityUnits) || Number(capacityUnits) < 1 || Number(capacityUnits) > 100000)
    return reply.code(400).send({ error: "La capacidad de carga debe ser un entero entre 1 y 100000 unidades." });
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad del almacén no existe." });
  const vehicle = db.prepare(`SELECT id, company_id, code, name, vehicle_type, status,
      assigned_route_id, fuel_percent, condition_percent
    FROM fleet_vehicles WHERE id = ?`)
    .get(vehicleId) as {
      id: string; company_id: string; code: string; name: string; vehicle_type: string;
      status: string; assigned_route_id: string | null; fuel_percent: number; condition_percent: number;
    } | undefined;
  if (!vehicle)
    return reply.code(404).send({ error: "El vehículo no existe en la flota nacional." });
  if (!["empresa-transporte","transporte-provincial"].includes(vehicle.company_id)
    || !["truck","van"].includes(vehicle.vehicle_type)
    || vehicle.status !== "active" || vehicle.assigned_route_id !== null
    || vehicle.condition_percent <= 0)
    return reply.code(409).send({ error: "Solo se pueden asignar camiones o furgones operativos, sin ruta de pasajeros." });
  const existing = db.prepare("SELECT status FROM public_enterprise_supply_vehicles WHERE vehicle_id = ?")
    .get(vehicleId) as { status: string } | undefined;
  if (existing && ["in_transit","arrived"].includes(existing.status))
    return reply.code(409).send({ error: "No puedes reubicar un vehículo que está realizando o esperando una entrega." });
  const activeDelivery = db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE transport_vehicle_id = ? AND status IN ('in_transit','arrived')")
    .get(vehicleId);
  if (activeDelivery)
    return reply.code(409).send({ error: "El camión tiene una entrega pendiente." });
  const activeFuelTanker = db.prepare("SELECT status FROM power_fuel_tankers WHERE vehicle_id = ?")
    .get(vehicleId);
  if (activeFuelTanker)
    return reply.code(409).send({ error: "Este vehículo ya pertenece al sistema de cisternas de generación; registra otro camión para la distribución de almacenes." });
  const timestamp = now();
  db.prepare(`INSERT INTO public_enterprise_supply_vehicles
    (vehicle_id, capacity_units, current_province_id, current_locality_id, status, updated_at)
    VALUES (?, ?, ?, ?, 'available', ?)
    ON CONFLICT(vehicle_id) DO UPDATE SET
      capacity_units = excluded.capacity_units,
      current_province_id = excluded.current_province_id,
      current_locality_id = excluded.current_locality_id,
      status = 'available', updated_at = excluded.updated_at`)
    .run(vehicleId, Number(capacityUnits), provinceId, localityId, timestamp);
  audit(null, "public_enterprise.supply_vehicle_configured", {
    vehicleId, vehicleCode: vehicle.code, provinceId, localityId, capacityUnits
  });
  return reply.code(existing ? 200 : 201).send({
    ok: true, vehicleId, vehicleCode: vehicle.code, vehicleName: vehicle.name,
    capacityUnits: Number(capacityUnits), provinceId, localityId,
    status: "available", updatedAt: timestamp
  });
});

app.get<{ Querystring: {
  companyId?: string; provinceId?: string; localityId?: string; status?: string;
} }>("/api/admin/public-enterprises/supply-deliveries", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Consulta de distribución estatal no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const companyId = String(request.query.companyId ?? "").trim();
  const provinceId = String(request.query.provinceId ?? "").trim();
  const localityId = String(request.query.localityId ?? "").trim();
  const status = String(request.query.status ?? "").trim();
  if (companyId && !PUBLIC_COMPANIES.some((company) => company.id === companyId))
    return reply.code(400).send({ error: "Empresa estatal no válida." });
  if (Boolean(provinceId) !== Boolean(localityId))
    return reply.code(400).send({ error: "Indica provincia y localidad juntas." });
  if (status && !["in_transit", "arrived", "delivered", "cancelled"].includes(status))
    return reply.code(400).send({ error: "Estado de entrega no válido." });
  if (provinceId) {
    const { findLocality } = await import("./world-data.js");
    if (!findLocality(provinceId, localityId))
      return reply.code(400).send({ error: "La provincia o localidad no existe." });
  }

  const filters: string[] = [];
  const values: (string | number)[] = [];
  if (companyId) { filters.push("d.company_id = ?"); values.push(companyId); }
  if (provinceId) {
    filters.push("(d.destination_province_id = ? AND d.destination_locality_id = ?)");
    values.push(provinceId, localityId);
  }
  if (status) { filters.push("d.status = ?"); values.push(status); }
  const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
  const deliveries = db.prepare("SELECT d.id, d.company_id, d.origin_company_id, d.resource_type, d.origin_province_id, d.origin_locality_id, d.destination_province_id, d.destination_locality_id, d.quantity_units, d.transport_company_id, d.transport_staff_id, d.transport_vehicle_id, d.transport_fuel_units, d.status, d.departure_at, d.arrival_at, d.delivered_at, d.created_at, d.notes, n.display_name AS transport_staff_name, n.job_title AS transport_staff_title, v.code AS transport_vehicle_code, v.name AS transport_vehicle_name, sv.capacity_units AS transport_vehicle_capacity_units, sv.status AS transport_vehicle_status FROM public_enterprise_supply_deliveries d JOIN public_enterprise_npc_staff n ON n.id = d.transport_staff_id LEFT JOIN fleet_vehicles v ON v.id = d.transport_vehicle_id LEFT JOIN public_enterprise_supply_vehicles sv ON sv.vehicle_id = d.transport_vehicle_id " + where + " ORDER BY d.created_at DESC LIMIT 100")
    .all(...values);
  const summary = db.prepare("SELECT status, COUNT(*) AS count FROM public_enterprise_supply_deliveries " + where + " GROUP BY status")
    .all(...values) as { status: string; count: number }[];
  return {
    ok: true,
    deliveries,
    summary: {
      inTransit: summary.find((item) => item.status === "in_transit")?.count ?? 0,
      arrived: summary.find((item) => item.status === "arrived")?.count ?? 0,
      delivered: summary.find((item) => item.status === "delivered")?.count ?? 0,
      cancelled: summary.find((item) => item.status === "cancelled")?.count ?? 0
    },
    updatedAt: now()
  };
});

app.post<{ Body: {
  companyId?: string; provinceId?: string; localityId?: string;
  title?: string; description?: string; priority?: string; requiredWork?: number;
  fuelUnitsPerWork?: number; sparePartsUnitsPerWork?: number;
} }>("/api/admin/public-enterprises/maintenance-orders", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de mantenimiento no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const companyId = String(request.body?.companyId ?? "").trim();
  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const title = String(request.body?.title ?? "").trim().slice(0, 100);
  const description = String(request.body?.description ?? "").trim().slice(0, 500);
  const priority = String(request.body?.priority ?? "normal");
  const requiredWork = request.body?.requiredWork;
  const fuelUnitsPerWork = request.body?.fuelUnitsPerWork ?? 5;
  const sparePartsUnitsPerWork = request.body?.sparePartsUnitsPerWork ?? 1;
  const jobByCompany: Record<string, string> = {
    "empresa-electrica": "operario-electrico",
    "telecomunicaciones": "tecnico-telecom",
    "comercio-abastecimiento": "dependiente-comercio",
    "transporte-provincial": "mecanico-transporte",
    "empresa-acueducto": "operario-acueducto"
  };

  if (!jobByCompany[companyId])
    return reply.code(400).send({ error: "Selecciona una empresa estatal válida." });
  if (title.length < 4 || !Number.isSafeInteger(requiredWork) || Number(requiredWork) < 1 || Number(requiredWork) > 100)
    return reply.code(400).send({ error: "El título y el trabajo requerido no son válidos." });
  if (!["low","normal","high","emergency"].includes(priority))
    return reply.code(400).send({ error: "Selecciona una prioridad válida." });
  if (!Number.isSafeInteger(fuelUnitsPerWork) || Number(fuelUnitsPerWork) < 0 || Number(fuelUnitsPerWork) > 1000
    || !Number.isSafeInteger(sparePartsUnitsPerWork) || Number(sparePartsUnitsPerWork) < 0 || Number(sparePartsUnitsPerWork) > 100)
    return reply.code(400).send({ error: "El consumo por aportación no es válido." });

  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad no existe." });

  const id = randomUUID();
  const createdAt = now();
  db.prepare(`INSERT INTO public_enterprise_maintenance_orders
    (id, company_id, province_id, locality_id, job_id, title, description, priority,
     required_work, fuel_units_per_work, spare_parts_units_per_work, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`)
    .run(id, companyId, provinceId, localityId, jobByCompany[companyId], title, description,
      priority, requiredWork, fuelUnitsPerWork, sparePartsUnitsPerWork, createdAt);
  audit(null, "public_enterprise.maintenance_created", { orderId: id, companyId, provinceId, localityId, priority });
  return reply.code(201).send({ ok: true, orderId: id, status: "open", createdAt });
});

app.get<{ Querystring: { provinceId?: string } }>("/api/admin/power-grid/state", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de la red eléctrica no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const provinceId = String(request.query?.provinceId ?? "").trim();
  const { PROVINCES } = await import("./world-data.js");
  const province = PROVINCES.find((entry) => entry.id === provinceId);
  if (!province) return reply.code(400).send({ error: "La provincia indicada no existe." });
  settlePowerGenerationFuel(provinceId);
  settlePowerStorageUnits(provinceId);

  const grid = db.prepare("SELECT * FROM province_power_grid WHERE province_id = ?")
    .get(provinceId) as ProvincePowerGridRow | undefined;
  const circuits = db.prepare(`SELECT * FROM locality_power_circuits
    WHERE province_id = ? ORDER BY priority ASC, locality_id ASC`)
    .all(provinceId) as LocalityPowerCircuitRow[];
  const units = db.prepare(`SELECT u.id, u.unit_code, u.name, u.generation_type, u.capacity_kw,
      u.available_percent, u.fuel_percent, u.condition_percent, u.status, u.updated_at,
      fp.locality_id AS fuel_locality_id, fp.tank_capacity_liters,
      fp.fuel_quantity_liters, fp.consumption_liters_per_hour,
      fp.condition_wear_percent_per_hour
    FROM power_generation_units u
    LEFT JOIN power_generation_fuel_profiles fp ON fp.unit_id = u.id
    WHERE u.province_id = ?
    ORDER BY u.name COLLATE NOCASE`)
    .all(provinceId) as {
      id: string; unit_code: string; name: string; generation_type: string;
      capacity_kw: number; available_percent: number; fuel_percent: number;
      condition_percent: number; status: string; updated_at: string;
      fuel_locality_id: string | null; tank_capacity_liters: number | null;
      fuel_quantity_liters: number | null; consumption_liters_per_hour: number | null;
      condition_wear_percent_per_hour: number | null;
    }[];
  const resourceControls = db.prepare(`SELECT company_id, locality_id,
      staffing_coverage_percent, fuel_reserve_percent, spare_parts_percent,
      equipment_condition_percent, notes, updated_at
    FROM public_enterprise_resource_controls
    WHERE province_id = ?
    ORDER BY locality_id, company_id`)
    .all(provinceId) as {
      company_id: string; locality_id: string;
      staffing_coverage_percent: number; fuel_reserve_percent: number;
      spare_parts_percent: number; equipment_condition_percent: number;
      notes: string; updated_at: string;
    }[];
  return {
    province: { id: province.id, name: province.name },
    resourceControls: resourceControls.map((row) => ({
      companyId: row.company_id,
      localityId: row.locality_id,
      staffingCoveragePercent: row.staffing_coverage_percent,
      staffingCeilingPercent: row.staffing_coverage_percent,
      fuelReservePercent: row.fuel_reserve_percent,
      sparePartsPercent: row.spare_parts_percent,
      equipmentConditionPercent: row.equipment_condition_percent,
      notes: row.notes,
      updatedAt: row.updated_at
    })),
    grid: grid ? {
      defaultMode: grid.default_mode,
      availableGenerationKw: grid.available_generation_kw,
      totalDemandKw: grid.total_demand_kw,
      rotationCycleMinutes: grid.rotation_cycle_minutes,
      rotationOutageMinutes: grid.rotation_outage_minutes,
      cycleStartedAt: grid.cycle_started_at,
      updatedAt: grid.updated_at,
      notes: grid.notes
    } : null,
    circuits: circuits.map((circuit) => {
      const snapshot = syncLocalityPowerState(provinceId, circuit.locality_id);
      return {
        localityId: circuit.locality_id,
        localityName: province.localities.find((locality) => locality.id === circuit.locality_id)?.name ?? circuit.locality_id,
        circuitCode: circuit.circuit_code,
        mode: circuit.mode,
        priority: circuit.priority,
        demandKw: circuit.demand_kw,
        backupPowerKw: circuit.backup_power_kw,
        rotationOffsetMinutes: circuit.rotation_offset_minutes,
        enabled: Boolean(circuit.is_enabled),
        electricityAvailable: snapshot.electricityAvailable,
        supplyPercent: snapshot.supplyPercent,
        scheduledOutage: snapshot.scheduledOutage,
        outageReason: snapshot.outageReason,
        estimatedNextChangeAt: snapshot.estimatedNextChangeAt,
        publicEnterprises: syncPublicEnterpriseOperations(provinceId, circuit.locality_id).map((company) => ({
          id: company.id,
          name: company.name,
          operatingPercent: company.operation?.operatingPercent ?? null,
          statusLabel: company.operation?.statusLabel ?? "Sin datos",
          activeRestrictions: company.operation?.activeRestrictions ?? [],
          resources: company.resources
        }))
      };
    }),
    generationUnits: units.map((unit) => ({
      id: unit.id,
      code: unit.unit_code,
      name: unit.name,
      generationType: unit.generation_type,
      capacityKw: unit.capacity_kw,
      availablePercent: unit.available_percent,
      fuelPercent: unit.fuel_percent,
      conditionPercent: unit.condition_percent,
      status: unit.status,
      updatedAt: unit.updated_at,
      fuelTank: unit.tank_capacity_liters === null ? null : {
        localityId: unit.fuel_locality_id,
        capacityLiters: unit.tank_capacity_liters,
        fuelLiters: unit.fuel_quantity_liters,
        fuelPercent: unit.fuel_percent,
        consumptionLitersPerHour: unit.consumption_liters_per_hour,
        conditionWearPercentPerHour: unit.condition_wear_percent_per_hour
      }
    })),
    storageUnits: (db.prepare(`SELECT id, unit_code, name, locality_id,
        energy_capacity_kwh, energy_stored_kwh, max_output_kw, max_charge_kw,
        efficiency_percent, status, last_flow_kw, last_settled_at, updated_at
      FROM power_storage_units
      WHERE province_id = ?
      ORDER BY unit_code COLLATE NOCASE`)
      .all(provinceId) as {
        id: string; unit_code: string; name: string; locality_id: string;
        energy_capacity_kwh: number; energy_stored_kwh: number;
        max_output_kw: number; max_charge_kw: number; efficiency_percent: number;
        status: string; last_flow_kw: number; last_settled_at: string; updated_at: string;
      }[]).map((storage) => ({
      id: storage.id,
      code: storage.unit_code,
      name: storage.name,
      localityId: storage.locality_id,
      capacityKwh: storage.energy_capacity_kwh,
      storedKwh: storage.energy_stored_kwh,
      energyPercent: Math.round(storage.energy_stored_kwh / storage.energy_capacity_kwh * 10000) / 100,
      maxOutputKw: storage.max_output_kw,
      maxChargeKw: storage.max_charge_kw,
      efficiencyPercent: storage.efficiency_percent,
      status: storage.status,
      currentFlowKw: storage.last_flow_kw,
      lastSettledAt: storage.last_settled_at,
      updatedAt: storage.updated_at
    })),
    storageEvents: db.prepare(`SELECT e.id, e.storage_unit_id, u.unit_code,
        e.locality_id, e.event_type, e.quantity_kwh, e.energy_after_kwh, e.reason, e.created_at
      FROM power_storage_events e
      JOIN power_storage_units u ON u.id = e.storage_unit_id
      WHERE e.province_id = ?
      ORDER BY e.created_at DESC LIMIT 100`)
      .all(provinceId),
    generatorIncidents: db.prepare(`SELECT i.id, i.generator_unit_id, u.unit_code, u.name AS generator_name,
        i.locality_id, i.failure_type, i.severity, i.reason,
        i.condition_before_percent, i.condition_after_percent, i.previous_status,
        i.required_work, i.status, i.maintenance_order_id, i.created_at, i.resolved_at
      FROM power_generation_incidents i
      JOIN power_generation_units u ON u.id = i.generator_unit_id
      WHERE i.province_id = ?
      ORDER BY CASE i.status WHEN 'open' THEN 0 ELSE 1 END, i.created_at DESC
      LIMIT 100`)
      .all(provinceId)
  };
});

app.post<{ Body: {
  provinceId?: string;
  defaultMode?: string;
  availableGenerationKw?: number;
  totalDemandKw?: number;
  rotationCycleMinutes?: number;
  rotationOutageMinutes?: number;
  notes?: string;
} }>("/api/admin/power-grid/province", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de la red eléctrica no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const defaultMode = String(request.body?.defaultMode ?? "manual");
  const availableGenerationKw = request.body?.availableGenerationKw;
  const totalDemandKw = request.body?.totalDemandKw;
  const rotationCycleMinutes = request.body?.rotationCycleMinutes ?? 120;
  const rotationOutageMinutes = request.body?.rotationOutageMinutes ?? 0;
  const notes = String(request.body?.notes ?? "").trim().slice(0, 240);
  const { PROVINCES } = await import("./world-data.js");
  if (!PROVINCES.some((province) => province.id === provinceId))
    return reply.code(400).send({ error: "La provincia indicada no existe." });
  if (!["manual", "rotational", "managed"].includes(defaultMode))
    return reply.code(400).send({ error: "Selecciona un modo de gestión válido." });
  if (!Number.isFinite(availableGenerationKw) || Number(availableGenerationKw) < 0 || Number(availableGenerationKw) > 100_000_000)
    return reply.code(400).send({ error: "La generación disponible debe ser un valor válido en kW." });
  if (!Number.isFinite(totalDemandKw) || Number(totalDemandKw) < 0 || Number(totalDemandKw) > 100_000_000)
    return reply.code(400).send({ error: "La demanda debe ser un valor válido en kW." });
  if (!Number.isSafeInteger(rotationCycleMinutes) || rotationCycleMinutes < 15 || rotationCycleMinutes > 1440)
    return reply.code(400).send({ error: "El ciclo rotativo debe durar entre 15 y 1440 minutos." });
  if (!Number.isSafeInteger(rotationOutageMinutes) || rotationOutageMinutes < 0 || rotationOutageMinutes >= rotationCycleMinutes)
    return reply.code(400).send({ error: "La duración del corte debe ser menor que el ciclo y no puede ser negativa." });

  const timestamp = now();
  db.prepare(`INSERT INTO province_power_grid
    (province_id, default_mode, available_generation_kw, total_demand_kw,
      rotation_cycle_minutes, rotation_outage_minutes, cycle_started_at, updated_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(province_id) DO UPDATE SET
      default_mode = excluded.default_mode,
      available_generation_kw = excluded.available_generation_kw,
      total_demand_kw = excluded.total_demand_kw,
      rotation_cycle_minutes = excluded.rotation_cycle_minutes,
      rotation_outage_minutes = excluded.rotation_outage_minutes,
      cycle_started_at = excluded.cycle_started_at,
      updated_at = excluded.updated_at,
      notes = excluded.notes`)
    .run(provinceId, defaultMode, availableGenerationKw, totalDemandKw,
      rotationCycleMinutes, rotationOutageMinutes, timestamp, timestamp, notes);

  const circuits = db.prepare("SELECT locality_id FROM locality_power_circuits WHERE province_id = ?")
    .all(provinceId) as { locality_id: string }[];
  const operations = circuits.map((circuit) =>
    syncLocalityPowerState(provinceId, circuit.locality_id)
  );

  audit(null, "power_grid.province_updated", {
    provinceId, defaultMode, availableGenerationKw, totalDemandKw,
    rotationCycleMinutes, rotationOutageMinutes
  });
  return {
    ok: true, provinceId, defaultMode, availableGenerationKw, totalDemandKw,
    rotationCycleMinutes, rotationOutageMinutes,
    affectedCircuits: operations.length,
    updatedAt: timestamp
  };
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  circuitCode?: string;
  mode?: string;
  priority?: number;
  demandKw?: number;
  backupPowerKw?: number;
  rotationOffsetMinutes?: number;
  enabled?: boolean;
} }>("/api/admin/power-grid/circuit", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de circuitos no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const circuitCode = String(request.body?.circuitCode ?? "").trim().toUpperCase();
  const mode = String(request.body?.mode ?? "inherit");
  const priority = request.body?.priority ?? 3;
  const demandKw = request.body?.demandKw;
  const backupPowerKw = request.body?.backupPowerKw ?? 0;
  const rotationOffsetMinutes = request.body?.rotationOffsetMinutes ?? 0;
  const enabled = request.body?.enabled ?? true;
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  if (!/^[A-Z0-9-]{2,24}$/.test(circuitCode))
    return reply.code(400).send({ error: "El código de circuito debe tener entre 2 y 24 caracteres alfanuméricos." });
  if (!["inherit", "manual", "rotational", "managed"].includes(mode))
    return reply.code(400).send({ error: "Selecciona un modo de circuito válido." });
  if (!Number.isSafeInteger(priority) || priority < 1 || priority > 5)
    return reply.code(400).send({ error: "La prioridad debe estar entre 1 y 5." });
  if (!Number.isFinite(demandKw) || Number(demandKw) < 0 || Number(demandKw) > 100_000_000)
    return reply.code(400).send({ error: "La demanda del circuito debe ser un valor válido en kW." });
  if (!Number.isFinite(backupPowerKw) || Number(backupPowerKw) < 0 || Number(backupPowerKw) > 100_000_000)
    return reply.code(400).send({ error: "El respaldo debe ser un valor válido en kW." });
  if (!Number.isSafeInteger(rotationOffsetMinutes) || rotationOffsetMinutes < 0 || rotationOffsetMinutes > 1439)
    return reply.code(400).send({ error: "El desfase rotativo debe estar entre 0 y 1439 minutos." });
  if (typeof enabled !== "boolean")
    return reply.code(400).send({ error: "enabled debe ser booleano." });

  const timestamp = now();
  db.prepare(`INSERT INTO province_power_grid
    (province_id, default_mode, available_generation_kw, total_demand_kw,
      rotation_cycle_minutes, rotation_outage_minutes, cycle_started_at, updated_at, notes)
    VALUES (?, 'manual', 0, 0, 120, 0, ?, ?, 'Parámetros de simulación; no representan telemetría real.')
    ON CONFLICT(province_id) DO NOTHING`)
    .run(provinceId, timestamp, timestamp);
  db.prepare(`INSERT INTO locality_power_circuits
    (province_id, locality_id, circuit_code, mode, priority, demand_kw,
      backup_power_kw, rotation_offset_minutes, is_enabled, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(province_id, locality_id) DO UPDATE SET
      circuit_code = excluded.circuit_code,
      mode = excluded.mode,
      priority = excluded.priority,
      demand_kw = excluded.demand_kw,
      backup_power_kw = excluded.backup_power_kw,
      rotation_offset_minutes = excluded.rotation_offset_minutes,
      is_enabled = excluded.is_enabled,
      updated_at = excluded.updated_at`)
    .run(provinceId, localityId, circuitCode, mode, priority, demandKw,
      backupPowerKw, rotationOffsetMinutes, enabled ? 1 : 0, timestamp);

  const state = syncLocalityPowerState(provinceId, localityId);
  audit(null, "power_grid.circuit_updated", {
    provinceId, localityId, circuitCode, mode, priority,
    demandKw, backupPowerKw, rotationOffsetMinutes, enabled
  });
  return { ok: true, circuit: state };
});

app.post<{ Body: {
  provinceId?: string;
  unitCode?: string;
  name?: string;
  generationType?: string;
  capacityKw?: number;
  availablePercent?: number;
  fuelPercent?: number;
  conditionPercent?: number;
  status?: string;
} }>("/api/admin/power-grid/generation-unit", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de unidades generadoras no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const unitCode = String(request.body?.unitCode ?? "").trim().toUpperCase();
  const name = String(request.body?.name ?? "").trim();
  const generationType = String(request.body?.generationType ?? "thermal");
  const capacityKw = request.body?.capacityKw;
  const availablePercent = request.body?.availablePercent ?? 100;
  const fuelPercent = request.body?.fuelPercent ?? 100;
  const conditionPercent = request.body?.conditionPercent ?? 100;
  const status = String(request.body?.status ?? "online");
  const { PROVINCES } = await import("./world-data.js");
  if (!PROVINCES.some((province) => province.id === provinceId))
    return reply.code(400).send({ error: "La provincia indicada no existe." });
  if (!/^[A-Z0-9-]{2,24}$/.test(unitCode))
    return reply.code(400).send({ error: "El código de unidad debe tener entre 2 y 24 caracteres." });
  if (name.length < 3 || name.length > 80 || /[<>\u0000-\u001f]/.test(name))
    return reply.code(400).send({ error: "El nombre de la unidad generadora no es válido." });
  if (!["thermal", "hydro", "solar", "wind", "diesel", "battery", "other"].includes(generationType))
    return reply.code(400).send({ error: "Selecciona un tipo de generación válido." });
  if (!Number.isFinite(capacityKw) || Number(capacityKw) <= 0 || Number(capacityKw) > 100_000_000)
    return reply.code(400).send({ error: "La capacidad debe ser un valor válido en kW." });
  for (const [label, value] of [["disponibilidad", availablePercent], ["combustible", fuelPercent], ["condición", conditionPercent]] as const) {
    if (!Number.isFinite(value) || Number(value) < 0 || Number(value) > 100)
      return reply.code(400).send({ error: "El porcentaje de " + label + " debe estar entre 0 y 100." });
  }
  if (!["online", "maintenance", "offline"].includes(status))
    return reply.code(400).send({ error: "Selecciona un estado de unidad válido." });

  const existing = db.prepare("SELECT id FROM power_generation_units WHERE province_id = ? AND unit_code = ?")
    .get(provinceId, unitCode) as { id: string } | undefined;
  const unitId = existing?.id ?? randomUUID();
  const timestamp = now();
  db.prepare(`INSERT INTO power_generation_units
    (id, province_id, unit_code, name, generation_type, capacity_kw,
      available_percent, fuel_percent, condition_percent, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(province_id, unit_code) DO UPDATE SET
      name = excluded.name,
      generation_type = excluded.generation_type,
      capacity_kw = excluded.capacity_kw,
      available_percent = excluded.available_percent,
      fuel_percent = excluded.fuel_percent,
      condition_percent = excluded.condition_percent,
      status = excluded.status,
      updated_at = excluded.updated_at`)
    .run(unitId, provinceId, unitCode, name, generationType, capacityKw,
      availablePercent, fuelPercent, conditionPercent, status, timestamp);

  const circuits = db.prepare("SELECT locality_id FROM locality_power_circuits WHERE province_id = ?")
    .all(provinceId) as { locality_id: string }[];
  const operations = circuits.map((circuit) =>
    syncLocalityPowerState(provinceId, circuit.locality_id)
  );
  audit(null, "power_grid.generation_unit_updated", {
    unitId, provinceId, unitCode, name, generationType,
    capacityKw, availablePercent, fuelPercent, conditionPercent, status
  });
  return {
    ok: true, unitId, provinceId, unitCode, name, generationType,
    capacityKw, availablePercent, fuelPercent, conditionPercent, status,
    affectedCircuits: operations.length, updatedAt: timestamp
  };
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  unitCode?: string;
  failureType?: string;
  severity?: string;
  reason?: string;
  conditionLossPercent?: number;
  requiredWork?: number;
  fuelUnitsPerWork?: number;
  sparePartsUnitsPerWork?: number;
} }>("/api/admin/power-grid/generation-unit/failure", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de averías de centrales no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const unitCode = String(request.body?.unitCode ?? "").trim().toUpperCase();
  const failureType = String(request.body?.failureType ?? "mechanical");
  const severity = String(request.body?.severity ?? "major");
  const reason = String(request.body?.reason ?? "").trim().slice(0, 240);
  const severityDefaults = severity === "critical"
    ? { loss: 45, work: 8 }
    : severity === "major"
      ? { loss: 25, work: 5 }
      : { loss: 10, work: 2 };
  const conditionLossPercent = request.body?.conditionLossPercent ?? severityDefaults.loss;
  const requiredWork = request.body?.requiredWork ?? severityDefaults.work;
  const fuelUnitsPerWork = request.body?.fuelUnitsPerWork ?? 4;
  const sparePartsUnitsPerWork = request.body?.sparePartsUnitsPerWork ?? 2;
  const { findLocality } = await import("./world-data.js");

  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad de la avería no existe." });
  if (!/^[A-Z0-9-]{2,24}$/.test(unitCode))
    return reply.code(400).send({ error: "El código de la unidad generadora no es válido." });
  if (!["manual", "overheat", "fuel_system", "mechanical", "electrical"].includes(failureType))
    return reply.code(400).send({ error: "El tipo de avería no es válido." });
  if (!["minor", "major", "critical"].includes(severity))
    return reply.code(400).send({ error: "La severidad de la avería no es válida." });
  if (reason.length < 8)
    return reply.code(400).send({ error: "Describe brevemente qué avería sufrió la central." });
  if (!Number.isFinite(conditionLossPercent) || Number(conditionLossPercent) < 0
    || Number(conditionLossPercent) > 100)
    return reply.code(400).send({ error: "La pérdida de condición debe estar entre 0 y 100." });
  if (!Number.isSafeInteger(requiredWork) || Number(requiredWork) < 1 || Number(requiredWork) > 100
    || !Number.isSafeInteger(fuelUnitsPerWork) || Number(fuelUnitsPerWork) < 0 || Number(fuelUnitsPerWork) > 1000
    || !Number.isSafeInteger(sparePartsUnitsPerWork) || Number(sparePartsUnitsPerWork) < 0 || Number(sparePartsUnitsPerWork) > 100)
    return reply.code(400).send({ error: "Los puntos de reparación o los materiales requeridos no son válidos." });

  settlePowerGenerationFuel(provinceId);
  const unit = db.prepare(`SELECT id, status FROM power_generation_units
    WHERE province_id = ? AND unit_code = ?`)
    .get(provinceId, unitCode) as { id: string; status: string } | undefined;
  if (!unit) return reply.code(404).send({ error: "No existe esa unidad generadora." });
  const assignedLocality = db.prepare("SELECT locality_id FROM power_generation_fuel_profiles WHERE unit_id = ?")
    .get(unit.id) as { locality_id: string } | undefined;
  if (assignedLocality && assignedLocality.locality_id !== localityId)
    return reply.code(409).send({ error: "La avería debe registrarse en la localidad asignada a la central." });
  if (unit.status !== "online")
    return reply.code(409).send({ error: "La unidad ya está fuera de servicio o en mantenimiento." });
  const activeIncident = db.prepare(`SELECT id FROM power_generation_incidents
    WHERE generator_unit_id = ? AND status = 'open'`)
    .get(unit.id) as { id: string } | undefined;
  if (activeIncident)
    return reply.code(409).send({ error: "La unidad ya tiene una avería pendiente de reparación.", incidentId: activeIncident.id });

  const failure = db.transaction(() => createPowerGenerationIncident({
    generatorUnitId: unit.id,
    provinceId,
    localityId,
    failureType: failureType as PowerGenerationFailureInput["failureType"],
    severity: severity as PowerGenerationFailureInput["severity"],
    reason,
    conditionLossPercent: Number(conditionLossPercent),
    requiredWork: Number(requiredWork),
    fuelUnitsPerWork: Number(fuelUnitsPerWork),
    sparePartsUnitsPerWork: Number(sparePartsUnitsPerWork)
  }))();
  if (!failure.created)
    return reply.code(409).send({
      error: "La unidad ya tiene una avería pendiente de reparación.",
      incidentId: failure.incidentId
    });

  const circuits = db.prepare("SELECT locality_id FROM locality_power_circuits WHERE province_id = ?")
    .all(provinceId) as { locality_id: string }[];
  const affectedCircuits = circuits.map((circuit) =>
    syncLocalityPowerState(provinceId, circuit.locality_id)
  );
  audit(null, "power_grid.generator_failure_reported", {
    unitCode, provinceId, localityId, failureType, severity, incidentId: failure.incidentId
  });
  return reply.code(201).send({
    ok: true,
    incidentId: failure.incidentId,
    orderId: failure.orderId,
    unitCode, provinceId, localityId, failureType, severity,
    conditionBefore: failure.conditionBefore,
    conditionAfter: failure.conditionAfter,
    status: failure.status,
    affectedCircuits: affectedCircuits.length,
    createdAt: now()
  });
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  unitCode?: string;
  name?: string;
  energyCapacityKwh?: number;
  energyStoredKwh?: number;
  maxOutputKw?: number;
  maxChargeKw?: number;
  efficiencyPercent?: number;
  status?: string;
} }>("/api/admin/power-grid/storage-unit", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de baterías de red no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const unitCode = String(request.body?.unitCode ?? "").trim().toUpperCase();
  const name = String(request.body?.name ?? "").trim();
  const energyCapacityKwh = request.body?.energyCapacityKwh;
  const requestedEnergyKwh = request.body?.energyStoredKwh;
  const maxOutputKw = request.body?.maxOutputKw;
  const requestedMaxChargeKw = request.body?.maxChargeKw;
  const requestedEfficiency = request.body?.efficiencyPercent;
  const requestedStatus = request.body?.status;
  const { findLocality } = await import("./world-data.js");

  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La ubicación de la batería no existe." });
  if (!/^[A-Z0-9-]{2,24}$/.test(unitCode))
    return reply.code(400).send({ error: "El código de la batería no es válido." });
  if (name.length < 3 || name.length > 80 || /[<>\u0000-\u001f]/.test(name))
    return reply.code(400).send({ error: "El nombre de la batería no es válido." });
  if (!Number.isFinite(energyCapacityKwh) || Number(energyCapacityKwh) <= 0 || Number(energyCapacityKwh) > 10_000_000)
    return reply.code(400).send({ error: "La capacidad energética debe ser un valor positivo en kWh." });
  if (!Number.isFinite(maxOutputKw) || Number(maxOutputKw) <= 0 || Number(maxOutputKw) > 100_000_000)
    return reply.code(400).send({ error: "La potencia máxima de descarga debe ser válida en kW." });

  settlePowerStorageUnits(provinceId);
  const latest = db.prepare("SELECT * FROM power_storage_units WHERE province_id = ? AND unit_code = ?")
    .get(provinceId, unitCode) as PowerStorageRow | undefined;
  const maxChargeKw = requestedMaxChargeKw ?? latest?.max_charge_kw ?? 0;
  const efficiencyPercent = requestedEfficiency ?? latest?.efficiency_percent ?? 90;
  const status = String(requestedStatus ?? latest?.status ?? "online");
  const energyStoredKwh = requestedEnergyKwh ?? latest?.energy_stored_kwh ?? 0;

  if (!Number.isFinite(maxChargeKw) || Number(maxChargeKw) < 0 || Number(maxChargeKw) > 100_000_000)
    return reply.code(400).send({ error: "La potencia máxima de carga debe ser cero o positiva." });
  if (!Number.isFinite(efficiencyPercent) || Number(efficiencyPercent) < 1 || Number(efficiencyPercent) > 100)
    return reply.code(400).send({ error: "La eficiencia debe estar entre 1% y 100%." });
  if (!["online", "maintenance", "offline"].includes(status))
    return reply.code(400).send({ error: "Selecciona un estado de batería válido." });
  if (!Number.isFinite(energyStoredKwh) || Number(energyStoredKwh) < 0
    || Number(energyStoredKwh) > Number(energyCapacityKwh))
    return reply.code(400).send({ error: "La energía almacenada debe estar entre cero y la capacidad." });
  if (latest && latest.locality_id !== localityId)
    return reply.code(409).send({ error: "La batería ya está vinculada a otra localidad." });

  const id = latest?.id ?? randomUUID();
  const previousEnergy = latest?.energy_stored_kwh ?? 0;
  const timestamp = now();
  db.transaction(() => {
    db.prepare(`INSERT INTO power_storage_units
      (id, province_id, locality_id, unit_code, name, energy_capacity_kwh,
       energy_stored_kwh, max_output_kw, max_charge_kw, efficiency_percent,
       status, last_flow_kw, last_settled_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(province_id, unit_code) DO UPDATE SET
        name = excluded.name,
        energy_capacity_kwh = excluded.energy_capacity_kwh,
        energy_stored_kwh = excluded.energy_stored_kwh,
        max_output_kw = excluded.max_output_kw,
        max_charge_kw = excluded.max_charge_kw,
        efficiency_percent = excluded.efficiency_percent,
        status = excluded.status,
        last_flow_kw = 0,
        last_settled_at = excluded.last_settled_at,
        updated_at = excluded.updated_at`)
      .run(id, provinceId, localityId, unitCode, name, Number(energyCapacityKwh),
        Number(energyStoredKwh), Number(maxOutputKw), Number(maxChargeKw),
        Number(efficiencyPercent), status, timestamp, timestamp);

    const delta = Number(energyStoredKwh) - previousEnergy;
    if (Math.abs(delta) > 0.000001) {
      db.prepare(`INSERT INTO power_storage_events
        (id, idempotency_key, storage_unit_id, province_id, locality_id,
         event_type, quantity_kwh, energy_after_kwh, reason, created_at)
        VALUES (?, ?, ?, ?, ?, 'admin_adjustment', ?, ?, ?, ?)`)
        .run(randomUUID(), "storage-admin-adjust:" + id + ":" + randomUUID(),
          id, provinceId, localityId, Math.abs(delta), Number(energyStoredKwh),
          String(request.body?.status ? "Ajuste administrativo de estado y carga." : "Configuración inicial o ajuste administrativo."),
          timestamp);
    }
  })();

  const circuits = db.prepare("SELECT locality_id FROM locality_power_circuits WHERE province_id = ?")
    .all(provinceId) as { locality_id: string }[];
  for (const circuit of circuits) syncLocalityPowerState(provinceId, circuit.locality_id);
  const saved = db.prepare("SELECT * FROM power_storage_units WHERE id = ?")
    .get(id) as PowerStorageRow;
  audit(null, "power_grid.storage_unit_updated", {
    storageUnitId: id, provinceId, localityId, unitCode,
    energyCapacityKwh, energyStoredKwh, maxOutputKw, maxChargeKw, efficiencyPercent, status
  });
  return {
    ok: true, storageUnit: {
      id: saved.id,
      code: saved.unit_code,
      name: saved.name,
      localityId: saved.locality_id,
      capacityKwh: saved.energy_capacity_kwh,
      storedKwh: saved.energy_stored_kwh,
      energyPercent: Math.round(saved.energy_stored_kwh / saved.energy_capacity_kwh * 10000) / 100,
      maxOutputKw: saved.max_output_kw,
      maxChargeKw: saved.max_charge_kw,
      efficiencyPercent: saved.efficiency_percent,
      status: saved.status,
      currentFlowKw: saved.last_flow_kw
    },
    updatedAt: timestamp
  };
});

app.post<{ Body: {
  provinceId?: string;
  unitCode?: string;
  localityId?: string;
  tankCapacityLiters?: number;
  fuelLiters?: number;
  consumptionLitersPerHour?: number;
  conditionWearPercentPerHour?: number;
  idempotencyKey?: string;
} }>("/api/admin/power-grid/generation-fuel-profile", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de combustible de generadores no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const unitCode = String(request.body?.unitCode ?? "").trim().toUpperCase();
  const localityId = String(request.body?.localityId ?? "").trim();
  const tankCapacityLiters = request.body?.tankCapacityLiters;
  const fuelLiters = request.body?.fuelLiters ?? 0;
  const consumptionLitersPerHour = request.body?.consumptionLitersPerHour;
  const requestedConditionWearPercentPerHour = request.body?.conditionWearPercentPerHour;
  const idempotencyKey = String(request.body?.idempotencyKey ?? "").trim();
  const { findLocality } = await import("./world-data.js");

  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  if (!/^[A-Z0-9-]{2,24}$/.test(unitCode))
    return reply.code(400).send({ error: "El código de unidad no es válido." });
  if (!Number.isSafeInteger(tankCapacityLiters) || Number(tankCapacityLiters) < 1
    || Number(tankCapacityLiters) > 1_000_000)
    return reply.code(400).send({ error: "La capacidad del tanque debe ser un entero entre 1 y 1.000.000 litros." });
  if (!Number.isSafeInteger(fuelLiters) || Number(fuelLiters) < 0 || Number(fuelLiters) > 100_000)
    return reply.code(400).send({ error: "La cantidad de combustible debe ser un entero entre 0 y 100.000 litros." });
  if (!Number.isFinite(consumptionLitersPerHour) || Number(consumptionLitersPerHour) < 0
    || Number(consumptionLitersPerHour) > 100_000)
    return reply.code(400).send({ error: "El consumo por hora debe estar entre 0 y 100.000 litros." });
  if (Number(fuelLiters) > 0 && (idempotencyKey.length < 8 || idempotencyKey.length > 120))
    return reply.code(400).send({ error: "La clave idempotente es obligatoria al repostar." });

  const unit = db.prepare(`SELECT id, province_id, unit_code FROM power_generation_units
    WHERE province_id = ? AND unit_code = ?`)
    .get(provinceId, unitCode) as { id: string; province_id: string; unit_code: string } | undefined;
  if (!unit) return reply.code(404).send({ error: "No existe esa unidad generadora en la provincia." });

  // Close the previous accounting interval before changing tank size,
  // burn rate or adding fuel; configuration edits must not erase elapsed use.
  settlePowerGenerationFuel(provinceId);
  const existing = db.prepare("SELECT * FROM power_generation_fuel_profiles WHERE unit_id = ?")
    .get(unit.id) as {
      unit_id: string; locality_id: string; tank_capacity_liters: number;
      fuel_quantity_liters: number; consumption_liters_per_hour: number;
      condition_wear_percent_per_hour: number;
    } | undefined;
  const conditionWearPercentPerHour = requestedConditionWearPercentPerHour
    ?? existing?.condition_wear_percent_per_hour ?? 0;
  if (!Number.isFinite(conditionWearPercentPerHour) || Number(conditionWearPercentPerHour) < 0
    || Number(conditionWearPercentPerHour) > 10)
    return reply.code(400).send({ error: "El desgaste horario debe estar entre 0 y 10 puntos porcentuales." });
  if (existing && existing.locality_id !== localityId)
    return reply.code(409).send({ error: "La ubicación del tanque ya está asignada y no se puede trasladar automáticamente." });
  const deliveryReservations = db.prepare(`SELECT COALESCE(SUM(quantity_liters), 0) AS total
    FROM power_fuel_delivery_orders
    WHERE generator_unit_id = ? AND status IN ('pending','in_transit','arrived')`)
    .get(unit.id) as { total: number };
  const refuelEventKey = "refuel:" + unit.id + ":" + idempotencyKey;
  if (Number(fuelLiters) > 0) {
    const replay = db.prepare("SELECT id FROM power_generation_fuel_events WHERE idempotency_key = ?")
      .get(refuelEventKey) as { id: string } | undefined;
    if (replay) {
      settlePowerGenerationFuel(provinceId);
      const current = db.prepare("SELECT tank_capacity_liters, fuel_quantity_liters, consumption_liters_per_hour FROM power_generation_fuel_profiles WHERE unit_id = ?")
        .get(unit.id) as { tank_capacity_liters: number; fuel_quantity_liters: number; consumption_liters_per_hour: number } | undefined;
      return {
        ok: true, replayed: true, unitId: unit.id, provinceId, localityId,
        fuelTank: current ? {
          capacityLiters: current.tank_capacity_liters,
          fuelLiters: current.fuel_quantity_liters,
          fuelPercent: Math.round(current.fuel_quantity_liters / current.tank_capacity_liters * 100),
          consumptionLitersPerHour: current.consumption_liters_per_hour
        } : null
      };
    }
  }

  const currentTankLiters = existing?.fuel_quantity_liters ?? 0;
  if (Number(tankCapacityLiters) < currentTankLiters + deliveryReservations.total + Number(fuelLiters))
    return reply.code(409).send({ error: "La capacidad nueva no cubre el combustible actual y las entregas ya reservadas." });

  const timestamp = now();
  try {
    db.transaction(() => {
      if (Number(fuelLiters) > 0) {
        consumePublicEnterpriseStock(
          "empresa-electrica", provinceId, localityId, "fuel", Number(fuelLiters),
          "Traslado de combustible del almacén estatal al tanque " + unitCode + ".",
          "generator-refuel:" + unit.id + ":" + idempotencyKey, null, unit.id
        );
      }

      const nextFuelLiters = (existing?.fuel_quantity_liters ?? 0) + Number(fuelLiters);
      db.prepare(`INSERT INTO power_generation_fuel_profiles
        (unit_id, province_id, locality_id, tank_capacity_liters, fuel_quantity_liters,
         consumption_liters_per_hour, condition_wear_percent_per_hour, last_settled_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(unit_id) DO UPDATE SET
          tank_capacity_liters = excluded.tank_capacity_liters,
          fuel_quantity_liters = excluded.fuel_quantity_liters,
          consumption_liters_per_hour = excluded.consumption_liters_per_hour,
          condition_wear_percent_per_hour = excluded.condition_wear_percent_per_hour,
          last_settled_at = excluded.last_settled_at,
          updated_at = excluded.updated_at`)
        .run(unit.id, provinceId, localityId, Number(tankCapacityLiters), nextFuelLiters,
          Number(consumptionLitersPerHour), Number(conditionWearPercentPerHour), timestamp, timestamp);
      db.prepare("UPDATE power_generation_units SET fuel_percent = ?, updated_at = ? WHERE id = ?")
        .run(Math.round(nextFuelLiters / Number(tankCapacityLiters) * 10000) / 100, timestamp, unit.id);

      if (Number(fuelLiters) > 0) {
        db.prepare(`INSERT INTO power_generation_fuel_events
          (id, idempotency_key, unit_id, province_id, locality_id, event_type,
           quantity_liters, remaining_liters, reason, created_at)
          VALUES (?, ?, ?, ?, ?, 'refuel', ?, ?, ?, ?)`)
          .run(randomUUID(), refuelEventKey, unit.id, provinceId, localityId,
            Number(fuelLiters), nextFuelLiters,
            "Repostaje desde el inventario de la Empresa Eléctrica.", timestamp);
      }
    })();
  } catch (error) {
    if (error instanceof Error && error.message === "PUBLIC_STOCK_INSUFFICIENT")
      return reply.code(409).send({ error: "El almacén de la Empresa Eléctrica no tiene suficiente combustible." });
    if (error instanceof Error && error.message === "PUBLIC_STOCK_CAPACITY")
      return reply.code(409).send({ error: "El almacén no puede registrar esa reposición." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo configurar o repostar el tanque del generador." });
  }

  settlePowerGenerationFuel(provinceId);
  const circuits = db.prepare("SELECT locality_id FROM locality_power_circuits WHERE province_id = ?")
    .all(provinceId) as { locality_id: string }[];
  for (const circuit of circuits) syncLocalityPowerState(provinceId, circuit.locality_id);

  const profile = db.prepare("SELECT * FROM power_generation_fuel_profiles WHERE unit_id = ?")
    .get(unit.id) as {
      tank_capacity_liters: number; fuel_quantity_liters: number;
      consumption_liters_per_hour: number; locality_id: string;
    };
  audit(null, "power_grid.generator_fuel_profile_updated", {
    unitId: unit.id, provinceId, localityId, tankCapacityLiters,
    fuelLiters, consumptionLitersPerHour
  });
  return {
    ok: true,
    replayed: false,
    unitId: unit.id,
    provinceId,
    localityId,
    fuelTank: {
      capacityLiters: profile.tank_capacity_liters,
      fuelLiters: profile.fuel_quantity_liters,
      fuelPercent: Math.round(profile.fuel_quantity_liters / profile.tank_capacity_liters * 100),
      consumptionLitersPerHour: profile.consumption_liters_per_hour,
      conditionWearPercentPerHour: Number(conditionWearPercentPerHour)
    },
    companyWarehouse: getPublicEnterpriseStockState("empresa-electrica", provinceId, localityId).fuel,
    updatedAt: timestamp
  };
});

app.post<{ Body: {
  vehicleId?: string;
  capacityLiters?: number;
  provinceId?: string;
  localityId?: string;
} }>("/api/admin/power-grid/fuel-tankers", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de cisternas no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const vehicleId = String(request.body?.vehicleId ?? "").trim();
  const capacityLiters = request.body?.capacityLiters;
  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La ubicación inicial de la cisterna no existe." });
  if (!Number.isSafeInteger(capacityLiters) || Number(capacityLiters) < 100
    || Number(capacityLiters) > 1_000_000)
    return reply.code(400).send({ error: "La capacidad debe estar entre 100 y 1.000.000 litros." });

  const vehicle = db.prepare(`SELECT id, code, name, vehicle_type, status, assigned_route_id
    FROM fleet_vehicles WHERE id = ?`)
    .get(vehicleId) as {
      id: string; code: string; name: string; vehicle_type: string;
      status: string; assigned_route_id: string | null;
    } | undefined;
  if (!vehicle) return reply.code(404).send({ error: "El vehículo indicado no existe." });
  if (vehicle.vehicle_type !== "truck" || vehicle.status !== "active" || vehicle.assigned_route_id)
    return reply.code(409).send({ error: "La cisterna debe ser un camión activo sin ruta de pasajeros asignada." });

  const existing = db.prepare("SELECT id, status FROM power_fuel_tankers WHERE vehicle_id = ?")
    .get(vehicleId) as { id: string; status: string } | undefined;
  if (existing && ["in_transit", "arrived"].includes(existing.status))
    return reply.code(409).send({ error: "No puedes modificar una cisterna que está realizando una entrega." });

  const tankerId = existing?.id ?? randomUUID();
  const timestamp = now();
  db.prepare(`INSERT INTO power_fuel_tankers
    (id, vehicle_id, capacity_liters, current_province_id, current_locality_id, status, updated_at)
    VALUES (?, ?, ?, ?, ?, 'available', ?)
    ON CONFLICT(vehicle_id) DO UPDATE SET
      capacity_liters = excluded.capacity_liters,
      current_province_id = excluded.current_province_id,
      current_locality_id = excluded.current_locality_id,
      status = 'available',
      updated_at = excluded.updated_at`)
    .run(tankerId, vehicleId, Number(capacityLiters), provinceId, localityId, timestamp);
  audit(null, "power_grid.fuel_tanker_configured", {
    tankerId, vehicleId, vehicleCode: vehicle.code, capacityLiters, provinceId, localityId
  });
  return reply.code(existing ? 200 : 201).send({
    ok: true, tankerId, vehicleId, vehicleCode: vehicle.code,
    capacityLiters: Number(capacityLiters), provinceId, localityId, status: "available",
    updatedAt: timestamp
  });
});

app.get<{ Querystring: { provinceId?: string } }>("/api/admin/power-grid/fuel-logistics", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Logística de combustible no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  processPowerFuelDeliveryArrivals();
  const provinceId = String(request.query?.provinceId ?? "").trim() || null;
  const tankers = db.prepare(`SELECT t.id, t.vehicle_id, v.code AS vehicle_code, v.name AS vehicle_name,
      t.capacity_liters, t.current_province_id, t.current_locality_id, t.status, t.updated_at
    FROM power_fuel_tankers t JOIN fleet_vehicles v ON v.id = t.vehicle_id
    WHERE (? IS NULL OR t.current_province_id = ?)
    ORDER BY v.code COLLATE NOCASE`)
    .all(provinceId, provinceId);
  const orders = db.prepare(`SELECT o.*, u.unit_code, u.name AS generator_name,
      v.code AS tanker_code, v.name AS tanker_name
    FROM power_fuel_delivery_orders o
    JOIN power_generation_units u ON u.id = o.generator_unit_id
    LEFT JOIN power_fuel_tankers t ON t.id = o.tanker_id
    LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id
    WHERE (? IS NULL OR o.origin_province_id = ? OR o.destination_province_id = ?)
    ORDER BY o.created_at DESC LIMIT 200`)
    .all(provinceId, provinceId, provinceId);
  return { tankers, orders, updatedAt: now() };
});

app.post<{ Body: {
  provinceId?: string;
  unitCode?: string;
  originProvinceId?: string;
  originLocalityId?: string;
  quantityLiters?: number;
  idempotencyKey?: string;
} }>("/api/admin/power-grid/fuel-deliveries", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Órdenes de suministro no habilitadas." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const unitCode = String(request.body?.unitCode ?? "").trim().toUpperCase();
  const originProvinceId = String(request.body?.originProvinceId ?? "").trim();
  const originLocalityId = String(request.body?.originLocalityId ?? "").trim();
  const quantityLiters = request.body?.quantityLiters;
  const idempotencyKey = String(request.body?.idempotencyKey ?? "").trim();
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(originProvinceId, originLocalityId))
    return reply.code(400).send({ error: "El almacén de origen no existe." });
  if (!/^[A-Z0-9-]{2,24}$/.test(unitCode))
    return reply.code(400).send({ error: "El código del generador no es válido." });
  if (!Number.isSafeInteger(quantityLiters) || Number(quantityLiters) < 1 || Number(quantityLiters) > 100_000)
    return reply.code(400).send({ error: "La entrega debe contener entre 1 y 100.000 litros." });
  if (idempotencyKey.length < 8 || idempotencyKey.length > 120)
    return reply.code(400).send({ error: "La clave idempotente de la orden no es válida." });

  const duplicate = db.prepare("SELECT id, status FROM power_fuel_delivery_orders WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; status: string } | undefined;
  if (duplicate) return { ok: true, replayed: true, orderId: duplicate.id, status: duplicate.status };

  settlePowerGenerationFuel(provinceId);
  const generator = db.prepare(`SELECT u.id, fp.locality_id, fp.tank_capacity_liters, fp.fuel_quantity_liters
    FROM power_generation_units u
    JOIN power_generation_fuel_profiles fp ON fp.unit_id = u.id
    WHERE u.province_id = ? AND u.unit_code = ?`)
    .get(provinceId, unitCode) as {
      id: string; locality_id: string; tank_capacity_liters: number; fuel_quantity_liters: number;
    } | undefined;
  if (!generator)
    return reply.code(404).send({ error: "El generador no existe o todavía no tiene tanque configurado." });
  const reserved = db.prepare(`SELECT COALESCE(SUM(quantity_liters), 0) AS total
    FROM power_fuel_delivery_orders
    WHERE generator_unit_id = ? AND status IN ('pending','in_transit','arrived')`)
    .get(generator.id) as { total: number };
  const freeTankCapacity = generator.tank_capacity_liters - generator.fuel_quantity_liters - reserved.total;
  if (Number(quantityLiters) > freeTankCapacity)
    return reply.code(409).send({ error: "El tanque no tiene capacidad libre suficiente para reservar esa entrega." });

  const warehouse = getPublicEnterpriseStockState("empresa-electrica", originProvinceId, originLocalityId).fuel;
  const reservedAtOrigin = db.prepare(`SELECT COALESCE(SUM(quantity_liters), 0) AS total
    FROM power_fuel_delivery_orders
    WHERE origin_province_id = ? AND origin_locality_id = ? AND status = 'pending'`)
    .get(originProvinceId, originLocalityId) as { total: number };
  if (warehouse.quantityUnits - reservedAtOrigin.total < Number(quantityLiters))
    return reply.code(409).send({ error: "El almacén no tiene combustible libre después de reservar las órdenes pendientes." });

  const id = randomUUID();
  const timestamp = now();
  db.prepare(`INSERT INTO power_fuel_delivery_orders
    (id, idempotency_key, generator_unit_id, origin_province_id, origin_locality_id,
     destination_province_id, destination_locality_id, quantity_liters, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
    .run(id, idempotencyKey, generator.id, originProvinceId, originLocalityId,
      provinceId, generator.locality_id, Number(quantityLiters), timestamp, timestamp);
  audit(null, "power_grid.fuel_delivery_order_created", {
    orderId: id, unitCode, provinceId, originProvinceId, originLocalityId, quantityLiters
  });
  return reply.code(201).send({
    ok: true, replayed: false, orderId: id, status: "pending",
    generator: { provinceId, unitCode, localityId: generator.locality_id },
    origin: { provinceId: originProvinceId, localityId: originLocalityId },
    quantityLiters: Number(quantityLiters),
    destinationFreeCapacityLiters: freeTankCapacity - Number(quantityLiters),
    createdAt: timestamp
  });
});

app.post<{ Params: { orderId: string }; Body: { tankerId?: string } }>(
  "/api/admin/power-grid/fuel-deliveries/:orderId/dispatch", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Despacho de cisternas no habilitado." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });

    const order = db.prepare("SELECT * FROM power_fuel_delivery_orders WHERE id = ?")
      .get(request.params.orderId) as {
        id: string; status: string; origin_province_id: string; origin_locality_id: string;
        destination_province_id: string; destination_locality_id: string;
        quantity_liters: number; generator_unit_id: string;
      } | undefined;
    if (!order) return reply.code(404).send({ error: "Orden de combustible no encontrada." });
    if (order.status !== "pending")
      return reply.code(409).send({ error: "Solo se pueden despachar órdenes pendientes." });
    const tankerId = String(request.body?.tankerId ?? "").trim();
    const tanker = db.prepare(`SELECT t.*, v.code, v.name, v.status AS vehicle_status,
        v.fuel_percent, v.condition_percent, v.vehicle_type, v.assigned_route_id
      FROM power_fuel_tankers t JOIN fleet_vehicles v ON v.id = t.vehicle_id
      WHERE t.id = ?`)
      .get(tankerId) as {
        id: string; vehicle_id: string; capacity_liters: number;
        current_province_id: string; current_locality_id: string; status: string;
        code: string; name: string; vehicle_status: string; fuel_percent: number;
        condition_percent: number; vehicle_type: string; assigned_route_id: string | null;
      } | undefined;
    if (!tanker) return reply.code(404).send({ error: "Cisterna no encontrada." });
    if (tanker.status !== "available" || tanker.vehicle_status !== "active"
      || tanker.vehicle_type !== "truck" || tanker.assigned_route_id)
      return reply.code(409).send({ error: "La cisterna no está disponible para transportar combustible." });
    if (tanker.current_province_id !== order.origin_province_id
      || tanker.current_locality_id !== order.origin_locality_id)
      return reply.code(409).send({ error: "La cisterna no está en el almacén de origen de la orden." });
    if (tanker.capacity_liters < order.quantity_liters)
      return reply.code(409).send({ error: "La capacidad de la cisterna es inferior a la cantidad solicitada." });

    const vehicleFuelCost = order.origin_province_id === order.destination_province_id ? 3 : 8;
    if (tanker.fuel_percent < vehicleFuelCost || tanker.condition_percent <= 0)
      return reply.code(409).send({ error: "El camión necesita combustible o mantenimiento antes de salir." });
    const warehouse = getPublicEnterpriseStockState(
      "empresa-electrica", order.origin_province_id, order.origin_locality_id
    ).fuel;
    if (warehouse.quantityUnits < order.quantity_liters)
      return reply.code(409).send({ error: "El almacén ya no tiene combustible suficiente para cargar la cisterna." });

    const departureAt = now();
    const arrivalAt = new Date(Date.now()
      + getTravelDurationSeconds(order.origin_province_id, order.destination_province_id) * 1000).toISOString();
    try {
      db.transaction(() => {
        consumePublicEnterpriseStock(
          "empresa-electrica", order.origin_province_id, order.origin_locality_id,
          "fuel", order.quantity_liters,
          "Carga de cisterna para orden " + order.id + ".",
          "fuel-delivery-origin:" + order.id, null, order.id
        );
        db.prepare(`UPDATE power_fuel_delivery_orders
          SET status = 'in_transit', tanker_id = ?, departure_at = ?, arrival_at = ?, updated_at = ?
          WHERE id = ? AND status = 'pending'`)
          .run(tanker.id, departureAt, arrivalAt, departureAt, order.id);
        db.prepare("UPDATE power_fuel_tankers SET status = 'in_transit', updated_at = ? WHERE id = ?")
          .run(departureAt, tanker.id);
        db.prepare("UPDATE fleet_vehicles SET fuel_percent = MAX(0, fuel_percent - ?), mileage = mileage + 1 WHERE id = ?")
          .run(vehicleFuelCost, tanker.vehicle_id);
      })();
    } catch (error) {
      if (error instanceof Error && error.message === "PUBLIC_STOCK_INSUFFICIENT")
        return reply.code(409).send({ error: "El almacén no tiene combustible suficiente." });
      request.log.error(error);
      return reply.code(409).send({ error: "No se pudo despachar la cisterna." });
    }
    audit(null, "power_grid.fuel_delivery_dispatched", {
      orderId: order.id, tankerId: tanker.id, vehicleId: tanker.vehicle_id,
      quantityLiters: order.quantity_liters, departureAt, arrivalAt
    });
    return reply.code(202).send({
      ok: true, orderId: order.id, status: "in_transit", tankerCode: tanker.code,
      quantityLiters: order.quantity_liters, departureAt, arrivalAt,
      durationSeconds: getTravelDurationSeconds(order.origin_province_id, order.destination_province_id)
    });
  }
);

app.post<{ Params: { orderId: string } }>(
  "/api/admin/power-grid/fuel-deliveries/:orderId/unload", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Descarga de cisternas no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    processPowerFuelDeliveryArrivals();

    const order = db.prepare("SELECT * FROM power_fuel_delivery_orders WHERE id = ?")
      .get(request.params.orderId) as {
        id: string; status: string; generator_unit_id: string;
        destination_province_id: string; destination_locality_id: string;
        quantity_liters: number; tanker_id: string | null;
      } | undefined;
    if (!order) return reply.code(404).send({ error: "Orden de combustible no encontrada." });
    if (order.status !== "arrived" || !order.tanker_id)
      return reply.code(409).send({ error: "La cisterna todavía no ha llegado o la orden no está lista para descargar." });

    settlePowerGenerationFuel(order.destination_province_id);
    const tank = db.prepare("SELECT tank_capacity_liters, fuel_quantity_liters FROM power_generation_fuel_profiles WHERE unit_id = ?")
      .get(order.generator_unit_id) as {
        tank_capacity_liters: number; fuel_quantity_liters: number;
      } | undefined;
    if (!tank) return reply.code(409).send({ error: "El generador perdió su perfil de tanque." });
    if (tank.fuel_quantity_liters + order.quantity_liters > tank.tank_capacity_liters)
      return reply.code(409).send({ error: "El tanque ya no tiene espacio suficiente para descargar la cisterna." });

    const timestamp = now();
    try {
      db.transaction(() => {
        const updated = db.prepare(`UPDATE power_generation_fuel_profiles
          SET fuel_quantity_liters = fuel_quantity_liters + ?, last_settled_at = ?, updated_at = ?
          WHERE unit_id = ? AND fuel_quantity_liters + ? <= tank_capacity_liters`)
          .run(order.quantity_liters, timestamp, timestamp, order.generator_unit_id, order.quantity_liters);
        if (updated.changes !== 1) throw new Error("GENERATOR_TANK_CAPACITY");
        const remaining = tank.fuel_quantity_liters + order.quantity_liters;
        db.prepare("UPDATE power_generation_units SET fuel_percent = ?, updated_at = ? WHERE id = ?")
          .run(Math.round(remaining / tank.tank_capacity_liters * 10000) / 100, timestamp, order.generator_unit_id);
        db.prepare(`INSERT INTO power_generation_fuel_events
          (id, idempotency_key, unit_id, province_id, locality_id, event_type,
           quantity_liters, remaining_liters, reason, created_at)
          VALUES (?, ?, ?, ?, ?, 'refuel', ?, ?, ?, ?)`)
          .run(randomUUID(), "fuel-delivery-unload:" + order.id, order.generator_unit_id,
            order.destination_province_id, order.destination_locality_id,
            order.quantity_liters, remaining, "Entrega de camión cisterna " + order.tanker_id + ".", timestamp);
        db.prepare(`UPDATE power_fuel_delivery_orders
          SET status = 'delivered', delivered_at = ?, updated_at = ?
          WHERE id = ? AND status = 'arrived'`)
          .run(timestamp, timestamp, order.id);
        db.prepare(`UPDATE power_fuel_tankers
          SET status = 'available', current_province_id = ?, current_locality_id = ?, updated_at = ?
          WHERE id = ?`)
          .run(order.destination_province_id, order.destination_locality_id, timestamp, order.tanker_id);
      })();
    } catch (error) {
      if (error instanceof Error && error.message === "GENERATOR_TANK_CAPACITY")
        return reply.code(409).send({ error: "El tanque no admite toda la entrega." });
      request.log.error(error);
      return reply.code(409).send({ error: "No se pudo descargar el combustible." });
    }

    const circuits = db.prepare("SELECT locality_id FROM locality_power_circuits WHERE province_id = ?")
      .all(order.destination_province_id) as { locality_id: string }[];
    for (const circuit of circuits)
      syncLocalityPowerState(order.destination_province_id, circuit.locality_id);
    const updatedTank = db.prepare("SELECT tank_capacity_liters, fuel_quantity_liters, consumption_liters_per_hour FROM power_generation_fuel_profiles WHERE unit_id = ?")
      .get(order.generator_unit_id) as {
        tank_capacity_liters: number; fuel_quantity_liters: number; consumption_liters_per_hour: number;
      };
    audit(null, "power_grid.fuel_delivery_unloaded", {
      orderId: order.id, tankerId: order.tanker_id, quantityLiters: order.quantity_liters
    });
    return {
      ok: true, orderId: order.id, status: "delivered",
      fuelTank: {
        capacityLiters: updatedTank.tank_capacity_liters,
        fuelLiters: updatedTank.fuel_quantity_liters,
        fuelPercent: Math.round(updatedTank.fuel_quantity_liters / updatedTank.tank_capacity_liters * 100),
        consumptionLitersPerHour: updatedTank.consumption_liters_per_hour
      },
      updatedAt: timestamp
    };
  }
);

app.post<{ Params: { orderId: string } }>(
  "/api/admin/power-grid/fuel-deliveries/:orderId/cancel", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Cancelación de órdenes no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const changed = db.prepare(`UPDATE power_fuel_delivery_orders
      SET status = 'cancelled', updated_at = ?
      WHERE id = ? AND status = 'pending'`)
      .run(now(), request.params.orderId);
    if (changed.changes !== 1)
      return reply.code(409).send({ error: "Solo se pueden cancelar órdenes pendientes." });
    audit(null, "power_grid.fuel_delivery_cancelled", { orderId: request.params.orderId });
    return { ok: true, orderId: request.params.orderId, status: "cancelled" };
  }
);

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  sourceName?: string;
  sourceCapacityM3PerDay?: number;
  dailyDemandM3?: number;
  storageCapacityM3?: number;
  initialStoredVolumeM3?: number;
  pumpPowerKw?: number;
  backupPowerKw?: number;
  energyKwhPerM3?: number;
  networkConditionPercent?: number;
  notes?: string;
} }>("/api/admin/water/locality", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de agua no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const sourceName = String(request.body?.sourceName ?? "Fuente local").trim().slice(0, 80);
  const sourceCapacityM3PerDay = request.body?.sourceCapacityM3PerDay;
  const dailyDemandM3 = request.body?.dailyDemandM3;
  const storageCapacityM3 = request.body?.storageCapacityM3;
  const initialStoredVolumeM3 = request.body?.initialStoredVolumeM3;
  const pumpPowerKw = request.body?.pumpPowerKw;
  const backupPowerKw = request.body?.backupPowerKw ?? 0;
  const energyKwhPerM3 = request.body?.energyKwhPerM3;
  const networkConditionPercent = request.body?.networkConditionPercent ?? 100;
  const notes = String(request.body?.notes ?? "").trim().slice(0, 240);
  const { findLocality } = await import("./world-data.js");

  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  if (sourceName.length < 3)
    return reply.code(400).send({ error: "El nombre de la fuente de agua debe tener al menos 3 caracteres." });
  for (const [label, value, max] of [
    ["capacidad de la fuente", sourceCapacityM3PerDay, 10_000_000],
    ["demanda diaria", dailyDemandM3, 10_000_000],
    ["capacidad de almacenamiento", storageCapacityM3, 10_000_000],
    ["potencia de bombeo", pumpPowerKw, 1_000_000],
    ["potencia de respaldo", backupPowerKw, 1_000_000],
    ["energía por metro cúbico", energyKwhPerM3, 100_000],
    ["condición de la red", networkConditionPercent, 100]
  ] as const) {
    if (!Number.isFinite(value) || Number(value) < 0 || Number(value) > max)
      return reply.code(400).send({ error: "El valor de " + label + " no es válido." });
  }
  if (Number(energyKwhPerM3) <= 0)
    return reply.code(400).send({ error: "La energía por metro cúbico debe ser mayor que cero." });
  if (initialStoredVolumeM3 !== undefined
    && (!Number.isFinite(initialStoredVolumeM3) || Number(initialStoredVolumeM3) < 0
      || Number(initialStoredVolumeM3) > Number(storageCapacityM3)))
    return reply.code(400).send({ error: "El volumen inicial debe estar dentro de la capacidad del depósito." });

  const existing = db.prepare(`SELECT stored_volume_m3 FROM locality_water_infrastructure
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as { stored_volume_m3: number } | undefined;
  if (existing) getLocalityWaterSnapshot(provinceId, localityId);
  const settledExisting = existing
    ? db.prepare(`SELECT stored_volume_m3 FROM locality_water_infrastructure
        WHERE province_id = ? AND locality_id = ?`)
        .get(provinceId, localityId) as { stored_volume_m3: number }
    : undefined;
  const storedVolumeM3 = initialStoredVolumeM3 === undefined
    ? (settledExisting?.stored_volume_m3 ?? 0)
    : Number(initialStoredVolumeM3);
  if (storedVolumeM3 > Number(storageCapacityM3))
    return reply.code(409).send({ error: "El volumen actual supera la nueva capacidad del depósito." });

  const timestamp = now();
  db.prepare(`INSERT INTO locality_water_infrastructure
    (province_id, locality_id, source_name, source_capacity_m3_day, daily_demand_m3,
     storage_capacity_m3, stored_volume_m3, pump_power_kw, backup_power_kw,
     energy_kwh_per_m3, network_condition_percent, last_status, last_settled_at, updated_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unconfigured', ?, ?, ?)
    ON CONFLICT(province_id, locality_id) DO UPDATE SET
      source_name = excluded.source_name,
      source_capacity_m3_day = excluded.source_capacity_m3_day,
      daily_demand_m3 = excluded.daily_demand_m3,
      storage_capacity_m3 = excluded.storage_capacity_m3,
      stored_volume_m3 = excluded.stored_volume_m3,
      pump_power_kw = excluded.pump_power_kw,
      backup_power_kw = excluded.backup_power_kw,
      energy_kwh_per_m3 = excluded.energy_kwh_per_m3,
      network_condition_percent = excluded.network_condition_percent,
      last_settled_at = excluded.last_settled_at,
      updated_at = excluded.updated_at,
      notes = excluded.notes`)
    .run(provinceId, localityId, sourceName, Number(sourceCapacityM3PerDay),
      Number(dailyDemandM3), Number(storageCapacityM3), storedVolumeM3,
      Number(pumpPowerKw), Number(backupPowerKw), Number(energyKwhPerM3),
      Number(networkConditionPercent), timestamp, timestamp, notes);
  const state = getLocalityWaterSnapshot(provinceId, localityId);
  audit(null, "water.locality_configured", {
    provinceId, localityId, sourceName, sourceCapacityM3PerDay,
    dailyDemandM3, storageCapacityM3, pumpPowerKw, backupPowerKw
  });
  return { ok: true, water: state, updatedAt: timestamp };
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  neighborhood?: string;
  pipeConditionPercent?: number;
  valveOpen?: boolean;
  notes?: string;
} }>("/api/admin/water/sector", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de sectores de agua no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const neighborhood = String(request.body?.neighborhood ?? "").trim().replace(/\s+/g, " ");
  const requestedPipeConditionPercent = request.body?.pipeConditionPercent;
  const requestedValveOpen = request.body?.valveOpen;
  const notes = String(request.body?.notes ?? "").trim().slice(0, 240);
  const { findLocality } = await import("./world-data.js");

  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  if (neighborhood.length < 2 || neighborhood.length > 50 || /[<>\u0000-\u001f]/.test(neighborhood))
    return reply.code(400).send({ error: "El barrio o reparto debe tener entre 2 y 50 caracteres." });
  if (requestedPipeConditionPercent !== undefined
    && (!Number.isFinite(requestedPipeConditionPercent)
      || Number(requestedPipeConditionPercent) < 0 || Number(requestedPipeConditionPercent) > 100))
    return reply.code(400).send({ error: "La condición de las tuberías debe estar entre 0 y 100." });
  if (requestedValveOpen !== undefined && typeof requestedValveOpen !== "boolean")
    return reply.code(400).send({ error: "valveOpen debe ser booleano." });
  const waterNetwork = db.prepare(`SELECT 1 FROM locality_water_infrastructure
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId);
  if (!waterNetwork)
    return reply.code(409).send({ error: "Primero configura el acueducto principal de la localidad." });

  const existingSector = db.prepare(`SELECT pipe_condition_percent, valve_open
    FROM locality_water_sectors
    WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
    .get(provinceId, localityId, neighborhood) as {
      pipe_condition_percent: number; valve_open: number;
    } | undefined;
  const pipeConditionPercent = requestedPipeConditionPercent
    ?? existingSector?.pipe_condition_percent ?? 100;
  const valveOpen = requestedValveOpen ?? (existingSector ? Boolean(existingSector.valve_open) : true);
  const timestamp = now();
  db.prepare(`INSERT INTO locality_water_sectors
    (province_id, locality_id, neighborhood, pipe_condition_percent,
     valve_open, last_status, last_pressure_percent, updated_at, notes)
    VALUES (?, ?, ?, ?, ?, 'unconfigured', 0, ?, ?)
    ON CONFLICT(province_id, locality_id, neighborhood) DO UPDATE SET
      pipe_condition_percent = excluded.pipe_condition_percent,
      valve_open = excluded.valve_open,
      updated_at = excluded.updated_at,
      notes = excluded.notes`)
    .run(provinceId, localityId, neighborhood, Number(pipeConditionPercent),
      valveOpen ? 1 : 0, timestamp, notes);

  const sector = getWaterSectorSnapshot(provinceId, localityId, neighborhood);
  audit(null, "water.sector_configured", {
    provinceId, localityId, neighborhood, pipeConditionPercent, valveOpen
  });
  return { ok: true, sector, updatedAt: timestamp };
});

app.post<{ Body: {
  provinceId?: string;
  localityId?: string;
  neighborhood?: string;
  failureType?: string;
  severity?: string;
  reason?: string;
  pipeDamagePercent?: number;
  requiredWork?: number;
  fuelUnitsPerWork?: number;
  sparePartsUnitsPerWork?: number;
  pipeSegmentId?: string;
} }>("/api/admin/water/failure", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de averías de acueducto no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });

  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const neighborhood = String(request.body?.neighborhood ?? "").trim().replace(/\s+/g, " ");
  const failureType = String(request.body?.failureType ?? "pipe_break");
  const severity = String(request.body?.severity ?? "major");
  const reason = String(request.body?.reason ?? "").trim().slice(0, 240);
  const defaults = severity === "critical"
    ? { damage: 65, work: 8 }
    : severity === "major"
      ? { damage: 40, work: 5 }
      : { damage: 15, work: 2 };
  const pipeDamagePercent = request.body?.pipeDamagePercent ?? defaults.damage;
  const requiredWork = request.body?.requiredWork ?? defaults.work;
  const fuelUnitsPerWork = request.body?.fuelUnitsPerWork ?? 2;
  const sparePartsUnitsPerWork = request.body?.sparePartsUnitsPerWork ?? 2;
  const { findLocality } = await import("./world-data.js");

  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  if (!["pipe_break", "valve_failure", "pump_failure", "source_failure"].includes(failureType))
    return reply.code(400).send({ error: "El tipo de avería de agua no es válido." });
  if (!["minor", "major", "critical"].includes(severity))
    return reply.code(400).send({ error: "La gravedad de la avería no es válida." });
  if (reason.length < 8)
    return reply.code(400).send({ error: "Describe brevemente la avería del acueducto." });
  const isSectorFailure = failureType === "pipe_break" || failureType === "valve_failure";
  const pipeSegmentId = String(request.body?.pipeSegmentId ?? "").trim();
  if (pipeSegmentId && !isSectorFailure)
    return reply.code(400).send({ error: "pipeSegmentId solo se admite para roturas o fallos de válvula." });
  if (isSectorFailure && !pipeSegmentId && (neighborhood.length < 2 || neighborhood.length > 50))
    return reply.code(400).send({ error: "Indica el tramo o el barrio afectado." });
  if (!Number.isFinite(pipeDamagePercent) || Number(pipeDamagePercent) < 0 || Number(pipeDamagePercent) > 100
    || !Number.isSafeInteger(requiredWork) || Number(requiredWork) < 1 || Number(requiredWork) > 100
    || !Number.isSafeInteger(fuelUnitsPerWork) || Number(fuelUnitsPerWork) < 0 || Number(fuelUnitsPerWork) > 1000
    || !Number.isSafeInteger(sparePartsUnitsPerWork) || Number(sparePartsUnitsPerWork) < 0 || Number(sparePartsUnitsPerWork) > 100)
    return reply.code(400).send({ error: "Los daños, puntos de reparación o materiales no son válidos." });

  try {
    const failure = db.transaction(() => createLocalityWaterIncident({
      provinceId,
      localityId,
      neighborhood: isSectorFailure && !pipeSegmentId ? neighborhood : "",
      pipeSegmentId: pipeSegmentId || null,
      failureType: failureType as LocalityWaterFailureType,
      severity: severity as LocalityWaterFailureSeverity,
      reason,
      pipeDamagePercent: Number(pipeDamagePercent),
      requiredWork: Number(requiredWork),
      fuelUnitsPerWork: Number(fuelUnitsPerWork),
      sparePartsUnitsPerWork: Number(sparePartsUnitsPerWork)
    }))();
    if (!failure.created)
      return reply.code(409).send({
        error: "Ese tramo o equipo ya tiene una avería pendiente de reparación.",
        incidentId: failure.incidentId,
        orderId: failure.orderId
      });

    notifyWaterIncidentCharacters(failure.incidentId, "outage", reason, now());
    const water = isSectorFailure && !pipeSegmentId
      ? getWaterSectorSnapshot(provinceId, localityId, neighborhood)
      : getLocalityWaterSnapshot(provinceId, localityId);
    const publicOperations = syncPublicEnterpriseOperations(provinceId, localityId)
      .map((company) => ({
        companyId: company.id,
        operatingPercent: company.operation?.operatingPercent ?? null,
        status: company.operation?.status ?? null
      }));
    return reply.code(201).send({
      ok: true,
      ...failure,
      provinceId,
      localityId,
      water,
      publicOperations,
      updatedAt: now()
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "WATER_PIPE_SEGMENT_NOT_FOUND") return reply.code(404).send({ error: "No existe ese tramo en la localidad indicada." });
    if (message === "WATER_PIPE_SEGMENT_ALREADY_ISOLATED") return reply.code(409).send({ error: "Ese tramo ya está fuera de servicio." });
    if (message === "WATER_SECTOR_NOT_CONFIGURED")
      return reply.code(409).send({ error: "Primero configura ese barrio como sector de agua." });
    if (message === "WATER_SECTOR_ALREADY_ISOLATED")
      return reply.code(409).send({ error: "La válvula de ese sector ya está cerrada." });
    if (message === "WATER_PUMP_ALREADY_STOPPED")
      return reply.code(409).send({ error: "La estación de bombeo ya está fuera de servicio." });
    if (message === "WATER_SOURCE_ALREADY_STOPPED")
      return reply.code(409).send({ error: "La fuente de agua ya está interrumpida." });
    if (message === "WATER_NETWORK_NOT_CONFIGURED")
      return reply.code(409).send({ error: "Primero configura el acueducto de la localidad." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar la avería del acueducto." });
  }
});

app.get<{ Querystring: { provinceId?: string } }>("/api/admin/water/state", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Consulta de agua no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const provinceId = String(request.query?.provinceId ?? "").trim();
  const { PROVINCES } = await import("./world-data.js");
  const province = PROVINCES.find((entry) => entry.id === provinceId);
  if (!province) return reply.code(400).send({ error: "La provincia indicada no existe." });
  const rows = db.prepare(`SELECT locality_id FROM locality_water_infrastructure
    WHERE province_id = ? ORDER BY locality_id`)
    .all(provinceId) as { locality_id: string }[];
  const localities = rows.map((row) => {
    const base = getLocalityWaterSnapshot(provinceId, row.locality_id);
    const sectors = db.prepare(`SELECT neighborhood FROM locality_water_sectors
      WHERE province_id = ? AND locality_id = ? ORDER BY neighborhood COLLATE NOCASE`)
      .all(provinceId, row.locality_id) as { neighborhood: string }[];
    const sectorStates = sectors.map((sector) =>
      getWaterSectorSnapshot(provinceId, row.locality_id, sector.neighborhood, base)
    );
    const combinedBase = applyWaterDistributionSummaryToLocalitySnapshot(
      provinceId, row.locality_id, getLocalityWaterSnapshot(provinceId, row.locality_id)
    );
    const incidents = db.prepare(`SELECT id, neighborhood, asset_key, failure_type, severity,
        reason, required_work, status, maintenance_order_id, created_at, resolved_at
      FROM locality_water_incidents
      WHERE province_id = ? AND locality_id = ?
      ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC LIMIT 30`)
      .all(provinceId, row.locality_id);
    return { ...combinedBase, sectors: sectorStates, incidents };
  });
  return {
    province: { id: province.id, name: province.name },
    localities,
    updatedAt: now()
  };
});

app.get<{ Querystring: { provinceId?: string } }>("/api/admin/water/meters", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Consulta de contadores de agua no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const provinceId = String(request.query?.provinceId ?? "").trim();
  const rows = db.prepare(`SELECT m.character_id, m.residence_id, m.daily_allocation_m3,
      m.cumulative_consumption_m3, m.last_period_consumption_m3, m.last_reading_at,
      r.province_id, r.locality_id, r.neighborhood, r.street_name,
      r.street_number, r.building_name, r.apartment, r.water_connected,
      c.display_name
    FROM housing_water_meters m
    JOIN housing_residences r ON r.id = m.residence_id
    JOIN characters c ON c.id = m.character_id
    WHERE (? = '' OR r.province_id = ?)
    ORDER BY r.province_id, r.locality_id, c.display_name COLLATE NOCASE
    LIMIT 1000`)
    .all(provinceId, provinceId) as {
      character_id: string; residence_id: string; daily_allocation_m3: number;
      cumulative_consumption_m3: number; last_period_consumption_m3: number;
      last_reading_at: string; province_id: string; locality_id: string;
      neighborhood: string; street_name: string; street_number: string;
      building_name: string; apartment: string; water_connected: number; display_name: string;
    }[];
  return {
    meters: rows.map((row) => ({
      characterId: row.character_id,
      residenceId: row.residence_id,
      displayName: row.display_name,
      provinceId: row.province_id,
      localityId: row.locality_id,
      address: [row.neighborhood, row.street_name, row.street_number, row.building_name,
        row.apartment ? "Apto. " + row.apartment : ""].filter(Boolean).join(", "),
      connected: Boolean(row.water_connected),
      dailyAllocationM3: row.daily_allocation_m3,
      cumulativeConsumptionM3: row.cumulative_consumption_m3,
      lastPeriodConsumptionM3: row.last_period_consumption_m3,
      lastReadingAt: row.last_reading_at
    })),
    updatedAt: now()
  };
});

app.post<{ Body: { characterId?: string; dailyAllocationM3?: number } }>(
  "/api/admin/water/household-meter", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Configuración de contadores no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const characterId = String(request.body?.characterId ?? "").trim();
    const dailyAllocationM3 = request.body?.dailyAllocationM3;
    if (!characterId)
      return reply.code(400).send({ error: "Debes indicar el ciudadano propietario del contador." });
    if (!Number.isFinite(dailyAllocationM3) || Number(dailyAllocationM3) < 0
      || Number(dailyAllocationM3) > 20)
      return reply.code(400).send({ error: "La asignación diaria debe estar entre 0 y 20 m³." });
    const residence = db.prepare(`SELECT id, province_id, locality_id, neighborhood
      FROM housing_residences WHERE character_id = ?`)
      .get(characterId) as {
        id: string; province_id: string; locality_id: string; neighborhood: string;
      } | undefined;
    if (!residence) return reply.code(404).send({ error: "No se encontró la vivienda del ciudadano." });
    const network = getWaterSectorSnapshot(
      residence.province_id, residence.locality_id, residence.neighborhood
    );
    settleHouseholdWaterMeter(characterId, network);
    const timestamp = now();
    db.prepare(`UPDATE housing_water_meters
      SET daily_allocation_m3 = ?, updated_at = ?
      WHERE residence_id = ?`)
      .run(Number(dailyAllocationM3), timestamp, residence.id);
    const currentMeter = settleHouseholdWaterMeter(
      characterId, getWaterSectorSnapshot(
        residence.province_id, residence.locality_id, residence.neighborhood
      )
    );
    audit(null, "water.household_meter_updated", { characterId, residenceId: residence.id, dailyAllocationM3 });
    return { ok: true, meter: currentMeter, updatedAt: timestamp };
  }
);

app.post<{ Body: { characterId?: string; connected?: boolean } }>(
  "/api/admin/water/residence-connection", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Gestión de acometidas no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const characterId = String(request.body?.characterId ?? "").trim();
    const connected = request.body?.connected;
    if (!characterId || typeof connected !== "boolean")
      return reply.code(400).send({ error: "Debes indicar un ciudadano y connected como booleano." });
    const residence = db.prepare(`SELECT id, province_id, locality_id, neighborhood, water_connected
      FROM housing_residences WHERE character_id = ?`)
      .get(characterId) as {
        id: string; province_id: string; locality_id: string; neighborhood: string; water_connected: number;
      } | undefined;
    if (!residence) return reply.code(404).send({ error: "No se encontró la vivienda del ciudadano." });
    const network = getWaterSectorSnapshot(
      residence.province_id, residence.locality_id, residence.neighborhood
    );
    const meterBeforeChange = settleHouseholdWaterMeter(characterId, network);
    const timestamp = now();
    db.prepare("UPDATE housing_residences SET water_connected = ?, updated_at = ? WHERE id = ?")
      .run(connected ? 1 : 0, timestamp, residence.id);
    const meter = settleHouseholdWaterMeter(
      characterId, getWaterSectorSnapshot(
        residence.province_id, residence.locality_id, residence.neighborhood
      )
    );
    audit(null, "water.residence_connection_updated", {
      characterId, residenceId: residence.id,
      previousConnected: Boolean(residence.water_connected), connected
    });
    return {
      ok: true, characterId, connected,
      previousMeter: meterBeforeChange,
      meter,
      updatedAt: timestamp
    };
  }
);

app.get("/api/world/water", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character)
    return reply.code(401).send({ error: "Inicia sesión para consultar el agua de tu localidad." });
  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  const residence = db.prepare(`SELECT province_id, locality_id, neighborhood, water_connected
    FROM housing_residences WHERE character_id = ?`)
    .get(session.character.id) as {
      province_id: string; locality_id: string; neighborhood: string; water_connected: number;
    } | undefined;
  const waterProvinceId = residence?.province_id ?? character.province_id;
  const waterLocalityId = residence?.locality_id ?? character.locality_id;
  const place = (await import("./world-data.js")).findLocality(waterProvinceId, waterLocalityId);
  const currentPlace = (await import("./world-data.js")).findLocality(character.province_id, character.locality_id);
  const network = residence
    ? getWaterSectorSnapshot(waterProvinceId, waterLocalityId, residence.neighborhood)
    : getLocalityWaterSnapshot(waterProvinceId, waterLocalityId);
  const householdMeter = settleHouseholdWaterMeter(session.character.id, network);
  const residenceConnected = Boolean(residence?.water_connected);
  return {
    location: {
      provinceId: waterProvinceId,
      provinceName: place?.province.name ?? waterProvinceId,
      localityId: waterLocalityId,
      localityName: place?.locality.name ?? waterLocalityId
    },
    currentLocation: {
      provinceId: character.province_id,
      provinceName: currentPlace?.province.name ?? character.province_id,
      localityId: character.locality_id,
      localityName: currentPlace?.locality.name ?? character.locality_id
    },
    inTransit: travel.status === "in_transit",
    residenceConnected,
    waterAvailable: network.configured ? Boolean(network.waterAvailable) && residenceConnected : null,
    network,
    householdMeter,
    updatedAt: now()
  };
});

app.post("/api/world/location", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  return reply.code(410).send({
    error: "Los cambios directos de ubicación están deshabilitados. Utiliza el sistema de viajes para desplazarte."
  });
});



type LocalityInfrastructureRow = {
  province_id: string;
  locality_id: string;
  electricity_available: number;
  mobile_network_available: number;
  outage_reason: string;
  updated_at: string;
};

type LocalityNotificationCategory = "electricity" | "mobile_network";
type PlayerNotificationCategory = LocalityNotificationCategory | "water";
type LocalityNotificationState = "outage" | "restored";

function notifyDeviceEvent(
  characterId: string,
  category: "communications" | "business",
  type: string,
  title: string,
  body: string,
  sourceId: string,
  createdAt = now()
) {
  db.prepare(`INSERT OR IGNORE INTO player_device_notifications
    (id, character_id, category, type, title, body, source_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), characterId, category, type, title, body, sourceId, createdAt);
}

function notifyLocalityCharacters(
  provinceId: string,
  localityId: string,
  category: LocalityNotificationCategory,
  state: LocalityNotificationState,
  reason: string,
  createdAt: string
) {
  const recipients = db.prepare(
    "SELECT id FROM characters WHERE province_id = ? AND locality_id = ?"
  ).all(provinceId, localityId) as { id: string }[];
  const serviceName = category === "electricity" ? "electricidad" : "internet móvil";
  const title = state === "outage"
    ? (category === "electricity" ? "Apagón en tu localidad" : "Interrupción de internet móvil")
    : (category === "electricity" ? "Electricidad restablecida" : "Internet móvil restablecido");
  const body = state === "outage"
    ? (reason || `El servicio de ${serviceName} está interrumpido.`)
    : `El servicio de ${serviceName} ya está disponible en tu localidad.`;
  const insert = db.prepare(`INSERT INTO player_notifications
    (id, character_id, category, type, title, body, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const recipient of recipients) {
    insert.run(
      randomUUID(),
      recipient.id,
      category,
      state === "outage" ? "service_outage" : "service_restored",
      title,
      body,
      createdAt
    );
  }
}


function notifyWaterIncidentCharacters(
  incidentId: string,
  state: "outage" | "restored",
  reason: string,
  createdAt: string
) {
  const incident = db.prepare(`SELECT province_id, locality_id, neighborhood, failure_type,
      pipe_segment_id, previous_segment_condition_percent, previous_segment_valve_open,
      previous_segment_active
    FROM locality_water_incidents WHERE id = ?`)
    .get(incidentId) as {
      province_id: string; locality_id: string; neighborhood: string;
      failure_type: LocalityWaterFailureType; pipe_segment_id: string | null;
      previous_segment_condition_percent: number | null;
      previous_segment_valve_open: number | null; previous_segment_active: number | null;
    } | undefined;
  if (!incident) return 0;

  let affectedNeighborhoods: string[] | null = null;
  if (incident.neighborhood) {
    affectedNeighborhoods = [incident.neighborhood];
  } else if (incident.pipe_segment_id) {
    const sectors = db.prepare(`SELECT neighborhood FROM locality_water_sectors
      WHERE province_id = ? AND locality_id = ?`)
      .all(incident.province_id, incident.locality_id) as { neighborhood: string }[];
    const pipeRows = db.prepare(`SELECT id, from_node, to_node, capacity_m3_hour,
        condition_percent, leakage_percent, valve_open, active
      FROM locality_water_pipe_segments WHERE province_id = ? AND locality_id = ?`)
      .all(incident.province_id, incident.locality_id) as {
        id: string; from_node: string; to_node: string; capacity_m3_hour: number;
        condition_percent: number; leakage_percent: number; valve_open: number; active: number;
      }[];
    // Reconstruct the outage topology even when this function runs after repair.
    // The incident's saved pre-failure state defines the counterfactual restored route.
    const disabledSegments = pipeRows.map(pipe => ({
      id: pipe.id, fromNode: pipe.from_node, toNode: pipe.to_node,
      capacityM3PerHour: pipe.capacity_m3_hour, conditionPercent: pipe.condition_percent,
      leakagePercent: pipe.leakage_percent, valveOpen: Boolean(pipe.valve_open),
      active: pipe.id === incident.pipe_segment_id ? false : Boolean(pipe.active)
    }));
    const restoredSegments = disabledSegments.map(segment => segment.id === incident.pipe_segment_id
      ? {
          ...segment,
          conditionPercent: incident.previous_segment_condition_percent ?? segment.conditionPercent,
          valveOpen: incident.previous_segment_valve_open === null
            ? segment.valveOpen : Boolean(incident.previous_segment_valve_open),
          active: incident.previous_segment_active === null
            ? segment.active : Boolean(incident.previous_segment_active)
        }
      : segment);
    affectedNeighborhoods = sectors.filter(sector => {
      const destinationNode = "neighborhood:" + sector.neighborhood.toLocaleLowerCase("es");
      const currentlyReachable = routeWaterThroughSegments({
        sourceNode: "source", destinationNode, requestedM3: 1, elapsedHours: 1,
        segments: disabledSegments
      }).reachable;
      const reachableAfterRepair = routeWaterThroughSegments({
        sourceNode: "source", destinationNode, requestedM3: 1, elapsedHours: 1,
        segments: restoredSegments
      }).reachable;
      return reachableAfterRepair && !currentlyReachable;
    }).map(sector => sector.neighborhood);
  }

  let recipients: { id: string }[] = [];
  if (affectedNeighborhoods === null) {
    recipients = db.prepare("SELECT id FROM characters WHERE province_id = ? AND locality_id = ?")
      .all(incident.province_id, incident.locality_id) as { id: string }[];
  } else if (affectedNeighborhoods.length) {
    const findResidents = db.prepare(`SELECT DISTINCT c.id
      FROM characters c JOIN housing_residences r ON r.character_id = c.id
      WHERE c.province_id = ? AND c.locality_id = ?
        AND r.province_id = ? AND r.locality_id = ?
        AND r.neighborhood = ? COLLATE NOCASE`);
    const seen = new Set<string>();
    for (const neighborhood of affectedNeighborhoods) {
      const residents = findResidents.all(
        incident.province_id, incident.locality_id,
        incident.province_id, incident.locality_id, neighborhood
      ) as { id: string }[];
      for (const resident of residents) seen.add(resident.id);
    }
    recipients = [...seen].map(id => ({ id }));
  }

  if (!recipients.length) return 0;
  const title = state === "outage" ? "Interrupción del agua" : "Agua restablecida";
  const scope = affectedNeighborhoods === null
    ? "en tu localidad"
    : affectedNeighborhoods.length === 1
      ? "en el barrio " + affectedNeighborhoods[0]
      : "en tu zona";
  const body = state === "outage"
    ? (reason || "El suministro de agua está interrumpido " + scope + ".")
    : "El suministro de agua ha sido restablecido " + scope + ".";
  const insert = db.prepare(`INSERT INTO player_notifications
    (id, character_id, category, type, title, body, created_at)
    VALUES (?, ?, 'water', ?, ?, ?, ?)`);
  for (const recipient of recipients) {
    insert.run(randomUUID(), recipient.id,
      state === "outage" ? "service_outage" : "service_restored",
      title, body, createdAt);
  }
  return recipients.length;
}


function settlePendingMobileNetworkRestorationNotifications() {
  const pending = db.prepare(`SELECT id FROM locality_mobile_network_site_incidents
    WHERE status = 'resolved' AND restoration_notified_at IS NULL
      AND affected_neighborhoods_json <> '[]'
    ORDER BY resolved_at ASC LIMIT 100`)
    .all() as { id: string }[];
  for (const incident of pending) {
    try {
      notifyMobileNetworkSiteIncidentCharacters(incident.id, "restored", "", now());
    } catch (error) {
      app.log.error({ error, incidentId: incident.id },
        "No se pudo notificar la recuperación de una antena móvil");
    }
  }
}

function notifyMobileNetworkSiteIncidentCharacters(
  incidentId: string,
  state: "outage" | "restored",
  reason: string,
  createdAt: string
) {
  const incident = db.prepare(`SELECT province_id, locality_id, affected_neighborhoods_json
    FROM locality_mobile_network_site_incidents WHERE id = ?`)
    .get(incidentId) as {
      province_id: string; locality_id: string; affected_neighborhoods_json: string;
    } | undefined;
  if (!incident) return 0;
  let neighborhoods: string[] = [];
  try {
    const parsed = JSON.parse(incident.affected_neighborhoods_json);
    if (Array.isArray(parsed)) neighborhoods = parsed.filter((item): item is string =>
      typeof item === "string" && item.length > 0);
  } catch {
    return 0;
  }
  if (!neighborhoods.length) return 0;

  const insert = db.prepare(`INSERT INTO player_notifications
    (id, character_id, category, type, title, body, created_at)
    VALUES (?, ?, 'mobile_network', ?, ?, ?, ?)`);
  const recipients = new Set<string>();
  for (const neighborhood of neighborhoods) {
    if (state === "restored") {
      const network = getMobileNeighborhoodQuality(incident.province_id, incident.locality_id, neighborhood);
      // Keep restoration pending until every affected neighborhood truly has service.
      if (!network?.available) return 0;
    }
    const rows = db.prepare(`SELECT DISTINCT r.character_id
      FROM housing_residences r
      JOIN characters c ON c.id = r.character_id
      WHERE r.province_id = ? AND r.locality_id = ?
        AND c.province_id = ? AND c.locality_id = ?
        AND r.neighborhood = ? COLLATE NOCASE`)
      .all(incident.province_id, incident.locality_id,
        incident.province_id, incident.locality_id, neighborhood) as { character_id: string }[];
    for (const row of rows) recipients.add(row.character_id);
  }
  const title = state === "outage" ? "Antena móvil fuera de servicio" : "Antena móvil restablecida";
  const body = state === "outage"
    ? (reason || "Una avería en una antena está afectando la cobertura móvil de tu barrio.")
    : "La cobertura móvil de tu barrio ha sido recuperada.";
  for (const characterId of recipients) {
    insert.run(randomUUID(), characterId,
      state === "outage" ? "service_outage" : "service_restored",
      title, body, createdAt);
  }
  if (state === "restored") {
    db.prepare(`UPDATE locality_mobile_network_site_incidents
      SET restoration_notified_at = ?
      WHERE id = ? AND status = 'resolved' AND restoration_notified_at IS NULL`)
      .run(createdAt, incidentId);
  }
  return recipients.size;
}

function getLocalityInfrastructure(provinceId: string, localityId: string): LocalityInfrastructureRow {
  let row = db.prepare("SELECT * FROM locality_infrastructure WHERE province_id = ? AND locality_id = ?")
    .get(provinceId, localityId) as LocalityInfrastructureRow | undefined;
  if (!row) {
    db.prepare(`INSERT OR IGNORE INTO locality_infrastructure
      (province_id, locality_id, electricity_available, mobile_network_available, outage_reason, updated_at)
      VALUES (?, ?, 1, 1, '', ?)`)
      .run(provinceId, localityId, now());
    row = db.prepare("SELECT * FROM locality_infrastructure WHERE province_id = ? AND locality_id = ?")
      .get(provinceId, localityId) as LocalityInfrastructureRow | undefined;
  }
  if (!row) throw new Error("No se pudo consultar la infraestructura de la localidad.");
  return row;
}

type LocalityWaterRow = {
  province_id: string;
  locality_id: string;
  source_name: string;
  source_capacity_m3_day: number;
  daily_demand_m3: number;
  storage_capacity_m3: number;
  stored_volume_m3: number;
  pump_power_kw: number;
  backup_power_kw: number;
  energy_kwh_per_m3: number;
  network_condition_percent: number;
  last_status: "unconfigured" | "stable" | "low_pressure" | "restricted" | "outage";
  last_settled_at: string;
  updated_at: string;
  notes: string;
};

function getLocalityWaterSnapshot(provinceId: string, localityId: string) {
  const row = db.prepare(`SELECT * FROM locality_water_infrastructure
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as LocalityWaterRow | undefined;
  if (!row) {
    return {
      configured: false,
      provinceId,
      localityId,
      waterAvailable: null,
      status: "unconfigured",
      waterPressurePercent: null,
      supplyCoveragePercent: null,
      storedVolumeM3: null,
      storageCapacityM3: null,
      dailyProductionCapacityM3: null,
      dailyDemandM3: null,
      backupActive: false,
      electricityAvailable: Boolean(getLocalityInfrastructure(provinceId, localityId).electricity_available),
      sourceName: null,
      updatedAt: null,
      events: []
    };
  }

  const timestamp = now();
  const electricity = getLocalityInfrastructure(provinceId, localityId);
  const equippedDemand = db.prepare(`SELECT COALESCE(SUM(e.daily_demand_m3), 0) AS total,
        COUNT(*) AS count
    FROM locality_water_sector_equipment e
    JOIN locality_water_sectors s
      ON s.province_id = e.province_id AND s.locality_id = e.locality_id
      AND s.neighborhood = e.neighborhood COLLATE NOCASE
    WHERE e.province_id = ? AND e.locality_id = ?`)
    .get(provinceId, localityId) as { total: number; count: number };
  const equippedSectorDemandM3Day = Math.max(0, equippedDemand.total);
  const hasEquippedSectors = equippedDemand.count > 0;
  const totalDailyDemandM3 = Math.max(row.daily_demand_m3, equippedSectorDemandM3Day);
  // Neighborhood equipment owns its configured portion of the locality demand.
  // The main network only settles the remaining, non-sectorized demand.
  const nonSectorDailyDemandM3 = Math.max(0, totalDailyDemandM3 - equippedSectorDemandM3Day);
  const settledAt = Date.parse(row.last_settled_at);
  const elapsedHours = Number.isFinite(settledAt)
    ? Math.min(168, Math.max(0, (Date.parse(timestamp) - settledAt) / 3_600_000))
    : 0;
  const shouldSettle = elapsedHours >= 30 / 3_600;
  const intervalHours = shouldSettle ? elapsedHours : 0;
  const state = advanceWaterNetwork({
    storageCapacityM3: row.storage_capacity_m3,
    storedVolumeM3: row.stored_volume_m3,
    sourceCapacityM3PerDay: row.source_capacity_m3_day,
    dailyDemandM3: nonSectorDailyDemandM3,
    pumpPowerKw: row.pump_power_kw,
    backupPowerKw: row.backup_power_kw,
    energyKwhPerM3: row.energy_kwh_per_m3,
    networkConditionPercent: row.network_condition_percent,
    electricityAvailable: Boolean(electricity.electricity_available),
    elapsedHours: intervalHours
  });

  if (shouldSettle) {
    if (hasEquippedSectors) {
      db.prepare(`UPDATE locality_water_infrastructure
        SET stored_volume_m3 = ?, last_settled_at = ?, updated_at = ?
        WHERE province_id = ? AND locality_id = ?`)
        .run(state.storedVolumeM3, timestamp, timestamp, provinceId, localityId);
    } else {
      db.prepare(`UPDATE locality_water_infrastructure
        SET stored_volume_m3 = ?, last_status = ?, last_settled_at = ?, updated_at = ?
        WHERE province_id = ? AND locality_id = ?`)
        .run(state.storedVolumeM3, state.status, timestamp, timestamp, provinceId, localityId);
    }
  } else {
    // API reads do not reset the hydraulic clock. The autonomous 30-second
    // world tick remains the normal settlement boundary.
    if (!hasEquippedSectors) {
      db.prepare(`UPDATE locality_water_infrastructure
        SET last_status = ?, updated_at = ?
        WHERE province_id = ? AND locality_id = ?`)
        .run(state.status, timestamp, provinceId, localityId);
    } else {
      db.prepare(`UPDATE locality_water_infrastructure SET updated_at = ?
        WHERE province_id = ? AND locality_id = ?`)
        .run(timestamp, provinceId, localityId);
    }
  }

  if (!hasEquippedSectors && row.last_status !== state.status) {
    const reason = state.status === "outage"
      ? "La reserva se agotó y no hay bombeo disponible."
      : state.status === "restricted" || state.status === "low_pressure"
        ? (!electricity.electricity_available && !state.backupActive
          ? "El bombeo está detenido por la falta de electricidad y la red consume la reserva."
          : "La capacidad de bombeo o el estado de las tuberías limita el suministro.")
        : "El servicio de agua recuperó presión y capacidad de suministro.";
    db.prepare(`INSERT INTO locality_water_events
      (id, province_id, locality_id, previous_status, current_status,
       pressure_percent, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), provinceId, localityId, row.last_status, state.status,
        state.waterPressurePercent, reason, timestamp);
  }

  const events = db.prepare(`SELECT previous_status, current_status, pressure_percent, reason, created_at
    FROM locality_water_events
    WHERE province_id = ? AND locality_id = ?
    ORDER BY created_at DESC LIMIT 8`)
    .all(provinceId, localityId) as {
      previous_status: string; current_status: string; pressure_percent: number;
      reason: string; created_at: string;
    }[];

  return {
    configured: true,
    provinceId,
    localityId,
    sourceName: row.source_name,
    waterAvailable: state.waterAvailable,
    status: state.status,
    waterPressurePercent: state.waterPressurePercent,
    supplyCoveragePercent: state.supplyCoveragePercent,
    storedVolumeM3: state.storedVolumeM3,
    storedVolumeBeforeM3: row.stored_volume_m3,
    storageCapacityM3: row.storage_capacity_m3,
    dailyProductionCapacityM3: state.dailyProductionCapacityM3,
    dailyDemandM3: totalDailyDemandM3,
    equippedSectorDemandM3Day,
    nonSectorDailyDemandM3,
    elapsedHoursSinceUpdate: intervalHours,
    nonSectorDemandM3SinceUpdate: nonSectorDailyDemandM3 * intervalHours / 24,
    producedM3SinceUpdate: state.producedM3,
    deliveredM3SinceUpdate: state.deliveredM3,
    unmetDemandM3SinceUpdate: state.unmetDemandM3,
    backupActive: state.backupActive,
    electricityAvailable: Boolean(electricity.electricity_available),
    networkConditionPercent: row.network_condition_percent,
    pumpPowerKw: row.pump_power_kw,
    backupPowerKw: row.backup_power_kw,
    updatedAt: timestamp,
    events: events.map((event) => ({
      previousStatus: event.previous_status,
      currentStatus: event.current_status,
      pressurePercent: event.pressure_percent,
      reason: event.reason,
      createdAt: event.created_at
    }))
  };
}

type LocalityWaterSectorRow = {
  province_id: string;
  locality_id: string;
  neighborhood: string;
  pipe_condition_percent: number;
  valve_open: number;
  last_status: "unconfigured" | "stable" | "low_pressure" | "restricted" | "outage";
  last_pressure_percent: number;
  updated_at: string;
  notes: string;
};

type HouseholdWaterNetworkState = {
  configured: boolean;
  waterAvailable: boolean | null;
  waterPressurePercent: number | null;
  supplyCoveragePercent: number | null;
  status: string;
};

function settleWaterLocalityDistribution(
  provinceId: string,
  localityId: string,
  base: {
    dailyProductionCapacityM3?: number | null;
    storedVolumeBeforeM3?: number | null;
    storedVolumeM3?: number | null;
    storageCapacityM3?: number | null;
    producedM3SinceUpdate?: number | null;
    deliveredM3SinceUpdate?: number | null;
    unmetDemandM3SinceUpdate?: number | null;
    nonSectorDemandM3SinceUpdate?: number | null;
    elapsedHoursSinceUpdate?: number | null;
  }
): Record<string, any> {
  return db.transaction(() => {
    const rows = db.prepare(`SELECT e.neighborhood, e.storage_capacity_m3, e.stored_volume_m3,
        e.local_source_capacity_m3_day, e.daily_demand_m3, e.pump_power_kw,
        e.backup_power_kw, e.energy_kwh_per_m3, e.leakage_factor_percent,
        e.distribution_priority, e.last_settled_at, s.pipe_condition_percent, s.valve_open
      FROM locality_water_sector_equipment e
      JOIN locality_water_sectors s
        ON s.province_id = e.province_id AND s.locality_id = e.locality_id
        AND s.neighborhood = e.neighborhood COLLATE NOCASE
      WHERE e.province_id = ? AND e.locality_id = ?
      ORDER BY e.neighborhood COLLATE NOCASE`)
      .all(provinceId, localityId) as {
        neighborhood: string; storage_capacity_m3: number; stored_volume_m3: number;
        local_source_capacity_m3_day: number; daily_demand_m3: number;
        pump_power_kw: number; backup_power_kw: number; energy_kwh_per_m3: number;
        leakage_factor_percent: number; distribution_priority: number; last_settled_at: string;
        pipe_condition_percent: number; valve_open: number;
      }[];
    if (!rows.length) return {};

    const timestamp = now();
    const timestampMs = Date.parse(timestamp);
    const previous = db.prepare(`SELECT last_settled_at, allocation_json
      FROM locality_water_distribution_settlements
      WHERE province_id = ? AND locality_id = ?`)
      .get(provinceId, localityId) as {
        last_settled_at: string; allocation_json: string;
      } | undefined;
    let intervalStart = previous?.last_settled_at ?? rows[0].last_settled_at;
    if (!previous) {
      const earliest = rows.map(row => Date.parse(row.last_settled_at))
        .filter(Number.isFinite).sort((a,b) => a-b)[0];
      if (Number.isFinite(earliest)) intervalStart = new Date(earliest).toISOString();
    }
    const intervalStartMs = Date.parse(intervalStart);
    const elapsedHours = Number.isFinite(intervalStartMs)
      ? Math.min(168, Math.max(0, (timestampMs - intervalStartMs) / 3_600_000))
      : 0;
    // The autonomous water scheduler runs every 30 seconds. Reuse the
    // exact persisted allocation between ticks instead of turning each API
    // read into a new micro-settlement.
    if (elapsedHours < 30 / 3_600) {
      if (!previous) return {};
      try { return JSON.parse(previous.allocation_json) as Record<string, any>; }
      catch { return {}; }
    }

    // The main reservoir has already paid for non-sector demand. The remaining
    // tank volume plus any production overflow is the only source water offered
    // to all equipped neighborhoods in this interval.
    const storedAfterMainDemandM3 = Math.max(0, Number(base.storedVolumeM3 ?? 0));
    const storedBeforeMainDemandM3 = Math.max(0, Number(base.storedVolumeBeforeM3 ?? storedAfterMainDemandM3));
    const producedM3 = Math.max(0, Number(base.producedM3SinceUpdate ?? 0));
    const mainNonSectorDeliveredM3 = Math.max(0, Number(base.deliveredM3SinceUpdate ?? 0));
    const grossRemainingAfterMainDemandM3 = Math.max(0,
      storedBeforeMainDemandM3 + producedM3 - mainNonSectorDeliveredM3);
    const sourceAvailableM3 = grossRemainingAfterMainDemandM3;

    const electricity = getLocalityInfrastructure(provinceId, localityId);
    const demands = rows.map(row => {
      const rowSettledMs = Date.parse(row.last_settled_at);
      const rowStartMs = Math.max(
        Number.isFinite(intervalStartMs) ? intervalStartMs : timestampMs,
        Number.isFinite(rowSettledMs) ? rowSettledMs : timestampMs
      );
      const sectorElapsedHours = Math.min(168,
        Math.max(0, (timestampMs - rowStartMs) / 3_600_000));
      return {
        id: row.neighborhood.toLocaleLowerCase("es"),
        node: "neighborhood:" + row.neighborhood.toLocaleLowerCase("es"),
        demandM3: row.valve_open && row.pipe_condition_percent > 0
          ? Math.max(0, row.daily_demand_m3) * sectorElapsedHours / 24 : 0,
        priority: row.distribution_priority
      };
    });

    const pipeRows = db.prepare(`SELECT id, from_node, to_node, capacity_m3_hour,
        condition_percent, leakage_percent, valve_open, active
      FROM locality_water_pipe_segments WHERE province_id = ? AND locality_id = ?`)
      .all(provinceId, localityId) as {
        id: string; from_node: string; to_node: string; capacity_m3_hour: number;
        condition_percent: number; leakage_percent: number; valve_open: number; active: number;
      }[];
    const segments = pipeRows.length
      ? pipeRows.map(pipe => ({
          id: pipe.id, fromNode: pipe.from_node, toNode: pipe.to_node,
          capacityM3: Math.max(0, pipe.capacity_m3_hour) * elapsedHours,
          conditionPercent: pipe.condition_percent,
          leakagePercent: pipe.leakage_percent,
          valveOpen: Boolean(pipe.valve_open), active: Boolean(pipe.active)
        }))
      : rows.map(row => ({
          id: "legacy-direct:" + row.neighborhood.toLocaleLowerCase("es"),
          fromNode: "source",
          toNode: "neighborhood:" + row.neighborhood.toLocaleLowerCase("es"),
          capacityM3: sourceAvailableM3,
          conditionPercent: 100, leakagePercent: 0, valveOpen: true, active: true
        }));

    const allocation = allocateWaterAcrossNetwork({
      sourceNode: "source",
      sourceAvailableM3,
      demands,
      segments
    });
    const reservoirSettlement = settleMainReservoirAfterSectorAllocation({
      storedAfterMainDemandM3,
      grossRemainingAfterMainDemandM3,
      sectorSourceUsedM3: allocation.sourceUsedM3
    });
    db.prepare(`UPDATE locality_water_infrastructure
      SET stored_volume_m3 = ?, updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(reservoirSettlement.storedRemainingM3, timestamp, provinceId, localityId);

    const allocatedByNeighborhood = new Map(
      allocation.neighborhoods.map(item => [item.neighborhoodId, item])
    );
    const result: Record<string, any> = {};
    const updateEquipment = db.prepare(`UPDATE locality_water_sector_equipment
      SET stored_volume_m3 = ?, last_settled_at = ?, updated_at = ?
      WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`);
    let totalSectorDemandM3 = 0;
    let totalSectorDeliveredM3 = 0;
    let totalSectorUnmetM3 = 0;

    for (const row of rows) {
      const key = row.neighborhood.toLocaleLowerCase("es");
      const rowSettledMs = Date.parse(row.last_settled_at);
      const rowStartMs = Math.max(
        Number.isFinite(intervalStartMs) ? intervalStartMs : timestampMs,
        Number.isFinite(rowSettledMs) ? rowSettledMs : timestampMs
      );
      const sectorElapsedHours = Math.min(168,
        Math.max(0, (timestampMs - rowStartMs) / 3_600_000));
      const demandM3 = Math.max(0, row.daily_demand_m3) * sectorElapsedHours / 24;
      const networkShare = allocatedByNeighborhood.get(key);
      const mainNetworkSupplyM3 = networkShare?.deliveredM3 ?? 0;
      const equipmentState = advanceWaterSectorNetwork({
        storageCapacityM3: row.storage_capacity_m3,
        storedVolumeM3: row.stored_volume_m3,
        mainNetworkSupplyM3,
        localSourceCapacityM3PerDay: row.local_source_capacity_m3_day,
        dailyDemandM3: row.daily_demand_m3,
        pumpPowerKw: row.pump_power_kw,
        backupPowerKw: row.backup_power_kw,
        energyKwhPerM3: row.energy_kwh_per_m3,
        pipeConditionPercent: row.pipe_condition_percent,
        leakageFactorPercent: row.leakage_factor_percent,
        electricityAvailable: Boolean(electricity.electricity_available),
        valveOpen: Boolean(row.valve_open),
        elapsedHours: sectorElapsedHours
      });
      updateEquipment.run(equipmentState.storedVolumeM3, timestamp, timestamp,
        provinceId, localityId, row.neighborhood);
      totalSectorDemandM3 += demandM3;
      totalSectorDeliveredM3 += equipmentState.deliveredM3;
      totalSectorUnmetM3 += equipmentState.unmetDemandM3;
      result[key] = {
        demandM3,
        deliveredM3: equipmentState.deliveredM3,
        unmetDemandM3: equipmentState.unmetDemandM3,
        mainNetworkSupplyM3,
        sourceUsedM3: networkShare?.sourceUsedM3 ?? 0,
        networkLostM3: networkShare?.lostM3 ?? 0,
        networkPaths: networkShare?.paths ?? [],
        distributionPriority: row.distribution_priority,
        equipmentState
      };
    }

    const totalDemandM3 = Math.max(0, Number(base.nonSectorDemandM3SinceUpdate ?? 0))
      + totalSectorDemandM3;
    const totalDeliveredM3 = mainNonSectorDeliveredM3 + totalSectorDeliveredM3;
    const totalUnmetM3 = Math.max(0, Number(base.unmetDemandM3SinceUpdate ?? 0))
      + totalSectorUnmetM3;
    const intervalHours = Math.max(
      Number(base.elapsedHoursSinceUpdate ?? 0), elapsedHours
    );
    db.prepare(`INSERT INTO locality_water_distribution_settlements
      (province_id, locality_id, last_settled_at, source_available_m3,
       source_used_m3, delivered_m3, lost_m3, total_demand_m3,
       total_delivered_m3, total_unmet_m3, interval_hours, allocation_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(province_id, locality_id) DO UPDATE SET
        last_settled_at = excluded.last_settled_at,
        source_available_m3 = excluded.source_available_m3,
        source_used_m3 = excluded.source_used_m3,
        delivered_m3 = excluded.delivered_m3,
        lost_m3 = excluded.lost_m3,
        total_demand_m3 = excluded.total_demand_m3,
        total_delivered_m3 = excluded.total_delivered_m3,
        total_unmet_m3 = excluded.total_unmet_m3,
        interval_hours = excluded.interval_hours,
        allocation_json = excluded.allocation_json,
        updated_at = excluded.updated_at`)
      .run(provinceId, localityId, timestamp,
        allocation.sourceAvailableM3, allocation.sourceUsedM3,
        allocation.totalDeliveredM3, allocation.totalLostM3,
        totalDemandM3, totalDeliveredM3, totalUnmetM3, intervalHours,
        JSON.stringify(result), timestamp);
    return result;
  }).immediate();
}


function applyWaterDistributionSummaryToLocalitySnapshot(
  provinceId: string,
  localityId: string,
  base: Record<string, any>
) {
  if (!base.configured) return base;
  const equippedCount = db.prepare(`SELECT COUNT(*) AS count
    FROM locality_water_sector_equipment e
    JOIN locality_water_sectors s
      ON s.province_id = e.province_id AND s.locality_id = e.locality_id
      AND s.neighborhood = e.neighborhood COLLATE NOCASE
    WHERE e.province_id = ? AND e.locality_id = ?`)
    .get(provinceId, localityId) as { count: number };
  if (equippedCount.count === 0) return base;
  const settlement = db.prepare(`SELECT total_demand_m3, total_delivered_m3,
      total_unmet_m3, interval_hours, last_settled_at
    FROM locality_water_distribution_settlements
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as {
      total_demand_m3: number; total_delivered_m3: number;
      total_unmet_m3: number; interval_hours: number; last_settled_at: string;
    } | undefined;
  if (!settlement) return base;
  const tank = db.prepare(`SELECT stored_volume_m3
    FROM locality_water_infrastructure WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as { stored_volume_m3: number } | undefined;
  const storedVolumeM3 = Math.max(0, tank?.stored_volume_m3 ?? base.storedVolumeM3 ?? 0);
  const supplyCoveragePercent = settlement.total_demand_m3 > 0
    ? Math.round(Math.min(100, settlement.total_delivered_m3 / settlement.total_demand_m3 * 100))
    : Number(base.supplyCoveragePercent ?? 100);
  const storagePercent = Number(base.storageCapacityM3 ?? 0) > 0
    ? storedVolumeM3 / Number(base.storageCapacityM3) * 100 : 0;
  // Use the observed combined delivery ratio, including sector-local sources,
  // rather than treating central-plant capacity as the only pressure input.
  const waterPressurePercent = Math.round(Math.min(100,
    supplyCoveragePercent * 0.7 + storagePercent * 0.3));
  const waterAvailable = Boolean(base.waterAvailable) || storedVolumeM3 > 0
    || settlement.total_delivered_m3 > 0;
  const status = !waterAvailable ? "outage"
    : waterPressurePercent >= 65 && supplyCoveragePercent >= 90 ? "stable"
      : waterPressurePercent >= 25 ? "low_pressure" : "restricted";
  const previous = db.prepare(`SELECT last_status FROM locality_water_infrastructure
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as { last_status: string } | undefined;
  if (previous && previous.last_status !== status) {
    const reason = status === "outage"
      ? "La distribución combinada agotó la reserva común y no cubre la demanda."
      : status === "restricted" || status === "low_pressure"
        ? "La producción, las reservas o las pérdidas limitan el servicio combinado."
        : "La red combinada recuperó presión y cobertura.";
    db.prepare(`INSERT INTO locality_water_events
      (id, province_id, locality_id, previous_status, current_status,
       pressure_percent, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), provinceId, localityId, previous.last_status, status,
        waterPressurePercent, reason, now());
    db.prepare(`UPDATE locality_water_infrastructure
      SET last_status = ?, updated_at = ?
      WHERE province_id = ? AND locality_id = ?`)
      .run(status, now(), provinceId, localityId);
  }
  return {
    ...base,
    waterAvailable,
    status,
    storedVolumeM3,
    waterPressurePercent,
    supplyCoveragePercent,
    deliveredM3SinceUpdate: settlement.total_delivered_m3,
    unmetDemandM3SinceUpdate: settlement.total_unmet_m3,
    totalDemandM3SinceUpdate: settlement.total_demand_m3,
    totalDeliveredM3SinceUpdate: settlement.total_delivered_m3,
    totalUnmetDemandM3SinceUpdate: settlement.total_unmet_m3,
    waterDistributionIntervalHours: settlement.interval_hours,
    waterDistributionUpdatedAt: settlement.last_settled_at
  };
}

function getWaterSectorSnapshot(
  provinceId: string,
  localityId: string,
  neighborhood: string,
  base = getLocalityWaterSnapshot(provinceId, localityId)
): HouseholdWaterNetworkState & Record<string, any> {
  let localityBase = applyWaterDistributionSummaryToLocalitySnapshot(
    provinceId, localityId, base as Record<string, any>
  );
  const normalizedNeighborhood = neighborhood.trim().replace(/\s+/g, " ");
  const row = db.prepare(`SELECT * FROM locality_water_sectors
    WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
    .get(provinceId, localityId, normalizedNeighborhood) as LocalityWaterSectorRow | undefined;
  if (!row || !localityBase.configured) {
    return {
      ...localityBase,
      configured: localityBase.configured,
      waterAvailable: localityBase.waterAvailable,
      waterPressurePercent: localityBase.waterPressurePercent,
      supplyCoveragePercent: localityBase.supplyCoveragePercent,
      status: localityBase.status,
      localityWaterAvailable: localityBase.waterAvailable,
      localityWaterPressurePercent: localityBase.waterPressurePercent,
      localitySupplyCoveragePercent: localityBase.supplyCoveragePercent,
      sectorConfigured: false,
      sectorNeighborhood: normalizedNeighborhood,
      pipeConditionPercent: null,
      valveOpen: null,
      sectorEvents: []
    };
  }

  const state = calculateWaterSectorState({
    localityWaterAvailable: Boolean(localityBase.waterAvailable),
    localityPressurePercent: localityBase.waterPressurePercent ?? 0,
    localityCoveragePercent: localityBase.supplyCoveragePercent ?? 0,
    pipeConditionPercent: row.pipe_condition_percent,
    valveOpen: Boolean(row.valve_open)
  });
  let equipment = db.prepare(`SELECT * FROM locality_water_sector_equipment
    WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
    .get(provinceId, localityId, normalizedNeighborhood) as {
      storage_capacity_m3: number; stored_volume_m3: number;
      local_source_capacity_m3_day: number; daily_demand_m3: number;
      pump_power_kw: number; backup_power_kw: number; energy_kwh_per_m3: number;
      leakage_factor_percent: number; distribution_priority: number; last_settled_at: string;
    } | undefined;

  let effectiveState = state;
  let equipmentSnapshot: Record<string, unknown> | null = null;
  const timestamp = now();
  if (equipment) {
    const allocations = settleWaterLocalityDistribution(provinceId, localityId, base);
    localityBase = applyWaterDistributionSummaryToLocalitySnapshot(
      provinceId, localityId, base as Record<string, any>
    );
    equipment = db.prepare(`SELECT * FROM locality_water_sector_equipment
      WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
      .get(provinceId, localityId, normalizedNeighborhood) as typeof equipment;
    const allocation = allocations[normalizedNeighborhood.toLocaleLowerCase("es")];
    let settledState = allocation?.equipmentState as ReturnType<typeof advanceWaterSectorNetwork> | undefined;
    if (!settledState) {
      const electricity = getLocalityInfrastructure(provinceId, localityId);
      settledState = advanceWaterSectorNetwork({
        storageCapacityM3: equipment!.storage_capacity_m3,
        storedVolumeM3: equipment!.stored_volume_m3,
        mainNetworkSupplyM3: 0,
        localSourceCapacityM3PerDay: equipment!.local_source_capacity_m3_day,
        dailyDemandM3: equipment!.daily_demand_m3,
        pumpPowerKw: equipment!.pump_power_kw,
        backupPowerKw: equipment!.backup_power_kw,
        energyKwhPerM3: equipment!.energy_kwh_per_m3,
        pipeConditionPercent: row.pipe_condition_percent,
        leakageFactorPercent: equipment!.leakage_factor_percent,
        electricityAvailable: Boolean(electricity.electricity_available),
        valveOpen: Boolean(row.valve_open),
        elapsedHours: 0
      });
    }
    effectiveState = {
      waterAvailable: settledState.waterAvailable,
      waterPressurePercent: settledState.pressurePercent,
      supplyCoveragePercent: settledState.coveragePercent,
      status: settledState.status
    };
    equipmentSnapshot = {
      secondaryStorageM3: equipment!.stored_volume_m3,
      secondaryStorageCapacityM3: equipment!.storage_capacity_m3,
      mainNetworkSupplyM3: allocation?.mainNetworkSupplyM3 ?? 0,
      sourceUsedM3: allocation?.sourceUsedM3 ?? 0,
      networkLostM3: allocation?.networkLostM3 ?? 0,
      networkPaths: allocation?.networkPaths ?? [],
      distributionPriority: equipment!.distribution_priority,
      locallyPumpedM3: settledState.locallyPumpedM3,
      receivedFromMainM3: settledState.receivedFromMainM3,
      leakageM3: settledState.leakageM3,
      unmetDemandM3: settledState.unmetDemandM3,
      backupPumpActive: settledState.backupActive
    };
  }

  const pressureChanged = Math.abs(row.last_pressure_percent - effectiveState.waterPressurePercent) >= 10;
  const statusChanged = row.last_status !== effectiveState.status;
  if (statusChanged || pressureChanged) {
    const reason = !row.valve_open
      ? "Válvula de sector cerrada: el agua no puede circular hacia este reparto."
      : row.pipe_condition_percent < 40
        ? "La tubería del sector está deteriorada y reduce la presión."
        : effectiveState.status === "outage"
          ? "El sector no recibe agua de la red local."
          : effectiveState.status === "low_pressure" || effectiveState.status === "restricted"
            ? "El estado de las tuberías limita la presión o la cobertura."
            : "El suministro del sector recuperó presión.";
    db.prepare(`INSERT INTO locality_water_sector_events
      (id, province_id, locality_id, neighborhood, previous_status,
       current_status, pressure_percent, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), provinceId, localityId, normalizedNeighborhood,
        row.last_status, effectiveState.status, effectiveState.waterPressurePercent, reason, timestamp);
  }

  db.prepare(`UPDATE locality_water_sectors
    SET last_status = ?, last_pressure_percent = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
    .run(effectiveState.status, effectiveState.waterPressurePercent, timestamp,
      provinceId, localityId, normalizedNeighborhood);

  const sectorEvents = db.prepare(`SELECT previous_status, current_status,
      pressure_percent, reason, created_at
    FROM locality_water_sector_events
    WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE
    ORDER BY created_at DESC LIMIT 8`)
    .all(provinceId, localityId, normalizedNeighborhood) as {
      previous_status: string; current_status: string;
      pressure_percent: number; reason: string; created_at: string;
    }[];

  return {
    ...localityBase,
    configured: true,
    localityWaterAvailable: localityBase.waterAvailable,
    localityWaterPressurePercent: localityBase.waterPressurePercent,
    localitySupplyCoveragePercent: localityBase.supplyCoveragePercent,
    waterAvailable: effectiveState.waterAvailable,
    status: effectiveState.status,
    waterPressurePercent: effectiveState.waterPressurePercent,
    supplyCoveragePercent: effectiveState.supplyCoveragePercent,
    sectorConfigured: true,
    sectorNeighborhood: normalizedNeighborhood,
    pipeConditionPercent: row.pipe_condition_percent,
    valveOpen: Boolean(row.valve_open),
    secondaryEquipment: equipmentSnapshot,
    sectorEvents: sectorEvents.map((event) => ({
      previousStatus: event.previous_status,
      currentStatus: event.current_status,
      pressurePercent: event.pressure_percent,
      reason: event.reason,
      createdAt: event.created_at
    })),
    updatedAt: timestamp
  };
}

type LocalityWaterFailureType = "pipe_break" | "valve_failure" | "pump_failure" | "source_failure";
type LocalityWaterFailureSeverity = "minor" | "major" | "critical";

type LocalityWaterFailureInput = {
  provinceId: string;
  localityId: string;
  neighborhood: string;
  pipeSegmentId?: string | null;
  failureType: LocalityWaterFailureType;
  severity: LocalityWaterFailureSeverity;
  reason: string;
  pipeDamagePercent: number;
  requiredWork: number;
  fuelUnitsPerWork: number;
  sparePartsUnitsPerWork: number;
};

function createLocalityWaterIncident(input: LocalityWaterFailureInput) {
  const sectorFailure = input.failureType === "pipe_break" || input.failureType === "valve_failure";
  const segmentFailure = sectorFailure && Boolean(input.pipeSegmentId);
  const assetKey = segmentFailure
    ? "pipe:" + input.pipeSegmentId
    : sectorFailure
      ? "sector:" + input.neighborhood.toLocaleLowerCase("es")
      : "locality:" + (input.failureType === "pump_failure" ? "pump" : "source");
  const existingIncident = db.prepare(`SELECT id, maintenance_order_id
    FROM locality_water_incidents
    WHERE province_id = ? AND locality_id = ? AND asset_key = ? AND status = 'open'`)
    .get(input.provinceId, input.localityId, assetKey) as {
      id: string; maintenance_order_id: string | null;
    } | undefined;
  if (existingIncident)
    return { created: false, incidentId: existingIncident.id, orderId: existingIncident.maintenance_order_id };

  let previousPipeCondition: number | null = null;
  let previousValveOpen: number | null = null;
  let previousPumpPower: number | null = null;
  let previousSourceCapacity: number | null = null;
  let previousSegmentCondition: number | null = null;
  let previousSegmentValve: number | null = null;
  let previousSegmentActive: number | null = null;

  if (segmentFailure) {
    const segment = db.prepare("SELECT condition_percent, valve_open, active FROM locality_water_pipe_segments WHERE id = ? AND province_id = ? AND locality_id = ?")
      .get(input.pipeSegmentId, input.provinceId, input.localityId) as { condition_percent: number; valve_open: number; active: number } | undefined;
    if (!segment) throw new Error("WATER_PIPE_SEGMENT_NOT_FOUND");
    if (!segment.active || !segment.valve_open) throw new Error("WATER_PIPE_SEGMENT_ALREADY_ISOLATED");
    previousSegmentCondition = segment.condition_percent;
    previousSegmentValve = segment.valve_open;
    previousSegmentActive = segment.active;
    db.prepare("UPDATE locality_water_pipe_segments SET condition_percent = ?, active = 0, updated_at = ?, notes = ? WHERE id = ?")
      .run(input.failureType === "pipe_break" ? Math.max(0, segment.condition_percent - input.pipeDamagePercent) : segment.condition_percent,
        now(), input.reason.slice(0, 240), input.pipeSegmentId);
  } else if (sectorFailure) {
    const sector = db.prepare(`SELECT pipe_condition_percent, valve_open
      FROM locality_water_sectors
      WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
      .get(input.provinceId, input.localityId, input.neighborhood) as {
        pipe_condition_percent: number; valve_open: number;
      } | undefined;
    if (!sector) throw new Error("WATER_SECTOR_NOT_CONFIGURED");
    if (!sector.valve_open) throw new Error("WATER_SECTOR_ALREADY_ISOLATED");
    previousPipeCondition = sector.pipe_condition_percent;
    previousValveOpen = sector.valve_open;
    const conditionAfter = input.failureType === "pipe_break"
      ? Math.max(0, previousPipeCondition - input.pipeDamagePercent)
      : previousPipeCondition;
    db.prepare(`UPDATE locality_water_sectors
      SET pipe_condition_percent = ?, valve_open = 0, updated_at = ?, notes = ?
      WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
      .run(conditionAfter, now(), input.reason.slice(0, 240),
        input.provinceId, input.localityId, input.neighborhood);
  } else {
    const network = db.prepare(`SELECT pump_power_kw, source_capacity_m3_day
      FROM locality_water_infrastructure
      WHERE province_id = ? AND locality_id = ?`)
      .get(input.provinceId, input.localityId) as {
        pump_power_kw: number; source_capacity_m3_day: number;
      } | undefined;
    if (!network) throw new Error("WATER_NETWORK_NOT_CONFIGURED");
    if (input.failureType === "pump_failure") {
      if (network.pump_power_kw <= 0) throw new Error("WATER_PUMP_ALREADY_STOPPED");
      previousPumpPower = network.pump_power_kw;
      db.prepare(`UPDATE locality_water_infrastructure
        SET pump_power_kw = 0, updated_at = ?, notes = ?
        WHERE province_id = ? AND locality_id = ?`)
        .run(now(), input.reason.slice(0, 240), input.provinceId, input.localityId);
    } else {
      if (network.source_capacity_m3_day <= 0) throw new Error("WATER_SOURCE_ALREADY_STOPPED");
      previousSourceCapacity = network.source_capacity_m3_day;
      db.prepare(`UPDATE locality_water_infrastructure
        SET source_capacity_m3_day = 0, updated_at = ?, notes = ?
        WHERE province_id = ? AND locality_id = ?`)
        .run(now(), input.reason.slice(0, 240), input.provinceId, input.localityId);
    }
  }

  const incidentId = randomUUID();
  const orderId = randomUUID();
  const timestamp = now();
  const priority = input.severity === "critical" ? "emergency"
    : input.severity === "major" ? "high" : "normal";
  const title = segmentFailure
    ? (input.failureType === "pipe_break" ? "Reparación de tubería: " : "Reparación de válvula: ") + input.pipeSegmentId
    : input.failureType === "pipe_break"
      ? "Reparación de tubería en " + input.neighborhood
      : input.failureType === "valve_failure"
        ? "Reparación de válvula en " + input.neighborhood
      : input.failureType === "pump_failure"
        ? "Reparación de estación de bombeo"
        : "Reparación de fuente de agua";

  db.prepare(`INSERT INTO locality_water_incidents
    (id, province_id, locality_id, neighborhood, asset_key, failure_type,
     severity, reason, previous_pipe_condition_percent, previous_valve_open,
     previous_pump_power_kw, previous_source_capacity_m3_day, required_work,
     status, maintenance_order_id, created_at, pipe_segment_id,
     previous_segment_condition_percent, previous_segment_valve_open, previous_segment_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)`)
    .run(incidentId, input.provinceId, input.localityId,
      sectorFailure ? input.neighborhood : "", assetKey, input.failureType,
      input.severity, input.reason.slice(0, 240), previousPipeCondition,
      previousValveOpen, previousPumpPower, previousSourceCapacity,
      input.requiredWork, orderId, timestamp, segmentFailure ? input.pipeSegmentId : null,
      previousSegmentCondition, previousSegmentValve, previousSegmentActive);

  db.prepare(`INSERT INTO public_enterprise_maintenance_orders
    (id, company_id, province_id, locality_id, job_id, title, description,
     priority, required_work, fuel_units_per_work, spare_parts_units_per_work,
     status, created_at, water_incident_id)
    VALUES (?, 'empresa-acueducto', ?, ?, 'operario-acueducto', ?, ?, ?, ?, ?, ?, 'open', ?, ?)`)
    .run(orderId, input.provinceId, input.localityId, title, input.reason,
      priority, input.requiredWork, input.fuelUnitsPerWork,
      input.sparePartsUnitsPerWork, timestamp, incidentId);

  audit(null, "water.locality_incident_created", {
    incidentId, orderId, provinceId: input.provinceId,
    localityId: input.localityId, neighborhood: input.neighborhood, pipeSegmentId: input.pipeSegmentId ?? null,
    failureType: input.failureType, severity: input.severity, assetKey
  });
  return {
    created: true,
    incidentId,
    orderId,
    assetKey,
    pipeSegmentId: input.pipeSegmentId ?? null,
    failureType: input.failureType,
    severity: input.severity,
    neighborhood: input.neighborhood,
    requiredWork: input.requiredWork,
    priority,
    createdAt: timestamp
  };
}

function getResidentialWaterSnapshot(
  characterId: string,
  fallbackProvinceId: string,
  fallbackLocalityId: string
) {
  const residence = db.prepare(`SELECT province_id, locality_id, neighborhood
    FROM housing_residences WHERE character_id = ?`)
    .get(characterId) as {
      province_id: string; locality_id: string; neighborhood: string;
    } | undefined;
  if (!residence) return getLocalityWaterSnapshot(fallbackProvinceId, fallbackLocalityId);
  const base = getLocalityWaterSnapshot(residence.province_id, residence.locality_id);
  return getWaterSectorSnapshot(
    residence.province_id, residence.locality_id, residence.neighborhood, base
  );
}

type HouseholdWaterMeterRow = {
  residence_id: string;
  character_id: string;
  province_id: string;
  locality_id: string;
  water_connected: number;
  daily_allocation_m3: number | null;
  cumulative_consumption_m3: number | null;
  last_reading_at: string | null;
};

function settleHouseholdWaterMeter(
  characterId: string,
  network: HouseholdWaterNetworkState
) {
  const residence = db.prepare(`SELECT r.id AS residence_id, r.character_id, r.water_connected,
      r.province_id, r.locality_id,
      m.daily_allocation_m3, m.cumulative_consumption_m3, m.last_reading_at
    FROM housing_residences r
    LEFT JOIN housing_water_meters m ON m.residence_id = r.id
    WHERE r.character_id = ?`)
    .get(characterId) as HouseholdWaterMeterRow | undefined;
  if (!residence) return null;

  const timestamp = now();
  if (residence.daily_allocation_m3 === null || residence.cumulative_consumption_m3 === null
    || residence.last_reading_at === null) {
    db.prepare(`INSERT OR IGNORE INTO housing_water_meters
      (residence_id, character_id, daily_allocation_m3, cumulative_consumption_m3,
       last_period_consumption_m3, last_reading_at, updated_at)
      VALUES (?, ?, 0.25, 0, 0, ?, ?)`)
      .run(residence.residence_id, characterId, timestamp, timestamp);
  }

  const meter = db.prepare(`SELECT daily_allocation_m3, cumulative_consumption_m3,
      last_period_consumption_m3, last_reading_at
    FROM housing_water_meters WHERE residence_id = ?`)
    .get(residence.residence_id) as {
      daily_allocation_m3: number; cumulative_consumption_m3: number;
      last_period_consumption_m3: number; last_reading_at: string;
    } | undefined;
  if (!meter) throw new Error("No se pudo inicializar el contador de agua de la vivienda.");

  const previousMs = Date.parse(meter.last_reading_at);
  const currentMs = Date.parse(timestamp);
  const elapsedHours = Number.isFinite(previousMs) && Number.isFinite(currentMs)
    ? Math.min(168, Math.max(0, (currentMs - previousMs) / 3_600_000))
    : 0;
  const pressurePercent = network.configured
    ? Math.max(0, Math.min(100, network.waterPressurePercent ?? 0))
    : 0;
  const serviceActive = Boolean(residence.water_connected)
    && network.configured && Boolean(network.waterAvailable) && pressurePercent > 0;
  // This meter assigns the household share of the locality-wide daily demand.
  // Reservoir depletion is already calculated in getLocalityWaterSnapshot, so
  // household readings must not debit the shared reservoir a second time.
  // Keep sub-litre fractions between frequent reads so a 30-second poll
  // cannot erase small household consumption through rounding to 0.001 m³.
  const periodConsumptionM3 = serviceActive
    ? Math.round(meter.daily_allocation_m3 * elapsedHours / 24 * pressurePercent / 100 * 1_000_000) / 1_000_000
    : 0;
  const cumulativeConsumptionM3 = Math.round(
    (meter.cumulative_consumption_m3 + periodConsumptionM3) * 1_000_000
  ) / 1_000_000;

  db.prepare(`UPDATE housing_water_meters
    SET cumulative_consumption_m3 = ?, last_period_consumption_m3 = ?,
        last_reading_at = ?, updated_at = ?
    WHERE residence_id = ?`)
    .run(cumulativeConsumptionM3, periodConsumptionM3, timestamp, timestamp, residence.residence_id);

  if (periodConsumptionM3 >= 0.001) {
    db.prepare(`INSERT INTO housing_water_meter_readings
      (id, residence_id, character_id, period_consumption_m3,
       cumulative_consumption_m3, pressure_percent, service_status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), residence.residence_id, characterId,
        periodConsumptionM3, cumulativeConsumptionM3, pressurePercent,
        network.status, timestamp);
  }

  return {
    connected: Boolean(residence.water_connected),
    dailyAllocationM3: meter.daily_allocation_m3,
    periodConsumptionM3,
    cumulativeConsumptionM3,
    pressurePercent,
    serviceStatus: network.status,
    estimatedDailyFlowM3: serviceActive
      ? Math.round(meter.daily_allocation_m3 * pressurePercent / 100 * 1_000_000) / 1_000_000
      : 0,
    lastReadingAt: timestamp
  };
}

type HouseholdElectricityMeterRow = {
  billing_period: string;
  period_consumption_kwh: number;
  cumulative_consumption_kwh: number;
  last_settled_at: string;
};

function settleHouseholdElectricityMeter(
  characterId: string,
  residenceId: string,
  electricityAvailable: boolean
) {
  const timestamp = now();
  db.prepare(`INSERT OR IGNORE INTO housing_electricity_meters
    (residence_id, character_id, billing_period, period_consumption_kwh,
     cumulative_consumption_kwh, last_settled_at, updated_at)
    VALUES (?, ?, ?, 0, 0, ?, ?)`)
    .run(residenceId, characterId, timestamp.slice(0, 7), timestamp, timestamp);

  const previous = db.prepare(`SELECT billing_period, period_consumption_kwh,
      cumulative_consumption_kwh, last_settled_at
    FROM housing_electricity_meters WHERE residence_id = ? AND character_id = ?`)
    .get(residenceId, characterId) as HouseholdElectricityMeterRow | undefined;
  if (!previous) throw new Error("No se pudo inicializar el contador eléctrico de la vivienda.");

  const settled = calculateHouseholdElectricityMeter({
    billingPeriod: previous.billing_period,
    periodConsumptionKwh: previous.period_consumption_kwh,
    cumulativeConsumptionKwh: previous.cumulative_consumption_kwh,
    lastSettledAt: previous.last_settled_at
  }, electricityAvailable, timestamp);

  db.prepare(`UPDATE housing_electricity_meters
    SET billing_period = ?, period_consumption_kwh = ?,
        cumulative_consumption_kwh = ?, last_settled_at = ?, updated_at = ?
    WHERE residence_id = ? AND character_id = ?`)
    .run(settled.billingPeriod, settled.periodConsumptionKwh,
      settled.cumulativeConsumptionKwh, timestamp, timestamp, residenceId, characterId);

  return {
    billingPeriod: settled.billingPeriod,
    periodConsumptionKwh: settled.periodConsumptionKwh,
    cumulativeConsumptionKwh: settled.cumulativeConsumptionKwh,
    consumedKwh: settled.consumedKwh,
    averageLoadKw: HOUSEHOLD_BASE_LOAD_KW,
    lastReadingAt: timestamp,
    simulation: true
  };
}

function settleConfiguredWaterNetworks() {
  const rows = db.prepare(`SELECT province_id, locality_id
    FROM locality_water_infrastructure
    ORDER BY province_id, locality_id`)
    .all() as { province_id: string; locality_id: string }[];
  for (const row of rows) {
    try {
      const base = getLocalityWaterSnapshot(row.province_id, row.locality_id);
      const sectors = db.prepare(`SELECT neighborhood FROM locality_water_sectors
        WHERE province_id = ? AND locality_id = ?`)
        .all(row.province_id, row.locality_id) as { neighborhood: string }[];
      for (const sector of sectors)
        getWaterSectorSnapshot(row.province_id, row.locality_id, sector.neighborhood, base);
    } catch (error) {
      app.log.error({ error, provinceId: row.province_id, localityId: row.locality_id },
        "No se pudo actualizar la red local de agua");
    }
  }
}

type ProvinceTelecomObservationRow = {
  province_id: string;
  download_mbps: number;
  upload_mbps: number;
  latency_ms: number;
  sample_count: number;
  source_name: string;
  source_url: string;
  measurement_window_hours: number;
  measurement_time_note: string;
  imported_at: string;
};

function getProvinceTelecomObservation(provinceId: string): ProvinceTelecomObservationRow | null {
  return (db.prepare("SELECT * FROM province_telecom_observations WHERE province_id = ?")
    .get(provinceId) as ProvinceTelecomObservationRow | undefined) ?? null;
}

type MobileSiteRow = {
  id: string; province_id: string; locality_id: string; site_name: string;
  capacity_mbps: number; subscriber_capacity: number; power_consumption_kw: number;
  battery_capacity_kwh: number; battery_remaining_kwh: number; battery_charge_kw: number;
  active: number; last_settled_at: string; updated_at: string; notes: string;
};

function settleLocalityMobileNetworkSites(provinceId: string, localityId: string) {
  return db.transaction(() => {
    const rows = db.prepare(`SELECT * FROM locality_mobile_network_sites
      WHERE province_id = ? AND locality_id = ? ORDER BY site_name COLLATE NOCASE`)
      .all(provinceId, localityId) as MobileSiteRow[];
    if (!rows.length) return new Map<string, ReturnType<typeof settleMobileCellSitePower>>();

    const timestamp = now();
    const timestampMs = Date.parse(timestamp);
    const electricityAvailable = Boolean(getLocalityInfrastructure(provinceId, localityId).electricity_available);
    const update = db.prepare(`UPDATE locality_mobile_network_sites
      SET battery_remaining_kwh = ?, last_settled_at = ?, updated_at = ?
      WHERE id = ?`);
    const states = new Map<string, ReturnType<typeof settleMobileCellSitePower>>();
    for (const row of rows) {
      const lastMs = Date.parse(row.last_settled_at);
      const elapsedHours = Number.isFinite(lastMs)
        ? Math.min(168, Math.max(0, (timestampMs - lastMs) / 3_600_000))
        : 0;
      const due = elapsedHours >= 30 / 3_600;
      const state = settleMobileCellSitePower({
        active: Boolean(row.active),
        electricityAvailable,
        capacityMbps: row.capacity_mbps,
        subscriberCapacity: row.subscriber_capacity,
        powerConsumptionKw: row.power_consumption_kw,
        batteryCapacityKwh: row.battery_capacity_kwh,
        batteryRemainingKwh: row.battery_remaining_kwh,
        batteryChargeKw: row.battery_charge_kw,
        elapsedHours: due ? elapsedHours : 0
      });
      if (due) update.run(state.batteryRemainingKwh, timestamp, timestamp, row.id);
      states.set(row.id, state);
    }
    return states;
  }).immediate();
}

function settleConfiguredMobileNetworkSites() {
  const locations = db.prepare(`SELECT DISTINCT province_id, locality_id
    FROM locality_mobile_network_sites ORDER BY province_id, locality_id`)
    .all() as { province_id: string; locality_id: string }[];
  for (const location of locations) {
    try {
      settleLocalityMobileNetworkSites(location.province_id, location.locality_id);
    } catch (error) {
      app.log.error({ error, provinceId: location.province_id, localityId: location.locality_id },
        "No se pudo liquidar la energía de las antenas móviles");
    }
  }
}

function countNeighborhoodMobileUsers(provinceId: string, localityId: string, neighborhood: string) {
  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const result = db.prepare(`SELECT COUNT(DISTINCT p.character_id) AS count
    FROM player_presence p
    JOIN housing_residences r ON r.character_id = p.character_id
    WHERE p.province_id = ? AND p.locality_id = ?
      AND r.province_id = ? AND r.locality_id = ?
      AND r.neighborhood = ? COLLATE NOCASE AND p.last_seen >= ?`)
    .get(provinceId, localityId, provinceId, localityId, neighborhood, cutoff) as { count: number };
  return result.count;
}

function getCharacterResidenceNeighborhood(
  characterId: string,
  provinceId: string,
  localityId: string
): string | undefined {
  const row = db.prepare(`SELECT neighborhood FROM housing_residences
    WHERE character_id = ? AND province_id = ? AND locality_id = ?`)
    .get(characterId, provinceId, localityId) as { neighborhood: string } | undefined;
  return row?.neighborhood;
}

function getMobileNeighborhoodQuality(
  provinceId: string,
  localityId: string,
  neighborhood: string,
  siteStates = settleLocalityMobileNetworkSites(provinceId, localityId)
) {
  const infrastructure = getLocalityInfrastructure(provinceId, localityId);
  const observation = getProvinceTelecomObservation(provinceId);
  const coverageRows = db.prepare(`SELECT c.site_id, c.neighborhood, c.signal_percent,
      c.background_users, c.background_traffic_mbps,
      s.capacity_mbps, s.subscriber_capacity, s.active
    FROM locality_mobile_network_site_coverage c
    JOIN locality_mobile_network_sites s ON s.id = c.site_id
    WHERE s.province_id = ? AND s.locality_id = ?
      AND c.neighborhood = ? COLLATE NOCASE
    ORDER BY s.site_name COLLATE NOCASE`)
    .all(provinceId, localityId, neighborhood) as {
      site_id: string; neighborhood: string; signal_percent: number;
      background_users: number; background_traffic_mbps: number;
      capacity_mbps: number; subscriber_capacity: number; active: number;
    }[];
  const configuredSites = (db.prepare(`SELECT COUNT(*) AS count
    FROM locality_mobile_network_sites WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as { count: number }).count;
  if (configuredSites === 0) return null;
  const activeUsers = countNeighborhoodMobileUsers(provinceId, localityId, neighborhood);
  const provincial = observation ?? {
    download_mbps: 0, upload_mbps: 0, latency_ms: 0, sample_count: 0
  };
  const result = calculateMobileNeighborhoodQuality({
    provincialDownloadMbps: provincial.download_mbps,
    provincialUploadMbps: provincial.upload_mbps,
    provincialLatencyMs: provincial.latency_ms,
    provincialQualityScore: observation ? calculateTelecomQualityScore({
      provinceId, downloadMbps: observation.download_mbps, uploadMbps: observation.upload_mbps,
      latencyMs: observation.latency_ms, sampleCount: observation.sample_count
    }) : 0,
    mobileNetworkAvailable: Boolean(infrastructure.mobile_network_available),
    activeUsers,
    coverages: coverageRows.map(row => ({
      signalPercent: row.signal_percent,
      backgroundUsers: row.background_users,
      backgroundTrafficMbps: row.background_traffic_mbps
    })),
    sites: coverageRows.map(row => {
      const state = siteStates.get(row.site_id);
      return {
        active: Boolean(row.active) && Boolean(state?.active),
        capacityMbps: row.capacity_mbps,
        subscriberCapacity: row.subscriber_capacity,
        signalPercent: row.signal_percent
      };
    })
  });
  return {
    ...result,
    available: Boolean(infrastructure.mobile_network_available) && result.coveragePercent > 0
      && result.activeSites > 0,
    neighborhood
  };
}

function getMobileLocalityQuality(provinceId: string, localityId: string) {
  const siteStates = settleLocalityMobileNetworkSites(provinceId, localityId);
  const neighborhoods = db.prepare(`SELECT neighborhood FROM housing_residences
    WHERE province_id = ? AND locality_id = ?
    UNION
    SELECT c.neighborhood FROM locality_mobile_network_site_coverage c
    JOIN locality_mobile_network_sites s ON s.id = c.site_id
    WHERE s.province_id = ? AND s.locality_id = ?
    ORDER BY 1 COLLATE NOCASE`)
    .all(provinceId, localityId, provinceId, localityId) as { neighborhood: string }[];
  if (!neighborhoods.length) {
    const count = (db.prepare(`SELECT COUNT(*) AS count FROM locality_mobile_network_sites
      WHERE province_id = ? AND locality_id = ?`)
      .get(provinceId, localityId) as { count: number }).count;
    return count ? getMobileNeighborhoodQuality(provinceId, localityId, "", siteStates) : null;
  }
  const results = neighborhoods.map(item =>
    getMobileNeighborhoodQuality(provinceId, localityId, item.neighborhood, siteStates)
  ).filter((item): item is NonNullable<typeof item> => item !== null);
  if (!results.length) return null;
  const totalWeight = results.reduce((sum, item) => sum + Math.max(1, item.connectedUsers), 0);
  const weighted = (key: "coveragePercent" | "congestionPercent" | "effectiveDownloadMbps"
    | "effectiveUploadMbps" | "effectiveLatencyMs" | "qualityScore") =>
    Math.round(results.reduce((sum, item) => sum + item[key] * Math.max(1, item.connectedUsers), 0) / totalWeight * 100) / 100;
  return {
    available: results.some(item => item.available),
    status: results.every(item => !item.available) ? "Sin cobertura"
      : results.some(item => item.status === "Saturada") ? "Saturada"
        : results.some(item => item.status === "Limitada") ? "Limitada" : "Disponible",
    coveragePercent: weighted("coveragePercent"),
    congestionPercent: weighted("congestionPercent"),
    effectiveDownloadMbps: weighted("effectiveDownloadMbps"),
    effectiveUploadMbps: weighted("effectiveUploadMbps"),
    effectiveLatencyMs: weighted("effectiveLatencyMs"),
    qualityScore: weighted("qualityScore"),
    activeSites: siteStates ? [...siteStates.values()].filter(state => state.active).length : 0,
    configuredSites: (db.prepare(`SELECT COUNT(*) AS count FROM locality_mobile_network_sites
      WHERE province_id = ? AND locality_id = ?`)
      .get(provinceId, localityId) as { count: number }).count,
    connectedUsers: results.reduce((sum,item)=>sum+item.connectedUsers,0),
    capacityMbps: results.reduce((sum,item)=>sum+item.capacityMbps,0),
    demandMbps: results.reduce((sum,item)=>sum+item.demandMbps,0),
    qualityFactor: results.reduce((sum,item)=>sum+item.qualityFactor,0)/results.length
  };
}

function applyMobileNetworkOverlay(
  provinceId: string,
  localityId: string,
  neighborhood: string | undefined,
  base: Record<string, any>
) {
  const configured = (db.prepare(`SELECT COUNT(*) AS count FROM locality_mobile_network_sites
    WHERE province_id = ? AND locality_id = ?`)
    .get(provinceId, localityId) as { count: number }).count > 0;
  if (!configured) return base;
  const cellular = neighborhood
    ? getMobileNeighborhoodQuality(provinceId, localityId, neighborhood)
    : getMobileLocalityQuality(provinceId, localityId);
  if (!cellular) return { ...base, cellularNetworkConfigured: true, coveragePercent: 0,
    congestionPercent: 100, activeSites: 0, configuredSites: configured ? 1 : 0,
    available: false, status: "Sin cobertura", qualityScore: 0,
    downloadMbps: 0, uploadMbps: 0 };
  return {
    ...base,
    available: Boolean(base.available) && Boolean(cellular.available),
    status: !cellular.available ? "Sin cobertura" : cellular.status,
    qualityScore: Math.round(Math.max(0, Number(base.qualityScore ?? cellular.qualityScore))
      * Number(cellular.qualityFactor ?? 0)),
    downloadMbps: cellular.effectiveDownloadMbps,
    uploadMbps: cellular.effectiveUploadMbps,
    latencyMs: cellular.effectiveLatencyMs,
    cellularNetworkConfigured: true,
    localNetworkFactor: cellular.qualityFactor,
    coveragePercent: cellular.coveragePercent,
    congestionPercent: cellular.congestionPercent,
    activeSites: cellular.activeSites,
    configuredSites: cellular.configuredSites,
    connectedUsers: cellular.connectedUsers,
    capacityMbps: cellular.capacityMbps,
    demandMbps: cellular.demandMbps
  };
}

function getTelecomQualitySnapshot(provinceId: string, localityId: string, neighborhood?: string) {
  const observation = getProvinceTelecomObservation(provinceId);
  const infrastructure = getLocalityInfrastructure(provinceId, localityId);
  if (!observation) {
    const base = {
      available: Boolean(infrastructure.mobile_network_available),
      status: infrastructure.mobile_network_available ? "Sin mediciones" : "Sin conexión",
      qualityScore: null,
      downloadMbps: null,
      uploadMbps: null,
      latencyMs: null,
      sampleCount: 0,
      powerAffected: !Boolean(infrastructure.electricity_available),
      source: TELECOM_OBSERVATION_SOURCE.name,
      sourceUrl: TELECOM_OBSERVATION_SOURCE.url,
      measurementWindowHours: TELECOM_OBSERVATION_SOURCE.windowHours,
      measurementTimeNote: TELECOM_OBSERVATION_SOURCE.timestampNote,
      importedAt: null
    };
    return applyMobileNetworkOverlay(provinceId, localityId, neighborhood, base);
  }

  const measuredScore = calculateTelecomQualityScore({
    provinceId,
    downloadMbps: observation.download_mbps,
    uploadMbps: observation.upload_mbps,
    latencyMs: observation.latency_ms,
    sampleCount: observation.sample_count
  });
  const powerAffected = !Boolean(infrastructure.electricity_available);
  const baseQualityScore = powerAffected ? Math.round(measuredScore * 0.82) : measuredScore;
  const available = Boolean(infrastructure.mobile_network_available);
  const water = applyWaterDistributionSummaryToLocalitySnapshot(
    provinceId, localityId, getLocalityWaterSnapshot(provinceId, localityId)
  );
  const telecomOperation = calculatePublicEnterpriseOperation("telecomunicaciones", {
    electricityAvailable: Boolean(infrastructure.electricity_available),
    mobileNetworkAvailable: available,
    networkQualityScore: baseQualityScore,
    waterAvailable: water.configured ? Boolean(water.waterAvailable) : undefined,
    waterPressurePercent: water.configured ? water.waterPressurePercent : null,
    resources: getPublicEnterpriseResourceState("telecomunicaciones", provinceId, localityId)
  });
  const telecomEfficiencyFactor = telecomOperation
    ? 0.8 + telecomOperation.operatingPercent / 500
    : 1;
  const qualityScore = Math.round(baseQualityScore * telecomEfficiencyFactor);
  const status = !available ? "Sin conexión"
    : powerAffected ? "Degradada por apagón"
      : qualityScore < 30 ? "Muy lenta"
        : qualityScore < 55 ? "Lenta"
          : qualityScore < 75 ? "Regular"
            : "Estable";
  const base = {
    available, status, qualityScore,
    downloadMbps: observation.download_mbps,
    uploadMbps: observation.upload_mbps,
    latencyMs: observation.latency_ms,
    sampleCount: observation.sample_count,
    powerAffected,
    source: observation.source_name,
    sourceUrl: observation.source_url,
    measurementWindowHours: observation.measurement_window_hours,
    measurementTimeNote: observation.measurement_time_note,
    importedAt: observation.imported_at
  };
  return applyMobileNetworkOverlay(provinceId, localityId, neighborhood, base);
}

function getPublicServiceRepairWorkRequirement(
  provinceId: string,
  localityId: string,
  service: "electricity" | "mobile_network"
): number {
  const infrastructure = getLocalityInfrastructure(provinceId, localityId);
  const network = getTelecomQualitySnapshot(provinceId, localityId);
  const companyId = service === "electricity" ? "empresa-electrica" : "telecomunicaciones";
  const water = applyWaterDistributionSummaryToLocalitySnapshot(
    provinceId, localityId, getLocalityWaterSnapshot(provinceId, localityId)
  );
  const operation = calculatePublicEnterpriseOperation(companyId, {
    electricityAvailable: Boolean(infrastructure.electricity_available),
    mobileNetworkAvailable: Boolean(infrastructure.mobile_network_available),
    networkQualityScore: network.qualityScore,
    waterAvailable: water.configured ? Boolean(water.waterAvailable) : undefined,
    waterPressurePercent: water.configured ? water.waterPressurePercent : null,
    resources: getPublicEnterpriseResourceState(companyId, provinceId, localityId)
  });
  const capacity = operation?.operatingPercent ?? 100;
  return 3 + (capacity < 70 ? 1 : 0) + (capacity < 45 ? 1 : 0);
}

type ProvincePowerGridRow = {
  province_id: string;
  default_mode: "manual" | "rotational" | "managed";
  available_generation_kw: number;
  total_demand_kw: number;
  rotation_cycle_minutes: number;
  rotation_outage_minutes: number;
  cycle_started_at: string;
  updated_at: string;
  notes: string;
};

type LocalityPowerCircuitRow = {
  province_id: string;
  locality_id: string;
  circuit_code: string;
  mode: "inherit" | "manual" | "rotational" | "managed";
  priority: number;
  demand_kw: number;
  backup_power_kw: number;
  rotation_offset_minutes: number;
  is_enabled: number;
  updated_at: string;
};

type PowerGenerationFuelProfileRow = {
  unit_id: string;
  province_id: string;
  locality_id: string;
  tank_capacity_liters: number;
  fuel_quantity_liters: number;
  consumption_liters_per_hour: number;
  condition_wear_percent_per_hour: number;
  last_settled_at: string;
  status: string;
  condition_percent: number;
};

type PowerGenerationFailureInput = {
  generatorUnitId: string;
  provinceId: string;
  localityId: string;
  failureType: "manual" | "wear" | "overheat" | "fuel_system" | "mechanical" | "electrical";
  severity: "minor" | "major" | "critical";
  reason: string;
  conditionLossPercent: number;
  conditionBeforePercent?: number;
  requiredWork: number;
  fuelUnitsPerWork: number;
  sparePartsUnitsPerWork: number;
};

function createPowerGenerationIncident(input: PowerGenerationFailureInput) {
  const existing = db.prepare(`SELECT id, maintenance_order_id FROM power_generation_incidents
    WHERE generator_unit_id = ? AND status = 'open'`)
    .get(input.generatorUnitId) as { id: string; maintenance_order_id: string | null } | undefined;
  if (existing) return { created: false, incidentId: existing.id, orderId: existing.maintenance_order_id };

  const unit = db.prepare("SELECT condition_percent, status, unit_code, name FROM power_generation_units WHERE id = ?")
    .get(input.generatorUnitId) as {
      condition_percent: number; status: string; unit_code: string; name: string;
    } | undefined;
  if (!unit) throw new Error("GENERATOR_NOT_FOUND");
  const conditionBefore = Math.max(0, Math.min(100,
    input.conditionBeforePercent ?? unit.condition_percent));
  const conditionAfter = Math.max(0, conditionBefore - Math.max(0, input.conditionLossPercent));
  const incidentId = randomUUID();
  const orderId = randomUUID();
  const timestamp = now();
  const nextStatus = input.severity === "critical" ? "offline"
    : input.severity === "major" ? "maintenance" : unit.status;

  db.prepare(`UPDATE power_generation_units
    SET condition_percent = ?, status = ?, updated_at = ?
    WHERE id = ?`)
    .run(conditionAfter, nextStatus, timestamp, input.generatorUnitId);

  db.prepare(`INSERT INTO power_generation_incidents
    (id, generator_unit_id, province_id, locality_id, failure_type, severity, reason,
     condition_before_percent, condition_after_percent, previous_status,
     required_work, status, maintenance_order_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`)
    .run(
      incidentId, input.generatorUnitId, input.provinceId, input.localityId,
      input.failureType, input.severity, input.reason.slice(0, 240),
      conditionBefore, conditionAfter, unit.status, input.requiredWork, orderId, timestamp
    );

  const priority = input.severity === "critical" ? "emergency"
    : input.severity === "major" ? "high" : "normal";
  db.prepare(`INSERT INTO public_enterprise_maintenance_orders
    (id, company_id, province_id, locality_id, job_id, title, description, priority,
     required_work, fuel_units_per_work, spare_parts_units_per_work,
     status, created_at, generator_unit_id, power_generation_incident_id)
    VALUES (?, 'empresa-electrica', ?, ?, 'operario-electrico', ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`)
    .run(
      orderId, input.provinceId, input.localityId,
      "Reparación de " + unit.name + " (" + unit.unit_code + ")",
      input.reason, priority, input.requiredWork, input.fuelUnitsPerWork,
      input.sparePartsUnitsPerWork, timestamp, input.generatorUnitId, incidentId
    );

  audit(null, "power_grid.generator_failure_created", {
    incidentId, orderId, generatorUnitId: input.generatorUnitId,
    failureType: input.failureType, severity: input.severity,
    conditionBefore, conditionAfter
  });
  return { created: true, incidentId, orderId, conditionBefore, conditionAfter, status: nextStatus };
}

function settlePowerGenerationFuel(provinceId?: string) {
  const timestamp = now();
  const rows = db.prepare(`SELECT fp.unit_id, fp.province_id, fp.locality_id,
      fp.tank_capacity_liters, fp.fuel_quantity_liters, fp.consumption_liters_per_hour,
      fp.condition_wear_percent_per_hour, fp.last_settled_at,
      u.status, u.condition_percent
    FROM power_generation_fuel_profiles fp
    JOIN power_generation_units u ON u.id = fp.unit_id
    WHERE (? IS NULL OR fp.province_id = ?)
    ORDER BY fp.province_id, fp.unit_id`)
    .all(provinceId ?? null, provinceId ?? null) as PowerGenerationFuelProfileRow[];
  if (!rows.length) return [];

  return db.transaction(() => rows.map((row) => {
    const settlement = settlePowerFuelTank({
      capacityLiters: row.tank_capacity_liters,
      fuelLiters: row.fuel_quantity_liters,
      consumptionLitersPerHour: row.consumption_liters_per_hour,
      lastSettledAt: row.last_settled_at
    }, row.status === "online", timestamp);

    db.prepare(`UPDATE power_generation_fuel_profiles
      SET fuel_quantity_liters = ?, last_settled_at = ?, updated_at = ?
      WHERE unit_id = ?`)
      .run(settlement.fuelLiters, timestamp, timestamp, row.unit_id);

    const operatingHours = row.status === "online" && row.fuel_quantity_liters > 0
      ? Math.min(
        settlement.elapsedHours,
        row.consumption_liters_per_hour > 0
          ? row.fuel_quantity_liters / row.consumption_liters_per_hour
          : settlement.elapsedHours
      )
      : 0;
    const wearApplies = operatingHours > 0;
    const conditionLoss = wearApplies
      ? row.condition_wear_percent_per_hour * operatingHours
      : 0;
    const conditionAfterWear = Math.max(0, row.condition_percent - conditionLoss);
    db.prepare("UPDATE power_generation_units SET fuel_percent = ?, condition_percent = ?, updated_at = ? WHERE id = ?")
      .run(settlement.fuelPercent, conditionAfterWear, timestamp, row.unit_id);

    if (wearApplies && conditionAfterWear <= 45) {
      createPowerGenerationIncident({
        generatorUnitId: row.unit_id,
        provinceId: row.province_id,
        localityId: row.locality_id,
        failureType: "wear",
        severity: "major",
        reason: "Desgaste acumulado: el equipo alcanzó el límite preventivo de condición técnica.",
        conditionLossPercent: conditionLoss,
        conditionBeforePercent: row.condition_percent,
        requiredWork: 3,
        fuelUnitsPerWork: 4,
        sparePartsUnitsPerWork: 2
      });
    }

    if (settlement.consumedLiters > 0) {
      db.prepare(`INSERT INTO power_generation_fuel_events
        (id, idempotency_key, unit_id, province_id, locality_id, event_type,
         quantity_liters, remaining_liters, reason, created_at)
        VALUES (?, ?, ?, ?, ?, 'consumption', ?, ?, ?, ?)`)
        .run(randomUUID(), "fuel-consumption:" + randomUUID(), row.unit_id,
          row.province_id, row.locality_id, settlement.consumedLiters,
          settlement.fuelLiters, "Consumo automático durante la operación del generador.", timestamp);
    }

    return {
      unitId: row.unit_id,
      provinceId: row.province_id,
      localityId: row.locality_id,
      consumedLiters: settlement.consumedLiters,
      fuelLiters: settlement.fuelLiters,
      fuelPercent: settlement.fuelPercent
    };
  }))();
}

function processPowerFuelDeliveryArrivals() {
  const timestamp = now();
  const ready = db.prepare(`SELECT id, tanker_id, destination_province_id, destination_locality_id
    FROM power_fuel_delivery_orders
    WHERE status = 'in_transit' AND arrival_at IS NOT NULL AND arrival_at <= ?
    ORDER BY arrival_at, id`)
    .all(timestamp) as {
      id: string; tanker_id: string; destination_province_id: string;
      destination_locality_id: string;
    }[];
  if (!ready.length) return { arrived: 0, orders: [] };

  const orders = db.transaction(() => ready.map((order) => {
    const changed = db.prepare(`UPDATE power_fuel_delivery_orders
      SET status = 'arrived', updated_at = ?
      WHERE id = ? AND status = 'in_transit'`)
      .run(timestamp, order.id);
    if (changed.changes !== 1) return null;
    if (order.tanker_id) {
      db.prepare(`UPDATE power_fuel_tankers
        SET status = 'arrived', current_province_id = ?, current_locality_id = ?, updated_at = ?
        WHERE id = ?`)
        .run(order.destination_province_id, order.destination_locality_id, timestamp, order.tanker_id);
    }
    return order.id;
  }))().filter((id): id is string => Boolean(id));

  return { arrived: orders.length, orders };
}

type PowerStorageRow = {
  id: string;
  province_id: string;
  locality_id: string;
  unit_code: string;
  name: string;
  energy_capacity_kwh: number;
  energy_stored_kwh: number;
  max_output_kw: number;
  max_charge_kw: number;
  efficiency_percent: number;
  status: "online" | "maintenance" | "offline";
  last_flow_kw: number;
  last_settled_at: string;
};

type PowerStorageFlowPlan = { storageUnitId: string; flowKw: number };

function settlePowerStorageUnits(provinceId?: string) {
  const timestamp = now();
  const rows = db.prepare(`SELECT * FROM power_storage_units
    WHERE (? IS NULL OR province_id = ?)
    ORDER BY province_id, unit_code COLLATE NOCASE`)
    .all(provinceId ?? null, provinceId ?? null) as PowerStorageRow[];
  if (!rows.length) return [];

  const settled = db.transaction(() => rows.map((row) => {
    const settlement = settlePowerStorage({
      capacityKwh: row.energy_capacity_kwh,
      energyKwh: row.energy_stored_kwh,
      efficiencyPercent: row.efficiency_percent,
      lastFlowKw: row.last_flow_kw,
      lastSettledAt: row.last_settled_at
    }, timestamp);

    db.prepare(`UPDATE power_storage_units
      SET energy_stored_kwh = ?, last_settled_at = ?, updated_at = ?
      WHERE id = ?`)
      .run(settlement.energyKwh, timestamp, timestamp, row.id);

    if (Math.abs(settlement.energyDeltaKwh) > 0.000001) {
      const charging = settlement.energyDeltaKwh > 0;
      db.prepare(`INSERT INTO power_storage_events
        (id, idempotency_key, storage_unit_id, province_id, locality_id,
         event_type, quantity_kwh, energy_after_kwh, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          randomUUID(),
          "storage-settle:" + row.id + ":" + row.last_settled_at + ":" + timestamp,
          row.id, row.province_id, row.locality_id,
          charging ? "grid_charge" : "grid_discharge",
          Math.abs(settlement.energyDeltaKwh),
          settlement.energyKwh,
          charging ? "Carga automática con excedente de generación provincial."
            : "Descarga automática para cubrir demanda de circuitos gestionados.",
          timestamp
        );
    }

    return { ...row, energy_stored_kwh: settlement.energyKwh, last_settled_at: timestamp };
  }))();

  // Stop a previous automatic flow if a province has moved out of managed
  // dispatch or all its managed feeders have been disabled. First settle the
  // elapsed interval above, then freeze the battery at its resulting charge.
  const affectedProvinces = [...new Set(rows.map((row) => row.province_id))];
  for (const affectedProvinceId of affectedProvinces) {
    const managed = db.prepare(`SELECT COUNT(*) AS count
      FROM locality_power_circuits c
      LEFT JOIN province_power_grid g ON g.province_id = c.province_id
      WHERE c.province_id = ? AND c.is_enabled = 1
        AND (c.mode = 'managed' OR (c.mode = 'inherit' AND g.default_mode = 'managed'))`)
      .get(affectedProvinceId) as { count: number };
    if (managed.count === 0) {
      db.prepare(`UPDATE power_storage_units
        SET last_flow_kw = 0, last_settled_at = ?, updated_at = ?
        WHERE province_id = ? AND last_flow_kw <> 0`)
        .run(timestamp, timestamp, affectedProvinceId);
    }
  }
  return settled;
}

function planPowerStorageFlows(
  rows: PowerStorageRow[],
  requestedFlowKw: number
): PowerStorageFlowPlan[] {
  let remainingKw = Math.abs(Number.isFinite(requestedFlowKw) ? requestedFlowKw : 0);
  const charging = requestedFlowKw < 0;
  const ordered = [...rows].sort((a, b) => a.unit_code.localeCompare(b.unit_code));
  return ordered.map((row) => {
    if (row.status !== "online" || remainingKw <= 0) {
      return { storageUnitId: row.id, flowKw: 0 };
    }
    const powerLimit = charging ? row.max_charge_kw : row.max_output_kw;
    const requested = Math.min(remainingKw, powerLimit);
    const flowKw = limitPowerStorageFlow(
      row.energy_stored_kwh,
      row.energy_capacity_kwh,
      row.efficiency_percent,
      charging ? -requested : requested
    );
    remainingKw = Math.max(0, remainingKw - Math.abs(flowKw));
    return { storageUnitId: row.id, flowKw };
  });
}

function calculatePowerStorageDischargeNeed(
  generators: Parameters<typeof dispatchProvincialPower>[0],
  circuits: Parameters<typeof dispatchProvincialPower>[1]
): number {
  const initial = dispatchProvincialPower(generators, circuits);
  if (initial.deficitKw <= 0) return 0;

  // Backup is applied after generation is allocated in priority order. That
  // means extra battery power can replace backup at a high-priority feeder
  // before it reaches another feeder. A binary search simulates the actual
  // dispatcher so storage doesn't under- or over-discharge because of that.
  const totalDemandKw = circuits.reduce((sum, circuit) => sum + Math.max(0, circuit.demandKw), 0);
  let lowKw = 0;
  let highKw = totalDemandKw;
  for (let step = 0; step < 40; step++) {
    const midpointKw = (lowKw + highKw) / 2;
    const withStorage = dispatchProvincialPower([
      ...generators,
      {
        id: "__storage-sizing-probe__",
        capacityKw: midpointKw,
        availablePercent: 100,
        fuelPercent: 100,
        equipmentConditionPercent: 100,
        online: true
      }
    ], circuits);
    if (withStorage.deficitKw <= 0) highKw = midpointKw;
    else lowKw = midpointKw;
  }
  return Math.ceil(highKw * 1000) / 1000;
}

function persistPowerStorageFlows(provinceId: string, flows: PowerStorageFlowPlan[]) {
  const timestamp = now();
  const update = db.prepare(`UPDATE power_storage_units
    SET last_flow_kw = ?, updated_at = ?
    WHERE id = ? AND province_id = ?`);
  const transaction = db.transaction(() => {
    for (const flow of flows) update.run(flow.flowKw, timestamp, flow.storageUnitId, provinceId);
  });
  transaction();
}

function getPowerGridSnapshot(provinceId: string, localityId: string) {
  const infrastructure = getLocalityInfrastructure(provinceId, localityId);
  const grid = db.prepare("SELECT * FROM province_power_grid WHERE province_id = ?")
    .get(provinceId) as ProvincePowerGridRow | undefined;
  const circuit = db.prepare("SELECT * FROM locality_power_circuits WHERE province_id = ? AND locality_id = ?")
    .get(provinceId, localityId) as LocalityPowerCircuitRow | undefined;
  settlePowerGenerationFuel(provinceId);
  settlePowerStorageUnits(provinceId);
  const units = db.prepare(`SELECT u.id, u.unit_code, u.name, u.generation_type, u.capacity_kw,
      u.available_percent, u.fuel_percent, u.condition_percent, u.status,
      fp.locality_id AS fuel_locality_id,
      fp.tank_capacity_liters, fp.fuel_quantity_liters, fp.consumption_liters_per_hour,
      fp.condition_wear_percent_per_hour
    FROM power_generation_units u
    LEFT JOIN power_generation_fuel_profiles fp ON fp.unit_id = u.id
    WHERE u.province_id = ? ORDER BY u.name COLLATE NOCASE`)
    .all(provinceId) as {
      id: string; unit_code: string; name: string; generation_type: string;
      capacity_kw: number; available_percent: number; fuel_percent: number;
      condition_percent: number; status: string; fuel_locality_id: string | null;
      tank_capacity_liters: number | null; fuel_quantity_liters: number | null;
      consumption_liters_per_hour: number | null;
      condition_wear_percent_per_hour: number | null;
    }[];
  let storageRows = db.prepare(`SELECT * FROM power_storage_units
    WHERE province_id = ? ORDER BY unit_code COLLATE NOCASE`)
    .all(provinceId) as PowerStorageRow[];

  const generatorOutputKw = units.reduce((sum, unit) => sum + calculateGeneratorOutput({
    id: unit.id,
    capacityKw: unit.capacity_kw,
    availablePercent: unit.available_percent,
    fuelPercent: unit.fuel_percent,
    equipmentConditionPercent: unit.condition_percent,
    online: unit.status === "online"
  }), 0);
  const configured = Boolean(grid || circuit || units.length || storageRows.length);
  const mode = !circuit ? "manual"
    : circuit.mode !== "inherit" ? circuit.mode : grid?.default_mode ?? "manual";
  const baseAvailableGenerationKw = units.length ? generatorOutputKw : (grid?.available_generation_kw ?? 0);
  let availableGenerationKw = baseAvailableGenerationKw;
  let storageGenerationKw = 0;
  let storageChargingKw = 0;
  let storageFlowPlan: PowerStorageFlowPlan[] = [];
  const provinceDemandKw = grid?.total_demand_kw ?? 0;
  const mobileSiteDemandKw = (db.prepare(`SELECT COALESCE(SUM(power_consumption_kw), 0) AS total
    FROM locality_mobile_network_sites
    WHERE province_id = ? AND locality_id = ? AND active = 1`)
    .get(provinceId, localityId) as { total: number }).total;

  const managedCircuitCount = db.prepare(`SELECT COUNT(*) AS count
    FROM locality_power_circuits
    WHERE province_id = ? AND is_enabled = 1
      AND (mode = 'managed' OR (mode = 'inherit' AND ? = 'managed'))`)
    .get(provinceId, grid?.default_mode ?? "manual") as { count: number };
  if (managedCircuitCount.count === 0 && storageRows.some((row) => row.last_flow_kw !== 0)) {
    storageFlowPlan = storageRows.map((row) => ({ storageUnitId: row.id, flowKw: 0 }));
    persistPowerStorageFlows(provinceId, storageFlowPlan);
    storageRows = storageRows.map((row) => ({ ...row, last_flow_kw: 0 }));
  }

  let circuitSupplyPercent = infrastructure.electricity_available ? 100 : 0;
  let scheduledOutage = false;
  let outageReason = infrastructure.outage_reason;
  let estimatedNextChangeAt: string | null = null;
  let demandKw = (circuit?.demand_kw ?? 0) + mobileSiteDemandKw;
  let backupPowerKw = circuit?.backup_power_kw ?? 0;
  let priority = circuit?.priority ?? 3;
  let circuitCode = circuit?.circuit_code ?? "SIN CIRCUITO ASIGNADO";
  let allocatedGenerationKw = 0;
  let backupSupplyKw = 0;
  let suppliedKw = 0;
  let provincialDeficitKw = Math.max(0, (grid?.total_demand_kw ?? 0) - availableGenerationKw);

  if (circuit?.is_enabled === 0) {
    circuitSupplyPercent = 0;
    outageReason = "Circuito deshabilitado por administración.";
  } else if (mode === "rotational" && circuit && (grid || circuit)) {
    const cycleMinutes = grid?.rotation_cycle_minutes ?? 120;
    const outageMinutes = Math.min(cycleMinutes, grid?.rotation_outage_minutes ?? 0);
    const cycleStarted = new Date(grid?.cycle_started_at ?? circuit.updated_at).getTime();
    const elapsedMinutes = Math.max(0, (Date.now() - cycleStarted) / 60_000);
    const phase = ((elapsedMinutes + circuit.rotation_offset_minutes) % cycleMinutes + cycleMinutes) % cycleMinutes;
    scheduledOutage = phase < outageMinutes;

    // Rotation controls when a feeder may receive power; generation and
    // emergency backup still limit how much of its demand can be supplied.
    const circuitDemandTotal = db.prepare(`SELECT COALESCE(SUM(demand_kw), 0) AS total
      FROM locality_power_circuits
      WHERE province_id = ? AND is_enabled = 1
        AND (mode = 'rotational' OR (mode = 'inherit' AND ? = 'rotational'))`)
      .get(provinceId, grid?.default_mode ?? "manual") as { total: number };
    const mobileDemandTotal = db.prepare(`SELECT COALESCE(SUM(s.power_consumption_kw), 0) AS total
      FROM locality_mobile_network_sites s
      JOIN locality_power_circuits c
        ON c.province_id = s.province_id AND c.locality_id = s.locality_id
      WHERE s.province_id = ? AND s.active = 1 AND c.is_enabled = 1
        AND (c.mode = 'rotational' OR (c.mode = 'inherit' AND ? = 'rotational'))`)
      .get(provinceId, grid?.default_mode ?? "manual") as { total: number };
    const distributionDemandKw = circuitDemandTotal.total + mobileDemandTotal.total > 0
      ? circuitDemandTotal.total + mobileDemandTotal.total : provinceDemandKw;
    allocatedGenerationKw = demandKw > 0
      ? Math.min(demandKw, distributionDemandKw > 0
        ? availableGenerationKw * (demandKw / distributionDemandKw)
        : availableGenerationKw)
      : 0;
    backupSupplyKw = Math.min(
      Math.max(0, demandKw - allocatedGenerationKw),
      backupPowerKw
    );
    suppliedKw = Math.min(demandKw, allocatedGenerationKw + backupSupplyKw);
    circuitSupplyPercent = scheduledOutage ? 0
      : demandKw <= 0 ? 100
        : Math.max(0, Math.min(100, Math.round(suppliedKw / demandKw * 100)));

    const remainingMinutes = scheduledOutage ? outageMinutes - phase : cycleMinutes - phase;
    estimatedNextChangeAt = new Date(Date.now() + Math.max(0, remainingMinutes) * 60_000).toISOString();
    outageReason = scheduledOutage
      ? "Corte rotativo programado del circuito " + circuitCode + "."
      : circuitSupplyPercent >= 80
        ? "Servicio activo según el calendario rotativo del circuito " + circuitCode + "."
        : "Generación insuficiente para cubrir la demanda del circuito " + circuitCode + ".";
  } else if (mode === "managed" && circuit) {
    // Only circuits effectively assigned to managed dispatch consume this
    // generation pool. Explicit manual/rotational overrides remain independent.
    const dispatchCircuits = db.prepare(`SELECT c.locality_id, c.circuit_code, c.priority,
        c.demand_kw + COALESCE((
          SELECT SUM(s.power_consumption_kw) FROM locality_mobile_network_sites s
          WHERE s.province_id = c.province_id AND s.locality_id = c.locality_id AND s.active = 1
        ), 0) AS demand_kw,
        c.backup_power_kw
      FROM locality_power_circuits c
      WHERE c.province_id = ? AND c.is_enabled = 1
        AND (c.mode = 'managed' OR (c.mode = 'inherit' AND ? = 'managed'))
      ORDER BY c.locality_id ASC`)
      .all(provinceId, grid?.default_mode ?? "manual") as {
        locality_id: string; circuit_code: string; priority: number;
        demand_kw: number; backup_power_kw: number;
      }[];
    const managedDemandKw = dispatchCircuits.reduce((sum, entry) => sum + Math.max(0, entry.demand_kw), 0);
    const mappedCircuits = dispatchCircuits.map((entry) => ({
      id: entry.locality_id,
      demandKw: entry.demand_kw,
      // Database priority 1 is most important; the pure engine sorts higher
      // priorities first, so invert the 1..5 scale without losing ordering.
      priority: 6 - entry.priority,
      essential: entry.priority <= 2,
      backupPowerKw: entry.backup_power_kw
    }));
    const baseDispatchGenerators = units.length
      ? units.map((unit) => ({
        id: unit.id,
        capacityKw: unit.capacity_kw,
        availablePercent: unit.available_percent,
        fuelPercent: unit.fuel_percent,
        equipmentConditionPercent: unit.condition_percent,
        online: unit.status === "online"
      }))
      : (baseAvailableGenerationKw > 0 ? [{
        id: provinceId + "-configured-generation",
        capacityKw: baseAvailableGenerationKw,
        availablePercent: 100,
        fuelPercent: 100,
        equipmentConditionPercent: 100,
        online: true
      }] : []);
    const requiredDischargeKw = calculatePowerStorageDischargeNeed(
      baseDispatchGenerators,
      mappedCircuits
    );
    // Charge only when actual generation exceeds the full managed load. When
    // local backup can already cover a deficit, storage remains in reserve.
    const availableSurplusKw = Math.max(0, baseAvailableGenerationKw - managedDemandKw);
    const desiredStorageFlowKw = requiredDischargeKw > 0
      ? requiredDischargeKw
      : -availableSurplusKw;
    storageFlowPlan = planPowerStorageFlows(storageRows, desiredStorageFlowKw);
    persistPowerStorageFlows(provinceId, storageFlowPlan);
    const plannedStorageFlowById = new Map(storageFlowPlan.map((flow) => [flow.storageUnitId, flow.flowKw]));
    storageGenerationKw = storageFlowPlan.reduce((sum, flow) => sum + Math.max(0, flow.flowKw), 0);
    storageChargingKw = storageFlowPlan.reduce((sum, flow) => sum + Math.max(0, -flow.flowKw), 0);
    availableGenerationKw = Math.max(
      0,
      baseAvailableGenerationKw + storageGenerationKw - storageChargingKw
    );

    const generationScale = baseAvailableGenerationKw > 0
      ? Math.max(0, (baseAvailableGenerationKw - storageChargingKw) / baseAvailableGenerationKw)
      : 0;
    const dispatchGenerators = units.length
      ? units.map((unit) => ({
        id: unit.id,
        capacityKw: unit.capacity_kw,
        availablePercent: unit.available_percent * generationScale,
        fuelPercent: unit.fuel_percent,
        equipmentConditionPercent: unit.condition_percent,
        online: unit.status === "online"
      }))
      : (baseAvailableGenerationKw > storageChargingKw ? [{
        id: provinceId + "-configured-generation",
        capacityKw: baseAvailableGenerationKw - storageChargingKw,
        availablePercent: 100,
        fuelPercent: 100,
        equipmentConditionPercent: 100,
        online: true
      }] : []);
    for (const storage of storageRows) {
      const outputKw = Math.max(0, plannedStorageFlowById.get(storage.id) ?? 0);
      if (outputKw <= 0) continue;
      dispatchGenerators.push({
        id: "storage-" + storage.id,
        capacityKw: outputKw,
        availablePercent: 100,
        fuelPercent: 100,
        equipmentConditionPercent: 100,
        online: storage.status === "online"
      });
    }

    const dispatch = dispatchProvincialPower(
      dispatchGenerators,
      mappedCircuits
    );
    const allocation = dispatch.circuits.find((entry) => entry.circuitId === localityId);
    circuitSupplyPercent = allocation?.suppliedPercent ?? 0;
    allocatedGenerationKw = allocation?.allocatedGenerationKw ?? 0;
    backupSupplyKw = allocation?.backupSupplyKw ?? 0;
    suppliedKw = allocation?.suppliedKw ?? 0;
    provincialDeficitKw = dispatch.deficitKw;
    outageReason = circuitSupplyPercent >= 80
      ? "El despacho provincial cubre la demanda asignada a este circuito."
      : "Generación insuficiente: el despacho prioriza circuitos esenciales de la provincia.";
    demandKw = (dispatchCircuits.find(entry => entry.locality_id === localityId)?.demand_kw ?? 0)
      || dispatch.totalDemandKw;

  }

  const circuitEnabled = !circuit || circuit.is_enabled === 1;
  const available = !circuitEnabled ? false
    : mode === "manual"
      ? Boolean(infrastructure.electricity_available)
      : mode === "rotational"
        ? !scheduledOutage && circuitSupplyPercent >= (priority <= 2 ? 50 : 80)
        : circuitSupplyPercent >= (priority <= 2 ? 50 : 80);

  return {
    provinceId,
    localityId,
    configured,
    mode,
    circuitDisabled: !circuitEnabled,
    circuitCode,
    priority,
    electricityAvailable: available,
    scheduledOutage,
    supplyPercent: Math.max(0, Math.min(100, circuitSupplyPercent)),
    demandKw,
    backupPowerKw,
    allocatedGenerationKw,
    backupSupplyKw,
    suppliedKw,
    provincialDeficitKw,
    availableGenerationKw,
    totalDemandKw: provinceDemandKw,
    rotationCycleMinutes: grid?.rotation_cycle_minutes ?? null,
    rotationOutageMinutes: grid?.rotation_outage_minutes ?? null,
    estimatedNextChangeAt,
    outageReason: available ? "" : (outageReason || "Suministro eléctrico interrumpido."),
    generationUnits: units.map((unit) => ({
      id: unit.id,
      code: unit.unit_code,
      name: unit.name,
      type: unit.generation_type,
      capacityKw: unit.capacity_kw,
      availablePercent: unit.available_percent,
      fuelPercent: unit.fuel_percent,
      conditionPercent: unit.condition_percent,
      status: unit.status,
      fuelTank: unit.tank_capacity_liters === null ? null : {
        localityId: unit.fuel_locality_id,
        capacityLiters: unit.tank_capacity_liters,
        fuelLiters: unit.fuel_quantity_liters,
        fuelPercent: unit.fuel_percent,
        consumptionLitersPerHour: unit.consumption_liters_per_hour,
        conditionWearPercentPerHour: unit.condition_wear_percent_per_hour
      }
    })),
    baseGenerationKw: baseAvailableGenerationKw,
    storageGenerationKw,
    storageChargingKw,
    storageUnits: storageRows.map((storage) => ({
      id: storage.id,
      code: storage.unit_code,
      name: storage.name,
      localityId: storage.locality_id,
      capacityKwh: storage.energy_capacity_kwh,
      storedKwh: storage.energy_stored_kwh,
      energyPercent: storage.energy_capacity_kwh > 0
        ? Math.round(storage.energy_stored_kwh / storage.energy_capacity_kwh * 10000) / 100
        : 0,
      maxOutputKw: storage.max_output_kw,
      maxChargeKw: storage.max_charge_kw,
      efficiencyPercent: storage.efficiency_percent,
      status: storage.status,
      currentFlowKw: storageFlowPlan.find((flow) => flow.storageUnitId === storage.id)?.flowKw ?? storage.last_flow_kw
    })),
    updatedAt: infrastructure.updated_at
  };
}

function syncLocalityPowerState(provinceId: string, localityId: string) {
  const current = getLocalityInfrastructure(provinceId, localityId);
  const snapshot = getPowerGridSnapshot(provinceId, localityId);
  if (!snapshot.configured || (snapshot.mode === "manual" && !snapshot.circuitDisabled)) return snapshot;

  const previousAvailable = Boolean(current.electricity_available);
  const nextAvailable = snapshot.electricityAvailable;
  if (previousAvailable === nextAvailable) return snapshot;

  const timestamp = now();
  const reason = nextAvailable ? "" : snapshot.outageReason;
  if (!nextAvailable) {
    const chargers = db.prepare(`SELECT pc.character_id FROM player_phone_charging pc
      JOIN characters c ON c.id = pc.character_id
      WHERE c.province_id = ? AND c.locality_id = ? AND pc.is_charging = 1`)
      .all(provinceId, localityId) as { character_id: string }[];
    for (const charger of chargers) updatePhoneBattery(charger.character_id);
    for (const charger of chargers) {
      db.prepare("UPDATE player_phone_charging SET is_charging = 0, updated_at = ? WHERE character_id = ?")
        .run(timestamp, charger.character_id);
    }
  }

  db.prepare(`UPDATE locality_infrastructure SET electricity_available = ?, outage_reason = ?, updated_at = ?
    WHERE province_id = ? AND locality_id = ?`)
    .run(nextAvailable ? 1 : 0, reason, timestamp, provinceId, localityId);

  if (previousAvailable && !nextAvailable) {
    db.prepare(`INSERT INTO locality_service_incidents
      (id, province_id, locality_id, service_type, title, description, required_work, completed_work, status, created_at)
      VALUES (?, ?, ?, 'electricity', ?, ?, ?, 0, 'open', ?)`)
      .run(
        randomUUID(), provinceId, localityId, "Corte eléctrico programado o despacho limitado",
        reason, getPublicServiceRepairWorkRequirement(provinceId, localityId, "electricity"), timestamp
      );
    notifyLocalityCharacters(provinceId, localityId, "electricity", "outage", reason, timestamp);
  } else if (!previousAvailable && nextAvailable) {
    db.prepare(`UPDATE locality_service_incidents
      SET status = 'resolved', resolved_at = ?
      WHERE province_id = ? AND locality_id = ? AND service_type = 'electricity' AND status = 'open'`)
      .run(timestamp, provinceId, localityId);
    notifyLocalityCharacters(provinceId, localityId, "electricity", "restored", "", timestamp);
  }

  db.prepare(`INSERT INTO power_grid_events
    (id, province_id, locality_id, circuit_code, previous_available,
      current_available, mode, reason, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      randomUUID(), provinceId, localityId, snapshot.circuitCode,
      previousAvailable ? 1 : 0, nextAvailable ? 1 : 0,
      snapshot.mode, reason, snapshot.mode === "rotational" ? "schedule" : "dispatch", timestamp
    );
  syncPublicEnterpriseOperations(provinceId, localityId);
  return { ...snapshot, updatedAt: timestamp, outageReason: reason };
}

const NATIONAL_POWER_FEED_URL = "https://elalambique.net/datos/apagones-une.json";
const PROVINCIAL_POWER_FEED_URL = "https://elalambique.net/datos/apagones-provincias.json";
let provincialPowerFeedCheckedAt = 0;
const LIVE_TELECOM_INDEX_URL = "https://internet.cubapk.com/indice";
let nationalPowerFeedCheckedAt = 0;
let provincialTelecomFeedCheckedAt = 0;
let liveTelecomIndexCheckedAt = 0;
type LiveTelecomIndexCache = {
  status: string;
  index: number | null;
  downloadMbps: number | null;
  latencyMs: number | null;
  sourceUpdatedText: string | null;
  source: string;
  sourceUrl: string;
  retrievedAt: string;
};

const savedTelecomIndex = db.prepare("SELECT status, index_value, download_mbps, latency_ms, source_updated_text, source_name, source_url, retrieved_at FROM national_telecom_observations WHERE id = 'cuba'")
  .get() as {
    status: string; index_value: number | null; download_mbps: number | null;
    latency_ms: number | null; source_updated_text: string | null;
    source_name: string; source_url: string; retrieved_at: string;
  } | undefined;

let liveTelecomIndexCache: LiveTelecomIndexCache | null = savedTelecomIndex ? {
  status: savedTelecomIndex.status,
  index: savedTelecomIndex.index_value,
  downloadMbps: savedTelecomIndex.download_mbps,
  latencyMs: savedTelecomIndex.latency_ms,
  sourceUpdatedText: savedTelecomIndex.source_updated_text,
  source: savedTelecomIndex.source_name,
  sourceUrl: savedTelecomIndex.source_url,
  retrievedAt: savedTelecomIndex.retrieved_at
} : null;

function findDatedPowerRows(value: unknown, depth = 0): Record<string, any>[] {
  if (depth > 5 || !value || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    const rows = value.filter((entry) => entry && typeof entry === "object"
      && typeof entry.date === "string"
      && /^\d{4}-\d{2}-\d{2}$/.test(entry.date)
      && ("forecast_peak_mw" in entry || "peak_available_mw" in entry || "peak_deficit_mw" in entry));
    if (rows.length) return rows as Record<string, any>[];
    for (const entry of value) {
      const rowsFound = findDatedPowerRows(entry, depth + 1);
      if (rowsFound.length) return rowsFound;
    }
    return [];
  }
  for (const nested of Object.values(value as Record<string, unknown>)) {
    const rowsFound = findDatedPowerRows(nested, depth + 1);
    if (rowsFound.length) return rowsFound;
  }
  return [];
}

async function refreshNationalPowerFeed(force = false) {
  if (process.env.NODE_ENV === "test") return { refreshed: false, reason: "test-mode" };
  if (!force && Date.now() - nationalPowerFeedCheckedAt < 60 * 60 * 1000)
    return { refreshed: false, reason: "cache" };
  nationalPowerFeedCheckedAt = Date.now();
  try {
    const response = await fetch(NATIONAL_POWER_FEED_URL, {
      headers: { accept: "application/json", "user-agent": "CubaDrak/1.0 (public data importer)" },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const payload = await response.json() as Record<string, any>;
    const rows = findDatedPowerRows(payload);
    if (!rows.length) throw new Error("El archivo no contiene filas diarias reconocibles.");
    const metadataUpdated = typeof payload.updated === "string" ? payload.updated : now();
    const importTime = now();
    const upsert = db.prepare(`INSERT INTO national_power_observations
      (date, peak_available_mw, peak_demand_mw, peak_deficit_mw, forecast_affected_mw,
        source_name, source_url, source_data_url, source_note, caveat, imported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET
        peak_available_mw = excluded.peak_available_mw,
        peak_demand_mw = excluded.peak_demand_mw,
        peak_deficit_mw = excluded.peak_deficit_mw,
        forecast_affected_mw = excluded.forecast_affected_mw,
        source_note = excluded.source_note,
        imported_at = excluded.imported_at`);
    let imported = 0;
    const validNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
    for (const row of rows) {
      const available = validNumber(row.peak_available_mw) ? row.peak_available_mw : null;
      const demand = validNumber(row.peak_demand_mw) ? row.peak_demand_mw : null;
      const deficit = validNumber(row.peak_deficit_mw) ? row.peak_deficit_mw
        : available !== null && demand !== null ? Math.max(0, demand - available) : null;
      const forecastAffected = validNumber(row.forecast_peak_mw) ? row.forecast_peak_mw : null;
      if (available === null || demand === null || deficit === null || forecastAffected === null) continue;
      const note = "Pronóstico de pico de la UNE. Parte nacional actualizado por la fuente: " + metadataUpdated
        + (row.units_broken ? " · Unidades averiadas: " + row.units_broken : "")
        + (row.units_maintenance ? " · En mantenimiento: " + row.units_maintenance : "");
      upsert.run(
        row.date, available, demand, deficit, forecastAffected,
        "El Alambique, datos diarios del parte UNE",
        "https://elalambique.net/datos/",
        NATIONAL_POWER_FEED_URL,
        note,
        "Cifras nacionales de previsión y referencia; no indican qué circuito local está cortado ni asignan MW a cada provincia.",
        importTime
      );
      imported += 1;
    }
    if (!imported) throw new Error("No se encontraron filas con todas las cifras nacionales requeridas.");
    db.prepare(`DELETE FROM national_power_observations
      WHERE date NOT IN (SELECT date FROM national_power_observations ORDER BY date DESC LIMIT 90)`).run();
    return { refreshed: true, imported, sourceUpdated: metadataUpdated };
  } catch (error) {
    console.warn("[CubaDrak] No se pudo actualizar el parte nacional de electricidad:", error);
    nationalPowerFeedCheckedAt = Date.now() - 55 * 60 * 1000;
    return { refreshed: false, reason: error instanceof Error ? error.message : "fetch-failed" };
  }
}

function findDatedProvincePowerRows(value: unknown, depth = 0): Record<string, any>[] {
  if (depth > 6 || !value || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    const rows = value.filter((entry) => entry && typeof entry === "object"
      && typeof entry.date === "string"
      && /^\d{4}-\d{2}-\d{2}$/.test(entry.date)
      && typeof entry.province === "string");
    if (rows.length) return rows as Record<string, any>[];
    for (const entry of value) {
      const nested = findDatedProvincePowerRows(entry, depth + 1);
      if (nested.length) return nested;
    }
    return [];
  }
  for (const nestedValue of Object.values(value as Record<string, unknown>)) {
    const nested = findDatedProvincePowerRows(nestedValue, depth + 1);
    if (nested.length) return nested;
  }
  return [];
}

async function refreshProvincialPowerFeed(force = false) {
  if (process.env.NODE_ENV === "test") return { refreshed: false, reason: "test-mode" };
  if (!force && Date.now() - provincialPowerFeedCheckedAt < 60 * 60 * 1000)
    return { refreshed: false, reason: "cache" };
  provincialPowerFeedCheckedAt = Date.now();
  try {
    const response = await fetch(PROVINCIAL_POWER_FEED_URL, {
      headers: { accept: "application/json", "user-agent": "CubaDrak/1.0 (public provincial power importer)" },
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const payload = await response.json() as Record<string, any>;
    const rows = findDatedProvincePowerRows(payload);
    if (!rows.length) throw new Error("El archivo no contiene reportes provinciales reconocibles.");
    const { PROVINCES } = await import("./world-data.js");
    const knownProvinces = new Set(PROVINCES.map((province) => province.id));
    const feedUpdatedAt = typeof payload.updated === "string" ? payload.updated : now();
    const importedAt = now();
    const asNumberOrNull = (value: unknown) => {
      if (typeof value !== "number" && typeof value !== "string") return null;
      if (value === "") return null;
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    };
    const asTextOrNull = (value: unknown) =>
      typeof value === "string" && value.trim() ? value.trim() : null;
    const upsert = db.prepare(`INSERT INTO province_power_observations
      (date, province_id, province_name, source_name, max_outage_mw, max_outage_time,
        share_of_national_pct, latest_outage_mw, latest_outage_time, latest_served_mw,
        latest_served_time, service_hours_min, service_hours_max, circuits_affected,
        average_outage, longest_outage_circuit, longest_outage_duration,
        highlights_json, source_posts_json, feed_updated_at, imported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(date, province_id) DO UPDATE SET
        province_name = excluded.province_name,
        source_name = excluded.source_name,
        max_outage_mw = excluded.max_outage_mw,
        max_outage_time = excluded.max_outage_time,
        share_of_national_pct = excluded.share_of_national_pct,
        latest_outage_mw = excluded.latest_outage_mw,
        latest_outage_time = excluded.latest_outage_time,
        latest_served_mw = excluded.latest_served_mw,
        latest_served_time = excluded.latest_served_time,
        service_hours_min = excluded.service_hours_min,
        service_hours_max = excluded.service_hours_max,
        circuits_affected = excluded.circuits_affected,
        average_outage = excluded.average_outage,
        longest_outage_circuit = excluded.longest_outage_circuit,
        longest_outage_duration = excluded.longest_outage_duration,
        highlights_json = excluded.highlights_json,
        source_posts_json = excluded.source_posts_json,
        feed_updated_at = excluded.feed_updated_at,
        imported_at = excluded.imported_at`);
    let imported = 0;
    const importRows = db.transaction(() => {
      for (const row of rows) {
        const provinceId = String(row.province ?? "");
        if (!knownProvinces.has(provinceId) || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
        const provinceName = String(row.province_name ?? provinceId);
        const sourceName = String(row.source ?? "Empresa eléctrica provincial");
        const highlights = Array.isArray(row.highlights)
          ? row.highlights.filter((entry: unknown) => typeof entry === "string").slice(0, 3)
          : typeof row.highlights === "string"
            ? row.highlights.split(/\s*;\s*/).map((entry: string) => entry.trim()).filter(Boolean).slice(0, 3)
            : [];
        const sourcePostValues = Array.isArray(row.source_posts)
          ? row.source_posts
          : typeof row.source_posts === "string" ? row.source_posts.split(/\s+/) : [];
        const sourcePosts = sourcePostValues
          .filter((entry: unknown) => typeof entry === "string" && /^https:\/\//i.test(entry.trim()))
          .map((entry: string) => entry.trim())
          .slice(0, 10);
        const circuits = asNumberOrNull(row.circuits_affected);
        upsert.run(
          row.date, provinceId, provinceName, sourceName,
          asNumberOrNull(row.max_outage_mw),
          asTextOrNull(row.max_outage_time),
          asNumberOrNull(row.share_of_national_pct),
          asNumberOrNull(row.latest_outage_mw),
          asTextOrNull(row.latest_outage_time),
          asNumberOrNull(row.latest_served_mw),
          asTextOrNull(row.latest_served_time),
          asNumberOrNull(row.service_hours_min),
          asNumberOrNull(row.service_hours_max),
          circuits === null ? null : Math.round(circuits),
          asTextOrNull(row.average_outage),
          asTextOrNull(row.longest_outage_circuit),
          asTextOrNull(row.longest_outage_duration),
          JSON.stringify(highlights),
          JSON.stringify(sourcePosts),
          feedUpdatedAt,
          importedAt
        );
        imported += 1;
      }
    });
    importRows();
    if (!imported) throw new Error("No se encontraron reportes con provincias y fechas válidas.");
    db.prepare(`DELETE FROM province_power_observations
      WHERE date < date('now', '-120 days')`).run();
    return {
      refreshed: true, imported,
      reportedDate: rows.reduce((latest, row) => row.date > latest ? row.date : latest, "0000-00-00"),
      feedUpdatedAt
    };
  } catch (error) {
    console.warn("[CubaDrak] No se pudieron actualizar los reportes provinciales de electricidad:", error);
    // Retry after five minutes rather than waiting a full hour after a transient failure.
    provincialPowerFeedCheckedAt = Date.now() - 55 * 60 * 1000;
    return { refreshed: false, reason: error instanceof Error ? error.message : "fetch-failed" };
  }
}

async function refreshProvinceTelecomObservations(force = false) {
  if (process.env.NODE_ENV === "test") return { refreshed: false, reason: "test-mode" };
  if (!force && Date.now() - provincialTelecomFeedCheckedAt < 6 * 60 * 60 * 1000)
    return { refreshed: false, reason: "cache" };
  provincialTelecomFeedCheckedAt = Date.now();
  try {
    const response = await fetch(TELECOM_OBSERVATION_SOURCE.url, {
      headers: { accept: "text/html", "user-agent": "CubaDrak/1.0 (provincial Internet data)" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const observations = parseProvinceTelecomPage(await response.text());
    if (observations.length < 12)
      throw new Error("La página no devolvió suficientes mediciones provinciales válidas.");

    const update = db.prepare(`UPDATE province_telecom_observations
      SET download_mbps = ?, upload_mbps = ?, latency_ms = ?, sample_count = ?, imported_at = ?
      WHERE province_id = ?`);
    const importedAt = now();
    let updated = 0;
    const apply = db.transaction(() => {
      for (const observation of observations) {
        updated += update.run(
          observation.downloadMbps,
          observation.uploadMbps,
          observation.latencyMs,
          observation.sampleCount,
          importedAt,
          observation.provinceId
        ).changes;
      }
    });
    apply();
    if (updated < 12)
      throw new Error("Las mediciones obtenidas no coinciden con el catálogo provincial del juego.");
    return { refreshed: true, updated, importedAt, sourceWindowHours: TELECOM_OBSERVATION_SOURCE.windowHours };
  } catch (error) {
    console.warn("[CubaDrak] No se pudieron actualizar las mediciones provinciales de Internet:", error);
    // Retry after 30 minutes if the source is temporarily unavailable.
    provincialTelecomFeedCheckedAt = Date.now() - 5.5 * 60 * 60 * 1000;
    return { refreshed: false, reason: error instanceof Error ? error.message : "fetch-failed" };
  }
}

async function getLiveTelecomIndex(force = false) {
  if (process.env.NODE_ENV === "test") return null;
  if (!force && liveTelecomIndexCheckedAt > 0 && Date.now() - liveTelecomIndexCheckedAt < 5 * 60 * 1000)
    return liveTelecomIndexCache;
  liveTelecomIndexCheckedAt = Date.now();
  try {
    const response = await fetch(LIVE_TELECOM_INDEX_URL, {
      headers: { accept: "text/html", "user-agent": "CubaDrak/1.0 (public monitoring)" },
      signal: AbortSignal.timeout(6000)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const html = await response.text();
    const visible = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/\s+/g, " ");
    const decimal = (pattern: RegExp) => {
      const match = visible.match(pattern);
      if (!match) return null;
      const parsed = Number(match[1].replace(",", "."));
      return Number.isFinite(parsed) ? parsed : null;
    };
    const score = decimal(/(?:^|\s)(\d{1,3})\s*\/\s*100(?:\s|$)/);
    const download = decimal(/Descarga\s*\(Cuba\)\s*([\d.,]+)\s*Mbps/i);
    const latency = decimal(/Latencia\s*\(Cuba\)\s*([\d.,]+)\s*ms/i);
    const updated = visible.match(/Actualizado:\s*([^|]{5,60}?)(?:\s+Descarga|\s+Latencia|$)/i)?.[1]?.trim() ?? null;
    const status = /BLOQUEADO/i.test(visible) ? "Bloqueado"
      : /DEGRADADO/i.test(visible) ? "Degradado"
        : /OPERATIVO/i.test(visible) ? "Operativo" : "Sin clasificación";
    if (score === null && download === null && latency === null)
      throw new Error("La página no devolvió valores de conexión reconocibles.");
    liveTelecomIndexCache = {
      status, index: score, downloadMbps: download, latencyMs: latency,
      sourceUpdatedText: updated,
      source: "Cuba Internet Monitor / CubaPK y elTOQUE",
      sourceUrl: LIVE_TELECOM_INDEX_URL,
      retrievedAt: now()
    };
    db.prepare(`INSERT INTO national_telecom_observations
      (id, status, index_value, download_mbps, latency_ms, source_updated_text,
        source_name, source_url, retrieved_at)
      VALUES ('cuba', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        index_value = excluded.index_value,
        download_mbps = excluded.download_mbps,
        latency_ms = excluded.latency_ms,
        source_updated_text = excluded.source_updated_text,
        source_name = excluded.source_name,
        source_url = excluded.source_url,
        retrieved_at = excluded.retrieved_at`)
      .run(
        liveTelecomIndexCache.status,
        liveTelecomIndexCache.index,
        liveTelecomIndexCache.downloadMbps,
        liveTelecomIndexCache.latencyMs,
        liveTelecomIndexCache.sourceUpdatedText,
        liveTelecomIndexCache.source,
        liveTelecomIndexCache.sourceUrl,
        liveTelecomIndexCache.retrievedAt
      );
    return liveTelecomIndexCache;
  } catch (error) {
    console.warn("[CubaDrak] No se pudo actualizar el indicador nacional de Internet:", error);
    return liveTelecomIndexCache;
  }
}

function getPublicEnterpriseOperation(companyId: string, provinceId: string, localityId: string) {
  return syncPublicEnterpriseOperations(provinceId, localityId)
    .find((company) => company.id === companyId)?.operation ?? null;
}

type PublicEnterpriseStaffingConfigRow = {
  required_staff_count: number; npc_day_staff_count: number; npc_night_staff_count: number;
  day_shift_start_hour: number; day_shift_end_hour: number; updated_at: string;
};
type PublicEnterpriseStaffingState = ReturnType<typeof calculatePublicEnterpriseStaffing> & {
  npcDayStaffCount: number; npcNightStaffCount: number;
  dayShiftStartHour: number; dayShiftEndHour: number;
  shiftLabel: "Día" | "Noche"; updatedAt: string;
  npcRoster: { id: string; displayName: string; jobTitle: string; shiftType: "day" | "night" }[];
};
type PublicEnterpriseResourceState = {
  staffingCoveragePercent: number; staffingCeilingPercent: number;
  fuelReservePercent: number; sparePartsPercent: number; equipmentConditionPercent: number;
  notes: string; updatedAt: string | null;
};

function ensurePublicEnterpriseStaffingConfig(companyId: string, provinceId: string, localityId: string): PublicEnterpriseStaffingConfigRow {
  const defaults = PUBLIC_ENTERPRISE_STAFFING_DEFAULTS[companyId] ?? {
    requiredStaffCount: 6, npcDayStaffCount: 3, npcNightStaffCount: 2,
    dayShiftStartHour: 6, dayShiftEndHour: 18
  };
  db.prepare(`INSERT OR IGNORE INTO public_enterprise_staffing
    (company_id, province_id, locality_id, required_staff_count, npc_day_staff_count,
      npc_night_staff_count, day_shift_start_hour, day_shift_end_hour, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(companyId, provinceId, localityId, defaults.requiredStaffCount,
      defaults.npcDayStaffCount, defaults.npcNightStaffCount,
      defaults.dayShiftStartHour, defaults.dayShiftEndHour, now());
  const row = db.prepare(`SELECT required_staff_count, npc_day_staff_count, npc_night_staff_count,
      day_shift_start_hour, day_shift_end_hour, updated_at
    FROM public_enterprise_staffing WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
    .get(companyId, provinceId, localityId) as PublicEnterpriseStaffingConfigRow | undefined;
  if (!row) throw new Error("No se pudo consultar la plantilla de la empresa pública.");
  return row;
}

const PUBLIC_ENTERPRISE_STAFF_TITLES: Record<string, string[]> = {
  "empresa-electrica": ["Operador de circuito", "Brigadista de redes", "Técnico de subestación", "Despachador eléctrico"],
  "telecomunicaciones": ["Técnico de antenas", "Operador de red", "Instalador de enlaces", "Especialista de transmisión"],
  "comercio-abastecimiento": ["Dependiente", "Almacenista", "Controlador de inventario", "Despachador de mercancías"],
  "transporte-provincial": ["Conductor de guardia", "Mecánico", "Despachador de rutas", "Auxiliar de terminal"]
};
const PUBLIC_ENTERPRISE_NPC_NAMES = [
  "María Elena", "Jorge Luis", "Yadira", "Roberto", "Dania", "Ernesto",
  "Yuliet", "Manuel", "Liset", "Rubén", "Yasmani", "Teresa",
  "Carlos Manuel", "Mabel", "Orlando", "Yanet"
];

function ensurePublicEnterpriseNpcRoster(companyId: string, provinceId: string, localityId: string,
  dayCount: number, nightCount: number) {
  const titles = PUBLIC_ENTERPRISE_STAFF_TITLES[companyId] ?? ["Operario de guardia"];
  const insert = db.prepare(`INSERT OR IGNORE INTO public_enterprise_npc_staff
    (id, company_id, province_id, locality_id, roster_slot, shift_type, display_name, job_title, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`);
  for (const [shiftType, count] of [["day", dayCount], ["night", nightCount]] as const) {
    db.prepare(`UPDATE public_enterprise_npc_staff SET status = 'inactive'
      WHERE company_id = ? AND province_id = ? AND locality_id = ? AND shift_type = ? AND roster_slot > ?`)
      .run(companyId, provinceId, localityId, shiftType, count);
    for (let slot = 1; slot <= count; slot += 1) {
      const seed = companyId + ":" + provinceId + ":" + localityId + ":" + shiftType + ":" + slot;
      const hash = createHash("sha256").update(seed).digest("hex");
      const nameIndex = Number.parseInt(hash.slice(0, 8), 16) % PUBLIC_ENTERPRISE_NPC_NAMES.length;
      const titleIndex = Number.parseInt(hash.slice(8, 16), 16) % titles.length;
      insert.run("npc-" + hash.slice(0, 28), companyId, provinceId, localityId, slot, shiftType,
        PUBLIC_ENTERPRISE_NPC_NAMES[nameIndex], titles[titleIndex], now());
      db.prepare(`UPDATE public_enterprise_npc_staff SET status = 'active'
        WHERE company_id = ? AND province_id = ? AND locality_id = ? AND shift_type = ? AND roster_slot = ?`)
        .run(companyId, provinceId, localityId, shiftType, slot);
    }
  }
}

function getPublicEnterpriseStaffingState(companyId: string, provinceId: string, localityId: string, staffingCeilingPercent = 100): PublicEnterpriseStaffingState {
  const config = ensurePublicEnterpriseStaffingConfig(companyId, provinceId, localityId);
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Havana", hour: "2-digit", hourCycle: "h23"
  }).format(new Date()));
  const isDayShift = config.day_shift_start_hour < config.day_shift_end_hour
    ? hour >= config.day_shift_start_hour && hour < config.day_shift_end_hour
    : hour >= config.day_shift_start_hour || hour < config.day_shift_end_hour;
  ensurePublicEnterpriseNpcRoster(companyId, provinceId, localityId,
    config.npc_day_staff_count, config.npc_night_staff_count);
  const shiftType = isDayShift ? "day" : "night";
  const npcRoster = db.prepare(`SELECT id, display_name, job_title
    FROM public_enterprise_npc_staff WHERE company_id = ? AND province_id = ? AND locality_id = ?
      AND shift_type = ? AND status = 'active'
    ORDER BY roster_slot LIMIT 100`)
    .all(companyId, provinceId, localityId, shiftType) as { id: string; display_name: string; job_title: string }[];
  const npcStaffOnDutyCount = npcRoster.length;
  const playerCounts = db.prepare(`SELECT
      COUNT(DISTINCT pe.character_id) AS employee_count,
      COUNT(DISTINCT CASE WHEN ws.id IS NOT NULL THEN pe.character_id END) AS on_shift_count
    FROM player_employments pe
    JOIN characters c ON c.id = pe.character_id
    LEFT JOIN player_work_shifts ws
      ON ws.character_id = pe.character_id AND ws.company_id = pe.company_id AND ws.status = 'active'
    WHERE pe.company_id = ? AND pe.status = 'active'
      AND c.province_id = ? AND c.locality_id = ?`)
    .get(companyId, provinceId, localityId) as { employee_count: number; on_shift_count: number };
  return {
    ...calculatePublicEnterpriseStaffing({
      requiredStaffCount: config.required_staff_count,
      npcStaffOnDutyCount,
      playerEmployeesCount: playerCounts.employee_count,
      playerOnShiftCount: playerCounts.on_shift_count,
      staffingCeilingPercent
    }),
    npcDayStaffCount: config.npc_day_staff_count, npcNightStaffCount: config.npc_night_staff_count,
    dayShiftStartHour: config.day_shift_start_hour, dayShiftEndHour: config.day_shift_end_hour,
    shiftLabel: isDayShift ? "Día" : "Noche", updatedAt: config.updated_at,
    npcRoster: npcRoster.map((npc) => ({
      id: npc.id, displayName: npc.display_name, jobTitle: npc.job_title, shiftType
    }))
  };
}

type PublicEnterpriseStockType = "fuel" | "spare_parts";
type PublicEnterpriseStockRow = { quantity_units: number; capacity_units: number; updated_at: string };
const PUBLIC_ENTERPRISE_STOCK_CAPACITIES: Record<string, { fuel: number; spare_parts: number }> = {
  "empresa-electrica": { fuel: 1800, spare_parts: 160 },
  "telecomunicaciones": { fuel: 900, spare_parts: 120 },
  "comercio-abastecimiento": { fuel: 450, spare_parts: 90 },
  "transporte-provincial": { fuel: 3200, spare_parts: 160 },
  "empresa-acueducto": { fuel: 1400, spare_parts: 220 }
};

function ensurePublicEnterpriseStock(companyId: string, provinceId: string, localityId: string,
  resourceType: PublicEnterpriseStockType): PublicEnterpriseStockRow {
  const existing = db.prepare(`SELECT quantity_units, capacity_units, updated_at
    FROM public_enterprise_stock WHERE company_id = ? AND province_id = ? AND locality_id = ? AND resource_type = ?`)
    .get(companyId, provinceId, localityId, resourceType) as PublicEnterpriseStockRow | undefined;
  if (existing) return existing;
  const capacity = PUBLIC_ENTERPRISE_STOCK_CAPACITIES[companyId]?.[resourceType] ?? (resourceType === "fuel" ? 500 : 80);
  const legacy = db.prepare(`SELECT fuel_reserve_percent, spare_parts_percent
    FROM public_enterprise_resource_controls WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
    .get(companyId, provinceId, localityId) as { fuel_reserve_percent: number; spare_parts_percent: number } | undefined;
  const oldPercent = resourceType === "fuel" ? legacy?.fuel_reserve_percent ?? 100 : legacy?.spare_parts_percent ?? 100;
  const initial = Math.max(0, Math.min(capacity, Math.round(capacity * oldPercent / 100)));
  const timestamp = now();
  const inserted = db.prepare(`INSERT OR IGNORE INTO public_enterprise_stock
    (company_id, province_id, locality_id, resource_type, quantity_units, capacity_units, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(companyId, provinceId, localityId, resourceType, initial, capacity, timestamp);
  if (inserted.changes === 1 && initial > 0) db.prepare(`INSERT OR IGNORE INTO public_enterprise_stock_movements
    (id, idempotency_key, company_id, province_id, locality_id, resource_type, movement_type,
     quantity_delta, quantity_after, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'opening_balance', ?, ?, ?, ?)`)
    .run(randomUUID(), "opening:" + companyId + ":" + provinceId + ":" + localityId + ":" + resourceType,
      companyId, provinceId, localityId, resourceType, initial, initial,
      "Saldo inicial simulado; no representa inventario real medido.", timestamp);
  const row = db.prepare(`SELECT quantity_units, capacity_units, updated_at FROM public_enterprise_stock
    WHERE company_id = ? AND province_id = ? AND locality_id = ? AND resource_type = ?`)
    .get(companyId, provinceId, localityId, resourceType) as PublicEnterpriseStockRow | undefined;
  if (!row) throw new Error("No se pudo inicializar el inventario público.");
  return row;
}

function getPublicEnterpriseStockState(companyId: string, provinceId: string, localityId: string) {
  const fuel = ensurePublicEnterpriseStock(companyId, provinceId, localityId, "fuel");
  const parts = ensurePublicEnterpriseStock(companyId, provinceId, localityId, "spare_parts");
  return {
    fuel: { quantityUnits: fuel.quantity_units, capacityUnits: fuel.capacity_units, unitLabel: "L",
      percent: Math.round(fuel.quantity_units / fuel.capacity_units * 100) },
    spareParts: { quantityUnits: parts.quantity_units, capacityUnits: parts.capacity_units, unitLabel: "piezas",
      percent: Math.round(parts.quantity_units / parts.capacity_units * 100) }
  };
}

function updatePublicEnterpriseStockPercentages(companyId: string, provinceId: string, localityId: string) {
  const fuel = ensurePublicEnterpriseStock(companyId, provinceId, localityId, "fuel");
  const parts = ensurePublicEnterpriseStock(companyId, provinceId, localityId, "spare_parts");
  const row = db.prepare(`SELECT staffing_coverage_percent, equipment_condition_percent, notes
    FROM public_enterprise_resource_controls WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
    .get(companyId, provinceId, localityId) as {
      staffing_coverage_percent: number; equipment_condition_percent: number;
      notes: string | null;
    } | undefined;
  db.prepare(`INSERT INTO public_enterprise_resource_controls
    (company_id, province_id, locality_id, staffing_coverage_percent, fuel_reserve_percent,
     spare_parts_percent, equipment_condition_percent, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(company_id, province_id, locality_id) DO UPDATE SET
      fuel_reserve_percent = excluded.fuel_reserve_percent,
      spare_parts_percent = excluded.spare_parts_percent, updated_at = excluded.updated_at`)
    .run(companyId, provinceId, localityId, row?.staffing_coverage_percent ?? 100,
      Math.round(fuel.quantity_units / fuel.capacity_units * 100),
      Math.round(parts.quantity_units / parts.capacity_units * 100),
      row?.equipment_condition_percent ?? 100, row?.notes ?? "", now());
}

function changePublicEnterpriseStock(companyId: string, provinceId: string, localityId: string,
  resourceType: PublicEnterpriseStockType, quantityDelta: number,
  movementType: "admin_restock" | "admin_adjustment" | "operational_consumption" | "supply_transfer_out" | "supply_transfer_in",
  reason: string, key: string, actorCharacterId: string | null = null, referenceId: string | null = null) {
  const prior = db.prepare("SELECT quantity_after FROM public_enterprise_stock_movements WHERE idempotency_key = ?")
    .get(key) as { quantity_after: number } | undefined;
  if (prior) return { replayed: true, quantityUnits: prior.quantity_after };
  const stock = ensurePublicEnterpriseStock(companyId, provinceId, localityId, resourceType);
  const delta = Math.trunc(quantityDelta), next = stock.quantity_units + delta;
  if (!Number.isSafeInteger(delta) || delta === 0) throw new Error("INVALID_STOCK_DELTA");
  if (next < 0) throw new Error("PUBLIC_STOCK_INSUFFICIENT");
  if (next > stock.capacity_units) throw new Error("PUBLIC_STOCK_CAPACITY");
  const timestamp = now();
  const changed = db.prepare(`UPDATE public_enterprise_stock SET quantity_units = ?, updated_at = ?
    WHERE company_id = ? AND province_id = ? AND locality_id = ? AND resource_type = ? AND quantity_units = ?`)
    .run(next, timestamp, companyId, provinceId, localityId, resourceType, stock.quantity_units);
  if (changed.changes !== 1) throw new Error("PUBLIC_STOCK_CONFLICT");
  db.prepare(`INSERT INTO public_enterprise_stock_movements
    (id, idempotency_key, company_id, province_id, locality_id, resource_type, movement_type,
     quantity_delta, quantity_after, reason, actor_character_id, reference_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), key, companyId, provinceId, localityId, resourceType, movementType,
      delta, next, reason.slice(0, 240), actorCharacterId, referenceId, timestamp);
  updatePublicEnterpriseStockPercentages(companyId, provinceId, localityId);
  return { replayed: false, quantityUnits: next };
}

function setPublicEnterpriseStockPercent(companyId: string, provinceId: string, localityId: string,
  resourceType: PublicEnterpriseStockType, percent: number, reason: string) {
  const stock = ensurePublicEnterpriseStock(companyId, provinceId, localityId, resourceType);
  const desired = Math.round(stock.capacity_units * percent / 100), delta = desired - stock.quantity_units;
  if (delta !== 0) changePublicEnterpriseStock(companyId, provinceId, localityId, resourceType, delta,
    "admin_adjustment", reason || "Ajuste administrativo.", "admin-adjust:" + randomUUID());
}

function consumePublicEnterpriseStock(companyId: string, provinceId: string, localityId: string,
  resourceType: PublicEnterpriseStockType, amount: number, reason: string, key: string,
  actorCharacterId: string | null = null, referenceId: string | null = null) {
  const quantity = Math.max(0, Math.floor(amount));
  if (quantity === 0) return { replayed: false, quantityUnits: ensurePublicEnterpriseStock(companyId, provinceId, localityId, resourceType).quantity_units };
  return db.transaction(() => {
    const result = changePublicEnterpriseStock(companyId, provinceId, localityId, resourceType, -quantity,
      "operational_consumption", reason, key, actorCharacterId, referenceId);
    if (!result.replayed) {
      const movement = db.prepare("SELECT id FROM public_enterprise_stock_movements WHERE idempotency_key = ?")
        .get(key) as { id: string } | undefined;
      const price = db.prepare("SELECT unit_cost_cents FROM public_enterprise_resource_prices WHERE company_id = ? AND resource_type = ?")
        .get(companyId, resourceType) as { unit_cost_cents: number } | undefined;
      // Without an administrator-defined unit cost, keep the physical consumption
      // recorded but do not invent a monetary valuation.
      if (movement && price && Number.isSafeInteger(price.unit_cost_cents) && price.unit_cost_cents > 0) {
        const total = price.unit_cost_cents * quantity;
        if (Number.isSafeInteger(total) && total > 0) {
          db.prepare(`INSERT OR IGNORE INTO public_enterprise_cost_obligations
            (id, idempotency_key, stock_movement_id, company_id, province_id, locality_id,
             resource_type, quantity_units, unit_cost_cents, amount_cents, status, reason, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?)`)
            .run(randomUUID(), "public-stock-cost:" + movement.id, movement.id, companyId,
              provinceId, localityId, resourceType, quantity, price.unit_cost_cents, total,
              reason.slice(0, 240), now());
        }
      }
    }
    return result;
  })();
}

const PUBLIC_SUPPLY_REORDER_TRIGGER_PERCENT = 55;
const PUBLIC_SUPPLY_TARGET_PERCENT = 60;
const PUBLIC_SUPPLY_SOURCE_RESERVE_PERCENT = 70;
const PUBLIC_SUPPLY_BATCH_LIMITS: Record<PublicEnterpriseStockType, number> = {
  fuel: 160,
  spare_parts: 20
};

type PublicEnterpriseSupplyRow = {
  id: string; company_id: string; origin_company_id: string; resource_type: PublicEnterpriseStockType;
  origin_province_id: string; origin_locality_id: string;
  destination_province_id: string; destination_locality_id: string;
  quantity_units: number; transport_company_id: string; transport_staff_id: string;
  transport_vehicle_id: string | null; transport_fuel_units: number;
  status: string; departure_at: string; arrival_at: string;
};

function preferredSupplyCompany(destinationCompanyId: string, resourceType: PublicEnterpriseStockType) {
  const provider = resourceType === "fuel" ? "empresa-electrica" : "comercio-abastecimiento";
  return Array.from(new Set([destinationCompanyId, provider]));
}

function dispatchPublicEnterpriseSupplyForStock(destination: {
  company_id: string; province_id: string; locality_id: string;
  resource_type: PublicEnterpriseStockType; quantity_units: number; capacity_units: number;
}) {
  if (destination.quantity_units > Math.floor(destination.capacity_units * PUBLIC_SUPPLY_REORDER_TRIGGER_PERCENT / 100))
    return null;

  const active = db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE company_id = ? AND resource_type = ? AND destination_province_id = ? AND destination_locality_id = ? AND status IN ('in_transit','arrived')")
    .get(destination.company_id, destination.resource_type, destination.province_id, destination.locality_id);
  if (active) return null;

  const supplierCompanies = preferredSupplyCompany(destination.company_id, destination.resource_type);
  const placeholders = supplierCompanies.map(() => "?").join(",");
  const donors = db.prepare("SELECT company_id, province_id, locality_id, quantity_units, capacity_units FROM public_enterprise_stock WHERE resource_type = ? AND company_id IN (" + placeholders + ") AND NOT (province_id = ? AND locality_id = ? AND company_id = ?)")
    .all(destination.resource_type, ...supplierCompanies, destination.province_id, destination.locality_id, destination.company_id) as {
      company_id: string; province_id: string; locality_id: string;
      quantity_units: number; capacity_units: number;
    }[];

  const donorCandidates = donors.map((donor) => ({
    ...donor,
    surplus: donor.quantity_units - Math.ceil(donor.capacity_units * PUBLIC_SUPPLY_SOURCE_RESERVE_PERCENT / 100),
    routeSeconds: getTravelDurationSeconds(donor.province_id, destination.province_id),
    sameProvince: donor.province_id === destination.province_id
  })).filter((donor) => donor.surplus > 0)
    .sort((a, b) => Number(b.sameProvince) - Number(a.sameProvince)
      || b.surplus - a.surplus || a.routeSeconds - b.routeSeconds);
  if (!donorCandidates.length) return null;

  for (const donor of donorCandidates) {
    const transportOperation = getPublicEnterpriseOperation(
      "transporte-provincial", donor.province_id, donor.locality_id
    );
    const destinationTransportOperation = getPublicEnterpriseOperation(
      "transporte-provincial", destination.province_id, destination.locality_id
    );
    // A truck with its own remaining fuel can perform a limited emergency
    // self-refill trip even when the transport company's warehouse reserve is empty.
    const isTransportSelfRefill = destination.company_id === "transporte-provincial"
      && destination.resource_type === "fuel";
    const originOperatingPercent = isTransportSelfRefill
      ? Math.max(25, transportOperation?.operatingPercent ?? 0)
      : transportOperation?.operatingPercent ?? 0;
    const destinationOperatingPercent = isTransportSelfRefill
      ? 100 : destinationTransportOperation?.operatingPercent ?? 0;
    if (originOperatingPercent < 25 || destinationOperatingPercent < 25) continue;

    const transportStaffing = getPublicEnterpriseStaffingState(
      "transporte-provincial", donor.province_id, donor.locality_id
    );
    const driver = transportStaffing.npcRoster.find((npc) => !db.prepare(
      "SELECT 1 FROM public_enterprise_supply_deliveries WHERE transport_staff_id = ? AND status IN ('in_transit','arrived')"
    ).get(npc.id));
    if (!driver) continue;

    const vehicle = db.prepare(`SELECT sv.vehicle_id, sv.capacity_units, sv.current_province_id,
        sv.current_locality_id, sv.status AS supply_status,
        v.code, v.name, v.vehicle_type, v.status AS vehicle_status,
        v.assigned_route_id, v.fuel_percent, v.condition_percent
      FROM public_enterprise_supply_vehicles sv
      JOIN fleet_vehicles v ON v.id = sv.vehicle_id
      WHERE sv.status = 'available'
        AND sv.current_province_id = ? AND sv.current_locality_id = ?
        AND v.vehicle_type IN ('truck','van') AND v.status = 'active'
        AND v.assigned_route_id IS NULL AND v.condition_percent > 0
        AND NOT EXISTS (SELECT 1 FROM power_fuel_tankers pt
          WHERE pt.vehicle_id = v.id AND pt.status IN ('in_transit','arrived'))
      ORDER BY v.condition_percent DESC, v.fuel_percent DESC, v.code COLLATE NOCASE
      LIMIT 1`)
      .get(donor.province_id, donor.locality_id) as {
        vehicle_id: string; capacity_units: number;
        current_province_id: string; current_locality_id: string;
        supply_status: string; code: string; name: string; vehicle_type: string;
        vehicle_status: string; assigned_route_id: string | null;
        fuel_percent: number; condition_percent: number;
      } | undefined;
    if (!vehicle) continue;

    const travel = calculatePublicSupplyTravelProfile({
      baseTravelSeconds: donor.routeSeconds,
      originOperatingPercent,
      destinationOperatingPercent,
      vehicleConditionPercent: vehicle.condition_percent
    });
    const transportFuelCost = isTransportSelfRefill ? 0
      : (donor.province_id === destination.province_id ? 3 : 8)
        + Math.ceil((100 - travel.routeOperatingPercent) / 20);
    const transportStock = transportFuelCost > 0
      ? getPublicEnterpriseStockState("transporte-provincial", donor.province_id, donor.locality_id).fuel
      : null;
    if ((transportStock && transportStock.quantityUnits < transportFuelCost)
      || vehicle.fuel_percent < travel.vehicleFuelCostPercent) continue;

    const deliveryId = randomUUID();
    const idempotencyKey = "auto-public-supply:" + deliveryId;
    const departureAt = now();
    const arrivalAt = new Date(Date.now() + travel.durationSeconds * 1000).toISOString();
    try {
      const result = db.transaction(() => {
        const alreadyActive = db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE company_id = ? AND resource_type = ? AND destination_province_id = ? AND destination_locality_id = ? AND status IN ('in_transit','arrived')")
          .get(destination.company_id, destination.resource_type, destination.province_id, destination.locality_id);
        if (alreadyActive) return null;

        const driverBusy = db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE transport_staff_id = ? AND status IN ('in_transit','arrived')")
          .get(driver.id);
        if (driverBusy) return null;

        const liveVehicle = db.prepare(`SELECT sv.capacity_units, sv.current_province_id, sv.current_locality_id,
            sv.status AS supply_status, v.fuel_percent, v.condition_percent,
            v.status AS vehicle_status, v.vehicle_type, v.assigned_route_id
          FROM public_enterprise_supply_vehicles sv
          JOIN fleet_vehicles v ON v.id = sv.vehicle_id
          WHERE sv.vehicle_id = ?
            AND NOT EXISTS (SELECT 1 FROM power_fuel_tankers pt
              WHERE pt.vehicle_id = v.id AND pt.status IN ('in_transit','arrived'))`)
          .get(vehicle.vehicle_id) as {
            capacity_units: number; current_province_id: string; current_locality_id: string;
            supply_status: string; fuel_percent: number; condition_percent: number;
            vehicle_status: string; vehicle_type: string; assigned_route_id: string | null;
          } | undefined;
        if (!liveVehicle || liveVehicle.supply_status !== "available"
          || liveVehicle.current_province_id !== donor.province_id
          || liveVehicle.current_locality_id !== donor.locality_id
          || liveVehicle.vehicle_status !== "active"
          || !["truck","van"].includes(liveVehicle.vehicle_type)
          || liveVehicle.assigned_route_id !== null || liveVehicle.condition_percent <= 0)
          return null;

        const liveTravel = calculatePublicSupplyTravelProfile({
          baseTravelSeconds: donor.routeSeconds,
          originOperatingPercent,
          destinationOperatingPercent,
          vehicleConditionPercent: liveVehicle.condition_percent
        });
        if (liveVehicle.fuel_percent < liveTravel.vehicleFuelCostPercent) return null;

        const destStock = ensurePublicEnterpriseStock(
          destination.company_id, destination.province_id, destination.locality_id, destination.resource_type
        );
        const originStock = ensurePublicEnterpriseStock(
          donor.company_id, donor.province_id, donor.locality_id, destination.resource_type
        );
        const reservedDestinationUnits = Math.max(0,
          Math.floor(destStock.capacity_units * PUBLIC_SUPPLY_TARGET_PERCENT / 100)
          - destStock.quantity_units);
        const reserveFloor = Math.ceil(originStock.capacity_units * PUBLIC_SUPPLY_SOURCE_RESERVE_PERCENT / 100);
        const transportFuelReserve = donor.company_id === "transporte-provincial"
          && destination.resource_type === "fuel" ? transportFuelCost : 0;
        const availableUnits = originStock.quantity_units - reserveFloor - transportFuelReserve;
        const finalQuantity = Math.min(
          reservedDestinationUnits,
          availableUnits,
          PUBLIC_SUPPLY_BATCH_LIMITS[destination.resource_type],
          liveVehicle.capacity_units
        );
        if (finalQuantity < 1) return null;

        const finalArrivalAt = new Date(Date.parse(departureAt) + liveTravel.durationSeconds * 1000).toISOString();
        const inserted = db.prepare(`INSERT INTO public_enterprise_supply_deliveries
          (id, idempotency_key, company_id, origin_company_id, resource_type,
           origin_province_id, origin_locality_id, destination_province_id, destination_locality_id,
           quantity_units, transport_company_id, transport_staff_id, transport_vehicle_id,
           transport_fuel_units, status, departure_at, arrival_at, created_at, updated_at, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'transporte-provincial', ?, ?, ?, 'in_transit', ?, ?, ?, ?, ?)`)
          .run(deliveryId, idempotencyKey, destination.company_id, donor.company_id,
            destination.resource_type, donor.province_id, donor.locality_id,
            destination.province_id, destination.locality_id, finalQuantity,
            driver.id, liveVehicle ? vehicle.vehicle_id : null, transportFuelCost,
            departureAt, finalArrivalAt, departureAt, departureAt,
            "Distribución estatal con camión registrado; inventario transferido, no creado.");
        if (inserted.changes !== 1) throw new Error("SUPPLY_DELIVERY_INSERT_FAILED");

        changePublicEnterpriseStock(
          donor.company_id, donor.province_id, donor.locality_id,
          destination.resource_type, -finalQuantity, "supply_transfer_out",
          "Salida de distribución estatal hacia " + destination.company_id + ".",
          "public-supply-out:" + deliveryId, null, deliveryId
        );
        consumePublicEnterpriseStock(
          "transporte-provincial", donor.province_id, donor.locality_id,
          "fuel", transportFuelCost, "Combustible de transporte para distribución estatal.",
          "public-supply-transport:" + deliveryId, null, deliveryId
        );
        const vehicleWearPercent = Math.max(0.01, Math.ceil(liveTravel.durationSeconds / 60) * 0.005);
        const vehicleChanged = db.prepare(`UPDATE fleet_vehicles
          SET fuel_percent = fuel_percent - ?,
              condition_percent = MAX(0, condition_percent - ?),
              mileage = mileage + ?
          WHERE id = ? AND status = 'active'
            AND fuel_percent >= ? AND condition_percent > 0`)
          .run(liveTravel.vehicleFuelCostPercent, vehicleWearPercent,
            Math.max(1, Math.ceil(liveTravel.durationSeconds / 60)),
            vehicle.vehicle_id, liveTravel.vehicleFuelCostPercent);
        if (vehicleChanged.changes !== 1) throw new Error("SUPPLY_VEHICLE_UNAVAILABLE");
        const supplyVehicleChanged = db.prepare(`UPDATE public_enterprise_supply_vehicles
          SET status = 'in_transit', updated_at = ?
          WHERE vehicle_id = ? AND status = 'available'`)
          .run(departureAt, vehicle.vehicle_id);
        if (supplyVehicleChanged.changes !== 1) throw new Error("SUPPLY_VEHICLE_UNAVAILABLE");

        return {
          id: deliveryId, quantityUnits: finalQuantity, departureAt,
          arrivalAt: finalArrivalAt, durationSeconds: liveTravel.durationSeconds,
          vehicleId: vehicle.vehicle_id, vehicleCode: vehicle.code,
          driverId: driver.id, driverName: driver.displayName,
          originCompanyId: donor.company_id, originProvinceId: donor.province_id,
          originLocalityId: donor.locality_id
        };
      }).immediate();
      if (result) return result;
    } catch (error) {
      if (error instanceof Error
        && ["PUBLIC_STOCK_INSUFFICIENT","SUPPLY_VEHICLE_UNAVAILABLE"].includes(error.message)) continue;
      app.log.error({ error, companyId: destination.company_id,
        provinceId: destination.province_id, localityId: destination.locality_id },
        "No se pudo despachar un suministro estatal");
    }
  }
  return null;
}

function processPublicEnterpriseSupplyArrivals() {
  const timestamp = now();
  const ready = db.prepare("SELECT * FROM public_enterprise_supply_deliveries WHERE status IN ('in_transit','arrived') AND arrival_at <= ? ORDER BY arrival_at, id LIMIT 300")
    .all(timestamp) as PublicEnterpriseSupplyRow[];
  let arrived = 0;
  let delivered = 0;
  let waitingForCapacity = 0;
  for (const delivery of ready) {
    try {
      const result = db.transaction(() => {
        const current = db.prepare("SELECT status, quantity_units FROM public_enterprise_supply_deliveries WHERE id = ?")
          .get(delivery.id) as { status: string; quantity_units: number } | undefined;
        if (!current || !["in_transit", "arrived"].includes(current.status)) return "skipped";
        if (current.status === "in_transit") {
          const changed = db.prepare("UPDATE public_enterprise_supply_deliveries SET status = 'arrived', updated_at = ? WHERE id = ? AND status = 'in_transit'")
            .run(timestamp, delivery.id);
          if (changed.changes !== 1) return "skipped";
          if (delivery.transport_vehicle_id) {
            db.prepare(`UPDATE public_enterprise_supply_vehicles
              SET status = CASE WHEN EXISTS (
                    SELECT 1 FROM fleet_vehicles v
                    WHERE v.id = ? AND v.status = 'active'
                      AND v.condition_percent > 0 AND v.assigned_route_id IS NULL
                  ) THEN 'arrived' ELSE 'maintenance' END,
                  current_province_id = ?, current_locality_id = ?, updated_at = ?
              WHERE vehicle_id = ? AND status = 'in_transit'`)
              .run(delivery.transport_vehicle_id, delivery.destination_province_id,
                delivery.destination_locality_id, timestamp, delivery.transport_vehicle_id);
          }
        }

        const stock = ensurePublicEnterpriseStock(
          delivery.company_id, delivery.destination_province_id,
          delivery.destination_locality_id, delivery.resource_type
        );
        if (stock.capacity_units - stock.quantity_units < current.quantity_units) return "waiting";

        changePublicEnterpriseStock(
          delivery.company_id, delivery.destination_province_id,
          delivery.destination_locality_id, delivery.resource_type,
          current.quantity_units, "supply_transfer_in",
          "Entrada de distribución estatal desde " + delivery.origin_company_id + ".",
          "public-supply-in:" + delivery.id, null, delivery.id
        );
        db.prepare("UPDATE public_enterprise_supply_deliveries SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ? AND status = 'arrived'")
          .run(timestamp, timestamp, delivery.id);
        if (delivery.transport_vehicle_id) {
          db.prepare(`UPDATE public_enterprise_supply_vehicles
            SET status = CASE WHEN EXISTS (
                  SELECT 1 FROM fleet_vehicles v
                  WHERE v.id = ? AND v.status = 'active'
                    AND v.condition_percent > 0 AND v.assigned_route_id IS NULL
                ) THEN 'available' ELSE 'maintenance' END,
                current_province_id = ?, current_locality_id = ?, updated_at = ?
            WHERE vehicle_id = ? AND status = 'arrived'`)
            .run(delivery.transport_vehicle_id, delivery.destination_province_id,
              delivery.destination_locality_id, timestamp, delivery.transport_vehicle_id);
        }
        return current.status === "in_transit" ? "arrived_delivered" : "delivered";
      }).immediate();
      if (result === "arrived_delivered") arrived += 1;
      if (result === "delivered" || result === "arrived_delivered") {
        delivered += 1;
        syncPublicEnterpriseOperations(delivery.destination_province_id, delivery.destination_locality_id);
      } else if (result === "waiting") {
        if (delivery.status === "in_transit") arrived += 1;
        waitingForCapacity += 1;
      }
    } catch (error) {
      app.log.error({ error, deliveryId: delivery.id }, "No se pudo recibir un suministro estatal");
    }
  }
  return { arrived, delivered, waitingForCapacity };
}

function dispatchPublicEnterpriseSupplyCycle() {
  const lowStocks = db.prepare("SELECT company_id, province_id, locality_id, resource_type, quantity_units, capacity_units FROM public_enterprise_stock WHERE quantity_units <= CAST(capacity_units * ? / 100 AS INTEGER) ORDER BY quantity_units * 1.0 / capacity_units ASC LIMIT 300")
    .all(PUBLIC_SUPPLY_REORDER_TRIGGER_PERCENT) as {
      company_id: string; province_id: string; locality_id: string;
      resource_type: PublicEnterpriseStockType; quantity_units: number; capacity_units: number;
    }[];
  let dispatched = 0;
  for (const stock of lowStocks) {
    if (dispatchPublicEnterpriseSupplyForStock(stock)) dispatched += 1;
  }
  return { dispatched };
}

function runPublicEnterpriseSupplyCycle() {
  const arrivals = processPublicEnterpriseSupplyArrivals();
  const dispatches = dispatchPublicEnterpriseSupplyCycle();
  return { ...arrivals, ...dispatches };
}


function getPublicEnterpriseResourceState(companyId: string, provinceId: string, localityId: string, staffing?: PublicEnterpriseStaffingState) {
  const row = db.prepare(`SELECT staffing_coverage_percent, equipment_condition_percent, notes, updated_at
    FROM public_enterprise_resource_controls WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
    .get(companyId, provinceId, localityId) as {
      staffing_coverage_percent: number; equipment_condition_percent: number;
      notes: string; updated_at: string;
    } | undefined;
  const staffingCeilingPercent = row?.staffing_coverage_percent ?? 100;
  const liveStaffing = staffing ?? getPublicEnterpriseStaffingState(companyId, provinceId, localityId, staffingCeilingPercent);
  const stock = getPublicEnterpriseStockState(companyId, provinceId, localityId);
  return {
    staffingCoveragePercent: liveStaffing.staffingCoveragePercent,
    staffingCeilingPercent,
    fuelReservePercent: stock.fuel.percent,
    sparePartsPercent: stock.spareParts.percent,
    equipmentConditionPercent: row?.equipment_condition_percent ?? 100,
    notes: row?.notes ?? "", updatedAt: row?.updated_at ?? null, stock
  };
}
function consumePublicEnterpriseFuelReserve(
  provinceId: string,
  localityId: string,
  amount: number
): number {
  const companyId = "transporte-provincial";
  const previous = getPublicEnterpriseResourceState(companyId, provinceId, localityId);
  const safeAmount = Math.max(0, Math.floor(amount));
  if (safeAmount === 0) return previous.fuelReservePercent;
  const litres = Math.max(1, Math.ceil(previous.stock.fuel.capacityUnits * safeAmount / 100));
  if (previous.stock.fuel.quantityUnits < litres) throw new Error("FUEL_RESERVE_INSUFFICIENT");
  consumePublicEnterpriseStock(companyId, provinceId, localityId, "fuel", litres,
    "Salida de vehículo de transporte provincial.", "fleet-fuel:" + randomUUID(), null, "fleet-departure");
  const next = getPublicEnterpriseResourceState(companyId, provinceId, localityId).fuelReservePercent;
  const timestamp = now();
  db.prepare(`INSERT INTO public_enterprise_resource_history
    (id, company_id, province_id, locality_id, previous_staffing_percent, current_staffing_percent,
     previous_fuel_percent, current_fuel_percent, previous_spares_percent, current_spares_percent,
     previous_equipment_percent, current_equipment_percent, notes, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), companyId, provinceId, localityId,
      previous.staffingCoveragePercent, previous.staffingCoveragePercent,
      previous.fuelReservePercent, next,
      previous.sparePartsPercent, previous.sparePartsPercent,
      previous.equipmentConditionPercent, previous.equipmentConditionPercent,
      "Consumo automático de " + litres + " litros por salida de vehículo estatal.", timestamp);
  syncPublicEnterpriseOperations(provinceId, localityId);
  return next;
}

function ensureLocalityServiceMaintenanceOrders(provinceId: string, localityId: string) {
  const incidents = db.prepare(`SELECT id, province_id, locality_id, service_type, title, description, required_work
    FROM locality_service_incidents
    WHERE province_id = ? AND locality_id = ? AND status = 'open'`)
    .all(provinceId, localityId) as {
      id: string; province_id: string; locality_id: string; service_type: string;
      title: string; description: string; required_work: number;
    }[];

  for (const incident of incidents) {
    const companyId = incident.service_type === "electricity" ? "empresa-electrica"
      : incident.service_type === "mobile_network" ? "telecomunicaciones" : null;
    const jobId = companyId === "empresa-electrica" ? "operario-electrico"
      : companyId === "telecomunicaciones" ? "tecnico-telecom" : null;
    if (!companyId || !jobId) continue;
    db.prepare(`INSERT OR IGNORE INTO public_enterprise_maintenance_orders
      (id, company_id, province_id, locality_id, source_incident_id, job_id,
       title, description, priority, required_work, fuel_units_per_work,
       spare_parts_units_per_work, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'emergency', ?, 6, 1, 'open', ?)`)
      .run(
        randomUUID(), companyId, incident.province_id, incident.locality_id,
        incident.id, jobId, incident.title, incident.description,
        incident.required_work, now()
      );
  }

  db.prepare(`UPDATE public_enterprise_maintenance_orders
    SET status = 'completed', completed_work = required_work, closed_at = COALESCE(closed_at, ?)
    WHERE province_id = ? AND locality_id = ? AND source_incident_id IN (
      SELECT id FROM locality_service_incidents WHERE status = 'resolved'
    ) AND status IN ('open','in_progress')`)
    .run(now(), provinceId, localityId);
}

function syncPublicEnterpriseOperations(provinceId: string, localityId: string) {
  ensureLocalityServiceMaintenanceOrders(provinceId, localityId);
  const infrastructure = getLocalityInfrastructure(provinceId, localityId);
  const network = getTelecomQualitySnapshot(provinceId, localityId);
  const water = applyWaterDistributionSummaryToLocalitySnapshot(
    provinceId, localityId, getLocalityWaterSnapshot(provinceId, localityId)
  );
  const nationalNetworkIndex = liveTelecomIndexCache?.index ?? null;
  const effectiveNetworkScore = network.qualityScore === null
    ? nationalNetworkIndex
    : nationalNetworkIndex === null
      ? network.qualityScore
      : Math.round(network.qualityScore * 0.7 + nationalNetworkIndex * 0.3);
  const timestamp = now();
  const operationServices = {
    electricityAvailable: Boolean(infrastructure.electricity_available),
    mobileNetworkAvailable: Boolean(infrastructure.mobile_network_available),
    networkQualityScore: effectiveNetworkScore,
    waterAvailable: water.configured ? Boolean(water.waterAvailable) : undefined,
    waterPressurePercent: water.configured ? water.waterPressurePercent : null
  };

  return PUBLIC_COMPANIES.map((company) => {
    const staffing = getPublicEnterpriseStaffingState(company.id, provinceId, localityId);
    const resources = getPublicEnterpriseResourceState(company.id, provinceId, localityId, staffing);
    const operation = calculatePublicEnterpriseOperation(company.id, {
      ...operationServices,
      resources
    });
    if (!operation) return { ...company, operation: null, resources, staffing };

    const previous = db.prepare(`SELECT operating_percent, status
      FROM public_enterprise_operations
      WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
      .get(company.id, provinceId, localityId) as {
        operating_percent: number; status: string;
      } | undefined;

    db.prepare(`INSERT INTO public_enterprise_operations
      (company_id, province_id, locality_id, operating_percent, status,
        electricity_available, mobile_network_available, network_quality_score,
        restrictions_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(company_id, province_id, locality_id) DO UPDATE SET
        operating_percent = excluded.operating_percent,
        status = excluded.status,
        electricity_available = excluded.electricity_available,
        mobile_network_available = excluded.mobile_network_available,
        network_quality_score = excluded.network_quality_score,
        restrictions_json = excluded.restrictions_json,
        updated_at = excluded.updated_at`)
      .run(
        company.id, provinceId, localityId, operation.operatingPercent, operation.status,
        operationServices.electricityAvailable ? 1 : 0,
        operationServices.mobileNetworkAvailable ? 1 : 0,
        operationServices.networkQualityScore,
        JSON.stringify(operation.activeRestrictions),
        timestamp
      );

    if (previous && (previous.status !== operation.status
      || previous.operating_percent !== operation.operatingPercent)) {
      db.prepare(`INSERT INTO public_enterprise_operation_history
        (id, company_id, province_id, locality_id, previous_percent,
          current_percent, previous_status, current_status, reason, changed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          randomUUID(), company.id, provinceId, localityId,
          previous.operating_percent, operation.operatingPercent,
          previous.status, operation.status, operation.activeRestrictions.join(" "), timestamp
        );
    }

    return {
      ...company,
      operation: {
        operatingPercent: operation.operatingPercent,
        status: operation.status,
        statusLabel: operation.statusLabel,
        impactSummary: operation.impactSummary,
        activeRestrictions: operation.activeRestrictions,
        resourceFactor: operation.resourceFactor,
         staffing,
        resources: {
          staffingCoveragePercent: operation.resources.staffingCoveragePercent,
          fuelReservePercent: operation.resources.fuelReservePercent,
          sparePartsPercent: operation.resources.sparePartsPercent,
          equipmentConditionPercent: operation.resources.equipmentConditionPercent,
          stock: resources.stock,
          notes: resources.notes,
          updatedAt: resources.updatedAt
        },
        updatedAt: timestamp
      },
      resources,
      staffing
    };
  });
}


const NPC_MAINTENANCE_WORK_INTERVAL_MS = 60_000;

type NpcMaintenanceOrderRow = {
  id: string; company_id: string; province_id: string; locality_id: string;
  title: string; priority: string; status: string; required_work: number; completed_work: number;
  fuel_units_per_work: number; spare_parts_units_per_work: number; last_npc_work_at: string | null;
  created_at: string;
  source_incident_id: string | null; water_incident_id: string | null;
  mobile_network_site_incident_id: string | null; generator_unit_id: string | null;
  power_generation_incident_id: string | null;
};

function settleNpcMaintenanceOrder(order: NpcMaintenanceOrderRow, npcStaffId: string, timestamp: string) {
  const settle = db.transaction(() => {
    const current = db.prepare("SELECT status, required_work, completed_work, last_npc_work_at, source_incident_id, water_incident_id, mobile_network_site_incident_id, generator_unit_id, power_generation_incident_id FROM public_enterprise_maintenance_orders WHERE id = ?")
      .get(order.id) as {
        status: string; required_work: number; completed_work: number; last_npc_work_at: string | null;
        source_incident_id: string | null; water_incident_id: string | null;
        mobile_network_site_incident_id: string | null; generator_unit_id: string | null;
        power_generation_incident_id: string | null;
      } | undefined;
    if (!current || !["open", "in_progress"].includes(current.status)
      || current.completed_work >= current.required_work) return null;

    const lastWorkedAt = current.last_npc_work_at ? Date.parse(current.last_npc_work_at) : 0;
    if (Number.isFinite(lastWorkedAt) && lastWorkedAt > 0
      && Date.parse(timestamp) - lastWorkedAt < NPC_MAINTENANCE_WORK_INTERVAL_MS) return null;

    if (current.source_incident_id) {
      const incident = db.prepare("SELECT status FROM locality_service_incidents WHERE id = ?")
        .get(current.source_incident_id) as { status: string } | undefined;
      if (!incident || incident.status !== "open") return null;
    }
    if (current.water_incident_id) {
      const incident = db.prepare("SELECT status FROM locality_water_incidents WHERE id = ?")
        .get(current.water_incident_id) as { status: string } | undefined;
      if (!incident || incident.status !== "open") return null;
    }
    if (current.mobile_network_site_incident_id) {
      const incident = db.prepare("SELECT status FROM locality_mobile_network_site_incidents WHERE id = ?")
        .get(current.mobile_network_site_incident_id) as { status: string } | undefined;
      if (!incident || incident.status !== "open") return null;
    }
    if (current.power_generation_incident_id) {
      const incident = db.prepare("SELECT status FROM power_generation_incidents WHERE id = ?")
        .get(current.power_generation_incident_id) as { status: string } | undefined;
      if (!incident || incident.status !== "open") return null;
    }
    if (!current.source_incident_id && !current.water_incident_id
      && !current.mobile_network_site_incident_id && !current.power_generation_incident_id) return null;

    const stock = getPublicEnterpriseStockState(order.company_id, order.province_id, order.locality_id);
    let fuelToConsume = order.fuel_units_per_work;
    let partsToConsume = order.spare_parts_units_per_work;
    let nextCompletedWork = Math.min(current.required_work, current.completed_work + 1);
    if (current.water_incident_id) {
      const waterSettlement = settleWaterRepair({
        requiredWork: current.required_work,
        completedWork: current.completed_work,
        requestedWork: 1,
        fuelAvailable: stock.fuel.quantityUnits,
        sparePartsAvailable: stock.spareParts.quantityUnits,
        fuelPerWork: order.fuel_units_per_work,
        sparePartsPerWork: order.spare_parts_units_per_work
      });
      if (waterSettlement.workApplied !== 1) throw new Error("NPC_STOCK_INSUFFICIENT");
      fuelToConsume = waterSettlement.fuelConsumed;
      partsToConsume = waterSettlement.sparePartsConsumed;
      nextCompletedWork = waterSettlement.completedWork;
    } else if (stock.fuel.quantityUnits < fuelToConsume
      || stock.spareParts.quantityUnits < partsToConsume) {
      throw new Error("NPC_STOCK_INSUFFICIENT");
    }

    const workIndex = nextCompletedWork;
    const idempotencyKey = "npc-maintenance:" + order.id + ":" + workIndex;
    if (db.prepare("SELECT 1 FROM public_enterprise_npc_maintenance_contributions WHERE idempotency_key = ?")
      .get(idempotencyKey)) return null;

    consumePublicEnterpriseStock(order.company_id, order.province_id, order.locality_id,
      "fuel", fuelToConsume, "Brigada NPC: " + order.title,
      idempotencyKey + ":fuel", null, order.id);
    consumePublicEnterpriseStock(order.company_id, order.province_id, order.locality_id,
      "spare_parts", partsToConsume, "Repuestos de brigada NPC: " + order.title,
      idempotencyKey + ":spares", null, order.id);

    db.prepare("INSERT INTO public_enterprise_npc_maintenance_contributions (id, order_id, work_index, npc_staff_id, idempotency_key, fuel_units, spare_parts_units, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), order.id, workIndex, npcStaffId, idempotencyKey,
        fuelToConsume, partsToConsume, timestamp);

    const completed = nextCompletedWork >= current.required_work;
    db.prepare("UPDATE public_enterprise_maintenance_orders SET completed_work = ?, status = ?, closed_at = ?, last_npc_work_at = ? WHERE id = ? AND status IN ('open','in_progress')")
      .run(nextCompletedWork, completed ? "completed" : "in_progress",
        completed ? timestamp : null, timestamp, order.id);

    if (current.source_incident_id) {
      const serviceIncident = db.prepare("SELECT service_type FROM locality_service_incidents WHERE id = ? AND status = 'open'")
        .get(current.source_incident_id) as { service_type: LocalityNotificationCategory } | undefined;
      db.prepare("UPDATE locality_service_incidents SET completed_work = MIN(required_work, ?) WHERE id = ? AND status = 'open'")
        .run(nextCompletedWork, current.source_incident_id);
      if (completed && serviceIncident) {
        const infrastructure = getLocalityInfrastructure(order.province_id, order.locality_id);
        if (serviceIncident.service_type === "electricity") {
          db.prepare("UPDATE locality_infrastructure SET electricity_available = 1, outage_reason = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
            .run(infrastructure.mobile_network_available ? "" : infrastructure.outage_reason,
              timestamp, order.province_id, order.locality_id);
        } else {
          db.prepare("UPDATE locality_infrastructure SET mobile_network_available = 1, outage_reason = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
            .run(infrastructure.electricity_available ? "" : infrastructure.outage_reason,
              timestamp, order.province_id, order.locality_id);
        }
        db.prepare("UPDATE locality_service_incidents SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'")
          .run(timestamp, current.source_incident_id);
        notifyLocalityCharacters(order.province_id, order.locality_id,
          serviceIncident.service_type, "restored", "", timestamp);
      }
    }

    let waterNeighborhood: string | null = null;
    let mobileSiteRestored = false;
    let generatorRestored = false;
    if (completed && current.water_incident_id) {
      const incident = db.prepare("SELECT failure_type, neighborhood, pipe_segment_id, previous_segment_condition_percent, previous_segment_valve_open, previous_segment_active, previous_pipe_condition_percent, previous_valve_open, previous_pump_power_kw, previous_source_capacity_m3_day FROM locality_water_incidents WHERE id = ? AND status = 'open'")
        .get(current.water_incident_id) as {
          failure_type: LocalityWaterFailureType; neighborhood: string; pipe_segment_id: string | null;
          previous_segment_condition_percent: number | null; previous_segment_valve_open: number | null;
          previous_segment_active: number | null; previous_pipe_condition_percent: number | null;
          previous_valve_open: number | null; previous_pump_power_kw: number | null;
          previous_source_capacity_m3_day: number | null;
        } | undefined;
      if (incident) {
        if (incident.pipe_segment_id) {
          db.prepare("UPDATE locality_water_pipe_segments SET condition_percent = COALESCE(?, condition_percent), valve_open = COALESCE(?, valve_open), active = COALESCE(?, active), updated_at = ? WHERE id = ? AND province_id = ? AND locality_id = ?")
            .run(incident.previous_segment_condition_percent, incident.previous_segment_valve_open,
              incident.previous_segment_active, timestamp, incident.pipe_segment_id,
              order.province_id, order.locality_id);
        } else if (incident.failure_type === "pipe_break" || incident.failure_type === "valve_failure") {
          db.prepare("UPDATE locality_water_sectors SET pipe_condition_percent = COALESCE(?, pipe_condition_percent), valve_open = COALESCE(?, valve_open), updated_at = ? WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE")
            .run(incident.previous_pipe_condition_percent, incident.previous_valve_open,
              timestamp, order.province_id, order.locality_id, incident.neighborhood);
          waterNeighborhood = incident.neighborhood;
        } else if (incident.failure_type === "pump_failure") {
          db.prepare("UPDATE locality_water_infrastructure SET pump_power_kw = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
            .run(incident.previous_pump_power_kw, timestamp, order.province_id, order.locality_id);
        } else if (incident.failure_type === "source_failure") {
          db.prepare("UPDATE locality_water_infrastructure SET source_capacity_m3_day = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
            .run(incident.previous_source_capacity_m3_day, timestamp, order.province_id, order.locality_id);
        }
        db.prepare("UPDATE locality_water_incidents SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'")
          .run(timestamp, current.water_incident_id);
        notifyWaterIncidentCharacters(current.water_incident_id, "restored", "", timestamp);
      }
    }

    if (completed && current.mobile_network_site_incident_id) {
      const incident = db.prepare("SELECT site_id, previous_active FROM locality_mobile_network_site_incidents WHERE id = ? AND status = 'open'")
        .get(current.mobile_network_site_incident_id) as { site_id: string; previous_active: number } | undefined;
      if (incident) {
        db.prepare("UPDATE locality_mobile_network_sites SET active = ?, last_settled_at = ?, updated_at = ? WHERE id = ? AND province_id = ? AND locality_id = ?")
          .run(incident.previous_active, timestamp, timestamp, incident.site_id, order.province_id, order.locality_id);
        db.prepare("UPDATE locality_mobile_network_site_incidents SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'")
          .run(timestamp, current.mobile_network_site_incident_id);
        mobileSiteRestored = true;
      }
    }

    if (completed && current.generator_unit_id && current.power_generation_incident_id) {
      const incident = db.prepare("SELECT condition_before_percent, previous_status FROM power_generation_incidents WHERE id = ? AND generator_unit_id = ? AND status = 'open'")
        .get(current.power_generation_incident_id, current.generator_unit_id) as {
          condition_before_percent: number; previous_status: string;
        } | undefined;
      if (incident) {
        db.prepare("UPDATE power_generation_units SET condition_percent = ?, status = ?, updated_at = ? WHERE id = ?")
          .run(incident.condition_before_percent, incident.previous_status, timestamp, current.generator_unit_id);
        db.prepare("UPDATE power_generation_incidents SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'")
          .run(timestamp, current.power_generation_incident_id);
        generatorRestored = true;
      }
    }

    return {
      completed, completedWork: nextCompletedWork, requiredWork: current.required_work,
      waterNeighborhood, mobileSiteRestored, generatorRestored
    };
  }).immediate();
  return settle;
}

function runPublicEnterpriseNpcMaintenanceCycle() {
  const openServiceLocalities = db.prepare("SELECT DISTINCT province_id, locality_id FROM locality_service_incidents WHERE status = 'open'")
    .all() as { province_id: string; locality_id: string }[];
  for (const locality of openServiceLocalities)
    ensureLocalityServiceMaintenanceOrders(locality.province_id, locality.locality_id);

  const orders = db.prepare("SELECT * FROM public_enterprise_maintenance_orders WHERE status IN ('open','in_progress') AND (source_incident_id IS NOT NULL OR water_incident_id IS NOT NULL OR mobile_network_site_incident_id IS NOT NULL OR power_generation_incident_id IS NOT NULL) ORDER BY CASE priority WHEN 'emergency' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, created_at ASC LIMIT 500")
    .all() as NpcMaintenanceOrderRow[];
  const refreshedLocalities = new Map<string, { provinceId: string; localityId: string }>();
  const timestamp = now();
  const timestampMs = Date.parse(timestamp);
  let worked = 0;
  let dispatched = 0;

  // Close orphaned assignments when a player or another system has already closed the order.
  db.prepare(`UPDATE public_enterprise_npc_maintenance_assignments
    SET status = 'released', updated_at = ?
    WHERE status IN ('en_route','on_site')
      AND order_id IN (SELECT id FROM public_enterprise_maintenance_orders
        WHERE status NOT IN ('open','in_progress'))`).run(timestamp);

  const teams = new Map<string, NpcMaintenanceOrderRow[]>();
  for (const order of orders) {
    const key = order.company_id + ":" + order.province_id + ":" + order.locality_id;
    const group = teams.get(key) ?? [];
    group.push(order);
    teams.set(key, group);
  }

  for (const [teamKey, teamOrders] of teams) {
    const first = teamOrders[0];
    try {
      const staffing = getPublicEnterpriseStaffingState(first.company_id, first.province_id, first.locality_id);
      if (!staffing.npcRoster.length) continue;
      const operation = getPublicEnterpriseOperation(first.company_id, first.province_id, first.locality_id);
      const operatingPercent = operation?.operatingPercent ?? 0;
      const rosterById = new Map<string, (typeof staffing.npcRoster)[number]>(staffing.npcRoster.map(npc => [npc.id, npc] as const));
      const assignedStaffIds = new Set<string>();
      const assignedOrderIds = new Set<string>();
      const assignments = db.prepare(`SELECT a.id, a.order_id, a.npc_staff_id, a.status, a.arrival_at
        FROM public_enterprise_npc_maintenance_assignments a
        JOIN public_enterprise_maintenance_orders o ON o.id = a.order_id
        WHERE o.company_id = ? AND o.province_id = ? AND o.locality_id = ?
          AND a.status IN ('en_route','on_site')
        ORDER BY a.assigned_at ASC`)
        .all(first.company_id, first.province_id, first.locality_id) as {
          id: string; order_id: string; npc_staff_id: string;
          status: "en_route" | "on_site"; arrival_at: string;
        }[];

      for (const assignment of assignments) {
        const order = teamOrders.find(item => item.id === assignment.order_id);
        const npc = rosterById.get(assignment.npc_staff_id);
        if (!order || !npc) {
          db.prepare("UPDATE public_enterprise_npc_maintenance_assignments SET status = 'released', updated_at = ? WHERE id = ?")
            .run(timestamp, assignment.id);
          continue;
        }
        const hasLinkedIncident = Boolean(order.source_incident_id || order.water_incident_id
          || order.mobile_network_site_incident_id || order.power_generation_incident_id);
        const incidentsOpen =
          (!order.source_incident_id || Boolean(db.prepare("SELECT 1 FROM locality_service_incidents WHERE id = ? AND status = 'open'").get(order.source_incident_id)))
          && (!order.water_incident_id || Boolean(db.prepare("SELECT 1 FROM locality_water_incidents WHERE id = ? AND status = 'open'").get(order.water_incident_id)))
          && (!order.mobile_network_site_incident_id || Boolean(db.prepare("SELECT 1 FROM locality_mobile_network_site_incidents WHERE id = ? AND status = 'open'").get(order.mobile_network_site_incident_id)))
          && (!order.power_generation_incident_id || Boolean(db.prepare("SELECT 1 FROM power_generation_incidents WHERE id = ? AND status = 'open'").get(order.power_generation_incident_id)));
        if (!hasLinkedIncident || !incidentsOpen) {
          db.prepare("UPDATE public_enterprise_npc_maintenance_assignments SET status = 'released', updated_at = ? WHERE id = ?")
            .run(timestamp, assignment.id);
          if (!incidentsOpen)
            db.prepare("UPDATE public_enterprise_maintenance_orders SET status = 'cancelled', closed_at = ? WHERE id = ? AND status IN ('open','in_progress')")
              .run(timestamp, order.id);
          continue;
        }

        assignedStaffIds.add(assignment.npc_staff_id);
        assignedOrderIds.add(assignment.order_id);
        if (assignment.status === "en_route" && Date.parse(assignment.arrival_at) > timestampMs) continue;
        if (assignment.status === "en_route") {
          db.prepare("UPDATE public_enterprise_npc_maintenance_assignments SET status = 'on_site', updated_at = ? WHERE id = ? AND status = 'en_route'")
            .run(timestamp, assignment.id);
        }
        // A brigade remains assigned at the site, but cannot make progress while its
        // company's operating capacity is below the minimum emergency threshold.
        if (operatingPercent < 25) continue;
        try {
          const result = settleNpcMaintenanceOrder(order, npc.id, timestamp);
          if (!result) continue;
          worked += 1;
          refreshedLocalities.set(order.province_id + ":" + order.locality_id, {
            provinceId: order.province_id, localityId: order.locality_id
          });
          if (result.waterNeighborhood) {
            getWaterSectorSnapshot(order.province_id, order.locality_id, result.waterNeighborhood);
          } else if (result.completed && order.water_incident_id) {
            getLocalityWaterSnapshot(order.province_id, order.locality_id);
          }
          if (result.mobileSiteRestored && order.mobile_network_site_incident_id)
            notifyMobileNetworkSiteIncidentCharacters(order.mobile_network_site_incident_id, "restored", "", timestamp);
          if (result.generatorRestored)
            syncLocalityPowerState(order.province_id, order.locality_id);
          if (result.completed) {
            db.prepare("UPDATE public_enterprise_npc_maintenance_assignments SET status = 'released', updated_at = ? WHERE id = ?")
              .run(timestamp, assignment.id);
            assignedStaffIds.delete(assignment.npc_staff_id);
            assignedOrderIds.delete(assignment.order_id);
          }
        } catch (error) {
          if (!(error instanceof Error && error.message === "NPC_STOCK_INSUFFICIENT")) throw error;
        }
      }

      const freeRoster = staffing.npcRoster.filter(npc => !assignedStaffIds.has(npc.id));
      const eligibleOrders = teamOrders.filter(order => {
        if (assignedOrderIds.has(order.id)) return false;
        const lastWorkedAt = order.last_npc_work_at ? Date.parse(order.last_npc_work_at) : 0;
        return !Number.isFinite(lastWorkedAt) || lastWorkedAt <= 0
          || timestampMs - lastWorkedAt >= NPC_MAINTENANCE_WORK_INTERVAL_MS;
      });
      if (!freeRoster.length || !eligibleOrders.length || operatingPercent < 25) continue;

      const dispatches = dispatchPublicMaintenanceOrders({
        now: timestamp,
        maxAssignments: freeRoster.length,
        brigades: [{
          id: teamKey, provinceId: first.province_id, localityId: first.locality_id,
          workersAvailable: freeRoster.length, shiftActive: true, operatingPercent
        }],
        orders: eligibleOrders.map(order => ({
          id: order.id, provinceId: order.province_id, localityId: order.locality_id,
          priority: order.priority === "emergency" ? "critical"
            : order.priority === "high" ? "high" : order.priority === "low" ? "low" : "normal",
          status: order.status as "open" | "in_progress",
          requiredWorkers: 1, createdAt: order.created_at
        }))
      });

      let rosterIndex = 0;
      for (const dispatch of dispatches) {
        const order = eligibleOrders.find(item => item.id === dispatch.orderId);
        const npc = freeRoster[rosterIndex];
        if (!order || !npc) continue;
        const assignmentId = randomUUID();
        const inserted = db.prepare(`INSERT OR IGNORE INTO public_enterprise_npc_maintenance_assignments
          (id, order_id, npc_staff_id, assigned_at, arrival_at, status, updated_at)
          VALUES (?, ?, ?, ?, ?, 'en_route', ?)`)
          .run(assignmentId, order.id, npc.id, timestamp, dispatch.estimatedArrivalAt, timestamp);
        if (inserted.changes === 1) {
          dispatched += 1;
          rosterIndex += dispatch.workersAssigned;
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === "NPC_STOCK_INSUFFICIENT") continue;
      app.log.error({ error, teamKey }, "La brigada NPC no pudo despachar sus reparaciones");
    }
  }

  for (const locality of refreshedLocalities.values())
    syncPublicEnterpriseOperations(locality.provinceId, locality.localityId);
  return { worked, dispatched };
}

function processMessageOutbox(characterId: string) {
  const travel = refreshTravel(characterId);
  if (travel.status === "in_transit") {
    db.prepare(`UPDATE player_messages SET send_status = 'queued', send_after = NULL
      WHERE sender_character_id = ? AND send_status = 'sending'`).run(characterId);
    return { queued: 0, sending: 0, sent: 0 };
  }

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(characterId) as { province_id: string; locality_id: string } | undefined;
  if (!character) return { queued: 0, sending: 0, sent: 0 };

  const infrastructure = getLocalityInfrastructure(character.province_id, character.locality_id);
  const neighborhood = getCharacterResidenceNeighborhood(characterId, character.province_id, character.locality_id);
  const localNetwork = getTelecomQualitySnapshot(character.province_id, character.locality_id, neighborhood);
  const senderOnline = Boolean(db.prepare("SELECT 1 FROM player_presence WHERE character_id = ? AND last_seen >= ?")
    .get(characterId, new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString()));
  const phone = updatePhoneBattery(characterId);
  const canTransmit = Boolean(infrastructure.mobile_network_available)
    && (!localNetwork.cellularNetworkConfigured || Boolean(localNetwork.available))
    && senderOnline
    && Boolean(phone.is_powered_on)
    && phone.battery_percent > 0;

  if (!canTransmit) {
    db.prepare(`UPDATE player_messages SET send_status = 'queued', send_after = NULL
      WHERE sender_character_id = ? AND send_status = 'sending'`).run(characterId);
    const counts = db.prepare(`SELECT
        SUM(CASE WHEN send_status = 'queued' THEN 1 ELSE 0 END) AS queued,
        SUM(CASE WHEN send_status = 'sending' THEN 1 ELSE 0 END) AS sending
      FROM player_messages WHERE sender_character_id = ? AND delivered_at IS NULL`)
      .get(characterId) as { queued: number | null; sending: number | null };
    return { queued: counts.queued ?? 0, sending: counts.sending ?? 0, sent: 0 };
  }

  const observation = getProvinceTelecomObservation(character.province_id);
  if (!observation) return { queued: 0, sending: 0, sent: 0 };
  const measured = {
    provinceId: character.province_id,
    downloadMbps: observation.download_mbps,
    uploadMbps: observation.upload_mbps,
    latencyMs: observation.latency_ms,
    sampleCount: observation.sample_count
  };
  const powerPenalty = infrastructure.electricity_available ? 1 : 1.45;
  const nationalNetworkIndex = liveTelecomIndexCache?.index ?? null;
  const nationalNetworkPenalty = nationalNetworkIndex === null ? 1
    : nationalNetworkIndex < 40 ? 1.65
      : nationalNetworkIndex < 70 ? 1.28 : 1;
  const localNetworkPenalty = localNetwork.cellularNetworkConfigured
    ? Math.min(4, 1 + (Number(localNetwork.congestionPercent ?? 0) / 50)
      + (100 - Number(localNetwork.coveragePercent ?? 100)) / 100)
    : 1;
  const queue = db.prepare(`SELECT id FROM player_messages
    WHERE sender_character_id = ? AND send_status = 'queued'
    ORDER BY sent_at ASC LIMIT 40`)
    .all(characterId) as { id: string }[];

  for (const message of queue) {
    const delayMs = Math.round(
      calculateMessageSendDelayMs(measured) * powerPenalty * nationalNetworkPenalty * localNetworkPenalty
    );
    const sendAfter = new Date(Date.now() + delayMs).toISOString();
    db.prepare(`UPDATE player_messages
      SET send_status = 'sending', send_after = ?, send_delay_ms = ?
      WHERE id = ? AND send_status = 'queued'`)
      .run(sendAfter, delayMs, message.id);
  }

  // Use a fresh clock reading after scheduling, not the timestamp from before
  // the queue loop, so zero-delay test sends and very fast connections can settle.
  db.prepare(`UPDATE player_messages
    SET send_status = 'sent'
    WHERE sender_character_id = ? AND send_status = 'sending'
      AND send_after IS NOT NULL AND send_after <= ?`)
    .run(characterId, now());

  const counts = db.prepare(`SELECT
      SUM(CASE WHEN send_status = 'queued' THEN 1 ELSE 0 END) AS queued,
      SUM(CASE WHEN send_status = 'sending' THEN 1 ELSE 0 END) AS sending,
      SUM(CASE WHEN send_status = 'sent' AND delivered_at IS NULL THEN 1 ELSE 0 END) AS sent
    FROM player_messages WHERE sender_character_id = ?`)
    .get(characterId) as { queued: number | null; sending: number | null; sent: number | null };
  return {
    queued: counts.queued ?? 0,
    sending: counts.sending ?? 0,
    sent: counts.sent ?? 0
  };
}

function deliverIncomingMessages(characterId: string) {
  const travel = refreshTravel(characterId);
  if (travel.status === "in_transit") return 0;
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(characterId) as { province_id: string; locality_id: string } | undefined;
  if (!character) return 0;
  const infrastructure = getLocalityInfrastructure(character.province_id, character.locality_id);
  if (!infrastructure.mobile_network_available) return 0;
  const neighborhood = getCharacterResidenceNeighborhood(characterId, character.province_id, character.locality_id);
  const network = getTelecomQualitySnapshot(character.province_id, character.locality_id, neighborhood);
  if (network.cellularNetworkConfigured && !network.available) return 0;
  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const online = db.prepare("SELECT 1 FROM player_presence WHERE character_id = ? AND last_seen >= ?")
    .get(characterId, cutoff);
  if (!online) return 0;
  return db.prepare(`UPDATE player_messages
    SET delivered_at = COALESCE(delivered_at, ?)
    WHERE recipient_character_id = ? AND send_status = 'sent' AND delivered_at IS NULL`)
    .run(now(), characterId).changes;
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
  const residence = db.prepare("SELECT province_id, locality_id FROM housing_residences WHERE character_id = ?")
    .get(characterId) as { province_id: string; locality_id: string } | undefined;
  const atStarterHome = travelStatus.status !== "in_transit"
    && Boolean(character && residence)
    && character!.province_id === residence!.province_id
    && character!.locality_id === residence!.locality_id;
  const infrastructure = residence
    ? getLocalityInfrastructure(residence.province_id, residence.locality_id)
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
  const activeModel = findPhoneModel(phone.model_id) ?? PHONE_MODELS[0];
  const remaining = calculateBatteryPercent(
    phone.battery_percent, elapsedMinutes, Boolean(phone.is_powered_on),
    charging, activeModel.batteryDrainFactor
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
        ? "Debes estar en tu residencia registrada para utilizar el cargador doméstico."
        : !powerAvailable
          ? "Apagón: el suministro eléctrico de tu localidad está interrumpido."
          : remaining >= 100
            ? "La batería ya está al máximo."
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



function getPhoneConnectivity(characterId: string) {
  const travel = refreshTravel(characterId);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(characterId) as { province_id: string; locality_id: string } | undefined;
  if (!character) return null;
  const phone = updatePhoneBattery(characterId);
  const infrastructure = getLocalityInfrastructure(character.province_id, character.locality_id);
  const network = getTelecomQualitySnapshot(character.province_id, character.locality_id,
    getCharacterResidenceNeighborhood(characterId, character.province_id, character.locality_id));
  const online = Boolean(db.prepare("SELECT 1 FROM player_presence WHERE character_id = ? AND last_seen >= ?")
    .get(characterId, new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString()));
  return { travel, character, phone, infrastructure, network, online };
}

function isPhoneNetworkAvailable(connection: ReturnType<typeof getPhoneConnectivity>): boolean {
  return Boolean(connection && connection.infrastructure.mobile_network_available
    && (!connection.network.cellularNetworkConfigured || connection.network.available));
}

function isCharacterMobileNetworkAvailable(
  characterId: string,
  provinceId: string,
  localityId: string
): boolean {
  const infrastructure = getLocalityInfrastructure(provinceId, localityId);
  if (!infrastructure.mobile_network_available) return false;
  const neighborhood = getCharacterResidenceNeighborhood(characterId, provinceId, localityId);
  const network = getTelecomQualitySnapshot(provinceId, localityId, neighborhood);
  return !network.cellularNetworkConfigured || Boolean(network.available);
}

function hasInstalledPhoneApplication(characterId: string, appId: string): boolean {
  const phone = db.prepare("SELECT model_id FROM player_phones WHERE character_id = ?")
    .get(characterId) as { model_id: string } | undefined;
  if (!phone) return false;
  const model = findPhoneModel(phone.model_id);
  const application = findPhoneApplication(appId);
  if (!model || !application || !model.apps.includes(application.name)) return false;
  return Boolean(db.prepare(`SELECT 1 FROM player_phone_installed_apps
    WHERE character_id = ? AND model_id = ? AND app_id = ? AND download_ready_at <= ?`)
    .get(characterId, phone.model_id, appId, now()));
}

function processPhoneSmsOutbox(characterId: string) {
  const connection = getPhoneConnectivity(characterId);
  const canTransmit = Boolean(connection && canPhoneExchangeSms({
    inTransit: connection.travel.status === "in_transit",
    phonePoweredOn: Boolean(connection.phone.is_powered_on),
    batteryPercent: connection.phone.battery_percent,
    mobileNetworkAvailable: isPhoneNetworkAvailable(connection)
  }));
  if (!connection || !canTransmit) {
    // Keep in-flight SMS in the carrier queue while the sender has no signal,
    // is travelling, or has a phone without power.
    db.prepare(`UPDATE player_phone_sms
      SET send_status = 'queued', send_after = NULL
      WHERE sender_character_id = ? AND send_status = 'sending'`).run(characterId);
    return { queued: 0, sending: 0, sent: 0 };
  }

  const queue = db.prepare(`SELECT id FROM player_phone_sms
    WHERE sender_character_id = ? AND send_status = 'queued'
    ORDER BY sent_at ASC LIMIT 30`).all(characterId) as { id: string }[];
  const delayMs = calculatePhoneSmsDelayMs(
    connection.network.qualityScore,
    connection.network.latencyMs
  );
  for (const item of queue) {
    const sendAfter = new Date(Date.now() + delayMs).toISOString();
    db.prepare(`UPDATE player_phone_sms
      SET send_status = 'sending', send_after = ?, send_delay_ms = ?
      WHERE id = ? AND send_status = 'queued'`)
      .run(sendAfter, delayMs, item.id);
  }

  db.prepare(`UPDATE player_phone_sms SET send_status = 'sent'
    WHERE sender_character_id = ? AND send_status = 'sending'
      AND send_after IS NOT NULL AND send_after <= ?`).run(characterId, now());

  const counts = db.prepare(`SELECT
      SUM(CASE WHEN send_status = 'queued' THEN 1 ELSE 0 END) AS queued,
      SUM(CASE WHEN send_status = 'sending' THEN 1 ELSE 0 END) AS sending,
      SUM(CASE WHEN send_status = 'sent' AND delivered_at IS NULL THEN 1 ELSE 0 END) AS sent
    FROM player_phone_sms WHERE sender_character_id = ?`)
    .get(characterId) as { queued: number | null; sending: number | null; sent: number | null };
  return { queued: counts.queued ?? 0, sending: counts.sending ?? 0, sent: counts.sent ?? 0 };
}

function deliverPhoneSms(recipientCharacterId: string) {
  const connection = getPhoneConnectivity(recipientCharacterId);
  const canReceive = Boolean(connection && canPhoneExchangeSms({
    inTransit: connection.travel.status === "in_transit",
    phonePoweredOn: Boolean(connection.phone.is_powered_on),
    batteryPercent: connection.phone.battery_percent,
    mobileNetworkAvailable: isPhoneNetworkAvailable(connection)
  }));
  if (!canReceive) return 0;
  const pending = db.prepare(`SELECT sms.id, sms.body, sender.display_name AS sender_name
    FROM player_phone_sms sms JOIN characters sender ON sender.id = sms.sender_character_id
    WHERE sms.recipient_character_id = ? AND sms.send_status = 'sent' AND sms.delivered_at IS NULL
    ORDER BY sms.sent_at ASC LIMIT 50`)
    .all(recipientCharacterId) as { id: string; body: string; sender_name: string }[];
  const markDelivered = db.prepare(`UPDATE player_phone_sms
    SET delivered_at = COALESCE(delivered_at, ?)
    WHERE id = ? AND recipient_character_id = ? AND send_status = 'sent' AND delivered_at IS NULL`);
  let delivered = 0;
  for (const sms of pending) {
    const deliveredAt = now();
    if (markDelivered.run(deliveredAt, sms.id, recipientCharacterId).changes !== 1) continue;
    delivered += 1;
    const preview = sms.body.length > 92 ? sms.body.slice(0, 89) + "…" : sms.body;
    notifyDeviceEvent(
      recipientCharacterId, "communications", "sms_received", "Nuevo SMS",
      sms.sender_name + ": " + preview, "sms:" + sms.id, deliveredAt
    );
  }
  return delivered;
}

function settlePhoneCallTimeouts() {
  const expired = db.prepare(`SELECT calls.id, calls.recipient_character_id, caller.display_name AS caller_name
    FROM player_phone_calls calls JOIN characters caller ON caller.id = calls.caller_character_id
    WHERE calls.status = 'ringing' AND calls.ring_expires_at <= ?`)
    .all(now()) as { id: string; recipient_character_id: string; caller_name: string }[];
  for (const call of expired) {
    const timestamp = now();
    const changes = db.prepare(`UPDATE player_phone_calls
      SET status = 'missed', ended_at = ?, end_reason = 'Sin respuesta'
      WHERE id = ? AND status = 'ringing'`).run(timestamp, call.id).changes;
    if (changes === 1) notifyDeviceEvent(
      call.recipient_character_id, "communications", "missed_call", "Llamada perdida",
      "Llamada de " + call.caller_name + " · Sin respuesta.", "call:" + call.id, timestamp
    );
  }
}

function settleActivePhoneCalls(characterId?: string) {
  const activeRows = characterId
    ? db.prepare(`SELECT id, caller_character_id, recipient_character_id
        FROM player_phone_calls
        WHERE status = 'active' AND (caller_character_id = ? OR recipient_character_id = ?)`)
        .all(characterId, characterId) as { id: string; caller_character_id: string; recipient_character_id: string }[]
    : db.prepare(`SELECT id, caller_character_id, recipient_character_id
        FROM player_phone_calls WHERE status = 'active'`)
        .all() as { id: string; caller_character_id: string; recipient_character_id: string }[];

  let ended = 0;
  for (const call of activeRows) {
    const caller = getPhoneConnectivity(call.caller_character_id);
    const recipient = getPhoneConnectivity(call.recipient_character_id);
    const communicationBlocked = getCommunicationBlock(
      call.caller_character_id, call.recipient_character_id
    ).blocked;
    const bothReady = Boolean(caller && recipient && !communicationBlocked
      && caller.travel.status !== "in_transit"
      && recipient.travel.status !== "in_transit"
      && caller.phone.is_powered_on && caller.phone.battery_percent > 0
      && isPhoneNetworkAvailable(caller) && caller.online
      && recipient.phone.is_powered_on && recipient.phone.battery_percent > 0
      && isPhoneNetworkAvailable(recipient) && recipient.online);

    if (!bothReady) {
      const result = db.prepare(`UPDATE player_phone_calls
        SET status = 'ended', ended_at = ?, end_reason = ?
        WHERE id = ? AND status = 'active'`)
        .run(now(), communicationBlocked ? "Comunicación bloqueada" : "Conexión perdida", call.id);
      ended += result.changes;
    } else {
      db.prepare("UPDATE player_phone_calls SET last_activity_at = ? WHERE id = ? AND status = 'active'")
        .run(now(), call.id);
    }
  }
  return ended;
}

function runPhoneCommunicationCycle() {
  const pendingSenders = db.prepare(`SELECT sender_character_id AS character_id
    FROM player_phone_sms
    WHERE send_status IN ('queued','sending')
    GROUP BY sender_character_id
    ORDER BY MIN(sent_at) ASC LIMIT 250`)
    .all() as { character_id: string }[];
  for (const sender of pendingSenders) {
    try {
      processPhoneSmsOutbox(sender.character_id);
    } catch (error) {
      app.log.error({ error, characterId: sender.character_id }, "No se pudo procesar la cola SMS saliente");
    }
  }

  const pendingRecipients = db.prepare(`SELECT recipient_character_id AS character_id
    FROM player_phone_sms
    WHERE send_status = 'sent' AND delivered_at IS NULL
    GROUP BY recipient_character_id
    ORDER BY MIN(sent_at) ASC LIMIT 250`)
    .all() as { character_id: string }[];
  for (const recipient of pendingRecipients) {
    try {
      deliverPhoneSms(recipient.character_id);
    } catch (error) {
      app.log.error({ error, characterId: recipient.character_id }, "No se pudo entregar el buzón SMS");
    }
  }

  settlePhoneCallTimeouts();
  settleActivePhoneCalls();
}

app.get("/api/phone", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const characterId = session.character.id;
  const phone = updatePhoneBattery(characterId);
  const model = findPhoneModel(phone.model_id) ?? PHONE_MODELS[0];

  db.prepare(`INSERT OR IGNORE INTO player_phone_owned_models
    (character_id, model_id, acquired_at, purchase_price_cents)
    VALUES (?, ?, ?, 0)`).run(characterId, model.id, now());

  // Seed every protected built-in app on first use and migrate existing accounts.
  // The phone's world systems (bank, transport, jobs, services, housing, etc.)
  // are part of the game itself, not optional downloads that can strand a player.
  const insertSystemApp = db.prepare(`INSERT OR IGNORE INTO player_phone_installed_apps
    (character_id, model_id, app_id, installed_at, download_ready_at)
    VALUES (?, ?, ?, ?, ?)`);
  const systemAppsTimestamp = now();
  for (const application of PHONE_APPLICATIONS.filter((item) =>
    item.system && model.apps.includes(item.name)
  )) {
    insertSystemApp.run(characterId, model.id, application.id, systemAppsTimestamp, systemAppsTimestamp);
  }

  const installedRows = db.prepare(`SELECT app_id, installed_at, download_ready_at
    FROM player_phone_installed_apps WHERE character_id = ? AND model_id = ?`)
    .all(characterId, model.id) as { app_id: string; installed_at: string; download_ready_at: string }[];
  const installedById = new Map(installedRows.map((row) => [row.app_id, row]));
  const timestamp = now();

  const ownedRows = db.prepare(`SELECT model_id, acquired_at, purchase_price_cents
    FROM player_phone_owned_models WHERE character_id = ? ORDER BY acquired_at`)
    .all(characterId) as { model_id: string; acquired_at: string; purchase_price_cents: number }[];
  const ownedIds = new Set(ownedRows.map((row) => row.model_id));
  const wallet = ensureWallet(characterId);
  const location = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(characterId) as { province_id: string; locality_id: string } | undefined;
  const residenceNeighborhood = location
    ? getCharacterResidenceNeighborhood(characterId, location.province_id, location.locality_id)
    : undefined;
  const network = location
    ? getTelecomQualitySnapshot(location.province_id, location.locality_id, residenceNeighborhood)
    : null;

  const appCatalog = PHONE_APPLICATIONS.filter((item) => model.apps.includes(item.name)).map((item) => {
    const row = installedById.get(item.id);
    const downloading = Boolean(row && row.download_ready_at > timestamp);
    return {
      ...item,
      supported: true,
      installed: Boolean(row && !downloading),
      downloading,
      readyAt: downloading ? row!.download_ready_at : null
    };
  });
  const installedNames = appCatalog.filter((item) => item.installed).map((item) => item.name);

  return {
    model,
    batteryPercent: Math.round(phone.battery_percent * 10) / 10,
    poweredOn: Boolean(phone.is_powered_on),
    apps: installedNames,
    availableApps: model.apps,
    appCatalog,
    network: network ? {
      available: network.available,
      status: network.status,
      qualityScore: network.qualityScore,
      downloadMbps: network.downloadMbps,
      latencyMs: network.latencyMs,
      powerAffected: network.powerAffected
    } : null,
    charging: Boolean(phone.is_charging),
    canCharge: Boolean(phone.can_charge) || Boolean(phone.is_charging),
    chargeReason: phone.charge_reason,
    chargeSource: phone.is_charging ? "Cargador de la vivienda inicial" : null,
    note: phone.is_charging
      ? "Cargando: +5% por minuto apagado o +3% encendido."
      : phone.battery_percent <= 0
        ? "Sin batería. Conecta el cargador en tu vivienda inicial."
        : "La batería se consume según el modelo mientras el dispositivo está encendido.",
    catalog: PHONE_MODELS.map((item) => ({ ...item, owned: ownedIds.has(item.id), active: item.id === model.id })),
    ownedModels: ownedRows.map((row) => ({
      modelId: row.model_id, acquiredAt: row.acquired_at, purchasePriceCents: row.purchase_price_cents
    })),
    wallet: { cashCents: wallet.cash_cents, bankCents: wallet.bank_cents }
  };
});

app.post<{ Body: { modelId?: string; paymentMethod?: string; idempotencyKey?: string } }>(
  "/api/phone/market/purchase", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para comprar un teléfono." });

    const characterId = session.character.id;
    const modelId = String(request.body?.modelId ?? "").trim();
    const paymentMethod = String(request.body?.paymentMethod ?? "bank");
    const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
    const model = findPhoneModel(modelId);

    if (!model) return reply.code(400).send({ error: "Ese modelo no existe en el catálogo." });
    if (model.priceCents <= 0) return reply.code(400).send({ error: "El teléfono inicial ya viene incluido." });
    if (paymentMethod !== "bank" && paymentMethod !== "cash")
      return reply.code(400).send({ error: "Selecciona un método de pago válido." });
    if (suppliedKey.length < 8 || suppliedKey.length > 100)
      return reply.code(400).send({ error: "No se pudo validar la clave de compra." });

    const idempotencyKey = "phone-model:" + characterId + ":" + suppliedKey;
    try {
      const buyModel = db.transaction(() => {
        const previous = db.prepare(`SELECT id, model_id, payment_method, amount_cents
          FROM player_phone_model_purchases WHERE idempotency_key = ?`)
          .get(idempotencyKey) as { id: string; model_id: string; payment_method: "bank" | "cash"; amount_cents: number } | undefined;
        if (previous) {
          if (previous.model_id !== modelId || previous.payment_method !== paymentMethod)
            throw new Error("IDEMPOTENCY_CONFLICT");
          const currentWallet = ensureWallet(characterId);
          return { replayed: true, purchaseId: previous.id, amountCents: previous.amount_cents,
            cashCents: currentWallet.cash_cents, bankCents: currentWallet.bank_cents };
        }

        const owned = db.prepare(`SELECT 1 FROM player_phone_owned_models WHERE character_id = ? AND model_id = ?`)
          .get(characterId, modelId);
        if (owned) throw new Error("PHONE_ALREADY_OWNED");

        const wallet = ensureWallet(characterId);
        const timestamp = now();
        const changed = paymentMethod === "bank"
          ? db.prepare(`UPDATE player_wallets SET bank_cents = bank_cents - ?, updated_at = ?
              WHERE character_id = ? AND bank_cents >= ?`).run(model.priceCents, timestamp, characterId, model.priceCents)
          : db.prepare(`UPDATE player_wallets SET cash_cents = cash_cents - ?, updated_at = ?
              WHERE character_id = ? AND cash_cents >= ?`).run(model.priceCents, timestamp, characterId, model.priceCents);
        if (!changed.changes) throw new Error(paymentMethod === "bank" ? "INSUFFICIENT_BANK" : "INSUFFICIENT_CASH");

        const purchaseId = randomUUID();
        db.prepare(`INSERT INTO player_phone_owned_models
          (character_id, model_id, acquired_at, purchase_price_cents) VALUES (?, ?, ?, ?)`)
          .run(characterId, modelId, timestamp, model.priceCents);
        db.prepare(`INSERT INTO player_phone_model_purchases
          (id, idempotency_key, character_id, model_id, payment_method, amount_cents, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(purchaseId, idempotencyKey, characterId, modelId, paymentMethod, model.priceCents, timestamp);
        const updatedWallet = ensureWallet(characterId);
        return { replayed: false, purchaseId, amountCents: model.priceCents,
          cashCents: updatedWallet.cash_cents, bankCents: updatedWallet.bank_cents };
      });

      const result = buyModel();
      if (!result.replayed) audit(session.account.id, "phone.model_purchased", {
        modelId, paymentMethod, amountCents: model.priceCents, purchaseId: result.purchaseId
      });
      return reply.code(result.replayed ? 200 : 201).send({ ok: true, ...result, modelId, paymentMethod });
    } catch (error) {
      if (error instanceof Error && error.message === "INSUFFICIENT_BANK")
        return reply.code(409).send({ error: "No tienes saldo bancario suficiente para este teléfono." });
      if (error instanceof Error && error.message === "INSUFFICIENT_CASH")
        return reply.code(409).send({ error: "No tienes efectivo suficiente para este teléfono." });
      if (error instanceof Error && error.message === "PHONE_ALREADY_OWNED")
        return reply.code(409).send({ error: "Ya tienes este modelo. Puedes activarlo desde tu colección." });
      if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
        return reply.code(409).send({ error: "La clave de compra ya se utilizó con otros datos." });
      request.log.error(error);
      return reply.code(409).send({ error: "No se pudo completar la compra del teléfono." });
    }
  }
);

app.post<{ Body: { modelId?: string } }>("/api/phone/model", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para cambiar de teléfono." });
  const characterId = session.character.id;
  const modelId = String(request.body?.modelId ?? "").trim();
  if (!findPhoneModel(modelId)) return reply.code(400).send({ error: "Ese modelo no existe." });
  const owned = db.prepare(`SELECT 1 FROM player_phone_owned_models
    WHERE character_id = ? AND model_id = ?`).get(characterId, modelId);
  if (!owned) return reply.code(403).send({ error: "Primero debes comprar ese teléfono." });

  const activeListing = db.prepare(`SELECT 1 FROM player_phone_used_listings
    WHERE seller_character_id = ? AND model_id = ? AND status = 'active'`)
    .get(characterId, modelId);
  if (activeListing) return reply.code(409).send({ error: "Retira la publicación de Drak Market antes de activar ese teléfono." });

  const current = updatePhoneBattery(characterId);
  if (current.model_id !== modelId) {
    db.prepare("UPDATE player_phones SET model_id = ?, last_battery_update = ? WHERE character_id = ?")
      .run(modelId, now(), characterId);
    audit(session.account.id, "phone.model_activated", { modelId });
  }
  return { ok: true, modelId };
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



app.post<{ Body: { appId?: string; action?: string } }>("/api/phone/apps", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para administrar aplicaciones." });
  const characterId = session.character.id;
  const appId = String(request.body?.appId ?? "").trim();
  const action = String(request.body?.action ?? "").trim();
  const application = findPhoneApplication(appId);
  if (!application || !["install", "uninstall"].includes(action))
    return reply.code(400).send({ error: "Selecciona una aplicación y una acción válidas." });

  const connection = getPhoneConnectivity(characterId);
  if (!connection) return reply.code(404).send({ error: "No se encontró tu teléfono." });
  if (connection.travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes administrar aplicaciones durante un viaje." });
  const model = findPhoneModel(connection.phone.model_id) ?? PHONE_MODELS[0];
  if (!model.apps.includes(application.name))
    return reply.code(403).send({ error: "Esta aplicación no es compatible con tu modelo actual." });

  const existing = db.prepare(`SELECT download_ready_at FROM player_phone_installed_apps
    WHERE character_id = ? AND model_id = ? AND app_id = ?`)
    .get(characterId, model.id, appId) as { download_ready_at: string } | undefined;

  if (action === "uninstall") {
    if (application.system) return reply.code(403).send({ error: "Esta aplicación es necesaria para el sistema y no se puede eliminar." });
    if (!existing) return reply.code(404).send({ error: "La aplicación no está instalada." });
    db.prepare(`DELETE FROM player_phone_installed_apps
      WHERE character_id = ? AND model_id = ? AND app_id = ?`).run(characterId, model.id, appId);
    audit(session.account.id, "phone.app_uninstalled", { modelId: model.id, appId });
    return { ok: true, action, appId };
  }

  if (!connection.phone.is_powered_on || connection.phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Enciende el teléfono y comprueba la batería antes de descargar." });
  if (!isPhoneNetworkAvailable(connection))
    return reply.code(503).send({ error: "No hay cobertura móvil. La descarga no ha comenzado." });
  if (!hasInstalledPhoneApplication(characterId, "store"))
    return reply.code(403).send({ error: "Drak Apps no está instalado en este dispositivo." });
  if (existing) {
    return reply.code(409).send({
      error: existing.download_ready_at > now()
        ? "La aplicación todavía se está descargando."
        : "La aplicación ya está instalada."
    });
  }

  const installedRows = db.prepare(`SELECT app_id FROM player_phone_installed_apps
    WHERE character_id = ? AND model_id = ?`).all(characterId, model.id) as { app_id: string }[];
  const usedStorageMb = installedRows.reduce((sum, row) =>
    sum + (findPhoneApplication(row.app_id)?.sizeMb ?? 0), 0);
  const capacityMb = model.storageGb * 1024;
  if (usedStorageMb + application.sizeMb > capacityMb)
    return reply.code(409).send({ error: "No hay espacio suficiente. Libera almacenamiento y vuelve a intentarlo." });

  const downloadMs = calculatePhoneAppDownloadMs(
    application.sizeMb, connection.network.downloadMbps, connection.network.qualityScore
  );
  const startedAt = now();
  const readyAt = new Date(Date.now() + downloadMs).toISOString();
  db.prepare(`INSERT INTO player_phone_installed_apps
    (character_id, model_id, app_id, installed_at, download_ready_at)
    VALUES (?, ?, ?, ?, ?)`)
    .run(characterId, model.id, appId, startedAt, readyAt);
  audit(session.account.id, "phone.app_download_started", { modelId: model.id, appId, downloadMs });
  return reply.code(202).send({ ok: true, action, appId, downloadMs, readyAt });
});

app.get("/api/phone/communications", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar las llamadas." });
  const characterId = session.character.id;
  if (!hasInstalledPhoneApplication(characterId, "calls"))
    return reply.code(403).send({ error: "La aplicación Llamadas no está instalada." });

  processPhoneSmsOutbox(characterId);
  deliverPhoneSms(characterId);
  settlePhoneCallTimeouts();
  settleActivePhoneCalls(characterId);

  const calls = db.prepare(`SELECT pc.id, pc.caller_character_id, pc.recipient_character_id,
      pc.status, pc.started_at, pc.answered_at, pc.ended_at, pc.quality_score, pc.end_reason,
      caller.display_name AS caller_name, recipient.display_name AS recipient_name
    FROM player_phone_calls pc
    JOIN characters caller ON caller.id = pc.caller_character_id
    JOIN characters recipient ON recipient.id = pc.recipient_character_id
    WHERE pc.caller_character_id = ? OR pc.recipient_character_id = ?
    ORDER BY pc.started_at DESC LIMIT 40`)
    .all(characterId, characterId) as {
      id: string; caller_character_id: string; recipient_character_id: string; status: string;
      started_at: string; answered_at: string | null; ended_at: string | null;
      quality_score: number | null; end_reason: string; caller_name: string; recipient_name: string
    }[];
  const activeCall = calls.find((call) => call.status === "active") ?? null;
  const incomingCalls = calls.filter((call) => call.status === "ringing" && call.recipient_character_id === characterId);
  const connection = getPhoneConnectivity(characterId);
  const unreadSms = db.prepare(`SELECT COUNT(*) AS count FROM player_phone_sms
    WHERE recipient_character_id = ? AND delivered_at IS NOT NULL AND read_at IS NULL`)
    .get(characterId) as { count: number };
  const missedCalls = db.prepare(`SELECT COUNT(*) AS count FROM player_phone_calls
    WHERE recipient_character_id = ? AND status = 'missed' AND started_at >= ?`)
    .get(characterId, new Date(Date.now() - 86_400_000).toISOString()) as { count: number };

  return {
    activeCall: activeCall ? {
      id: activeCall.id,
      otherCharacterId: activeCall.caller_character_id === characterId ? activeCall.recipient_character_id : activeCall.caller_character_id,
      otherDisplayName: activeCall.caller_character_id === characterId ? activeCall.recipient_name : activeCall.caller_name,
      direction: activeCall.caller_character_id === characterId ? "outgoing" : "incoming",
      startedAt: activeCall.started_at,
      answeredAt: activeCall.answered_at,
      qualityScore: activeCall.quality_score,
      qualityLabel: getPhoneCallQualityLabel(activeCall.quality_score)
    } : null,
    incomingCalls: incomingCalls.map((call) => ({
      id: call.id, callerId: call.caller_character_id, callerName: call.caller_name, startedAt: call.started_at
    })),
    history: calls.map((call) => ({
      id: call.id,
      otherCharacterId: call.caller_character_id === characterId ? call.recipient_character_id : call.caller_character_id,
      otherDisplayName: call.caller_character_id === characterId ? call.recipient_name : call.caller_name,
      direction: call.caller_character_id === characterId ? "outgoing" : "incoming",
      status: call.status,
      startedAt: call.started_at,
      endedAt: call.ended_at,
      durationSeconds: call.answered_at && call.ended_at
        ? Math.max(0, Math.round((new Date(call.ended_at).getTime() - new Date(call.answered_at).getTime()) / 1000))
        : 0,
      qualityLabel: getPhoneCallQualityLabel(call.quality_score),
      endReason: call.end_reason
    })),
    unreadSmsCount: unreadSms.count,
    missedCallCount: missedCalls.count,
    incomingCallCount: incomingCalls.length,
    network: connection ? {
      available: isPhoneNetworkAvailable(connection),
      status: connection.network.status,
      qualityScore: connection.network.qualityScore,
      latencyMs: connection.network.latencyMs
    } : null
  };
});

app.post<{ Body: { contactId?: string } }>("/api/phone/calls", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para llamar." });
  const callerId = session.character.id;
  const recipientId = String(request.body?.contactId ?? "").trim();
  if (!recipientId || recipientId === callerId)
    return reply.code(400).send({ error: "Selecciona un contacto válido." });
  if (!hasInstalledPhoneApplication(callerId, "calls"))
    return reply.code(403).send({ error: "La aplicación Llamadas no está instalada." });
  const contact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(callerId, recipientId);
  if (!contact) return reply.code(403).send({ error: "Solo puedes llamar a ciudadanos de tu agenda." });
  if (getCommunicationBlock(callerId, recipientId).blocked)
    return reply.code(403).send({ error: "La comunicación con este ciudadano está restringida." });

  const caller = getPhoneConnectivity(callerId);
  if (!caller || caller.travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes llamar durante un viaje." });
  if (!caller.phone.is_powered_on || caller.phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería." });
  if (!isPhoneNetworkAvailable(caller))
    return reply.code(503).send({ error: "No hay cobertura móvil para iniciar la llamada." });

  const activeForCaller = db.prepare(`SELECT 1 FROM player_phone_calls
    WHERE status IN ('ringing','active') AND (caller_character_id = ? OR recipient_character_id = ?)`)
    .get(callerId, callerId);
  if (activeForCaller) return reply.code(409).send({ error: "Ya tienes una llamada en curso." });

  const recipient = getPhoneConnectivity(recipientId);
  const recipientPresent = Boolean(db.prepare("SELECT 1 FROM player_presence WHERE character_id = ? AND last_seen >= ?")
    .get(recipientId, new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString()));
  const recipientBusy = Boolean(db.prepare(`SELECT 1 FROM player_phone_calls
    WHERE status IN ('ringing','active') AND (caller_character_id = ? OR recipient_character_id = ?)`)
    .get(recipientId, recipientId));
  const available = Boolean(recipient && recipientPresent && recipient.travel.status !== "in_transit"
    && recipient.phone.is_powered_on && recipient.phone.battery_percent > 0
    && isPhoneNetworkAvailable(recipient) && !recipientBusy);

  const timestamp = now();
  const callId = randomUUID();
  const qualityScore = Math.min(
    caller.network.qualityScore ?? 45,
    recipient?.network.qualityScore ?? 45
  );
  const recipientPhoneOff = !recipient || !recipient.phone.is_powered_on || recipient.phone.battery_percent <= 0;
  const recipientHasNoCoverage = !isPhoneNetworkAvailable(recipient);
  const missedReason = recipientBusy ? "Ocupado"
    : !recipientPresent ? "No disponible"
      : recipientPhoneOff ? "Teléfono apagado"
        : recipientHasNoCoverage ? "Sin cobertura" : "No disponible";
  db.prepare(`INSERT INTO player_phone_calls
    (id, caller_character_id, recipient_character_id, status, started_at, ring_expires_at,
      answered_at, ended_at, last_activity_at, quality_score, end_reason)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`)
    .run(
      callId, callerId, recipientId, available ? "ringing" : "missed",
      timestamp, new Date(Date.now() + 30_000).toISOString(),
      available ? null : timestamp, timestamp, qualityScore, available ? "" : missedReason
    );
  if (!available) {
    const callerName = db.prepare("SELECT display_name FROM characters WHERE id = ?")
      .get(callerId) as { display_name: string } | undefined;
    notifyDeviceEvent(
      recipientId, "communications", "missed_call", "Llamada perdida",
      "Intento de llamada de " + (callerName?.display_name ?? "un contacto") + " · " + missedReason + ".",
      "call:" + callId, timestamp
    );
  }
  audit(session.account.id, "phone.call_started", { recipientId, callId, status: available ? "ringing" : "missed" });
  return reply.code(201).send({
    ok: true, callId, status: available ? "ringing" : "missed",
    message: available ? "Llamando..." : "La llamada no pudo completarse: " + missedReason + "."
  });
});

app.post<{ Params: { callId: string }; Body: { action?: string } }>(
  "/api/phone/calls/:callId/respond", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para responder." });
    const characterId = session.character.id;
    if (!hasInstalledPhoneApplication(characterId, "calls"))
      return reply.code(403).send({ error: "La aplicación Llamadas no está instalada." });
    const action = String(request.body?.action ?? "");
    if (action !== "accept" && action !== "decline")
      return reply.code(400).send({ error: "La respuesta no es válida." });
    const call = db.prepare("SELECT * FROM player_phone_calls WHERE id = ? AND recipient_character_id = ?")
      .get(request.params.callId, characterId) as {
        id: string; caller_character_id: string; status: string; ring_expires_at: string
      } | undefined;
    if (!call) return reply.code(404).send({ error: "No se encontró esa llamada entrante." });
    if (call.status !== "ringing") return reply.code(409).send({ error: "La llamada ya no está disponible." });
    if (new Date(call.ring_expires_at).getTime() <= Date.now()) {
      const timestamp = now();
      const changes = db.prepare("UPDATE player_phone_calls SET status = 'missed', ended_at = ?, end_reason = 'Sin respuesta' WHERE id = ? AND status = 'ringing'")
        .run(timestamp, call.id).changes;
      if (changes === 1) {
        const caller = db.prepare("SELECT display_name FROM characters WHERE id = ?")
          .get(call.caller_character_id) as { display_name: string } | undefined;
        notifyDeviceEvent(
          characterId, "communications", "missed_call", "Llamada perdida",
          "Llamada de " + (caller?.display_name ?? "un contacto") + " · Sin respuesta.",
          "call:" + call.id, timestamp
        );
      }
      return reply.code(409).send({ error: "La llamada expiró." });
    }
    if (action === "decline") {
      db.prepare("UPDATE player_phone_calls SET status = 'declined', ended_at = ?, end_reason = 'Rechazada' WHERE id = ? AND status = 'ringing'")
        .run(now(), call.id);
      audit(session.account.id, "phone.call_declined", { callId: call.id });
      return { ok: true, status: "declined" };
    }

    const self = getPhoneConnectivity(characterId);
    const caller = getPhoneConnectivity(call.caller_character_id);
    const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
    const bothOnline = Boolean(self?.online && caller?.online
      && self.phone.is_powered_on && self.phone.battery_percent > 0 && isPhoneNetworkAvailable(self)
      && caller.phone.is_powered_on && caller.phone.battery_percent > 0 && isPhoneNetworkAvailable(caller)
      && db.prepare("SELECT 1 FROM player_presence WHERE character_id = ? AND last_seen >= ?").get(call.caller_character_id, cutoff));
    if (!bothOnline) {
      db.prepare("UPDATE player_phone_calls SET status = 'missed', ended_at = ?, end_reason = 'Conexión perdida' WHERE id = ? AND status = 'ringing'")
        .run(now(), call.id);
      return reply.code(409).send({ error: "La otra persona perdió la conexión." });
    }
    db.prepare(`UPDATE player_phone_calls SET status = 'active', answered_at = ?, last_activity_at = ?
      WHERE id = ? AND status = 'ringing'`).run(now(), now(), call.id);
    audit(session.account.id, "phone.call_answered", { callId: call.id });
    return { ok: true, status: "active" };
  }
);

app.post<{ Params: { callId: string } }>("/api/phone/calls/:callId/end", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para colgar." });
  const call = db.prepare(`SELECT id, caller_character_id, recipient_character_id, status
    FROM player_phone_calls WHERE id = ? AND (caller_character_id = ? OR recipient_character_id = ?)`)
    .get(request.params.callId, session.character.id, session.character.id) as {
      id: string; caller_character_id: string; recipient_character_id: string; status: string
    } | undefined;
  if (!call) return reply.code(404).send({ error: "No se encontró esa llamada." });
  if (!["ringing", "active"].includes(call.status)) return { ok: true, status: call.status };
  const nextStatus = call.status === "ringing" && call.caller_character_id === session.character.id
    ? "cancelled" : "ended";
  db.prepare("UPDATE player_phone_calls SET status = ?, ended_at = ?, end_reason = ? WHERE id = ?")
    .run(nextStatus, now(), nextStatus === "cancelled" ? "Cancelada" : "Finalizada", call.id);
  audit(session.account.id, "phone.call_ended", { callId: call.id, status: nextStatus });
  return { ok: true, status: nextStatus };
});

app.get<{ Params: { contactId: string } }>("/api/phone/sms/:contactId", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para abrir SMS." });
  const characterId = session.character.id;
  const contactId = request.params.contactId;
  if (!hasInstalledPhoneApplication(characterId, "sms"))
    return reply.code(403).send({ error: "La aplicación SMS no está instalada." });
  if (!db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(characterId, contactId)) return reply.code(403).send({ error: "Este ciudadano no está en tu agenda." });
  if (getCommunicationBlock(characterId, contactId).blocked)
    return reply.code(403).send({ error: "La comunicación con este ciudadano está restringida." });

  processPhoneSmsOutbox(characterId);
  processPhoneSmsOutbox(contactId);
  deliverPhoneSms(characterId);
  deliverPhoneSms(contactId);
  const connection = getPhoneConnectivity(characterId);
  if (connection && canPhoneExchangeSms({
    inTransit: connection.travel.status === "in_transit",
    phonePoweredOn: Boolean(connection.phone.is_powered_on),
    batteryPercent: connection.phone.battery_percent,
    mobileNetworkAvailable: isPhoneNetworkAvailable(connection)
  })) {
    db.prepare(`UPDATE player_phone_sms SET read_at = COALESCE(read_at, ?)
      WHERE sender_character_id = ? AND recipient_character_id = ? AND delivered_at IS NOT NULL AND read_at IS NULL`)
      .run(now(), contactId, characterId);
  }

  const messages = db.prepare(`SELECT id, sender_character_id, recipient_character_id, body,
      sent_at, send_status, send_after, send_delay_ms, delivered_at, read_at
    FROM (
      SELECT * FROM player_phone_sms
      WHERE (sender_character_id = ? AND recipient_character_id = ?)
         OR (sender_character_id = ? AND recipient_character_id = ?)
      ORDER BY sent_at DESC LIMIT 100
    ) ORDER BY sent_at ASC`)
    .all(characterId, contactId, contactId, characterId) as {
      id: string; sender_character_id: string; recipient_character_id: string; body: string;
      sent_at: string; send_status: "queued" | "sending" | "sent"; send_after: string | null;
      send_delay_ms: number; delivered_at: string | null; read_at: string | null
    }[];

  return {
    contactId,
    network: connection ? {
      available: isPhoneNetworkAvailable(connection),
      status: connection.network.status,
      qualityScore: connection.network.qualityScore,
      latencyMs: connection.network.latencyMs
    } : null,
    messages: messages.map((message) => ({
      id: message.id,
      senderId: message.sender_character_id,
      text: message.body,
      sentAt: message.sent_at,
      sendStatus: message.send_status,
      sendDelayMs: message.send_delay_ms,
      remainingMs: message.send_status === "sending" && message.send_after
        ? Math.max(0, new Date(message.send_after).getTime() - Date.now()) : 0,
      deliveredAt: message.delivered_at,
      readAt: message.read_at,
      status: message.read_at ? "read" : message.delivered_at ? "delivered" : message.send_status
    }))
  };
});

app.post<{ Body: { recipientId?: string; text?: string; clientMessageId?: string } }>(
  "/api/phone/sms", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para enviar SMS." });
    const senderId = session.character.id;
    const recipientId = String(request.body?.recipientId ?? "").trim();
    const body = typeof request.body?.text === "string" ? request.body.text.trim() : "";
    const clientMessageId = String(request.body?.clientMessageId ?? randomUUID()).trim();
    if (!recipientId || recipientId === senderId)
      return reply.code(400).send({ error: "Selecciona un contacto válido." });
    if (!body || body.length > 320)
      return reply.code(400).send({ error: "El SMS debe tener entre 1 y 320 caracteres." });
    if (clientMessageId.length < 8 || clientMessageId.length > 100)
      return reply.code(400).send({ error: "No se pudo validar el identificador del SMS." });
    if (!hasInstalledPhoneApplication(senderId, "sms"))
      return reply.code(403).send({ error: "La aplicación SMS no está instalada." });
    if (!db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
      .get(senderId, recipientId)) return reply.code(403).send({ error: "Agrega al ciudadano a tu agenda antes de enviarle un SMS." });
    if (getCommunicationBlock(senderId, recipientId).blocked)
      return reply.code(403).send({ error: "La comunicación con este ciudadano está restringida." });

    const connection = getPhoneConnectivity(senderId);
    if (!connection || connection.travel.status === "in_transit")
      return reply.code(409).send({ error: "No puedes enviar SMS durante un viaje." });
    if (!connection.phone.is_powered_on || connection.phone.battery_percent <= 0)
      return reply.code(409).send({ error: "El teléfono está apagado o sin batería." });

    const existing = db.prepare(`SELECT id, recipient_character_id, body, sent_at, send_status, delivered_at
      FROM player_phone_sms WHERE sender_character_id = ? AND client_message_id = ?`)
      .get(senderId, clientMessageId) as {
        id: string; recipient_character_id: string; body: string; sent_at: string;
        send_status: string; delivered_at: string | null
      } | undefined;
    if (existing) {
      if (existing.recipient_character_id !== recipientId || existing.body !== body)
        return reply.code(409).send({ error: "El identificador ya se usó con otro SMS." });
      return { ok: true, replayed: true, smsId: existing.id, sendStatus: existing.send_status, deliveredAt: existing.delivered_at };
    }

    const cutoff = new Date(Date.now() - 60_000).toISOString();
    const sentCount = db.prepare("SELECT COUNT(*) AS count FROM player_phone_sms WHERE sender_character_id = ? AND sent_at >= ?")
      .get(senderId, cutoff) as { count: number };
    if (sentCount.count >= 20) return reply.code(429).send({ error: "Has enviado demasiados SMS. Espera un minuto." });

    const smsId = randomUUID();
    db.prepare(`INSERT INTO player_phone_sms
      (id, client_message_id, sender_character_id, recipient_character_id, body, sent_at, send_status)
      VALUES (?, ?, ?, ?, ?, ?, 'queued')`)
      .run(smsId, clientMessageId, senderId, recipientId, body, now());
    processPhoneSmsOutbox(senderId);
    deliverPhoneSms(recipientId);
    const saved = db.prepare("SELECT send_status, send_delay_ms, send_after FROM player_phone_sms WHERE id = ?")
      .get(smsId) as { send_status: string; send_delay_ms: number; send_after: string | null };
    audit(session.account.id, "phone.sms_sent", { recipientId, smsId, sendStatus: saved.send_status });
    return reply.code(201).send({
      ok: true, smsId, sendStatus: saved.send_status, sendDelayMs: saved.send_delay_ms,
      remainingMs: saved.send_after ? Math.max(0, new Date(saved.send_after).getTime() - Date.now()) : 0
    });
  }
);

app.get("/api/phone/used-market", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para abrir Drak Market." });
  const connection = getPhoneConnectivity(session.character.id);
  if (!connection || connection.travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes consultar el mercado durante un viaje." });
  if (!connection.phone.is_powered_on || connection.phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido." });
  if (!isPhoneNetworkAvailable(connection))
    return reply.code(503).send({ error: "Drak Market no está disponible sin cobertura móvil." });
  if (!hasInstalledPhoneApplication(session.character.id, "store"))
    return reply.code(403).send({ error: "Drak Apps no está instalado." });

  const listings = db.prepare(`SELECT l.id, l.seller_character_id, l.model_id, l.price_cents, l.created_at,
      c.display_name AS seller_name
    FROM player_phone_used_listings l
    JOIN characters c ON c.id = l.seller_character_id
    WHERE l.status = 'active'
    ORDER BY l.created_at DESC LIMIT 80`).all() as {
      id: string; seller_character_id: string; model_id: string; price_cents: number;
      created_at: string; seller_name: string
    }[];
  const ownedRows = db.prepare("SELECT model_id FROM player_phone_owned_models WHERE character_id = ?")
    .all(session.character.id) as { model_id: string }[];
  const ownedIds = new Set(ownedRows.map((row) => row.model_id));
  const currentModel = connection.phone.model_id;
  return {
    listings: listings.map((listing) => ({
      id: listing.id,
      model: findPhoneModel(listing.model_id),
      sellerId: listing.seller_character_id,
      sellerName: listing.seller_name,
      priceCents: listing.price_cents,
      createdAt: listing.created_at,
      ownListing: listing.seller_character_id === session.character!.id,
      alreadyOwned: ownedIds.has(listing.model_id),
      canBuy: listing.seller_character_id !== session.character!.id
        && !ownedIds.has(listing.model_id)
        && currentModel !== listing.model_id
    }))
  };
});

app.post<{ Body: { modelId?: string; priceCents?: number } }>("/api/phone/used-market/list", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para publicar un teléfono." });
  const characterId = session.character.id;
  const modelId = String(request.body?.modelId ?? "").trim();
  const priceCents = request.body?.priceCents;
  const model = findPhoneModel(modelId);
  if (!model || !Number.isSafeInteger(priceCents) || Number(priceCents) < 100 || Number(priceCents) > MAX_PHONE_USED_PRICE_CENTS)
    return reply.code(400).send({ error: "Comprueba el modelo y el precio de publicación." });
  const connection = getPhoneConnectivity(characterId);
  if (!connection || connection.travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes publicar durante un viaje." });
  if (!connection.phone.is_powered_on || !isPhoneNetworkAvailable(connection))
    return reply.code(503).send({ error: "Necesitas el teléfono encendido y cobertura móvil." });
  if (!hasInstalledPhoneApplication(characterId, "store"))
    return reply.code(403).send({ error: "Drak Apps no está instalado." });
  if (connection.phone.model_id === modelId)
    return reply.code(409).send({ error: "No puedes vender el teléfono que estás utilizando." });
  const owns = db.prepare("SELECT 1 FROM player_phone_owned_models WHERE character_id = ? AND model_id = ?")
    .get(characterId, modelId);
  if (!owns) return reply.code(403).send({ error: "No tienes ese modelo en tu colección." });
  const listingId = randomUUID();
  try {
    db.prepare(`INSERT INTO player_phone_used_listings
      (id, seller_character_id, model_id, price_cents, status, created_at)
      VALUES (?, ?, ?, ?, 'active', ?)`)
      .run(listingId, characterId, modelId, Number(priceCents), now());
  } catch (error) {
    return reply.code(409).send({ error: "Ya tienes una publicación activa de ese modelo." });
  }
  audit(session.account.id, "phone.used_listing_created", { listingId, modelId, priceCents });
  return reply.code(201).send({ ok: true, listingId });
});

app.post<{ Params: { listingId: string } }>("/api/phone/used-market/:listingId/cancel", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para retirar la publicación." });
  const result = db.prepare(`UPDATE player_phone_used_listings SET status = 'cancelled'
    WHERE id = ? AND seller_character_id = ? AND status = 'active'`)
    .run(request.params.listingId, session.character.id);
  if (!result.changes) return reply.code(404).send({ error: "No tienes una publicación activa con ese identificador." });
  audit(session.account.id, "phone.used_listing_cancelled", { listingId: request.params.listingId });
  return { ok: true, status: "cancelled" };
});

app.post<{ Params: { listingId: string }; Body: { paymentMethod?: string; idempotencyKey?: string } }>(
  "/api/phone/used-market/:listingId/buy", async (request, reply) => {
    const session = getSession(request.cookies[COOKIE_NAME]);
    if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para comprar." });
    const buyerId = session.character.id;
    const paymentMethod = String(request.body?.paymentMethod ?? "bank");
    const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
    if (paymentMethod !== "bank" && paymentMethod !== "cash")
      return reply.code(400).send({ error: "Selecciona un método de pago válido." });
    if (suppliedKey.length < 8 || suppliedKey.length > 100)
      return reply.code(400).send({ error: "No se pudo validar la clave de compra." });
    const connection = getPhoneConnectivity(buyerId);
    if (!connection || connection.travel.status === "in_transit")
      return reply.code(409).send({ error: "No puedes comprar durante un viaje." });
    if (!connection.phone.is_powered_on || connection.phone.battery_percent <= 0
        || !isPhoneNetworkAvailable(connection))
      return reply.code(503).send({ error: "Necesitas el teléfono encendido y cobertura móvil." });
    if (!hasInstalledPhoneApplication(buyerId, "store"))
      return reply.code(403).send({ error: "Drak Apps no está instalado." });

    const idempotencyKey = "phone-used:" + buyerId + ":" + suppliedKey;
    try {
      const purchase = db.transaction(() => {
        const previous = db.prepare(`SELECT id, listing_id, model_id, payment_method, amount_cents
          FROM player_phone_used_transactions WHERE idempotency_key = ?`)
          .get(idempotencyKey) as {
            id: string; listing_id: string; model_id: string; payment_method: "bank" | "cash"; amount_cents: number
          } | undefined;
        if (previous) {
          if (previous.listing_id !== request.params.listingId || previous.payment_method !== paymentMethod)
            throw new Error("IDEMPOTENCY_CONFLICT");
          return { replayed: true, transactionId: previous.id, modelId: previous.model_id, amountCents: previous.amount_cents };
        }

        const listing = db.prepare(`SELECT seller_character_id, model_id, price_cents
          FROM player_phone_used_listings WHERE id = ? AND status = 'active'`)
          .get(request.params.listingId) as { seller_character_id: string; model_id: string; price_cents: number } | undefined;
        if (!listing) throw new Error("LISTING_UNAVAILABLE");
        if (listing.seller_character_id === buyerId) throw new Error("OWN_LISTING");
        if (db.prepare("SELECT 1 FROM player_phone_owned_models WHERE character_id = ? AND model_id = ?")
          .get(buyerId, listing.model_id)) throw new Error("ALREADY_OWNED");
        const sellerOwns = db.prepare("SELECT 1 FROM player_phone_owned_models WHERE character_id = ? AND model_id = ?")
          .get(listing.seller_character_id, listing.model_id);
        if (!sellerOwns) throw new Error("SELLER_NO_LONGER_OWNS");
        const sellerPhone = db.prepare("SELECT model_id FROM player_phones WHERE character_id = ?")
          .get(listing.seller_character_id) as { model_id: string } | undefined;
        if (sellerPhone?.model_id === listing.model_id) throw new Error("SELLER_PHONE_IN_USE");

        const buyerWallet = ensureWallet(buyerId);
        const sellerWallet = ensureWallet(listing.seller_character_id);
        const timestamp = now();
        const column = paymentMethod === "bank" ? "bank_cents" : "cash_cents";
        const debit = db.prepare(`UPDATE player_wallets SET ${column} = ${column} - ?, updated_at = ?
          WHERE character_id = ? AND ${column} >= ?`)
          .run(listing.price_cents, timestamp, buyerId, listing.price_cents);
        if (!debit.changes) throw new Error(paymentMethod === "bank" ? "INSUFFICIENT_BANK" : "INSUFFICIENT_CASH");
        db.prepare(`UPDATE player_wallets SET ${column} = ${column} + ?, updated_at = ?
          WHERE character_id = ?`).run(listing.price_cents, timestamp, listing.seller_character_id);

        const removed = db.prepare("DELETE FROM player_phone_owned_models WHERE character_id = ? AND model_id = ?")
          .run(listing.seller_character_id, listing.model_id);
        if (!removed.changes) throw new Error("SELLER_NO_LONGER_OWNS");
        db.prepare(`INSERT INTO player_phone_owned_models
          (character_id, model_id, acquired_at, purchase_price_cents) VALUES (?, ?, ?, ?)`)
          .run(buyerId, listing.model_id, timestamp, listing.price_cents);
        const sold = db.prepare(`UPDATE player_phone_used_listings
          SET status = 'sold', sold_at = ?, buyer_character_id = ?
          WHERE id = ? AND status = 'active'`).run(timestamp, buyerId, request.params.listingId);
        if (!sold.changes) throw new Error("LISTING_UNAVAILABLE");

        const transactionId = randomUUID();
        db.prepare(`INSERT INTO player_phone_used_transactions
          (id, listing_id, idempotency_key, buyer_character_id, seller_character_id, model_id, payment_method, amount_cents, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(transactionId, request.params.listingId, idempotencyKey, buyerId,
            listing.seller_character_id, listing.model_id, paymentMethod, listing.price_cents, timestamp);
        const updatedBuyer = ensureWallet(buyerId);
        const updatedSeller = ensureWallet(listing.seller_character_id);
        return {
          replayed: false, transactionId, modelId: listing.model_id, amountCents: listing.price_cents,
          buyerCashCents: updatedBuyer.cash_cents, buyerBankCents: updatedBuyer.bank_cents,
          sellerCashCents: updatedSeller.cash_cents, sellerBankCents: updatedSeller.bank_cents
        };
      });
      const result = purchase();
      if (!result.replayed) audit(session.account.id, "phone.used_market_purchased", {
        listingId: request.params.listingId, modelId: result.modelId, amountCents: result.amountCents
      });
      return reply.code(result.replayed ? 200 : 201).send({ ok: true, ...result, paymentMethod });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "INSUFFICIENT_BANK") return reply.code(409).send({ error: "No tienes saldo bancario suficiente." });
      if (message === "INSUFFICIENT_CASH") return reply.code(409).send({ error: "No tienes efectivo suficiente." });
      if (message === "ALREADY_OWNED") return reply.code(409).send({ error: "Ya tienes este modelo en tu colección." });
      if (message === "OWN_LISTING") return reply.code(403).send({ error: "No puedes comprar tu propia publicación." });
      if (message === "SELLER_NO_LONGER_OWNS") return reply.code(409).send({ error: "El vendedor ya no posee ese teléfono." });
      if (message === "SELLER_PHONE_IN_USE") return reply.code(409).send({ error: "El vendedor activó ese teléfono y ya no puede transferirse." });
      if (message === "LISTING_UNAVAILABLE") return reply.code(409).send({ error: "La publicación ya no está disponible." });
      if (message === "IDEMPOTENCY_CONFLICT") return reply.code(409).send({ error: "La clave de compra ya se usó con otros datos." });
      request.log.error(error);
      return reply.code(409).send({ error: "No se pudo completar la compra del teléfono usado." });
    }
  }
);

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

  syncLocalityPowerState(character.province_id, character.locality_id);

  db.prepare(`INSERT INTO player_presence (character_id, province_id, locality_id, last_seen)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(character_id) DO UPDATE SET
      province_id = excluded.province_id,
      locality_id = excluded.locality_id,
      last_seen = excluded.last_seen`)
    .run(character.id, character.province_id, character.locality_id, timestamp);

  processMessageOutbox(character.id);
  deliverIncomingMessages(character.id);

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


const MARKET_WAREHOUSE_COMPANY_ID = "comercio-abastecimiento";
const MARKET_SHOP_REORDER_RATIO = 0.25;
const MARKET_SHOP_TARGET_RATIO = 1;
const MARKET_SHOP_CAPACITY_RATIO = 2;
const MARKET_WAREHOUSE_CAPACITY_RATIO = 10;
const MARKET_WAREHOUSE_OPENING_RATIO = 5;
const MARKET_WAREHOUSE_RESERVE_RATIO = 0.3;

type MarketWarehouseStockRow = {
  company_id: string; province_id: string; locality_id: string; item_id: string;
  quantity_units: number; capacity_units: number; updated_at: string;
};

type MarketSupplyDeliveryRow = {
  id: string; item_id: string; shop_id: string; quantity_units: number;
  origin_province_id: string; origin_locality_id: string;
  destination_province_id: string; destination_locality_id: string;
  status: string; arrival_at: string;
};

function ensureMarketWarehouseStockRow(
  provinceId: string, localityId: string, productId: string
): MarketWarehouseStockRow {
  const product = findMarketProduct(productId);
  if (!product) throw new Error("MARKET_PRODUCT_NOT_FOUND");
  const capacity = Math.max(product.startingStock, Math.floor(product.startingStock * MARKET_WAREHOUSE_CAPACITY_RATIO));
  const openingQuantity = Math.min(capacity,
    Math.max(1, Math.floor(product.startingStock * MARKET_WAREHOUSE_OPENING_RATIO)));
  const timestamp = now();
  const inserted = db.prepare("INSERT OR IGNORE INTO public_enterprise_goods_stock (company_id, province_id, locality_id, item_id, quantity_units, capacity_units, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(MARKET_WAREHOUSE_COMPANY_ID, provinceId, localityId, productId,
      openingQuantity, capacity, timestamp);
  if (inserted.changes === 1) {
    db.prepare("INSERT OR IGNORE INTO public_enterprise_goods_movements (id, idempotency_key, company_id, province_id, locality_id, item_id, movement_type, quantity_delta, quantity_after, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, 'opening_balance', ?, ?, ?, ?)")
      .run(randomUUID(), "market-warehouse-opening:" + provinceId + ":" + localityId + ":" + productId,
        MARKET_WAREHOUSE_COMPANY_ID, provinceId, localityId, productId, openingQuantity,
        openingQuantity, "Saldo inicial simulado del almacén estatal de comercio.", timestamp);
  }
  const row = db.prepare("SELECT company_id, province_id, locality_id, item_id, quantity_units, capacity_units, updated_at FROM public_enterprise_goods_stock WHERE company_id = ? AND province_id = ? AND locality_id = ? AND item_id = ?")
    .get(MARKET_WAREHOUSE_COMPANY_ID, provinceId, localityId, productId) as MarketWarehouseStockRow | undefined;
  if (!row) throw new Error("No se pudo consultar el almacén estatal de mercancías.");
  return row;
}

function changeMarketWarehouseStock(
  provinceId: string, localityId: string, productId: string, quantityDelta: number,
  movementType: "admin_restock" | "delivery_out", reason: string, idempotencyKey: string,
  referenceId: string | null = null
) {
  const previous = db.prepare("SELECT company_id, province_id, locality_id, item_id, movement_type, quantity_delta, quantity_after FROM public_enterprise_goods_movements WHERE idempotency_key = ?")
    .get(idempotencyKey) as {
      company_id: string; province_id: string; locality_id: string; item_id: string;
      movement_type: string; quantity_delta: number; quantity_after: number;
    } | undefined;
  if (previous) {
    if (previous.company_id !== MARKET_WAREHOUSE_COMPANY_ID
      || previous.province_id !== provinceId || previous.locality_id !== localityId
      || previous.item_id !== productId || previous.movement_type !== movementType
      || previous.quantity_delta !== Math.trunc(quantityDelta)) {
      throw new Error("MARKET_WAREHOUSE_IDEMPOTENCY_CONFLICT");
    }
    return { replayed: true, quantityUnits: previous.quantity_after };
  }
  const stock = ensureMarketWarehouseStockRow(provinceId, localityId, productId);
  const delta = Math.trunc(quantityDelta);
  const next = stock.quantity_units + delta;
  if (!Number.isSafeInteger(delta) || delta === 0) throw new Error("INVALID_MARKET_WAREHOUSE_DELTA");
  if (next < 0) throw new Error("MARKET_WAREHOUSE_INSUFFICIENT");
  if (next > stock.capacity_units) throw new Error("MARKET_WAREHOUSE_CAPACITY");
  const timestamp = now();
  const updated = db.prepare("UPDATE public_enterprise_goods_stock SET quantity_units = ?, updated_at = ? WHERE company_id = ? AND province_id = ? AND locality_id = ? AND item_id = ? AND quantity_units = ?")
    .run(next, timestamp, MARKET_WAREHOUSE_COMPANY_ID, provinceId, localityId, productId, stock.quantity_units);
  if (updated.changes !== 1) throw new Error("MARKET_WAREHOUSE_CONFLICT");
  db.prepare("INSERT INTO public_enterprise_goods_movements (id, idempotency_key, company_id, province_id, locality_id, item_id, movement_type, quantity_delta, quantity_after, reason, reference_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(randomUUID(), idempotencyKey, MARKET_WAREHOUSE_COMPANY_ID,
      provinceId, localityId, productId, movementType, delta, next,
      reason.slice(0, 240), referenceId, timestamp);
  return { replayed: false, quantityUnits: next };
}

function recordMarketShelfMovement(
  provinceId: string, localityId: string, shopId: string, productId: string,
  movementType: "opening_balance" | "sale" | "delivery_in" | "admin_adjustment",
  quantityDelta: number, quantityAfter: number, idempotencyKey: string,
  referenceId: string | null, reason: string, timestamp: string
) {
  db.prepare("INSERT OR IGNORE INTO locality_market_stock_movements (id, idempotency_key, province_id, locality_id, shop_id, item_id, movement_type, quantity_delta, quantity_after, reference_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(randomUUID(), idempotencyKey, provinceId, localityId, shopId, productId,
      movementType, quantityDelta, quantityAfter, referenceId, reason.slice(0, 240), timestamp);
}

function dispatchMarketSupplyForStock(stock: MarketStockRow) {
  const product = findMarketProduct(stock.item_id);
  if (!product) return null;
  // Older local databases may have shelf stock rows from before wholesale
  // warehouses existed. Initialize their simulated opening warehouse balance.
  ensureMarketWarehouseStockRow(stock.province_id, stock.locality_id, stock.item_id);
  const shopPlan = calculateMarketWarehouseDispatch({
    shelfStock: stock.stock, productStartingStock: product.startingStock,
    shelfCapacityRatio: MARKET_SHOP_CAPACITY_RATIO, targetStockRatio: MARKET_SHOP_TARGET_RATIO,
    reorderRatio: MARKET_SHOP_REORDER_RATIO, warehouseStock: 0, warehouseCapacity: 1,
    reserveRatio: MARKET_WAREHOUSE_RESERVE_RATIO
  });
  if (!shopPlan || stock.stock > shopPlan.reorderAt) return null;
  const active = db.prepare("SELECT 1 FROM locality_market_supply_deliveries WHERE destination_province_id = ? AND destination_locality_id = ? AND shop_id = ? AND item_id = ? AND status IN ('in_transit','arrived')")
    .get(stock.province_id, stock.locality_id, stock.shop_id, stock.item_id);
  if (active) return null;

  const warehouseRows = db.prepare("SELECT company_id, province_id, locality_id, item_id, quantity_units, capacity_units, updated_at FROM public_enterprise_goods_stock WHERE company_id = ? AND item_id = ? ORDER BY CASE WHEN province_id = ? AND locality_id = ? THEN 0 WHEN province_id = ? THEN 1 ELSE 2 END, quantity_units DESC")
    .all(MARKET_WAREHOUSE_COMPANY_ID, stock.item_id,
      stock.province_id, stock.locality_id, stock.province_id) as MarketWarehouseStockRow[];
  for (const warehouse of warehouseRows) {
    const plan = calculateMarketWarehouseDispatch({
      shelfStock: stock.stock, productStartingStock: product.startingStock,
      shelfCapacityRatio: MARKET_SHOP_CAPACITY_RATIO, targetStockRatio: MARKET_SHOP_TARGET_RATIO,
      reorderRatio: MARKET_SHOP_REORDER_RATIO, warehouseStock: warehouse.quantity_units,
      warehouseCapacity: warehouse.capacity_units, reserveRatio: MARKET_WAREHOUSE_RESERVE_RATIO
    });
    if (!plan?.shouldDispatch) continue;

    const warehouseStaffing = getPublicEnterpriseStaffingState(
      MARKET_WAREHOUSE_COMPANY_ID, warehouse.province_id, warehouse.locality_id
    );
    const warehouseStaff = warehouseStaffing.npcRoster.find((npc) =>
      /almacen|inventario|mercanc[ií]a|despach/i.test(npc.jobTitle)
    ) ?? warehouseStaffing.npcRoster[0];
    if (!warehouseStaff) continue;
    const warehouseOperation = getPublicEnterpriseOperation(
      MARKET_WAREHOUSE_COMPANY_ID, warehouse.province_id, warehouse.locality_id
    );
    if (warehouseOperation && warehouseOperation.operatingPercent < 25) continue;

    const receivingStaffing = getPublicEnterpriseStaffingState(
      MARKET_WAREHOUSE_COMPANY_ID, stock.province_id, stock.locality_id
    );
    const receivingStaff = receivingStaffing.npcRoster.find((npc) =>
      /almacen|inventario|dependiente|mercanc[ií]a|despach/i.test(npc.jobTitle)
    ) ?? receivingStaffing.npcRoster[0];
    if (!receivingStaff) continue;
    const receivingOperation = getPublicEnterpriseOperation(
      MARKET_WAREHOUSE_COMPANY_ID, stock.province_id, stock.locality_id
    );
    if (receivingOperation && receivingOperation.operatingPercent < 25) continue;

    const transportStaffing = getPublicEnterpriseStaffingState(
      "transporte-provincial", warehouse.province_id, warehouse.locality_id
    );
    const driver = transportStaffing.npcRoster.find((npc) =>
      /conductor|chofer|camion/i.test(npc.jobTitle)
      && !db.prepare("SELECT 1 FROM locality_market_supply_deliveries WHERE transport_staff_id = ? AND status IN ('in_transit','arrived')").get(npc.id)
      && !db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE transport_staff_id = ? AND status IN ('in_transit','arrived')").get(npc.id)
    ) ?? transportStaffing.npcRoster.find((npc) =>
      !db.prepare("SELECT 1 FROM locality_market_supply_deliveries WHERE transport_staff_id = ? AND status IN ('in_transit','arrived')").get(npc.id)
      && !db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE transport_staff_id = ? AND status IN ('in_transit','arrived')").get(npc.id)
    );
    if (!driver) continue;
    const transportOperation = getPublicEnterpriseOperation(
      "transporte-provincial", warehouse.province_id, warehouse.locality_id
    );
    if (transportOperation && transportOperation.operatingPercent < 25) continue;
    const transportVehicle = db.prepare(`SELECT v.id, v.code, v.capacity, v.fuel_percent,
        v.condition_percent, sv.capacity_units
      FROM fleet_vehicles v
      JOIN public_enterprise_supply_vehicles sv ON sv.vehicle_id = v.id
      WHERE v.company_id IN ('empresa-transporte','transporte-provincial')
        AND v.vehicle_type IN ('truck','van')
        AND v.status = 'active' AND v.assigned_route_id IS NULL
        AND v.fuel_percent > 0 AND v.condition_percent > 0
        AND sv.status = 'available'
        AND NOT EXISTS (SELECT 1 FROM power_fuel_tankers pt
          WHERE pt.vehicle_id = v.id AND pt.status IN ('in_transit','arrived'))
        AND sv.current_province_id = ? AND sv.current_locality_id = ?
        AND MIN(v.capacity, sv.capacity_units) >= ?
      ORDER BY v.condition_percent DESC, v.fuel_percent DESC, v.created_at ASC LIMIT 1`)
      .get(warehouse.province_id, warehouse.locality_id, plan.deliveryUnits) as {
        id: string; code: string; capacity: number; fuel_percent: number;
        condition_percent: number; capacity_units: number;
      } | undefined;
    if (!transportVehicle) continue;
    const transportFuelCost = warehouse.province_id === stock.province_id ? 3 : 8;
    const transportFuel = getPublicEnterpriseStockState(
      "transporte-provincial", warehouse.province_id, warehouse.locality_id
    ).fuel.quantityUnits;
    if (transportFuel < transportFuelCost) continue;

    const deliveryQuantity = plan.deliveryUnits;
    if (deliveryQuantity < 1) continue;
    const deliveryId = randomUUID();
    const idempotencyKey = "market-supply:" + deliveryId;
    const departureAt = now();
    const originOperationPercent = transportOperation?.operatingPercent ?? 100;
    const destinationTransportOperation = getPublicEnterpriseOperation(
      "transporte-provincial", stock.province_id, stock.locality_id
    );
    const travelProfile = calculatePublicSupplyTravelProfile({
      baseTravelSeconds: getTravelDurationSeconds(warehouse.province_id, stock.province_id),
      originOperatingPercent: originOperationPercent,
      destinationOperatingPercent: destinationTransportOperation?.operatingPercent ?? 100,
      vehicleConditionPercent: transportVehicle.condition_percent
    });
    const arrivalAt = new Date(Date.now() + travelProfile.durationSeconds * 1000).toISOString();
    try {
      const result = db.transaction(() => {
        const alreadyActive = db.prepare("SELECT 1 FROM locality_market_supply_deliveries WHERE destination_province_id = ? AND destination_locality_id = ? AND shop_id = ? AND item_id = ? AND status IN ('in_transit','arrived')")
          .get(stock.province_id, stock.locality_id, stock.shop_id, stock.item_id);
        if (alreadyActive) return null;

        const liveShelf = ensureMarketStockRow(stock.province_id, stock.locality_id, stock.item_id);
        const liveWarehouse = ensureMarketWarehouseStockRow(
          warehouse.province_id, warehouse.locality_id, stock.item_id
        );
        const livePlan = calculateMarketWarehouseDispatch({
          shelfStock: liveShelf.stock, productStartingStock: product.startingStock,
          shelfCapacityRatio: MARKET_SHOP_CAPACITY_RATIO, targetStockRatio: MARKET_SHOP_TARGET_RATIO,
          reorderRatio: MARKET_SHOP_REORDER_RATIO, warehouseStock: liveWarehouse.quantity_units,
          warehouseCapacity: liveWarehouse.capacity_units, reserveRatio: MARKET_WAREHOUSE_RESERVE_RATIO
        });
        const quantity = livePlan?.deliveryUnits ?? 0;
        if (quantity < 1) return null;

        db.prepare("INSERT INTO locality_market_supply_deliveries (id, idempotency_key, company_id, item_id, shop_id, origin_province_id, origin_locality_id, destination_province_id, destination_locality_id, quantity_units, warehouse_staff_id, receiving_staff_id, transport_staff_id, transport_vehicle_id, transport_fuel_units, status, departure_at, arrival_at, created_at, updated_at, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_transit', ?, ?, ?, ?, ?)")
          .run(deliveryId, idempotencyKey, MARKET_WAREHOUSE_COMPANY_ID, stock.item_id,
            stock.shop_id, warehouse.province_id, warehouse.locality_id,
            stock.province_id, stock.locality_id, quantity,
            warehouseStaff.id, receivingStaff.id, driver.id, transportVehicle.id, transportFuelCost,
            departureAt, arrivalAt, departureAt, departureAt,
            "Reposición mayorista en camión " + transportVehicle.code + "; mercancía descontada al despacho.");
        changeMarketWarehouseStock(
          warehouse.province_id, warehouse.locality_id, stock.item_id, -quantity,
          "delivery_out", "Salida de mercancía hacia " + stock.shop_id + ".",
          "market-warehouse-out:" + deliveryId, deliveryId
        );
        consumePublicEnterpriseStock(
          "transporte-provincial", warehouse.province_id, warehouse.locality_id,
          "fuel", transportFuelCost, "Combustible para reparto de mercancías estatales.",
          "market-delivery-transport:" + deliveryId, null, deliveryId
        );
        const vehicleWearPercent = Math.max(0.01, Math.ceil(travelProfile.durationSeconds / 60) * 0.005);
        const vehicleChanged = db.prepare(`UPDATE fleet_vehicles
          SET fuel_percent = fuel_percent - ?, condition_percent = MAX(0, condition_percent - ?),
              mileage = mileage + ?
          WHERE id = ? AND status = 'active' AND fuel_percent >= ? AND condition_percent > 0`)
          .run(travelProfile.vehicleFuelCostPercent, vehicleWearPercent,
            Math.max(1, Math.ceil(travelProfile.durationSeconds / 60)),
            transportVehicle.id, travelProfile.vehicleFuelCostPercent);
        if (vehicleChanged.changes !== 1) throw new Error("MARKET_TRUCK_UNAVAILABLE");
        const vehicleReservation = db.prepare("UPDATE public_enterprise_supply_vehicles SET status = 'in_transit', updated_at = ? WHERE vehicle_id = ? AND status = 'available'")
          .run(departureAt, transportVehicle.id);
        if (vehicleReservation.changes !== 1) throw new Error("MARKET_TRUCK_UNAVAILABLE");
        return { id: deliveryId, quantityUnits: quantity, arrivalAt };
      }).immediate();
      if (result) return result;
    } catch (error) {
      if (error instanceof Error
        && (error.message === "PUBLIC_STOCK_INSUFFICIENT"
          || error.message === "MARKET_WAREHOUSE_INSUFFICIENT")) continue;
      app.log.error({ error, itemId: stock.item_id, provinceId: stock.province_id,
        localityId: stock.locality_id }, "No se pudo despachar mercancía al comercio");
    }
  }
  return null;
}

function processMarketSupplyArrivals() {
  const timestamp = now();
  const ready = db.prepare("SELECT * FROM locality_market_supply_deliveries WHERE status IN ('in_transit','arrived') AND arrival_at <= ? ORDER BY arrival_at, id LIMIT 300")
    .all(timestamp) as MarketSupplyDeliveryRow[];
  let delivered = 0;
  let waitingForReception = 0;
  for (const delivery of ready) {
    const product = findMarketProduct(delivery.item_id);
    if (!product) continue;
    try {
      const result = db.transaction(() => {
        const current = db.prepare("SELECT status, quantity_units, receiving_staff_id, transport_vehicle_id FROM locality_market_supply_deliveries WHERE id = ?")
          .get(delivery.id) as {
            status: string; quantity_units: number; receiving_staff_id: string | null;
            transport_vehicle_id: string | null;
          } | undefined;
        if (!current || !["in_transit", "arrived"].includes(current.status)) return "skipped";
        if (current.status === "in_transit") {
          db.prepare("UPDATE locality_market_supply_deliveries SET status = 'arrived', updated_at = ? WHERE id = ? AND status = 'in_transit'")
            .run(timestamp, delivery.id);
          if (current.transport_vehicle_id) {
            db.prepare("UPDATE public_enterprise_supply_vehicles SET status = 'arrived', current_province_id = ?, current_locality_id = ?, updated_at = ? WHERE vehicle_id = ? AND status = 'in_transit'")
              .run(delivery.destination_province_id, delivery.destination_locality_id, timestamp, current.transport_vehicle_id);
          }
        }
        const receivingStaffing = getPublicEnterpriseStaffingState(
          MARKET_WAREHOUSE_COMPANY_ID,
          delivery.destination_province_id,
          delivery.destination_locality_id
        );
        if (!receivingStaffing.npcRoster.length) return "waiting";
        const receivingOperation = getPublicEnterpriseOperation(
          MARKET_WAREHOUSE_COMPANY_ID,
          delivery.destination_province_id,
          delivery.destination_locality_id
        );
        if (receivingOperation && receivingOperation.operatingPercent < 25) return "waiting";
        const receivingStaff = receivingStaffing.npcRoster.find((npc) =>
          npc.id === current.receiving_staff_id
        ) ?? receivingStaffing.npcRoster[0];
        if (!receivingStaff) return "waiting";
        if (receivingStaff.id !== current.receiving_staff_id) {
          db.prepare("UPDATE locality_market_supply_deliveries SET receiving_staff_id = ?, updated_at = ? WHERE id = ? AND status = 'arrived'")
            .run(receivingStaff.id, timestamp, delivery.id);
        }

        const shelf = ensureMarketStockRow(
          delivery.destination_province_id, delivery.destination_locality_id, delivery.item_id
        );
        const capacity = Math.max(product.startingStock,
          Math.floor(product.startingStock * MARKET_SHOP_CAPACITY_RATIO));
        if (capacity - shelf.stock < current.quantity_units) return "waiting";

        const updated = db.prepare("UPDATE locality_market_stock SET stock = stock + ?, updated_at = ? WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ? AND stock + ? <= ?")
          .run(current.quantity_units, timestamp, delivery.destination_province_id,
            delivery.destination_locality_id, delivery.shop_id, delivery.item_id,
            current.quantity_units, capacity);
        if (updated.changes !== 1) return "waiting";
        const nextStock = shelf.stock + current.quantity_units;
        recordMarketShelfMovement(delivery.destination_province_id,
          delivery.destination_locality_id, delivery.shop_id, delivery.item_id,
          "delivery_in", current.quantity_units, nextStock,
          "market-supply-in:" + delivery.id, delivery.id,
          "Entrada de mercancía recibida desde almacén estatal.", timestamp);
        db.prepare("UPDATE locality_market_supply_deliveries SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ? AND status = 'arrived'")
          .run(timestamp, timestamp, delivery.id);
        if (current.transport_vehicle_id) {
          db.prepare(`UPDATE public_enterprise_supply_vehicles
            SET status = CASE WHEN EXISTS (
                  SELECT 1 FROM fleet_vehicles v
                  WHERE v.id = ? AND v.status = 'active'
                    AND v.condition_percent > 0 AND v.assigned_route_id IS NULL
                ) THEN 'available' ELSE 'maintenance' END,
                updated_at = ?
            WHERE vehicle_id = ? AND status = 'arrived'`)
            .run(current.transport_vehicle_id, timestamp, current.transport_vehicle_id);
        }
        return "delivered";
      }).immediate();
      if (result === "delivered") delivered += 1;
      else if (result === "waiting") waitingForReception += 1;
    } catch (error) {
      app.log.error({ error, deliveryId: delivery.id }, "No se pudo recibir una entrega de mercancías");
    }
  }
  return { delivered, waitingForReception };
}

function runMarketSupplyCycle() {
  const arrivals = processMarketSupplyArrivals();
  const lowStockRows = db.prepare("SELECT province_id, locality_id, shop_id, item_id, stock, unit_price_cents, updated_at FROM locality_market_stock ORDER BY stock ASC LIMIT 500")
    .all() as MarketStockRow[];
  let dispatched = 0;
  for (const stock of lowStockRows) {
    if (dispatchMarketSupplyForStock(stock)) dispatched += 1;
  }
  return { ...arrivals, dispatched };
}

function ensureMarketStockRow(provinceId: string, localityId: string, productId: string): MarketStockRow {
  const product = findMarketProduct(productId);
  if (!product) throw new Error("MARKET_PRODUCT_NOT_FOUND");

  const timestamp = now();
  const inserted = db.prepare(`INSERT OR IGNORE INTO locality_market_stock
    (province_id, locality_id, shop_id, item_id, stock, unit_price_cents, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(provinceId, localityId, product.shopId, product.id,
      product.startingStock, product.unitPriceCents, timestamp);
  if (inserted.changes === 1) {
    recordMarketShelfMovement(provinceId, localityId, product.shopId, product.id,
      "opening_balance", product.startingStock, product.startingStock,
      "market-opening:" + provinceId + ":" + localityId + ":" + product.id,
      null, "Saldo inicial simulado de la tienda.", timestamp);
  }

  const row = db.prepare(`SELECT province_id, locality_id, shop_id, item_id, stock, unit_price_cents, updated_at
    FROM locality_market_stock
    WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
    .get(provinceId, localityId, product.shopId, product.id) as MarketStockRow | undefined;
  if (!row) throw new Error("No se pudo consultar el inventario de la tienda.");
  ensureMarketWarehouseStockRow(provinceId, localityId, product.id);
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
  const travelStatus = refreshTravel(session.character.id);
  const position = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (position) syncLocalityPowerState(position.province_id, position.locality_id);
  const activeShift = db.prepare("SELECT id, started_at, job_id FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; started_at: string; job_id: string } | undefined;
  const enterpriseOperations = position
    ? syncPublicEnterpriseOperations(position.province_id, position.locality_id)
    : [];
  const atWorkplace = position?.province_id === "la-habana" && position.locality_id === "centro-habana";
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
          ? "Debes acudir al centro de trabajo en Centro Habana."
          : "Puedes comenzar tu turno.";

  return {
    companies: PUBLIC_COMPANIES.map((company) => ({
      ...company,
      operation: enterpriseOperations.find((item) => item.id === company.id)?.operation ?? null,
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

app.get("/api/jobs/tasks", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const travel = refreshTravel(session.character.id);
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });

  syncPublicEnterpriseOperations(character.province_id, character.locality_id);
  const employment = db.prepare("SELECT company_id, job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { company_id: string; job_id: string } | undefined;
  const shift = db.prepare("SELECT id, company_id, job_id, started_at FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(session.character.id) as { id: string; company_id: string; job_id: string; started_at: string } | undefined;
  const shiftElapsedSeconds = shift
    ? Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000))
    : 0;

  const incomingSupplyRows = db.prepare(`SELECT company_id, resource_type,
      SUM(quantity_units) AS incoming_units, MIN(arrival_at) AS next_arrival_at,
      COUNT(*) AS delivery_count,
      SUM(CASE WHEN status = 'arrived' THEN 1 ELSE 0 END) AS arrived_count
    FROM public_enterprise_supply_deliveries
    WHERE destination_province_id = ? AND destination_locality_id = ?
      AND status IN ('in_transit','arrived')
    GROUP BY company_id, resource_type`)
    .all(character.province_id, character.locality_id) as {
      company_id: string; resource_type: PublicEnterpriseStockType;
      incoming_units: number; next_arrival_at: string; delivery_count: number; arrived_count: number;
    }[];
  const incomingSupplyByCompany = new Map<string, {
    fuelUnits: number; sparePartsUnits: number; nextArrivalAt: string | null;
    deliveryCount: number; arrivedCount: number;
  }>();
  for (const row of incomingSupplyRows) {
    const state = incomingSupplyByCompany.get(row.company_id)
      ?? { fuelUnits: 0, sparePartsUnits: 0, nextArrivalAt: null, deliveryCount: 0, arrivedCount: 0 };
    if (row.resource_type === "fuel") state.fuelUnits = row.incoming_units;
    else state.sparePartsUnits = row.incoming_units;
    if (!state.nextArrivalAt || row.next_arrival_at < state.nextArrivalAt)
      state.nextArrivalAt = row.next_arrival_at;
    state.deliveryCount += row.delivery_count;
    state.arrivedCount += row.arrived_count;
    incomingSupplyByCompany.set(row.company_id, state);
  }
  const getIncomingSupply = (companyId: string | null) => companyId
    ? incomingSupplyByCompany.get(companyId) ?? {
        fuelUnits: 0, sparePartsUnits: 0, nextArrivalAt: null, deliveryCount: 0, arrivedCount: 0
      }
    : { fuelUnits: 0, sparePartsUnits: 0, nextArrivalAt: null, deliveryCount: 0, arrivedCount: 0 };

  const rows = db.prepare(`SELECT i.id, i.province_id, i.locality_id, i.service_type, i.title, i.description,
      i.required_work, i.completed_work, i.status, i.created_at,
      o.id AS maintenance_order_id, o.company_id AS maintenance_company_id,
      o.fuel_units_per_work, o.spare_parts_units_per_work, o.last_npc_work_at,
      (SELECT COUNT(*) FROM public_enterprise_npc_maintenance_contributions nc WHERE nc.order_id = o.id) AS npc_work_count,
      (SELECT ns.display_name FROM public_enterprise_npc_maintenance_contributions nc
        JOIN public_enterprise_npc_staff ns ON ns.id = nc.npc_staff_id
        WHERE nc.order_id = o.id ORDER BY nc.created_at DESC LIMIT 1) AS npc_worker_name
    FROM locality_service_incidents i
    LEFT JOIN public_enterprise_maintenance_orders o ON o.source_incident_id = i.id
    WHERE i.province_id = ? AND i.locality_id = ? AND i.status = 'open'
    ORDER BY i.created_at ASC`)
    .all(character.province_id, character.locality_id) as {
      id: string; province_id: string; locality_id: string; service_type: string;
      title: string; description: string; required_work: number; completed_work: number;
      status: string; created_at: string; maintenance_order_id: string | null;
      maintenance_company_id: string | null; fuel_units_per_work: number | null;
      spare_parts_units_per_work: number | null; last_npc_work_at: string | null;
      npc_work_count: number; npc_worker_name: string | null;
    }[];

  const maintenanceRows = db.prepare(`SELECT id, company_id, job_id, title, description, priority,
      required_work, completed_work, fuel_units_per_work, spare_parts_units_per_work, created_at,
      generator_unit_id, power_generation_incident_id, water_incident_id, mobile_network_site_incident_id,
      last_npc_work_at,
      (SELECT COUNT(*) FROM public_enterprise_npc_maintenance_contributions nc WHERE nc.order_id = o.id) AS npc_work_count,
      (SELECT ns.display_name FROM public_enterprise_npc_maintenance_contributions nc
        JOIN public_enterprise_npc_staff ns ON ns.id = nc.npc_staff_id
        WHERE nc.order_id = o.id ORDER BY nc.created_at DESC LIMIT 1) AS npc_worker_name,
      (SELECT a.status FROM public_enterprise_npc_maintenance_assignments a
        WHERE a.order_id = o.id AND a.status IN ('en_route','on_site') LIMIT 1) AS npc_dispatch_status,
      (SELECT a.arrival_at FROM public_enterprise_npc_maintenance_assignments a
        WHERE a.order_id = o.id AND a.status IN ('en_route','on_site') LIMIT 1) AS npc_arrival_at,
      (SELECT ns.display_name FROM public_enterprise_npc_maintenance_assignments a
        JOIN public_enterprise_npc_staff ns ON ns.id = a.npc_staff_id
        WHERE a.order_id = o.id AND a.status IN ('en_route','on_site')
        ORDER BY a.assigned_at DESC LIMIT 1) AS npc_assigned_worker_name
    FROM public_enterprise_maintenance_orders o
    WHERE province_id = ? AND locality_id = ? AND source_incident_id IS NULL
      AND status IN ('open','in_progress')
    ORDER BY CASE priority WHEN 'emergency' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
      created_at ASC LIMIT 30`)
    .all(character.province_id, character.locality_id) as {
      id: string; company_id: string; job_id: string; title: string; description: string;
      priority: string; required_work: number; completed_work: number;
      fuel_units_per_work: number; spare_parts_units_per_work: number; created_at: string;
      generator_unit_id: string | null; power_generation_incident_id: string | null;
      water_incident_id: string | null; mobile_network_site_incident_id: string | null;
      last_npc_work_at: string | null; npc_work_count: number; npc_worker_name: string | null;
      npc_dispatch_status: "en_route" | "on_site" | null;
      npc_arrival_at: string | null; npc_assigned_worker_name: string | null;
    }[];
  const maintenanceOrders = maintenanceRows.map((order) => {
    const usedByIncident = shift
      ? Boolean(db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?").get(shift.id))
      : false;
    const usedByOrder = shift
      ? Boolean(db.prepare("SELECT 1 FROM public_enterprise_maintenance_contributions WHERE shift_id = ?").get(shift.id))
      : false;
    const matchingJob = Boolean(employment && shift
      && employment.company_id === order.company_id && employment.job_id === order.job_id
      && shift.company_id === order.company_id && shift.job_id === order.job_id);
    const stock = getPublicEnterpriseStockState(order.company_id, character.province_id, character.locality_id);
    const hasRepairMaterials = stock.fuel.quantityUnits >= order.fuel_units_per_work
      && stock.spareParts.quantityUnits >= order.spare_parts_units_per_work;
    const incomingSupply = getIncomingSupply(order.company_id);
    const canContribute = matchingJob && !usedByIncident && !usedByOrder
      && shiftElapsedSeconds >= 60 && travel.status !== "in_transit" && hasRepairMaterials;
    const reason = travel.status === "in_transit" ? "No puedes trabajar mientras viajas."
      : !employment ? "Necesitas un empleo activo."
        : !shift ? "Comienza un turno para aportar trabajo."
          : !matchingJob ? "Tu puesto no corresponde a esta orden."
            : usedByIncident || usedByOrder ? "Ya utilizaste este turno para otra aportación."
              : shiftElapsedSeconds < 60 ? "Completa al menos un minuto de turno."
                : !hasRepairMaterials ? "La empresa no tiene suficiente combustible o repuestos."
                  : "Puedes aportar trabajo de mantenimiento.";
    return {
      id: order.id, companyId: order.company_id, jobId: order.job_id,
      title: order.title, description: order.description, priority: order.priority,
      completedWork: order.completed_work, requiredWork: order.required_work,
      progressPercent: Math.min(100, Math.round(order.completed_work / order.required_work * 100)),
      fuelUnitsPerWork: order.fuel_units_per_work,
      sparePartsUnitsPerWork: order.spare_parts_units_per_work,
      availableFuelUnits: stock.fuel.quantityUnits,
      availableSparePartsUnits: stock.spareParts.quantityUnits,
      hasRepairMaterials,
      incomingSupply,
      generatorUnitId: order.generator_unit_id,
      powerGenerationIncidentId: order.power_generation_incident_id,
      waterIncidentId: order.water_incident_id,
      mobileNetworkSiteIncidentId: order.mobile_network_site_incident_id,
      npcWorkCount: order.npc_work_count,
      npcWorkerName: order.npc_worker_name,
      npcAssignedWorkerName: order.npc_assigned_worker_name,
      npcDispatchStatus: order.npc_dispatch_status,
      npcArrivalAt: order.npc_arrival_at,
      npcLastWorkedAt: order.last_npc_work_at,
      npcWorking: order.npc_dispatch_status === "on_site" && Boolean(order.last_npc_work_at
        && Date.now() - Date.parse(order.last_npc_work_at) <= 90_000),
      brigadeMessage: !hasRepairMaterials
        ? incomingSupply.arrivedCount > 0
          ? "El envío llegó al almacén; espera espacio para recibirlo."
          : incomingSupply.deliveryCount > 0
            ? "Faltan recursos; el abastecimiento está en camino."
            : "La brigada está detenida: faltan combustible o repuestos."
        : order.npc_dispatch_status === "en_route"
          ? "Brigada en camino · llegada estimada " + (order.npc_arrival_at
            ? new Date(order.npc_arrival_at).toLocaleTimeString("es-CU", { hour: "2-digit", minute: "2-digit" })
            : "próximamente")
          : order.npc_dispatch_status === "on_site"
            ? "Brigada en el lugar · pendiente de avance."
            : order.last_npc_work_at && Date.now() - Date.parse(order.last_npc_work_at) <= 90_000
              ? "Brigada trabajando · reparación en curso."
              : "Esperando asignación de una brigada.",
      canContribute, reason, createdAt: order.created_at
    };
  });

  return {
    locality: { provinceId: character.province_id, localityId: character.locality_id },
    inTransit: travel.status === "in_transit",
    employment: employment ? { jobId: employment.job_id, companyId: employment.company_id } : null,
    activeShiftId: shift?.id ?? null,
    maintenanceOrders,
    tasks: rows.map((incident) => {
      const expectedService = employment?.job_id === "operario-electrico" ? "electricity"
        : employment?.job_id === "tecnico-telecom" ? "mobile_network" : null;
      const matchingJob = expectedService === incident.service_type;
      const contributed = shift
        ? Boolean(db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?")
            .get(shift.id) || db.prepare("SELECT 1 FROM public_enterprise_maintenance_contributions WHERE shift_id = ?")
            .get(shift.id))
        : false;
      const brigadeStock = incident.maintenance_order_id && incident.maintenance_company_id
        ? getPublicEnterpriseStockState(incident.maintenance_company_id, character.province_id, character.locality_id)
        : null;
      const brigadeHasMaterials = Boolean(brigadeStock
        && brigadeStock.fuel.quantityUnits >= (incident.fuel_units_per_work ?? 0)
        && brigadeStock.spareParts.quantityUnits >= (incident.spare_parts_units_per_work ?? 0));
      const incomingSupply = getIncomingSupply(incident.maintenance_company_id);
      const canContribute = Boolean(shift) && matchingJob && !contributed
        && shiftElapsedSeconds >= 60 && travel.status !== "in_transit" && brigadeHasMaterials;
      const reason = travel.status === "in_transit"
        ? "No puedes trabajar mientras viajas."
        : !employment
          ? "Necesitas un empleo activo."
          : !matchingJob
            ? "Tu puesto no está asignado a esta reparación."
            : !shift
              ? "Comienza un turno para aportar trabajo."
              : contributed
                ? "Ya has contribuido durante este turno."
                : shiftElapsedSeconds < 60
                  ? "Completa al menos un minuto de turno para aportar."
                  : !brigadeHasMaterials
                    ? incomingSupply.arrivedCount > 0
                      ? "El envío llegó al almacén; espera espacio para recibirlo."
                      : incomingSupply.deliveryCount > 0
                        ? "El abastecimiento está en camino; todavía faltan materiales."
                        : "La empresa no tiene combustible o repuestos suficientes."
                    : "Puedes aportar un punto de trabajo.";
      return {
        id: incident.id,
        serviceType: incident.service_type,
        title: incident.title,
        description: incident.description,
        completedWork: incident.completed_work,
        requiredWork: incident.required_work,
        progressPercent: Math.min(100, Math.round(incident.completed_work / incident.required_work * 100)),
        status: incident.status,
        createdAt: incident.created_at,
        npcWorkCount: incident.npc_work_count,
        npcWorkerName: incident.npc_worker_name,
        npcLastWorkedAt: incident.last_npc_work_at,
        npcWorking: Boolean(incident.last_npc_work_at
          && Date.now() - Date.parse(incident.last_npc_work_at) <= 90_000),
        incomingSupply,
        brigadeMessage: !incident.maintenance_order_id
          ? "La brigada está preparando la orden."
          : !brigadeHasMaterials
            ? incomingSupply.arrivedCount > 0
              ? "El envío llegó al almacén; espera espacio para recibirlo."
              : incomingSupply.deliveryCount > 0
                ? "Faltan recursos; el abastecimiento está en camino."
                : "La brigada está detenida: faltan combustible o repuestos."
            : incident.last_npc_work_at && Date.now() - Date.parse(incident.last_npc_work_at) <= 90_000
              ? "Brigada trabajando · reparación en curso."
              : "Brigada asignada · esperando su siguiente avance.",
        canContribute,
        reason
      };
    })
  };
});

app.post<{ Params: { orderId: string } }>("/api/jobs/maintenance-orders/:orderId/work", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });
  const characterId = session.character.id;
  if (refreshTravel(characterId).status === "in_transit")
    return reply.code(409).send({ error: "No puedes trabajar durante un viaje." });

  const employment = db.prepare("SELECT company_id, job_id FROM player_employments WHERE character_id = ? AND status = 'active'")
    .get(characterId) as { company_id: string; job_id: string } | undefined;
  if (!employment) return reply.code(409).send({ error: "Necesitas un empleo activo." });
  const shift = db.prepare("SELECT id, company_id, job_id, started_at FROM player_work_shifts WHERE character_id = ? AND status = 'active'")
    .get(characterId) as { id: string; company_id: string; job_id: string; started_at: string } | undefined;
  if (!shift) return reply.code(409).send({ error: "Debes tener un turno activo." });
  const elapsed = Math.max(0, Math.floor((Date.now() - new Date(shift.started_at).getTime()) / 1000));
  if (elapsed < 60) return reply.code(409).send({ error: "Completa al menos un minuto de turno." });
  if (db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?").get(shift.id)
    || db.prepare("SELECT 1 FROM public_enterprise_maintenance_contributions WHERE shift_id = ?").get(shift.id))
    return reply.code(409).send({ error: "Ya utilizaste este turno para otra aportación." });

  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(characterId) as { province_id: string; locality_id: string } | undefined;
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  const order = db.prepare(`SELECT * FROM public_enterprise_maintenance_orders
    WHERE id = ? AND source_incident_id IS NULL AND status IN ('open','in_progress')`)
    .get(request.params.orderId) as {
      id: string; company_id: string; province_id: string; locality_id: string; job_id: string;
      title: string; required_work: number; completed_work: number;
      fuel_units_per_work: number; spare_parts_units_per_work: number;
      generator_unit_id: string | null; power_generation_incident_id: string | null;
      water_incident_id: string | null;
      mobile_network_site_incident_id: string | null;
    } | undefined;
  if (!order) return reply.code(404).send({ error: "La orden no está disponible." });
  if (employment.company_id !== order.company_id || employment.job_id !== order.job_id
    || shift.company_id !== order.company_id || shift.job_id !== order.job_id)
    return reply.code(403).send({ error: "Tu empleo y turno no corresponden a esta orden." });
  if (character.province_id !== order.province_id || character.locality_id !== order.locality_id)
    return reply.code(409).send({ error: "Debes trabajar en la localidad de la orden." });

  const contributionId = randomUUID();
  const timestamp = now();
  try {
    const result = db.transaction(() => {
      const current = db.prepare("SELECT status, required_work, completed_work FROM public_enterprise_maintenance_orders WHERE id = ?")
        .get(order.id) as { status: string; required_work: number; completed_work: number } | undefined;
      if (!current || !["open","in_progress"].includes(current.status) || current.completed_work >= current.required_work)
        throw new Error("ORDER_CLOSED");
      if (db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?").get(shift.id)
        || db.prepare("SELECT 1 FROM public_enterprise_maintenance_contributions WHERE shift_id = ?").get(shift.id))
        throw new Error("SHIFT_ALREADY_USED");
      let waterRepairSettlement: ReturnType<typeof settleWaterRepair> | null = null;
      if (order.water_incident_id) {
        const stock = getPublicEnterpriseStockState(order.company_id, order.province_id, order.locality_id);
        waterRepairSettlement = settleWaterRepair({
          requiredWork: current.required_work,
          completedWork: current.completed_work,
          requestedWork: 1,
          fuelAvailable: stock.fuel.quantityUnits,
          sparePartsAvailable: stock.spareParts.quantityUnits,
          fuelPerWork: order.fuel_units_per_work,
          sparePartsPerWork: order.spare_parts_units_per_work
        });
        if (waterRepairSettlement.workApplied !== 1)
          throw new Error("PUBLIC_STOCK_INSUFFICIENT");
        consumePublicEnterpriseStock(
          order.company_id, order.province_id, order.locality_id, "fuel",
          waterRepairSettlement.fuelConsumed, "Mantenimiento de agua: " + order.title,
          "maintenance:" + order.id + ":" + shift.id + ":fuel", characterId, order.id
        );
        consumePublicEnterpriseStock(
          order.company_id, order.province_id, order.locality_id, "spare_parts",
          waterRepairSettlement.sparePartsConsumed, "Repuestos de agua: " + order.title,
          "maintenance:" + order.id + ":" + shift.id + ":spares", characterId, order.id
        );
      } else {
        consumePublicEnterpriseStock(
          order.company_id, order.province_id, order.locality_id, "fuel",
          order.fuel_units_per_work, "Mantenimiento: " + order.title,
          "maintenance:" + order.id + ":" + shift.id + ":fuel", characterId, order.id
        );
        consumePublicEnterpriseStock(
          order.company_id, order.province_id, order.locality_id, "spare_parts",
          order.spare_parts_units_per_work, "Repuestos: " + order.title,
          "maintenance:" + order.id + ":" + shift.id + ":spares", characterId, order.id
        );
      }
      const completedWork = waterRepairSettlement?.completedWork
        ?? Math.min(current.required_work, current.completed_work + 1);
      const completed = completedWork >= current.required_work;
      db.prepare(`INSERT INTO public_enterprise_maintenance_contributions
        (id, order_id, shift_id, character_id, work_points, fuel_units, spare_parts_units, created_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?)`)
        .run(contributionId, order.id, shift.id, characterId,
          order.fuel_units_per_work, order.spare_parts_units_per_work, timestamp);
      db.prepare(`UPDATE public_enterprise_maintenance_orders
        SET completed_work = ?, status = ?, closed_at = ?
        WHERE id = ? AND status IN ('open','in_progress')`)
        .run(completedWork, completed ? "completed" : "in_progress", completed ? timestamp : null, order.id);

      let equipmentConditionPercent: number | null = null;
      let generatorRestored = false;
      let generatorConditionPercent: number | null = null;
      if (completed && order.generator_unit_id && order.power_generation_incident_id) {
        const incident = db.prepare(`SELECT condition_before_percent, previous_status
          FROM power_generation_incidents
          WHERE id = ? AND generator_unit_id = ? AND status = 'open'`)
          .get(order.power_generation_incident_id, order.generator_unit_id) as {
            condition_before_percent: number; previous_status: string;
          } | undefined;
        if (incident) {
          db.prepare(`UPDATE power_generation_units
            SET condition_percent = ?, status = ?, updated_at = ?
            WHERE id = ?`)
            .run(incident.condition_before_percent, incident.previous_status, timestamp, order.generator_unit_id);
          db.prepare(`UPDATE power_generation_incidents
            SET status = 'resolved', resolved_at = ?
            WHERE id = ? AND status = 'open'`)
            .run(timestamp, order.power_generation_incident_id);
          generatorRestored = true;
          generatorConditionPercent = incident.condition_before_percent;
        }
      }
      let waterRestored = false;
      let waterNeighborhood: string | null = null;
      if (completed && order.water_incident_id) {
        const incident = db.prepare(`SELECT failure_type, neighborhood, pipe_segment_id,
            previous_segment_condition_percent, previous_segment_valve_open, previous_segment_active,
            previous_pipe_condition_percent, previous_valve_open,
            previous_pump_power_kw, previous_source_capacity_m3_day
          FROM locality_water_incidents
          WHERE id = ? AND status = 'open'`)
          .get(order.water_incident_id) as {
            failure_type: LocalityWaterFailureType;
            neighborhood: string; pipe_segment_id: string | null;
            previous_segment_condition_percent: number | null;
            previous_segment_valve_open: number | null; previous_segment_active: number | null;
            previous_pipe_condition_percent: number | null;
            previous_valve_open: number | null;
            previous_pump_power_kw: number | null;
            previous_source_capacity_m3_day: number | null;
          } | undefined;
        if (incident) {
          if (incident.pipe_segment_id) {
            db.prepare("UPDATE locality_water_pipe_segments SET condition_percent = COALESCE(?, condition_percent), valve_open = COALESCE(?, valve_open), active = COALESCE(?, active), updated_at = ? WHERE id = ? AND province_id = ? AND locality_id = ?")
              .run(incident.previous_segment_condition_percent, incident.previous_segment_valve_open,
                incident.previous_segment_active, timestamp, incident.pipe_segment_id, order.province_id, order.locality_id);
          } else if (incident.failure_type === "pipe_break" || incident.failure_type === "valve_failure") {
            db.prepare(`UPDATE locality_water_sectors
              SET pipe_condition_percent = COALESCE(?, pipe_condition_percent),
                  valve_open = COALESCE(?, valve_open), updated_at = ?
              WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
              .run(incident.previous_pipe_condition_percent, incident.previous_valve_open,
                timestamp, order.province_id, order.locality_id, incident.neighborhood);
            waterNeighborhood = incident.neighborhood;
          } else if (incident.failure_type === "pump_failure") {
            db.prepare(`UPDATE locality_water_infrastructure
              SET pump_power_kw = ?, updated_at = ?
              WHERE province_id = ? AND locality_id = ?`)
              .run(incident.previous_pump_power_kw, timestamp, order.province_id, order.locality_id);
          } else if (incident.failure_type === "source_failure") {
            db.prepare(`UPDATE locality_water_infrastructure
              SET source_capacity_m3_day = ?, updated_at = ?
              WHERE province_id = ? AND locality_id = ?`)
              .run(incident.previous_source_capacity_m3_day, timestamp, order.province_id, order.locality_id);
          }
          db.prepare(`UPDATE locality_water_incidents
            SET status = 'resolved', resolved_at = ?
            WHERE id = ? AND status = 'open'`)
            .run(timestamp, order.water_incident_id);
          notifyWaterIncidentCharacters(order.water_incident_id, "restored", "", timestamp);
          waterRestored = true;
        }
      }
      let mobileNetworkSiteRestored = false;
      if (completed && order.mobile_network_site_incident_id) {
        const incident = db.prepare(`SELECT site_id, previous_active
          FROM locality_mobile_network_site_incidents
          WHERE id = ? AND status = 'open'`)
          .get(order.mobile_network_site_incident_id) as {
            site_id: string; previous_active: number;
          } | undefined;
        if (incident) {
          db.prepare(`UPDATE locality_mobile_network_sites
            SET active = ?, last_settled_at = ?, updated_at = ?
            WHERE id = ? AND province_id = ? AND locality_id = ?`)
            .run(incident.previous_active, timestamp, timestamp, incident.site_id, order.province_id, order.locality_id);
          db.prepare(`UPDATE locality_mobile_network_site_incidents
            SET status = 'resolved', resolved_at = ?
            WHERE id = ? AND status = 'open'`)
            .run(timestamp, order.mobile_network_site_incident_id);
          mobileNetworkSiteRestored = true;
        }
      }
      if (completed) {
        const resources = getPublicEnterpriseResourceState(order.company_id, order.province_id, order.locality_id);
        equipmentConditionPercent = Math.min(100, resources.equipmentConditionPercent + 5);
        db.prepare(`UPDATE public_enterprise_resource_controls SET equipment_condition_percent = ?, updated_at = ?
          WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
          .run(equipmentConditionPercent, timestamp, order.company_id, order.province_id, order.locality_id);
        db.prepare(`INSERT INTO public_enterprise_resource_history
          (id, company_id, province_id, locality_id, previous_staffing_percent, current_staffing_percent,
           previous_fuel_percent, current_fuel_percent, previous_spares_percent, current_spares_percent,
           previous_equipment_percent, current_equipment_percent, notes, changed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(
            randomUUID(), order.company_id, order.province_id, order.locality_id,
            resources.staffingCoveragePercent, resources.staffingCoveragePercent,
            resources.fuelReservePercent, resources.fuelReservePercent,
            resources.sparePartsPercent, resources.sparePartsPercent,
            resources.equipmentConditionPercent, equipmentConditionPercent,
            "Mantenimiento completado: " + order.title, timestamp
          );
      }
      return {
        completedWork, requiredWork: current.required_work, completed,
        equipmentConditionPercent, generatorRestored, generatorConditionPercent,
        waterRestored, waterNeighborhood, mobileNetworkSiteRestored
      };
    })();
    if (result.mobileNetworkSiteRestored && order.mobile_network_site_incident_id) {
      notifyMobileNetworkSiteIncidentCharacters(order.mobile_network_site_incident_id, "restored", "", timestamp);
    }
    if (result.waterRestored) {
      if (result.waterNeighborhood) {
        getWaterSectorSnapshot(order.province_id, order.locality_id, result.waterNeighborhood);
      } else {
        getLocalityWaterSnapshot(order.province_id, order.locality_id);
      }
    }
    syncPublicEnterpriseOperations(order.province_id, order.locality_id);
    if (order.generator_unit_id) syncLocalityPowerState(order.province_id, order.locality_id);
    audit(session.account.id, "public_enterprise.maintenance_contributed", {
      orderId: order.id, contributionId, completedWork: result.completedWork, completed: result.completed
    });
    return { ok: true, orderId: order.id, contributionId, ...result };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "PUBLIC_STOCK_INSUFFICIENT")
      return reply.code(409).send({ error: "Faltan combustible o repuestos en el almacén estatal." });
    if (message === "ORDER_CLOSED")
      return reply.code(409).send({ error: "La orden ya fue cerrada." });
    if (message === "SHIFT_ALREADY_USED")
      return reply.code(409).send({ error: "Ya utilizaste este turno para otra aportación." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar el mantenimiento." });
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

  syncPublicEnterpriseOperations(character.province_id, character.locality_id);
  const expectedService = employment.job_id === "operario-electrico" ? "electricity"
    : employment.job_id === "tecnico-telecom" ? "mobile_network" : null;
  if (!expectedService)
    return reply.code(403).send({ error: "Tu puesto actual no está habilitado para reparar estos servicios." });

  const contributionId = randomUUID();
  const createdAt = now();
  let result: { completedWork: number; requiredWork: number; resolved: boolean; serviceType: string };

  try {
    const contribute = db.transaction(() => {
      const activeShift = db.prepare("SELECT id, job_id, status FROM player_work_shifts WHERE id = ? AND character_id = ?")
        .get(shift.id, session.character!.id) as { id: string; job_id: string; status: string } | undefined;
      if (!activeShift || activeShift.status !== "active" || activeShift.job_id !== employment.job_id)
        throw new Error("SHIFT_NOT_ACTIVE");

      const duplicate = db.prepare("SELECT 1 FROM player_work_contributions WHERE shift_id = ?")
        .get(shift.id);
      const duplicateMaintenance = db.prepare("SELECT 1 FROM public_enterprise_maintenance_contributions WHERE shift_id = ?")
        .get(shift.id);
      if (duplicate || duplicateMaintenance) throw new Error("SHIFT_ALREADY_CONTRIBUTED");

      const incident = db.prepare(`SELECT id, province_id, locality_id, service_type, title,
          required_work, completed_work, status
        FROM locality_service_incidents WHERE id = ?`)
        .get(incidentId) as {
          id: string; province_id: string; locality_id: string; service_type: string; title: string;
          required_work: number; completed_work: number; status: string;
        } | undefined;
      if (!incident || incident.status !== "open") throw new Error("INCIDENT_NOT_OPEN");
      if (incident.province_id !== character.province_id || incident.locality_id !== character.locality_id)
        throw new Error("INCIDENT_DIFFERENT_LOCALITY");
      if (incident.service_type !== expectedService)
        throw new Error("JOB_NOT_QUALIFIED");

      const maintenanceOrder = db.prepare("SELECT id, fuel_units_per_work, spare_parts_units_per_work FROM public_enterprise_maintenance_orders WHERE source_incident_id = ?")
        .get(incident.id) as {
          id: string; fuel_units_per_work: number; spare_parts_units_per_work: number;
        } | undefined;
      if (!maintenanceOrder) throw new Error("MAINTENANCE_ORDER_MISSING");
      consumePublicEnterpriseStock(
        employment.company_id, incident.province_id, incident.locality_id, "fuel",
        maintenanceOrder.fuel_units_per_work, "Reparación: " + incident.title,
        "incident-repair:" + shift.id + ":fuel", session.character!.id, incident.id
      );
      consumePublicEnterpriseStock(
        employment.company_id, incident.province_id, incident.locality_id, "spare_parts",
        maintenanceOrder.spare_parts_units_per_work, "Repuestos: " + incident.title,
        "incident-repair:" + shift.id + ":spares", session.character!.id, incident.id
      );
      db.prepare(`INSERT INTO public_enterprise_maintenance_contributions
        (id, order_id, shift_id, character_id, work_points, fuel_units, spare_parts_units, created_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?)`)
        .run(
          randomUUID(), maintenanceOrder.id, shift.id, session.character!.id,
          maintenanceOrder.fuel_units_per_work, maintenanceOrder.spare_parts_units_per_work, createdAt
        );
      db.prepare(`INSERT INTO player_work_contributions
        (id, shift_id, incident_id, character_id, work_points, created_at)
        VALUES (?, ?, ?, ?, 1, ?)`)
        .run(contributionId, shift.id, incident.id, session.character!.id, createdAt);

      db.prepare(`UPDATE locality_service_incidents
        SET completed_work = MIN(required_work, completed_work + 1)
        WHERE id = ? AND status = 'open'`)
        .run(incident.id);

      const updated = db.prepare("SELECT completed_work, required_work, service_type FROM locality_service_incidents WHERE id = ?")
        .get(incident.id) as {
          completed_work: number;
          required_work: number;
          service_type: LocalityNotificationCategory;
        };
      const maintenanceComplete = updated.completed_work >= updated.required_work;
      db.prepare(`UPDATE public_enterprise_maintenance_orders
        SET completed_work = ?, status = ?, closed_at = ?
        WHERE source_incident_id = ? AND status IN ('open','in_progress')`)
        .run(updated.completed_work, maintenanceComplete ? "completed" : "in_progress",
          maintenanceComplete ? createdAt : null, incident.id);
      let resolved = false;
      if (updated.completed_work >= updated.required_work) {
        const resolution = db.prepare("UPDATE locality_service_incidents SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'")
          .run(createdAt, incident.id);
        if (resolution.changes === 1) {
          const services = getLocalityInfrastructure(incident.province_id, incident.locality_id);
          if (updated.service_type === "electricity") {
            const bothAvailable = Boolean(services.mobile_network_available);
            db.prepare("UPDATE locality_infrastructure SET electricity_available = 1, outage_reason = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
              .run(bothAvailable ? "" : services.outage_reason, createdAt, incident.province_id, incident.locality_id);
          } else {
            const bothAvailable = Boolean(services.electricity_available);
            db.prepare("UPDATE locality_infrastructure SET mobile_network_available = 1, outage_reason = ?, updated_at = ? WHERE province_id = ? AND locality_id = ?")
              .run(bothAvailable ? "" : services.outage_reason, createdAt, incident.province_id, incident.locality_id);
          }
          notifyLocalityCharacters(
            incident.province_id,
            incident.locality_id,
            updated.service_type,
            "restored",
            "",
            createdAt
          );
          resolved = true;
        }
      }
      return {
        completedWork: updated.completed_work,
        requiredWork: updated.required_work,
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
    if (error instanceof Error && error.message === "JOB_NOT_QUALIFIED")
      return reply.code(403).send({ error: "Tu empleo no está autorizado para reparar este servicio." });
    if (error instanceof Error && error.message === "PUBLIC_STOCK_INSUFFICIENT")
      return reply.code(409).send({ error: "La brigada no tiene combustible o repuestos suficientes." });
    if (error instanceof Error && error.message === "MAINTENANCE_ORDER_MISSING")
      return reply.code(409).send({ error: "No se pudo crear la orden de mantenimiento de esta avería." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar tu contribución." });
  }

  audit(session.account.id, "world.service_work_contributed", {
    incidentId, contributionId, completedWork: result.completedWork, requiredWork: result.requiredWork,
    resolved: result.resolved, serviceType: result.serviceType
  });
  return {
    ok: true,
    incidentId,
    contributionId,
    completedWork: result.completedWork,
    requiredWork: result.requiredWork,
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
  if (!character) return reply.code(404).send({ error: "Personaje no encontrado." });
  const atMainWorkplace = character.province_id === "la-habana" && character.locality_id === "centro-habana";
  const hasLocalMaintenanceWorksite = Boolean(db.prepare(`SELECT 1
    FROM public_enterprise_maintenance_orders
    WHERE company_id = ? AND job_id = ? AND province_id = ? AND locality_id = ?
      AND status IN ('open','in_progress') LIMIT 1`)
    .get(employment.company_id, employment.job_id, character.province_id, character.locality_id));
  if (!atMainWorkplace && !hasLocalMaintenanceWorksite)
    return reply.code(409).send({ error: "Debes acudir al centro de trabajo o a una localidad con una reparación asignada a tu puesto." });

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
  const { creditedHours, paidCents } = calculateWorkShiftWage(offer.job.salaryCentsMonthly, elapsedSeconds);
  const endedAt = now();
  const transactionId = randomUUID();
  const idempotencyKey = "wage:" + shift.id;

  try {
    const completeShift = db.transaction(() => {
      const current = db.prepare("SELECT status FROM player_work_shifts WHERE id = ? AND character_id = ?")
        .get(shift.id, session.character!.id) as { status: string } | undefined;
      if (!current || current.status !== "active") throw new Error("SHIFT_ALREADY_COMPLETED");

      const employeeLocation = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
        .get(session.character!.id) as { province_id: string; locality_id: string } | undefined;
      if (!employeeLocation) throw new Error("EMPLOYEE_LOCATION_MISSING");

      // State-company wages are paid from that company's real local cash account.
      // The transaction remains open if the treasury cannot cover the wage, so
      // the player can retry after the company receives funding.
      const account = db.prepare(`SELECT balance_cents FROM public_enterprise_financial_accounts
        WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
        .get(shift.company_id, employeeLocation.province_id, employeeLocation.locality_id) as
          { balance_cents: number } | undefined;
      if (!account || account.balance_cents < paidCents)
        throw new Error("INSUFFICIENT_PUBLIC_ENTERPRISE_FUNDS");
      const nextBalance = calculatePublicEnterpriseBalance(account.balance_cents, "expense", paidCents);
      if (nextBalance === null) throw new Error("INVALID_PUBLIC_ENTERPRISE_BALANCE");

      const debit = db.prepare(`UPDATE public_enterprise_financial_accounts
        SET balance_cents = ?, updated_at = ?
        WHERE company_id = ? AND province_id = ? AND locality_id = ? AND balance_cents = ?`)
        .run(nextBalance, endedAt, shift.company_id, employeeLocation.province_id,
          employeeLocation.locality_id, account.balance_cents);
      if (debit.changes !== 1) throw new Error("PUBLIC_ENTERPRISE_BALANCE_CHANGED");

      db.prepare(`INSERT INTO public_enterprise_financial_movements
        (id, idempotency_key, company_id, province_id, locality_id, movement_type, category,
         amount_cents, balance_after_cents, description, reference_id, actor_character_id, created_at)
        VALUES (?, ?, ?, ?, ?, 'expense', 'salary', ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), "public-wage:" + shift.id, shift.company_id, employeeLocation.province_id,
          employeeLocation.locality_id, paidCents, nextBalance,
          "Nómina · " + offer.job.title + " · " + creditedHours + " hora(s)",
          shift.id, session.character!.id, endedAt);

      ensureWallet(session.character!.id);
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
    });
    completeShift();
  } catch (error) {
    if (error instanceof Error && error.message === "SHIFT_ALREADY_COMPLETED")
      return reply.code(409).send({ error: "Este turno ya fue finalizado." });
    if (error instanceof Error && error.message === "INSUFFICIENT_PUBLIC_ENTERPRISE_FUNDS")
      return reply.code(409).send({ error: "La empresa estatal no tiene fondos suficientes en esta localidad. El turno sigue pendiente y podrás cobrar cuando reciba una asignación o ingresos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo cerrar el turno ni registrar la nómina." });
  }

  audit(session.account.id, "job.shift_completed", { shiftId: shift.id, creditedHours, paidCents });
  return {
    ok: true,
    shiftId: shift.id,
    elapsedSeconds,
    creditedHours,
    paidCents,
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

  syncLocalityPowerState(character.province_id, character.locality_id);
  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  const commerceOperation = getPublicEnterpriseOperation(
    "comercio-abastecimiento", character.province_id, character.locality_id
  );
  const items = MARKET_PRODUCTS.map((product) => {
    const stock = ensureMarketStockRow(character.province_id, character.locality_id, product.id);
    const definition = findMarketProduct(product.id)!;
    const incoming = db.prepare(`SELECT COALESCE(SUM(quantity_units), 0) AS quantity,
        MIN(arrival_at) AS next_arrival_at,
        SUM(CASE WHEN status = 'arrived' THEN 1 ELSE 0 END) AS arrived_count
      FROM locality_market_supply_deliveries
      WHERE destination_province_id = ? AND destination_locality_id = ?
        AND shop_id = ? AND item_id = ? AND status IN ('in_transit','arrived')`)
      .get(character.province_id, character.locality_id, product.shopId, product.id) as {
        quantity: number; next_arrival_at: string | null; arrived_count: number;
      };
    const supplyStatus = incoming.arrived_count > 0 ? "arrived"
      : incoming.quantity > 0 ? "in_transit"
        : stock.stock <= Math.max(1, Math.floor(product.startingStock * MARKET_SHOP_REORDER_RATIO))
          ? "waiting_for_supply" : "stocked";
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
      incomingStock: incoming.quantity,
      supplyStatus,
      nextDeliveryAt: incoming.next_arrival_at,
      unitPriceCents: stock.unit_price_cents,
      updatedAt: stock.updated_at
    };
  });

  const marketStockAvailability = {
    availableProducts: items.filter((item) => item.stock > 0).length,
    totalProducts: items.length,
    outOfStockProducts: items.filter((item) => item.stock <= 0).length,
    incomingUnits: items.reduce((sum, item) => sum + item.incomingStock, 0),
    stockAvailabilityPercent: items.length
      ? Math.round(items.filter((item) => item.stock > 0).length / items.length * 100)
      : 100
  };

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
    mobileNetworkAvailable: isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id),
    publicService: commerceOperation ? {
      operatingPercent: commerceOperation.operatingPercent,
      status: commerceOperation.status,
      statusLabel: commerceOperation.statusLabel,
      activeRestrictions: commerceOperation.activeRestrictions,
      ...marketStockAvailability
    } : {
      ...marketStockAvailability,
      statusLabel: marketStockAvailability.outOfStockProducts > 0
        ? "Existencias limitadas" : "Inventario disponible"
    },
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

  syncLocalityPowerState(character.province_id, character.locality_id);
  const services = getLocalityInfrastructure(character.province_id, character.locality_id);
  if (!isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id))
    return reply.code(503).send({ error: "No hay cobertura móvil en tu barrio. No se ha realizado el cobro." });

  const commerceOperation = getPublicEnterpriseOperation(
    "comercio-abastecimiento", character.province_id, character.locality_id
  );
  const commerceCapacity = commerceOperation?.operatingPercent ?? 100;
  if (commerceCapacity < 25)
    return reply.code(503).send({
      error: "El comercio estatal de esta localidad está paralizado por las condiciones de los servicios públicos. No se ha cobrado."
    });
  if (commerceCapacity < 50 && Number(quantity) > 1)
    return reply.code(409).send({
      error: "El comercio funciona de forma crítica. Por ahora solo puede atender una unidad por compra."
    });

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

      // A completed sale in the state-run market is real gross revenue for
      // Comercio y Abastecimiento in that locality. Credit it in the same
      // transaction as the citizen debit, stock reduction and purchase record.
      const publicCompanyId = "comercio-abastecimiento";
      db.prepare(`INSERT OR IGNORE INTO public_enterprise_financial_accounts
        (company_id, province_id, locality_id, balance_cents, updated_at)
        VALUES (?, ?, ?, 0, ?)`)
        .run(publicCompanyId, character.province_id, character.locality_id, timestamp);
      const publicAccount = db.prepare(`SELECT balance_cents FROM public_enterprise_financial_accounts
        WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
        .get(publicCompanyId, character.province_id, character.locality_id) as { balance_cents: number };
      const publicBalance = calculatePublicEnterpriseBalance(
        publicAccount.balance_cents, "income", totalPriceCents
      );
      if (publicBalance === null) throw new Error("PUBLIC_MARKET_REVENUE_OVERFLOW");
      db.prepare(`UPDATE public_enterprise_financial_accounts
        SET balance_cents = ?, updated_at = ?
        WHERE company_id = ? AND province_id = ? AND locality_id = ?`)
        .run(publicBalance, timestamp, publicCompanyId, character.province_id, character.locality_id);
      db.prepare(`INSERT INTO public_enterprise_financial_movements
        (id, idempotency_key, company_id, province_id, locality_id, movement_type, category,
         amount_cents, balance_after_cents, description, reference_id, actor_character_id, created_at)
        VALUES (?, ?, ?, ?, ?, 'income', 'sales_revenue', ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), "market-sale-revenue:" + transactionId, publicCompanyId,
          character.province_id, character.locality_id, totalPriceCents, publicBalance,
          "Venta estatal de " + findMarketProduct(itemId)?.name + " x" + quantity,
          transactionId, session.character!.id, timestamp);

      const wallet = ensureWallet(session.character!.id);
      const remainingStock = db.prepare(`SELECT stock FROM locality_market_stock
        WHERE province_id = ? AND locality_id = ? AND shop_id = ? AND item_id = ?`)
        .get(character.province_id, character.locality_id, product.shopId, itemId) as { stock: number };
      recordMarketShelfMovement(character.province_id, character.locality_id,
        product.shopId, itemId, "sale", -Number(quantity), remainingStock.stock,
        "market-sale:" + transactionId, transactionId,
        "Venta al ciudadano " + session.character!.id + ".", timestamp);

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


app.get<{ Querystring: {
  provinceId?: string; localityId?: string; itemId?: string;
} }>("/api/admin/market/warehouses", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Consulta de almacenes comerciales no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const provinceId = String(request.query.provinceId ?? "").trim();
  const localityId = String(request.query.localityId ?? "").trim();
  const itemId = String(request.query.itemId ?? "").trim();
  if (Boolean(provinceId) !== Boolean(localityId))
    return reply.code(400).send({ error: "Indica provincia y localidad juntas." });
  if (itemId && !findMarketProduct(itemId))
    return reply.code(400).send({ error: "Producto de almacén no válido." });
  if (provinceId) {
    const { findLocality } = await import("./world-data.js");
    if (!findLocality(provinceId, localityId))
      return reply.code(400).send({ error: "La provincia o localidad no existe." });
  }
  const filters: string[] = [];
  const values: string[] = [];
  if (provinceId) { filters.push("province_id = ? AND locality_id = ?"); values.push(provinceId, localityId); }
  if (itemId) { filters.push("item_id = ?"); values.push(itemId); }
  const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
  const rows = db.prepare("SELECT company_id, province_id, locality_id, item_id, quantity_units, capacity_units, updated_at FROM public_enterprise_goods_stock " + where + " ORDER BY province_id, locality_id, item_id")
    .all(...values) as MarketWarehouseStockRow[];
  return {
    ok: true,
    warehouses: rows.map((row) => ({
      companyId: row.company_id, provinceId: row.province_id, localityId: row.locality_id,
      itemId: row.item_id, productName: findMarketProduct(row.item_id)?.name ?? row.item_id,
      quantityUnits: row.quantity_units, capacityUnits: row.capacity_units,
      percent: Math.round(row.quantity_units / row.capacity_units * 100), updatedAt: row.updated_at
    })),
    updatedAt: now()
  };
});

app.post<{ Body: {
  provinceId?: string; localityId?: string; itemId?: string;
  quantityUnits?: number; idempotencyKey?: string; note?: string;
} }>("/api/admin/market/warehouse-restock", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Reposición de almacenes comerciales no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const provinceId = String(request.body?.provinceId ?? "").trim();
  const localityId = String(request.body?.localityId ?? "").trim();
  const itemId = String(request.body?.itemId ?? "").trim();
  const quantity = request.body?.quantityUnits;
  const key = String(request.body?.idempotencyKey ?? "").trim();
  const note = String(request.body?.note ?? "").trim().slice(0, 240);
  if (!findMarketProduct(itemId))
    return reply.code(400).send({ error: "Producto de almacén no válido." });
  if (!Number.isSafeInteger(quantity) || Number(quantity) < 1 || Number(quantity) > 100000)
    return reply.code(400).send({ error: "La cantidad debe estar entre 1 y 100 000 unidades." });
  if (key.length < 8 || key.length > 120)
    return reply.code(400).send({ error: "Clave idempotente no válida." });
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad no existe." });
  const idempotencyKey = "market-warehouse-admin:" + key;
  const previous = db.prepare("SELECT company_id, province_id, locality_id, item_id, movement_type, quantity_delta, quantity_after FROM public_enterprise_goods_movements WHERE idempotency_key = ?")
    .get(idempotencyKey) as {
      company_id: string; province_id: string; locality_id: string; item_id: string;
      movement_type: string; quantity_delta: number; quantity_after: number;
    } | undefined;
  if (previous) {
    if (previous.company_id !== MARKET_WAREHOUSE_COMPANY_ID
      || previous.province_id !== provinceId || previous.locality_id !== localityId
      || previous.item_id !== itemId || previous.movement_type !== "admin_restock"
      || previous.quantity_delta !== Number(quantity)) {
      return reply.code(409).send({ error: "La clave de reposición ya se utilizó con otros datos." });
    }
    return { ok: true, replayed: true, itemId, quantityUnits: previous.quantity_after };
  }
  try {
    const result = db.transaction(() => changeMarketWarehouseStock(
      provinceId, localityId, itemId, Number(quantity), "admin_restock",
      note || "Reposición administrativa del almacén comercial.", idempotencyKey, null
    ))();
    audit(null, "market.warehouse_restocked", { provinceId, localityId, itemId, quantityUnits: quantity });
    return {
      ok: true, replayed: result.replayed, itemId, quantityUnits: result.quantityUnits,
      warehouse: ensureMarketWarehouseStockRow(provinceId, localityId, itemId)
    };
  } catch (error) {
    if (error instanceof Error && error.message === "MARKET_WAREHOUSE_CAPACITY")
      return reply.code(409).send({ error: "La reposición supera la capacidad del almacén." });
    if (error instanceof Error && error.message === "MARKET_WAREHOUSE_IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de reposición ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo reponer el almacén comercial." });
  }
});

app.get<{ Querystring: { provinceId?: string; localityId?: string; itemId?: string } }>("/api/admin/market/shortages", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Panel de escasez comercial no habilitado." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const provinceId = String(request.query.provinceId ?? "").trim();
  const localityId = String(request.query.localityId ?? "").trim();
  const itemId = String(request.query.itemId ?? "").trim();
  if (Boolean(provinceId) !== Boolean(localityId))
    return reply.code(400).send({ error: "Indica provincia y localidad juntas." });
  if (itemId && !findMarketProduct(itemId))
    return reply.code(400).send({ error: "Producto no válido." });
  if (provinceId) {
    const { findLocality } = await import("./world-data.js");
    if (!findLocality(provinceId, localityId))
      return reply.code(400).send({ error: "La provincia o localidad no existe." });
  }
  const filters: string[] = [];
  const values: string[] = [];
  if (provinceId) { filters.push("s.province_id = ? AND s.locality_id = ?"); values.push(provinceId, localityId); }
  if (itemId) { filters.push("s.item_id = ?"); values.push(itemId); }
  const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
  const rows = db.prepare("SELECT s.province_id, s.locality_id, s.shop_id, s.item_id, s.stock, s.unit_price_cents, s.updated_at FROM locality_market_stock s " + where + " ORDER BY s.province_id, s.locality_id, s.item_id")
    .all(...values) as Array<{ province_id: string; locality_id: string; shop_id: string; item_id: string; stock: number; unit_price_cents: number; updated_at: string }>;
  const pending = db.prepare("SELECT item_id, destination_province_id, destination_locality_id, SUM(quantity_units) AS units, COUNT(*) AS deliveries FROM locality_market_supply_deliveries WHERE status IN ('in_transit','arrived') GROUP BY item_id, destination_province_id, destination_locality_id")
    .all() as Array<{ item_id: string; destination_province_id: string; destination_locality_id: string; units: number; deliveries: number }>;
  const pendingByKey = new Map(pending.map((row) => [row.destination_province_id + "|" + row.destination_locality_id + "|" + row.item_id, row]));
  const shortages = rows.flatMap((row) => {
    const product = findMarketProduct(row.item_id);
    if (!product) return [];
    const reorderAt = Math.max(1, Math.floor(product.startingStock * MARKET_SHOP_REORDER_RATIO));
    if (row.stock > reorderAt) return [];
    const target = Math.max(1, Math.floor(product.startingStock * MARKET_SHOP_TARGET_RATIO));
    const requiredUnits = Math.max(0, target - row.stock);
    const delivery = pendingByKey.get(row.province_id + "|" + row.locality_id + "|" + row.item_id);
    const pendingUnits = delivery?.units ?? 0;
    return [{
      provinceId: row.province_id, localityId: row.locality_id, shopId: row.shop_id,
      itemId: row.item_id, productName: product.name, stockUnits: row.stock,
      reorderAtUnits: reorderAt, targetStockUnits: target, requiredUnits,
      pendingDeliveryUnits: pendingUnits, uncoveredUnits: Math.max(0, requiredUnits - pendingUnits),
      pendingDeliveries: delivery?.deliveries ?? 0,
      severity: row.stock === 0 ? "out_of_stock" : row.stock <= Math.floor(reorderAt / 2) ? "critical" : "low",
      unitPriceCents: row.unit_price_cents, updatedAt: row.updated_at
    }];
  });
  const summary = shortages.reduce((acc, row) => {
    acc.shortageLines++;
    acc.outOfStockLines += row.severity === "out_of_stock" ? 1 : 0;
    acc.criticalLines += row.severity === "critical" ? 1 : 0;
    acc.pendingUnits += row.pendingDeliveryUnits;
    acc.uncoveredUnits += row.uncoveredUnits;
    return acc;
  }, { shortageLines: 0, outOfStockLines: 0, criticalLines: 0, pendingUnits: 0, uncoveredUnits: 0 });
  return { ok: true, summary, shortages, updatedAt: now() };
});

app.get<{ Querystring: {
  provinceId?: string; localityId?: string; itemId?: string; status?: string;
} }>("/api/admin/market/supply-deliveries", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Consulta de entregas comerciales no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const provinceId = String(request.query.provinceId ?? "").trim();
  const localityId = String(request.query.localityId ?? "").trim();
  const itemId = String(request.query.itemId ?? "").trim();
  const status = String(request.query.status ?? "").trim();
  if (Boolean(provinceId) !== Boolean(localityId))
    return reply.code(400).send({ error: "Indica provincia y localidad juntas." });
  if (itemId && !findMarketProduct(itemId))
    return reply.code(400).send({ error: "Producto no válido." });
  if (provinceId) {
    const { findLocality } = await import("./world-data.js");
    if (!findLocality(provinceId, localityId))
      return reply.code(400).send({ error: "La provincia o localidad no existe." });
  }
  if (status && !["in_transit", "arrived", "delivered", "cancelled"].includes(status))
    return reply.code(400).send({ error: "Estado de entrega no válido." });
  const filters: string[] = [];
  const values: string[] = [];
  if (provinceId) { filters.push("d.destination_province_id = ? AND d.destination_locality_id = ?"); values.push(provinceId, localityId); }
  if (itemId) { filters.push("d.item_id = ?"); values.push(itemId); }
  if (status) { filters.push("d.status = ?"); values.push(status); }
  const where = filters.length ? "WHERE " + filters.join(" AND ") : "";
  const deliveries = db.prepare("SELECT d.id, d.item_id, d.shop_id, d.quantity_units, d.origin_province_id, d.origin_locality_id, d.destination_province_id, d.destination_locality_id, d.status, d.departure_at, d.arrival_at, d.delivered_at, d.transport_fuel_units, w.display_name AS warehouse_staff_name, r.display_name AS receiving_staff_name, t.display_name AS transport_staff_name FROM locality_market_supply_deliveries d JOIN public_enterprise_npc_staff w ON w.id = d.warehouse_staff_id LEFT JOIN public_enterprise_npc_staff r ON r.id = d.receiving_staff_id JOIN public_enterprise_npc_staff t ON t.id = d.transport_staff_id " + where + " ORDER BY d.created_at DESC LIMIT 150")
    .all(...values);
  return { ok: true, deliveries, updatedAt: now() };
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
  recordMarketShelfMovement(provinceId, localityId, product.shopId, itemId,
    "admin_adjustment", Number(stockToAdd), updated.stock,
    "market-admin-restock:" + randomUUID(), null,
    "Reposición administrativa directa de tienda.", updatedAt);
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
  const mobileAvailable = isCharacterMobileNetworkAvailable(
    session.character.id, character.province_id, character.locality_id
  );
  const available = travel.status !== "in_transit"
    && Boolean(atm)
    && mobileAvailable
    && Boolean(phone.is_powered_on)
    && phone.battery_percent > 0;

  const reason = travel.status === "in_transit"
    ? "No puedes operar en un cajero mientras estás viajando."
    : !atm
      ? "No hay cajero automático disponible en esta localidad."
      : !mobileAvailable
        ? "No hay cobertura móvil en tu barrio."
        : !phone.is_powered_on || phone.battery_percent <= 0
          ? "Necesitas el teléfono encendido y con batería."
          : "Cajero disponible.";

  return {
    available,
    atm: atm ? { name: atm.name, provinceId: atm.provinceId, localityId: atm.localityId } : null,
    mobileNetworkAvailable: mobileAvailable,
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
  if (!isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id))
    return reply.code(503).send({ error: "No hay cobertura móvil en tu barrio. El cajero no puede procesar la operación." });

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

    const openCashShift = db.prepare(`SELECT id, opening_cash_cents, opened_at
      FROM business_cash_shifts
      WHERE business_id = ? AND employee_character_id = ? AND status = 'open'`)
      .get(business.id, session.character!.id) as {
        id: string; opening_cash_cents: number; opened_at: string;
      } | undefined;
    const cashRegister = openCashShift ? (() => {
      const totals = db.prepare(`SELECT
          COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN total_price_cents ELSE 0 END), 0) AS cash_sales_cents,
          COALESCE(SUM(CASE WHEN payment_method = 'bank' THEN total_price_cents ELSE 0 END), 0) AS bank_sales_cents
        FROM business_sales WHERE cash_shift_id = ?`)
        .get(openCashShift.id) as { cash_sales_cents: number; bank_sales_cents: number };
      return {
        id: openCashShift.id,
        openedAt: openCashShift.opened_at,
        openingCashCents: openCashShift.opening_cash_cents,
        cashSalesCents: totals.cash_sales_cents,
        bankSalesCents: totals.bank_sales_cents,
        expectedCashCents: openCashShift.opening_cash_cents + totals.cash_sales_cents
      };
    })() : null;
    const cashShiftHistory = db.prepare(`SELECT id, status, opening_cash_cents, cash_sales_cents,
        expected_cash_cents, closing_cash_cents, difference_cents, opened_at, closed_at
      FROM business_cash_shifts
      WHERE business_id = ? AND employee_character_id = ?
      ORDER BY opened_at DESC
      LIMIT 5`)
      .all(business.id, session.character!.id) as {
        id: string; status: string; opening_cash_cents: number; cash_sales_cents: number;
        expected_cash_cents: number | null; closing_cash_cents: number | null;
        difference_cents: number | null; opened_at: string; closed_at: string | null;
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
      cashRegister,
      cashShiftHistory: cashShiftHistory.map((shift) => ({
        id: shift.id,
        status: shift.status,
        openingCashCents: shift.opening_cash_cents,
        cashSalesCents: shift.cash_sales_cents,
        expectedCashCents: shift.expected_cash_cents,
        closingCashCents: shift.closing_cash_cents,
        differenceCents: shift.difference_cents,
        openedAt: shift.opened_at,
        closedAt: shift.closed_at
      })),
      createdAt: business.created_at,
      permissions: {
        manageStaff: canManageStaff,
        manageFunds: business.role === "owner",
        manageBusiness: business.role === "owner",
        manageStock: business.role === "owner" || business.role === "manager",
        sellProducts: ["owner", "manager", "cashier"].includes(business.role)
      },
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

    const openCashShift = db.prepare("SELECT id FROM business_cash_shifts WHERE business_id = ? AND employee_character_id = ? AND status = 'open'")
      .get(businessId, memberId);
    if (openCashShift && role === "worker")
      return reply.code(409).send({ error: "Ese empleado debe cerrar su turno de caja antes de pasar al rol de trabajador." });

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
    const openCashShift = db.prepare("SELECT id FROM business_cash_shifts WHERE business_id = ? AND employee_character_id = ? AND status = 'open'")
      .get(businessId, memberId);
    if (openCashShift)
      return reply.code(409).send({ error: "Ese empleado debe cerrar su turno de caja antes de salir del equipo." });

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
  if (!isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id))
    return reply.code(503).send({ error: "No hay red móvil disponible. No se ha realizado el aporte." });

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
  if (!isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id))
    return reply.code(503).send({ error: "No hay red móvil disponible. No se ha registrado el gasto." });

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


app.get<{ Params: { businessId: string } }>("/api/businesses/:businessId/payroll", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar la nómina." });
  const businessId = request.params.businessId;
  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership) return reply.code(403).send({ error: "No perteneces a este negocio." });
  const rows = membership.role === "owner"
    ? db.prepare(`SELECT p.id, p.employee_character_id AS employeeId, c.display_name AS employeeName,
        p.amount_cents AS amountCents, p.period, p.note, p.created_at AS createdAt
      FROM business_payroll_payments p JOIN characters c ON c.id = p.employee_character_id
      WHERE p.business_id = ? ORDER BY p.created_at DESC LIMIT 100`).all(businessId)
    : db.prepare(`SELECT p.id, p.employee_character_id AS employeeId, c.display_name AS employeeName,
        p.amount_cents AS amountCents, p.period, p.note, p.created_at AS createdAt
      FROM business_payroll_payments p JOIN characters c ON c.id = p.employee_character_id
      WHERE p.business_id = ? AND p.employee_character_id = ? ORDER BY p.created_at DESC LIMIT 50`)
      .all(businessId, session.character.id);
  return { payments: rows };
});

app.post<{ Params: { businessId: string }; Body: {
  employeeId?: string;
  amountCents?: number;
  period?: string;
  note?: string;
  idempotencyKey?: string;
} }>("/api/businesses/:businessId/payroll", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para pagar la nómina." });
  const businessId = request.params.businessId;
  const employeeId = String(request.body?.employeeId ?? "").trim();
  const amountCents = request.body?.amountCents;
  const period = String(request.body?.period ?? "").trim();
  const note = typeof request.body?.note === "string" ? request.body.note.trim() : "";
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  if (!employeeId || employeeId === session.character.id)
    return reply.code(400).send({ error: "Selecciona un empleado del negocio." });
  if (!Number.isSafeInteger(amountCents) || Number(amountCents) < 1 || Number(amountCents) > 100_000_000)
    return reply.code(400).send({ error: "El salario debe ser un importe válido en centavos." });
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))
    return reply.code(400).send({ error: "Indica el período de nómina con formato AAAA-MM." });
  if (note.length > 120 || suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "Revisa la nota y la clave de idempotencia." });
  const owner = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!owner || owner.role !== "owner")
    return reply.code(403).send({ error: "Solo el propietario puede liquidar la nómina." });
  const employee = db.prepare(`SELECT bm.role, c.display_name FROM business_members bm
    JOIN characters c ON c.id = bm.character_id
    WHERE bm.business_id = ? AND bm.character_id = ? AND bm.status = 'active'`)
    .get(businessId, employeeId) as { role: string; display_name: string } | undefined;
  if (!employee || employee.role === "owner")
    return reply.code(404).send({ error: "El empleado no pertenece al equipo activo de este negocio." });
  const business = db.prepare("SELECT status FROM player_businesses WHERE id = ?")
    .get(businessId) as { status: string } | undefined;
  if (!business || business.status !== "active")
    return reply.code(404).send({ error: "El negocio no está disponible." });

  const idempotencyKey = "business-payroll:" + businessId + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, employee_character_id, amount_cents, period, note FROM business_payroll_payments WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; employee_character_id: string; amount_cents: number; period: string; note: string } | undefined;
  if (previous) {
    if (previous.employee_character_id !== employeeId || previous.amount_cents !== amountCents || previous.period !== period || previous.note !== note)
      return reply.code(409).send({ error: "La clave de nómina ya se utilizó con otros datos." });
    const wallet = ensureWallet(employeeId);
    const businessWallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    return { ok: true, replayed: true, paymentId: previous.id, amountCents, period, employeeBankCents: wallet.bank_cents, businessBalanceCents: businessWallet.balance_cents };
  }
  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes liquidar la nómina mientras viajas." });
  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para liquidar la nómina." });
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character || !isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id))
    return reply.code(503).send({ error: "No hay red móvil disponible. No se ha pagado la nómina." });

  const paymentId = randomUUID();
  const timestamp = now();
  try {
    const pay = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, employee_character_id, amount_cents, period, note FROM business_payroll_payments WHERE idempotency_key = ?")
        .get(idempotencyKey) as { id: string; employee_character_id: string; amount_cents: number; period: string; note: string } | undefined;
      if (duplicate) {
        if (duplicate.employee_character_id !== employeeId || duplicate.amount_cents !== amountCents || duplicate.period !== period || duplicate.note !== note)
          throw new Error("PAYROLL_IDEMPOTENCY_CONFLICT");
        return duplicate.id;
      }
      const debit = db.prepare("UPDATE business_wallets SET balance_cents = balance_cents - ?, updated_at = ? WHERE business_id = ? AND balance_cents >= ?")
        .run(amountCents, timestamp, businessId, amountCents);
      if (debit.changes !== 1) throw new Error("INSUFFICIENT_BUSINESS_FUNDS");
      ensureWallet(employeeId);
      const credit = db.prepare("UPDATE player_wallets SET bank_cents = bank_cents + ?, updated_at = ? WHERE character_id = ?")
        .run(amountCents, timestamp, employeeId);
      if (credit.changes !== 1) throw new Error("EMPLOYEE_WALLET_MISSING");
      db.prepare(`INSERT INTO business_payroll_payments
        (id, idempotency_key, business_id, employee_character_id, amount_cents, period, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(paymentId, idempotencyKey, businessId, employeeId, amountCents, period, note, timestamp);
      db.prepare(`INSERT INTO business_transactions
        (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
        VALUES (?, ?, ?, ?, 'expense', ?, ?, ?)`)
        .run(randomUUID(), "business-payroll-ledger:" + idempotencyKey, businessId, session.character!.id,
          amountCents, "Nómina " + period + " · " + employee.display_name + (note ? " · " + note : ""), timestamp);
      return paymentId;
    });
    const committedId = pay();
    const replayed = committedId !== paymentId;
    const employeeWallet = ensureWallet(employeeId);
    const businessWallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    audit(session.account.id, "business.payroll_paid", { businessId, employeeId, paymentId: committedId, amountCents, period, replayed });
    return reply.code(replayed ? 200 : 201).send({
      ok: true, replayed, paymentId: committedId, employeeId, employeeName: employee.display_name,
      amountCents, period, employeeBankCents: employeeWallet.bank_cents,
      businessBalanceCents: businessWallet.balance_cents, createdAt: timestamp
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_BUSINESS_FUNDS")
      return reply.code(409).send({ error: "La caja empresarial no tiene saldo suficiente para pagar ese salario." });
    if (error instanceof Error && error.message === "PAYROLL_IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de nómina ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo liquidar la nómina. La operación se revirtió." });
  }
});


app.get<{ Params: { businessId: string } }>("/api/businesses/:businessId/operating-costs", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar los costos." });
  const businessId = request.params.businessId;
  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership) return reply.code(403).send({ error: "No perteneces a este negocio." });
  const settings = db.prepare("SELECT daily_cost_cents, next_charge_at, updated_at FROM business_operating_costs WHERE business_id = ?")
    .get(businessId) as { daily_cost_cents: number; next_charge_at: string | null; updated_at: string } | undefined;
  const events = db.prepare("SELECT id, amount_cents AS amountCents, due_at AS dueAt, status, created_at AS createdAt FROM business_operating_cost_events WHERE business_id = ? ORDER BY due_at DESC LIMIT 30")
    .all(businessId);
  return {
    dailyCostCents: settings?.daily_cost_cents ?? 0,
    nextChargeAt: settings?.next_charge_at ?? null,
    updatedAt: settings?.updated_at ?? null,
    events
  };
});

app.post<{ Params: { businessId: string }; Body: { dailyCostCents?: number } }>("/api/businesses/:businessId/operating-costs", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para configurar los costos." });
  const businessId = request.params.businessId;
  const dailyCostCents = request.body?.dailyCostCents;
  if (!Number.isSafeInteger(dailyCostCents) || Number(dailyCostCents) < 0 || Number(dailyCostCents) > 100_000_000)
    return reply.code(400).send({ error: "El costo diario debe estar entre 0 y 1 000 000 CUP." });
  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || membership.role !== "owner")
    return reply.code(403).send({ error: "Solo el propietario puede configurar los costos operativos." });
  const business = db.prepare("SELECT status FROM player_businesses WHERE id = ?")
    .get(businessId) as { status: string } | undefined;
  if (!business || business.status !== "active")
    return reply.code(404).send({ error: "El negocio no está disponible." });
  const timestamp = now();
  const nextChargeAt = dailyCostCents === 0 ? null : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`INSERT INTO business_operating_costs (business_id, daily_cost_cents, next_charge_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(business_id) DO UPDATE SET
      daily_cost_cents = excluded.daily_cost_cents,
      next_charge_at = CASE
        WHEN excluded.daily_cost_cents = 0 THEN NULL
        WHEN business_operating_costs.next_charge_at IS NULL THEN excluded.next_charge_at
        ELSE business_operating_costs.next_charge_at
      END,
      updated_at = excluded.updated_at`)
    .run(businessId, dailyCostCents, nextChargeAt, timestamp);
  audit(session.account.id, "business.operating_costs_configured", { businessId, dailyCostCents });
  const settings = db.prepare("SELECT daily_cost_cents, next_charge_at FROM business_operating_costs WHERE business_id = ?")
    .get(businessId) as { daily_cost_cents: number; next_charge_at: string | null };
  return { ok: true, dailyCostCents: settings.daily_cost_cents, nextChargeAt: settings.next_charge_at, updatedAt: timestamp };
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

app.get("/api/businesses/production/recipes", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar las recetas." });
  return { recipes: PRODUCTION_RECIPES };
});

app.get<{ Params: { businessId: string } }>("/api/businesses/:businessId/production", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para consultar la producción." });
  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'").get(request.params.businessId, session.character.id);
  if (!membership) return reply.code(403).send({ error: "No perteneces a este negocio." });
  const batches = db.prepare("SELECT id, recipe_id AS recipeId, batch_count AS batchCount, output_item_id AS outputItemId, output_quantity AS outputQuantity, status, completes_at AS completesAt, completed_at AS completedAt, created_at AS createdAt FROM business_production_batches WHERE business_id = ? ORDER BY created_at DESC LIMIT 30").all(request.params.businessId);
  return { batches };
});

app.post<{ Params: { businessId: string }; Body: { recipeId?: string; batchCount?: number; idempotencyKey?: string } }>("/api/businesses/:businessId/production", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para producir." });
  const businessId = request.params.businessId;
  const recipeId = String(request.body?.recipeId ?? "").trim();
  const batchCount = request.body?.batchCount;
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  if (suppliedKey.length < 8 || suppliedKey.length > 100) return reply.code(400).send({ error: "La clave de producción no es válida." });
  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'").get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || !["owner", "manager"].includes(membership.role)) return reply.code(403).send({ error: "Solo el propietario o encargado puede iniciar producción." });
  const business = db.prepare("SELECT province_id, locality_id, business_type, sector, status FROM player_businesses WHERE id = ?").get(businessId) as { province_id: string; locality_id: string; business_type: string; sector: string; status: string } | undefined;
  if (!business || business.status !== "active") return reply.code(404).send({ error: "El negocio no está disponible." });
  if (business.business_type !== "local" || business.sector !== "production") return reply.code(409).send({ error: "La producción física requiere un negocio local del sector productivo." });
  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit") return reply.code(409).send({ error: "No puedes operar la fábrica mientras viajas." });
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?").get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character || character.province_id !== business.province_id || character.locality_id !== business.locality_id) return reply.code(409).send({ error: "Debes estar en la localidad del negocio para iniciar producción." });
  const recipe = PRODUCTION_RECIPES.find((item) => item.id === recipeId);
  const outputItem = recipe ? findInventoryItem(recipe.output.itemId) : null;
  if (!recipe || !outputItem || outputItem.category === "documento") return reply.code(400).send({ error: "La receta seleccionada no existe." });
  const idempotencyKey = "business-production:" + businessId + ":" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, recipe_id, batch_count, status, completes_at FROM business_production_batches WHERE idempotency_key = ?").get(idempotencyKey) as { id: string; recipe_id: string; batch_count: number; status: string; completes_at: string } | undefined;
  if (previous) {
    if (previous.recipe_id !== recipeId || previous.batch_count !== batchCount) return reply.code(409).send({ error: "La clave ya se utilizó con otra orden de producción." });
    return { ok: true, replayed: true, batchId: previous.id, recipeId, batchCount, status: previous.status, completesAt: previous.completes_at };
  }
  const plan = calculateProductionPlan(recipe, Number(batchCount), 0, outputItem.stackLimit);
  if (!plan) return reply.code(400).send({ error: "La cantidad de lotes no es válida." });
  const batchId = randomUUID();
  const timestamp = now();
  const completesAt = new Date(Date.now() + plan.durationSeconds * 1000).toISOString();
  try {
    const commitProduction = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, recipe_id, batch_count, status, completes_at FROM business_production_batches WHERE idempotency_key = ?").get(idempotencyKey) as { id: string; recipe_id: string; batch_count: number; status: string; completes_at: string } | undefined;
      if (duplicate) {
        if (duplicate.recipe_id !== recipeId || duplicate.batch_count !== batchCount) throw new Error("PRODUCTION_IDEMPOTENCY_CONFLICT");
        return duplicate;
      }
      for (const input of plan.inputs) {
        const debit = db.prepare("UPDATE business_inventory SET quantity = quantity - ?, updated_at = ? WHERE business_id = ? AND item_id = ? AND quantity >= ?").run(input.quantity, timestamp, businessId, input.itemId, input.quantity);
        if (debit.changes !== 1) throw new Error("PRODUCTION_INPUT_MISSING");
      }
      db.prepare("INSERT INTO business_production_batches (id, idempotency_key, business_id, character_id, recipe_id, batch_count, inputs_json, output_item_id, output_quantity, duration_seconds, status, completes_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?)").run(batchId, idempotencyKey, businessId, session.character!.id, recipeId, plan.batchCount, JSON.stringify(plan.inputs), plan.output.itemId, plan.output.quantity, plan.durationSeconds, completesAt, timestamp);
      return { id: batchId, recipe_id: recipeId, batch_count: plan.batchCount, status: "processing", completes_at: completesAt };
    });
    const result = commitProduction();
    audit(session.account.id, "business.production_started", { businessId, batchId: result.id, recipeId, batchCount: plan.batchCount, completesAt: result.completes_at });
    return reply.code(202).send({ ok: true, replayed: false, batchId: result.id, recipeId, batchCount: plan.batchCount, inputsReserved: plan.inputs, output: plan.output, status: result.status, completesAt: result.completes_at });
  } catch (error) {
    if (error instanceof Error && error.message === "PRODUCTION_INPUT_MISSING") return reply.code(409).send({ error: "Faltan materias primas en el almacén del negocio. No se reservó ningún material." });
    if (error instanceof Error && error.message === "PRODUCTION_IDEMPOTENCY_CONFLICT") return reply.code(409).send({ error: "La clave de producción ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo iniciar la producción." });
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
    mobileNetworkAvailable: isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id),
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
  if (!isCharacterMobileNetworkAvailable(session.character.id, buyerLocation.province_id, buyerLocation.locality_id))
    return reply.code(503).send({ error: "No hay cobertura móvil en tu barrio. No se ha realizado el cobro." });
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
  openingCashCents?: number;
  idempotencyKey?: string;
} }>("/api/businesses/:businessId/cash-shifts/open", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para abrir la caja." });

  const businessId = request.params.businessId;
  const openingCashCents = request.body?.openingCashCents ?? 0;
  const suppliedKey = String(request.body?.idempotencyKey ?? "").trim();
  if (!Number.isSafeInteger(openingCashCents) || Number(openingCashCents) < 0 || Number(openingCashCents) > 100_000_000)
    return reply.code(400).send({ error: "El fondo inicial debe ser un importe válido entre 0 y 1 000 000 CUP." });
  if (suppliedKey.length < 8 || suppliedKey.length > 100)
    return reply.code(400).send({ error: "No se pudo validar la clave de apertura." });

  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || !["owner", "manager", "cashier"].includes(membership.role))
    return reply.code(403).send({ error: "Tu rol no está autorizado para utilizar la caja." });

  const business = db.prepare("SELECT province_id, locality_id, business_type, status FROM player_businesses WHERE id = ?")
    .get(businessId) as { province_id: string; locality_id: string; business_type: string; status: string } | undefined;
  if (!business || business.status !== "active" || business.business_type !== "local")
    return reply.code(404).send({ error: "El negocio local no está disponible." });

  const idempotencyKey = "business-cash-open:" + businessId + ":" + session.character.id + ":" + suppliedKey;
  const previous = db.prepare("SELECT id, opening_cash_cents FROM business_cash_shifts WHERE idempotency_key = ?")
    .get(idempotencyKey) as { id: string; opening_cash_cents: number } | undefined;
  if (previous) {
    if (previous.opening_cash_cents !== openingCashCents)
      return reply.code(409).send({ error: "La clave de apertura ya se utilizó con otro fondo inicial." });
    return { ok: true, replayed: true, shiftId: previous.id, openingCashCents };
  }

  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes abrir la caja mientras viajas." });
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character || character.province_id !== business.province_id || character.locality_id !== business.locality_id)
    return reply.code(409).send({ error: "Debes estar en la localidad del negocio para abrir la caja." });
  if (!isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id))
    return reply.code(503).send({ error: "No hay red móvil disponible para abrir el turno." });
  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para abrir la caja." });

  const active = db.prepare("SELECT id FROM business_cash_shifts WHERE business_id = ? AND employee_character_id = ? AND status = 'open'")
    .get(businessId, session.character.id) as { id: string } | undefined;
  if (active)
    return reply.code(409).send({ error: "Ya tienes un turno de caja abierto en este negocio." });

  const shiftId = randomUUID();
  const openedAt = now();
  try {
    const openShift = db.transaction(() => {
      const duplicate = db.prepare("SELECT id, opening_cash_cents FROM business_cash_shifts WHERE idempotency_key = ?")
        .get(idempotencyKey) as { id: string; opening_cash_cents: number } | undefined;
      if (duplicate) {
        if (duplicate.opening_cash_cents !== openingCashCents) throw new Error("IDEMPOTENCY_CONFLICT");
        return duplicate.id;
      }
      const current = db.prepare("SELECT id FROM business_cash_shifts WHERE business_id = ? AND employee_character_id = ? AND status = 'open'")
        .get(businessId, session.character!.id);
      if (current) throw new Error("CASH_SHIFT_ALREADY_OPEN");
      if (openingCashCents > 0) {
        const debit = db.prepare("UPDATE business_wallets SET balance_cents = balance_cents - ?, updated_at = ? WHERE business_id = ? AND balance_cents >= ?")
          .run(openingCashCents, openedAt, businessId, openingCashCents);
        if (debit.changes !== 1) throw new Error("INSUFFICIENT_BUSINESS_FUNDS");
      }
      db.prepare(`INSERT INTO business_cash_shifts
        (id, idempotency_key, business_id, employee_character_id, opening_cash_cents, status, opened_at)
        VALUES (?, ?, ?, ?, ?, 'open', ?)`)
        .run(shiftId, idempotencyKey, businessId, session.character!.id, openingCashCents, openedAt);
      return shiftId;
    });
    const committedId = openShift();
    const replayed = committedId !== shiftId;
    const wallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    audit(session.account.id, "business.cash_shift_opened", {
      businessId, shiftId: committedId, openingCashCents, replayed
    });
    return reply.code(replayed ? 200 : 201).send({
      ok: true, replayed, shiftId: committedId, openingCashCents,
      balanceCents: wallet.balance_cents, openedAt
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_BUSINESS_FUNDS")
      return reply.code(409).send({ error: "La caja empresarial no tiene fondos suficientes para entregar ese fondo inicial." });
    if (error instanceof Error && error.message === "CASH_SHIFT_ALREADY_OPEN")
      return reply.code(409).send({ error: "Ya tienes un turno de caja abierto en este negocio." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de apertura ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo abrir el turno de caja." });
  }
});

app.post<{ Params: { businessId: string; shiftId: string }; Body: {
  closingCashCents?: number;
} }>("/api/businesses/:businessId/cash-shifts/:shiftId/close", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para cerrar la caja." });

  const { businessId, shiftId } = request.params;
  const closingCashCents = request.body?.closingCashCents;
  if (!Number.isSafeInteger(closingCashCents) || Number(closingCashCents) < 0 || Number(closingCashCents) > 100_000_000)
    return reply.code(400).send({ error: "El efectivo contado debe ser un importe válido entre 0 y 1 000 000 CUP." });

  const membership = db.prepare("SELECT role FROM business_members WHERE business_id = ? AND character_id = ? AND status = 'active'")
    .get(businessId, session.character.id) as { role: string } | undefined;
  if (!membership || !["owner", "manager", "cashier"].includes(membership.role))
    return reply.code(403).send({ error: "Tu rol no está autorizado para cerrar esta caja." });

  const shift = db.prepare("SELECT id, opening_cash_cents, status, closing_cash_cents, cash_sales_cents, expected_cash_cents, difference_cents, closed_at FROM business_cash_shifts WHERE id = ? AND business_id = ? AND employee_character_id = ?")
    .get(shiftId, businessId, session.character.id) as {
      id: string; opening_cash_cents: number; status: string; closing_cash_cents: number | null;
      cash_sales_cents: number; expected_cash_cents: number | null; difference_cents: number | null; closed_at: string | null;
    } | undefined;
  if (!shift) return reply.code(404).send({ error: "No se encontró ese turno de caja." });
  if (shift.status === "closed") {
    if (shift.closing_cash_cents !== closingCashCents)
      return reply.code(409).send({ error: "Este turno ya se cerró con un importe diferente." });
    const wallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    return {
      ok: true, replayed: true, shiftId,
      openingCashCents: shift.opening_cash_cents,
      cashSalesCents: shift.cash_sales_cents,
      expectedCashCents: shift.expected_cash_cents,
      closingCashCents: shift.closing_cash_cents,
      differenceCents: shift.difference_cents,
      balanceCents: wallet.balance_cents,
      closedAt: shift.closed_at
    };
  }

  const business = db.prepare("SELECT province_id, locality_id, business_type, status FROM player_businesses WHERE id = ?")
    .get(businessId) as { province_id: string; locality_id: string; business_type: string; status: string } | undefined;
  if (!business || business.status !== "active" || business.business_type !== "local")
    return reply.code(404).send({ error: "El negocio local no está disponible." });
  const travel = refreshTravel(session.character.id);
  if (travel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes cerrar la caja mientras viajas." });
  const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  if (!character || character.province_id !== business.province_id || character.locality_id !== business.locality_id)
    return reply.code(409).send({ error: "Debes estar en la localidad del negocio para cerrar la caja." });
  if (!isCharacterMobileNetworkAvailable(session.character.id, character.province_id, character.locality_id))
    return reply.code(503).send({ error: "No hay red móvil disponible para cerrar el turno." });
  const phone = updatePhoneBattery(session.character.id);
  if (!phone.is_powered_on || phone.battery_percent <= 0)
    return reply.code(409).send({ error: "Necesitas el teléfono encendido y con batería para cerrar la caja." });

  const closedAt = now();
  try {
    const closeShift = db.transaction(() => {
      const current = db.prepare("SELECT opening_cash_cents, status, closing_cash_cents, cash_sales_cents, expected_cash_cents, difference_cents, closed_at FROM business_cash_shifts WHERE id = ? AND business_id = ? AND employee_character_id = ?")
        .get(shiftId, businessId, session.character!.id) as {
          opening_cash_cents: number; status: string; closing_cash_cents: number | null;
          cash_sales_cents: number; expected_cash_cents: number | null; difference_cents: number | null; closed_at: string | null;
        } | undefined;
      if (!current) throw new Error("CASH_SHIFT_NOT_FOUND");
      if (current.status === "closed") {
        if (current.closing_cash_cents !== closingCashCents) throw new Error("CASH_SHIFT_ALREADY_CLOSED");
        return {
          replayed: true, openingCashCents: current.opening_cash_cents,
          cashSalesCents: current.cash_sales_cents, expectedCashCents: current.expected_cash_cents,
          closingCashCents: current.closing_cash_cents, differenceCents: current.difference_cents,
          closedAt: current.closed_at
        };
      }
      const sales = db.prepare("SELECT COALESCE(SUM(total_price_cents), 0) AS total FROM business_sales WHERE cash_shift_id = ? AND payment_method = 'cash'")
        .get(shiftId) as { total: number };
      const expectedCashCents = current.opening_cash_cents + sales.total;
      db.prepare("UPDATE business_wallets SET balance_cents = balance_cents + ?, updated_at = ? WHERE business_id = ?")
        .run(closingCashCents, closedAt, businessId);
      const differenceCents = Number(closingCashCents) - expectedCashCents;
      const updated = db.prepare(`UPDATE business_cash_shifts
        SET status = 'closed', cash_sales_cents = ?, closing_cash_cents = ?,
          expected_cash_cents = ?, difference_cents = ?, closed_at = ?
        WHERE id = ? AND status = 'open'`)
        .run(sales.total, closingCashCents, expectedCashCents, differenceCents, closedAt, shiftId);
      if (updated.changes !== 1) throw new Error("CASH_SHIFT_ALREADY_CLOSED");
      return {
        replayed: false, openingCashCents: current.opening_cash_cents,
        cashSalesCents: sales.total, expectedCashCents, closingCashCents,
        differenceCents, closedAt
      };
    });
    const result = closeShift();
    const wallet = db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
      .get(businessId) as { balance_cents: number };
    audit(session.account.id, "business.cash_shift_closed", {
      businessId, shiftId, ...result
    });
    return reply.code(200).send({
      ok: true, ...result, shiftId, balanceCents: wallet.balance_cents
    });
  } catch (error) {
    if (error instanceof Error && error.message === "CASH_SHIFT_NOT_FOUND")
      return reply.code(404).send({ error: "No se encontró ese turno de caja." });
    if (error instanceof Error && (error.message === "CASH_SHIFT_ALREADY_CLOSED"))
      return reply.code(409).send({ error: "El turno acaba de cerrarse con otro importe. Actualiza el panel." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo cerrar y conciliar el turno." });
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

  const activeCashShift = db.prepare("SELECT id FROM business_cash_shifts WHERE business_id = ? AND employee_character_id = ? AND status = 'open'")
    .get(businessId, session.character.id) as { id: string } | undefined;
  if (!activeCashShift)
    return reply.code(409).send({ error: "Abre tu turno de caja antes de procesar ventas." });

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
  if (!isCharacterMobileNetworkAvailable(session.character.id, business.province_id, business.locality_id)
    || (paymentMethod === "bank" && !isCharacterMobileNetworkAvailable(buyerId, business.province_id, business.locality_id)))
    return reply.code(503).send({ error: "El vendedor o el cliente no tiene cobertura móvil para procesar esta venta." });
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
      const shiftStillOpen = db.prepare("SELECT id FROM business_cash_shifts WHERE id = ? AND business_id = ? AND employee_character_id = ? AND status = 'open'")
        .get(activeCashShift.id, businessId, session.character!.id);
      if (!shiftStillOpen) throw new Error("CASH_SHIFT_CLOSED");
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

      if (paymentMethod === "bank") {
        db.prepare("UPDATE business_wallets SET balance_cents = balance_cents + ?, updated_at = ? WHERE business_id = ?")
          .run(totalPriceCents, timestamp, businessId);
      }
      db.prepare(`INSERT INTO business_sales
        (id, idempotency_key, business_id, buyer_character_id, item_id, quantity,
          unit_price_cents, total_price_cents, payment_method, created_at, seller_character_id, cash_shift_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(transactionId, idempotencyKey, businessId, buyerId, itemId,
          quantity, product.unit_price_cents, totalPriceCents, paymentMethod, timestamp,
          session.character!.id, activeCashShift.id);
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
    if (!result.replayed) {
      const businessInfo = db.prepare("SELECT name FROM player_businesses WHERE id = ?")
        .get(businessId) as { name: string } | undefined;
      const buyerInfo = db.prepare("SELECT display_name FROM characters WHERE id = ?")
        .get(buyerId) as { display_name: string } | undefined;
      const sellerInfo = db.prepare("SELECT display_name FROM characters WHERE id = ?")
        .get(session.character.id) as { display_name: string } | undefined;
      const businessName = businessInfo?.name ?? "Tu negocio";
      const buyerName = buyerInfo?.display_name ?? "Cliente";
      const sellerName = sellerInfo?.display_name ?? "Empleado";
      const amount = (totalPriceCents / 100).toFixed(2) + " CUP";
      const saleBody = buyerName + " compró " + quantity + " × " + definition.name
        + " por " + amount + ". Cobró: " + sellerName + ".";
      const members = db.prepare(`SELECT character_id FROM business_members
        WHERE business_id = ? AND status = 'active'`).all(businessId) as { character_id: string }[];
      for (const member of members) notifyDeviceEvent(
        member.character_id, "business", "business_sale", "Nueva venta · " + businessName,
        saleBody, "business-sale:" + result.transactionId, timestamp
      );
      notifyDeviceEvent(
        buyerId, "business", "business_purchase", "Compra realizada · " + businessName,
        "Compraste " + quantity + " × " + definition.name + " por " + amount + ".",
        "business-sale-receipt:" + result.transactionId, timestamp
      );
    }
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
    if (error instanceof Error && error.message === "CASH_SHIFT_CLOSED")
      return reply.code(409).send({ error: "Tu turno de caja se cerró. Abre otro turno para seguir cobrando." });
    if (error instanceof Error && error.message === "IDEMPOTENCY_CONFLICT")
      return reply.code(409).send({ error: "La clave de esta venta ya se utilizó con otros datos." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo procesar la venta desde el terminal." });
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
  if (!isCharacterMobileNetworkAvailable(session.character.id, currentCharacter.province_id, currentCharacter.locality_id))
    return reply.code(503).send({ error: "No hay cobertura móvil en tu barrio. La transferencia no se ha enviado." });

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

  processMessageOutbox(session.character.id);
  deliverIncomingMessages(session.character.id);
  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const contacts = db.prepare(`SELECT c.id, c.display_name, p.last_seen,
      (SELECT COUNT(*) FROM player_messages m
        WHERE m.sender_character_id = c.id
          AND m.recipient_character_id = pc.owner_character_id
          AND m.send_status = 'sent'
          AND m.delivered_at IS NOT NULL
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

// MiBarrio: friend requests are available only for citizens already saved in the player's contacts.
app.get("/api/social", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const contacts = db.prepare(`SELECT c.id, c.display_name, p.last_seen,
      EXISTS(
        SELECT 1 FROM player_social_friendships f
        WHERE f.status = 'accepted'
          AND ((f.requester_character_id = ? AND f.target_character_id = c.id)
            OR (f.requester_character_id = c.id AND f.target_character_id = ?))
      ) AS is_friend,
      EXISTS(
        SELECT 1 FROM player_social_friendships f
        WHERE f.requester_character_id = ? AND f.target_character_id = c.id AND f.status = 'pending'
      ) AS request_sent,
      EXISTS(
        SELECT 1 FROM player_social_friendships f
        WHERE f.requester_character_id = c.id AND f.target_character_id = ? AND f.status = 'pending'
      ) AS request_received
    FROM player_contacts pc
    JOIN characters c ON c.id = pc.contact_character_id
    LEFT JOIN player_presence p ON p.character_id = c.id AND p.last_seen >= ?
    WHERE pc.owner_character_id = ?
    ORDER BY c.display_name COLLATE NOCASE`)
    .all(
      session.character.id, session.character.id,
      session.character.id, session.character.id,
      cutoff, session.character.id
    ) as {
      id: string;
      display_name: string;
      last_seen: string | null;
      is_friend: number;
      request_sent: number;
      request_received: number;
    }[];

  const mapped = contacts.map((contact) => ({
    id: contact.id,
    displayName: contact.display_name,
    online: Boolean(contact.last_seen),
    isFriend: Boolean(contact.is_friend),
    requestSent: Boolean(contact.request_sent),
    requestReceived: Boolean(contact.request_received)
  }));

  return {
    contacts: mapped,
    friends: mapped.filter((contact) => contact.isFriend),
    incomingRequests: mapped.filter((contact) => contact.requestReceived),
    outgoingRequests: mapped.filter((contact) => contact.requestSent)
  };
});

app.post<{ Body: { friendCharacterId?: string } }>("/api/social/friends", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const friendId = String(request.body?.friendCharacterId ?? "").trim();
  if (!friendId || friendId === session.character.id)
    return reply.code(400).send({ error: "Selecciona un contacto válido." });

  const savedContact = db.prepare(
    "SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?"
  ).get(session.character.id, friendId);
  if (!savedContact)
    return reply.code(403).send({ error: "Solo puedes agregar como amigo a alguien que ya esté en tu agenda." });

  if (getCommunicationBlock(session.character.id, friendId).blocked)
    return reply.code(403).send({ error: "La comunicación con este ciudadano está restringida." });

  const friend = db.prepare("SELECT display_name FROM characters WHERE id = ?").get(friendId) as
    { display_name: string } | undefined;
  if (!friend) return reply.code(404).send({ error: "No se encontró ese ciudadano." });

  const timestamp = now();
  const reciprocalRequest = db.prepare(`SELECT 1 FROM player_social_friendships
    WHERE requester_character_id = ? AND target_character_id = ? AND status = 'pending'`)
    .get(friendId, session.character.id);

  if (reciprocalRequest) {
    db.prepare(`UPDATE player_social_friendships
      SET status = 'accepted', responded_at = ?
      WHERE requester_character_id = ? AND target_character_id = ? AND status = 'pending'`)
      .run(timestamp, friendId, session.character.id);
    audit(session.account.id, "social.friendship_accepted", { friendCharacterId: friendId });
    return { ok: true, status: "accepted", friend: { id: friendId, displayName: friend.display_name } };
  }

  const existing = db.prepare("SELECT status FROM player_social_friendships WHERE requester_character_id = ? AND target_character_id = ?")
    .get(session.character.id, friendId) as { status: string } | undefined;
  if (existing?.status === "accepted")
    return reply.code(409).send({ error: "Este ciudadano ya es tu amigo en MiBarrio." });
  if (existing?.status === "pending")
    return reply.code(409).send({ error: "Ya enviaste una solicitud a este ciudadano." });

  db.prepare(`INSERT INTO player_social_friendships
    (requester_character_id, target_character_id, status, created_at, responded_at)
    VALUES (?, ?, 'pending', ?, NULL)
    ON CONFLICT(requester_character_id, target_character_id) DO UPDATE SET
      status = 'pending', created_at = excluded.created_at, responded_at = NULL`)
    .run(session.character.id, friendId, timestamp);

  audit(session.account.id, "social.friend_request_sent", { friendCharacterId: friendId });
  return reply.code(201).send({ ok: true, status: "pending", friend: { id: friendId, displayName: friend.display_name } });
});

app.post<{ Params: { friendId: string }; Body: { accepted?: boolean } }>("/api/social/friends/:friendId/respond", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const friendId = request.params.friendId;
  const accepted = request.body?.accepted === true;
  if (accepted && getCommunicationBlock(session.character.id, friendId).blocked)
    return reply.code(403).send({ error: "No puedes aceptar esta amistad mientras la comunicación esté restringida." });
  const pending = db.prepare(`SELECT 1 FROM player_social_friendships
    WHERE requester_character_id = ? AND target_character_id = ? AND status = 'pending'`)
    .get(friendId, session.character.id);
  if (!pending) return reply.code(404).send({ error: "La solicitud ya no está disponible." });

  db.prepare(`UPDATE player_social_friendships SET status = ?, responded_at = ?
    WHERE requester_character_id = ? AND target_character_id = ? AND status = 'pending'`)
    .run(accepted ? "accepted" : "declined", now(), friendId, session.character.id);

  audit(session.account.id, accepted ? "social.friend_request_accepted" : "social.friend_request_declined", {
    friendCharacterId: friendId
  });
  return { ok: true, status: accepted ? "accepted" : "declined" };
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
  const currentNeighborhood = getCharacterResidenceNeighborhood(
    session.character.id, currentCharacter.province_id, currentCharacter.locality_id
  );
  const networkQuality = getTelecomQualitySnapshot(
    currentCharacter.province_id, currentCharacter.locality_id, currentNeighborhood
  );

  // Both sides process their durable outboxes. A weak connection delays sending;
  // a complete outage leaves messages queued until service is restored.
  processMessageOutbox(session.character.id);
  processMessageOutbox(contactId);

  deliverIncomingMessages(session.character.id);
  if (network.mobile_network_available
    && (!networkQuality.cellularNetworkConfigured || Boolean(networkQuality.available))) {
    db.prepare(`UPDATE player_messages
      SET read_at = COALESCE(read_at, ?)
      WHERE sender_character_id = ? AND recipient_character_id = ?
        AND send_status = 'sent' AND delivered_at IS NOT NULL AND read_at IS NULL`)
      .run(now(), contactId, session.character.id);
  }

  const messages = db.prepare(`SELECT id, sender_character_id, recipient_character_id, body,
      sent_at, delivered_at, read_at, send_status, send_delay_ms, send_after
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
      sent_at: string; delivered_at: string | null; read_at: string | null;
      send_status: "queued" | "sending" | "sent"; send_delay_ms: number; send_after: string | null }[];

  return {
    contactId,
    network: {
      available: Boolean(network.mobile_network_available),
      status: networkQuality.status,
      qualityScore: networkQuality.qualityScore,
      downloadMbps: networkQuality.downloadMbps,
      latencyMs: networkQuality.latencyMs,
      powerAffected: networkQuality.powerAffected
    },
    messages: messages.map((message) => {
      const remainingMs = message.send_status === "sending" && message.send_after
        ? Math.max(0, new Date(message.send_after).getTime() - Date.now())
        : 0;
      const status = message.read_at ? "read"
        : message.delivered_at ? "delivered"
          : message.send_status;
      return {
        id: message.id,
        senderId: message.sender_character_id,
        recipientId: message.recipient_character_id,
        text: message.body,
        sentAt: message.sent_at,
        deliveredAt: message.delivered_at,
        readAt: message.read_at,
        sendStatus: message.send_status,
        sendDelayMs: message.send_delay_ms,
        remainingMs,
        status,
        outgoing: message.sender_character_id === session.character?.id
      };
    })
  };
});

app.post<{ Body: {
  recipientId?: string;
  text?: string;
  clientMessageId?: string;
} }>("/api/messages", async (request, reply) => {
  const session = getSession(request.cookies[COOKIE_NAME]);
  if (!session?.character) return reply.code(401).send({ error: "Inicia sesión para continuar." });

  const recipientId = String(request.body?.recipientId ?? "").trim();
  const body = typeof request.body?.text === "string" ? request.body.text.trim() : "";
  const clientMessageId = String(request.body?.clientMessageId ?? randomUUID()).trim();
  if (!recipientId || recipientId === session.character.id)
    return reply.code(400).send({ error: "Selecciona un contacto válido." });
  if (!body || body.length > 500)
    return reply.code(400).send({ error: "El mensaje debe tener entre 1 y 500 caracteres." });
  if (clientMessageId.length < 8 || clientMessageId.length > 100)
    return reply.code(400).send({ error: "No se pudo validar el identificador del mensaje." });

  const isContact = db.prepare("SELECT 1 FROM player_contacts WHERE owner_character_id = ? AND contact_character_id = ?")
    .get(session.character.id, recipientId);
  if (!isContact) return reply.code(403).send({ error: "Agrega este ciudadano a tus contactos antes de escribirle." });
  if (getCommunicationBlock(session.character.id, recipientId).blocked)
    return reply.code(403).send({ error: "La comunicación con este ciudadano está restringida." });

  const senderTravel = refreshTravel(session.character.id);
  if (senderTravel.status === "in_transit")
    return reply.code(409).send({ error: "No puedes enviar mensajes mientras estás viajando." });
  refreshTravel(recipientId);

  const sender = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(session.character.id) as { province_id: string; locality_id: string } | undefined;
  const recipient = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?")
    .get(recipientId) as { province_id: string; locality_id: string } | undefined;
  if (!sender || !recipient) return reply.code(404).send({ error: "No se encontró uno de los personajes." });

  const existing = db.prepare(`SELECT id, recipient_character_id, body, sent_at, delivered_at,
      read_at, send_status, send_delay_ms
    FROM player_messages WHERE sender_character_id = ? AND client_message_id = ?`)
    .get(session.character.id, clientMessageId) as {
      id: string; recipient_character_id: string; body: string; sent_at: string;
      delivered_at: string | null; read_at: string | null;
      send_status: "queued" | "sending" | "sent"; send_delay_ms: number;
    } | undefined;
  if (existing) {
    if (existing.recipient_character_id !== recipientId || existing.body !== body)
      return reply.code(409).send({ error: "Este identificador ya se utilizó con otro mensaje." });
    const status = existing.read_at ? "read"
      : existing.delivered_at ? "delivered" : existing.send_status;
    return {
      ok: true, replayed: true,
      message: {
        id: existing.id, recipientId, text: existing.body, sentAt: existing.sent_at,
        deliveredAt: existing.delivered_at, readAt: existing.read_at,
        sendStatus: existing.send_status, sendDelayMs: existing.send_delay_ms, status
      }
    };
  }

  const rateLimitStart = new Date(Date.now() - 60_000).toISOString();
  const recentMessages = db.prepare("SELECT COUNT(*) AS count FROM player_messages WHERE sender_character_id = ? AND sent_at >= ?")
    .get(session.character.id, rateLimitStart) as { count: number };
  if (recentMessages.count >= 12)
    return reply.code(429).send({ error: "Has enviado demasiados mensajes. Espera un minuto antes de continuar." });

  const senderNetwork = getLocalityInfrastructure(sender.province_id, sender.locality_id);
  const messageId = randomUUID();
  const sentAt = now();
  db.prepare(`INSERT INTO player_messages
    (id, sender_character_id, recipient_character_id, body, sent_at,
      send_status, send_after, send_delay_ms, client_message_id)
    VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?)`)
    .run(
      messageId,
      session.character.id,
      recipientId,
      body,
      sentAt,
      "queued",
      clientMessageId
    );

  if (senderNetwork.mobile_network_available) processMessageOutbox(session.character.id);

  const recipientNetwork = getLocalityInfrastructure(recipient.province_id, recipient.locality_id);
  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const recipientOnline = Boolean(db.prepare("SELECT 1 FROM player_presence WHERE character_id = ? AND last_seen >= ?")
    .get(recipientId, cutoff));
  if (recipientOnline && recipientNetwork.mobile_network_available) deliverIncomingMessages(recipientId);
  const row = db.prepare("SELECT send_status, send_after, send_delay_ms FROM player_messages WHERE id = ?")
    .get(messageId) as { send_status: "queued" | "sending" | "sent"; send_after: string | null; send_delay_ms: number };
  const messageState = db.prepare("SELECT delivered_at, read_at FROM player_messages WHERE id = ?")
    .get(messageId) as { delivered_at: string | null; read_at: string | null };
  const deliveredAt = messageState.delivered_at;

  const status = messageState.read_at ? "read" : deliveredAt ? "delivered" : row.send_status;
  audit(session.account.id, "message.sent", {
    messageId, recipientId, status, sendDelayMs: row.send_delay_ms, clientMessageId
  });
  return {
    ok: true,
    replayed: false,
    message: {
      id: messageId,
      recipientId,
      text: body,
      sentAt,
      deliveredAt,
      sendStatus: row.send_status,
      sendDelayMs: row.send_delay_ms,
      status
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

registerFleetRoutes({
  app, db, getSession, refreshTravel, cookieName: COOKIE_NAME, now, audit,
  isWorldAdmin, getTravelDurationSeconds, getPublicEnterpriseOperation,
  consumePublicEnterpriseFuelReserve, syncLocalityPowerState
});


app.post<{ Body: {
  provinceId?: string; localityId?: string; neighborhood?: string;
  storageCapacityM3?: number; storedVolumeM3?: number; localSourceCapacityM3PerDay?: number;
  dailyDemandM3?: number; pumpPowerKw?: number; backupPowerKw?: number;
  energyKwhPerM3?: number; leakageFactorPercent?: number; distributionPriority?: number; notes?: string;
} }>("/api/admin/water/sector-equipment", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de equipos de agua no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const b = request.body ?? {};
  const provinceId = String(b.provinceId ?? "").trim();
  const localityId = String(b.localityId ?? "").trim();
  const neighborhood = String(b.neighborhood ?? "").trim().replace(/\s+/g, " ");
  const numbers = [
    b.storageCapacityM3, b.storedVolumeM3 ?? 0, b.localSourceCapacityM3PerDay ?? 0,
    b.dailyDemandM3 ?? 0, b.pumpPowerKw ?? 0, b.backupPowerKw ?? 0,
    b.energyKwhPerM3 ?? 1, b.leakageFactorPercent ?? 0
  ];
  const existingEquipmentPriority = db.prepare(`SELECT distribution_priority
    FROM locality_water_sector_equipment
    WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
    .get(provinceId, localityId, neighborhood) as { distribution_priority: number } | undefined;
  const distributionPriority = b.distributionPriority ?? existingEquipmentPriority?.distribution_priority ?? 0;
  if (numbers.some((v) => !Number.isFinite(v) || Number(v) < 0)
    || Number(b.energyKwhPerM3 ?? 1) <= 0
    || Number(b.leakageFactorPercent ?? 0) > 100
    || !Number.isSafeInteger(distributionPriority) || Number(distributionPriority) < 0 || Number(distributionPriority) > 100
    || Number(b.storedVolumeM3 ?? 0) > Number(b.storageCapacityM3 ?? 0))
    return reply.code(400).send({ error: "Los parámetros del depósito o la estación de bombeo no son válidos." });
  if (neighborhood.length < 2 || neighborhood.length > 50)
    return reply.code(400).send({ error: "Indica un barrio o reparto válido." });
  const sector = db.prepare(`SELECT 1 FROM locality_water_sectors
    WHERE province_id = ? AND locality_id = ? AND neighborhood = ? COLLATE NOCASE`)
    .get(provinceId, localityId, neighborhood);
  if (!sector) return reply.code(409).send({ error: "Configura primero el sector de agua del barrio." });
  const timestamp = now();
  db.prepare(`INSERT INTO locality_water_sector_equipment
    (province_id, locality_id, neighborhood, storage_capacity_m3, stored_volume_m3,
     local_source_capacity_m3_day, daily_demand_m3, pump_power_kw, backup_power_kw,
     energy_kwh_per_m3, leakage_factor_percent, distribution_priority, last_settled_at, updated_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(province_id, locality_id, neighborhood) DO UPDATE SET
      storage_capacity_m3 = excluded.storage_capacity_m3,
      stored_volume_m3 = MIN(locality_water_sector_equipment.stored_volume_m3, excluded.storage_capacity_m3),
      local_source_capacity_m3_day = excluded.local_source_capacity_m3_day,
      daily_demand_m3 = excluded.daily_demand_m3,
      pump_power_kw = excluded.pump_power_kw,
      backup_power_kw = excluded.backup_power_kw,
      energy_kwh_per_m3 = excluded.energy_kwh_per_m3,
      leakage_factor_percent = excluded.leakage_factor_percent,
      distribution_priority = excluded.distribution_priority,
      last_settled_at = excluded.last_settled_at,
      updated_at = excluded.updated_at,
      notes = excluded.notes`)
    .run(provinceId, localityId, neighborhood, Number(b.storageCapacityM3),
      Number(b.storedVolumeM3 ?? 0), Number(b.localSourceCapacityM3PerDay ?? 0),
      Number(b.dailyDemandM3 ?? 0), Number(b.pumpPowerKw ?? 0), Number(b.backupPowerKw ?? 0),
      Number(b.energyKwhPerM3 ?? 1), Number(b.leakageFactorPercent ?? 0),
      Number(distributionPriority), timestamp, timestamp, String(b.notes ?? "").trim().slice(0, 240));
  audit(null, "water.sector_equipment_configured", { provinceId, localityId, neighborhood });
  return { ok: true, updatedAt: timestamp };
});

app.get<{ Querystring: { provinceId?: string; localityId?: string } }>(
  "/api/admin/water/sector-equipment", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Gestión de equipos de agua no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const provinceId = String(request.query.provinceId ?? "").trim();
    const localityId = String(request.query.localityId ?? "").trim();
    if (!provinceId || !localityId)
      return reply.code(400).send({ error: "Indica provincia y localidad." });
    const base = getLocalityWaterSnapshot(provinceId, localityId);
    if (!base.configured)
      return reply.code(409).send({ error: "Configura primero el acueducto principal." });
    const allocations = settleWaterLocalityDistribution(provinceId, localityId, base);
    const electricity = getLocalityInfrastructure(provinceId, localityId);
    const rows = db.prepare(`SELECT e.*, s.pipe_condition_percent, s.valve_open
      FROM locality_water_sector_equipment e
      JOIN locality_water_sectors s
        ON s.province_id = e.province_id AND s.locality_id = e.locality_id
        AND s.neighborhood = e.neighborhood COLLATE NOCASE
      WHERE e.province_id = ? AND e.locality_id = ? ORDER BY e.neighborhood COLLATE NOCASE`)
      .all(provinceId, localityId) as {
        neighborhood: string; storage_capacity_m3: number; stored_volume_m3: number;
        local_source_capacity_m3_day: number; daily_demand_m3: number;
        pump_power_kw: number; backup_power_kw: number; energy_kwh_per_m3: number;
        leakage_factor_percent: number; distribution_priority: number; last_settled_at: string; notes: string;
        pipe_condition_percent: number; valve_open: number;
      }[];
    const timestamp = now();
    const results = rows.map((row) => {
      const allocation = allocations[row.neighborhood.toLocaleLowerCase("es")];
      const state = (allocation?.equipmentState as ReturnType<typeof advanceWaterSectorNetwork> | undefined)
        ?? advanceWaterSectorNetwork({
          storageCapacityM3: row.storage_capacity_m3,
          storedVolumeM3: row.stored_volume_m3,
          mainNetworkSupplyM3: 0,
          localSourceCapacityM3PerDay: row.local_source_capacity_m3_day,
          dailyDemandM3: row.daily_demand_m3,
          pumpPowerKw: row.pump_power_kw,
          backupPowerKw: row.backup_power_kw,
          energyKwhPerM3: row.energy_kwh_per_m3,
          pipeConditionPercent: row.pipe_condition_percent,
          leakageFactorPercent: row.leakage_factor_percent,
          electricityAvailable: Boolean(electricity.electricity_available),
          valveOpen: Boolean(row.valve_open),
          elapsedHours: 0
        });
      return {
        neighborhood: row.neighborhood,
        ...state,
        mainNetworkSupplyM3: allocation?.mainNetworkSupplyM3 ?? 0,
        sourceUsedM3: allocation?.sourceUsedM3 ?? 0,
        networkLostM3: allocation?.networkLostM3 ?? 0,
        networkPaths: allocation?.networkPaths ?? [],
        distributionPriority: row.distribution_priority,
        dailyDemandM3: row.daily_demand_m3,
        storageCapacityM3: row.storage_capacity_m3,
        notes: row.notes
      };
    });
    const distribution = db.prepare(`SELECT source_available_m3, source_used_m3,
        delivered_m3, lost_m3, total_demand_m3, total_delivered_m3,
        total_unmet_m3, interval_hours, last_settled_at
      FROM locality_water_distribution_settlements
      WHERE province_id = ? AND locality_id = ?`)
      .get(provinceId, localityId) as {
        source_available_m3: number; source_used_m3: number; delivered_m3: number;
        lost_m3: number; total_demand_m3: number; total_delivered_m3: number;
        total_unmet_m3: number; interval_hours: number; last_settled_at: string;
      } | undefined;
    const mainReservoir = db.prepare(`SELECT stored_volume_m3, storage_capacity_m3
      FROM locality_water_infrastructure WHERE province_id = ? AND locality_id = ?`)
      .get(provinceId, localityId) as {
        stored_volume_m3: number; storage_capacity_m3: number;
      } | undefined;
    return {
      ok: true, provinceId, localityId, sectors: results,
      distribution: distribution ? {
        sourceAvailableM3: distribution.source_available_m3,
        sourceUsedM3: distribution.source_used_m3,
        sourceRemainingM3: Math.max(0, distribution.source_available_m3 - distribution.source_used_m3),
        pipeDeliveredM3: distribution.delivered_m3,
        pipeLossM3: distribution.lost_m3,
        totalDemandM3: distribution.total_demand_m3,
        totalDeliveredM3: distribution.total_delivered_m3,
        totalUnmetM3: distribution.total_unmet_m3,
        intervalHours: distribution.interval_hours,
        settledAt: distribution.last_settled_at
      } : null,
      mainReservoir: mainReservoir ? {
        storedVolumeM3: mainReservoir.stored_volume_m3,
        capacityM3: mainReservoir.storage_capacity_m3
      } : null,
      updatedAt: timestamp
    };
  }
);


app.post<{ Body: {
  id?: string; provinceId?: string; localityId?: string; segmentName?: string;
  fromNode?: string; toNode?: string; capacityM3PerHour?: number;
  conditionPercent?: number; leakagePercent?: number; valveOpen?: boolean;
  active?: boolean; notes?: string;
} }>("/api/admin/water/pipe-segments", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN) return reply.code(404).send({ error: "Gestión de tuberías no habilitada." });
  if (!isWorldAdmin(request)) return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const b = request.body ?? {};
  const provinceId = String(b.provinceId ?? "").trim();
  const localityId = String(b.localityId ?? "").trim();
  const segmentName = String(b.segmentName ?? "").trim().slice(0, 80);
  const fromNode = String(b.fromNode ?? "").trim().slice(0, 100);
  const toNode = String(b.toNode ?? "").trim().slice(0, 100);
  const capacity = Number(b.capacityM3PerHour ?? 0);
  const condition = Number(b.conditionPercent ?? 100);
  const leakage = Number(b.leakagePercent ?? 0);
  if (!provinceId || !localityId || segmentName.length < 2 || !fromNode || !toNode || fromNode === toNode
    || ![capacity, condition, leakage].every(Number.isFinite) || capacity < 0
    || condition < 0 || condition > 100 || leakage < 0 || leakage > 100)
    return reply.code(400).send({ error: "Los datos del tramo no son válidos." });
  const id = String(b.id ?? randomUUID()).trim();
  const timestamp = now();
  db.prepare(`INSERT INTO locality_water_pipe_segments
    (id, province_id, locality_id, segment_name, from_node, to_node,
     capacity_m3_hour, condition_percent, leakage_percent, valve_open, active, updated_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET segment_name=excluded.segment_name,
      from_node=excluded.from_node, to_node=excluded.to_node,
      capacity_m3_hour=excluded.capacity_m3_hour, condition_percent=excluded.condition_percent,
      leakage_percent=excluded.leakage_percent, valve_open=excluded.valve_open,
      active=excluded.active, updated_at=excluded.updated_at, notes=excluded.notes`)
    .run(id, provinceId, localityId, segmentName, fromNode, toNode, capacity, condition, leakage,
      b.valveOpen === false ? 0 : 1, b.active === false ? 0 : 1, timestamp,
      String(b.notes ?? "").trim().slice(0, 240));
  audit(null, "water.pipe_segment_saved", { id, provinceId, localityId, fromNode, toNode });
  return reply.code(200).send({ ok: true, id, updatedAt: timestamp });
});

app.get<{ Querystring: { provinceId?: string; localityId?: string } }>(
  "/api/admin/water/pipe-segments", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN) return reply.code(404).send({ error: "Gestión de tuberías no habilitada." });
    if (!isWorldAdmin(request)) return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const provinceId = String(request.query.provinceId ?? "").trim();
    const localityId = String(request.query.localityId ?? "").trim();
    if (!provinceId || !localityId) return reply.code(400).send({ error: "Indica provincia y localidad." });
    const segments = db.prepare(`SELECT id, segment_name AS segmentName, from_node AS fromNode,
      to_node AS toNode, capacity_m3_hour AS capacityM3PerHour,
      condition_percent AS conditionPercent, leakage_percent AS leakagePercent,
      valve_open AS valveOpen, active, updated_at AS updatedAt, notes
      FROM locality_water_pipe_segments WHERE province_id = ? AND locality_id = ?
      ORDER BY segment_name COLLATE NOCASE`).all(provinceId, localityId);
    return { ok: true, provinceId, localityId, segments };
  }
);

app.post<{ Body: {
  id?: string; provinceId?: string; localityId?: string; siteName?: string;
  capacityMbps?: number; subscriberCapacity?: number; powerConsumptionKw?: number;
  batteryCapacityKwh?: number; initialBatteryKwh?: number; batteryChargeKw?: number;
  active?: boolean; notes?: string;
} }>("/api/admin/mobile-network/site", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Gestión de antenas no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const b = request.body ?? {};
  const provinceId = String(b.provinceId ?? "").trim();
  const localityId = String(b.localityId ?? "").trim();
  const siteName = String(b.siteName ?? "").trim().slice(0, 80);
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  if (siteName.length < 3 || /[<>\u0000-\u001f]/.test(siteName))
    return reply.code(400).send({ error: "El nombre de la antena debe tener entre 3 y 80 caracteres." });
  const capacityMbps = b.capacityMbps;
  const subscriberCapacity = b.subscriberCapacity;
  const powerConsumptionKw = b.powerConsumptionKw;
  const batteryCapacityKwh = b.batteryCapacityKwh;
  const batteryChargeKw = b.batteryChargeKw ?? 0;
  const numeric = [capacityMbps, subscriberCapacity, powerConsumptionKw, batteryCapacityKwh, batteryChargeKw];
  if (numeric.some(value => !Number.isFinite(value) || Number(value) < 0)
    || Number(capacityMbps) <= 0 || Number(subscriberCapacity) <= 0
    || Number(powerConsumptionKw) <= 0
    || Number(capacityMbps) > 100_000 || Number(subscriberCapacity) > 10_000_000
    || !Number.isSafeInteger(subscriberCapacity)
    || Number(powerConsumptionKw) > 100_000 || Number(batteryCapacityKwh) > 1_000_000
    || Number(batteryChargeKw) > 100_000
    || (b.initialBatteryKwh !== undefined
      && (!Number.isFinite(b.initialBatteryKwh) || Number(b.initialBatteryKwh) < 0
        || Number(b.initialBatteryKwh) > Number(batteryCapacityKwh))))
    return reply.code(400).send({ error: "La capacidad, consumo o batería de la antena no son válidos." });

  settleLocalityMobileNetworkSites(provinceId, localityId);
  const existingByName = db.prepare(`SELECT id, battery_remaining_kwh, active
    FROM locality_mobile_network_sites
    WHERE province_id = ? AND locality_id = ? AND site_name = ? COLLATE NOCASE`)
    .get(provinceId, localityId, siteName) as {
      id: string; battery_remaining_kwh: number; active: number;
    } | undefined;
  const id = String(b.id ?? existingByName?.id ?? randomUUID()).trim();
  if (!id || id.length > 100)
    return reply.code(400).send({ error: "El identificador de antena no es válido." });
  const existingById = db.prepare("SELECT province_id, locality_id, battery_remaining_kwh, active FROM locality_mobile_network_sites WHERE id = ?")
    .get(id) as { province_id: string; locality_id: string; battery_remaining_kwh: number; active: number } | undefined;
  if (existingById && (existingById.province_id !== provinceId || existingById.locality_id !== localityId))
    return reply.code(409).send({ error: "Ese identificador ya pertenece a otra localidad." });
  if (existingByName && existingByName.id !== id)
    return reply.code(409).send({ error: "Ya existe una antena con ese nombre en la localidad." });
  const initialBattery = b.initialBatteryKwh === undefined
    ? Math.min(Number(batteryCapacityKwh), existingById?.battery_remaining_kwh ?? Number(batteryCapacityKwh))
    : Number(b.initialBatteryKwh);
  const active = b.active ?? (existingByName ? Boolean(existingByName.active) : existingById ? Boolean(existingById.active) : true);
  if (typeof active !== "boolean")
    return reply.code(400).send({ error: "active debe ser booleano." });
  const timestamp = now();
  db.prepare(`INSERT INTO locality_mobile_network_sites
    (id, province_id, locality_id, site_name, capacity_mbps, subscriber_capacity,
     power_consumption_kw, battery_capacity_kwh, battery_remaining_kwh,
     battery_charge_kw, active, last_settled_at, updated_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      site_name = excluded.site_name,
      capacity_mbps = excluded.capacity_mbps,
      subscriber_capacity = excluded.subscriber_capacity,
      power_consumption_kw = excluded.power_consumption_kw,
      battery_capacity_kwh = excluded.battery_capacity_kwh,
      battery_remaining_kwh = excluded.battery_remaining_kwh,
      battery_charge_kw = excluded.battery_charge_kw,
      active = excluded.active,
      last_settled_at = excluded.last_settled_at,
      updated_at = excluded.updated_at,
      notes = excluded.notes`)
    .run(id, provinceId, localityId, siteName, Number(capacityMbps), Number(subscriberCapacity),
      Number(powerConsumptionKw), Number(batteryCapacityKwh), initialBattery,
      Number(batteryChargeKw), active ? 1 : 0, timestamp, timestamp,
      String(b.notes ?? "").trim().slice(0, 240));
  audit(null, "mobile_network.site_configured", { id, provinceId, localityId, siteName, active });
  return { ok: true, siteId: id, batteryRemainingKwh: initialBattery, updatedAt: timestamp };
});

app.post<{ Body: {
  provinceId?: string; localityId?: string; siteId?: string; neighborhood?: string;
  signalPercent?: number; backgroundUsers?: number; backgroundTrafficMbps?: number; notes?: string;
} }>("/api/admin/mobile-network/coverage", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Configuración de cobertura móvil no habilitada." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const b = request.body ?? {};
  const provinceId = String(b.provinceId ?? "").trim();
  const localityId = String(b.localityId ?? "").trim();
  const siteId = String(b.siteId ?? "").trim();
  const neighborhood = String(b.neighborhood ?? "").trim().replace(/\s+/g, " ");
  const signalPercent = b.signalPercent ?? 100;
  const backgroundUsers = b.backgroundUsers ?? 0;
  const backgroundTrafficMbps = b.backgroundTrafficMbps ?? 0;
  const { findLocality } = await import("./world-data.js");
  if (!findLocality(provinceId, localityId))
    return reply.code(400).send({ error: "La provincia o localidad indicada no existe." });
  if (!siteId || neighborhood.length < 2 || neighborhood.length > 50)
    return reply.code(400).send({ error: "Indica la antena y un barrio válido." });
  if (!Number.isFinite(signalPercent) || Number(signalPercent) < 0 || Number(signalPercent) > 100
    || !Number.isSafeInteger(backgroundUsers) || Number(backgroundUsers) < 0 || Number(backgroundUsers) > 10_000_000
    || !Number.isFinite(backgroundTrafficMbps) || Number(backgroundTrafficMbps) < 0 || Number(backgroundTrafficMbps) > 1_000_000)
    return reply.code(400).send({ error: "Los parámetros de señal, usuarios o tráfico no son válidos." });
  const site = db.prepare(`SELECT 1 FROM locality_mobile_network_sites
    WHERE id = ? AND province_id = ? AND locality_id = ?`)
    .get(siteId, provinceId, localityId);
  if (!site) return reply.code(404).send({ error: "La antena no existe en esa localidad." });
  const timestamp = now();
  db.prepare(`INSERT INTO locality_mobile_network_site_coverage
    (site_id, neighborhood, signal_percent, background_users, background_traffic_mbps, updated_at, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(site_id, neighborhood) DO UPDATE SET
      signal_percent = excluded.signal_percent,
      background_users = excluded.background_users,
      background_traffic_mbps = excluded.background_traffic_mbps,
      updated_at = excluded.updated_at,
      notes = excluded.notes`)
    .run(siteId, neighborhood, Number(signalPercent), Number(backgroundUsers),
      Number(backgroundTrafficMbps), timestamp, String(b.notes ?? "").trim().slice(0, 240));
  audit(null, "mobile_network.coverage_configured", {
    provinceId, localityId, siteId, neighborhood, signalPercent, backgroundUsers
  });
  return { ok: true, siteId, neighborhood, updatedAt: timestamp };
});

app.post<{ Body: {
  provinceId?: string; localityId?: string; siteId?: string;
  failureType?: "equipment_failure" | "power_system_failure" | "backhaul_failure";
  severity?: "minor" | "major" | "critical"; reason?: string; requiredWork?: number;
} }>("/api/admin/mobile-network/site-failure", async (request, reply) => {
  if (!process.env.WORLD_ADMIN_TOKEN)
    return reply.code(404).send({ error: "Registro de averías de antenas no habilitado." });
  if (!isWorldAdmin(request))
    return reply.code(401).send({ error: "Credencial administrativa inválida." });
  const b = request.body ?? {};
  const provinceId = String(b.provinceId ?? "").trim();
  const localityId = String(b.localityId ?? "").trim();
  const siteId = String(b.siteId ?? "").trim();
  const failureType = b.failureType ?? "equipment_failure";
  const severity = b.severity ?? "major";
  const reason = String(b.reason ?? "").trim().slice(0, 240);
  const defaults = { minor: 2, major: 4, critical: 6 };
  const requiredWork = b.requiredWork ?? defaults[severity];
  if (!["equipment_failure","power_system_failure","backhaul_failure"].includes(failureType)
    || !["minor","major","critical"].includes(severity)
    || !Number.isSafeInteger(requiredWork) || Number(requiredWork) < 1 || Number(requiredWork) > 100)
    return reply.code(400).send({ error: "El tipo, severidad o trabajo requerido no son válidos." });
  const site = db.prepare(`SELECT id, site_name, active FROM locality_mobile_network_sites
    WHERE id = ? AND province_id = ? AND locality_id = ?`)
    .get(siteId, provinceId, localityId) as { id: string; site_name: string; active: number } | undefined;
  if (!site) return reply.code(404).send({ error: "La antena no existe en esa localidad." });
  if (!site.active) return reply.code(409).send({ error: "La antena ya está deshabilitada." });
  const coverage = db.prepare(`SELECT DISTINCT neighborhood
    FROM locality_mobile_network_site_coverage WHERE site_id = ?
    ORDER BY neighborhood COLLATE NOCASE`)
    .all(siteId) as { neighborhood: string }[];
  if (!coverage.length)
    return reply.code(409).send({ error: "Configura primero los barrios cubiertos por esta antena." });

  // Account for cell-site energy up to the fault moment and snapshot which
  // neighborhoods actually had service before the failure.
  const sitePowerStates = settleLocalityMobileNetworkSites(provinceId, localityId);
  const coverageBeforeFailure = new Map(coverage.map(item => [
    item.neighborhood,
    Boolean(getMobileNeighborhoodQuality(provinceId, localityId, item.neighborhood, sitePowerStates)?.available)
  ]));
  const timestamp = now();
  const incidentId = randomUUID();
  const orderId = randomUUID();
  const priority = severity === "critical" ? "emergency" : severity === "major" ? "high" : "normal";
  const required = Number(requiredWork);
  const description = reason || "Avería de antena: " + failureType;
  try {
    db.transaction(() => {
      const current = db.prepare(`SELECT active FROM locality_mobile_network_sites
        WHERE id = ? AND province_id = ? AND locality_id = ?`)
        .get(siteId, provinceId, localityId) as { active: number } | undefined;
      if (!current || !current.active) throw new Error("SITE_NOT_ACTIVE");
      if (db.prepare("SELECT 1 FROM locality_mobile_network_site_incidents WHERE site_id = ? AND status = 'open'")
        .get(siteId)) throw new Error("SITE_INCIDENT_OPEN");
      db.prepare("UPDATE locality_mobile_network_sites SET active = 0, last_settled_at = ?, updated_at = ? WHERE id = ?")
        .run(timestamp, timestamp, siteId);
      db.prepare(`INSERT INTO locality_mobile_network_site_incidents
        (id, site_id, province_id, locality_id, failure_type, severity, reason,
         previous_active, affected_neighborhoods_json, required_work, status,
         maintenance_order_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 'open', ?, ?)`)
        .run(incidentId, siteId, provinceId, localityId, failureType, severity,
          description, current.active, required, orderId, timestamp);
      db.prepare(`INSERT INTO public_enterprise_maintenance_orders
        (id, company_id, province_id, locality_id, job_id, title, description, priority,
         required_work, fuel_units_per_work, spare_parts_units_per_work,
         status, created_at, mobile_network_site_incident_id)
        VALUES (?, 'telecomunicaciones', ?, ?, 'tecnico-telecom', ?, ?, ?, ?, ?, ?, 'open', ?, ?)`)
        .run(orderId, provinceId, localityId,
          "Reparación de antena " + site.site_name, description, priority, required,
          severity === "critical" ? 2 : 1,
          failureType === "backhaul_failure" ? 2 : 1,
          timestamp, incidentId);
    }).immediate();
  } catch (error) {
    if (error instanceof Error && error.message === "SITE_NOT_ACTIVE")
      return reply.code(409).send({ error: "La antena dejó de estar operativa antes de registrar la avería." });
    if (error instanceof Error && error.message === "SITE_INCIDENT_OPEN")
      return reply.code(409).send({ error: "La antena ya tiene una avería pendiente de reparación." });
    request.log.error(error);
    return reply.code(409).send({ error: "No se pudo registrar la avería ni crear la orden de reparación." });
  }

  const infrastructure = getLocalityInfrastructure(provinceId, localityId);
  const affectedNeighborhoods = infrastructure.mobile_network_available
    ? coverage.map(item => item.neighborhood).filter(neighborhood =>
        coverageBeforeFailure.get(neighborhood) === true
        && !getMobileNeighborhoodQuality(provinceId, localityId, neighborhood)?.available)
    : [];
  db.prepare("UPDATE locality_mobile_network_site_incidents SET affected_neighborhoods_json = ? WHERE id = ?")
    .run(JSON.stringify(affectedNeighborhoods), incidentId);
  notifyMobileNetworkSiteIncidentCharacters(incidentId, "outage", description, timestamp);
  syncPublicEnterpriseOperations(provinceId, localityId);
  audit(null, "mobile_network.site_failure", {
    incidentId, orderId, siteId, provinceId, localityId, failureType, severity, affectedNeighborhoods
  });
  return reply.code(201).send({
    ok: true, incidentId, orderId, siteId, status: "open",
    affectedNeighborhoods, requiredWork: required, createdAt: timestamp
  });
});

app.get<{ Querystring: { provinceId?: string; localityId?: string } }>(
  "/api/admin/mobile-network/sites", async (request, reply) => {
    if (!process.env.WORLD_ADMIN_TOKEN)
      return reply.code(404).send({ error: "Consulta de antenas no habilitada." });
    if (!isWorldAdmin(request))
      return reply.code(401).send({ error: "Credencial administrativa inválida." });
    const provinceId = String(request.query.provinceId ?? "").trim();
    const localityId = String(request.query.localityId ?? "").trim();
    if (!provinceId || !localityId)
      return reply.code(400).send({ error: "Indica provincia y localidad." });
    const states = settleLocalityMobileNetworkSites(provinceId, localityId);
    const sites = db.prepare(`SELECT * FROM locality_mobile_network_sites
      WHERE province_id = ? AND locality_id = ? ORDER BY site_name COLLATE NOCASE`)
      .all(provinceId, localityId) as MobileSiteRow[];
    const coverage = db.prepare(`SELECT site_id, neighborhood, signal_percent,
        background_users, background_traffic_mbps, updated_at, notes
      FROM locality_mobile_network_site_coverage c
      JOIN locality_mobile_network_sites s ON s.id = c.site_id
      WHERE s.province_id = ? AND s.locality_id = ?
      ORDER BY c.neighborhood COLLATE NOCASE, s.site_name COLLATE NOCASE`)
      .all(provinceId, localityId);
    const incidents = db.prepare(`SELECT i.id, i.site_id, s.site_name, i.failure_type,
        i.severity, i.reason, i.affected_neighborhoods_json, i.required_work,
        i.status, i.maintenance_order_id, o.completed_work, o.status AS order_status,
        i.created_at, i.resolved_at
      FROM locality_mobile_network_site_incidents i
      JOIN locality_mobile_network_sites s ON s.id = i.site_id
      LEFT JOIN public_enterprise_maintenance_orders o ON o.id = i.maintenance_order_id
      WHERE i.province_id = ? AND i.locality_id = ?
      ORDER BY i.created_at DESC LIMIT 50`)
      .all(provinceId, localityId);
    return {
      ok: true, provinceId, localityId,
      sites: sites.map(site => ({
        id: site.id, name: site.site_name, capacityMbps: site.capacity_mbps,
        subscriberCapacity: site.subscriber_capacity, powerConsumptionKw: site.power_consumption_kw,
        batteryCapacityKwh: site.battery_capacity_kwh,
        batteryRemainingKwh: site.battery_remaining_kwh,
        batteryChargeKw: site.battery_charge_kw,
        configuredActive: Boolean(site.active),
        powerState: states.get(site.id) ?? null,
        updatedAt: site.updated_at, notes: site.notes
      })),
      coverage,
      incidents,
      updatedAt: now()
    };
  }
);

app.setNotFoundHandler((request, reply) => {
  if (request.url.startsWith("/api/")) return reply.code(404).send({ error: "Ruta API inexistente." });
  return reply.code(404).type("text/plain").send("No encontrado");
});

function runBusinessProductionCycle() {
  const timestamp = now();
  const due = db.prepare("SELECT id, business_id, output_item_id, output_quantity FROM business_production_batches WHERE status IN ('processing', 'waiting_capacity') AND completes_at <= ? ORDER BY completes_at LIMIT 100").all(timestamp) as { id: string; business_id: string; output_item_id: string; output_quantity: number }[];
  for (const batch of due) {
    const item = findInventoryItem(batch.output_item_id);
    if (!item || item.category === "documento") continue;
    const settle = db.transaction(() => {
      const current = db.prepare("SELECT quantity FROM business_inventory WHERE business_id = ? AND item_id = ?").get(batch.business_id, batch.output_item_id) as { quantity: number } | undefined;
      const currentQuantity = current?.quantity ?? 0;
      if (currentQuantity + batch.output_quantity > item.stackLimit) {
        db.prepare("UPDATE business_production_batches SET status = 'waiting_capacity' WHERE id = ? AND status IN ('processing', 'waiting_capacity')").run(batch.id);
        return false;
      }
      db.prepare("INSERT INTO business_inventory (business_id, item_id, quantity, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(business_id, item_id) DO UPDATE SET quantity = business_inventory.quantity + excluded.quantity, updated_at = excluded.updated_at").run(batch.business_id, batch.output_item_id, batch.output_quantity, timestamp);
      db.prepare("UPDATE business_production_batches SET status = 'completed', completed_at = ? WHERE id = ? AND status IN ('processing', 'waiting_capacity')").run(timestamp, batch.id);
      return true;
    });
    settle();
  }
}


function runBusinessOperatingCostCycle() {
  const timestamp = now();
  const due = db.prepare(`SELECT business_id, daily_cost_cents, next_charge_at
    FROM business_operating_costs
    WHERE daily_cost_cents > 0 AND next_charge_at IS NOT NULL AND next_charge_at <= ?
    ORDER BY next_charge_at LIMIT 100`).all(timestamp) as {
      business_id: string; daily_cost_cents: number; next_charge_at: string;
    }[];
  for (const setting of due) {
    let dueAt = setting.next_charge_at;
    for (let catchup = 0; catchup < 30 && dueAt <= timestamp; catchup++) {
      const eventKey = "business-operating-cost:" + setting.business_id + ":" + dueAt;
      const eventId = randomUUID();
      const chargedAt = now();
      const settle = db.transaction(() => {
        const duplicate = db.prepare("SELECT id FROM business_operating_cost_events WHERE idempotency_key = ?")
          .get(eventKey) as { id: string } | undefined;
        if (duplicate) return;
        const debit = db.prepare("UPDATE business_wallets SET balance_cents = balance_cents - ?, updated_at = ? WHERE business_id = ? AND balance_cents >= ?")
          .run(setting.daily_cost_cents, chargedAt, setting.business_id, setting.daily_cost_cents);
        const status = debit.changes === 1 ? "paid" : "unpaid";
        db.prepare(`INSERT INTO business_operating_cost_events
          (id, idempotency_key, business_id, amount_cents, due_at, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(eventId, eventKey, setting.business_id, setting.daily_cost_cents, dueAt, status, chargedAt);
        if (status === "paid") {
          db.prepare(`INSERT INTO business_transactions
            (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
            VALUES (?, ?, ?, ?, 'expense', ?, ?, ?)`)
            .run(randomUUID(), "business-operating-ledger:" + eventKey, setting.business_id,
              (db.prepare("SELECT owner_character_id FROM player_businesses WHERE id = ?").get(setting.business_id) as { owner_character_id: string }).owner_character_id,
              setting.daily_cost_cents, "Costo operativo diario", chargedAt);
        }
      });
      settle();
      const nextDue = new Date(Date.parse(dueAt) + 24 * 60 * 60 * 1000);
      if (!Number.isFinite(nextDue.getTime())) break;
      dueAt = nextDue.toISOString();
    }
    db.prepare("UPDATE business_operating_costs SET next_charge_at = ?, updated_at = ? WHERE business_id = ? AND next_charge_at = ?")
      .run(dueAt, timestamp, setting.business_id, setting.next_charge_at);
  }
}

if (process.env.NODE_ENV !== "test") {
  // Public source data refreshes even when nobody has the Services screen open.
  // Each importer owns its own cache window and retains the last valid sample
  // when an external source is unavailable.
  const refreshPublicReferenceFeeds = async () => {
    const results = await Promise.allSettled([
      refreshNationalPowerFeed(),
      refreshProvincialPowerFeed(),
      refreshProvinceTelecomObservations(),
      getLiveTelecomIndex()
    ]);
    for (const result of results) {
      if (result.status === "rejected")
        app.log.warn({ error: result.reason }, "No se pudo refrescar una fuente pública del país");
    }
  };

  const businessOperatingCostScheduler = setInterval(() => {
    try {
      runBusinessOperatingCostCycle();
    } catch (error) {
      app.log.error(error, "Falló el ciclo de costos operativos de negocios privados");
    }
  }, 60_000);
  businessOperatingCostScheduler.unref();

  const businessProductionScheduler = setInterval(() => {
    try {
      runBusinessProductionCycle();
    } catch (error) {
      app.log.error(error, "Falló el ciclo de producción de negocios privados");
    }
  }, 5_000);
  businessProductionScheduler.unref();

  const publicReferenceScheduler = setInterval(() => {
    void refreshPublicReferenceFeeds();
  }, 5 * 60 * 1000);
  publicReferenceScheduler.unref();

  // Grid schedules run independently of citizen requests. The latest phase is
  // also recalculated on login/heartbeat after a server restart.
  const powerGridScheduler = setInterval(() => {
    try {
      // Fuel tanks advance independently of online players and open UI screens.
      settlePowerGenerationFuel();
      processPowerFuelDeliveryArrivals();
      settleConfiguredWaterNetworks();
      const scheduledCircuits = db.prepare(`SELECT c.province_id, c.locality_id
        FROM locality_power_circuits c
        LEFT JOIN province_power_grid g ON g.province_id = c.province_id
        WHERE c.is_enabled = 0
          OR c.mode IN ('rotational', 'managed')
          OR (c.mode = 'inherit' AND g.default_mode IN ('rotational', 'managed'))`)
        .all() as { province_id: string; locality_id: string }[];
      for (const circuit of scheduledCircuits) {
        try {
          syncLocalityPowerState(circuit.province_id, circuit.locality_id);
        } catch (error) {
          app.log.error({ error, provinceId: circuit.province_id, localityId: circuit.locality_id },
            "No se pudo actualizar el circuito eléctrico programado");
        }
      }
      settleConfiguredMobileNetworkSites();
      settlePendingMobileNetworkRestorationNotifications();
    } catch (error) {
      app.log.error(error, "Falló el ciclo de despacho eléctrico");
    }
  }, 30_000);
  powerGridScheduler.unref();

  // Public maintenance brigades advance without requiring a connected player.
  // The per-order timestamp inside the settlement limits progress to one point/minute.
  const publicEnterpriseNpcMaintenanceScheduler = setInterval(() => {
    try {
      runPublicEnterpriseNpcMaintenanceCycle();
    } catch (error) {
      app.log.error(error, "Falló el ciclo autónomo de brigadas NPC");
    }
  }, 15_000);
  publicEnterpriseNpcMaintenanceScheduler.unref();

  // Inventory transfers move between state-enterprise warehouses even when no
  // administrator or player has the inventory screen open.
  const publicEnterpriseSupplyScheduler = setInterval(() => {
    try {
      runPublicEnterpriseSupplyCycle();
    } catch (error) {
      app.log.error(error, "Falló el ciclo de abastecimiento de empresas estatales");
    }
  }, 30_000);
  publicEnterpriseSupplyScheduler.unref();

  // Commerce warehouses replenish local shops with NPC warehouse and transport staff.
  const marketSupplyScheduler = setInterval(() => {
    try {
      runMarketSupplyCycle();
    } catch (error) {
      app.log.error(error, "Falló el ciclo de abastecimiento de comercios estatales");
    }
  }, 30_000);
  marketSupplyScheduler.unref();

  // SMS carrier queues and call timeouts advance even when phone screens are closed
  // or the recipient is not connected to the game client.
  const phoneCommunicationsScheduler = setInterval(() => {
    try {
      runPhoneCommunicationCycle();
    } catch (error) {
      app.log.error(error, "Falló el ciclo de comunicaciones telefónicas");
    }
  }, 3_000);
  phoneCommunicationsScheduler.unref();

  try {
    await app.listen({ port: PORT, host: "0.0.0.0" });
    void refreshPublicReferenceFeeds();
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

export { app };
