const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

let authMode = "login";
let worldCatalog = [];
let activeRegion = "occidente";
let nationalInfrastructureData = [];
let nationalInfrastructureRegion = "all";
let activeInfrastructureProvinceId = "";
let mobileNetworkAvailable = null;
let internetAvailable = null;
let networkQualityPercent = null;
let contacts = [];
let inventoryItems = [];
let inventoryLoaded = false;
let jobState = null;
let jobTaskState = null;
let selectedContactId = null;
let lastPresenceData = null;
let marketData = null;
let marketWallet = null;
let privateBusinessMarketData = null;
let businessState = null;
let pendingBusinessCapitalKey = null;
let pendingBusinessStockKey = null;
let pendingBusinessExpenseKey = null;
const pendingBusinessPosKeys = new Map();
const pendingMarketKeys = new Map();
let phoneState = null;
let phoneUnlocked = false;
let activePhoneApp = null;
let lastArrivalNotice = "";
let lastKnownLocation = "";
let pendingFuelDeliveryKey = null;
let presenceEventSource = null;
let presenceStreamReason = "";
let pendingFuelTerminalLoadKey = null;
let pendingFuelDepotUnloadKey = null;

const landing = $("#landing");
const gamePanel = $("#game-panel");
const authForm = $("#auth-form");
const authFeedback = $("#feedback");

async function api(url, options = {}) {
  const apiPath = String(url).split("?")[0];
  const statusRoutes = ["/api/world/services", "/api/health"];
  if (networkQualityPercent !== null && apiPath.startsWith("/api/") && !statusRoutes.includes(apiPath)) {
    const quality = Math.max(0, Math.min(100, networkQualityPercent));
    const simulatedLatency = quality >= 85 ? 0 : Math.min(1_800, Math.round((85 - quality) * 24));
    if (simulatedLatency > 0) {
      await new Promise((resolve) => setTimeout(resolve, simulatedLatency));
    }
  }
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers
  });
  const data = await response.json().catch(() => ({ error: "El servidor devolvió una respuesta inválida." }));
  if (!response.ok) throw new Error(data.error || "No se pudo completar la operación.");
  return data;
}

function updatePhoneSignal() {
  const serverOnline = $("#server-indicator").classList.contains("online");
  const signal = !serverOnline ? "OFF"
    : mobileNetworkAvailable === false ? "SIN"
      : internetAvailable === false ? "RAD"
        : networkQualityPercent === null ? "SRV"
          : networkQualityPercent >= 82 ? "5G"
            : networkQualityPercent >= 62 ? "4G"
              : networkQualityPercent >= 35 ? "3G" : "E";
  $("#device-signal").textContent = signal;
  $("#device-signal").setAttribute("aria-label",
    !serverOnline ? "Servidor sin conexión"
      : mobileNetworkAvailable === false ? "Sin señal móvil"
        : internetAvailable === false ? "Hay señal móvil, pero no hay conexión a internet"
          : networkQualityPercent === null ? "Servidor conectado; consultando la red"
            : signal + " · calidad de internet " + networkQualityPercent + " por ciento");
}

function setServerState(online) {
  const indicator = $("#server-indicator");
  indicator.classList.toggle("online", online);
  indicator.classList.toggle("offline", !online);
  $("#server-label").textContent = online ? "Servidor en línea" : "Servidor sin conexión";
  $("#home-server").textContent = online ? "En línea" : "Sin conexión";
  $("#connection-label").textContent = online ? "Conectado" : "Sin conexión";
  updatePhoneSignal();
}

async function checkServer() {
  try {
    await api("/api/health");
    setServerState(true);
  } catch {
    setServerState(false);
  }
}

function setScreen(name) {
  const available = ["home", "phone", "map", "services", "jobs", "chat", "market", "businesses", "inventory", "profile"];
  if (!available.includes(name)) return;
  $$(".game-screen").forEach((screen) => screen.classList.toggle("hidden", screen.id !== "screen-" + name));
  $$(".nav-button[data-screen]").forEach((button) => {
    const active = button.dataset.screen === name;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  if (name === "services") loadInfrastructureDetails();
  if (name === "chat") loadContacts();
  if (name === "market") loadMarket();
  if (name === "jobs") loadJobs();
  if (name === "businesses") {
    loadContacts();
    loadBusinesses();
  }
  if (name === "inventory") {
    loadContacts();
    loadEconomy();
    loadInventory();
    loadAtm();
  }
}

function updateCitizen(session) {
  if (!session?.account) return;
  const name = session.character?.display_name || "Nuevo ciudadano";
  $("#top-player-name").textContent = name;
  $("#welcome-name").textContent = name;
  $("#device-owner").textContent = name;
  $("#player-name").textContent = name;
  $("#player-email").textContent = session.account.email || "";
  $("#display-name").value = name;
  $("#top-avatar").textContent = initials(name);
}

function initials(value) {
  return String(value || "CS").trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "CS";
}

async function enterGame(session) {
  landing.classList.add("hidden");
  gamePanel.classList.remove("hidden");
  setScreen("home");
  updateCitizen(session);
  await Promise.allSettled([loadWorld(), loadPhone(), loadTravel(), checkServer(), syncPresence(), loadServices(), loadContacts(), loadEconomy(), loadInventory(), loadJobs(), loadBusinesses()]);
  startPresenceStream();
}

function setAuthMode(mode) {
  authMode = mode;
  $$(".tab").forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  const password = authForm.querySelector('[name="password"]');
  password.autocomplete = mode === "register" ? "new-password" : "current-password";
  $("#auth-title").textContent = mode === "register" ? "Crear ciudadano" : "Bienvenido";
  $("#submit").innerHTML = mode === "register" ? 'Crear mi cuenta <span aria-hidden="true">→</span>' : 'Entrar al país <span aria-hidden="true">→</span>';
  authFeedback.textContent = "";
}

$$(".tab").forEach((button) => button.addEventListener("click", () => setAuthMode(button.dataset.mode)));

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("#submit");
  submit.disabled = true;
  authFeedback.textContent = "";
  const body = Object.fromEntries(new FormData(authForm));
  try {
    const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    const session = await api(endpoint, { method: "POST", body: JSON.stringify(body) });
    await enterGame(session);
  } catch (error) {
    authFeedback.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

$$(".nav-button[data-screen]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!button.disabled) setScreen(button.dataset.screen);
  });
});

$$("[data-open-screen]").forEach((button) => {
  button.addEventListener("click", () => setScreen(button.dataset.openScreen));
});

function setInfrastructureText(id, value, fallback = "—") {
  const element = document.getElementById(id);
  if (!element) return;
  element.textContent = value === null || value === undefined || value === ""
    ? fallback
    : String(value);
}

function setInfrastructureBar(id, value) {
  const element = document.getElementById(id);
  if (!element) return;
  const percent = Math.max(0, Math.min(100, Number(value) || 0));
  element.style.width = percent + "%";
  element.setAttribute("aria-valuenow", String(Math.round(percent)));
}

async function loadInfrastructureDetails() {
  const feedback = $("#services-feedback");
  if (feedback) feedback.textContent = "Actualizando indicadores de infraestructura...";
  try {
    const services = await api("/api/world/services");
    activeInfrastructureProvinceId = services.provinceId || "";
    const locationLabel = $("#home-location").textContent || "Tu localidad";
    setInfrastructureText("services-location", locationLabel);

    const electricity = Boolean(services.electricityAvailable);
    setInfrastructureText("services-electricity-state", electricity ? "Suministro activo" : "Apagón local");
    setInfrastructureText("services-electricity-detail",
      "Estabilidad " + Math.round(services.electricityStabilityPercent ?? 0)
      + "% · demanda " + Math.round(services.electricityDemandPercent ?? 0) + "%");

    const connected = Boolean(services.internetAvailable);
    setInfrastructureText("services-internet-state",
      connected ? services.internetMode + " · " + Math.round(services.internetQualityPercent ?? 0) + "%"
        : services.mobileNetworkAvailable ? "Señal sin internet" : "Sin señal móvil");
    setInfrastructureText("services-internet-detail", connected
      ? (services.downloadMbps ?? 0) + " Mbps · " + (services.latencyMs ?? 0) + " ms de latencia"
      : services.outageReason || "El servicio de datos no está disponible.");

    const env = services.environment || {};
    setInfrastructureText("services-weather-state", env.label || "Sin datos");
    setInfrastructureText("services-weather-detail",
      (env.temperatureC ?? "—") + " °C · humedad " + (env.humidityPercent ?? "—")
      + "% · viento " + (env.windKmh ?? "—") + " km/h · lluvia "
      + (env.rainfallMmPerHour ?? "—") + " mm/h");

    const power = services.powerSystem || {};
    setInfrastructureText("services-plant-name", power.plantName);
    setInfrastructureText("services-power-output",
      (power.outputMw ?? "—") + " / " + (power.loadMw ?? "—") + " MW");
    setInfrastructureText("services-power-capacity", (power.capacityMw ?? "—") + " MW instalados");
    setInfrastructureText("services-power-fuel",
      Math.floor(power.fuelReserveHours ?? 0) + " / " + (power.fuelCapacityHours ?? "—") + " h");
    setInfrastructureText("services-power-condition",
      Math.round(power.conditionPercent ?? 0) + "% · suministro " + Math.round(power.supplyPercent ?? 0) + "%");
    setInfrastructureBar("services-power-bar", power.supplyPercent);
    const community = services.communityEnergyLoad || {};
    const activityCaption = "Carga adicional local +" + (community.additionalLoadMw ?? 0)
      + " MW · " + (community.localBusinesses ?? 0) + " negocios locales · "
      + (community.digitalBusinesses ?? 0) + " digitales · "
      + (community.activePlayers ?? 0) + " jugadores conectados · "
      + (community.publicShops ?? 0) + " tiendas públicas.";
    setInfrastructureText("services-power-caption",
      (power.fuelReserveHours <= 24
        ? "Reserva baja: la central reduce su capacidad disponible. "
        : "La central comparte su generación y combustible con las localidades provinciales. ")
      + activityCaption);

    const grid = services.localGrid || {};
    setInfrastructureText("services-grid-name", "Red de " + locationLabel);
    setInfrastructureText("services-grid-health", Math.round(grid.healthPercent ?? 0) + "%");
    setInfrastructureText("services-substation-name", grid.substationName);
    setInfrastructureText("services-substation-health", Math.round(grid.substationHealthPercent ?? 0) + "%");
    setInfrastructureText("services-feeder-name", grid.feederName);
    setInfrastructureText("services-feeder-health", Math.round(grid.feederHealthPercent ?? 0) + "%");
    setInfrastructureText("services-transformer-name", grid.transformerName);
    setInfrastructureText("services-transformer-health", Math.round(grid.transformerHealthPercent ?? 0) + "%");
    setInfrastructureBar("services-grid-bar", grid.healthPercent);

    const telecom = services.telecomProvider || {};
    setInfrastructureText("services-provider-name", telecom.name);
    setInfrastructureText("services-backbone-health",
      Math.round(telecom.backboneHealthPercent ?? 0) + "%");
    setInfrastructureText("services-provider-load",
      (telecom.estimatedLoadGbps ?? "—") + " / " + (telecom.capacityGbps ?? "—")
      + " Gbps · " + Math.round(telecom.loadPercent ?? 0) + "%");
    setInfrastructureText("services-access-node", telecom.accessNodeName);
    setInfrastructureText("services-tower-count", (telecom.towerCount ?? "—") + " estación(es)");
    setInfrastructureText("services-fiber-route", (telecom.fiberRouteKm ?? "—") + " km");
    setInfrastructureText("services-tower-backup",
      Math.round(services.towerBackupPercent ?? 0) + "% de respaldo");
    setInfrastructureBar("services-backbone-bar", telecom.backboneHealthPercent);
    setInfrastructureText("services-telecom-caption",
      "Tráfico: " + (telecom.localBusinesses ?? 0) + " negocios locales · "
      + (telecom.digitalBusinesses ?? 0) + " digitales · "
      + (telecom.activePlayers ?? 0) + " jugadores · "
      + (telecom.publicShops ?? 0) + " tiendas. Congestión "
      + Math.round((telecom.congestionFactor ?? 1) * 100) + "% · penalización "
      + (telecom.congestionLatencyPenaltyMs ?? 0) + " ms · latencia base "
      + (telecom.latencyFloorMs ?? "—") + " ms");

    setInfrastructureText("services-environment-impact",
      services.environmentalImpact || "Las condiciones del entorno afectan los servicios.");
    if (feedback) feedback.textContent = "Datos del servidor actualizados.";
    loadServiceAlerts();
    loadFuelLogistics();
    loadNationalInfrastructure();
    return services;
  } catch (error) {
    if (feedback) feedback.textContent = error.message || "No se pudo consultar la infraestructura.";
    return null;
  }
}

