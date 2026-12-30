import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";
import {
	TEAM_WORKFLOW_SKILL, TEAM_PROTOCOL_COMPACT, TEAM_ENTRY_COMPACT, TEAM_PROTOCOL_MINIMAL, TEAM_ENTRY_MINIMAL
} from "../lib/prompt-profiles.mjs";
import { TEAM_MCP_WORKER_SKILL } from "../lib/tool-cards.mjs";

const ROLES = {
	exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "执行者说明", prompt: "EXEC-PROMPT", tags: { implementation: 4 } },
	critic: { name: "Critic", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "high", maxTokens: 8000, description: "评审者说明", prompt: "CRITIC-PROMPT", tags: { review: 5 } }
};

async function withPlugin(options = {}, fn) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-token-arch-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const sections = new Map();
	const skills = [];
	const effects = [];
	const spawned = [];
	const calls = { approval: 0 };
	const leadAgent = { id: "lead-1", session: { header: { id: "lead-1" } } };
	const fake = {
		agentTeams: { isEnabled: () => options.teamOn !== false, listMembers: () => [{ name: "lead", id: "lead-1", role: "lead" }], listTasks: () => [] },
		subagents: {
			rootOf: (agent) => (options.membershipRole === "teammate" ? leadAgent : agent),
			startActivation: async (spec) => { spawned.push(spec); const name = spec.name ?? "agent-1"; return { childId: "sess-" + name, name }; },
			listDescendants: async () => []
		},
		skills: { list: async () => [], register: (skill) => { skills.push(skill); return () => {}; } },
		agents: { list: () => [] },
		systemPrompt: {
			getSectionOrder: () => 600, getContextOrder: () => 120,
			section: (section) => { sections.set(section.name, section); return () => {}; },
			context: (section) => { sections.set(section.name, section); return () => {}; }
		},
		webServer: { register: () => () => {} },
		settings: { configure: () => {} },
		llm: { listProviders: () => [], listModels: async () => [] },
		approval: { request: async () => { calls.approval += 1; return "rejected"; } }
	};
	const ctx = {
		fiber: {},
		tools: { register: (tool) => { tools.set(tool.name, tool); return () => {}; }, guard: () => () => {} },
		inject: (names, callback) => {
			const scoped = { get: (name) => fake[name] };
			for (const name of names) scoped[name] = fake[name];
			return callback(scoped);
		},
		on: () => {},
		effect: (fn) => { effects.push(fn); }
	};
	try {
		backend.apply(ctx, { roles: ROLES, promptProfile: "compact", promptOverrides: {}, ...(options.config ?? {}) });
		return await fn({ tools, sections, skills, spawned, calls, leadAgent, dir });
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

test("registers only the 3 enhancement tools; native collaboration owns comm/task; skills are strings", async () => {
	await withPlugin({}, async ({ tools, skills }) => {
		assert.deepEqual([...tools.keys()].sort(), ["team_review", "team_role", "team_spawn"]);
		for (const gone of ["team_comm", "team_task"]) assert.equal(tools.has(gone), false);
		for (const s of skills) assert.equal(typeof s.content, "string");
		assert.ok(skills.some((s) => s.name === "team-workflow"));
		assert.ok(skills.some((s) => s.name === "team-mcp-worker"));
		assert.ok(TEAM_WORKFLOW_SKILL.content.length > 0 && TEAM_MCP_WORKER_SKILL.content.length > 0);
	});
});

test("team_role routes list/get/suggest/status and rejects removed mode action", async () => {
	await withPlugin({}, async ({ tools, leadAgent }) => {
		const role = tools.get("team_role");
		const list = await role.execute({ action: "list" }, { agent: leadAgent });
		assert.equal(list.ok, true, JSON.stringify(list));
		assert.ok(Array.isArray(list.roles));
		const get = await role.execute({ action: "get", id: "exec" }, { agent: leadAgent });
		assert.equal(get.ok, true, JSON.stringify(get));
		const sug = await role.execute({ action: "suggest", tags: ["implementation"] }, { agent: leadAgent });
		assert.equal(sug.ok, true, JSON.stringify(sug));
		const status = await role.execute({ action: "status" }, { agent: leadAgent });
		assert.equal(status.ok, true, JSON.stringify(status));
		assert.equal(status.enabled, true);
		assert.equal(status.scope, "native-team");
		const mode = await role.execute({ action: "mode" }, { agent: leadAgent });
		assert.equal(mode.ok, false);
	});
});

test("team_spawn delegates through native subagents.startActivation and rejects removed actions", async () => {
	await withPlugin({}, async ({ tools, spawned, calls, leadAgent }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "exec", name: "w1", prompt: "do" }, { agent: leadAgent });
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(r.role_id, "exec");
		assert.equal(spawned.length, 1);
		assert.equal(spawned[0].provider, "spawn");
		assert.equal(spawned[0].name, "w1");
		assert.equal(spawned[0].prompt[0].text, "EXEC-PROMPT\n\ndo");
		assert.equal(calls.approval, 0, "native delegation must not ask the legacy approval service");
		for (const action of ["dispatch", "prune", "wait"]) {
			const bad = await spawn.execute({ action, role_id: "exec", prompt: "x" }, { agent: leadAgent });
			assert.equal(bad.ok, false, action);
			assert.match(bad.error, /旧 action 已移除/);
		}
		const missing = await spawn.execute({ role_id: "nope", prompt: "x" }, { agent: leadAgent });
		assert.equal(missing.ok, false);
		assert.match(missing.error, /角色不存在/);
	});
});

