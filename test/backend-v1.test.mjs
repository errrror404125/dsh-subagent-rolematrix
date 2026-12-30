import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
	MCP_CLIENT_MODULE, isMcpClientModule, MCP_CONFIG_KEYS, normalizeMcpConfig,
	collectMcpServers, publicMcpServer, planMcpOffload, mcpServerConfigs
} from "../lib/mcp-servers.mjs";
import {
	TOOL_WORKER_SKILL, matchMcpSkills, resolveSkillNames, enabledToolCards,
	buildToolWorkerSection, buildToolWorkerPersona, pruneCandidates,
	TEAM_MCP_WORKER_SKILL, builtinSkillContent
} from "../lib/tool-cards.mjs";
import { HOST_COMPAT, collectHostServices, mcpEntriesFromConfigEditor } from "../lib/host-adapter.mjs";
import {
	isTrim, isToolCard, effectiveLifecycle, SEED_ROLES, buildRolePreset, rolePresetId, TOOL_KEYS, Config
} from "../lib/index.js";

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

const sampleRole = {
	name: "Sonar 工具", kind: "tool", description: "通过 MCP 操作 SONAR", enabled: true,
	provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000,
	mcp: { serverName: "cakewalk" }, skills: ["audio-tools"], prompt: "按任务书调用 MCP 工具。"
};

test("normalizeMcpConfig copies whitelisted keys only and drops undefined", () => {
	assert.deepEqual([...MCP_CONFIG_KEYS].includes("serverName"), true);
	const normalized = normalizeMcpConfig({
		serverName: "s", transport: "stdio", command: "node", args: ["a.js"], url: undefined,
		env: { A: "1" }, secret: "drop-me", nested: { x: 1 }
	});
	assert.deepEqual(normalized, { serverName: "s", transport: "stdio", command: "node", args: ["a.js"], env: { A: "1" } });
	assert.equal("secret" in normalized, false);
	assert.equal("url" in normalized, false);
	assert.deepEqual(normalizeMcpConfig(null), {});
	assert.deepEqual(normalizeMcpConfig([]), {});
});

test("isMcpClientModule matches exact id and scoped copies only", () => {
	assert.equal(isMcpClientModule(MCP_CLIENT_MODULE), true);
	assert.equal(isMcpClientModule("file:///x/node_modules/@deepseek-ai/dsh-mcp-client"), true);
	assert.equal(isMcpClientModule("@deepseek-ai/dsh-mcp-client-extra"), false);
	assert.equal(isMcpClientModule("@deepseek-ai/dsh-tool-fs"), false);
	assert.equal(isMcpClientModule(undefined), false);
});

test("collectMcpServers filters, normalizes, matches plugin rows and dedupes preferring enabled", () => {
	const entries = [
		{ id: "mcp-a", name: MCP_CLIENT_MODULE, disabled: false, config: { serverName: "cakewalk", transport: "stdio", command: "old", args: [] } },
		{ id: "mcp-b", name: "@scope/dsh-mcp-client", disabled: false, config: { serverName: "cakewalk", transport: "http", url: "http://x" } },
		{ id: "mcp-c", name: MCP_CLIENT_MODULE, disabled: true, config: { serverName: "matlab", command: "node" } },
		{ id: "mcp-d", name: MCP_CLIENT_MODULE, disabled: false, config: { serverName: "  " } },
		{ id: "fs", name: "@deepseek-ai/dsh-tool-fs", config: {} },
		{ id: "mcp-e", name: MCP_CLIENT_MODULE, config: { serverName: "other" } }
	];
	const pluginRows = [
		{ entryId: "entry-a", patchId: "mcp-a", moduleName: MCP_CLIENT_MODULE, enabled: false, readOnlyReason: "protected" },
		{ entryId: "entry-b", patchId: "mcp-b", moduleName: "@scope/dsh-mcp-client", enabled: true },
		{ entryId: "entry-c", patchId: "mcp-c", moduleName: MCP_CLIENT_MODULE, enabled: false, readOnlyReason: null },
		{ entryId: "entry-e", patchId: "mcp-e", moduleName: MCP_CLIENT_MODULE, enabled: true }
	];
	const { servers, warnings } = collectMcpServers(entries, pluginRows);
	assert.equal(servers.length, 3);
	const cakewalk = servers.find((s) => s.serverName === "cakewalk");
	assert.equal(cakewalk.enabled, true, "enabled duplicate wins");
	assert.equal(cakewalk.transport, "http");
	assert.equal(cakewalk.entryId, "mcp-b");
	assert.equal(cakewalk.pluginEntryId, "entry-b");
	assert.equal(cakewalk.readOnlyReason ?? null, null);
	const matlab = servers.find((s) => s.serverName === "matlab");
	assert.equal(matlab.enabled, false);
	assert.equal(matlab.transport, "stdio", "transport defaults to stdio");
	assert.equal(matlab.patchId, "mcp-c");
	const other = servers.find((s) => s.serverName === "other");
	assert.equal(other.enabled, true, "no plugin row -> entry.disabled decides");
	assert.ok(warnings.some((w) => w.includes("serverName")));
	assert.deepEqual(publicMcpServer(cakewalk), { serverName: "cakewalk", transport: "http", enabled: true });
});

