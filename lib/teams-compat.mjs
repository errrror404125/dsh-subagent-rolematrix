/**
 * Rolematrix team-service compatibility layer for DSH 0.4+.
 *
 * DSH 0.4 removed Team-specific creation / roster / messaging / wait APIs from
 * `ctx.agentTeams`; teammates are now ordinary subagents addressed by Session id.
 * Rolematrix's tools still speak the 0.2 team-service dialect, so this adapter
 * exposes that dialect on top of `ctx.subagents` + the slimmed 0.4 task board.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createTeamsCompat(teams, subagents) {
  const real = teams ?? {};
  const sub = subagents;
  const has = (name) => typeof real?.[name] === "function";
  const root = (agent) => sub.rootOf(agent);
  const leadSessionId = (agent) => String(root(agent)?.id ?? agent?.id ?? "");

  const listMembers = async (agent) => {
    if (has("listMembers")) return (await real.listMembers(agent)) ?? [];
    const r = root(agent);
    const rows = await sub.listDescendants(r.id);
    const out = [{ id: r.id, sessionId: r.id, name: "lead", role: "lead", phase: "active", status: "idle", activity: "inactive" }];
    for (const row of rows ?? []) {
      if (!row || row.kind !== "child") continue;
      const running = row.activity === "running";
      out.push({
        id: row.id, sessionId: row.id,
        name: row.path ?? row.name ?? row.label ?? String(row.id),
        role: "teammate",
        phase: running ? "active" : "idle",
        status: running ? "running" : "idle",
        activity: row.activity, mode: row.mode, label: row.label, path: row.path,
        description: row.label,
      });
    }
    return out;
  };

  const findTargetId = async (agent, target, signal) => {
    const wanted = String(target ?? "").trim();
    if (wanted === "") throw new Error("target 不能为空");
    if (wanted === "lead") return root(agent).id;
    const members = await listMembers(agent);
    const direct = members.find((m) => String(m.id ?? "") === wanted);
    if (direct?.id) return direct.id;
    const named = members.find((m) => m.name === wanted);
    if (named?.id) return named.id;
    return await sub.resolveName(agent, wanted, signal);
  };

  const compat = {
    membership: (agent) => {
      const r = root(agent);
      return { role: String(r?.id ?? "") === String(agent?.id ?? "") ? "lead" : "member", root: r };
    },
    listMembers,
    async spawnTeammate(agent, options = {}) {
      const prompt = Array.isArray(options.prompt)
        ? options.prompt
        : [{ type: "text", text: String(options.prompt ?? "") }];
      const spec = {
        provider: options.provider ?? (options.context === "fork" ? "fork" : "spawn"),
        label: String(options.description ?? options.name ?? "teammate").slice(0, 120),
        prompt,
        parent: agent,
        signal: options.signal,
        delivery: "parent",
      };
      if (typeof options.name === "string" && options.name !== "") spec.name = options.name;
      if (options.agentPreset !== undefined) spec.agentPreset = options.agentPreset;
      if (options.agentOptions !== undefined) spec.agentOptions = options.agentOptions;
      const activation = await sub.startActivation(spec);
      return { member: { id: activation.childId, sessionId: activation.childId, name: activation.name, role: "teammate", phase: "active", status: "provisioning" } };
    },
    async sendMessage(agent, request = {}) {
      const id = await findTargetId(agent, request.target, request.signal);
      const content = Array.isArray(request.content)
        ? request.content
        : [{ type: "text", text: String(request.content ?? "") }];
      return await sub.sendMessage(agent, id, content, { signal: request.signal });
    },
    async interrupt(agent, target) {
      const id = await findTargetId(agent, target);
      sub.interrupt(id, { kind: "ancestor", agent });
    },
    // DSH 0.4 has no member roster/limit; retiring is a soft stop of a running member.
    async retireTeammate(agent, target) {
      try {
        const members = await listMembers(agent);
        const member = members.find((m) => m.name === target || String(m.id ?? "") === target);
        if (member && member.status === "running" && member.id !== root(agent).id) {
          sub.interrupt(member.id, { kind: "ancestor", agent });
        }
      } catch { /* best effort: nothing to release */ }
      return { ok: true };
    },
    // Poll the tree until a member's activity changes (0.4 has no team change event).
    async waitForChange(agent, timeoutMs = 0, signal) {
      const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
      const snapshot = async () => {
        try { return (await listMembers(agent)).filter((m) => m.role !== "lead").map((m) => m.id + ":" + m.status).join("|"); } catch { return ""; }
      };
      const first = await snapshot();
      while (Date.now() < deadline) {
        if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
        await sleep(Math.min(500, Math.max(50, deadline - Date.now())));
        if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
        const now = await snapshot();
        if (now !== first) return;
      }
    },
  };
  for (const name of ["createTask", "updateTask", "getTask", "listTasks", "setEnabled"]) {
    if (has(name)) compat[name] = (...args) => real[name](...args);
  }
  return compat;
}
