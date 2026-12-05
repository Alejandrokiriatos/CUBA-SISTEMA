import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProvinceTelecomPage } from "../src/telecom-data.js";

test("provincial Internet parser reads measured samples without inventing a timestamp", () => {
  const html = [
    "<h3>Province ranking</h3>",
    "<p>#1 Guantánamo 3.1 Mbps Upload 2.2 · 312 ms · 35 tests</p>",
    "<p>#2 Havana 1.9 Mbps Upload 1.0 · 346 ms · 362 tests</p>",
    "<h3>What do these speeds represent?</h3>",
    "<p>Artemisa 99 Mbps Upload 99 · 1 ms · 999 tests</p>"
  ].join(" ");
  const observations = parseProvinceTelecomPage(html);
  assert.equal(observations.length, 2);
  assert.deepEqual(observations[0], {
    provinceId: "guantanamo", downloadMbps: 3.1, uploadMbps: 2.2, latencyMs: 312, sampleCount: 35
  });
  assert.deepEqual(observations[1], {
    provinceId: "la-habana", downloadMbps: 1.9, uploadMbps: 1.0, latencyMs: 346, sampleCount: 362
  });
  assert.deepEqual(parseProvinceTelecomPage("<p>Page temporarily unavailable</p>"), []);
});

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

  db.prepare(`INSERT INTO province_power_observations
    (date, province_id, province_name, source_name, max_outage_mw, max_outage_time,
      share_of_national_pct, latest_outage_mw, latest_outage_time, latest_served_mw,
      latest_served_time, service_hours_min, service_hours_max, circuits_affected,
      average_outage, longest_outage_circuit, longest_outage_duration,
      highlights_json, source_posts_json, feed_updated_at, imported_at)
    VALUES (?, 'la-habana', 'La Habana', 'Empresa Eléctrica de La Habana',
      810, '20:00', 18.5, 720, '15:00', 940, '14:30', 8, 10, 12,
      '7 horas', 'Circuito H-12', '4 horas', ?, ?, ?, ?)`)
    .run(
      "2026-12-02", JSON.stringify(["Afectación elevada durante el horario pico."]),
      JSON.stringify(["https://example.com/parte-prueba"]),
      new Date().toISOString(), new Date().toISOString()
    );

  const powerDashboard = await request("GET", "/api/world/power", alice.cookie);
  assert.equal(powerDashboard.statusCode, 200, powerDashboard.body);
  assert.equal(powerDashboard.json().nationalReference.observations[0].date, "2026-12-02");
  assert.equal(powerDashboard.json().nationalReference.observations[0].peakAvailableMw, 1135);
  assert.equal(powerDashboard.json().nationalReference.observations[0].peakDemandMw, 2800);
  assert.equal(powerDashboard.json().nationalReference.observations[0].forecastAffectedMw, 1695);
  assert.equal(powerDashboard.json().provincialReference.provinceId, "la-habana");
  assert.equal(powerDashboard.json().provincialReference.coverageAvailable, true);
  assert.equal(powerDashboard.json().provincialReference.records[0].date, "2026-12-02");
  assert.equal(powerDashboard.json().provincialReference.records[0].maxOutageMw, 810);
  assert.equal(powerDashboard.json().provincialReference.records[0].serviceHoursMin, 8);
  assert.match(powerDashboard.json().provincialReference.source.caveat, /no sumar ni ordenar provincias/i);

  const telecomDashboard = await request("GET", "/api/world/telecom", alice.cookie);
  assert.equal(telecomDashboard.statusCode, 200, telecomDashboard.body);
  assert.equal(telecomDashboard.json().provinces.length, 16);
  assert.equal(telecomDashboard.json().current.networkQuality.sampleCount, 362);
  const artemisaNetwork = telecomDashboard.json().provinces.find((province: { provinceId: string }) => province.provinceId === "artemisa");
  const cienfuegosNetwork = telecomDashboard.json().provinces.find((province: { provinceId: string }) => province.provinceId === "cienfuegos");
  assert.equal(artemisaNetwork.downloadMbps, 0.3);
  assert.equal(cienfuegosNetwork.downloadMbps, 3.0);
  assert.ok(cienfuegosNetwork.qualityScore > artemisaNetwork.qualityScore);

  const initialPublicOperations = await request("GET", "/api/world/public-enterprises", alice.cookie);
  assert.equal(initialPublicOperations.statusCode, 200, initialPublicOperations.body);
  assert.equal(initialPublicOperations.json().companies.length, 5);
  const initialAqueductCompany = initialPublicOperations.json().companies.find(
    (company: { id: string }) => company.id === "empresa-acueducto"
  );
  assert.ok(initialAqueductCompany);
  assert.ok(initialAqueductCompany.operation.operatingPercent >= 80);
  const initialElectricCompany = initialPublicOperations.json().companies.find(
    (company: { id: string }) => company.id === "empresa-electrica"
  );
  assert.ok(initialElectricCompany.operation.operatingPercent >= 80);
  const initialTransportCompany = initialPublicOperations.json().companies.find(
    (company: { id: string }) => company.id === "transporte-provincial"
  );
  assert.equal(initialTransportCompany.resources.fuelReservePercent, 100);
  // NPC guards cover part of the roster; the configured 100% is only the ceiling.
  assert.equal(initialTransportCompany.resources.staffingCeilingPercent, 100);
  assert.ok(initialTransportCompany.resources.staffingCoveragePercent >= 33);
  assert.ok(initialTransportCompany.resources.staffingCoveragePercent <= 100);

  const deniedEnterpriseResources = await app.inject({
    method: "POST",
    url: "/api/admin/public-enterprises/resources",
    payload: {
      companyId: "transporte-provincial", provinceId: "la-habana", localityId: "centro-habana",
      staffingCoveragePercent: 100, fuelReservePercent: 0, sparePartsPercent: 100,
      equipmentConditionPercent: 100
    }
  });
  assert.equal(deniedEnterpriseResources.statusCode, 401);

  const transportFuelDepleted = await app.inject({
    method: "POST",
    url: "/api/admin/public-enterprises/resources",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      companyId: "transporte-provincial", provinceId: "la-habana", localityId: "centro-habana",
      staffingCoveragePercent: 100, fuelReservePercent: 0, sparePartsPercent: 100,
      equipmentConditionPercent: 100, notes: "Prueba: reserva agotada."
    }
  });
  assert.equal(transportFuelDepleted.statusCode, 200, transportFuelDepleted.body);
  assert.equal(transportFuelDepleted.json().operation.operatingPercent, 5);
  assert.equal(transportFuelDepleted.json().operation.status, "stopped");
  const resourceAdminState = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/state?provinceId=la-habana",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(resourceAdminState.statusCode, 200, resourceAdminState.body);
  const savedTransportResources = resourceAdminState.json().resourceControls.find(
    (entry: { companyId: string; localityId: string }) =>
      entry.companyId === "transporte-provincial" && entry.localityId === "centro-habana"
  );
  assert.equal(savedTransportResources.fuelReservePercent, 0);

  const citizenEnterpriseStatus = await request("GET", "/api/world/public-enterprises", alice.cookie);
  const citizenTransportStatus = citizenEnterpriseStatus.json().companies.find(
    (company: { id: string }) => company.id === "transporte-provincial"
  );
  assert.equal(citizenTransportStatus.resources.fuelReservePercent, 0);
  assert.equal(citizenTransportStatus.resources.stock.fuel.quantityUnits, 0);
  assert.ok(citizenTransportStatus.resources.stock.fuel.capacityUnits > 0);
  assert.equal(citizenTransportStatus.operation.status, "stopped");
  const electricalRoster = citizenEnterpriseStatus.json().companies.find(
    (company: { id: string }) => company.id === "empresa-electrica"
  ).staffing;
  assert.ok(electricalRoster.npcRoster.length > 0);
  assert.equal(electricalRoster.npcRoster.length, electricalRoster.npcStaffOnDutyCount);

  const restoreTransportResources = await app.inject({
    method: "POST",
    url: "/api/admin/public-enterprises/resources",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      companyId: "transporte-provincial", provinceId: "la-habana", localityId: "centro-habana",
      staffingCoveragePercent: 100, fuelReservePercent: 100, sparePartsPercent: 100,
      equipmentConditionPercent: 100, notes: "Reservas restablecidas."
    }
  });
  assert.equal(restoreTransportResources.statusCode, 200, restoreTransportResources.body);
  assert.equal(
    restoreTransportResources.json().operation.operatingPercent,
    initialTransportCompany.operation.operatingPercent
  );
  const enterpriseResourceHistory = db.prepare(`SELECT COUNT(*) AS count
    FROM public_enterprise_resource_history
    WHERE company_id = 'transporte-provincial'
      AND province_id = 'la-habana' AND locality_id = 'centro-habana'`)
    .get() as { count: number };
  assert.equal(enterpriseResourceHistory.count, 2);

  const maintenanceOrderResponse = await app.inject({
    method: "POST",
    url: "/api/admin/public-enterprises/maintenance-orders",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      companyId: "empresa-electrica", provinceId: "la-habana", localityId: "centro-habana",
      title: "Mantenimiento preventivo del tablero",
      description: "Inspección y sustitución de un componente de control.",
      priority: "high", requiredWork: 1, fuelUnitsPerWork: 4, sparePartsUnitsPerWork: 1
    }
  });
  assert.equal(maintenanceOrderResponse.statusCode, 201, maintenanceOrderResponse.body);
  const maintenanceWorker = await register("maintenance-worker@example.test");
  const maintenanceWorkerId = maintenanceWorker.session.character.id;
  db.prepare(`INSERT INTO player_employments (character_id, company_id, job_id, status, hired_at)
    VALUES (?, 'empresa-electrica', 'operario-electrico', 'active', ?)`)
    .run(maintenanceWorkerId, new Date().toISOString());
  const maintenanceShiftId = "maintenance-shift-integration-0001";
  db.prepare(`INSERT INTO player_work_shifts
    (id, character_id, company_id, job_id, started_at, status)
    VALUES (?, ?, 'empresa-electrica', 'operario-electrico', ?, 'active')`)
    .run(maintenanceShiftId, maintenanceWorkerId, new Date(Date.now() - 120_000).toISOString());

  const maintenanceTasks = await request("GET", "/api/jobs/tasks", maintenanceWorker.cookie);
  assert.equal(maintenanceTasks.statusCode, 200, maintenanceTasks.body);
  const availableOrder = maintenanceTasks.json().maintenanceOrders.find(
    (order: { id: string }) => order.id === maintenanceOrderResponse.json().orderId
  );
  assert.ok(availableOrder?.canContribute);
  const spareBeforeMaintenance = db.prepare(`SELECT quantity_units FROM public_enterprise_stock
    WHERE company_id = 'empresa-electrica' AND province_id = 'la-habana'
      AND locality_id = 'centro-habana' AND resource_type = 'spare_parts'`)
    .get() as { quantity_units: number };

  const maintenanceContribution = await request(
    "POST", "/api/jobs/maintenance-orders/" + maintenanceOrderResponse.json().orderId + "/work",
    maintenanceWorker.cookie
  );
  assert.equal(maintenanceContribution.statusCode, 200, maintenanceContribution.body);
  assert.equal(maintenanceContribution.json().completed, true);
  const duplicateMaintenanceContribution = await request(
    "POST", "/api/jobs/maintenance-orders/" + maintenanceOrderResponse.json().orderId + "/work",
    maintenanceWorker.cookie
  );
  assert.equal(duplicateMaintenanceContribution.statusCode, 409);
  const spareAfterMaintenance = db.prepare(`SELECT quantity_units FROM public_enterprise_stock
    WHERE company_id = 'empresa-electrica' AND province_id = 'la-habana'
      AND locality_id = 'centro-habana' AND resource_type = 'spare_parts'`)
    .get() as { quantity_units: number };
  assert.equal(spareAfterMaintenance.quantity_units, spareBeforeMaintenance.quantity_units - 1);

  const forbiddenTeleport = await request("POST", "/api/world/location", alice.cookie, {
    provinceId: "matanzas",
    localityId: "varadero"
  });
  assert.equal(forbiddenTeleport.statusCode, 410);
  const initialLocation = await request("GET", "/api/world/location", alice.cookie);
  assert.equal(initialLocation.json().locality.id, "centro-habana");

  const initialHousing = await request("GET", "/api/housing", alice.cookie);
  assert.equal(initialHousing.statusCode, 200, initialHousing.body);
  assert.equal(initialHousing.json().residence.localityId, "centro-habana");
  assert.equal(initialHousing.json().homeIsCurrentLocation, true);
  const housingAddressUpdate = await request("PATCH", "/api/housing/residence", alice.cookie, {
    neighborhood: "Cayo Hueso",
    streetName: "San Rafael",
    streetNumber: "214",
    buildingName: "Edificio 8",
    apartment: "3B",
    dwellingType: "apartment"
  });
  assert.equal(housingAddressUpdate.statusCode, 200, housingAddressUpdate.body);
  assert.equal(housingAddressUpdate.json().moved, false);
  const housingAddressSaved = await request("GET", "/api/housing", alice.cookie);
  assert.equal(housingAddressSaved.json().residence.neighborhood, "Cayo Hueso");
  assert.equal(housingAddressSaved.json().residence.address, "San Rafael, 214, Edificio 8, Apto. 3B");

  const sameLocality = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(sameLocality.statusCode, 200);
  assert.equal(sameLocality.json().onlineCount, 2);
  assert.equal(sameLocality.json().players.length, 2);

  // Contacts are mutual and private messages are persisted by the server.
  const addContact = await request("POST", "/api/contacts", alice.cookie, {
    targetCharacterId: bob.session.character.id
  });
  assert.equal(addContact.statusCode, 200, addContact.body);
  const bobContacts = await request("GET", "/api/contacts", bob.cookie);
  assert.equal(bobContacts.json().contacts.length, 1);
  assert.equal(bobContacts.json().contacts[0].displayName, "Nuevo ciudadano");

  // MiBarrio social friendships are separate from the saved chat agenda.
  const aliceSocialBefore = await request("GET", "/api/social", alice.cookie);
  const bobSocialBefore = await request("GET", "/api/social", bob.cookie);
  assert.equal(aliceSocialBefore.statusCode, 200);
  assert.equal(aliceSocialBefore.json().friends.length, 0);
  assert.equal(aliceSocialBefore.json().contacts.length, 1);
  assert.equal(bobSocialBefore.json().contacts.length, 1);

  const friendRequest = await request("POST", "/api/social/friends", alice.cookie, {
    friendCharacterId: bob.session.character.id
  });
  assert.equal(friendRequest.statusCode, 201, friendRequest.body);
  assert.equal(friendRequest.json().status, "pending");

  const bobIncomingRequest = await request("GET", "/api/social", bob.cookie);
  assert.equal(bobIncomingRequest.json().incomingRequests.length, 1);
  assert.equal(bobIncomingRequest.json().incomingRequests[0].displayName, "Nuevo ciudadano");

  const acceptFriendRequest = await request(
    "POST",
    "/api/social/friends/" + alice.session.character.id + "/respond",
    bob.cookie,
    { accepted: true }
  );
  assert.equal(acceptFriendRequest.statusCode, 200, acceptFriendRequest.body);
  assert.equal(acceptFriendRequest.json().status, "accepted");

  const aliceFriends = await request("GET", "/api/social", alice.cookie);
  const bobFriends = await request("GET", "/api/social", bob.cookie);
  assert.equal(aliceFriends.json().friends.length, 1);
  assert.equal(bobFriends.json().friends.length, 1);
  assert.equal(aliceFriends.json().friends[0].id, bob.session.character.id);

  const duplicateFriendRequest = await request("POST", "/api/social/friends", alice.cookie, {
    friendCharacterId: bob.session.character.id
  });
  assert.equal(duplicateFriendRequest.statusCode, 409);

  const firstMessagePayload = {
    recipientId: bob.session.character.id,
    text: "Hola Bob, ¿estás conectado?",
    clientMessageId: "alice-chat-message-first-0001"
  };
  const sentMessage = await request("POST", "/api/messages", alice.cookie, firstMessagePayload);
  assert.equal(sentMessage.statusCode, 200, sentMessage.body);
  assert.equal(sentMessage.json().message.status, "delivered");
  assert.ok(sentMessage.json().message.deliveredAt);

  const sentMessageRetry = await request("POST", "/api/messages", alice.cookie, firstMessagePayload);
  assert.equal(sentMessageRetry.statusCode, 200);
  assert.equal(sentMessageRetry.json().replayed, true);
  const messagesAfterRetry = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.equal(messagesAfterRetry.json().messages.filter((message: { text: string }) => message.text === firstMessagePayload.text).length, 1);

  const bobUnread = await request("GET", "/api/contacts", bob.cookie);
  assert.equal(bobUnread.json().contacts[0].unreadCount, 1);

  const bobInbox = await request("GET", "/api/messages/" + aliceId, bob.cookie);
  assert.equal(bobInbox.statusCode, 200, bobInbox.body);
  assert.equal(bobInbox.json().messages.length, 1);
  assert.equal(bobInbox.json().messages[0].text, "Hola Bob, ¿estás conectado?");
  assert.ok(bobInbox.json().messages[0].readAt);
  const bobAfterRead = await request("GET", "/api/contacts", bob.cookie);
  assert.equal(bobAfterRead.json().contacts[0].unreadCount, 0);

  const aliceConversation = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.equal(aliceConversation.statusCode, 200);
  assert.ok(aliceConversation.json().messages[0].readAt, "Sender should see when the recipient reads a message.");

  // Offline recipients receive persisted messages when they reconnect and open the conversation.
  db.prepare("DELETE FROM player_presence WHERE character_id = ?").run(bob.session.character.id);
  const queuedMessage = await request("POST", "/api/messages", alice.cookie, {
    recipientId: bob.session.character.id,
    text: "Te dejo este mensaje para cuando regreses."
  });
  assert.equal(queuedMessage.statusCode, 200);
  assert.equal(queuedMessage.json().message.status, "sent");
  assert.equal(queuedMessage.json().message.deliveredAt, null);

  const alicePendingView = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.equal(alicePendingView.json().messages.at(-1).readAt, null);
  const bobReconnect = await request("POST", "/api/presence/heartbeat", bob.cookie);
  assert.equal(bobReconnect.statusCode, 200);
  const bobAfterReconnect = await request("GET", "/api/messages/" + aliceId, bob.cookie);
  assert.equal(bobAfterReconnect.statusCode, 200);
  assert.equal(bobAfterReconnect.json().messages.at(-1).text, "Te dejo este mensaje para cuando regreses.");
  assert.ok(bobAfterReconnect.json().messages.at(-1).deliveredAt);
  assert.ok(bobAfterReconnect.json().messages.at(-1).readAt);

  const aliceAfterDelivery = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.ok(aliceAfterDelivery.json().messages.at(-1).readAt);

  const invalidMessage = await request("POST", "/api/messages", alice.cookie, {
    recipientId: bob.session.character.id,
    text: "x".repeat(501)
  });
  assert.equal(invalidMessage.statusCode, 400);

  const mobileOutage = await app.inject({
    method: "POST",
    url: "/api/admin/locality-services",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      mobileNetworkAvailable: false,
      reason: "Prueba de interrupción de red móvil"
    }
  });
  assert.equal(mobileOutage.statusCode, 200, mobileOutage.body);
  const bulletinDuringOutage = await request("GET", "/api/world/events", alice.cookie);
  assert.equal(bulletinDuringOutage.statusCode, 200, bulletinDuringOutage.body);
  assert.equal(bulletinDuringOutage.json().services.mobileNetworkAvailable, false);
  assert.equal(bulletinDuringOutage.json().activeCount, 1);
  assert.equal(bulletinDuringOutage.json().events[0].category, "mobile_network");
  assert.equal(bulletinDuringOutage.json().events[0].status, "open");

  const aliceAlerts = await request("GET", "/api/notifications", alice.cookie);
  const bobAlerts = await request("GET", "/api/notifications", bob.cookie);
  assert.equal(aliceAlerts.statusCode, 200);
  assert.equal(aliceAlerts.json().unreadCount, 1);
  assert.equal(aliceAlerts.json().notifications[0].type, "service_outage");
  assert.equal(bobAlerts.json().unreadCount, 1, "Every citizen in the affected locality receives the outage notice.");
  const markAliceAlertRead = await request(
    "POST",
    "/api/notifications/" + aliceAlerts.json().notifications[0].id + "/read",
    alice.cookie
  );
  assert.equal(markAliceAlertRead.statusCode, 200);
  assert.equal((await request("GET", "/api/notifications", alice.cookie)).json().unreadCount, 0);

  const blockedMessage = await request("POST", "/api/messages", alice.cookie, {
    recipientId: bob.session.character.id,
    text: "Este mensaje debe esperar a que vuelva la red.",
    clientMessageId: "alice-chat-outage-queue-0001"
  });
  assert.equal(blockedMessage.statusCode, 200, blockedMessage.body);
  assert.equal(blockedMessage.json().message.status, "queued");
  const blockedInbox = await request("GET", "/api/messages/" + aliceId, bob.cookie);
  assert.equal(blockedInbox.statusCode, 200);
  assert.equal(blockedInbox.json().messages.at(-1).sendStatus, "queued");

  const restoreMobileNetwork = await app.inject({
    method: "POST",
    url: "/api/admin/locality-services",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      mobileNetworkAvailable: true
    }
  });
  assert.equal(restoreMobileNetwork.statusCode, 200, restoreMobileNetwork.body);
  const aliceNetworkAfterRestore = await request("GET", "/api/world/services", alice.cookie);
  assert.equal(aliceNetworkAfterRestore.json().mobileNetworkAvailable, true);
  const bobInboxAfterNetworkRestore = await request("GET", "/api/messages/" + aliceId, bob.cookie);
  assert.equal(bobInboxAfterNetworkRestore.statusCode, 200);
  const delayedMessage = bobInboxAfterNetworkRestore.json().messages.find((message: { text: string }) =>
    message.text === "Este mensaje debe esperar a que vuelva la red."
  );
  assert.ok(delayedMessage);
  assert.ok(delayedMessage.deliveredAt);
  assert.ok(delayedMessage.readAt);
  const bulletinAfterRestore = await request("GET", "/api/world/events", alice.cookie);
  assert.equal(bulletinAfterRestore.json().services.mobileNetworkAvailable, true);
  assert.equal(bulletinAfterRestore.json().activeCount, 0);
  assert.equal(bulletinAfterRestore.json().events[0].status, "resolved");
  assert.equal(bulletinAfterRestore.json().events[0].title, "Red móvil restablecida");
  const aliceAlertsAfterRestore = await request("GET", "/api/notifications", alice.cookie);
  assert.equal(aliceAlertsAfterRestore.json().unreadCount, 1);
  assert.equal(aliceAlertsAfterRestore.json().notifications[0].type, "service_restored");
  const markAllAliceAlertsRead = await request("POST", "/api/notifications/read-all", alice.cookie);
  assert.equal(markAllAliceAlertsRead.statusCode, 200);
  assert.equal((await request("GET", "/api/notifications", alice.cookie)).json().unreadCount, 0);

  const report = await request("POST", "/api/reports", alice.cookie, {
    reportedCharacterId: bob.session.character.id,
    reason: "harassment",
    description: "Prueba de moderación entre dos cuentas."
  });
  assert.equal(report.statusCode, 201, report.body);
  const storedReport = db.prepare("SELECT reason, description, status FROM player_reports WHERE id = ?")
    .get(report.json().reportId) as { reason: string; description: string; status: string };
  assert.deepEqual(storedReport, {
    reason: "harassment",
    description: "Prueba de moderación entre dos cuentas.",
    status: "pending"
  });

  const selfReport = await request("POST", "/api/reports", alice.cookie, {
    reportedCharacterId: aliceId,
    reason: "other"
  });
  assert.equal(selfReport.statusCode, 400);

  const block = await request("POST", "/api/blocks/" + bob.session.character.id, alice.cookie);
  assert.equal(block.statusCode, 200, block.body);
  const blockedMiBarrioRequest = await request("POST", "/api/social/friends", alice.cookie, {
    friendCharacterId: bob.session.character.id
  });
  assert.equal(blockedMiBarrioRequest.statusCode, 403);
  const aliceContactsAfterBlock = await request("GET", "/api/contacts", alice.cookie);
  assert.equal(aliceContactsAfterBlock.json().contacts[0].blockedByYou, true);
  const bobContactsAfterBlock = await request("GET", "/api/contacts", bob.cookie);
  assert.equal(bobContactsAfterBlock.json().contacts[0].blockedYou, true);

  const blockedRead = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.equal(blockedRead.statusCode, 403);
  const blockedSend = await request("POST", "/api/messages", bob.cookie, {
    recipientId: aliceId,
    text: "No debería poder entregar esto."
  });
  assert.equal(blockedSend.statusCode, 403);

  const unblock = await app.inject({
    method: "DELETE",
    url: "/api/blocks/" + bob.session.character.id,
    headers: { cookie: alice.cookie }
  });
  assert.equal(unblock.statusCode, 200);
  const afterUnblock = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.equal(afterUnblock.statusCode, 200);

  // Admin seed and bank transfer are persisted and idempotent.
  const grantPayload = { characterId: aliceId, amountCents: 10000, reason: "Saldo inicial de prueba", idempotencyKey: "seed-alice-wallet-0001" };
  const grant = await app.inject({ method: "POST", url: "/api/admin/economy/grant", headers: { "x-world-admin-token": "test-world-admin-secret" }, payload: grantPayload });
  assert.equal(grant.statusCode, 200, grant.body);
  assert.equal(grant.json().bankCents, 10000);
  const grantAgain = await app.inject({ method: "POST", url: "/api/admin/economy/grant", headers: { "x-world-admin-token": "test-world-admin-secret" }, payload: grantPayload });
  assert.equal(grantAgain.json().replayed, true);
  assert.equal(grantAgain.json().bankCents, 10000);

  const transferPayload = { recipientId: bob.session.character.id, amountCents: 2500, note: "Pago de prueba", idempotencyKey: "alice-to-bob-transfer-0001" };
  const transfer = await request("POST", "/api/economy/transfer", alice.cookie, transferPayload);
  assert.equal(transfer.statusCode, 201, transfer.body);
  assert.equal(transfer.json().bankCents, 7500);
  const transferAgain = await request("POST", "/api/economy/transfer", alice.cookie, transferPayload);
  assert.equal(transferAgain.statusCode, 200);
  assert.equal(transferAgain.json().replayed, true);
  assert.equal(transferAgain.json().bankCents, 7500);

  const aliceWallet = await request("GET", "/api/economy", alice.cookie);
  const bobWallet = await request("GET", "/api/economy", bob.cookie);
  assert.equal(aliceWallet.json().bankCents, 7500);
  assert.equal(bobWallet.json().bankCents, 2500);
  assert.equal(aliceWallet.json().transactions.filter((item: { kind: string }) => item.kind === "transfer").length, 1);
  assert.equal(bobWallet.json().transactions.filter((item: { kind: string }) => item.kind === "transfer").length, 1);

  const insufficient = await request("POST", "/api/economy/transfer", alice.cookie, {
    ...transferPayload, amountCents: 100000, idempotencyKey: "alice-insufficient-transfer-0001"
  });
  assert.equal(insufficient.statusCode, 409);
  const unchangedWallet = await request("GET", "/api/economy", alice.cookie);
  assert.equal(unchangedWallet.json().bankCents, 7500);

  // Inventory grants and local item handovers must be persisted and idempotent.
  const itemGrantPayload = {
    characterId: aliceId,
    itemId: "agua-embotellada",
    quantity: 5,
    note: "Kit inicial de prueba",
    idempotencyKey: "seed-alice-water-0001"
  };
  const itemGrant = await app.inject({
    method: "POST",
    url: "/api/admin/inventory/grant",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: itemGrantPayload
  });
  assert.equal(itemGrant.statusCode, 200, itemGrant.body);
  assert.equal(itemGrant.json().quantity, 5);

  const repeatedItemGrant = await app.inject({
    method: "POST",
    url: "/api/admin/inventory/grant",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: itemGrantPayload
  });
  assert.equal(repeatedItemGrant.statusCode, 200);
  assert.equal(repeatedItemGrant.json().replayed, true);
  assert.equal(repeatedItemGrant.json().quantity, 5);

  const itemTransferPayload = {
    recipientId: bob.session.character.id,
    itemId: "agua-embotellada",
    quantity: 2,
    note: "Te paso agua",
    idempotencyKey: "alice-water-to-bob-0001"
  };
  const itemTransfer = await request("POST", "/api/inventory/transfer", alice.cookie, itemTransferPayload);
  assert.equal(itemTransfer.statusCode, 201, itemTransfer.body);
  assert.equal(itemTransfer.json().remainingQuantity, 3);

  const repeatedItemTransfer = await request("POST", "/api/inventory/transfer", alice.cookie, itemTransferPayload);
  assert.equal(repeatedItemTransfer.statusCode, 200);
  assert.equal(repeatedItemTransfer.json().replayed, true);
  assert.equal(repeatedItemTransfer.json().remainingQuantity, 3);

  const aliceInventory = await request("GET", "/api/inventory", alice.cookie);
  const bobInventory = await request("GET", "/api/inventory", bob.cookie);
  assert.equal(aliceInventory.json().items.find((item: { id: string }) => item.id === "agua-embotellada").quantity, 3);
  assert.equal(bobInventory.json().items.find((item: { id: string }) => item.id === "agua-embotellada").quantity, 2);

  const overspendItems = await request("POST", "/api/inventory/transfer", alice.cookie, {
    ...itemTransferPayload,
    quantity: 4,
    idempotencyKey: "alice-water-insufficient-0001"
  });
  assert.equal(overspendItems.statusCode, 409);
  const aliceInventoryAfterFailure = await request("GET", "/api/inventory", alice.cookie);
  assert.equal(aliceInventoryAfterFailure.json().items.find((item: { id: string }) => item.id === "agua-embotellada").quantity, 3);

  const identityGrant = await app.inject({
    method: "POST",
    url: "/api/admin/inventory/grant",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      characterId: aliceId,
      itemId: "documento-identidad",
      quantity: 1,
      idempotencyKey: "seed-alice-identity-0001"
    }
  });
  assert.equal(identityGrant.statusCode, 200);
  const identityTransfer = await request("POST", "/api/inventory/transfer", alice.cookie, {
    recipientId: bob.session.character.id,
    itemId: "documento-identidad",
    quantity: 1,
    idempotencyKey: "alice-identity-transfer-0001"
  });
  assert.equal(identityTransfer.statusCode, 403);

  const fillBobStack = await app.inject({
    method: "POST",
    url: "/api/admin/inventory/grant",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      characterId: bob.session.character.id,
      itemId: "agua-embotellada",
      quantity: 48,
      idempotencyKey: "fill-bob-water-stack-0001"
    }
  });
  assert.equal(fillBobStack.statusCode, 200);
  assert.equal(fillBobStack.json().quantity, 50);
  const stackLimitTransfer = await request("POST", "/api/inventory/transfer", alice.cookie, {
    recipientId: bob.session.character.id,
    itemId: "agua-embotellada",
    quantity: 1,
    idempotencyKey: "alice-water-stack-limit-0001"
  });
  assert.equal(stackLimitTransfer.statusCode, 409);
  const aliceAfterStackLimit = await request("GET", "/api/inventory", alice.cookie);
  assert.equal(aliceAfterStackLimit.json().items.find((item: { id: string }) => item.id === "agua-embotellada").quantity, 3);

  // Local shops share stock within a locality and charge purchases atomically.
  const marketBefore = await request("GET", "/api/market", alice.cookie);
  assert.equal(marketBefore.statusCode, 200, marketBefore.body);
  const localWaterBefore = marketBefore.json().shops
    .flatMap((shop: { items: { id: string; stock: number }[] }) => shop.items)
    .find((item: { id: string }) => item.id === "agua-embotellada");
  assert.equal(localWaterBefore.stock, 120);

  const marketPurchasePayload = {
    itemId: "agua-embotellada",
    quantity: 2,
    idempotencyKey: "alice-market-water-0001"
  };
  const marketPurchase = await request("POST", "/api/market/purchase", alice.cookie, marketPurchasePayload);
  assert.equal(marketPurchase.statusCode, 201, marketPurchase.body);
  assert.equal(marketPurchase.json().totalPriceCents, 2400);
  assert.equal(marketPurchase.json().bankCents, 5100);
  assert.equal(marketPurchase.json().remainingStock, 118);

  const marketPurchaseAgain = await request("POST", "/api/market/purchase", alice.cookie, marketPurchasePayload);
  assert.equal(marketPurchaseAgain.statusCode, 200);
  assert.equal(marketPurchaseAgain.json().replayed, true);
  assert.equal(marketPurchaseAgain.json().bankCents, 5100);
  assert.equal(marketPurchaseAgain.json().remainingStock, 118);

  const bobMarket = await request("GET", "/api/market", bob.cookie);
  const bobLocalWater = bobMarket.json().shops
    .flatMap((shop: { items: { id: string; stock: number }[] }) => shop.items)
    .find((item: { id: string }) => item.id === "agua-embotellada");
  assert.equal(bobLocalWater.stock, 118, "Both accounts must see the same shop stock in the same locality.");

  const bobMarketPayload = {
    // Bob's water stack is already full from the earlier item-transfer test.
    // Buy bread instead so the test exercises idempotency, not stack overflow.
    itemId: "pan",
    quantity: 1,
    idempotencyKey: "bob-market-pan-concurrent-0001"
  };
  const concurrentMarketPurchases = await Promise.all([
    request("POST", "/api/market/purchase", bob.cookie, bobMarketPayload),
    request("POST", "/api/market/purchase", bob.cookie, bobMarketPayload)
  ]);
  assert.ok(concurrentMarketPurchases.every((response) => [200, 201].includes(response.statusCode)));
  assert.equal(concurrentMarketPurchases.filter((response) => response.json().replayed === false).length, 1);
  assert.equal(concurrentMarketPurchases.filter((response) => response.json().replayed === true).length, 1);
  const bobWalletAfterMarket = await request("GET", "/api/economy", bob.cookie);
  assert.equal(bobWalletAfterMarket.json().bankCents, 500, "A concurrent retry must debit the buyer only once.");
  const bobInventoryAfterMarket = await request("GET", "/api/inventory", bob.cookie);
  assert.equal(bobInventoryAfterMarket.json().items.find((item: { id: string }) => item.id === "pan").quantity, 1);

  const marketOutage = await app.inject({
    method: "POST",
    url: "/api/admin/locality-services",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      mobileNetworkAvailable: false,
      reason: "Prueba de red para el mercado"
    }
  });
  assert.equal(marketOutage.statusCode, 200);
  const blockedMarketPurchase = await request("POST", "/api/market/purchase", alice.cookie, {
    itemId: "pan",
    quantity: 1,
    idempotencyKey: "alice-market-offline-0001"
  });
  assert.equal(blockedMarketPurchase.statusCode, 503);
  const blockedAtmOperation = await request("POST", "/api/atm/operate", alice.cookie, {
    operation: "deposit",
    amountCents: 1000,
    idempotencyKey: "alice-atm-offline-0001"
  });
  assert.equal(blockedAtmOperation.statusCode, 503);

  const restoreMarketNetwork = await app.inject({
    method: "POST",
    url: "/api/admin/locality-services",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      mobileNetworkAvailable: true
    }
  });
  assert.equal(restoreMarketNetwork.statusCode, 200);

  const unauthorizedRestock = await app.inject({
    method: "POST",
    url: "/api/admin/market/restock",
    headers: { "x-world-admin-token": "wrong-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      itemId: "agua-embotellada",
      stockToAdd: 10
    }
  });
  assert.equal(unauthorizedRestock.statusCode, 401);

  const restock = await app.inject({
    method: "POST",
    url: "/api/admin/market/restock",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      itemId: "agua-embotellada",
      stockToAdd: 10,
      unitPriceCents: 1500
    }
  });
  assert.equal(restock.statusCode, 200, restock.body);
  assert.equal(restock.json().stock, 128);
  assert.equal(restock.json().unitPriceCents, 1500);

  const marketAfterRestock = await request("GET", "/api/market", bob.cookie);
  const restockedWater = marketAfterRestock.json().shops
    .flatMap((shop: { items: { id: string; stock: number; unitPriceCents: number }[] }) => shop.items)
    .find((item: { id: string }) => item.id === "agua-embotellada");
  assert.equal(restockedWater.stock, 128);
  assert.equal(restockedWater.unitPriceCents, 1500);

  // ATM cash/bank conversions are atomic, location-aware and idempotent.
  db.prepare("UPDATE player_wallets SET cash_cents = 5000 WHERE character_id = ?").run(aliceId);
  const atmStatus = await request("GET", "/api/atm", alice.cookie);
  assert.equal(atmStatus.statusCode, 200);
  assert.equal(atmStatus.json().available, true);
  assert.match(atmStatus.json().atm.name, /Centro Habana/);

  const depositPayload = {
    operation: "deposit",
    amountCents: 2000,
    idempotencyKey: "alice-atm-deposit-0001"
  };
  const deposit = await request("POST", "/api/atm/operate", alice.cookie, depositPayload);
  assert.equal(deposit.statusCode, 201, deposit.body);
  assert.equal(deposit.json().cashCents, 3000);
  assert.equal(deposit.json().bankCents, 7100);

  const depositAgain = await request("POST", "/api/atm/operate", alice.cookie, depositPayload);
  assert.equal(depositAgain.statusCode, 200);
  assert.equal(depositAgain.json().replayed, true);
  assert.equal(depositAgain.json().cashCents, 3000);
  assert.equal(depositAgain.json().bankCents, 7100);

  const withdrawPayload = {
    operation: "withdraw",
    amountCents: 1000,
    idempotencyKey: "alice-atm-withdraw-0001"
  };
  const withdraw = await request("POST", "/api/atm/operate", alice.cookie, withdrawPayload);
  assert.equal(withdraw.statusCode, 201, withdraw.body);
  assert.equal(withdraw.json().cashCents, 4000);
  assert.equal(withdraw.json().bankCents, 6100);

  const withdrawAgain = await request("POST", "/api/atm/operate", alice.cookie, withdrawPayload);
  assert.equal(withdrawAgain.statusCode, 200);
  assert.equal(withdrawAgain.json().replayed, true);
  assert.equal(withdrawAgain.json().bankCents, 6100);

  const insufficientCashDeposit = await request("POST", "/api/atm/operate", alice.cookie, {
    operation: "deposit",
    amountCents: 5000,
    idempotencyKey: "alice-atm-insufficient-cash-0001"
  });
  assert.equal(insufficientCashDeposit.statusCode, 409);

  const insufficientBankWithdraw = await request("POST", "/api/atm/operate", alice.cookie, {
    operation: "withdraw",
    amountCents: 7000,
    idempotencyKey: "alice-atm-insufficient-bank-0001"
  });
  assert.equal(insufficientBankWithdraw.statusCode, 409);

  const atmLedger = await request("GET", "/api/economy", alice.cookie);
  assert.equal(atmLedger.json().cashCents, 4000);
  assert.equal(atmLedger.json().bankCents, 6100);
  assert.equal(atmLedger.json().transactions.filter((item: { kind: string }) => item.kind === "deposit").length, 1);
  assert.equal(atmLedger.json().transactions.filter((item: { kind: string }) => item.kind === "withdraw").length, 1);

  // Local market accepts cash and bank payments; each method is idempotent.
  const cashMarketPurchasePayload = {
    itemId: "pan",
    quantity: 1,
    paymentMethod: "cash",
    idempotencyKey: "alice-market-cash-0001"
  };
  const cashMarketPurchase = await request("POST", "/api/market/purchase", alice.cookie, cashMarketPurchasePayload);
  assert.equal(cashMarketPurchase.statusCode, 201, cashMarketPurchase.body);
  assert.equal(cashMarketPurchase.json().paymentMethod, "cash");
  assert.equal(cashMarketPurchase.json().cashCents, 2000);
  assert.equal(cashMarketPurchase.json().bankCents, 6100);

  const cashMarketPurchaseAgain = await request("POST", "/api/market/purchase", alice.cookie, cashMarketPurchasePayload);
  assert.equal(cashMarketPurchaseAgain.statusCode, 200);
  assert.equal(cashMarketPurchaseAgain.json().replayed, true);
  assert.equal(cashMarketPurchaseAgain.json().cashCents, 2000);
  assert.equal(cashMarketPurchaseAgain.json().bankCents, 6100);

  const insufficientCashPurchase = await request("POST", "/api/market/purchase", alice.cookie, {
    itemId: "pan",
    quantity: 2,
    paymentMethod: "cash",
    idempotencyKey: "alice-market-cash-insufficient-0001"
  });
  assert.equal(insufficientCashPurchase.statusCode, 409);
  assert.match(insufficientCashPurchase.json().error, /efectivo/);

  const marketAfterCashPurchase = await request("GET", "/api/market", alice.cookie);
  assert.equal(marketAfterCashPurchase.json().purchases[0].paymentMethod, "cash");
  const walletAfterCashPurchase = await request("GET", "/api/economy", alice.cookie);
  assert.equal(walletAfterCashPurchase.json().cashCents, 2000);
  assert.equal(walletAfterCashPurchase.json().bankCents, 6100);

  // Private business permits require review; staff invitations and capital are server-authoritative.
  const businessApplication = await request("POST", "/api/businesses/apply", alice.cookie, {
    name: "Café de Prueba",
    type: "local",
    sector: "commerce",
    description: "Cafetería comunitaria para venta de alimentos y bebidas."
  });
  assert.equal(businessApplication.statusCode, 201, businessApplication.body);
  assert.equal(businessApplication.json().status, "pending");

  const aliceBusinessesPending = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(aliceBusinessesPending.json().applications[0].status, "pending");
  assert.equal(aliceBusinessesPending.json().businesses.length, 0);

  const duplicateBusinessApplication = await request("POST", "/api/businesses/apply", alice.cookie, {
    name: "Otro Proyecto",
    type: "digital",
    sector: "services",
    description: "Servicios digitales para los ciudadanos."
  });
  assert.equal(duplicateBusinessApplication.statusCode, 409);

  const unauthorizedBusinessReview = await app.inject({
    method: "POST",
    url: "/api/admin/businesses/review",
    headers: { "x-world-admin-token": "wrong-secret" },
    payload: {
      applicationId: businessApplication.json().applicationId,
      decision: "approve"
    }
  });
  assert.equal(unauthorizedBusinessReview.statusCode, 401);

  const approveBusiness = await app.inject({
    method: "POST",
    url: "/api/admin/businesses/review",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      applicationId: businessApplication.json().applicationId,
      decision: "approve",
      reviewNote: "Licencia inicial concedida para la prueba."
    }
  });
  assert.equal(approveBusiness.statusCode, 200, approveBusiness.body);
  const businessId = approveBusiness.json().businessId;

  const reviewBusinessAgain = await app.inject({
    method: "POST",
    url: "/api/admin/businesses/review",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      applicationId: businessApplication.json().applicationId,
      decision: "approve"
    }
  });
  assert.equal(reviewBusinessAgain.statusCode, 409);

  const aliceBusinessState = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(aliceBusinessState.json().businesses.length, 1);
  assert.equal(aliceBusinessState.json().businesses[0].id, businessId);
  assert.equal(aliceBusinessState.json().businesses[0].role, "owner");
  assert.equal(aliceBusinessState.json().businesses[0].balanceCents, 0);
  assert.equal(aliceBusinessState.json().businesses[0].permissions.manageStaff, true);

  const inviteBobToBusiness = await request(
    "POST",
    "/api/businesses/" + businessId + "/invitations",
    alice.cookie,
    { inviteeCharacterId: bob.session.character.id, role: "worker" }
  );
  assert.equal(inviteBobToBusiness.statusCode, 201, inviteBobToBusiness.body);

  const bobBusinessInvitations = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobBusinessInvitations.json().invitations.length, 1);
  assert.equal(bobBusinessInvitations.json().invitations[0].businessId, businessId);
  assert.equal(bobBusinessInvitations.json().invitations[0].role, "worker");

  const bobAcceptsBusinessInvite = await request(
    "POST",
    "/api/business-invitations/" + inviteBobToBusiness.json().invitationId + "/respond",
    bob.cookie,
    { decision: "accept" }
  );
  assert.equal(bobAcceptsBusinessInvite.statusCode, 200, bobAcceptsBusinessInvite.body);

  const bobBusinessState = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobBusinessState.json().businesses.length, 1);
  assert.equal(bobBusinessState.json().businesses[0].role, "worker");
  assert.equal(bobBusinessState.json().businesses[0].permissions.manageFunds, false);
  assert.equal(bobBusinessState.json().businesses[0].permissions.manageStaff, false);

  const bobCannotChangeOwnRole = await request(
    "PATCH",
    "/api/businesses/" + businessId + "/members/" + bob.session.character.id + "/role",
    bob.cookie,
    { role: "manager" }
  );
  assert.equal(bobCannotChangeOwnRole.statusCode, 403);

  const ownerPromotesBob = await request(
    "PATCH",
    "/api/businesses/" + businessId + "/members/" + bob.session.character.id + "/role",
    alice.cookie,
    { role: "manager" }
  );
  assert.equal(ownerPromotesBob.statusCode, 200, ownerPromotesBob.body);
  const bobAsManager = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobAsManager.json().businesses[0].role, "manager");

  const ownerAssignsCashier = await request(
    "PATCH",
    "/api/businesses/" + businessId + "/members/" + bob.session.character.id + "/role",
    alice.cookie,
    { role: "cashier" }
  );
  assert.equal(ownerAssignsCashier.statusCode, 200, ownerAssignsCashier.body);
  const bobAsCashier = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobAsCashier.json().businesses[0].role, "cashier");

  const ownerCannotChangeOwnRole = await request(
    "PATCH",
    "/api/businesses/" + businessId + "/members/" + aliceId + "/role",
    alice.cookie,
    { role: "manager" }
  );
  assert.equal(ownerCannotChangeOwnRole.statusCode, 409);

  const bobCannotInvite = await request(
    "POST",
    "/api/businesses/" + businessId + "/invitations",
    bob.cookie,
    { inviteeCharacterId: aliceId, role: "worker" }
  );
  assert.equal(bobCannotInvite.statusCode, 403);

  const capitalPayload = {
    amountCents: 1500,
    note: "Capital inicial de prueba",
    idempotencyKey: "alice-business-capital-0001"
  };
  const businessCapital = await request(
    "POST",
    "/api/businesses/" + businessId + "/capital",
    alice.cookie,
    capitalPayload
  );
  assert.equal(businessCapital.statusCode, 201, businessCapital.body);
  assert.equal(businessCapital.json().balanceCents, 1500);
  assert.equal(businessCapital.json().bankCents, 4600);

  const businessCapitalAgain = await request(
    "POST",
    "/api/businesses/" + businessId + "/capital",
    alice.cookie,
    capitalPayload
  );
  assert.equal(businessCapitalAgain.statusCode, 200);
  assert.equal(businessCapitalAgain.json().replayed, true);
  assert.equal(businessCapitalAgain.json().balanceCents, 1500);
  assert.equal(businessCapitalAgain.json().bankCents, 4600);

  const bobCannotContributeCapital = await request(
    "POST",
    "/api/businesses/" + businessId + "/capital",
    bob.cookie,
    { amountCents: 100, note: "Aporte no autorizado", idempotencyKey: "bob-business-capital-0001" }
  );
  assert.equal(bobCannotContributeCapital.statusCode, 403);

  const aliceBusinessAfterCapital = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(aliceBusinessAfterCapital.json().businesses[0].balanceCents, 1500);
  assert.equal(aliceBusinessAfterCapital.json().businesses[0].transactions.length, 1);
  assert.equal(aliceBusinessAfterCapital.json().businesses[0].transactions[0].kind, "capital_contribution");
  const aliceWalletAfterCapital = await request("GET", "/api/economy", alice.cookie);
  assert.equal(aliceWalletAfterCapital.json().bankCents, 4600);

  const bobCannotRegisterBusinessExpense = await request(
    "POST",
    "/api/businesses/" + businessId + "/expenses",
    bob.cookie,
    { amountCents: 100, note: "Compra de suministros", idempotencyKey: "bob-business-expense-0001" }
  );
  assert.equal(bobCannotRegisterBusinessExpense.statusCode, 403);

  const businessExpensePayload = {
    amountCents: 300,
    note: "Compra de material de limpieza",
    idempotencyKey: "alice-business-expense-0001"
  };
  const businessExpense = await request(
    "POST",
    "/api/businesses/" + businessId + "/expenses",
    alice.cookie,
    businessExpensePayload
  );
  assert.equal(businessExpense.statusCode, 201, businessExpense.body);
  assert.equal(businessExpense.json().balanceCents, 1200);

  const businessExpenseAgain = await request(
    "POST",
    "/api/businesses/" + businessId + "/expenses",
    alice.cookie,
    businessExpensePayload
  );
  assert.equal(businessExpenseAgain.statusCode, 200);
  assert.equal(businessExpenseAgain.json().replayed, true);
  assert.equal(businessExpenseAgain.json().balanceCents, 1200);

  const insufficientBusinessExpense = await request(
    "POST",
    "/api/businesses/" + businessId + "/expenses",
    alice.cookie,
    { amountCents: 2000, note: "Gasto por encima del saldo", idempotencyKey: "alice-business-expense-insufficient-0001" }
  );
  assert.equal(insufficientBusinessExpense.statusCode, 409);

  const aliceBusinessAfterExpense = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(aliceBusinessAfterExpense.json().businesses[0].balanceCents, 1200);
  assert.equal(aliceBusinessAfterExpense.json().businesses[0].transactions.length, 2);
  assert.ok(aliceBusinessAfterExpense.json().businesses[0].transactions.some((item: { kind: string; amountCents: number }) =>
    item.kind === "expense" && item.amountCents === 300
  ));
  const aliceWalletAfterExpense = await request("GET", "/api/economy", alice.cookie);
  assert.equal(aliceWalletAfterExpense.json().bankCents, 4600, "Company expenses must not debit personal funds.");

  // A local private business can receive stock, publish products and sell them to another citizen.
  db.prepare(`INSERT INTO player_inventory (character_id, item_id, quantity, updated_at)
    VALUES (?, 'kit-herramientas', 3, ?)
    ON CONFLICT(character_id, item_id) DO UPDATE SET
      quantity = player_inventory.quantity + excluded.quantity,
      updated_at = excluded.updated_at`)
    .run(aliceId, new Date().toISOString());

  const depositStockPayload = {
    itemId: "kit-herramientas",
    quantity: 3,
    idempotencyKey: "alice-business-stock-deposit-0001"
  };
  const stockDeposit = await request(
    "POST",
    "/api/businesses/" + businessId + "/inventory/deposit",
    alice.cookie,
    depositStockPayload
  );
  assert.equal(stockDeposit.statusCode, 201, stockDeposit.body);
  assert.equal(stockDeposit.json().businessStock, 3);

  const stockDepositAgain = await request(
    "POST",
    "/api/businesses/" + businessId + "/inventory/deposit",
    alice.cookie,
    depositStockPayload
  );
  assert.equal(stockDepositAgain.statusCode, 200);
  assert.equal(stockDepositAgain.json().replayed, true);
  assert.equal(stockDepositAgain.json().businessStock, 3);

  const publishProduct = await request(
    "POST",
    "/api/businesses/" + businessId + "/products",
    alice.cookie,
    { itemId: "kit-herramientas", unitPriceCents: 5000, listed: true }
  );
  assert.equal(publishProduct.statusCode, 200, publishProduct.body);
  assert.equal(publishProduct.json().listed, true);
  assert.equal(publishProduct.json().stock, 3);

  const cashierCannotDepositStock = await request(
    "POST",
    "/api/businesses/" + businessId + "/inventory/deposit",
    bob.cookie,
    { itemId: "kit-herramientas", quantity: 1, idempotencyKey: "bob-business-stock-denied-0001" }
  );
  assert.equal(cashierCannotDepositStock.statusCode, 403);
  const cashierCannotPublishProduct = await request(
    "POST",
    "/api/businesses/" + businessId + "/products",
    bob.cookie,
    { itemId: "kit-herramientas", unitPriceCents: 6000, listed: true }
  );
  assert.equal(cashierCannotPublishProduct.statusCode, 403);

  const carol = await register("carol@example.test");
  const carolId = carol.session.character.id;
  db.prepare(`INSERT INTO player_wallets (character_id, cash_cents, bank_cents, updated_at)
    VALUES (?, 10000, 12000, ?)
    ON CONFLICT(character_id) DO UPDATE SET
      cash_cents = excluded.cash_cents,
      bank_cents = excluded.bank_cents,
      updated_at = excluded.updated_at`)
    .run(carolId, new Date().toISOString());

  const localBusinessMarket = await request("GET", "/api/business-market", carol.cookie);
  assert.equal(localBusinessMarket.statusCode, 200);
  assert.equal(localBusinessMarket.json().stores.length, 1);
  assert.equal(localBusinessMarket.json().stores[0].businessId, businessId);
  assert.equal(localBusinessMarket.json().stores[0].items[0].stock, 3);

  // The cashier can charge a nearby contact through the business POS terminal.
  const bobAddsCarolAsContact = await request("POST", "/api/contacts", bob.cookie, {
    targetCharacterId: carolId
  });
  assert.equal(bobAddsCarolAsContact.statusCode, 200, bobAddsCarolAsContact.body);

  const posSalePayload = {
    buyerCharacterId: carolId,
    itemId: "kit-herramientas",
    quantity: 1,
    paymentMethod: "cash",
    idempotencyKey: "bob-pos-ledger-sale-0001"
  };
  const posBeforeShift = await request(
    "POST",
    "/api/businesses/" + businessId + "/pos-sale",
    bob.cookie,
    { ...posSalePayload, idempotencyKey: "bob-pos-without-shift-0001" }
  );
  assert.equal(posBeforeShift.statusCode, 409);
  assert.match(posBeforeShift.json().error, /turno de caja/i);

  const openCashShiftPayload = {
    openingCashCents: 500,
    idempotencyKey: "bob-business-cash-open-0001"
  };
  const openCashShift = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/open",
    bob.cookie,
    openCashShiftPayload
  );
  assert.equal(openCashShift.statusCode, 201, openCashShift.body);
  assert.equal(openCashShift.json().openingCashCents, 500);
  assert.equal(openCashShift.json().balanceCents, 700);

  const openCashShiftAgain = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/open",
    bob.cookie,
    openCashShiftPayload
  );
  assert.equal(openCashShiftAgain.statusCode, 200);
  assert.equal(openCashShiftAgain.json().replayed, true);
  assert.equal(openCashShiftAgain.json().shiftId, openCashShift.json().shiftId);

  const secondOpenCashShift = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/open",
    bob.cookie,
    { openingCashCents: 0, idempotencyKey: "bob-business-cash-open-0002" }
  );
  assert.equal(secondOpenCashShift.statusCode, 409);

  const otherCitizenCannotCloseCashShift = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/" + openCashShift.json().shiftId + "/close",
    carol.cookie,
    { closingCashCents: 500 }
  );
  assert.equal(otherCitizenCannotCloseCashShift.statusCode, 403);

  const ownerCannotRemoveCashierWithOpenTill = await request(
    "DELETE",
    "/api/businesses/" + businessId + "/members/" + bob.session.character.id,
    alice.cookie
  );
  assert.equal(ownerCannotRemoveCashierWithOpenTill.statusCode, 409);
  assert.match(ownerCannotRemoveCashierWithOpenTill.json().error, /cerrar su turno/i);

  const ownerCannotDemoteCashierWithOpenTill = await request(
    "PATCH",
    "/api/businesses/" + businessId + "/members/" + bob.session.character.id + "/role",
    alice.cookie,
    { role: "worker" }
  );
  assert.equal(ownerCannotDemoteCashierWithOpenTill.statusCode, 409);
  assert.match(ownerCannotDemoteCashierWithOpenTill.json().error, /cerrar su turno/i);

  const bobOpenCashShiftState = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobOpenCashShiftState.json().businesses[0].cashRegister.openingCashCents, 500);
  assert.equal(bobOpenCashShiftState.json().businesses[0].cashRegister.expectedCashCents, 500);

  const posSale = await request(
    "POST",
    "/api/businesses/" + businessId + "/pos-sale",
    bob.cookie,
    posSalePayload
  );
  assert.equal(posSale.statusCode, 201, posSale.body);
  assert.equal(posSale.json().buyerCashCents, 5000);
  assert.equal(posSale.json().buyerBankCents, 12000);
  assert.equal(posSale.json().paymentMethod, "cash");

  const posSaleAgain = await request(
    "POST",
    "/api/businesses/" + businessId + "/pos-sale",
    bob.cookie,
    posSalePayload
  );
  assert.equal(posSaleAgain.statusCode, 200);
  assert.equal(posSaleAgain.json().replayed, true);
  assert.equal(posSaleAgain.json().buyerCashCents, 5000);

  const bobCashShiftAfterSale = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobCashShiftAfterSale.json().businesses[0].cashRegister.cashSalesCents, 5000);
  assert.equal(bobCashShiftAfterSale.json().businesses[0].cashRegister.expectedCashCents, 5500);

  const closeCashShift = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/" + openCashShift.json().shiftId + "/close",
    bob.cookie,
    { closingCashCents: 5500 }
  );
  assert.equal(closeCashShift.statusCode, 200, closeCashShift.body);
  assert.equal(closeCashShift.json().cashSalesCents, 5000);
  assert.equal(closeCashShift.json().expectedCashCents, 5500);
  assert.equal(closeCashShift.json().closingCashCents, 5500);
  assert.equal(closeCashShift.json().differenceCents, 0);
  assert.equal(closeCashShift.json().balanceCents, 6200);

  const closeCashShiftAgain = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/" + openCashShift.json().shiftId + "/close",
    bob.cookie,
    { closingCashCents: 5500 }
  );
  assert.equal(closeCashShiftAgain.statusCode, 200);
  assert.equal(closeCashShiftAgain.json().replayed, true);
  assert.equal(closeCashShiftAgain.json().balanceCents, 6200);

  const closeCashShiftWithDifferentCount = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/" + openCashShift.json().shiftId + "/close",
    bob.cookie,
    { closingCashCents: 5400 }
  );
  assert.equal(closeCashShiftWithDifferentCount.statusCode, 409);
  const walletAfterRejectedReconciliation = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(walletAfterRejectedReconciliation.json().businesses[0].balanceCents, 6200);

  const bobClosedShiftHistory = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobClosedShiftHistory.json().businesses[0].cashRegister, null);
  assert.equal(bobClosedShiftHistory.json().businesses[0].cashShiftHistory[0].status, "closed");
  assert.equal(bobClosedShiftHistory.json().businesses[0].cashShiftHistory[0].cashSalesCents, 5000);
  assert.equal(bobClosedShiftHistory.json().businesses[0].cashShiftHistory[0].differenceCents, 0);

  const marketAfterPosSale = await request("GET", "/api/business-market", carol.cookie);
  assert.equal(marketAfterPosSale.json().stores[0].items[0].stock, 2);
  assert.equal(marketAfterPosSale.json().purchases.length, 1);
  assert.equal(marketAfterPosSale.json().purchases[0].businessName, "Café de Prueba");
  assert.equal(marketAfterPosSale.json().purchases[0].productName, "Kit de herramientas");
  assert.equal(marketAfterPosSale.json().purchases[0].paymentMethod, "cash");
  const businessAfterPosSale = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(businessAfterPosSale.json().businesses[0].balanceCents, 6200);
  assert.equal(businessAfterPosSale.json().businesses[0].transactions.filter((item: { kind: string }) => item.kind === "sale").length, 1);
  const cashierSalesHistory = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(cashierSalesHistory.json().businesses[0].role, "cashier");
  assert.equal(cashierSalesHistory.json().businesses[0].transactions.length, 1);
  assert.equal(cashierSalesHistory.json().businesses[0].transactions[0].kind, "sale");

  const cashierCannotBuyOwnBusinessStock = await request(
    "POST",
    "/api/business-market/purchase",
    bob.cookie,
    {
      businessId,
      itemId: "kit-herramientas",
      quantity: 1,
      paymentMethod: "bank",
      idempotencyKey: "bob-own-business-stock-0001"
    }
  );
  assert.equal(cashierCannotBuyOwnBusinessStock.statusCode, 409);

  const privateBusinessPurchasePayload = {
    businessId,
    itemId: "kit-herramientas",
    quantity: 1,
    paymentMethod: "bank",
    idempotencyKey: "carol-business-purchase-bank-0001"
  };
  const privateBusinessPurchase = await request(
    "POST",
    "/api/business-market/purchase",
    carol.cookie,
    privateBusinessPurchasePayload
  );
  assert.equal(privateBusinessPurchase.statusCode, 201, privateBusinessPurchase.body);
  assert.equal(privateBusinessPurchase.json().bankCents, 7000);
  assert.equal(privateBusinessPurchase.json().paymentMethod, "bank");

  const privateBusinessPurchaseAgain = await request(
    "POST",
    "/api/business-market/purchase",
    carol.cookie,
    privateBusinessPurchasePayload
  );
  assert.equal(privateBusinessPurchaseAgain.statusCode, 200);
  assert.equal(privateBusinessPurchaseAgain.json().replayed, true);
  assert.equal(privateBusinessPurchaseAgain.json().bankCents, 7000);

  const cashBusinessPurchase = await request(
    "POST",
    "/api/business-market/purchase",
    carol.cookie,
    {
      businessId,
      itemId: "kit-herramientas",
      quantity: 1,
      paymentMethod: "cash",
      idempotencyKey: "carol-business-purchase-cash-0001"
    }
  );
  assert.equal(cashBusinessPurchase.statusCode, 201, cashBusinessPurchase.body);
  assert.equal(cashBusinessPurchase.json().cashCents, 0);
  assert.equal(cashBusinessPurchase.json().bankCents, 7000);

  // Replenish one unit only for the insufficient-cash edge case so stock validation does not mask the balance check.
  db.prepare("UPDATE business_inventory SET quantity = 1 WHERE business_id = ? AND item_id = 'kit-herramientas'")
    .run(businessId);
  const businessPurchaseInsufficientCash = await request(
    "POST",
    "/api/business-market/purchase",
    carol.cookie,
    {
      businessId,
      itemId: "kit-herramientas",
      quantity: 1,
      paymentMethod: "cash",
      idempotencyKey: "carol-business-purchase-no-cash-0001"
    }
  );
  assert.equal(businessPurchaseInsufficientCash.statusCode, 409);
  assert.match(businessPurchaseInsufficientCash.json().error, /efectivo/);
  db.prepare("UPDATE business_inventory SET quantity = 0 WHERE business_id = ? AND item_id = 'kit-herramientas'")
    .run(businessId);

  // A bank POS charge is credited immediately; only physical cash waits for till closing.
  db.prepare("UPDATE business_inventory SET quantity = 1 WHERE business_id = ? AND item_id = 'kit-herramientas'")
    .run(businessId);
  const openBankPosShift = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/open",
    bob.cookie,
    { openingCashCents: 0, idempotencyKey: "bob-business-bank-shift-0001" }
  );
  assert.equal(openBankPosShift.statusCode, 201, openBankPosShift.body);
  const bankPosSale = await request(
    "POST",
    "/api/businesses/" + businessId + "/pos-sale",
    bob.cookie,
    {
      buyerCharacterId: carolId,
      itemId: "kit-herramientas",
      quantity: 1,
      paymentMethod: "bank",
      idempotencyKey: "bob-pos-bank-ledger-sale-0001"
    }
  );
  assert.equal(bankPosSale.statusCode, 201, bankPosSale.body);
  assert.equal(bankPosSale.json().buyerBankCents, 2000);
  const businessAfterBankPosSale = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(businessAfterBankPosSale.json().businesses[0].balanceCents, 21200);
  const bobBankShiftState = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobBankShiftState.json().businesses[0].cashRegister.bankSalesCents, 5000);
  assert.equal(bobBankShiftState.json().businesses[0].cashRegister.cashSalesCents, 0);
  const closeBankPosShift = await request(
    "POST",
    "/api/businesses/" + businessId + "/cash-shifts/" + openBankPosShift.json().shiftId + "/close",
    bob.cookie,
    { closingCashCents: 0 }
  );
  assert.equal(closeBankPosShift.statusCode, 200, closeBankPosShift.body);
  assert.equal(closeBankPosShift.json().expectedCashCents, 0);
  assert.equal(closeBankPosShift.json().differenceCents, 0);
  assert.equal(closeBankPosShift.json().balanceCents, 21200);
  db.prepare("UPDATE business_inventory SET quantity = 0 WHERE business_id = ? AND item_id = 'kit-herramientas'")
    .run(businessId);

  const carolInventoryAfterPurchase = await request("GET", "/api/inventory", carol.cookie);
  assert.equal(carolInventoryAfterPurchase.json().items.find((item: { id: string }) => item.id === "kit-herramientas").quantity, 4);
  const aliceBusinessAfterSales = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(aliceBusinessAfterSales.json().businesses[0].balanceCents, 21200);
  assert.equal(aliceBusinessAfterSales.json().businesses[0].transactions.filter((item: { kind: string }) => item.kind === "sale").length, 4);
  assert.equal(aliceBusinessAfterSales.json().businesses[0].inventory.find((item: { itemId: string }) => item.itemId === "kit-herramientas").quantity, 0);

  const unlistProduct = await app.inject({
    method: "DELETE",
    url: "/api/businesses/" + businessId + "/products/kit-herramientas",
    headers: { cookie: alice.cookie }
  });
  assert.equal(unlistProduct.statusCode, 200);
  const privateMarketAfterUnlisting = await request("GET", "/api/business-market", carol.cookie);
  assert.equal(privateMarketAfterUnlisting.json().stores.length, 0);

  const bobCannotRemoveBusinessMember = await request(
    "DELETE",
    "/api/businesses/" + businessId + "/members/" + aliceId,
    bob.cookie
  );
  assert.equal(bobCannotRemoveBusinessMember.statusCode, 403);
  const ownerCannotRemoveSelf = await request(
    "DELETE",
    "/api/businesses/" + businessId + "/members/" + aliceId,
    alice.cookie
  );
  assert.equal(ownerCannotRemoveSelf.statusCode, 409);

  const ownerRemovesBob = await request(
    "DELETE",
    "/api/businesses/" + businessId + "/members/" + bob.session.character.id,
    alice.cookie
  );
  assert.equal(ownerRemovesBob.statusCode, 200, ownerRemovesBob.body);
  const teamAfterRemoval = await request("GET", "/api/businesses", alice.cookie);
  assert.equal(teamAfterRemoval.json().businesses[0].members.length, 1);
  assert.equal(teamAfterRemoval.json().businesses[0].members[0].role, "owner");
  const bobAfterBusinessRemoval = await request("GET", "/api/businesses", bob.cookie);
  assert.equal(bobAfterBusinessRemoval.json().businesses.length, 0);

  // Job applications are stored and only the protected employer review can activate a position.
  const aliceJobApplication = await request("POST", "/api/jobs/apply", alice.cookie, {
    jobId: "operario-electrico",
    message: "Tengo interés en colaborar con el mantenimiento eléctrico."
  });
  assert.equal(aliceJobApplication.statusCode, 201, aliceJobApplication.body);
  assert.equal(aliceJobApplication.json().status, "pending");

  const aliceJobsPending = await request("GET", "/api/jobs", alice.cookie);
  assert.equal(aliceJobsPending.json().employment, null);
  assert.equal(aliceJobsPending.json().applications[0].status, "pending");

  const duplicateJobApplication = await request("POST", "/api/jobs/apply", alice.cookie, {
    jobId: "tecnico-telecom",
    message: "Otra solicitud"
  });
  assert.equal(duplicateJobApplication.statusCode, 409);

  const approveJob = await app.inject({
    method: "POST",
    url: "/api/admin/jobs/review",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      applicationId: aliceJobApplication.json().applicationId,
      decision: "approve",
      note: "Solicitud aceptada en la prueba."
    }
  });
  assert.equal(approveJob.statusCode, 200, approveJob.body);
  const aliceEmployed = await request("GET", "/api/jobs", alice.cookie);
  assert.equal(aliceEmployed.json().employment.jobId, "operario-electrico");
  assert.equal(aliceEmployed.json().applications[0].status, "approved");

  // State-company payroll is paid from the local treasury, which starts empty.
  // Fund the electrical company explicitly so closing the shift can pay the wage.
  const fundElectricCompany = await app.inject({
    method: "POST",
    url: "/api/admin/public-enterprises/finance-entry",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      companyId: "empresa-electrica",
      provinceId: "la-habana",
      localityId: "centro-habana",
      movementType: "income",
      category: "budget_allocation",
      amountCents: 50_000,
      description: "Asignación presupuestaria de prueba para nómina.",
      idempotencyKey: "test-electric-budget-0001"
    }
  });
  assert.equal(fundElectricCompany.statusCode, 200, fundElectricCompany.body);

  const repairOutage = await app.inject({
    method: "POST",
    url: "/api/admin/locality-services",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "la-habana",
      localityId: "centro-habana",
      electricityAvailable: false,
      reason: "Avería eléctrica para prueba de reparación colectiva"
    }
  });
  assert.equal(repairOutage.statusCode, 200, repairOutage.body);
  const electricityBeforeRepair = await request("GET", "/api/world/services", alice.cookie);
  assert.equal(electricityBeforeRepair.json().electricityAvailable, false);
  const initialRepairTasks = await request("GET", "/api/jobs/tasks", alice.cookie);
  assert.equal(initialRepairTasks.json().tasks.length, 1);
  assert.equal(initialRepairTasks.json().tasks[0].completedWork, 0);
  const requiredRepairWork = initialRepairTasks.json().tasks[0].requiredWork;
  assert.ok(requiredRepairWork >= 3 && requiredRepairWork <= 5);
  assert.equal(initialRepairTasks.json().tasks[0].canContribute, false);

  const startShift = await request("POST", "/api/jobs/shift/start", alice.cookie);
  assert.equal(startShift.statusCode, 201, startShift.body);
  const shiftState = await request("GET", "/api/jobs", alice.cookie);
  assert.equal(shiftState.json().activeShift.id, startShift.json().shiftId);
  assert.equal(shiftState.json().canStartShift, false);
  const repairTasksBeforeWorkMinute = await request("GET", "/api/jobs/tasks", alice.cookie);
  assert.equal(repairTasksBeforeWorkMinute.json().tasks[0].canContribute, false);
  assert.match(repairTasksBeforeWorkMinute.json().tasks[0].reason, /un minuto/);

  const duplicateShift = await request("POST", "/api/jobs/shift/start", alice.cookie);
  assert.equal(duplicateShift.statusCode, 409);
  const resignDuringShift = await request("POST", "/api/jobs/quit", alice.cookie);
  assert.equal(resignDuringShift.statusCode, 409);

  const travelDuringShift = await request("POST", "/api/travel", alice.cookie, {
    provinceId: "la-habana",
    localityId: "vedado"
  });
  assert.equal(travelDuringShift.statusCode, 409);

  // One minute on an active electrical shift contributes one point to the shared repair.
  db.prepare("UPDATE player_work_shifts SET started_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 120_000).toISOString(), startShift.json().shiftId);
  const tasksDuringShift = await request("GET", "/api/jobs/tasks", alice.cookie);
  const electricalTask = tasksDuringShift.json().tasks[0];
  assert.equal(electricalTask.canContribute, true);
  const firstRepairContribution = await request(
    "POST",
    "/api/jobs/tasks/" + electricalTask.id + "/work",
    alice.cookie
  );
  assert.equal(firstRepairContribution.statusCode, 200, firstRepairContribution.body);
  assert.equal(firstRepairContribution.json().completedWork, 1);
  assert.equal(firstRepairContribution.json().resolved, false);

  const endShift = await request("POST", "/api/jobs/shift/end", alice.cookie);
  assert.equal(endShift.statusCode, 200, endShift.body);
  assert.equal(endShift.json().creditedHours, 2);
  assert.equal(endShift.json().paidCents, 5_250);

  const repeatShiftEnd = await request("POST", "/api/jobs/shift/end", alice.cookie);
  assert.equal(repeatShiftEnd.statusCode, 409);
  const walletAfterPayroll = await request("GET", "/api/economy", alice.cookie);
  assert.equal(walletAfterPayroll.json().bankCents, 9_850);
  const jobsAfterShift = await request("GET", "/api/jobs", alice.cookie);
  assert.equal(jobsAfterShift.json().activeShift, null);

  // Each contribution requires a separate shift; the required total reflects public-enterprise capacity.
  for (let contributionNumber = 2; contributionNumber <= requiredRepairWork; contributionNumber += 1) {
    const nextShift = await request("POST", "/api/jobs/shift/start", alice.cookie);
    assert.equal(nextShift.statusCode, 201, nextShift.body);
    db.prepare("UPDATE player_work_shifts SET started_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 60_000).toISOString(), nextShift.json().shiftId);

    const repairTasks = await request("GET", "/api/jobs/tasks", alice.cookie);
    const openTask = repairTasks.json().tasks[0];
    assert.equal(openTask.canContribute, true);
    const contribution = await request("POST", "/api/jobs/tasks/" + openTask.id + "/work", alice.cookie);
    assert.equal(contribution.statusCode, 200, contribution.body);
    assert.equal(contribution.json().completedWork, contributionNumber);
    assert.equal(contribution.json().resolved, contributionNumber === requiredRepairWork);

    const closeShift = await request("POST", "/api/jobs/shift/end", alice.cookie);
    assert.equal(closeShift.statusCode, 200, closeShift.body);
  }

  const electricityAfterRepair = await request("GET", "/api/world/services", alice.cookie);
  assert.equal(electricityAfterRepair.json().electricityAvailable, true);
  const noMoreRepairTasks = await request("GET", "/api/jobs/tasks", alice.cookie);
  assert.equal(noMoreRepairTasks.json().tasks.length, 0);

  const secondJobWhileEmployed = await request("POST", "/api/jobs/apply", alice.cookie, {
    jobId: "dependiente-comercio"
  });
  assert.equal(secondJobWhileEmployed.statusCode, 409);

  const resignation = await request("POST", "/api/jobs/quit", alice.cookie);
  assert.equal(resignation.statusCode, 200);
  const afterResignation = await request("GET", "/api/jobs", alice.cookie);
  assert.equal(afterResignation.json().employment, null);

  const bobJobApplication = await request("POST", "/api/jobs/apply", bob.cookie, {
    jobId: "dependiente-comercio"
  });
  assert.equal(bobJobApplication.statusCode, 201);
  const rejectJob = await app.inject({
    method: "POST",
    url: "/api/admin/jobs/review",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      applicationId: bobJobApplication.json().applicationId,
      decision: "reject",
      note: "Vacante no asignada en esta prueba."
    }
  });
  assert.equal(rejectJob.statusCode, 200);
  const bobJobStatus = await request("GET", "/api/jobs", bob.cookie);
  assert.equal(bobJobStatus.json().applications[0].status, "rejected");

  db.prepare("UPDATE characters SET locality_id = 'vedado' WHERE id = ?").run(bob.session.character.id);
  const remoteLocalityTransfer = await request("POST", "/api/inventory/transfer", alice.cookie, {
    recipientId: bob.session.character.id,
    itemId: "agua-embotellada",
    quantity: 1,
    idempotencyKey: "alice-water-different-locality-0001"
  });
  assert.equal(remoteLocalityTransfer.statusCode, 409);
  db.prepare("UPDATE characters SET locality_id = 'centro-habana' WHERE id = ?").run(bob.session.character.id);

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
  const requiredPhoneApps = [
    "Llamadas", "Contactos", "SMS", "Ajustes", "Drak Apps", "MiBarrio",
    "TropiChat", "Banco", "Empleo", "Mercado", "Empresa", "Mapas",
    "Navegador", "Transporte", "Vivienda", "Servicios", "Mi perfil", "Avisos"
  ];
  for (const appName of requiredPhoneApps) {
    assert.ok(chargedPhone.json().apps.includes(appName), "Starter phone must have " + appName + " installed.");
    const catalogueEntry = chargedPhone.json().appCatalog.find((entry: { name: string }) => entry.name === appName);
    assert.ok(catalogueEntry?.installed, appName + " must appear installed in the phone catalogue.");
  }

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
  const publicOperationsDuringOutage = outage.json().publicEnterpriseOperations;
  const powerAffectedElectricCompany = publicOperationsDuringOutage.find(
    (company: { companyId: string }) => company.companyId === "empresa-electrica"
  );
  assert.ok(powerAffectedElectricCompany.operatingPercent < initialElectricCompany.operation.operatingPercent);
  const operationHistoryAfterOutage = db.prepare(`SELECT COUNT(*) AS count
    FROM public_enterprise_operation_history
    WHERE company_id = 'empresa-electrica' AND province_id = 'la-habana' AND locality_id = 'centro-habana'`)
    .get() as { count: number };
  assert.ok(operationHistoryAfterOutage.count >= 1);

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
  const powerRestoredCompany = restorePower.json().publicEnterpriseOperations.find(
    (company: { companyId: string }) => company.companyId === "empresa-electrica"
  );
  // Preventive maintenance may raise equipment condition above its initial value.
  assert.ok(powerRestoredCompany.operatingPercent >= initialElectricCompany.operation.operatingPercent);
  assert.ok(powerRestoredCompany.operatingPercent > powerAffectedElectricCompany.operatingPercent);

  const trip = await request("POST", "/api/travel", alice.cookie, {
    provinceId: "la-habana",
    localityId: "vedado"
  });
  assert.equal(trip.statusCode, 202, trip.body);
  assert.equal(trip.json().durationSeconds, 15);
  // Keep the journey deterministically active while validating travel restrictions.
  db.prepare("UPDATE player_travel SET arrival_at = ? WHERE character_id = ?")
    .run(new Date(Date.now() + 60_000).toISOString(), aliceId);

  const phoneDuringTrip = await request("GET", "/api/phone", alice.cookie);
  assert.equal(phoneDuringTrip.json().charging, false);

  const chargingDuringTrip = await request("POST", "/api/phone/charging", alice.cookie, { charging: true });
  assert.equal(chargingDuringTrip.statusCode, 409);

  const presenceDuringTrip = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(presenceDuringTrip.json().scope, "travel");

  const aliceSendDuringTrip = await request("POST", "/api/messages", alice.cookie, {
    recipientId: bob.session.character.id,
    text: "No debería poder escribir desde el viaje."
  });
  assert.equal(aliceSendDuringTrip.statusCode, 409);
  const bobMessageDuringTravel = await request("POST", "/api/messages", bob.cookie, {
    recipientId: aliceId,
    text: "Te escribo mientras estás de camino."
  });
  assert.equal(bobMessageDuringTravel.statusCode, 200, bobMessageDuringTravel.body);
  assert.equal(bobMessageDuringTravel.json().message.status, "sent");
  assert.equal(bobMessageDuringTravel.json().message.deliveredAt, null);
  const aliceReadDuringTrip = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.equal(aliceReadDuringTrip.statusCode, 409);

  const bobAfterDeparture = await request("GET", "/api/presence/locality", bob.cookie);
  assert.equal(bobAfterDeparture.json().onlineCount, 1);
  assert.equal(bobAfterDeparture.json().players[0].displayName, "Nuevo ciudadano");

  // Complete the trip deterministically without making the test sleep.
  db.prepare("UPDATE player_travel SET arrival_at = ? WHERE character_id = ?")
    .run(new Date(Date.now() - 1_000).toISOString(), aliceId);
  // A location query completes the trip and must use the destination, not the
  // stale session snapshot or the origin locality's roster.
  const destinationBeforeHeartbeat = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(destinationBeforeHeartbeat.json().scope, "locality");
  assert.equal(destinationBeforeHeartbeat.json().onlineCount, 0);

  const arrivalHeartbeat = await request("POST", "/api/presence/heartbeat", alice.cookie);
  assert.equal(arrivalHeartbeat.statusCode, 200);
  assert.equal(arrivalHeartbeat.json().scope, "locality");

  const moveWithoutConfirmation = await request("PATCH", "/api/housing/residence", alice.cookie, {
    neighborhood: "Vedado",
    streetName: "Calle 23",
    streetNumber: "120",
    buildingName: "Residencial 23",
    apartment: "5A",
    dwellingType: "apartment"
  });
  assert.equal(moveWithoutConfirmation.statusCode, 409);
  const moveToVedado = await request("PATCH", "/api/housing/residence", alice.cookie, {
    neighborhood: "Vedado",
    streetName: "Calle 23",
    streetNumber: "120",
    buildingName: "Residencial 23",
    apartment: "5A",
    dwellingType: "apartment",
    moveResidence: true
  });
  assert.equal(moveToVedado.statusCode, 200, moveToVedado.body);
  assert.equal(moveToVedado.json().moved, true);
  const housingAfterMove = await request("GET", "/api/housing", alice.cookie);
  assert.equal(housingAfterMove.json().residence.localityId, "vedado");
  assert.equal(housingAfterMove.json().homeIsCurrentLocation, true);
  // The earlier same-locality address update also records history.
  assert.equal(housingAfterMove.json().history.length, 2);
  assert.equal(housingAfterMove.json().history[0].toLocalityId, "vedado");

  const aliceReadsAfterArrival = await request("GET", "/api/messages/" + bob.session.character.id, alice.cookie);
  assert.equal(aliceReadsAfterArrival.statusCode, 200, aliceReadsAfterArrival.body);
  const deliveredAfterArrival = aliceReadsAfterArrival.json().messages.at(-1);
  assert.equal(deliveredAfterArrival.text, "Te escribo mientras estás de camino.");
  assert.ok(deliveredAfterArrival.deliveredAt);
  assert.ok(deliveredAfterArrival.readAt);
  const bobSeesReadAfterArrival = await request("GET", "/api/messages/" + aliceId, bob.cookie);
  assert.ok(bobSeesReadAfterArrival.json().messages.at(-1).readAt);

  const aliceAtDestination = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(aliceAtDestination.json().onlineCount, 1);
  assert.equal(aliceAtDestination.json().players[0].displayName, "Nuevo ciudadano");

  const bobStillAtOrigin = await request("GET", "/api/presence/locality", bob.cookie);
  assert.equal(bobStillAtOrigin.json().onlineCount, 1);

  // The grid admin can configure a provincial dispatch and locality feeder.
  const matanzasGrid = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/province",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      defaultMode: "managed",
      availableGenerationKw: 0,
      totalDemandKw: 1000,
      rotationCycleMinutes: 60,
      rotationOutageMinutes: 0,
      notes: "Parámetros de prueba del despacho, no datos reales."
    }
  });
  assert.equal(matanzasGrid.statusCode, 200, matanzasGrid.body);

  const matanzasCircuit = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/circuit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      circuitCode: "MTZ-01",
      mode: "inherit",
      priority: 3,
      demandKw: 1000,
      backupPowerKw: 0,
      rotationOffsetMinutes: 0,
      enabled: true
    }
  });
  assert.equal(matanzasCircuit.statusCode, 200, matanzasCircuit.body);
  assert.equal(matanzasCircuit.json().circuit.electricityAvailable, false);
  assert.equal(matanzasCircuit.json().circuit.supplyPercent, 0);

  const matanzasGeneratorLow = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-unit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      name: "Unidad generadora de prueba",
      generationType: "diesel",
      capacityKw: 400,
      availablePercent: 100,
      fuelPercent: 100,
      conditionPercent: 100,
      status: "online"
    }
  });
  assert.equal(matanzasGeneratorLow.statusCode, 200, matanzasGeneratorLow.body);
  assert.equal(matanzasGeneratorLow.json().affectedCircuits, 1);
  let matanzasPowerState = db.prepare("SELECT electricity_available FROM locality_infrastructure WHERE province_id = 'matanzas' AND locality_id = 'matanzas-ciudad'")
    .get() as { electricity_available: number };
  assert.equal(matanzasPowerState.electricity_available, 0);

  const matanzasGeneratorRestored = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-unit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      name: "Unidad generadora de prueba",
      generationType: "diesel",
      capacityKw: 1200,
      availablePercent: 100,
      fuelPercent: 100,
      conditionPercent: 100,
      status: "online"
    }
  });
  assert.equal(matanzasGeneratorRestored.statusCode, 200, matanzasGeneratorRestored.body);
  matanzasPowerState = db.prepare("SELECT electricity_available FROM locality_infrastructure WHERE province_id = 'matanzas' AND locality_id = 'matanzas-ciudad'")
    .get() as { electricity_available: number };
  assert.equal(matanzasPowerState.electricity_available, 1);

  const unauthorizedPowerGridState = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "invalid-power-token" }
  });
  assert.equal(unauthorizedPowerGridState.statusCode, 401);

  const authorizedPowerGridState = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(authorizedPowerGridState.statusCode, 200, authorizedPowerGridState.body);
  assert.equal(authorizedPowerGridState.json().circuits[0].circuitCode, "MTZ-01");
  assert.equal(
    authorizedPowerGridState.json().circuits[0].publicEnterprises.length,
    initialPublicOperations.json().companies.length
  );
  assert.ok(authorizedPowerGridState.json().circuits[0].publicEnterprises.some(
    (company: { id: string }) => company.id === "transporte-provincial"
  ));
  assert.equal(authorizedPowerGridState.json().generationUnits[0].code, "MTZ-G1");

  const enableMatanzasRotation = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/province",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      defaultMode: "rotational",
      availableGenerationKw: 1200,
      totalDemandKw: 1000,
      rotationCycleMinutes: 30,
      rotationOutageMinutes: 20,
      notes: "Ciclo de rotación simulado para prueba."
    }
  });
  assert.equal(enableMatanzasRotation.statusCode, 200, enableMatanzasRotation.body);
  db.prepare("UPDATE province_power_grid SET cycle_started_at = ? WHERE province_id = 'matanzas'")
    .run(new Date(Date.now() - 5 * 60_000).toISOString());
  const matanzasScheduledOutage = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/circuit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      circuitCode: "MTZ-01",
      mode: "inherit",
      priority: 3,
      demandKw: 1000,
      backupPowerKw: 0,
      rotationOffsetMinutes: 0,
      enabled: true
    }
  });
  assert.equal(matanzasScheduledOutage.statusCode, 200, matanzasScheduledOutage.body);
  assert.equal(matanzasScheduledOutage.json().circuit.scheduledOutage, true);
  assert.equal(matanzasScheduledOutage.json().circuit.electricityAvailable, false);

  db.prepare("UPDATE province_power_grid SET cycle_started_at = ? WHERE province_id = 'matanzas'")
    .run(new Date(Date.now() - 25 * 60_000).toISOString());
  const matanzasScheduledRestoration = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/circuit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      circuitCode: "MTZ-01",
      mode: "inherit",
      priority: 3,
      demandKw: 1000,
      backupPowerKw: 0,
      rotationOffsetMinutes: 0,
      enabled: true
    }
  });
  assert.equal(matanzasScheduledRestoration.statusCode, 200, matanzasScheduledRestoration.body);
  assert.equal(matanzasScheduledRestoration.json().circuit.scheduledOutage, false);
  assert.equal(matanzasScheduledRestoration.json().circuit.electricityAvailable, true);

  // The on-window of a rotational circuit still depends on available generation.
  const matanzasRotationalLowGeneration = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-unit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      name: "Unidad generadora de prueba",
      generationType: "diesel",
      capacityKw: 400,
      availablePercent: 100,
      fuelPercent: 100,
      conditionPercent: 100,
      status: "online"
    }
  });
  assert.equal(matanzasRotationalLowGeneration.statusCode, 200, matanzasRotationalLowGeneration.body);
  assert.equal(matanzasRotationalLowGeneration.json().affectedCircuits, 1);
  const matanzasRotationalPartial = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(matanzasRotationalPartial.statusCode, 200, matanzasRotationalPartial.body);
  assert.equal(matanzasRotationalPartial.json().circuits[0].supplyPercent, 40);
  assert.equal(matanzasRotationalPartial.json().circuits[0].electricityAvailable, false);

  const matanzasRotationalGenerationRestored = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-unit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      name: "Unidad generadora de prueba",
      generationType: "diesel",
      capacityKw: 1200,
      availablePercent: 100,
      fuelPercent: 100,
      conditionPercent: 100,
      status: "online"
    }
  });
  assert.equal(matanzasRotationalGenerationRestored.statusCode, 200, matanzasRotationalGenerationRestored.body);
  const matanzasRotationalRestoredState = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(matanzasRotationalRestoredState.statusCode, 200, matanzasRotationalRestoredState.body);
  assert.equal(matanzasRotationalRestoredState.json().circuits[0].supplyPercent, 100);
  assert.equal(matanzasRotationalRestoredState.json().circuits[0].electricityAvailable, true);
  const matanzasGridEvents = db.prepare("SELECT COUNT(*) AS count FROM power_grid_events WHERE province_id = 'matanzas' AND locality_id = 'matanzas-ciudad'")
    .get() as { count: number };
  assert.ok(matanzasGridEvents.count >= 3);

  // Fuel for a generator is transferred from the state electric company's
  // warehouse into an individual tank, then consumed by the background model.
  const configureGeneratorFuel = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-fuel-profile",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      localityId: "matanzas-ciudad",
      tankCapacityLiters: 200,
      fuelLiters: 100,
      consumptionLitersPerHour: 10,
      idempotencyKey: "matanzas-fuel-transfer-0001"
    }
  });
  assert.equal(configureGeneratorFuel.statusCode, 200, configureGeneratorFuel.body);
  assert.ok(Math.abs(configureGeneratorFuel.json().fuelTank.fuelLiters - 100) < 0.001);

  const duplicateGeneratorRefuel = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-fuel-profile",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      localityId: "matanzas-ciudad",
      tankCapacityLiters: 200,
      fuelLiters: 100,
      consumptionLitersPerHour: 10,
      idempotencyKey: "matanzas-fuel-transfer-0001"
    }
  });
  assert.equal(duplicateGeneratorRefuel.statusCode, 200, duplicateGeneratorRefuel.body);
  assert.equal(duplicateGeneratorRefuel.json().replayed, true);
  const electricWarehouse = db.prepare(`SELECT quantity_units FROM public_enterprise_stock
    WHERE company_id = 'empresa-electrica' AND province_id = 'matanzas'
      AND locality_id = 'matanzas-ciudad' AND resource_type = 'fuel'`)
    .get() as { quantity_units: number };
  assert.equal(electricWarehouse.quantity_units, 1700, "Repetir el repostaje no puede volver a descontar ni crear combustible.");

  db.prepare("UPDATE power_generation_fuel_profiles SET last_settled_at = ? WHERE unit_id = (SELECT id FROM power_generation_units WHERE province_id = 'matanzas' AND unit_code = 'MTZ-G1')")
    .run(new Date(Date.now() - 2 * 60 * 60_000).toISOString());
  const powerStateAfterFuelUse = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(powerStateAfterFuelUse.statusCode, 200, powerStateAfterFuelUse.body);
  const savedGeneratorFuel = powerStateAfterFuelUse.json().generationUnits.find(
    (unit: { code: string }) => unit.code === "MTZ-G1"
  ).fuelTank;
  assert.ok(Math.abs(savedGeneratorFuel.fuelLiters - 80) < 0.01);
  assert.equal(savedGeneratorFuel.fuelPercent, 40);
  const generatorFuelConsumption = db.prepare(`SELECT COALESCE(SUM(quantity_liters), 0) AS total
    FROM power_generation_fuel_events
    WHERE unit_id = (SELECT id FROM power_generation_units WHERE province_id = 'matanzas' AND unit_code = 'MTZ-G1')
      AND event_type = 'consumption'`)
    .get() as { total: number };
  assert.ok(Math.abs(generatorFuelConsumption.total - 20) < 0.01);

  // A state-owned truck becomes a tanker, transports fuel from a provincial
  // electric-company warehouse and unloads it into the destination generator.
  const fuelTruck = await app.inject({
    method: "POST",
    url: "/api/admin/fleet/vehicles",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      code: "CISTERNA-01",
      name: "Camión cisterna eléctrico",
      companyId: "empresa-electrica",
      type: "truck",
      capacity: 1
    }
  });
  assert.equal(fuelTruck.statusCode, 201, fuelTruck.body);

  const registerTanker = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/fuel-tankers",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      vehicleId: fuelTruck.json().vehicleId,
      capacityLiters: 500,
      provinceId: "la-habana",
      localityId: "centro-habana"
    }
  });
  assert.equal(registerTanker.statusCode, 201, registerTanker.body);

  const fuelDeliveryOrder = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/fuel-deliveries",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      originProvinceId: "la-habana",
      originLocalityId: "centro-habana",
      quantityLiters: 100,
      idempotencyKey: "matanzas-tanker-order-0001"
    }
  });
  assert.equal(fuelDeliveryOrder.statusCode, 201, fuelDeliveryOrder.body);
  const deliveryId = fuelDeliveryOrder.json().orderId;
  const repeatedFuelDeliveryOrder = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/fuel-deliveries",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      originProvinceId: "la-habana",
      originLocalityId: "centro-habana",
      quantityLiters: 100,
      idempotencyKey: "matanzas-tanker-order-0001"
    }
  });
  assert.equal(repeatedFuelDeliveryOrder.statusCode, 200, repeatedFuelDeliveryOrder.body);
  assert.equal(repeatedFuelDeliveryOrder.json().replayed, true);
  assert.equal(repeatedFuelDeliveryOrder.json().orderId, deliveryId);

  const sourceWarehouseBeforeDispatch = db.prepare(`SELECT quantity_units FROM public_enterprise_stock
    WHERE company_id = 'empresa-electrica' AND province_id = 'la-habana'
      AND locality_id = 'centro-habana' AND resource_type = 'fuel'`)
    .get() as { quantity_units: number };
  const dispatchFuelTanker = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/fuel-deliveries/" + deliveryId + "/dispatch",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: { tankerId: registerTanker.json().tankerId }
  });
  assert.equal(dispatchFuelTanker.statusCode, 202, dispatchFuelTanker.body);
  assert.equal(dispatchFuelTanker.json().status, "in_transit");
  const sourceWarehouseAfterDispatch = db.prepare(`SELECT quantity_units FROM public_enterprise_stock
    WHERE company_id = 'empresa-electrica' AND province_id = 'la-habana'
      AND locality_id = 'centro-habana' AND resource_type = 'fuel'`)
    .get() as { quantity_units: number };
  assert.equal(sourceWarehouseAfterDispatch.quantity_units, sourceWarehouseBeforeDispatch.quantity_units - 100);

  db.prepare("UPDATE power_fuel_delivery_orders SET arrival_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 1_000).toISOString(), deliveryId);
  const logisticsState = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/fuel-logistics?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(logisticsState.statusCode, 200, logisticsState.body);
  assert.equal(logisticsState.json().orders.find((order: { id: string }) => order.id === deliveryId).status, "arrived");
  assert.equal(logisticsState.json().tankers[0].status, "arrived");

  const unloadFuelTanker = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/fuel-deliveries/" + deliveryId + "/unload",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(unloadFuelTanker.statusCode, 200, unloadFuelTanker.body);
  assert.equal(unloadFuelTanker.json().status, "delivered");
  assert.ok(unloadFuelTanker.json().fuelTank.fuelLiters <= 180);
  assert.ok(unloadFuelTanker.json().fuelTank.fuelLiters > 179.5);
  const repeatedUnload = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/fuel-deliveries/" + deliveryId + "/unload",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(repeatedUnload.statusCode, 409);
  const tankerAtDestination = db.prepare("SELECT status, current_province_id, current_locality_id FROM power_fuel_tankers WHERE id = ?")
    .get(registerTanker.json().tankerId) as {
      status: string; current_province_id: string; current_locality_id: string;
    };
  assert.equal(tankerAtDestination.status, "available");
  assert.equal(tankerAtDestination.current_province_id, "matanzas");
  assert.equal(tankerAtDestination.current_locality_id, "matanzas-ciudad");

  // A plant fault reduces output, opens an electrician work order and can only
  // be repaired through a qualified employee's active shift and real stock.
  const generatorTechnician = await register("generator-technician@example.test");
  const generatorTechnicianId = generatorTechnician.session.character.id;
  db.prepare("UPDATE characters SET province_id = 'matanzas', locality_id = 'matanzas-ciudad' WHERE id = ?")
    .run(generatorTechnicianId);
  db.prepare("UPDATE housing_residences SET province_id = 'matanzas', locality_id = 'matanzas-ciudad', neighborhood = 'Cayo Hueso' WHERE character_id = ?")
    .run(generatorTechnicianId);
  db.prepare(`INSERT INTO player_employments (character_id, company_id, job_id, status, hired_at)
    VALUES (?, 'empresa-electrica', 'operario-electrico', 'active', ?)`)
    .run(generatorTechnicianId, new Date().toISOString());
  const generatorRepairShiftId = "generator-repair-shift-0001";
  db.prepare(`INSERT INTO player_work_shifts
    (id, character_id, company_id, job_id, started_at, status)
    VALUES (?, ?, 'empresa-electrica', 'operario-electrico', ?, 'active')`)
    .run(generatorRepairShiftId, generatorTechnicianId, new Date(Date.now() - 120_000).toISOString());

  const managedMatanzasGrid = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/province",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      defaultMode: "managed",
      availableGenerationKw: 1200,
      totalDemandKw: 1000,
      rotationCycleMinutes: 60,
      rotationOutageMinutes: 0,
      notes: "Despacho gestionado para prueba de agua y bombeo."
    }
  });
  assert.equal(managedMatanzasGrid.statusCode, 200, managedMatanzasGrid.body);

  const configureMatanzasWater = await app.inject({
    method: "POST",
    url: "/api/admin/water/locality",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      sourceName: "Acueducto de prueba",
      sourceCapacityM3PerDay: 200,
      dailyDemandM3: 100,
      storageCapacityM3: 50,
      initialStoredVolumeM3: 20,
      pumpPowerKw: 20,
      backupPowerKw: 0,
      energyKwhPerM3: 2,
      networkConditionPercent: 100,
      notes: "Valores de simulación para prueba de integración."
    }
  });
  assert.equal(configureMatanzasWater.statusCode, 200, configureMatanzasWater.body);
  const waterBeforeFailure = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterBeforeFailure.statusCode, 200, waterBeforeFailure.body);
  assert.equal(waterBeforeFailure.json().network.electricityAvailable, true);
  assert.equal(waterBeforeFailure.json().waterAvailable, true);
  assert.equal(waterBeforeFailure.json().network.status, "stable");

  const configureWaterSector = await app.inject({
    method: "POST",
    url: "/api/admin/water/sector",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      neighborhood: "Cayo Hueso",
      pipeConditionPercent: 100,
      valveOpen: true,
      notes: "Sector de prueba con presión normal."
    }
  });
  assert.equal(configureWaterSector.statusCode, 200, configureWaterSector.body);
  const waterSectorNormal = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterSectorNormal.json().network.sectorConfigured, true);
  assert.equal(waterSectorNormal.json().network.sectorNeighborhood, "Cayo Hueso");
  assert.equal(waterSectorNormal.json().network.waterAvailable, true);
  assert.equal(waterSectorNormal.json().network.status, "stable");

  const damageWaterSector = await app.inject({
    method: "POST",
    url: "/api/admin/water/sector",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      neighborhood: "Cayo Hueso",
      pipeConditionPercent: 30,
      valveOpen: true,
      notes: "Tubería deteriorada para prueba."
    }
  });
  assert.equal(damageWaterSector.statusCode, 200, damageWaterSector.body);
  const waterSectorDamaged = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterSectorDamaged.json().network.waterAvailable, true);
  assert.ok(waterSectorDamaged.json().network.waterPressurePercent < waterSectorNormal.json().network.waterPressurePercent);
  assert.equal(waterSectorDamaged.json().network.status, "low_pressure");

  const closeWaterSectorValve = await app.inject({
    method: "POST",
    url: "/api/admin/water/sector",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      neighborhood: "Cayo Hueso",
      pipeConditionPercent: 30,
      valveOpen: false,
      notes: "Válvula cerrada por reparación."
    }
  });
  assert.equal(closeWaterSectorValve.statusCode, 200, closeWaterSectorValve.body);
  const waterSectorIsolated = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterSectorIsolated.json().network.waterAvailable, false);
  assert.equal(waterSectorIsolated.json().network.status, "outage");
  assert.equal(waterSectorIsolated.json().network.localityWaterAvailable, true);

  const configureOtherWaterSector = await app.inject({
    method: "POST",
    url: "/api/admin/water/sector",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      neighborhood: "Versalles",
      pipeConditionPercent: 100,
      valveOpen: true,
      notes: "Sector vecino que conserva el suministro."
    }
  });
  assert.equal(configureOtherWaterSector.statusCode, 200, configureOtherWaterSector.body);
  const otherSectorWater = await app.inject({
    method: "GET",
    url: "/api/admin/water/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  const otherSector = otherSectorWater.json().localities
    .find((locality: { localityId: string }) => locality.localityId === "matanzas-ciudad")
    .sectors.find((sector: { sectorNeighborhood: string }) => sector.sectorNeighborhood === "Versalles");
  assert.equal(otherSector.waterAvailable, true);
  assert.equal(otherSector.status, "stable");

  const restoreWaterSectorValve = await app.inject({
    method: "POST",
    url: "/api/admin/water/sector",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      neighborhood: "Cayo Hueso",
      pipeConditionPercent: 100,
      valveOpen: true,
      notes: "Válvula abierta y tubería reparada."
    }
  });
  assert.equal(restoreWaterSectorValve.statusCode, 200, restoreWaterSectorValve.body);
  const waterSectorRestored = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterSectorRestored.json().network.waterAvailable, true);
  assert.equal(waterSectorRestored.json().network.status, "stable");
  assert.ok(waterSectorRestored.json().network.sectorEvents.length >= 2);
  const sectorEventCount = db.prepare(`SELECT COUNT(*) AS count
    FROM locality_water_sector_events
    WHERE province_id = 'matanzas' AND locality_id = 'matanzas-ciudad'
      AND neighborhood = 'Cayo Hueso' COLLATE NOCASE`)
    .get() as { count: number };
  assert.ok(sectorEventCount.count >= 3);
  const adminWaterStateWithSectors = await app.inject({
    method: "GET",
    url: "/api/admin/water/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(adminWaterStateWithSectors.statusCode, 200, adminWaterStateWithSectors.body);
  const adminMatanzasWater = adminWaterStateWithSectors.json().localities.find(
    (locality: { localityId: string }) => locality.localityId === "matanzas-ciudad"
  );
  assert.ok(adminMatanzasWater.sectors.some(
    (sector: { sectorNeighborhood: string; valveOpen: boolean }) =>
      sector.sectorNeighborhood === "Cayo Hueso" && sector.valveOpen
  ));

  // A localized pipe break creates a public aqueduct maintenance order. A
  // worker from that utility repairs it using the same employment/shift system.
  const waterRepairer = await register("aqueduct-repairer@example.test");
  const waterRepairerId = waterRepairer.session.character.id;
  db.prepare("UPDATE characters SET province_id = 'matanzas', locality_id = 'matanzas-ciudad' WHERE id = ?")
    .run(waterRepairerId);
  db.prepare(`INSERT INTO player_employments (character_id, company_id, job_id, status, hired_at)
    VALUES (?, 'empresa-acueducto', 'operario-acueducto', 'active', ?)`)
    .run(waterRepairerId, new Date().toISOString());
  const waterRepairShiftId = "water-repair-shift-0001";
  db.prepare(`INSERT INTO player_work_shifts
    (id, character_id, company_id, job_id, started_at, status)
    VALUES (?, ?, 'empresa-acueducto', 'operario-acueducto', ?, 'active')`)
    .run(waterRepairShiftId, waterRepairerId, new Date(Date.now() - 120_000).toISOString());

  const waterPipeFailure = await app.inject({
    method: "POST",
    url: "/api/admin/water/failure",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      neighborhood: "Cayo Hueso",
      failureType: "pipe_break",
      severity: "major",
      reason: "Rotura de tubería principal del reparto.",
      requiredWork: 1,
      fuelUnitsPerWork: 0,
      sparePartsUnitsPerWork: 1
    }
  });
  assert.equal(waterPipeFailure.statusCode, 201, waterPipeFailure.body);
  assert.equal(waterPipeFailure.json().water.waterAvailable, false);
  const adminWaterIncidentState = await app.inject({
    method: "GET",
    url: "/api/admin/water/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  const matanzasWaterIncident = adminWaterIncidentState.json().localities
    .find((locality: { localityId: string }) => locality.localityId === "matanzas-ciudad")
    .incidents.find((incident: { id: string }) => incident.id === waterPipeFailure.json().incidentId);
  assert.equal(matanzasWaterIncident.status, "open");
  assert.equal(matanzasWaterIncident.maintenance_order_id, waterPipeFailure.json().orderId);
  const secondOpenPipeFailure = await app.inject({
    method: "POST",
    url: "/api/admin/water/failure",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      neighborhood: "Cayo Hueso",
      failureType: "pipe_break",
      severity: "major",
      reason: "Segundo reporte de la misma rotura.",
      requiredWork: 1,
      fuelUnitsPerWork: 0,
      sparePartsUnitsPerWork: 1
    }
  });
  assert.equal(secondOpenPipeFailure.statusCode, 409);

  const waterRepairTasks = await request("GET", "/api/jobs/tasks", waterRepairer.cookie);
  assert.equal(waterRepairTasks.statusCode, 200, waterRepairTasks.body);
  const waterRepairOrder = waterRepairTasks.json().maintenanceOrders.find(
    (order: { id: string }) => order.id === waterPipeFailure.json().orderId
  );
  assert.ok(waterRepairOrder);
  assert.equal(waterRepairOrder.companyId, "empresa-acueducto");
  assert.equal(waterRepairOrder.jobId, "operario-acueducto");
  assert.equal(waterRepairOrder.waterIncidentId, waterPipeFailure.json().incidentId);
  assert.equal(waterRepairOrder.canContribute, true);

  const repairWaterPipe = await request(
    "POST",
    "/api/jobs/maintenance-orders/" + waterPipeFailure.json().orderId + "/work",
    waterRepairer.cookie
  );
  assert.equal(repairWaterPipe.statusCode, 200, repairWaterPipe.body);
  assert.equal(repairWaterPipe.json().completed, true);
  assert.equal(repairWaterPipe.json().waterRestored, true);
  assert.equal(repairWaterPipe.json().waterNeighborhood, "Cayo Hueso");
  const waterAfterPipeRepair = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterAfterPipeRepair.json().network.waterAvailable, true);
  assert.equal(waterAfterPipeRepair.json().network.status, "stable");
  assert.equal(waterAfterPipeRepair.json().network.pipeConditionPercent, 100);
  assert.equal(waterAfterPipeRepair.json().network.valveOpen, true);
  const resolvedWaterIncident = db.prepare("SELECT status FROM locality_water_incidents WHERE id = ?")
    .get(waterPipeFailure.json().incidentId) as { status: string };
  assert.equal(resolvedWaterIncident.status, "resolved");
  const adminWaterStateAfterRepair = await app.inject({
    method: "GET",
    url: "/api/admin/water/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  const resolvedIncidentInAdminState = adminWaterStateAfterRepair.json().localities
    .find((locality: { localityId: string }) => locality.localityId === "matanzas-ciudad")
    .incidents.find((incident: { id: string }) => incident.id === waterPipeFailure.json().incidentId);
  assert.equal(resolvedIncidentInAdminState.status, "resolved");

  const housingWaterBeforeFailure = await request("GET", "/api/housing", generatorTechnician.cookie);
  assert.equal(housingWaterBeforeFailure.statusCode, 200, housingWaterBeforeFailure.body);
  assert.equal(housingWaterBeforeFailure.json().services.water.connected, true);
  assert.equal(housingWaterBeforeFailure.json().services.water.available, true);
  assert.equal(housingWaterBeforeFailure.json().services.water.status, "stable");
  assert.equal(housingWaterBeforeFailure.json().services.water.sectorConfigured, true);
  assert.equal(housingWaterBeforeFailure.json().services.water.sectorNeighborhood, "Cayo Hueso");
  assert.equal(housingWaterBeforeFailure.json().services.water.valveOpen, true);

  const configureHouseholdMeter = await app.inject({
    method: "POST",
    url: "/api/admin/water/household-meter",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      characterId: generatorTechnicianId,
      dailyAllocationM3: 0.5
    }
  });
  assert.equal(configureHouseholdMeter.statusCode, 200, configureHouseholdMeter.body);
  db.prepare("UPDATE housing_water_meters SET last_reading_at = ? WHERE character_id = ?")
    .run(new Date(Date.now() - 24 * 60 * 60_000).toISOString(), generatorTechnicianId);
  const householdWaterReading = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(householdWaterReading.statusCode, 200, householdWaterReading.body);
  const expectedHouseholdConsumption = 0.5
    * householdWaterReading.json().network.waterPressurePercent / 100;
  assert.ok(Math.abs(
    householdWaterReading.json().householdMeter.periodConsumptionM3 - expectedHouseholdConsumption
  ) < 0.01);
  assert.ok(Math.abs(
    householdWaterReading.json().householdMeter.cumulativeConsumptionM3 - expectedHouseholdConsumption
  ) < 0.01);
  const savedHouseholdReading = db.prepare("SELECT COUNT(*) AS count FROM housing_water_meter_readings WHERE character_id = ?")
    .get(generatorTechnicianId) as { count: number };
  assert.equal(savedHouseholdReading.count, 1);

  const disconnectHouseholdWater = await app.inject({
    method: "POST",
    url: "/api/admin/water/residence-connection",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: { characterId: generatorTechnicianId, connected: false }
  });
  assert.equal(disconnectHouseholdWater.statusCode, 200, disconnectHouseholdWater.body);
  const disconnectedHouseholdWater = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(disconnectedHouseholdWater.json().residenceConnected, false);
  assert.equal(disconnectedHouseholdWater.json().waterAvailable, false);
  assert.equal(disconnectedHouseholdWater.json().network.waterAvailable, true);

  const reconnectHouseholdWater = await app.inject({
    method: "POST",
    url: "/api/admin/water/residence-connection",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: { characterId: generatorTechnicianId, connected: true }
  });
  assert.equal(reconnectHouseholdWater.statusCode, 200, reconnectHouseholdWater.body);
  const reconnectedHouseholdWater = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(reconnectedHouseholdWater.json().residenceConnected, true);
  assert.equal(reconnectedHouseholdWater.json().waterAvailable, true);

  const publicOperationsWithWater = await request(
    "GET", "/api/world/public-enterprises", generatorTechnician.cookie
  );
  const commerceWithWater = publicOperationsWithWater.json().companies.find(
    (company: { id: string }) => company.id === "comercio-abastecimiento"
  );
  const waterOutageConfiguration = await app.inject({
    method: "POST",
    url: "/api/admin/water/locality",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      sourceName: "Acueducto sin bombeo",
      sourceCapacityM3PerDay: 0,
      dailyDemandM3: 100,
      storageCapacityM3: 50,
      initialStoredVolumeM3: 0,
      pumpPowerKw: 0,
      backupPowerKw: 0,
      energyKwhPerM3: 2,
      networkConditionPercent: 100
    }
  });
  assert.equal(waterOutageConfiguration.statusCode, 200, waterOutageConfiguration.body);
  const waterOutageState = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterOutageState.json().waterAvailable, false);
  const publicOperationsWithoutWater = await request(
    "GET", "/api/world/public-enterprises", generatorTechnician.cookie
  );
  const commerceWithoutWater = publicOperationsWithoutWater.json().companies.find(
    (company: { id: string }) => company.id === "comercio-abastecimiento"
  );
  assert.ok(commerceWithoutWater.operation.operatingPercent < commerceWithWater.operation.operatingPercent);
  assert.ok(commerceWithoutWater.operation.activeRestrictions.some(
    (restriction: string) => /Sin suministro de agua/.test(restriction)
  ));

  const restoreMatanzasWater = await app.inject({
    method: "POST",
    url: "/api/admin/water/locality",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      sourceName: "Acueducto de prueba",
      sourceCapacityM3PerDay: 200,
      dailyDemandM3: 100,
      storageCapacityM3: 50,
      initialStoredVolumeM3: 20,
      pumpPowerKw: 20,
      backupPowerKw: 0,
      energyKwhPerM3: 2,
      networkConditionPercent: 100
    }
  });
  assert.equal(restoreMatanzasWater.statusCode, 200, restoreMatanzasWater.body);
  const waterRestoredBeforeFailure = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterRestoredBeforeFailure.json().waterAvailable, true);

  const generatorFailure = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-unit/failure",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      unitCode: "MTZ-G1",
      failureType: "mechanical",
      severity: "major",
      reason: "Fallo mecánico en el conjunto de generación.",
      conditionLossPercent: 35,
      requiredWork: 1,
      fuelUnitsPerWork: 0,
      sparePartsUnitsPerWork: 1
    }
  });
  assert.equal(generatorFailure.statusCode, 201, generatorFailure.body);
  const duplicateGeneratorFailure = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-unit/failure",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      unitCode: "MTZ-G1",
      failureType: "mechanical",
      severity: "major",
      reason: "Segundo reporte de la misma avería.",
      conditionLossPercent: 20,
      requiredWork: 1,
      fuelUnitsPerWork: 0,
      sparePartsUnitsPerWork: 1
    }
  });
  assert.equal(duplicateGeneratorFailure.statusCode, 409);
  assert.equal(generatorFailure.json().status, "maintenance");
  assert.equal(generatorFailure.json().conditionAfter, 65);
  const failedGenerator = db.prepare("SELECT id, status, condition_percent FROM power_generation_units WHERE province_id = 'matanzas' AND unit_code = 'MTZ-G1'")
    .get() as { id: string; status: string; condition_percent: number };
  assert.equal(failedGenerator.status, "maintenance");
  assert.equal(failedGenerator.condition_percent, 65);
  const waterDuringGeneratorOutage = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterDuringGeneratorOutage.statusCode, 200, waterDuringGeneratorOutage.body);
  assert.equal(waterDuringGeneratorOutage.json().network.electricityAvailable, false);
  assert.equal(waterDuringGeneratorOutage.json().waterAvailable, true);
  assert.equal(waterDuringGeneratorOutage.json().network.backupActive, false);
  assert.equal(waterDuringGeneratorOutage.json().network.status, "restricted");

  const generatorRepairTasks = await request("GET", "/api/jobs/tasks", generatorTechnician.cookie);
  assert.equal(generatorRepairTasks.statusCode, 200, generatorRepairTasks.body);
  const generatorRepairOrder = generatorRepairTasks.json().maintenanceOrders.find(
    (order: { id: string }) => order.id === generatorFailure.json().orderId
  );
  assert.ok(generatorRepairOrder);
  assert.equal(generatorRepairOrder.generatorUnitId, failedGenerator.id);
  assert.equal(generatorRepairOrder.canContribute, true);

  const repairGenerator = await request(
    "POST",
    "/api/jobs/maintenance-orders/" + generatorFailure.json().orderId + "/work",
    generatorTechnician.cookie
  );
  assert.equal(repairGenerator.statusCode, 200, repairGenerator.body);
  assert.equal(repairGenerator.json().completed, true);
  assert.equal(repairGenerator.json().generatorRestored, true);
  assert.equal(repairGenerator.json().generatorConditionPercent, 100);

  const restoredGenerator = db.prepare("SELECT status, condition_percent FROM power_generation_units WHERE province_id = 'matanzas' AND unit_code = 'MTZ-G1'")
    .get() as { status: string; condition_percent: number };
  assert.equal(restoredGenerator.status, "online");
  assert.equal(restoredGenerator.condition_percent, 100);
  const waterAfterGeneratorRepair = await request("GET", "/api/world/water", generatorTechnician.cookie);
  assert.equal(waterAfterGeneratorRepair.statusCode, 200, waterAfterGeneratorRepair.body);
  assert.equal(waterAfterGeneratorRepair.json().network.electricityAvailable, true);
  assert.equal(waterAfterGeneratorRepair.json().waterAvailable, true);
  assert.equal(waterAfterGeneratorRepair.json().network.status, "stable");
  const resolvedGeneratorIncident = db.prepare("SELECT status FROM power_generation_incidents WHERE id = ?")
    .get(generatorFailure.json().incidentId) as { status: string };
  assert.equal(resolvedGeneratorIncident.status, "resolved");

  const configureGeneratorWear = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-fuel-profile",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G1",
      localityId: "matanzas-ciudad",
      tankCapacityLiters: 200,
      fuelLiters: 0,
      consumptionLitersPerHour: 0,
      conditionWearPercentPerHour: 10
    }
  });
  assert.equal(configureGeneratorWear.statusCode, 200, configureGeneratorWear.body);
  db.prepare("UPDATE power_generation_fuel_profiles SET last_settled_at = ? WHERE unit_id = ?")
    .run(new Date(Date.now() - 6 * 60 * 60_000).toISOString(), failedGenerator.id);
  const powerStateAfterWear = await app.inject({
    method: "GET",
    url: "/api/admin/power-grid/state?provinceId=matanzas",
    headers: { "x-world-admin-token": "test-world-admin-secret" }
  });
  assert.equal(powerStateAfterWear.statusCode, 200, powerStateAfterWear.body);
  const wornGenerator = powerStateAfterWear.json().generationUnits.find(
    (unit: { code: string }) => unit.code === "MTZ-G1"
  );
  assert.ok(Math.abs(wornGenerator.conditionPercent - 40) < 0.1);
  assert.equal(wornGenerator.status, "maintenance");
  assert.ok(powerStateAfterWear.json().generatorIncidents.some(
    (incident: { failure_type: string; status: string }) =>
      incident.failure_type === "wear" && incident.status === "open"
  ));

  // A shared provincial battery supplies a limited amount of power when the
  // generator fleet is unavailable, then recharges only from real surplus.
  const sharedBattery = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/storage-unit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      localityId: "matanzas-ciudad",
      unitCode: "MTZ-BAT-01",
      name: "Batería de respaldo provincial",
      energyCapacityKwh: 20,
      energyStoredKwh: 10,
      maxOutputKw: 100,
      maxChargeKw: 50,
      efficiencyPercent: 90,
      status: "online"
    }
  });
  assert.equal(sharedBattery.statusCode, 200, sharedBattery.body);
  assert.equal(sharedBattery.json().storageUnit.currentFlowKw, 100);

  db.prepare("UPDATE power_storage_units SET last_settled_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 30_000).toISOString(), sharedBattery.json().storageUnit.id);
  const storageAfterDischarge = await request("GET", "/api/world/power", generatorTechnician.cookie);
  assert.equal(storageAfterDischarge.statusCode, 200, storageAfterDischarge.body);
  assert.equal(storageAfterDischarge.json().power.storageGenerationKw, 100);
  assert.ok(storageAfterDischarge.json().power.storageUnits[0].storedKwh < 10);
  const batteryAfterDischarge = db.prepare("SELECT energy_stored_kwh, last_flow_kw FROM power_storage_units WHERE id = ?")
    .get(sharedBattery.json().storageUnit.id) as { energy_stored_kwh: number; last_flow_kw: number };
  assert.ok(batteryAfterDischarge.energy_stored_kwh > 9);
  assert.ok(batteryAfterDischarge.last_flow_kw > 0);
  const batteryDischargeEvents = db.prepare(`SELECT COUNT(*) AS count FROM power_storage_events
    WHERE storage_unit_id = ? AND event_type = 'grid_discharge'`)
    .get(sharedBattery.json().storageUnit.id) as { count: number };
  assert.ok(batteryDischargeEvents.count >= 1);

  const addGenerationForBatteryCharging = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/generation-unit",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      unitCode: "MTZ-G2",
      name: "Generador solar auxiliar de prueba",
      generationType: "solar",
      capacityKw: 1200,
      availablePercent: 100,
      fuelPercent: 100,
      conditionPercent: 100,
      status: "online"
    }
  });
  assert.equal(addGenerationForBatteryCharging.statusCode, 200, addGenerationForBatteryCharging.body);
  const batteryChargingState = await request("GET", "/api/world/power", generatorTechnician.cookie);
  assert.equal(batteryChargingState.statusCode, 200, batteryChargingState.body);
  assert.equal(batteryChargingState.json().power.storageGenerationKw, 0);
  assert.equal(batteryChargingState.json().power.storageChargingKw, 50);
  const batteryBeforeRecharge = db.prepare("SELECT energy_stored_kwh, last_flow_kw FROM power_storage_units WHERE id = ?")
    .get(sharedBattery.json().storageUnit.id) as { energy_stored_kwh: number; last_flow_kw: number };
  assert.ok(batteryBeforeRecharge.last_flow_kw < 0);

  db.prepare("UPDATE power_storage_units SET last_settled_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 30_000).toISOString(), sharedBattery.json().storageUnit.id);
  const storageAfterRecharge = await request("GET", "/api/world/power", generatorTechnician.cookie);
  assert.equal(storageAfterRecharge.statusCode, 200, storageAfterRecharge.body);
  const batteryAfterRecharge = db.prepare("SELECT energy_stored_kwh, last_flow_kw FROM power_storage_units WHERE id = ?")
    .get(sharedBattery.json().storageUnit.id) as { energy_stored_kwh: number; last_flow_kw: number };
  assert.ok(batteryAfterRecharge.energy_stored_kwh > batteryBeforeRecharge.energy_stored_kwh + 0.3);
  assert.ok(batteryAfterRecharge.last_flow_kw < 0);
  const batteryChargeEvents = db.prepare(`SELECT COUNT(*) AS count FROM power_storage_events
    WHERE storage_unit_id = ? AND event_type = 'grid_charge'`)
    .get(sharedBattery.json().storageUnit.id) as { count: number };
  assert.ok(batteryChargeEvents.count >= 1);

  const stopManagedDispatch = await app.inject({
    method: "POST",
    url: "/api/admin/power-grid/province",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      provinceId: "matanzas",
      defaultMode: "manual",
      availableGenerationKw: 1200,
      totalDemandKw: 1000,
      rotationCycleMinutes: 60,
      rotationOutageMinutes: 0,
      notes: "La batería debe detener su flujo al salir del despacho gestionado."
    }
  });
  assert.equal(stopManagedDispatch.statusCode, 200, stopManagedDispatch.body);
  const stoppedBattery = db.prepare("SELECT last_flow_kw FROM power_storage_units WHERE id = ?")
    .get(sharedBattery.json().storageUnit.id) as { last_flow_kw: number };
  assert.equal(stoppedBattery.last_flow_kw, 0);

  const logout = await request("POST", "/api/auth/logout", alice.cookie);
  assert.equal(logout.statusCode, 200);
  const afterLogout = await request("GET", "/api/presence/locality", alice.cookie);
  assert.equal(afterLogout.statusCode, 401);
});

