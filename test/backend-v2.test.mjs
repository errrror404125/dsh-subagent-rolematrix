import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	PROMPT_PROFILES, TEAM_PROTOCOL, TEAM_CONTEXT, TEAM_ENTRY_DIRECTIVE,
	TEAM_PROTOCOL_COMPACT, TEAM_ENTRY_COMPACT, TEAM_PROTOCOL_MINIMAL, TEAM_ENTRY_MINIMAL,
	TEAM_WORKFLOW_SKILL, resolvePromptFragments, normalizePromptOverride, normalizePromptProfile
} from "../lib/prompt-profiles.mjs";
import { TRAIT_LIBRARY, TRAIT_GROUPS, TRAITS_ROUTE, traitsPayload } from "../lib/traits.mjs";
import {
	pruneCandidates, normalizeAutoPruneConfig, sessionLastActiveMs, startAutoPruneTimer
} from "../lib/tool-cards.mjs";
import * as backend from "../lib/index.js";

test("compact and minimal prompt fragments respect character budgets", () => {
	assert.ok(TEAM_PROTOCOL_COMPACT.length <= 900, "compact protocol length " + TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_COMPACT.length <= 450, "compact entry length " + TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_PROTOCOL_MINIMAL.length < TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_MINIMAL.length < TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_PROTOCOL_MINIMAL.length <= 600, "minimal protocol length " + TEAM_PROTOCOL_MINIMAL.length);
	assert.ok(TEAM_ENTRY_MINIMAL.length <= 300, "minimal entry length " + TEAM_ENTRY_MINIMAL.length);
	// Compact text points at the built-in skill for the full procedure.
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("team-workflow"));
	assert.ok(TEAM_ENTRY_COMPACT.includes("team-workflow"));
	// Default profile resolves to compact.
	const frags = resolvePromptFragments({});
	assert.equal(frags.profile, "compact");
	assert.equal(frags.protocol, TEAM_PROTOCOL_COMPACT);
	assert.equal(frags.entry, TEAM_ENTRY_COMPACT);
	assert.equal(frags.context, TEAM_CONTEXT);
	assert.equal(frags.toolWorkers, "");
});

test("standard profile keeps the original v1 text; index re-exports unchanged", () => {
	const frags = resolvePromptFragments({ promptProfile: "standard" });
	assert.equal(frags.profile, "standard");
	assert.equal(frags.protocol, TEAM_PROTOCOL);
	assert.equal(frags.entry, TEAM_ENTRY_DIRECTIVE);
	assert.equal(frags.context, TEAM_CONTEXT);
	assert.equal(backend.TEAM_PROTOCOL, TEAM_PROTOCOL);
	assert.equal(backend.TEAM_ENTRY_DIRECTIVE, TEAM_ENTRY_DIRECTIVE);
	assert.equal(backend.TEAM_CONTEXT, TEAM_CONTEXT);
	assert.ok(TEAM_PROTOCOL.length > 900, "standard keeps the long v1 protocol");
	assert.equal(typeof backend.TEAM_WORKFLOW_SKILL, "object");
	assert.ok(backend.PROMPT_PROFILES.compact && backend.PROMPT_PROFILES.standard && backend.PROMPT_PROFILES.minimal && backend.PROMPT_PROFILES.custom);
});

test("resolvePromptFragments: profiles, fallbacks, overrides and 8000-char cap", () => {
	assert.deepEqual(Object.keys(PROMPT_PROFILES), ["compact", "standard", "minimal", "custom"]);
	assert.equal(normalizePromptProfile("standard"), "standard");
	assert.equal(normalizePromptProfile("NOPE"), "compact");
	assert.equal(normalizePromptProfile(undefined), "compact");
	const minimal = resolvePromptFragments({ promptProfile: "minimal" });
	assert.equal(minimal.protocol, TEAM_PROTOCOL_MINIMAL);
	assert.equal(minimal.entry, TEAM_ENTRY_MINIMAL);
	// Invalid profile falls back to compact.
	assert.equal(resolvePromptFragments({ promptProfile: "weird" }).profile, "compact");
	// Empty / whitespace / non-string overrides are ignored; non-empty ones win (any profile).
	const overridden = resolvePromptFragments({
		promptProfile: "standard",
		promptOverrides: { protocol: "  CUSTOM-P  ", entry: "", context: "   ", toolWorkers: "TW-OVERRIDE" }
	});
	assert.equal(overridden.protocol, "CUSTOM-P");
	assert.equal(overridden.entry, TEAM_ENTRY_DIRECTIVE);
	assert.equal(overridden.context, TEAM_CONTEXT);
	assert.equal(overridden.toolWorkers, "TW-OVERRIDE");
	// custom = compact base + overrides.
	const custom = resolvePromptFragments({ promptProfile: "custom", promptOverrides: { entry: "E" } });
	assert.equal(custom.protocol, TEAM_PROTOCOL_COMPACT);
	assert.equal(custom.entry, "E");
	// 8000-char cap.
	const long = "x".repeat(9000);
	assert.equal(normalizePromptOverride(long).length, 8000);
	assert.equal(resolvePromptFragments({ promptOverrides: { protocol: long } }).protocol.length, 8000);
	// Volatile refs (.get()) are unwrapped.
	const volatile = resolvePromptFragments({
		promptProfile: { get: () => "minimal" },
		promptOverrides: { get: () => ({ context: "V" }) }
	});
	assert.equal(volatile.profile, "minimal");
	assert.equal(volatile.context, "V");
	assert.equal(resolvePromptFragments({ promptOverrides: "bad" }).protocol, TEAM_PROTOCOL_COMPACT);
});

