export type PublicEnterpriseResourceInput = {
  staffingCoveragePercent: number;
  fuelReservePercent: number;
  sparePartsPercent: number;
  equipmentConditionPercent: number;
  notes?: string;
};

export type PublicEnterpriseServiceInput = {
  electricityAvailable: boolean;
  mobileNetworkAvailable: boolean;
  networkQualityScore: number | null;
  /** Undefined means the locality has no water model configured yet. */
  waterAvailable?: boolean;
  waterPressurePercent?: number | null;
  resources?: Partial<PublicEnterpriseResourceInput>;
};

export type PublicEnterpriseOperation = {
  companyId: string;
  powerDependency: number;
  networkDependency: number;
  waterDependency: number;
  backupPowerFactor: number;
  backupNetworkFactor: number;
  backupWaterFactor: number;
  operatingPercent: number;
  status: "operational" | "strained" | "limited" | "critical" | "stopped";
  statusLabel: string;
  impactSummary: string;
  activeRestrictions: string[];
  resourceFactor: number;
  resources: PublicEnterpriseResourceInput;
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
    waterDependency: 0.12,
    backupPowerFactor: 0.82,
    backupNetworkFactor: 0.45,
    backupWaterFactor: 0.55,
    impactSummary: "El personal puede mantener brigadas y guardias, pero una caída de corriente reduce el control y la supervisión de la red."
  },
  {
    companyId: "telecomunicaciones",
    powerDependency: 0.72,
    networkDependency: 0.62,
    waterDependency: 0.1,
    backupPowerFactor: 0.52,
    backupNetworkFactor: 0.2,
    backupWaterFactor: 0.6,
    impactSummary: "Las antenas, repetidores y equipos de transmisión necesitan energía y enlaces estables."
  },
  {
    companyId: "comercio-abastecimiento",
    powerDependency: 0.66,
    networkDependency: 0.48,
    waterDependency: 0.25,
    backupPowerFactor: 0.28,
    backupNetworkFactor: 0.35,
    backupWaterFactor: 0.35,
    impactSummary: "La falta de corriente afecta refrigeración, iluminación y terminales; una red lenta retrasa pagos y control de existencias."
  },
  {
    companyId: "empresa-acueducto",
    powerDependency: 0.84,
    networkDependency: 0.18,
    waterDependency: 0,
    backupPowerFactor: 0.42,
    backupNetworkFactor: 0.55,
    backupWaterFactor: 1,
    impactSummary: "Las estaciones de bombeo, depósitos y válvulas dependen de la energía eléctrica y de la coordinación de brigadas para mantener el suministro por barrios."
  },
  {
    companyId: "transporte-provincial",
    powerDependency: 0.48,
    networkDependency: 0.52,
    waterDependency: 0.12,
    backupPowerFactor: 0.46,
    backupNetworkFactor: 0.38,
    backupWaterFactor: 0.5,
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
  const waterFactor = services.waterAvailable === undefined
    ? 1
    : !services.waterAvailable
      ? profile.backupWaterFactor
      : 0.55 + Math.max(0, Math.min(100, services.waterPressurePercent ?? 100)) / 100 * 0.45;

  const resources: PublicEnterpriseResourceInput = {
    staffingCoveragePercent: Math.max(0, Math.min(100, services.resources?.staffingCoveragePercent ?? 100)),
    fuelReservePercent: Math.max(0, Math.min(100, services.resources?.fuelReservePercent ?? 100)),
    sparePartsPercent: Math.max(0, Math.min(100, services.resources?.sparePartsPercent ?? 100)),
    equipmentConditionPercent: Math.max(0, Math.min(100, services.resources?.equipmentConditionPercent ?? 100)),
    notes: services.resources?.notes ?? ""
  };
  // Resource readiness reduces the service capacity even while utilities are
  // available. The weights are gameplay balancing controls, not official
  // Cuban enterprise productivity statistics.
  const resourceReadiness = resources.staffingCoveragePercent * 0.35
    + resources.fuelReservePercent * 0.25
    + resources.sparePartsPercent * 0.2
    + resources.equipmentConditionPercent * 0.2;
  const resourceFactor = 0.55 + resourceReadiness / 100 * 0.45;
  const utilityCapacity = 1
    - profile.powerDependency * (1 - powerFactor)
    - profile.networkDependency * (1 - networkFactor)
    - profile.waterDependency * (1 - waterFactor);
  let operatingPercent = Math.max(0, Math.min(100, Math.round(
    utilityCapacity * resourceFactor * 100
  )));
  // Critical missing resources can stop specific public services instead of
  // leaving them falsely "operational" just because electricity is present.
  if (resources.staffingCoveragePercent === 0) operatingPercent = 0;
  if (resources.equipmentConditionPercent <= 5) operatingPercent = Math.min(operatingPercent, 15);
  if (resources.sparePartsPercent === 0
    && ["empresa-electrica", "telecomunicaciones", "transporte-provincial", "empresa-acueducto"].includes(companyId))
    operatingPercent = Math.min(operatingPercent, 25);
  if (resources.fuelReservePercent === 0
    && ["empresa-electrica", "telecomunicaciones", "empresa-acueducto"].includes(companyId))
    operatingPercent = Math.min(operatingPercent, 25);
  if (resources.fuelReservePercent === 0 && companyId === "transporte-provincial")
    operatingPercent = Math.min(operatingPercent, 5);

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
  else if (operatingPercent < 92) activeRestrictions.push("Los servicios básicos disponibles están reduciendo el ritmo de las operaciones.");
  if (!services.mobileNetworkAvailable) activeRestrictions.push("Sin red móvil: sistemas de control, coordinación y pagos no disponibles.");
  else if (services.networkQualityScore !== null && services.networkQualityScore < 55)
    activeRestrictions.push("Internet lento: las operaciones digitales pueden tardar más.");
  if (companyId !== "empresa-acueducto") {
    if (services.waterAvailable === false)
      activeRestrictions.push("Sin suministro de agua: limpieza, higiene, refrigeración y operaciones auxiliares reducidas.");
    else if (services.waterAvailable === true && (services.waterPressurePercent ?? 100) < 55)
      activeRestrictions.push("Baja presión de agua: algunas operaciones de la empresa trabajan de forma limitada.");
  }
  if (resources.staffingCoveragePercent < 70)
    activeRestrictions.push("Falta personal para cubrir todas las guardias y turnos.");
  if (resources.fuelReservePercent === 0)
    activeRestrictions.push(companyId === "transporte-provincial"
      ? "Sin combustible: no pueden salir vehículos de la flota."
      : "Sin combustible de reserva: brigadas y equipos móviles no pueden operar normalmente.");
  else if (resources.fuelReservePercent < 35)
    activeRestrictions.push("Reservas de combustible críticas: servicios y desplazamientos limitados.");
  else if (resources.fuelReservePercent < 60)
    activeRestrictions.push("Combustible limitado: se priorizan tareas esenciales.");
  if (resources.sparePartsPercent < 35)
    activeRestrictions.push("Escasean los repuestos: las reparaciones pueden quedar pendientes.");
  if (resources.equipmentConditionPercent < 40)
    activeRestrictions.push("Equipos en mal estado: parte de la capacidad queda fuera de servicio.");

  return {
    companyId,
    powerDependency: profile.powerDependency,
    networkDependency: profile.networkDependency,
    waterDependency: profile.waterDependency,
    backupPowerFactor: profile.backupPowerFactor,
    backupNetworkFactor: profile.backupNetworkFactor,
    backupWaterFactor: profile.backupWaterFactor,
    operatingPercent,
    status,
    statusLabel,
    impactSummary: profile.impactSummary,
    activeRestrictions,
    resourceFactor,
    resources
  };
}


