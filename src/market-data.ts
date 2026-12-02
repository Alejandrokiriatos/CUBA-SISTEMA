import { findInventoryItem } from "./inventory-data.js";

export type MarketProduct = {
  id: string;
  shopId: string;
  shopName: string;
  name: string;
  category: string;
  description: string;
  unitPriceCents: number;
  startingStock: number;
};

export const MARKET_PRODUCTS: MarketProduct[] = [
  {
    id: "agua-embotellada",
    shopId: "tienda-barrio",
    shopName: "Tienda del Barrio",
    name: "Agua embotellada",
    category: "consumible",
    description: "Botella de agua potable para llevar contigo.",
    unitPriceCents: 1200,
    startingStock: 120
  },
  {
    id: "pan",
    shopId: "tienda-barrio",
    shopName: "Tienda del Barrio",
    name: "Pan",
    category: "consumible",
    description: "Alimento básico para el ciudadano.",
    unitPriceCents: 2000,
    startingStock: 100
  },
  {
    id: "botiquin",
    shopId: "farmacia",
    shopName: "Farmacia Comunitaria",
    name: "Botiquín",
    category: "consumible",
    description: "Suministro médico básico para emergencias.",
    unitPriceCents: 18000,
    startingStock: 20
  },
  {
    id: "kit-herramientas",
    shopId: "ferreteria",
    shopName: "Ferretería Provincial",
    name: "Kit de herramientas",
    category: "herramienta",
    description: "Herramientas básicas para trabajos y reparaciones.",
    unitPriceCents: 45000,
    startingStock: 10
  },
  {
    id: "material-reparacion",
    shopId: "ferreteria",
    shopName: "Ferretería Provincial",
    name: "Material de reparación",
    category: "material",
    description: "Suministros para mantenimiento de infraestructuras.",
    unitPriceCents: 7000,
    startingStock: 30
  }
];

const MARKET_INDEX = new Map(
  MARKET_PRODUCTS.map((product) => [product.id, product])
);

export function findMarketProduct(productId: string) {
  const product = MARKET_INDEX.get(productId);
  if (!product) return null;
  const item = findInventoryItem(product.id);
  if (!item || item.category === "documento") return null;
  return { ...product, stackLimit: item.stackLimit, icon: item.icon };
}
