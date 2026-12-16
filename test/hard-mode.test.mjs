import test from "node:test";
import assert from "node:assert/strict";
import { decideHardMode } from "../lib/hard-mode.mjs";

test("hard mode transitions and stop conditions", () => {
	assert.equal(decideHardMode({ escalated: true }).action, "enter_hard_plan");
	assert.equal(decideHardMode({ repeatedFindings: true, rounds: 2 }).roleId, "planner-astra");
	assert.equal(decideHardMode({ mode: "HARD_PLAN", planSpawnsUsed: 0, planSpawnsCap: 1 }).action, "stay");
	assert.equal(decideHardMode({ mode: "HARD_PLAN", planSpawnsCap: 0 }).action, "enter_hard_solo");
	assert.equal(decideHardMode({ mode: "HARD_PLAN", planSpawnsUsed: 1, planSpawnsCap: 1 }).action, "enter_hard_exec");
	assert.equal(decideHardMode({ mode: "HARD_EXEC", findingsUnchangedRounds: 2 }).action, "enter_hard_solo");
	assert.equal(decideHardMode({ mode: "HARD_EXEC", soloRounds: 6 }).action, "halt");
	assert.equal(decideHardMode({ mode: "HARD_SOLO", findingsUnchangedRounds: 2 }).action, "halt");
	assert.equal(decideHardMode({ mode: "HARD_SOLO", soloRounds: 1 }).action, "stay");
	assert.equal(decideHardMode({ mode: "NORMAL" }).mode, "NORMAL");
});