test("TEAM_WORKFLOW_SKILL is a loadable condensed skill (source string, <=1500 chars)", () => {
	assert.equal(TEAM_WORKFLOW_SKILL.name, "team-workflow");
	assert.ok(TEAM_WORKFLOW_SKILL.description.length > 0);
	assert.equal(TEAM_WORKFLOW_SKILL.source, "builtin:dsh-subagent-rolematrix");
	assert.ok(TEAM_WORKFLOW_SKILL.content.length <= 1500, "skill length " + TEAM_WORKFLOW_SKILL.content.length);
	for (const needle of ["M0", "M1", "M2", "team_role", "team_spawn", "team_review", "wait", "gate", "fan-out", "≤5", "500"]) {
		assert.ok(TEAM_WORKFLOW_SKILL.content.includes(needle), "skill missing " + needle);
	}
});

test("traits library: 18-24 unique traits with groups, labels, text and appliesTo", () => {
	assert.equal(TRAITS_ROUTE, "/dsh-subagent-rolematrix/traits");
	assert.ok(TRAIT_LIBRARY.length >= 18 && TRAIT_LIBRARY.length <= 24, "traits count " + TRAIT_LIBRARY.length);
	const ids = new Set();
	for (const trait of TRAIT_LIBRARY) {
		assert.equal(typeof trait.id, "string");
		assert.ok(trait.id.length > 0);
		assert.equal(ids.has(trait.id), false, "duplicate trait id " + trait.id);
		ids.add(trait.id);
		assert.ok(TRAIT_GROUPS.includes(trait.group), "unknown group " + trait.group);
		assert.ok(trait.label.length > 0 && trait.description.length > 0 && trait.text.length > 0);
		assert.ok(Array.isArray(trait.appliesTo) && trait.appliesTo.length > 0);
	}
	// Every declared group has at least one trait.
	assert.deepEqual([...TRAIT_GROUPS].sort(), [...new Set(TRAIT_LIBRARY.map((t) => t.group))].sort());
	assert.equal(new Set(TRAIT_GROUPS).size, TRAIT_GROUPS.length);
	const payload = traitsPayload();
	assert.equal(payload.ok, true);
	assert.deepEqual(payload.groups, [...TRAIT_GROUPS]);
	assert.equal(payload.traits.length, TRAIT_LIBRARY.length);
	assert.equal(backend.TRAITS_ROUTE, TRAITS_ROUTE);
	assert.equal(backend.TRAIT_LIBRARY, TRAIT_LIBRARY);
});