test("collectMcpServers matches a plugin row by entryId when patchId is absent", () => {
	const { servers } = collectMcpServers(
		[{ id: "x", name: MCP_CLIENT_MODULE, config: { serverName: "s" } }],
		[{ entryId: "x", moduleName: MCP_CLIENT_MODULE, enabled: false }]
	);
	assert.equal(servers[0].enabled, false);
	assert.equal(servers[0].pluginEntryId, "x");
});

test("planMcpOffload disables needed servers, stays idempotent and restores when unneeded", () => {
	const roles = {
		sonar: { kind: "tool", enabled: true, mcp: { serverName: "cakewalk" } },
		off: { kind: "tool", enabled: false, mcp: { serverName: "matlab" } },
		plain: { kind: "agent", enabled: true, tools: { read: true } }
	};
	const servers = [
		{ serverName: "cakewalk", enabled: true, pluginEntryId: "entry-cw", readOnlyReason: null },
		{ serverName: "matlab", enabled: true, pluginEntryId: "entry-ml", readOnlyReason: null }
	];
	const first = planMcpOffload({ roles, servers, state: {} });
	assert.deepEqual(first.actions, [{ type: "disable", serverName: "cakewalk", pluginEntryId: "entry-cw" }]);
	assert.deepEqual(first.nextState, { cakewalk: { pluginEntryId: "entry-cw" } });
	const second = planMcpOffload({ roles, servers: [{ ...servers[0], enabled: false }, servers[1]], state: first.nextState });
	assert.deepEqual(second.actions, [], "already-disabled server is not toggled again");
	assert.deepEqual(second.nextState, first.nextState);

	// After the disable, the row is off; removing the tool card restores it.
	const restored = planMcpOffload({ roles: { sonar: { ...roles.sonar, enabled: false } }, servers: [{ ...servers[0], enabled: false }, servers[1]], state: first.nextState });
	assert.deepEqual(restored.actions, [{ type: "restore", serverName: "cakewalk", pluginEntryId: "entry-cw" }]);
	assert.deepEqual(restored.nextState, {});
});

test("mcpServerConfigs keeps disabled rows and prefers the enabled duplicate", () => {
	const enabled = { serverName: "a", enabled: true, config: { serverName: "a", command: "on" } };
	const disabled = { serverName: "a", enabled: false, config: { serverName: "a", command: "off" } };
	const b = { serverName: "b", enabled: false, config: { serverName: "b", command: "b" } };
	const map = mcpServerConfigs([disabled, enabled, b, { serverName: "x", enabled: true, config: null }, { serverName: " ", enabled: true, config: {} }]);
	assert.deepEqual(Object.keys(map).sort(), ["a", "b"], "disabled rows stay available to tool-card presets");
	assert.equal(map.a.command, "on", "enabled duplicate wins");
	assert.equal(map.b.command, "b");
});