async function loadFuelLogistics() {
  const button = $("#fuel-delivery-submit");
  const feedback = $("#fuel-logistics-feedback");
  if (feedback) feedback.textContent = "Consultando depósito y reserva provincial...";
  try {
    const data = await api("/api/world/fuel-logistics");
    setInfrastructureText("fuel-logistics-role",
      (data.atDepot ? "En el depósito" : "Depósito provincial")
      + " · " + (data.depotLocalityName || "Capital provincial"));
    setInfrastructureText("fuel-depot-name", data.depotName || "Depósito provincial");
    setInfrastructureText("fuel-plant-name", data.plantName || "Central generadora");
    setInfrastructureText("fuel-depot-stock",
      Math.floor(data.depotStockHours ?? 0) + " / " + (data.depotCapacityHours ?? "—") + " h");
    setInfrastructureText("fuel-plant-reserve",
      Math.floor(data.plantFuelReserveHours ?? 0) + " / " + (data.plantFuelCapacityHours ?? "—") + " h");
    setInfrastructureText("fuel-delivery-capacity",
      Math.max(0, Math.floor(data.maxDeliveryHours ?? 0)) + " h por entrega");
    setInfrastructureText("fuel-terminal-name", data.terminalName || "Terminal nacional de combustible");
    const routeStage = data.cargoHours > 0 && data.atDepot && data.unloadCapacityHours > 0
      ? "PASO 3 · DESCARGAR EN DEPÓSITO"
      : data.cargoHours > 0 && !data.atDepot
        ? "PASO 2 · VIAJAR AL DESTINO"
        : data.atDepot && data.depotStockHours > 0 && data.maxDeliveryHours > 0
          ? "PASO 4 · ABASTECER CENTRAL"
          : data.atTerminal
            ? "PASO 1 · CARGAR EN MATANZAS"
            : "RUTA DE ABASTECIMIENTO";
    setInfrastructureText("fuel-route-stage", routeStage);
    setInfrastructureText("fuel-terminal-stock",
      Math.floor(data.terminalStockHours ?? 0) + " / " + (data.terminalCapacityHours ?? "—") + " h");
    setInfrastructureText("fuel-truck-cargo", Math.floor(data.cargoHours ?? 0) + " / 24 h");

    const loadInput = $("#fuel-cargo-load-hours");
    const loadMaximum = Math.max(1, Math.min(24, Math.floor(data.loadCapacityHours ?? 0)));
    if (loadInput) {
      loadInput.max = String(loadMaximum);
      if (Number(loadInput.value) > loadMaximum) loadInput.value = String(loadMaximum);
    }
    const loadButton = $("#fuel-cargo-load-submit");
    const unloadButton = $("#fuel-cargo-unload-submit");
    if (loadButton) loadButton.disabled = !data.canLoadCargo;
    if (unloadButton) unloadButton.disabled = !data.canUnloadCargo;
    setInfrastructureText("fuel-cargo-load-reason", data.loadReason || "Consulta el estado del terminal nacional.");
    setInfrastructureText("fuel-cargo-unload-reason", data.unloadReason || "Consulta el estado del depósito provincial.");

    const history = $("#fuel-delivery-history");
    if (history) {
      history.replaceChildren();
      const deliveries = Array.isArray(data.recentDeliveries) ? data.recentDeliveries : [];
      if (!deliveries.length) {
        const empty = document.createElement("p");
        empty.className = "presence-empty";
        empty.textContent = "Todavía no hay entregas registradas en esta provincia.";
        history.append(empty);
      } else {
        deliveries.forEach((delivery) => {
          const row = document.createElement("article");
          row.className = "fuel-delivery-entry";
          const identity = document.createElement("div");
          const name = document.createElement("strong");
          name.textContent = delivery.characterName || "Transportista";
          const date = new Date(delivery.deliveredAt);
          const time = document.createElement("small");
          time.textContent = Number.isFinite(date.getTime())
            ? date.toLocaleString("es-ES", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
            : "Fecha no disponible";
          identity.append(name, time);
          const amount = document.createElement("b");
          amount.textContent = "+" + Math.max(0, Number(delivery.fuelHours) || 0) + " h";
          row.append(identity, amount);
          history.append(row);
        });
      }
    }

    const input = $("#fuel-delivery-hours");
    const maximum = Math.max(1, Math.min(24, Math.floor(data.maxDeliveryHours ?? 0)));
    input.max = String(maximum);
    if (Number(input.value) > maximum) input.value = String(maximum);
    if (Number(input.value) < 1 && data.maxDeliveryHours > 0) input.value = "1";
    if (button) button.disabled = !data.canDeliver;
    setInfrastructureText("fuel-logistics-reason", data.reason || "Estado de logística actualizado.");
    if (feedback && !feedback.textContent.startsWith("Entrega registrada")) {
      feedback.textContent = "";
    }
    return data;
  } catch (error) {
    if (button) button.disabled = true;
    const loadButton = $("#fuel-cargo-load-submit");
    const unloadButton = $("#fuel-cargo-unload-submit");
    if (loadButton) loadButton.disabled = true;
    if (unloadButton) unloadButton.disabled = true;
    setInfrastructureText("fuel-logistics-role", "No disponible");
    setInfrastructureText("fuel-logistics-reason", error.message || "No se pudo consultar la logística.");
    if (feedback) feedback.textContent = error.message || "No se pudo consultar la logística energética.";
    return null;
  }
}

async function loadServiceAlerts() {
  const list = $("#services-alert-list");
  if (!list) return;
  list.replaceChildren();
  try {
    const data = await api("/api/world/service-alerts");
    const alerts = Array.isArray(data.alerts) ? data.alerts : [];
    if (!alerts.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "No hay incidencias abiertas ni avisos recientes en esta localidad.";
      list.append(empty);
      return;
    }

    alerts.forEach((alert) => {
      const card = document.createElement("article");
      card.className = "service-alert-card" + (alert.status === "resolved" ? " resolved" : " active");

      const head = document.createElement("div");
      head.className = "service-alert-card-head";
      const titleWrap = document.createElement("div");
      const category = document.createElement("span");
      category.className = "service-alert-category";
      category.textContent = alert.serviceLabel || "Servicio";
      const title = document.createElement("strong");
      title.textContent = alert.title || "Incidencia del servicio";
      titleWrap.append(category, title);

      const state = document.createElement("span");
      state.className = "service-alert-state";
      state.textContent = alert.statusLabel || (alert.status === "resolved" ? "Restaurado" : "Pendiente");
      head.append(titleWrap, state);

      const description = document.createElement("p");
      description.textContent = alert.description || "El personal de mantenimiento puede consultar esta incidencia.";

      const progressWrap = document.createElement("div");
      progressWrap.className = "service-alert-progress";
      const progress = document.createElement("span");
      const percentage = Math.max(0, Math.min(100, Number(alert.progressPercent) || 0));
      progress.style.width = percentage + "%";
      progressWrap.append(progress);

      const meta = document.createElement("small");
      meta.textContent = alert.status === "resolved"
        ? "Trabajo completado · " + percentage + "%"
        : "Reparación " + percentage + "% · " + (alert.completedWork ?? 0)
          + " de " + (alert.requiredWork ?? 0) + " puntos";

      card.append(head, description);
      if (alert.status !== "resolved") card.append(progressWrap);
      card.append(meta);

      if (alert.status !== "resolved") {
        const action = document.createElement("button");
        action.type = "button";
        action.className = "service-alert-action";
        action.textContent = "Ver tareas de reparación";
        action.addEventListener("click", () => setScreen("jobs"));
        card.append(action);
      }
      list.append(card);
    });
  } catch (error) {
    const message = document.createElement("p");
    message.className = "presence-empty";
    message.textContent = error.message || "No se pudieron consultar las incidencias.";
    list.append(message);
  }
}

function renderNationalInfrastructure() {
  const container = $("#national-province-grid");
  if (!container) return;
  container.replaceChildren();
  const provinces = nationalInfrastructureRegion === "all"
    ? nationalInfrastructureData
    : nationalInfrastructureData.filter((province) => province.region === nationalInfrastructureRegion);

  if (!provinces.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "No hay provincias disponibles en esta región.";
    container.append(empty);
    return;
  }

  provinces.forEach((province) => {
    const card = document.createElement("details");
    card.className = "national-province-card";
    card.open = province.id === activeInfrastructureProvinceId;

    const summary = document.createElement("summary");
    const titleWrap = document.createElement("div");
    titleWrap.className = "national-province-title";
    const title = document.createElement("strong");
    title.textContent = province.name;
    const region = document.createElement("small");
    region.textContent = province.region === "occidente" ? "Occidente"
      : province.region === "centro" ? "Centro" : "Oriente";
    titleWrap.append(title, region);

    const counts = document.createElement("span");
    counts.className = "national-province-counts";
    counts.textContent = "Luz " + province.electricityOnline + "/" + province.localityCount
      + " · Internet " + province.internetOnline + "/" + province.localityCount;
    summary.append(titleWrap, counts);
    card.append(summary);

    const systems = document.createElement("div");
    systems.className = "national-province-systems";
    const power = province.powerSystem || {};
    const provider = province.telecomProvider || {};
    const powerLine = document.createElement("p");
    powerLine.textContent = (power.plantName || "Central provincial")
      + " · generación " + Math.round(power.supplyPercent ?? 0) + "% · central "
      + Math.floor(power.fuelReserveHours ?? 0) + " h · depósito "
      + Math.floor(power.fuelDepotStockHours ?? 0) + " h";
    const telecomLine = document.createElement("p");
    telecomLine.textContent = (provider.name || "Operador provincial")
      + " · fibra " + Math.round(provider.backboneHealthPercent ?? 0) + "%";
    systems.append(powerLine, telecomLine);
    card.append(systems);

    const localityList = document.createElement("div");
    localityList.className = "national-locality-list";
    (province.localities || []).forEach((locality) => {
      const row = document.createElement("div");
      row.className = "national-locality-row";
      const name = document.createElement("span");
      name.className = "national-locality-name";
      name.textContent = locality.name;

      const statuses = document.createElement("span");
      statuses.className = "national-locality-statuses";
      const powerStatus = document.createElement("span");
      powerStatus.className = "national-status-pill " + (locality.electricityAvailable ? "online" : "offline");
      powerStatus.textContent = locality.electricityAvailable ? "Luz" : "Sin luz";
      const internetStatus = document.createElement("span");
      internetStatus.className = "national-status-pill " + (locality.internetAvailable ? "online" : "offline");
      internetStatus.textContent = locality.internetAvailable
        ? locality.networkMode || "Internet"
        : locality.mobileNetworkAvailable ? "Señal sin datos" : "Sin señal";
      statuses.append(powerStatus, internetStatus);
      row.append(name, statuses);

      if (locality.outageReason) {
        const reason = document.createElement("small");
        reason.className = "national-locality-reason";
        reason.textContent = locality.outageReason;
        row.append(reason);
      }
      localityList.append(row);
    });
    card.append(localityList);
    container.append(card);
  });
}

async function loadNationalInfrastructure() {
  const container = $("#national-province-grid");
  if (!container) return;
  if (!nationalInfrastructureData.length) {
    container.replaceChildren();
    const loading = document.createElement("p");
    loading.className = "presence-empty";
    loading.textContent = "Consultando estado nacional de los servicios...";
    container.append(loading);
  }
  try {
    const data = await api("/api/world/infrastructure-overview");
    nationalInfrastructureData = Array.isArray(data.provinces) ? data.provinces : [];
    const summary = data.summary || {};
    setInfrastructureText("national-province-count", summary.provinceCount ?? "—");
    setInfrastructureText("national-electricity-count",
      (summary.electricityOnline ?? "—") + " / " + (summary.localityCount ?? "—"));
    setInfrastructureText("national-internet-count",
      (summary.internetOnline ?? "—") + " / " + (summary.localityCount ?? "—"));
    setInfrastructureText("national-electricity-outages", summary.electricityOutages ?? "—");
    setInfrastructureText("national-internet-outages", summary.internetOutages ?? "—");
    setInfrastructureText("national-services-updated",
      "Actualizado " + new Date(data.updatedAt || Date.now()).toLocaleTimeString("es-ES", {
        hour: "2-digit", minute: "2-digit"
      }));
    renderNationalInfrastructure();
  } catch (error) {
    if (container) {
      container.replaceChildren();
      const message = document.createElement("p");
      message.className = "presence-empty";
      message.textContent = error.message || "No se pudo consultar el estado nacional.";
      container.append(message);
    }
    setInfrastructureText("national-services-updated", "Sin conexión");
  }
}

async function loadServices() {
  try {
    const services = await api("/api/world/services");
    const electricity = Boolean(services.electricityAvailable);
    mobileNetworkAvailable = Boolean(services.mobileNetworkAvailable);
    internetAvailable = Boolean(services.internetAvailable);
    networkQualityPercent = Number.isFinite(services.internetQualityPercent)
      ? services.internetQualityPercent
      : (internetAvailable ? 100 : 0);

    const stability = Math.round(services.electricityStabilityPercent || 0);
    $("#home-electricity").textContent = !electricity ? "Apagón"
      : stability < 45 ? "Inestable"
        : stability < 72 ? "Con variaciones" : "Disponible";
    $("#home-electricity-note").textContent = electricity
      ? "Estabilidad " + stability + "% · Demanda " + services.electricityDemandPercent + "%"
      : (services.outageReason || "La red eléctrica está interrumpida");
    $("#home-network").textContent = !internetAvailable ? "Sin internet"
      : services.internetMode + " · " + networkQualityPercent + "%";
    const internetReason = String(services.outageReason || "")
      .split(" · ")
      .find((part) => part.startsWith("Internet:"));
    $("#home-network-note").textContent = internetAvailable
      ? services.downloadMbps + " Mbps · latencia " + services.latencyMs + " ms"
      : internetReason || (mobileNetworkAvailable
        ? "La antena sigue encendida, pero no puede transportar datos."
        : "Sin señal en esta localidad");

    const environment = services.environment || {};
    $("#home-weather").textContent = environment.label || "Sin datos";
    $("#home-weather-note").textContent = (environment.temperatureC ?? "—") + " °C · viento "
      + (environment.windKmh ?? "—") + " km/h · lluvia "
      + (environment.rainfallMmPerHour ?? "—") + " mm/h";
    const backup = Math.round(services.towerBackupPercent ?? 100);
    $("#home-tower-backup").textContent = backup + "%";
    $("#home-tower-backup-note").textContent = electricity
      ? "Respaldo cargándose con la red eléctrica"
      : backup > 0
        ? "La antena usa su batería durante el apagón"
        : "Respaldo agotado · antena fuera de servicio";

    const power = services.powerSystem || {};
    const fuelHours = Math.max(0, Math.floor(power.fuelReserveHours ?? 0));
    $("#home-power-plant").textContent = power.plantName || "Central provincial";
    $("#home-power-plant-note").textContent = "Genera " + (power.outputMw ?? "—")
      + " / " + (power.loadMw ?? "—") + " MW · combustible " + fuelHours + " h · salud "
      + Math.round(power.conditionPercent ?? 0) + "%";

    const grid = services.localGrid || {};
    $("#home-grid-network").textContent = Math.round(grid.healthPercent ?? 0) + "% de integridad";
    $("#home-grid-network-note").textContent = (grid.substationName || "Subestación local")
      + " · alimentador y transformador " + Math.round(grid.feederHealthPercent ?? 0) + "%";

    const telecom = services.telecomProvider || {};
    $("#home-telecom-provider").textContent = telecom.name || "Operador provincial";
    $("#home-telecom-provider-note").textContent = "Fibra " + Math.round(telecom.backboneHealthPercent ?? 0)
      + "% · carga " + (telecom.estimatedLoadGbps ?? "—") + " / " + (telecom.capacityGbps ?? "—")
      + " Gbps · " + (telecom.towerCount ?? 1) + " estación(es)";

    $("#home-environment-impact").textContent = services.environmentalImpact || "Condiciones ambientales locales.";
    $("#home-environment-impact").classList.toggle("warning", !electricity || !internetAvailable || networkQualityPercent < 60);
    updatePhoneSignal();
    return services;
  } catch (error) {
    mobileNetworkAvailable = null;
    internetAvailable = null;
    networkQualityPercent = null;
    $("#home-electricity").textContent = "Sin datos";
    $("#home-network").textContent = "Sin datos";
    $("#home-weather").textContent = "Sin datos";
    $("#home-tower-backup").textContent = "—";
    $("#home-power-plant").textContent = "Sin datos";
    $("#home-grid-network").textContent = "Sin datos";
    $("#home-telecom-provider").textContent = "Sin datos";
    $("#home-electricity-note").textContent = error.message;
    $("#home-network-note").textContent = "No se pudo consultar la cobertura.";
    $("#home-weather-note").textContent = "No se pudo consultar el clima.";
    $("#home-environment-impact").textContent = "No se pudo obtener el estado ambiental de tu localidad.";
    updatePhoneSignal();
    return null;
  }
}

async function loadWorld() {
  const [catalog, location] = await Promise.all([
    api("/api/world/provinces"),
    api("/api/world/location")
  ]);
  worldCatalog = catalog.provinces || [];
  const provinceSelect = $("#province-select");
  const previousProvince = provinceSelect.value;
  provinceSelect.replaceChildren();
  worldCatalog.forEach((province) => {
    const option = document.createElement("option");
    option.value = province.id;
    option.textContent = province.name;
    provinceSelect.append(option);
  });
  provinceSelect.value = worldCatalog.some((item) => item.id === location.province.id)
    ? location.province.id
    : (previousProvince || worldCatalog[0]?.id || "");
  activeRegion = worldCatalog.find((item) => item.id === provinceSelect.value)?.region || "occidente";
  renderLocalities(location.locality.id);
  renderProvinceNavigator();
  const label = location.locality.name + " · " + location.province.name;
  $("#current-location").textContent = label;
  $("#top-player-location").textContent = label;
  $("#welcome-location").textContent = "Ahora estás en " + label + ". ¿Cuál será tu próximo paso?";
  $("#home-location").textContent = label;
  if (lastKnownLocation !== label) {
    $("#travel-origin").textContent = "Ubicación: " + location.locality.name;
    lastKnownLocation = label;
  }
}

function renderLocalities(selected = "") {
  const province = worldCatalog.find((item) => item.id === $("#province-select").value);
  const select = $("#locality-select");
  select.replaceChildren();
  if (!province) return;
  province.localities.forEach((locality) => {
    const option = document.createElement("option");
    option.value = locality.id;
    option.textContent = locality.name + (locality.airport ? " · Aeropuerto" : "");
    select.append(option);
  });
  if (selected && province.localities.some((item) => item.id === selected)) select.value = selected;
}

const REGION_NAMES = {
  occidente: "Occidente",
  centro: "Centro",
  oriente: "Oriente"
};

function renderProvinceNavigator() {
  const regions = ["occidente", "centro", "oriente"];
  const regionTabs = $("#region-tabs");
  regionTabs.replaceChildren();

  for (const region of regions) {
    const provinces = worldCatalog.filter((item) => item.region === region);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "region-tab" + (activeRegion === region ? " active" : "");
    button.setAttribute("aria-pressed", String(activeRegion === region));
    button.textContent = REGION_NAMES[region] + " · " + provinces.length;
    button.addEventListener("click", () => {
      activeRegion = region;
      const selectedProvince = worldCatalog.find((item) => item.id === $("#province-select").value);
      if (selectedProvince?.region !== region && provinces.length > 0) {
        $("#province-select").value = provinces[0].id;
        renderLocalities();
      }
      renderProvinceNavigator();
    });
    regionTabs.append(button);
  }

  $("#province-count").textContent = worldCatalog.length + " territorios";
  const list = $("#province-list");
  list.replaceChildren();
  const provinces = worldCatalog.filter((item) => item.region === activeRegion);

  for (const province of provinces) {
    const airportCount = province.localities.filter((item) => item.airport).length;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "province-card" + ($("#province-select").value === province.id ? " selected" : "");
    button.setAttribute("aria-pressed", String($("#province-select").value === province.id));
    const name = document.createElement("strong");
    name.textContent = province.name;
    const detail = document.createElement("small");
    detail.textContent = province.localities.length + " destinos" + (airportCount ? " · " + airportCount + " aeropuerto(s)" : "");
    button.append(name, detail);
    button.addEventListener("click", () => {
      $("#province-select").value = province.id;
      renderLocalities();
      renderProvinceNavigator();
    });
    list.append(button);
  }
}

$("#province-select").addEventListener("change", () => {
  activeRegion = worldCatalog.find((item) => item.id === $("#province-select").value)?.region || activeRegion;
  renderLocalities();
  renderProvinceNavigator();
});

$("#start-travel").addEventListener("click", async () => {
  const button = $("#start-travel");
  const feedback = $("#map-feedback");
  feedback.textContent = "";
  button.disabled = true;
  try {
    const result = await api("/api/travel", {
      method: "POST",
      body: JSON.stringify({
        provinceId: $("#province-select").value,
        localityId: $("#locality-select").value
      })
    });
    feedback.textContent = "Viaje iniciado hacia " + result.destination + ".";
    lastArrivalNotice = "";
    await loadTravel();
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

async function loadContacts() {
  try {
    const data = await api("/api/contacts");
    contacts = data.contacts || [];
    renderContacts();
    renderEconomyRecipients();
    renderInventoryRecipients();
    renderBusinessContacts();
    const activeBusiness = (businessState?.businesses || []).find((business) => business.status === "active");
    if (activeBusiness) renderBusinessPos(activeBusiness);
    if (selectedContactId) updateConversationControls();
    if (lastPresenceData) renderPresence(lastPresenceData);
    if (selectedContactId && !contacts.some((contact) => contact.id === selectedContactId)) {
      selectedContactId = null;
      $("#chat-active").classList.add("hidden");
      $("#chat-empty").classList.remove("hidden");
    }
  } catch (error) {
    const list = $("#contact-list");
    list.replaceChildren();
    const message = document.createElement("p");
    message.className = "presence-empty";
    message.textContent = error.message || "No se pudieron cargar los contactos.";
    list.append(message);
  }
}

function renderContacts() {
  const list = $("#contact-list");
  list.replaceChildren();
  const unreadTotal = contacts.reduce((total, contact) => total + Math.max(0, Number(contact.unreadCount) || 0), 0);
  const unreadBadge = $("#chat-unread-badge");
  unreadBadge.textContent = unreadTotal > 99 ? "99+" : String(unreadTotal);
  unreadBadge.classList.toggle("hidden", unreadTotal === 0);
  unreadBadge.setAttribute("aria-label", unreadTotal + " mensajes sin leer");
  const phoneUnreadBadge = $("#phone-unread-badge");
  phoneUnreadBadge.textContent = unreadTotal > 99 ? "99+" : String(unreadTotal);
  phoneUnreadBadge.classList.toggle("hidden", unreadTotal === 0);
  phoneUnreadBadge.setAttribute("aria-label", unreadTotal + " mensajes sin leer");
  if (!contacts.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "Todavía no tienes contactos. Agrega a alguien desde la lista de jugadores de tu localidad.";
    list.append(empty);
    return;
  }

  const query = $("#contact-search").value.trim().toLocaleLowerCase("es");
  const visibleContacts = contacts.filter((contact) =>
    contact.displayName.toLocaleLowerCase("es").includes(query)
  );
  if (!visibleContacts.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "No hay contactos que coincidan con esa búsqueda.";
    list.append(empty);
    return;
  }

  for (const contact of visibleContacts) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "contact-item" + (selectedContactId === contact.id ? " active" : "");
    const avatar = document.createElement("span");
    avatar.className = "presence-avatar";
    avatar.textContent = initials(contact.displayName);
    const copy = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = contact.displayName;
    const status = document.createElement("small");
    status.textContent = contact.blockedByYou ? "Bloqueado por ti"
      : contact.blockedYou ? "Comunicación restringida"
        : contact.online ? "En línea" : "Desconectado";
    copy.append(name, status);
    button.append(avatar, copy);

    if (contact.unreadCount > 0) {
      const unread = document.createElement("span");
      unread.className = "unread-count";
      unread.textContent = String(contact.unreadCount);
      button.append(unread);
    }
    button.addEventListener("click", () => openConversation(contact.id));
    list.append(button);
  }
}

function updateConversationControls() {
  const contact = contacts.find((item) => item.id === selectedContactId);
  if (!contact) return;

  const restricted = Boolean(contact.blockedByYou || contact.blockedYou);
  $("#chat-block").textContent = contact.blockedByYou ? "Desbloquear" : "Bloquear";
  $("#chat-contact-status").textContent = contact.blockedByYou
    ? "Lo has bloqueado"
    : contact.blockedYou
      ? "Este ciudadano restringió la comunicación"
      : contact.online ? "En línea" : "Desconectado";
  $("#chat-input").disabled = restricted;
  $("#chat-send").disabled = restricted;
  $("#chat-input").placeholder = restricted
    ? "La comunicación está restringida."
    : "Escribe un mensaje...";
  $("#chat-block").setAttribute("aria-label", contact.blockedByYou ? "Desbloquear ciudadano" : "Bloquear ciudadano");
}

async function openConversation(contactId) {
  if (!contacts.some((contact) => contact.id === contactId)) await loadContacts();
  const contact = contacts.find((item) => item.id === contactId);
  if (!contact) {
    $("#chat-feedback").textContent = "No se encontró el contacto.";
    return;
  }

  selectedContactId = contactId;
  $("#chat-empty").classList.add("hidden");
  $("#chat-active").classList.remove("hidden");
  $("#chat-contact-name").textContent = contact.displayName;
  $("#chat-contact-avatar").textContent = initials(contact.displayName);
  $("#chat-contact-status").textContent = contact.online ? "En línea" : "Última conexión no disponible";
  $("#chat-feedback").textContent = "";
  renderContacts();
  updateConversationControls();
  await loadConversation();
}

async function loadConversation() {
  if (!selectedContactId || $("#screen-chat").classList.contains("hidden")) return;
  try {
    const data = await api("/api/messages/" + encodeURIComponent(selectedContactId));
    const area = $("#chat-messages");
    const previousScrollTop = area.scrollTop;
    const wasNearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 60;
    area.replaceChildren();

    if (!data.messages?.length) {
      const empty = document.createElement("p");
      empty.className = "chat-no-messages";
      empty.textContent = "No hay mensajes todavía. Saluda para comenzar.";
      area.append(empty);
    } else {
      for (const message of data.messages) {
        const bubble = document.createElement("article");
        bubble.className = "message-bubble " + (message.outgoing ? "outgoing" : "incoming");
        const body = document.createElement("p");
        body.textContent = message.text;
        const meta = document.createElement("small");
        const sentDate = new Date(message.sentAt);
        const time = Number.isNaN(sentDate.getTime())
          ? ""
          : sentDate.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
        const state = message.outgoing
          ? (message.readAt ? "Leído" : message.deliveredAt ? "Entregado" : "Enviado")
          : "Recibido";
        meta.textContent = time + (time ? " · " : "") + state;
        bubble.append(body, meta);
        area.append(bubble);
      }
    }
    area.scrollTop = wasNearBottom ? area.scrollHeight : previousScrollTop;
    $("#chat-feedback").textContent = "";
    await loadContacts();
  } catch (error) {
    $("#chat-feedback").textContent = error.message || "No se pudo actualizar la conversación.";
  }
}

$("#chat-block").addEventListener("click", async () => {
  const contact = contacts.find((item) => item.id === selectedContactId);
  if (!contact) return;
  const blocking = !contact.blockedByYou;
  const button = $("#chat-block");
  button.disabled = true;
  try {
    await api("/api/blocks/" + encodeURIComponent(selectedContactId), {
      method: blocking ? "POST" : "DELETE"
    });
    await loadContacts();
    if (!blocking) await loadConversation();
    else $("#chat-feedback").textContent = "Ciudadano bloqueado. Ya no podrá enviarte mensajes.";
  } catch (error) {
    $("#chat-feedback").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$("#chat-report").addEventListener("click", () => {
  if (!selectedContactId) return;
  $("#report-feedback").textContent = "";
  $("#report-form").reset();
  $("#report-dialog").showModal();
});

$("#report-cancel").addEventListener("click", () => $("#report-dialog").close());

$("#report-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedContactId) return;
  const button = $("#report-submit");
  button.disabled = true;
  $("#report-feedback").textContent = "";
  try {
    await api("/api/reports", {
      method: "POST",
      body: JSON.stringify({
        reportedCharacterId: selectedContactId,
        reason: $("#report-reason").value,
        description: $("#report-description").value
      })
    });
    $("#report-dialog").close();
    $("#chat-feedback").textContent = "Reporte enviado al sistema de moderación.";
  } catch (error) {
    $("#report-feedback").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$("#refresh-contacts").addEventListener("click", loadContacts);
$("#contact-search").addEventListener("input", renderContacts);

$("#chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#chat-input");
  const button = $("#chat-send");
  const text = input.value.trim();
  if (!selectedContactId || !text) return;

  button.disabled = true;
  $("#chat-feedback").textContent = "";
  try {
    await api("/api/messages", {
      method: "POST",
      body: JSON.stringify({ recipientId: selectedContactId, text })
    });
    input.value = "";
    await loadConversation();
  } catch (error) {
    $("#chat-feedback").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

let pendingTransferKey = null;

function marketLocationLabel(locality) {
  const province = worldCatalog.find((item) => item.id === locality?.provinceId);
  const local = province?.localities?.find((item) => item.id === locality?.localityId);
  return [local?.name || locality?.localityId, province?.name || locality?.provinceId]
    .filter(Boolean).join(" · ");
}

function renderMarket() {
  const shopList = $("#market-shop-list");
  if (!marketData) return;
  shopList.replaceChildren();

  const label = marketLocationLabel(marketData.locality);
  $("#market-location").textContent = label || "Localidad actual";
  const networkOk = marketData.internetAvailable !== false && Boolean(marketData.mobileNetworkAvailable);
  const phoneOk = Boolean(phoneState?.poweredOn && phoneState?.batteryPercent > 0);
  $("#market-network-status").textContent = !networkOk
    ? "Internet interrumpido · No se pueden realizar pagos"
    : (marketData.internetMode || "Internet") + " · " + (marketData.internetQualityPercent ?? 100) + "% · "
      + (marketData.downloadMbps ?? "—") + " Mbps · " + (marketData.latencyMs ?? "—") + " ms"
      + (!phoneOk ? " · Enciende tu teléfono para pagar" : "");
  $("#market-wallet-balance").textContent = marketWallet
    ? "Efectivo " + formatCUP(marketWallet.cashCents) + " · Banco " + formatCUP(marketWallet.bankCents)
    : "Saldos no disponibles";

  const query = $("#market-search").value.trim().toLocaleLowerCase("es");
  const selectedShop = $("#market-shop-filter").value || "all";
  const shops = (marketData.shops || []).filter((shop) =>
    selectedShop === "all" || shop.id === selectedShop
  );

  let visibleProductCount = 0;
  for (const shop of shops) {
    const products = shop.items.filter((product) =>
      (product.name + " " + product.description + " " + product.category)
        .toLocaleLowerCase("es").includes(query)
    );
    if (!products.length) continue;
    visibleProductCount += products.length;

    const section = document.createElement("section");
    section.className = "market-shop-card";
    const heading = document.createElement("div");
    heading.className = "market-shop-heading";
    const shopName = document.createElement("h3");
    shopName.textContent = shop.name;
    const count = document.createElement("span");
    count.textContent = products.length + (products.length === 1 ? " producto" : " productos");
    heading.append(shopName, count);
    section.append(heading);

    const grid = document.createElement("div");
    grid.className = "market-products-grid";
    for (const product of products) {
      const card = document.createElement("article");
      card.className = "market-product-card";
      const top = document.createElement("div");
      top.className = "market-product-top";
      const icon = document.createElement("span");
      icon.className = "market-product-icon";
      icon.textContent = product.icon || "▧";
      const category = document.createElement("span");
      category.className = "market-category";
      category.textContent = product.category;
      top.append(icon, category);

      const name = document.createElement("h4");
      name.textContent = product.name;
      const description = document.createElement("p");
      description.textContent = product.description;
      description.className = "market-product-description";

      const facts = document.createElement("div");
      facts.className = "market-product-facts";
      const price = document.createElement("strong");
      price.textContent = formatCUP(product.unitPriceCents);
      const stock = document.createElement("span");
      stock.className = product.stock > 0 ? "market-stock" : "market-stock empty";
      stock.textContent = product.stock > 0 ? product.stock + " disponibles" : "Agotado";
      facts.append(price, stock);

      const controls = document.createElement("div");
      controls.className = "market-buy-controls";
      const quantity = document.createElement("input");
      quantity.type = "number";
      quantity.min = "1";
      quantity.max = String(Math.max(1, Math.min(product.stackLimit, product.stock)));
      quantity.value = "1";
      quantity.step = "1";
      quantity.inputMode = "numeric";
      quantity.setAttribute("aria-label", "Cantidad de " + product.name);
      quantity.disabled = product.stock < 1;

      const buy = document.createElement("button");
      buy.type = "button";
      buy.className = "market-buy-button";
      buy.textContent = product.stock > 0 ? "Comprar" : "Sin stock";
      buy.disabled = product.stock < 1 || !networkOk || !phoneOk;
      buy.addEventListener("click", () => purchaseMarketProduct(product, quantity, buy));
      controls.append(quantity, buy);

      card.append(top, name, description, facts, controls);
      grid.append(card);
    }
    section.append(grid);
    shopList.append(section);
  }

  if (!visibleProductCount) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = query
      ? "No encontramos productos con ese nombre."
      : "No hay tiendas disponibles en esta localidad.";
    shopList.append(empty);
  }

  renderPrivateBusinessMarket();

  const history = $("#market-purchase-history");
  history.replaceChildren();
  if (!marketData.purchases?.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "Todavía no has realizado compras.";
    history.append(empty);
  } else {
    for (const purchase of marketData.purchases) {
      const row = document.createElement("article");
      row.className = "market-receipt";
      const details = document.createElement("span");
      details.className = "market-receipt-details";
      const title = document.createElement("strong");
      title.textContent = purchase.productName + " × " + purchase.quantity;
      const time = document.createElement("small");
      const date = new Date(purchase.createdAt);
      const paymentLabel = purchase.paymentMethod === "cash" ? "Efectivo" : "Banco";
      time.textContent = (Number.isNaN(date.getTime())
        ? purchase.shopId
        : purchase.shopId + " · " + date.toLocaleString("es-ES", {
          day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
        })) + " · " + paymentLabel;
      const total = document.createElement("strong");
      total.className = "market-receipt-total";
      total.textContent = formatCUP(purchase.totalPriceCents);
      details.append(title, time);
      row.append(details, total);
      history.append(row);
    }
  }
}

function renderPrivateBusinessMarket() {
  const list = $("#business-market-list");
  list.replaceChildren();
  const stores = privateBusinessMarketData?.stores || [];
  const query = $("#market-search").value.trim().toLocaleLowerCase("es");
  const selectedShop = $("#market-shop-filter").value || "all";
  const visibleStores = stores.filter((store) =>
    (selectedShop === "all" || selectedShop === "business:" + store.businessId)
    && store.items.some((item) => (item.name + " " + item.description + " " + item.category).toLocaleLowerCase("es").includes(query))
  );

  const purchaseHistory = $("#private-business-purchase-history");
  purchaseHistory.replaceChildren();
  const purchases = privateBusinessMarketData?.purchases || [];
  if (!purchases.length) {
    const emptyPurchase = document.createElement("p");
    emptyPurchase.className = "presence-empty";
    emptyPurchase.textContent = "Todavía no has comprado a negocios privados.";
    purchaseHistory.append(emptyPurchase);
  } else {
    for (const purchase of purchases) {
      const row = document.createElement("article");
      row.className = "market-receipt";
      const details = document.createElement("span");
      details.className = "market-receipt-details";
      const title = document.createElement("strong");
      title.textContent = purchase.productName + " × " + purchase.quantity;
      const date = new Date(purchase.createdAt);
      const time = Number.isNaN(date.getTime())
        ? purchase.businessName
        : date.toLocaleString("es-ES", {
          day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
        });
      const note = document.createElement("small");
      note.textContent = purchase.businessName + " · " + time + " · "
        + (purchase.paymentMethod === "cash" ? "Efectivo" : "Banco");
      const total = document.createElement("strong");
      total.className = "market-receipt-total";
      total.textContent = formatCUP(purchase.totalPriceCents);
      details.append(title, note);
      row.append(details, total);
      purchaseHistory.append(row);
    }
  }

  if (!visibleStores.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = query
      ? "No hay negocios con productos que coincidan con esa búsqueda."
      : "Todavía no hay negocios ciudadanos con productos publicados en tu localidad.";
    list.append(empty);
    return;
  }

  const networkOk = Boolean(privateBusinessMarketData.mobileNetworkAvailable);
  const phoneOk = Boolean(phoneState?.poweredOn && phoneState?.batteryPercent > 0);
  for (const store of visibleStores) {
    const products = store.items.filter((item) =>
      (item.name + " " + item.description + " " + item.category).toLocaleLowerCase("es").includes(query)
    );
    const section = document.createElement("section");
    section.className = "market-shop-card business-store-card";
    const heading = document.createElement("div");
    heading.className = "market-shop-heading";
    const titleWrap = document.createElement("div");
    const name = document.createElement("h3");
    name.textContent = store.name;
    const description = document.createElement("small");
    description.textContent = store.description || "Negocio local de ciudadanos";
    titleWrap.append(name, description);
    const count = document.createElement("span");
    count.textContent = store.isOwner ? "Tu negocio" : "Empresa privada";
    heading.append(titleWrap, count);
    section.append(heading);

    const grid = document.createElement("div");
    grid.className = "market-products-grid";
    for (const product of products) {
      const card = document.createElement("article");
      card.className = "market-product-card";
      const top = document.createElement("div");
      top.className = "market-product-top";
      const icon = document.createElement("span");
      icon.className = "market-product-icon";
      icon.textContent = product.icon || "▦";
      const category = document.createElement("span");
      category.className = "market-category";
      category.textContent = product.category;
      top.append(icon, category);

      const productName = document.createElement("h4");
      productName.textContent = product.name;
      const productDescription = document.createElement("p");
      productDescription.className = "market-product-description";
      productDescription.textContent = product.description || "Producto de un negocio local.";
      const facts = document.createElement("div");
      facts.className = "market-product-facts";
      const price = document.createElement("strong");
      price.textContent = formatCUP(product.unitPriceCents);
      const stock = document.createElement("span");
      stock.className = product.stock > 0 ? "market-stock" : "market-stock empty";
      stock.textContent = product.stock + " disponibles";
      facts.append(price, stock);

      const controls = document.createElement("div");
      controls.className = "market-buy-controls";
      const quantity = document.createElement("input");
      quantity.type = "number";
      quantity.min = "1";
      quantity.max = String(Math.max(1, Math.min(product.stackLimit, product.stock)));
      quantity.value = "1";
      quantity.step = "1";
      quantity.inputMode = "numeric";
      quantity.setAttribute("aria-label", "Cantidad de " + product.name);
      quantity.disabled = product.stock < 1 || store.isOwner;

      const buy = document.createElement("button");
      buy.type = "button";
      buy.className = "market-buy-button";
      buy.textContent = store.isOwner ? "Tu negocio" : product.stock > 0 ? "Comprar" : "Sin stock";
      buy.disabled = store.isOwner || product.stock < 1 || !networkOk || !phoneOk;
      if (!store.isOwner && product.stock > 0) {
        buy.addEventListener("click", () => purchaseBusinessProduct(store, product, quantity, buy));
      }
      controls.append(quantity, buy);
      card.append(top, productName, productDescription, facts, controls);
      grid.append(card);
    }
    section.append(grid);
    list.append(section);
  }
}

async function loadMarket() {
  $("#market-feedback").textContent = "";
  try {
    const [data, phone, wallet, privateMarket] = await Promise.all([
      api("/api/market"),
      api("/api/phone"),
      api("/api/economy"),
      api("/api/business-market")
    ]);
    marketData = data;
    phoneState = phone;
    marketWallet = wallet;
    privateBusinessMarketData = privateMarket;
    const filter = $("#market-shop-filter");
    const previousShop = filter.value || "all";
    filter.replaceChildren();
    const all = document.createElement("option");
    all.value = "all";
    all.textContent = "Todas las tiendas";
    filter.append(all);
    (data.shops || []).forEach((shop) => {
      const option = document.createElement("option");
      option.value = shop.id;
      option.textContent = shop.name;
      filter.append(option);
    });
    const privateStores = privateMarket.stores || [];
    if (privateStores.length) {
      const group = document.createElement("optgroup");
      group.label = "Negocios de ciudadanos";
      privateStores.forEach((store) => {
        const option = document.createElement("option");
        option.value = "business:" + store.businessId;
        option.textContent = store.name + (store.isOwner ? " · Tu negocio" : "");
        group.append(option);
      });
      filter.append(group);
    }
    if ([...filter.options].some((option) => option.value === previousShop)) {
      filter.value = previousShop;
    }
    renderMarket();
  } catch (error) {
    marketData = null;
    $("#market-location").textContent = "No disponible";
    $("#market-network-status").textContent = error.message || "No se pudo consultar el mercado.";
    const list = $("#market-shop-list");
    list.replaceChildren();
    const message = document.createElement("p");
    message.className = "presence-empty";
    message.textContent = error.message || "No se pudo cargar el mercado de esta localidad.";
    list.append(message);
    $("#market-purchase-history").replaceChildren();
  }
}

async function purchaseMarketProduct(product, quantityInput, button) {
  const quantity = Number(quantityInput.value);
  const maximum = Math.min(product.stackLimit, product.stock);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > maximum) {
    $("#market-feedback").textContent = "La cantidad debe estar entre 1 y " + maximum + ".";
    return;
  }

  const paymentMethod = $("#market-payment-method").value || "bank";
  const keyId = product.id + ":" + quantity + ":" + paymentMethod;
  let idempotencyKey = pendingMarketKeys.get(keyId);
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID?.()
      || ("market-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    pendingMarketKeys.set(keyId, idempotencyKey);
  }

  button.disabled = true;
  $("#market-feedback").style.color = "var(--muted)";
  $("#market-feedback").textContent = "Procesando compra...";
  try {
    const result = await api("/api/market/purchase", {
      method: "POST",
      body: JSON.stringify({ itemId: product.id, quantity, paymentMethod, idempotencyKey })
    });
    pendingMarketKeys.delete(keyId);
    $("#market-feedback").style.color = "var(--mint)";
    $("#market-feedback").textContent = result.replayed
      ? "Esta compra ya estaba registrada; no se volvió a cobrar."
      : "Compra realizada con " + (paymentMethod === "cash" ? "efectivo" : "saldo bancario") + ". Se añadieron " + quantity + " × " + product.name + " a tu inventario.";
    await Promise.allSettled([loadMarket(), loadEconomy(), loadInventory()]);
  } catch (error) {
    $("#market-feedback").style.color = "var(--danger)";
    $("#market-feedback").textContent = error.message || "No se pudo completar la compra.";
    if (!(error instanceof TypeError)) pendingMarketKeys.delete(keyId);
    button.disabled = false;
  }
}

async function purchaseBusinessProduct(store, product, quantityInput, button) {
  const quantity = Number(quantityInput.value);
  const maximum = Math.min(product.stackLimit, product.stock);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > maximum) {
    $("#market-feedback").textContent = "La cantidad debe estar entre 1 y " + maximum + ".";
    return;
  }

  const paymentMethod = $("#market-payment-method").value || "bank";
  const keyId = "business:" + store.businessId + ":" + product.itemId + ":" + quantity + ":" + paymentMethod;
  let idempotencyKey = pendingMarketKeys.get(keyId);
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID?.()
      || ("business-sale-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    pendingMarketKeys.set(keyId, idempotencyKey);
  }

  button.disabled = true;
  $("#market-feedback").style.color = "var(--muted)";
  $("#market-feedback").textContent = "Procesando compra en " + store.name + "...";
  try {
    const result = await api("/api/business-market/purchase", {
      method: "POST",
      body: JSON.stringify({
        businessId: store.businessId,
        itemId: product.itemId,
        quantity,
        paymentMethod,
        idempotencyKey
      })
    });
    pendingMarketKeys.delete(keyId);
    $("#market-feedback").style.color = "var(--mint)";
    $("#market-feedback").textContent = result.replayed
      ? "Esta compra ya estaba registrada; no se volvió a cobrar."
      : "Compra realizada en " + store.name + " con " + (paymentMethod === "cash" ? "efectivo" : "saldo bancario") + ".";
    await Promise.allSettled([loadMarket(), loadEconomy(), loadInventory(), loadBusinesses()]);
  } catch (error) {
    $("#market-feedback").style.color = "var(--danger)";
    $("#market-feedback").textContent = error.message || "No se pudo completar la compra al negocio.";
    if (!(error instanceof TypeError)) pendingMarketKeys.delete(keyId);
    button.disabled = false;
  }
}

$("#refresh-market").addEventListener("click", loadMarket);
$("#market-search").addEventListener("input", renderMarket);
$("#market-shop-filter").addEventListener("change", renderMarket);



function formatCUP(cents) {
  const value = Number(cents || 0) / 100;
  return new Intl.NumberFormat("es-CU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(value) + " CUP";
}

function renderEconomyRecipients() {
  const select = $("#bank-recipient");
  if (!select) return;
  const previous = select.value;
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = contacts.length ? "Selecciona un contacto" : "Agrega primero un contacto";
  select.append(placeholder);

  for (const contact of contacts) {
    const option = document.createElement("option");
    option.value = contact.id;
    option.textContent = contact.displayName + (contact.online ? " · En línea" : "");
    select.append(option);
  }
  if (contacts.some((contact) => contact.id === previous)) select.value = previous;
}

async function loadEconomy() {
  try {
    const data = await api("/api/economy");
    $("#cash-balance").textContent = formatCUP(data.cashCents);
    $("#bank-balance").textContent = formatCUP(data.bankCents);
    $("#bank-account-state").textContent = "Operativa";
    $("#bank-account-note").textContent = "Actualizada " + new Date(data.updatedAt).toLocaleTimeString("es-ES", {
      hour: "2-digit", minute: "2-digit"
    });

    const list = $("#transaction-list");
    list.replaceChildren();
    if (!data.transactions?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "Todavía no hay movimientos. Las transferencias que realices aparecerán aquí.";
      list.append(empty);
      return;
    }

    for (const transaction of data.transactions) {
      const item = document.createElement("article");
      item.className = "transaction-item";
      const symbol = document.createElement("span");
      symbol.className = "transaction-symbol " + (transaction.direction === "outgoing" ? "debit" : "credit");
      symbol.textContent = transaction.direction === "outgoing" ? "↑" : "↓";
      const details = document.createElement("span");
      details.className = "transaction-details";
      const title = document.createElement("strong");
      title.textContent = transaction.kind === "deposit"
        ? "Depósito en cajero"
        : transaction.kind === "withdraw"
          ? "Retiro de efectivo"
          : transaction.direction === "outgoing"
            ? "Enviado a " + transaction.otherPlayer
            : transaction.kind === "grant" ? "Abono del sistema" : "Recibido de " + transaction.otherPlayer;
      const note = document.createElement("small");
      const date = new Date(transaction.createdAt);
      const time = Number.isNaN(date.getTime())
        ? ""
        : date.toLocaleString("es-ES", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
      note.textContent = (transaction.note || "Transferencia bancaria") + (time ? " · " + time : "");
      const amount = document.createElement("strong");
      amount.className = "transaction-amount " + (transaction.direction === "outgoing" ? "debit" : "credit");
      amount.textContent = (transaction.direction === "outgoing" ? "−" : "+") + formatCUP(transaction.amountCents);
      details.append(title, note);
      item.append(symbol, details, amount);
      list.append(item);
    }
  } catch (error) {
    $("#bank-account-state").textContent = "Sin conexión";
    $("#bank-account-note").textContent = error.message || "No se pudo consultar la cuenta.";
    const list = $("#transaction-list");
    list.replaceChildren();
    const message = document.createElement("p");
    message.className = "presence-empty";
    message.textContent = error.message || "No se pudieron cargar los movimientos.";
    list.append(message);
  }
}

const pendingAtmKeys = new Map();

async function loadAtm() {
  try {
    const data = await api("/api/atm");
    const locationName = data.atm?.name || "Cajero automático";
    $("#atm-location-name").textContent = locationName;
    $("#atm-location-note").textContent = data.available
      ? "Disponible en tu localidad"
      : (data.reason || "Servicio no disponible");
    $("#atm-service-state").textContent = data.available ? "Disponible" : "No disponible";
    $("#atm-service-state").classList.toggle("available", Boolean(data.available));
    $("#atm-service-state").classList.toggle("unavailable", !data.available);
    $("#atm-submit").disabled = !data.available;
    return data;
  } catch (error) {
    $("#atm-service-state").textContent = "Sin conexión";
    $("#atm-service-state").classList.remove("available");
    $("#atm-service-state").classList.add("unavailable");
    $("#atm-location-note").textContent = error.message || "No se pudo consultar el cajero.";
    $("#atm-submit").disabled = true;
    return null;
  }
}

$("#refresh-atm").addEventListener("click", loadAtm);

$("#atm-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const operation = $("#atm-operation").value;
  const amount = Number($("#atm-amount").value);
  const amountCents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(amountCents) || amountCents < 100) {
    $("#atm-feedback").textContent = "Introduce un importe válido de al menos 1 CUP.";
    return;
  }

  const keyId = operation + ":" + amountCents;
  let idempotencyKey = pendingAtmKeys.get(keyId);
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID?.()
      || ("atm-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    pendingAtmKeys.set(keyId, idempotencyKey);
  }

  const button = $("#atm-submit");
  button.disabled = true;
  $("#atm-feedback").style.color = "var(--muted)";
  $("#atm-feedback").textContent = operation === "deposit"
    ? "Registrando depósito..."
    : "Procesando retiro...";
  try {
    const result = await api("/api/atm/operate", {
      method: "POST",
      body: JSON.stringify({ operation, amountCents, idempotencyKey })
    });
    pendingAtmKeys.delete(keyId);
    $("#atm-feedback").style.color = "var(--mint)";
    $("#atm-feedback").textContent = result.replayed
      ? "La operación ya estaba registrada; no se volvió a ejecutar."
      : operation === "deposit"
        ? "Depósito realizado. El efectivo se añadió a tu cuenta bancaria."
        : "Retiro completado. El dinero está disponible en efectivo.";
    $("#atm-amount").value = "";
    await Promise.allSettled([loadEconomy(), loadAtm()]);
  } catch (error) {
    $("#atm-feedback").style.color = "var(--danger)";
    $("#atm-feedback").textContent = error.message || "No se pudo completar la operación.";
    if (!(error instanceof TypeError)) pendingAtmKeys.delete(keyId);
    button.disabled = false;
  }
});

$("#bank-transfer-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const recipientId = $("#bank-recipient").value;
  const amount = Number($("#bank-amount").value);
  const amountCents = Math.round(amount * 100);
  if (!recipientId || !Number.isFinite(amount) || amountCents < 1) {
    $("#bank-feedback").textContent = "Selecciona un contacto e introduce un importe válido.";
    return;
  }

  const button = $("#bank-transfer-submit");
  button.disabled = true;
  $("#bank-feedback").style.color = "var(--danger)";
  $("#bank-feedback").textContent = "Procesando transferencia...";
  pendingTransferKey ||= (crypto.randomUUID?.() || ("transfer-" + Date.now() + "-" + Math.random().toString(36).slice(2)));

  try {
    const result = await api("/api/economy/transfer", {
      method: "POST",
      body: JSON.stringify({
        recipientId,
        amountCents,
        note: $("#bank-note").value,
        idempotencyKey: pendingTransferKey
      })
    });
    pendingTransferKey = null;
    $("#bank-feedback").style.color = "var(--mint)";
    $("#bank-feedback").textContent = result.replayed
      ? "La transferencia ya estaba registrada. No se volvió a descontar."
      : "Transferencia completada correctamente.";
    $("#bank-amount").value = "";
    $("#bank-note").value = "";
    await Promise.allSettled([loadEconomy(), loadContacts()]);
  } catch (error) {
    $("#bank-feedback").textContent = error.message || "No se pudo completar la transferencia.";
    // Keep the same key after a network error: the server may already have committed it.
    if (!(error instanceof TypeError)) pendingTransferKey = null;
    await loadEconomy();
  } finally {
    button.disabled = false;
  }
});

$("#refresh-economy").addEventListener("click", loadEconomy);

async function loadJobs() {
  try {
    const [jobs, tasks] = await Promise.all([
      api("/api/jobs"),
      api("/api/jobs/tasks")
    ]);
    jobState = jobs;
    jobTaskState = tasks;
    renderJobs();
    renderJobTasks();
  } catch (error) {
    $("#job-company-list").replaceChildren();
    const message = document.createElement("p");
    message.className = "presence-empty";
    message.textContent = error.message || "No se pudieron consultar las ofertas.";
    $("#job-company-list").append(message);
    $("#job-task-list").replaceChildren();
    const taskMessage = document.createElement("p");
    taskMessage.className = "presence-empty";
    taskMessage.textContent = error.message || "No se pudieron consultar las incidencias.";
    $("#job-task-list").append(taskMessage);
  }
}

function renderJobTasks() {
  const list = $("#job-task-list");
  list.replaceChildren();
  if (!jobTaskState) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "No se pudo consultar el estado de los servicios.";
    list.append(empty);
    return;
  }

  $("#job-task-location").textContent = jobTaskState.locality?.localityId === "centro-habana"
    ? "Centro Habana · La Habana"
    : "Tu localidad";

  const maintenance = jobTaskState.maintenance || {};
  const maintenancePanel = $("#preventive-maintenance-panel");
  maintenancePanel.classList.toggle("hidden", !maintenance.eligible);
  if (maintenance.eligible) {
    const isElectric = maintenance.serviceType === "electricity";
    $("#preventive-maintenance-title").textContent = isElectric
      ? "Mantenimiento de la red eléctrica"
      : "Mantenimiento de antenas y fibra";
    $("#preventive-maintenance-description").textContent = isElectric
      ? "Refuerza subestación, alimentador, transformador y estado de la central."
      : "Mejora la salud de la antena y el enlace provincial de datos.";
    $("#preventive-maintenance-reason").textContent = maintenance.reason || "Consulta tu turno.";
    const maintenanceButton = $("#preventive-maintenance-button");
    maintenanceButton.disabled = !maintenance.canMaintain;
    maintenanceButton.textContent = maintenance.canMaintain
      ? "Realizar mantenimiento · +" + (maintenance.workPoints || 1) + " puntos"
      : "No disponible";
  }

  const tasks = jobTaskState.tasks || [];
  if (!tasks.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "No hay averías abiertas en esta localidad. Los servicios funcionan con normalidad.";
    list.append(empty);
    return;
  }

  tasks.forEach((task) => {
    const card = document.createElement("article");
    card.className = "job-task-card " + task.serviceType;
    const top = document.createElement("div");
    top.className = "job-task-top";
    const titleWrap = document.createElement("div");
    const type = document.createElement("span");
    type.className = "eyebrow";
    type.textContent = task.serviceType === "electricity" ? "RED ELÉCTRICA" : "TELECOMUNICACIONES";
    const title = document.createElement("h4");
    title.textContent = task.title;
    titleWrap.append(type, title);
    const status = document.createElement("span");
    status.className = "job-task-status";
    status.textContent = "Incidencia abierta";
    top.append(titleWrap, status);

    const description = document.createElement("p");
    description.textContent = task.description;
    const progressMeta = document.createElement("div");
    progressMeta.className = "job-task-progress-meta";
    const progressLabel = document.createElement("span");
    progressLabel.textContent = "Trabajo comunitario";
    const progressCount = document.createElement("strong");
    progressCount.textContent = task.completedWork + " / " + task.requiredWork + " unidades de trabajo";
    progressMeta.append(progressLabel, progressCount);

    const track = document.createElement("div");
    track.className = "job-task-progress";
    const fill = document.createElement("div");
    fill.style.width = Math.max(0, Math.min(100, task.progressPercent || 0)) + "%";
    track.append(fill);

    const bottom = document.createElement("div");
    bottom.className = "job-task-bottom";
    const reason = document.createElement("small");
    reason.textContent = task.reason;
    const action = document.createElement("button");
    action.type = "button";
    action.className = "job-task-action";
    action.disabled = !task.canContribute;
    action.textContent = task.canContribute ? "Aportar " + (task.workPoints || 1) + " punto(s)" : "No disponible";
    if (task.canContribute) {
      action.addEventListener("click", () => contributeToServiceTask(task.id, action));
    }
    bottom.append(reason, action);
    card.append(top, description, progressMeta, track, bottom);
    list.append(card);
  });
}

async function performPreventiveMaintenance(button) {
  button.disabled = true;
  const feedback = $("#job-task-feedback");
  feedback.style.color = "var(--muted)";
  feedback.textContent = "Revisando y reforzando la infraestructura local...";
  try {
    const result = await api("/api/jobs/maintenance", { method: "POST" });
    await Promise.allSettled([loadJobs(), loadServices()]);
    feedback.style.color = "var(--mint)";
    const isElectric = result.serviceType === "electricity";
    feedback.textContent = "Mantenimiento completado: +" + result.workPoints
      + " puntos · +" + result.localBoostPercent + "% en los equipos locales"
      + (isElectric
        ? " · salud de red " + result.gridHealthPercent + "%"
        : " · antena " + result.towerHealthPercent + "% · fibra " + result.backhaulHealthPercent + "%")
      + ". El efecto ya es compartido por la localidad.";
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message || "No se pudo completar el mantenimiento.";
    await loadJobs();
    button.disabled = false;
  }
}

async function contributeToServiceTask(incidentId, button) {
  button.disabled = true;
  $("#job-task-feedback").style.color = "var(--muted)";
  $("#job-task-feedback").textContent = "Registrando tu aportación...";
  try {
    const result = await api("/api/jobs/tasks/" + encodeURIComponent(incidentId) + "/work", {
      method: "POST"
    });
    await Promise.allSettled([loadJobs(), loadServices()]);
    $("#job-task-feedback").style.color = "var(--mint)";
    $("#job-task-feedback").textContent = result.resolved
      ? "¡Reparación completada! El servicio ha sido restablecido para todos los ciudadanos de la localidad."
      : "Aportación registrada: +" + (result.workPoints || 1) + " · " + result.completedWork + " de " + result.requiredWork + " unidades. Finaliza el turno y comienza otro para volver a ayudar.";
  } catch (error) {
    $("#job-task-feedback").style.color = "var(--danger)";
    $("#job-task-feedback").textContent = error.message || "No se pudo registrar tu aportación.";
    button.disabled = false;
  }
}

function renderJobTalents() {
  const panel = $("#job-talent-panel");
  const progress = jobState?.jobProgress;
  panel.classList.toggle("hidden", !progress);
  const list = $("#job-talent-list");
  list.replaceChildren();
  if (!progress) {
    $("#job-talent-feedback").textContent = "";
    return;
  }

  $("#job-talent-title").textContent = progress.title;
  $("#job-talent-description").textContent = progress.description;
  $("#job-talent-level").textContent = "Nivel " + progress.level;
  const percent = Math.max(0, Math.min(100,
    Math.round((progress.xpIntoLevel / Math.max(1, progress.xpForNextLevel)) * 100)
  ));
  $("#job-talent-xp-bar").style.width = percent + "%";
  $("#job-talent-progress").textContent = progress.xpIntoLevel + " / " + progress.xpForNextLevel + " XP para el siguiente nivel";
  $("#job-talent-points").textContent = progress.talentPoints + (progress.talentPoints === 1 ? " punto de talento" : " puntos de talento");

  (progress.talents || []).forEach((talent) => {
    const card = document.createElement("article");
    card.className = "job-talent-card";
    const copy = document.createElement("div");
    copy.className = "job-talent-copy";
    const title = document.createElement("div");
    title.className = "job-talent-title-row";
    const name = document.createElement("strong");
    name.textContent = talent.name;
    const rank = document.createElement("span");
    rank.className = "job-talent-rank";
    rank.textContent = "Rango " + talent.rank + " / " + talent.maxRank;
    title.append(name, rank);
    const description = document.createElement("p");
    description.textContent = talent.description;
    copy.append(title, description);
    const action = document.createElement("button");
    action.type = "button";
    action.className = "job-talent-upgrade";
    action.disabled = !talent.canUpgrade;
    action.textContent = talent.implemented === false
      ? "Próximamente"
      : talent.rank >= talent.maxRank
        ? "Máximo"
        : !talent.prerequisiteMet
          ? "Talento bloqueado"
        : progress.talentPoints < talent.pointCost
          ? "Necesitas " + talent.pointCost + " punto(s)"
          : "Mejorar · " + talent.pointCost + " punto(s)";
    if (talent.canUpgrade) {
      action.addEventListener("click", () => upgradeJobTalent(talent.id, action));
    }
    card.append(copy, action);
    list.append(card);
  });
}

async function upgradeJobTalent(talentId, button) {
  button.disabled = true;
  $("#job-talent-feedback").style.color = "var(--muted)";
  $("#job-talent-feedback").textContent = "Aplicando mejora...";
  try {
    const result = await api("/api/jobs/talents/" + encodeURIComponent(talentId) + "/upgrade", {
      method: "POST"
    });
    jobState.jobProgress = result.jobProgress;
    renderJobTalents();
    $("#job-talent-feedback").style.color = "var(--mint)";
    $("#job-talent-feedback").textContent = "Talento mejorado. Tu especialización se ha guardado.";
  } catch (error) {
    $("#job-talent-feedback").style.color = "var(--danger)";
    $("#job-talent-feedback").textContent = error.message || "No se pudo mejorar el talento.";
    button.disabled = false;
  }
}

function renderJobs() {
  if (!jobState) return;
  const employment = jobState.employment;
  const pendingApplication = (jobState.applications || []).some((application) => application.status === "pending");

  $("#employment-status-title").textContent = employment
    ? employment.jobTitle + " · " + employment.companyName
    : pendingApplication ? "Solicitud en revisión" : "Sin empleo activo";
  const activeShift = jobState.activeShift;
  $("#employment-status-description").textContent = employment
    ? "Alta: " + new Date(employment.hiredAt).toLocaleDateString("es-ES") +
      " · Salario de referencia: " + formatCUP(employment.salaryCentsMonthly) + " al mes."
    : pendingApplication
      ? "La administración debe revisar tu solicitud. No envíes otra mientras siga pendiente."
      : "Explora las empresas públicas y presenta una solicitud para empezar.";

  $("#work-shift-control").classList.toggle("hidden", !employment);
  $("#quit-employment").classList.toggle("hidden", !employment || Boolean(activeShift));
  const shiftButton = $("#work-shift-action");
  if (employment && activeShift) {
    const elapsed = Math.max(0, activeShift.elapsedSeconds || 0);
    const minutes = Math.floor(elapsed / 60);
    const seconds = elapsed % 60;
    $("#work-shift-state").textContent = "Turno en curso";
    $("#work-shift-timer").textContent = minutes + ":" + String(seconds).padStart(2, "0");
    shiftButton.textContent = elapsed < 60 ? "Completa un minuto" : "Finalizar turno";
    shiftButton.disabled = elapsed < 60;
  } else if (employment) {
    $("#work-shift-state").textContent = "Turno no iniciado";
    $("#work-shift-timer").textContent = jobState.canStartShift ? "Listo para iniciar" : "Fuera del centro";
    shiftButton.textContent = "Comenzar turno";
    shiftButton.disabled = !jobState.canStartShift;
  } else {
    $("#work-shift-state").textContent = "Sin empleo";
    $("#work-shift-timer").textContent = "—";
    shiftButton.textContent = "Comenzar turno";
    shiftButton.disabled = true;
  }

  renderJobTalents();

  const companies = $("#job-company-list");
  companies.replaceChildren();
  jobState.companies.forEach((company) => {
    const card = document.createElement("section");
    card.className = "job-company-card";
    const header = document.createElement("div");
    header.className = "job-company-header";
    const title = document.createElement("div");
    const sector = document.createElement("span");
    sector.className = "eyebrow";
    sector.textContent = company.sector;
    const name = document.createElement("h3");
    name.textContent = company.name;
    const description = document.createElement("p");
    description.textContent = company.description;
    title.append(sector, name, description);
    header.append(title);
    const location = document.createElement("span");
    location.className = "job-company-location";
    location.textContent = company.location;
    header.append(location);
    card.append(header);

    const impact = document.createElement("p");
    impact.className = "job-service-impact";
    impact.textContent = company.serviceImpact;
    card.append(impact);

    company.jobs.forEach((job) => {
      const offer = document.createElement("article");
      offer.className = "job-offer-card";
      const top = document.createElement("div");
      top.className = "job-offer-top";
      const jobTitle = document.createElement("h4");
      jobTitle.textContent = job.title;
      const slots = document.createElement("span");
      slots.className = "job-slots" + (job.availableSlots > 0 ? "" : " full");
      slots.textContent = job.availableSlots > 0 ? job.availableSlots + " plazas" : "Sin plazas";
      top.append(jobTitle, slots);

      const jobDescription = document.createElement("p");
      jobDescription.textContent = job.description;
      const details = document.createElement("div");
      details.className = "job-offer-details";
      const salary = document.createElement("span");
      salary.textContent = formatCUP(job.salaryCentsMonthly) + " / mes · referencia";
      const schedule = document.createElement("span");
      schedule.textContent = job.schedule;
      details.append(salary, schedule);

      const requirements = document.createElement("ul");
      requirements.className = "job-requirements";
      job.requirements.forEach((requirement) => {
        const item = document.createElement("li");
        item.textContent = requirement;
        requirements.append(item);
      });

      const application = (jobState.applications || []).find((entry) => entry.jobId === job.id && entry.status === "pending");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "job-apply-button";
      button.disabled = Boolean(employment) || pendingApplication || job.availableSlots <= 0;
      button.textContent = employment
        ? "Ya tienes empleo"
        : application ? "Solicitud pendiente"
          : job.availableSlots <= 0 ? "Sin plazas disponibles" : "Solicitar empleo";
      if (!button.disabled) {
        button.addEventListener("click", () => submitJobApplication(job.id, company.name, job.title));
      }
      offer.append(top, jobDescription, details, requirements, button);
      card.append(offer);
    });
    companies.append(card);
  });

  const applications = $("#job-application-list");
  applications.replaceChildren();
  if (!jobState.applications?.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "Todavía no has solicitado ningún empleo.";
    applications.append(empty);
  } else {
    jobState.applications.forEach((application) => {
      const row = document.createElement("article");
      row.className = "job-application-row";
      const description = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = application.jobTitle;
      const company = document.createElement("small");
      company.textContent = application.companyName + " · " + new Date(application.appliedAt).toLocaleDateString("es-ES");
      description.append(title, company);
      const status = document.createElement("span");
      status.className = "job-application-status " + application.status;
      status.textContent = application.status === "pending"
        ? "En revisión"
        : application.status === "approved" ? "Aprobada"
          : application.status === "rejected" ? "No aprobada" : "Retirada";
      row.append(description, status);
      if (application.reviewNote) {
        const note = document.createElement("p");
        note.className = "job-review-note";
        note.textContent = application.reviewNote;
        row.append(note);
      }
      applications.append(row);
    });
  }
}

async function submitJobApplication(jobId, companyName, jobTitle) {
  const button = $("#job-company-list").querySelector("button:focus");
  if (button) button.disabled = true;
  try {
    const result = await api("/api/jobs/apply", {
      method: "POST",
      body: JSON.stringify({ jobId, message: "" })
    });
    $("#employment-status-description").textContent = "Solicitud enviada para " + jobTitle + " en " + companyName + ".";
    await loadJobs();
  } catch (error) {
    $("#employment-status-description").textContent = error.message || "No se pudo enviar la solicitud.";
    if (button) button.disabled = false;
  }
}

$("#refresh-jobs").addEventListener("click", loadJobs);

$("#preventive-maintenance-button").addEventListener("click", () =>
  performPreventiveMaintenance($("#preventive-maintenance-button"))
);

$("#work-shift-action").addEventListener("click", async () => {
  const button = $("#work-shift-action");
  const endingShift = Boolean(jobState?.activeShift);
  button.disabled = true;
  try {
    if (endingShift) {
      const result = await api("/api/jobs/shift/end", { method: "POST" });
      await Promise.allSettled([loadJobs(), loadEconomy()]);
      const progression = result.progressionAward || {};
      $("#employment-status-description").textContent =
        "Turno completado: " + result.creditedHours + " hora(s). Nómina: " + formatCUP(result.paidCents) +
        ". Progreso: +" + (progression.experienceGained || 0) + " XP" +
        (progression.talentPointsGained ? " · +" + progression.talentPointsGained + " punto(s) de talento." : ".");
    } else {
      await api("/api/jobs/shift/start", { method: "POST" });
      await loadJobs();
      $("#employment-status-description").textContent =
        "Tu turno ha comenzado. Cada minuto representa una hora de trabajo en esta versión de prueba.";
    }
  } catch (error) {
    $("#employment-status-description").textContent = error.message || "No se pudo actualizar el turno.";
    button.disabled = false;
  }
});

$("#quit-employment").addEventListener("click", async () => {
  const button = $("#quit-employment");
  button.disabled = true;
  try {
    await api("/api/jobs/quit", { method: "POST" });
    await loadJobs();
  } catch (error) {
    $("#employment-status-description").textContent = error.message || "No se pudo completar la renuncia.";
  } finally {
    button.disabled = false;
  }
});

let pendingInventoryKey = null;

function renderInventoryRecipients() {
  const select = $("#inventory-recipient");
  if (!select) return;
  const previous = select.value;
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = contacts.length ? "Selecciona un contacto" : "Agrega primero un contacto";
  select.append(placeholder);

  contacts.forEach((contact) => {
    const option = document.createElement("option");
    option.value = contact.id;
    option.textContent = contact.displayName + (contact.online ? " · En línea" : "");
    select.append(option);
  });
  if (contacts.some((contact) => contact.id === previous)) select.value = previous;
}

function renderInventory() {
  const container = $("#inventory-items");
  const query = $("#inventory-search").value.trim().toLocaleLowerCase("es");
  const category = $("#inventory-category").value;
  const visible = inventoryItems.filter((item) =>
    (category === "all" || item.category === category) &&
    item.name.toLocaleLowerCase("es").includes(query)
  );

  $("#inventory-item-count").textContent = String(inventoryItems.length);
  $("#inventory-total-count").textContent = String(
    inventoryItems.reduce((sum, item) => sum + item.quantity, 0)
  );
  container.replaceChildren();

  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = inventoryItems.length
      ? "No hay objetos en esta categoría o búsqueda."
      : "Tu inventario está vacío. Los objetos que consigas aparecerán aquí.";
    container.append(empty);
  } else {
    visible.forEach((item) => {
      const card = document.createElement("article");
      card.className = "inventory-item-card";
      const top = document.createElement("div");
      top.className = "inventory-item-top";
      const icon = document.createElement("span");
      icon.className = "inventory-item-icon " + item.category;
      icon.textContent = item.icon;
      const count = document.createElement("span");
      count.className = "inventory-item-quantity";
      count.textContent = "×" + item.quantity;
      top.append(icon, count);
      const name = document.createElement("strong");
      name.textContent = item.name;
      const description = document.createElement("p");
      description.textContent = item.description;
      const footer = document.createElement("div");
      footer.className = "inventory-item-footer";
      const categoryLabel = document.createElement("small");
      categoryLabel.textContent = item.category;
      const action = document.createElement("button");
      action.type = "button";
      action.className = "inventory-select-button";
      action.textContent = item.transferable ? "Entregar" : "Personal";
      action.disabled = !item.transferable;
      if (item.transferable) {
        action.addEventListener("click", () => {
          $("#inventory-transfer-item").value = item.id;
          updateInventoryTransferLimit();
          $("#inventory-recipient").focus();
          $("#inventory-transfer-form").scrollIntoView({ behavior: "smooth", block: "center" });
        });
      }
      footer.append(categoryLabel, action);
      card.append(top, name, description, footer);
      container.append(card);
    });
  }

  const itemSelect = $("#inventory-transfer-item");
  const previousItem = itemSelect.value;
  itemSelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Selecciona un objeto";
  itemSelect.append(placeholder);
  inventoryItems.filter((item) => item.transferable).forEach((item) => {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.name + " · " + item.quantity + " disponibles";
    itemSelect.append(option);
  });
  if (inventoryItems.some((item) => item.id === previousItem && item.transferable)) {
    itemSelect.value = previousItem;
  }
  updateInventoryTransferLimit();
}

function updateInventoryTransferLimit() {
  const item = inventoryItems.find((entry) => entry.id === $("#inventory-transfer-item").value);
  const input = $("#inventory-transfer-quantity");
  input.max = String(item?.quantity ?? 1);
  if (!item) {
    input.value = "1";
    return;
  }
  if (Number(input.value) > item.quantity) input.value = String(item.quantity);
}

async function loadInventory() {
  try {
    const data = await api("/api/inventory");
    inventoryItems = data.items || [];
    inventoryLoaded = true;
    renderInventory();
    $("#inventory-note").textContent = "Inventario sincronizado con el servidor. Las entregas se registran y no pueden duplicarse al repetir una solicitud.";
  } catch (error) {
    $("#inventory-note").textContent = error.message || "No se pudo consultar el inventario.";
    const container = $("#inventory-items");
    container.replaceChildren();
    const message = document.createElement("p");
    message.className = "presence-empty";
    message.textContent = error.message || "Inventario no disponible.";
    container.append(message);
  }
}

$("#inventory-search").addEventListener("input", renderInventory);
$("#inventory-category").addEventListener("change", renderInventory);
$("#refresh-inventory").addEventListener("click", loadInventory);
$("#inventory-transfer-item").addEventListener("change", updateInventoryTransferLimit);

$("#inventory-transfer-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const recipientId = $("#inventory-recipient").value;
  const itemId = $("#inventory-transfer-item").value;
  const quantity = Number($("#inventory-transfer-quantity").value);
  const item = inventoryItems.find((entry) => entry.id === itemId);
  if (!recipientId || !item || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > item.quantity) {
    $("#inventory-feedback").textContent = "Selecciona destinatario, objeto y una cantidad disponible.";
    return;
  }

  const button = $("#inventory-transfer-submit");
  button.disabled = true;
  $("#inventory-feedback").style.color = "var(--danger)";
  $("#inventory-feedback").textContent = "Procesando entrega...";
  pendingInventoryKey ||= (crypto.randomUUID?.() || ("item-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  try {
    const result = await api("/api/inventory/transfer", {
      method: "POST",
      body: JSON.stringify({
        recipientId,
        itemId,
        quantity,
        note: $("#inventory-transfer-note").value,
        idempotencyKey: pendingInventoryKey
      })
    });
    pendingInventoryKey = null;
    $("#inventory-feedback").style.color = "var(--mint)";
    $("#inventory-feedback").textContent = result.replayed
      ? "Esta entrega ya estaba registrada. No se repitió."
      : "Objetos entregados correctamente.";
    $("#inventory-transfer-note").value = "";
    await loadInventory();
  } catch (error) {
    $("#inventory-feedback").textContent = error.message || "No se pudo completar la entrega.";
    if (!(error instanceof TypeError)) pendingInventoryKey = null;
    await loadInventory();
  } finally {
    button.disabled = false;
  }
});

const BUSINESS_ROLE_LABELS = {
  owner: "Propietario",
  manager: "Encargado",
  cashier: "Cajero",
  worker: "Trabajador"
};

const BUSINESS_SECTOR_LABELS = {
  commerce: "Comercio",
  services: "Servicios",
  production: "Producción"
};

function renderBusinessContacts() {
  const select = $("#business-invite-contact");
  if (!select) return;
  const previous = select.value;
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = contacts.length ? "Selecciona un contacto" : "Agrega primero un contacto";
  select.append(placeholder);

  contacts.filter((contact) => !contact.blockedByYou && !contact.blockedYou).forEach((contact) => {
    const option = document.createElement("option");
    option.value = contact.id;
    option.textContent = contact.displayName + (contact.online ? " · En línea" : "");
    select.append(option);
  });
  if (contacts.some((contact) => contact.id === previous && !contact.blockedByYou && !contact.blockedYou)) {
    select.value = previous;
  }
}

function businessApplicationStatus(status) {
  return status === "pending" ? "En revisión"
    : status === "approved" ? "Aprobada"
      : status === "rejected" ? "No aprobada" : "Retirada";
}

function renderBusinessApplications() {
  const container = $("#business-application-list");
  container.replaceChildren();
  const applications = businessState?.applications || [];
  if (!applications.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "Todavía no has solicitado una licencia de negocio.";
    container.append(empty);
    return;
  }

  for (const application of applications) {
    const row = document.createElement("article");
    row.className = "business-application-row";
    const info = document.createElement("div");
    info.className = "business-application-info";
    const copy = document.createElement("div");
    copy.className = "business-application-copy";
    const title = document.createElement("strong");
    title.textContent = application.businessName;
    const detail = document.createElement("small");
    const typeLabel = application.type === "digital" ? "Digital" : "Local físico";
    detail.textContent = typeLabel + " · " + (BUSINESS_SECTOR_LABELS[application.sector] || application.sector)
      + " · " + new Date(application.appliedAt).toLocaleDateString("es-ES");
    copy.append(title, detail);
    info.append(copy);
    const status = document.createElement("span");
    status.className = "business-application-status " + application.status;
    status.textContent = businessApplicationStatus(application.status);
    row.append(info, status);
    if (application.reviewNote) {
      const note = document.createElement("small");
      note.className = "job-review-note";
      note.textContent = application.reviewNote;
      row.append(note);
    }
    container.append(row);
  }
}

function renderBusinessMembers(business) {
  const list = $("#business-member-list");
  list.replaceChildren();
  const members = business.members || [];
  $("#business-member-count").textContent = business.permissions?.manageStaff
    ? members.length + (members.length === 1 ? " integrante" : " integrantes")
    : BUSINESS_ROLE_LABELS[business.role] || "Integrante";

  if (!business.permissions?.manageStaff) {
    const note = document.createElement("p");
    note.className = "presence-empty";
    note.textContent = "La lista completa del personal solo está disponible para el propietario.";
    list.append(note);
    return;
  }
  if (!members.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "Eres la única persona en tu negocio. Invita a otro ciudadano para formar el equipo.";
    list.append(empty);
    return;
  }

  members.forEach((member) => {
    const row = document.createElement("article");
    row.className = "business-member-card";
    const info = document.createElement("div");
    info.className = "business-member-info";
    const avatar = document.createElement("span");
    avatar.className = "presence-avatar";
    avatar.textContent = initials(member.displayName);
    const copy = document.createElement("div");
    copy.className = "business-member-copy";
    const name = document.createElement("strong");
    name.textContent = member.displayName;
    const joined = document.createElement("small");
    joined.textContent = member.role === "owner" ? "Titular del negocio" : "Incorporado " + new Date(member.joinedAt).toLocaleDateString("es-ES");
    copy.append(name, joined);
    info.append(avatar, copy);
    const role = document.createElement("span");
    role.className = "business-role-tag";
    role.textContent = BUSINESS_ROLE_LABELS[member.role] || member.role;
    row.append(info, role);
    if (member.role !== "owner") {
      const controls = document.createElement("div");
      controls.className = "business-member-actions";

      const roleSelect = document.createElement("select");
      roleSelect.className = "business-role-select";
      for (const [value, label] of [["worker", "Trabajador"], ["cashier", "Cajero"], ["manager", "Encargado"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        roleSelect.append(option);
      }
      roleSelect.value = member.role;

      const saveRole = document.createElement("button");
      saveRole.type = "button";
      saveRole.className = "business-role-save";
      saveRole.textContent = "Guardar";
      saveRole.addEventListener("click", () =>
        changeBusinessMemberRole(business.id, member.characterId, roleSelect.value, saveRole)
      );

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "business-remove-button";
      remove.textContent = "Retirar";
      remove.addEventListener("click", () => removeBusinessMember(business.id, member.characterId, remove));
      controls.append(roleSelect, saveRole, remove);
      row.append(controls);
    }
    list.append(row);
  });
}

async function changeBusinessMemberRole(businessId, memberId, role, button) {
  button.disabled = true;
  try {
    await api("/api/businesses/" + encodeURIComponent(businessId) + "/members/" + encodeURIComponent(memberId) + "/role", {
      method: "PATCH",
      body: JSON.stringify({ role })
    });
    $("#business-feedback").style.color = "var(--mint)";
    $("#business-feedback").textContent = "Rol del integrante actualizado.";
    await loadBusinesses();
  } catch (error) {
    $("#business-feedback").style.color = "var(--danger)";
    $("#business-feedback").textContent = error.message || "No se pudo cambiar el rol.";
    button.disabled = false;
  }
}

async function removeBusinessMember(businessId, memberId, button) {
  if (!window.confirm("¿Retirar a este ciudadano del equipo?")) return;
  button.disabled = true;
  try {
    await api("/api/businesses/" + encodeURIComponent(businessId) + "/members/" + encodeURIComponent(memberId), {
      method: "DELETE"
    });
    $("#business-feedback").style.color = "var(--mint)";
    $("#business-feedback").textContent = "El integrante fue retirado del negocio.";
    await loadBusinesses();
  } catch (error) {
    $("#business-feedback").style.color = "var(--danger)";
    $("#business-feedback").textContent = error.message || "No se pudo retirar al integrante.";
    button.disabled = false;
  }
}

function renderBusinessLedger(business) {
  const list = $("#business-ledger");
  list.replaceChildren();
  const transactions = business.transactions || [];
  const ownerView = Boolean(business.permissions?.manageFunds);
  $("#business-ledger-eyebrow").textContent = ownerView ? "CONTABILIDAD" : "PUNTO DE VENTA";
  $("#business-ledger-title").textContent = ownerView ? "Movimientos de caja" : "Mis ventas recientes";

  if (!transactions.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = ownerView
      ? "La caja todavía no tiene movimientos. Puedes aportar capital para iniciar la actividad."
      : "Todavía no has procesado ventas desde este negocio.";
    list.append(empty);
    return;
  }

  transactions.forEach((transaction) => {
    const row = document.createElement("article");
    row.className = "business-ledger-row";
    const info = document.createElement("div");
    info.className = "business-ledger-info";
    const copy = document.createElement("div");
    copy.className = "business-ledger-copy";
    const title = document.createElement("strong");
    title.textContent = transaction.kind === "capital_contribution" ? "Aporte de capital"
      : transaction.kind === "expense" ? "Gasto de empresa"
        : ownerView ? "Venta registrada" : "Venta POS procesada";
    const detail = document.createElement("small");
    detail.textContent = (transaction.note || "Movimiento empresarial") + " · "
      + new Date(transaction.createdAt).toLocaleString("es-ES");
    copy.append(title, detail);
    info.append(copy);
    const amount = document.createElement("span");
    const debit = transaction.kind === "expense";
    amount.className = "business-ledger-amount" + (debit ? " debit" : "");
    amount.textContent = (debit ? "−" : "+") + formatCUP(transaction.amountCents);
    row.append(info, amount);
    list.append(row);
  });
}

function renderBusinessInvitations() {
  const list = $("#business-invitation-list");
  list.replaceChildren();
  const invitations = businessState?.invitations || [];
  if (!invitations.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "No tienes invitaciones empresariales pendientes.";
    list.append(empty);
    return;
  }

  invitations.forEach((invitation) => {
    const row = document.createElement("article");
    row.className = "business-invitation-card";
    const info = document.createElement("div");
    info.className = "business-invitation-info";
    const avatar = document.createElement("span");
    avatar.className = "presence-avatar";
    avatar.textContent = initials(invitation.businessName);
    const copy = document.createElement("div");
    copy.className = "business-invitation-copy";
    const name = document.createElement("strong");
    name.textContent = invitation.businessName;
    const detail = document.createElement("small");
    detail.textContent = invitation.inviterName + " te invita como " + (BUSINESS_ROLE_LABELS[invitation.role] || invitation.role) + ".";
    copy.append(name, detail);
    info.append(avatar, copy);
    const actions = document.createElement("div");
    actions.className = "business-invitation-actions";
    for (const [decision, label] of [["accept", "Aceptar"], ["decline", "Rechazar"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = decision === "decline" ? "decline" : "";
      button.textContent = label;
      button.addEventListener("click", () => respondBusinessInvitation(invitation.id, decision, button));
      actions.append(button);
    }
    row.append(info, actions);
    list.append(row);
  });
}

function renderBusinesses() {
  if (!businessState) return;
  renderBusinessApplications();
  renderBusinessInvitations();

  const activeBusiness = (businessState.businesses || []).find((business) => business.status === "active");
  const applicationPending = (businessState.applications || []).some((application) => application.status === "pending");
  $("#business-application-panel").classList.toggle("hidden", Boolean(activeBusiness));
  $("#business-apply").disabled = Boolean(activeBusiness) || applicationPending;
  $("#business-apply").textContent = applicationPending ? "Solicitud en revisión" : "Enviar solicitud";
  $("#business-dashboard").classList.toggle("hidden", !activeBusiness);
  if (!activeBusiness) return;

  $("#business-dashboard-name").textContent = activeBusiness.name;
  $("#business-sector-label").textContent = BUSINESS_SECTOR_LABELS[activeBusiness.sector] || activeBusiness.sector;
  const typeLabel = activeBusiness.type === "digital" ? "Negocio digital" : "Local físico";
  const province = worldCatalog.find((item) => item.id === activeBusiness.provinceId);
  const locality = province?.localities.find((item) => item.id === activeBusiness.localityId);
  $("#business-dashboard-meta").textContent = typeLabel + " · " + (locality?.name || activeBusiness.localityId)
    + " · " + (province?.name || activeBusiness.provinceId);
  $("#business-role-tag").textContent = BUSINESS_ROLE_LABELS[activeBusiness.role] || activeBusiness.role;
  $("#business-balance").textContent = formatCUP(activeBusiness.balanceCents);
  const permissions = activeBusiness.permissions || {};
  const hasBusinessTools = Boolean(permissions.manageFunds || permissions.manageStaff || permissions.manageStock);
  $("#business-owner-tools").classList.toggle("hidden", !hasBusinessTools);
  $("#business-capital-tool").classList.toggle("hidden", !permissions.manageFunds);
  $("#business-expense-tool").classList.toggle("hidden", !permissions.manageFunds);
  $("#business-invite-tool").classList.toggle("hidden", !permissions.manageStaff);
  $("#business-inventory-tool").classList.toggle("hidden", !permissions.manageStock || activeBusiness.type !== "local");
  $("#business-pos-tool").classList.toggle("hidden", !permissions.sellProducts || activeBusiness.type !== "local");
  renderBusinessContacts();
  renderBusinessMembers(activeBusiness);
  renderBusinessLedger(activeBusiness);
  renderBusinessStock(activeBusiness);
  renderBusinessAutomation(activeBusiness);
  renderBusinessPos(activeBusiness);
}

function renderBusinessAutomation(business) {
  const permissions = business.permissions || {};
  const automation = business.automation || {};
  const canManageAutomation = Boolean(permissions.manageStock);
  const canPurchaseStock = Boolean(permissions.purchaseStock);
  const panel = $("#business-automation-tool");
  panel.classList.toggle("hidden", business.type !== "local" || (!canManageAutomation && !canPurchaseStock));

  const metrics = $("#business-automation-metrics");
  metrics.replaceChildren();
  const metricValues = [
    ["Unidades vendidas · últimas 24 h", String(automation.automatedUnitsLast24Hours || 0)],
    ["Ingresos automáticos · últimas 24 h", formatCUP(automation.automatedRevenueLast24HoursCents || 0)],
    ["Descuento mayorista del equipo", (automation.procurementDiscountPercent || 0) + " %"],
    ["Máximo por pedido manual", (automation.manualOrderMaxQuantity || 100) + " unidades"]
  ];
  metricValues.forEach(([label, value]) => {
    const item = document.createElement("div");
    const caption = document.createElement("span");
    caption.textContent = label;
    const number = document.createElement("strong");
    number.textContent = value;
    item.append(caption, number);
    metrics.append(item);
  });

  const settingsForm = $("#business-automation-form");
  settingsForm.classList.toggle("hidden", !canManageAutomation);
  if (canManageAutomation) {
    const isNewBusinessForm = settingsForm.dataset.businessId !== business.id;
    if (isNewBusinessForm) {
      $("#business-auto-sales-enabled").checked = Boolean(automation.autoSalesEnabled);
      $("#business-auto-restock-enabled").checked = Boolean(automation.autoRestockEnabled);
      $("#business-restock-threshold").value = String(automation.restockThreshold || 3);
      $("#business-restock-quantity").value = String(automation.restockQuantity || 8);
      settingsForm.dataset.businessId = business.id;
    }
    const autoRestock = $("#business-auto-restock-enabled");
    autoRestock.disabled = !automation.autoRestockAvailable && !automation.autoRestockEnabled;
    $("#business-auto-restock-help").textContent = automation.autoRestockAvailable
      ? "Talento de almacenero detectado en el equipo. La reposición automática está desbloqueada."
      : automation.autoRestockEnabled
        ? "No se detecta un almacenero cualificado. La reposición no avanzará hasta que vuelva a estar disponible."
        : "Para desbloquear la reposición automática, un integrante debe trabajar como almacenero y mejorar el talento «Reposición automática».";
    $("#business-automation-submit").disabled = false;
  }

  const supplierForm = $("#business-supplier-order-form");
  supplierForm.classList.toggle("hidden", !canPurchaseStock);
  if (canPurchaseStock) {
    const select = $("#business-supplier-product");
    const products = business.supplierCatalog || [];
    const productSignature = products.map((product) => product.itemId + ":" + product.suggestedRetailPriceCents).join("|");
    if (select.dataset.productSignature !== productSignature) {
      const previous = select.value;
      select.replaceChildren();
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = products.length ? "Selecciona un producto configurado" : "Configura primero un producto";
      select.append(placeholder);
      products.forEach((product) => {
        const option = document.createElement("option");
        option.value = product.itemId;
        option.textContent = product.name + " · coste mayorista aprox. " + formatCUP(product.estimatedWholesaleUnitCostCents);
        select.append(option);
      });
      if (products.some((product) => product.itemId === previous)) select.value = previous;
      select.dataset.productSignature = productSignature;
    }
    const maximumOrderQuantity = automation.manualOrderMaxQuantity || 100;
    const orderQuantity = $("#business-supplier-quantity");
    orderQuantity.max = String(maximumOrderQuantity);
    if (Number(orderQuantity.value) > maximumOrderQuantity) {
      orderQuantity.value = String(maximumOrderQuantity);
    }
    $("#business-supplier-order-submit").disabled = !(business.products || []).length;
  }
}

function renderBusinessPos(business) {
  const customerSelect = $("#business-pos-customer");
  const productSelect = $("#business-pos-product");
  const previousCustomer = customerSelect.value;
  const previousProduct = productSelect.value;
  customerSelect.replaceChildren();
  productSelect.replaceChildren();

  const customerPlaceholder = document.createElement("option");
  customerPlaceholder.value = "";
  customerPlaceholder.textContent = "Selecciona un contacto conectado en tu localidad";
  customerSelect.append(customerPlaceholder);

  const localPlayerIds = new Set(
    lastPresenceData?.scope === "locality"
      ? (lastPresenceData.players || []).map((player) => player.id)
      : []
  );
  const buyers = lastPresenceData?.scope === "locality"
    ? contacts.filter((contact) =>
        contact.online
        && !contact.blockedByYou
        && !contact.blockedYou
        && localPlayerIds.has(contact.id)
      )
    : [];
  for (const contact of buyers) {
    const option = document.createElement("option");
    option.value = contact.id;
    option.textContent = contact.displayName + " · En línea";
    customerSelect.append(option);
  }
  if (buyers.some((contact) => contact.id === previousCustomer)) {
    customerSelect.value = previousCustomer;
  }

  const productPlaceholder = document.createElement("option");
  productPlaceholder.value = "";
  productPlaceholder.textContent = "Selecciona un producto publicado";
  productSelect.append(productPlaceholder);
  const products = (business.products || []).filter((product) => product.listed && product.stock > 0);
  for (const product of products) {
    const option = document.createElement("option");
    option.value = product.itemId;
    option.textContent = product.name + " · " + formatCUP(product.unitPriceCents) + " · " + product.stock + " en stock";
    productSelect.append(option);
  }
  if (products.some((product) => product.itemId === previousProduct)) {
    productSelect.value = previousProduct;
  }
  updateBusinessPosQuantityLimit();
  $("#business-pos-submit").disabled = buyers.length === 0 || products.length === 0;
  $("#business-pos-feedback").textContent = buyers.length
    ? products.length ? "" : "Publica un producto con existencias para poder cobrar."
    : "Necesitas un contacto conectado en la misma localidad.";
  updateBusinessPosPreview();
}

function updateBusinessPosQuantityLimit() {
  const business = businessState?.businesses?.find((item) => item.permissions?.sellProducts && item.type === "local");
  const product = business?.products?.find((item) => item.itemId === $("#business-pos-product").value && item.listed);
  const quantity = $("#business-pos-quantity");
  const maximum = product ? Math.min(product.stackLimit, product.stock) : 1;
  quantity.max = String(Math.max(1, maximum));
  if (Number(quantity.value) > maximum) quantity.value = String(maximum);
  if (!product) quantity.value = "1";
}

function updateBusinessPosPreview() {
  const business = businessState?.businesses?.find((item) => item.permissions?.sellProducts && item.type === "local");
  const product = business?.products?.find((item) => item.itemId === $("#business-pos-product").value && item.listed);
  const quantity = Number($("#business-pos-quantity").value);
  if (!product || !Number.isSafeInteger(quantity) || quantity < 1) {
    $("#business-pos-total").textContent = formatCUP(0);
    $("#business-pos-total-note").textContent = "Selecciona cliente y producto";
    return;
  }
  const total = product.unitPriceCents * quantity;
  $("#business-pos-total").textContent = formatCUP(total);
  $("#business-pos-total-note").textContent = quantity + " × " + product.name + " · "
    + formatCUP(product.unitPriceCents) + " por unidad · "
    + ($("#business-pos-payment").value === "cash" ? "Efectivo" : "Cuenta bancaria");
}

$("#business-pos-product").addEventListener("change", updateBusinessPosQuantityLimit);
$("#business-pos-quantity").addEventListener("input", updateBusinessPosPreview);
$("#business-pos-payment").addEventListener("change", updateBusinessPosPreview);
$("#business-pos-customer").addEventListener("change", updateBusinessPosPreview);

$("#business-pos-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.sellProducts && item.type === "local");
  if (!business) return;

  const buyerCharacterId = $("#business-pos-customer").value;
  const itemId = $("#business-pos-product").value;
  const quantity = Number($("#business-pos-quantity").value);
  const paymentMethod = $("#business-pos-payment").value;
  const product = (business.products || []).find((item) => item.itemId === itemId && item.listed);
  const customer = contacts.find((item) => item.id === buyerCharacterId);
  if (!customer || !customer.online || customer.blockedByYou || customer.blockedYou) {
    $("#business-pos-feedback").textContent = "Selecciona un contacto conectado y autorizado.";
    return;
  }
  if (!product || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > Math.min(product.stackLimit, product.stock)) {
    $("#business-pos-feedback").textContent = "Selecciona un producto y una cantidad disponible.";
    return;
  }

  const keyIdentity = [business.id, buyerCharacterId, itemId, quantity, paymentMethod].join(":");
  let idempotencyKey = pendingBusinessPosKeys.get(keyIdentity);
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID?.()
      || ("business-pos-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    pendingBusinessPosKeys.set(keyIdentity, idempotencyKey);
  }

  const button = $("#business-pos-submit");
  button.disabled = true;
  $("#business-pos-feedback").style.color = "var(--muted)";
  $("#business-pos-feedback").textContent = "Procesando cobro...";
  try {
    const result = await api("/api/businesses/" + encodeURIComponent(business.id) + "/pos-sale", {
      method: "POST",
      body: JSON.stringify({
        buyerCharacterId,
        itemId,
        quantity,
        paymentMethod,
        idempotencyKey
      })
    });
    pendingBusinessPosKeys.delete(keyIdentity);
    $("#business-pos-feedback").style.color = "var(--mint)";
    $("#business-pos-feedback").textContent = result.replayed
      ? "Esta venta ya estaba registrada. No se volvió a cobrar."
      : "Venta completada a " + customer.displayName + " por " + formatCUP(result.totalPriceCents)
        + " (" + (paymentMethod === "cash" ? "efectivo" : "banco") + ").";
    $("#business-pos-quantity").value = "1";
    await Promise.allSettled([loadBusinesses(), loadMarket(), loadEconomy(), loadContacts()]);
  } catch (error) {
    $("#business-pos-feedback").style.color = "var(--danger)";
    $("#business-pos-feedback").textContent = error.message || "No se pudo completar la venta.";
    if (!(error instanceof TypeError)) pendingBusinessPosKeys.delete(keyIdentity);
  } finally {
    button.disabled = false;
  }
});

$("#business-automation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.status === "active" && item.type === "local");
  if (!business) return;
  const autoSalesEnabled = $("#business-auto-sales-enabled").checked;
  const autoRestockEnabled = $("#business-auto-restock-enabled").checked;
  const restockThreshold = Number($("#business-restock-threshold").value);
  const restockQuantity = Number($("#business-restock-quantity").value);
  if (!Number.isSafeInteger(restockThreshold) || restockThreshold < 1 || restockThreshold > 100
    || !Number.isSafeInteger(restockQuantity) || restockQuantity < 1 || restockQuantity > 100) {
    $("#business-automation-feedback").textContent = "Usa cantidades enteras entre 1 y 100.";
    return;
  }
  const button = $("#business-automation-submit");
  button.disabled = true;
  $("#business-automation-feedback").style.color = "var(--muted)";
  $("#business-automation-feedback").textContent = "Guardando reglas...";
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/automation", {
      method: "PATCH",
      body: JSON.stringify({ autoSalesEnabled, autoRestockEnabled, restockThreshold, restockQuantity })
    });
    $("#business-automation-feedback").style.color = "var(--mint)";
    $("#business-automation-feedback").textContent = "Automatización actualizada.";
    $("#business-automation-form").dataset.businessId = "";
    await loadBusinesses();
  } catch (error) {
    $("#business-automation-feedback").style.color = "var(--danger)";
    $("#business-automation-feedback").textContent = error.message || "No se pudo guardar la automatización.";
  } finally {
    button.disabled = false;
  }
});

let pendingSupplierOrderKey = null;
$("#business-supplier-order-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.status === "active" && item.type === "local");
  if (!business) return;
  const itemId = $("#business-supplier-product").value;
  const quantity = Number($("#business-supplier-quantity").value);
  const maximumOrderQuantity = business.automation?.manualOrderMaxQuantity || 100;
  if (!itemId || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > maximumOrderQuantity) {
    $("#business-supplier-order-feedback").textContent = "Selecciona un producto y una cantidad entre 1 y " + maximumOrderQuantity + ".";
    return;
  }
  pendingSupplierOrderKey ||= (crypto.randomUUID?.()
    || ("supplier-order-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  const button = $("#business-supplier-order-submit");
  button.disabled = true;
  $("#business-supplier-order-feedback").style.color = "var(--muted)";
  $("#business-supplier-order-feedback").textContent = "Procesando compra mayorista...";
  try {
    const result = await api("/api/businesses/" + encodeURIComponent(business.id) + "/supplier-order", {
      method: "POST",
      body: JSON.stringify({ itemId, quantity, idempotencyKey: pendingSupplierOrderKey })
    });
    pendingSupplierOrderKey = null;
    $("#business-supplier-order-feedback").style.color = "var(--mint)";
    $("#business-supplier-order-feedback").textContent = (result.replayed ? "Este pedido ya estaba registrado. " : "Pedido recibido. ")
      + "Coste: " + formatCUP(result.totalCostCents) + ". La mercancía ya está en el almacén.";
    $("#business-supplier-quantity").value = "1";
    await Promise.allSettled([loadBusinesses(), loadMarket(), loadEconomy()]);
  } catch (error) {
    $("#business-supplier-order-feedback").style.color = "var(--danger)";
    $("#business-supplier-order-feedback").textContent = error.message || "No se pudo completar la compra.";
    if (!(error instanceof TypeError)) pendingSupplierOrderKey = null;
  } finally {
    button.disabled = false;
  }
});

function renderBusinessStock(business) {
  const personalSelect = $("#business-stock-item");
  const productSelect = $("#business-product-item");
  const previousPersonal = personalSelect.value;
  const previousProduct = productSelect.value;
  personalSelect.replaceChildren();
  productSelect.replaceChildren();

  const personalPlaceholder = document.createElement("option");
  personalPlaceholder.value = "";
  personalPlaceholder.textContent = "Selecciona un objeto personal";
  personalSelect.append(personalPlaceholder);
  const ownItems = inventoryItems.filter((item) => item.quantity > 0 && item.category !== "documento");
  for (const item of ownItems) {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.name + " · " + item.quantity + " disponibles";
    personalSelect.append(option);
  }
  if (ownItems.some((item) => item.id === previousPersonal)) personalSelect.value = previousPersonal;
  updateBusinessStockDepositLimit();

  const businessItems = (business.inventory || []).filter((item) => item.category !== "documento");
  const productPlaceholder = document.createElement("option");
  productPlaceholder.value = "";
  productPlaceholder.textContent = businessItems.length ? "Selecciona un producto con existencias" : "Deposita un objeto primero";
  productSelect.append(productPlaceholder);
  for (const item of businessItems.filter((entry) => entry.quantity > 0)) {
    const option = document.createElement("option");
    option.value = item.itemId;
    option.textContent = item.name + " · " + item.quantity + " en stock";
    productSelect.append(option);
  }
  if (businessItems.some((item) => item.itemId === previousProduct && item.quantity > 0)) {
    productSelect.value = previousProduct;
  }

  const totalItems = businessItems.reduce((sum, item) => sum + item.quantity, 0);
  $("#business-stock-total").textContent = totalItems + (totalItems === 1 ? " objeto" : " objetos");
  const list = $("#business-stock-list");
  list.replaceChildren();
  if (!businessItems.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "Todavía no hay objetos depositados en la empresa. Transfiere artículos desde tu inventario personal.";
    list.append(empty);
    return;
  }

  const listings = new Map((business.products || []).map((product) => [product.itemId, product]));
  for (const item of businessItems) {
    const row = document.createElement("article");
    row.className = "business-stock-row";
    const icon = document.createElement("span");
    icon.className = "business-stock-icon";
    icon.textContent = item.icon || "▦";
    const copy = document.createElement("span");
    copy.className = "business-stock-copy";
    const name = document.createElement("strong");
    name.textContent = item.name;
    const product = listings.get(item.itemId);
    const detail = document.createElement("small");
    detail.textContent = item.quantity + " en almacén"
      + (product ? " · " + formatCUP(product.unitPriceCents) + (product.listed ? " · Publicado" : " · No publicado") : " · Sin precio de venta");
    copy.append(name, detail);
    row.append(icon, copy);
    if (product?.listed) {
      const unlist = document.createElement("button");
      unlist.type = "button";
      unlist.className = "business-unlist-button";
      unlist.textContent = "Retirar";
      unlist.addEventListener("click", () => unlistBusinessProduct(business.id, item.itemId, unlist));
      row.append(unlist);
    }
    list.append(row);
  }
}

function updateBusinessStockDepositLimit() {
  const item = inventoryItems.find((entry) => entry.id === $("#business-stock-item").value);
  const quantity = $("#business-stock-quantity");
  quantity.max = item ? String(item.quantity) : "1";
  if (item && Number(quantity.value) > item.quantity) quantity.value = String(item.quantity);
  if (!item) quantity.value = "1";
}

$("#business-stock-item").addEventListener("change", updateBusinessStockDepositLimit);

$("#business-stock-deposit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.manageStock && item.type === "local");
  if (!business) return;
  const itemId = $("#business-stock-item").value;
  const quantity = Number($("#business-stock-quantity").value);
  const personalItem = inventoryItems.find((item) => item.id === itemId);
  if (!personalItem || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > personalItem.quantity) {
    $("#business-stock-deposit-feedback").textContent = "Selecciona un objeto y una cantidad disponible.";
    return;
  }

  const button = $("#business-stock-deposit-submit");
  button.disabled = true;
  $("#business-stock-deposit-feedback").textContent = "Moviendo objetos a la empresa...";
  pendingBusinessStockKey ||= (crypto.randomUUID?.() || ("business-stock-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/inventory/deposit", {
      method: "POST",
      body: JSON.stringify({ itemId, quantity, idempotencyKey: pendingBusinessStockKey })
    });
    pendingBusinessStockKey = null;
    $("#business-stock-deposit-feedback").style.color = "var(--mint)";
    $("#business-stock-deposit-feedback").textContent = "Objetos depositados en el inventario empresarial.";
    await Promise.allSettled([loadInventory(), loadBusinesses()]);
  } catch (error) {
    $("#business-stock-deposit-feedback").style.color = "var(--danger)";
    $("#business-stock-deposit-feedback").textContent = error.message || "No se pudo depositar el inventario.";
    if (!(error instanceof TypeError)) pendingBusinessStockKey = null;
    await loadInventory();
  } finally {
    button.disabled = false;
  }
});

$("#business-product-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.manageStock && item.type === "local");
  if (!business) return;
  const itemId = $("#business-product-item").value;
  const amount = Number($("#business-product-price").value);
  const unitPriceCents = Math.round(amount * 100);
  if (!itemId || !Number.isFinite(amount) || !Number.isSafeInteger(unitPriceCents) || unitPriceCents < 1) {
    $("#business-product-feedback").textContent = "Selecciona un producto e introduce un precio válido.";
    return;
  }

  const button = $("#business-product-submit");
  button.disabled = true;
  $("#business-product-feedback").textContent = "Publicando producto...";
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/products", {
      method: "POST",
      body: JSON.stringify({ itemId, unitPriceCents, listed: true })
    });
    $("#business-product-feedback").style.color = "var(--mint)";
    $("#business-product-feedback").textContent = "Producto publicado en el mercado local.";
    $("#business-product-price").value = "";
    await loadBusinesses();
    await loadMarket();
  } catch (error) {
    $("#business-product-feedback").style.color = "var(--danger)";
    $("#business-product-feedback").textContent = error.message || "No se pudo publicar el producto.";
  } finally {
    button.disabled = false;
  }
});

