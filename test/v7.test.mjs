import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";
import {
	TEAM_PROTOCOL_COMPACT, TEAM_ENTRY_COMPACT, TEAM_PROTOCOL_MINIMAL, TEAM_ENTRY_MINIMAL, TEAM_WORKFLOW_SKILL
} from "../lib/prompt-profiles.mjs";

const ROLES = {
	exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "执行者", prompt: "EXEC-PROMPT", tags: { implementation: 4 } },
	critic: { name: "Critic", enabled: true, provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high", maxTokens: 8000, description: "评审", prompt: "CRITIC-PROMPT", tags: { review: 5 } }
};

/**
 * v7 harness: separate section/context registries, inject-guarded ctx.agentTeams
 * getter that throws (helpers.services.agentTeams must win), mock task board.
 */
async function withHost(fn, options = {}) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-v7-"));
	const envKeys = ["DSH_TEAM_ROLES_FILE", "DSH_TEAM_SPAWNS_FILE", "DSH_TEAM_MCP_OFFLOAD_FILE", "USERPROFILE", "HOME"];
	const prevEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
	process.env.USERPROFILE = dir;
	process.env.HOME = dir;
	process.env.DSH_TEAM_ROLES_FILE = join(dir, "roles.json");
	process.env.DSH_TEAM_SPAWNS_FILE = join(dir, "spawns.json");
	process.env.DSH_TEAM_MCP_OFFLOAD_FILE = join(dir, "offload.json");
	const tools = new Map();
	const sections = [];
	const contexts = [];
	const effects = [];
	let teamsGetterCalls = 0;
	const members = options.members ?? [
		{ id: "lead-1", name: "lead", role: "lead", phase: "active", status: "running", description: "lead desc", systemPrompt: "x".repeat(500), history: [1, 2, 3] },
		{ id: "sess-w1", name: "w1", target: "w1", role: "teammate", phase: "active", status: "running", description: "worker one", prompt: "p".repeat(800) },
		{ id: "sess-w2", name: "w2", role: "teammate", phase: "active", status: "inactive" }
	];
	const state = {
		tasks: [],
		seq: 0,
		failSend: false,
		failCreate: false,
		calls: { send: [], interrupt: [], create: [], get: [], update: [], spawn: [], list: 0 }
	};
	const fakeTeams = {
		membership: (agent) => (agent?.id === "member-1" ? { role: "teammate", root: { id: "lead-1" } } : { role: options.role ?? "lead", root: { id: "lead-1" } }),
		listMembers: () => members,
		spawnTeammate: async (_agent, request) => {
			state.calls.spawn.push(request);
			return { id: "sess-" + (request?.name ?? "new"), name: request?.name ?? "new", role: "teammate", phase: "active" };
		},
		retireTeammate: async () => {},
		sendMessage: async (agent, request) => {
			if (state.failSend) throw new Error("send exploded");
			state.calls.send.push({ agent, request });
			return { id: "msg-1" };
		},
		interrupt: (agent, target) => {
			state.calls.interrupt.push({ agent, target });
			return { previousStatus: "running" };
		},
		createTask: async (agent, request) => {
			if (state.failCreate) throw new Error("create exploded");
			state.calls.create.push({ agent, request });
			const task = {
				id: "task-" + (++state.seq), revision: 1, subject: request.subject, description: request.description,
				status: "pending", blockedBy: request.blockedBy ?? [], writeScopes: request.writeScopes ?? [],
				ready: true, writeScopeWarnings: []
			};
			state.tasks.push(task);
			return { ...task };
		},
		getTask: (agent, id) => {
			state.calls.get.push({ agent, id });
			const task = state.tasks.find((row) => row.id === id);
			if (!task) throw new Error('team task "' + id + '" not found');
			return { ...task };
		},
		listTasks: () => {
			state.calls.list += 1;
			return state.tasks.map((row) => ({ ...row }));
		},
		updateTask: async (agent, request) => {
			state.calls.update.push({ agent, request });
			const task = state.tasks.find((row) => row.id === request.taskId);
			if (!task) throw new Error('team task "' + request.taskId + '" not found');
			if (task.revision !== request.expectedRevision) throw new Error('stale team task "' + task.id + '" revision ' + request.expectedRevision + "; current revision is " + task.revision);
			switch (request.action) {
				case "claim": task.status = "in_progress"; task.ownerName = agent?.id; break;
				case "release": task.status = "pending"; delete task.ownerName; break;
				case "edit":
					if (request.subject !== undefined) task.subject = request.subject;
					if (request.description !== undefined) task.description = request.description;
					if (request.writeScopes !== undefined) task.writeScopes = request.writeScopes;
					break;
				case "set_dependencies": task.blockedBy = request.blockedBy; break;
				case "complete": task.status = "completed"; break;
				case "reopen": task.status = "pending"; delete task.ownerName; break;
				case "reassign": task.status = request.owner ? "in_progress" : "pending"; if (request.owner) task.ownerName = request.owner; else delete task.ownerName; break;
				case "delete": task.status = "deleted"; break;
				default: throw new Error("unsupported task action " + String(request.action));
			}
			task.revision += 1;
			return { ...task };
		}
	};
	const fake = {
		agentTeams: fakeTeams,
		skills: { list: async () => [], register: () => () => {} },
		approval: options.approval,
		agents: { list: () => [] },
		systemPrompt: {
			getSectionOrder: () => 600,
			getContextOrder: () => 120,
			section: (entry) => { sections.push(entry); return () => {}; },
			context: (entry) => { contexts.push(entry); return () => {}; }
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
		get() { teamsGetterCalls += 1; throw new Error('cannot get property "agentTeams" without inject'); }
	});
	try {
		if (options.teamOn !== false) backend.setSessionOn("lead-1", true);
		backend.apply(ctx, { roles: options.roles ?? ROLES, promptProfile: "compact", promptOverrides: {} });
		return await fn({ dir, tools, sections, contexts, state, teamsGetterCalls: () => teamsGetterCalls });
	} finally {
		for (const fn2 of effects) { try { const dispose = fn2(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

const lead = { agent: { id: "lead-1" } };
const member = { agent: { id: "member-1", session: { header: { id: "member-1", parentSession: "lead-1" } } } };
const child = { agent: { id: "child-1", session: { header: { id: "child-1", parentSession: "lead-1" } } } };

test("v7: protocol is a runtime-context entry (not a section); child/switch-off empty; team:mode kept", async () => {
	await withHost(async ({ sections, contexts }) => {
		const proto = contexts.find((entry) => entry.name === "team:roles-workflow");
		const mode = contexts.find((entry) => entry.name === "team:mode");
		assert.ok(proto, "team:roles-workflow must be registered via sp.context");
		assert.ok(mode, "team:mode context kept");
		assert.equal(sections.some((entry) => entry.name === "team:roles-workflow"), false, "protocol must no longer be a sp.section");
		assert.ok(sections.some((entry) => entry.name === "team:tool-workers"), "tool-workers stays a section");
		assert.ok(sections.some((entry) => entry.name === "team:worker-directive"), "worker-directive stays a section");
		assert.equal(proto.text({ agent: { id: "lead-1" } }), TEAM_PROTOCOL_COMPACT);
		assert.equal(mode.text({ agent: { id: "lead-1" } }), backend.TEAM_CONTEXT);
		assert.equal(proto.text(child), "", "child session gets empty protocol");
		assert.equal(mode.text(child), "", "child session gets empty context");
		assert.equal(proto.text({ agent: { id: "off-session" } }), "", "switch-off session gets empty protocol");
	});
	await withHost(async ({ contexts }) => {
		const proto = contexts.find((entry) => entry.name === "team:roles-workflow");
		const mode = contexts.find((entry) => entry.name === "team:mode");
		assert.ok(proto && mode);
		assert.equal(proto.text({ agent: { id: "lead-1" } }), "", "switch off => empty protocol context");
		assert.equal(mode.text({ agent: { id: "lead-1" } }), "", "switch off => empty team:mode context");
	}, { teamOn: false });
});

test("v7: team_comm list returns lightweight members; send forwards target/content/signal; interrupt is lead-only", async () => {
	await withHost(async ({ tools, state, teamsGetterCalls }) => {
		const comm = tools.get("team_comm");
		assert.ok(comm);
		// list — read-only, lightweight projection, no guarded getter touch.
		const listed = await comm.execute({ action: "list" }, lead);
		assert.equal(listed.ok, true, JSON.stringify(listed));
		assert.equal(listed.members.length, 3);
		const w1 = listed.members.find((m) => m.name === "w1");
		assert.equal(w1.target, "w1");
		assert.equal(w1.role, "teammate");
		assert.equal(w1.status, "running");
		assert.equal(w1.phase, "active");
		assert.equal(w1.description, "worker one");
		assert.equal("prompt" in w1, false, "big fields omitted");
		assert.equal("systemPrompt" in listed.members[0], false);
		assert.equal("history" in listed.members[0], false);
		assert.equal(teamsGetterCalls(), 0, "ctx.agentTeams guarded getter never touched");

		// send — target/message required; forwards content parts and the abort signal.
		const controller = new AbortController();
		const sender = { agent: { id: "lead-1" }, signal: controller.signal };
		assert.equal((await comm.execute({ action: "send", target: "w1" }, lead)).ok, false);
		assert.equal((await comm.execute({ action: "send", message: "hi" }, lead)).ok, false);
		assert.equal((await comm.execute({ action: "send", target: "  ", message: "hi" }, lead)).ok, false);
		const sent = await comm.execute({ action: "send", target: "w1", message: "  ping w1  " }, sender);
		assert.deepEqual(sent, { ok: true, sent: true, target: "w1" });
		assert.equal(state.calls.send.length, 1);
		const sendCall = state.calls.send[0];
		assert.equal(sendCall.agent, sender.agent);
		assert.equal(sendCall.request.target, "w1");
		assert.deepEqual(Array.from(sendCall.request.content), [{ type: "text", text: "ping w1" }]);
		assert.equal(sendCall.request.signal, controller.signal);

		// send error becomes {ok:false,error}.
		state.failSend = true;
		const failed = await comm.execute({ action: "send", target: "w1", message: "again" }, lead);
		assert.equal(failed.ok, false);
		assert.match(failed.error, /send exploded/);
		state.failSend = false;

		// interrupt — lead only (reuses leadOnlyError); forwards (agent, target).
		assert.equal((await comm.execute({ action: "interrupt", target: "  " }, lead)).ok, false);
		const interrupted = await comm.execute({ action: "interrupt", target: "w1" }, lead);
		assert.deepEqual(interrupted, { ok: true, interrupted: true, target: "w1" });
		assert.equal(state.calls.interrupt.length, 1);
		assert.equal(state.calls.interrupt[0].agent, lead.agent);
		assert.equal(state.calls.interrupt[0].target, "w1");
		const denied = await comm.execute({ action: "interrupt", target: "w1" }, member);
		assert.equal(denied.ok, false);
		assert.match(denied.error, /只有团队 lead/);
		assert.equal(state.calls.interrupt.length, 1, "denied interrupt is not forwarded to the service");

		assert.equal((await comm.execute({ action: "nope" }, lead)).ok, false);
		assert.equal(teamsGetterCalls(), 0);
	});
});

test("v7: team_comm rejects send/interrupt when the team switch is off, list stays read-only", async () => {
	await withHost(async ({ tools, state }) => {
		const comm = tools.get("team_comm");
		const off = { agent: { id: "off-1" } };
		const list = await comm.execute({ action: "list" }, off);
		assert.equal(list.ok, true, "list is allowed even when the switch is off");
		assert.equal(list.members.length, 3);
		const offError = "团队模式未开启（硬约束）：不能发送/中断成员";
		const send = await comm.execute({ action: "send", target: "w1", message: "hi" }, off);
		assert.deepEqual(send, { ok: false, error: offError });
		const intr = await comm.execute({ action: "interrupt", target: "w1" }, off);
		assert.deepEqual(intr, { ok: false, error: offError });
		assert.equal(state.calls.send.length, 0);
		assert.equal(state.calls.interrupt.length, 0);
	}, { teamOn: false });
});

test("v7: team_task blocks create/update when the team switch is off (handler consistency) and allows list/get", async () => {
	await withHost(async ({ tools, state }) => {
		const task = tools.get("team_task");
		const off = { agent: { id: "off-1" } };
		const offError = "团队模式未开启（硬约束）：不能修改任务板";
		const created = await task.execute({ action: "create", subject: "s", description: "d" }, off);
		assert.deepEqual(created, { ok: false, error: offError });
		const updated = await task.execute({ action: "update", task_id: "task-1", expected_revision: 1, op: "claim" }, off);
		assert.deepEqual(updated, { ok: false, error: offError });
		assert.equal(state.calls.create.length, 0, "create must not call the service when switch is off");
		assert.equal(state.calls.update.length, 0, "update must not call the service when switch is off");
		const listed = await task.execute({ action: "list" }, off);
		assert.equal(listed.ok, true, "list is read-only and allowed when switch is off");
		state.tasks.push({ id: "task-1", revision: 1, subject: "a", description: "da", status: "pending", blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] });
		const got = await task.execute({ action: "get", task_id: "task-1" }, off);
		assert.equal(got.ok, true, "get is read-only and allowed when switch is off");
		assert.equal(got.task.id, "task-1");
	}, { teamOn: false });
});

test("v7: team_task create/get/update forward CAS requests, map op to action, and catch errors", async () => {
	await withHost(async ({ tools, state }) => {
		const task = tools.get("team_task");
		assert.ok(task);
		// create — subject/description required.
		assert.equal((await task.execute({ action: "create", description: "d" }, lead)).ok, false);
		assert.equal((await task.execute({ action: "create", subject: "s" }, lead)).ok, false);
		const created = await task.execute({ action: "create", subject: "  写报告 ", description: " 说明 ", blocked_by: ["task-0"], write_scopes: ["lib/x.js"] }, lead);
		assert.equal(created.ok, true, JSON.stringify(created));
		assert.equal(created.task.id, "task-1");
		assert.equal(created.task.revision, 1);
		assert.equal(created.task.subject, "写报告");
		assert.deepEqual(created.task.blockedBy, ["task-0"]);
		assert.deepEqual(created.task.writeScopes, ["lib/x.js"]);
		assert.equal(created.task.ready, true);
		assert.deepEqual(created.task.writeScopeWarnings, []);
		const createCall = state.calls.create[0];
		assert.equal(createCall.agent, lead.agent);
		assert.deepEqual(createCall.request, { subject: "写报告", description: "说明", blockedBy: ["task-0"], writeScopes: ["lib/x.js"] });
		// create error catch.
		state.failCreate = true;
		const failedCreate = await task.execute({ action: "create", subject: "s2", description: "d2" }, lead);
		assert.equal(failedCreate.ok, false);
		assert.match(failedCreate.error, /create exploded/);
		state.failCreate = false;

		// get — task_id required, service errors caught.
		assert.equal((await task.execute({ action: "get" }, lead)).ok, false);
		const got = await task.execute({ action: "get", task_id: "task-1" }, lead);
		assert.equal(got.ok, true);
		assert.equal(got.task.subject, "写报告");
		assert.equal(state.calls.get[0].id, "task-1");
		const missing = await task.execute({ action: "get", task_id: "task-404" }, lead);
		assert.equal(missing.ok, false);
		assert.match(missing.error, /not found/);

		// update — required CAS fields.
		assert.equal((await task.execute({ action: "update", expected_revision: 1, op: "claim" }, lead)).ok, false, "task_id required");
		assert.equal((await task.execute({ action: "update", task_id: "task-1", op: "claim" }, lead)).ok, false, "expected_revision required");
		assert.equal((await task.execute({ action: "update", task_id: "task-1", expected_revision: "1", op: "claim" }, lead)).ok, false, "expected_revision must be a number");
		for (const bad of [1.5, -3, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
			const r = await task.execute({ action: "update", task_id: "task-1", expected_revision: bad, op: "claim" }, lead);
			assert.deepEqual(r, { ok: false, error: "expected_revision 必须为任务当前整数 revision" }, "reject expected_revision=" + String(bad));
		}
		assert.equal(state.calls.update.length, 0, "invalid expected_revision never reaches the service");
		assert.equal((await task.execute({ action: "update", task_id: "task-1", expected_revision: 1, op: "bogus" }, lead)).ok, false, "op must be in the enum");

		// op -> service action mapping for all 8 ops, revision carried each time.
		let revision = created.task.revision;
		const extras = {
			edit: { subject: "新标题", description: "新说明", write_scopes: ["lib/y.js"] },
			set_dependencies: { blocked_by: [] },
			reassign: { owner: "w2" }
		};
		for (const op of ["claim", "release", "edit", "set_dependencies", "complete", "reopen", "reassign", "delete"]) {
			state.calls.update.length = 0;
			const args = { action: "update", task_id: "task-1", expected_revision: revision, op, ...(extras[op] ?? {}) };
			const r = await task.execute(args, member); // any member may call; the service enforces permissions
			assert.equal(r.ok, true, op + " => " + JSON.stringify(r));
			const forwarded = state.calls.update[0].request;
			assert.equal(state.calls.update[0].agent, member.agent);
			assert.equal(forwarded.taskId, "task-1");
			assert.equal(forwarded.expectedRevision, revision, op + " CAS revision");
			assert.equal(forwarded.action, op, op + " maps to the service action field");
			if (op === "edit") {
				assert.equal(forwarded.subject, "新标题");
				assert.equal(forwarded.description, "新说明");
				assert.deepEqual(Array.from(forwarded.writeScopes), ["lib/y.js"]);
			}
			if (op === "set_dependencies") assert.deepEqual(Array.from(forwarded.blockedBy), []);
			if (op === "reassign") assert.equal(forwarded.owner, "w2");
			revision = r.task.revision;
		}
		// stale revision is caught into {ok:false,error}.
		const stale = await task.execute({ action: "update", task_id: "task-1", expected_revision: 1, op: "complete" }, lead);
		assert.equal(stale.ok, false);
		assert.match(stale.error, /stale/);
		assert.equal((await task.execute({ action: "nope" }, lead)).ok, false);
	});
});

test("v7: team_task list filters by status/owner (unowned or member)/ready and normalizes task fields", async () => {
	await withHost(async ({ tools, state }) => {
		const task = tools.get("team_task");
		state.tasks.push(
			{ id: "task-1", revision: 1, subject: "a", description: "da", status: "pending", blockedBy: [], writeScopes: ["src/a"], ready: true, writeScopeWarnings: [] },
			{ id: "task-2", revision: 1, subject: "b", description: "db", status: "pending", ownerName: "w1", blockedBy: ["task-1"], writeScopes: [], ready: false, writeScopeWarnings: ["write scopes overlap with task-3"] },
			{ id: "task-3", revision: 2, subject: "c", description: "dc", status: "in_progress", ownerName: "w2", blockedBy: [], writeScopes: ["src/a"], ready: false, writeScopeWarnings: [] },
			{ id: "task-4", revision: 3, subject: "d", description: "dd", status: "completed", ownerName: "w1", blockedBy: [], writeScopes: [], ready: false, writeScopeWarnings: [] }
		);
		const all = await task.execute({ action: "list" }, lead);
		assert.equal(all.ok, true);
		assert.equal(all.tasks.length, 4);
		const t2 = all.tasks.find((row) => row.id === "task-2");
		for (const key of ["id", "revision", "subject", "description", "status", "ownerName", "blockedBy", "writeScopes", "ready", "writeScopeWarnings"]) {
			assert.ok(key in t2, "normalized task missing " + key);
		}
		assert.equal(t2.ready, false);
		const pending = await task.execute({ action: "list", status: "pending" }, lead);
		assert.deepEqual(pending.tasks.map((row) => row.id), ["task-1", "task-2"]);
		const inProgress = await task.execute({ action: "list", status: "in_progress" }, lead);
		assert.deepEqual(inProgress.tasks.map((row) => row.id), ["task-3"]);
		const completed = await task.execute({ action: "list", status: "completed" }, lead);
		assert.deepEqual(completed.tasks.map((row) => row.id), ["task-4"]);
		const unowned = await task.execute({ action: "list", owner: "unowned" }, lead);
		assert.deepEqual(unowned.tasks.map((row) => row.id), ["task-1"]);
		const ownedByW1 = await task.execute({ action: "list", owner: "w1" }, lead);
		assert.deepEqual(ownedByW1.tasks.map((row) => row.id).sort(), ["task-2", "task-4"]);
		const ready = await task.execute({ action: "list", ready: true }, lead);
		assert.deepEqual(ready.tasks.map((row) => row.id), ["task-1"]);
		const combined = await task.execute({ action: "list", status: "pending", owner: "w1", ready: false }, lead);
		assert.deepEqual(combined.tasks.map((row) => row.id), ["task-2"]);
		const bad = await task.execute({ action: "list", status: "deleted" }, lead);
		assert.equal(bad.ok, false);
	});
});

test("v7: all 5 public tools declare compact JSON output schema and false additionalProperties parameters", async () => {
	await withHost(async ({ tools }) => {
		assert.deepEqual([...tools.keys()].sort(), ["team_comm", "team_review", "team_role", "team_spawn", "team_task"]);
		const value = { ok: true, task: { id: "task-1", nested: { a: [1, 2, 3] } }, members: [] };
		for (const tool of tools.values()) {
			assert.ok(tool.description.length <= 220, tool.name + " description length " + tool.description.length);
			assert.equal(tool.parameters.additionalProperties, false, tool.name + " parameters additionalProperties");
			assert.equal(tool.output.schema.type, "object", tool.name + " output type");
			assert.equal(tool.output.schema.additionalProperties, true, tool.name + " output additionalProperties");
			const rendered = tool.output.render({}, value);
			assert.equal(rendered.length, 1);
			assert.equal(rendered[0].type, "text");
			assert.equal(rendered[0].text, JSON.stringify(value), tool.name + " must render compact JSON");
			assert.equal(rendered[0].text.includes("\n"), false, tool.name + " compact render has no pretty-print newlines");
		}
		const comm = tools.get("team_comm");
		assert.deepEqual(Array.from(comm.parameters.required), ["action"]);
		assert.deepEqual(Array.from(comm.parameters.properties.action.enum), ["list", "send", "interrupt"]);
		assert.ok(comm.parameters.properties.target && comm.parameters.properties.message);
		const commOut = Object.keys(comm.output.schema.properties ?? {});
		for (const key of ["ok", "members", "sent", "interrupted", "target", "error"]) assert.ok(commOut.includes(key), "team_comm output key " + key);

		const task = tools.get("team_task");
		assert.deepEqual(Array.from(task.parameters.required), ["action"]);
		assert.deepEqual(Array.from(task.parameters.properties.action.enum), ["create", "list", "get", "update"]);
		for (const key of ["task_id", "subject", "description", "blocked_by", "write_scopes", "status", "owner", "ready", "expected_revision", "op"]) {
			assert.ok(task.parameters.properties[key], "team_task parameter " + key);
		}
		assert.deepEqual(Array.from(task.parameters.properties.op.enum), ["claim", "release", "edit", "set_dependencies", "complete", "reopen", "reassign", "delete"]);
		const taskOut = Object.keys(task.output.schema.properties ?? {});
		for (const key of ["ok", "task", "tasks", "error"]) assert.ok(taskOut.includes(key), "team_task output key " + key);

		const spawnOut = Object.keys(tools.get("team_spawn").output.schema.properties ?? {});
		for (const key of ["ok", "error", "taskId", "target", "waitedMs", "hint"]) assert.ok(spawnOut.includes(key), "team_spawn output key " + key);
		const reviewOut = Object.keys(tools.get("team_review").output.schema.properties ?? {});
		for (const key of ["ok", "error", "verdict", "round"]) assert.ok(reviewOut.includes(key), "team_review output key " + key);
		const roleOut = Object.keys(tools.get("team_role").output.schema.properties ?? {});
		for (const key of ["ok", "error", "roles", "role", "enabled", "defaultEnabled", "count"]) assert.ok(roleOut.includes(key), "team_role output key " + key);
		assert.deepEqual(Object.keys(tools.get("team_review").output.schema.properties ?? {}).includes("verdict"), true);
		// render never throws / never returns undefined
		const render = tools.get("team_task").output.render;
		const cyclic = { ok: true }; cyclic.self = cyclic;
		for (const value of [undefined, null, cyclic, 10n, "x"]) {
			const rendered = render({}, value);
			assert.equal(rendered.length, 1);
			assert.equal(typeof rendered[0].text, "string");
		}
		assert.equal(render({}, 10n)[0].text, "10");
		assert.equal(render({}, undefined)[0].text, "null");
	});
});

test("v7: gate=llm rejects empty/lead/leadSessionId/self-review/acceptance-gate/executor reviewers without writing the ledger", async () => {
	await withHost(async ({ tools, dir }) => {
		const review = tools.get("team_review");
		const expectedError = "gate=llm 需要独立 reviewer（非 lead/非执行者角色 id）；普通任务用 gate:self/auto";
		const badReviewers = [
			{}, // no reviewer => "" for gate=llm
			{ reviewer: "   " },
			{ reviewer: "lead" },
			{ reviewer: "lead-1" },
			{ reviewer: "exec" },
			{ reviewer: "self-review" },
			{ reviewer: "acceptance-gate" }
		];
		for (const extra of badReviewers) {
			const r = await review.execute({ action: "verdict", taskId: "v7-gate-rej", verdict: "pass", gate: "llm", executedBy: "exec", ...extra }, lead);
			assert.equal(r.ok, false, JSON.stringify(extra));
			assert.equal(r.error, expectedError, JSON.stringify(extra));
		}
		// executedBy reverse-looked-up from the ledger also blocks self-review.
		const selfLedger = await review.execute({ action: "verdict", taskId: "v7-gate-rej", verdict: "pass", gate: "llm", reviewer: "critic", executedBy: "exec" }, lead);
		assert.equal(selfLedger.ok, true, "independent reviewer passes");
		const again = await review.execute({ action: "verdict", taskId: "v7-gate-rej", verdict: "pass", gate: "llm", reviewer: "exec" }, lead);
		assert.equal(again.ok, false, "reviewer equal to ledger executedBy is rejected");
		assert.equal(again.error, expectedError);
		const ledgerFile = backend.reviewLedgerPath("v7-gate-rej");
		assert.ok(ledgerFile.startsWith(dir));
		const rowsBefore = readFileSync(ledgerFile, "utf8").trim().split("\n").length;
		for (const extra of badReviewers) {
			await review.execute({ action: "verdict", taskId: "v7-gate-rej", verdict: "pass", gate: "llm", executedBy: "exec", ...extra }, lead);
		}
		const rowsAfter = readFileSync(ledgerFile, "utf8").trim().split("\n").length;
		assert.equal(rowsAfter, rowsBefore, "rejected gate=llm calls never write the ledger");

		// A fresh taskId rejected at gate=llm: ledger file is never created.
		const fresh = await review.execute({ action: "verdict", taskId: "v7-gate-never", verdict: "pass", gate: "llm", executedBy: "exec", reviewer: "lead" }, lead);
		assert.equal(fresh.ok, false);
		assert.equal(existsSync(backend.reviewLedgerPath("v7-gate-never")), false);

		// Legal independent reviewer passes and writes a gate=llm row.
		const ok = await review.execute({ action: "verdict", taskId: "v7-gate-ok", verdict: "pass", gate: "llm", reviewer: "critic", executedBy: "exec" }, lead);
		assert.equal(ok.ok, true, JSON.stringify(ok));
		assert.equal(ok.gate, "llm");
		const row = JSON.parse(readFileSync(backend.reviewLedgerPath("v7-gate-ok"), "utf8").trim().split("\n").pop());
		assert.equal(row.reviewer, "critic");
		assert.equal(row.executedBy, "exec");
		assert.equal(row.gate, "llm");
	});
});

test("v7: gate self/auto keep their default reviewer ids", async () => {
	await withHost(async ({ tools }) => {
		const review = tools.get("team_review");
		const self = await review.execute({ action: "verdict", taskId: "v7-self", verdict: "pass", gate: "self", acceptance: "verify ok" }, lead);
		assert.equal(self.ok, true, JSON.stringify(self));
		assert.equal(self.gate, "self");
		const selfRow = JSON.parse(readFileSync(backend.reviewLedgerPath("v7-self"), "utf8").trim().split("\n").pop());
		assert.equal(selfRow.reviewer, "self-review");
		const auto = await review.execute({ action: "verdict", taskId: "v7-auto", verdict: "pass", gate: "auto", acceptance: "tests pass" }, lead);
		assert.equal(auto.ok, true, JSON.stringify(auto));
		assert.equal(auto.gate, "auto");
		const autoRow = JSON.parse(readFileSync(backend.reviewLedgerPath("v7-auto"), "utf8").trim().split("\n").pop());
		assert.equal(autoRow.reviewer, "acceptance-gate");
	});
});

test("v7: prompt budgets keep headroom (compact protocol <=860, compact entry <=420, minimal/skill margins)", () => {
	assert.ok(TEAM_PROTOCOL_COMPACT.length <= 860, "compact protocol length " + TEAM_PROTOCOL_COMPACT.length);
	assert.ok(TEAM_ENTRY_COMPACT.length <= 420, "compact entry length " + TEAM_ENTRY_COMPACT.length);
	assert.ok(TEAM_PROTOCOL_COMPACT.length <= 900 && TEAM_ENTRY_COMPACT.length <= 450, "still within the published caps");
	assert.ok(TEAM_PROTOCOL_MINIMAL.length <= 600 && TEAM_ENTRY_MINIMAL.length <= 300, "minimal caps kept");
	assert.ok(600 - TEAM_PROTOCOL_MINIMAL.length >= 20, "minimal protocol margin " + (600 - TEAM_PROTOCOL_MINIMAL.length));
	assert.ok(300 - TEAM_ENTRY_MINIMAL.length >= 20, "minimal entry margin " + (300 - TEAM_ENTRY_MINIMAL.length));
	assert.ok(TEAM_WORKFLOW_SKILL.content.length <= 1500, "skill length " + TEAM_WORKFLOW_SKILL.content.length);
	assert.ok(1500 - TEAM_WORKFLOW_SKILL.content.length >= 20, "skill margin " + (1500 - TEAM_WORKFLOW_SKILL.content.length));
	// Semantics unchanged: M0/M1/M2, wait, gates, worker discipline still present.
	for (const needle of ["M0", "M1", "M2", "timeout_ms:300000", "gate:\"self\"", "gate:\"llm\"", "只读", "≤8 步", "verify/test/probe", "不补写测试", "node -e", "同一轮", "按需"]) {
		assert.ok(TEAM_PROTOCOL_COMPACT.includes(needle), "compact protocol missing " + needle);
	}
	for (const needle of ["M0", "M1", "M2", "timeout_ms:300000", "并行", "gate", "team_spawn", "team_review", "skill team-workflow"]) {
		assert.ok(TEAM_ENTRY_COMPACT.includes(needle), "compact entry missing " + needle);
	}
});

// ---------------------------------------------------------------------------
// v7-consent: team switch off => every spawn goes through one-shot DSH approval
// ---------------------------------------------------------------------------

test("v7-consent: team off team_spawn spawn requests approval once (toolName=team_spawn) and spawns on allowed-once", async () => {
	const calls = [];
	const controller = new AbortController();
	const agent = { id: "lead-1" };
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "exec", name: "w-new", description: "d", prompt: "p" }, { agent, callId: "call-1", signal: controller.signal });
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(state.calls.spawn.length, 1);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].agent, agent);
		assert.equal(calls[0].toolName, "team_spawn");
		assert.equal(calls[0].callId, "call-1");
		assert.equal(calls[0].signal, controller.signal);
		assert.match(calls[0].reason, /拉起子代理（exec）/);
	}, { teamOn: false, approval: { request: async (request) => { calls.push(request); return "allowed-once"; }, effectivePolicy: () => "ask" } });
});