test("pruneCandidates idle threshold: unknown / below / above; target bypasses it", () => {
	const members = [
		{ name: "lead", role: "lead", phase: "active" },
		{ name: "old", role: "teammate", phase: "active", status: "idle" },
		{ name: "fresh", role: "teammate", phase: "active", status: "idle" },
		{ name: "unknown", role: "teammate", phase: "active", status: "idle" }
	];
	const tasks = [];
	const lifecycleOf = () => "once";
	const now = 1_000_000_000;
	const idleOf = (name) => ({ old: now - 40 * 60_000, fresh: now - 5 * 60_000, unknown: undefined }[name]);
	const minIdleMs = 30 * 60_000;

	const withThreshold = pruneCandidates({ members, tasks, lifecycleOf, idleOf, minIdleMs, now });
	assert.deepEqual(withThreshold.retirable, ["old"]);
	assert.deepEqual(withThreshold.skipped, [
		{ name: "fresh", reason: "未到挂机阈值" },
		{ name: "unknown", reason: "挂机时长未知" }
	]);

	// minIdleMs <= 0 disables the idle check entirely.
	const noThreshold = pruneCandidates({ members, tasks, lifecycleOf, idleOf, minIdleMs: 0, now });
	assert.deepEqual(noThreshold.retirable.sort(), ["fresh", "old", "unknown"]);
	assert.deepEqual(noThreshold.skipped, []);

	// Explicit target ignores the idle threshold (manual prune path).
	const targeted = pruneCandidates({ members, tasks, lifecycleOf, idleOf, minIdleMs, now, target: "fresh" });
	assert.deepEqual(targeted.retirable, ["fresh"]);
	assert.deepEqual(targeted.skipped, []);

	// Busy/tasked members keep their earlier skip reasons before the idle check.
	const busy = pruneCandidates({
		members: [members[0], { ...members[1], status: "running" }], tasks, lifecycleOf, idleOf, minIdleMs, now
	});
	assert.deepEqual(busy.skipped, [{ name: "old", reason: "忙碌中" }]);
});

test("normalizeAutoPruneConfig: defaults and invalid-value fallbacks", () => {
	assert.deepEqual(normalizeAutoPruneConfig({}), { autoPrune: true, idleMinutes: 30, intervalMinutes: 10 });
	assert.deepEqual(normalizeAutoPruneConfig({ autoPrune: false }), { autoPrune: false, idleMinutes: 30, intervalMinutes: 10 });
	assert.deepEqual(normalizeAutoPruneConfig({ autoPruneIdleMinutes: 0, autoPruneIntervalMinutes: 0 }), { autoPrune: true, idleMinutes: 0, intervalMinutes: 0 });
	assert.deepEqual(normalizeAutoPruneConfig({ autoPruneIdleMinutes: 1440, autoPruneIntervalMinutes: 240 }), { autoPrune: true, idleMinutes: 1440, intervalMinutes: 240 });
	assert.deepEqual(normalizeAutoPruneConfig({ autoPruneIdleMinutes: -5, autoPruneIntervalMinutes: 999 }), { autoPrune: true, idleMinutes: 30, intervalMinutes: 10 });
	assert.deepEqual(normalizeAutoPruneConfig({ autoPruneIdleMinutes: "abc", autoPruneIntervalMinutes: null }), { autoPrune: true, idleMinutes: 30, intervalMinutes: 10 });
	assert.deepEqual(normalizeAutoPruneConfig({ autoPruneIdleMinutes: 12.7, autoPruneIntervalMinutes: 3.9 }), { autoPrune: true, idleMinutes: 12, intervalMinutes: 3 });
	// Volatile refs are unwrapped.
	assert.deepEqual(
		normalizeAutoPruneConfig({ autoPrune: { get: () => false }, autoPruneIdleMinutes: { get: () => 45 }, autoPruneIntervalMinutes: { get: () => 5 } }),
		{ autoPrune: false, idleMinutes: 45, intervalMinutes: 5 }
	);
});