async function unlistBusinessProduct(businessId, itemId, button) {
  button.disabled = true;
  try {
    await api("/api/businesses/" + encodeURIComponent(businessId) + "/products/" + encodeURIComponent(itemId), {
      method: "DELETE"
    });
    await Promise.allSettled([loadBusinesses(), loadMarket()]);
  } catch (error) {
    $("#business-feedback").style.color = "var(--danger)";
    $("#business-feedback").textContent = error.message || "No se pudo retirar el producto del mercado.";
    button.disabled = false;
  }
}

async function loadBusinesses() {
  try {
    if (!inventoryLoaded) await loadInventory();
    businessState = await api("/api/businesses");
    renderBusinesses();
    $("#business-feedback").textContent = "";
  } catch (error) {
    $("#business-feedback").textContent = error.message || "No se pudieron cargar tus empresas.";
    $("#business-feedback").style.color = "var(--danger)";
  }
}

async function respondBusinessInvitation(invitationId, decision, button) {
  button.disabled = true;
  try {
    await api("/api/business-invitations/" + encodeURIComponent(invitationId) + "/respond", {
      method: "POST",
      body: JSON.stringify({ decision })
    });
    await loadBusinesses();
    $("#business-feedback").style.color = "var(--mint)";
    $("#business-feedback").textContent = decision === "accept"
      ? "Te has incorporado al negocio."
      : "Invitación rechazada.";
  } catch (error) {
    $("#business-feedback").style.color = "var(--danger)";
    $("#business-feedback").textContent = error.message;
    button.disabled = false;
  }
}

