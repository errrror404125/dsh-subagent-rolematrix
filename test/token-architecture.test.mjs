import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";
import {
	TEAM_WORKFLOW_SKILL, TEAM_PROTOCOL_COMPACT, TEAM_ENTRY_COMPACT, TEAM_PROTOCOL_MINIMAL, TEAM_ENTRY_MINIMAL,
	TEAM_PROTOCOL, TEAM_ENTRY_DIRECTIVE, TEAM_CONTEXT, TEAM_CONTEXT_MINIMAL, resolvePromptFragments
} from "../lib/prompt-profiles.mjs";
import { TEAM_MCP_WORKER_SKILL } from "../lib/tool-cards.mjs";

// Legacy names are assembled from parts so this test file itself stays grep-clean.
const LEGACY_NAMES = ["roles_list", "role_get", "role_suggest", "mode_status", "review_verdict", "visual_plan", "hard_mode", "fallback_plan", "diagnose", "mode_global", "prune", "dispatch"].map((suffix) => "team_" + suffix);
const LEGACY_PATTERN = new RegExp(LEGACY_NAMES.join("|") + "\\b");

const ROLES = {
	exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "执行者说明", prompt: "EXEC-PROMPT", tags: { implementation: 4 } },
	critic: { name: "Critic", enabled: true, provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high", maxTokens: 8000, description: "评审者说明", prompt: "CRITIC-PROMPT", tags: { review: 5 } }
};
const TOOL_ROLES = {
	...ROLES,
	toolcard: { name: "Tool", kind: "tool", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "MCP 工具卡", mcp: { serverName: "cakewalk" } }
};

