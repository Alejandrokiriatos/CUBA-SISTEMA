import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PHONE_APPLICATIONS } from "../src/phone-data.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/game-overhaul.css", import.meta.url), "utf8");

test("every catalogue application is present as a phone icon", () => {
  const visibleIds = [...html.matchAll(/data-phone-app="([^"]+)"/g)].map((match) => match[1]);
  const uniqueVisibleIds = [...new Set(visibleIds)].sort();
  const catalogueIds = PHONE_APPLICATIONS.map((application) => application.id).sort();
  assert.deepEqual(uniqueVisibleIds, catalogueIds);
});

test("world applications open their existing game screens inside the phone", () => {
  const targets: Record<string, string> = {
    maps: "map",
    transport: "transport",
    jobs: "jobs",
    messages: "chat",
    bank: "inventory",
    market: "market",
    business: "businesses",
    profile: "profile",
    housing: "housing",
    services: "services",
    notifications: "notifications",
    browser: "more"
  };

  for (const [appId, screenId] of Object.entries(targets)) {
    assert.ok(appJs.includes(`${appId}: "${screenId}"`), `${appId} must map to ${screenId}`);
    assert.ok(html.includes(`id="screen-${screenId}"`), `screen-${screenId} must exist`);
  }
});

test("phone app navigation iterates over the full screen collection", () => {
  const start = appJs.indexOf("function openPhoneSection");
  const end = appJs.indexOf("function setScreen", start);
  assert.ok(start >= 0 && end > start, "openPhoneSection must exist");
  const navigation = appJs.slice(start, end);
  const screenLoop = navigation.split("\\n").find((line) =>
    line.includes('" .game-screen"') && line.includes(".forEach")
  );
  const dollar = String.fromCharCode(36);
  assert.ok(screenLoop, "the phone navigation must iterate over game screens");
  assert.ok(screenLoop!.trimStart().startsWith(dollar + dollar + "("),
    "the code must use querySelectorAll rather than querySelector");
});

test("native phone apps have dedicated renderers", () => {
  const start = appJs.indexOf("const phoneApps = {");
  const end = appJs.indexOf("function phoneSocialButton", start);
  assert.ok(start >= 0 && end > start, "phoneApps registry must exist");
  const registry = appJs.slice(start, end);

  for (const appId of ["calls", "sms", "store", "mibarrio", "contacts", "settings"]) {
    assert.ok(registry.includes(`${appId}:`), `${appId} must have a native phone renderer`);
  }
});

test("settings exposes the real server-backed mobile charging action", () => {
  assert.ok(appJs.includes("function renderPhoneSettings()"));
  assert.ok(appJs.includes("Cargar móvil"));
  assert.ok(appJs.includes('"/api/phone/charging"'));
  assert.ok(html.includes('data-phone-app="settings"'));
  assert.ok(css.includes(".phone-settings-charge"));
});

test("Servicios has electricity, water and internet subviews inside the phone", () => {
  assert.ok(html.includes('data-service-focus="electricity"'));
  assert.ok(html.includes('data-service-focus="water"'));
  assert.ok(html.includes('data-service-focus="internet"'));
  assert.ok(html.includes('id="phone-utility-electricity"'));
  assert.ok(html.includes('id="phone-utility-water"'));
  assert.ok(html.includes('id="phone-utility-internet"'));
  assert.ok(appJs.includes('api("/api/housing")'));
  assert.ok(appJs.includes("services-water-detail-pressure"));
});