test("sessionLastActiveMs reads the session log mtime and returns undefined when absent", () => {
	const root = mkdtempSync(join(tmpdir(), "dsh-v2-session-"));
	try {
		const dir = join(root, "ws1", "session-sess-42");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, "session.v4.jsonl.zstd");
		writeFileSync(file, "x");
		const when = new Date("2026-12-01T00:00:00Z");
		utimesSync(file, when, when);
		const got = sessionLastActiveMs("sess-42", { root });
		assert.equal(typeof got, "number");
		assert.ok(Math.abs(got - when.getTime()) < 2000, "mtime ms " + got);
		// Bare id matches the session-<id> dir too.
		assert.equal(sessionLastActiveMs("session-sess-42", { root }), got);
		assert.equal(sessionLastActiveMs("missing", { root }), undefined);
		assert.equal(sessionLastActiveMs("", { root }), undefined);
		// Non-session files in the dir are ignored.
		writeFileSync(join(dir, "other.txt"), "y");
		assert.equal(sessionLastActiveMs("sess-42", { root }), got);
		assert.equal(sessionLastActiveMs("sess-42", { root: join(root, "nope") }), undefined);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("startAutoPruneTimer: interval, unref, lead filtering, minIdleMs and disposer", async () => {
	let config = { autoPrune: true, autoPruneIdleMinutes: 30, autoPruneIntervalMinutes: 5 };
	const leads = [{ id: "leadA" }, { id: "leadB" }];
	const membersOf = { leadA: [{ name: "lead", role: "lead" }, { name: "t1", role: "teammate", phase: "active" }], leadB: [{ name: "lead", role: "lead" }] };
	const pruneCalls = [];
	let intervalFn;
	let intervalMs;
	let unrefed = false;
	let cleared;
	const handle = { unref: () => { unrefed = true; } };
	const timer = startAutoPruneTimer({
		getConfig: () => config,
		getAgents: () => ({ list: () => leads }),
		teams: () => ({ listMembers: (agent) => membersOf[agent.id] ?? [] }),
		pruneGroup: (agent, target, options) => { pruneCalls.push({ agent, target, options }); },
		setIntervalFn: (fn, ms) => { intervalFn = fn; intervalMs = ms; return handle; },
		clearIntervalFn: (h) => { cleared = h; }
	});
	assert.equal(typeof timer, "function");
	assert.equal(intervalMs, 5 * 60_000);
	assert.equal(unrefed, true);
	// Tick: only leadA has teammates; minIdleMs = 30 min.
	await intervalFn();
	assert.equal(pruneCalls.length, 1);
	assert.equal(pruneCalls[0].agent.id, "leadA");
	assert.equal(pruneCalls[0].target, undefined);
	assert.equal(pruneCalls[0].options.minIdleMs, 30 * 60_000);
	// autoPrune=false → no prune even on tick.
	config = { ...config, autoPrune: false };
	await intervalFn();
	assert.equal(pruneCalls.length, 1);
	// autoPruneIdleMinutes=0 → minIdleMs 0 (no idle limit).
	config = { autoPrune: true, autoPruneIdleMinutes: 0, autoPruneIntervalMinutes: 5 };
	await intervalFn();
	assert.equal(pruneCalls.length, 2);
	assert.equal(pruneCalls[1].options.minIdleMs, 0);
	// Disposer clears the interval and is idempotent.
	timer();
	timer();
	assert.equal(cleared, handle);

	// intervalMinutes = 0 → no timer at all (only team_spawn full triggers auto-prune).
	let created = false;
	const none = startAutoPruneTimer({
		getConfig: () => ({ autoPrune: true, autoPruneIdleMinutes: 30, autoPruneIntervalMinutes: 0 }),
		setIntervalFn: () => { created = true; return handle; },
		clearIntervalFn: () => {}
	});
	assert.equal(created, false);
	assert.equal(typeof none, "function");
	none();
});

test("apply(): registers team-workflow skill + traits route + resolved prompt sections; disposer cleans up", async () => {
	const { mkdtempSync: mkd, rmSync: rm } = await import("node:fs");
	const dir = mkd(join(tmpdir(), "dsh-backend-v2-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const sections = [];
	const skills = [];
	const routes = new Map();
	const effects = [];
	const fake = {
		agentTeams: { listMembers: () => [], listTasks: () => [], spawnTeammate: async () => ({}), retireTeammate: async () => {} },
		skills: { list: async () => [], register: (skill) => { skills.push(skill); return () => {}; } },
		agents: { list: () => [] },
		systemPrompt: {
			getSectionOrder: () => 600, getContextOrder: () => 120,
			section: (section) => { sections.push(section); return () => {}; },
			context: (section) => { sections.push(section); return () => {}; }
		},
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
		backend.setSessionOn("lead-1", true);
		const config = { promptProfile: "compact", promptOverrides: { entry: "CUSTOM-ENTRY" }, roles: {} };
		backend.apply(ctx, config);
		assert.ok(skills.some((s) => s.name === "team-mcp-worker"));
		const workflow = skills.find((s) => s.name === "team-workflow");
		assert.ok(workflow, "team-workflow skill registered");
		assert.equal(workflow.content, TEAM_WORKFLOW_SKILL.content);
		assert.ok(routes.has(TRAITS_ROUTE), "traits route registered");
		// GET traits handler returns {ok, groups, traits}.
		let status = 0;
		let body = "";
		const res = { statusCode: 0, setHeader: () => {}, end: (chunk) => { body = chunk; } };
		await routes.get(TRAITS_ROUTE)({ method: "GET", url: TRAITS_ROUTE, socket: {} }, res);
		status = res.statusCode;
		const parsed = JSON.parse(body);
		assert.equal(status, 200);
		assert.equal(parsed.ok, true);
		assert.deepEqual(parsed.groups, [...TRAIT_GROUPS]);
		assert.equal(parsed.traits.length, TRAIT_LIBRARY.length);
		let methodStatus = 0;
		await routes.get(TRAITS_ROUTE)({ method: "POST", url: TRAITS_ROUTE, socket: {} }, { statusCode: 0, setHeader: () => {}, end: () => { methodStatus = 405; } });
		assert.equal(methodStatus, 405);
		// Prompt sections use the resolved fragments (compact protocol, override entry).
		const protocolSection = sections.find((s) => s.name === "team:roles-workflow");
		const contextSection = sections.find((s) => s.name === "team:mode");
		assert.ok(protocolSection && contextSection);
		assert.equal(protocolSection.text({ agent: { id: "lead-1" } }), TEAM_PROTOCOL_COMPACT);
		assert.equal(contextSection.text({ agent: { id: "lead-1" } }), TEAM_CONTEXT);
		// Entry directive helper honors the resolved override when passed.
		const entryText = backend.planTeamEntryDirective(
			{ step: 1, messages: [{ role: "user", source: { kind: "user" } }] },
			{ on: true, entry: resolvePromptFragments(config).entry }
		);
		assert.equal(entryText, "CUSTOM-ENTRY");
		// Old pure helper without entry keeps v1 default.
		assert.equal(
			backend.planTeamEntryDirective({ step: 1, messages: [{ role: "user", source: { kind: "user" } }] }, { on: true }),
			TEAM_ENTRY_DIRECTIVE
		);
		// Config schema new keys + defaults.
		const defaults = backend.Config({});
		assert.equal(defaults.promptProfile, "compact");
		assert.deepEqual(defaults.promptOverrides, {});
		assert.equal(defaults.autoPruneIdleMinutes, 30);
		assert.equal(defaults.autoPruneIntervalMinutes, 10);
		assert.equal(defaults.autoPrune, true);
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rm(dir, { recursive: true, force: true });
	}
});

test("team_spawn when full: autoPrune=false skips pruning; autoPrune=true prunes only members past the idle threshold", async () => {
	const { mkdtempSync: mkd, rmSync: rm } = await import("node:fs");
	const dir = mkd(join(tmpdir(), "dsh-backend-v2-spawn-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const oldAt = new Date(Date.now() - 60 * 60_000).toISOString();
	const freshAt = new Date().toISOString();
	const spawnMap = { "lead-1": { oldie: { roleId: "exec", at: oldAt }, fresh: { roleId: "exec", at: freshAt } } };
	writeFileSync(process.env.DSH_TEAM_SPAWNS_FILE, JSON.stringify(spawnMap));

	const run = async (config) => {
		const tools = new Map();
		const effects = [];
		const retired = [];
		const spawnCalls = [];
		let liveMembers = [
			{ name: "lead", role: "lead", phase: "active" },
			{ name: "oldie", id: "no-session-oldie", role: "teammate", phase: "active", status: "idle" },
			{ name: "fresh", id: "no-session-fresh", role: "teammate", phase: "active", status: "idle" }
		];
		const fake = {
			agentTeams: {
				membership: () => ({ role: "lead" }),
				listMembers: () => liveMembers,
				listTasks: () => [],
				spawnTeammate: async (_agent, request) => { spawnCalls.push(request); return { id: "new-sess", name: request.name, role: "teammate", phase: "active" }; },
				retireTeammate: async (_agent, name) => { retired.push(name); liveMembers = liveMembers.filter((m) => m.name !== name); }
			},
			agents: { list: () => [] },
			skills: { list: async () => [], register: () => () => {} },
			systemPrompt: { getSectionOrder: () => 600, getContextOrder: () => 120, section: () => () => {}, context: () => () => {} },
			webServer: { register: () => () => {} },
			settings: { configure: () => {} },
			llm: { listProviders: () => [], listModels: async () => [] }
		};
		const ctx = {
			fiber: {},
			tools: { register: (tool) => { tools.set(tool.name, tool); return () => {}; }, guard: () => () => {} },
			inject: (names, callback) => { const scoped = { get: (name) => fake[name] }; for (const name of names) scoped[name] = fake[name]; return callback(scoped); },
			on: () => {},
			effect: (fn) => { effects.push(fn); }
		};
		backend.setSessionOn("lead-1", true);
		backend.apply(ctx, {
			maxMembers: 2,
			roles: { exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, prompt: "p" } },
			...config
		});
		try {
			const result = await tools.get("team_spawn").execute({ role_id: "exec", name: "newbie", description: "d", prompt: "do" }, { agent: { id: "lead-1" } });
			return { result, retired, spawnCalls };
		} finally {
			for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		}
	};
	try {
		// autoPrune=false: at cap, no pruning, spawn refused.
		const off = await run({ autoPrune: false });
		assert.equal(off.result.ok, false);
		assert.deepEqual(off.retired, []);
		assert.equal(off.spawnCalls.length, 0);

		// autoPrune=true, idle limit 30min: oldie retired (spawnMap.at fallback), fresh skipped (idle too short).
		const on = await run({ autoPrune: true, autoPruneIdleMinutes: 30 });
		assert.equal(on.result.ok, true, JSON.stringify(on.result));
		assert.deepEqual(on.retired, ["oldie"]);
		assert.equal(on.spawnCalls.length, 1);

		// autoPruneIdleMinutes=0: no idle limit, first candidate (sorted once) retired.
		const noLimit = await run({ autoPrune: true, autoPruneIdleMinutes: 0 });
		assert.equal(noLimit.result.ok, true, JSON.stringify(noLimit.result));
		assert.equal(noLimit.retired.length, 1);
		assert.equal(noLimit.spawnCalls.length, 1);
	} finally {
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rm(dir, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------------------
// team_spawn action=dispatch (task-8)
// ---------------------------------------------------------------------------

/** Apply the plugin with a fake task board + team service, run fn(api), restore env. */
async function withDispatch({ teamOn = true, members: initialMembers = [], membershipRole = "lead", spawnImpl, claimFail = false, createFail = false, roles, config = {}, approval } = {}, fn) {
	const { mkdtempSync: mkd, rmSync: rm } = await import("node:fs");
	const dir = mkd(join(tmpdir(), "dsh-dispatch-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const effects = [];
	const spawnCalls = [];
	const taskCalls = [];
	const tasks = [];
	let nextTask = 1;
	let members = [{ name: "lead", role: "lead", phase: "active" }, ...initialMembers];
	const fake = {
		agentTeams: {
			membership: () => ({ role: membershipRole }),
			listMembers: () => members,
			listTasks: () => tasks.filter((t) => t.status !== "deleted"),
			createTask: async (_agent, request) => {
				taskCalls.push(["createTask", request]);
				if (createFail) throw new Error("task board full");
				const task = { id: "task-" + nextTask++, revision: 1, subject: request.subject, description: request.description, status: "pending", blockedBy: request.blockedBy ?? [], writeScopes: request.writeScopes ?? [] };
				tasks.push(task);
				return { ...task, ready: true };
			},
			updateTask: async (_agent, request) => {
				taskCalls.push(["updateTask", request]);
				const task = tasks.find((t) => t.id === request.taskId);
				if (!task) throw new Error("task not found");
				if (task.revision !== request.expectedRevision) throw new Error("stale revision");
				if (request.action === "claim") {
					if (claimFail) throw new Error("claim rejected");
					task.status = "in_progress";
					task.ownerId = "lead-1";
				} else if (request.action === "release") {
					if (task.status !== "in_progress") throw new Error("not in progress");
					task.status = "pending";
					delete task.ownerId;
				} else if (request.action === "delete") {
					task.status = "deleted";
				}
				task.revision += 1;
				return { ...task };
			},
			spawnTeammate: async (_agent, request) => {
				spawnCalls.push(request);
				if (spawnImpl) return await spawnImpl(request);
				const member = { id: "sess-" + request.name, name: request.name, role: "teammate", phase: "active" };
				members.push(member);
				return member;
			},
			retireTeammate: async (_agent, name) => { members = members.filter((m) => m.name !== name); }
		},
		agents: { list: () => [] },
		skills: { list: async () => [], register: () => () => {} },
		approval,
		systemPrompt: { getSectionOrder: () => 600, getContextOrder: () => 120, section: () => () => {}, context: () => () => {} },
		webServer: { register: () => () => {} },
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
	try {
		if (teamOn) backend.setSessionOn("lead-1", true);
		backend.apply(ctx, {
			roles: roles ?? {
				exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, prompt: "ROLE-PROMPT" },
				toolcard: { name: "Tool", kind: "tool", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, mcp: { serverName: "cakewalk" }, prompt: "TOOL-PROMPT" }
			},
			...config
		});
		const spawn = tools.get("team_spawn");
		assert.ok(spawn, "team_spawn tool registered");
		const dispatch = { execute: (args, exec) => spawn.execute({ action: "dispatch", ...args }, exec) };
		return await fn({ dispatch, tools, spawnCalls, taskCalls, tasks, members: () => members });
	} finally {
		for (const fn2 of effects) { try { const dispose = fn2(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rm(dir, { recursive: true, force: true });
	}
}

test("team_spawn action=dispatch: creates task, claims it, spawns and returns taskId/task/spawn result", async () => {
	await withDispatch({ teamOn: true, members: [{ name: "exec", role: "teammate", phase: "retired" }] }, async ({ dispatch, spawnCalls, taskCalls, tasks }) => {
		const result = await dispatch.execute({
			subject: "实现 X", description: "执行角色：exec\n改 a.js", role_id: "exec", prompt: "做 X",
			writeScopes: ["lib/a.js"], blockedBy: ["task-0"]
		}, { agent: { id: "lead-1" } });
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(result.taskId, "task-1");
		assert.equal(result.task.id, "task-1");
		assert.equal(result.task.status, "in_progress");
		assert.equal(result.task.subject, "实现 X");
		assert.deepEqual(result.task.writeScopes, ["lib/a.js"]);
		assert.deepEqual(result.task.blockedBy, ["task-0"]);
		// createTask then claim (updateTask) then spawn.
		assert.deepEqual(taskCalls.map((c) => c[0] + ":" + (c[1].action ?? "")), ["createTask:", "updateTask:claim"]);
		assert.deepEqual(taskCalls[0][1].writeScopes, ["lib/a.js"]);
		assert.deepEqual(taskCalls[0][1].blockedBy, ["task-0"]);
		assert.equal(taskCalls[1][1].expectedRevision, 1);
		assert.equal(spawnCalls.length, 1);
		assert.equal(spawnCalls[0].name, "exec-2", "auto name avoids the existing member name");
		assert.equal(spawnCalls[0].description, "实现 X");
		assert.equal(spawnCalls[0].prompt[0].text, "ROLE-PROMPT\n\n做 X");
		assert.equal(spawnCalls[0].context, "fresh");
		assert.deepEqual(result.member.name, "exec-2");
		assert.equal(result.sessionId, "sess-exec-2");
		assert.equal(tasks[0].ownerId, "lead-1");
		// Snake-case aliases are accepted too.
		const alias = await dispatch.execute({
			subject: "S2", description: "D2", role_id: "exec", prompt: "P2", name: "n2",
			write_scopes: ["x.js"], blocked_by: ["task-1"]
		}, { agent: { id: "lead-1" } });
		assert.equal(alias.ok, true, JSON.stringify(alias));
		assert.equal(alias.taskId, "task-2");
		assert.deepEqual(alias.task.writeScopes, ["x.js"]);
		assert.deepEqual(alias.task.blockedBy, ["task-1"]);
	});
});

test("team_spawn action=dispatch: lead-only, argument validation and per-card team switch (tool card exempt when off)", async () => {
	// Non-lead caller is rejected before touching the task board.
	await withDispatch({ membershipRole: "teammate" }, async ({ dispatch, taskCalls, spawnCalls }) => {
		const r = await dispatch.execute({ subject: "s", description: "d", role_id: "exec", prompt: "p" }, { agent: { id: "lead-1" } });
		assert.equal(r.ok, false);
		assert.match(r.error, /lead/);
		assert.equal(taskCalls.length, 0);
		assert.equal(spawnCalls.length, 0);
	});
	// Missing/invalid args: no task created, no spawn.
	await withDispatch({ teamOn: true }, async ({ dispatch, taskCalls }) => {
		for (const args of [
			{ subject: "s", description: "d", role_id: "", prompt: "p" },
			{ subject: "", description: "d", role_id: "exec", prompt: "p" },
			{ subject: "s", description: "  ", role_id: "exec", prompt: "p" },
			{ subject: "s", description: "d", role_id: "nope", prompt: "p" }
		]) {
			const r = await dispatch.execute(args, { agent: { id: "lead-1" } });
			assert.equal(r.ok, false, JSON.stringify(args));
			assert.equal(typeof r.error, "string");
		}
		assert.equal(taskCalls.length, 0);
	});
	// Team switch off: ordinary cards need one-shot approval;
	// rejected/cancelled/unavailable/never reject before creating a task or spawning.
	await withDispatch({ teamOn: false, approval: { request: async () => "rejected", effectivePolicy: () => "never" } }, async ({ dispatch, taskCalls, spawnCalls }) => {
		const denied = await dispatch.execute({ subject: "s", description: "d", role_id: "exec", prompt: "p" }, { agent: { id: "lead-1" } });
		assert.equal(denied.ok, false);
		assert.match(denied.error, /团队模式关闭：拉起子代理需要用户同意/);
		assert.match(denied.error, /审批结果：rejected/);
		assert.match(denied.error, /never/);
		assert.equal(taskCalls.length, 0);
		assert.equal(spawnCalls.length, 0);
	});
	const approvalCalls = [];
	await withDispatch({ teamOn: false, approval: { request: async (request) => { approvalCalls.push(request); return "allowed-once"; }, effectivePolicy: () => "ask" } }, async ({ dispatch, taskCalls, spawnCalls }) => {
		const tool = await dispatch.execute({ subject: "s", description: "d", role_id: "toolcard", prompt: "p" }, { agent: { id: "lead-1" } });
		assert.equal(tool.ok, true, JSON.stringify(tool));
		assert.equal(tool.taskId, "task-1");
		assert.equal(spawnCalls.length, 1);
		assert.equal(spawnCalls[0].agentPreset, "role-toolcard");
		assert.equal(approvalCalls.length, 0, "tool card dispatch must not request approval when team is off");
		assert.equal(taskCalls.length, 2);
		const plain = await dispatch.execute({ subject: "s2", description: "d2", role_id: "exec", prompt: "p2" }, { agent: { id: "lead-1" } });
		assert.equal(plain.ok, true, JSON.stringify(plain));
		assert.equal(approvalCalls.length, 1, "ordinary card still requests approval once per dispatch");
		assert.equal(approvalCalls[0].toolName, "team_spawn");
		assert.match(approvalCalls[0].reason, /exec/);
	});
});

test("team_spawn action=dispatch: spawn failure releases the claimed task; claim failure deletes it; create failure returns error", async () => {
	// Spawn throws → claimed task is released (pending, owner cleared), no exception escapes.
	await withDispatch({ teamOn: true, spawnImpl: async () => { throw new Error("spawn boom"); } }, async ({ dispatch, tasks, taskCalls }) => {
		const r = await dispatch.execute({ subject: "s", description: "d", role_id: "exec", prompt: "p" }, { agent: { id: "lead-1" } });
		assert.equal(r.ok, false);
		assert.equal(r.error, "spawn boom");
		assert.equal(r.taskId, "task-1");
		assert.equal(r.released, true);
		assert.equal(tasks[0].status, "pending");
		assert.equal(tasks[0].ownerId, undefined);
		assert.equal(tasks[0].revision, 3);
		assert.deepEqual(taskCalls.map((c) => c[0] + ":" + (c[1].action ?? "")), ["createTask:", "updateTask:claim", "updateTask:release"]);
	});

	// Claim fails → the unclaimed pending task is deleted best-effort.
	await withDispatch({ teamOn: true, claimFail: true }, async ({ dispatch, tasks, spawnCalls, taskCalls }) => {
		const r = await dispatch.execute({ subject: "s", description: "d", role_id: "exec", prompt: "p" }, { agent: { id: "lead-1" } });
		assert.equal(r.ok, false);
		assert.match(r.error, /认领任务失败/);
		assert.equal(r.taskId, "task-1");
		assert.equal(r.released, true);
		assert.equal(tasks[0].status, "deleted");
		assert.equal(spawnCalls.length, 0);
		assert.deepEqual(taskCalls.map((c) => c[0] + ":" + (c[1].action ?? "")), ["createTask:", "updateTask:claim", "updateTask:delete"]);
	});

	// createTask fails → error, no claim, no spawn.
	await withDispatch({ teamOn: true, createFail: true }, async ({ dispatch, spawnCalls, taskCalls }) => {
		const r = await dispatch.execute({ subject: "s", description: "d", role_id: "exec", prompt: "p" }, { agent: { id: "lead-1" } });
		assert.equal(r.ok, false);
		assert.match(r.error, /创建任务失败/);
		assert.equal(spawnCalls.length, 0);
		assert.equal(taskCalls.length, 1);
	});

	// Team spawn limit reached (maxMembers=1, another active member) → spawn fails and task is released.
	await withDispatch({
		teamOn: true,
		config: { maxMembers: 1, autoPrune: false },
		members: [{ name: "busy", id: "sess-busy", role: "teammate", phase: "active", status: "idle" }]
	}, async ({ dispatch, tasks, spawnCalls }) => {
		const r = await dispatch.execute({ subject: "s", description: "d", role_id: "exec", prompt: "p", name: "w1" }, { agent: { id: "lead-1" } });
		assert.equal(r.ok, false);
		assert.match(r.error, /成员数已达上限/);
		assert.equal(r.released, true);
		assert.equal(tasks[0].status, "pending");
		assert.equal(tasks[0].ownerId, undefined);
		assert.equal(spawnCalls.length, 0);
	});
});
