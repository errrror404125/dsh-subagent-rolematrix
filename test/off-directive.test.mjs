import test from "node:test";
import assert from "node:assert/strict";
import { subagentToolDenial, sessionSwitchOn, planTeamEntryDirective, sameSessionId, TEAM_OFF_DIRECTIVE, TEAM_ENTRY_DIRECTIVE, TEAM_OFF_CONSENT_DENIAL, SUBAGENT_TOOL_NAMES, TOOL_WORKER_ALLOWLIST } from "../lib/index.js";

const userTurn = (step = 1) => ({ step, messages: [{ role: "user", source: { kind: "user" }, content: "继续" }] });

test("开关关闭：子代理与团队写工具一律硬拒（写操作口径）", () => {
	for (const name of SUBAGENT_TOOL_NAMES) {
		// team_review 的 hard 写操作是 enter/report；status 是只读旁路，单列一个用例
		const why = subagentToolDenial(name, false, { action: "enter" });
		assert.equal(why, TEAM_OFF_CONSENT_DENIAL, name);
		assert.match(why, /需要用户同意/);
		assert.match(why, /team_spawn/);
	}
});

test("开关关闭：team_review 的 hard status 只读放行，其余动作硬拒", () => {
	assert.equal(subagentToolDenial("team_review", false, { action: "hard", hard_action: "status" }), undefined);
	assert.equal(subagentToolDenial("team_review", false, { action: "hard" }), undefined, "缺省 hard_action = status");
	assert.equal(subagentToolDenial("team_review", false, { action: "hard", hard_action: "enter" }), TEAM_OFF_CONSENT_DENIAL);
	assert.equal(subagentToolDenial("team_review", false, { action: "hard", hard_action: "report" }), TEAM_OFF_CONSENT_DENIAL);
	assert.equal(subagentToolDenial("team_review", false, { action: "verdict" }), TEAM_OFF_CONSENT_DENIAL);
});

test("sameSessionId：容忍 session- 前缀差异，空值不等", () => {
	assert.equal(sameSessionId("session-abc", "abc"), true);
	assert.equal(sameSessionId("abc", "session-abc"), true);
	assert.equal(sameSessionId("abc", "abc"), true);
	assert.equal(sameSessionId("abc", "def"), false);
	assert.equal(sameSessionId("", "abc"), false);
	assert.equal(sameSessionId(undefined, "abc"), false);
});

test("开关关闭：普通工具与非团队工具不受影响", () => {
	for (const name of ["pwsh", "read", "edit", "run_code", "team_role", "team_spawn", "list_agents"]) {
		assert.equal(subagentToolDenial(name, false), undefined, name);
	}
});

test("开关开启：宿主直连委派工具被拒，team_spawn/team_role/只读工具放行", () => {
	const onDenial = "团队模式开启（硬约束）：委派必须走 team_spawn + 已启用角色卡；宿主 subagent/subagent_fork/spawn_teammate 已禁用（避免绕过角色卡与模型白名单）。sonar_worker/matlab_worker 工具卡仍可直接调用。";
	for (const name of ["subagent", "subagent_fork", "spawn_teammate"]) {
		assert.equal(subagentToolDenial(name, true), onDenial, name);
		assert.match(subagentToolDenial(name, true), /硬约束/);
	}
	for (const name of SUBAGENT_TOOL_NAMES.filter((n) => !["subagent", "subagent_fork", "spawn_teammate"].includes(n))) {
		assert.equal(subagentToolDenial(name, true, { action: "list" }), undefined, name);
	}
	for (const name of ["team_spawn", "team_role", "read", "pwsh"]) {
		assert.equal(subagentToolDenial(name, true), undefined, name);
	}
	// 白名单可显式放行（工具卡 / 显式配置）
	assert.equal(subagentToolDenial("subagent", true, {}, ["subagent"]), undefined);
	assert.equal(subagentToolDenial("spawn_teammate", true, {}, ["spawn_teammate"]), undefined);
	for (const name of TOOL_WORKER_ALLOWLIST) assert.equal(subagentToolDenial(name, true, {}), undefined, name);
});

test("开关关闭：team_comm/team_task 只读旁路放行，写动作硬拒", () => {
	assert.ok(SUBAGENT_TOOL_NAMES.includes("team_comm"));
	assert.ok(SUBAGENT_TOOL_NAMES.includes("team_task"));
	assert.equal(subagentToolDenial("team_comm", false, { action: "list" }), undefined);
	assert.equal(subagentToolDenial("team_comm", false, { action: "send" }), TEAM_OFF_CONSENT_DENIAL);
	assert.equal(subagentToolDenial("team_comm", false, { action: "interrupt" }), TEAM_OFF_CONSENT_DENIAL);
	assert.equal(subagentToolDenial("team_task", false, { action: "list" }), undefined);
	assert.equal(subagentToolDenial("team_task", false, { action: "get" }), undefined);
	assert.equal(subagentToolDenial("team_task", false, { action: "create" }), TEAM_OFF_CONSENT_DENIAL);
	assert.equal(subagentToolDenial("team_task", false, { action: "update" }), TEAM_OFF_CONSENT_DENIAL);
});

