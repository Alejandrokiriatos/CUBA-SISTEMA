export type JobOffer = {
  id: string;
  title: string;
  description: string;
  salaryCentsMonthly: number;
  schedule: string;
  requirements: string[];
  slots: number;
};

export type PublicCompany = {
  id: string;
  name: string;
  sector: string;
  description: string;
  serviceImpact: string;
  location: string;
  jobs: JobOffer[];
};

export const PUBLIC_COMPANIES: PublicCompany[] = [
  {
    id: "empresa-electrica",
    name: "Empresa Eléctrica",
    sector: "Energía",
    description: "Operación y mantenimiento de la red eléctrica provincial.",
    serviceImpact: "El trabajo contribuye al mantenimiento del suministro eléctrico.",
    location: "Brigadas provinciales · todas las localidades",
    jobs: [
      {
        id: "operario-electrico",
        title: "Auxiliar de redes eléctricas",
        description: "Apoyo en inspecciones, mantenimiento preventivo y reporte de averías.",
        salaryCentsMonthly: 420000,
        schedule: "Turnos rotativos",
        requirements: ["Ser mayor de edad dentro del juego", "Formación técnica básica"],
        slots: 8
      }
    ]
  },
  {
    id: "telecomunicaciones",
    name: "Telecomunicaciones Nacionales",
    sector: "Conectividad",
    description: "Mantenimiento de antenas, enlaces y redes de comunicación.",
    serviceImpact: "El trabajo contribuye a mejorar la cobertura y la conectividad.",
    location: "Centro Habana · La Habana",
    jobs: [
      {
        id: "tecnico-telecom",
        title: "Técnico de telecomunicaciones",
        description: "Revisión de equipos, diagnóstico de incidencias y mantenimiento de red.",
        salaryCentsMonthly: 460000,
        schedule: "Jornada diurna",
        requirements: ["Conocimientos técnicos básicos", "Formación en telecomunicaciones"],
        slots: 6
      }
    ]
  },
  {
    id: "comercio-abastecimiento",
    name: "Comercio y Abastecimiento",
    sector: "Comercio",
    description: "Gestión de tiendas, almacenes y distribución de productos.",
    serviceImpact: "El trabajo contribuye al abastecimiento de los comercios.",
    location: "Centro Habana · La Habana",
    jobs: [
      {
        id: "dependiente-comercio",
        title: "Dependiente de comercio",
        description: "Atención a clientes, organización de productos y control de existencias.",
        salaryCentsMonthly: 310000,
        schedule: "Dos turnos",
        requirements: ["Atención al público", "Organización y responsabilidad"],
        slots: 12
      }
    ]
  },
  {
    id: "transporte-provincial",
    name: "Transporte Provincial",
    sector: "Transporte",
    description: "Operación y mantenimiento de los servicios de transporte urbano.",
    serviceImpact: "El trabajo contribuye a mantener las rutas de transporte.",
    location: "Centro Habana · La Habana",
    jobs: [
      {
        id: "mecanico-transporte",
        title: "Ayudante de mantenimiento",
        description: "Inspección básica y apoyo en la reparación de vehículos de servicio.",
        salaryCentsMonthly: 390000,
        schedule: "Turnos rotativos",
        requirements: ["Interés por la mecánica", "Formación técnica valorada"],
        slots: 5
      }
    ]
  },
  {
    id: "logistica-energetica",
    name: "Logística Energética Provincial",
    sector: "Energía y abastecimiento",
    description: "Recepción de importaciones en Matanzas, transporte de combustible hacia los depósitos provinciales y abastecimiento de centrales generadoras.",
    serviceImpact: "Las entregas de los transportistas mantienen existencias en los depósitos y permiten abastecer las centrales de cada provincia.",
    location: "Terminal nacional de Matanzas y depósitos provinciales",
    jobs: [
      {
        id: "transportista-combustible",
        title: "Transportista de combustible",
        description: "Cargar combustible importado en el terminal de Matanzas, transportarlo hasta los depósitos provinciales y abastecer la central local.",
        salaryCentsMonthly: 510000,
        schedule: "Turnos rotativos",
        requirements: ["Licencia de transporte dentro del juego", "Responsabilidad y conocimiento de rutas"],
        slots: 5
      }
    ]
  }
];

const JOB_INDEX = new Map(
  PUBLIC_COMPANIES.flatMap((company) =>
    company.jobs.map((job) => [job.id, { company, job }] as const)
  )
);

export function findJobOffer(jobId: string) {
  return JOB_INDEX.get(jobId) ?? null;
}


export type JobWorkplacePosition = {
  provinceId: string;
  localityId: string;
};

/** Validates where a player may begin a work shift for the selected occupation. */
export function isJobWorkplaceValid(
  jobId: string,
  position: JobWorkplacePosition | null,
  fuelDepotLocalityId: string | null = null
): boolean {
  if (!position) return false;
  if (jobId === "operario-electrico" || jobId === "tecnico-telecom") {
    // Field repair crews can clock in wherever their shared incident is located.
    return true;
  }
  if (jobId === "transportista-combustible") {
    return Boolean(fuelDepotLocalityId) && position.localityId === fuelDepotLocalityId;
  }
  return position.provinceId === "la-habana" && position.localityId === "centro-habana";
}

export function getJobWorkplaceInstruction(jobId: string): string {
  if (jobId === "operario-electrico" || jobId === "tecnico-telecom")
    return "Las brigadas de campo pueden iniciar turno en cualquier localidad.";
  if (jobId === "transportista-combustible")
    return "Debes acudir al depósito energético de la capital de tu provincia.";
  return "Debes acudir al centro de trabajo en Centro Habana.";
}
