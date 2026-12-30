import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";

const ROLES = {
	exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "执行者", prompt: "EXEC-PROMPT", tags: { implementation: 4 }, tools: { read: true, write: true } },
	// Old settings shape: kind/mcp are legacy and ignored, so this is a plain untrimmed card.
	toolcard: { name: "Tool", kind: "tool", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "旧工具卡", mcp: { serverName: "cakewalk" } }
};

async function withPlugin(options = {}, fn) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-v6-native-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const effects = [];
	const spawned = [];
	const calls = { approval: 0, legacySpawn: 0 };
	const leadAgent = { id: "lead-1", session: { header: { id: "lead-1" } } };
	const fake = {
		agentTeams: {
			isEnabled: () => options.teamOn === true,
			spawnTeammate: async () => { calls.legacySpawn += 1; throw new Error("legacy agentTeams.spawnTeammate must not be called"); }
		},
		subagents: {
			rootOf: (agent) => agent,
			startActivation: async (spec) => { spawned.push(spec); const name = spec.name ?? "agent-1"; return { childId: "sess-" + name, name }; }
		},
		skills: { list: async () => [], register: () => () => {} },
		agents: { list: () => [] },
		systemPrompt: { getSectionOrder: () => 600, getContextOrder: () => 120, section: () => () => {}, context: () => () => {} },
		webServer: { register: () => () => {} },
		settings: { configure: () => {} },
		llm: { listProviders: () => [], listModels: async () => [] },
		approval: { request: async () => { calls.approval += 1; return "rejected"; }, effectivePolicy: () => "never" }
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
		return await fn({ tools, spawned, calls, leadAgent });
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

test("team_spawn calls native subagents.startActivation with preset, provider fork/spawn, signal and parent", async () => {
	await withPlugin({}, async ({ tools, spawned, calls, leadAgent }) => {
		const spawn = tools.get("team_spawn");
		const controller = new AbortController();
		const r = await spawn.execute({ role_id: "exec", name: "w1", prompt: "do", context: "fork" }, { agent: leadAgent, signal: controller.signal });
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(spawned.length, 1);
		const spec = spawned[0];
		assert.equal(spec.provider, "fork");
		assert.equal(spec.agentPreset, "role-exec");
		assert.equal(spec.parent, leadAgent);
		assert.equal(spec.signal, controller.signal);
		assert.equal(spec.delivery, "parent");
		assert.equal(spec.label, "w1");
		assert.equal(calls.approval, 0);
		assert.equal(calls.legacySpawn, 0);

		// Legacy tool-card settings no longer imply a preset: no tools map -> no agentPreset.
		const r2 = await spawn.execute({ role_id: "toolcard", prompt: "mechanical batch", context: "fresh" }, { agent: leadAgent });
		assert.equal(r2.ok, true, JSON.stringify(r2));
		assert.equal(spawned[1].provider, "spawn");
		assert.equal(typeof spawned[1].signal?.aborted, "boolean");
		assert.equal(spawned[1].agentPreset, undefined, "legacy kind=tool must not force a role preset");
		assert.equal(r2.agentPreset, null);
	});
});

test("team_spawn works with native team switch off and never uses the removed approval path", async () => {
	await withPlugin({ teamOn: false }, async ({ tools, spawned, calls, leadAgent }) => {
		const r = await tools.get("team_spawn").execute({ role_id: "exec", prompt: "do" }, { agent: leadAgent });
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(spawned.length, 1);
		assert.equal(calls.approval, 0);
		assert.equal(calls.legacySpawn, 0);
	});
});