test("apply(): a disabled root MCP row still yields the tool-card MCP row and team_spawn waits for refresh", async () => {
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
			entries: () => [{ options: { id: "mcp-sonar", name: "@deepseek-ai/dsh-mcp-client", config: { serverName: "cakewalk", command: "node", args: ["x.js"], secret: "drop" } }, disabled: false }]
		},
		pluginManager: {
			listPlugins: async () => [{ entryId: "e-sonar", patchId: "mcp-sonar", moduleName: "@deepseek-ai/dsh-mcp-client", enabled: false }],
			setPluginEnabled: async (...args) => { mcpToggles.push(args); }
		},
		skills: { list: async () => [{ name: "mcp-cakewalk-tools", description: "x" }], register: (skill) => { skills.push(skill); return () => {}; } },
		agents: { list: () => [] },
		systemPrompt: { getSectionOrder: () => 600, getContextOrder: () => 120, section: (section) => { sections.push(section); return () => {}; }, context: () => () => {} },
		webServer: { register: () => () => {} },
		settings: { configure: () => {} },
		agentPresets: { register: (preset) => { presets.push(preset); return () => {}; } },
		llm: { listProviders: () => [], listModels: async () => [] },
		// Team switch is off in this test: tool-card spawn is exempt from approval.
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
	const config = { roles: { "tool-sonar": { name: "Sonar", kind: "tool", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, mcp: { serverName: "cakewalk" }, prompt: "hi" } } };
	try {
		const mod = await import("../lib/index.js");
		mod.apply(ctx, config);
		// No waiting here on purpose: team_spawn itself must await refreshHostState + presetSync.
		const result = await tools.get("team_spawn").execute({ role_id: "tool-sonar", name: "w1", description: "d", prompt: "do" }, { agent: { id: "lead-1" } });
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(result.agentPreset, "role-tool-sonar");
		const preset = [...presets].reverse().find((p) => p.id === "role-tool-sonar");
		assert.ok(preset, "tool card preset registered");
		assert.ok(preset.plugins.find((p) => p.id === "tool-skill"), "builtin skill available to the worker");
		const mcpRow = preset.plugins.find((p) => p.id === "mcp-cakewalk");
		assert.ok(mcpRow, "disabled root MCP row must still produce the tool-card MCP row");
		assert.equal(mcpRow.config.serverName, "cakewalk");
		assert.equal(mcpRow.config.secret, undefined);
		assert.equal(spawnCalls.length, 1);
		assert.equal(approvalCalls.length, 0, "off team_spawn with a tool card must not request approval");
		assert.equal(spawnCalls[0].agentPreset, "role-tool-sonar");
		assert.equal(spawnCalls[0].provider, "spawn");
		assert.equal(spawnCalls[0].prompt[0].text, "hi\n\ndo");
		assert.deepEqual([...tools.keys()].sort(), ["team_review", "team_role", "team_spawn"], "only the 3 enhancement tools are registered");
		assert.ok(skills.some((s) => s.name === "team-mcp-worker"));
		assert.ok(sections.some((s) => s.name === "team:tool-workers"));
		// v8: startup / refresh / spawn never toggle host MCP rows nor write an offload state file.
		assert.equal(mcpToggles.length, 0, "plugin must not call setPluginEnabled on host MCP rows");
		assert.equal(existsSync(join(dir, "offload.json")), false, "plugin must not write mcp-offload.json");
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
});

test("planMcpOffload never adopts a server the user already disabled (no state, no restore later)", () => {
	const roles = { sonar: { kind: "tool", enabled: true, mcp: { serverName: "pre" } } };
	const servers = [{ serverName: "pre", enabled: false, pluginEntryId: "e-pre", readOnlyReason: null }];
	const first = planMcpOffload({ roles, servers, state: {} });
	assert.deepEqual(first.actions, []);
	assert.deepEqual(first.nextState, {}, "a pre-disabled row must not be recorded as disabled by us");
	assert.ok(first.warnings.some((w) => w.includes("pre")));
	// Once the tool card goes away there must be nothing to restore.
	const later = planMcpOffload({ roles: {}, servers: [{ ...servers[0], enabled: false }], state: first.nextState });
	assert.deepEqual(later.actions, []);
	assert.deepEqual(later.nextState, {});
});

test("planMcpOffload disables again when a previously disabled server was re-enabled by the user", () => {
	const roles = { sonar: { kind: "tool", enabled: true, mcp: { serverName: "cakewalk" } } };
	const servers = [{ serverName: "cakewalk", enabled: true, pluginEntryId: "e-cw", readOnlyReason: null }];
	const state = { cakewalk: { pluginEntryId: "e-cw" } };
	const plan = planMcpOffload({ roles, servers, state });
	assert.deepEqual(plan.actions, [{ type: "disable", serverName: "cakewalk", pluginEntryId: "e-cw" }]);
	assert.deepEqual(plan.nextState, { cakewalk: { pluginEntryId: "e-cw" } }, "the offload record is preserved");
});

