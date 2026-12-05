const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

let authMode = "login";
let worldCatalog = [];
let activeRegion = "occidente";
let mobileNetworkAvailable = null;
let contacts = [];
let inventoryItems = [];
let inventoryLoaded = false;
let jobState = null;
let jobTaskState = null;
let selectedContactId = null;
let pendingChatMessage = null;
let telecomState = null;
let currentNetworkQuality = null;
let lastPresenceData = null;
let marketData = null;
let marketWallet = null;
let privateBusinessMarketData = null;
let businessState = null;
let pendingBusinessCapitalKey = null;
let pendingBusinessStockKey = null;
let pendingBusinessExpenseKey = null;
let pendingBusinessCashOpenKey = null;
const pendingBusinessPosKeys = new Map();
const pendingMarketKeys = new Map();
let phoneState = null;
let socialState = null;
const pendingPhonePurchaseKeys = new Map();
const pendingUsedPhoneKeys = new Map();
let phoneCommunications = null;
let selectedPhoneSmsContactId = null;
let phoneSmsThread = null;
let phoneUsedMarket = null;
let phoneUnlocked = false;
let activePhoneApp = null;
let lastArrivalNotice = "";
let lastKnownLocation = "";
let notificationState = null;

const landing = $("#landing");
const gamePanel = $("#game-panel");
const authForm = $("#auth-form");
const authFeedback = $("#feedback");

async function api(url, options = {}) {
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
  const signal = !serverOnline ? "OFF" : mobileNetworkAvailable === false ? "SIN" : mobileNetworkAvailable === true ? "NET" : "SRV";
  $("#device-signal").textContent = signal;
  $("#device-signal").setAttribute("aria-label",
    !serverOnline ? "Servidor sin conexión"
      : mobileNetworkAvailable === false ? "Red móvil interrumpida"
        : mobileNetworkAvailable === true ? "Red móvil disponible"
          : "Servidor conectado; consultando red móvil");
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

function notificationGlyph(category) {
  if (category === "electricity") return "⚡";
  if (category === "mobile_network") return "📡";
  if (category === "communications") return "📲";
  if (category === "business") return "🏪";
  return "🔔";
}

function updateNotificationBadges(unreadCount) {
  const count = Math.max(0, Number(unreadCount) || 0);
  ["#notification-unread-badge", "#more-notification-badge", "#phone-notification-badge"].forEach((selector) => {
    const badge = $(selector);
    if (!badge) return;
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.classList.toggle("hidden", count === 0);
  });
}

function renderPhoneNotificationPreview() {
  const unread = (notificationState?.notifications || []).filter((item) => !item.readAt).slice(0, 2);
  ["#phone-lock-notification-preview", "#phone-home-notification-preview"].forEach((selector) => {
    const host = $(selector);
    if (!host) return;
    host.replaceChildren();
    host.classList.toggle("hidden", unread.length === 0);
    if (!unread.length) return;
    const label = document.createElement("div");
    label.className = "device-notification-label";
    label.textContent = "AVISOS NUEVOS · " + (notificationState?.unreadCount || unread.length);
    host.append(label);
    unread.forEach((item) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "device-notification-item";
      const icon = document.createElement("span");
      icon.textContent = notificationGlyph(item.category);
      const copy = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = item.title;
      const body = document.createElement("small");
      body.textContent = item.body;
      copy.append(title, body);
      card.append(icon, copy);
      card.addEventListener("click", () => setScreen("notifications"));
      host.append(card);
    });
  });
}

async function loadNotifications() {
  const list = $("#notifications-list");
  try {
    const data = await api("/api/notifications");
    notificationState = data;
    updateNotificationBadges(data.unreadCount);
    renderPhoneNotificationPreview();
    $("#notifications-summary").textContent =
      data.unreadCount + " sin leer · " + data.notifications.length + " guardados";
    if (!list) return data;
    list.replaceChildren();

    if (!data.notifications.length) {
      const empty = document.createElement("p");
      empty.className = "notifications-empty";
      empty.textContent = "Todavía no tienes avisos. Aquí aparecerán los cambios importantes de tu localidad.";
      list.append(empty);
      return data;
    }

    data.notifications.forEach((notification) => {
      const card = document.createElement("article");
      card.className = "notification-card" + (notification.readAt ? " is-read" : " is-unread");

      const icon = document.createElement("span");
      icon.className = "notification-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = notificationGlyph(notification.category);

      const content = document.createElement("div");
      content.className = "notification-content";
      const heading = document.createElement("div");
      heading.className = "notification-heading";
      const title = document.createElement("strong");
      title.textContent = notification.title;
      heading.append(title);
      if (!notification.readAt) {
        const unread = document.createElement("span");
        unread.className = "notification-new";
        unread.textContent = "NUEVO";
        heading.append(unread);
      }
      const body = document.createElement("p");
      body.textContent = notification.body;
      const meta = document.createElement("div");
      meta.className = "notification-meta";
      const time = document.createElement("time");
      time.dateTime = notification.createdAt;
      time.textContent = formatWorldEventDate(notification.createdAt);
      meta.append(time);
      content.append(heading, body, meta);
      card.append(icon, content);

      if (!notification.readAt) {
        const readButton = document.createElement("button");
        readButton.type = "button";
        readButton.className = "notification-read-button";
        readButton.textContent = "Leído";
        readButton.setAttribute("aria-label", "Marcar como leído: " + notification.title);
        readButton.addEventListener("click", () => markNotificationRead(notification.id));
        card.append(readButton);
      }
      list.append(card);
    });
    return data;
  } catch (error) {
    updateNotificationBadges(0);
    $("#notifications-summary").textContent = "No se pudo consultar la bandeja";
    if (list) {
      list.replaceChildren();
      const empty = document.createElement("p");
      empty.className = "notifications-empty";
      empty.textContent = error.message || "Los avisos no están disponibles.";
      list.append(empty);
    }
    return null;
  }
}

async function markNotificationRead(notificationId) {
  try {
    await api("/api/notifications/" + encodeURIComponent(notificationId) + "/read", { method: "POST" });
    await loadNotifications();
  } catch (error) {
    $("#notifications-summary").textContent = error.message;
  }
}

$("#notifications-read-all")?.addEventListener("click", async () => {
  try {
    await api("/api/notifications/read-all", { method: "POST" });
    await loadNotifications();
  } catch (error) {
    $("#notifications-summary").textContent = error.message;
  }
});

let activePhoneSection = null;
const PHONE_SECTION_APPS = {
  map: { app: "maps", title: "Mapas", symbol: "🗺️", description: "Explora provincias, localidades y destinos." },
  transport: { app: "transport", title: "Transporte", symbol: "🚌", description: "Rutas, vehículos y viajes del país." },
  jobs: { app: "jobs", title: "Empleo", symbol: "🧰", description: "Encuentra trabajo y gestiona tus turnos." },
  chat: { app: "messages", title: "TropiChat", symbol: "💬", description: "Conversaciones con otros ciudadanos." },
  market: { app: "market", title: "Mercado", symbol: "🛒", description: "Tiendas, productos y abastecimiento." },
  businesses: { app: "business", title: "Empresa", symbol: "🏢", description: "Gestiona tu negocio y actividad económica." },
  inventory: { app: "bank", title: "Banco y economía", symbol: "💳", description: "Saldos, movimientos e inventario." },
  profile: { app: "profile", title: "Mi perfil", symbol: "👤", description: "Tu identidad y datos de ciudadano." },
  services: { app: "services", title: "Servicios", symbol: "⚡", description: "Estado de electricidad, agua y telecomunicaciones." },
  housing: { app: "housing", title: "Vivienda", symbol: "🏠", description: "Tu hogar y situación residencial." },
  notifications: { app: "notifications", title: "Notificaciones", symbol: "🔔", description: "Avisos importantes del país y tus aplicaciones." },
  more: { app: "browser", title: "Portal Cuba Drak", symbol: "🌐", description: "Información y servicios del mundo." }
};
const phoneScreenHome = $("#screen-phone");
const phoneScreenArea = $(".screen-area");
const phoneAppInfoHost = $("#phone-app-info");

// Drak Apps monta el mercado de teléfonos dentro de su propia pantalla.
// Al navegar a otra app, devuelve primero esas tarjetas al contenedor estable
// para que no se pierdan al vaciar phone-app-info.
function restorePhoneStoreCards() {
  const details = $(".phone-details");
  if (!details || !phoneAppInfoHost) return;
  [".phone-market-card", ".phone-used-market-card"].forEach((selector) => {
    const card = phoneAppInfoHost.querySelector(selector);
    if (card) details.append(card);
  });
}

const PHONE_NATIVE_APP_DESIGNS = {
  maps: { title: "Mapas", caption: "PROVINCIAS · RUTAS · DESTINOS", icon: "🗺️", theme: "maps", chip: "GPS" },
  transport: { title: "Transporte", caption: "RUTAS Y MOVILIDAD", icon: "🚌", theme: "transport", chip: "RUTAS" },
  jobs: { title: "Empleo", caption: "TRABAJO Y TURNOS", icon: "💼", theme: "jobs", chip: "BOLSA" },
  messages: { title: "TropiChat", caption: "MENSAJERÍA PRIVADA", icon: "💬", theme: "tropichat", chip: "CHAT" },
  mibarrio: { title: "MiBarrio", caption: "RED SOCIAL DE TU LOCALIDAD", icon: "🏡", theme: "mibarrio", chip: "SOCIAL" },
  market: { title: "Mercado", caption: "TIENDAS Y COMPRAS", icon: "🛒", theme: "market", chip: "CUP" },
  business: { title: "Empresa", caption: "NEGOCIOS Y GESTIÓN", icon: "🏪", theme: "business", chip: "PYME" },
  bank: { title: "Banco", caption: "BILLETERA Y OPERACIONES", icon: "🏦", theme: "bank", chip: "CUP" },
  profile: { title: "Mi perfil", caption: "IDENTIDAD DEL CIUDADANO", icon: "👤", theme: "profile", chip: "ID" },
  services: { title: "Servicios", caption: "ELECTRICIDAD · AGUA · RED", icon: "⚡", theme: "services", chip: "RED" },
  housing: { title: "Vivienda", caption: "HOGAR Y DOMICILIO", icon: "🏠", theme: "housing", chip: "HOGAR" },
  notifications: { title: "Avisos", caption: "CENTRO DE NOTIFICACIONES", icon: "🔔", theme: "notifications", chip: "AVISOS" },
  browser: { title: "Navegador", caption: "PORTAL INFORMATIVO", icon: "🌐", theme: "browser", chip: "WEB" },
  calls: { title: "Teléfono", caption: "LLAMADAS Y CONTACTOS", icon: "📞", theme: "calls", chip: "VOZ" },
  sms: { title: "SMS", caption: "MENSAJES DE TEXTO", icon: "✉️", theme: "sms", chip: "SMS" },
  store: { title: "Drak Apps", caption: "TIENDA DE APLICACIONES", icon: "▦", theme: "store", chip: "APP" },
  contacts: { title: "Agenda", caption: "CONTACTOS GUARDADOS", icon: "👥", theme: "contacts", chip: "AGENDA" },
  settings: { title: "Ajustes", caption: "DISPOSITIVO Y SISTEMA", icon: "⚙️", theme: "settings", chip: "CD OS" }
};

function renderPhoneNativeAppbar(appId) {
  const design = PHONE_NATIVE_APP_DESIGNS[appId];
  const bar = $("#phone-native-appbar");
  if (!bar) return;
  if (!design) {
    bar.classList.add("hidden");
    return;
  }
  bar.className = "phone-native-appbar app-theme-" + design.theme;
  $("#phone-native-app-icon").textContent = design.icon;
  $("#phone-native-app-name").textContent = design.title;
  $("#phone-native-app-caption").textContent = design.caption;
  $("#phone-native-app-chip").textContent = design.chip;
}

function restorePhoneSection() {
  if (!activePhoneSection) return;
  phoneScreenArea.append(activePhoneSection);
  activePhoneSection.classList.add("hidden");
  activePhoneSection = null;
}

function openPhoneSection(name) {
  const config = PHONE_SECTION_APPS[name];
  const target = $("#screen-" + name);
  if (!config || !target) return;
  restorePhoneSection();
  restorePhoneStoreCards();
  $$( ".game-screen").forEach((screen) => {
    if (screen.id !== "screen-phone" && screen.id !== "screen-" + name) screen.classList.add("hidden");
  });
  activePhoneApp = config.app;
  activePhoneSection = target;
  renderPhoneNativeAppbar(config.app);
  target.dataset.phoneAppScreen = name;
  target.classList.add("phone-native-screen");
  phoneAppInfoHost.replaceChildren();
  phoneAppInfoHost.className = "app-view-info phone-system-screen-host";
  phoneAppInfoHost.append(target);
  target.classList.remove("hidden");
  $("#phone-app-symbol").textContent = config.symbol;
  $("#phone-app-title").textContent = config.title;
  $("#phone-app-description").textContent = config.description;
  $("#phone-app-launch-chat").classList.add("hidden");
  $("#phone-app-power").classList.add("hidden");
  phoneUnlocked = true;
  renderPhone();
  if (name === "transport") loadFleetPanel();
  if (name === "services") {
    loadServices();
    loadUtilityWaterSummary();
    loadTelecom();
    loadPowerGrid();
    loadPublicEnterprises();
  }
  if (name === "housing") loadHousing();
  if (name === "chat") loadContacts();
  if (name === "notifications") loadNotifications();
  if (name === "market") loadMarket();
  if (name === "jobs") loadJobs();
  if (name === "businesses") { loadContacts(); loadBusinesses(); loadBusinessProduction(); }
  if (name === "inventory") { loadContacts(); loadEconomy(); loadInventory(); loadAtm(); }
}

function setScreen(name) {
  const available = ["home", "phone", ...Object.keys(PHONE_SECTION_APPS)];
  if (!available.includes(name)) return;
  if (name === "home" || name === "phone") {
    restorePhoneSection();
    $$( ".game-screen").forEach((screen) => {
      if (screen.id !== "screen-phone") screen.classList.add("hidden");
    });
    activePhoneApp = null;
    phoneUnlocked = name === "home" ? true : phoneUnlocked;
    renderPhone();
    return;
  }
  $$( ".game-screen").forEach((screen) => {
    if (screen.id !== "screen-phone" && screen.id !== "screen-" + name) screen.classList.add("hidden");
  });
  openPhoneSection(name);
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
  return String(value || "CD").trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "CD";
}

async function enterGame(session) {
  landing.classList.add("hidden");
  gamePanel.classList.remove("hidden");
  $("#phone-first-setup")?.classList.add("hidden");
  const requestedScreen = new URLSearchParams(window.location.search).get("screen");
  setScreen(requestedScreen && requestedScreen !== "home" && requestedScreen !== "phone" ? requestedScreen : "phone");
  updateCitizen(session);
  await Promise.allSettled([loadWorld(), loadPhone(), loadTravel(), checkServer(), syncPresence(), loadServices(), loadWorldEvents(), loadNotifications(), loadContacts(), loadEconomy(), loadInventory(), loadJobs(), loadBusinesses()]);
  if (requestedScreen === "transport") await loadFleetPanel();
}

function setAuthMode(mode) {
  authMode = mode;
  $$( ".tab").forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  const password = authForm.querySelector('[name="password"]');
  password.autocomplete = mode === "register" ? "new-password" : "current-password";
  const displayName = authForm.querySelector('[name="displayName"]');
  const displayNameLabel = displayName?.closest("label");
  if (displayNameLabel) displayNameLabel.classList.toggle("hidden", mode !== "register");
  if (displayName) displayName.required = mode === "register";
  $("#auth-title").textContent = mode === "register" ? "Crear ciudadano" : "Bienvenido";
  $("#submit").innerHTML = mode === "register" ? 'Crear mi cuenta <span aria-hidden="true">→</span>' : 'Entrar al país <span aria-hidden="true">→</span>';
  authFeedback.textContent = "";
}

$$( ".tab").forEach((button) => button.addEventListener("click", () => setAuthMode(button.dataset.mode)));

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

$("#refresh-fleet")?.addEventListener("click", loadFleetPanel);

$$( ".nav-button[data-screen]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!button.disabled) setScreen(button.dataset.screen);
  });
});

$$( "[data-open-screen]").forEach((button) => {
  button.addEventListener("click", () => setScreen(button.dataset.openScreen));
});

