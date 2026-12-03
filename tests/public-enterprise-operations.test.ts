import assert from "node:assert/strict";
import test from "node:test";
import {
  calculatePublicEnterpriseOperation,
  calculatePublicEnterpriseStaffing,
  PUBLIC_ENTERPRISE_STAFFING_DEFAULTS
} from "../src/public-enterprise-operations.js";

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


test("public enterprise capacity reacts to a configured locality water outage", () => {
  const base = {
    electricityAvailable: true,
    mobileNetworkAvailable: true,
    networkQualityScore: 100,
    resources: {
      staffingCoveragePercent: 100,
      fuelReservePercent: 100,
      sparePartsPercent: 100,
      equipmentConditionPercent: 100
    }
  };
  const withoutWaterModel = calculatePublicEnterpriseOperation("comercio-abastecimiento", base);
  const withWater = calculatePublicEnterpriseOperation("comercio-abastecimiento", {
    ...base,
    waterAvailable: true,
    waterPressurePercent: 100
  });
  const withoutWater = calculatePublicEnterpriseOperation("comercio-abastecimiento", {
    ...base,
    waterAvailable: false,
    waterPressurePercent: 0
  });
  assert.equal(withoutWaterModel?.operatingPercent, 100);
  assert.equal(withWater?.operatingPercent, 100);
  assert.ok((withoutWater?.operatingPercent ?? 100) < 100);
  assert.ok(withoutWater?.activeRestrictions.some((item) => /Sin suministro de agua/.test(item)));
});

test("low water pressure reduces public enterprise output without inventing an outage", () => {
  const result = calculatePublicEnterpriseOperation("comercio-abastecimiento", {
    electricityAvailable: true,
    mobileNetworkAvailable: true,
    networkQualityScore: 100,
    waterAvailable: true,
    waterPressurePercent: 20
  });
  assert.ok(result);
  assert.ok(result.operatingPercent < 100);
  assert.ok(result.activeRestrictions.some((item) => /Baja presión de agua/.test(item)));
  assert.equal(result.status === "stopped", false);
});


test("the aqueduct utility depends on power and keeps a dedicated workforce profile", () => {
  const operating = calculatePublicEnterpriseOperation("empresa-acueducto", {
    electricityAvailable: true,
    mobileNetworkAvailable: true,
    networkQualityScore: 100
  });
  const blackout = calculatePublicEnterpriseOperation("empresa-acueducto", {
    electricityAvailable: false,
    mobileNetworkAvailable: true,
    networkQualityScore: 100
  });
  assert.ok(operating);
  assert.ok(blackout);
  assert.equal(operating.operatingPercent, 100);
  assert.ok(blackout.operatingPercent < operating.operatingPercent);
  assert.equal(operating.waterDependency, 0);
});
