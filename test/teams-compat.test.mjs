import test from "node:test";
import assert from "node:assert/strict";
import { createTeamsCompat } from "../lib/teams-compat.mjs";

function fakeHost() {
  const calls = [];
  const root = { id: "session-lead" };
  const subagents = {
    calls,
    rootOf: (agent) => (agent && agent.id === "session-kid" ? root : agent ?? root),
    listDescendants: async (rootId) => { calls.push(["listDescendants", rootId]); return [{ kind: "child", id: "session-kid", activity: "running", name: "kid", path: "kid", label: "kid" }]; },
    startActivation: async (spec) => { calls.push(["startActivation", spec]); return { childId: "session-kid", name: "kid" }; },
    sendMessage: async (sender, id, content, options) => { calls.push(["sendMessage", id, content, options]); return "m1"; },
    interrupt: (id, authority) => { calls.push(["interrupt", id, authority]); },
    resolveName: async (agent, name) => { calls.push(["resolveName", name]); return "session-resolved"; },
  };
  const teams = { listTasks: () => ["t1"] };
  return { subagents, teams, root };
}

test("compat exposes membership and maps descendants to legacy member views", async () => {
  const { subagents, teams, root } = fakeHost();
  const compat = createTeamsCompat(teams, subagents);
  assert.equal(compat.membership(root).role, "lead");
  assert.equal(compat.membership({ id: "session-kid" }).role, "member");
  const members = await compat.listMembers(root);
  assert.deepEqual(members.map((m) => [m.name, m.role, m.status]), [["lead", "lead", "idle"], ["kid", "teammate", "running"]]);
  assert.deepEqual(compat.listTasks(), ["t1"]);
});

test("compat spawns with the 0.4 flat activation spec", async () => {
  const { subagents, teams, root } = fakeHost();
  const compat = createTeamsCompat(teams, subagents);
  const out = await compat.spawnTeammate(root, { name: "kid", description: "d", prompt: "go", context: "fork", agentPreset: "role-x", agentOptions: { maxTokens: 100 }, signal: undefined });
  assert.equal(out.member.id, "session-kid");
  const spec = subagents.calls.find((c) => c[0] === "startActivation")[1];
  assert.equal(spec.provider, "fork");
  assert.equal(spec.parent, root);
  assert.equal(spec.delivery, "parent");
  assert.equal(spec.agentPreset, "role-x");
  assert.deepEqual(spec.prompt, [{ type: "text", text: "go" }]);
});

test("compat routes sendMessage/interrupt to the resolved session id", async () => {
  const { subagents, teams, root } = fakeHost();
  const compat = createTeamsCompat(teams, subagents);
  await compat.sendMessage(root, { target: "kid", content: [{ type: "text", text: "hi" }], signal: undefined });
  assert.ok(subagents.calls.some((c) => c[0] === "sendMessage" && c[1] === "session-kid"));
  await compat.interrupt(root, "kid");
  assert.ok(subagents.calls.some((c) => c[0] === "interrupt" && c[1] === "session-kid"));
  await compat.interrupt(root, "someone-else");
  assert.ok(subagents.calls.some((c) => c[0] === "interrupt" && c[1] === "session-resolved"));
});

test("compat waitForChange returns when a member activity changes", async () => {
  const { subagents, teams, root } = fakeHost();
  const compat = createTeamsCompat(teams, subagents);
  let flip = false;
  const base = subagents.listDescendants;
  subagents.listDescendants = async (id) => { const rows = await base(id); return flip ? rows.map((r) => ({ ...r, activity: "inactive" })) : rows; };
  setTimeout(() => { flip = true; }, 120);
  const started = Date.now();
  await compat.waitForChange(root, 5000);
  assert.ok(Date.now() - started < 4000, "must return on change, not wait out the timeout");
});