export type PublicEnterpriseStaffingProfile = {
  requiredStaffCount: number;
  npcDayStaffCount: number;
  npcNightStaffCount: number;
  dayShiftStartHour: number;
  dayShiftEndHour: number;
};

export const PUBLIC_ENTERPRISE_STAFFING_DEFAULTS: Record<string, PublicEnterpriseStaffingProfile> = {
  "empresa-electrica": { requiredStaffCount: 8, npcDayStaffCount: 4, npcNightStaffCount: 3, dayShiftStartHour: 6, dayShiftEndHour: 18 },
  "telecomunicaciones": { requiredStaffCount: 6, npcDayStaffCount: 3, npcNightStaffCount: 2, dayShiftStartHour: 6, dayShiftEndHour: 18 },
  "comercio-abastecimiento": { requiredStaffCount: 8, npcDayStaffCount: 4, npcNightStaffCount: 2, dayShiftStartHour: 6, dayShiftEndHour: 18 },
  "transporte-provincial": { requiredStaffCount: 6, npcDayStaffCount: 3, npcNightStaffCount: 2, dayShiftStartHour: 5, dayShiftEndHour: 23 },
  "empresa-acueducto": { requiredStaffCount: 8, npcDayStaffCount: 4, npcNightStaffCount: 3, dayShiftStartHour: 6, dayShiftEndHour: 18 }
};

export function calculatePublicEnterpriseStaffing(input: {
  requiredStaffCount: number;
  npcStaffOnDutyCount: number;
  playerEmployeesCount: number;
  playerOnShiftCount: number;
  staffingCeilingPercent?: number;
}) {
  const safeInt = (value: number, fallback: number) => Number.isFinite(value) ? Math.floor(value) : fallback;
  const requiredStaffCount = Math.max(1, Math.min(100, safeInt(input.requiredStaffCount, 1)));
  const npcStaffOnDutyCount = Math.max(0, Math.min(requiredStaffCount, safeInt(input.npcStaffOnDutyCount, 0)));
  const playerEmployeesCount = Math.max(0, safeInt(input.playerEmployeesCount, 0));
  const playerOnShiftCount = Math.max(0, Math.min(playerEmployeesCount, safeInt(input.playerOnShiftCount, 0)));
  const staffingCeilingPercent = Math.max(0, Math.min(100, safeInt(input.staffingCeilingPercent ?? 100, 100)));
  const staffOnDutyCount = Math.min(requiredStaffCount, npcStaffOnDutyCount + playerOnShiftCount);
  const physicalCoveragePercent = Math.round(staffOnDutyCount / requiredStaffCount * 100);
  return {
    requiredStaffCount, npcStaffOnDutyCount, playerEmployeesCount, playerOnShiftCount,
    playerOffShiftCount: Math.max(0, playerEmployeesCount - playerOnShiftCount),
    staffOnDutyCount, remainingStaffCount: Math.max(0, requiredStaffCount - staffOnDutyCount),
    physicalCoveragePercent,
    staffingCoveragePercent: Math.min(staffingCeilingPercent, physicalCoveragePercent),
    staffingCeilingPercent
  };
}
