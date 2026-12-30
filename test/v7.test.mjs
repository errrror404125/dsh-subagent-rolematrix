import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";

const ROLES = {
	exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "执行者", prompt: "EXEC-PROMPT", tags: { implementation: 4 } }
};

async function withPlugin(fn) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-v7-native-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const routes = new Map();
	const effects = [];
	const fake = {
		agentTeams: { isEnabled: () => true, listMembers: () => [], listTasks: () => [] },
		subagents: { rootOf: (agent) => agent, startActivation: async (spec) => ({ childId: "sess-" + (spec.name ?? "x"), name: spec.name ?? "agent-1" }) },
		skills: { list: async () => [], register: () => () => {} },
		agents: { list: () => [] },
		systemPrompt: { getSectionOrder: () => 600, getContextOrder: () => 120, section: () => () => {}, context: () => () => {} },
		webServer: { register: (entry) => { routes.set(entry.path, entry.handler); return () => {}; } },
		settings: { configure: () => {} },
		llm: { listProviders: () => [], listModels: async () => [] }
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
		backend.apply(ctx, { roles: ROLES, promptProfile: "compact", promptOverrides: {} });
		return await fn({ tools, routes });
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

test("legacy team_comm/team_task tools and custom mode/prune/mcp routes are gone", async () => {
	await withPlugin(async ({ tools, routes }) => {
		assert.equal(tools.has("team_comm"), false);
		assert.equal(tools.has("team_task"), false);
		assert.equal(routes.has("/dsh-subagent-rolematrix/mode"), false);
		assert.equal(routes.has("/dsh-subagent-rolematrix/prune"), false);
		assert.equal(routes.has("/dsh-subagent-rolematrix/mcp"), false, "MCP discovery route removed with tool cards");
		assert.equal(routes.has(backend.TRAITS_ROUTE), true);
		assert.equal("MCP_ROUTE" in backend, false);
		for (const key of ["TOOL_WORKER_ALLOWLIST", "isToolCard", "roleCardWorkerDenial"]) {
			assert.equal(key in backend, false, key + " must be gone");
		}
	});
});

test("public tool schemas are narrowed to the enhancement surface", async () => {
	await withPlugin(async ({ tools }) => {
		const role = tools.get("team_role");
		const spawn = tools.get("team_spawn");
		const review = tools.get("team_review");
		for (const [name, tool] of [["team_role", role], ["team_spawn", spawn], ["team_review", review]]) {
			assert.equal(tool.parameters.type, "object", name);
			assert.equal(tool.parameters.additionalProperties, false, name);
			assert.ok(tool.output, name + " declares output schema");
		}
		assert.deepEqual(Array.from(role.parameters.properties.action.enum).sort(), ["get", "list", "status", "suggest"]);
		assert.deepEqual(Array.from(spawn.parameters.properties.action.enum), ["spawn"]);
		assert.equal("subject" in spawn.parameters.properties, false);
		assert.equal("writeScopes" in spawn.parameters.properties, false);
		assert.equal("mode" in role.parameters.properties, false);
		assert.equal("enabled" in role.parameters.properties, false);
	});
});

test("team_review hard status stays read-only under native team switch state", async () => {
	await withPlugin(async ({ tools }) => {
		const review = tools.get("team_review");
		const r = await review.execute({ action: "hard", taskId: "tsk-v7-status", hard_action: "status" }, { agent: { id: "lead-1", session: { header: { id: "lead-1" } } } });
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(typeof r.mode, "string");
	});
});
