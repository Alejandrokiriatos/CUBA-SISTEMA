import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const filename = resolve(process.env.DATABASE_PATH ?? "data/cuba-sistema.sqlite");
mkdirSync(dirname(filename), { recursive: true });

export const db = new Database(filename);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS characters (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    province_id TEXT NOT NULL DEFAULT 'la-habana',
    locality_id TEXT NOT NULL DEFAULT 'centro-habana',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT,
    event TEXT NOT NULL,
    created_at TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '{}'
  );
`);

export function audit(accountId: string | null, event: string, details: Record<string, unknown> = {}) {
  db.prepare("INSERT INTO audit_log (account_id, event, created_at, details) VALUES (?, ?, ?, ?)")
    .run(accountId, event, new Date().toISOString(), JSON.stringify(details));
}


// Phone and travel state are persistent across sessions and server restarts.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_phones (
    character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL DEFAULT 'basico-01',
    battery_percent REAL NOT NULL DEFAULT 100,
    last_battery_update TEXT NOT NULL,
    is_powered_on INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS player_travel (
    character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
    origin_province_id TEXT NOT NULL,
    origin_locality_id TEXT NOT NULL,
    destination_province_id TEXT NOT NULL,
    destination_locality_id TEXT NOT NULL,
    departure_at TEXT NOT NULL,
    arrival_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'in_transit'
  );
`);


// Presence is ephemeral: a character is considered online only while its
// authenticated client keeps sending heartbeats.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_presence (
    character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_presence_location_seen
    ON player_presence(province_id, locality_id, last_seen);
`);


// Initial home charger. Later stages will add public charging stations and grid outages.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_phone_charging (
    character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
    is_charging INTEGER NOT NULL DEFAULT 0,
    source_id TEXT NOT NULL DEFAULT 'starter-home',
    updated_at TEXT NOT NULL
  );
`);


// Shared locality services are the first authoritative layer for electricity
// and mobile-network outages. Missing records start with both services online.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_infrastructure (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    electricity_available INTEGER NOT NULL DEFAULT 1,
    mobile_network_available INTEGER NOT NULL DEFAULT 1,
    outage_reason TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id)
  );
`);


// Accepted contacts and persistent direct messages for the first communications module.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_contacts (
    owner_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    contact_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (owner_character_id, contact_character_id),
    CHECK (owner_character_id <> contact_character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_player_contacts_contact
    ON player_contacts(contact_character_id);

  CREATE TABLE IF NOT EXISTS player_messages (
    id TEXT PRIMARY KEY,
    sender_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    recipient_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
    sent_at TEXT NOT NULL,
    delivered_at TEXT,
    read_at TEXT,
    CHECK (sender_character_id <> recipient_character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conversation
    ON player_messages(sender_character_id, recipient_character_id, sent_at);
  CREATE INDEX IF NOT EXISTS idx_messages_inbox
    ON player_messages(recipient_character_id, read_at, sent_at);
`);


// Privacy, anti-abuse and moderation foundations for player-to-player communication.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_blocks (
    blocker_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    blocked_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_character_id, blocked_character_id),
    CHECK (blocker_character_id <> blocked_character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_player_blocks_target
    ON player_blocks(blocked_character_id);

  CREATE TABLE IF NOT EXISTS player_reports (
    id TEXT PRIMARY KEY,
    reporter_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    reported_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('spam', 'harassment', 'impersonation', 'cheating', 'other')),
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'reviewing', 'resolved', 'dismissed')),
    CHECK (reporter_character_id <> reported_character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_player_reports_status_created
    ON player_reports(status, created_at);
`);


// Personal wallets and an immutable transaction ledger. Amounts are integer centavos.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_wallets (
    character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
    cash_cents INTEGER NOT NULL DEFAULT 0 CHECK (cash_cents >= 0),
    bank_cents INTEGER NOT NULL DEFAULT 0 CHECK (bank_cents >= 0),
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS economy_transactions (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('transfer', 'grant')),
    sender_character_id TEXT REFERENCES characters(id),
    recipient_character_id TEXT NOT NULL REFERENCES characters(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_economy_transactions_sender
    ON economy_transactions(sender_character_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_economy_transactions_recipient
    ON economy_transactions(recipient_character_id, created_at);
`);


