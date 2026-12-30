import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as backend from "../lib/index.js";

const ROLES = {
	exec: { name: "Exec", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 8000, description: "执行者说明", prompt: "EXEC-PROMPT", tags: { implementation: 4 } },
	critic: { name: "Critic", enabled: true, provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "high", maxTokens: 8000, description: "评审者说明", prompt: "CRITIC-PROMPT", tags: { review: 5 } }
};

async function withPlugin(options = {}, fn) {
	const dir = mkdtempSync(join(tmpdir(), "dsh-pre-step-"));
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
	const handlers = new Map();
	const leadAgent = { id: "lead-1", session: { header: { id: "lead-1" } } };
	const fake = {
		agentTeams: { isEnabled: () => options.teamOn !== false, listMembers: () => [{ name: "lead", id: "lead-1", role: "lead" }], listTasks: () => [] },
		subagents: { rootOf: (agent) => agent, startActivation: async () => ({ childId: "child", name: "w" }), listDescendants: async () => [] },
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
		approval: { request: async () => "rejected" }
	};
	const ctx = {
		fiber: {},
		tools: { register: (tool) => { tools.set(tool.name, tool); return () => {}; }, guard: () => () => {} },
		inject: (names, callback) => {
			const scoped = { get: (name) => fake[name] };
			for (const name of names) scoped[name] = fake[name];
			return callback(scoped);
		},
		on: (event, handler) => {
			if (!handlers.has(event)) handlers.set(event, []);
			handlers.get(event).push(handler);
		},
		effect: (fn) => { effects.push(fn); }
	};
	try {
		backend.apply(ctx, { roles: ROLES, promptProfile: "compact", promptOverrides: {}, ...(options.config ?? {}) });
		return await fn({ handlers, leadAgent, tools, sections });
	} finally {
		for (const fn of effects) { try { const dispose = fn(); if (typeof dispose === "function") dispose(); } catch { /* ignore */ } }
		for (const key of envKeys) { if (prevEnv[key] === undefined) delete process.env[key]; else process.env[key] = prevEnv[key]; }
		rmSync(dir, { recursive: true, force: true });
	}
}

const userSpeech = { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "继续" }] };
const noticeOnly = { role: "user", source: { kind: "plugin:context-mode", form: "notice" }, content: [{ type: "text", text: "回执" }] };

test("agent/pre-step: step 2 返回 null 指令时不得注入（回归：null.length 崩溃）", async () => {
	await withPlugin({}, async ({ handlers, leadAgent }) => {
		const preStep = handlers.get("agent/pre-step")?.[0];
		assert.ok(preStep, "未注册 agent/pre-step");
		const decision = { kind: "enter", messages: [userSpeech] };
		const out = await preStep({ agent: leadAgent, messages: [userSpeech], signal: { aborted: false }, step: 2 }, async () => decision);
		assert.equal(out, decision, "step 2 不应改动 decision");
		assert.deepEqual(out.messages, [userSpeech]);
	});
});

test("agent/pre-step: step 1 只有 notice 时不得注入", async () => {
	await withPlugin({}, async ({ handlers, leadAgent }) => {
		const preStep = handlers.get("agent/pre-step")?.[0];
		const decision = { kind: "enter", messages: [noticeOnly] };
		const out = await preStep({ agent: leadAgent, messages: [noticeOnly], signal: { aborted: false }, step: 1 }, async () => decision);
		assert.equal(out, decision);
	});
});

test("agent/pre-step: step 1 有真实用户发言时注入的指令 text 必须是字符串", async () => {
	await withPlugin({}, async ({ handlers, leadAgent }) => {
		const preStep = handlers.get("agent/pre-step")?.[0];
		const decision = { kind: "enter", messages: [userSpeech] };
		const out = await preStep({ agent: leadAgent, messages: [userSpeech], signal: { aborted: false }, step: 1 }, async () => decision);
		assert.notEqual(out, decision);
		assert.equal(out.messages.length, 2);
		const injected = out.messages[0];
		assert.equal(injected.role, "user");
		assert.equal(injected.source.kind, "plugin:dsh-subagent-rolematrix");
		assert.equal(injected.source.form, "notice");
		assert.equal(typeof injected.content[0].text, "string");
		assert.ok(injected.content[0].text.trim().length > 0);
		assert.equal(out.messages[1], userSpeech);
	});
});