test("planMcpOffload warns for missing servers, read-only rows and cannot-toggle rows", () => {
	const roles = { a: { kind: "tool", enabled: true, mcp: { serverName: "missing" } }, b: { kind: "tool", enabled: true, mcp: { serverName: "ro" } } };
	const servers = [{ serverName: "ro", enabled: true, pluginEntryId: "e", readOnlyReason: "protected" }];
	const plan = planMcpOffload({ roles, servers, state: {} });
	assert.deepEqual(plan.actions, []);
	assert.deepEqual(plan.nextState, {});
	assert.ok(plan.warnings.some((w) => w.includes("missing")));
	assert.ok(plan.warnings.some((w) => w.includes("ro")));
	const dropped = planMcpOffload({ roles: {}, servers: [], state: { gone: { pluginEntryId: "x" } } });
	assert.deepEqual(dropped.nextState, {});
	assert.ok(dropped.warnings.some((w) => w.includes("gone")));
});

test("matchMcpSkills and resolveSkillNames pick worker + MCP skills for tool cards only", () => {
	const summaries = [
		{ name: "mcp-cakewalk-tools", description: "x" },
		{ name: "MCP_matlab", description: "y" },
		{ name: "mcp-cakewalk", description: "z" },
		{ name: "mcp-cakewalking", description: "no" },
		{ name: "custom", description: "call mcp__cakewalk__play" },
		{ name: "other", description: "nothing" }
	];
	assert.deepEqual(matchMcpSkills("cakewalk", summaries), ["mcp-cakewalk-tools", "mcp-cakewalk", "custom"]);
	assert.deepEqual(matchMcpSkills("", summaries), []);
	const names = resolveSkillNames({ ...sampleRole, skills: [" audio-tools ", "", "team-mcp-worker"] }, summaries);
	assert.deepEqual(names, [TOOL_WORKER_SKILL, "audio-tools", "mcp-cakewalk-tools", "mcp-cakewalk", "custom"]);
	assert.deepEqual(resolveSkillNames({ kind: "agent", skills: ["x"] }, summaries), []);
});

test("enabledToolCards and buildToolWorkerSection list only enabled tool cards", () => {
	const roles = {
		sonar: { ...sampleRole },
		off: { ...sampleRole, enabled: false },
		noMcp: { ...sampleRole, mcp: { serverName: "  " } },
		plain: { kind: "agent", enabled: true }
	};
	assert.deepEqual(enabledToolCards(roles).map((c) => c.id), ["sonar"]);
	assert.equal(buildToolWorkerSection({ plain: roles.plain }), "");
	const section = buildToolWorkerSection(roles);
	assert.match(section, /【工具子代理（仅限机械\/大量\/重复\/低难度 MCP 批处理）】/);
	assert.ok(section.includes("懒加载 MCP 插件"), "main-session MCP ownership is documented");
	assert.ok(section.includes("Blender 视觉迭代"), "unsuitable scenarios are documented");
	assert.match(section, /team_spawn/);
	assert.match(section, /sonar：MCP cakewalk/);
	assert.match(section, /（warm）/, "tool cards default to warm");
	assert.ok(!section.includes("off："));
	const long = buildToolWorkerSection({ long: { ...sampleRole, description: "长".repeat(200) } });
	assert.ok(long.split("\n").pop().length < 160, "description is truncated");
});

test("buildToolWorkerPersona demands skill loading, MCP prefix and verbatim errors", () => {
	const persona = buildToolWorkerPersona(sampleRole, { skillNames: ["team-mcp-worker", "mcp-cakewalk-tools"], mcpMissing: false });
	assert.match(persona, /Sonar 工具/);
	assert.match(persona, /mcp__cakewalk__/);
	assert.match(persona, /skill 工具加载技能：team-mcp-worker、mcp-cakewalk-tools/);
	assert.match(persona, /报错原样回传/);
	assert.match(persona, /回执/);
	const missing = buildToolWorkerPersona(sampleRole, { skillNames: ["team-mcp-worker"], mcpMissing: true });
	assert.match(missing, /未检测到 MCP 服务器 cakewalk/);
	const noServer = buildToolWorkerPersona({ ...sampleRole, mcp: {} }, { skillNames: [], mcpMissing: true });
	assert.match(noServer, /缺少 mcp\.serverName/);
});

