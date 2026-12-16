// 回归用例：handoff-schema 的校验语义（正样本过、负样本拒、错误信息带字段路径）。
import assert from "node:assert/strict";
import { validateBrief, validateResult } from "../lib/handoff-schema.mjs";

const brief = { goal: "g", inputs: ["a"], writeScope: ["b"], acceptance: ["node x"], budgetMaxCny: 2, dependsOn: [] };
assert.equal(validateBrief(brief).ok, true, "valid brief must pass");
assert.deepEqual(validateBrief({ ...brief, goal: 42 }).errors.join(" "), String(validateBrief({ ...brief, goal: 42 }).errors[0]).slice(0, 0) + validateBrief({ ...brief, goal: 42 }).errors[0]);
const badGoal = validateBrief({ ...brief, goal: 42 });
assert.equal(badGoal.ok, false);
assert.match(badGoal.errors[0], /goal/);
const missingGoal = validateBrief({ inputs: ["a"], writeScope: [], acceptance: [] });
assert.equal(missingGoal.ok, false);
assert.match(missingGoal.errors[0], /goal/);
const badScope = validateBrief({ ...brief, writeScope: "b" });
assert.equal(badScope.ok, false);

const result = { taskId: "t", deliverables: ["d"], verification: [{ command: "c", exitCode: 0, excerpt: "ok" }], deviations: [], openQuestions: [] };
assert.equal(validateResult(result).ok, true);
const badVerif = validateResult({ ...result, verification: [{ command: "c", exitCode: "0" }] });
assert.equal(badVerif.ok, false);
const emptyVerif = validateResult({ ...result, verification: [] });
assert.equal(emptyVerif.ok, false, "verification must be non-empty array");

console.log("handoff-schema: all assertions passed");
