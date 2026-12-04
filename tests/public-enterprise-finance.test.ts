import test from "node:test";
import assert from "node:assert/strict";
import {
  assessPublicEnterpriseFinancialHealth,
  calculatePublicEnterpriseBalance,
  isValidPublicEnterpriseFinanceEntry
} from "../src/public-enterprise-finance.js";

test("income categories and expense categories cannot be interchanged", () => {
  assert.equal(isValidPublicEnterpriseFinanceEntry("income", "budget_allocation", 100), true);
  assert.equal(isValidPublicEnterpriseFinanceEntry("expense", "salary", 100), true);
  assert.equal(isValidPublicEnterpriseFinanceEntry("income", "salary", 100), false);
  assert.equal(isValidPublicEnterpriseFinanceEntry("expense", "sales_revenue", 100), false);
});

test("financial entries require safe positive integer cents", () => {
  assert.equal(isValidPublicEnterpriseFinanceEntry("income", "sales_revenue", 1), true);
  assert.equal(isValidPublicEnterpriseFinanceEntry("income", "sales_revenue", 0), false);
  assert.equal(isValidPublicEnterpriseFinanceEntry("income", "sales_revenue", 1.5), false);
  assert.equal(isValidPublicEnterpriseFinanceEntry("income", "sales_revenue", Number.MAX_SAFE_INTEGER), false);
});

test("expenses cannot overdraw a public enterprise account", () => {
  assert.equal(calculatePublicEnterpriseBalance(500, "expense", 300), 200);
  assert.equal(calculatePublicEnterpriseBalance(500, "expense", 500), 0);
  assert.equal(calculatePublicEnterpriseBalance(500, "expense", 501), null);
});

test("income increases the account balance without floating point arithmetic", () => {
  assert.equal(calculatePublicEnterpriseBalance(100, "income", 25), 125);
  assert.equal(calculatePublicEnterpriseBalance(0, "income", 1), 1);
});

test("invalid balances and amounts are rejected", () => {
  assert.equal(calculatePublicEnterpriseBalance(-1, "income", 10), null);
  assert.equal(calculatePublicEnterpriseBalance(100, "expense", 0), null);
});

test("financial health estimates cash runway from the last 30 days", () => {
  const result = assessPublicEnterpriseFinancialHealth({
    balanceCents: 9000, income30dCents: 10000, expense30dCents: 30000
  });
  assert.equal(result.averageDailyExpenseCents, 1000);
  assert.equal(result.estimatedRunwayDays, 9);
  assert.equal(result.net30dCents, -20000);
  assert.equal(result.status, "warning");
});

test("financial health marks a business critical when cash runway is under seven days", () => {
  const result = assessPublicEnterpriseFinancialHealth({
    balanceCents: 500, income30dCents: 1000, expense30dCents: 30000
  });
  assert.equal(result.estimatedRunwayDays, 1);
  assert.equal(result.status, "critical");
});

test("financial health distinguishes an account without activity", () => {
  const result = assessPublicEnterpriseFinancialHealth({
    balanceCents: 0, income30dCents: 0, expense30dCents: 0
  });
  assert.equal(result.estimatedRunwayDays, null);
  assert.equal(result.status, "inactive");
});

test("financial health rejects negative or unsafe metrics", () => {
  assert.throws(() => assessPublicEnterpriseFinancialHealth({
    balanceCents: -1, income30dCents: 0, expense30dCents: 0
  }), RangeError);
});
