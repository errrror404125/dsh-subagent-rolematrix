import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";
import {
	TEAM_PROTOCOL, TEAM_PROTOCOL_COMPACT, TEAM_ENTRY_DIRECTIVE, TEAM_ENTRY_COMPACT,
	TEAM_PROTOCOL_MINIMAL, TEAM_ENTRY_MINIMAL, TEAM_CONTEXT, TEAM_WORKER_DIRECTIVE, TEAM_WORKFLOW_SKILL
} from "../lib/prompt-profiles.mjs";
import { TEAM_MCP_WORKER_SKILL, buildToolWorkerPersona } from "../lib/tool-cards.mjs";

const ROLES = {
	exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "执行者", prompt: "EXEC-PROMPT", tags: { implementation: 4 }, tools: { read: true, write: true, search: true, pwsh: true } },
	critic: { name: "Critic", enabled: true, provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high", maxTokens: 8000, description: "评审", prompt: "CRITIC-PROMPT", tags: { review: 5 } }
};

/**
 * Harness where ctx.agentTeams is an inject-guarded getter that throws (like the
 * real host). helpers.services.agentTeams comes from ctx.inject and must win.
 */
async function withHostInject(fn, options = {}) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-v6-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const effects = [];
	let teamsGetterCalls = 0;
	const members = options.members ?? [];
	const fakeTeams = {
		membership: () => ({ role: options.role ?? "lead", root: { id: "lead-1" } }),
		listMembers: () => members,
		listTasks: () => [],
		spawnTeammate: async (_agent, request) => ({ id: "sess-" + request.name, name: request.name, role: "teammate", phase: "active", status: "inactive" }),
		retireTeammate: async () => {},
		waitForChange: async () => ({ timedOut: true })
	};
	const fake = {
		agentTeams: fakeTeams,
		skills: { list: async () => [], register: () => () => {} },
		agents: { list: () => [] },
		systemPrompt: {
			getSectionOrder: () => 600, getContextOrder: () => 120,
			section: () => () => {}, context: () => () => {}
		},
		settings: { configure: () => {} },
		llm: { listProviders: () => [], listModels: async () => [] }
	};
	const ctx = {
		fiber: {},
		tools: { register: (tool) => { tools.set(tool.name, tool); return () => {}; }, guard: () => () => {} },
		inject: (names, callback) => { const scoped = { get: (name) => fake[name] }; for (const name of names) scoped[name] = fake[name]; return callback(scoped); },
		on: () => {},
		effect: (fn2) => { effects.push(fn2); }
	};
	Object.defineProperty(ctx, "agentTeams", {
		configurable: true,
		get() { teamsGetterCalls += 1; throw new Error("cannot get property \"agentTeams\" without inject"); }
	});
	try {
		backend.setSessionOn("lead-1", true);
		backend.apply(ctx, { roles: ROLES, promptProfile: "compact", promptOverrides: {} });
		return await fn({ dir, tools, teamsGetterCalls: () => teamsGetterCalls });
	} finally {
		for (const fn2 of effects) { try { const dispose = fn2(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

test("v6: wait works through helpers.services.agentTeams even when ctx.agentTeams getter throws", async () => {
	await withHostInject(async ({ tools, teamsGetterCalls }) => {
		const lead = { agent: { id: "lead-1" } };
		const wait = await tools.get("team_spawn").execute({ action: "wait", timeout_ms: 10000 }, lead);
		assert.equal(wait.ok, true, JSON.stringify(wait));
		assert.equal(wait.timedOut, false);
		assert.equal(wait.activeCount, 0);
		assert.deepEqual(Array.from(wait.members), []);
		assert.equal(teamsGetterCalls(), 0, "injected services.agentTeams is preferred; the guarded ctx getter is never touched");

		// Other tool paths that read membership also stay functional.
		const verdict = await tools.get("team_review").execute({ action: "verdict", taskId: "v6-self", verdict: "pass", gate: "self", acceptance: "verify ok" }, lead);
		assert.equal(verdict.ok, true, JSON.stringify(verdict));
		const visual = await tools.get("team_review").execute({ action: "visual", taskId: "v6-visual" }, lead);
		assert.equal(visual.ok, true, JSON.stringify(visual));
		const role = await tools.get("team_role").execute({ action: "status" }, lead);
		assert.equal(role.ok, true);
		assert.equal(teamsGetterCalls(), 0);
	});
});

test("v6: schema/docs advertise the 300000 default wait timeout", async () => {
	await withHostInject(async ({ tools }) => {
		const spawn = tools.get("team_spawn");
		assert.match(spawn.parameters.properties.timeout_ms.description, /默认 300000/);
		assert.match(spawn.description, /默认 300000/);
		assert.ok(spawn.description.length <= 220, "spawn description length " + spawn.description.length);
	});
	assert.ok(TEAM_PROTOCOL.includes("timeout_ms:300000"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("timeout_ms:300000"));
	assert.ok(TEAM_ENTRY_DIRECTIVE.includes("timeout_ms:300000"));
	assert.ok(TEAM_ENTRY_COMPACT.includes("timeout_ms:300000"));
	assert.ok(TEAM_PROTOCOL_MINIMAL.includes("timeout_ms:300000"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("默认 300000"));
});

test("v6: team-core.patch.yml no longer inserts tool-agent-team; keeps agent-team and ui-agent-team", () => {
	const yml = readFileSync(new URL("../team-core.patch.yml", import.meta.url), "utf8");
	const rows = yml.split("\n").filter((line) => !line.trim().startsWith("#"));
	const rowText = rows.join("\n");
	assert.equal(/^\s*-\s*id:\s*tool-agent-team\s*$/m.test(rowText), false, "tool-agent-team must not be inserted/enabled");
	assert.equal(rowText.includes("dsh-experimental-tool-agent-team"), false, "tool-agent-team package must not be in rows");
	assert.ok(rows.some((line) => /-\s*id:\s*agent-team\s*$/.test(line)), "agent-team row kept");
	assert.ok(rows.some((line) => /-\s*id:\s*ui-agent-team\s*$/.test(line)), "ui-agent-team row kept");
	// Top comments explain why and how to disable an existing profile row.
	assert.match(yml, /team_role \/ team_spawn \/ team_review/);
	assert.match(yml, /disabled: true/);
});

test("v6: worker directive <=400 chars with step/repair/no-temp-test/read-scope discipline", () => {
	assert.ok(TEAM_WORKER_DIRECTIVE.length <= 400, "directive length " + TEAM_WORKER_DIRECTIVE.length);
	for (const needle of ["一次 write 写完整文件", "≤10 步", "1 次集中修复编辑", "只跑一次任务书给的验收/公共测试", "禁止新建临时测试/probe/夹具", "额外验证脚本", "不重读已读全文", "不通读其他模块", "不做无关重构", "writeScope", "notes/needs_section", "一行 JSON"]) {
		assert.ok(TEAM_WORKER_DIRECTIVE.includes(needle), "directive missing " + needle);
	}
	assert.equal(backend.TEAM_WORKER_DIRECTIVE, TEAM_WORKER_DIRECTIVE);
});

test("v6: parallel fan-out + slim review + gate:self/llm guidance within prompt budgets", () => {
	assert.ok(TEAM_PROTOCOL_COMPACT.length <= 900, "compact protocol length " + TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_COMPACT.length <= 450, "compact entry length " + TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_PROTOCOL_MINIMAL.length <= 600, "minimal protocol length " + TEAM_PROTOCOL_MINIMAL.length);
	assert.ok(TEAM_ENTRY_MINIMAL.length <= 300, "minimal entry length " + TEAM_ENTRY_MINIMAL.length);
	assert.ok(TEAM_WORKFLOW_SKILL.content.length <= 1500, "skill length " + TEAM_WORKFLOW_SKILL.content.length);
	// Deadlines stay ordered: minimal shorter than compact.
	assert.ok(TEAM_PROTOCOL_MINIMAL.length < TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_MINIMAL.length < TEAM_ENTRY_COMPACT.length);
	// b) parallel: same-round fan-out + one long wait, never wait-one-then-dispatch.
	for (const [name, text] of [["standard", TEAM_PROTOCOL], ["entry", TEAM_ENTRY_DIRECTIVE], ["compact", TEAM_PROTOCOL_COMPACT], ["compactEntry", TEAM_ENTRY_COMPACT], ["skill", TEAM_WORKFLOW_SKILL.content], ["minimal", TEAM_PROTOCOL_MINIMAL]]) {
		assert.ok(text.includes("同一轮") || text.includes("并发"), name + " missing same-round parallel guidance");
		assert.ok(text.includes("300000"), name + " missing 300000 wait default");
	}
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("先等一个再派下一个"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("短轮询"));
	// c) slim review: llm only high-risk/visual/delivery/doubt; read-only, ≤8 steps, ≤1 round; self otherwise.
	assert.ok(TEAM_PROTOCOL.includes("只读评审不许写/改文件"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("gate:\"llm\" 只读"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("≤8 步"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("≤8 步"));
	// d)/e) Lead acceptance discipline + M2 brief PLAN.
	assert.ok(TEAM_PROTOCOL.includes("禁止新建 verify/test/probe"));
	assert.ok(TEAM_ENTRY_DIRECTIVE.includes("禁止新建 verify/test/probe"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("只跑任务书给定验收命令/公共测试"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("简短 PLAN"));
	assert.ok(TEAM_ENTRY_DIRECTIVE.includes("简短 PLAN"));
	assert.ok(TEAM_CONTEXT.includes("PLAN"));
	// Tool worker prompts carry the same discipline.
	const persona = buildToolWorkerPersona({ name: "T", description: "d", mcp: { serverName: "x" }, id: "t" }, { skillNames: ["team-mcp-worker"], mcpMissing: false });
	assert.ok(persona.includes("≤10 步"));
	assert.ok(persona.includes("禁止新建临时测试/probe/夹具"));
	assert.ok(TEAM_MCP_WORKER_SKILL.content.includes("≤10 步"));
});

test("v6.1: wait completion carries the acceptance hint and keeps existing fields", async () => {
	await withHostInject(async ({ tools }) => {
		const lead = { agent: { id: "lead-1" } };
		const r = await tools.get("team_spawn").execute({ action: "wait", timeout_ms: 10000 }, lead);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(r.timedOut, false);
		assert.equal(r.activeCount, 0);
		assert.deepEqual(Array.from(r.members), []);
		assert.equal(typeof r.hint, "string");
		assert.ok(r.hint.includes("不要新建 verify 脚本或临时测试"));
		assert.ok(r.hint.includes("不要重读全部实现"));
		assert.ok(r.hint.length <= 90, "hint length " + r.hint.length);
	});
});

test("v6.1: prompts tighten Lead acceptance (no verify script even if brief allows self-check), division, worker <=10 steps", () => {
	for (const [name, text] of [["protocol", TEAM_PROTOCOL], ["entry", TEAM_ENTRY_DIRECTIVE], ["compact", TEAM_PROTOCOL_COMPACT], ["skill", TEAM_WORKFLOW_SKILL.content]]) {
		assert.ok(text.includes("可自查") && text.includes("临时目录"), name + " missing brief-self-check override");
		assert.ok(text.includes("verify/test/probe"), name + " missing verify/test/probe script ban");
		assert.ok(text.includes("不补写测试"), name + " missing no-extra-tests rule");
		assert.ok(text.includes("node -e"), name + " missing node -e one-liner allowance");
	}
	assert.ok(TEAM_PROTOCOL.includes("不另写自检套件"));
	assert.ok(TEAM_ENTRY_DIRECTIVE.includes("不另写自检套件"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("不另写自检套件"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("不写自检套件"));
	assert.ok(TEAM_PROTOCOL.includes("≤10 步"));
	assert.ok(TEAM_ENTRY_DIRECTIVE.includes("≤10 步"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("不重读全部实现"));
	assert.ok(TEAM_ENTRY_DIRECTIVE.includes("不重读全部实现"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("不重读全部实现"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("临时目录"));
	assert.ok(TEAM_ENTRY_COMPACT.includes("verify/test/probe"));
	assert.ok(TEAM_PROTOCOL_MINIMAL.includes("≤10 步"));
	assert.ok(TEAM_ENTRY_MINIMAL.includes("≤10 步"));
	assert.ok(TEAM_CONTEXT.includes("≤10 步"));
});
