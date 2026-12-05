export type PhoneModel = {
  id: string;
  brand: string;
  name: string;
  tier: "Básico" | "Intermedio" | "Premium";
  design: "classic" | "drop" | "island";
  priceCents: number;
  screenWidth: number;
  screenHeight: number;
  batteryMah: number;
  ramGb: number;
  storageGb: number;
  osVersion: string;
  batteryDrainFactor: number;
  apps: string[];
};

const CORE_PHONE_APP_NAMES = [
  "Llamadas", "Contactos", "SMS", "Ajustes", "Drak Apps",
  "MiBarrio", "TropiChat", "Banco", "Empleo", "Mercado", "Empresa",
  "Mapas", "Navegador", "Transporte", "Vivienda", "Servicios",
  "Mi perfil", "Avisos"
];

/** Catálogo ficticio de dispositivos y valores de balance del prototipo. */
export const PHONE_MODELS: PhoneModel[] = [
  {
    id: "basico-01", brand: "Taino Mobile", name: "Taino Uno",
    tier: "Básico", design: "classic", priceCents: 0,
    screenWidth: 360, screenHeight: 640, batteryMah: 2100,
    ramGb: 1, storageGb: 8, osVersion: "CD OS Lite 1.0",
    batteryDrainFactor: 1.1,
    apps: [...CORE_PHONE_APP_NAMES]
  },
  {
    id: "orbe-neo", brand: "Orbe", name: "Orbe Neo",
    tier: "Intermedio", design: "drop", priceCents: 560000,
    screenWidth: 393, screenHeight: 852, batteryMah: 4000,
    ramGb: 4, storageGb: 64, osVersion: "CD OS 2.0",
    batteryDrainFactor: 0.82,
    apps: [...CORE_PHONE_APP_NAMES]
  },
  {
    id: "nebula-nova", brand: "Nébula", name: "Nébula Nova",
    tier: "Premium", design: "island", priceCents: 1480000,
    screenWidth: 412, screenHeight: 892, batteryMah: 5000,
    ramGb: 8, storageGb: 128, osVersion: "CD OS 3.0",
    batteryDrainFactor: 0.66,
    apps: [...CORE_PHONE_APP_NAMES]
  }
];

export function findPhoneModel(modelId: string): PhoneModel | null {
  return PHONE_MODELS.find((model) => model.id === modelId) ?? null;
}


export type PhoneApplication = {
  id: string;
  name: string;
  sizeMb: number;
  system: boolean;
  description: string;
};

export const PHONE_APPLICATIONS: PhoneApplication[] = [
  { id: "calls", name: "Llamadas", sizeMb: 14, system: true, description: "Llamadas entrantes, salientes e historial." },
  { id: "contacts", name: "Contactos", sizeMb: 8, system: true, description: "Agenda de ciudadanos y contactos." },
  { id: "sms", name: "SMS", sizeMb: 16, system: true, description: "Mensajes de texto por la red móvil." },
  { id: "settings", name: "Ajustes", sizeMb: 8, system: true, description: "Batería, carga, conectividad y configuración del teléfono." },
  { id: "store", name: "Drak Apps", sizeMb: 18, system: true, description: "Catálogo de aplicaciones del dispositivo." },
  { id: "mibarrio", name: "MiBarrio", sizeMb: 35, system: true, description: "Amistades y actividad social del barrio." },
  { id: "messages", name: "TropiChat", sizeMb: 46, system: true, description: "Mensajería privada por Internet." },
  { id: "bank", name: "Banco", sizeMb: 30, system: true, description: "Cuenta, transferencias y movimientos." },
  { id: "jobs", name: "Empleo", sizeMb: 24, system: true, description: "Vacantes, turnos y formación." },
  { id: "market", name: "Mercado", sizeMb: 42, system: true, description: "Tiendas, productos y pedidos." },
  { id: "business", name: "Empresa", sizeMb: 55, system: true, description: "Gestión y administración empresarial." },
  { id: "maps", name: "Mapas", sizeMb: 75, system: true, description: "Mapas, destinos y puntos de interés." },
  { id: "browser", name: "Navegador", sizeMb: 65, system: true, description: "Portal y servicios informativos del país." },
  { id: "transport", name: "Transporte", sizeMb: 38, system: true, description: "Rutas, flotas y viajes entre localidades." },
  { id: "housing", name: "Vivienda", sizeMb: 22, system: true, description: "Residencia, domicilio y servicios del hogar." },
  { id: "services", name: "Servicios", sizeMb: 28, system: true, description: "Electricidad, agua y telecomunicaciones." },
  { id: "profile", name: "Mi perfil", sizeMb: 12, system: true, description: "Identidad, cuenta y datos del ciudadano." },
  { id: "notifications", name: "Avisos", sizeMb: 10, system: true, description: "Notificaciones del mundo y de tus aplicaciones." }
];

export function findPhoneApplication(appId: string): PhoneApplication | null {
  return PHONE_APPLICATIONS.find((app) => app.id === appId) ?? null;
}

/** Download duration uses the measured provincial connection where available. */
export function calculatePhoneAppDownloadMs(
  sizeMb: number,
  downloadMbps: number | null,
  qualityScore: number | null
): number {
  const size = Number.isFinite(sizeMb) ? Math.max(0, sizeMb) : 0;
  const speed = downloadMbps !== null && Number.isFinite(downloadMbps)
    ? Math.max(0.05, downloadMbps)
    : 0.25;
  const quality = qualityScore !== null && Number.isFinite(qualityScore)
    ? Math.min(100, Math.max(0, qualityScore))
    : 35;
  const qualityFactor = Math.min(1.1, Math.max(0.15, quality / 70));
  const milliseconds = (size * 8 * 1000) / (speed * qualityFactor);
  return Math.min(180_000, Math.max(3_000, Math.round(milliseconds)));
}

/** A powered handset with battery, coverage and no active trip can exchange SMS. */
export function canPhoneExchangeSms(input: {
  inTransit: boolean;
  phonePoweredOn: boolean;
  batteryPercent: number;
  mobileNetworkAvailable: boolean;
}): boolean {
  return !input.inTransit
    && input.phonePoweredOn
    && Number.isFinite(input.batteryPercent)
    && input.batteryPercent > 0
    && input.mobileNetworkAvailable;
}

/** SMS delivery waits longer as the provincial mobile network degrades. */
export function calculatePhoneSmsDelayMs(
  qualityScore: number | null,
  latencyMs: number | null,
  hour = new Date().getHours()
): number {
  const quality = qualityScore !== null && Number.isFinite(qualityScore)
    ? Math.min(100, Math.max(0, qualityScore))
    : 35;
  const latency = latencyMs !== null && Number.isFinite(latencyMs)
    ? Math.min(1_500, Math.max(0, latencyMs))
    : 450;
  const congestion = hour >= 19 && hour <= 23 ? 1.3 : hour >= 7 && hour <= 9 ? 1.12 : 1;
  const delay = (1_500 + (100 - quality) * 210 + latency * 1.6) * congestion;
  return Math.min(60_000, Math.max(1_500, Math.round(delay)));
}

export function getPhoneCallQualityLabel(qualityScore: number | null): string {
  if (qualityScore === null || !Number.isFinite(qualityScore)) return "Sin medición";
  if (qualityScore >= 75) return "Excelente";
  if (qualityScore >= 55) return "Buena";
  if (qualityScore >= 30) return "Entrecortada";
  return "Muy inestable";
}

export const MAX_PHONE_USED_PRICE_CENTS = 5_000_000;
