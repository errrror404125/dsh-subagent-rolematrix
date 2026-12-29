import baseTest from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir, tmpdir } from "node:os";
import vm from "node:vm";

// The role-card helpers live inside the installed (patched) tool package, not in this repo.
// Extract that region verbatim and run it in a sandbox so the real shipped code is exercised.
const PKG = "C:/Users/Administrator/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-experimental-tool-agent-team/lib/index.js";
// DSH 0.4+ replaced that package; skip the legacy-host tests when the patched file is gone.
const LEGACY_PRESENT = existsSync(PKG);
const test = LEGACY_PRESENT ? baseTest : ((name, fn) => baseTest(name, { skip: "legacy dsh-experimental-tool-agent-team package removed in DSH 0.4" }, () => {}));
let spawnAgentOptions, applyRoleCard, roleCardFile;
if (LEGACY_PRESENT) {
	const src = readFileSync(PKG, "utf8");
	const START = "/** Local patch (not upstream): fold the four optional agent* args";
	const END = "/** Register the complete Team tool set in one exact Agent scope. */";
	const from = src.indexOf(START);
	const to = src.indexOf(END);
	assert.ok(from > 0 && to > from, "helper region must be present in the installed package");
	const region = src.slice(from, to);
	const sandbox = { process, join, homedir, readFileSync, console, Error, String, JSON, Array };
	vm.createContext(sandbox);
	vm.runInContext(region + "\n;globalThis.__h = { spawnAgentOptions, readRoleCard, applyRoleCard, roleCardFile };", sandbox);
	({ spawnAgentOptions, applyRoleCard, roleCardFile } = sandbox.__h);
}

const REAL = "C:/Users/Administrator/.dsh/teams/roles.json";
const real = JSON.parse(readFileSync(REAL, "utf8"));
// Data-driven: the local mirror changes over time (cards get disabled/enabled).
// Pick any enabled card, falling back to executor-ds if the mirror has none enabled.
function pickEnabledCard() {
	const roles = Array.isArray(real.roles) ? real.roles : [];
	const usable = roles.filter((c) => c && c.enabled !== false && c.id !== "lead");
	return usable.find((c) => c.provider && c.model && c.reasoningEffort && c.maxTokens > 0)
		?? usable.find((c) => c.provider && c.model)
		?? null;
}

test("no role_id leaves args untouched (inherit the Lead)", () => {
  assert.equal(roleCardFile(), join(homedir(), ".dsh", "teams", "roles.json"));
  const args = { name: "a", prompt: "hi" };
  assert.equal(applyRoleCard(args), args);
});

test("unknown role_id is rejected with an actionable message", () => {
  assert.throws(() => applyRoleCard({ role_id: "no-such-role", prompt: "x" }), /role_id 不存在：no-such-role/);
});

test("missing role library is reported, not silently ignored", () => {
  const prev = process.env.DSH_TEAM_ROLES_FILE;
  process.env.DSH_TEAM_ROLES_FILE = join(tmpdir(), "dsh-rolecard-does-not-exist.json");
  try {
    assert.throws(() => applyRoleCard({ role_id: "planner-sol", prompt: "x" }), /读不到角色库/);
  } finally {
    if (prev === undefined) delete process.env.DSH_TEAM_ROLES_FILE; else process.env.DSH_TEAM_ROLES_FILE = prev;
  }
});

test("a real card fills provider/model/effort/token cap and prepends its prompt", () => {
  const card = pickEnabledCard();
  assert.ok(card, "the mirror must contain at least one enabled card (e.g. executor-ds)");
  const merged = applyRoleCard({ role_id: card.id, name: "p", prompt: "TASK TEXT" });
  assert.equal(merged.agentProvider, card.provider);
  assert.equal(merged.agentModel, card.model);
  assert.equal(merged.agentReasoningEffort, card.reasoningEffort);
  assert.equal(merged.agentMaxTokens, card.maxTokens);
  assert.ok(merged.prompt.includes("TASK TEXT"), "task prompt must survive");
  assert.ok(merged.prompt.startsWith(String(card.prompt ?? "").trim()), "card prompt must lead");
});

test("explicit agent* arguments beat the card", () => {
  const card = pickEnabledCard();
  assert.ok(card, "the mirror must contain at least one enabled card (e.g. executor-ds)");
  const merged = applyRoleCard({ role_id: card.id, prompt: "t", agentModel: "explicit-model", agentReasoningEffort: "low" });
  assert.equal(merged.agentModel, "explicit-model");
  assert.equal(merged.agentReasoningEffort, "low");
  assert.equal(merged.agentProvider, card.provider, "unspecified fields still come from the card");
});

test("disabled cards are refused", () => {
  const prev = process.env.DSH_TEAM_ROLES_FILE;
  const file = join(tmpdir(), "dsh-rolecard-disabled-" + process.pid + ".json");
  writeFileSync(file, JSON.stringify({ version: 1, roles: [{ id: "disabled-card", enabled: false, prompt: "x" }] }), "utf8");
  process.env.DSH_TEAM_ROLES_FILE = file;
  try {
    assert.throws(() => applyRoleCard({ role_id: "disabled-card", prompt: "x" }), /已禁用/);
  } finally {
    if (prev === undefined) delete process.env.DSH_TEAM_ROLES_FILE; else process.env.DSH_TEAM_ROLES_FILE = prev;
    rmSync(file, { force: true });
  }
});

test("spawnAgentOptions folds four agent* args and keeps inherit semantics", () => {
  assert.equal(spawnAgentOptions({}), undefined);
  const partial = spawnAgentOptions({ agentModel: "m" });
  assert.equal(partial.provider, undefined);
  assert.equal(partial.model, "m");
  assert.equal(partial.reasoningEffort, undefined);
  assert.equal(partial.maxTokens, undefined);
  const full = spawnAgentOptions({ agentProvider: "p", agentModel: "m", agentReasoningEffort: "high", agentMaxTokens: 8000 });
  assert.equal(full.provider, "p");
  assert.equal(full.model, "m");
  assert.equal(full.reasoningEffort, "high");
  assert.equal(full.maxTokens, 8000);
});
