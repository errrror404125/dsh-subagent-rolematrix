import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import vm from "node:vm";

import { entryListProblem } from "file:///C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-preset-registry/lib/index.js";
import { TOOL_KEYS, rolePresetId, buildRolePreset, roleCardWorkerDenial, SEED_ROLES } from "../lib/index.js";

test("TOOL_KEYS is a frozen non-empty list without run_code", () => {
	assert.ok(Array.isArray(TOOL_KEYS) && TOOL_KEYS.length >= 8);
	assert.ok(Object.isFrozen(TOOL_KEYS));
	assert.ok(!TOOL_KEYS.includes("run_code"), "run_code comes from the child runtime, not the preset");
});

test("rolePresetId prefixes the card id", () => {
	assert.equal(rolePresetId("planner"), "role-planner");
});

test("buildRolePreset returns null when the card has no tools (inherit)", () => {
	assert.equal(buildRolePreset("x", { name: "X" }), null);
	assert.equal(buildRolePreset("x", { name: "X", tools: null }), null);
	assert.equal(buildRolePreset("x", { name: "X", tools: "read" }), null);
});

test("roleCardWorkerDenial follows MCP role-card flags and inheritance", () => {
	const roles = { trimmed: { tools: { read: true } }, enabled: { tools: { cakewalk: true, matlab: true } }, inherited: { tools: null } };
	assert.match(roleCardWorkerDenial("sonar_worker", "trimmed", roles), /denied by role card/);
	assert.match(roleCardWorkerDenial("matlab_worker", "trimmed", roles), /denied by role card/);
	assert.equal(roleCardWorkerDenial("sonar_worker", "enabled", roles), undefined);
	assert.equal(roleCardWorkerDenial("matlab_worker", "enabled", roles), undefined);
	assert.equal(roleCardWorkerDenial("sonar_worker", "inherited", roles), undefined);
	assert.equal(roleCardWorkerDenial("sonar_worker", "missing", roles), undefined);
});

test("buildRolePreset maps only true keys onto plugin entries", () => {
	const preset = buildRolePreset("planner", { name: "规划者", description: "拆任务", tools: { read: true, write: true, search: true, bash: false } });
	assert.equal(preset.id, "role-planner");
	assert.match(preset.name, /规划者/);
	const byId = Object.fromEntries(preset.plugins.map((p) => [p.id, p]));
	assert.ok(byId.persona, "persona entry always present");
	assert.match(byId.persona.config.prefix, /规划者/);
	const fs = byId["tool-fs"];
	assert.ok(fs, "tool-fs present when any fs key is on");
	assert.equal(fs.config.read, true);
	assert.equal(fs.config.write, true);
	assert.equal(fs.config.edit, false);
	assert.equal(fs.config.readImage, false);
	assert.equal(fs.config.applyPatch, false);
	assert.ok(byId["tool-fs-search"], "search on → fs-search entry");
	assert.equal(byId["tool-fs-search"].config.sampleOverCapGlobResults, false, "required config must be explicit");
	assert.equal(byId["tool-bash"], undefined, "bash:false → no bash entry");
	assert.ok(byId.compaction && byId.compaction.group === true && byId.compaction.isolate.compaction === true);
	assert.equal(byId["mcp-cakewalk"], undefined);
	assert.equal(byId["mcp-matlab"], undefined);
});

test("buildRolePreset omits tool-fs entirely when every fs key is off", () => {
	const preset = buildRolePreset("critic", { name: "评审", tools: { search: true } });
	const ids = preset.plugins.map((p) => p.id);
	assert.ok(!ids.includes("tool-fs"));
	assert.ok(ids.includes("tool-fs-search"));
	assert.ok(ids.includes("persona"));
});

