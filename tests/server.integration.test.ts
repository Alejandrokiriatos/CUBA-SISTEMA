import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "cuba-sistema-api-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_PATH = join(temporaryDirectory, "integration.sqlite");
process.env.WORLD_ADMIN_TOKEN = "test-world-admin-secret";

const [{ app }, { db }] = await Promise.all([
  import("../src/server.js"),
  import("../src/database.js")
]);
await app.ready();

function sessionCookie(response: { headers: Record<string, unknown> }): string {
  const header = response.headers["set-cookie"];
  const firstCookie = Array.isArray(header) ? header[0] : header;
  assert.equal(typeof firstCookie, "string", "The server should issue a session cookie.");
  return String(firstCookie).split(";")[0];
}

async function register(email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email, password: "TestPassword123!" }
  });
  assert.equal(response.statusCode, 201, response.body);
  return { cookie: sessionCookie(response), session: response.json() };
}

function request(method: string, url: string, cookie: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload === undefined ? {} : { payload })
  });
}

test("two accounts share server-managed presence, travel and phone charging rules", async () => {
  const alice = await register("alice@example.test");
  const bob = await register("bob@example.test");
  const aliceId = alice.session.character.id;

  const firstAliceHeartbeat = await request("POST", "/api/presence/heartbeat", alice.cookie);
  const firstBobHeartbeat = await request("POST", "/api/presence/heartbeat", bob.cookie);
  assert.equal(firstAliceHeartbeat.statusCode, 200);
  assert.equal(firstBobHeartbeat.statusCode, 200);

  const sameLocality = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(sameLocality.statusCode, 200);
  assert.equal(sameLocality.json().onlineCount, 2);
  assert.equal(sameLocality.json().players.length, 2);

  // Drain a test character's battery, connect the starter-home charger and
  // move the persisted timestamp back to verify server-calculated charging.
  db.prepare("UPDATE player_phones SET battery_percent = 45, last_battery_update = ?, is_powered_on = 1 WHERE character_id = ?")
    .run(new Date().toISOString(), aliceId);

  const startCharging = await request("POST", "/api/phone/charging", alice.cookie, { charging: true });
  assert.equal(startCharging.statusCode, 200, startCharging.body);
  assert.equal(startCharging.json().charging, true);

  db.prepare("UPDATE player_phones SET last_battery_update = ? WHERE character_id = ?")
    .run(new Date(Date.now() - 120_000).toISOString(), aliceId);

  const chargedPhone = await request("GET", "/api/phone", alice.cookie);
  assert.equal(chargedPhone.statusCode, 200);
  assert.equal(chargedPhone.json().charging, true);
  assert.ok(chargedPhone.json().batteryPercent >= 50, "Battery should increase while charging.");

  const outage = await app.inject({
    method: "POST",
    url: "/api/admin/locality-services",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      electricityAvailable: false,
      reason: "Prueba de apagón"
    }
  });
  assert.equal(outage.statusCode, 200, outage.body);
  const localServices = await request("GET", "/api/world/services", alice.cookie);
  assert.equal(localServices.json().electricityAvailable, false);
  const phoneDuringOutage = await request("GET", "/api/phone", alice.cookie);
  assert.equal(phoneDuringOutage.json().charging, false);
  assert.match(phoneDuringOutage.json().chargeReason, /Apagón/);
  const chargeDuringOutage = await request("POST", "/api/phone/charging", alice.cookie, { charging: true });
  assert.equal(chargeDuringOutage.statusCode, 409);

  const restorePower = await app.inject({
    method: "POST",
    url: "/api/admin/locality-services",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      electricityAvailable: true
    }
  });
  assert.equal(restorePower.statusCode, 200, restorePower.body);

  const trip = await request("POST", "/api/travel", alice.cookie, {
    provinceId: "la-habana",
    localityId: "vedado"
  });
  assert.equal(trip.statusCode, 202, trip.body);
  assert.equal(trip.json().durationSeconds, 15);

  const phoneDuringTrip = await request("GET", "/api/phone", alice.cookie);
  assert.equal(phoneDuringTrip.json().charging, false);

  const chargingDuringTrip = await request("POST", "/api/phone/charging", alice.cookie, { charging: true });
  assert.equal(chargingDuringTrip.statusCode, 409);

  const presenceDuringTrip = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(presenceDuringTrip.json().scope, "travel");

  const bobAfterDeparture = await request("GET", "/api/presence/locality", bob.cookie);
  assert.equal(bobAfterDeparture.json().onlineCount, 1);
  assert.equal(bobAfterDeparture.json().players[0].displayName, "Nuevo ciudadano");

  // Complete the trip deterministically without making the test sleep.
  db.prepare("UPDATE player_travel SET arrival_at = ? WHERE character_id = ?")
    .run(new Date(Date.now() - 1_000).toISOString(), aliceId);
  const arrivalHeartbeat = await request("POST", "/api/presence/heartbeat", alice.cookie);
  assert.equal(arrivalHeartbeat.statusCode, 200);
  assert.equal(arrivalHeartbeat.json().scope, "locality");

  const aliceAtDestination = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(aliceAtDestination.json().onlineCount, 1);
  assert.equal(aliceAtDestination.json().players[0].displayName, "Nuevo ciudadano");

  const bobStillAtOrigin = await request("GET", "/api/presence/locality", bob.cookie);
  assert.equal(bobStillAtOrigin.json().onlineCount, 1);

  const logout = await request("POST", "/api/auth/logout", alice.cookie);
  assert.equal(logout.statusCode, 200);
  const afterLogout = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(afterLogout.statusCode, 401);
});

after(async () => {
  await app.close();
  db.close();
  rmSync(temporaryDirectory, { recursive: true, force: true });
});