test("pruneCandidates skips lead, busy, tasked and kept members; targets ignore lifecycle", () => {
	const members = [
		{ id: "lead", name: "lead", role: "lead", phase: "active", status: "idle" },
		{ id: "a", name: "once-idle", role: "teammate", phase: "active", status: "idle" },
		{ id: "b", name: "warm-idle", role: "teammate", phase: "active", status: "idle" },
		{ id: "c", name: "busy", role: "teammate", phase: "active", status: "running" },
		{ id: "d", name: "provisioning", role: "teammate", phase: "provisioning", status: "provisioning" },
		{ id: "e", name: "tasked", role: "teammate", phase: "active", status: "idle" },
		{ id: "f", name: "tasked-by-id", role: "teammate", phase: "active", status: "idle" },
		{ id: "g", name: "kept", role: "teammate", phase: "active", status: "idle" },
		{ id: "h", name: "dead", role: "teammate", phase: "failed", status: "failed" },
		{ id: "i", name: "gone", role: "teammate", phase: "retired", status: "retired" }
	];
	const tasks = [
		{ status: "pending", ownerName: "tasked" },
		{ status: "in_progress", ownerId: "f" },
		{ status: "completed", ownerName: "once-idle" }
	];
	const lifecycleOf = (name) => ({ "warm-idle": "warm", kept: "keep" }[name] ?? "once");
	const all = pruneCandidates({ members, tasks, lifecycleOf });
	assert.deepEqual(all.retirable, ["once-idle", "warm-idle"]);
	const reasons = Object.fromEntries(all.skipped.map((row) => [row.name, row.reason]));
	assert.equal(reasons.busy, "忙碌中");
	assert.equal(reasons.provisioning, "忙碌中");
	assert.equal(reasons.tasked, "有待办任务");
	assert.equal(reasons["tasked-by-id"], "有待办任务");
	assert.equal(reasons.kept, "常驻角色");

	const withKeep = pruneCandidates({ members, tasks, lifecycleOf, allowKeep: true });
	assert.deepEqual(withKeep.retirable, ["once-idle", "warm-idle", "kept"], "once first, then warm/unknown in member order");

	const targeted = pruneCandidates({ members, tasks, lifecycleOf, target: "kept" });
	assert.deepEqual(targeted.retirable, ["kept"], "target ignores lifecycle");
	const targetedBusy = pruneCandidates({ members, tasks, lifecycleOf, target: "busy" });
	assert.deepEqual(targetedBusy.retirable, []);
	assert.equal(targetedBusy.skipped[0].reason, "忙碌中");
});

test("isTrim counts {} as trimmed; tool cards always get a preset", () => {
	assert.equal(isTrim({}), true);
	assert.equal(isTrim({ read: false }), true);
	assert.equal(isTrim(null), false);
	assert.equal(isTrim([]), false);
	assert.equal(isTrim("read"), false);
	assert.equal(isTrim({ read: true }), true);
	assert.equal(isToolCard({ kind: "tool" }), true);
	assert.equal(isToolCard({ kind: "agent" }), false);
	assert.equal(effectiveLifecycle({ kind: "tool" }), "warm");
	assert.equal(effectiveLifecycle({ kind: "agent" }), "once");
	assert.equal(effectiveLifecycle({ kind: "tool", lifecycle: "keep" }), "keep");
	assert.ok(buildRolePreset("empty", { name: "空", tools: {} }), "{} generates a trimmed preset");
	assert.equal(buildRolePreset("inherit", { name: "继承" }), null);
	assert.equal(buildRolePreset("inherit2", { name: "继承", tools: null }), null);
});

