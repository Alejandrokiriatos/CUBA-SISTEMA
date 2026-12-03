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

/** Catálogo ficticio de dispositivos y valores de balance del prototipo. */
export const PHONE_MODELS: PhoneModel[] = [
  {
    id: "basico-01", brand: "Taino Mobile", name: "Taino Uno",
    tier: "Básico", design: "classic", priceCents: 0,
    screenWidth: 360, screenHeight: 640, batteryMah: 2100,
    ramGb: 1, storageGb: 8, osVersion: "CD OS Lite 1.0",
    batteryDrainFactor: 1.1,
    apps: ["Llamadas", "Contactos", "SMS", "Ajustes"]
  },
  {
    id: "orbe-neo", brand: "Orbe", name: "Orbe Neo",
    tier: "Intermedio", design: "drop", priceCents: 560000,
    screenWidth: 393, screenHeight: 852, batteryMah: 4000,
    ramGb: 4, storageGb: 64, osVersion: "CD OS 2.0",
    batteryDrainFactor: 0.82,
    apps: ["Llamadas", "Contactos", "SMS", "MiBarrio", "TropiChat", "Banco", "Empleo", "Mercado", "Ajustes"]
  },
  {
    id: "nebula-nova", brand: "Nébula", name: "Nébula Nova",
    tier: "Premium", design: "island", priceCents: 1480000,
    screenWidth: 412, screenHeight: 892, batteryMah: 5000,
    ramGb: 8, storageGb: 128, osVersion: "CD OS 3.0",
    batteryDrainFactor: 0.66,
    apps: ["Llamadas", "Contactos", "SMS", "MiBarrio", "TropiChat", "Banco", "Empleo", "Mercado", "Empresa", "Mapas", "Navegador", "Ajustes"]
  }
];

export function findPhoneModel(modelId: string): PhoneModel | null {
  return PHONE_MODELS.find((model) => model.id === modelId) ?? null;
}