$("#business-application-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#business-apply");
  button.disabled = true;
  $("#business-application-feedback").textContent = "";
  try {
    const result = await api("/api/businesses/apply", {
      method: "POST",
      body: JSON.stringify({
        name: $("#business-name").value,
        type: $("#business-type").value,
        sector: $("#business-sector").value,
        description: $("#business-description").value
      })
    });
    $("#business-application-feedback").style.color = "var(--mint)";
    $("#business-application-feedback").textContent = "Solicitud enviada. Está pendiente de revisión administrativa.";
    $("#business-application-form").reset();
    await loadBusinesses();
  } catch (error) {
    $("#business-application-feedback").style.color = "var(--danger)";
    $("#business-application-feedback").textContent = error.message || "No se pudo enviar la solicitud.";
  } finally {
    button.disabled = Boolean(businessState?.applications?.some((application) => application.status === "pending"));
  }
});

$("#business-invite-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.manageStaff);
  if (!business) return;
  const button = $("#business-invite-submit");
  button.disabled = true;
  $("#business-invite-feedback").textContent = "";
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/invitations", {
      method: "POST",
      body: JSON.stringify({
        inviteeCharacterId: $("#business-invite-contact").value,
        role: $("#business-invite-role").value
      })
    });
    $("#business-invite-feedback").style.color = "var(--mint)";
    $("#business-invite-feedback").textContent = "Invitación enviada al ciudadano.";
    await loadBusinesses();
  } catch (error) {
    $("#business-invite-feedback").style.color = "var(--danger)";
    $("#business-invite-feedback").textContent = error.message || "No se pudo enviar la invitación.";
  } finally {
    button.disabled = false;
  }
});