test("v7-consent: team off team_spawn dispatch requests approval once before createTask, then spawns", async () => {
	const calls = [];
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ action: "dispatch", role_id: "exec", subject: "S", description: "D", prompt: "p", name: "w-d" }, lead);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.ok(r.taskId);
		assert.equal(calls.length, 1, "dispatch must not ask twice (spawnRole reuses the granted approval)");
		assert.equal(calls[0].toolName, "team_spawn");
		assert.match(calls[0].reason, /拉起子代理（exec）/);
		assert.equal(state.calls.create.length, 1);
		assert.equal(state.calls.spawn.length, 1);
	}, { teamOn: false, approval: { request: async (request) => { calls.push(request); return "allowed-once"; }, effectivePolicy: () => "ask" } });
});

test("v7-consent: team off spawn/dispatch rejected on rejected/cancelled/unavailable/throw with no spawn/no task", async () => {
	for (const outcome of ["rejected", "cancelled", "unavailable"]) {
		let calls = 0;
		await withHost(async ({ tools, state }) => {
			const spawn = tools.get("team_spawn");
			const r = await spawn.execute({ role_id: "exec", name: "w", description: "d", prompt: "p" }, lead);
			assert.equal(r.ok, false);
			assert.match(r.error, new RegExp("团队模式关闭：拉起子代理需要用户同意（审批结果：" + outcome + "）"));
			const d = await spawn.execute({ action: "dispatch", role_id: "exec", subject: "S", description: "D", prompt: "p" }, lead);
			assert.equal(d.ok, false);
			assert.match(d.error, new RegExp("审批结果：" + outcome));
			assert.equal(state.calls.spawn.length, 0);
			assert.equal(state.calls.create.length, 0);
			assert.equal(state.calls.update.length, 0);
			assert.equal(calls, 2);
		}, { teamOn: false, approval: { request: async () => { calls += 1; return outcome; }, effectivePolicy: () => "ask" } });
	}
	let throws = 0;
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "exec", name: "w", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, false);
		assert.match(r.error, /审批结果：unavailable/);
		assert.equal(state.calls.spawn.length, 0);
		assert.equal(throws, 1);
	}, { teamOn: false, approval: { request: async () => { throws += 1; throw new Error("boom"); } } });
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "exec", name: "w", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, false);
		assert.match(r.error, /审批结果：unavailable/);
		assert.match(r.error, /dsh-user-approval/);
		assert.equal(state.calls.spawn.length, 0);
	}, { teamOn: false });
	await withHost(async ({ tools }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "exec", name: "w", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, false);
		assert.match(r.error, /审批结果：rejected/);
		assert.match(r.error, /审批策略为 never/);
	}, { teamOn: false, approval: { request: async () => "rejected", effectivePolicy: () => "never" } });
});

