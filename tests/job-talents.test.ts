import assert from "node:assert/strict";
import test from "node:test";

import { PUBLIC_COMPANIES } from "../src/job-data.js";
import {
  JOB_TALENT_TREES,
  calculateJobProgressAward,
  jobLevelFromXp
} from "../src/job-talents.js";

test("every registered profession has its own talent branch", () => {
  const jobs = PUBLIC_COMPANIES.flatMap((company) => company.jobs);
  for (const job of jobs) {
    assert.ok(JOB_TALENT_TREES[job.id], "Missing talent tree for " + job.id);
    assert.ok(JOB_TALENT_TREES[job.id].talents.length >= 3, "Talent branch is too short for " + job.id);
    assert.ok(JOB_TALENT_TREES[job.id].talents.some((talent) => talent.implemented !== false),
      "A profession needs at least one usable talent: " + job.id);
    const talentIds = JOB_TALENT_TREES[job.id].talents.map((talent) => talent.id);
    assert.equal(new Set(talentIds).size, talentIds.length, "Duplicate talent in " + job.id);
  }
  assert.ok(jobs.some((job) => job.id === "almacenero"));
});

test("job levels advance once per 100 experience points", () => {
  assert.equal(jobLevelFromXp(0), 1);
  assert.equal(jobLevelFromXp(99), 1);
  assert.equal(jobLevelFromXp(100), 2);
  assert.equal(jobLevelFromXp(250), 3);
  assert.equal(jobLevelFromXp(-20), 1);
});

test("each newly reached professional level grants one talent point", () => {
  assert.deepEqual(calculateJobProgressAward(90, 25), {
    xp: 115,
    level: 2,
    levelsGained: 1,
    talentPointsGained: 1,
    xpIntoLevel: 15,
    xpForNextLevel: 100
  });
  assert.equal(calculateJobProgressAward(0, 200).talentPointsGained, 2);
  assert.equal(calculateJobProgressAward(125, 20).talentPointsGained, 0);
});
