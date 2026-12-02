import { randomUUID } from "node:crypto";
import { db } from "./database.js";
import { findInventoryItem } from "./inventory-data.js";
import { findMarketProduct } from "./market-data.js";
import { calculateAutomaticDemandChance, calculateSimulationTicksDue, calculateWholesaleUnitCost } from "./business-rules.js";

export { calculateAutomaticDemandChance, calculateWholesaleUnitCost } from "./business-rules.js";

type AutomationSettings = {
  business_id: string;
  auto_sales_enabled: number;
  auto_restock_enabled: number;
  restock_threshold: number;
  restock_quantity: number;
  last_processed_at: string;
  updated_at: string;
};

type BusinessProductRow = {
  item_id: string;
  unit_price_cents: number;
  quantity: number;
};

const isoNow = () => new Date().toISOString();
const MAX_CATCH_UP_HOURS = 24;
const SIMULATED_HOUR_MS = 60_000;

function ensureSettings(businessId: string): AutomationSettings {
  const timestamp = isoNow();
  db.prepare(`INSERT OR IGNORE INTO business_automation
    (business_id, auto_sales_enabled, auto_restock_enabled, restock_threshold,
      restock_quantity, last_processed_at, updated_at)
    VALUES (?, 1, 0, 3, 8, ?, ?)`)
    .run(businessId, timestamp, timestamp);
  return db.prepare("SELECT * FROM business_automation WHERE business_id = ?")
    .get(businessId) as AutomationSettings;
}

export function getActiveBusinessTalentRank(businessId: string, jobId: string, talentId: string): number {
  const row = db.prepare(`SELECT COALESCE(MAX(t.rank), 0) AS rank
    FROM business_members bm
    JOIN player_employments pe
      ON pe.character_id = bm.character_id
      AND pe.status = 'active'
      AND pe.job_id = ?
    JOIN player_job_talents t
      ON t.character_id = pe.character_id
      AND t.job_id = pe.job_id
      AND t.talent_id = ?
    WHERE bm.business_id = ? AND bm.status = 'active'`)
    .get(jobId, talentId, businessId) as { rank: number };
  return Number(row.rank || 0);
}

export function hasBusinessTalent(businessId: string, jobId: string, talentId: string, minimumRank = 1): boolean {
  return getActiveBusinessTalentRank(businessId, jobId, talentId) >= minimumRank;
}

function stableRoll(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4_294_967_296;
}