test("buildRolePreset for a tool card: persona, normalized MCP row, tool-skill and default worker tools", () => {
	const mcpServers = { cakewalk: { serverName: "ignored", transport: "stdio", command: "node", args: ["sonar.js"], env: { TOKEN: "x" }, secret: "drop" } };
	const preset = buildRolePreset("sonar", sampleRole, { mcpServers, skills: ["team-mcp-worker", "mcp-cakewalk-tools"] });
	assert.equal(preset.id, rolePresetId("sonar"));
	const byId = Object.fromEntries(preset.plugins.map((p) => [p.id, p]));
	assert.equal(preset.plugins[0].id, "persona", "persona first");
	assert.match(byId.persona.config.prefix, /Sonar 工具/);
	assert.match(byId.persona.config.prefix, /skill 工具加载技能：team-mcp-worker、mcp-cakewalk-tools/);
	assert.deepEqual(byId["mcp-cakewalk"], {
		id: "mcp-cakewalk", name: MCP_CLIENT_MODULE,
		config: { serverName: "cakewalk", transport: "stdio", command: "node", args: ["sonar.js"], env: { TOKEN: "x" }, failOnStartupError: false }
	});
	assert.equal(byId["tool-skill"].name, "@deepseek-ai/dsh-tool-skill");
	assert.equal(byId["tool-fs"].config.write, true, "default worker tools include write");
	assert.equal(byId["tool-fs"].config.read, true);
	assert.equal(byId["tool-fs-search"].config.sampleOverCapGlobResults, false);
	assert.ok(byId["tool-pwsh"]);
	assert.equal(byId["tool-bash"], undefined, "disabled tool rows are omitted");
	assert.ok(byId.compaction.group === true);
	assert.ok(!JSON.stringify(preset).match(/[A-Za-z]:\\\\/), "no machine-specific absolute path in the preset");
	for (const plugin of preset.plugins) assert.ok(plugin.id && plugin.name, "every row has id and name");

	const tools = Object.fromEntries(TOOL_KEYS.map((k) => [k, true]));
	const full = buildRolePreset("full", { ...sampleRole, tools }, { mcpServers, skills: ["s"] });
	assert.ok(full.plugins.find((p) => p.id === "tool-bash"), "bash row when on");
	assert.equal(full.plugins.find((p) => p.id === "tool-fs").config.readImage, true);

	const minimal = buildRolePreset("min", { ...sampleRole, tools: { search: true } }, { mcpServers, skills: ["s"] });
	assert.equal(minimal.plugins.find((p) => p.id === "tool-fs"), undefined);
	assert.equal(minimal.plugins.find((p) => p.id === "tool-pwsh"), undefined);
	assert.ok(minimal.plugins.find((p) => p.id === "tool-fs-search"));
});

test("tool card without a detected MCP server still gets a preset and notes the missing config", () => {
	for (const role of [sampleRole, { ...sampleRole, mcp: {} }]) {
		const preset = buildRolePreset("orphan", role, { mcpServers: {}, skills: ["team-mcp-worker"] });
		assert.ok(preset);
		assert.equal(preset.plugins.find((p) => /.+-mcp$/.test(p.id) || p.id.startsWith("mcp-")), undefined);
		assert.match(preset.plugins[0].config.prefix, /未检测到|缺少 mcp\.serverName|没有挂载/);
	}
});

test("every generated preset (agent + tool cards) passes the real entryListProblem validator", { skip: !entryListProblem }, () => {
	const mcpServers = { cakewalk: { serverName: "cakewalk", transport: "stdio", command: "node", args: ["x.js"] } };
	const all = Object.fromEntries(TOOL_KEYS.map((k) => [k, true]));
	const cases = [
		[SEED_ROLES["example-executor"], {}],
		[SEED_ROLES["example-reviewer"], {}],
		[{ name: "全开", description: "d", tools: all }, {}],
		[{ name: "无fs", tools: { bash: true } }, {}],
		[{ name: "空", tools: {} }, {}],
		[sampleRole, { mcpServers, skills: ["team-mcp-worker", "mcp-cakewalk-tools"] }],
		[{ ...sampleRole, tools: all }, { mcpServers, skills: ["s"] }],
		[{ ...sampleRole, mcp: {} }, {}]
	];
	for (const [role, options] of cases) {
		const preset = buildRolePreset("x", role, options);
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

test("builtin skill content matches the exported skill definition", () => {
	assert.equal(TOOL_WORKER_SKILL, "team-mcp-worker");
	assert.equal(builtinSkillContent(), TEAM_MCP_WORKER_SKILL);
	assert.equal(TEAM_MCP_WORKER_SKILL.name, TOOL_WORKER_SKILL);
	assert.ok(TEAM_MCP_WORKER_SKILL.description.length > 0 && TEAM_MCP_WORKER_SKILL.content.includes("报错"));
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
