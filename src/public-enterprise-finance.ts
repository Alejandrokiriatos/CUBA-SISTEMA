export type PublicEnterpriseMovementType = "income" | "expense";
export type PublicEnterpriseFinanceCategory =
  | "budget_allocation" | "service_revenue" | "sales_revenue"
  | "salary" | "fuel" | "spare_parts" | "maintenance" | "logistics" | "operating_cost";

const INCOME_CATEGORIES = new Set<PublicEnterpriseFinanceCategory>([
  "budget_allocation", "service_revenue", "sales_revenue"
]);
const EXPENSE_CATEGORIES = new Set<PublicEnterpriseFinanceCategory>([
  "salary", "fuel", "spare_parts", "maintenance", "logistics", "operating_cost"
]);

export function isValidPublicEnterpriseFinanceEntry(
  movementType: string, category: string, amountCents: number
): boolean {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 2_000_000_000) return false;
  if (movementType === "income") return INCOME_CATEGORIES.has(category as PublicEnterpriseFinanceCategory);
  if (movementType === "expense") return EXPENSE_CATEGORIES.has(category as PublicEnterpriseFinanceCategory);
  return false;
}

export function calculatePublicEnterpriseBalance(
  currentBalanceCents: number, movementType: PublicEnterpriseMovementType, amountCents: number
): number | null {
  if (!Number.isSafeInteger(currentBalanceCents) || currentBalanceCents < 0
    || !Number.isSafeInteger(amountCents) || amountCents <= 0) return null;
  const next = currentBalanceCents + (movementType === "income" ? amountCents : -amountCents);
  return Number.isSafeInteger(next) && next >= 0 ? next : null;
}
