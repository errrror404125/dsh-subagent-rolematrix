#!/usr/bin/env node
// 交接契约 lint：校验任务书 / 结果包样本是否符合 handoff-schema。
// 用法：node tools/handoff-lint.mjs [brief.json result.json]；无参数 = 跑内置正负样本自检（回归用例入口）。
import { readFileSync } from "node:fs";
import { validateBrief, validateResult } from "../lib/handoff-schema.mjs";

const SAMPLE_BRIEF = { goal: "给 dsh-subagent-rolematrix 加交接契约层 Stage 1", inputs: ["lib/index.js", "docs/handoff-templates.md"], writeScope: ["lib/handoff-schema.mjs", "tools/handoff-lint.mjs", "docs/handoff-templates.md"], acceptance: ["node tools/handoff-lint.mjs 退出码 0", "node --check lib/handoff-schema.mjs"], budgetMaxCny: 2, dependsOn: [] };
const SAMPLE_RESULT = { taskId: "t-1", deliverables: ["lib/handoff-schema.mjs"], verification: [{ command: "node tools/handoff-lint.mjs", exitCode: 0, excerpt: "LINT-OK" }], deviations: [], openQuestions: [] };
const BAD_BRIEF = { goal: 42, inputs: "not-array", writeScope: [], acceptance: [] };
const BAD_RESULT = { taskId: "t-1", deliverables: [], verification: [{ command: "x", exitCode: "zero" }] };

let failures = 0;
const expect = (label, cond) => { console.log((cond ? "PASS " : "FAIL ") + label); if (!cond) failures += 1; };

if (process.argv[2]) {
	const brief = validateBrief(JSON.parse(readFileSync(process.argv[2], "utf8")));
	const result = process.argv[3] ? validateResult(JSON.parse(readFileSync(process.argv[3], "utf8"))) : null;
	console.log(brief.ok ? "LINT-OK brief" : "LINT-ERR brief: " + brief.errors.join("; "));
	if (result) console.log(result.ok ? "LINT-OK result" : "LINT-ERR result: " + result.errors.join("; "));
	process.exit(brief.ok && (!result || result.ok) ? 0 : 1);
}

expect("sample brief valid", validateBrief(SAMPLE_BRIEF).ok);
expect("sample result valid", validateResult(SAMPLE_RESULT).ok);
expect("bad brief rejected", !validateBrief(BAD_BRIEF).ok);
expect("bad result rejected", !validateResult(BAD_RESULT).ok);
expect("bad brief mentions goal", validateBrief(BAD_BRIEF).errors.join(" ").includes("goal"));
console.log(failures === 0 ? "LINT-OK" : "LINT-FAIL " + failures);
process.exit(failures === 0 ? 0 : 1);
