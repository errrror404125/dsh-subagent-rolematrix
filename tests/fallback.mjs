/**
 * dsh-subagent-rolematrix: 返工兜底与美学评审兜底链的回归测试。
 *
 *   node D:\DSH\teams\dsh-team-roles\tests\fallback.mjs
 *
 * 纯函数直测：弱模型返工到阈值仍不换卡、救不起来的评审卡没被跳过、
 * 实现者给自己签字，都会在这里先红。
 */
import assert from "node:assert/strict";
import {
	isAestheticReviewer,
	pickEngineeringFallback,
	pickAestheticReviewer,
	spawnArgsOf,
	TEAM_ENTRY_DIRECTIVE,
	TEAM_PROTOCOL
} from "../lib/index.js";

const roles = {
	"executor-ds": { name: "执行(flash)", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 32000, costTier: 1, tags: { implementation: 4, testing: 3, debugging: 3 } },
	"executor-sol": { name: "执行(sol)", enabled: true, provider: "shushutoken", model: "gpt-6.1-sol", reasoningEffort: "high", maxTokens: 32000, costTier: 2, tags: { implementation: 5, refactor: 5, debugging: 4 } },
	"aesthetic-executor": { name: "美学实现", enabled: true, provider: "shushutoken", model: "gpt-6-astra", reasoningEffort: "high", maxTokens: 32000, costTier: 2, tags: { "ui-impl": 5, implementation: 3 } },
	"aesthetic-director": { name: "美学评审", enabled: true, provider: "shushutokenclaude", model: "claude-opus-5-5", reasoningEffort: "max", maxTokens: 32000, costTier: 3, tags: { "ui-visual": 5, review: 5 } },
	"planner-opus": { name: "规划(opus)", enabled: true, provider: "shushutokenclaude", model: "claude-opus-5-5", reasoningEffort: "max", maxTokens: 32000, costTier: 3, tags: { planning: 5, "ui-visual": 4 } },
	"aesthetic-sonnet": { name: "文案", enabled: true, provider: "shushutokenclaude", model: "claude-sonnet-5-5", reasoningEffort: "low", maxTokens: 16000, costTier: 2, tags: { docs: 4, "ui-visual": 3 } },
	"critic-off": { name: "停用评审", enabled: false, provider: "shushutoken", model: "gpt-6.1-sol", costTier: 2, tags: { review: 5 } }
};

const chain = ["aesthetic-director", "aesthetic-executor", "planner-opus"];
const checks = [];
function check(name, fn) {
	try {
		fn();
		checks.push({ name, ok: true });
	} catch (error) {
		checks.push({ name, ok: false, error: String(error?.message ?? error) });
	}
}

check("美学资格：ui-visual=5 达标", () => assert.equal(isAestheticReviewer(roles["aesthetic-director"]), true));
check("美学资格：ui-impl=5（Astra 能做也能看）达标", () => assert.equal(isAestheticReviewer(roles["aesthetic-executor"]), true));
check("美学资格：ui-visual=3 不达标", () => assert.equal(isAestheticReviewer(roles["aesthetic-sonnet"]), false));
check("美学资格：无 ui 维度不达标", () => assert.equal(isAestheticReviewer(roles["executor-ds"]), false));

