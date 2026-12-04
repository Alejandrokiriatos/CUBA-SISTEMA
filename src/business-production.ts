export type ProductionRecipe = {
  id: string;
  name: string;
  description: string;
  sector: "production";
  inputs: Array<{ itemId: string; quantity: number }>;
  output: { itemId: string; quantity: number };
  secondsPerBatch: number;
};

export const PRODUCTION_RECIPES: ProductionRecipe[] = [
  { id: "panaderia-pan", name: "Hornear pan", description: "Transforma harina y levadura en pan para vender en el negocio.", sector: "production", inputs: [{ itemId: "harina", quantity: 2 }, { itemId: "levadura", quantity: 1 }], output: { itemId: "pan", quantity: 4 }, secondsPerBatch: 300 },
  { id: "taller-reparaciones", name: "Fabricar material de reparación", description: "Combina madera y acero para fabricar materiales de mantenimiento.", sector: "production", inputs: [{ itemId: "madera", quantity: 2 }, { itemId: "acero", quantity: 1 }], output: { itemId: "material-reparacion", quantity: 1 }, secondsPerBatch: 600 },
  { id: "taller-herramientas", name: "Montar kit de herramientas", description: "Un taller transforma madera y acero en herramientas para otros negocios.", sector: "production", inputs: [{ itemId: "madera", quantity: 2 }, { itemId: "acero", quantity: 3 }], output: { itemId: "kit-herramientas", quantity: 1 }, secondsPerBatch: 900 },
  { id: "ladrillera-ladrillos", name: "Cocer ladrillos", description: "La arcilla se transforma en ladrillos para construcción y reformas.", sector: "production", inputs: [{ itemId: "arcilla", quantity: 3 }], output: { itemId: "ladrillo", quantity: 6 }, secondsPerBatch: 480 },
  { id: "carpinteria-mueble", name: "Fabricar mueble básico", description: "Produce mobiliario sencillo usando madera y refuerzos de acero.", sector: "production", inputs: [{ itemId: "madera", quantity: 4 }, { itemId: "acero", quantity: 2 }], output: { itemId: "mueble-basico", quantity: 1 }, secondsPerBatch: 1200 }
];

export type ProductionPlan = { recipeId: string; batchCount: number; inputs: Array<{ itemId: string; quantity: number }>; output: { itemId: string; quantity: number }; durationSeconds: number };

export function calculateProductionPlan(recipe: ProductionRecipe | null | undefined, batchCount: number, currentOutputStock: number, outputStackLimit: number): ProductionPlan | null {
  if (!recipe || !Number.isSafeInteger(batchCount) || batchCount < 1 || batchCount > 10) return null;
  if (!Number.isSafeInteger(currentOutputStock) || currentOutputStock < 0) return null;
  if (!Number.isSafeInteger(outputStackLimit) || outputStackLimit < 1) return null;
  const outputQuantity = recipe.output.quantity * batchCount;
  if (currentOutputStock + outputQuantity > outputStackLimit) return null;
  return { recipeId: recipe.id, batchCount, inputs: recipe.inputs.map((input) => ({ itemId: input.itemId, quantity: input.quantity * batchCount })), output: { itemId: recipe.output.itemId, quantity: outputQuantity }, durationSeconds: recipe.secondsPerBatch * batchCount };
}