$$( "[data-service-focus]").forEach((button) => {
  button.addEventListener("click", () => {
    const focus = button.dataset.serviceFocus;
    if (focus === "water") {
      $("#phone-utility-water")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const target = focus === "electricity" ? $("#phone-utility-electricity") : $("#phone-utility-internet");
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
});

async function loadServices() {
  try {
    const services = await api("/api/world/services");
    const electricity = Boolean(services.electricityAvailable);
    mobileNetworkAvailable = Boolean(services.mobileNetworkAvailable);
    currentNetworkQuality = services.networkQuality || null;

    $("#home-electricity").textContent = electricity ? "Disponible" : "Apagón";
    $("#home-electricity-note").textContent = electricity
      ? "Suministro activo en esta localidad"
      : (services.outageReason || "Interrupción del suministro");
    $("#services-electric-summary").textContent = electricity ? "Con corriente" : "Sin corriente";
    $("#services-electric-note").textContent = services.circuitCode || services.outageReason || "Circuito local";
    $("#home-network").textContent = !mobileNetworkAvailable
      ? "Sin señal"
      : currentNetworkQuality?.status || "Disponible";
    $("#services-internet-summary").textContent = !mobileNetworkAvailable
      ? "Sin cobertura" : (currentNetworkQuality?.status || "Disponible");
    $("#services-internet-note").textContent = currentNetworkQuality?.downloadMbps !== null
      && currentNetworkQuality?.downloadMbps !== undefined
      ? Number(currentNetworkQuality.downloadMbps).toFixed(1) + " Mbps · " + currentNetworkQuality.latencyMs + " ms"
      : "Medición provincial pendiente";
    $("#home-network-note").textContent = !mobileNetworkAvailable
      ? (services.outageReason || "Sin conexión móvil en esta localidad")
      : currentNetworkQuality?.downloadMbps !== null && currentNetworkQuality?.downloadMbps !== undefined
        ? "Descarga observada " + Number(currentNetworkQuality.downloadMbps).toFixed(1) + " Mbps · latencia " + currentNetworkQuality.latencyMs + " ms"
        : "Mediciones provinciales no disponibles";
    updatePhoneSignal();
    return services;
  } catch (error) {
    mobileNetworkAvailable = null;
    currentNetworkQuality = null;
    $("#home-electricity").textContent = "Sin datos";
    $("#home-network").textContent = "Sin datos";
    $("#services-electric-summary").textContent = "Sin datos";
    $("#services-internet-summary").textContent = "Sin datos";
    $("#services-electric-note").textContent = error.message;
    $("#services-internet-note").textContent = "No se pudo consultar la red.";
    $("#home-electricity-note").textContent = error.message;
    $("#home-network-note").textContent = "No se pudo consultar la cobertura.";
    updatePhoneSignal();
    return null;
  }
}

async function loadUtilityWaterSummary() {
  const setText = (selector, value) => {
    const element = $(selector);
    if (element) element.textContent = value;
  };
  try {
    const data = await api("/api/housing");
    const home = data.residence || {};
    const water = data.services?.water || {};
    const meter = water.householdMeter || {};
    const labels = {
      stable: "Servicio estable",
      low_pressure: "Baja presión",
      restricted: "Suministro limitado",
      outage: "Sin agua",
      unconfigured: "Sin red configurada"
    };
    const status = !home.waterConnected
      ? "Sin acometida"
      : water.status === "unconfigured" ? "No configurado"
        : water.available ? (labels[water.status] || "Disponible") : "Sin suministro";
    const pressure = Number.isFinite(Number(water.pressurePercent)) ? Number(water.pressurePercent) : 0;
    const coverage = Number.isFinite(Number(water.supplyCoveragePercent)) ? Number(water.supplyCoveragePercent) : 0;
    const stored = Number.isFinite(Number(water.storedVolumeM3)) ? Number(water.storedVolumeM3) : 0;
    const period = Number.isFinite(Number(meter.periodConsumptionM3)) ? Number(meter.periodConsumptionM3) : 0;
    const cumulative = Number.isFinite(Number(meter.cumulativeConsumptionM3)) ? Number(meter.cumulativeConsumptionM3) : 0;

    setText("#services-water-summary", status);
    setText("#services-water-note", water.status === "unconfigured"
      ? "Acueducto pendiente de configuración"
      : "Presión " + pressure + "% · Consumo " + period.toFixed(3) + " m³");
    setText("#services-water-detail-state", status);
    setText("#services-water-detail-pressure", pressure + "%");
    setText("#services-water-detail-coverage", coverage + "%");
    setText("#services-water-detail-storage", stored.toFixed(2) + " m³");
    setText("#services-water-detail-period", period.toFixed(3) + " m³");
    setText("#services-water-detail-total", cumulative.toFixed(3) + " m³");

    const sectorNote = water.sectorConfigured
      ? "Sector " + (water.sectorNeighborhood || home.neighborhood || "local") +
        " · tuberías " + (water.pipeConditionPercent ?? "—") + "%" +
        " · válvula " + (water.valveOpen ? "abierta" : "cerrada") + ". "
      : "La red sectorial aún no está configurada. ";
    const note = water.status === "unconfigured"
      ? sectorNote + "No hay lecturas de presión disponibles para este acueducto."
      : sectorNote + "Estado y consumo correspondientes a " +
        (home.neighborhood || "tu domicilio") + ". La reserva se reduce según el suministro de la red.";
    setText("#services-water-detail-note", note);
  } catch (error) {
    const message = error.message || "No se pudo consultar el acueducto.";
    setText("#services-water-summary", "Sin datos");
    setText("#services-water-note", message);
    setText("#services-water-detail-state", "Sin datos");
    setText("#services-water-detail-note", message);
  }
}

function telecomQualityLabel(score) {
  if (score === null || score === undefined) return "Sin mediciones";
  return score < 30 ? "Muy lenta" : score < 55 ? "Lenta" : score < 75 ? "Regular" : "Estable";
}

async function loadTelecom() {
  const list = $("#telecom-province-list");
  if (!list) return;
  $("#telecom-feedback").textContent = "";
  try {
    const data = await api("/api/world/telecom");
    telecomState = data;
    const current = data.current;
    $("#telecom-current-location").textContent =
      current.localityId + " · " + current.provinceName;
    $("#telecom-electricity-state").textContent = current.electricityAvailable ? "Disponible" : "Apagón";
    $("#telecom-electricity-note").textContent = current.electricityAvailable
      ? "Suministro local activo"
      : (current.outageReason || "El suministro eléctrico está interrumpido");
    const quality = current.networkQuality || {};
    $("#telecom-network-state").textContent = current.mobileNetworkAvailable
      ? (quality.status || "Disponible")
      : "Sin señal";
    $("#telecom-network-note").textContent = quality.qualityScore === null || quality.qualityScore === undefined
      ? "No hay mediciones provinciales"
      : "Índice de calibración " + quality.qualityScore + "/100 · no es un porcentaje de cobertura";
    $("#telecom-download").textContent = quality.downloadMbps === null || quality.downloadMbps === undefined
      ? "—" : Number(quality.downloadMbps).toFixed(1) + " Mbps";
    $("#telecom-latency").textContent = quality.latencyMs === null || quality.latencyMs === undefined
      ? "—" : quality.latencyMs + " ms";
    const importedAt = quality.importedAt ? new Date(quality.importedAt) : null;
    const importLabel = importedAt && !Number.isNaN(importedAt.getTime())
      ? " · Datos descargados del origen: " + importedAt.toLocaleString("es-ES", {
        day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
      })
      : "";
    $("#telecom-current-source").textContent = quality.source
      ? quality.source + " · " + quality.sampleCount + " pruebas · ventana " + quality.measurementWindowHours
        + " h. " + quality.measurementTimeNote + importLabel
      : "La fuente de medición aún no tiene datos para esta provincia.";

    const liveIndex = data.nationalMonitor;
    $("#national-telecom-status").textContent = liveIndex?.status || "Sin datos en vivo";
    $("#national-telecom-index").textContent = liveIndex?.index === null || liveIndex?.index === undefined
      ? "—" : liveIndex.index + "/100";
    $("#national-telecom-download").textContent = liveIndex?.downloadMbps === null || liveIndex?.downloadMbps === undefined
      ? "—" : Number(liveIndex.downloadMbps).toFixed(1) + " Mbps";
    $("#national-telecom-latency").textContent = liveIndex?.latencyMs === null || liveIndex?.latencyMs === undefined
      ? "—" : Math.round(liveIndex.latencyMs) + " ms";
    $("#national-telecom-updated").textContent = liveIndex?.sourceUpdatedText
      ? "Fuente: " + liveIndex.sourceUpdatedText
      : liveIndex?.retrievedAt
        ? "Consultado " + new Date(liveIndex.retrievedAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
        : "Conexión de datos no disponible";
    $("#national-telecom-source").textContent = liveIndex
      ? liveIndex.source + ". Índice compuesto nacional, actualización anunciada cada cinco minutos; no representa una medición de tu barrio."
      : "No se pudo obtener la lectura nacional en vivo. Se mantienen las mediciones provinciales de la ventana de siete días.";

    list.replaceChildren();
    for (const province of data.provinces || []) {
      const card = document.createElement("article");
      card.className = "telecom-province-card" + (province.provinceId === current.provinceId ? " is-current" : "");
      const top = document.createElement("div");
      top.className = "telecom-province-top";
      const name = document.createElement("strong");
      name.textContent = province.provinceName;
      const speed = document.createElement("b");
      speed.textContent = province.downloadMbps === null ? "Sin datos" : Number(province.downloadMbps).toFixed(1) + " Mbps";
      top.append(name, speed);
      const detail = document.createElement("small");
      const provinceImportedAt = province.importedAt ? new Date(province.importedAt) : null;
      const importTime = provinceImportedAt && !Number.isNaN(provinceImportedAt.getTime())
        ? " · Descargado " + provinceImportedAt.toLocaleDateString("es-ES", { day: "2-digit", month: "short" })
        : "";
      detail.textContent = province.downloadMbps === null
        ? "No hay observaciones cargadas"
        : "Subida " + Number(province.uploadMbps).toFixed(1) + " Mbps · "
          + "Latencia " + province.latencyMs + " ms · " + province.sampleCount + " pruebas" + importTime;
      const bar = document.createElement("div");
      bar.className = "telecom-quality-track";
      const fill = document.createElement("span");
      fill.style.width = Math.max(0, Math.min(100, Number(province.qualityScore || 0))) + "%";
      bar.append(fill);
      const label = document.createElement("small");
      label.className = "telecom-quality-label";
      label.textContent = telecomQualityLabel(province.qualityScore)
        + (province.provinceId === current.provinceId ? " · Tu provincia" : "");
      card.append(top, detail, bar, label);
      list.append(card);
    }
    $("#telecom-province-count").textContent = (data.provinces || []).length + " territorios";
    return data;
  } catch (error) {
    list.replaceChildren();
    const failed = document.createElement("p");
    failed.className = "presence-empty";
    failed.textContent = error.message || "No se pudo consultar el estado de Internet.";
    list.append(failed);
    $("#telecom-feedback").textContent = failed.textContent;
    return null;
  }
}

$("#refresh-telecom")?.addEventListener("click", loadTelecom);

function formatPowerKw(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const number = Number(value);
  return new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 }).format(number) + " kW";
}

async function loadPowerGrid() {
  const reason = $("#power-grid-reason");
  try {
    const data = await api("/api/world/power");
    const power = data.power || {};
    $("#power-grid-location").textContent =
      (data.location?.localityName || data.location?.localityId || "Localidad")
      + " · " + (data.location?.provinceName || data.location?.provinceId || "");
    $("#power-grid-state").textContent = power.electricityAvailable ? "Con corriente" : "Sin corriente";
    $("#power-grid-state").classList.toggle("power-available", Boolean(power.electricityAvailable));
    $("#power-grid-state").classList.toggle("power-unavailable", !power.electricityAvailable);
    $("#power-grid-circuit").textContent = power.circuitCode || "Sin circuito";
    $("#power-grid-generation").textContent = power.configured
      ? formatPowerKw(power.availableGenerationKw) : "Sin configurar";
    $("#power-grid-demand").textContent = power.configured
      ? formatPowerKw(power.demandKw) : "Sin configurar";
    const supply = Math.max(0, Math.min(100, Number(power.supplyPercent) || 0));
    $("#power-grid-supply").textContent = supply + "%";
    $("#power-grid-supply-fill").style.width = supply + "%";
    $("#power-grid-mode").textContent = "Modo: " + (power.controlMode || "Control manual");
    $("#power-grid-next-change").textContent = power.estimatedNextChangeAt
      ? "Próximo cambio: " + new Date(power.estimatedNextChangeAt).toLocaleTimeString("es-ES", {
        hour: "2-digit", minute: "2-digit"
      })
      : "Próximo cambio: sin horario";
    reason.textContent = power.electricityAvailable
      ? power.configured
        ? power.mode === "rotational" ? "El circuito está dentro de su tramo energizado del ciclo." : "El circuito recibe suministro en este momento."
        : "La localidad todavía utiliza el control eléctrico manual anterior."
      : (power.outageReason || "El suministro está interrumpido.");
    reason.classList.toggle("is-outage", !power.electricityAvailable);

    const national = data.nationalReference || {};
    const observations = national.observations || [];
    const latest = observations[0];
    const formatMw = (value) => new Intl.NumberFormat("es-ES", { maximumFractionDigits: 0 }).format(value) + " MW";
    if (latest) {
      $("#national-power-date").textContent = latest.date;
      $("#national-power-available").textContent = formatMw(latest.peakAvailableMw);
      $("#national-power-demand").textContent = formatMw(latest.peakDemandMw);
      $("#national-power-deficit").textContent = formatMw(latest.peakDeficitMw);
      $("#national-power-affected").textContent = formatMw(latest.forecastAffectedMw);
    } else {
      $("#national-power-date").textContent = "Sin registros";
      for (const id of ["national-power-available", "national-power-demand", "national-power-deficit", "national-power-affected"]) {
        $("#" + id).textContent = "—";
      }
    }
    const nationalHistory = $("#national-power-history");
    nationalHistory.replaceChildren();
    for (const observation of observations) {
      const row = document.createElement("div");
      row.className = "national-power-history-row";
      const date = document.createElement("strong");
      date.textContent = observation.date;
      const detail = document.createElement("small");
      detail.textContent = "Disponible " + formatMw(observation.peakAvailableMw)
        + " · Demanda " + formatMw(observation.peakDemandMw)
        + " · Afectación " + formatMw(observation.forecastAffectedMw);
      row.append(date, detail);
      nationalHistory.append(row);
    }
    const source = national.source;
    $("#national-power-source").textContent = source
      ? source.name + ". " + (latest?.sourceNote || "") + " " + source.caveat
      : "No hay una observación nacional de referencia cargada.";

    const provincial = data.provincialReference || {};
    const records = provincial.records || [];
    const latestProvince = records[0];
    $("#provincial-power-title").textContent = "Reporte de " + (provincial.provinceName || data.location?.provinceName || "tu provincia");
    const provincialDate = latestProvince?.date || "Sin registros";
    $("#provincial-power-date").textContent = provincialDate + (latestProvince ? " · parte hasta 15:00" : "");
    const formatOptionalMw = (value) => value === null || value === undefined ? "No informado" : formatMw(value);
    if (latestProvince) {
      $("#provincial-power-max-outage").textContent = formatOptionalMw(latestProvince.maxOutageMw);
      $("#provincial-power-max-time").textContent = latestProvince.maxOutageTime
        ? "Hora " + latestProvince.maxOutageTime : "Día anterior al reporte";
      if (latestProvince.latestServedMw !== null && latestProvince.latestServedMw !== undefined) {
        $("#provincial-power-latest-label").textContent = "Demanda atendida · último dato";
        $("#provincial-power-latest").textContent = formatMw(latestProvince.latestServedMw);
        $("#provincial-power-latest-time").textContent = latestProvince.latestServedTime || "Hora no informada";
      } else {
        $("#provincial-power-latest-label").textContent = "Afectación · último dato";
        $("#provincial-power-latest").textContent = formatOptionalMw(latestProvince.latestOutageMw);
        $("#provincial-power-latest-time").textContent = latestProvince.latestOutageTime || "Hora no informada";
      }
      const low = latestProvince.serviceHoursMin;
      const high = latestProvince.serviceHoursMax;
      $("#provincial-power-service-hours").textContent =
        low !== null && low !== undefined && high !== null && high !== undefined
          ? low === high ? low + " h" : low + "–" + high + " h"
          : "No informado";
      $("#provincial-power-circuits").textContent =
        latestProvince.circuitsAffected === null || latestProvince.circuitsAffected === undefined
          ? "No informado" : String(latestProvince.circuitsAffected);
    } else {
      $("#provincial-power-max-outage").textContent = "Sin datos";
      $("#provincial-power-max-time").textContent = "";
      $("#provincial-power-latest-label").textContent = "Último dato publicado";
      $("#provincial-power-latest").textContent = "Sin datos";
      $("#provincial-power-latest-time").textContent = "";
      $("#provincial-power-service-hours").textContent = "Sin datos";
      $("#provincial-power-circuits").textContent = "Sin datos";
    }

    const highlights = $("#provincial-power-highlights");
    highlights.replaceChildren();
    if (latestProvince?.highlights?.length) {
      for (const highlight of latestProvince.highlights) {
        const item = document.createElement("p");
        item.className = "provincial-power-highlight";
        item.textContent = highlight;
        highlights.append(item);
      }
    } else {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = latestProvince
        ? "La empresa eléctrica no publicó incidencias textuales en este parte."
        : "No hay reportes accesibles para esta provincia. Pinar del Río y Guantánamo no tienen canal público legible en la fuente.";
      highlights.append(empty);
    }

    const provincialHistory = $("#provincial-power-history");
    provincialHistory.replaceChildren();
    for (const record of records) {
      const row = document.createElement("article");
      row.className = "provincial-power-history-row";
      const date = document.createElement("strong");
      date.textContent = record.date;
      const detail = document.createElement("small");
      const values = [];
      if (record.maxOutageMw !== null && record.maxOutageMw !== undefined) values.push("Máxima afectación " + formatMw(record.maxOutageMw));
      if (record.latestOutageMw !== null && record.latestOutageMw !== undefined) values.push("Última afectación " + formatMw(record.latestOutageMw));
      if (record.latestServedMw !== null && record.latestServedMw !== undefined) values.push("Demanda atendida " + formatMw(record.latestServedMw));
      if (record.serviceHoursMin !== null && record.serviceHoursMin !== undefined) {
        values.push("Servicio " + record.serviceHoursMin
          + (record.serviceHoursMax !== null && record.serviceHoursMax !== undefined && record.serviceHoursMax !== record.serviceHoursMin
            ? "–" + record.serviceHoursMax : "") + " h");
      }
      detail.textContent = values.length ? values.join(" · ") : "La empresa no informó cifras para este día.";
      row.append(date, detail);
      provincialHistory.append(row);
    }
    const provincialSource = latestProvince?.source || "Empresas eléctricas provinciales";
    const provincialCaveat = provincial.source?.caveat || "";
    const sourceLinks = latestProvince?.sourcePosts || [];
    const linksContainer = $("#provincial-power-links");
    linksContainer.replaceChildren();
    sourceLinks.forEach((value, index) => {
      try {
        const url = new URL(value);
        if (url.protocol !== "https:") return;
        const link = document.createElement("a");
        link.href = url.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Publicación original " + (index + 1) + " ↗";
        linksContainer.append(link);
      } catch {
        // Ignore malformed source URLs from the external feed.
      }
    });
    const sourceLinkText = sourceLinks.length ? " Publicaciones originales: " + linksContainer.childElementCount + "." : "";
    $("#provincial-power-source").textContent = provincial.coverageAvailable
      ? provincialSource + " · Datos recibidos " + latestProvince.feedUpdatedAt + ". " + provincialCaveat + sourceLinkText
      : "Sin reporte disponible para este territorio. " + provincialCaveat;

    const units = $("#power-grid-units");
    units.replaceChildren();
    if (!power.generationUnits?.length) {
      const empty = document.createElement("small");
      empty.className = "presence-empty";
      empty.textContent = "Todavía no hay unidades generadoras registradas para esta provincia.";
      units.append(empty);
    } else {
      for (const unit of power.generationUnits) {
        const row = document.createElement("div");
        row.className = "power-grid-unit";
        const copy = document.createElement("div");
        copy.className = "power-grid-unit-copy";
        const name = document.createElement("strong");
        name.textContent = unit.name + " · " + unit.code;
        const detail = document.createElement("small");
        detail.textContent = unit.type.toUpperCase() + " · " + formatPowerKw(unit.capacityKw)
          + " · combustible " + unit.fuelPercent + "% · condición " + unit.conditionPercent + "%";
        copy.append(name, detail);
        const state = document.createElement("span");
        state.className = "power-unit-state " + unit.status;
        state.textContent = unit.status === "online" ? "EN LÍNEA"
          : unit.status === "maintenance" ? "MANTENIMIENTO" : "FUERA DE SERVICIO";
        row.append(copy, state);
        units.append(row);
      }
    }

    const history = $("#power-grid-history");
    history.replaceChildren();
    if (!data.eventHistory?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "Todavía no hay cambios registrados en este circuito.";
      history.append(empty);
    } else {
      for (const event of data.eventHistory) {
        const row = document.createElement("article");
        row.className = "power-grid-history-row";
        const title = document.createElement("strong");
        title.textContent = event.currentAvailable ? "Suministro restablecido" : "Interrupción del suministro";
        const detail = document.createElement("small");
        const when = new Date(event.createdAt);
        detail.textContent = event.reason + " · " + (Number.isNaN(when.getTime())
          ? event.createdAt : when.toLocaleString("es-ES", {
            day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
          }));
        row.append(title, detail);
        history.append(row);
      }
    }
    return data;
  } catch (error) {
    $("#power-grid-state").textContent = "Sin datos";
    $("#power-grid-reason").textContent = error.message || "No se pudo consultar la red eléctrica.";
    return null;
  }
}

$("#refresh-power-grid")?.addEventListener("click", loadPowerGrid);

let adminPowerToken = "";
let powerAdminState = null;

function populatePowerAdminProvinces() {
  const select = $("#power-admin-province");
  const previous = select.value;
  select.replaceChildren();
  for (const province of worldCatalog) {
    const option = document.createElement("option");
    option.value = province.id;
    option.textContent = province.name;
    select.append(option);
  }
  if (worldCatalog.some((province) => province.id === previous)) select.value = previous;
  else if (telecomState?.current?.provinceId) select.value = telecomState.current.provinceId;
}

function populatePowerAdminLocalities(preferredId = "") {
  const select = $("#power-admin-circuit-locality");
  const province = worldCatalog.find((entry) => entry.id === $("#power-admin-province").value);
  const previous = preferredId || select.value;
  select.replaceChildren();
  for (const locality of province?.localities || []) {
    const option = document.createElement("option");
    option.value = locality.id;
    option.textContent = locality.name;
    select.append(option);
  }
  if ([...(select.options || [])].some((option) => option.value === previous)) select.value = previous;
}

function powerAdminHeaders() {
  return { "x-world-admin-token": adminPowerToken };
}

function loadPowerAdminResourceControls() {
  if (!powerAdminState) return;
  const localityId = $("#power-admin-circuit-locality").value;
  const companyId = $("#power-admin-resource-company").value;
  const circuit = (powerAdminState.circuits || []).find((entry) => entry.localityId === localityId);
  const company = circuit?.publicEnterprises?.find((entry) => entry.id === companyId);
  const savedResource = (powerAdminState.resourceControls || []).find((entry) =>
    entry.localityId === localityId && entry.companyId === companyId
  );
  const resources = company?.resources || savedResource || {};
  $("#power-admin-resource-staffing").value = resources.staffingCeilingPercent ?? resources.staffingCoveragePercent ?? 100;
  $("#power-admin-resource-fuel").value = resources.fuelReservePercent ?? 100;
  $("#power-admin-resource-spares").value = resources.sparePartsPercent ?? 100;
  $("#power-admin-resource-equipment").value = resources.equipmentConditionPercent ?? 100;
  $("#power-admin-resource-notes").value = resources.notes || "";
  const localityName = circuit?.localityName
    || worldCatalog.find((province) => province.id === $("#power-admin-province").value)
      ?.localities?.find((locality) => locality.id === localityId)?.name
    || localityId;
  const companyName = company?.name
    || $("#power-admin-resource-company").selectedOptions[0]?.textContent
    || companyId;
  $("#power-admin-resource-current").textContent = savedResource || company?.resources?.updatedAt
    ? "Editando " + companyName + " · " + localityName + " · actualizado " + (resources.updatedAt
      ? new Date(resources.updatedAt).toLocaleString("es-ES", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
      : "en este estado")
    : "Sin ajuste guardado para " + companyName + " en " + localityName + "; niveles base 100%.";
}

async function loadPublicSupplyLogistics() {
  const vehicleList = $("#power-admin-supply-vehicle-list");
  const deliveryList = $("#power-admin-supply-delivery-list");
  if (!vehicleList || !deliveryList || !adminPowerToken) return null;
  const provinceId = $("#power-admin-province")?.value || "";
  const localityId = $("#power-admin-circuit-locality")?.value || "";
  if (!provinceId || !localityId) return null;

  try {
    const query = "?provinceId=" + encodeURIComponent(provinceId)
      + "&localityId=" + encodeURIComponent(localityId);
    const [fleetData, deliveryData] = await Promise.all([
      api("/api/admin/public-enterprises/supply-vehicles" + query, { headers: powerAdminHeaders() }),
      api("/api/admin/public-enterprises/supply-deliveries" + query, { headers: powerAdminHeaders() })
    ]);

    vehicleList.replaceChildren();
    const vehicles = fleetData.vehicles || [];
    if (!vehicles.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "No hay camiones asignados a este almacén. Registra uno arriba para habilitar los envíos automáticos.";
      vehicleList.append(empty);
    } else {
      for (const vehicle of vehicles) {
        const row = document.createElement("article");
        row.className = "power-admin-item";
        const info = document.createElement("div");
        info.className = "power-admin-item-copy";
        const title = document.createElement("strong");
        title.textContent = vehicle.code + " · " + vehicle.name;
        const detail = document.createElement("small");
        detail.textContent = (vehicle.vehicle_type === "truck" ? "Camión" : "Furgón")
          + " · Carga " + vehicle.capacity_units + " unidades"
          + " · Combustible " + Math.round(Number(vehicle.fuel_percent) || 0) + "%"
          + " · Condición " + Math.round(Number(vehicle.condition_percent) || 0) + "%";
        const state = document.createElement("small");
        const labels = { available: "Disponible", in_transit: "En camino", arrived: "En destino · esperando descarga", maintenance: "En mantenimiento" };
        state.textContent = "Estado: " + (labels[vehicle.status] || vehicle.status)
          + " · " + fleetLocalityName(vehicle.current_province_id, vehicle.current_locality_id);
        info.append(title, detail, state);
        row.append(info);
        vehicleList.append(row);
      }
    }

    deliveryList.replaceChildren();
    const deliveries = deliveryData.deliveries || [];
    if (!deliveries.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "Este almacén todavía no tiene entregas registradas.";
      deliveryList.append(empty);
    } else {
      for (const delivery of deliveries) {
        const row = document.createElement("article");
        row.className = "power-admin-item";
        const info = document.createElement("div");
        info.className = "power-admin-item-copy";
        const title = document.createElement("strong");
        title.textContent = (delivery.resource_type === "fuel" ? "Combustible" : "Repuestos")
          + " · " + delivery.quantity_units + (delivery.resource_type === "fuel" ? " L" : " piezas");
        const statusLabels = { in_transit: "En camino", arrived: "Llegó · esperando capacidad para descargar", delivered: "Entregada", cancelled: "Cancelada" };
        const detail = document.createElement("small");
        detail.textContent = (statusLabels[delivery.status] || delivery.status)
          + " · " + fleetLocalityName(delivery.origin_province_id, delivery.origin_locality_id)
          + " → " + fleetLocalityName(delivery.destination_province_id, delivery.destination_locality_id);
        const transport = document.createElement("small");
        transport.textContent = "Vehículo " + (delivery.transport_vehicle_code || "sin vehículo")
          + " · Conductor " + (delivery.transport_staff_name || "sin asignar");
        const arrival = document.createElement("small");
        const arrivalDate = delivery.arrival_at ? new Date(delivery.arrival_at) : null;
        arrival.textContent = "Llegada estimada: " + (arrivalDate && !Number.isNaN(arrivalDate.getTime())
          ? arrivalDate.toLocaleString("es-CU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
          : "—");
        info.append(title, detail, transport, arrival);
        row.append(info);
        deliveryList.append(row);
      }
    }
    return { vehicles, deliveries };
  } catch (error) {
    vehicleList.replaceChildren();
    deliveryList.replaceChildren();
    const message = document.createElement("p");
    message.className = "feedback";
    message.textContent = error.message || "No se pudo consultar la logística de almacenes.";
    vehicleList.append(message);
    return null;
  }
}

async function loadPowerAdminState() {
  if (!adminPowerToken) return null;
  const provinceId = $("#power-admin-province").value;
  if (!provinceId) return null;
  try {
    const data = await api("/api/admin/power-grid/state?provinceId=" + encodeURIComponent(provinceId), {
      headers: powerAdminHeaders()
    });
    powerAdminState = data;
    $("#power-admin-controls").classList.remove("hidden");
    populatePowerAdminLocalities();

    const grid = data.grid || {};
    $("#power-admin-grid-mode").value = grid.defaultMode || "manual";
    $("#power-admin-generation").value = grid.availableGenerationKw ?? 0;
    $("#power-admin-demand").value = grid.totalDemandKw ?? 0;
    $("#power-admin-cycle").value = grid.rotationCycleMinutes ?? 120;
    $("#power-admin-outage").value = grid.rotationOutageMinutes ?? 0;
    $("#power-admin-grid-notes").value = grid.notes || "";

    const circuitList = $("#power-admin-circuit-list");
    circuitList.replaceChildren();
    if (!data.circuits?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "No hay circuitos configurados en esta provincia.";
      circuitList.append(empty);
    } else {
      for (const circuit of data.circuits) {
        const row = document.createElement("article");
        row.className = "power-admin-item";
        const info = document.createElement("div");
        info.className = "power-admin-item-copy";
        const title = document.createElement("strong");
        title.textContent = circuit.circuitCode + " · " + circuit.localityName;
        const detail = document.createElement("small");
        detail.textContent = "Modo " + circuit.mode + " · Prioridad " + circuit.priority
          + " · Demanda " + formatPowerKw(circuit.demandKw)
          + " · Respaldo " + formatPowerKw(circuit.backupPowerKw)
          + " · Suministro " + (Number(circuit.supplyPercent) || 0) + "%"
          + (circuit.electricityAvailable ? " · CON CORRIENTE" : " · SIN CORRIENTE")
          + (circuit.scheduledOutage ? " · CORTE ROTATIVO" : "")
          + (circuit.enabled ? " · Habilitado" : " · Deshabilitado");
        info.append(title, detail);
        const enterpriseSummary = document.createElement("small");
        const enterpriseStates = (circuit.publicEnterprises || []).map((company) =>
          company.name + ": " + (company.operatingPercent === null ? "Sin datos" : company.operatingPercent + "%")
        );
        enterpriseSummary.textContent = enterpriseStates.length
          ? "Servicios estatales: " + enterpriseStates.join(" · ")
          : "Sin servicios estatales asociados a esta localidad.";
        info.append(enterpriseSummary);
        const resourceSummary = document.createElement("small");
        resourceSummary.textContent = (circuit.publicEnterprises || []).map((company) => {
          const state = company.resources || {};
          return company.name + " [personal " + (state.staffingCoveragePercent ?? 100)
            + "% · combustible " + (state.fuelReservePercent ?? 100)
            + "% · repuestos " + (state.sparePartsPercent ?? 100)
            + "% · equipos " + (state.equipmentConditionPercent ?? 100) + "%]";
        }).join(" | ");
        if (resourceSummary.textContent) info.append(resourceSummary);
        if (circuit.outageReason) {
          const reason = document.createElement("small");
          reason.className = "power-admin-circuit-reason";
          reason.textContent = circuit.outageReason;
          info.append(reason);
        }
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "secondary-button";
        edit.textContent = "Editar";
        edit.addEventListener("click", () => {
          $("#power-admin-circuit-locality").value = circuit.localityId;
          $("#power-admin-circuit-code").value = circuit.circuitCode;
          $("#power-admin-circuit-mode").value = circuit.mode;
          $("#power-admin-circuit-priority").value = circuit.priority;
          $("#power-admin-circuit-demand").value = circuit.demandKw;
          $("#power-admin-circuit-backup").value = circuit.backupPowerKw;
          $("#power-admin-circuit-offset").value = circuit.rotationOffsetMinutes;
          $("#power-admin-circuit-enabled").checked = circuit.enabled;
        });
        row.append(info, edit);
        circuitList.append(row);
      }
    }

    const unitList = $("#power-admin-unit-list");
    unitList.replaceChildren();
    if (!data.generationUnits?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "No hay unidades generadoras registradas en esta provincia.";
      unitList.append(empty);
    } else {
      for (const unit of data.generationUnits) {
        const row = document.createElement("article");
        row.className = "power-admin-item";
        const info = document.createElement("div");
        info.className = "power-admin-item-copy";
        const title = document.createElement("strong");
        title.textContent = unit.code + " · " + unit.name;
        const detail = document.createElement("small");
        detail.textContent = unit.generationType.toUpperCase() + " · " + formatPowerKw(unit.capacityKw)
          + " · disponibilidad " + unit.availablePercent + "%"
          + " · combustible " + unit.fuelPercent + "%"
          + " · " + unit.status;
        info.append(title, detail);
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "secondary-button";
        edit.textContent = "Editar";
        edit.addEventListener("click", () => {
          $("#power-admin-unit-code").value = unit.code;
          $("#power-admin-unit-name").value = unit.name;
          $("#power-admin-unit-type").value = unit.generationType;
          $("#power-admin-unit-capacity").value = unit.capacityKw;
          $("#power-admin-unit-available").value = unit.availablePercent;
          $("#power-admin-unit-fuel").value = unit.fuelPercent;
          $("#power-admin-unit-condition").value = unit.conditionPercent;
          $("#power-admin-unit-status").value = unit.status;
        });
        row.append(info, edit);
        unitList.append(row);
      }
    }
    loadPowerAdminResourceControls();
    await loadPublicSupplyLogistics();
    $("#power-admin-auth-feedback").style.color = "var(--mint)";
    $("#power-admin-auth-feedback").textContent = "Acceso administrativo verificado para " + data.province.name + ".";
    return data;
  } catch (error) {
    powerAdminState = null;
    $("#power-admin-controls").classList.add("hidden");
    $("#power-admin-auth-feedback").style.color = "var(--danger)";
    $("#power-admin-auth-feedback").textContent = error.message || "No se pudo verificar el acceso.";
    return null;
  }
}

$("#power-admin-auth-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  adminPowerToken = $("#power-admin-token").value.trim();
  if (!adminPowerToken) return;
  populatePowerAdminProvinces();
  await loadPowerAdminState();
});

$("#power-admin-province")?.addEventListener("change", async () => {
  populatePowerAdminLocalities();
  await loadPowerAdminState();
});

$("#refresh-power-admin-state")?.addEventListener("click", loadPowerAdminState);
$("#power-admin-circuit-locality")?.addEventListener("change", async () => {
  loadPowerAdminResourceControls();
  await loadPublicSupplyLogistics();
});
$("#refresh-public-supply-logistics")?.addEventListener("click", loadPublicSupplyLogistics);
$("#power-admin-resource-company")?.addEventListener("change", loadPowerAdminResourceControls);

$("#power-admin-supply-vehicle-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminPowerToken) return;
  const feedback = $("#power-admin-supply-vehicle-feedback");
  const button = event.submitter || $("#power-admin-supply-vehicle-form button[type='submit']");
  button.disabled = true;
  feedback.style.color = "var(--muted)";
  feedback.textContent = "Registrando el camión y asignándolo al almacén...";
  let createdVehicleId = null;
  try {
    const provinceId = $("#power-admin-province").value;
    const localityId = $("#power-admin-circuit-locality").value;
    if (!provinceId || !localityId) throw new Error("Selecciona primero una provincia y localidad.");
    const vehicle = await api("/api/admin/fleet/vehicles", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        code: $("#power-admin-supply-vehicle-code").value.trim(),
        name: $("#power-admin-supply-vehicle-name").value.trim(),
        companyId: $("#power-admin-supply-vehicle-company").value,
        type: $("#power-admin-supply-vehicle-type").value,
        capacity: 1
      })
    });
    createdVehicleId = vehicle.vehicleId;
    const supplyVehicle = await api("/api/admin/public-enterprises/supply-vehicles", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        vehicleId: createdVehicleId,
        provinceId,
        localityId,
        capacityUnits: Number($("#power-admin-supply-vehicle-capacity").value)
      })
    });
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Vehículo " + supplyVehicle.vehicleCode
      + " asignado a " + fleetLocalityName(provinceId, localityId)
      + " con capacidad de " + supplyVehicle.capacityUnits + " unidades.";
    $("#power-admin-supply-vehicle-form").reset();
    $("#power-admin-supply-vehicle-capacity").value = 160;
    await loadPublicSupplyLogistics();
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = createdVehicleId
      ? (error.message || "No se pudo completar la asignación.")
        + " El vehículo de flota quedó creado con ID " + createdVehicleId + "; puedes revisar la flota y asignarlo después."
      : error.message || "No se pudo registrar el vehículo.";
  } finally {
    button.disabled = false;
  }
});