check("兜底：返工 1 轮不换卡", () => {
	assert.equal(pickEngineeringFallback(roles, { executedBy: "executor-ds", round: 1, after: 2 }), null);
});
check("兜底：返工到阈值换更强的卡", () => {
	const pick = pickEngineeringFallback(roles, { executedBy: "executor-ds", round: 2, after: 2 });
	assert.ok(pick);
	assert.equal(pick.roleId, "executor-sol");
	assert.notEqual(pick.model, "deepseek-flash");
	assert.ok(pick.spawnArgs.agentModel === "gpt-6.1-sol");
	assert.match(pick.reason, /返工 2 轮/);
});
check("兜底：reject 立即换卡（不看轮次）", () => {
	const pick = pickEngineeringFallback(roles, { executedBy: "executor-ds", round: 0, after: 2, verdict: "reject" });
	assert.ok(pick);
	assert.equal(pick.roleId, "executor-sol");
});
check("兜底：执行卡未知时也能给出候选", () => {
	const pick = pickEngineeringFallback(roles, { executedBy: "no-such-role", round: 3, after: 2, tags: { implementation: 5 } });
	assert.ok(pick);
	assert.notEqual(pick.roleId, "no-such-role");
});
check("兜底：库里没有第二张卡时返回 null（交给人）", () => {
	const solo = { "executor-ds": roles["executor-ds"], "critic-off": roles["critic-off"] };
	assert.equal(pickEngineeringFallback(solo, { executedBy: "executor-ds", round: 3, after: 2 }), null);
});
check("兜底：停用的卡不会被选", () => {
	const pick = pickEngineeringFallback(roles, { executedBy: "executor-ds", round: 3, after: 2, tags: { review: 5 } });
	assert.notEqual(pick?.roleId, "critic-off");
});

check("美学链：默认取 aesthetic-director", () => {
	const pick = pickAestheticReviewer(roles, { reviewer: "", executedBy: "aesthetic-executor", chain });
	assert.equal(pick.roleId, "aesthetic-director");
	assert.equal(pick.spawnArgs.agentModel, "claude-opus-5-5");
});
check("美学链：刚评过的那张跳过", () => {
	const pick = pickAestheticReviewer(roles, { reviewer: "aesthetic-director", executedBy: "aesthetic-executor", chain });
	assert.equal(pick.roleId, "planner-opus");
});
check("美学链：实现者禁止自评", () => {
	const pick = pickAestheticReviewer(roles, { reviewer: "", executedBy: "aesthetic-director", chain });
	assert.equal(pick.roleId, "aesthetic-executor");
	assert.ok(pick.skipped.some((s) => s.roleId === "aesthetic-director" && /自评/.test(s.why)));
});
check("美学链：权重不足的卡跳过并记录原因", () => {
	const pick = pickAestheticReviewer(roles, { reviewer: "", executedBy: "", chain: ["aesthetic-sonnet", "aesthetic-director"] });
	assert.equal(pick.roleId, "aesthetic-director");
	assert.ok(pick.skipped.some((s) => s.roleId === "aesthetic-sonnet" && /权重不足/.test(s.why)));
});
check("美学链：全链不可用返回 null（任务不得 completed）", () => {
	const pick = pickAestheticReviewer(roles, { reviewer: "aesthetic-director", executedBy: "planner-opus", chain: ["aesthetic-director", "planner-opus", "aesthetic-sonnet", "ghost"] });
	assert.equal(pick.roleId, null);
	assert.ok(pick.skipped.length >= 3);
});
check("spawnArgs：空强度/0 token 不写多余字段", () => {
	assert.deepEqual(spawnArgsOf({ provider: "p", model: "m" }), { agentProvider: "p", agentModel: "m" });
	assert.deepEqual(spawnArgsOf({ provider: "p", model: "m", reasoningEffort: "max", maxTokens: 32000 }), { agentProvider: "p", agentModel: "m", agentReasoningEffort: "max", agentMaxTokens: 32000 });
});

check("指令文本：写进了返工兜底与每轮美学评审", () => {
	assert.match(TEAM_ENTRY_DIRECTIVE, /fallback/);
	assert.match(TEAM_ENTRY_DIRECTIVE, /每一轮/);
	assert.match(TEAM_PROTOCOL, /aestheticReviewChain/);
	assert.match(TEAM_PROTOCOL, /技术项通过、美学未评审/);
});

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log((c.ok ? "PASS " : "FAIL ") + c.name + (c.ok ? "" : " :: " + c.error));
console.log("\n" + (checks.length - failed.length) + "/" + checks.length + " checks passed");
if (failed.length > 0) process.exit(1);