test("开关关闭：宿主直连委派工具仍硬拒，行为不变", () => {
	for (const name of ["subagent", "subagent_fork", "spawn_teammate"]) {
		const why = subagentToolDenial(name, false);
		assert.equal(why, TEAM_OFF_CONSENT_DENIAL, name);
	}
});

test("开关关闭：team_spawn 放行到 handler（spawn/dispatch/prune/wait），未知 action 拒绝；on 时也放行", () => {
	for (const args of [undefined, {}, { action: "spawn" }, { action: "dispatch" }, { action: "prune" }, { action: "wait" }]) {
		assert.equal(subagentToolDenial("team_spawn", false, args), undefined, JSON.stringify(args));
		assert.equal(subagentToolDenial("team_spawn", true, args), undefined, JSON.stringify(args));
	}
	for (const action of ["bogus", "kill"]) {
		assert.match(subagentToolDenial("team_spawn", false, { action }), /team_spawn 仅支持/);
	}
});

test("开关关闭：sonar_worker/matlab_worker 直接调用免审批放行（工具子代理白名单）", () => {
	for (const name of ["sonar_worker", "matlab_worker"]) {
		assert.equal(subagentToolDenial(name, false, {}), undefined, name);
		assert.equal(subagentToolDenial(name, false, {}, [name]), undefined, name + " with allow list");
		assert.equal(subagentToolDenial(name, false, {}, TOOL_WORKER_ALLOWLIST), undefined, name + " with default whitelist");
	}
	assert.equal(subagentToolDenial("sonar_worker", true, {}), undefined, "team on keeps worker whitelist");
	assert.equal(subagentToolDenial("matlab_worker", true, {}), undefined, "team on keeps worker whitelist");
});

test("sessionSwitchOn：自己开则放行；关闭时父会话开则放行；都没有则拒", () => {
	const on = new Set(["self", "lead"]);
	const isOn = (id) => on.has(id);
	assert.equal(sessionSwitchOn({ id: "self" }, isOn), true);
	assert.equal(sessionSwitchOn({ id: "child", session: { header: { id: "child", parentSession: "lead" } } }, isOn), true);
	assert.equal(sessionSwitchOn({ id: "orphan", session: { header: { id: "orphan" } } }, isOn), false);
	assert.equal(sessionSwitchOn(undefined, isOn), false);
});

test("入口指令：关闭时注入硬约束禁令，开启时注入团队入口", () => {
	const off = planTeamEntryDirective(userTurn(), { on: false });
	assert.equal(off, TEAM_OFF_DIRECTIVE);
	assert.match(off, /子代理/);
	assert.match(off, /team_spawn/);
	assert.match(off, /一次性同意/);
	assert.equal(planTeamEntryDirective(userTurn(), { on: true }), TEAM_ENTRY_DIRECTIVE);
});

test("入口指令：非首步、无用户发言、子会话都不注入", () => {
	assert.equal(planTeamEntryDirective(userTurn(2), { on: false }), null);
	assert.equal(planTeamEntryDirective({ step: 1, messages: [{ role: "assistant", source: { kind: "tool" } }] }, { on: false }), null);
	assert.equal(planTeamEntryDirective(userTurn(), { on: false, isChild: true }), null);
});

test("开关关闭：指令写明普通子代理须经 team_spawn 一次性审批，工具子代理免审批", () => {
	for (const name of TOOL_WORKER_ALLOWLIST) {
		assert.equal(subagentToolDenial(name, false, {}), undefined, name);
	}
	assert.match(TEAM_OFF_DIRECTIVE, /sonar_worker/);
	assert.match(TEAM_OFF_DIRECTIVE, /matlab_worker/);
	assert.match(TEAM_OFF_DIRECTIVE, /team_spawn/);
	assert.match(TEAM_OFF_DIRECTIVE, /一次性同意/);
	assert.match(TEAM_OFF_DIRECTIVE, /never/);
	assert.match(TEAM_OFF_DIRECTIVE, /不受此限/);
	assert.match(TEAM_OFF_CONSENT_DENIAL, /不受此限/);
	assert.doesNotMatch(TEAM_OFF_DIRECTIVE, /禁用一切子智能体/);
	// 普通委派工具不因 allowToolSubagents 白名单而放行
	assert.equal(subagentToolDenial("subagent", false, {}, TOOL_WORKER_ALLOWLIST), TEAM_OFF_CONSENT_DENIAL);
	assert.equal(subagentToolDenial("spawn_teammate", false, {}, TOOL_WORKER_ALLOWLIST), TEAM_OFF_CONSENT_DENIAL);
});