$("#power-admin-stock-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminPowerToken) return;
  const feedback = $("#power-admin-stock-feedback");
  const button = event.submitter || $("#power-admin-stock-form button[type='submit']");
  button.disabled = true;
  feedback.style.color = "var(--muted)";
  feedback.textContent = "Registrando entrada en el almacén...";
  try {
    const companyId = $("#power-admin-resource-company").value;
    const provinceId = $("#power-admin-province").value;
    const localityId = $("#power-admin-circuit-locality").value;
    const uniquePart = globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : Date.now() + "-" + Math.random().toString(16).slice(2);
    const result = await api("/api/admin/public-enterprises/stock", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        companyId, provinceId, localityId,
        resourceType: $("#power-admin-stock-type").value,
        quantityUnits: Number($("#power-admin-stock-quantity").value),
        note: $("#power-admin-stock-note").value,
        idempotencyKey: "stock-receipt:" + uniquePart
      })
    });
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Entrada registrada. Inventario: "
      + result.stock.fuel.quantityUnits + " L de combustible y "
      + result.stock.spareParts.quantityUnits + " piezas.";
    await Promise.allSettled([loadPowerAdminState(), loadPublicEnterprises()]);
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message || "No se pudo registrar la reposición.";
  } finally {
    button.disabled = false;
  }
});

$("#power-admin-maintenance-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminPowerToken) return;
  const feedback = $("#power-admin-maintenance-feedback");
  const button = event.submitter || $("#power-admin-maintenance-form button[type='submit']");
  button.disabled = true;
  feedback.style.color = "var(--muted)";
  feedback.textContent = "Publicando orden de mantenimiento...";
  try {
    const result = await api("/api/admin/public-enterprises/maintenance-orders", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        companyId: $("#power-admin-resource-company").value,
        provinceId: $("#power-admin-province").value,
        localityId: $("#power-admin-circuit-locality").value,
        title: $("#power-admin-maintenance-title").value,
        description: $("#power-admin-maintenance-description").value,
        priority: $("#power-admin-maintenance-priority").value,
        requiredWork: Number($("#power-admin-maintenance-work").value),
        fuelUnitsPerWork: Number($("#power-admin-maintenance-fuel").value),
        sparePartsUnitsPerWork: Number($("#power-admin-maintenance-parts").value)
      })
    });
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Orden creada. ID: " + result.orderId.slice(0, 12)
      + " · Ya aparece en el panel Empleo del oficio correspondiente.";
    await Promise.allSettled([loadPowerAdminState(), loadJobs(), loadPublicEnterprises()]);
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message || "No se pudo crear la orden.";
  } finally {
    button.disabled = false;
  }
});

$("#power-admin-resource-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminPowerToken) return;
  const feedback = $("#power-admin-resource-feedback");
  const button = event.submitter || $("#power-admin-resource-form button[type='submit']");
  button.disabled = true;
  feedback.style.color = "var(--muted)";
  feedback.textContent = "Actualizando los recursos de la empresa estatal...";
  try {
    const result = await api("/api/admin/public-enterprises/resources", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        companyId: $("#power-admin-resource-company").value,
        provinceId: $("#power-admin-province").value,
        localityId: $("#power-admin-circuit-locality").value,
        staffingCoveragePercent: Number($("#power-admin-resource-staffing").value),
        fuelReservePercent: Number($("#power-admin-resource-fuel").value),
        sparePartsPercent: Number($("#power-admin-resource-spares").value),
        equipmentConditionPercent: Number($("#power-admin-resource-equipment").value),
        notes: $("#power-admin-resource-notes").value
      })
    });
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Recursos guardados. Nueva capacidad operativa: "
      + (result.operation?.operatingPercent ?? "—") + "%.";
    await Promise.allSettled([loadPowerAdminState(), loadPowerGrid(), loadPublicEnterprises()]);
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message || "No se pudieron guardar los recursos.";
  } finally {
    button.disabled = false;
  }
});

$("#power-admin-grid-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminPowerToken) return;
  const feedback = $("#power-admin-grid-feedback");
  const button = event.submitter || $("#power-admin-grid-form button[type='submit']");
  button.disabled = true;
  feedback.textContent = "Actualizando el despacho provincial...";
  try {
    await api("/api/admin/power-grid/province", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        provinceId: $("#power-admin-province").value,
        defaultMode: $("#power-admin-grid-mode").value,
        availableGenerationKw: Number($("#power-admin-generation").value),
        totalDemandKw: Number($("#power-admin-demand").value),
        rotationCycleMinutes: Number($("#power-admin-cycle").value),
        rotationOutageMinutes: Number($("#power-admin-outage").value),
        notes: $("#power-admin-grid-notes").value
      })
    });
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Despacho guardado. Los circuitos heredados han recalculado su suministro.";
    await Promise.allSettled([loadPowerAdminState(), loadPowerGrid(), loadPublicEnterprises()]);
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message || "No se pudo guardar el despacho.";
  } finally {
    button.disabled = false;
  }
});

$("#power-admin-circuit-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminPowerToken) return;
  const feedback = $("#power-admin-circuit-feedback");
  const button = event.submitter || $("#power-admin-circuit-form button[type='submit']");
  button.disabled = true;
  feedback.textContent = "Guardando circuito y aplicando el despacho...";
  try {
    await api("/api/admin/power-grid/circuit", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        provinceId: $("#power-admin-province").value,
        localityId: $("#power-admin-circuit-locality").value,
        circuitCode: $("#power-admin-circuit-code").value,
        mode: $("#power-admin-circuit-mode").value,
        priority: Number($("#power-admin-circuit-priority").value),
        demandKw: Number($("#power-admin-circuit-demand").value),
        backupPowerKw: Number($("#power-admin-circuit-backup").value),
        rotationOffsetMinutes: Number($("#power-admin-circuit-offset").value),
        enabled: $("#power-admin-circuit-enabled").checked
      })
    });
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Circuito guardado y suministro local actualizado.";
    await Promise.allSettled([loadPowerAdminState(), loadPowerGrid(), loadPublicEnterprises()]);
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message || "No se pudo guardar el circuito.";
  } finally {
    button.disabled = false;
  }
});

$("#power-admin-generator-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminPowerToken) return;
  const feedback = $("#power-admin-generator-feedback");
  const button = event.submitter || $("#power-admin-generator-form button[type='submit']");
  button.disabled = true;
  feedback.textContent = "Guardando unidad generadora...";
  try {
    await api("/api/admin/power-grid/generation-unit", {
      method: "POST",
      headers: powerAdminHeaders(),
      body: JSON.stringify({
        provinceId: $("#power-admin-province").value,
        unitCode: $("#power-admin-unit-code").value,
        name: $("#power-admin-unit-name").value,
        generationType: $("#power-admin-unit-type").value,
        capacityKw: Number($("#power-admin-unit-capacity").value),
        availablePercent: Number($("#power-admin-unit-available").value),
        fuelPercent: Number($("#power-admin-unit-fuel").value),
        conditionPercent: Number($("#power-admin-unit-condition").value),
        status: $("#power-admin-unit-status").value
      })
    });
    feedback.style.color = "var(--mint)";
    feedback.textContent = "Unidad generadora guardada. Capacidad provincial y circuitos afectados recalculados.";
    await Promise.allSettled([loadPowerAdminState(), loadPowerGrid(), loadPublicEnterprises()]);
  } catch (error) {
    feedback.style.color = "var(--danger)";
    feedback.textContent = error.message || "No se pudo guardar la unidad generadora.";
  } finally {
    button.disabled = false;
  }
});

let publicEnterpriseState = null;

const PUBLIC_ENTERPRISE_STATUS_LABELS = {
  operational: "Operativa",
  strained: "Con dificultades",
  limited: "Funcionamiento limitado",
  critical: "Operación crítica",
  stopped: "Paralizada"
};

function renderPublicEnterpriseCards(companies, container) {
  container.replaceChildren();
  if (!companies?.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "No hay datos de operación para las empresas públicas de esta localidad.";
    container.append(empty);
    return;
  }

  for (const company of companies) {
    const operation = company.operation;
    const card = document.createElement("article");
    card.className = "public-enterprise-card";
    const top = document.createElement("div");
    top.className = "public-enterprise-top";
    const copy = document.createElement("div");
    copy.className = "public-enterprise-copy";
    const sector = document.createElement("small");
    sector.textContent = company.sector || "SERVICIO PÚBLICO";
    const name = document.createElement("strong");
    name.textContent = company.name;
    copy.append(sector, name);
    const badge = document.createElement("span");
    badge.className = "public-enterprise-status " + (operation?.status || "unknown");
    badge.textContent = operation?.statusLabel || "Sin datos";
    top.append(copy, badge);

    const summary = document.createElement("p");
    summary.className = "public-enterprise-impact";
    summary.textContent = operation?.impactSummary || company.serviceImpact || company.description || "";

    const meter = document.createElement("div");
    meter.className = "public-enterprise-meter";
    const fill = document.createElement("span");
    const percent = Math.max(0, Math.min(100, Number(operation?.operatingPercent) || 0));
    fill.style.width = percent + "%";
    meter.append(fill);

    const meta = document.createElement("div");
    meta.className = "public-enterprise-meta";
    const capacity = document.createElement("strong");
    capacity.textContent = operation ? percent + "% de capacidad operativa simulada" : "Capacidad sin calcular";
    meta.append(capacity);

    card.append(top, summary, meter, meta);
    const resources = operation?.resources;
    const staffing = company.staffing || operation?.staffing;
    if (staffing) {
      const staffingLine = document.createElement("small");
      staffingLine.className = "public-enterprise-resource-line";
      staffingLine.textContent = "Guardia " + staffing.shiftLabel + ": "
        + staffing.staffOnDutyCount + "/" + staffing.requiredStaffCount
        + " · NPC " + staffing.npcStaffOnDutyCount
        + " · jugadores en turno " + staffing.playerOnShiftCount
        + " · empleados " + staffing.playerEmployeesCount;
      card.append(staffingLine);
      if (staffing.npcRoster?.length) {
        const rosterLine = document.createElement("small");
        rosterLine.className = "public-enterprise-resource-line";
        rosterLine.textContent = "Guardia NPC: " + staffing.npcRoster.slice(0, 4)
          .map((npc) => npc.displayName + " · " + npc.jobTitle).join(" | ");
        card.append(rosterLine);
      }
    }
    if (resources) {
      const resourceLine = document.createElement("small");
      resourceLine.className = "public-enterprise-resource-line";
      resourceLine.textContent = "Cobertura efectiva " + resources.staffingCoveragePercent
        + "% · combustible " + resources.fuelReservePercent
        + "% · repuestos " + resources.sparePartsPercent
        + "% · equipos " + resources.equipmentConditionPercent + "%";
      card.append(resourceLine);
      if (resources.stock) {
        const stockLine = document.createElement("small");
        stockLine.className = "public-enterprise-resource-line";
        stockLine.textContent = "Almacén: " + resources.stock.fuel.quantityUnits + "/"
          + resources.stock.fuel.capacityUnits + " L de combustible · "
          + resources.stock.spareParts.quantityUnits + "/"
          + resources.stock.spareParts.capacityUnits + " piezas.";
        card.append(stockLine);
      }
    }
    const restrictions = operation?.activeRestrictions || [];
    if (restrictions.length) {
      const list = document.createElement("ul");
      list.className = "public-enterprise-restrictions";
      for (const restriction of restrictions) {
        const item = document.createElement("li");
        item.textContent = restriction;
        list.append(item);
      }
      card.append(list);
    }
    container.append(card);
  }
}

