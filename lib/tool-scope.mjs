/**
 * v5 child-agent global tool-scope trimming (pure helpers; no host imports).
 *
 * A role card's `tools` whitelist used to only mount extra preset plugins; the
 * baseline global tools (team/goals/web/jobs/workflow/spawn_teammate ...) stayed
 * visible in every child. These helpers map a role card's whitelist to the GLOBAL
 * tool names and restrict the child's scoped tools view to that allowlist.
 */

/** Role-card tool key -> global tool name(s). MCP keys (cakewalk/matlab) are scoped, never mapped. */
export const ROLE_TOOL_GLOBAL_MAP = Object.freeze({
	read: Object.freeze(["read"]),
	readImage: Object.freeze(["read_image"]),
	write: Object.freeze(["write"]),
	edit: Object.freeze(["edit"]),
	applyPatch: Object.freeze(["apply_patch"]),
	search: Object.freeze(["glob", "grep"]),
	pwsh: Object.freeze(["pwsh"]),
	bash: Object.freeze(["bash"])
});

/** Same default as buildRolePreset: a tool card without `tools` gets this set. */
export const DEFAULT_TOOL_WORKER_TOOLS = Object.freeze({ read: true, write: true, search: true, pwsh: true });

/** `run_code` is reserved and never listed in an allowlist. */
export const RESERVED_GLOBAL_TOOL_NAMES = Object.freeze(["run_code"]);

const isTrimmed = (tools) => tools !== null && typeof tools === "object" && !Array.isArray(tools);

/** "role-<id>" -> "<id>"; anything else -> null. */
export function roleIdFromPreset(preset) {
	if (typeof preset !== "string") return null;
	const value = preset.trim();
	if (!value.startsWith("role-")) return null;
	const id = value.slice(5).trim();
	return id === "" ? null : id;
}

/**
 * Role id for a child agent: header.agentPreset first, then the composed preset
 * resolved from the agent's live preset binding.
 */
export function resolveChildRoleId(agent, composedPreset) {
	const candidates = [];
	const headerPreset = agent?.session?.header?.agentPreset;
	if (typeof headerPreset === "string") candidates.push(headerPreset);
	if (typeof composedPreset === "function") {
		for (const target of [agent, agent?.ctx]) {
			if (target === undefined || target === null) continue;
			try {
				const preset = composedPreset(target);
				if (typeof preset === "string") candidates.push(preset);
			} catch { /* best-effort lookup */ }
		}
	}
	for (const preset of candidates) {
		const id = roleIdFromPreset(preset);
		if (id !== null) return id;
	}
	return null;
}

/**
 * Global tool allowlist for a role card.
 * - tool card without `tools` -> DEFAULT_TOOL_WORKER_TOOLS (same as buildRolePreset);
 * - other card without a trimmed `tools` object -> null (do not restrict);
 * - trimmed card -> mapped global names (possibly [] for `{}`), never `run_code`.
 */
export function globalToolAllowlist(role) {
	if (role === null || typeof role !== "object") return null;
	const toolCard = role.kind === "tool";
	const trimmed = isTrimmed(role.tools);
	if (!toolCard && !trimmed) return null;
	const tools = toolCard ? (trimmed ? role.tools : DEFAULT_TOOL_WORKER_TOOLS) : role.tools;
	const out = [];
	for (const [key, names] of Object.entries(ROLE_TOOL_GLOBAL_MAP)) {
		if (tools[key] !== true) continue;
		for (const name of names) {
			if (RESERVED_GLOBAL_TOOL_NAMES.includes(name)) continue;
			if (!out.includes(name)) out.push(name);
		}
	}
	return out;
}

/** Keep only names the scoped view actually knows (avoid tools.restrict unknown-name throws). */
export function intersectAllowlist(mapped, known) {
	const set = known instanceof Set ? known : new Set(Array.isArray(known) ? known : known && typeof known[Symbol.iterator] === "function" ? [...known] : []);
	return (Array.isArray(mapped) ? mapped : []).filter((name) => set.has(name));
}

function agentTools(agent) {
	const ctx = agent?.ctx;
	let tools;
	try { tools = ctx?.tools; } catch { tools = undefined; }
	if (!tools && typeof ctx?.get === "function") {
		try { tools = ctx.get("tools"); } catch { tools = undefined; }
	}
	return tools;
}

/**
 * Apply the child tool-scope restriction once per agent. Never throws.
 * options: { enabled=true, isChild, roles, composedPreset, applied:WeakSet, warn }
 * Returns { applied, reason, roleId?, allow?, disposer?, error? }.
 */
export function restrictChildAgent(agent, options = {}) {
	if (agent === null || typeof agent !== "object") return { applied: false, reason: "no-agent" };
	if (options.enabled === false) return { applied: false, reason: "disabled" };
	if (options.isChild !== true) return { applied: false, reason: "not-child" };
	const applied = options.applied;
	if (applied instanceof WeakSet && applied.has(agent)) return { applied: false, reason: "already-applied" };
	const roleId = resolveChildRoleId(agent, options.composedPreset);
	if (roleId === null) return { applied: false, reason: "no-role" };
	const role = options.roles?.[roleId];
	if (role === null || typeof role !== "object") return { applied: false, reason: "role-missing", roleId };
	const mapped = globalToolAllowlist(role);
	if (mapped === null) return { applied: false, reason: "not-trimmed", roleId };
	if (applied instanceof WeakSet) applied.add(agent);
	const warn = typeof options.warn === "function" ? options.warn : () => {};
	try {
		const tools = agentTools(agent);
		if (!tools || typeof tools.restrict !== "function") {
			warn("role " + roleId + ": tools.restrict unavailable; leaving the child tool surface untouched");
			return { applied: false, reason: "no-restrict", roleId };
		}
		let view;
		try { view = typeof tools.view === "function" ? tools.view(agent) : undefined; } catch { view = undefined; }
		if (!view && agent?.ctx) {
			try { view = typeof tools.view === "function" ? tools.view(agent.ctx) : undefined; } catch { view = undefined; }
		}
		const known = view?.restrictableNames;
		if (!known) {
			warn("role " + roleId + ": scoped tools view unavailable; leaving the child tool surface untouched");
			return { applied: false, reason: "no-known-tools", roleId };
		}
		const allow = intersectAllowlist(mapped, known);
		// Non-empty whitelist that matches nothing known: do not strip every global by accident.
		if (mapped.length > 0 && allow.length === 0) {
			warn("role " + roleId + ": none of the mapped tools are known globals; leaving the child tool surface untouched");
			return { applied: false, reason: "no-known-match", roleId, mapped };
		}
		const disposer = tools.restrict({ allow });
		return { applied: true, reason: "restricted", roleId, allow, disposer };
	} catch (error) {
		const message = String(error?.message ?? error);
		warn("role " + roleId + ": restrict failed (fail-open): " + message);
		return { applied: false, reason: "error", roleId, error: message };
	}
}
