export type PublicEnterpriseServiceInput = {
  electricityAvailable: boolean;
  mobileNetworkAvailable: boolean;
  networkQualityScore: number | null;
};

export type PublicEnterpriseOperation = {
  companyId: string;
  powerDependency: number;
  networkDependency: number;
  backupPowerFactor: number;
  backupNetworkFactor: number;
  operatingPercent: number;
  status: "operational" | "strained" | "limited" | "critical" | "stopped";
  statusLabel: string;
  impactSummary: string;
  activeRestrictions: string[];
};

/**
 * These are gameplay dependency profiles, not claims about actual Cuban
 * enterprise energy budgets. The scores translate shared utility outages into
 * a visible operating capacity for the public-sector simulation.
 */
export const PUBLIC_ENTERPRISE_PROFILES = [
  {
    companyId: "empresa-electrica",
    powerDependency: 0.55,
    networkDependency: 0.25,
    backupPowerFactor: 0.82,
    backupNetworkFactor: 0.45,
    impactSummary: "El personal puede mantener brigadas y guardias, pero una caída de corriente reduce el control y la supervisión de la red."
  },
  {
    companyId: "telecomunicaciones",
    powerDependency: 0.72,
    networkDependency: 0.62,
    backupPowerFactor: 0.52,
    backupNetworkFactor: 0.2,
    impactSummary: "Las antenas, repetidores y equipos de transmisión necesitan energía y enlaces estables."
  },
  {
    companyId: "comercio-abastecimiento",
    powerDependency: 0.66,
    networkDependency: 0.48,
    backupPowerFactor: 0.28,
    backupNetworkFactor: 0.35,
    impactSummary: "La falta de corriente afecta refrigeración, iluminación y terminales; una red lenta retrasa pagos y control de existencias."
  },
  {
    companyId: "transporte-provincial",
    powerDependency: 0.48,
    networkDependency: 0.52,
    backupPowerFactor: 0.46,
    backupNetworkFactor: 0.38,
    impactSummary: "Las terminales, coordinación de rutas y comunicación entre bases pierden capacidad cuando fallan los servicios."
  }
] as const;

export function calculatePublicEnterpriseOperation(
  companyId: string,
  services: PublicEnterpriseServiceInput
): PublicEnterpriseOperation | null {
  const profile = PUBLIC_ENTERPRISE_PROFILES.find((item) => item.companyId === companyId);
  if (!profile) return null;

  const powerFactor = services.electricityAvailable ? 1 : profile.backupPowerFactor;
  const measuredNetworkFactor = services.networkQualityScore === null
    ? 0.86
    : 0.72 + Math.max(0, Math.min(100, services.networkQualityScore)) / 100 * 0.28;
  const networkFactor = services.mobileNetworkAvailable
    ? measuredNetworkFactor : profile.backupNetworkFactor;

  const operatingPercent = Math.max(0, Math.min(100, Math.round(
    (1
      - profile.powerDependency * (1 - powerFactor)
      - profile.networkDependency * (1 - networkFactor)) * 100
  )));
  const status = operatingPercent >= 92 ? "operational"
    : operatingPercent >= 75 ? "strained"
      : operatingPercent >= 50 ? "limited"
        : operatingPercent >= 25 ? "critical" : "stopped";
  const statusLabel = status === "operational" ? "Operativa"
    : status === "strained" ? "Con dificultades"
      : status === "limited" ? "Funcionamiento limitado"
        : status === "critical" ? "Operación crítica" : "Paralizada";

  const activeRestrictions: string[] = [];
  if (!services.electricityAvailable) activeRestrictions.push("Sin suministro eléctrico estable; trabaja con respaldo de emergencia.");
  else if (operatingPercent < 92) activeRestrictions.push("La conectividad está reduciendo el ritmo de las operaciones.");
  if (!services.mobileNetworkAvailable) activeRestrictions.push("Sin red móvil: sistemas de control, coordinación y pagos no disponibles.");
  else if (services.networkQualityScore !== null && services.networkQualityScore < 55)
    activeRestrictions.push("Internet lento: las operaciones digitales pueden tardar más.");

  return {
    companyId,
    powerDependency: profile.powerDependency,
    networkDependency: profile.networkDependency,
    backupPowerFactor: profile.backupPowerFactor,
    backupNetworkFactor: profile.backupNetworkFactor,
    operatingPercent,
    status,
    statusLabel,
    impactSummary: profile.impactSummary,
    activeRestrictions
  };
}