async function withPlugin(options, fn) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-token-arch-"));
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
	const effects = [];
	const pruned = [];
	const spawned = [];
	const taskCalls = [];
	const tasks = [];
	let members = [{ name: "lead", id: "lead-1", role: "lead", phase: "active", status: "inactive" }, ...(options.members ?? [])];
	const fake = {
		agentTeams: {
			membership: () => ({ role: options.membershipRole ?? "lead", root: { id: "lead-1" } }),
			listMembers: () => members,
			listTasks: () => tasks,
			spawnTeammate: async (_agent, request) => {
				spawned.push(request);
				const row = { id: "sess-" + request.name, name: request.name, role: "teammate", phase: "active", status: "inactive" };
				members.push(row);
				return row;
			},
			retireTeammate: async (_agent, name) => { pruned.push(name); members = members.filter((m) => m.name !== name); },
			createTask: async (_agent, request) => {
				taskCalls.push(["createTask", request]);
				const task = { id: "task-" + (tasks.length + 1), revision: 1, subject: request.subject, description: request.description, status: "pending", blockedBy: request.blockedBy ?? [], writeScopes: request.writeScopes ?? [] };
				tasks.push(task);
				return { ...task, ready: true };
			},
			updateTask: async (_agent, request) => {
				taskCalls.push(["updateTask", request]);
				const task = tasks.find((t) => t.id === request.taskId);
				if (!task) throw new Error("task not found");
				if (request.action === "claim") { task.status = "in_progress"; task.ownerId = "lead-1"; }
				else if (request.action === "release") { task.status = "pending"; delete task.ownerId; }
				else if (request.action === "delete") task.status = "deleted";
				task.revision += 1;
				return { ...task };
			}
		},
		agents: { list: () => [] },
		skills: { list: async () => [], register: (skill) => { skills.push(skill); return () => {}; } },
		systemPrompt: {
			getSectionOrder: () => 600, getContextOrder: () => 120,
			section: (section) => { sections.push(section); return () => {}; },
			context: (section) => { sections.push(section); return () => {}; }
		},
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
		if (options.teamOn !== false) backend.setSessionOn("lead-1", true);
		backend.apply(ctx, {
			roles: options.roles ?? ROLES,
			promptProfile: options.promptProfile ?? "compact",
			promptOverrides: options.promptOverrides ?? {},
			...(options.config ?? {})
		});
		return await fn({
			dir, tools, sections, skills, ctx, spawned, pruned, taskCalls, tasks,
			members: () => members
		});
	} finally {
		for (const fn2 of effects) { try { const dispose = fn2(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

const source = readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
function actionExecute(name, deps, args, exec = {}) {
	const part = source.slice(source.indexOf('name: "' + name + '"'));
	const body = part.slice(part.indexOf("async execute("), part.indexOf("\n\t};"));
	return vm.runInNewContext("({" + body + "})", deps).execute(args, exec);
}

test("registers exactly the 5 converged plugin tools; legacy names are gone; skill sources are strings", async () => {
	await withPlugin({}, async ({ tools, skills }) => {
		assert.deepEqual([...tools.keys()].sort(), ["team_comm", "team_review", "team_role", "team_spawn", "team_task"]);
		for (const legacy of LEGACY_NAMES) assert.equal(tools.has(legacy), false, legacy + " must not be registered");
		const role = tools.get("team_role");
		const spawn = tools.get("team_spawn");
		const review = tools.get("team_review");
		assert.deepEqual(Array.from(role.parameters.properties.action.enum), ["list", "get", "suggest", "status", "mode"]);
		assert.deepEqual(Array.from(spawn.parameters.properties.action.enum), ["spawn", "dispatch", "prune", "wait"]);
		assert.deepEqual(Array.from(review.parameters.properties.action.enum), ["verdict", "visual", "hard", "fallback", "diagnose"]);
		assert.deepEqual(Array.from(role.parameters.required), ["action"]);
		assert.deepEqual(Array.from(review.parameters.required), ["action"]);
		assert.equal(spawn.parameters.required, undefined, "team_spawn action is optional (default spawn)");
		for (const tool of tools.values()) {
			assert.ok(tool.description.length <= 220, tool.name + " description length " + tool.description.length);
			assert.equal(tool.parameters.additionalProperties, false);
		}
		assert.ok(skills.length >= 2);
		for (const skill of skills) {
			assert.equal(typeof skill.source, "string", skill.name + " source");
			assert.ok(skill.source.length > 0);
			assert.equal(typeof skill.content, "string");
		}
		const workflow = skills.find((s) => s.name === "team-workflow");
		assert.equal(typeof workflow.source, "string");
		assert.ok(workflow.content.length <= 1600);
	});
});

test("team_role action routing: validation, compact list vs full get, suggest/status/mode", async () => {
	await withPlugin({}, async ({ tools, dir }) => {
		const role = tools.get("team_role");
		const exec = { agent: { id: "lead-1" } };
		assert.equal((await role.execute({ action: "nope" }, exec)).ok, false);
		assert.equal((await role.execute({}, exec)).ok, false);

		const list = await role.execute({ action: "list" }, exec);
		assert.equal(list.ok, true);
		assert.equal(list.count, 2);
		for (const card of list.roles) {
			assert.ok(card.id && card.name && card.provider && card.model && card.reasoningEffort);
			assert.equal("prompt" in card, false, "compact list must not include prompt");
			assert.equal("description" in card, false, "compact list must not include description");
		}
		const full = await role.execute({ action: "list", full: true }, exec);
		assert.equal(full.roles.find((r) => r.id === "exec").prompt, "EXEC-PROMPT");
		assert.equal(full.roles.find((r) => r.id === "exec").description, "执行者说明");
		const withPrompt = await role.execute({ action: "list", includePrompt: true }, exec);
		assert.equal(withPrompt.roles.find((r) => r.id === "critic").prompt, "CRITIC-PROMPT");

		const got = await role.execute({ action: "get", id: "exec" }, exec);
		assert.equal(got.ok, true);
		assert.equal(got.role.prompt, "EXEC-PROMPT");
		assert.equal(got.role.description, "执行者说明");
		assert.equal((await role.execute({ action: "get", id: "ghost" }, exec)).ok, false);

		const suggest = await role.execute({ action: "suggest", tags: { implementation: 5 }, top: 1 }, exec);
		assert.equal(suggest.ok, true);
		assert.equal(suggest.best.id, "exec");

		const status = await role.execute({ action: "status" }, exec);
		assert.equal(status.ok, true);
		assert.equal(status.roleCount, 2);
		assert.equal(status.enabled, true);

		const mode = await role.execute({ action: "mode", enabled: false }, exec);
		assert.equal(mode.ok, true);
		assert.equal(mode.defaultEnabled, false);
		assert.ok(mode.file.startsWith(dir));
		const readOnly = await role.execute({ action: "mode" }, exec);
		assert.equal(readOnly.defaultEnabled, false);
	});
});

test("team_spawn routing: default spawn, dispatch, prune and unknown action validation", async () => {
	await withPlugin({ members: [{ name: "idle1", id: "sess-idle1", role: "teammate", phase: "active", status: "inactive" }] }, async ({ tools, spawned, pruned, taskCalls }) => {
		const spawn = tools.get("team_spawn");
		const exec = { agent: { id: "lead-1" } };
		assert.equal((await spawn.execute({ action: "nope" }, exec)).ok, false);

		// No action = spawn (legacy call shape stays compatible).
		const r1 = await spawn.execute({ role_id: "exec", name: "w1", description: "d", prompt: "do" }, exec);
		assert.equal(r1.ok, true, JSON.stringify(r1));
		assert.equal(r1.role_id, "exec");
		assert.equal(r1.target, "w1");
		assert.equal(r1.sessionId, "sess-w1");
		assert.equal(r1.member.name, "w1");
		assert.equal("prompt" in r1.member, false, "member view is slimmed down");
		assert.equal(spawned.length, 1);

		const r2 = await spawn.execute({ action: "spawn", role_id: "exec", name: "w2", description: "d", prompt: "do2" }, exec);
		assert.equal(r2.ok, true, JSON.stringify(r2));
		assert.equal(r2.sessionId, "sess-w2");

		const r3 = await spawn.execute({
			action: "dispatch", subject: "S", description: "执行角色：exec\n改 a.js", role_id: "exec", prompt: "p", writeScopes: ["a.js"], blockedBy: ["task-0"]
		}, exec);
		assert.equal(r3.ok, true, JSON.stringify(r3));
		assert.equal(r3.taskId, "task-1");
		assert.equal(r3.task.status, "in_progress");
		assert.equal(r3.task.subject, "S");
		assert.deepEqual(Array.from(r3.task.writeScopes), ["a.js"]);
		assert.deepEqual(Array.from(r3.task.blockedBy), ["task-0"]);
		assert.equal(r3.sessionId, "sess-exec");
		assert.deepEqual(taskCalls.map((c) => c[0] + ":" + (c[1].action ?? "")), ["createTask:", "updateTask:claim"]);

		const r4 = await spawn.execute({ action: "prune", target: "idle1" }, exec);
		assert.equal(r4.ok, true, JSON.stringify(r4));
		assert.deepEqual(Array.from(r4.retired), ["idle1"]);
		assert.deepEqual(pruned, ["idle1"]);
	});
});

test("team_spawn wait: immediate completion, target completion, timeout and abort", async () => {
	// v6: waitAction resolves agentTeams through teamsService() (inject-first, guarded ctx fallback).
	const baseDeps = (teams, clock) => ({ ctx: { agentTeams: teams }, teamsService: () => teams, Date: { now: () => clock.now } });

	// Immediate completion: no running/provisioning teammate (idle active-phase members do not block).
	{
		const clock = { now: 1000 };
		let waitCalls = 0;
		const members = [
			{ name: "lead", role: "lead", phase: "active", status: "running" },
			{ name: "w1", role: "teammate", phase: "active", status: "inactive" }
		];
		const teams = { listMembers: () => members, waitForChange: async () => { waitCalls += 1; return { timedOut: true }; } };
		const r = await actionExecute("team_spawn/wait", baseDeps(teams, clock), { timeout_ms: 60000 }, { agent: {} });
		assert.equal(r.ok, true);
		assert.equal(r.timedOut, false);
		assert.equal(r.waitedMs, 0);
		assert.equal(r.activeCount, 0);
		assert.deepEqual(Array.from(r.members), []);
		assert.equal(waitCalls, 0, "no wait needed when nobody is active");
	}

	// Target becomes inactive after one waitForChange; another member is still running.
	{
		const clock = { now: 0 };
		let waitCalls = 0;
		const members = [
			{ name: "lead", role: "lead", phase: "active", status: "running" },
			{ name: "w1", role: "teammate", phase: "active", status: "running" },
			{ name: "w2", role: "teammate", phase: "active", status: "running" }
		];
		const teams = {
			listMembers: () => members,
			waitForChange: async (_agent, timeoutMs, signal) => {
				waitCalls += 1;
				assert.equal(timeoutMs, 30000);
				assert.equal(signal, undefined);
				members[2].status = "inactive";
				clock.now += 1500;
				return { timedOut: false };
			}
		};
		const r = await actionExecute("team_spawn/wait", baseDeps(teams, clock), { target: "w2", timeout_ms: 30000 }, { agent: {} });
		assert.equal(r.ok, true);
		assert.equal(r.timedOut, false);
		assert.equal(r.target, "w2");
		assert.equal(r.waitedMs, 1500);
		assert.equal(r.activeCount, 1);
		assert.equal(r.members.length, 1);
		assert.deepEqual(Object.keys(r.members[0]).sort(), ["name", "phase", "status"]);
		assert.equal(waitCalls, 1);
	}

	// Timeout: one waitForChange consumes the whole budget, then timedOut=true.
	{
		const clock = { now: 0 };
		let waitCalls = 0;
		const members = [
			{ name: "lead", role: "lead", phase: "active", status: "inactive" },
			{ name: "w1", role: "teammate", phase: "active", status: "running" }
		];
		const teams = {
			listMembers: () => members,
			waitForChange: async (_agent, timeoutMs) => {
				waitCalls += 1;
				assert.ok(timeoutMs >= 10000 && timeoutMs <= 3600000);
				clock.now += timeoutMs;
				return { timedOut: true };
			}
		};
		const r = await actionExecute("team_spawn/wait", baseDeps(teams, clock), { timeout_ms: 20000 }, { agent: {} });
		assert.equal(r.ok, true);
		assert.equal(r.timedOut, true);
		assert.equal(r.waitedMs, 20000);
		assert.equal(r.activeCount, 1);
		assert.equal(waitCalls, 1);
	}

	// Default timeout is 300000 (v6); out-of-range values are clamped to 10000..3600000.
	{
		const clock = { now: 0 };
		const heard = [];
		const members = [{ name: "w1", role: "teammate", phase: "active", status: "running" }];
		const teams = { listMembers: () => members, waitForChange: async (_agent, timeoutMs) => { heard.push(timeoutMs); clock.now += timeoutMs; return { timedOut: true }; } };
		await actionExecute("team_spawn/wait", baseDeps(teams, clock), {}, { agent: {} });
		await actionExecute("team_spawn/wait", baseDeps(teams, clock), { timeout_ms: 5 }, { agent: {} });
		await actionExecute("team_spawn/wait", baseDeps(teams, clock), { timeout_ms: 99999999 }, { agent: {} });
		assert.deepEqual(heard, [300000, 10000, 3600000]);
	}

	// Already-aborted signal returns without waiting.
	{
		const clock = { now: 0 };
		const controller = new AbortController();
		controller.abort();
		let waitCalls = 0;
		const teams = { listMembers: () => [{ name: "w1", role: "teammate", phase: "active", status: "running" }], waitForChange: async () => { waitCalls += 1; return { timedOut: true }; } };
		const r = await actionExecute("team_spawn/wait", baseDeps(teams, clock), { timeout_ms: 10000 }, { agent: {}, signal: controller.signal });
		assert.equal(r.ok, false);
		assert.equal(r.aborted, true);
		assert.equal(waitCalls, 0, "aborted signal must not call waitForChange");
	}

	// Abort during waitForChange surfaces as aborted, not a generic error.
	{
		const clock = { now: 0 };
		const controller = new AbortController();
		const teams = {
			listMembers: () => [{ name: "w1", role: "teammate", phase: "active", status: "running" }],
			waitForChange: async () => { controller.abort(); throw new Error("wait_agent aborted"); }
		};
		const r = await actionExecute("team_spawn/wait", baseDeps(teams, clock), { timeout_ms: 10000 }, { agent: {}, signal: controller.signal });
		assert.equal(r.ok, false);
		assert.equal(r.aborted, true);
	}
});

test("team_review routing: gate=auto verdict writes ledger without reviewer/findings; other actions route", async () => {
	await withPlugin({}, async ({ tools, dir }) => {
		const review = tools.get("team_review");
		const lead = { agent: { id: "lead-1" } };
		assert.equal((await review.execute({ action: "nope" }, lead)).ok, false);
		assert.equal((await review.execute({}, lead)).ok, false);

		const auto = await review.execute({ action: "verdict", taskId: "tsk-auto", verdict: "pass", gate: "auto", acceptance: { tests: "157 pass" } }, lead);
		assert.equal(auto.ok, true, JSON.stringify(auto));
		assert.equal(auto.verdict, "pass");
		assert.equal(auto.action, "accept");
		assert.equal(auto.gate, "auto");
		assert.ok(auto.fallback == null);
		const ledger = backend.reviewLedgerPath("tsk-auto");
		assert.ok(ledger.startsWith(dir), "ledger must live under the temp home: " + ledger);
		assert.equal(existsSync(ledger), true, "gate=auto must still write the review ledger");
		const row = JSON.parse(readFileSync(ledger, "utf8").trim().split("\n").pop());
		assert.equal(row.reviewer, "acceptance-gate");
		assert.equal(row.gate, "auto");
		assert.equal(row.verdict, "pass");
		assert.deepEqual(row.acceptance, { tests: "157 pass" });
		assert.deepEqual(row.findings, []);

		// String acceptance is stored verbatim too.
		const auto2 = await review.execute({ action: "verdict", taskId: "tsk-auto2", verdict: "pass", gate: "auto", reviewer: "acceptance-gate", acceptance: "npm test => 157 pass" }, lead);
		assert.equal(auto2.ok, true, JSON.stringify(auto2));
		const row2 = JSON.parse(readFileSync(backend.reviewLedgerPath("tsk-auto2"), "utf8").trim().split("\n").pop());
		assert.equal(row2.acceptance, "npm test => 157 pass");

		// Default gate=llm keeps the strict rules: needs_revision without findings is refused, nothing written.
		const strict = await review.execute({ action: "verdict", taskId: "tsk-llm", reviewer: "critic", executedBy: "exec", verdict: "needs_revision" }, lead);
		assert.equal(strict.ok, false);
		assert.match(strict.error, /needs_revision/);
		assert.equal(existsSync(backend.reviewLedgerPath("tsk-llm")), false);
		const passed = await review.execute({ action: "verdict", taskId: "tsk-llm", reviewer: "critic", executedBy: "exec", verdict: "pass" }, lead);
		assert.equal(passed.ok, true, JSON.stringify(passed));
		assert.equal(passed.gate, "llm");

		// visual / hard / fallback / diagnose route through the same tool.
		const visual = await review.execute({ action: "visual", taskId: "tsk-v" }, lead);
		assert.equal(visual.ok, true);
		assert.equal(visual.tier, "V1");
		assert.equal(visual.blocked, true, "no visual-capable role in this fixture");
		const hardStatus = await review.execute({ action: "hard", hard_action: "status", taskId: "tsk-h" }, lead);
		assert.equal(hardStatus.ok, true, JSON.stringify(hardStatus));
		assert.equal(hardStatus.written, false);
		const hardEnter = await review.execute({ action: "hard", hard_action: "enter", taskId: "tsk-h", mode: "HARD_SOLO" }, lead);
		assert.equal(hardEnter.ok, true, JSON.stringify(hardEnter));
		assert.equal(hardEnter.written, true);
		assert.equal(hardEnter.mode, "HARD_SOLO");
		const fallback = await review.execute({ action: "fallback", taskId: "tsk-f", executedBy: "exec" }, lead);
		assert.equal(fallback.ok, true, JSON.stringify(fallback));
		assert.equal(typeof fallback.blocked, "boolean");
		assert.ok(fallback.fallback == null ? fallback.blocked === true : typeof fallback.fallback.roleId === "string");
		const diagnose = await review.execute({ action: "diagnose", sessionId: "no-such-session" }, lead);
		assert.equal(diagnose.ok, false);
		assert.match(diagnose.error, /找不到会话记录/);
	});
});

test("system prompt injection: child sessions get empty protocol/roster/context; lead gets non-empty", async () => {
	await withPlugin({ roles: TOOL_ROLES }, async ({ sections }) => {
		backend.setSessionOn("child-1", true); // even with the child's own switch on, child injection stays empty
		const proto = sections.find((s) => s.name === "team:roles-workflow");
		const roster = sections.find((s) => s.name === "team:tool-workers");
		const mode = sections.find((s) => s.name === "team:mode");
		assert.ok(proto && roster && mode);
		const lead = { agent: { id: "lead-1" } };
		const child = { agent: { id: "child-1", session: { header: { id: "child-1", parentSession: "lead-1" } } } };
		const nested = { agent: { id: "sub-1", session: { header: { id: "sub-1", delegationDepth: 2 } } } };
		for (const ctx of [child, nested]) {
			assert.equal(proto.text(ctx), "", "child protocol must be empty");
			assert.equal(roster.text(ctx), "", "child roster must be empty");
			assert.equal(mode.text(ctx), "", "child context must be empty");
		}
		assert.equal(proto.text(lead), TEAM_PROTOCOL_COMPACT);
		assert.ok(roster.text(lead).includes("team_spawn"), "lead sees the tool-worker roster");
		assert.equal(mode.text(lead), TEAM_CONTEXT);
	});
});

test("system prompt injection: team switch off keeps lead protocol/context empty but roster behavior intact", async () => {
	await withPlugin({ roles: TOOL_ROLES, teamOn: false }, async ({ sections }) => {
		const proto = sections.find((s) => s.name === "team:roles-workflow");
		const roster = sections.find((s) => s.name === "team:tool-workers");
		const mode = sections.find((s) => s.name === "team:mode");
		const lead = { agent: { id: "lead-1" } };
		const child = { agent: { id: "child-1", session: { header: { id: "child-1", parentSession: "lead-1" } } } };
		assert.equal(proto.text(lead), "");
		assert.equal(mode.text(lead), "");
		assert.ok(roster.text(lead).includes("toolcard"), "tool-worker roster stays available to the lead even when the switch is off");
		assert.ok(roster.text(lead).includes("team_spawn"));
		assert.equal(roster.text(child), "");
	});
});

test("prompt fragments and skills: budgets, M0/M1/M2 + parallel/wait/gate content, no legacy tool names", () => {
	assert.ok(TEAM_PROTOCOL_COMPACT.length <= 900, "compact protocol length " + TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_COMPACT.length <= 450, "compact entry length " + TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_PROTOCOL_MINIMAL.length <= 600 && TEAM_PROTOCOL_MINIMAL.length < TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_MINIMAL.length <= 300 && TEAM_ENTRY_MINIMAL.length < TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_PROTOCOL_MINIMAL.length <= 600);
	assert.ok(TEAM_WORKFLOW_SKILL.content.length <= 1500, "skill length " + TEAM_WORKFLOW_SKILL.content.length);

	const allTexts = {
		protocol: TEAM_PROTOCOL, entry: TEAM_ENTRY_DIRECTIVE, context: TEAM_CONTEXT,
		compactProtocol: TEAM_PROTOCOL_COMPACT, compactEntry: TEAM_ENTRY_COMPACT,
		minimalProtocol: TEAM_PROTOCOL_MINIMAL, minimalEntry: TEAM_ENTRY_MINIMAL, minimalContext: TEAM_CONTEXT_MINIMAL,
		workflowSkill: TEAM_WORKFLOW_SKILL.content, mcpSkill: TEAM_MCP_WORKER_SKILL.content
	};
	for (const [name, text] of Object.entries(allTexts)) {
		assert.doesNotMatch(text, LEGACY_PATTERN, name + " still mentions a legacy tool name");
	}
	for (const name of ["protocol", "entry", "compactProtocol", "compactEntry", "minimalProtocol", "minimalEntry", "workflowSkill"]) {
		const text = allTexts[name];
		for (const needle of ["M0", "M1", "M2", "team_role", "team_spawn", "team_review"]) {
			assert.ok(text.includes(needle), name + " missing " + needle);
		}
	}
	// M0 is the default: simple tasks are done by the lead, no mandatory delegation wording.
	for (const name of ["protocol", "entry", "compactProtocol", "compactEntry", "minimalProtocol", "minimalEntry"]) {
		assert.ok(allTexts[name].includes("M0"), name + " missing M0");
	}
	assert.ok(!TEAM_PROTOCOL.includes("实现类任务必须"), "mandatory delegation wording must be gone");
	assert.ok(!TEAM_ENTRY_DIRECTIVE.includes("实现类任务必须"));
	assert.ok(!TEAM_CONTEXT.includes("先用"), "context must not force delegation first");
	// Parallel fan-out / wait / gate guidance.
	for (const name of ["protocol", "entry", "compactProtocol", "workflowSkill"]) {
		assert.ok(allTexts[name].includes("wait"), name + " missing wait guidance");
		assert.ok(allTexts[name].includes("并行") || allTexts[name].includes("fan-out"), name + " missing parallel guidance");
	}
	for (const name of ["protocol", "entry", "compactProtocol", "compactEntry", "minimalProtocol", "workflowSkill"]) {
		assert.ok(allTexts[name].includes("gate"), name + " missing gate guidance");
	}
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("fan-out"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("gate:\\\"auto\\\"") || TEAM_WORKFLOW_SKILL.content.includes("gate:\"auto\""));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("≤5") && TEAM_WORKFLOW_SKILL.content.includes("500"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("acceptance-gate"));
	// Compact prompt no longer forces loading the skill.
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("按需"));
	assert.ok(TEAM_ENTRY_COMPACT.includes("skill team-workflow"));
	assert.equal(typeof TEAM_WORKFLOW_SKILL.source, "string");
	assert.ok(TEAM_WORKFLOW_SKILL.source.length > 0);
	assert.equal(typeof TEAM_MCP_WORKER_SKILL.source, "string");
	assert.ok(TEAM_MCP_WORKER_SKILL.source.length > 0);
	// Team switch off hard constraint still mentions the closed-switch rule.
	assert.match(backend.TEAM_OFF_DIRECTIVE, /硬约束/);
	assert.match(backend.TEAM_OFF_DIRECTIVE, /团队模式已关闭/);
	const frags = resolvePromptFragments({});
	assert.equal(frags.protocol, TEAM_PROTOCOL_COMPACT);
	assert.equal(frags.entry, TEAM_ENTRY_COMPACT);
});