test("v7-consent: team off team_spawn wait does not ask for approval", async () => {
	let asked = 0;
	const members = [{ id: "lead-1", name: "lead", role: "lead", phase: "active", status: "inactive" }];
	await withHost(async ({ tools }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ action: "wait", timeout_ms: 10000 }, lead);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(r.timedOut, false);
		assert.equal(asked, 0);
	}, { teamOn: false, members, approval: { request: async () => { asked += 1; return "rejected"; } } });
});

test("v7-consent: team on team_spawn spawn does not ask for approval", async () => {
	let asked = 0;
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "exec", name: "w-on", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(state.calls.spawn.length, 1);
		assert.equal(asked, 0);
	}, { approval: { request: async () => { asked += 1; return "allowed-once"; }, effectivePolicy: () => "ask" } });
});

const TOOL_CARD_ROLES = {
	...ROLES,
	toolcard: { name: "Tool", kind: "tool", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, mcp: { serverName: "cakewalk" }, prompt: "TOOL-PROMPT" }
};

test("v7-consent-fix: team off team_spawn tool card spawn/dispatch succeed without approval", async () => {
	let asked = 0;
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "toolcard", name: "w-tool", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, true, JSON.stringify(r));
		const d = await spawn.execute({ action: "dispatch", role_id: "toolcard", subject: "S", description: "D", prompt: "p", name: "w-tool-d" }, lead);
		assert.equal(d.ok, true, JSON.stringify(d));
		assert.ok(d.taskId);
		assert.equal(state.calls.spawn.length, 2);
		assert.equal(state.calls.create.length, 1);
		assert.equal(asked, 0, "tool card must not request approval when team is off");
	}, { teamOn: false, roles: TOOL_CARD_ROLES, approval: { request: async () => { asked += 1; return "rejected"; }, effectivePolicy: () => "ask" } });
});

