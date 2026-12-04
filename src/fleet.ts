import { randomUUID } from "node:crypto";
import { findLocality } from "./world-data.js";

type Dependencies = {
  app: any;
  db: any;
  getSession: (token?: string) => any;
  refreshTravel: (characterId: string) => any;
  cookieName: string;
  now: () => string;
  audit: (accountId: string | null, event: string, details?: Record<string, unknown>) => void;
  isWorldAdmin: (request: any) => boolean;
  getTravelDurationSeconds: (fromProvince: string, toProvince: string) => number;
  getPublicEnterpriseOperation: (companyId: string, provinceId: string, localityId: string) => any;
  consumePublicEnterpriseFuelReserve: (provinceId: string, localityId: string, amount: number) => number;
  syncLocalityPowerState: (provinceId: string, localityId: string) => any;
};

export function registerFleetRoutes({
  app, db, getSession, refreshTravel, cookieName, now, audit, isWorldAdmin,
  getTravelDurationSeconds, getPublicEnterpriseOperation,
  consumePublicEnterpriseFuelReserve, syncLocalityPowerState
}: Dependencies) {
  const sessionFor = (request: any, reply: any) => {
    const session = getSession(request.cookies[cookieName]);
    if (!session?.character) reply.code(401).send({ error: "Inicia sesión para continuar." });
    return session;
  };
  const admin = (request: any, reply: any) => {
    if (!process.env.WORLD_ADMIN_TOKEN) {
      reply.code(404).send({ error: "Administración no habilitada." });
      return false;
    }
    if (!isWorldAdmin(request)) {
      reply.code(401).send({ error: "Credencial administrativa inválida." });
      return false;
    }
    return true;
  };

  app.get("/api/transport", async (request: any, reply: any) => {
    const session = sessionFor(request, reply);
    if (!session?.character) return;
    refreshTravel(session.character.id);
    const character = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?").get(session.character.id);
    syncLocalityPowerState(character.province_id, character.locality_id);
    const publicOperation = getPublicEnterpriseOperation(
      "transporte-provincial", character.province_id, character.locality_id
    );
    const routes = db.prepare(`SELECT r.*, v.id AS vehicle_id, v.code AS vehicle_code, v.name AS vehicle_name,
      v.status AS vehicle_status, v.fuel_percent, v.condition_percent, v.capacity
      FROM transport_routes r LEFT JOIN fleet_vehicles v ON v.assigned_route_id = r.id
      WHERE r.is_active = 1 ORDER BY r.name`).all();
    const vehicles = db.prepare(`SELECT v.*, r.name AS route_name FROM fleet_vehicles v
      LEFT JOIN transport_routes r ON r.id = v.assigned_route_id ORDER BY v.created_at DESC`).all();
    const maintenance = db.prepare(`SELECT m.*, v.code AS vehicle_code, v.name AS vehicle_name
      FROM fleet_maintenance m JOIN fleet_vehicles v ON v.id = m.vehicle_id
      WHERE m.status <> 'completed' ORDER BY m.created_at DESC LIMIT 50`).all();
    return {
      location: character,
      publicService: publicOperation ? {
        operatingPercent: publicOperation.operatingPercent,
        status: publicOperation.status,
        statusLabel: publicOperation.statusLabel,
        fuelReservePercent: publicOperation.resources?.fuelReservePercent ?? 100,
        activeRestrictions: publicOperation.activeRestrictions,
        impactSummary: publicOperation.impactSummary
      } : null,
      routes, vehicles, maintenance
    };
  });

  app.post("/api/transport/routes/:routeId/board", async (request: any, reply: any) => {
    const session = sessionFor(request, reply);
    if (!session?.character) return;
    refreshTravel(session.character.id);
    const route = db.prepare("SELECT * FROM transport_routes WHERE id = ? AND is_active = 1").get(request.params.routeId);
    if (!route) return reply.code(404).send({ error: "Ruta no disponible." });
    const vehicle = db.prepare("SELECT * FROM fleet_vehicles WHERE assigned_route_id = ? AND status = 'active' AND fuel_percent > 0 AND condition_percent > 0 ORDER BY condition_percent DESC LIMIT 1").get(route.id);
    if (!vehicle) return reply.code(409).send({ error: "Esta ruta no tiene un vehículo operativo." });
    syncLocalityPowerState(route.origin_province_id, route.origin_locality_id);
    const publicOperation = getPublicEnterpriseOperation(
      "transporte-provincial", route.origin_province_id, route.origin_locality_id
    );
    const operatingPercent = publicOperation?.operatingPercent ?? 100;
    if (operatingPercent < 25)
      return reply.code(503).send({
        error: "El transporte provincial está paralizado en esta localidad por las condiciones de los servicios públicos."
      });
    const vehicleFuelCost = 3 + Math.ceil((100 - operatingPercent) / 25);
    if (Number(vehicle.fuel_percent) < vehicleFuelCost)
      return reply.code(409).send({
        error: "El servicio de transporte está limitado y este vehículo no tiene combustible suficiente para completar el trayecto."
      });
    const current = db.prepare("SELECT province_id, locality_id FROM characters WHERE id = ?").get(session.character.id);
    if (current.province_id !== route.origin_province_id || current.locality_id !== route.origin_locality_id)
      return reply.code(409).send({ error: "Debes estar en el punto de salida de la ruta." });
    const existing = db.prepare("SELECT status, arrival_at FROM player_travel WHERE character_id = ?").get(session.character.id);
    if (existing?.status === "in_transit" && existing.arrival_at > now()) return reply.code(409).send({ error: "Ya estás realizando un viaje." });
    const activeShift = db.prepare("SELECT 1 FROM player_work_shifts WHERE character_id = ? AND status = 'active'").get(session.character.id);
    if (activeShift) return reply.code(409).send({ error: "Finaliza tu turno antes de viajar." });
    const baseSeconds = getTravelDurationSeconds(route.origin_province_id, route.destination_province_id);
    const serviceDelayFactor = 1 + ((100 - operatingPercent) / 100) * 0.5;
    const seconds = Math.max(15, Math.min(3600, Math.ceil(baseSeconds * serviceDelayFactor)));
    const departed = Date.now();
    const departureAt = new Date(departed).toISOString();
    const arrivalAt = new Date(departed + seconds * 1000).toISOString();
    const enterpriseFuelCost = 1;
    let fuelReserveRemainingPercent = 100;

    try {
      const board = db.transaction(() => {
        fuelReserveRemainingPercent = consumePublicEnterpriseFuelReserve(
          route.origin_province_id,
          route.origin_locality_id,
          enterpriseFuelCost
        );
        db.prepare(`INSERT INTO player_travel
          (character_id, origin_province_id, origin_locality_id, destination_province_id, destination_locality_id, departure_at, arrival_at, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'in_transit')
          ON CONFLICT(character_id) DO UPDATE SET origin_province_id=excluded.origin_province_id,
          origin_locality_id=excluded.origin_locality_id, destination_province_id=excluded.destination_province_id,
          destination_locality_id=excluded.destination_locality_id, departure_at=excluded.departure_at,
          arrival_at=excluded.arrival_at, status='in_transit'`)
          .run(session.character.id, route.origin_province_id, route.origin_locality_id,
            route.destination_province_id, route.destination_locality_id, departureAt, arrivalAt);
        db.prepare("UPDATE fleet_vehicles SET fuel_percent = MAX(0, fuel_percent - ?), mileage = mileage + ? WHERE id = ?")
          .run(vehicleFuelCost, Math.max(1, Math.round(seconds / 60)), vehicle.id);
        return fuelReserveRemainingPercent;
      });
      fuelReserveRemainingPercent = board();
    } catch (error) {
      if (error instanceof Error && error.message === "FUEL_RESERVE_INSUFFICIENT")
        return reply.code(409).send({
          error: "La reserva de combustible de la empresa estatal se agotó. No se ha iniciado el viaje."
        });
      throw error;
    }

    audit(session.account.id, "transport.passenger_boarded", {
      routeId: route.id,
      vehicleId: vehicle.id,
      publicOperatingPercent: operatingPercent,
      extraTravelSeconds: seconds - baseSeconds,
      vehicleFuelCostPercent: vehicleFuelCost,
      enterpriseFuelCostPercent: enterpriseFuelCost,
      enterpriseFuelReserveRemainingPercent: fuelReserveRemainingPercent
    });
    return reply.code(202).send({
      ok: true, departureAt, arrivalAt, durationSeconds: seconds, baseDurationSeconds: baseSeconds,
      extraDelaySeconds: seconds - baseSeconds,
      vehicle: vehicle.code,
      enterpriseFuelConsumedPercent: enterpriseFuelCost,
      enterpriseFuelReserveRemainingPercent: fuelReserveRemainingPercent,
      publicService: publicOperation ? {
        operatingPercent: publicOperation.operatingPercent,
        status: publicOperation.status,
        statusLabel: publicOperation.statusLabel,
        fuelReservePercent: fuelReserveRemainingPercent
      } : null
    });
  });

  app.post("/api/admin/fleet/vehicles", async (request: any, reply: any) => {
    if (!admin(request, reply)) return;
    const body = request.body ?? {};
    const code = String(body.code ?? "").trim().toUpperCase();
    const name = String(body.name ?? "").trim();
    const companyId = String(body.companyId ?? "empresa-transporte");
    const type = String(body.type ?? "bus");
    const capacity = Number(body.capacity ?? 24);
    if (!/^[A-Z0-9-]{2,16}$/.test(code) || name.length < 2 || name.length > 60 || !["bus","minibus","truck","van","service"].includes(type) || !Number.isInteger(capacity) || capacity < 1 || capacity > 100)
      return reply.code(400).send({ error: "Datos del vehículo inválidos." });
    const id = randomUUID();
    db.prepare(`INSERT INTO fleet_vehicles (id, company_id, code, name, vehicle_type, capacity, fuel_percent, condition_percent, status, mileage, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 100, 100, 'active', 0, ?)`).run(id, companyId, code, name, type, capacity, now());
    audit(null, "fleet.vehicle_created", { id, code });
    return reply.code(201).send({ ok: true, vehicleId: id });
  });

  app.post("/api/admin/transport/routes", async (request: any, reply: any) => {
    if (!admin(request, reply)) return;
    const b = request.body ?? {};
    const name = String(b.name ?? "").trim();
    const values = [b.originProvinceId, b.originLocalityId, b.destinationProvinceId, b.destinationLocalityId].map(v => String(v ?? "").trim());
    const fareCents = Number(b.fareCents ?? 0);
    if (name.length < 3 || name.length > 80 || values.some(v => !v) || (values[0] === values[2] && values[1] === values[3]) || !Number.isInteger(fareCents) || fareCents < 0 || fareCents > 10000000 || !findLocality(values[0], values[1]) || !findLocality(values[2], values[3]))
      return reply.code(400).send({ error: "Datos de ruta inválidos." });
    const id = randomUUID();
    db.prepare(`INSERT INTO transport_routes
      (id, company_id, name, origin_province_id, origin_locality_id, destination_province_id, destination_locality_id, fare_cents, interval_minutes, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
      .run(id, String(b.companyId ?? "empresa-transporte"), name, ...values, fareCents, Math.max(5, Math.min(240, Number(b.intervalMinutes ?? 30))), now());
    audit(null, "transport.route_created", { id, name });
    return reply.code(201).send({ ok: true, routeId: id });
  });

  app.patch("/api/admin/fleet/vehicles/:vehicleId", async (request: any, reply: any) => {
    if (!admin(request, reply)) return;
    const b = request.body ?? {};
    const vehicle = db.prepare("SELECT id, status, condition_percent, assigned_route_id FROM fleet_vehicles WHERE id = ?")
      .get(request.params.vehicleId) as {
        id: string; status: string; condition_percent: number; assigned_route_id: string | null;
      } | undefined;
    if (!vehicle) return reply.code(404).send({ error: "Vehículo no encontrado." });
    const routeId = b.routeId === null || b.routeId === ""
      ? null : (b.routeId === undefined ? vehicle.assigned_route_id : String(b.routeId));
    if (routeId && !db.prepare("SELECT id FROM transport_routes WHERE id = ?").get(routeId))
      return reply.code(400).send({ error: "La ruta indicada no existe." });
    const fuel = b.fuelPercent === undefined ? undefined : Number(b.fuelPercent);
    const condition = b.conditionPercent === undefined ? undefined : Number(b.conditionPercent);
    const status = b.status === undefined ? undefined : String(b.status);
    if ((fuel !== undefined && (!Number.isFinite(fuel) || fuel < 0 || fuel > 100)) ||
        (condition !== undefined && (!Number.isFinite(condition) || condition < 0 || condition > 100)) ||
        (status !== undefined && !["active","maintenance","out_of_service"].includes(status)))
      return reply.code(400).send({ error: "Estado del vehículo inválido." });

    const activeDelivery = db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE transport_vehicle_id = ? AND status IN ('in_transit','arrived')")
      .get(request.params.vehicleId);
    if (activeDelivery)
      return reply.code(409).send({ error: "No puedes modificar un vehículo mientras lleva una entrega estatal." });

    const nextStatus = status ?? vehicle.status;
    const nextCondition = condition ?? vehicle.condition_percent;
    db.transaction(() => {
      db.prepare(`UPDATE fleet_vehicles SET
        assigned_route_id = ?, fuel_percent = COALESCE(?, fuel_percent),
        condition_percent = COALESCE(?, condition_percent),
        status = COALESCE(?, status)
        WHERE id = ?`)
        .run(routeId, fuel ?? null, condition ?? null, status ?? null, request.params.vehicleId);
      const supplyStatus = nextStatus === "active" && nextCondition > 0 && routeId === null
        ? "available" : "maintenance";
      db.prepare("UPDATE public_enterprise_supply_vehicles SET status = ?, updated_at = ? WHERE vehicle_id = ?")
        .run(supplyStatus, now(), request.params.vehicleId);
    })();
    audit(null, "fleet.vehicle_updated", { vehicleId: request.params.vehicleId });
    return { ok: true };
  });

  app.post("/api/admin/fleet/vehicles/:vehicleId/maintenance", async (request: any, reply: any) => {
    if (!admin(request, reply)) return;
    const vehicle = db.prepare("SELECT id FROM fleet_vehicles WHERE id = ?").get(request.params.vehicleId);
    if (!vehicle) return reply.code(404).send({ error: "Vehículo no encontrado." });
    const activeDelivery = db.prepare("SELECT 1 FROM public_enterprise_supply_deliveries WHERE transport_vehicle_id = ? AND status IN ('in_transit','arrived')")
      .get(request.params.vehicleId);
    if (activeDelivery)
      return reply.code(409).send({ error: "El camión tiene una entrega estatal activa; espera a que termine antes de enviarlo al taller." });
    const b = request.body ?? {};
    const title = String(b.title ?? "Mantenimiento preventivo").trim().slice(0, 100);
    const description = String(b.description ?? "").trim().slice(0, 500);
    const id = randomUUID();
    db.transaction(() => {
      db.prepare(`INSERT INTO fleet_maintenance (id, vehicle_id, title, description, status, created_at)
        VALUES (?, ?, ?, ?, 'open', ?)`).run(id, vehicle.id, title, description, now());
      db.prepare("UPDATE fleet_vehicles SET status = 'maintenance' WHERE id = ?").run(vehicle.id);
      db.prepare("UPDATE public_enterprise_supply_vehicles SET status = 'maintenance', updated_at = ? WHERE vehicle_id = ?")
        .run(now(), vehicle.id);
    })();
    audit(null, "fleet.maintenance_opened", { maintenanceId: id, vehicleId: vehicle.id });
    return reply.code(201).send({ ok: true, maintenanceId: id });
  });

  app.post("/api/admin/fleet/maintenance/:maintenanceId/complete", async (request: any, reply: any) => {
    if (!admin(request, reply)) return;
    const task = db.prepare("SELECT * FROM fleet_maintenance WHERE id = ? AND status <> 'completed'").get(request.params.maintenanceId);
    if (!task) return reply.code(404).send({ error: "Orden de mantenimiento no encontrada." });
    const b = request.body ?? {};
    const condition = Math.max(1, Math.min(100, Number(b.conditionPercent ?? 100)));
    const fuel = Math.max(0, Math.min(100, Number(b.fuelPercent ?? 100)));
    db.transaction(() => {
      db.prepare("UPDATE fleet_maintenance SET status='completed', completed_at=? WHERE id=?").run(now(), task.id);
      db.prepare("UPDATE fleet_vehicles SET condition_percent=?, fuel_percent=?, status='active' WHERE id=?")
        .run(condition, fuel, task.vehicle_id);
      db.prepare("UPDATE public_enterprise_supply_vehicles SET status='available', updated_at=? WHERE vehicle_id=? AND status='maintenance'")
        .run(now(), task.vehicle_id);
    })();
    audit(null, "fleet.maintenance_completed", { maintenanceId: task.id, vehicleId: task.vehicle_id });
    return { ok: true };
  });
}
