import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { PROVINCE_TELECOM_OBSERVATIONS, TELECOM_OBSERVATION_SOURCE } from "./telecom-data.js";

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
  CREATE TABLE IF NOT EXISTS player_phone_owned_models (
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    acquired_at TEXT NOT NULL,
    purchase_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (purchase_price_cents >= 0),
    PRIMARY KEY (character_id, model_id)
  );
  CREATE TABLE IF NOT EXISTS player_phone_model_purchases (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    payment_method TEXT NOT NULL CHECK (payment_method IN ('bank','cash')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_phone_model_purchases_character
    ON player_phone_model_purchases(character_id, created_at);

  CREATE TABLE IF NOT EXISTS player_phone_installed_apps (
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    app_id TEXT NOT NULL,
    installed_at TEXT NOT NULL,
    download_ready_at TEXT NOT NULL,
    PRIMARY KEY (character_id, model_id, app_id)
  );
  CREATE TABLE IF NOT EXISTS player_phone_calls (
    id TEXT PRIMARY KEY,
    caller_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    recipient_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('ringing','active','declined','missed','cancelled','ended')),
    started_at TEXT NOT NULL,
    ring_expires_at TEXT NOT NULL,
    answered_at TEXT,
    ended_at TEXT,
    last_activity_at TEXT NOT NULL,
    quality_score INTEGER,
    end_reason TEXT NOT NULL DEFAULT '',
    CHECK (caller_character_id <> recipient_character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_phone_calls_caller
    ON player_phone_calls(caller_character_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_phone_calls_recipient
    ON player_phone_calls(recipient_character_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_phone_calls_active
    ON player_phone_calls(status, ring_expires_at, last_activity_at);

  CREATE TABLE IF NOT EXISTS player_phone_sms (
    id TEXT PRIMARY KEY,
    client_message_id TEXT NOT NULL,
    sender_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    recipient_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 320),
    sent_at TEXT NOT NULL,
    send_status TEXT NOT NULL DEFAULT 'queued' CHECK (send_status IN ('queued','sending','sent')),
    send_after TEXT,
    send_delay_ms INTEGER NOT NULL DEFAULT 0 CHECK (send_delay_ms >= 0),
    delivered_at TEXT,
    read_at TEXT,
    CHECK (sender_character_id <> recipient_character_id),
    UNIQUE (sender_character_id, client_message_id)
  );
  CREATE INDEX IF NOT EXISTS idx_phone_sms_conversation
    ON player_phone_sms(sender_character_id, recipient_character_id, sent_at);
  CREATE INDEX IF NOT EXISTS idx_phone_sms_inbox
    ON player_phone_sms(recipient_character_id, delivered_at, read_at, sent_at);
  CREATE INDEX IF NOT EXISTS idx_phone_sms_outbox
    ON player_phone_sms(sender_character_id, send_status, send_after);

  CREATE TABLE IF NOT EXISTS player_phone_used_listings (
    id TEXT PRIMARY KEY,
    seller_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 100 AND 5000000),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','sold','cancelled')),
    created_at TEXT NOT NULL,
    sold_at TEXT,
    buyer_character_id TEXT REFERENCES characters(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_phone_used_market_active
    ON player_phone_used_listings(status, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_phone_used_active_owner_model
    ON player_phone_used_listings(seller_character_id, model_id) WHERE status = 'active';

  CREATE TABLE IF NOT EXISTS player_phone_used_transactions (
    id TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL UNIQUE REFERENCES player_phone_used_listings(id),
    idempotency_key TEXT NOT NULL UNIQUE,
    buyer_character_id TEXT NOT NULL REFERENCES characters(id),
    seller_character_id TEXT NOT NULL REFERENCES characters(id),
    model_id TEXT NOT NULL,
    payment_method TEXT NOT NULL CHECK (payment_method IN ('bank','cash')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    created_at TEXT NOT NULL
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


// Each citizen has one persistent primary residence. Location changes are
// recorded as moves instead of silently changing the character's physical position.
db.exec(`
  CREATE TABLE IF NOT EXISTS housing_residences (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL UNIQUE REFERENCES characters(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    neighborhood TEXT NOT NULL DEFAULT 'Zona inicial',
    street_name TEXT NOT NULL DEFAULT 'Dirección pendiente',
    street_number TEXT NOT NULL DEFAULT 'S/N',
    building_name TEXT NOT NULL DEFAULT '',
    apartment TEXT NOT NULL DEFAULT '1',
    dwelling_type TEXT NOT NULL DEFAULT 'apartment'
      CHECK (dwelling_type IN ('apartment','house','room')),
    tenure_type TEXT NOT NULL DEFAULT 'assigned'
      CHECK (tenure_type IN ('assigned','owned','rented','family')),
    power_meter_id TEXT NOT NULL UNIQUE,
    water_connected INTEGER NOT NULL DEFAULT 1 CHECK (water_connected IN (0,1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_housing_residence_location
    ON housing_residences(province_id, locality_id);

  CREATE TABLE IF NOT EXISTS housing_residence_history (
    id TEXT PRIMARY KEY,
    residence_id TEXT NOT NULL REFERENCES housing_residences(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    from_province_id TEXT NOT NULL,
    from_locality_id TEXT NOT NULL,
    from_address TEXT NOT NULL,
    to_province_id TEXT NOT NULL,
    to_locality_id TEXT NOT NULL,
    to_address TEXT NOT NULL,
    changed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_housing_history_character
    ON housing_residence_history(character_id, changed_at);
`);

db.exec(`
  INSERT OR IGNORE INTO housing_residences
    (id, character_id, province_id, locality_id, neighborhood, street_name,
      street_number, building_name, apartment, dwelling_type, tenure_type,
      power_meter_id, water_connected, created_at, updated_at)
  SELECT
    lower(hex(randomblob(16))), id, province_id, locality_id,
    'Zona inicial', 'Dirección pendiente', 'S/N', '', '1',
    'apartment', 'assigned', 'MTR-' || substr(lower(hex(randomblob(16))), 1, 12),
    1, created_at, created_at
  FROM characters;
`);


// Initial home charger. Its eligibility is checked against the citizen's
// active housing_residences record, not a hard-coded starter locality.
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

// Local mobile radio sites have their own battery and neighborhood coverage.
// Signal and subscriber figures are configurable simulation inputs.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_mobile_network_sites (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    site_name TEXT NOT NULL,
    capacity_mbps REAL NOT NULL DEFAULT 0 CHECK (capacity_mbps >= 0),
    subscriber_capacity INTEGER NOT NULL DEFAULT 0 CHECK (subscriber_capacity >= 0),
    power_consumption_kw REAL NOT NULL DEFAULT 0 CHECK (power_consumption_kw >= 0),
    battery_capacity_kwh REAL NOT NULL DEFAULT 0 CHECK (battery_capacity_kwh >= 0),
    battery_remaining_kwh REAL NOT NULL DEFAULT 0 CHECK (battery_remaining_kwh >= 0),
    battery_charge_kw REAL NOT NULL DEFAULT 0 CHECK (battery_charge_kw >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    last_settled_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    UNIQUE (province_id, locality_id, site_name),
    CHECK (battery_remaining_kwh <= battery_capacity_kwh)
  );
  CREATE INDEX IF NOT EXISTS idx_mobile_sites_location
    ON locality_mobile_network_sites(province_id, locality_id, active);

  CREATE TABLE IF NOT EXISTS locality_mobile_network_site_coverage (
    site_id TEXT NOT NULL REFERENCES locality_mobile_network_sites(id) ON DELETE CASCADE,
    neighborhood TEXT NOT NULL COLLATE NOCASE,
    signal_percent REAL NOT NULL DEFAULT 100 CHECK (signal_percent BETWEEN 0 AND 100),
    background_users INTEGER NOT NULL DEFAULT 0 CHECK (background_users >= 0),
    background_traffic_mbps REAL NOT NULL DEFAULT 0 CHECK (background_traffic_mbps >= 0),
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (site_id, neighborhood)
  );
  CREATE INDEX IF NOT EXISTS idx_mobile_site_coverage_neighborhood
    ON locality_mobile_network_site_coverage(neighborhood, site_id);

  CREATE TABLE IF NOT EXISTS locality_mobile_network_site_incidents (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES locality_mobile_network_sites(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    failure_type TEXT NOT NULL CHECK (failure_type IN ('equipment_failure','power_system_failure','backhaul_failure')),
    severity TEXT NOT NULL CHECK (severity IN ('minor','major','critical')),
    reason TEXT NOT NULL DEFAULT '',
    previous_active INTEGER NOT NULL CHECK (previous_active IN (0,1)),
    affected_neighborhoods_json TEXT NOT NULL DEFAULT '[]',
    required_work INTEGER NOT NULL CHECK (required_work BETWEEN 1 AND 100),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','cancelled')),
    maintenance_order_id TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    restoration_notified_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_mobile_site_incident
    ON locality_mobile_network_site_incidents(site_id) WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS idx_mobile_site_incidents_location
    ON locality_mobile_network_site_incidents(province_id, locality_id, status, created_at DESC);
`);

const mobileIncidentColumns = db.pragma("table_info(locality_mobile_network_site_incidents)") as { name: string }[];
if (!mobileIncidentColumns.some(column => column.name === "restoration_notified_at")) {
  db.exec("ALTER TABLE locality_mobile_network_site_incidents ADD COLUMN restoration_notified_at TEXT");
}

// National SEN reference data, kept separate from the simulated province/circuit
// allocation so national forecasts are never presented as exact local schedules.
// Local water distribution is coupled to the same locality electricity state.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_water_infrastructure (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    source_name TEXT NOT NULL DEFAULT 'Fuente local',
    source_capacity_m3_day REAL NOT NULL DEFAULT 0 CHECK (source_capacity_m3_day >= 0),
    daily_demand_m3 REAL NOT NULL DEFAULT 0 CHECK (daily_demand_m3 >= 0),
    storage_capacity_m3 REAL NOT NULL DEFAULT 0 CHECK (storage_capacity_m3 >= 0),
    stored_volume_m3 REAL NOT NULL DEFAULT 0 CHECK (stored_volume_m3 >= 0),
    pump_power_kw REAL NOT NULL DEFAULT 0 CHECK (pump_power_kw >= 0),
    backup_power_kw REAL NOT NULL DEFAULT 0 CHECK (backup_power_kw >= 0),
    energy_kwh_per_m3 REAL NOT NULL DEFAULT 1 CHECK (energy_kwh_per_m3 > 0),
    network_condition_percent REAL NOT NULL DEFAULT 100 CHECK (network_condition_percent BETWEEN 0 AND 100),
    last_status TEXT NOT NULL DEFAULT 'unconfigured'
      CHECK (last_status IN ('unconfigured','stable','low_pressure','restricted','outage')),
    last_settled_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (province_id, locality_id),
    CHECK (stored_volume_m3 <= storage_capacity_m3)
  );
  CREATE INDEX IF NOT EXISTS idx_locality_water_status
    ON locality_water_infrastructure(province_id, last_status, locality_id);

  CREATE TABLE IF NOT EXISTS locality_water_events (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    previous_status TEXT NOT NULL,
    current_status TEXT NOT NULL,
    pressure_percent INTEGER NOT NULL CHECK (pressure_percent BETWEEN 0 AND 100),
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_locality_water_events
    ON locality_water_events(province_id, locality_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS locality_water_sectors (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    neighborhood TEXT NOT NULL COLLATE NOCASE,
    pipe_condition_percent REAL NOT NULL DEFAULT 100
      CHECK (pipe_condition_percent BETWEEN 0 AND 100),
    valve_open INTEGER NOT NULL DEFAULT 1 CHECK (valve_open IN (0,1)),
    last_status TEXT NOT NULL DEFAULT 'unconfigured'
      CHECK (last_status IN ('unconfigured','stable','low_pressure','restricted','outage')),
    last_pressure_percent INTEGER NOT NULL DEFAULT 0
      CHECK (last_pressure_percent BETWEEN 0 AND 100),
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (province_id, locality_id, neighborhood)
  );
  CREATE INDEX IF NOT EXISTS idx_locality_water_sectors
    ON locality_water_sectors(province_id, locality_id, neighborhood);

  CREATE TABLE IF NOT EXISTS locality_water_sector_events (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    neighborhood TEXT NOT NULL COLLATE NOCASE,
    previous_status TEXT NOT NULL,
    current_status TEXT NOT NULL,
    pressure_percent INTEGER NOT NULL CHECK (pressure_percent BETWEEN 0 AND 100),
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_locality_water_sector_events
    ON locality_water_sector_events(province_id, locality_id, neighborhood, created_at DESC);

  CREATE TABLE IF NOT EXISTS locality_water_incidents (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    neighborhood TEXT NOT NULL DEFAULT '',
    asset_key TEXT NOT NULL,
    failure_type TEXT NOT NULL
      CHECK (failure_type IN ('pipe_break','valve_failure','pump_failure','source_failure')),
    severity TEXT NOT NULL CHECK (severity IN ('minor','major','critical')),
    reason TEXT NOT NULL DEFAULT '',
    previous_pipe_condition_percent REAL,
    previous_valve_open INTEGER CHECK (previous_valve_open IN (0,1)),
    previous_pump_power_kw REAL,
    previous_source_capacity_m3_day REAL,
    required_work INTEGER NOT NULL CHECK (required_work BETWEEN 1 AND 100),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','cancelled')),
    maintenance_order_id TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_water_incident_per_asset
    ON locality_water_incidents(province_id, locality_id, asset_key)
    WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS idx_locality_water_incidents
    ON locality_water_incidents(province_id, locality_id, status, created_at DESC);

  -- Household meters allocate a share of the locality's aggregate water demand.
  -- The meter is an accounting/readout ledger; it does not subtract the volume
  -- from the reservoir a second time because the locality model already settles
  -- the configured aggregate demand.
  CREATE TABLE IF NOT EXISTS housing_water_meters (
    residence_id TEXT PRIMARY KEY REFERENCES housing_residences(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL UNIQUE REFERENCES characters(id) ON DELETE CASCADE,
    daily_allocation_m3 REAL NOT NULL DEFAULT 0.25 CHECK (daily_allocation_m3 >= 0),
    cumulative_consumption_m3 REAL NOT NULL DEFAULT 0 CHECK (cumulative_consumption_m3 >= 0),
    last_period_consumption_m3 REAL NOT NULL DEFAULT 0 CHECK (last_period_consumption_m3 >= 0),
    last_reading_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_housing_water_meters_character
    ON housing_water_meters(character_id);

  CREATE TABLE IF NOT EXISTS housing_water_meter_readings (
    id TEXT PRIMARY KEY,
    residence_id TEXT NOT NULL REFERENCES housing_residences(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    period_consumption_m3 REAL NOT NULL CHECK (period_consumption_m3 >= 0),
    cumulative_consumption_m3 REAL NOT NULL CHECK (cumulative_consumption_m3 >= 0),
    pressure_percent INTEGER NOT NULL CHECK (pressure_percent BETWEEN 0 AND 100),
    service_status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_housing_water_meter_readings
    ON housing_water_meter_readings(character_id, created_at DESC);

  INSERT OR IGNORE INTO housing_water_meters
    (residence_id, character_id, daily_allocation_m3, cumulative_consumption_m3,
     last_period_consumption_m3, last_reading_at, updated_at)
  SELECT id, character_id, 0.25, 0, 0, created_at, created_at
  FROM housing_residences;
`);

// Fictitious household electricity consumption. The meter is persistent and
// advances from the simulated local circuit state, never from external grid feeds.
db.exec(`
  CREATE TABLE IF NOT EXISTS housing_electricity_meters (
    residence_id TEXT PRIMARY KEY REFERENCES housing_residences(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL UNIQUE REFERENCES characters(id) ON DELETE CASCADE,
    billing_period TEXT NOT NULL,
    period_consumption_kwh REAL NOT NULL DEFAULT 0 CHECK (period_consumption_kwh >= 0),
    cumulative_consumption_kwh REAL NOT NULL DEFAULT 0 CHECK (cumulative_consumption_kwh >= 0),
    last_settled_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_housing_electricity_meters_character
    ON housing_electricity_meters(character_id);
  INSERT OR IGNORE INTO housing_electricity_meters
    (residence_id, character_id, billing_period, period_consumption_kwh,
      cumulative_consumption_kwh, last_settled_at, updated_at)
  SELECT id, character_id, substr(created_at, 1, 7), 0, 0, created_at, created_at
  FROM housing_residences;
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS national_power_observations (
    date TEXT PRIMARY KEY,
    peak_available_mw REAL NOT NULL CHECK (peak_available_mw >= 0),
    peak_demand_mw REAL NOT NULL CHECK (peak_demand_mw >= 0),
    peak_deficit_mw REAL NOT NULL CHECK (peak_deficit_mw >= 0),
    forecast_affected_mw REAL NOT NULL CHECK (forecast_affected_mw >= 0),
    source_name TEXT NOT NULL,
    source_url TEXT NOT NULL,
    source_data_url TEXT NOT NULL,
    source_note TEXT NOT NULL,
    caveat TEXT NOT NULL,
    imported_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_national_power_observations_date
    ON national_power_observations(date DESC);
`);

// The provincial feed preserves each electric company's own daily report.
// Rows are never combined into a national total or ranked across provinces.
db.exec(`
  CREATE TABLE IF NOT EXISTS province_power_observations (
    date TEXT NOT NULL,
    province_id TEXT NOT NULL,
    province_name TEXT NOT NULL,
    source_name TEXT NOT NULL,
    max_outage_mw REAL,
    max_outage_time TEXT,
    share_of_national_pct REAL,
    latest_outage_mw REAL,
    latest_outage_time TEXT,
    latest_served_mw REAL,
    latest_served_time TEXT,
    service_hours_min REAL,
    service_hours_max REAL,
    circuits_affected INTEGER,
    average_outage TEXT,
    longest_outage_circuit TEXT,
    longest_outage_duration TEXT,
    highlights_json TEXT NOT NULL DEFAULT '[]',
    source_posts_json TEXT NOT NULL DEFAULT '[]',
    feed_updated_at TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    PRIMARY KEY (date, province_id)
  );
  CREATE INDEX IF NOT EXISTS idx_province_power_observations_history
    ON province_power_observations(province_id, date DESC);
`);

// Provincial electric generation, dispatch and locality feeder circuits.
// Values are gameplay grid inputs unless explicitly sourced later; they must not
// be presented as current real-world MW telemetry.
db.exec(`
  CREATE TABLE IF NOT EXISTS province_power_grid (
    province_id TEXT PRIMARY KEY,
    default_mode TEXT NOT NULL DEFAULT 'manual'
      CHECK (default_mode IN ('manual','rotational','managed')),
    available_generation_kw REAL NOT NULL DEFAULT 0 CHECK (available_generation_kw >= 0),
    total_demand_kw REAL NOT NULL DEFAULT 0 CHECK (total_demand_kw >= 0),
    rotation_cycle_minutes INTEGER NOT NULL DEFAULT 120 CHECK (rotation_cycle_minutes BETWEEN 15 AND 1440),
    rotation_outage_minutes INTEGER NOT NULL DEFAULT 0 CHECK (rotation_outage_minutes BETWEEN 0 AND 1439),
    cycle_started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS locality_power_circuits (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    circuit_code TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'inherit'
      CHECK (mode IN ('inherit','manual','rotational','managed')),
    priority INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
    demand_kw REAL NOT NULL DEFAULT 0 CHECK (demand_kw >= 0),
    backup_power_kw REAL NOT NULL DEFAULT 0 CHECK (backup_power_kw >= 0),
    rotation_offset_minutes INTEGER NOT NULL DEFAULT 0 CHECK (rotation_offset_minutes BETWEEN 0 AND 1439),
    is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0,1)),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id)
  );
  CREATE INDEX IF NOT EXISTS idx_locality_power_circuits_priority
    ON locality_power_circuits(province_id, is_enabled, priority, locality_id);

  CREATE TABLE IF NOT EXISTS power_generation_units (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    unit_code TEXT NOT NULL,
    name TEXT NOT NULL,
    generation_type TEXT NOT NULL
      CHECK (generation_type IN ('thermal','hydro','solar','wind','diesel','battery','other')),
    capacity_kw REAL NOT NULL CHECK (capacity_kw > 0),
    available_percent REAL NOT NULL DEFAULT 100 CHECK (available_percent BETWEEN 0 AND 100),
    fuel_percent REAL NOT NULL DEFAULT 100 CHECK (fuel_percent BETWEEN 0 AND 100),
    condition_percent REAL NOT NULL DEFAULT 100 CHECK (condition_percent BETWEEN 0 AND 100),
    status TEXT NOT NULL DEFAULT 'online'
      CHECK (status IN ('online','maintenance','offline')),
    updated_at TEXT NOT NULL,
    UNIQUE (province_id, unit_code)
  );
  CREATE INDEX IF NOT EXISTS idx_power_generation_units_province
    ON power_generation_units(province_id, status);

  CREATE TABLE IF NOT EXISTS power_grid_events (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    circuit_code TEXT NOT NULL DEFAULT '',
    previous_available INTEGER NOT NULL CHECK (previous_available IN (0,1)),
    current_available INTEGER NOT NULL CHECK (current_available IN (0,1)),
    mode TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'simulation'
      CHECK (source IN ('admin','schedule','dispatch')),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_power_grid_events_locality
    ON power_grid_events(province_id, locality_id, created_at);

  -- Individual generator tanks are filled from the provincial electric
  -- company's warehouse stock; active units consume fuel during server ticks.
  CREATE TABLE IF NOT EXISTS power_generation_fuel_profiles (
    unit_id TEXT PRIMARY KEY REFERENCES power_generation_units(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    tank_capacity_liters REAL NOT NULL CHECK (tank_capacity_liters > 0),
    fuel_quantity_liters REAL NOT NULL DEFAULT 0 CHECK (fuel_quantity_liters >= 0),
    consumption_liters_per_hour REAL NOT NULL DEFAULT 0 CHECK (consumption_liters_per_hour >= 0),
    condition_wear_percent_per_hour REAL NOT NULL DEFAULT 0 CHECK (condition_wear_percent_per_hour BETWEEN 0 AND 10),
    last_settled_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (fuel_quantity_liters <= tank_capacity_liters)
  );
  CREATE INDEX IF NOT EXISTS idx_power_generation_fuel_profiles_locality
    ON power_generation_fuel_profiles(province_id, locality_id);

  CREATE TABLE IF NOT EXISTS power_generation_fuel_events (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    unit_id TEXT NOT NULL REFERENCES power_generation_units(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('refuel','consumption')),
    quantity_liters REAL NOT NULL CHECK (quantity_liters > 0),
    remaining_liters REAL NOT NULL CHECK (remaining_liters >= 0),
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_power_generation_fuel_events_unit
    ON power_generation_fuel_events(unit_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS power_generation_incidents (
    id TEXT PRIMARY KEY,
    generator_unit_id TEXT NOT NULL REFERENCES power_generation_units(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    failure_type TEXT NOT NULL CHECK (failure_type IN ('manual','wear','overheat','fuel_system','mechanical','electrical')),
    severity TEXT NOT NULL CHECK (severity IN ('minor','major','critical')),
    reason TEXT NOT NULL DEFAULT '',
    condition_before_percent REAL NOT NULL CHECK (condition_before_percent BETWEEN 0 AND 100),
    condition_after_percent REAL NOT NULL CHECK (condition_after_percent BETWEEN 0 AND 100),
    previous_status TEXT NOT NULL CHECK (previous_status IN ('online','maintenance','offline')),
    required_work INTEGER NOT NULL CHECK (required_work BETWEEN 1 AND 100),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','cancelled')),
    maintenance_order_id TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_power_incident_per_unit
    ON power_generation_incidents(generator_unit_id) WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS idx_power_generation_incidents_locality
    ON power_generation_incidents(province_id, locality_id, status, created_at DESC);

  -- Shared provincial batteries store finite kWh and settle their last grid
  -- flow over elapsed server time, so repeated API reads cannot multiply energy.
  CREATE TABLE IF NOT EXISTS power_storage_units (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    unit_code TEXT NOT NULL,
    name TEXT NOT NULL,
    energy_capacity_kwh REAL NOT NULL CHECK (energy_capacity_kwh > 0),
    energy_stored_kwh REAL NOT NULL DEFAULT 0 CHECK (energy_stored_kwh >= 0),
    max_output_kw REAL NOT NULL CHECK (max_output_kw > 0),
    max_charge_kw REAL NOT NULL DEFAULT 0 CHECK (max_charge_kw >= 0),
    efficiency_percent REAL NOT NULL DEFAULT 90 CHECK (efficiency_percent BETWEEN 1 AND 100),
    status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','maintenance','offline')),
    last_flow_kw REAL NOT NULL DEFAULT 0,
    last_settled_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (province_id, unit_code),
    CHECK (energy_stored_kwh <= energy_capacity_kwh)
  );
  CREATE INDEX IF NOT EXISTS idx_power_storage_units_province
    ON power_storage_units(province_id, status, unit_code);

  CREATE TABLE IF NOT EXISTS power_storage_events (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    storage_unit_id TEXT NOT NULL REFERENCES power_storage_units(id) ON DELETE CASCADE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('grid_charge','grid_discharge','admin_adjustment')),
    quantity_kwh REAL NOT NULL CHECK (quantity_kwh > 0),
    energy_after_kwh REAL NOT NULL CHECK (energy_after_kwh >= 0),
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_power_storage_events_unit
    ON power_storage_events(storage_unit_id, created_at DESC);
`);

// Reference measurements calibrate the province-wide mobile network simulation.
// Keep source metadata alongside the values so the game never presents these
// user-initiated samples as a guaranteed or real-time connection speed.
db.exec(`
  CREATE TABLE IF NOT EXISTS province_telecom_observations (
    province_id TEXT PRIMARY KEY,
    download_mbps REAL NOT NULL CHECK (download_mbps >= 0),
    upload_mbps REAL NOT NULL CHECK (upload_mbps >= 0),
    latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
    sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
    source_name TEXT NOT NULL,
    source_url TEXT NOT NULL,
    measurement_window_hours INTEGER NOT NULL DEFAULT 168,
    measurement_time_note TEXT NOT NULL,
    imported_at TEXT NOT NULL
  );
`);

const seedTelecomObservation = db.prepare(`INSERT OR IGNORE INTO province_telecom_observations
  (province_id, download_mbps, upload_mbps, latency_ms, sample_count,
    source_name, source_url, measurement_window_hours, measurement_time_note, imported_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const telecomImportTime = new Date().toISOString();
for (const observation of PROVINCE_TELECOM_OBSERVATIONS) {
  seedTelecomObservation.run(
    observation.provinceId,
    observation.downloadMbps,
    observation.uploadMbps,
    observation.latencyMs,
    observation.sampleCount,
    TELECOM_OBSERVATION_SOURCE.name,
    TELECOM_OBSERVATION_SOURCE.url,
    TELECOM_OBSERVATION_SOURCE.windowHours,
    TELECOM_OBSERVATION_SOURCE.timestampNote,
    telecomImportTime
  );
}

db.exec(`
  CREATE TABLE IF NOT EXISTS national_telecom_observations (
    id TEXT PRIMARY KEY CHECK (id = 'cuba'),
    status TEXT NOT NULL,
    index_value INTEGER CHECK (index_value BETWEEN 0 AND 100),
    download_mbps REAL CHECK (download_mbps >= 0),
    latency_ms REAL CHECK (latency_ms >= 0),
    source_updated_text TEXT,
    source_name TEXT NOT NULL,
    source_url TEXT NOT NULL,
    retrieved_at TEXT NOT NULL
  );
`);



// Public enterprises persist the operating capacity produced by the shared
// electricity and mobile-network state of each locality.
db.exec(`
  CREATE TABLE IF NOT EXISTS public_enterprise_financial_accounts (
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (company_id, province_id, locality_id)
  );
  CREATE TABLE IF NOT EXISTS public_enterprise_financial_movements (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('income','expense')),
    category TEXT NOT NULL CHECK (category IN ('budget_allocation','service_revenue','sales_revenue','salary','fuel','spare_parts','maintenance','logistics','operating_cost','adjustment')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    balance_after_cents INTEGER NOT NULL CHECK (balance_after_cents >= 0),
    description TEXT NOT NULL DEFAULT '',
    reference_id TEXT,
    actor_character_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_public_finance_history
    ON public_enterprise_financial_movements(company_id, province_id, locality_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_public_finance_category
    ON public_enterprise_financial_movements(company_id, province_id, category, movement_type, created_at);

  CREATE TABLE IF NOT EXISTS public_enterprise_operations (
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    operating_percent INTEGER NOT NULL CHECK (operating_percent BETWEEN 0 AND 100),
    status TEXT NOT NULL CHECK (status IN ('operational','strained','limited','critical','stopped')),
    electricity_available INTEGER NOT NULL CHECK (electricity_available IN (0,1)),
    mobile_network_available INTEGER NOT NULL CHECK (mobile_network_available IN (0,1)),
    network_quality_score INTEGER CHECK (network_quality_score BETWEEN 0 AND 100),
    restrictions_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (company_id, province_id, locality_id)
  );
  CREATE INDEX IF NOT EXISTS idx_public_enterprise_operations_locality
    ON public_enterprise_operations(province_id, locality_id, status);

  CREATE TABLE IF NOT EXISTS public_enterprise_operation_history (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    previous_percent INTEGER NOT NULL,
    current_percent INTEGER NOT NULL,
    previous_status TEXT NOT NULL,
    current_status TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    changed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_public_enterprise_operation_history
    ON public_enterprise_operation_history(company_id, province_id, locality_id, changed_at);

  -- Resource levels are explicit simulation controls, not measured real-world
  -- inventory. Defaults preserve full baseline capacity until configured.
  CREATE TABLE IF NOT EXISTS public_enterprise_resource_controls (
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    staffing_coverage_percent INTEGER NOT NULL DEFAULT 100 CHECK (staffing_coverage_percent BETWEEN 0 AND 100),
    fuel_reserve_percent INTEGER NOT NULL DEFAULT 100 CHECK (fuel_reserve_percent BETWEEN 0 AND 100),
    spare_parts_percent INTEGER NOT NULL DEFAULT 100 CHECK (spare_parts_percent BETWEEN 0 AND 100),
    equipment_condition_percent INTEGER NOT NULL DEFAULT 100 CHECK (equipment_condition_percent BETWEEN 0 AND 100),
    notes TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (company_id, province_id, locality_id)
  );
  CREATE INDEX IF NOT EXISTS idx_public_enterprise_resources_locality
    ON public_enterprise_resource_controls(province_id, locality_id, company_id);

  CREATE TABLE IF NOT EXISTS public_enterprise_resource_history (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    previous_staffing_percent INTEGER NOT NULL,
    current_staffing_percent INTEGER NOT NULL,
    previous_fuel_percent INTEGER NOT NULL,
    current_fuel_percent INTEGER NOT NULL,
    previous_spares_percent INTEGER NOT NULL,
    current_spares_percent INTEGER NOT NULL,
    previous_equipment_percent INTEGER NOT NULL,
    current_equipment_percent INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    changed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_public_enterprise_resource_history
    ON public_enterprise_resource_history(company_id, province_id, locality_id, changed_at);
`);



// Abstract day/night standby rosters for public enterprises.
db.exec(`
  CREATE TABLE IF NOT EXISTS public_enterprise_staffing (
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    required_staff_count INTEGER NOT NULL DEFAULT 6 CHECK (required_staff_count BETWEEN 1 AND 100),
    npc_day_staff_count INTEGER NOT NULL DEFAULT 3 CHECK (npc_day_staff_count BETWEEN 0 AND 100),
    npc_night_staff_count INTEGER NOT NULL DEFAULT 2 CHECK (npc_night_staff_count BETWEEN 0 AND 100),
    day_shift_start_hour INTEGER NOT NULL DEFAULT 6 CHECK (day_shift_start_hour BETWEEN 0 AND 23),
    day_shift_end_hour INTEGER NOT NULL DEFAULT 18 CHECK (day_shift_end_hour BETWEEN 0 AND 23),
    updated_at TEXT NOT NULL,
    PRIMARY KEY(company_id, province_id, locality_id),
    CHECK (npc_day_staff_count <= required_staff_count),
    CHECK (npc_night_staff_count <= required_staff_count),
    CHECK (day_shift_start_hour <> day_shift_end_hour)
  );
  CREATE INDEX IF NOT EXISTS idx_public_enterprise_staffing_locality
    ON public_enterprise_staffing(province_id, locality_id, company_id);
`);

// Persistent operational records for public enterprise staff and consumable inventories.
db.exec(`
  CREATE TABLE IF NOT EXISTS public_enterprise_npc_staff (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    roster_slot INTEGER NOT NULL CHECK (roster_slot > 0),
    shift_type TEXT NOT NULL CHECK (shift_type IN ('day','night')),
    display_name TEXT NOT NULL,
    job_title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','leave','inactive')),
    created_at TEXT NOT NULL,
    UNIQUE(company_id, province_id, locality_id, shift_type, roster_slot)
  );
  CREATE INDEX IF NOT EXISTS idx_public_npc_staff_shift
    ON public_enterprise_npc_staff(company_id, province_id, locality_id, shift_type, status);
  CREATE TABLE IF NOT EXISTS public_enterprise_stock (
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    resource_type TEXT NOT NULL CHECK (resource_type IN ('fuel','spare_parts')),
    quantity_units INTEGER NOT NULL CHECK (quantity_units >= 0),
    capacity_units INTEGER NOT NULL CHECK (capacity_units > 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY(company_id, province_id, locality_id, resource_type),
    CHECK (quantity_units <= capacity_units)
  );
  CREATE INDEX IF NOT EXISTS idx_public_enterprise_stock_locality
    ON public_enterprise_stock(province_id, locality_id, company_id);
  CREATE TABLE IF NOT EXISTS public_enterprise_resource_prices (
    company_id TEXT NOT NULL,
    resource_type TEXT NOT NULL CHECK (resource_type IN ('fuel','spare_parts')),
    unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents > 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY(company_id, resource_type)
  );
  CREATE TABLE IF NOT EXISTS public_enterprise_cost_obligations (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    stock_movement_id TEXT NOT NULL UNIQUE,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    resource_type TEXT NOT NULL CHECK (resource_type IN ('fuel','spare_parts')),
    quantity_units INTEGER NOT NULL CHECK (quantity_units > 0),
    unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents > 0),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid')),
    paid_movement_id TEXT,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    paid_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_public_cost_obligations_account
    ON public_enterprise_cost_obligations(company_id, province_id, locality_id, status, created_at);
  CREATE TABLE IF NOT EXISTS public_enterprise_stock_movements (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    resource_type TEXT NOT NULL CHECK (resource_type IN ('fuel','spare_parts')),
    movement_type TEXT NOT NULL CHECK (movement_type IN ('opening_balance','admin_restock','admin_adjustment','operational_consumption','supply_transfer_out','supply_transfer_in')),
    quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
    quantity_after INTEGER NOT NULL CHECK (quantity_after >= 0),
    reason TEXT NOT NULL DEFAULT '',
    actor_character_id TEXT,
    reference_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_public_stock_movements_history
    ON public_enterprise_stock_movements(company_id, province_id, locality_id, resource_type, created_at);

  CREATE TABLE IF NOT EXISTS public_enterprise_supply_deliveries (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    company_id TEXT NOT NULL,
    origin_company_id TEXT NOT NULL,
    resource_type TEXT NOT NULL CHECK (resource_type IN ('fuel','spare_parts')),
    origin_province_id TEXT NOT NULL,
    origin_locality_id TEXT NOT NULL,
    destination_province_id TEXT NOT NULL,
    destination_locality_id TEXT NOT NULL,
    quantity_units INTEGER NOT NULL CHECK (quantity_units > 0),
    transport_company_id TEXT NOT NULL DEFAULT 'transporte-provincial',
    transport_staff_id TEXT NOT NULL REFERENCES public_enterprise_npc_staff(id),
    transport_vehicle_id TEXT REFERENCES fleet_vehicles(id) ON DELETE SET NULL,
    transport_fuel_units INTEGER NOT NULL DEFAULT 0 CHECK (transport_fuel_units >= 0),
    status TEXT NOT NULL DEFAULT 'in_transit'
      CHECK (status IN ('in_transit','arrived','delivered','cancelled')),
    departure_at TEXT NOT NULL,
    arrival_at TEXT NOT NULL,
    delivered_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_public_supply_delivery_arrival
    ON public_enterprise_supply_deliveries(status, arrival_at);
  CREATE INDEX IF NOT EXISTS idx_public_supply_delivery_destination
    ON public_enterprise_supply_deliveries(company_id, destination_province_id, destination_locality_id, resource_type, status);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_public_supply_delivery
    ON public_enterprise_supply_deliveries(company_id, resource_type, destination_province_id, destination_locality_id)
    WHERE status IN ('in_transit','arrived');

  -- General freight trucks/vans serving state-enterprise warehouses.
  CREATE TABLE IF NOT EXISTS public_enterprise_supply_vehicles (
    vehicle_id TEXT PRIMARY KEY REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
    capacity_units INTEGER NOT NULL CHECK (capacity_units BETWEEN 1 AND 100000),
    current_province_id TEXT NOT NULL,
    current_locality_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'available'
      CHECK (status IN ('available','in_transit','arrived','maintenance')),
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_public_supply_vehicles_location
    ON public_enterprise_supply_vehicles(current_province_id, current_locality_id, status);
`);

// Additive migration for deliveries created by earlier builds of the supply module.
const publicSupplyDeliveryColumns = db.pragma("table_info(public_enterprise_supply_deliveries)") as { name: string }[];
if (publicSupplyDeliveryColumns.length
  && !publicSupplyDeliveryColumns.some((column) => column.name === "origin_company_id")) {
  db.exec("ALTER TABLE public_enterprise_supply_deliveries ADD COLUMN origin_company_id TEXT NOT NULL DEFAULT 'empresa-electrica'");
}
if (publicSupplyDeliveryColumns.length
  && !publicSupplyDeliveryColumns.some((column) => column.name === "transport_vehicle_id")) {
  db.exec("ALTER TABLE public_enterprise_supply_deliveries ADD COLUMN transport_vehicle_id TEXT REFERENCES fleet_vehicles(id) ON DELETE SET NULL");
}

// Migrate the stock ledger so inter-locality transfers have explicit movement types.
// The rebuild is safe to repeat: it runs only while the old CHECK constraint is present.
const stockMovementTable = db.prepare(
  "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'public_enterprise_stock_movements'"
).get() as { sql: string } | undefined;
if (stockMovementTable?.sql && !stockMovementTable.sql.includes("supply_transfer_in")) {
  db.transaction(() => {
    db.exec(`
      DROP INDEX IF EXISTS idx_public_stock_movements_history;
      CREATE TABLE public_enterprise_stock_movements_next (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        company_id TEXT NOT NULL,
        province_id TEXT NOT NULL,
        locality_id TEXT NOT NULL,
        resource_type TEXT NOT NULL CHECK (resource_type IN ('fuel','spare_parts')),
        movement_type TEXT NOT NULL CHECK (movement_type IN ('opening_balance','admin_restock','admin_adjustment','operational_consumption','supply_transfer_out','supply_transfer_in')),
        quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
        quantity_after INTEGER NOT NULL CHECK (quantity_after >= 0),
        reason TEXT NOT NULL DEFAULT '',
        actor_character_id TEXT,
        reference_id TEXT,
        created_at TEXT NOT NULL
      );
      INSERT INTO public_enterprise_stock_movements_next
        (id, idempotency_key, company_id, province_id, locality_id, resource_type,
         movement_type, quantity_delta, quantity_after, reason, actor_character_id, reference_id, created_at)
      SELECT id, idempotency_key, company_id, province_id, locality_id, resource_type,
        movement_type, quantity_delta, quantity_after, reason, actor_character_id, reference_id, created_at
      FROM public_enterprise_stock_movements;
      DROP TABLE public_enterprise_stock_movements;
      ALTER TABLE public_enterprise_stock_movements_next RENAME TO public_enterprise_stock_movements;
      CREATE INDEX idx_public_stock_movements_history
        ON public_enterprise_stock_movements(company_id, province_id, locality_id, resource_type, created_at);
    `);
  })();
}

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

const playerMessageColumns = db.pragma("table_info(player_messages)") as { name: string }[];
if (!playerMessageColumns.some((column) => column.name === "send_status")) {
  db.exec("ALTER TABLE player_messages ADD COLUMN send_status TEXT NOT NULL DEFAULT 'sent' CHECK (send_status IN ('queued','sending','sent'))");
}
if (!playerMessageColumns.some((column) => column.name === "send_after")) {
  db.exec("ALTER TABLE player_messages ADD COLUMN send_after TEXT");
}
if (!playerMessageColumns.some((column) => column.name === "send_delay_ms")) {
  db.exec("ALTER TABLE player_messages ADD COLUMN send_delay_ms INTEGER NOT NULL DEFAULT 0 CHECK (send_delay_ms >= 0)");
}
if (!playerMessageColumns.some((column) => column.name === "client_message_id")) {
  db.exec("ALTER TABLE player_messages ADD COLUMN client_message_id TEXT");
}
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_messages_sender_outbox
    ON player_messages(sender_character_id, send_status, send_after);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_id
    ON player_messages(sender_character_id, client_message_id)
    WHERE client_message_id IS NOT NULL;
`);


// Friend connections for the in-game text-only social network MiBarrio.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_social_friendships (
    requester_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    target_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
    created_at TEXT NOT NULL,
    responded_at TEXT,
    PRIMARY KEY (requester_character_id, target_character_id),
    CHECK (requester_character_id <> target_character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_social_friendships_inbox
    ON player_social_friendships(target_character_id, status, created_at);
  CREATE INDEX IF NOT EXISTS idx_social_friendships_outbox
    ON player_social_friendships(requester_character_id, status, created_at);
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

  CREATE TABLE IF NOT EXISTS player_work_contributions (
    id TEXT PRIMARY KEY,
    shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
    incident_id TEXT NOT NULL REFERENCES locality_service_incidents(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    work_points INTEGER NOT NULL DEFAULT 1 CHECK (work_points = 1),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_work_contributions_incident
    ON player_work_contributions(incident_id, created_at);

  CREATE TABLE IF NOT EXISTS public_enterprise_maintenance_orders (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    source_incident_id TEXT UNIQUE REFERENCES locality_service_incidents(id) ON DELETE SET NULL,
    job_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','emergency')),
    required_work INTEGER NOT NULL CHECK (required_work BETWEEN 1 AND 100),
    completed_work INTEGER NOT NULL DEFAULT 0 CHECK (completed_work >= 0),
    fuel_units_per_work INTEGER NOT NULL DEFAULT 5 CHECK (fuel_units_per_work BETWEEN 0 AND 1000),
    spare_parts_units_per_work INTEGER NOT NULL DEFAULT 1 CHECK (spare_parts_units_per_work BETWEEN 0 AND 100),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','completed','cancelled')),
    created_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_public_maintenance_locality
    ON public_enterprise_maintenance_orders(province_id, locality_id, status, priority, created_at);
  CREATE INDEX IF NOT EXISTS idx_public_maintenance_company
    ON public_enterprise_maintenance_orders(company_id, province_id, locality_id, status);

  CREATE TABLE IF NOT EXISTS public_enterprise_maintenance_contributions (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES public_enterprise_maintenance_orders(id) ON DELETE CASCADE,
    shift_id TEXT NOT NULL UNIQUE REFERENCES player_work_shifts(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    work_points INTEGER NOT NULL DEFAULT 1 CHECK (work_points = 1),
    fuel_units INTEGER NOT NULL DEFAULT 0 CHECK (fuel_units >= 0),
    spare_parts_units INTEGER NOT NULL DEFAULT 0 CHECK (spare_parts_units >= 0),
    created_at TEXT NOT NULL,
    UNIQUE(order_id, shift_id)
  );
  CREATE INDEX IF NOT EXISTS idx_public_maintenance_contributions_order
    ON public_enterprise_maintenance_contributions(order_id, created_at);

  -- NPC repair work is recorded separately from player shifts. The work index
  -- makes each simulated repair point idempotent across retries and restarts.
  CREATE TABLE IF NOT EXISTS public_enterprise_npc_maintenance_contributions (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES public_enterprise_maintenance_orders(id) ON DELETE CASCADE,
    work_index INTEGER NOT NULL CHECK (work_index > 0),
    npc_staff_id TEXT NOT NULL REFERENCES public_enterprise_npc_staff(id),
    idempotency_key TEXT NOT NULL UNIQUE,
    fuel_units INTEGER NOT NULL DEFAULT 0 CHECK (fuel_units >= 0),
    spare_parts_units INTEGER NOT NULL DEFAULT 0 CHECK (spare_parts_units >= 0),
    created_at TEXT NOT NULL,
    UNIQUE(order_id, work_index)
  );
  CREATE INDEX IF NOT EXISTS idx_public_npc_maintenance_order
    ON public_enterprise_npc_maintenance_contributions(order_id, created_at);

  -- Persist NPC dispatches so repair work starts after the simulated arrival time.
  CREATE TABLE IF NOT EXISTS public_enterprise_npc_maintenance_assignments (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES public_enterprise_maintenance_orders(id) ON DELETE CASCADE,
    npc_staff_id TEXT NOT NULL REFERENCES public_enterprise_npc_staff(id),
    assigned_at TEXT NOT NULL,
    arrival_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'en_route'
      CHECK (status IN ('en_route','on_site','released','cancelled')),
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_active_npc_maintenance_order
    ON public_enterprise_npc_maintenance_assignments(order_id)
    WHERE status IN ('en_route','on_site');
  CREATE UNIQUE INDEX IF NOT EXISTS idx_active_npc_maintenance_staff
    ON public_enterprise_npc_maintenance_assignments(npc_staff_id)
    WHERE status IN ('en_route','on_site');
  CREATE INDEX IF NOT EXISTS idx_npc_maintenance_arrival
    ON public_enterprise_npc_maintenance_assignments(status, arrival_at);

  CREATE TABLE IF NOT EXISTS player_notifications (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('electricity', 'mobile_network')),
    type TEXT NOT NULL CHECK (type IN ('service_outage', 'service_restored')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    read_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_player_notifications_inbox
    ON player_notifications(character_id, read_at, created_at);
`);


// Safe upgrades for generator maintenance links and runtime condition wear.
const maintenanceOrderColumns = db.pragma("table_info(public_enterprise_maintenance_orders)") as { name: string }[];
if (!maintenanceOrderColumns.some((column) => column.name === "generator_unit_id")) {
  db.exec("ALTER TABLE public_enterprise_maintenance_orders ADD COLUMN generator_unit_id TEXT REFERENCES power_generation_units(id)");
}
if (!maintenanceOrderColumns.some((column) => column.name === "power_generation_incident_id")) {
  db.exec("ALTER TABLE public_enterprise_maintenance_orders ADD COLUMN power_generation_incident_id TEXT REFERENCES power_generation_incidents(id)");
}
if (!maintenanceOrderColumns.some((column) => column.name === "water_incident_id")) {
  db.exec("ALTER TABLE public_enterprise_maintenance_orders ADD COLUMN water_incident_id TEXT REFERENCES locality_water_incidents(id)");
}
if (!maintenanceOrderColumns.some((column) => column.name === "last_npc_work_at")) {
  db.exec("ALTER TABLE public_enterprise_maintenance_orders ADD COLUMN last_npc_work_at TEXT");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_maintenance_generator ON public_enterprise_maintenance_orders(generator_unit_id, status)");
db.exec("CREATE INDEX IF NOT EXISTS idx_maintenance_water_incident ON public_enterprise_maintenance_orders(water_incident_id, status)");

// Additive migration for incidents tied to an individual physical pipe segment.
const waterIncidentColumns = db.pragma("table_info(locality_water_incidents)") as { name: string }[];
if (!waterIncidentColumns.some(column => column.name === "pipe_segment_id")) {
  db.exec("ALTER TABLE locality_water_incidents ADD COLUMN pipe_segment_id TEXT");
  db.exec("ALTER TABLE locality_water_incidents ADD COLUMN previous_segment_condition_percent REAL");
  db.exec("ALTER TABLE locality_water_incidents ADD COLUMN previous_segment_valve_open INTEGER");
  db.exec("ALTER TABLE locality_water_incidents ADD COLUMN previous_segment_active INTEGER");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_water_incident_pipe_segment ON locality_water_incidents(pipe_segment_id, status)");

// Link maintenance orders to individual cellular site incidents.
const mobileSiteOrderColumns = db.pragma("table_info(public_enterprise_maintenance_orders)") as { name: string }[];
if (!mobileSiteOrderColumns.some(column => column.name === "mobile_network_site_incident_id")) {
  db.exec("ALTER TABLE public_enterprise_maintenance_orders ADD COLUMN mobile_network_site_incident_id TEXT");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_maintenance_mobile_site_incident ON public_enterprise_maintenance_orders(mobile_network_site_incident_id, status)");
const fuelProfileColumns = db.pragma("table_info(power_generation_fuel_profiles)") as { name: string }[];
if (!fuelProfileColumns.some((column) => column.name === "condition_wear_percent_per_hour")) {
  db.exec("ALTER TABLE power_generation_fuel_profiles ADD COLUMN condition_wear_percent_per_hour REAL NOT NULL DEFAULT 0 CHECK (condition_wear_percent_per_hour BETWEEN 0 AND 10)");
}



/*
 * Expand the existing service-notification category set with water.
 * SQLite cannot alter a CHECK constraint in place, so copy rows into a
 * replacement table. The inbox API and read-state workflow stay unchanged.
 */
const notificationCategorySql = db.prepare(`SELECT sql FROM sqlite_master
  WHERE type = 'table' AND name = 'player_notifications'`).get() as { sql: string } | undefined;
if (notificationCategorySql && !notificationCategorySql.sql.includes("'water'")) {
  db.exec(`
    BEGIN;
    CREATE TABLE player_notifications_rebuild (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
      category TEXT NOT NULL CHECK (category IN ('electricity', 'mobile_network', 'water')),
      type TEXT NOT NULL CHECK (type IN ('service_outage', 'service_restored')),
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      read_at TEXT
    );
    INSERT INTO player_notifications_rebuild
      (id, character_id, category, type, title, body, created_at, read_at)
    SELECT id, character_id, category, type, title, body, created_at, read_at
      FROM player_notifications;
    DROP TABLE player_notifications;
    ALTER TABLE player_notifications_rebuild RENAME TO player_notifications;
    CREATE INDEX idx_player_notifications_inbox
      ON player_notifications(character_id, read_at, created_at);
    COMMIT;
  `);
}

// Persistent CD OS notifications are additive to the older service-alert table.
// Existing player_notification rows remain readable without rebuilding saved data.
db.exec(`
  CREATE TABLE IF NOT EXISTS player_device_notifications (
    id TEXT PRIMARY KEY,
    character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (category IN ('communications','business')),
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    source_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT,
    UNIQUE(character_id, source_id)
  );
  CREATE INDEX IF NOT EXISTS idx_device_notifications_inbox
    ON player_device_notifications(character_id, read_at, created_at);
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

  CREATE TABLE IF NOT EXISTS locality_market_stock_movements (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    shop_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('opening_balance','sale','delivery_in','admin_adjustment')),
    quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
    quantity_after INTEGER NOT NULL CHECK (quantity_after >= 0),
    reference_id TEXT,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_market_stock_movements_history
    ON locality_market_stock_movements(province_id, locality_id, shop_id, item_id, created_at);

  CREATE TABLE IF NOT EXISTS public_enterprise_goods_stock (
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    quantity_units INTEGER NOT NULL CHECK (quantity_units >= 0),
    capacity_units INTEGER NOT NULL CHECK (capacity_units > 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (company_id, province_id, locality_id, item_id),
    CHECK (quantity_units <= capacity_units)
  );
  CREATE INDEX IF NOT EXISTS idx_public_goods_stock_item
    ON public_enterprise_goods_stock(item_id, province_id, locality_id, company_id);

  CREATE TABLE IF NOT EXISTS public_enterprise_goods_movements (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    company_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('opening_balance','admin_restock','delivery_out','delivery_in')),
    quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
    quantity_after INTEGER NOT NULL CHECK (quantity_after >= 0),
    reason TEXT NOT NULL DEFAULT '',
    reference_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_public_goods_movements_history
    ON public_enterprise_goods_movements(company_id, province_id, locality_id, item_id, created_at);

  CREATE TABLE IF NOT EXISTS locality_market_supply_deliveries (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    company_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    shop_id TEXT NOT NULL,
    origin_province_id TEXT NOT NULL,
    origin_locality_id TEXT NOT NULL,
    destination_province_id TEXT NOT NULL,
    destination_locality_id TEXT NOT NULL,
    quantity_units INTEGER NOT NULL CHECK (quantity_units > 0),
    warehouse_staff_id TEXT NOT NULL REFERENCES public_enterprise_npc_staff(id),
    receiving_staff_id TEXT REFERENCES public_enterprise_npc_staff(id),
    transport_staff_id TEXT NOT NULL REFERENCES public_enterprise_npc_staff(id),
    transport_fuel_units INTEGER NOT NULL DEFAULT 0 CHECK (transport_fuel_units >= 0),
    status TEXT NOT NULL DEFAULT 'in_transit'
      CHECK (status IN ('in_transit','arrived','delivered','cancelled')),
    departure_at TEXT NOT NULL,
    arrival_at TEXT NOT NULL,
    delivered_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_market_supply_delivery_arrival
    ON locality_market_supply_deliveries(status, arrival_at);
  CREATE INDEX IF NOT EXISTS idx_market_supply_delivery_destination
    ON locality_market_supply_deliveries(destination_province_id, destination_locality_id, item_id, status);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_market_supply_delivery
    ON locality_market_supply_deliveries(destination_province_id, destination_locality_id, shop_id, item_id)
    WHERE status IN ('in_transit','arrived');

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

// Additive migration for deliveries created before receiving staff was tracked.
const marketSupplyDeliveryColumns = db.pragma("table_info(locality_market_supply_deliveries)") as { name: string }[];
if (marketSupplyDeliveryColumns.length
  && !marketSupplyDeliveryColumns.some((column) => column.name === "receiving_staff_id")) {
  db.exec("ALTER TABLE locality_market_supply_deliveries ADD COLUMN receiving_staff_id TEXT REFERENCES public_enterprise_npc_staff(id)");
}

// Commercial market deliveries now hold a concrete cargo vehicle.
const marketDeliveryColumns = db.pragma("table_info(locality_market_supply_deliveries)") as { name: string }[];
if (marketDeliveryColumns.length
  && !marketDeliveryColumns.some((column) => column.name === "transport_vehicle_id")) {
  db.exec("ALTER TABLE locality_market_supply_deliveries ADD COLUMN transport_vehicle_id TEXT REFERENCES fleet_vehicles(id) ON DELETE SET NULL");
}

// Backfill an opening movement for shelf balances created by earlier builds.
db.prepare(`INSERT OR IGNORE INTO locality_market_stock_movements
  (id, idempotency_key, province_id, locality_id, shop_id, item_id,
   movement_type, quantity_delta, quantity_after, reference_id, reason, created_at)
  SELECT lower(hex(randomblob(16))),
    'market-opening:' || province_id || ':' || locality_id || ':' || item_id,
    province_id, locality_id, shop_id, item_id, 'opening_balance',
    stock, stock, NULL, 'Saldo inicial anterior al libro de movimientos.',
    updated_at
  FROM locality_market_stock
  WHERE stock > 0`).run();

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


// Private-business payroll: payments are transferred atomically from business cash to employee bank accounts.
db.exec(`
  CREATE TABLE IF NOT EXISTS business_payroll_payments (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    employee_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    period TEXT NOT NULL CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_business_payroll_employee
    ON business_payroll_payments(employee_character_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_business_payroll_business
    ON business_payroll_payments(business_id, created_at);
`);

// Daily operating costs for private businesses, with a persistent charge schedule and audit trail.
db.exec(`
  CREATE TABLE IF NOT EXISTS business_operating_costs (
    business_id TEXT PRIMARY KEY REFERENCES player_businesses(id) ON DELETE CASCADE,
    daily_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (daily_cost_cents BETWEEN 0 AND 100000000),
    next_charge_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS business_operating_cost_events (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    due_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('paid','unpaid')),
    created_at TEXT NOT NULL,
    UNIQUE(business_id, due_at)
  );
  CREATE INDEX IF NOT EXISTS idx_business_operating_cost_due
    ON business_operating_costs(next_charge_at, daily_cost_cents);
  CREATE INDEX IF NOT EXISTS idx_business_operating_cost_history
    ON business_operating_cost_events(business_id, due_at DESC);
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

db.exec("CREATE TABLE IF NOT EXISTS business_production_batches (id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE, character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE, recipe_id TEXT NOT NULL, batch_count INTEGER NOT NULL CHECK (batch_count BETWEEN 1 AND 10), inputs_json TEXT NOT NULL, output_item_id TEXT NOT NULL, output_quantity INTEGER NOT NULL CHECK (output_quantity > 0), duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0), status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','waiting_capacity','completed')), completes_at TEXT NOT NULL, completed_at TEXT, created_at TEXT NOT NULL)");
const businessProductionColumns = db.pragma("table_info(business_production_batches)") as { name: string }[];
if (!businessProductionColumns.some((column) => column.name === "status")) db.exec("ALTER TABLE business_production_batches ADD COLUMN status TEXT NOT NULL DEFAULT 'processing'");
if (!businessProductionColumns.some((column) => column.name === "completes_at")) db.exec("ALTER TABLE business_production_batches ADD COLUMN completes_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z'");
if (!businessProductionColumns.some((column) => column.name === "completed_at")) db.exec("ALTER TABLE business_production_batches ADD COLUMN completed_at TEXT");
db.exec("CREATE INDEX IF NOT EXISTS idx_business_production_batches_business ON business_production_batches(business_id, created_at)");


// Business cash registers keep each employee's float and cash reconciliation separate.
db.exec(`
  CREATE TABLE IF NOT EXISTS business_cash_shifts (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    business_id TEXT NOT NULL REFERENCES player_businesses(id) ON DELETE CASCADE,
    employee_character_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
    opening_cash_cents INTEGER NOT NULL DEFAULT 0 CHECK (opening_cash_cents BETWEEN 0 AND 100000000),
    cash_sales_cents INTEGER NOT NULL DEFAULT 0 CHECK (cash_sales_cents >= 0),
    closing_cash_cents INTEGER CHECK (closing_cash_cents BETWEEN 0 AND 100000000),
    expected_cash_cents INTEGER CHECK (expected_cash_cents >= 0),
    difference_cents INTEGER,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    opened_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_business_cash_shift
    ON business_cash_shifts(business_id, employee_character_id)
    WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS idx_business_cash_shifts_employee
    ON business_cash_shifts(employee_character_id, opened_at);
`);

const businessSalesColumns = db.pragma("table_info(business_sales)") as { name: string }[];
if (!businessSalesColumns.some((column) => column.name === "seller_character_id")) {
  db.exec("ALTER TABLE business_sales ADD COLUMN seller_character_id TEXT REFERENCES characters(id)");
}
if (!businessSalesColumns.some((column) => column.name === "cash_shift_id")) {
  db.exec("ALTER TABLE business_sales ADD COLUMN cash_shift_id TEXT REFERENCES business_cash_shifts(id)");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_business_sales_cash_shift ON business_sales(cash_shift_id, payment_method, created_at)");


// Transport network and vehicle fleet persistence.
db.exec(`
  CREATE TABLE IF NOT EXISTS transport_routes (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    name TEXT NOT NULL,
    origin_province_id TEXT NOT NULL,
    origin_locality_id TEXT NOT NULL,
    destination_province_id TEXT NOT NULL,
    destination_locality_id TEXT NOT NULL,
    fare_cents INTEGER NOT NULL DEFAULT 0 CHECK (fare_cents >= 0),
    interval_minutes INTEGER NOT NULL DEFAULT 30 CHECK (interval_minutes BETWEEN 5 AND 240),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_transport_routes_active ON transport_routes(is_active, origin_province_id, origin_locality_id);
  CREATE TABLE IF NOT EXISTS fleet_vehicles (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('bus','minibus','truck','van','service')),
    capacity INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 100),
    fuel_percent REAL NOT NULL DEFAULT 100 CHECK (fuel_percent BETWEEN 0 AND 100),
    condition_percent REAL NOT NULL DEFAULT 100 CHECK (condition_percent BETWEEN 0 AND 100),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','out_of_service')),
    assigned_route_id TEXT REFERENCES transport_routes(id) ON DELETE SET NULL,
    mileage INTEGER NOT NULL DEFAULT 0 CHECK (mileage >= 0),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS power_fuel_tankers (
    id TEXT PRIMARY KEY,
    vehicle_id TEXT NOT NULL UNIQUE REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
    capacity_liters INTEGER NOT NULL CHECK (capacity_liters BETWEEN 100 AND 1000000),
    current_province_id TEXT NOT NULL,
    current_locality_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'available'
      CHECK (status IN ('available','in_transit','arrived','maintenance')),
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_power_fuel_tankers_location
    ON power_fuel_tankers(current_province_id, current_locality_id, status);

  CREATE TABLE IF NOT EXISTS power_fuel_delivery_orders (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    generator_unit_id TEXT NOT NULL REFERENCES power_generation_units(id) ON DELETE CASCADE,
    origin_province_id TEXT NOT NULL,
    origin_locality_id TEXT NOT NULL,
    destination_province_id TEXT NOT NULL,
    destination_locality_id TEXT NOT NULL,
    quantity_liters INTEGER NOT NULL CHECK (quantity_liters > 0),
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','in_transit','arrived','delivered','cancelled')),
    tanker_id TEXT REFERENCES power_fuel_tankers(id) ON DELETE SET NULL,
    departure_at TEXT,
    arrival_at TEXT,
    delivered_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_power_fuel_delivery_status
    ON power_fuel_delivery_orders(status, arrival_at);
  CREATE INDEX IF NOT EXISTS idx_power_fuel_delivery_generator
    ON power_fuel_delivery_orders(generator_unit_id, status, created_at);

  CREATE INDEX IF NOT EXISTS idx_fleet_vehicles_route ON fleet_vehicles(assigned_route_id, status);
  CREATE TABLE IF NOT EXISTS fleet_maintenance (
    id TEXT PRIMARY KEY,
    vehicle_id TEXT NOT NULL REFERENCES fleet_vehicles(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','completed')),
    created_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_fleet_maintenance_vehicle ON fleet_maintenance(vehicle_id, status, created_at);
`);

 
// Small local demo fleet so the transport screen is usable immediately after registration.
db.exec(`
  INSERT OR IGNORE INTO transport_routes
    (id, company_id, name, origin_province_id, origin_locality_id, destination_province_id, destination_locality_id, fare_cents, interval_minutes, is_active, created_at)
    VALUES ('demo-route-centro-vedado', 'empresa-transporte', 'Línea urbana Centro Habana – Vedado',
      'la-habana', 'centro-habana', 'la-habana', 'vedado', 1500, 15, 1, datetime('now'));
  INSERT OR IGNORE INTO fleet_vehicles
    (id, company_id, code, name, vehicle_type, capacity, fuel_percent, condition_percent, status, assigned_route_id, mileage, created_at)
    VALUES ('demo-bus-001', 'empresa-transporte', 'BUS-001', 'Autobús urbano de prueba',
      'bus', 32, 92, 96, 'active', 'demo-route-centro-vedado', 1240, datetime('now'));
`);

 
// Optional secondary reservoirs and pumping stations for individual water sectors.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_water_sector_equipment (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    neighborhood TEXT NOT NULL COLLATE NOCASE,
    storage_capacity_m3 REAL NOT NULL CHECK (storage_capacity_m3 >= 0),
    stored_volume_m3 REAL NOT NULL CHECK (stored_volume_m3 >= 0),
    local_source_capacity_m3_day REAL NOT NULL DEFAULT 0 CHECK (local_source_capacity_m3_day >= 0),
    daily_demand_m3 REAL NOT NULL DEFAULT 0 CHECK (daily_demand_m3 >= 0),
    pump_power_kw REAL NOT NULL DEFAULT 0 CHECK (pump_power_kw >= 0),
    backup_power_kw REAL NOT NULL DEFAULT 0 CHECK (backup_power_kw >= 0),
    energy_kwh_per_m3 REAL NOT NULL DEFAULT 1 CHECK (energy_kwh_per_m3 > 0),
    leakage_factor_percent REAL NOT NULL DEFAULT 0 CHECK (leakage_factor_percent BETWEEN 0 AND 100),
    distribution_priority INTEGER NOT NULL DEFAULT 0 CHECK (distribution_priority BETWEEN 0 AND 100),
    last_settled_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (province_id, locality_id, neighborhood),
    FOREIGN KEY (province_id, locality_id, neighborhood)
      REFERENCES locality_water_sectors(province_id, locality_id, neighborhood) ON DELETE CASCADE,
    CHECK (stored_volume_m3 <= storage_capacity_m3)
  );
  CREATE INDEX IF NOT EXISTS idx_water_sector_equipment_location
    ON locality_water_sector_equipment(province_id, locality_id, neighborhood);
`);

const waterSectorEquipmentColumns = db.pragma("table_info(locality_water_sector_equipment)") as { name: string }[];
if (!waterSectorEquipmentColumns.some(column => column.name === "distribution_priority")) {
  db.exec("ALTER TABLE locality_water_sector_equipment ADD COLUMN distribution_priority INTEGER NOT NULL DEFAULT 0 CHECK (distribution_priority BETWEEN 0 AND 100)");
}

// One atomic water allocation checkpoint per locality.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_water_distribution_settlements (
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    last_settled_at TEXT NOT NULL,
    source_available_m3 REAL NOT NULL DEFAULT 0,
    source_used_m3 REAL NOT NULL DEFAULT 0,
    delivered_m3 REAL NOT NULL DEFAULT 0,
    lost_m3 REAL NOT NULL DEFAULT 0,
    total_demand_m3 REAL NOT NULL DEFAULT 0,
    total_delivered_m3 REAL NOT NULL DEFAULT 0,
    total_unmet_m3 REAL NOT NULL DEFAULT 0,
    interval_hours REAL NOT NULL DEFAULT 0,
    allocation_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (province_id, locality_id)
  );
`);

const waterSettlementColumns = db.pragma("table_info(locality_water_distribution_settlements)") as { name: string }[];
for (const [name, declaration] of [
  ["total_demand_m3", "REAL NOT NULL DEFAULT 0"],
  ["total_delivered_m3", "REAL NOT NULL DEFAULT 0"],
  ["total_unmet_m3", "REAL NOT NULL DEFAULT 0"],
  ["interval_hours", "REAL NOT NULL DEFAULT 0"]
] as const) {
  if (!waterSettlementColumns.some(column => column.name === name)) {
    db.exec(`ALTER TABLE locality_water_distribution_settlements ADD COLUMN ${name} ${declaration}`);
  }
}

 
// Directed physical pipe segments connect plants, tanks, pumps and neighborhoods.
db.exec(`
  CREATE TABLE IF NOT EXISTS locality_water_pipe_segments (
    id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    locality_id TEXT NOT NULL,
    segment_name TEXT NOT NULL,
    from_node TEXT NOT NULL,
    to_node TEXT NOT NULL,
    capacity_m3_hour REAL NOT NULL DEFAULT 0 CHECK (capacity_m3_hour >= 0),
    condition_percent REAL NOT NULL DEFAULT 100 CHECK (condition_percent BETWEEN 0 AND 100),
    leakage_percent REAL NOT NULL DEFAULT 0 CHECK (leakage_percent BETWEEN 0 AND 100),
    valve_open INTEGER NOT NULL DEFAULT 1 CHECK (valve_open IN (0,1)),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
    updated_at TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    UNIQUE (province_id, locality_id, segment_name),
    CHECK (from_node <> to_node)
  );
  CREATE INDEX IF NOT EXISTS idx_water_pipe_segments_route
    ON locality_water_pipe_segments(province_id, locality_id, from_node, active);
  CREATE INDEX IF NOT EXISTS idx_water_pipe_segments_destination
    ON locality_water_pipe_segments(province_id, locality_id, to_node);
`);
