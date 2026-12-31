import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as backend from "../lib/index.js";
import { normalizeMaxConcurrent, createRoleSlotGate } from "../lib/role-concurrency.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("normalizeMaxConcurrent keeps positive integers and treats 0/empty/invalid as unlimited", () => {
	assert.equal(normalizeMaxConcurrent(1), 1);
	assert.equal(normalizeMaxConcurrent("2"), 2);
	assert.equal(normalizeMaxConcurrent(2.9), 2);
	for (const v of [0, -1, "", "abc", null, undefined, NaN, Infinity]) assert.equal(normalizeMaxConcurrent(v), 0);
});

test("role slot gate enforces cap synchronously, names busy entries, and releases exactly once", () => {
	const gate = createRoleSlotGate();
	const first = gate.reserve("qwen", 1, "qwen-a");
	assert.equal(first.ok, true);
	const second = gate.reserve("qwen", 1, "qwen-b");
	assert.equal(second.ok, false);
	assert.equal(second.limit, 1);
	assert.deepEqual(second.active, ["qwen-a"]);
	assert.equal(gate.activeCount("qwen"), 1);
	first.release();
	first.release();
	assert.equal(gate.activeCount("qwen"), 0);
	const third = gate.reserve("qwen", 1, "qwen-c");
	assert.equal(third.ok, true);
	third.attach("qwen-c-real", "child-1");
	assert.deepEqual(gate.activeNames("qwen"), ["qwen-c-real"]);
	third.release();
});

test("role slot gate leaves unlimited roles and other role ids uncapped", () => {
	const gate = createRoleSlotGate();
	for (const name of ["a", "b", "c"]) assert.equal(gate.reserve("worker", 0, name).ok, true);
	assert.equal(gate.reserve("qwen", 1, "q1").ok, true);
	assert.equal(gate.reserve("other", 1, "o1").ok, true);
	assert.equal(gate.reserve("qwen", 1, "q2").ok, false);
});

const ROLES = {
	qwen: { name: "Qwen Worker", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "medium", maxTokens: 16000, maxConcurrent: 1, description: "serial role", prompt: "QWEN-PROMPT", tags: { implementation: 4 } },
	two: { name: "Two Slots", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "medium", maxTokens: 16000, maxConcurrent: 2, description: "cap two", prompt: "TWO-PROMPT", tags: { implementation: 4 } },
	worker: { name: "Parallel Worker", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "medium", maxTokens: 16000, description: "unlimited role", prompt: "WORK-PROMPT", tags: { implementation: 4 } }
};

async function withPlugin(fn) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-role-concurrency-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const effects = [];
	let spawnCount = 0;
	let failNext = false;
	const pending = [];
	const fake = {
		agentTeams: { isEnabled: () => true, listMembers: () => [], listTasks: () => [] },
		subagents: {
			rootOf: (agent) => agent,
			startActivation: async (spec) => {
				if (failNext) { failNext = false; throw new Error("start failed"); }
				spawnCount += 1;
				let resolveResult;
				const result = new Promise((resolve) => { resolveResult = resolve; });
				const activation = { name: spec.name ?? ("agent-" + spawnCount), childId: "child-" + spawnCount, result };
				pending.push({ activation, resolveResult });
				return activation;
			}
		},
		skills: { list: async () => [], register: () => () => {} },
		agents: { list: () => [] },
		systemPrompt: { getSectionOrder: () => 600, getContextOrder: () => 120, section: () => () => {}, context: () => () => {} },
		webServer: { register: () => () => {} },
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
		return await fn({ tools, pending, setFailNext: (v) => { failNext = v; }, getSpawnCount: () => spawnCount });
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

const leadExec = () => ({ agent: { id: "lead-1", session: { header: { id: "lead-1" } } } });

test("team_spawn: concurrent spawns of a maxConcurrent:1 role allow exactly one", async () => {
	await withPlugin(async ({ tools, pending }) => {
		const spawn = tools.get("team_spawn");
		const exec = leadExec();
		const [a, b] = await Promise.all([
			spawn.execute({ role_id: "qwen", name: "qwen-a", prompt: "task A" }, exec),
			spawn.execute({ role_id: "qwen", name: "qwen-b", prompt: "task B" }, exec)
		]);
		assert.equal([a, b].filter((x) => x.ok === true).length, 1, JSON.stringify([a, b]));
		const denied = [a, b].find((x) => !x.ok);
		assert.match(denied.error, /已达并发上限 1/);
		assert.equal(pending.length, 1);
		const busy = await spawn.execute({ role_id: "qwen", name: "qwen-c", prompt: "task C" }, exec);
		assert.equal(busy.ok, false);
		await pending[0].resolveResult({ ok: true });
		await new Promise((resolve) => setTimeout(resolve, 0));
		const after = await spawn.execute({ role_id: "qwen", name: "qwen-d", prompt: "task D" }, exec);
		assert.equal(after.ok, true, JSON.stringify(after));
		assert.equal(pending.length, 2);
	});
});

test("team_spawn: unlimited and higher-cap roles keep their own concurrency", async () => {
	await withPlugin(async ({ tools, pending }) => {
		const spawn = tools.get("team_spawn");
		const exec = leadExec();
		const [w1, w2] = await Promise.all([
			spawn.execute({ role_id: "worker", name: "worker-1", prompt: "W1" }, exec),
			spawn.execute({ role_id: "worker", name: "worker-2", prompt: "W2" }, exec)
		]);
		assert.equal(w1.ok, true);
		assert.equal(w2.ok, true);
		const three = await Promise.all([
			spawn.execute({ role_id: "two", name: "two-1", prompt: "T1" }, exec),
			spawn.execute({ role_id: "two", name: "two-2", prompt: "T2" }, exec),
			spawn.execute({ role_id: "two", name: "two-3", prompt: "T3" }, exec)
		]);
		assert.equal(three.filter((x) => x.ok === true).length, 2, JSON.stringify(three));
		assert.equal(three.filter((x) => x.ok === false).length, 1);
		assert.equal(pending.length, 4);
	});
});

test("team_spawn: startActivation failure releases the reserved slot", async () => {
	await withPlugin(async ({ tools, pending, setFailNext }) => {
		const spawn = tools.get("team_spawn");
		const exec = leadExec();
		setFailNext(true);
		const failed = await spawn.execute({ role_id: "qwen", name: "qwen-fail", prompt: "fail" }, exec);
		assert.equal(failed.ok, false);
		assert.match(failed.error, /start failed/);
		assert.equal(pending.length, 0);
		const ok = await spawn.execute({ role_id: "qwen", name: "qwen-ok", prompt: "ok" }, exec);
		assert.equal(ok.ok, true, JSON.stringify(ok));
		assert.equal(pending.length, 1);
	});
});

test("settings card exposes maxConcurrent and role schema defaults it to 0", () => {
	const client = readFileSync(join(root, "lib", "client.js"), "utf8");
	const server = readFileSync(join(root, "lib", "index.js"), "utf8");
	assert.match(server, /maxConcurrent: z\.number\(\)\.step\(1\)\.min\(0\)\.default\(0\)/);
	assert.match(server, /roleSlots\.reserve\(roleId, card\.maxConcurrent/);
	assert.match(client, /maxConcurrent: "/);
	assert.match(client, /className: "tr_conc"/);
	assert.match(client, /h\(ConcurrencyField, \{/);
	assert.match(client, /commitRole\(id, patchObj\)/);
	assert.match(client, /maxConcurrent: Math\.max\(0, Math\.trunc\(Number\(draft\.maxConcurrent\) \|\| 0\)\)/);
});