$("#business-expense-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.manageFunds);
  if (!business) return;

  const amount = Number($("#business-expense-amount").value);
  const amountCents = Math.round(amount * 100);
  const note = $("#business-expense-note").value.trim();
  if (!Number.isFinite(amount) || amountCents < 1 || note.length < 3) {
    $("#business-expense-feedback").textContent = "Introduce un importe y un motivo válidos.";
    return;
  }

  const button = $("#business-expense-submit");
  button.disabled = true;
  $("#business-expense-feedback").textContent = "Registrando gasto...";
  pendingBusinessExpenseKey ||= (crypto.randomUUID?.() || ("business-expense-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/expenses", {
      method: "POST",
      body: JSON.stringify({
        amountCents,
        note,
        idempotencyKey: pendingBusinessExpenseKey
      })
    });
    pendingBusinessExpenseKey = null;
    $("#business-expense-feedback").style.color = "var(--mint)";
    $("#business-expense-feedback").textContent = "Gasto registrado en el libro de la empresa.";
    $("#business-expense-amount").value = "";
    $("#business-expense-note").value = "";
    await loadBusinesses();
  } catch (error) {
    $("#business-expense-feedback").style.color = "var(--danger)";
    $("#business-expense-feedback").textContent = error.message || "No se pudo registrar el gasto.";
    if (!(error instanceof TypeError)) pendingBusinessExpenseKey = null;
  } finally {
    button.disabled = false;
  }
});

