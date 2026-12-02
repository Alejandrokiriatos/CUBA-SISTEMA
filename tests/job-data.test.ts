import assert from "node:assert/strict";
import test from "node:test";
import {
  getJobWorkplaceInstruction,
  isJobWorkplaceValid
} from "../src/job-data.js";

test("electricity and telecom field crews can start shifts in any province locality", () => {
  for (const jobId of ["operario-electrico", "tecnico-telecom"]) {
    assert.equal(isJobWorkplaceValid(jobId, {
      provinceId: "santiago-de-cuba",
      localityId: "el-cobre"
    }), true);
    assert.equal(isJobWorkplaceValid(jobId, {
      provinceId: "pinar-del-rio",
      localityId: "vinales"
    }), true);
  }
});

test("fuel transporters must be at the capital depot of their province", () => {
  assert.equal(isJobWorkplaceValid("transportista-combustible", {
    provinceId: "matanzas",
    localityId: "matanzas-ciudad"
  }, "matanzas-ciudad"), true);
  assert.equal(isJobWorkplaceValid("transportista-combustible", {
    provinceId: "matanzas",
    localityId: "varadero"
  }, "matanzas-ciudad"), false);
  assert.equal(isJobWorkplaceValid("transportista-combustible", {
    provinceId: "matanzas",
    localityId: "matanzas-ciudad"
  }, null), false);
});

test("other occupations retain their assigned Centro Habana workplace", () => {
  assert.equal(isJobWorkplaceValid("dependiente-comercio", {
    provinceId: "la-habana",
    localityId: "centro-habana"
  }), true);
  assert.equal(isJobWorkplaceValid("dependiente-comercio", {
    provinceId: "la-habana",
    localityId: "vedado"
  }), false);
  assert.equal(isJobWorkplaceValid("mecanico-transporte", {
    provinceId: "matanzas",
    localityId: "matanzas-ciudad"
  }), false);
});

test("workplace messages explain field, depot and fixed-site rules", () => {
  assert.match(getJobWorkplaceInstruction("operario-electrico"), /cualquier localidad/i);
  assert.match(getJobWorkplaceInstruction("transportista-combustible"), /depósito energético/i);
  assert.match(getJobWorkplaceInstruction("dependiente-comercio"), /Centro Habana/i);
});