test("buildRolePreset emits legacy MCP rows only for on keys with a detected server config", () => {
	const mcpServers = {
		cakewalk: { serverName: "cakewalk", transport: "stdio", command: "node", args: ["cakewalk-mcp.js"], failOnStartupError: false, secret: "drop" },
		matlab: { serverName: "matlab", transport: "stdio", command: "node", args: ["matlab-mcp.cjs"] }
	};
	const preset = buildRolePreset("ex", { name: "执行", tools: { cakewalk: true, matlab: true } }, { mcpServers });
	const cw = preset.plugins.find((p) => p.id === "mcp-cakewalk");
	const ml = preset.plugins.find((p) => p.id === "mcp-matlab");
	assert.ok(cw && ml);
	assert.equal(cw.name, "@deepseek-ai/dsh-mcp-client");
	assert.equal(cw.config.serverName, "cakewalk");
	assert.equal(cw.config.transport, "stdio");
	assert.equal(cw.config.failOnStartupError, false);
	assert.equal(cw.config.secret, undefined, "only whitelisted config keys are copied");
	assert.equal(ml.config.serverName, "matlab");
	assert.deepEqual(cw.config.args, ["cakewalk-mcp.js"]);
	assert.deepEqual(ml.config.args, ["matlab-mcp.cjs"]);
	const bare = buildRolePreset("ex2", { name: "执行", tools: { cakewalk: true } });
	assert.equal(bare.plugins.find((p) => p.id === "mcp-cakewalk"), undefined, "no detected config -> no MCP row");
});

test("seed cards carry tools maps restricted to TOOL_KEYS", () => {
	for (const [id, role] of Object.entries(SEED_ROLES)) {
		assert.ok(role.tools && typeof role.tools === "object", id + " must define tools");
		for (const key of Object.keys(role.tools)) assert.ok(TOOL_KEYS.includes(key), id + " unknown tool key " + key);
		for (const key of Object.keys(role.tools)) assert.equal(role.tools[key], true, id + " non-true value for " + key);
	}
});

test("every generated preset passes the real registry entryListProblem validator", () => {
	const all = Object.fromEntries(TOOL_KEYS.map((k) => [k, true]));
	const cases = [SEED_ROLES["example-executor"], SEED_ROLES["example-reviewer"],
		{ name: "全开", description: "d", tools: all }, { name: "无fs", tools: { bash: true } }, { name: "空", tools: {} }];
	for (const role of cases) {
		const preset = buildRolePreset("x", role);
		assert.ok(preset, "tools object must generate a preset");
		assert.equal(entryListProblem(preset.plugins), undefined, "registry must accept the plugin rows");
	}
});

test("client.js TOOL_KEYS matches the server list", () => {
	const client = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
	const match = client.match(/const TOOL_KEYS = \[([^\]]*)\]/);
	assert.ok(match, "client must define TOOL_KEYS");
	const clientKeys = match[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
	assert.deepEqual(clientKeys, [...TOOL_KEYS]);
});

test("patched applyRoleCard passes agentPreset from the card tools allowlist", async (t) => {
	const PKG = "C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-experimental-tool-agent-team/lib/index.js";
	if (!existsSync(PKG)) { t.skip("legacy dsh-experimental-tool-agent-team package removed in DSH 0.4"); return; }
	const src = readFileSync(PKG, "utf8");
	const START = "/** Local patch (not upstream): fold the four optional agent* args";
	const END = "/** Register the complete Team tool set in one exact Agent scope. */";
	const from = src.indexOf(START);
	const to = src.indexOf(END);
	assert.ok(from > 0 && to > from, "helper region must be present in the installed package");
	const sandbox = { process, join, homedir, readFileSync, console, Error, String, JSON, Array };
	vm.createContext(sandbox);
	vm.runInContext(src.slice(from, to) + "\n;globalThis.__h = { applyRoleCard };", sandbox);
	const { applyRoleCard } = sandbox.__h;
	const file = join(tmpdir(), "dsh-role-tools-test-" + process.pid + ".json");
	const prev = process.env.DSH_TEAM_ROLES_FILE;
	process.env.DSH_TEAM_ROLES_FILE = file;
	try {
		writeFileSync(file, JSON.stringify({ version: 1, roles: [
			{ id: "trimmed", name: "裁剪卡", provider: "p", model: "m", tools: { read: true, search: true } },
			{ id: "inherited", name: "继承卡", provider: "p", model: "m" }
		] }), "utf8");
		const a = applyRoleCard({ role_id: "trimmed", prompt: "go" });
		assert.equal(a.agentPreset, "role-trimmed");
		assert.equal(a.agentProvider, "p");
		const b = applyRoleCard({ role_id: "inherited", prompt: "go" });
		assert.equal(b.agentPreset, undefined);
		const c = applyRoleCard({ role_id: "trimmed", agentPreset: "explicit", prompt: "go" });
		assert.equal(c.agentPreset, "explicit", "explicit argument wins over the card");
	} finally {
		if (prev === undefined) delete process.env.DSH_TEAM_ROLES_FILE; else process.env.DSH_TEAM_ROLES_FILE = prev;
		rmSync(file, { force: true });
	}
});