test("public transport consumes the state company's fuel reserve on every departure", async () => {
  const operator = await register("fuel-operator@example.test");
  const heartbeat = await request("POST", "/api/presence/heartbeat", operator.cookie);
  assert.equal(heartbeat.statusCode, 200, heartbeat.body);

  const configureFuelReserve = await app.inject({
    method: "POST",
    url: "/api/admin/public-enterprises/resources",
    headers: { "x-world-admin-token": "test-world-admin-secret" },
    payload: {
      companyId: "transporte-provincial",
      provinceId: "la-habana",
      localityId: "centro-habana",
      staffingCoveragePercent: 100,
      fuelReservePercent: 1,
      sparePartsPercent: 100,
      equipmentConditionPercent: 100,
      notes: "Prueba de consumo automático de combustible."
    }
  });
  assert.equal(configureFuelReserve.statusCode, 200, configureFuelReserve.body);

  const transportBefore = await request("GET", "/api/transport", operator.cookie);
  assert.equal(transportBefore.statusCode, 200, transportBefore.body);
  assert.equal(transportBefore.json().publicService.fuelReservePercent, 1);
  const demoRoute = transportBefore.json().routes.find(
    (route: { id: string }) => route.id === "demo-route-centro-vedado"
  );
  assert.ok(demoRoute, "La ruta urbana de demostración debe estar disponible.");

  const board = await request(
    "POST",
    "/api/transport/routes/" + demoRoute.id + "/board",
    operator.cookie,
    {}
  );
  assert.equal(board.statusCode, 202, board.body);
  assert.equal(board.json().enterpriseFuelConsumedPercent, 1);
  assert.equal(board.json().enterpriseFuelReserveRemainingPercent, 0);

  const savedFuelReserve = db.prepare(`SELECT fuel_reserve_percent
    FROM public_enterprise_resource_controls
    WHERE company_id = 'transporte-provincial'
      AND province_id = 'la-habana' AND locality_id = 'centro-habana'`)
    .get() as { fuel_reserve_percent: number };
  assert.equal(savedFuelReserve.fuel_reserve_percent, 0);

  const publicStatusAfterDeparture = await request("GET", "/api/world/public-enterprises", operator.cookie);
  const transportCompany = publicStatusAfterDeparture.json().companies.find(
    (company: { id: string }) => company.id === "transporte-provincial"
  );
  assert.equal(transportCompany.resources.fuelReservePercent, 0);
  assert.equal(transportCompany.operation.operatingPercent, 5);
  assert.equal(transportCompany.operation.status, "stopped");

  const transportAfter = await request("GET", "/api/transport", operator.cookie);
  assert.equal(transportAfter.json().publicService.fuelReservePercent, 0);
  assert.equal(transportAfter.json().publicService.operatingPercent, 5);
});

after(async () => {
  await app.close();
  db.close();
  rmSync(temporaryDirectory, { recursive: true, force: true });
});