test("team_review auto writes ledger, llm still requires independent reviewer", async () => {
	const taskId = "tsk-token-" + Date.now();
	await withPlugin({}, async ({ tools, leadAgent }) => {
		const review = tools.get("team_review");
		try {
			const auto = await review.execute({ action: "verdict", taskId, verdict: "pass", gate: "auto", acceptance: { tests: "ok" } }, { agent: leadAgent });
			assert.equal(auto.ok, true, JSON.stringify(auto));
			assert.equal(auto.gate, "auto");
			const ledger = backend.reviewLedgerPath(taskId);
			const row = JSON.parse(readFileSync(ledger, "utf8").trim().split("\n").pop());
			assert.equal(row.reviewer, "acceptance-gate");
			const strict = await review.execute({ action: "verdict", taskId: taskId + "-llm", reviewer: "exec", executedBy: "exec", verdict: "pass" }, { agent: leadAgent });
			assert.equal(strict.ok, false);
			assert.match(strict.error, /独立 reviewer/);
		} finally {
			for (const id of [taskId, taskId + "-llm"]) { const f = backend.reviewLedgerPath(id); if (existsSync(f)) rmSync(f, { force: true }); }
		}
	});
});

test("system prompt injection follows native team switch: lead gets protocol when on, empty when off, child gets worker directive", async () => {
	await withPlugin({}, async ({ sections, leadAgent }) => {
		const protocol = sections.get("team:roles-workflow");
		const context = sections.get("team:mode");
		assert.ok(protocol && context, "protocol/context sections registered");
		const leadText = protocol.text({ agent: leadAgent });
		assert.ok(leadText.length > 0, "lead protocol non-empty when native team is on");
		assert.equal(context.text({ agent: { id: "child-1", session: { header: { id: "child-1", parentSession: "lead-1" } } } }), "", "child does not get lead protocol");
	});
	await withPlugin({ teamOn: false }, async ({ sections, leadAgent }) => {
		const protocol = sections.get("team:roles-workflow");
		assert.equal(protocol.text({ agent: leadAgent }), "", "lead protocol empty when native team is off");
	});
});

test("prompt fragment budgets hold", () => {
	assert.ok(TEAM_PROTOCOL_COMPACT.length <= 900, "compact protocol " + TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_COMPACT.length <= 450, "compact entry " + TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_PROTOCOL_MINIMAL.length <= 520, "minimal protocol " + TEAM_PROTOCOL_MINIMAL.length);
	assert.ok(TEAM_ENTRY_MINIMAL.length <= 300, "minimal entry " + TEAM_ENTRY_MINIMAL.length);
});
