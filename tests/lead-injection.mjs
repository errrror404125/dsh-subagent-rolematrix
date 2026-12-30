/**
 * dsh-subagent-rolematrix: A/B 入口指令与 Lead 升档的回归测试。
 *
 *   node D:\DSH\teams\dsh-team-roles\tests\lead-injection.mjs
 *
 * 纯函数直测（不启 dsh、不碰真实会话文件）。补丁被冲掉 / 条件放宽导致
 * 「关着也注入」「子 agent 也升档」都会在这里先红。
 */
import assert from "node:assert/strict";
import {
	TEAM_ENTRY_DIRECTIVE,
	TEAM_PROTOCOL,
	LEAD_ESCALATION,
	planTeamEntryDirective,
	planLeadEscalation,
	teamDirectiveMessage,
	isChildSession
} from "../lib/index.js";

const checks = [];
function check(name, fn) {
	try {
		fn();
		checks.push({ name, ok: true });
	} catch (error) {
		checks.push({ name, ok: false, error: String(error?.message ?? error) });
	}
}

const userSpeech = { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "建一个 Godot 第三人称演示" }] };
const noticeOnly = { role: "user", source: { kind: "plugin:other", form: "notice" }, content: [{ type: "text", text: "x" }] };

check("入口指令：开 + root + step1 + 真实发言 → 注入", () => {
	assert.equal(planTeamEntryDirective({ step: 1, messages: [userSpeech] }, { on: true, isChild: false }), TEAM_ENTRY_DIRECTIVE);
});

check("入口指令：开关关闭 → 不注入", () => {
	assert.equal(planTeamEntryDirective({ step: 1, messages: [userSpeech] }, { on: false, isChild: false }), null);
});

check("入口指令：子 agent → 不注入", () => {
	assert.equal(planTeamEntryDirective({ step: 1, messages: [userSpeech] }, { on: true, isChild: true }), null);
});

check("入口指令：step 2 起 → 不注入", () => {
	assert.equal(planTeamEntryDirective({ step: 2, messages: [userSpeech] }, { on: true, isChild: false }), null);
});

check("入口指令：只有 notice、没有真实发言 → 不注入", () => {
	assert.equal(planTeamEntryDirective({ step: 1, messages: [noticeOnly] }, { on: true, isChild: false }), null);
});

check("入口指令：messages 缺失 → 不注入", () => {
	assert.equal(planTeamEntryDirective({ step: 1 }, { on: true, isChild: false }), null);
});

check("入口指令：正文含四件套与豁免句式", () => {
	for (const needle of ["team_role_suggest", "team_task_create", "spawn_teammate", "团队豁免", "团队模式"]) {
		assert.ok(TEAM_ENTRY_DIRECTIVE.includes(needle), "缺少 " + needle);
	}
});

check("入口指令：复杂任务先规划、单文件小改跳过规划", () => {
	for (const needle of ["PLAN.md", "planner-sol", "planner-astra", "planner-opus", "A 复杂任务", "B 单文件小改", "不得边做边改计划"]) {
		assert.ok(TEAM_ENTRY_DIRECTIVE.includes(needle), "缺少 " + needle);
	}
});

check("入口指令：小改由 critic 兼跑验收，verifier 只做多文件/交付", () => {
	assert.ok(TEAM_ENTRY_DIRECTIVE.includes("⑥验收合并"));
	assert.ok(/critic-sol 兼跑验收命令/.test(TEAM_ENTRY_DIRECTIVE));
	assert.ok(/不再单独 spawn verifier-ds/.test(TEAM_ENTRY_DIRECTIVE));
	assert.ok(/交付件时，才 spawn verifier-ds/.test(TEAM_ENTRY_DIRECTIVE));
});

check("协议：规划优先与验收合成都写进 system 段", () => {
	assert.ok(TEAM_PROTOCOL.includes("规划优先"));
	assert.ok(TEAM_PROTOCOL.includes("critic-sol 兼跑验收命令"));
});