async function loadPublicEnterprises() {
  const list = $("#public-enterprise-list");
  if (!list) return null;
  const feedback = $("#public-enterprise-feedback");
  feedback.textContent = "";
  try {
    const data = await api("/api/world/public-enterprises");
    publicEnterpriseState = data;
    renderPublicEnterpriseCards(data.companies, list);
    if (data.inTransit) {
      feedback.textContent = "Estás viajando: el estado mostrado corresponde a tu última ubicación guardada hasta completar el trayecto.";
    } else {
      const electricity = data.utilities?.electricityAvailable ? "corriente disponible" : "apagón";
      const network = data.utilities?.mobileNetworkAvailable
        ? (data.utilities.networkStatus || "Internet disponible") : "Internet sin señal";
      feedback.textContent = "Estado compartido de " + electricity + " y " + network + " en esta localidad.";
    }
    return data;
  } catch (error) {
    list.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = error.message || "No se pudo consultar el funcionamiento de las empresas estatales.";
    list.append(empty);
    feedback.textContent = empty.textContent;
    return null;
  }
}

$("#refresh-public-enterprises")?.addEventListener("click", loadPublicEnterprises);

const HOUSING_TENURE_LABELS = {
  assigned: "RESIDENCIA ASIGNADA",
  owned: "VIVIENDA PROPIA",
  rented: "ALQUILER",
  family: "VIVIENDA FAMILIAR"
};
const HOUSING_TYPE_LABELS = {
  apartment: "Apartamento",
  house: "Casa",
  room: "Habitación"
};
let housingState = null;

function resolveLocationName(provinceId, localityId) {
  const province = worldCatalog.find((item) => item.id === provinceId);
  const locality = province?.localities?.find((item) => item.id === localityId);
  return (locality?.name || localityId) + " · " + (province?.name || provinceId);
}

async function loadHousing() {
  const historyList = $("#housing-history-list");
  try {
    const data = await api("/api/housing");
    housingState = data;
    const home = data.residence;
    $("#housing-address-title").textContent = home.address || "Dirección pendiente";
    $("#housing-location").textContent = home.neighborhood + " · " + home.localityName + " · " + home.provinceName;
    $("#housing-tenure").textContent = HOUSING_TENURE_LABELS[home.tenureType] || home.tenureType.toUpperCase();
    $("#housing-type").textContent = HOUSING_TYPE_LABELS[home.dwellingType] || home.dwellingType;
    $("#housing-meter").textContent = home.powerMeterId;
    $("#housing-neighborhood").textContent = home.neighborhood;

    const services = data.services || {};
    $("#housing-electricity").textContent = services.electricityAvailable ? "Disponible" : "Apagón";
    $("#housing-electricity-note").textContent = services.electricityAvailable
      ? "Suministro activo en la dirección registrada"
      : (services.outageReason || "El suministro del hogar está interrumpido");
    const quality = services.networkQuality || {};
    $("#housing-network").textContent = services.mobileNetworkAvailable
      ? (quality.status || "Disponible") : "Sin señal";
    $("#housing-network-note").textContent = quality.downloadMbps !== null && quality.downloadMbps !== undefined
      ? Number(quality.downloadMbps).toFixed(1) + " Mbps observados · " + quality.latencyMs + " ms de latencia"
      : "Sin mediciones provinciales";
    $("#housing-charger").textContent = data.charger?.isCharging ? "Cargando" : data.charger?.canCharge ? "Disponible" : "Desconectado";
    $("#housing-charger-note").textContent = data.charger?.reason || "Estado del cargador doméstico";
    const water = services.water || {};
    const waterMeter = water.householdMeter || {};
    const waterStatusLabels = {
      stable: "Disponible",
      low_pressure: "Baja presión",
      restricted: "Suministro limitado",
      outage: "Sin agua",
      unconfigured: "Sin red configurada"
    };
    $("#housing-water").textContent = !home.waterConnected
      ? "Sin acometida"
      : water.status === "unconfigured"
        ? "Sin red configurada"
        : water.available
          ? (waterStatusLabels[water.status] || "Servicio activo")
          : "Sin suministro";
    const sectorLabel = water.sectorConfigured
      ? "Sector " + water.sectorNeighborhood + " · tuberías " + water.pipeConditionPercent +
        "% · válvula " + (water.valveOpen ? "abierta" : "cerrada") + " · "
      : "";
    $("#housing-water-note").textContent = water.status === "unconfigured"
      ? "El acueducto de esta localidad todavía no está configurado"
      : sectorLabel + "Presión " + (water.pressurePercent ?? 0) + "% · Consumo " +
        Number(waterMeter.periodConsumptionM3 || 0).toFixed(3) + " m³ en el último período · Total " +
        Number(waterMeter.cumulativeConsumptionM3 || 0).toFixed(3) + " m³";

    $("#housing-neighborhood-input").value = home.neighborhood || "";
    $("#housing-street-input").value = home.streetName || "";
    $("#housing-number-input").value = home.streetNumber || "";
    $("#housing-building-input").value = home.buildingName || "";
    $("#housing-apartment-input").value = home.apartment || "";
    $("#housing-type-input").value = home.dwellingType || "apartment";

    const isMoving = !data.homeIsCurrentLocation && data.canMoveResidence;
    $("#housing-move-confirm-wrap").classList.toggle("hidden", !isMoving);
    $("#housing-move-confirm").checked = false;
    $("#housing-move-hint").textContent = isMoving
      ? "Tu domicilio está en " + home.localityName + ". Ahora estás en "
        + data.currentLocation.localityName + ". Confirma para trasladar aquí tu residencia principal y el cargador doméstico."
      : data.travelStatus === "in_transit"
        ? "La gestión del domicilio se habilita cuando llegues a tu destino."
        : "Puedes corregir los datos de tu domicilio registrado. Para mudarte, primero viaja a la localidad de destino.";
    $("#housing-save").textContent = isMoving ? "Confirmar mudanza →" : "Guardar domicilio →";

    historyList.replaceChildren();
    const history = data.history || [];
    if (!history.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "Todavía no has cambiado tu residencia. Esta es tu primera vivienda registrada.";
      historyList.append(empty);
    } else {
      for (const move of history) {
        const row = document.createElement("article");
        row.className = "housing-history-row";
        const heading = document.createElement("strong");
        heading.textContent = resolveLocationName(move.toProvinceId, move.toLocalityId);
        const details = document.createElement("small");
        const date = new Date(move.changedAt);
        details.textContent = move.fromAddress + " → " + move.toAddress + " · "
          + resolveLocationName(move.fromProvinceId, move.fromLocalityId)
          + " · " + (Number.isNaN(date.getTime()) ? move.changedAt : date.toLocaleString("es-ES", {
            day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
          }));
        row.append(heading, details);
        historyList.append(row);
      }
    }
    $("#housing-feedback").textContent = "";
    return data;
  } catch (error) {
    $("#housing-address-title").textContent = "Vivienda no disponible";
    if (historyList) {
      historyList.replaceChildren();
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = error.message || "No se pudo consultar tu dirección.";
      historyList.append(empty);
    }
    $("#housing-feedback").textContent = error.message || "No se pudo consultar tu vivienda.";
    return null;
  }
}

$("#refresh-housing")?.addEventListener("click", loadHousing);

$("#housing-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!housingState) return;
  const isMoving = !housingState.homeIsCurrentLocation && housingState.canMoveResidence;
  if (isMoving && !$("#housing-move-confirm").checked) {
    $("#housing-feedback").textContent = "Confirma la mudanza para trasladar tu residencia a la ubicación actual.";
    return;
  }

  const button = $("#housing-save");
  button.disabled = true;
  $("#housing-feedback").style.color = "var(--muted)";
  $("#housing-feedback").textContent = isMoving ? "Registrando tu mudanza..." : "Guardando el domicilio...";
  try {
    const result = await api("/api/housing/residence", {
      method: "PATCH",
      body: JSON.stringify({
        neighborhood: $("#housing-neighborhood-input").value,
        streetName: $("#housing-street-input").value,
        streetNumber: $("#housing-number-input").value,
        buildingName: $("#housing-building-input").value,
        apartment: $("#housing-apartment-input").value,
        dwellingType: $("#housing-type-input").value,
        moveResidence: isMoving
      })
    });
    $("#housing-feedback").style.color = "var(--mint)";
    $("#housing-feedback").textContent = result.moved
      ? "Mudanza registrada. Tu nueva vivienda ya está vinculada a esta localidad."
      : "Dirección actualizada correctamente.";
    await Promise.allSettled([loadHousing(), loadPhone(), loadServices()]);
  } catch (error) {
    $("#housing-feedback").style.color = "var(--danger)";
    $("#housing-feedback").textContent = error.message || "No se pudo guardar el domicilio.";
  } finally {
    button.disabled = false;
  }
});

function formatWorldEventDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Fecha no disponible";
  return new Intl.DateTimeFormat("es", {
    day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
  }).format(date);
}