// Personal item storage and a permanent audit ledger for player-to-player handovers.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_inventory (
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (character_id, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_player_inventory_character
    ON player_inventory(character_id, quantity);

  CREATE TABLE IF NOT EXISTS inventory_transactions (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    sender_character_id TEXT,
    recipient_character_id TEXT NOT NULL REFERENCES characters(id),
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_inventory_transactions_sender
    ON inventory_transactions(sender_character_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_inventory_transactions_recipient
    ON inventory_transactions(recipient_character_id, created_at);
`);


// Initial public-sector recruitment module.
db.exec(`
  CREATE TABLE IF NOT EXISTS job_applications (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    company_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
    applied_at TEXT NOT NULL,
    reviewed_at TEXT,
    review_note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_job_applications_character
    ON job_applications(character_id, applied_at);
  CREATE INDEX IF NOT EXISTS idx_job_applications_status
    ON job_applications(status, applied_at);

  CREATE TABLE IF NOT EXISTS player_employments (
    character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
    company_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'terminated')),
    hired_at TEXT NOT NULL,
    terminated_at TEXT
  );
`);


// Work sessions are server-timed. One real minute represents one simulated work hour.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_work_shifts (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    company_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
    paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'completed', 'cancelled'))
  );
  CREATE INDEX IF NOT EXISTS idx_work_shifts_character
    ON player_work_shifts(character_id, started_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_work_shift
    ON player_work_shifts(character_id) WHERE status = 'active';
`);


// Incidents are shared by every player in a locality. Qualified workers
// contribute through an active server-issued work shift.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_service_incidents (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    service_type TEXT NOT NULL CHECK (service_type IN ('electricity', 'mobile_network')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    required_work INTEGER NOT NULL DEFAULT 3 CHECK (required_work > 0),
    completed_work INTEGER NOT NULL DEFAULT 0 CHECK (completed_work >= 0),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_incident_per_locality_service
    ON locality_service_incidents(province_id, locality_id, service_type)
    WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS idx_service_incidents_locality
    ON locality_service_incidents(province_id, locality_id, status);

  CREATE TABLE IF NOT EXISTS locality_environment (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    condition TEXT NOT NULL DEFAULT 'clear'
      CHECK (condition IN ('clear', 'cloudy', 'rain', 'storm', 'heatwave')),
    temperature_c REAL NOT NULL DEFAULT 26,
    humidity_percent INTEGER NOT NULL DEFAULT 60 CHECK (humidity_percent BETWEEN 0 AND 100),
    wind_kmh REAL NOT NULL DEFAULT 8 CHECK (wind_kmh >= 0),
    rainfall_mm_per_hour REAL NOT NULL DEFAULT 0 CHECK (rainfall_mm_per_hour >= 0),
    forced_condition TEXT CHECK (forced_condition IN ('clear', 'cloudy', 'rain', 'storm', 'heatwave')),
    forced_until TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id)
  );

  CREATE TABLE IF NOT EXISTS locality_utility_metrics (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    grid_health_percent REAL NOT NULL DEFAULT 96 CHECK (grid_health_percent BETWEEN 0 AND 100),
    tower_health_percent REAL NOT NULL DEFAULT 96 CHECK (tower_health_percent BETWEEN 0 AND 100),
    backhaul_health_percent REAL NOT NULL DEFAULT 96 CHECK (backhaul_health_percent BETWEEN 0 AND 100),
    tower_backup_percent REAL NOT NULL DEFAULT 100 CHECK (tower_backup_percent BETWEEN 0 AND 100),
    demand_percent INTEGER NOT NULL DEFAULT 45 CHECK (demand_percent BETWEEN 0 AND 100),
    last_simulated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id)
  );

  CREATE TABLE IF NOT EXISTS province_power_systems (
    province_id TEXT PRIMARY KEY,
    plant_name TEXT NOT NULL,
    plant_type TEXT NOT NULL CHECK (plant_type IN ('termica-mixta', 'diesel-hibrida')),
    capacity_mw REAL NOT NULL CHECK (capacity_mw > 0),
    condition_percent REAL NOT NULL DEFAULT 94 CHECK (condition_percent BETWEEN 0 AND 100),
    fuel_reserve_hours REAL NOT NULL DEFAULT 180 CHECK (fuel_reserve_hours >= 0),
    fuel_capacity_hours REAL NOT NULL DEFAULT 240 CHECK (fuel_capacity_hours > 0),
    last_simulated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS province_fuel_depots (
    province_id TEXT PRIMARY KEY,
    depot_name TEXT NOT NULL,
    stock_hours INTEGER NOT NULL DEFAULT 480 CHECK (stock_hours >= 0),
    capacity_hours INTEGER NOT NULL DEFAULT 720 CHECK (capacity_hours > 0),
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS province_fuel_deliveries (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    fuel_hours INTEGER NOT NULL CHECK (fuel_hours BETWEEN 1 AND 24),
    delivered_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_fuel_deliveries_province
    ON province_fuel_deliveries(province_id, delivered_at);
  CREATE INDEX IF NOT EXISTS idx_fuel_deliveries_character
    ON province_fuel_deliveries(character_id, delivered_at);

  CREATE TABLE IF NOT EXISTS national_fuel_terminals (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    terminal_name TEXT NOT NULL,
    stock_hours INTEGER NOT NULL DEFAULT 6000 CHECK (stock_hours >= 0),
    capacity_hours INTEGER NOT NULL DEFAULT 12000 CHECK (capacity_hours > 0),
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS player_fuel_cargo (
    character_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
    fuel_hours INTEGER NOT NULL CHECK (fuel_hours BETWEEN 1 AND 24),
    loaded_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS fuel_terminal_loads (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    terminal_id TEXT NOT NULL REFERENCES national_fuel_terminals(id),
    fuel_hours INTEGER NOT NULL CHECK (fuel_hours BETWEEN 1 AND 24),
    loaded_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_terminal_loads_character
    ON fuel_terminal_loads(character_id, loaded_at);

  CREATE TABLE IF NOT EXISTS fuel_depot_deliveries (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    fuel_hours INTEGER NOT NULL CHECK (fuel_hours BETWEEN 1 AND 24),
    delivered_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_depot_deliveries_province
    ON fuel_depot_deliveries(province_id, delivered_at);

  CREATE TABLE IF NOT EXISTS locality_grid_topology (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    substation_name TEXT NOT NULL,
    feeder_name TEXT NOT NULL,
    transformer_name TEXT NOT NULL,
    base_load_mw REAL NOT NULL CHECK (base_load_mw > 0),
    substation_health_percent REAL NOT NULL DEFAULT 95 CHECK (substation_health_percent BETWEEN 0 AND 100),
    feeder_health_percent REAL NOT NULL DEFAULT 94 CHECK (feeder_health_percent BETWEEN 0 AND 100),
    transformer_health_percent REAL NOT NULL DEFAULT 96 CHECK (transformer_health_percent BETWEEN 0 AND 100),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id)
  );

  CREATE TABLE IF NOT EXISTS province_telecom_networks (
    province_id TEXT PRIMARY KEY,
    provider_name TEXT NOT NULL,
    backbone_name TEXT NOT NULL,
    capacity_gbps REAL NOT NULL CHECK (capacity_gbps > 0),
    latency_floor_ms INTEGER NOT NULL CHECK (latency_floor_ms BETWEEN 5 AND 200),
    backbone_health_percent REAL NOT NULL DEFAULT 96 CHECK (backbone_health_percent BETWEEN 0 AND 100),
    last_simulated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS locality_telecom_topology (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    access_node_name TEXT NOT NULL,
    tower_name TEXT NOT NULL,
    fiber_route_km REAL NOT NULL CHECK (fiber_route_km >= 0),
    tower_count INTEGER NOT NULL DEFAULT 1 CHECK (tower_count BETWEEN 1 AND 10),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id)
  );

  CREATE INDEX IF NOT EXISTS idx_locality_utility_simulation
    ON locality_utility_metrics(last_simulated_at);

  CREATE TABLE IF NOT EXISTS player_work_contributions (
    id TEXT PRIMARY KEY,
    shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
    incident_id TEXT NOT NULL REFERENCES locality_service_incidents(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    work_points INTEGER NOT NULL DEFAULT 1 CHECK (work_points >= 1),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_work_contributions_incident
    ON player_work_contributions(incident_id, created_at);

  CREATE TABLE IF NOT EXISTS player_infrastructure_maintenance (
    id TEXT PRIMARY KEY,
    shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    service_type TEXT NOT NULL CHECK (service_type IN ('electricity', 'mobile_network')),
    work_points INTEGER NOT NULL DEFAULT 1 CHECK (work_points >= 1),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_infrastructure_maintenance_locality
    ON player_infrastructure_maintenance(province_id, locality_id, created_at);
`);


// Local shops have shared stock within a locality. Purchases are persisted separately
// from direct player transfers and are charged atomically against the buyer's bank.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_market_stock (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    shop_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id, shop_id, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_market_stock_locality
    ON locality_market_stock(province_id, locality_id, shop_id);

  CREATE TABLE IF NOT EXISTS market_transactions (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    shop_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
    total_price_cents INTEGER NOT NULL CHECK (total_price_cents > 0),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_market_transactions_character
    ON market_transactions(character_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_market_transactions_locality
    ON market_transactions(province_id, locality_id, created_at);
`);

// Safe upgrade for existing local development databases created before cash purchases.
const marketTransactionColumns = db.pragma("table_info(market_transactions)") as { name: string }[];
if (!marketTransactionColumns.some((column) => column.name === "payment_method")) {
  db.exec("ALTER TABLE market_transactions ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'bank' CHECK (payment_method IN ('bank', 'cash'))");
}


// Cash/bank conversions made at ATMs are kept in a dedicated idempotent ledger.
db.exec(`
  CREATE TABLE IF NOT EXISTS wallet_cash_transactions (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('deposit', 'withdraw')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wallet_cash_transactions_character
    ON wallet_cash_transactions(character_id, created_at);
`);


// First private-business layer: permit applications, approved businesses,
// business-owned funds, staff memberships and invitations.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_businesses (
    id TEXT PRIMARY KEY,
    owner_character_id TEXT NOT NULL UNIQUE REFERENCES characters(id) ON DELETE CASCADE,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    business_type TEXT NOT NULL CHECK (business_type IN ('digital', 'local')),
    sector TEXT NOT NULL CHECK (sector IN ('commerce', 'services', 'production')),
    description TEXT NOT NULL DEFAULT '',
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_player_businesses_locality
    ON player_businesses(province_id, locality_id, status);

  CREATE TABLE IF NOT EXISTS business_applications (
    id TEXT PRIMARY KEY,
    applicant_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    business_name TEXT NOT NULL COLLATE NOCASE,
    business_type TEXT NOT NULL CHECK (business_type IN ('digital', 'local')),
    sector TEXT NOT NULL CHECK (sector IN ('commerce', 'services', 'production')),
    description TEXT NOT NULL DEFAULT '',
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
    business_id TEXT REFERENCES player_businesses(id),
    applied_at TEXT NOT NULL,
    reviewed_at TEXT,
    review_note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_business_applications_applicant
    ON business_applications(applicant_character_id, applied_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_business_one_pending_application
    ON business_applications(applicant_character_id)
    WHERE status = 'pending';

  CREATE TABLE IF NOT EXISTS business_members (
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier', 'worker')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
    joined_at TEXT NOT NULL,
    PRIMARY KEY (business_id, character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_business_members_character
    ON business_members(character_id, status);

  CREATE TABLE IF NOT EXISTS business_invitations (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    inviter_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    invitee_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('manager', 'cashier', 'worker')),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
    created_at TEXT NOT NULL,
    responded_at TEXT,
    CHECK (inviter_character_id <> invitee_character_id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_business_pending_invitation
    ON business_invitations(business_id, invitee_character_id)
    WHERE status = 'pending';
  CREATE INDEX IF NOT EXISTS idx_business_invitation_inbox
    ON business_invitations(invitee_character_id, status, created_at);

  CREATE TABLE IF NOT EXISTS business_wallets (
    business_id TEXT PRIMARY KEY REFERENCES player_businesses(id) ON DELETE CASCADE,
    balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_transactions (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    actor_character_id TEXT NOT NULL REFERENCES characters(id),
    kind TEXT NOT NULL CHECK (kind IN ('capital_contribution', 'expense', 'sale')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_business_transactions_business
    ON business_transactions(business_id, created_at);
`);


// Private shops: business-owned stock, public listings and auditable sales.
db.exec(`
  CREATE TABLE IF NOT EXISTS business_inventory (
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (business_id, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_business_inventory_business
    ON business_inventory(business_id, quantity);

  CREATE TABLE IF NOT EXISTS business_products (
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
    is_listed INTEGER NOT NULL DEFAULT 1 CHECK (is_listed IN (0, 1)),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (business_id, item_id)
  );
  CREATE INDEX IF NOT EXISTS idx_business_products_listed
    ON business_products(is_listed, updated_at);

  CREATE TABLE IF NOT EXISTS business_inventory_transactions (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_business_inventory_transactions_business
    ON business_inventory_transactions(business_id, created_at);

  CREATE TABLE IF NOT EXISTS business_sales (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    buyer_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
    total_price_cents INTEGER NOT NULL CHECK (total_price_cents > 0),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('bank', 'cash')),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_business_sales_business
    ON business_sales(business_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_business_sales_buyer
    ON business_sales(buyer_character_id, created_at);
`);


// Job progression: experience and talent ranks are persistent per character and profession.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_job_progress (
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL,
    experience_xp INTEGER NOT NULL DEFAULT 0 CHECK (experience_xp >= 0),
    talent_points INTEGER NOT NULL DEFAULT 0 CHECK (talent_points >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (character_id, job_id)
  );
  CREATE TABLE IF NOT EXISTS player_job_talents (
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL,
    talent_id TEXT NOT NULL,
    rank INTEGER NOT NULL DEFAULT 0 CHECK (rank >= 1),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (character_id, job_id, talent_id),
    FOREIGN KEY (character_id, job_id)
      REFERENCES player_job_progress(character_id, job_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_job_progress_character
    ON player_job_progress(character_id, updated_at);
`);

// Local businesses run aggregate market demand without spawning or checking out physical NPC customers.
db.exec(`
  CREATE TABLE IF NOT EXISTS business_automation (
    business_id TEXT PRIMARY KEY REFERENCES player_businesses(id) ON DELETE CASCADE,
    auto_sales_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_sales_enabled IN (0, 1)),
    auto_restock_enabled INTEGER NOT NULL DEFAULT 0 CHECK (auto_restock_enabled IN (0, 1)),
    restock_threshold INTEGER NOT NULL DEFAULT 3 CHECK (restock_threshold BETWEEN 1 AND 100),
    restock_quantity INTEGER NOT NULL DEFAULT 8 CHECK (restock_quantity BETWEEN 1 AND 100),
    last_processed_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_automated_sales (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
    total_price_cents INTEGER NOT NULL CHECK (total_price_cents > 0),
    simulation_hour TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (business_id, item_id, simulation_hour)
  );
  CREATE INDEX IF NOT EXISTS idx_business_automated_sales_business
    ON business_automated_sales(business_id, created_at);
  CREATE TABLE IF NOT EXISTS business_supplier_orders (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    actor_character_id TEXT NOT NULL REFERENCES characters(id),
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents > 0),
    total_cost_cents INTEGER NOT NULL CHECK (total_cost_cents > 0),
    automatic INTEGER NOT NULL DEFAULT 0 CHECK (automatic IN (0, 1)),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_business_supplier_orders_business
    ON business_supplier_orders(business_id, created_at);
`);


// Migrate the first contribution table revision: professional repair talents
// can now contribute more than one work point per shift.
const contributionTable = db.prepare(`
  SELECT sql FROM sqlite_master
  WHERE type = 'table' AND name = 'player_work_contributions'
`).get() as { sql: string } | undefined;

if (contributionTable?.sql.includes("work_points = 1")) {
  db.exec(`
    BEGIN IMMEDIATE;
    ALTER TABLE player_work_contributions RENAME TO player_work_contributions_legacy;
    CREATE TABLE player_work_contributions (
      id TEXT PRIMARY KEY,
      shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
      incident_id TEXT NOT NULL REFERENCES locality_service_incidents(id) ON DELETE CASCADE,
      character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      work_points INTEGER NOT NULL DEFAULT 1 CHECK (work_points >= 1),
      created_at TEXT NOT NULL
    );
    INSERT INTO player_work_contributions
      (id, shift_id, incident_id, character_id, work_points, created_at)
      SELECT id, shift_id, incident_id, character_id, work_points, created_at
      FROM player_work_contributions_legacy;
    DROP TABLE player_work_contributions_legacy;
    CREATE INDEX IF NOT EXISTS idx_work_contributions_incident
      ON player_work_contributions(incident_id, created_at);
    COMMIT;
  `);
}


// Add temporary weather overrides to databases created before the environment preview.
const environmentColumns = new Set(
  (db.prepare("PRAGMA table_info(locality_environment)").all() as { name: string }[])
    .map((column) => column.name)
);
if (!environmentColumns.has("forced_condition"))
  db.exec("ALTER TABLE locality_environment ADD COLUMN forced_condition TEXT");
if (!environmentColumns.has("forced_until"))
  db.exec("ALTER TABLE locality_environment ADD COLUMN forced_until TEXT");
