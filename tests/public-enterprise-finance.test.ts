import test from "node:test";
import assert from "node:assert/strict";
import {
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