check("升档：默认关闭（escalate 未开）→ 原对象返回", () => {
	const before = { provider: "deepseek-official", model: "deepseek-flash" };
	assert.equal(planLeadEscalation(before, { on: true, isChild: false }), before);
	assert.equal(planLeadEscalation(before, { on: true, isChild: false, escalate: false }), before);
});

check("升档：显式 escalate=true 时 flash → v4-pro/high，其余字段保留", () => {
	const before = { provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 256000, temperature: 0.3 };
	const after = planLeadEscalation(before, { on: true, isChild: false, escalate: true });
	assert.deepEqual(after, { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high", maxTokens: 256000, temperature: 0.3 });
	assert.equal(before.model, "deepseek-flash", "不得原地改配置对象");
});

check("升档：已是强模型 → 原对象返回", () => {
	const before = { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high" };
	assert.equal(planLeadEscalation(before, { on: true, isChild: false, escalate: true }), before);
});

check("升档：别的供应商 → 原对象返回", () => {
	const before = { provider: "zai", model: "deepseek-flash" };
	assert.equal(planLeadEscalation(before, { on: true, isChild: false, escalate: true }), before);
});

check("升档：会话关闭 / 子 agent → 原对象返回（即使配置开了升档）", () => {
	const before = { provider: "deepseek-official", model: "deepseek-flash" };
	assert.equal(planLeadEscalation(before, { on: false, isChild: false, escalate: true }), before);
	assert.equal(planLeadEscalation(before, { on: true, isChild: true, escalate: true }), before);
});

check("升档常量：deepseek-official / deepseek-v4-pro / high", () => {
	assert.deepEqual(LEAD_ESCALATION, { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high" });
	assert.ok(Object.isFrozen(LEAD_ESCALATION));
});

check("消息形状：uuid / role=user / notice / summary≤120 / 深度冻结", () => {
	const message = teamDirectiveMessage();
	assert.match(message.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	assert.equal(message.role, "user");
	assert.equal(message.content.length, 1);
	assert.equal(message.content[0].type, "text");
	assert.equal(message.content[0].text, TEAM_ENTRY_DIRECTIVE);
	assert.equal(message.source.kind, "plugin:dsh-subagent-rolematrix");
	assert.equal(message.source.form, "notice");
	assert.ok(message.source.summary.length <= 120);
	assert.ok(!message.source.summary.includes("\n"), "summary 必须单行");
	assert.ok(Object.isFrozen(message), "message 未冻结");
	assert.ok(Object.isFrozen(message.content), "content 未冻结");
	assert.ok(Object.isFrozen(message.content[0]), "content[0] 未冻结");
	assert.ok(Object.isFrozen(message.source), "source 未冻结");
});

check("消息形状：自定义文本也被单行化", () => {
	const message = teamDirectiveMessage("第一行\n第二行\n\n第三行");
	assert.equal(message.content[0].text, "第一行\n第二行\n\n第三行");
	assert.equal(message.source.summary, "第一行 第二行 第三行");
});

check("消息形状：null/空文本兜底为默认指令，content.text 绝不能是 null", () => {
	for (const bad of [null, "", "   ", 0, {}]) {
		const message = teamDirectiveMessage(bad);
		assert.equal(typeof message.content[0].text, "string");
		assert.equal(message.content[0].text, TEAM_ENTRY_DIRECTIVE);
		assert.notEqual(message.source.summary, "null");
	}
});

check("子 agent 判定：parentSession / delegationDepth / root", () => {
	assert.equal(isChildSession({ session: { header: { id: "s1", parentSession: "session-root" } } }), true);
	assert.equal(isChildSession({ session: { header: { id: "s1", delegationDepth: 1 } } }), true);
	assert.equal(isChildSession({ session: { header: { id: "s1" } } }), false);
	assert.equal(isChildSession({ id: "s1" }), false);
	assert.equal(isChildSession(null), false);
});

const failed = checks.filter((entry) => !entry.ok);
for (const entry of checks) console.log((entry.ok ? "PASS " : "FAIL ") + entry.name + (entry.ok ? "" : " — " + entry.error));
if (failed.length > 0) {
	console.error("FAILED " + failed.length + "/" + checks.length);
	process.exit(1);
}
console.log("PASS lead-injection (" + checks.length + " checks)");
