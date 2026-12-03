import assert from "node:assert/strict";
import test from "node:test";
import { calculatePublicEnterpriseStaffing, PUBLIC_ENTERPRISE_STAFFING_DEFAULTS } from "../src/public-enterprise-operations.js";

test("NPC guard keeps basic public service coverage when no player is working", () => {
  const profile = PUBLIC_ENTERPRISE_STAFFING_DEFAULTS["empresa-electrica"];
  const day = calculatePublicEnterpriseStaffing({ requiredStaffCount: profile.requiredStaffCount, npcStaffOnDutyCount: profile.npcDayStaffCount, playerEmployeesCount: 0, playerOnShiftCount: 0 });
  const night = calculatePublicEnterpriseStaffing({ requiredStaffCount: profile.requiredStaffCount, npcStaffOnDutyCount: profile.npcNightStaffCount, playerEmployeesCount: 0, playerOnShiftCount: 0 });
  assert.equal(day.staffOnDutyCount, 4);
  assert.equal(day.staffingCoveragePercent, 50);
  assert.equal(night.staffOnDutyCount, 3);
  assert.equal(night.staffingCoveragePercent, 38);
});

test("only employees with an active work shift count toward coverage", () => {
  const onShift = calculatePublicEnterpriseStaffing({ requiredStaffCount: 6, npcStaffOnDutyCount: 2, playerEmployeesCount: 2, playerOnShiftCount: 1 });
  const offShift = calculatePublicEnterpriseStaffing({ requiredStaffCount: 6, npcStaffOnDutyCount: 2, playerEmployeesCount: 2, playerOnShiftCount: 0 });
  assert.equal(onShift.staffingCoveragePercent, 50);
  assert.equal(onShift.playerOffShiftCount, 1);
  assert.equal(offShift.staffingCoveragePercent, 33);
});

test("staffing respects headcount and administrator ceiling", () => {
  const capped = calculatePublicEnterpriseStaffing({ requiredStaffCount: 6, npcStaffOnDutyCount: 4, playerEmployeesCount: 8, playerOnShiftCount: 8, staffingCeilingPercent: 75 });
  assert.equal(capped.staffOnDutyCount, 6);
  assert.equal(capped.staffingCoveragePercent, 75);
});
