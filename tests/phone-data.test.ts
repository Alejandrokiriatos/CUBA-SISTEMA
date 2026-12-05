import assert from "node:assert/strict";
import test from "node:test";
import { PHONE_MODELS, findPhoneModel } from "../src/phone-data.js";

test("phone catalogue has unique identifiers and one included starter model", () => {
  const ids = PHONE_MODELS.map((model) => model.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(PHONE_MODELS.filter((model) => model.priceCents === 0).length, 1);
  assert.equal(findPhoneModel("basico-01")?.tier, "Básico");
  assert.equal(findPhoneModel("missing-model"), null);
});

test("every phone model has valid screen and hardware specifications", () => {
  for (const model of PHONE_MODELS) {
    assert.ok(model.brand.length > 0);
    assert.ok(model.name.length > 0);
    assert.ok(model.screenWidth >= 320);
    assert.ok(model.screenHeight >= 560);
    assert.ok(model.batteryMah > 0);
    assert.ok(model.ramGb > 0);
    assert.ok(model.storageGb > 0);
    assert.ok(model.batteryDrainFactor >= 0.25 && model.batteryDrainFactor <= 2);
    assert.ok(model.apps.includes("Ajustes"));
  }
});

test("all phone models include the complete playable app suite while hardware tiers remain distinct", () => {
  const basic = findPhoneModel("basico-01")!;
  const intermediate = findPhoneModel("orbe-neo")!;
  const premium = findPhoneModel("nebula-nova")!;
  assert.deepEqual(basic.apps, intermediate.apps);
  assert.deepEqual(intermediate.apps, premium.apps);
  for (const required of ["TropiChat", "Banco", "Mercado", "MiBarrio", "Transporte", "Empleo", "Servicios", "Vivienda", "Mapas", "Mi perfil", "Avisos"]) {
    assert.ok(basic.apps.includes(required), "The starter phone must include " + required);
  }
  assert.ok(basic.batteryDrainFactor > intermediate.batteryDrainFactor);
  assert.ok(intermediate.batteryDrainFactor > premium.batteryDrainFactor);
  assert.ok(basic.priceCents < intermediate.priceCents);
  assert.ok(intermediate.priceCents < premium.priceCents);
});


import {
  PHONE_APPLICATIONS,
  calculatePhoneAppDownloadMs,
  calculatePhoneSmsDelayMs,
  canPhoneExchangeSms,
  getPhoneCallQualityLabel,
  MAX_PHONE_USED_PRICE_CENTS,
  findPhoneApplication
} from "../src/phone-data.js";

test("phone application catalogue uses unique IDs and marks core applications as protected", () => {
  const ids = PHONE_APPLICATIONS.map((app) => app.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(PHONE_APPLICATIONS.filter((app) => app.system).length >= 5);
  assert.equal(PHONE_APPLICATIONS.find((app) => app.id === "sms")?.system, true);
  assert.equal(PHONE_APPLICATIONS.find((app) => app.id === "messages")?.system, true);
  assert.equal(PHONE_APPLICATIONS.find((app) => app.id === "transport")?.system, true);
  assert.equal(PHONE_APPLICATIONS.find((app) => app.id === "housing")?.system, true);
  assert.equal(PHONE_APPLICATIONS.find((app) => app.id === "services")?.system, true);
  assert.equal(PHONE_APPLICATIONS.find((app) => app.id === "profile")?.system, true);
  assert.equal(PHONE_APPLICATIONS.find((app) => app.id === "notifications")?.system, true);
});

test("app downloads take longer on a slower and weaker provincial connection", () => {
  const fast = calculatePhoneAppDownloadMs(45, 40, 85);
  const slow = calculatePhoneAppDownloadMs(45, 1, 20);
  assert.ok(fast < slow);
  assert.ok(fast >= 3000);
  assert.ok(slow <= 180000);
});

test("SMS delivery delay increases as network quality falls", () => {
  const good = calculatePhoneSmsDelayMs(90, 40, 13);
  const weak = calculatePhoneSmsDelayMs(15, 650, 13);
  assert.ok(good < weak);
  assert.ok(weak <= 60000);
});

test("SMS exchange requires coverage, battery, powered phone and no active trip", () => {
  const ready = {
    inTransit: false,
    phonePoweredOn: true,
    batteryPercent: 12,
    mobileNetworkAvailable: true
  };
  assert.equal(canPhoneExchangeSms(ready), true);
  assert.equal(canPhoneExchangeSms({ ...ready, inTransit: true }), false);
  assert.equal(canPhoneExchangeSms({ ...ready, phonePoweredOn: false }), false);
  assert.equal(canPhoneExchangeSms({ ...ready, batteryPercent: 0 }), false);
  assert.equal(canPhoneExchangeSms({ ...ready, mobileNetworkAvailable: false }), false);
});

test("call quality labels describe measured provincial connectivity", () => {
  assert.equal(getPhoneCallQualityLabel(90), "Excelente");
  assert.equal(getPhoneCallQualityLabel(62), "Buena");
  assert.equal(getPhoneCallQualityLabel(42), "Entrecortada");
  assert.equal(getPhoneCallQualityLabel(12), "Muy inestable");
  assert.equal(getPhoneCallQualityLabel(null), "Sin medición");
  assert.equal(MAX_PHONE_USED_PRICE_CENTS, 5_000_000);
});

test("every advertised phone capability exists in the application catalogue", () => {
  for (const model of PHONE_MODELS) {
    for (const appName of model.apps) {
      assert.ok(findPhoneApplication(model.apps.includes(appName)
        ? PHONE_APPLICATIONS.find((app) => app.name === appName)?.id || ""
        : "")?.name === appName, model.id + " missing " + appName);
    }
  }
});