function processOneSimulationHour(
  business: { id: string; owner_character_id: string },
  settings: AutomationSettings,
  tickAt: Date
) {
  const timestamp = tickAt.toISOString();
  const simulationHour = String(Math.floor(tickAt.getTime() / SIMULATED_HOUR_MS));
  const products = db.prepare(`SELECT bp.item_id, bp.unit_price_cents,
      COALESCE(bi.quantity, 0) AS quantity
    FROM business_products bp
    LEFT JOIN business_inventory bi
      ON bi.business_id = bp.business_id AND bi.item_id = bp.item_id
    WHERE bp.business_id = ? AND bp.is_listed = 1
    ORDER BY bp.item_id`)
    .all(business.id) as BusinessProductRow[];

  const commercialSkillRank = getActiveBusinessTalentRank(
    business.id, "dependiente-comercio", "lectura-demanda"
  );
  const productRotationRank = getActiveBusinessTalentRank(
    business.id, "dependiente-comercio", "rotacion-productos"
  );
  const warehouseCanReplenish = hasBusinessTalent(
    business.id, "almacenero", "reposicion-automatica"
  );
  const wholesaleDiscountRank = getActiveBusinessTalentRank(
    business.id, "almacenero", "compra-inteligente"
  );
  const planningRank = getActiveBusinessTalentRank(
    business.id, "almacenero", "planificacion-abastecimiento"
  );

  const settle = db.transaction(() => {
    if (settings.auto_sales_enabled) {
      for (const product of products) {
        const definition = findInventoryItem(product.item_id);
        if (!definition || definition.category === "documento" || product.quantity < 1) continue;
        const chance = calculateAutomaticDemandChance(definition.category, commercialSkillRank);
        const roll = stableRoll(business.id + ":" + product.item_id + ":" + simulationHour);
        if (roll >= chance) continue;

        const desiredQuantity = 1 + Math.floor(productRotationRank / 2);
        const quantity = Math.min(desiredQuantity, product.quantity);
        const saleId = randomUUID();
        const idempotencyKey = "business-demand:" + business.id + ":" + product.item_id + ":" + simulationHour;
        const totalPriceCents = product.unit_price_cents * quantity;
        const inserted = db.prepare(`INSERT OR IGNORE INTO business_automated_sales
          (id, idempotency_key, business_id, item_id, quantity, unit_price_cents,
            total_price_cents, simulation_hour, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(saleId, idempotencyKey, business.id, product.item_id, quantity,
            product.unit_price_cents, totalPriceCents, simulationHour, timestamp);
        if (inserted.changes !== 1) continue;

        const stockDebit = db.prepare(`UPDATE business_inventory
          SET quantity = quantity - ?, updated_at = ?
          WHERE business_id = ? AND item_id = ? AND quantity >= ?`)
          .run(quantity, timestamp, business.id, product.item_id, quantity);
        if (stockDebit.changes !== 1) throw new Error("AUTOMATION_STOCK_RACE");

        db.prepare("UPDATE business_wallets SET balance_cents = balance_cents + ?, updated_at = ? WHERE business_id = ?")
          .run(totalPriceCents, timestamp, business.id);
        db.prepare(`INSERT INTO business_transactions
          (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
          VALUES (?, ?, ?, ?, 'sale', ?, ?, ?)`)
          .run(randomUUID(), "business-demand-ledger:" + idempotencyKey, business.id,
            business.owner_character_id, totalPriceCents,
            "Venta automática por demanda local · " + (definition.name || product.item_id) + " × " + quantity + " · sin interacción con NPC",
            timestamp);
      }
    }

    if (settings.auto_restock_enabled && warehouseCanReplenish) {
      const currentProducts = db.prepare(`SELECT bp.item_id, bp.unit_price_cents,
          COALESCE(bi.quantity, 0) AS quantity
        FROM business_products bp
        LEFT JOIN business_inventory bi
          ON bi.business_id = bp.business_id AND bi.item_id = bp.item_id
        WHERE bp.business_id = ? AND bp.is_listed = 1
        ORDER BY bp.item_id`)
        .all(business.id) as BusinessProductRow[];

      for (const product of currentProducts) {
        if (product.quantity > settings.restock_threshold) continue;
        const supplierProduct = findMarketProduct(product.item_id);
        if (!supplierProduct) continue;
        const unitCost = calculateWholesaleUnitCost(supplierProduct.unitPriceCents, wholesaleDiscountRank);
        const affordable = Math.floor(
          (db.prepare("SELECT balance_cents FROM business_wallets WHERE business_id = ?")
            .get(business.id) as { balance_cents: number } | undefined)?.balance_cents ?? 0
        ) / unitCost;
        const plannedQuantity = Math.min(100, settings.restock_quantity + planningRank * 2);
        const quantity = Math.min(plannedQuantity, Math.max(0, Math.floor(affordable)));
        if (quantity < 1) continue;

        const orderId = randomUUID();
        const orderKey = "business-auto-order:" + business.id + ":" + product.item_id + ":" + simulationHour;
        const totalCost = unitCost * quantity;
        const inserted = db.prepare(`INSERT OR IGNORE INTO business_supplier_orders
          (id, idempotency_key, business_id, actor_character_id, item_id, quantity,
            unit_cost_cents, total_cost_cents, automatic, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
          .run(orderId, orderKey, business.id, business.owner_character_id, product.item_id,
            quantity, unitCost, totalCost, timestamp);
        if (inserted.changes !== 1) continue;

        const debit = db.prepare(`UPDATE business_wallets
          SET balance_cents = balance_cents - ?, updated_at = ?
          WHERE business_id = ? AND balance_cents >= ?`)
          .run(totalCost, timestamp, business.id, totalCost);
        if (debit.changes !== 1) throw new Error("AUTOMATION_INSUFFICIENT_FUNDS");

        db.prepare(`INSERT INTO business_inventory (business_id, item_id, quantity, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(business_id, item_id) DO UPDATE SET
            quantity = business_inventory.quantity + excluded.quantity,
            updated_at = excluded.updated_at`)
          .run(business.id, product.item_id, quantity, timestamp);
        db.prepare(`INSERT INTO business_inventory_transactions
          (id, idempotency_key, business_id, character_id, item_id, quantity, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(randomUUID(), "business-auto-inventory:" + orderKey, business.id,
            business.owner_character_id, product.item_id, quantity, timestamp);
        db.prepare(`INSERT INTO business_transactions
          (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
          VALUES (?, ?, ?, ?, 'expense', ?, ?, ?)`)
          .run(randomUUID(), "business-auto-expense:" + orderKey, business.id,
            business.owner_character_id, totalCost,
            "Compra mayorista automática · " + product.item_id + " × " + quantity,
            timestamp);
      }
    }
  });

  settle();
}

export function processBusinessAutomation(businessId: string): { ticksProcessed: number } {
  const business = db.prepare(`SELECT id, owner_character_id, business_type, status
    FROM player_businesses WHERE id = ?`)
    .get(businessId) as {
      id: string; owner_character_id: string; business_type: string; status: string;
    } | undefined;
  if (!business || business.status !== "active" || business.business_type !== "local") {
    return { ticksProcessed: 0 };
  }

  const settings = ensureSettings(businessId);
  const lastProcessedMs = new Date(settings.last_processed_at).getTime();
  const currentMs = Date.now();
  if (!Number.isFinite(lastProcessedMs) || currentMs <= lastProcessedMs) return { ticksProcessed: 0 };

  if (!settings.auto_sales_enabled && !settings.auto_restock_enabled) {
    db.prepare("UPDATE business_automation SET last_processed_at = ?, updated_at = ? WHERE business_id = ?")
      .run(isoNow(), isoNow(), businessId);
    return { ticksProcessed: 0 };
  }

  const ticksDue = calculateSimulationTicksDue(
    settings.last_processed_at,
    currentMs,
    SIMULATED_HOUR_MS,
    MAX_CATCH_UP_HOURS
  );
  if (ticksDue < 1) return { ticksProcessed: 0 };

  for (let tick = 1; tick <= ticksDue; tick += 1) {
    const tickAt = new Date(lastProcessedMs + tick * SIMULATED_HOUR_MS);
    processOneSimulationHour(business, settings, tickAt);
  }

  const nextProcessedAt = new Date(lastProcessedMs + ticksDue * SIMULATED_HOUR_MS).toISOString();
  db.prepare("UPDATE business_automation SET last_processed_at = ?, updated_at = ? WHERE business_id = ?")
    .run(nextProcessedAt, isoNow(), businessId);
  return { ticksProcessed: ticksDue };
}

export function processAllBusinessAutomations(): number {
  const businesses = db.prepare(`SELECT id FROM player_businesses
    WHERE status = 'active' AND business_type = 'local'`)
    .all() as { id: string }[];
  let ticks = 0;
  for (const business of businesses) {
    try {
      ticks += processBusinessAutomation(business.id).ticksProcessed;
    } catch (error) {
      // One damaged shop must not stop the rest of the province from simulating.
      console.error("[business-automation]", business.id, error);
    }
  }
  return ticks;
}

export function getBusinessAutomationSnapshot(businessId: string) {
  const settings = ensureSettings(businessId);
  const sales = db.prepare(`SELECT COALESCE(SUM(quantity), 0) AS units,
      COALESCE(SUM(total_price_cents), 0) AS revenue
    FROM business_automated_sales
    WHERE business_id = ? AND created_at >= ?`)
    .get(businessId, new Date(Date.now() - 86_400_000).toISOString()) as {
      units: number; revenue: number;
    };
  const warehouseSkillRank = getActiveBusinessTalentRank(
    businessId, "almacenero", "reposicion-automatica"
  );
  const procurementRank = getActiveBusinessTalentRank(
    businessId, "almacenero", "compra-inteligente"
  );
  const commercialSkillRank = getActiveBusinessTalentRank(
    businessId, "dependiente-comercio", "lectura-demanda"
  );
  const rotationSkillRank = getActiveBusinessTalentRank(
    businessId, "dependiente-comercio", "rotacion-productos"
  );
  const planningSkillRank = getActiveBusinessTalentRank(
    businessId, "almacenero", "planificacion-abastecimiento"
  );
  const inventoryControlRank = getActiveBusinessTalentRank(
    businessId, "almacenero", "control-inventario"
  );
  return {
    autoSalesEnabled: Boolean(settings.auto_sales_enabled),
    autoRestockEnabled: Boolean(settings.auto_restock_enabled),
    restockThreshold: settings.restock_threshold,
    restockQuantity: settings.restock_quantity,
    autoRestockAvailable: warehouseSkillRank > 0,
    procurementDiscountPercent: procurementRank * 3,
    demandSkillRank: commercialSkillRank,
    productRotationRank: rotationSkillRank,
    planningSkillRank,
    inventoryControlRank,
    manualOrderMaxQuantity: Math.min(150, 100 + Math.max(0, inventoryControlRank - 1) * 25),
    automatedUnitsLast24Hours: sales.units,
    automatedRevenueLast24HoursCents: sales.revenue,
    lastProcessedAt: settings.last_processed_at
  };
}

export function configureBusinessAutomation(
  businessId: string,
  input: {
    autoSalesEnabled: boolean;
    autoRestockEnabled: boolean;
    restockThreshold: number;
    restockQuantity: number;
  }
) {
  ensureSettings(businessId);
  db.prepare(`UPDATE business_automation SET
    auto_sales_enabled = ?, auto_restock_enabled = ?, restock_threshold = ?,
    restock_quantity = ?, updated_at = ?
    WHERE business_id = ?`)
    .run(input.autoSalesEnabled ? 1 : 0, input.autoRestockEnabled ? 1 : 0,
      input.restockThreshold, input.restockQuantity, isoNow(), businessId);
}

export function createManualSupplierOrder(input: {
  businessId: string;
  actorCharacterId: string;
  itemId: string;
  quantity: number;
  suppliedKey: string;
}) {
  const businessId = input.businessId;
  const actorId = input.actorCharacterId;
  const catalogProduct = findMarketProduct(input.itemId);
  if (!catalogProduct) throw new Error("PRODUCT_NOT_AVAILABLE");
  // The wholesale catalogue is independent of retail listings, so a new shop can buy its first stock.
  const product = { unit_price_cents: catalogProduct.unitPriceCents };

  const previousKey = "business-supplier:" + businessId + ":" + actorId + ":" + input.suppliedKey;
  const previous = db.prepare(`SELECT id, item_id, quantity, total_cost_cents
    FROM business_supplier_orders WHERE idempotency_key = ?`)
    .get(previousKey) as {
      id: string; item_id: string; quantity: number; total_cost_cents: number;
    } | undefined;
  if (previous) {
    if (previous.item_id !== input.itemId || previous.quantity !== input.quantity)
      throw new Error("IDEMPOTENCY_CONFLICT");
    return { ok: true, replayed: true, orderId: previous.id, totalCostCents: previous.total_cost_cents };
  }

  const discountRank = getActiveBusinessTalentRank(businessId, "almacenero", "compra-inteligente");
  const unitCost = calculateWholesaleUnitCost(product.unit_price_cents, discountRank);
  const totalCost = unitCost * input.quantity;
  const timestamp = isoNow();
  const orderId = randomUUID();

  const order = db.transaction(() => {
    const duplicate = db.prepare(`SELECT id, item_id, quantity, total_cost_cents
      FROM business_supplier_orders WHERE idempotency_key = ?`)
      .get(previousKey) as {
        id: string; item_id: string; quantity: number; total_cost_cents: number;
      } | undefined;
    if (duplicate) {
      if (duplicate.item_id !== input.itemId || duplicate.quantity !== input.quantity)
        throw new Error("IDEMPOTENCY_CONFLICT");
      return { orderId: duplicate.id, replayed: true, totalCostCents: duplicate.total_cost_cents };
    }

    const debit = db.prepare(`UPDATE business_wallets
      SET balance_cents = balance_cents - ?, updated_at = ?
      WHERE business_id = ? AND balance_cents >= ?`)
      .run(totalCost, timestamp, businessId, totalCost);
    if (debit.changes !== 1) throw new Error("INSUFFICIENT_BUSINESS_FUNDS");

    db.prepare(`INSERT INTO business_inventory (business_id, item_id, quantity, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(business_id, item_id) DO UPDATE SET
        quantity = business_inventory.quantity + excluded.quantity,
        updated_at = excluded.updated_at`)
      .run(businessId, input.itemId, input.quantity, timestamp);

    db.prepare(`INSERT INTO business_supplier_orders
      (id, idempotency_key, business_id, actor_character_id, item_id, quantity,
        unit_cost_cents, total_cost_cents, automatic, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
      .run(orderId, previousKey, businessId, actorId, input.itemId, input.quantity,
        unitCost, totalCost, timestamp);
    db.prepare(`INSERT INTO business_inventory_transactions
      (id, idempotency_key, business_id, character_id, item_id, quantity, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), "business-supplier-inventory:" + previousKey, businessId,
        actorId, input.itemId, input.quantity, timestamp);
    db.prepare(`INSERT INTO business_transactions
      (id, idempotency_key, business_id, actor_character_id, kind, amount_cents, note, created_at)
      VALUES (?, ?, ?, ?, 'expense', ?, ?, ?)`)
      .run(randomUUID(), "business-supplier-expense:" + previousKey, businessId,
        actorId, totalCost, "Compra mayorista manual · " + input.itemId + " × " + input.quantity,
        timestamp);

    return { orderId, replayed: false, totalCostCents: totalCost };
  });

  const result = order();
  return { ok: true, ...result, itemId: input.itemId, quantity: input.quantity, unitCostCents: unitCost };
}