$("#business-capital-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.manageFunds);
  if (!business) return;
  const amount = Number($("#business-capital-amount").value);
  const amountCents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amountCents < 1) {
    $("#business-capital-feedback").textContent = "Introduce un importe válido.";
    return;
  }

  const button = $("#business-capital-submit");
  button.disabled = true;
  $("#business-capital-feedback").textContent = "Procesando aporte...";
  pendingBusinessCapitalKey ||= (crypto.randomUUID?.() || ("business-capital-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/capital", {
      method: "POST",
      body: JSON.stringify({
        amountCents,
        note: $("#business-capital-note").value,
        idempotencyKey: pendingBusinessCapitalKey
      })
    });
    pendingBusinessCapitalKey = null;
    $("#business-capital-feedback").style.color = "var(--mint)";
    $("#business-capital-feedback").textContent = "Capital aportado a la caja empresarial.";
    $("#business-capital-amount").value = "";
    $("#business-capital-note").value = "";
    await Promise.allSettled([loadBusinesses(), loadEconomy()]);
  } catch (error) {
    $("#business-capital-feedback").style.color = "var(--danger)";
    $("#business-capital-feedback").textContent = error.message || "No se pudo aportar el capital.";
    if (!(error instanceof TypeError)) pendingBusinessCapitalKey = null;
  } finally {
    button.disabled = false;
  }
});