test("v7-consent-fix: team off ordinary card without kind still needs approval (allowed-once proceeds, rejected spawns nothing)", async () => {
	let asked = 0;
	const roles = { ...TOOL_CARD_ROLES, plain: { name: "Plain", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, prompt: "PLAIN-PROMPT" } };
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "plain", name: "w-plain", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, false);
		assert.match(r.error, /审批结果：rejected/);
		assert.equal(state.calls.spawn.length, 0);
		assert.equal(asked, 1);
	}, { teamOn: false, roles, approval: { request: async () => { asked += 1; return "rejected"; }, effectivePolicy: () => "ask" } });
	asked = 0;
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "plain", name: "w-plain", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, true, JSON.stringify(r));
		assert.equal(state.calls.spawn.length, 1);
		assert.equal(asked, 1);
	}, { teamOn: false, roles, approval: { request: async () => { asked += 1; return "allowed-once"; }, effectivePolicy: () => "ask" } });
});

test("v7-consent-fix: team off unresolvable role still goes through approval (conservative)", async () => {
	let asked = 0;
	await withHost(async ({ tools, state }) => {
		const spawn = tools.get("team_spawn");
		const r = await spawn.execute({ role_id: "ghost", name: "w-g", description: "d", prompt: "p" }, lead);
		assert.equal(r.ok, false);
		assert.match(r.error, /角色不存在/);
		assert.equal(asked, 1);
		assert.equal(state.calls.spawn.length, 0);
		const d = await spawn.execute({ action: "dispatch", role_id: "ghost", subject: "S", description: "D", prompt: "p" }, lead);
		assert.equal(d.ok, false);
		assert.match(d.error, /角色不存在/);
		assert.equal(asked, 2);
		assert.equal(state.calls.create.length, 0);
	}, { teamOn: false, roles: TOOL_CARD_ROLES, approval: { request: async () => { asked += 1; return "allowed-once"; }, effectivePolicy: () => "ask" } });
});