async function loadWorldEvents() {
  const list = $("#world-events-list");
  if (!list) return;
  try {
    const feed = await api("/api/world/events");
    const place = feed.locality;
    $("#world-bulletin-location").textContent = place.localityName + " · " + place.provinceName;
    $("#world-bulletin-count").textContent = feed.inTransit
      ? "Boletín pausado durante el viaje"
      : feed.activeCount + " incidencias activas · " + feed.events.length + " avisos recientes";
    $("#world-bulletin-updated").textContent = "Actualizado " + formatWorldEventDate(feed.publishedAt);
    list.replaceChildren();

    if (feed.inTransit) {
      const empty = document.createElement("p");
      empty.className = "world-events-empty";
      empty.textContent = "Cuando llegues a tu destino aparecerán los avisos de esa localidad.";
      list.append(empty);
      return feed;
    }

    if (!feed.events.length) {
      const empty = document.createElement("p");
      empty.className = "world-events-empty";
      empty.textContent = "No hay averías registradas en los últimos siete días. Los servicios locales están bajo seguimiento.";
      list.append(empty);
      return feed;
    }

    feed.events.forEach((event) => {
      const card = document.createElement("article");
      card.className = "world-event-card " + (event.status === "open" ? "is-active" : "is-resolved");

      const icon = document.createElement("span");
      icon.className = "world-event-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = event.category === "electricity" ? "⚡" : "📡";

      const content = document.createElement("div");
      content.className = "world-event-content";

      const heading = document.createElement("div");
      heading.className = "world-event-heading";
      const title = document.createElement("strong");
      title.textContent = event.title;
      const badge = document.createElement("span");
      badge.className = "world-event-badge " + (event.status === "open" ? "is-active" : "is-resolved");
      badge.textContent = event.statusLabel;
      heading.append(title, badge);

      const description = document.createElement("p");
      description.textContent = event.description || "Incidencia registrada por el servidor.";

      const meta = document.createElement("div");
      meta.className = "world-event-meta";
      const timestamp = document.createElement("time");
      timestamp.dateTime = event.resolvedAt || event.createdAt;
      timestamp.textContent = formatWorldEventDate(event.resolvedAt || event.createdAt);
      meta.append(timestamp);

      if (event.status === "open") {
        const progress = document.createElement("span");
        progress.textContent = "Reparación: " + event.completedWork + "/" + event.requiredWork;
        meta.append(progress);

        const track = document.createElement("div");
        track.className = "world-event-progress";
        const fill = document.createElement("span");
        fill.style.width = Math.max(0, Math.min(100, Number(event.progressPercent) || 0)) + "%";
        track.append(fill);
        content.append(heading, description, meta, track);
      } else {
        content.append(heading, description, meta);
      }

      card.append(icon, content);
      list.append(card);
    });
    return feed;
  } catch (error) {
    $("#world-bulletin-count").textContent = "No se pudo actualizar";
    $("#world-bulletin-updated").textContent = "—";
    list.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "world-events-empty";
    empty.textContent = error.message || "El boletín no está disponible.";
    list.append(empty);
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

// Posiciones ilustrativas para las provincias sobre la carta 2D del archipiélago.
// Son puntos de navegación de interfaz, no coordenadas cartográficas oficiales.
const MAP_MARKER_POSITIONS = {
  "pinar-del-rio": [12, 49],
  "artemisa": [23, 49],
  "la-habana": [30, 52],
  "mayabeque": [36, 55],
  "matanzas": [44, 56],
  "villa-clara": [54, 59],
  "cienfuegos": [56, 65],
  "sancti-spiritus": [62, 62],
  "ciego-de-avila": [68, 64],
  "camaguey": [75, 66],
  "las-tunas": [81, 66],
  "granma": [84, 73],
  "holguin": [88, 68],
  "santiago-de-cuba": [92, 75],
  "guantanamo": [96, 75],
  "isla-de-la-juventud": [20, 78]
};

function renderMapMarkers() {
  const layer = $("#map-markers");
  if (!layer) return;
  layer.replaceChildren();

  worldCatalog.forEach((province) => {
    const position = MAP_MARKER_POSITIONS[province.id];
    if (!position) return;
    const selected = $("#province-select").value === province.id;
    const marker = document.createElement("button");
    marker.type = "button";
    marker.className = "map-marker" + (selected ? " selected" : "");
    marker.style.left = position[0] + "%";
    marker.style.top = position[1] + "%";
    marker.setAttribute("aria-label", "Seleccionar " + province.name);
    marker.setAttribute("aria-pressed", String(selected));
    marker.title = province.name;
    const dot = document.createElement("span");
    dot.className = "map-marker-dot";
    const name = document.createElement("span");
    name.className = "map-marker-name";
    name.textContent = province.name;
    marker.append(dot, name);
    marker.addEventListener("click", () => {
      $("#province-select").value = province.id;
      activeRegion = province.region;
      renderLocalities();
      renderProvinceNavigator();
    });
    layer.append(marker);
  });
}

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

  renderMapMarkers();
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

function fleetLocalityName(provinceId, localityId) {
  const province = worldCatalog.find((item) => item.id === provinceId);
  const locality = province?.localities.find((item) => item.id === localityId);
  return (locality?.name || localityId) + (province ? " · " + province.name : "");
}

function fleetMeter(label, value, tone = "") {
  const wrapper = document.createElement("div");
  wrapper.className = "fleet-meter";
  const line = document.createElement("div");
  line.className = "fleet-meter-label";
  const name = document.createElement("span");
  name.textContent = label;
  const amount = document.createElement("strong");
  const percent = Math.max(0, Math.min(100, Number(value) || 0));
  amount.textContent = Math.round(percent) + "%";
  line.append(name, amount);
  const track = document.createElement("div");
  track.className = "fleet-meter-track " + tone;
  const fill = document.createElement("span");
  fill.style.width = percent + "%";
  track.append(fill);
  wrapper.append(line, track);
  return wrapper;
}

async function loadFleetPanel() {
  const routesEl = $("#fleet-route-list");
  const vehiclesEl = $("#fleet-vehicle-list");
  const maintenanceEl = $("#fleet-maintenance-list");
  const feedback = $("#fleet-feedback");
  if (!routesEl || !vehiclesEl || !maintenanceEl) return;
  feedback.textContent = "";
  try {
    const data = await api("/api/transport");
    routesEl.replaceChildren();
    vehiclesEl.replaceChildren();
    maintenanceEl.replaceChildren();
    const location = data.location || {};
    const travel = await api("/api/travel").catch(() => ({ status: "unknown" }));
    const inTransit = travel.status === "in_transit";
    const publicService = data.publicService || null;
    const publicCapacity = publicService ? Number(publicService.operatingPercent) : 100;
    const serviceStopped = publicCapacity < 25;
    $("#fleet-public-service-title").textContent = publicService
      ? "Transporte provincial · " + publicService.statusLabel + " · " + publicCapacity + "%"
      : "Estado del transporte público";
    const fleetFuelNote = publicService
      ? "Reserva de combustible estatal: " + Number(publicService.fuelReservePercent ?? 100) + "%."
      : "";
    $("#fleet-public-service-note").textContent = [
      ...(publicService?.activeRestrictions || []),
      fleetFuelNote || publicService?.impactSummary || "Servicio público disponible en condiciones normales."
    ].filter(Boolean).join(" ");
    $("#fleet-public-service-status").classList.toggle("degraded", publicCapacity < 75);
    $("#fleet-public-service-status").classList.toggle("stopped", serviceStopped);

    if (!data.routes?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "Todavía no existen líneas de transporte en esta localidad.";
      routesEl.append(empty);
    }

    (data.routes || []).forEach((route) => {
      const card = document.createElement("article");
      card.className = "fleet-route-card";
      const head = document.createElement("div");
      head.className = "fleet-route-head";
      const icon = document.createElement("span");
      icon.className = "fleet-route-icon";
      icon.textContent = "🚌";
      const copy = document.createElement("div");
      copy.className = "fleet-route-copy";
      const title = document.createElement("strong");
      title.textContent = route.name;
      const number = document.createElement("small");
      number.textContent = route.vehicle_code ? route.vehicle_code : "Línea sin vehículo asignado";
      copy.append(title, number);
      const badge = document.createElement("span");
      const vehicleOperational = route.vehicle_id && route.vehicle_status === "active" && Number(route.fuel_percent) > 0 && Number(route.condition_percent) > 0;
      const operational = Boolean(vehicleOperational) && !serviceStopped;
      badge.className = "fleet-status " + (operational ? (publicCapacity < 50 ? "warning" : "good") : "warning");
      badge.textContent = !vehicleOperational ? "VEHÍCULO FUERA DE SERVICIO"
        : serviceStopped ? "SERVICIO PÚBLICO PARALIZADO"
          : publicCapacity < 50 ? "SERVICIO LIMITADO" : "EN SERVICIO";
      head.append(icon, copy, badge);

      const path = document.createElement("div");
      path.className = "fleet-route-path";
      const from = document.createElement("span");
      from.textContent = fleetLocalityName(route.origin_province_id, route.origin_locality_id);
      const arrow = document.createElement("b");
      arrow.textContent = "➜";
      const to = document.createElement("span");
      to.textContent = fleetLocalityName(route.destination_province_id, route.destination_locality_id);
      path.append(from, arrow, to);

      const meta = document.createElement("div");
      meta.className = "fleet-route-meta";
      const fare = document.createElement("span");
      fare.textContent = "Tarifa: " + (Number(route.fare_cents || 0) / 100).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " CUP";
      const interval = document.createElement("span");
      interval.textContent = "Frecuencia: " + Number(route.interval_minutes || 30) + " min";
      meta.append(fare, interval);

      const action = document.createElement("button");
      action.type = "button";
      action.className = "primary-button fleet-board-button";
      const atOrigin = location.province_id === route.origin_province_id && location.locality_id === route.origin_locality_id;
      action.textContent = inTransit ? "Ya estás viajando"
        : serviceStopped ? "Transporte paralizado"
          : atOrigin ? publicCapacity < 50 ? "Abordar · servicio lento →" : "Subir al vehículo →"
            : "Viaja primero a la terminal";
      action.disabled = !operational || !atOrigin || inTransit;
      action.addEventListener("click", async () => {
        action.disabled = true;
        feedback.textContent = "";
        try {
          const result = await api("/api/transport/routes/" + encodeURIComponent(route.id) + "/board", {
            method: "POST",
            body: JSON.stringify({})
          });
          feedback.textContent = "¡Viaje iniciado! Llegada estimada: "
            + new Date(result.arrivalAt).toLocaleTimeString()
            + ". Reserva de combustible estatal restante: "
            + Number(result.enterpriseFuelReserveRemainingPercent ?? 100) + "%.";
          await Promise.allSettled([loadTravel(), loadWorld(), loadServices(), syncPresence()]);
          await loadFleetPanel();
        } catch (error) {
          feedback.textContent = error.message;
          action.disabled = false;
        }
      });
      card.append(head, path, meta);
      if (route.vehicle_id) {
        const condition = fleetMeter("Estado mecánico", route.condition_percent, "condition");
        const fuel = fleetMeter("Combustible", route.fuel_percent, "fuel");
        card.append(condition, fuel);
      } else {
        const note = document.createElement("p");
        note.className = "fleet-card-note";
        note.textContent = "Esta línea espera la asignación de un vehículo.";
        card.append(note);
      }
      card.append(action);
      routesEl.append(card);
    });

    if (!data.vehicles?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "La empresa todavía no ha incorporado vehículos.";
      vehiclesEl.append(empty);
    }
    (data.vehicles || []).forEach((vehicle) => {
      const card = document.createElement("article");
      card.className = "fleet-vehicle-card";
      const head = document.createElement("div");
      head.className = "fleet-vehicle-head";
      const icon = document.createElement("span");
      icon.textContent = ({ bus: "🚌", minibus: "🚐", truck: "🚚", van: "🚐", service: "🛠️" })[vehicle.vehicle_type] || "🚍";
      const title = document.createElement("strong");
      title.textContent = vehicle.code + " · " + vehicle.name;
      head.append(icon, title);
      const meta = document.createElement("p");
      meta.className = "muted";
      meta.textContent = String(vehicle.vehicle_type).toUpperCase() + " · " + vehicle.capacity + " plazas · " + (vehicle.route_name || "Sin ruta asignada");
      const status = document.createElement("span");
      status.className = "fleet-status " + (vehicle.status === "active" ? "good" : "warning");
      status.textContent = vehicle.status === "active" ? "OPERATIVO" : vehicle.status === "maintenance" ? "EN TALLER" : "FUERA DE SERVICIO";
      card.append(head, meta, status, fleetMeter("Combustible", vehicle.fuel_percent, "fuel"), fleetMeter("Condición", vehicle.condition_percent, "condition"));
      vehiclesEl.append(card);
    });

    if (!data.maintenance?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "No hay vehículos esperando reparación.";
      maintenanceEl.append(empty);
    }
    (data.maintenance || []).forEach((task) => {
      const card = document.createElement("article");
      card.className = "fleet-maintenance-card";
      const title = document.createElement("strong");
      title.textContent = task.vehicle_code + " · " + task.title;
      const description = document.createElement("p");
      description.className = "muted";
      description.textContent = task.description || "Orden de taller pendiente de atención.";
      const status = document.createElement("span");
      status.className = "fleet-status warning";
      status.textContent = task.status === "in_progress" ? "EN REPARACIÓN" : "PENDIENTE";
      card.append(title, description, status);
      maintenanceEl.append(card);
    });
  } catch (error) {
    [routesEl, vehiclesEl, maintenanceEl].forEach((element) => {
      element.replaceChildren();
      const message = document.createElement("p");
      message.className = "presence-empty";
      message.textContent = error.message;
      element.append(message);
    });
    feedback.textContent = error.message;
  }
}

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
  const mobileUnreadBadge = $("#mobile-chat-unread-badge");
  if (mobileUnreadBadge) {
    mobileUnreadBadge.textContent = unreadTotal > 99 ? "99+" : String(unreadTotal);
    mobileUnreadBadge.classList.toggle("hidden", unreadTotal === 0);
    mobileUnreadBadge.setAttribute("aria-label", unreadTotal + " mensajes sin leer");
  }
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
    if (data.network) {
      const connection = data.network.available
        ? "Tu Internet: " + data.network.status + " · " + Number(data.network.downloadMbps || 0).toFixed(1) + " Mbps"
        : "Tu Internet está sin señal; los mensajes quedan en cola.";
      $("#chat-contact-status").textContent = connection;
      $("#chat-contact-status").title = data.network.latencyMs ? "Latencia observada " + data.network.latencyMs + " ms" : connection;
    }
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
        const state = !message.outgoing
          ? "Recibido"
          : message.readAt ? "✓✓ Leído"
            : message.deliveredAt ? "✓✓ Entregado"
              : message.sendStatus === "queued" ? "◷ En cola · sin señal"
                : message.sendStatus === "sending"
                  ? "◌ Enviando" + (message.remainingMs > 0 ? " · " + Math.ceil(message.remainingMs / 1000) + " s" : "…")
                  : "✓ Enviado";
        meta.className = "message-meta " + (message.sendStatus || "sent");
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
  const recipientId = selectedContactId;
  if (!recipientId || !text) return;

  const pendingIdentity = recipientId + ":" + text;
  if (!pendingChatMessage || pendingChatMessage.identity !== pendingIdentity) {
    pendingChatMessage = {
      identity: pendingIdentity,
      clientMessageId: crypto.randomUUID?.()
        || ("chat-" + Date.now() + "-" + Math.random().toString(36).slice(2))
    };
  }

  button.disabled = true;
  $("#chat-feedback").textContent = "";
  try {
    const result = await api("/api/messages", {
      method: "POST",
      body: JSON.stringify({
        recipientId,
        text,
        clientMessageId: pendingChatMessage.clientMessageId
      })
    });
    pendingChatMessage = null;
    input.value = "";
    await loadConversation();
    if (result.message?.status === "queued") {
      $("#chat-feedback").textContent = "Sin señal. El mensaje quedó guardado y se enviará cuando regrese la conexión.";
    } else if (result.message?.status === "sending") {
      $("#chat-feedback").textContent = "Enviando por la red móvil...";
    }
  } catch (error) {
    $("#chat-feedback").textContent = error.message || "El mensaje no pudo confirmarse. Se conservará el intento para evitar duplicarlo.";
    if (!(error instanceof TypeError)) pendingChatMessage = null;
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
  const networkOk = Boolean(marketData.mobileNetworkAvailable);
  const phoneOk = Boolean(phoneState?.poweredOn && phoneState?.batteryPercent > 0);
  const commerce = marketData.publicService || null;
  const commercePercent = commerce ? Number(commerce.operatingPercent) : 100;
  const commerceCritical = commercePercent < 50;
  const commerceStopped = commercePercent < 25;
  const serviceText = commerce
    ? " · Comercio estatal " + commerce.statusLabel + " (" + commercePercent + "%)"
    : "";
  $("#market-network-status").textContent = !networkOk
    ? "Red móvil interrumpida · No se pueden realizar pagos" + serviceText
    : !phoneOk
      ? "Necesitas el teléfono encendido para pagar" + serviceText
      : "Red móvil disponible · Teléfono operativo" + serviceText;
  $("#market-network-status").classList.toggle("service-degraded", Boolean(commerce && commercePercent < 75));
  $("#market-network-status").classList.toggle("service-stopped", commerceStopped);
  const stockStatus = $("#market-stock-status");
  if (stockStatus) {
    const available = Number(commerce?.availableProducts ?? 0);
    const total = Number(commerce?.totalProducts ?? 0);
    const outOfStock = Number(commerce?.outOfStockProducts ?? 0);
    const incoming = Number(commerce?.incomingUnits ?? 0);
    stockStatus.textContent = total
      ? available + "/" + total + " productos disponibles"
        + (incoming > 0 ? " · " + incoming + " unidades en reparto" : "")
        + (outOfStock > 0 ? " · " + outOfStock + " agotados" : "")
      : "Consultando inventario de las tiendas...";
    stockStatus.classList.toggle("service-degraded", outOfStock > 0);
  }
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

      const supplyStatus = document.createElement("small");
      supplyStatus.className = "market-supply-status";
      if (product.supplyStatus === "in_transit") {
        supplyStatus.textContent = "Reposición en camino · " + Number(product.incomingStock || 0) + " unidades";
        supplyStatus.classList.add("in-transit");
      } else if (product.supplyStatus === "arrived") {
        supplyStatus.textContent = "Reparto llegado · preparando la recepción";
        supplyStatus.classList.add("arrived");
      } else if (product.supplyStatus === "waiting_for_supply") {
        supplyStatus.textContent = "Pocas existencias · reposición pendiente";
        supplyStatus.classList.add("waiting");
      } else {
        supplyStatus.textContent = "Existencias disponibles";
      }

      const controls = document.createElement("div");
      controls.className = "market-buy-controls";
      const quantity = document.createElement("input");
      quantity.type = "number";
      quantity.min = "1";
      quantity.max = String(Math.max(1, Math.min(
        product.stackLimit, product.stock, commerceCritical ? 1 : product.stackLimit
      )));
      quantity.value = "1";
      quantity.step = "1";
      quantity.inputMode = "numeric";
      quantity.setAttribute("aria-label", "Cantidad de " + product.name);
      quantity.disabled = product.stock < 1;

      const buy = document.createElement("button");
      buy.type = "button";
      buy.className = "market-buy-button";
      buy.textContent = product.stock > 0 ? "Comprar"
        : Number(product.incomingStock || 0) > 0 ? "Reposición en camino" : "Sin stock";
      buy.disabled = product.stock < 1 || !networkOk || !phoneOk || commerceStopped;
      buy.addEventListener("click", () => purchaseMarketProduct(product, quantity, buy));
      controls.append(quantity, buy);

      card.append(top, name, description, facts, supplyStatus, controls);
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
  const commercePercent = Number(marketData?.publicService?.operatingPercent ?? 100);
  const maximum = Math.min(product.stackLimit, product.stock, commercePercent < 50 ? 1 : product.stackLimit);
  if (commercePercent < 25) {
    $("#market-feedback").textContent = "El comercio estatal de esta localidad está paralizado por las condiciones de los servicios públicos.";
    return;
  }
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
    if ($("#top-cash")) $("#top-cash").textContent = formatCUP(data.cashCents);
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
    try {
      publicEnterpriseState = await api("/api/world/public-enterprises");
    } catch {
      publicEnterpriseState = null;
    }
    renderJobs();
    renderJobTasks();
    renderElectricEmployeeWorkspace();
  } catch (error) {
    $("#job-company-list").replaceChildren();
    const message = document.createElement("p");
    message.className = "presence-empty";
    message.textContent = error.message || "No se pudieron consultar las ofertas.";
    $("#job-company-list").append(message);
    renderElectricEmployeeWorkspace();
    $("#job-task-list").replaceChildren();
    const taskMessage = document.createElement("p");
    taskMessage.className = "presence-empty";
    taskMessage.textContent = error.message || "No se pudieron consultar las incidencias.";
    $("#job-task-list").append(taskMessage);
  }
}

function renderElectricEmployeeWorkspace() {
  const panel = $("#electric-employee-workspace");
  if (!panel) return;
  const employment = jobState?.employment;
  const isElectricEmployee = employment?.companyId === "empresa-electrica"
    && employment?.jobId === "operario-electrico";
  panel.classList.toggle("hidden", !isElectricEmployee);
  if (!isElectricEmployee) return;

  const orders = (jobTaskState?.maintenanceOrders || [])
    .filter((order) => order.companyId === "empresa-electrica" && order.jobId === "operario-electrico");
  const incidents = (jobTaskState?.tasks || [])
    .filter((task) => task.serviceType === "electricity");
  const company = (jobState?.companies || []).find((item) => item.id === "empresa-electrica");
  const operation = company?.operation;
  const shift = jobState?.activeShift;
  const resources = operation?.resources;
  const stock = resources?.stock;
  const staffing = company?.staffing || operation?.staffing;
  const deliveries = (publicEnterpriseState?.supplyDeliveries || [])
    .filter((delivery) => delivery.company_id === "empresa-electrica");
  const pendingDeliveries = deliveries.filter((delivery) => delivery.status === "in_transit" || delivery.status === "arrived");

  $("#electric-workspace-role").textContent = employment.jobTitle + " · " + employment.companyName;
  $("#electric-workspace-shift").textContent = shift ? "En curso" : jobState?.canStartShift ? "Listo para iniciar" : "Fuera de turno";
  $("#electric-workspace-orders").textContent = String(orders.length);
  $("#electric-workspace-incidents").textContent = String(incidents.length);
  $("#electric-workspace-operation").textContent = operation
    ? Number(operation.operatingPercent || 0) + "% · " + (operation.statusLabel || "Operación")
    : "Sin datos";
  $("#electric-workspace-fuel").textContent = stock ? Number(stock.fuel.quantityUnits).toLocaleString("es-ES") + " L" : "Sin datos";
  $("#electric-workspace-fuel-capacity").textContent = stock
    ? "Capacidad " + Number(stock.fuel.capacityUnits).toLocaleString("es-ES") + " L" : "Almacén local";
  $("#electric-workspace-spares").textContent = stock ? Number(stock.spareParts.quantityUnits).toLocaleString("es-ES") : "Sin datos";
  $("#electric-workspace-spares-capacity").textContent = stock
    ? "Capacidad " + Number(stock.spareParts.capacityUnits).toLocaleString("es-ES") + " piezas" : "Almacén local";
  $("#electric-workspace-staff").textContent = staffing
    ? staffing.staffOnDutyCount + " / " + staffing.requiredStaffCount : "Sin datos";
  $("#electric-workspace-staff-detail").textContent = staffing
    ? staffing.shiftLabel + " · " + staffing.playerOnShiftCount + " jugadores en turno" : "Cobertura del servicio";
  $("#electric-workspace-deliveries").textContent = String(pendingDeliveries.length);
  $("#electric-workspace-delivery-detail").textContent = pendingDeliveries.some((item) => item.status === "arrived")
    ? "Hay entregas que esperan recepción" : "En tránsito o pendientes";
  const deliveryList = $("#electric-workspace-delivery-list");
  deliveryList.replaceChildren();
  if (!pendingDeliveries.length) {
    const emptyDelivery = document.createElement("small");
    emptyDelivery.textContent = "No hay entregas de combustible o repuestos pendientes en esta localidad.";
    deliveryList.append(emptyDelivery);
  } else {
    pendingDeliveries.slice(0, 4).forEach((delivery) => {
      const row = document.createElement("div");
      row.className = "electric-workspace-delivery";
      const label = document.createElement("strong");
      label.textContent = (delivery.resource_type === "fuel" ? "Combustible" : "Repuestos")
        + " · " + Number(delivery.quantity_units).toLocaleString("es-ES")
        + (delivery.resource_type === "fuel" ? " L" : " piezas");
      const detail = document.createElement("small");
      detail.textContent = (delivery.status === "arrived" ? "Llegó · pendiente de recepción" : "En tránsito")
        + " · " + (delivery.transport_staff_name || "Transporte asignado");
      row.append(label, detail);
      deliveryList.append(row);
    });
  }
  const note = $("#electric-workspace-note");
  if (!jobTaskState) {
    note.textContent = "No se pudo consultar el estado de mantenimiento.";
  } else if (jobTaskState.inTransit) {
    note.textContent = "Estás viajando. No puedes aportar trabajo hasta llegar a tu localidad.";
  } else if (!shift) {
    note.textContent = jobState?.shiftReason || "Debes iniciar un turno para trabajar.";
  } else if (orders.length + incidents.length === 0) {
    note.textContent = "No hay órdenes eléctricas ni averías abiertas en tu localidad.";
  } else {
    const ready = orders.filter((order) => order.canContribute).length
      + incidents.filter((task) => task.canContribute).length;
    note.textContent = ready
      ? ready + " tarea(s) habilitada(s) para tu puesto. Consulta el detalle de cada reparación debajo."
      : "Hay trabajo registrado, pero todavía no se cumplen los requisitos de turno, materiales o asignación. Revisa el motivo en cada orden.";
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

  const tasks = jobTaskState.tasks || [];
  const maintenanceOrders = jobTaskState.maintenanceOrders || [];
  if (!tasks.length && !maintenanceOrders.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "No hay averías ni órdenes de mantenimiento abiertas en esta localidad.";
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
    type.textContent = task.serviceType === "electricity" ? "RED ELÉCTRICA" : "RED MÓVIL";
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
    progressCount.textContent = task.completedWork + " / " + task.requiredWork + " aportaciones";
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
    action.textContent = task.canContribute ? "Aportar trabajo" : "No disponible";
    if (task.canContribute) {
      action.addEventListener("click", () => contributeToServiceTask(task.id, action));
    }
    bottom.append(reason, action);
    card.append(top, description, progressMeta, track, bottom);
    list.append(card);
  });

  maintenanceOrders.forEach((order) => {
    const card = document.createElement("article");
    card.className = "job-task-card maintenance";
    const top = document.createElement("div");
    top.className = "job-task-top";
    const titleWrap = document.createElement("div");
    const type = document.createElement("span");
    type.className = "eyebrow";
    type.textContent = "MANTENIMIENTO · " + order.priority.toUpperCase();
    const title = document.createElement("h4");
    title.textContent = order.title;
    titleWrap.append(type, title);
    const status = document.createElement("span");
    status.className = "job-task-status";
    status.textContent = "Orden de empresa estatal";
    top.append(titleWrap, status);

    const description = document.createElement("p");
    description.textContent = order.description || "Trabajo técnico programado por la empresa estatal.";
    const progressMeta = document.createElement("div");
    progressMeta.className = "job-task-progress-meta";
    const progressLabel = document.createElement("span");
    progressLabel.textContent = "Progreso de mantenimiento";
    const progressCount = document.createElement("strong");
    progressCount.textContent = order.completedWork + " / " + order.requiredWork + " aportaciones";
    progressMeta.append(progressLabel, progressCount);
    const track = document.createElement("div");
    track.className = "job-task-progress";
    const fill = document.createElement("div");
    fill.style.width = Math.max(0, Math.min(100, order.progressPercent || 0)) + "%";
    track.append(fill);
    const material = document.createElement("small");
    material.className = "public-enterprise-resource-line";
    material.textContent = "Por aportación: " + order.fuelUnitsPerWork + " L de combustible · "
      + order.sparePartsUnitsPerWork + " piezas.";
    const bottom = document.createElement("div");
    bottom.className = "job-task-bottom";
    const reason = document.createElement("small");
    reason.textContent = order.reason;
    const action = document.createElement("button");
    action.type = "button";
    action.className = "job-task-action";
    action.disabled = !order.canContribute;
    action.textContent = order.canContribute ? "Realizar mantenimiento" : "No disponible";
    if (order.canContribute) {
      action.addEventListener("click", () => contributeToMaintenanceOrder(order.id, action));
    }
    bottom.append(reason, action);
    card.append(top, description, progressMeta, track, material, bottom);
    list.append(card);
  });
}

async function contributeToMaintenanceOrder(orderId, button) {
  button.disabled = true;
  $("#job-task-feedback").style.color = "var(--muted)";
  $("#job-task-feedback").textContent = "Registrando mantenimiento y consumo de almacén...";
  try {
    const result = await api("/api/jobs/maintenance-orders/" + encodeURIComponent(orderId) + "/work", {
      method: "POST"
    });
    await Promise.allSettled([loadJobs(), loadServices()]);
    $("#job-task-feedback").style.color = "var(--mint)";
    $("#job-task-feedback").textContent = result.completed
      ? "Mantenimiento completado. Se consumieron los materiales configurados y mejoró la condición de los equipos."
      : "Aportación registrada: " + result.completedWork + " de " + result.requiredWork + ". Finaliza tu turno para volver a contribuir.";
  } catch (error) {
    $("#job-task-feedback").style.color = "var(--danger)";
    $("#job-task-feedback").textContent = error.message || "No se pudo registrar el mantenimiento.";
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
      : "Aportación registrada: " + result.completedWork + " de " + result.requiredWork + ". Finaliza el turno y vuelve a trabajar para aportar otra vez.";
  } catch (error) {
    $("#job-task-feedback").style.color = "var(--danger)";
    $("#job-task-feedback").textContent = error.message || "No se pudo registrar tu aportación.";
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

    const operation = company.operation;
    if (operation) {
      const operationRow = document.createElement("div");
      operationRow.className = "job-enterprise-operation";
      const label = document.createElement("span");
      label.textContent = operation.statusLabel + " · " + operation.operatingPercent + "%";
      const meter = document.createElement("div");
      meter.className = "public-enterprise-meter";
      const fill = document.createElement("span");
      fill.style.width = Math.max(0, Math.min(100, operation.operatingPercent)) + "%";
      meter.append(fill);
      operationRow.append(label, meter);
      card.append(operationRow);
      if (operation.activeRestrictions?.length) {
        const restriction = document.createElement("small");
        restriction.className = "job-enterprise-restriction";
        restriction.textContent = operation.activeRestrictions.join(" ");
        card.append(restriction);
      }
    }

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

$("#work-shift-action").addEventListener("click", async () => {
  const button = $("#work-shift-action");
  const endingShift = Boolean(jobState?.activeShift);
  button.disabled = true;
  try {
    if (endingShift) {
      const result = await api("/api/jobs/shift/end", { method: "POST" });
      await Promise.allSettled([loadJobs(), loadEconomy()]);
      $("#employment-status-description").textContent =
        "Turno completado: " + result.creditedHours + " hora(s). Se han abonado " + formatCUP(result.paidCents) + " en tu cuenta bancaria.";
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
      : transaction.kind === "expense" && String(transaction.note || "").startsWith("Nómina ") ? "Pago de nómina"
        : transaction.kind === "expense" && String(transaction.note || "").startsWith("Costo operativo diario") ? "Costo operativo"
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
  loadBusinessPayroll();
  loadBusinessOperatingCosts();
  renderBusinessLedger(activeBusiness);
  renderBusinessStock(activeBusiness);
  renderBusinessPos(activeBusiness);
}

function renderBusinessPos(business) {
  const register = business.cashRegister || null;
  $("#business-cash-shift-title").textContent = register ? "Turno de caja abierto" : "Sin turno abierto";
  $("#business-cash-shift-status").textContent = register ? "EN SERVICIO" : "CERRADA";
  $("#business-cash-shift-status").classList.toggle("available", Boolean(register));
  $("#business-cash-shift-status").classList.toggle("unavailable", !register);
  $("#business-cash-open-form").classList.toggle("hidden", Boolean(register));
  $("#business-cash-close-form").classList.toggle("hidden", !register);
  $("#business-cash-shift-summary").textContent = register
    ? "Abierto " + new Date(register.openedAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
      + " · Fondo " + formatCUP(register.openingCashCents)
      + " · Efectivo cobrado " + formatCUP(register.cashSalesCents)
      + " · Banco cobrado " + formatCUP(register.bankSalesCents)
      + " · Efectivo esperado " + formatCUP(register.expectedCashCents)
    : "Cada empleado debe abrir su turno antes de cobrar. El efectivo contado se entrega a la caja empresarial al cerrar.";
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
  $("#business-pos-submit").disabled = !register || buyers.length === 0 || products.length === 0;
  $("#business-pos-feedback").textContent = !register
    ? "Abre un turno de caja antes de procesar ventas."
    : buyers.length
      ? products.length ? "" : "Publica un producto con existencias para poder cobrar."
      : "Necesitas un contacto conectado en la misma localidad.";
  renderBusinessCashShiftHistory(business);
  updateBusinessPosPreview();
}

function renderBusinessCashShiftHistory(business) {
  const list = $("#business-cash-history-list");
  list.replaceChildren();
  const history = business.cashShiftHistory || [];
  if (!history.length) {
    const empty = document.createElement("p");
    empty.className = "presence-empty";
    empty.textContent = "Todavía no has abierto turnos de caja en este negocio.";
    list.append(empty);
    return;
  }

  for (const shift of history) {
    const row = document.createElement("article");
    row.className = "business-cash-history-row";
    const copy = document.createElement("div");
    copy.className = "business-cash-history-copy";
    const title = document.createElement("strong");
    const date = new Date(shift.openedAt);
    title.textContent = (shift.status === "open" ? "Turno en curso" : "Turno cerrado")
      + " · " + (Number.isNaN(date.getTime()) ? shift.openedAt : date.toLocaleString("es-ES", {
        day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit"
      }));
    const detail = document.createElement("small");
    const liveRegister = business.cashRegister?.id === shift.id ? business.cashRegister : null;
    const cashSales = liveRegister ? liveRegister.cashSalesCents : shift.cashSalesCents;
    const expected = liveRegister ? liveRegister.expectedCashCents : shift.expectedCashCents;
    detail.textContent = "Fondo " + formatCUP(shift.openingCashCents)
      + " · Efectivo vendido " + formatCUP(cashSales || 0)
      + (expected !== null && expected !== undefined ? " · Esperado " + formatCUP(expected) : "");
    if (shift.status === "closed" && shift.closingCashCents !== null) {
      const difference = Number(shift.differenceCents || 0);
      detail.textContent += " · Contado " + formatCUP(shift.closingCashCents)
        + " · Diferencia " + (difference > 0 ? "+" : difference < 0 ? "−" : "")
        + formatCUP(Math.abs(difference));
    }
    copy.append(title, detail);
    const badge = document.createElement("span");
    badge.className = "business-status-pill " + (shift.status === "open" ? "available" : "");
    badge.textContent = shift.status === "open" ? "ABIERTO" : "CERRADO";
    row.append(copy, badge);
    list.append(row);
  }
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

$("#business-cash-open-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.sellProducts && item.type === "local");
  if (!business || business.cashRegister) return;
  const amount = Number($("#business-cash-opening-amount").value);
  const openingCashCents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(openingCashCents) || openingCashCents < 0) {
    $("#business-cash-open-feedback").textContent = "Introduce un fondo inicial válido.";
    return;
  }
  pendingBusinessCashOpenKey ||= (crypto.randomUUID?.()
    || ("business-cash-open-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  const button = $("#business-cash-open-submit");
  button.disabled = true;
  $("#business-cash-open-feedback").style.color = "var(--muted)";
  $("#business-cash-open-feedback").textContent = "Abriendo turno y preparando la caja...";
  try {
    const result = await api("/api/businesses/" + encodeURIComponent(business.id) + "/cash-shifts/open", {
      method: "POST",
      body: JSON.stringify({ openingCashCents, idempotencyKey: pendingBusinessCashOpenKey })
    });
    pendingBusinessCashOpenKey = null;
    $("#business-cash-open-feedback").style.color = "var(--mint)";
    $("#business-cash-open-feedback").textContent = result.replayed
      ? "Este turno ya estaba abierto."
      : "Turno abierto. Ya puedes registrar ventas.";
    await loadBusinesses();
  } catch (error) {
    $("#business-cash-open-feedback").style.color = "var(--danger)";
    $("#business-cash-open-feedback").textContent = error.message || "No se pudo abrir el turno.";
    if (!(error instanceof TypeError)) pendingBusinessCashOpenKey = null;
  } finally {
    button.disabled = false;
  }
});

$("#business-cash-close-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.sellProducts && item.type === "local");
  const register = business?.cashRegister;
  if (!business || !register) return;
  const amount = Number($("#business-cash-closing-amount").value);
  const closingCashCents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || !Number.isSafeInteger(closingCashCents) || closingCashCents < 0) {
    $("#business-cash-close-feedback").textContent = "Introduce el efectivo contado en caja.";
    return;
  }
  const button = $("#business-cash-close-submit");
  button.disabled = true;
  $("#business-cash-close-feedback").style.color = "var(--muted)";
  $("#business-cash-close-feedback").textContent = "Conciliando ventas y efectivo...";
  try {
    const result = await api("/api/businesses/" + encodeURIComponent(business.id)
      + "/cash-shifts/" + encodeURIComponent(register.id) + "/close", {
      method: "POST",
      body: JSON.stringify({ closingCashCents })
    });
    $("#business-cash-close-feedback").style.color = result.differenceCents === 0 ? "var(--mint)" : "var(--gold)";
    const difference = result.differenceCents > 0 ? "+" + formatCUP(result.differenceCents)
      : result.differenceCents < 0 ? "−" + formatCUP(Math.abs(result.differenceCents)) : formatCUP(0);
    $("#business-cash-close-feedback").textContent = "Turno cerrado. Efectivo esperado: "
      + formatCUP(result.expectedCashCents) + " · Contado: " + formatCUP(result.closingCashCents)
      + " · Diferencia: " + difference + ".";
    $("#business-cash-closing-amount").value = "";
    await loadBusinesses();
  } catch (error) {
    $("#business-cash-close-feedback").style.color = "var(--danger)";
    $("#business-cash-close-feedback").textContent = error.message || "No se pudo cerrar el turno.";
  } finally {
    button.disabled = false;
  }
});

$("#business-pos-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.sellProducts && item.type === "local");
  if (!business) return;
  if (!business.cashRegister) {
    $("#business-pos-feedback").textContent = "Abre un turno de caja antes de procesar ventas.";
    return;
  }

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

$("#business-production-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.status === "active");
  if (!business) return;
  const button = $("#business-production-submit");
  button.disabled = true;
  $("#business-production-feedback").textContent = "Reservando materias primas...";
  pendingBusinessProductionKey ||= (crypto.randomUUID?.() || ("business-production-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  try {
    const result = await api("/api/businesses/" + encodeURIComponent(business.id) + "/production", {
      method: "POST",
      body: JSON.stringify({ recipeId: $("#business-production-recipe").value, batchCount: Number($("#business-production-batches").value), idempotencyKey: pendingBusinessProductionKey })
    });
    pendingBusinessProductionKey = null;
    $("#business-production-feedback").style.color = "var(--mint)";
    $("#business-production-feedback").textContent = result.status === "processing" ? "Lote iniciado. Los materiales quedaron reservados y el producto estará disponible al terminar." : "Producción registrada.";
    await loadBusinessProduction();
  } catch (error) {
    $("#business-production-feedback").style.color = "var(--danger)";
    $("#business-production-feedback").textContent = error.message || "No se pudo iniciar la producción.";
    if (!(error instanceof TypeError)) pendingBusinessProductionKey = null;
  } finally {
    button.disabled = false;
  }
});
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

let businessProductionRecipes = [];
let pendingBusinessProductionKey = null;

async function loadBusinessProduction() {
  const business = businessState?.businesses?.find((item) => item.status === "active");
  const panel = $("#business-production-tool");
  if (!business || business.type !== "local" || business.sector !== "production" || !business.permissions?.manageStock) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  try {
    if (!businessProductionRecipes.length) {
      const recipeData = await api("/api/businesses/production/recipes");
      businessProductionRecipes = recipeData.recipes || [];
      const select = $("#business-production-recipe");
      select.replaceChildren();
      for (const recipe of businessProductionRecipes) {
        const option = document.createElement("option");
        option.value = recipe.id;
        option.textContent = recipe.name + " · " + recipe.secondsPerBatch + " s/lote";
        select.append(option);
      }
    }
    const data = await api("/api/businesses/" + encodeURIComponent(business.id) + "/production");
    const list = $("#business-production-list");
    list.replaceChildren();
    if (!data.batches?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "Todavía no hay lotes de producción. Deposita materias primas y comienza a fabricar.";
      list.append(empty);
      return;
    }
    for (const batch of data.batches) {
      const row = document.createElement("article");
      row.className = "business-stock-row";
      const copy = document.createElement("span");
      copy.className = "business-stock-copy";
      const title = document.createElement("strong");
      const recipe = businessProductionRecipes.find((item) => item.id === batch.recipeId);
      title.textContent = (recipe?.name || batch.recipeId) + " · " + batch.batchCount + " lote(s)";
      const detail = document.createElement("small");
      const status = batch.status === "completed" ? "Terminado" : batch.status === "waiting_capacity" ? "Esperando espacio en almacén" : "En fabricación";
      detail.textContent = status + " · " + batch.outputQuantity + " unidades previstas" + (batch.completedAt ? " · " + new Date(batch.completedAt).toLocaleTimeString("es-ES") : " · Finaliza " + new Date(batch.completesAt).toLocaleTimeString("es-ES"));
      copy.append(title, detail);
      row.append(copy);
      list.append(row);
    }
  } catch (error) {
    $("#business-production-feedback").textContent = error.message || "No se pudo consultar la producción.";
  }
}

let pendingBusinessOperatingCostKey = null;
async function loadBusinessOperatingCosts() {
  const business = businessState?.businesses?.find((item) => item.status === "active");
  const panel = $("#business-operating-cost-tool");
  if (!business || !business.permissions?.manageFunds) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  try {
    const data = await api("/api/businesses/" + encodeURIComponent(business.id) + "/operating-costs");
    $("#business-operating-cost-amount").value = (data.dailyCostCents / 100).toFixed(2);
    $("#business-operating-cost-next").textContent = data.dailyCostCents > 0 && data.nextChargeAt
      ? "Próximo cobro: " + new Date(data.nextChargeAt).toLocaleString("es-ES")
      : "Cobro automático desactivado.";
    const list = $("#business-operating-cost-list");
    list.replaceChildren();
    if (!data.events?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = "Todavía no hay cargos operativos.";
      list.append(empty);
      return;
    }
    for (const event of data.events) {
      const row = document.createElement("article");
      row.className = "business-stock-row";
      const copy = document.createElement("span");
      copy.className = "business-stock-copy";
      const title = document.createElement("strong");
      title.textContent = (event.status === "paid" ? "Costo pagado · " : "Pendiente por falta de fondos · ") + formatCUP(event.amountCents);
      const detail = document.createElement("small");
      detail.textContent = "Vencimiento " + new Date(event.dueAt).toLocaleString("es-ES");
      copy.append(title, detail);
      row.append(copy);
      list.append(row);
    }
  } catch (error) {
    $("#business-operating-cost-feedback").textContent = error.message || "No se pudieron consultar los costos.";
  }
}

let pendingBusinessPayrollKey = null;
async function loadBusinessPayroll() {
  const business = businessState?.businesses?.find((item) => item.status === "active");
  const panel = $("#business-payroll-tool");
  if (!business) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  const ownerView = Boolean(business.permissions?.manageFunds);
  $("#business-payroll-form").classList.toggle("hidden", !ownerView);
  if (ownerView) {
    const select = $("#business-payroll-employee");
    const previous = select.value;
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Selecciona un empleado";
    select.append(placeholder);
    for (const member of (business.members || []).filter((item) => item.role !== "owner")) {
      const option = document.createElement("option");
      option.value = member.characterId;
      option.textContent = member.displayName + " · " + (BUSINESS_ROLE_LABELS[member.role] || member.role);
      select.append(option);
    }
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
    if (!$("#business-payroll-period").value) $("#business-payroll-period").value = new Date().toISOString().slice(0, 7);
  }
  try {
    const data = await api("/api/businesses/" + encodeURIComponent(business.id) + "/payroll");
    const list = $("#business-payroll-list");
    list.replaceChildren();
    if (!data.payments?.length) {
      const empty = document.createElement("p");
      empty.className = "presence-empty";
      empty.textContent = ownerView ? "Todavía no se han liquidado salarios." : "Todavía no tienes pagos de nómina registrados.";
      list.append(empty);
      return;
    }
    for (const payment of data.payments) {
      const row = document.createElement("article");
      row.className = "business-stock-row";
      const copy = document.createElement("span");
      copy.className = "business-stock-copy";
      const title = document.createElement("strong");
      title.textContent = (ownerView ? payment.employeeName + " · " : "") + formatCUP(payment.amountCents);
      const detail = document.createElement("small");
      detail.textContent = "Período " + payment.period + (payment.note ? " · " + payment.note : "") + " · " + new Date(payment.createdAt).toLocaleString("es-ES");
      copy.append(title, detail);
      row.append(copy);
      list.append(row);
    }
  } catch (error) {
    $("#business-payroll-feedback").textContent = error.message || "No se pudo consultar la nómina.";
  }
}

async function loadBusinesses() {
  try {
    if (!inventoryLoaded) await loadInventory();
    businessState = await api("/api/businesses");
    renderBusinesses();
    await loadBusinessProduction();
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

$("#business-operating-cost-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.manageFunds);
  if (!business) return;
  const amount = Number($("#business-operating-cost-amount").value);
  const dailyCostCents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || dailyCostCents < 0) {
    $("#business-operating-cost-feedback").textContent = "Introduce un importe válido.";
    return;
  }
  const button = $("#business-operating-cost-submit");
  button.disabled = true;
  $("#business-operating-cost-feedback").textContent = "Guardando costos...";
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/operating-costs", {
      method: "POST",
      body: JSON.stringify({ dailyCostCents })
    });
    $("#business-operating-cost-feedback").style.color = "var(--mint)";
    $("#business-operating-cost-feedback").textContent = dailyCostCents > 0
      ? "Costo diario configurado. El primer cobro será dentro de 24 horas."
      : "Cobro automático desactivado.";
    await loadBusinessOperatingCosts();
  } catch (error) {
    $("#business-operating-cost-feedback").style.color = "var(--danger)";
    $("#business-operating-cost-feedback").textContent = error.message || "No se pudo guardar el costo.";
  } finally {
    button.disabled = false;
  }
});

$("#business-payroll-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const business = businessState?.businesses?.find((item) => item.permissions?.manageFunds);
  if (!business) return;
  const amount = Number($("#business-payroll-amount").value);
  const amountCents = Math.round(amount * 100);
  const employeeId = $("#business-payroll-employee").value;
  const period = $("#business-payroll-period").value;
  if (!employeeId || !Number.isFinite(amount) || amountCents < 1 || !/^\\d{4}-\\d{2}$/.test(period)) {
    $("#business-payroll-feedback").textContent = "Selecciona empleado, importe y período válidos.";
    return;
  }
  const button = $("#business-payroll-submit");
  button.disabled = true;
  $("#business-payroll-feedback").textContent = "Transfiriendo el salario...";
  pendingBusinessPayrollKey ||= (crypto.randomUUID?.() || ("business-payroll-" + Date.now() + "-" + Math.random().toString(36).slice(2)));
  try {
    await api("/api/businesses/" + encodeURIComponent(business.id) + "/payroll", {
      method: "POST",
      body: JSON.stringify({
        employeeId, amountCents, period, note: $("#business-payroll-note").value.trim(),
        idempotencyKey: pendingBusinessPayrollKey
      })
    });
    pendingBusinessPayrollKey = null;
    $("#business-payroll-feedback").style.color = "var(--mint)";
    $("#business-payroll-feedback").textContent = "Salario transferido a la cuenta bancaria del empleado.";
    $("#business-payroll-amount").value = "";
    $("#business-payroll-note").value = "";
    await Promise.allSettled([loadBusinesses(), loadEconomy()]);
  } catch (error) {
    $("#business-payroll-feedback").style.color = "var(--danger)";
    $("#business-payroll-feedback").textContent = error.message || "No se pudo pagar el salario.";
    if (!(error instanceof TypeError)) pendingBusinessPayrollKey = null;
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

async function syncPresence() {
  try {
    await heartbeatPresence();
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

const PHONE_APP_CAPABILITIES = {
  calls: "Llamadas", contacts: "Contactos", sms: "SMS",
  mibarrio: "MiBarrio", messages: "TropiChat", bank: "Banco",
  jobs: "Empleo", market: "Mercado", business: "Empresa",
  maps: "Mapas", browser: "Navegador", store: "Drak Apps", settings: "Ajustes",
  transport: "Transporte", housing: "Vivienda", services: "Servicios",
  profile: "Mi perfil", notifications: "Avisos"
};

// Las aplicaciones principales del mundo forman parte del teléfono inicial.
// No deben quedar bloqueadas por el catálogo de instalaciones opcionales.
const CORE_PHONE_APPS = new Set([
  "calls", "sms", "store", "maps", "browser", "mibarrio", "contacts",
  "messages", "bank", "jobs", "market", "business", "transport",
  "housing", "services", "profile", "notifications", "settings"
]);

function renderPhone() {
  if (!phoneState) return;
  const powered = phoneState.poweredOn;
  const frame = $(".device-frame");
  if (frame) {
    frame.dataset.phoneDesign = phoneState.model.design || "classic";
    const logicalWidth = phoneState.model.screenWidth || 360;
    const logicalHeight = phoneState.model.screenHeight || 640;
    frame.style.setProperty("--device-width", logicalWidth + "px");
    frame.style.setProperty("--device-ratio", logicalWidth + " / " + logicalHeight);
  }
  const brandTag = $("#device-brand-tag");
  if (brandTag) brandTag.textContent = "CUBA DRAK · " + phoneState.model.brand + " " + phoneState.model.name;

  const signal = $("#device-signal");
  if (signal && phoneState.network) {
    signal.textContent = !phoneState.network.available ? "SIN RED"
      : phoneState.network.qualityScore === null ? "MÓVIL"
        : phoneState.network.qualityScore < 30 ? "1/4"
          : phoneState.network.qualityScore < 55 ? "2/4"
            : phoneState.network.qualityScore < 75 ? "3/4" : "4/4";
    signal.title = phoneState.network.status || "Red móvil";
  }

  $$( "[data-phone-app]").forEach((button) => {
    const appId = button.dataset.phoneApp;
    const feature = PHONE_APP_CAPABILITIES[appId];
    const core = CORE_PHONE_APPS.has(appId);
    // Las apps centrales siempre abren sus pantallas, incluso en teléfonos básicos.
    const compatible = core || !feature || Boolean((phoneState.availableApps || []).includes(feature));
    const installed = core || !feature || Boolean((phoneState.apps || []).includes(feature));
    button.disabled = !installed;
    button.classList.toggle("is-locked", !installed);
    button.title = installed ? "" : compatible
      ? "No está instalada. Abre Drak Apps para instalarla."
      : "No compatible con " + phoneState.model.name;
    const hint = button.querySelector("small");
    if (hint) {
      if (!hint.dataset.defaultText) hint.dataset.defaultText = hint.textContent || "";
      hint.textContent = installed ? hint.dataset.defaultText : compatible ? "No instalada" : "No compatible";
    }
  });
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
      chip.className = "capability-chip";
      chip.textContent = name;
      capabilities.append(chip);
    });
    $("#phone-app-power").textContent = phoneState.poweredOn ? "Apagar teléfono" : "Encender teléfono";
    renderPhone();
    renderPhoneMarket();
    if (activePhoneApp === "settings") renderPhoneApp("settings");
    if (activePhoneApp === "store") renderPhoneApp("store");
    if (!$("#screen-phone").classList.contains("hidden")) {
      loadPhoneUsedMarket();
      loadPhoneCommunications().catch(() => {});
    }
  } catch (error) {
    $("#phone-note").textContent = error.message;
    $("#home-battery").textContent = "Estado no disponible";
  }
}


function phoneNetworkCaption(network) {
  if (!network || !network.available) return "Sin conexión móvil";
  if (network.qualityScore === null || network.qualityScore === undefined) return "Red móvil · sin medición provincial";
  return (network.status || "Red móvil") + " · calidad " + Math.round(network.qualityScore) + "/100";
}

async function ensurePhoneContacts() {
  const result = await api("/api/contacts");
  contacts = result.contacts || [];
  return contacts;
}

async function loadPhoneCommunications() {
  phoneCommunications = await api("/api/phone/communications");
  const callsBadge = $("#phone-calls-badge");
  const smsBadge = $("#phone-sms-badge");
  if (callsBadge) {
    const missedAndIncoming = (phoneCommunications.missedCallCount || 0) + (phoneCommunications.incomingCallCount || 0);
    callsBadge.textContent = String(missedAndIncoming);
    callsBadge.classList.toggle("hidden", !(missedAndIncoming > 0));
  }
  if (smsBadge) {
    smsBadge.textContent = String(phoneCommunications.unreadSmsCount || 0);
    smsBadge.classList.toggle("hidden", !(phoneCommunications.unreadSmsCount > 0));
  }
  if (activePhoneApp === "calls") renderPhoneCalls();
  return phoneCommunications;
}

function addPhoneSectionTitle(parent, title, subtitle = "") {
  const wrap = document.createElement("div");
  wrap.className = "phone-system-section-title";
  const heading = document.createElement("strong");
  heading.textContent = title;
  wrap.append(heading);
  if (subtitle) {
    const note = document.createElement("small");
    note.textContent = subtitle;
    wrap.append(note);
  }
  parent.append(wrap);
}

function appendPhoneAction(parent, label, tone, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "phone-system-action " + (tone || "");
  button.textContent = label;
  button.addEventListener("click", onClick);
  parent.append(button);
  return button;
}

function renderPhoneCalls() {
  const info = $("#phone-app-info");
  if (!info || activePhoneApp !== "calls") return;
  const state = phoneCommunications;
  info.replaceChildren();
  info.className = "app-view-info phone-app-info phone-social-content";
  const network = document.createElement("div");
  network.className = "phone-network-note";
  network.textContent = phoneNetworkCaption(state?.network);
  info.append(network);

  if (state?.activeCall) {
    const active = state.activeCall;
    const card = document.createElement("article");
    card.className = "phone-call-active-card";
    const heading = document.createElement("strong");
    heading.textContent = active.otherDisplayName;
    const detail = document.createElement("p");
    detail.textContent = "En llamada · Calidad: " + active.qualityLabel;
    card.append(heading, detail);
    appendPhoneAction(card, "Colgar", "danger", () => endPhoneCall(active.id));
    info.append(card);
  } else {
    (state?.incomingCalls || []).forEach((call) => {
      const card = document.createElement("article");
      card.className = "phone-call-incoming-card";
      const title = document.createElement("strong");
      title.textContent = "Llamada entrante: " + call.callerName;
      const note = document.createElement("small");
      note.textContent = "El teléfono está sonando";
      card.append(title, note);
      appendPhoneAction(card, "Contestar", "success", () => respondPhoneCall(call.id, "accept"));
      appendPhoneAction(card, "Rechazar", "danger", () => respondPhoneCall(call.id, "decline"));
      info.append(card);
    });
    const outgoing = (state?.history || []).find((call) => call.status === "ringing" && call.direction === "outgoing");
    if (outgoing) {
      const card = document.createElement("article");
      card.className = "phone-call-active-card";
      const title = document.createElement("strong");
      title.textContent = "Llamando a " + outgoing.otherDisplayName + "...";
      card.append(title);
      appendPhoneAction(card, "Cancelar llamada", "danger", () => endPhoneCall(outgoing.id));
      info.append(card);
    }
    if (!(state?.incomingCalls || []).length && !outgoing) {
      const form = document.createElement("div");
      form.className = "phone-call-dialer";
      addPhoneSectionTitle(form, "Llamar a un contacto", "Ambos ciudadanos deben estar conectados y tener cobertura.");
      const select = document.createElement("select");
      select.className = "phone-system-select";
      const empty = document.createElement("option");
      empty.value = "";
      empty.textContent = "Selecciona un ciudadano";
      select.append(empty);
      contacts.forEach((person) => {
        const option = document.createElement("option");
        option.value = person.id;
        option.textContent = person.displayName + (person.online ? " · En línea" : " · Desconectado");
        select.append(option);
      });
      const button = document.createElement("button");
      button.type = "button";
      button.className = "phone-system-action success";
      button.textContent = "Llamar";
      button.disabled = contacts.length === 0;
      button.addEventListener("click", () => startPhoneCall(select.value, button));
      form.append(select, button);
      info.append(form);
    }
  }

  addPhoneSectionTitle(info, "Historial reciente");
  const history = (state?.history || []).slice(0, 12);
  if (!history.length) {
    const empty = document.createElement("p");
    empty.className = "phone-system-empty";
    empty.textContent = "Todavía no tienes llamadas.";
    info.append(empty);
  }
  history.forEach((call) => {
    const row = document.createElement("div");
    row.className = "phone-call-history-row";
    const name = document.createElement("strong");
    name.textContent = (call.direction === "outgoing" ? "↗ " : "↙ ") + call.otherDisplayName;
    const detail = document.createElement("small");
    const status = call.status === "missed" ? "Perdida"
      : call.status === "declined" ? "Rechazada"
        : call.status === "cancelled" ? "Cancelada"
          : call.status === "ended" ? "Finalizada"
            : call.status === "ringing" ? "Llamando" : "En curso";
    detail.textContent = status + (call.durationSeconds ? " · " + call.durationSeconds + " s" : "")
      + (call.endReason ? " · " + call.endReason : "");
    row.append(name, detail);
    info.append(row);
  });
}

async function startPhoneCall(contactId, button) {
  if (!contactId) return;
  button.disabled = true;
  try {
    await api("/api/phone/calls", { method: "POST", body: JSON.stringify({ contactId }) });
    await loadPhoneCommunications();
  } catch (error) {
    const info = $("#phone-app-info");
    if (info) {
      const message = document.createElement("p");
      message.className = "phone-system-feedback error";
      message.textContent = error.message || "No se pudo iniciar la llamada.";
      info.prepend(message);
    }
    button.disabled = false;
  }
}

async function respondPhoneCall(callId, action) {
  try {
    await api("/api/phone/calls/" + encodeURIComponent(callId) + "/respond", {
      method: "POST", body: JSON.stringify({ action })
    });
    await loadPhoneCommunications();
  } catch (error) {
    const info = $("#phone-app-info");
    if (info) {
      const message = document.createElement("p");
      message.className = "phone-system-feedback error";
      message.textContent = error.message || "No se pudo responder a la llamada.";
      info.prepend(message);
    }
  }
}

async function endPhoneCall(callId) {
  try {
    await api("/api/phone/calls/" + encodeURIComponent(callId) + "/end", { method: "POST" });
    await loadPhoneCommunications();
  } catch (error) {
    const info = $("#phone-app-info");
    if (info) info.textContent = error.message || "No se pudo finalizar la llamada.";
  }
}

async function renderPhoneSmsApp() {
  const info = $("#phone-app-info");
  if (!info) return;
  info.replaceChildren();
  info.className = "app-view-info phone-app-info phone-social-content";
  const note = document.createElement("p");
  note.className = "phone-network-note";
  note.textContent = "SMS · Servicio de texto de la red móvil";
  info.append(note);
  const contactsList = await ensurePhoneContacts().catch(() => []);
  const selector = document.createElement("select");
  selector.className = "phone-system-select";
  selector.id = "phone-sms-contact-select";
  const empty = document.createElement("option");
  empty.value = "";
  empty.textContent = "Selecciona un contacto";
  selector.append(empty);
  contactsList.forEach((person) => {
    const option = document.createElement("option");
    option.value = person.id;
    option.textContent = person.displayName;
    selector.append(option);
  });
  selector.value = selectedPhoneSmsContactId || "";
  selector.addEventListener("change", () => {
    selectedPhoneSmsContactId = selector.value || null;
    loadPhoneSmsThread();
  });
  info.append(selector);
  const thread = document.createElement("div");
  thread.id = "phone-sms-thread";
  thread.className = "phone-sms-thread";
  info.append(thread);
  if (selectedPhoneSmsContactId) await loadPhoneSmsThread();
  else {
    const emptyThread = document.createElement("p");
    emptyThread.className = "phone-system-empty";
    emptyThread.textContent = "Selecciona a alguien de tu agenda para abrir la conversación.";
    thread.append(emptyThread);
  }
}

async function loadPhoneSmsThread() {
  if (!selectedPhoneSmsContactId || activePhoneApp !== "sms") return;
  try {
    phoneSmsThread = await api("/api/phone/sms/" + encodeURIComponent(selectedPhoneSmsContactId));
    renderPhoneSmsThread();
    await loadPhoneCommunications().catch(() => {});
  } catch (error) {
    const thread = $("#phone-sms-thread");
    if (thread) {
      thread.replaceChildren();
      const message = document.createElement("p");
      message.className = "phone-system-feedback error";
      message.textContent = error.message || "No se pudo abrir la conversación SMS.";
      thread.append(message);
    }
  }
}

function renderPhoneSmsThread() {
  const thread = $("#phone-sms-thread");
  if (!thread || !phoneSmsThread) return;
  thread.replaceChildren();
  const network = document.createElement("p");
  network.className = "phone-network-note";
  network.textContent = phoneNetworkCaption(phoneSmsThread.network);
  thread.append(network);
  const messages = document.createElement("div");
  messages.className = "phone-sms-messages";
  (phoneSmsThread.messages || []).forEach((item) => {
    const bubble = document.createElement("article");
    const own = item.senderId !== selectedPhoneSmsContactId;
    bubble.className = "phone-sms-bubble " + (own ? "outgoing" : "incoming");
    const body = document.createElement("p");
    body.textContent = item.text;
    const status = document.createElement("small");
    status.textContent = own
      ? (item.status === "queued" ? "En espera de cobertura"
        : item.status === "sending" ? "Transmitiendo · " + Math.ceil((item.remainingMs || 0) / 1000) + " s"
          : item.status === "delivered" ? "Entregado" : item.status === "read" ? "Leído" : "Enviado")
      : (item.readAt ? "Leído" : "Recibido");
    bubble.append(body, status);
    messages.append(bubble);
  });
  thread.append(messages);
  const form = document.createElement("form");
  form.className = "phone-sms-form";
  const input = document.createElement("textarea");
  input.maxLength = 320;
  input.rows = 2;
  input.placeholder = "Escribe un SMS...";
  input.required = true;
  const button = document.createElement("button");
  button.type = "submit";
  button.className = "phone-system-action success";
  button.textContent = "Enviar SMS";
  form.append(input, button);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || !selectedPhoneSmsContactId) return;
    button.disabled = true;
    try {
      await api("/api/phone/sms", {
        method: "POST",
        body: JSON.stringify({
          recipientId: selectedPhoneSmsContactId,
          text,
          clientMessageId: crypto.randomUUID?.() || ("sms-" + Date.now() + "-" + Math.random().toString(36).slice(2))
        })
      });
      input.value = "";
      await loadPhoneSmsThread();
    } catch (error) {
      const feedback = document.createElement("p");
      feedback.className = "phone-system-feedback error";
      feedback.textContent = error.message || "No se pudo enviar el SMS.";
      thread.prepend(feedback);
      button.disabled = false;
    }
  });
  thread.append(form);
}

async function renderPhoneAppStore() {
  const info = $("#phone-app-info");
  if (!info || !phoneState) return;
  info.replaceChildren();
  info.className = "app-view-info phone-app-info phone-social-content";
  const network = document.createElement("p");
  network.className = "phone-network-note";
  network.textContent = phoneNetworkCaption(phoneState.network);
  info.append(network);
  const summary = document.createElement("p");
  summary.className = "phone-system-empty";
  summary.textContent = "Almacenamiento: " + phoneState.model.storageGb + " GB · Las descargas dependen de la conexión provincial.";
  info.append(summary);
  (phoneState.appCatalog || []).forEach((application) => {
    const card = document.createElement("article");
    card.className = "phone-app-store-row";
    const name = document.createElement("strong");
    name.textContent = application.name + " · " + application.sizeMb + " MB";
    const description = document.createElement("small");
    description.textContent = application.description;
    card.append(name, description);
    if (application.system) {
      const label = document.createElement("span");
      label.className = "phone-market-active";
      label.textContent = "Aplicación del sistema";
      card.append(label);
    } else if (application.downloading) {
      const label = document.createElement("span");
      label.className = "phone-system-feedback";
      label.textContent = "Descargando; se instalará automáticamente.";
      card.append(label);
    } else if (application.installed) {
      appendPhoneAction(card, "Eliminar", "danger", () => changePhoneAppInstallation(application.id, "uninstall"));
    } else {
      appendPhoneAction(card, "Instalar", "success", () => changePhoneAppInstallation(application.id, "install"));
    }
    info.append(card);
  });
  const deviceMarket = $(".phone-market-card");
  const usedMarket = $(".phone-used-market-card");
  if (deviceMarket) info.append(deviceMarket);
  if (usedMarket) info.append(usedMarket);
}

async function changePhoneAppInstallation(appId, action) {
  try {
    const result = await api("/api/phone/apps", { method: "POST", body: JSON.stringify({ appId, action }) });
    showPhoneMarketFeedback(
      action === "install"
        ? "Descarga iniciada. Tiempo estimado: " + Math.ceil((result.downloadMs || 0) / 1000) + " segundos."
        : "Aplicación eliminada. Se liberó su espacio.",
      "success"
    );
    await loadPhone();
    if (activePhoneApp === "store") renderPhoneAppStore();
  } catch (error) {
    showPhoneMarketFeedback(error.message || "No se pudo modificar la aplicación.", "error");
  }
}

async function loadPhoneUsedMarket() {
  const list = $("#phone-used-market-list");
  if (!list || !phoneState) return;
  try {
    phoneUsedMarket = await api("/api/phone/used-market");
    renderPhoneUsedMarket();
  } catch (error) {
    list.replaceChildren();
    const message = document.createElement("p");
    message.className = "phone-system-empty";
    message.textContent = error.message || "Mercado usado no disponible.";
    list.append(message);
  }
}

function renderPhoneUsedMarket() {
  const list = $("#phone-used-market-list");
  const selector = $("#phone-used-model-select");
  if (!list || !phoneState || !phoneUsedMarket) return;
  list.replaceChildren();
  const availableToSell = (phoneState.ownedModels || []).filter((item) => item.modelId !== phoneState.model.id);
  if (selector) {
    const previous = selector.value;
    selector.replaceChildren();
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = "Elige un teléfono de tu colección";
    selector.append(blank);
    availableToSell.forEach((item) => {
      const model = (phoneState.catalog || []).find((entry) => entry.id === item.modelId);
      if (!model) return;
      const option = document.createElement("option");
      option.value = item.modelId;
      option.textContent = model.brand + " " + model.name;
      selector.append(option);
    });
    if ([...selector.options].some((option) => option.value === previous)) selector.value = previous;
  }

  const listings = phoneUsedMarket.listings || [];
  if (!listings.length) {
    const empty = document.createElement("p");
    empty.className = "phone-system-empty";
    empty.textContent = "Todavía no hay teléfonos usados publicados.";
    list.append(empty);
  }
  listings.forEach((listing) => {
    if (!listing.model) return;
    const card = document.createElement("article");
    card.className = "phone-used-listing";
    const title = document.createElement("strong");
    title.textContent = listing.model.brand + " " + listing.model.name;
    const seller = document.createElement("small");
    seller.textContent = "Vendedor: " + listing.sellerName;
    const price = document.createElement("b");
    price.textContent = formatPhonePrice(listing.priceCents);
    card.append(title, seller, price);
    if (listing.ownListing) {
      appendPhoneAction(card, "Retirar publicación", "danger", () => cancelUsedPhoneListing(listing.id));
    } else if (listing.canBuy) {
      const payment = document.createElement("select");
      payment.className = "phone-system-select";
      const bank = document.createElement("option");
      bank.value = "bank"; bank.textContent = "Pagar con banco";
      const cash = document.createElement("option");
      cash.value = "cash"; cash.textContent = "Pagar en efectivo";
      payment.append(bank, cash);
      const button = appendPhoneAction(card, "Comprar teléfono", "success", () =>
        buyUsedPhoneListing(listing.id, payment.value, button));
      card.append(payment);
    } else {
      const locked = document.createElement("small");
      locked.textContent = "No disponible para tu colección.";
      card.append(locked);
    }
    list.append(card);
  });
}

async function publishUsedPhoneListing() {
  const modelId = $("#phone-used-model-select")?.value;
  const priceInput = Number($("#phone-used-price")?.value);
  const priceCents = Math.round(priceInput * 100);
  if (!modelId || !Number.isFinite(priceInput) || priceInput <= 0) {
    showPhoneMarketFeedback("Selecciona un modelo y escribe un precio mayor que cero.", "error");
    return;
  }
  const button = $("#phone-used-publish");
  if (button) button.disabled = true;
  try {
    await api("/api/phone/used-market/list", { method: "POST", body: JSON.stringify({ modelId, priceCents }) });
    showPhoneMarketFeedback("Teléfono publicado en el mercado de segunda mano.", "success");
    if ($("#phone-used-price")) $("#phone-used-price").value = "";
    await Promise.allSettled([loadPhone(), loadPhoneUsedMarket()]);
  } catch (error) {
    showPhoneMarketFeedback(error.message || "No se pudo publicar el teléfono.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function cancelUsedPhoneListing(listingId) {
  try {
    await api("/api/phone/used-market/" + encodeURIComponent(listingId) + "/cancel", { method: "POST" });
    showPhoneMarketFeedback("Publicación retirada.", "success");
    await Promise.allSettled([loadPhone(), loadPhoneUsedMarket()]);
  } catch (error) {
    showPhoneMarketFeedback(error.message || "No se pudo retirar la publicación.", "error");
  }
}

async function buyUsedPhoneListing(listingId, paymentMethod, button) {
  const keyId = listingId + ":" + paymentMethod;
  let idempotencyKey = pendingUsedPhoneKeys.get(keyId);
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID?.() || ("used-phone-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    pendingUsedPhoneKeys.set(keyId, idempotencyKey);
  }
  if (button) button.disabled = true;
  try {
    await api("/api/phone/used-market/" + encodeURIComponent(listingId) + "/buy", {
      method: "POST", body: JSON.stringify({ paymentMethod, idempotencyKey })
    });
    pendingUsedPhoneKeys.delete(keyId);
    showPhoneMarketFeedback("Compra completada. El teléfono ya pertenece a tu colección.", "success");
    await Promise.allSettled([loadPhone(), loadPhoneUsedMarket(), loadEconomy()]);
  } catch (error) {
    showPhoneMarketFeedback(error.message || "No se pudo comprar el teléfono usado.", "error");
    if (!(error instanceof TypeError)) pendingUsedPhoneKeys.delete(keyId);
    if (button) button.disabled = false;
  }
}

function formatPhonePrice(cents) {
  return new Intl.NumberFormat("es-ES", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format((Number(cents) || 0) / 100) + " CUP";
}

function showPhoneMarketFeedback(message, tone = "muted") {
  const feedback = $("#phone-market-feedback");
  if (!feedback) return;
  feedback.textContent = message;
  feedback.dataset.tone = tone;
}

function renderPhoneMarket() {
  const list = $("#phone-market-list");
  if (!list || !phoneState) return;
  list.replaceChildren();
  const wallet = phoneState.wallet || { bankCents: 0, cashCents: 0 };
  $("#phone-market-wallet").textContent =
    "Banco: " + formatPhonePrice(wallet.bankCents) +
    " · Efectivo: " + formatPhonePrice(wallet.cashCents);

  (phoneState.catalog || []).forEach((model) => {
    const card = document.createElement("article");
    card.className = "phone-market-item";
    const heading = document.createElement("div");
    heading.className = "phone-market-heading";
    const brand = document.createElement("span");
    brand.className = "phone-market-brand";
    brand.textContent = model.brand + " · " + model.tier;
    const name = document.createElement("strong");
    name.textContent = model.name;
    heading.append(brand, name);

    const details = document.createElement("p");
    details.className = "phone-market-specs";
    details.textContent = model.screenWidth + " × " + model.screenHeight + " px · " +
      model.ramGb + " GB RAM · " + model.storageGb + " GB · " + model.batteryMah + " mAh";
    const price = document.createElement("p");
    price.className = "phone-market-price";
    price.textContent = model.priceCents === 0 ? "Incluido al comenzar" : formatPhonePrice(model.priceCents);

    const actions = document.createElement("div");
    actions.className = "phone-market-actions";
    if (model.active) {
      const active = document.createElement("span");
      active.className = "phone-market-active";
      active.textContent = "✓ Teléfono en uso";
      actions.append(active);
    } else if (model.owned) {
      const activate = document.createElement("button");
      activate.type = "button";
      activate.className = "phone-market-button";
      activate.textContent = "Usar este teléfono";
      activate.addEventListener("click", () => activatePhoneModel(model.id, activate));
      actions.append(activate);
    } else {
      for (const method of ["bank", "cash"]) {
        const balance = method === "bank" ? wallet.bankCents : wallet.cashCents;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "phone-market-button" + (method === "cash" ? " secondary" : "");
        button.textContent = balance >= model.priceCents
          ? "Comprar · " + (method === "bank" ? "Banco" : "Efectivo")
          : (method === "bank" ? "Banco insuficiente" : "Efectivo insuficiente");
        button.disabled = balance < model.priceCents;
        button.addEventListener("click", () => purchasePhoneModel(model.id, method, button));
        actions.append(button);
      }
    }
    card.append(heading, details, price, actions);
    list.append(card);
  });
}

async function purchasePhoneModel(modelId, paymentMethod, button) {
  const keyId = modelId + ":" + paymentMethod;
  let idempotencyKey = pendingPhonePurchaseKeys.get(keyId);
  if (!idempotencyKey) {
    idempotencyKey = crypto.randomUUID?.() ||
      ("phone-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    pendingPhonePurchaseKeys.set(keyId, idempotencyKey);
  }
  button.disabled = true;
  showPhoneMarketFeedback("Procesando compra del teléfono...", "muted");
  try {
    const result = await api("/api/phone/market/purchase", {
      method: "POST",
      body: JSON.stringify({ modelId, paymentMethod, idempotencyKey })
    });
    pendingPhonePurchaseKeys.delete(keyId);
    showPhoneMarketFeedback(
      result.replayed
        ? "La compra ya estaba registrada; no se volvió a cobrar."
        : "Compra realizada. El nuevo modelo ya está en tu colección.",
      "success"
    );
    await Promise.allSettled([loadPhone(), loadEconomy()]);
  } catch (error) {
    showPhoneMarketFeedback(error.message || "No se pudo comprar el teléfono.", "error");
    if (!(error instanceof TypeError)) pendingPhonePurchaseKeys.delete(keyId);
    button.disabled = false;
  }
}

async function activatePhoneModel(modelId, button) {
  button.disabled = true;
  showPhoneMarketFeedback("Cambiando de dispositivo...", "muted");
  try {
    await api("/api/phone/model", {
      method: "POST",
      body: JSON.stringify({ modelId })
    });
    phoneUnlocked = false;
    activePhoneApp = null;
    showPhoneMarketFeedback("Teléfono activado. Tus contactos, saldo y progreso permanecen intactos.", "success");
    await loadPhone();
  } catch (error) {
    showPhoneMarketFeedback(error.message || "No se pudo activar el modelo.", "error");
    button.disabled = false;
  }
}


const phoneApps = {
  calls: { title: "Llamadas", symbol: "📞", description: "Realiza llamadas, responde a otros ciudadanos y consulta el historial.", info: "Las llamadas necesitan el teléfono encendido, cobertura móvil y que ambos ciudadanos estén conectados." },
  sms: { title: "SMS", symbol: "✉️", description: "Mensajes de texto independientes de TropiChat.", info: "Los SMS se transmiten por la red móvil; la calidad provincial afecta el tiempo de entrega." },
  store: { title: "Drak Apps", symbol: "▦", description: "Instala y elimina aplicaciones compatibles con tu dispositivo.", info: "Las descargas utilizan la velocidad medida de la conexión provincial." },
  maps: { title: "Mapas", symbol: "🗺️", description: "Consulta provincias, localidades y destinos.", info: "El mapa nacional utiliza la ubicación guardada en tu personaje." },
  browser: { title: "Navegador", symbol: "🌐", description: "Accede al portal informativo de Cuba Drak.", info: "Desde aquí puedes abrir los paneles de información y servicios del mundo." },
  mibarrio: {
    title: "MiBarrio",
    symbol: "🏡",
    description: "Tu red social de amigos del barrio. Añade a tus contactos y conversa con ellos.",
    info: "MiBarrio es una red social de texto: aquí no se suben fotos ni vídeos. Las amistades se crean desde los ciudadanos guardados en tu agenda."
  },
  contacts: {
    title: "Agenda",
    symbol: "👥",
    description: "Tus ciudadanos guardados, su estado de conexión y acceso a MiBarrio.",
    info: "Los contactos de tu agenda son la base para enviar solicitudes de amistad."
  },
  messages: {
    title: "TropiChat",
    symbol: "💬",
    description: "Mensajes privados entre ciudadanos, sincronizados con el servidor.",
    info: "Tus conversaciones se guardan en el servidor. Puedes escribir a tus contactos cuando la red móvil esté disponible."
  },
  bank: {
    title: "Banco",
    symbol: "💰",
    description: "Consulta tu dinero y realiza transferencias seguras.",
    info: "El saldo y los movimientos se guardan en el servidor. Puedes transferir a los ciudadanos de tu agenda."
  },
  jobs: {
    title: "Empleo",
    symbol: "🧰",
    description: "Busca vacantes y consulta tus solicitudes en las empresas públicas.",
    info: "Las solicitudes se guardan en el servidor. La aprobación y la incorporación al puesto se reflejan en tu perfil laboral."
  },
  market: {
    title: "Mercado",
    symbol: "🛍️",
    description: "Tiendas, precios y existencias de tu localidad.",
    info: "Compra productos con tu saldo bancario o efectivo. Las existencias son compartidas por los ciudadanos de la localidad."
  },
  business: {
    title: "Empresa",
    symbol: "🏢",
    description: "Crea y gestiona un negocio con otros ciudadanos.",
    info: "Solicita una licencia, consulta las invitaciones, organiza a tu equipo y aporta capital a la caja empresarial."
  },
  settings: {
    title: "Ajustes",
    symbol: "⚙️",
    description: "Información y control básico de tu dispositivo.",
    info: ""
  }
};

function phoneSocialButton(label, tone, onClick, disabled = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "phone-social-button " + (tone || "");
  button.textContent = label;
  button.disabled = Boolean(disabled);
  button.addEventListener("click", onClick);
  return button;
}

function socialAvatarEmoji(characterId) {
  const faces = ["😎", "😊", "🧢", "🌴", "🎸", "🌺", "🦋", "⚽"];
  const key = String(characterId || "barrio");
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) hash = (hash * 31 + key.charCodeAt(index)) >>> 0;
  return faces[hash % faces.length];
}

function phoneSocialCard(contact, subtitle, actions = []) {
  const card = document.createElement("article");
  card.className = "phone-social-card";
  const avatar = document.createElement("span");
  avatar.className = "phone-social-avatar";
  avatar.textContent = socialAvatarEmoji(contact.id);
  const copy = document.createElement("div");
  copy.className = "phone-social-copy";
  const name = document.createElement("strong");
  name.textContent = contact.displayName;
  const state = document.createElement("small");
  state.textContent = subtitle || (contact.online ? "En línea" : "Desconectado");
  copy.append(name, state);
  const buttons = document.createElement("div");
  buttons.className = "phone-social-actions";
  actions.forEach((action) => buttons.append(phoneSocialButton(action.label, action.tone, action.onClick, action.disabled)));
  card.append(avatar, copy, buttons);
  return card;
}

async function openPhoneChat(contactId = null) {
  activePhoneApp = null;
  renderPhone();
  setScreen("chat");
  await loadContacts();
  if (contactId) await openConversation(contactId);
}

async function refreshMiBarrio() {
  try {
    const nextState = await api("/api/social");
    if (activePhoneApp !== "mibarrio") return;
    socialState = nextState;
    renderMiBarrio();
  } catch (error) {
    if (activePhoneApp !== "mibarrio") return;
    const info = $("#phone-app-info");
    info.replaceChildren();
    const message = document.createElement("p");
    message.className = "phone-social-empty";
    message.textContent = error.message || "No se pudo conectar con MiBarrio.";
    info.append(message);
  }
}

function renderMiBarrio() {
  const info = $("#phone-app-info");
  info.replaceChildren();
  info.className = "app-view-info phone-app-info phone-social-content";

  const banner = document.createElement("div");
  banner.className = "phone-social-banner";
  const badge = document.createElement("span");
  badge.className = "phone-social-badge";
  badge.textContent = "🏡";
  const intro = document.createElement("div");
  const heading = document.createElement("strong");
  heading.textContent = "Tu gente, tu barrio";
  const caption = document.createElement("small");
  caption.textContent = "RED SOCIAL · SOLO TEXTO";
  intro.append(heading, caption);
  banner.append(badge, intro);
  info.append(banner);

  const privacy = document.createElement("div");
  privacy.className = "phone-social-privacy";
  privacy.textContent = "🚫 Sin fotos ni vídeos. MiBarrio conecta amistades y abre conversaciones por TropiChat.";
  info.append(privacy);

  if (!socialState) {
    const loading = document.createElement("p");
    loading.className = "phone-social-empty";
    loading.textContent = "Cargando tus contactos...";
    info.append(loading);
    return;
  }

  const requests = document.createElement("section");
  requests.className = "phone-social-section";
  const requestTitle = document.createElement("h4");
  requestTitle.textContent = "Solicitudes recibidas · " + socialState.incomingRequests.length;
  requests.append(requestTitle);
  if (!socialState.incomingRequests.length) {
    const empty = document.createElement("p");
    empty.className = "phone-social-muted";
    empty.textContent = "No tienes solicitudes pendientes.";
    requests.append(empty);
  } else {
    socialState.incomingRequests.forEach((person) => {
      requests.append(phoneSocialCard(person, "Quiere agregarte a sus amigos", [
        {
          label: "Aceptar",
          tone: "accept",
          onClick: async () => {
            try {
              await api("/api/social/friends/" + encodeURIComponent(person.id) + "/respond", {
                method: "POST",
                body: JSON.stringify({ accepted: true })
              });
              await refreshMiBarrio();
            } catch (error) {
              $("#phone-app-description").textContent = error.message;
            }
          }
        },
        {
          label: "Rechazar",
          tone: "quiet",
          onClick: async () => {
            try {
              await api("/api/social/friends/" + encodeURIComponent(person.id) + "/respond", {
                method: "POST",
                body: JSON.stringify({ accepted: false })
              });
              await refreshMiBarrio();
            } catch (error) {
              $("#phone-app-description").textContent = error.message;
            }
          }
        }
      ]));
    });
  }
  info.append(requests);

  const friendsSection = document.createElement("section");
  friendsSection.className = "phone-social-section";
  const friendsTitle = document.createElement("h4");
  friendsTitle.textContent = "Mis amigos · " + socialState.friends.length;
  friendsSection.append(friendsTitle);
  if (!socialState.friends.length) {
    const empty = document.createElement("p");
    empty.className = "phone-social-muted";
    empty.textContent = "Todavía no tienes amigos en MiBarrio. Invita a alguien de tu agenda.";
    friendsSection.append(empty);
  } else {
    socialState.friends.forEach((person) => {
      friendsSection.append(phoneSocialCard(person, person.online ? "Amigo · En línea" : "Amigo · Desconectado", [
        { label: "Chatear", tone: "main", onClick: () => openPhoneChat(person.id) }
      ]));
    });
  }
  info.append(friendsSection);

  const contactsSection = document.createElement("section");
  contactsSection.className = "phone-social-section";
  const contactsTitle = document.createElement("h4");
  contactsTitle.textContent = "Desde tu agenda · " + socialState.contacts.length;
  const contactsNote = document.createElement("p");
  contactsNote.className = "phone-social-muted";
  contactsNote.textContent = "Solo aparecen ciudadanos que ya guardaste en Contactos.";
  contactsSection.append(contactsTitle, contactsNote);
  const suggestions = socialState.contacts.filter((person) => !person.isFriend && !person.requestReceived);
  if (!suggestions.length && !socialState.contacts.length) {
    const empty = document.createElement("p");
    empty.className = "phone-social-empty";
    empty.textContent = "Tu agenda está vacía. Conoce ciudadanos y agrégalos a tus contactos para encontrarlos aquí.";
    contactsSection.append(empty);
  } else if (!suggestions.length && socialState.contacts.length) {
    const empty = document.createElement("p");
    empty.className = "phone-social-muted";
    empty.textContent = "Ya revisaste todas las personas de tu agenda.";
    contactsSection.append(empty);
  }
  suggestions.forEach((person) => {
    const label = person.requestSent ? "Solicitud enviada" : "Añadir amigo";
    contactsSection.append(phoneSocialCard(person, person.online ? "Contacto · En línea" : "Contacto guardado", [
      {
        label,
        tone: person.requestSent ? "quiet" : "main",
        disabled: person.requestSent,
        onClick: async () => {
          try {
            await api("/api/social/friends", {
              method: "POST",
              body: JSON.stringify({ friendCharacterId: person.id })
            });
            await refreshMiBarrio();
          } catch (error) {
            $("#phone-app-description").textContent = error.message;
          }
        }
      },
      { label: "Chat", tone: "quiet", onClick: () => openPhoneChat(person.id) }
    ]));
  });
  info.append(contactsSection);

  const footer = document.createElement("p");
  footer.className = "phone-social-footnote";
  footer.textContent = "MiBarrio no necesita subir imágenes: tus amistades y conversaciones se guardan en el servidor.";
  info.append(footer);
}

async function renderTropiChat() {
  const info = $("#phone-app-info");
  info.replaceChildren();
  info.className = "app-view-info phone-app-info phone-social-content";
  const banner = document.createElement("div");
  banner.className = "phone-social-banner tropichat-banner";
  const badge = document.createElement("span");
  badge.className = "phone-social-badge";
  badge.textContent = "💬";
  const intro = document.createElement("div");
  const heading = document.createElement("strong");
  heading.textContent = "TropiChat";
  const caption = document.createElement("small");
  caption.textContent = "MENSAJES PRIVADOS";
  intro.append(heading, caption);
  banner.append(badge, intro);
  info.append(banner);

  if (!contacts.length) {
    const empty = document.createElement("p");
    empty.className = "phone-social-empty";
    empty.textContent = "No tienes conversaciones todavía. Guarda primero a otros ciudadanos en tu agenda.";
    info.append(empty);
  } else {
    contacts.forEach((person) => {
      const row = phoneSocialCard(person, person.online ? "Disponible ahora" : "Desconectado", [
        { label: "Abrir chat", tone: "main", onClick: () => openPhoneChat(person.id) }
      ]);
      if (person.unreadCount > 0) {
        const badgeCount = document.createElement("span");
        badgeCount.className = "phone-social-unread";
        badgeCount.textContent = person.unreadCount > 99 ? "99+" : String(person.unreadCount);
        row.append(badgeCount);
      }
      info.append(row);
    });
  }
  const action = phoneSocialButton("Abrir todas las conversaciones", "accept", () => openPhoneChat());
  action.classList.add("phone-social-wide");
  info.append(action);
}

function renderPhoneAgenda() {
  const info = $("#phone-app-info");
  info.replaceChildren();
  info.className = "app-view-info phone-app-info phone-social-content";
  const heading = document.createElement("div");
  heading.className = "phone-social-banner";
  heading.innerHTML = '<span class="phone-social-badge">👥</span><div><strong>Tu agenda</strong><small>CIUDADANOS GUARDADOS</small></div>';
  info.append(heading);
  if (!contacts.length) {
    const empty = document.createElement("p");
    empty.className = "phone-social-empty";
    empty.textContent = "Aún no tienes contactos guardados. Conoce ciudadanos en tu localidad para agregarlos.";
    info.append(empty);
    return;
  }
  contacts.forEach((person) => {
    info.append(phoneSocialCard(person, person.online ? "En línea" : "Desconectado", [
      { label: "Chatear", tone: "main", onClick: () => openPhoneChat(person.id) },
      { label: "MiBarrio", tone: "quiet", onClick: () => { activePhoneApp = "mibarrio"; renderPhoneApp("mibarrio"); } }
    ]));
  });
}

function renderPhoneSettings() {
  const info = $("#phone-app-info");
  if (!info || !phoneState) return;
  info.replaceChildren();
  info.className = "app-view-info phone-app-info phone-social-content phone-settings-content";

  const model = phoneState.model || {};
  const panel = document.createElement("section");
  panel.className = "phone-settings-panel";
  const heading = document.createElement("div");
  heading.className = "phone-settings-heading";
  const title = document.createElement("strong");
  title.textContent = "Mi dispositivo";
  const subtitle = document.createElement("small");
  subtitle.textContent = [model.brand, model.name].filter(Boolean).join(" · ");
  heading.append(title, subtitle);

  const battery = document.createElement("div");
  battery.className = "phone-settings-battery";
  const batteryLabel = document.createElement("div");
  batteryLabel.className = "phone-settings-row";
  const batteryName = document.createElement("span");
  batteryName.textContent = "Batería";
  const batteryValue = document.createElement("strong");
  batteryValue.textContent = Math.round(Number(phoneState.batteryPercent) || 0) + "%";
  batteryLabel.append(batteryName, batteryValue);
  const track = document.createElement("div");
  track.className = "phone-settings-track";
  const fill = document.createElement("span");
  fill.style.width = Math.max(0, Math.min(100, Number(phoneState.batteryPercent) || 0)) + "%";
  track.append(fill);
  battery.append(batteryLabel, track);

  const details = document.createElement("div");
  details.className = "phone-settings-details";
  const detailRows = [
    ["Estado", phoneState.poweredOn ? "Encendido" : "Apagado"],
    ["Sistema", model.osVersion || "CD OS"],
    ["Memoria", (model.ramGb || "—") + " GB RAM"],
    ["Almacenamiento", (model.storageGb || "—") + " GB"],
    ["Red móvil", phoneNetworkCaption(phoneState.network)]
  ];
  detailRows.forEach(([label, value]) => {
    const row = document.createElement("div");
    row.className = "phone-settings-row";
    const key = document.createElement("span");
    key.textContent = label;
    const copy = document.createElement("small");
    copy.textContent = value;
    row.append(key, copy);
    details.append(row);
  });

  const charge = document.createElement("div");
  charge.className = "phone-settings-charge";
  const chargeTitle = document.createElement("strong");
  chargeTitle.textContent = phoneState.charging ? "El móvil se está cargando" : "Carga del móvil";
  const chargeReason = document.createElement("small");
  chargeReason.textContent = phoneState.charging
    ? "Cargando desde el suministro eléctrico de tu residencia."
    : (phoneState.chargeReason || "Conecta el cargador en tu residencia.");
  charge.append(chargeTitle, chargeReason);
  const chargeButton = appendPhoneAction(
    charge,
    phoneState.charging ? "Detener carga" : "Cargar móvil",
    phoneState.charging ? "danger" : "success",
    async () => {
      chargeButton.disabled = true;
      try {
        await api("/api/phone/charging", {
          method: "POST",
          body: JSON.stringify({ charging: !phoneState?.charging })
        });
        await loadPhone();
      } catch (error) {
        chargeReason.textContent = error.message || "No se pudo cambiar el estado de carga.";
        chargeButton.disabled = !phoneState?.canCharge && !phoneState?.charging;
      }
    }
  );
  chargeButton.disabled = !phoneState.canCharge && !phoneState.charging;
  if (!phoneState.canCharge && !phoneState.charging) {
    chargeButton.title = phoneState.chargeReason || "No hay un cargador disponible en esta ubicación.";
  }

  panel.append(heading, battery, details, charge);
  info.append(panel);
}

function renderPhoneApp(name) {
  const app = phoneApps[name];
  if (!app) return;
  restorePhoneStoreCards();
  renderPhoneNativeAppbar(name);
  $("#phone-app-symbol").textContent = app.symbol;
  $("#phone-app-title").textContent = app.title;
  $("#phone-app-description").textContent = app.description;
  const info = $("#phone-app-info");
  info.replaceChildren();
  info.className = "app-view-info";
  if (name === "settings") {
    renderPhoneSettings();
  } else if (name === "mibarrio") {
    info.className = "app-view-info phone-app-info phone-social-content";
    info.textContent = "Cargando MiBarrio...";
    refreshMiBarrio();
  } else if (name === "messages") {
    info.className = "app-view-info phone-app-info phone-social-content";
    info.textContent = "Cargando TropiChat...";
    renderTropiChat();
  } else if (name === "contacts") {
    info.className = "app-view-info phone-app-info phone-social-content";
    renderPhoneAgenda();
  } else if (name === "calls") {
    info.className = "app-view-info phone-app-info phone-social-content";
    info.textContent = "Consultando llamadas...";
    ensurePhoneContacts().then(() => loadPhoneCommunications()).catch((error) => { info.textContent = error.message; });
  } else if (name === "sms") {
    info.className = "app-view-info phone-app-info phone-social-content";
    renderPhoneSmsApp();
    loadPhoneCommunications().catch(() => {});
  } else if (name === "store") {
    info.className = "app-view-info phone-app-info phone-social-content";
    renderPhoneAppStore();
  } else {
    info.textContent = app.info;
  }
  const externalApps = ["contacts", "messages", "bank", "jobs", "market", "business", "maps", "browser"];
  $("#phone-app-launch-chat").classList.toggle("hidden", !externalApps.includes(name));
  $("#phone-app-launch-chat").textContent = name === "contacts"
    ? "Ver amigos en MiBarrio"
    : name === "messages" ? "Abrir TropiChat"
      : name === "bank" ? "Abrir banco"
        : name === "jobs" ? "Abrir empleo"
          : name === "market" ? "Abrir mercado"
            : name === "maps" ? "Abrir mapa"
              : name === "browser" ? "Abrir inicio"
                : "Abrir empresa";
  $("#phone-app-power").classList.toggle("hidden", name !== "settings");
  $("#phone-app-power").textContent = phoneState.poweredOn ? "Apagar teléfono" : "Encender teléfono";
  $("#phone-app-screen").classList.remove("hidden");
}

const PHONE_APP_SCREENS = {
  maps: "map", transport: "transport", jobs: "jobs", messages: "chat",
  bank: "inventory", market: "market", business: "businesses",
  profile: "profile", housing: "housing", services: "services",
  notifications: "notifications", browser: "more"
};
$$( "[data-phone-app]").forEach((button) => {
  button.addEventListener("click", () => {
    const appId = button.dataset.phoneApp;
    const target = PHONE_APP_SCREENS[appId];
    if (target) {
      openPhoneSection(target);
      return;
    }
    activePhoneApp = appId;
    renderPhone();
    renderPhoneApp(activePhoneApp);
  });
});

$("#phone-unlock").addEventListener("click", () => {
  phoneUnlocked = true;
  renderPhone();
});
$("#phone-notification-trigger")?.addEventListener("click", () => setScreen("notifications"));
$("#phone-lock").addEventListener("click", () => {
  phoneUnlocked = false;
  activePhoneApp = null;
  renderPhone();
});
$("#phone-app-back").addEventListener("click", () => {
  restorePhoneSection();
  activePhoneApp = null;
  renderPhone();
});

function returnToPhoneHome() {
  restorePhoneSection();
  activePhoneApp = null;
  if (phoneState?.poweredOn) phoneUnlocked = true;
  renderPhone();
}
$("#phone-nav-home")?.addEventListener("click", returnToPhoneHome);
$("#phone-nav-menu")?.addEventListener("click", returnToPhoneHome);
$("#phone-nav-back")?.addEventListener("click", () => {
  if (activePhoneApp || activePhoneSection) returnToPhoneHome();
  else {
    phoneUnlocked = false;
    renderPhone();
  }
});

$("#phone-app-launch-chat").addEventListener("click", () => {
  if (activePhoneApp === "contacts") {
    activePhoneApp = "mibarrio";
    renderPhoneApp("mibarrio");
    return;
  }
  if (activePhoneApp === "messages") {
    openPhoneChat();
    return;
  }
  const targetScreen = activePhoneApp === "bank" ? "inventory"
    : activePhoneApp === "jobs" ? "jobs"
      : activePhoneApp === "market" ? "market"
        : activePhoneApp === "business" ? "businesses"
          : activePhoneApp === "maps" ? "map"
            : activePhoneApp === "browser" ? "home"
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
$("#phone-used-publish")?.addEventListener("click", publishUsedPhoneListing);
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
    gamePanel.classList.remove("hidden");
    landing.classList.add("hidden");
    phoneState = null;
    phoneUnlocked = false;
    activePhoneApp = null;
    restorePhoneSection();
    $$( ".game-screen").forEach((screen) => {
      if (screen.id !== "screen-phone") screen.classList.add("hidden");
    });
    $("#phone-off-screen")?.classList.add("hidden");
    $("#phone-lock-screen")?.classList.add("hidden");
    $("#phone-home-screen")?.classList.add("hidden");
    $("#phone-app-screen")?.classList.add("hidden");
    $("#phone-first-setup")?.classList.remove("hidden");
    authForm.reset();
    setAuthMode("login");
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
    loadServices();
    checkServer();
    if (!$("#screen-inventory").classList.contains("hidden")) {
      loadInventory();
      loadEconomy();
    }
    if (!$("#screen-jobs").classList.contains("hidden")) loadJobs();
    if (!$("#screen-businesses").classList.contains("hidden")) { loadBusinesses(); loadBusinessProduction(); }
    if (!$("#screen-transport").classList.contains("hidden")) loadFleetPanel();
    if (activePhoneApp === "sms" && selectedPhoneSmsContactId) loadPhoneSmsThread();
    if (!$("#screen-chat").classList.contains("hidden")) {
      if (selectedContactId) loadConversation();
      else loadContacts();
    }
  }
}, 5000);

setInterval(() => {
  if (!gamePanel.classList.contains("hidden")) {
    syncPresence();
    loadServices();
    loadWorldEvents();
    loadNotifications();
    loadContacts();
  }
}, 15_000);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !gamePanel.classList.contains("hidden")) {
    syncPresence();
    loadServices();
    loadWorldEvents();
    loadNotifications();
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
