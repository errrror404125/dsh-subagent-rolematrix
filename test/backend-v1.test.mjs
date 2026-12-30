import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { HOST_COMPAT, collectHostServices, mcpEntriesFromConfigEditor } from "../lib/host-adapter.mjs";
import {
	isTrim, effectiveLifecycle, SEED_ROLES, buildRolePreset, rolePresetId, TOOL_KEYS, Config
} from "../lib/index.js";

// Legacy host MCP client module name (only used by the unchanged host-adapter test below).
const MCP_CLIENT_MODULE = "@deepseek-ai/dsh-mcp-client";

// Resolve the host's real preset validator without a machine-specific path.
const registryCandidates = [
	process.env.DSH_PRESET_REGISTRY_PATH,
	join(process.env.APPDATA ?? "", "npm", "node_modules", "@deepseek-ai", "dsh", "node_modules", "@deepseek-ai", "dsh-agent-preset-registry", "lib", "index.js")
].filter(Boolean);
let entryListProblem;
for (const file of registryCandidates) {
	try {
		({ entryListProblem } = await import(pathToFileURL(file).href));
		break;
	} catch { /* try the next candidate */ }
}

// Old settings.yaml shape: kind/mcp/skills must be tolerated and ignored by the backend.
const legacyRole = {
	name: "旧工具卡", kind: "tool", description: "旧 settings 里的工具卡字段", enabled: true,
	provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000,
	mcp: { serverName: "cakewalk" }, skills: ["audio-tools"], prompt: "按任务书调用工具。"
};

