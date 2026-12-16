import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";
import {
	ROLE_TOOL_GLOBAL_MAP, DEFAULT_TOOL_WORKER_TOOLS, roleIdFromPreset, resolveChildRoleId,
	globalToolAllowlist, intersectAllowlist, restrictChildAgent
} from "../lib/tool-scope.mjs";
import { lintBrief, estimateTokens, BRIEF_MAX_CHARS } from "../lib/brief-lint.mjs";
import { extractPlanSlice, loadPlanSlice, composeSpawnPrompt, PLAN_SLICE_MAX_CHARS } from "../lib/plan-slice.mjs";
import { TEAM_WORKER_DIRECTIVE, TEAM_WORKFLOW_SKILL, TEAM_PROTOCOL_COMPACT, TEAM_ENTRY_COMPACT } from "../lib/prompt-profiles.mjs";
import { TEAM_MCP_WORKER_SKILL, buildToolWorkerPersona } from "../lib/tool-cards.mjs";

const ROLES = {
	exec: {
		name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000,
		description: "执行者说明", prompt: "EXEC-PROMPT", tags: { implementation: 4 },
		tools: { read: true, readImage: true, write: true, edit: true, applyPatch: true, search: true, pwsh: true, bash: true }
	},
	plain: { name: "Plain", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "无 tools 的普通卡", prompt: "PLAIN-PROMPT", tags: { research: 3 } },
	toolcard: { name: "Tool", kind: "tool", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "MCP 工具卡", mcp: { serverName: "cakewalk" } },
	critic: { name: "Critic", enabled: true, provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high", maxTokens: 8000, description: "评审", prompt: "CRITIC-PROMPT", tags: { review: 5 } }
};

const ALL_GLOBALS = new Set([
	"read", "read_image", "write", "edit", "apply_patch", "glob", "grep", "pwsh", "bash",
	"team_role", "team_spawn", "team_review", "team_task_create", "team_task_update", "spawn_teammate", "send_message",
	"wait_agent", "interrupt_agent", "subagent", "subagent_fork", "web_search", "web_fetch", "job_output", "job_kill",
	"ask_user", "skill", "present", "todo", "schedule", "workflow", "working_directory", "read_image_x"
]);

async function withPlugin(options, fn) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-v5-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const sections = [];
	const effects = [];
	const onListeners = new Map();
	const spawned = [];
	const taskCalls = [];
	const tasks = [];
	const warnings = [];
	const prevWarn = console.warn;
	console.warn = (...args) => { warnings.push(args.join(" ")); };
	const members = [{ name: "lead", id: "lead-1", role: "lead", phase: "active", status: "inactive" }];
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
			retireTeammate: async () => {},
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
		skills: { list: async () => [], register: () => () => {} },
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
		on: (name, handler) => {
			if (!onListeners.has(name)) onListeners.set(name, []);
			onListeners.get(name).push(handler);
		},
		effect: (fn2) => { effects.push(fn2); }
	};
	const emit = (name, payload) => {
		for (const handler of onListeners.get(name) ?? []) handler(payload);
	};
	try {
		backend.setSessionOn("lead-1", true);
		backend.apply(ctx, {
			roles: options.roles ?? ROLES,
			promptProfile: "compact",
			promptOverrides: {},
			...(options.config ?? {})
		});
		return await fn({ dir, tools, sections, ctx, emit, spawned, taskCalls, tasks, warnings, members });
	} finally {
		console.warn = prevWarn;
		for (const fn2 of effects) { try { const dispose = fn2(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

function makeAgent({ preset, parentSession = "lead-1", toolNames = ALL_GLOBALS, restrictImpl } = {}) {
	const calls = [];
	const agent = {
		id: "child-" + Math.random().toString(36).slice(2, 8),
		ctx: {
			tools: {
				view: () => ({ restrictableNames: new Set(toolNames) }),
				restrict: (filter) => {
					calls.push(filter);
					if (typeof restrictImpl === "function") return restrictImpl(filter);
					return () => {};
				}
			}
		},
		session: { header: { id: "child-x", parentSession, ...(preset === undefined ? {} : { agentPreset: preset }) } }
	};
	return { agent, calls };
}

// ---------------------------------------------------------------------------
// 1. tool-scope pure helpers + agent/created restriction
// ---------------------------------------------------------------------------

test("tool-scope: role tools map to global tools; defaults and non-trimmed cards", () => {
	assert.deepEqual(globalToolAllowlist(ROLES.exec), ["read", "read_image", "write", "edit", "apply_patch", "glob", "grep", "pwsh", "bash"]);
	assert.deepEqual(globalToolAllowlist(ROLES.toolcard), ["read", "write", "glob", "grep", "pwsh"]);
	assert.equal(globalToolAllowlist(ROLES.plain), null);
	assert.deepEqual(globalToolAllowlist({ tools: {} }), []);
	assert.deepEqual(globalToolAllowlist({ kind: "tool", tools: { read: true, cakewalk: true, matlab: true } }), ["read"]);
	for (const names of Object.values(ROLE_TOOL_GLOBAL_MAP)) assert.equal(names.includes("run_code"), false);
	assert.equal(DEFAULT_TOOL_WORKER_TOOLS.edit, undefined);
	assert.equal(roleIdFromPreset("role-exec"), "exec");
	assert.equal(roleIdFromPreset("standard"), null);
	assert.equal(roleIdFromPreset("role-"), null);
	assert.deepEqual(intersectAllowlist(["read", "pwsh", "missing"], new Set(["read", "pwsh", "team_spawn"])), ["read", "pwsh"]);
});

test("tool-scope: resolveChildRoleId prefers header.agentPreset then composed preset", () => {
	const headerAgent = makeAgent({ preset: "role-exec" }).agent;
	assert.equal(resolveChildRoleId(headerAgent, () => "role-critic"), "exec");
	const composedAgent = makeAgent({ }).agent;
	composedAgent.ctx = { ...composedAgent.ctx };
	assert.equal(resolveChildRoleId(composedAgent, (target) => (target === composedAgent ? "role-critic" : undefined)), "critic");
	assert.equal(resolveChildRoleId({ ...composedAgent, ctx: undefined }, () => { throw new Error("boom"); }), null);
});

test("tool-scope: restrictChildAgent intersects known names, applies once, and fails open", () => {
	const { agent, calls } = makeAgent({ preset: "role-exec" });
	const applied = new WeakSet();
	const warns = [];
	const res = restrictChildAgent(agent, { isChild: true, roles: ROLES, applied, warn: (m) => warns.push(m) });
	assert.equal(res.applied, true);
	assert.deepEqual(calls, [{ allow: ["read", "read_image", "write", "edit", "apply_patch", "glob", "grep", "pwsh", "bash"] }]);
	assert.deepEqual(warns, []);
	// Child no longer sees team_*/spawn_teammate/web/jobs: they are not in the allowlist.
	for (const bad of ["team_role", "team_spawn", "team_review", "team_task_create", "spawn_teammate", "send_message", "workflow", "job_output"]) {
		assert.equal(calls[0].allow.includes(bad), false, bad + " must not be allowed");
	}
	assert.equal(calls[0].allow.length <= 9, true);
	const again = restrictChildAgent(agent, { isChild: true, roles: ROLES, applied });
	assert.equal(again.applied, false);
	assert.equal(again.reason, "already-applied");
	assert.equal(calls.length, 1, "restrict applied exactly once per agent");

	// role without tools -> no restriction; tool card without tools -> default set; disabled -> no-op.
	const plain = makeAgent({ preset: "role-plain" });
	assert.equal(restrictChildAgent(plain.agent, { isChild: true, roles: ROLES, applied }).applied, false);
	assert.equal(plain.calls.length, 0);
	const toolcard = makeAgent({ preset: "role-toolcard" });
	assert.equal(restrictChildAgent(toolcard.agent, { isChild: true, roles: ROLES, applied }).applied, true);
	assert.deepEqual(toolcard.calls[0].allow, ["read", "write", "glob", "grep", "pwsh"]);
	const disabled = makeAgent({ preset: "role-exec" });
	assert.equal(restrictChildAgent(disabled.agent, { isChild: true, roles: ROLES, applied, enabled: false }).reason, "disabled");
	assert.equal(disabled.calls.length, 0);
	// root (not a child) never restricted.
	const root = makeAgent({ preset: "role-exec", parentSession: "" });
	root.agent.session.header.delegationDepth = 0;
	assert.equal(restrictChildAgent(root.agent, { isChild: false, roles: ROLES, applied }).applied, false);
	assert.equal(root.calls.length, 0);
});

test("tool-scope: unknown allowlist names are dropped; restrict failures warn and fail open", () => {
	const { agent, calls } = makeAgent({ preset: "role-exec", toolNames: new Set(["read", "pwsh", "team_spawn"]) });
	const res = restrictChildAgent(agent, { isChild: true, roles: ROLES, applied: new WeakSet() });
	assert.equal(res.applied, true);
	assert.deepEqual(calls[0].allow, ["read", "pwsh"], "unknown globals are intersected out");

	const failing = makeAgent({ preset: "role-exec", restrictImpl: () => { throw new Error("restrict exploded"); } });
	const warns = [];
	const failed = restrictChildAgent(failing.agent, { isChild: true, roles: ROLES, applied: new WeakSet(), warn: (m) => warns.push(m) });
	assert.equal(failed.applied, false);
	assert.equal(failed.reason, "error");
	assert.match(failed.error, /restrict exploded/);
	assert.ok(warns.some((w) => w.includes("fail-open")));
});

test("apply(): agent/created restricts child role agents, ignores lead/plain roles, respects Config default true", async () => {
	await withPlugin({}, async ({ emit, warnings }) => {
		const execChild = makeAgent({ preset: "role-exec" });
		emit("agent/created", { agent: execChild.agent, source: "fresh" });
		assert.equal(execChild.calls.length, 1, "child with role-exec gets restricted on agent/created");
		assert.equal(execChild.calls[0].allow.includes("team_spawn"), false);
		assert.equal(execChild.calls[0].allow.includes("read"), true);
		// same agent announced again -> only once.
		emit("agent/created", { agent: execChild.agent, source: "fresh" });
		assert.equal(execChild.calls.length, 1);

		// Role id via composed preset when the header has no agentPreset.
		const composed = makeAgent({ preset: undefined });
		emit("agent/created", { agent: composed.agent, source: "fresh" });
		// no preset available in this mock (agentPresets not injected) -> no restrict, no throw.
		assert.equal(composed.calls.length, 0);

		// role card without tools -> not restricted.
		const plain = makeAgent({ preset: "role-plain" });
		emit("agent/created", { agent: plain.agent, source: "fresh" });
		assert.equal(plain.calls.length, 0);

		// lead (root) -> not restricted even if it carries a role preset.
		const lead = makeAgent({ preset: "role-exec", parentSession: "" });
		lead.agent.session.header.delegationDepth = 0;
		emit("agent/created", { agent: lead.agent, source: "fresh" });
		assert.equal(lead.calls.length, 0);

		// restrict failure inside the event must not throw (fail-open) and must warn.
		const broken = makeAgent({ preset: "role-exec", restrictImpl: () => { throw new Error("nope"); } });
		assert.doesNotThrow(() => emit("agent/created", { agent: broken.agent, source: "fresh" }));
		assert.ok(warnings.some((w) => w.includes("restrictChildTools") && w.includes("nope")));
	});
	assert.equal(backend.Config({}).restrictChildTools, true);
});

test("apply(): restrictChildTools=false disables child restriction", async () => {
	await withPlugin({ config: { restrictChildTools: false } }, async ({ emit }) => {
		const child = makeAgent({ preset: "role-exec" });
		emit("agent/created", { agent: child.agent, source: "fresh" });
		assert.equal(child.calls.length, 0);
	});
});

// ---------------------------------------------------------------------------
// 2. worker directive
// ---------------------------------------------------------------------------

test("TEAM_WORKER_DIRECTIVE is static, <=320 chars and covers dedupe/read-only-target/verify/receipt", () => {
	assert.ok(TEAM_WORKER_DIRECTIVE.length <= 320, "directive length " + TEAM_WORKER_DIRECTIVE.length);
	for (const needle of ["已读", "目标段", "不重复", "writeScope", "验收", "JSON", "report"]) {
		assert.ok(TEAM_WORKER_DIRECTIVE.includes(needle), "directive missing " + needle);
	}
	assert.equal(backend.TEAM_WORKER_DIRECTIVE, TEAM_WORKER_DIRECTIVE);
});

test("system prompt: team:worker-directive is injected for child sessions only", async () => {
	await withPlugin({}, async ({ sections }) => {
		const worker = sections.find((s) => s.name === "team:worker-directive");
		assert.ok(worker, "worker directive section must be registered");
		const protocol = sections.find((s) => s.name === "team:roles-workflow");
		const child = { agent: { id: "child-1", session: { header: { id: "child-1", parentSession: "lead-1" } } } };
		const lead = { agent: { id: "lead-1" } };
		assert.equal(worker.text(child), TEAM_WORKER_DIRECTIVE);
		assert.equal(worker.text(lead), "");
		assert.equal(protocol.text(child), "", "child still gets no lead protocol");
	});
});

// ---------------------------------------------------------------------------
// 3. brief lint
// ---------------------------------------------------------------------------

test("lintBrief: codes, chars/estTokens, never truncates", () => {
	const good = "目标：实现 X。writeScope：lib/a.mjs。验收：node --test test/a.test.mjs 期望全绿。已知：上一轮 hash=abc，已读 lib/a.mjs。";
	const clean = lintBrief(good);
	assert.deepEqual(clean.warnings, []);
	assert.equal(clean.chars, good.length);
	assert.ok(clean.estTokens > 0);
	assert.equal(estimateTokens("abcd"), 1);
	assert.equal(estimateTokens("中文"), 2);

	const empty = lintBrief("");
	assert.deepEqual(empty.warnings.sort(), ["missing_acceptance", "missing_context_packet", "missing_write_scope"]);

	const long = "目标 " + "x".repeat(BRIEF_MAX_CHARS);
	const tooLong = lintBrief(long);
	assert.ok(tooLong.warnings.includes("brief_too_long"));
	assert.equal(tooLong.chars, long.length, "lint never truncates");
	const atLimit = lintBrief("x".repeat(BRIEF_MAX_CHARS));
	assert.equal(atLimit.warnings.includes("brief_too_long"), false);
});

// ---------------------------------------------------------------------------
// 4. plan slice
// ---------------------------------------------------------------------------

const PLAN = [
	"# 实施计划",
	"",
	"## 1. 概览",
	"总览内容",
	"",
	"## 2. 实现",
	"实现主内容",
	"### 2.1 细节",
	"细节内容",
	"",
	"## 3. 实现细节",
	"不应该被选中的同名前缀节",
	"",
	"## 4. 验收",
	"验收内容",
	"# 附录",
	"附录内容"
].join("\n");

test("extractPlanSlice: exact preferred over substring, handles leading #, stops at same/higher heading", () => {
	const exact = extractPlanSlice(PLAN, "实现");
	assert.ok(exact.startsWith("## 2. 实现"));
	assert.ok(exact.includes("### 2.1 细节"));
	assert.ok(exact.includes("细节内容"));
	assert.ok(exact.endsWith("细节内容"), "stops before the next same-level heading");
	assert.equal(exact.includes("不应该被选中"), false);

	const withHash = extractPlanSlice(PLAN, "## 4. 验收");
	assert.ok(withHash.startsWith("## 4. 验收"));
	assert.ok(withHash.includes("验收内容"));
	assert.equal(withHash.includes("附录内容"), false, "stops at a higher-level heading");

	const bySubstring = extractPlanSlice(PLAN, "实现细节");
	assert.ok(bySubstring.startsWith("## 3. 实现细节"));

	const appendix = extractPlanSlice(PLAN, "附录");
	assert.ok(appendix.includes("附录内容"));
	assert.throws(() => extractPlanSlice(PLAN, "不存在的节"), /找不到标题节/);
	assert.throws(() => extractPlanSlice(PLAN, ""), /不能为空/);
	assert.throws(() => extractPlanSlice("# 只有标题\n内容", "缺失"), /找不到标题节/);
});

test("extractPlanSlice: ignores # lines inside fenced code blocks (backtick and tilde, length-aware)", () => {
	const md = [
		"# P",
		"## 2. 实现",
		"```bash",
		"# setup env",
		"node --test test/a.test.mjs",
		"```",
		"still in section",
		"~~~sh",
		"# tilde comment",
		"~~~",
		"## 3. 验收",
		"验收内容"
	].join("\n");
	const s = extractPlanSlice(md, "实现");
	assert.ok(s.startsWith("## 2. 实现"));
	assert.ok(s.includes("# setup env"), "backtick fence comment line kept");
	assert.ok(s.includes("node --test test/a.test.mjs"), "acceptance line inside fence kept");
	assert.ok(s.includes("still in section"), "content after closed backtick fence kept");
	assert.ok(s.includes("# tilde comment"), "tilde fence comment line kept");
	assert.ok(s.endsWith("~~~"), "stops before the next same-level heading after the tilde fence");
	assert.equal(s.includes("验收内容"), false);

	// A longer opening fence is not closed by a shorter run of the same character.
	const nested = ["## X", "````md", "```", "# inside", "````", "after", "## Y", "y"].join("\n");
	const n = extractPlanSlice(nested, "X");
	assert.ok(n.includes("# inside"));
	assert.ok(n.includes("```"));
	assert.ok(n.includes("after"));
	assert.equal(n.includes("y"), false);
	// A fence inside the section that never closes swallows later headings (no silent early cut).
	const unclosed = ["## X", "```", "# not a heading", "## Y", "tail"].join("\n");
	const u = extractPlanSlice(unclosed, "X");
	assert.ok(u.includes("## Y"));
	assert.ok(u.includes("tail"));
});

test("loadPlanSlice: reads file, caps at 8000 chars, reports sha256 prefix + truncated", () => {
	const dir = mkdtempSync(join(tmpdir(), "dsh-plan-"));
	try {
		const file = join(dir, "plan.md");
		writeFileSync(file, PLAN, "utf8");
		const slice = loadPlanSlice(file, "实现");
		assert.equal(slice.path, file);
		assert.equal(slice.section, "实现");
		assert.equal(slice.chars, slice.text.length);
		assert.match(slice.sha256, /^[0-9a-f]{12}$/);
		assert.equal(slice.truncated, false);

		const big = "# P\n\n## 大节\n" + "长".repeat(PLAN_SLICE_MAX_CHARS + 500);
		writeFileSync(file, big, "utf8");
		const capped = loadPlanSlice(file, "大节");
		assert.equal(capped.truncated, true);
		assert.equal(capped.chars, PLAN_SLICE_MAX_CHARS);
		assert.equal(capped.text.length, PLAN_SLICE_MAX_CHARS);

		assert.throws(() => loadPlanSlice(join(dir, "missing.md"), "实现"), /读取 plan 文件失败/);
		assert.throws(() => loadPlanSlice(file, "不存在"), /找不到标题节/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("composeSpawnPrompt: appends slice with header and returns metadata without the text", () => {
	const slice = { text: "## 2. 实现\n实现内容", path: "D:/x/plan.md", section: "实现", chars: 19, sha256: "abcdef123456", truncated: false };
	const out = composeSpawnPrompt("BASE PROMPT", slice);
	assert.equal(out.prompt, "BASE PROMPT\n\n[Plan slice plan.md#实现 sha256:abcdef123456]\n## 2. 实现\n实现内容");
	assert.deepEqual(out.plan, { path: "D:/x/plan.md", section: "实现", chars: 19, sha256: "abcdef123456", truncated: false });
	assert.equal("text" in out.plan, false);
	assert.deepEqual(composeSpawnPrompt("BASE", null), { prompt: "BASE", plan: null });
});

// ---------------------------------------------------------------------------
// 5. team_spawn: brief + plan slice integration
// ---------------------------------------------------------------------------

const GOOD_BRIEF = "目标：改 lib/a.js。writeScope：lib/a.js（只改此文件）。验收：node --test test/a.test.mjs 期望 pass。已知：hash=abc；已读 lib/a.js。";

test("team_spawn schema exposes plan_path/plan_section and docs mention gate=self", async () => {
	await withPlugin({}, async ({ tools }) => {
		const spawn = tools.get("team_spawn");
		const props = spawn.parameters.properties;
		assert.equal(props.plan_path.type, "string");
		assert.equal(props.plan_section.type, "string");
		const review = tools.get("team_review");
		assert.deepEqual(Array.from(review.parameters.properties.gate.enum), ["llm", "auto", "self"]);
		assert.match(review.parameters.properties.gate.description, /self/);
		assert.match(review.parameters.properties.reviewer.description, /self-review/);
		assert.ok(review.description.length <= 220, "review description length " + review.description.length);
		assert.ok(spawn.description.length <= 220, "spawn description length " + spawn.description.length);
	});
});

test("team_spawn spawn: brief metadata returned, role prompt + task prompt combined, original fields kept", async () => {
	await withPlugin({}, async ({ tools, spawned }) => {
		const spawn = tools.get("team_spawn");
		const exec = { agent: { id: "lead-1" } };
		const r = await spawn.execute({ action: "spawn", role_id: "exec", name: "w1", prompt: GOOD_BRIEF }, exec);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(r.role_id, "exec");
		assert.equal(r.target, "w1");
		assert.ok(r.brief);
		assert.equal(r.brief.chars, GOOD_BRIEF.length);
		assert.ok(r.brief.estTokens > 0);
		assert.deepEqual(r.brief.warnings, []);
		assert.equal("prompt" in r.brief, false, "brief metadata must not echo the prompt text");
		assert.equal("plan" in r, false, "no plan metadata when no plan args");
		assert.equal(spawned.length, 1);
		assert.equal(spawned[0].prompt[0].text, "EXEC-PROMPT\n\n" + GOOD_BRIEF);
		assert.equal(spawned[0].agentPreset, "role-exec");

		const bad = await spawn.execute({ action: "spawn", role_id: "exec", name: "w2", prompt: "随便写写" }, exec);
		assert.equal(bad.ok, true);
		assert.ok(bad.brief.warnings.includes("missing_acceptance"));
		assert.ok(bad.brief.warnings.includes("missing_write_scope"));
		assert.ok(bad.brief.warnings.includes("missing_context_packet"));
	});
});

test("team_spawn plan args: pair validation and missing file/section fail with zero side effects", async () => {
	await withPlugin({}, async ({ tools, spawned, emit }) => {
		const spawn = tools.get("team_spawn");
		const exec = { agent: { id: "lead-1" } };
		const pair = await spawn.execute({ action: "spawn", role_id: "exec", name: "w1", prompt: GOOD_BRIEF, plan_path: "x.md" }, exec);
		assert.equal(pair.ok, false);
		assert.match(pair.error, /成对/);
		assert.equal(spawned.length, 0);

		const noFile = await spawn.execute({ action: "spawn", role_id: "exec", name: "w1", prompt: GOOD_BRIEF, plan_path: "Z:/no/such/plan.md", plan_section: "实现" }, exec);
		assert.equal(noFile.ok, false);
		assert.match(noFile.error, /读取 plan 文件失败/);
		assert.equal(spawned.length, 0);
		emit("agent/created", { agent: { id: "noop" } });
	});
});

test("team_spawn spawn/dispatch with plan slice: only the chosen section is injected, metadata returned", async () => {
	await withPlugin({}, async ({ tools, dir, spawned, tasks }) => {
		const file = join(dir, "PLAN.md");
		writeFileSync(file, PLAN, "utf8");
		const spawn = tools.get("team_spawn");
		const exec = { agent: { id: "lead-1" } };

		const r = await spawn.execute({ action: "spawn", role_id: "exec", name: "w1", prompt: GOOD_BRIEF, plan_path: file, plan_section: "实现" }, exec);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.ok(r.plan);
		assert.equal(r.plan.path, file);
		assert.equal(r.plan.section, "实现");
		assert.equal(r.plan.truncated, false);
		assert.match(r.plan.sha256, /^[0-9a-f]{12}$/);
		assert.equal("text" in r.plan, false, "plan metadata must not include the full text");
		assert.equal(spawned.length, 1);
		const injected = spawned[0].prompt[0].text;
		assert.ok(injected.includes("[Plan slice PLAN.md#实现 sha256:" + r.plan.sha256 + "]"));
		assert.ok(injected.includes("实现主内容"));
		assert.equal(injected.includes("不应该被选中"), false, "other sections are not injected");
		assert.equal(injected.includes("验收内容"), false);
		assert.ok(injected.startsWith("EXEC-PROMPT\n\n" + GOOD_BRIEF + "\n\n[Plan slice "));
		assert.equal(r.brief.chars, GOOD_BRIEF.length, "brief lint covers the lead's brief, not the plan slice");

		// dispatch with a bad plan pair: no task may be created.
		const callsBefore = tasks.length;
		const badDispatch = await spawn.execute({ action: "dispatch", role_id: "exec", subject: "S", description: "D", prompt: GOOD_BRIEF, plan_section: "实现" }, exec);
		assert.equal(badDispatch.ok, false);
		assert.match(badDispatch.error, /成对/);
		assert.equal(tasks.length, callsBefore, "no task created on bad plan args");
		assert.equal(spawned.length, 1, "no spawn attempted on bad plan args");

		// dispatch with a valid plan: task + spawn, brief + plan metadata kept.
		const d = await spawn.execute({ action: "dispatch", role_id: "exec", subject: "S", description: "D", prompt: GOOD_BRIEF, plan_path: file, plan_section: "验收" }, exec);
		assert.equal(d.ok, true, JSON.stringify(d));
		assert.ok(d.taskId);
		assert.ok(d.brief && typeof d.brief.chars === "number");
		assert.equal(d.plan.section, "验收");
		assert.equal(spawned[1].prompt[0].text.includes("验收内容"), true);
		assert.equal(spawned[1].prompt[0].text.includes("实现主内容"), false);
	});
});

// ---------------------------------------------------------------------------
// 6. gate=self
// ---------------------------------------------------------------------------

test("team_review gate=self: defaults reviewer self-review, skips identity/executedBy checks, writes ledger", async () => {
	await withPlugin({}, async ({ tools }) => {
		const review = tools.get("team_review");
		const lead = { agent: { id: "lead-1" } };
		const r = await review.execute({ action: "verdict", taskId: "tsk-self", verdict: "pass", gate: "self", acceptance: { tests: "164 pass" } }, lead);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(r.gate, "self");
		assert.equal(r.verdict, "pass");
		assert.equal(r.action, "accept");
		const ledger = backend.reviewLedgerPath("tsk-self");
		const row = JSON.parse(readFileSync(ledger, "utf8").trim().split("\n").pop());
		assert.equal(row.gate, "self");
		assert.equal(row.reviewer, "self-review");
		assert.equal(row.verdict, "pass");
		assert.deepEqual(row.acceptance, { tests: "164 pass" });
		assert.deepEqual(row.findings, []);

		// self needs_revision without findings is accepted (same laxness as auto) and still recorded.
		const nr = await review.execute({ action: "verdict", taskId: "tsk-self-nr", verdict: "needs_revision", gate: "self" }, lead);
		assert.equal(nr.ok, true, JSON.stringify(nr));
		assert.equal(nr.gate, "self");
		const rowN = JSON.parse(readFileSync(backend.reviewLedgerPath("tsk-self-nr"), "utf8").trim().split("\n").pop());
		assert.equal(rowN.gate, "self");
		assert.equal(rowN.verdict, "needs_revision");

		// Unfixed SEV1 pass is still rejected.
		const blocking = await review.execute({
			action: "verdict", taskId: "tsk-self-sev", verdict: "pass", gate: "self",
			findings: [{ severity: "SEV1", file: "a.js", line: 1, issue: "boom" }]
		}, lead);
		assert.equal(blocking.ok, false);
		assert.match(blocking.error, /SEV1\/SEV2/);

		// Existing llm rules unchanged: self-review + missing findings still refused.
		const strict = await review.execute({ action: "verdict", taskId: "tsk-llm-self", reviewer: "exec", executedBy: "exec", verdict: "pass" }, lead);
		assert.equal(strict.ok, false);
		assert.match(strict.error, /独立 reviewer/);
		const strictNr = await review.execute({ action: "verdict", taskId: "tsk-llm-nr", reviewer: "critic", executedBy: "exec", verdict: "needs_revision" }, lead);
		assert.equal(strictNr.ok, false);
		assert.match(strictNr.error, /needs_revision/);
	});
});

test("team_review gate=self: teammate caller with default reviewer passes without executedBy", async () => {
	await withPlugin({ membershipRole: "teammate" }, async ({ tools }) => {
		const review = tools.get("team_review");
		const child = { agent: { id: "child-1", session: { header: { id: "child-1", parentSession: "lead-1" } } } };
		const r = await review.execute({ action: "verdict", taskId: "tsk-self-child", verdict: "pass", gate: "self", acceptance: "verify ok" }, child);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(r.gate, "self");
		const row = JSON.parse(readFileSync(backend.reviewLedgerPath("tsk-self-child"), "utf8").trim().split("\n").pop());
		assert.equal(row.reviewer, "self-review");
		assert.equal(row.executedBy, "");
		assert.equal(row.gate, "self");
	});
});

// ---------------------------------------------------------------------------
// 7. prompt/skill/tool-card light updates
// ---------------------------------------------------------------------------

test("prompts: v5 gate:self / brief<=1600 / plan slice guidance within compact budgets", () => {
	assert.ok(TEAM_PROTOCOL_COMPACT.length <= 900, "compact protocol length " + TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_COMPACT.length <= 450, "compact entry length " + TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_WORKFLOW_SKILL.content.length <= 1500, "skill length " + TEAM_WORKFLOW_SKILL.content.length);
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("self"));
	assert.ok(TEAM_ENTRY_COMPACT.includes("self"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("1600"));
	assert.ok(TEAM_PROTOCOL_COMPACT.includes("plan_path"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("gate:\"self\"") || TEAM_WORKFLOW_SKILL.content.includes("self"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("self-review"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("1600"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("plan_path"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("上下文包"));
	assert.ok(TEAM_WORKFLOW_SKILL.content.includes("不重读全 plan"));
	const persona = buildToolWorkerPersona(ROLES.toolcard, { skillNames: ["team-mcp-worker"], mcpMissing: false });
	assert.match(persona, /不重读已读文件/);
	assert.match(persona, /writeScope/);
	assert.match(TEAM_MCP_WORKER_SKILL.content, /不重读全文/);
	assert.match(TEAM_MCP_WORKER_SKILL.content, /writeScope/);
});
