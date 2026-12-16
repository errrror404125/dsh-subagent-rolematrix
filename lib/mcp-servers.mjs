/**
 * Pure helpers for discovering MCP client rows from the host configuration and
 * turning host-detected MCP configs into tool-worker presets.
 * No I/O, no machine-specific paths: everything is derived from caller data.
 * The plugin no longer auto-offloads host MCP rows; planMcpOffload is kept only
 * as a deprecated pure helper for compatibility.
 */

export const MCP_CLIENT_MODULE = "@deepseek-ai/dsh-mcp-client";

/** True for the MCP client plugin module (exact id or any scoped copy of it). */
export function isMcpClientModule(name) {
	const value = String(name ?? "");
	return value === MCP_CLIENT_MODULE || value.endsWith("/dsh-mcp-client");
}

/** Config keys that may be copied into a generated preset row. */
export const MCP_CONFIG_KEYS = Object.freeze([
	"serverName", "transport", "command", "args", "env", "cwd", "url", "headers",
	"toolCallTimeoutMs", "maxInstructionBytes", "failOnStartupError", "reconnect"
]);

/** Copy whitelisted keys only; drop undefined; always return a plain object. */
export function normalizeMcpConfig(config) {
	const out = {};
	if (config === null || typeof config !== "object" || Array.isArray(config)) return out;
	for (const key of MCP_CONFIG_KEYS) {
		if (config[key] !== undefined) out[key] = config[key];
	}
	return out;
}

function trimmed(value) {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * entries: [{ id, name, disabled, config }] from configEditor.entries()
 * pluginRows: [{ entryId, patchId, moduleName, enabled, readOnlyReason }] from pluginManager.listPlugins()
 * Returns { servers: [{ serverName, transport, enabled, config, entryId, patchId, pluginEntryId, readOnlyReason }], warnings }.
 * Duplicate serverNames are deduped, preferring the enabled row.
 */
export function collectMcpServers(entries, pluginRows) {
	const rows = Array.isArray(pluginRows) ? pluginRows : [];
	const warnings = [];
	const servers = [];
	const byName = new Map();
	for (const entry of Array.isArray(entries) ? entries : []) {
		if (!entry || !isMcpClientModule(entry.name)) continue;
		const config = normalizeMcpConfig(entry.config);
		const serverName = trimmed(config.serverName);
		if (serverName === "") {
			warnings.push("MCP client entry " + String(entry.id ?? "?") + " has no valid serverName; skipped");
			continue;
		}
		const matched = rows.find((row) => row && isMcpClientModule(row.moduleName) && row.patchId === entry.id)
			?? rows.find((row) => row && isMcpClientModule(row.moduleName) && row.entryId === entry.id)
			?? null;
		const enabled = matched ? matched.enabled === true : entry.disabled !== true;
		const server = {
			serverName,
			transport: trimmed(config.transport) || "stdio",
			enabled,
			config,
			entryId: String(entry.id ?? ""),
			patchId: matched?.patchId ?? null,
			pluginEntryId: matched?.entryId ?? null,
			readOnlyReason: matched?.readOnlyReason ?? null
		};
		const existing = byName.get(serverName);
		if (!existing) {
			byName.set(serverName, server);
			servers.push(server);
			continue;
		}
		if (!existing.enabled && server.enabled) {
			const index = servers.indexOf(existing);
			if (index >= 0) servers[index] = server;
			byName.set(serverName, server);
		} else {
			warnings.push("Duplicate MCP serverName \"" + serverName + "\"; kept the " + (existing.enabled ? "enabled" : "first") + " row");
		}
	}
	return { servers, warnings };
}

/** Public view for the HTTP route: never leak commands, env or tokens. */
export function publicMcpServer(server) {
	return { serverName: server?.serverName ?? "", transport: server?.transport ?? "stdio", enabled: server?.enabled === true };
}

/**
 * Config map for preset generation: every detected serverName -> raw config.
 * Disabled rows stay included (a tool card still needs the config while the root
 * row is offloaded); duplicates prefer the enabled row and are inserted first.
 */
export function mcpServerConfigs(servers) {
	const chosen = new Map();
	for (const server of Array.isArray(servers) ? servers : []) {
		const name = trimmed(server?.serverName);
		if (name === "" || server?.config === null || typeof server?.config !== "object") continue;
		const prev = chosen.get(name);
		if (!prev || (prev.enabled !== true && server.enabled === true)) chosen.set(name, server);
	}
	const out = {};
	for (const [name, server] of chosen) out[name] = server.config;
	return out;
}

function roleList(roles) {
	if (Array.isArray(roles)) return roles.filter((role) => role !== null && typeof role === "object");
	if (roles !== null && typeof roles === "object") {
		return Object.entries(roles).filter(([, role]) => role !== null && typeof role === "object").map(([id, role]) => ({ id, ...role }));
	}
	return [];
}

/**
 * @deprecated The plugin no longer calls this: main-session MCP is managed by
 * the lazy-loading MCP plugin, and tool workers never toggle host MCP rows.
 * Plan which detected MCP servers to disable (for enabled tool cards) and which
 * previously disabled servers to restore (when no enabled tool card needs them).
 * roles: live role records (object keyed by id or array); state: { [serverName]: { pluginEntryId } }.
 * Returns { actions, nextState, warnings }. Idempotent: an already-disabled server keeps its state.
 */
export function planMcpOffload({ roles, servers, state } = {}) {
	const list = Array.isArray(servers) ? servers : [];
	const prevState = state !== null && typeof state === "object" && !Array.isArray(state) ? state : {};
	const actions = [];
	const warnings = [];
	const nextState = {};
	const needed = new Set();
	for (const role of roleList(roles)) {
		if (role.enabled === false || role.kind !== "tool") continue;
		const name = trimmed(role.mcp?.serverName);
		if (name !== "") needed.add(name);
	}
	for (const name of needed) {
		const known = prevState[name];
		const server = list.find((row) => row?.serverName === name);
		if (!server) {
			warnings.push("MCP server not detected: " + name);
			continue;
		}
		if (server.enabled !== true) {
			if (known) {
				// Already disabled by this plugin (idempotent): keep the record for later restore.
				nextState[name] = known;
			} else {
				// Disabled by the user outside this plugin: never adopt it into nextState, so a
				// later restore cannot re-enable a row this plugin never disabled.
				warnings.push("MCP server already disabled outside this plugin; left untouched: " + name);
			}
			continue;
		}
		// Enabled (including a row we disabled earlier but the user re-enabled): disable again.
		if (server.pluginEntryId && !server.readOnlyReason) {
			actions.push({ type: "disable", serverName: name, pluginEntryId: server.pluginEntryId });
			nextState[name] = known ?? { pluginEntryId: server.pluginEntryId };
		} else {
			warnings.push("MCP server is enabled but cannot be toggled by pluginManager: " + name);
			if (known) nextState[name] = known;
		}
	}
	for (const [name, record] of Object.entries(prevState)) {
		if (needed.has(name)) continue;
		const server = list.find((row) => row?.serverName === name);
		if (!server) {
			warnings.push("MCP server not detected; dropped offload state: " + name);
			continue;
		}
		if (server.enabled === true) {
			// Already back on (e.g. the user re-enabled it); just drop the state.
		} else if (server.pluginEntryId && !server.readOnlyReason) {
			actions.push({ type: "restore", serverName: name, pluginEntryId: server.pluginEntryId });
		} else {
			warnings.push("MCP server cannot be restored (no toggleable plugin entry): " + name);
		}
	}
	return { actions, nextState, warnings };
}
