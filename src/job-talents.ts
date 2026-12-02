export type JobTalent = {
  id: string;
  name: string;
  description: string;
  maxRank: number;
  pointCost: number;
  implemented?: boolean;
  requires?: { talentId: string; rank: number };
};

export type JobTalentTree = {
  title: string;
  description: string;
  talents: JobTalent[];
};

export const JOB_TALENT_TREES: Record<string, JobTalentTree> = {
  "operario-electrico": {
    title: "Especialización eléctrica",
    description: "Mejora el diagnóstico, la reparación y el mantenimiento de la red.",
    talents: [
      { id: "diagnostico-electrico", name: "Diagnóstico eléctrico", description: "Desbloquea el camino hacia las técnicas avanzadas de reparación eléctrica.", maxRank: 3, pointCost: 1 },
      { id: "reparacion-eficiente", name: "Reparación eficiente", description: "Cada rango aporta un punto adicional de trabajo al reparar una incidencia.", maxRank: 3, pointCost: 1, requires: { talentId: "diagnostico-electrico", rank: 1 } },
      { id: "mantenimiento-preventivo", name: "Mantenimiento preventivo", description: "Reduce la frecuencia de futuras incidencias en los sistemas que mantienes.", maxRank: 2, pointCost: 1, implemented: false, requires: { talentId: "reparacion-eficiente", rank: 1 } }
    ]
  },
  "tecnico-telecom": {
    title: "Especialización en telecomunicaciones",
    description: "Desarrolla la capacidad de diagnóstico y mantenimiento de la red.",
    talents: [
      { id: "diagnostico-red", name: "Diagnóstico de red", description: "Desbloquea el camino hacia las técnicas avanzadas de reparación de red.", maxRank: 3, pointCost: 1 },
      { id: "reparacion-red", name: "Reparación de enlaces", description: "Cada rango aporta un punto adicional de trabajo al reparar una incidencia de red.", maxRank: 3, pointCost: 1, requires: { talentId: "diagnostico-red", rank: 1 } },
      { id: "mantenimiento-remoto", name: "Mantenimiento remoto", description: "Permite gestionar tareas técnicas con mayor eficiencia.", maxRank: 2, pointCost: 1, implemented: false, requires: { talentId: "reparacion-red", rank: 1 } }
    ]
  },
  "dependiente-comercio": {
    title: "Especialización comercial",
    description: "Mejora la gestión del comercio y la lectura de la demanda local.",
    talents: [
      { id: "lectura-demanda", name: "Lectura de demanda", description: "Aumenta la probabilidad de que los productos publicados encuentren compradores en la demanda automática.", maxRank: 3, pointCost: 1 },
      { id: "rotacion-productos", name: "Rotación de productos", description: "Aumenta las unidades vendidas en cada operación automática en 1 por cada dos rangos.", maxRank: 3, pointCost: 1, requires: { talentId: "lectura-demanda", rank: 1 } },
      { id: "gestion-comercial", name: "Gestión comercial", description: "Mejora la organización de surtido y precios.", maxRank: 2, pointCost: 1, implemented: false, requires: { talentId: "rotacion-productos", rank: 1 } }
    ]
  },
  "almacenero": {
    title: "Especialización de almacén y abastecimiento",
    description: "Domina las existencias, las compras mayoristas y la reposición del negocio.",
    talents: [
      { id: "control-inventario", name: "Control de inventario", description: "Desbloquea las compras mayoristas y aumenta el límite por pedido en 25 unidades por rango adicional.", maxRank: 3, pointCost: 1 },
      { id: "reposicion-automatica", name: "Reposición automática", description: "Desbloquea pedidos automáticos al proveedor cuando un producto cae por debajo del mínimo configurado.", maxRank: 1, pointCost: 2, requires: { talentId: "control-inventario", rank: 1 } },
      { id: "compra-inteligente", name: "Compra inteligente", description: "Reduce el coste de compra mayorista un 3 % por rango.", maxRank: 3, pointCost: 1, requires: { talentId: "control-inventario", rank: 1 } },
      { id: "planificacion-abastecimiento", name: "Planificación de abastecimiento", description: "Añade dos unidades a cada pedido de reposición automática por rango.", maxRank: 2, pointCost: 1, requires: { talentId: "reposicion-automatica", rank: 1 } }
    ]
  },
  "mecanico-transporte": {
    title: "Especialización mecánica",
    description: "Desarrolla diagnóstico, reparación y mantenimiento de vehículos.",
    talents: [
      { id: "productividad-taller", name: "Productividad de taller", description: "Aumenta un 3 % la nómina por rango mientras trabajas como mecánico.", maxRank: 3, pointCost: 1 },
      { id: "diagnostico-mecanico", name: "Diagnóstico mecánico", description: "Desbloquea el diagnóstico de averías de vehículos cuando se incorpore el sistema de flota.", maxRank: 3, pointCost: 1, implemented: false },
      { id: "mantenimiento-flota", name: "Mantenimiento de flota", description: "Mejora el mantenimiento preventivo de los vehículos de servicio.", maxRank: 2, pointCost: 1, implemented: false, requires: { talentId: "diagnostico-mecanico", rank: 1 } }
    ]
  }
};

export function findJobTalent(jobId: string, talentId: string): JobTalent | null {
  return JOB_TALENT_TREES[jobId]?.talents.find((talent) => talent.id === talentId) ?? null;
}

export function jobLevelFromXp(xp: number): number {
  return Math.floor(Math.max(0, xp) / 100) + 1;
}

export function calculateJobProgressAward(currentXp: number, gainedXp: number) {
  const safeCurrentXp = Math.max(0, Math.floor(currentXp));
  const safeGainedXp = Math.max(0, Math.floor(gainedXp));
  const oldLevel = jobLevelFromXp(safeCurrentXp);
  const newXp = safeCurrentXp + safeGainedXp;
  const newLevel = jobLevelFromXp(newXp);
  return {
    xp: newXp,
    level: newLevel,
    levelsGained: newLevel - oldLevel,
    talentPointsGained: newLevel - oldLevel,
    xpIntoLevel: newXp % 100,
    xpForNextLevel: 100
  };
}