async function heartbeatPresence() {
  await api("/api/presence/heartbeat", { method: "POST" });
}

async function openPlayerContact(player) {
  try {
    if (!contacts.some((contact) => contact.id === player.id)) {
      await api("/api/contacts", {
        method: "POST",
        body: JSON.stringify({ targetCharacterId: player.id })
      });
      await loadContacts();
    }
    setScreen("chat");
    await openConversation(player.id);
  } catch (error) {
    $("#presence-note").textContent = error.message;
  }
}

function renderPresence(data) {
  lastPresenceData = data;
  const travelling = data.scope === "travel";
  $("#presence-count").textContent = String(data.onlineCount ?? 0);
  $("#presence-state").textContent = travelling ? "En viaje" : "Actualizado";
  $("#presence-scope").textContent = travelling ? "Desplazamiento" : "Tu localidad";
  const list = $("#players-list");
  list.replaceChildren();

  if (!data.players?.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = travelling
      ? "Durante el viaje no apareces en la lista de una localidad. Volverás a aparecer al llegar."
      : "Todavía no hay ciudadanos conectados en esta localidad.";
    list.append(empty);
  } else {
    for (const player of data.players) {
      const item = document.createElement("article");
      item.className = "presence-player" + (player.isSelf ? " self" : "");
      const avatar = document.createElement("span");
      avatar.className = "presence-avatar";
      avatar.textContent = initials(player.displayName);
      const copy = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = player.displayName + (player.isSelf ? " (tú)" : "");
      const status = document.createElement("small");
      status.textContent = "Conectado ahora";
      copy.append(name, status);
      item.append(avatar, copy);

      if (!player.isSelf) {
        const isContact = contacts.some((contact) => contact.id === player.id);
        const action = document.createElement("button");
        action.type = "button";
        action.className = "presence-action";
        action.textContent = isContact ? "Chat" : "Agregar";
        action.addEventListener("click", () => openPlayerContact(player));
        item.append(action);
      }
      list.append(item);
    }
  }

  $("#presence-note").textContent = travelling
    ? "La presencia local se pausa mientras estás en tránsito. La batería tampoco puede conectarse al cargador de casa durante un viaje."
    : "La lista incluye ciudadanos con sesión activa que han enviado una señal al servidor en los últimos 45 segundos. Puedes agregarlos para iniciar una conversación.";
}

function stopPresenceStream() {
  if (presenceEventSource) {
    presenceEventSource.close();
    presenceEventSource = null;
  }
}

function startPresenceStream() {
  if (!("EventSource" in window) || gamePanel.classList.contains("hidden")) return;
  if (presenceEventSource && presenceEventSource.readyState !== EventSource.CLOSED) return;

  stopPresenceStream();
  presenceStreamReason = "";
  const stream = new EventSource("/api/presence/stream");
  presenceEventSource = stream;

  stream.addEventListener("presence", (event) => {
    if (presenceEventSource !== stream) return;
    try {
      const data = JSON.parse(event.data);
      renderPresence(data);
      $("#presence-state").textContent = data.scope === "travel"
        ? "En viaje"
        : "En tiempo real";
      $("#presence-note").textContent = data.scope === "travel"
        ? "La presencia de la localidad se pausa mientras estás viajando."
        : "Lista compartida actualizada automáticamente desde el servidor cada pocos segundos.";
      presenceStreamReason = "";
    } catch {
      $("#presence-state").textContent = "Datos inválidos";
      $("#presence-note").textContent = "El canal de presencia recibió una actualización que no se pudo interpretar.";
    }
  });

  stream.addEventListener("network", (event) => {
    if (presenceEventSource !== stream) return;
    try {
      const data = JSON.parse(event.data);
      presenceStreamReason = data.reason || "La conexión a internet de la localidad está interrumpida.";
    } catch {
      presenceStreamReason = "La conexión de datos de la localidad está interrumpida.";
    }
    renderPresence({ scope: "locality", onlineCount: 0, players: [] });
    $("#presence-state").textContent = "Sin internet";
    $("#presence-note").textContent = presenceStreamReason;
    if (!$("#screen-services").classList.contains("hidden")) loadInfrastructureDetails();
    else loadServices();
  });

  stream.addEventListener("services", () => {
    if (presenceEventSource !== stream || gamePanel.classList.contains("hidden")) return;
    if (!$("#screen-services").classList.contains("hidden")) loadInfrastructureDetails();
    else loadServices();
  });

  stream.addEventListener("alerts", () => {
    if (presenceEventSource !== stream || gamePanel.classList.contains("hidden")) return;
    if (!$("#screen-services").classList.contains("hidden")) loadServiceAlerts();
    if (!$("#screen-jobs").classList.contains("hidden")) loadJobs();
  });

  stream.onopen = () => {
    if (presenceEventSource !== stream) return;
    if (!lastPresenceData) {
      $("#presence-state").textContent = "Canal conectado";
      $("#presence-note").textContent = "Esperando la primera actualización de jugadores.";
    }
  };

  stream.onerror = () => {
    if (presenceEventSource !== stream || gamePanel.classList.contains("hidden")) return;
    $("#presence-state").textContent = "Reconectando...";
    $("#presence-note").textContent = presenceStreamReason
      ? presenceStreamReason + " El canal intentará reconectarse automáticamente."
      : "El canal de presencia está intentando recuperar la conexión; se mantiene la consulta de respaldo.";
  };
}

