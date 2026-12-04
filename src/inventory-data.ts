export type InventoryItem = {
  id: string;
  name: string;
  category: "consumible" | "herramienta" | "material" | "documento";
  icon: string;
  description: string;
  stackLimit: number;
};

export const INVENTORY_ITEMS: InventoryItem[] = [
  {
    id: "agua-embotellada",
    name: "Agua embotellada",
    category: "consumible",
    icon: "◉",
    description: "Botella de agua para las actividades del ciudadano.",
    stackLimit: 50
  },
  {
    id: "pan",
    name: "Pan",
    category: "consumible",
    icon: "▰",
    description: "Alimento básico. El sistema de necesidades se conectará en una etapa posterior.",
    stackLimit: 50
  },
  {
    id: "botiquin",
    name: "Botiquín",
    category: "consumible",
    icon: "✚",
    description: "Suministro médico básico. Su efecto se activará con el sistema de salud del juego.",
    stackLimit: 10
  },
  {
    id: "kit-herramientas",
    name: "Kit de herramientas",
    category: "herramienta",
    icon: "⚒",
    description: "Herramientas para trabajos y reparaciones.",
    stackLimit: 5
  },
  {
    id: "material-reparacion",
    name: "Material de reparación",
    category: "material",
    icon: "▦",
    description: "Material básico para tareas de mantenimiento.",
    stackLimit: 100
  },
  {
    id: "harina",
    name: "Harina",
    category: "material",
    icon: "▤",
    description: "Materia prima para la producción de alimentos.",
    stackLimit: 100
  },
  {
    id: "levadura",
    name: "Levadura",
    category: "material",
    icon: "◌",
    description: "Ingrediente necesario para elaborar pan.",
    stackLimit: 50
  },
  {
    id: "madera",
    name: "Madera",
    category: "material",
    icon: "▥",
    description: "Materia prima para fabricar materiales y productos.",
    stackLimit: 100
  },
  {
    id: "acero",
    name: "Acero",
    category: "material",
    icon: "▦",
    description: "Materia prima metálica para la fabricación.",
    stackLimit: 100
  },
  {
    id: "arcilla",
    name: "Arcilla",
    category: "material",
    icon: "◧",
    description: "Materia prima para ladrilleras y producción de materiales de construcción.",
    stackLimit: 100
  },
  {
    id: "ladrillo",
    name: "Ladrillo",
    category: "material",
    icon: "▰",
    description: "Material de construcción elaborado en una ladrillera.",
    stackLimit: 100
  },
  {
    id: "mueble-basico",
    name: "Mueble básico",
    category: "material",
    icon: "▣",
    description: "Mobiliario sencillo fabricado en un taller de carpintería.",
    stackLimit: 20
  },
  {
    id: "documento-identidad",
    name: "Documento de identidad",
    category: "documento",
    icon: "▤",
    description: "Documento personal del ciudadano. No se puede transferir.",
    stackLimit: 1
  }
];

const ITEM_INDEX = new Map(INVENTORY_ITEMS.map((item) => [item.id, item]));

export function findInventoryItem(itemId: string): InventoryItem | null {
  return ITEM_INDEX.get(itemId) ?? null;
}