test("apply(): a role card with tools awaits preset refresh; legacy kind/mcp/skills are ignored", async () => {
	const { existsSync, mkdtempSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const dir = mkdtempSync(join(tmpdir(), "dsh-backend-v1-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const presets = [];
	const sections = [];
	const skills = [];
	const spawnCalls = [];
	const approvalCalls = [];
	const mcpToggles = [];
	const effects = [];
	const fake = {
		agentTeams: {
			isEnabled: () => false,
			membership: () => ({ role: "lead" }),
			listMembers: () => [], listTasks: () => [],
			spawnTeammate: async (_agent, request) => { spawnCalls.push(request); return { id: "sess-1", name: request.name, role: "teammate", phase: "active" }; },
			retireTeammate: async () => {}
		},
		subagents: {
			rootOf: (agent) => agent,
			startActivation: async (spec) => { spawnCalls.push(spec); const name = spec.name ?? "agent-1"; return { childId: "sess-" + name, name }; }
		},
		configEditor: {
			entries: () => [{ options: { id: "mcp-sonar", name: MCP_CLIENT_MODULE, config: { serverName: "cakewalk", command: "node", args: ["x.js"], secret: "drop" } }, disabled: false }]
		},
		pluginManager: {
			listPlugins: async () => [{ entryId: "e-sonar", patchId: "mcp-sonar", moduleName: MCP_CLIENT_MODULE, enabled: false }],
			setPluginEnabled: async (...args) => { mcpToggles.push(args); }
		},
		skills: { list: async () => [{ name: "mcp-cakewalk-tools", description: "x" }], register: (skill) => { skills.push(skill); return () => {}; } },
		agents: { list: () => [] },
		systemPrompt: { getSectionOrder: () => 600, getContextOrder: () => 120, section: (section) => { sections.push(section); return () => {}; }, context: () => () => {} },
		webServer: { register: () => () => {} },
		settings: { configure: () => {} },
		agentPresets: { register: (preset) => { presets.push(preset); return () => {}; } },
		llm: { listProviders: () => [], listModels: async () => [] },
		approval: { request: async (request) => { approvalCalls.push(request); return "allowed-once"; }, effectivePolicy: () => "ask" }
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
	const config = { roles: { "legacy-card": { ...legacyRole, tools: { read: true, search: true } } } };
	try {
		const mod = await import("../lib/index.js");
		mod.apply(ctx, config);
		// No waiting here on purpose: team_spawn itself must await the preset refresh.
		const result = await tools.get("team_spawn").execute({ role_id: "legacy-card", name: "w1", description: "d", prompt: "do" }, { agent: { id: "lead-1" } });
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(result.agentPreset, "role-legacy-card");
		const preset = [...presets].reverse().find((p) => p.id === "role-legacy-card");
		assert.ok(preset, "trimmed agent card preset registered");
		const ids = preset.plugins.map((p) => p.id);
		assert.ok(ids.includes("tool-fs") && ids.includes("tool-fs-search"), "tools map drives the preset rows");
		assert.equal(ids.some((id) => id.startsWith("mcp-")), false, "legacy mcp.skills/kind never mount an MCP row");
		assert.equal(ids.includes("tool-skill"), false, "no worker skill row");
		assert.doesNotMatch(preset.plugins[0].config.prefix, /mcp__|skill 工具加载技能/, "agent-card persona, not tool-worker persona");
		assert.equal(spawnCalls.length, 1);
		assert.equal(approvalCalls.length, 0, "native delegation path never asks the legacy approval service");
		assert.equal(spawnCalls[0].agentPreset, "role-legacy-card");
		assert.equal(spawnCalls[0].provider, "spawn");
		assert.equal(spawnCalls[0].prompt[0].text, "按任务书调用工具。\n\ndo");
		assert.deepEqual([...tools.keys()].sort(), ["team_review", "team_role", "team_spawn"], "only the 3 enhancement tools are registered");
		assert.deepEqual(skills.map((s) => s.name), ["team-workflow"], "MCP worker skill is no longer registered");
		assert.equal(sections.some((s) => s.name === "team:tool-workers"), false, "tool-worker prompt section is gone");
		assert.ok(sections.some((s) => s.name === "team:worker-directive"), "child worker discipline stays");
		// Startup / refresh / spawn never toggles host MCP rows nor write an offload state file.
		assert.equal(mcpToggles.length, 0, "plugin must not call setPluginEnabled on host MCP rows");
		assert.equal(existsSync(join(dir, "offload.json")), false, "plugin must not write mcp-offload.json");
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
});

test("isTrim counts {} as trimmed; only cards with a tools map get a preset", () => {
	assert.equal(isTrim({}), true);
	assert.equal(isTrim({ read: false }), true);
	assert.equal(isTrim(null), false);
	assert.equal(isTrim([]), false);
	assert.equal(isTrim("read"), false);
	assert.equal(isTrim({ read: true }), true);
	assert.equal(effectiveLifecycle({}), "once");
	assert.equal(effectiveLifecycle({ lifecycle: "keep" }), "keep");
	assert.equal(effectiveLifecycle({ kind: "tool" }), "once", "legacy kind=tool no longer implies warm");
	assert.ok(buildRolePreset("empty", { name: "空", tools: {} }), "{} generates a trimmed preset");
	assert.equal(buildRolePreset("inherit", { name: "继承" }), null);
	assert.equal(buildRolePreset("inherit2", { name: "继承", tools: null }), null);
	assert.equal(buildRolePreset("legacy", legacyRole), null, "legacy tool card without tools no longer gets a preset");
});

test("buildRolePreset ignores legacy kind/mcp/skills and emits no MCP or tool-skill rows", () => {
	const tools = { read: true, write: true, search: true, pwsh: true, bash: true, cakewalk: true, matlab: true };
	const preset = buildRolePreset("sonar", { ...legacyRole, tools });
	assert.equal(preset.id, rolePresetId("sonar"));
	assert.equal(preset.description, "角色卡「旧工具卡」的 preset");
	const byId = Object.fromEntries(preset.plugins.map((p) => [p.id, p]));
	assert.equal(preset.plugins[0].id, "persona", "persona first");
	assert.match(byId.persona.config.prefix, /旧工具卡/);
	assert.match(byId.persona.config.prefix, /按角色卡裁剪/);
	assert.doesNotMatch(byId.persona.config.prefix, /mcp__|skill 工具加载技能|未检测到 MCP/);
	assert.equal(byId["mcp-cakewalk"], undefined);
	assert.equal(byId["mcp-matlab"], undefined);
	assert.equal(byId["tool-skill"], undefined);
	assert.equal(byId["tool-fs"].config.write, true);
	assert.equal(byId["tool-fs"].config.read, true);
	assert.equal(byId["tool-fs-search"].config.sampleOverCapGlobResults, false);
	assert.ok(byId["tool-pwsh"]);
	assert.ok(byId["tool-bash"], "bash is a plain agent tool switch");
	assert.ok(byId.compaction.group === true);
	assert.ok(!JSON.stringify(preset).match(/[A-Za-z]:\\\\/), "no machine-specific absolute path in the preset");
	for (const plugin of preset.plugins) assert.ok(plugin.id && plugin.name, "every row has id and name");
	assert.equal(TOOL_KEYS.includes("cakewalk"), false);
	assert.equal(TOOL_KEYS.includes("matlab"), false);

	// Retired worker options are ignored if an old caller still passes them.
	const withOptions = buildRolePreset("sonar", { ...legacyRole, tools }, { mcpServers: { cakewalk: { serverName: "cakewalk", command: "node" } }, skills: ["team-mcp-worker"] });
	assert.equal(withOptions.plugins.some((p) => p.id.startsWith("mcp-") || p.id === "tool-skill"), false);

	const all = Object.fromEntries(TOOL_KEYS.map((k) => [k, true]));
	const full = buildRolePreset("full", { name: "全开", tools: all });
	assert.ok(full.plugins.find((p) => p.id === "tool-bash"), "bash row when on");
	assert.equal(full.plugins.find((p) => p.id === "tool-fs").config.readImage, true);

	const minimal = buildRolePreset("min", { name: "极简", tools: { search: true } });
	assert.equal(minimal.plugins.find((p) => p.id === "tool-fs"), undefined);
	assert.equal(minimal.plugins.find((p) => p.id === "tool-pwsh"), undefined);
	assert.ok(minimal.plugins.find((p) => p.id === "tool-fs-search"));
});

test("every generated preset (agent cards) passes the real entryListProblem validator", { skip: !entryListProblem }, () => {
	const all = Object.fromEntries(TOOL_KEYS.map((k) => [k, true]));
	const cases = [
		SEED_ROLES["example-executor"],
		SEED_ROLES["example-reviewer"],
		{ name: "全开", description: "d", tools: all },
		{ name: "无fs", tools: { bash: true } },
		{ name: "空", tools: {} },
		{ ...legacyRole, tools: all },
		{ ...legacyRole, tools: { read: true, search: true } }
	];
	for (const role of cases) {
		const preset = buildRolePreset("x", role);
		assert.ok(preset, "card must generate a preset");
		assert.equal(entryListProblem(preset.plugins), undefined, "registry must accept the plugin rows");
	}
});

test("SEED_ROLES ships exactly two valid sample cards", () => {
	assert.deepEqual(Object.keys(SEED_ROLES).sort(), ["example-executor", "example-reviewer"]);
	for (const [id, role] of Object.entries(SEED_ROLES)) {
		assert.equal(role.sample, true, id + " is marked sample");
		assert.equal(role.enabled, true);
		assert.equal(role.fallback, "");
		assert.ok(role.name && role.provider && role.model && role.reasoningEffort && role.prompt && role.description, id + " has the core fields");
		assert.ok(Number.isFinite(role.maxTokens) && role.maxTokens > 0);
		assert.ok(role.tools && typeof role.tools === "object");
		for (const key of Object.keys(role.tools)) {
			assert.ok(TOOL_KEYS.includes(key), id + " unknown tool key " + key);
			assert.equal(role.tools[key], true);
		}
	}
	assert.equal(SEED_ROLES["example-executor"].reasoningEffort, "low");
	assert.equal(SEED_ROLES["example-executor"].maxTokens, 16000);
	assert.equal(SEED_ROLES["example-executor"].costTier, 1);
	assert.deepEqual(SEED_ROLES["example-executor"].tags, { implementation: 4, testing: 3, docs: 3 });
	assert.equal(SEED_ROLES["example-reviewer"].reasoningEffort, "high");
	assert.equal(SEED_ROLES["example-reviewer"].costTier, 2);
	assert.deepEqual(SEED_ROLES["example-reviewer"].tags, { review: 5, security: 4, testing: 3 });
	assert.deepEqual(SEED_ROLES["example-reviewer"].tools, { read: true, search: true });
	const defaults = Config({});
	assert.equal(defaults.maxMembers, 16);
	assert.equal(defaults.autoPrune, true);
	assert.deepEqual(Object.keys(defaults.roles.get()).sort(), ["example-executor", "example-reviewer"]);
});

test("host adapter stays small, tolerant and path-free", () => {
	assert.equal(HOST_COMPAT.dsh, "0.2.x");
	assert.equal(HOST_COMPAT.next, "0.3");
	assert.ok(Array.isArray(HOST_COMPAT.capabilities) && HOST_COMPAT.capabilities.includes("configEditor"));
	const ctx = { get: (name) => (name === "agentTeams" ? { kind: "teams" } : undefined) };
	const services = collectHostServices(ctx);
	assert.deepEqual(services.agentTeams(), { kind: "teams" });
	assert.equal(services.pluginManager(), undefined);
	assert.deepEqual(mcpEntriesFromConfigEditor(undefined), []);
	assert.deepEqual(mcpEntriesFromConfigEditor({}), []);
	const entries = mcpEntriesFromConfigEditor({
		entries: () => [
			{ options: { id: "mcp-a", name: MCP_CLIENT_MODULE, config: { serverName: "a" } }, disabled: false },
			{ options: { id: "mcp-b", name: MCP_CLIENT_MODULE, config: { serverName: "b" }, disabled: true } }
		]
	});
	assert.deepEqual(entries, [
		{ id: "mcp-a", name: MCP_CLIENT_MODULE, disabled: false, config: { serverName: "a" } },
		{ id: "mcp-b", name: MCP_CLIENT_MODULE, disabled: true, config: { serverName: "b" } }
	]);
});