async function syncPresence() {
  try {
    await heartbeatPresence();
    if (window.EventSource
        && presenceEventSource
        && presenceEventSource.readyState === window.EventSource.OPEN) {
      return;
    }
    const data = await api("/api/presence/locality");
    renderPresence(data);
  } catch (error) {
    $("#presence-state").textContent = "Sin conexión";
    $("#presence-note").textContent = error.message || "No se pudo consultar la presencia del servidor.";
  }
}

async function loadTravel() {
  try {
    const travel = await api("/api/travel");
    const state = $("#travel-state");
    const progress = $("#travel-progress-fill");
    const remaining = $("#travel-remaining");
    if (travel.status === "in_transit") {
      const start = new Date(travel.departureAt).getTime();
      const end = new Date(travel.arrivalAt).getTime();
      const now = Date.now();
      const duration = Math.max(1, end - start);
      const fraction = Math.min(1, Math.max(0, (now - start) / duration));
      const secondsLeft = Math.max(0, Math.ceil((end - now) / 1000));
      state.textContent = "En camino hacia " + (travel.destination?.locality?.name || "tu destino") + ".";
      progress.style.width = Math.round(fraction * 100) + "%";
      remaining.textContent = secondsLeft + " s restantes";
      $("#travel-hint").textContent = "El traslado se completa automáticamente al terminar el tiempo.";
      $("#travel-origin").textContent = "Salida: " + new Date(travel.departureAt).toLocaleTimeString();
    } else if (travel.status === "arrived") {
      state.textContent = "Has llegado a " + (travel.destination?.locality?.name || "tu destino") + ".";
      progress.style.width = "100%";
      remaining.textContent = "Llegada confirmada";
      $("#travel-hint").textContent = "Tu nueva ubicación ya está guardada en el personaje.";
      const arrivalKey = travel.arrivalAt || "arrived";
      if (lastArrivalNotice !== arrivalKey) {
        lastArrivalNotice = arrivalKey;
        await loadWorld();
        await loadServices();
        await syncPresence();
      }
    } else {
      state.textContent = "No tienes viajes activos.";
      progress.style.width = "0%";
      remaining.textContent = "—";
      $("#travel-hint").textContent = "Los viajes se validan y guardan en el servidor.";
    }
  } catch (error) {
    $("#travel-state").textContent = error.message;
  }
}

function renderPhone() {
  if (!phoneState) return;
  const powered = phoneState.poweredOn;
  $("#phone-off-screen").classList.toggle("hidden", powered);
  $("#phone-lock-screen").classList.toggle("hidden", !powered || phoneUnlocked);
  $("#phone-home-screen").classList.toggle("hidden", !powered || !phoneUnlocked || Boolean(activePhoneApp));
  $("#phone-app-screen").classList.toggle("hidden", !powered || !phoneUnlocked || !activePhoneApp);
  $("#phone-turn-on").disabled = phoneState.batteryPercent <= 0;
  if (!powered) {
    phoneUnlocked = false;
    activePhoneApp = null;
  }
}

async function loadPhone() {
  try {
    phoneState = await api("/api/phone");
    const percent = Math.max(0, Math.min(100, phoneState.batteryPercent));
    const label = Math.round(percent) + "%";
    $("#phone-model").textContent = phoneState.model.name;
    $("#phone-tier").textContent = phoneState.model.tier || "Dispositivo personal";
    $("#battery-value").textContent = label;
    $("#device-battery").textContent = label;
    $("#dock-battery").textContent = "Batería " + label;
    $("#battery-level").style.width = percent + "%";
    $("#battery-level").style.background = percent <= 15 ? "#ff9a91" : "var(--mint)";
    $("#phone-state").textContent = phoneState.poweredOn ? "Encendido" : "Apagado";
    $("#phone-note").textContent = phoneState.note;
    $("#phone-charge-reason").textContent = phoneState.charging
      ? "Conectado al cargador de tu vivienda en Centro Habana."
      : (phoneState.chargeReason || "Carga no disponible.");
    $("#phone-charge").textContent = phoneState.charging ? "Detener carga" : "Conectar cargador";
    $("#phone-charge").disabled = !phoneState.canCharge && !phoneState.charging;
    $("#phone-charge").classList.toggle("charging", phoneState.charging);
    $("#top-battery").textContent = "Batería " + label;
    $("#home-phone").textContent = phoneState.model.name;
    $("#home-battery").textContent = "Batería " + label + (phoneState.poweredOn ? " · Encendido" : " · Apagado") + (phoneState.charging ? " · Cargando" : "");
    const capabilities = $("#phone-apps");
    capabilities.replaceChildren();
    (phoneState.apps || []).forEach((name) => {
      const chip = document.createElement("span");
      chip.className = "capability-chip" + (["Llamadas", "Contactos", "SMS"].includes(name) ? " pending" : "");
      chip.textContent = name;
      capabilities.append(chip);
    });
    $("#phone-app-power").textContent = phoneState.poweredOn ? "Apagar teléfono" : "Encender teléfono";
    renderPhone();
    if (activePhoneApp === "settings") renderPhoneApp("settings");
  } catch (error) {
    $("#phone-note").textContent = error.message;
    $("#home-battery").textContent = "Estado no disponible";
  }
}

const phoneApps = {
  calls: {
    title: "Llamadas",
    symbol: "☎",
    description: "Aquí podrás realizar y recibir llamadas dentro del mundo.",
    info: "El historial, los minutos, los contactos y las condiciones de cobertura se conectarán al servidor en la etapa 5. Esta pantalla no simula llamadas reales."
  },
  contacts: {
    title: "Contactos",
    symbol: "♙",
    description: "Tu agenda social sincronizada con los ciudadanos que agregaste.",
    info: "La agenda ya está conectada al servidor. Al abrirla verás tus contactos, si están conectados y cuántos mensajes nuevos tienes."
  },
  messages: {
    title: "Mensajes",
    symbol: "✉",
    description: "Conversaciones privadas guardadas en el servidor.",
    info: "Puedes enviar mensajes de hasta 500 caracteres. La entrega y la lectura se confirman en el servidor. Necesitas conexión a la red móvil."
  },
  bank: {
    title: "Banco",
    symbol: "＄",
    description: "Consulta tu dinero y realiza transferencias seguras.",
    info: "El saldo y los movimientos se guardan en el servidor. Puedes transferir a los ciudadanos de tu agenda; cada operación se procesa una sola vez."
  },
  jobs: {
    title: "Empleo",
    symbol: "▣",
    description: "Busca vacantes y consulta tus solicitudes en las empresas públicas.",
    info: "Las solicitudes se guardan en el servidor. La aprobación y la incorporación al puesto se reflejan en tu perfil laboral."
  },
  market: {
    title: "Mercado",
    symbol: "▧",
    description: "Tiendas, precios y existencias de tu localidad.",
    info: "Compra productos con tu saldo bancario. Cada compra actualiza las existencias compartidas de la tienda y añade los artículos a tu inventario."
  },
  business: {
    title: "Empresa",
    symbol: "▥",
    description: "Crea y gestiona un negocio con otros ciudadanos.",
    info: "Solicita una licencia, consulta las invitaciones, organiza a tu equipo y aporta capital a la caja empresarial."
  },
  settings: {
    title: "Ajustes",
    symbol: "⚙",
    description: "Información y control básico de tu dispositivo.",
    info: ""
  }
};

function renderPhoneApp(name) {
  const app = phoneApps[name];
  if (!app) return;
  $("#phone-app-symbol").textContent = app.symbol;
  $("#phone-app-title").textContent = app.title;
  $("#phone-app-description").textContent = app.description;
  $("#phone-app-info").textContent = name === "settings"
    ? "Modelo: " + phoneState.model.name + "\nBatería: " + Math.round(phoneState.batteryPercent) + "%\nEstado: " + (phoneState.poweredOn ? "encendido" : "apagado") + "\nLa energía y la cobertura serán sistemas independientes."
    : app.info;
  $("#phone-app-launch-chat").classList.toggle("hidden", !["contacts", "messages", "bank", "jobs", "market", "business"].includes(name));
  $("#phone-app-launch-chat").textContent = name === "contacts"
    ? "Abrir agenda de contactos"
    : name === "bank" ? "Abrir banco"
      : name === "jobs" ? "Abrir empleo"
        : name === "market" ? "Abrir mercado"
          : name === "business" ? "Abrir empresa"
            : "Abrir mensajes";
  $("#phone-app-power").classList.toggle("hidden", name !== "settings");
  $("#phone-app-power").textContent = phoneState.poweredOn ? "Apagar teléfono" : "Encender teléfono";
  $("#phone-app-screen").classList.remove("hidden");
}

$$("[data-phone-app]").forEach((button) => {
  button.addEventListener("click", () => {
    activePhoneApp = button.dataset.phoneApp;
    renderPhone();
    renderPhoneApp(activePhoneApp);
  });
});

$("#phone-unlock").addEventListener("click", () => {
  phoneUnlocked = true;
  renderPhone();
});
$("#phone-lock").addEventListener("click", () => {
  phoneUnlocked = false;
  activePhoneApp = null;
  renderPhone();
});
$("#phone-app-back").addEventListener("click", () => {
  activePhoneApp = null;
  renderPhone();
});

$("#phone-app-launch-chat").addEventListener("click", () => {
  const targetScreen = activePhoneApp === "bank" ? "inventory"
    : activePhoneApp === "jobs" ? "jobs"
      : activePhoneApp === "market" ? "market"
        : activePhoneApp === "business" ? "businesses"
          : "chat";
  activePhoneApp = null;
  renderPhone();
  setScreen(targetScreen);
});
$("#phone-lock-refresh").addEventListener("click", loadPhone);

async function setPhonePower(poweredOn) {
  try {
    await api("/api/phone/power", { method: "POST", body: JSON.stringify({ poweredOn }) });
    phoneUnlocked = false;
    activePhoneApp = null;
    await loadPhone();
  } catch (error) {
    $("#phone-note").textContent = error.message;
    $("#phone-app-info").textContent = error.message;
  }
}
$("#phone-turn-on").addEventListener("click", () => setPhonePower(true));
$("#phone-app-power").addEventListener("click", () => setPhonePower(!phoneState?.poweredOn));

$("#phone-charge").addEventListener("click", async () => {
  if (!phoneState) return;
  const button = $("#phone-charge");
  button.disabled = true;
  try {
    await api("/api/phone/charging", {
      method: "POST",
      body: JSON.stringify({ charging: !phoneState.charging })
    });
    await loadPhone();
  } catch (error) {
    $("#phone-charge-reason").textContent = error.message;
    button.disabled = false;
  }
});

function updateDeviceClock() {
  const now = new Date();
  const time = now.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  $("#device-clock").textContent = time;
  $("#lock-clock").textContent = time;
  $("#device-date").textContent = now.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
}

$("#services-refresh")?.addEventListener("click", () => loadInfrastructureDetails());

$("#fuel-cargo-load-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#fuel-cargo-load-submit");
  const feedback = $("#fuel-cargo-feedback");
  const fuelHours = Number($("#fuel-cargo-load-hours").value);
  if (!Number.isSafeInteger(fuelHours) || fuelHours < 1 || fuelHours > 24) {
    feedback.textContent = "Selecciona entre 1 y 24 horas para cargar.";
    return;
  }
  button.disabled = true;
  feedback.textContent = "Cargando el camión en el terminal nacional...";
  if (!pendingFuelTerminalLoadKey) {
    pendingFuelTerminalLoadKey = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : "fuel-load-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  }
  try {
    const result = await api("/api/jobs/fuel-cargo/load", {
      method: "POST",
      body: JSON.stringify({ fuelHours, idempotencyKey: pendingFuelTerminalLoadKey })
    });
    pendingFuelTerminalLoadKey = null;
    feedback.textContent = "Camión cargado: +" + result.fuelHoursLoaded
      + " h. Carga total: " + result.cargoHours + " h. Termina el turno y viaja al depósito de destino.";
    await loadInfrastructureDetails();
  } catch (error) {
    feedback.textContent = error.message || "No se pudo cargar el camión.";
    await loadFuelLogistics();
  } finally {
    await loadFuelLogistics();
  }
});

$("#fuel-cargo-unload-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#fuel-cargo-unload-submit");
  const feedback = $("#fuel-cargo-feedback");
  button.disabled = true;
  feedback.textContent = "Descargando combustible en el depósito provincial...";
  if (!pendingFuelDepotUnloadKey) {
    pendingFuelDepotUnloadKey = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : "fuel-unload-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  }
  try {
    const result = await api("/api/jobs/fuel-cargo/unload", {
      method: "POST",
      body: JSON.stringify({ idempotencyKey: pendingFuelDepotUnloadKey })
    });
    pendingFuelDepotUnloadKey = null;
    feedback.textContent = "Descarga completada: +" + result.fuelHoursDelivered
      + " h al depósito. Quedan " + result.truckCargoRemainingHours + " h en el camión.";
    await loadInfrastructureDetails();
  } catch (error) {
    feedback.textContent = error.message || "No se pudo descargar el combustible.";
    await loadFuelLogistics();
  } finally {
    await loadFuelLogistics();
  }
});
$("#fuel-delivery-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#fuel-delivery-submit");
  const feedback = $("#fuel-logistics-feedback");
  const requestedHours = Number($("#fuel-delivery-hours").value);
  if (!Number.isSafeInteger(requestedHours) || requestedHours < 1 || requestedHours > 24) {
    feedback.textContent = "Selecciona entre 1 y 24 horas de combustible.";
    return;
  }

  button.disabled = true;
  feedback.textContent = "Preparando la entrega...";
  if (!pendingFuelDeliveryKey) {
    pendingFuelDeliveryKey = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : "fuel-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  }

  try {
    const result = await api("/api/jobs/fuel-delivery", {
      method: "POST",
      body: JSON.stringify({
        fuelHours: requestedHours,
        idempotencyKey: pendingFuelDeliveryKey
      })
    });
    pendingFuelDeliveryKey = null;
    feedback.textContent = "Entrega registrada: +" + result.fuelHoursDelivered
      + " horas de reserva. " + (result.duplicate
        ? "La operación ya había sido procesada."
        : "El combustible llegó a la central.");
    await loadInfrastructureDetails();
  } catch (error) {
    feedback.textContent = error.message || "No se pudo registrar la entrega.";
    await loadFuelLogistics();
  }
});
$("#services-alerts-refresh")?.addEventListener("click", () => loadServiceAlerts());

$$("[data-national-region]").forEach((button) => {
  button.addEventListener("click", () => {
    nationalInfrastructureRegion = button.dataset.nationalRegion || "all";
    $$("[data-national-region]").forEach((item) => {
      const active = item === button;
      item.classList.toggle("active", active);
      item.setAttribute("aria-pressed", String(active));
    });
    renderNationalInfrastructure();
  });
});

$("#save-name").addEventListener("click", async () => {
  const feedback = $("#profile-feedback");
  feedback.textContent = "";
  try {
    const session = await api("/api/character", {
      method: "PATCH",
      body: JSON.stringify({ displayName: $("#display-name").value })
    });
    updateCitizen(session);
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Nombre guardado correctamente.";
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message;
  }
});

$("#logout").addEventListener("click", async () => {
  const button = $("#logout");
  button.disabled = true;
  try {
    await api("/api/auth/logout", { method: "POST" });
    stopPresenceStream();
    gamePanel.classList.add("hidden");
    landing.classList.remove("hidden");
    authForm.reset();
    setAuthMode("login");
    setScreen("home");
    phoneState = null;
    phoneUnlocked = false;
    activePhoneApp = null;
  } catch (error) {
    $("#profile-feedback").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

async function restoreSession() {
  try {
    const session = await api("/api/auth/me");
    await enterGame(session);
  } catch {
    // No active session: the welcome and sign-in screen stays visible.
  }
}

updateDeviceClock();
setInterval(updateDeviceClock, 1000);
setInterval(() => {
  if (!gamePanel.classList.contains("hidden")) {
    loadPhone();
    loadTravel();
    checkServer();
    if (!$("#screen-inventory").classList.contains("hidden")) {
      loadInventory();
      loadEconomy();
    }
    if (!$("#screen-jobs").classList.contains("hidden")) loadJobs();
    if (!$("#screen-businesses").classList.contains("hidden")) loadBusinesses();
    if (!$("#screen-chat").classList.contains("hidden")) {
      if (selectedContactId) loadConversation();
      else loadContacts();
    }
  }
}, 5000);

setInterval(() => {
  if (!gamePanel.classList.contains("hidden")) {
    syncPresence();
    if (!$("#screen-services").classList.contains("hidden")) loadInfrastructureDetails();
    else loadServices();
    loadContacts();
  }
}, 15_000);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    stopPresenceStream();
    return;
  }
  if (!gamePanel.classList.contains("hidden")) {
    if (!presenceEventSource || presenceEventSource.readyState === EventSource.CLOSED) {
      startPresenceStream();
    }
    syncPresence();
    if (!$("#screen-services").classList.contains("hidden")) loadInfrastructureDetails();
    else loadServices();
  }
});

checkServer();
restoreSession();


let deferredInstallPrompt = null;
const installButton = $("#pwa-install");

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installButton.classList.remove("hidden");
});

installButton.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice.catch(() => null);
  deferredInstallPrompt = null;
  installButton.classList.add("hidden");
  if (choice?.outcome === "accepted") {
    installButton.textContent = "Juego instalado";
  }
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  installButton.classList.add("hidden");
});

window.addEventListener("online", checkServer);
window.addEventListener("offline", () => setServerState(false));

if ("serviceWorker" in navigator &&
    (window.location.protocol === "https:" || window.location.hostname === "localhost")) {
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
    // The game remains usable without offline shell support.
  });
}
