// 交接契约层 Stage 1：TaskBrief / ResultPacket 的结构化定义与校验。
// 校验引擎 = @deepseek-ai/schemastery（与 lib/index.js 的 roleSchema 同源，无 zod）。
// schemastery 语义：object 字段默认可选；.required() 强制；类型不符抛 ValidationError；额外键放过。
// Stage 1 只做定义 + 独立校验函数；Stage 2（另排期）才在 team_task_create / complete 边界调用。
import z from "@deepseek-ai/schemastery";

/** 任务书：team_task_create 的 description 应能无损映射到本结构。 */
export const taskBriefSchema = z.object({
	goal: z.string().required(),
	inputs: z.array(z.string()).required(),
	writeScope: z.array(z.string()).required().min(1),
	acceptance: z.array(z.string()).required().min(1),
	budgetMaxCny: z.number(),
	dependsOn: z.array(z.string())
});

/** 结果包：子代理回报时替代自由散文，只转述证据。 */
export const resultPacketSchema = z.object({
	taskId: z.string().required(),
	deliverables: z.array(z.string()).required().min(1),
	verification: z.array(z.object({
		command: z.string().required(),
		exitCode: z.number().required(),
		excerpt: z.string()
	}).required()).required().min(1),
	deviations: z.array(z.string()),
	openQuestions: z.array(z.string())
});

/** @returns {{ok: boolean, errors: string[]}} */
export function validateBrief(value) { return check(taskBriefSchema, value); }
/** @returns {{ok: boolean, errors: string[]}} */
export function validateResult(value) {
	const base = check(resultPacketSchema, value);
	// schemastery 的 min(1) 在 inner 为 object 的数组上被静默忽略（2026-12-09 实测），手动补长度检查。
	if (base.ok && Array.isArray(value && value.verification) && value.verification.length === 0) {
		return { ok: false, errors: ["$.verification expected array length >= 1 but got 0"] };
	}
	return base;
}

function check(schema, value) {
	try {
		schema(value);
		return { ok: true, errors: [] };
	} catch (error) {
		return { ok: false, errors: [String(error && error.message || error)] };
	}
}
