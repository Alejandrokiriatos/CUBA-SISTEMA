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

export function assessPublicEnterpriseFinancialHealth(input: {
  balanceCents: number; income30dCents: number; expense30dCents: number;
}): {
  net30dCents: number; averageDailyExpenseCents: number; estimatedRunwayDays: number | null;
  status: "healthy" | "warning" | "critical" | "inactive";
} {
  const { balanceCents, income30dCents, expense30dCents } = input;
  if (![balanceCents, income30dCents, expense30dCents].every(Number.isSafeInteger)
    || balanceCents < 0 || income30dCents < 0 || expense30dCents < 0)
    throw new RangeError("Invalid public enterprise financial metrics");
  const averageDailyExpenseCents = Math.ceil(expense30dCents / 30);
  const estimatedRunwayDays = averageDailyExpenseCents > 0
    ? Math.floor(balanceCents / averageDailyExpenseCents) : null;
  const net30dCents = income30dCents - expense30dCents;
  let status: "healthy" | "warning" | "critical" | "inactive";
  if (income30dCents === 0 && expense30dCents === 0) status = "inactive";
  else if (balanceCents === 0 || (estimatedRunwayDays !== null && estimatedRunwayDays < 7)) status = "critical";
  else if (net30dCents < 0 || (estimatedRunwayDays !== null && estimatedRunwayDays < 30)) status = "warning";
  else status = "healthy";
  return { net30dCents, averageDailyExpenseCents, estimatedRunwayDays, status };
}
