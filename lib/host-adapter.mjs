/**
 * Thin compatibility adapter between this plugin and the DSH host services.
 *
 * Host compatibility notes (0.2.x -> 0.3):
 * - Services are optional and resolved lazily through ctx.inject; a missing
 *   service must never crash apply(). collectHostServices() returns getters so
 *   callers can re-read a handle after the host swaps the service object.
 * - configEditor.entries() returns Loader Entry objects (options.id/name/config,
 *   `.disabled` getter). mcpEntriesFromConfigEditor() flattens them to plain
 *   rows and tolerates a missing or partial service.
 * - pluginManager.listPlugins() is async in 0.2.x and returns rows with
 *   entryId / patchId / moduleName / enabled / readOnlyReason. 0.3 may expose the
 *   same data synchronously; callers should `await` (await on a plain value is fine).
 * - pluginManager.setPluginEnabled(pluginEntryId, enabled) may become async;
 *   callers await it and catch per-action errors.
 * - skills.register({ name, description, content }) returns an effect disposer;
 *   skills.list({}) returns summaries. Both may reject; callers catch.
 * - agentTeams.spawnTeammate(caller, request) / retireTeammate(caller, name) /
 *   listMembers(caller) / listTasks(caller) / membership(caller) are the 0.2.x
 *   shapes; 0.3 adaptation belongs here or in the caller's try/catch only.
 * - route registration uses webServer.register({ kind: "exact", path, handler }).
 */

export const HOST_COMPAT = Object.freeze({
	dsh: "0.2.x",
	next: "0.3",
	capabilities: Object.freeze(["agentTeams", "configEditor", "pluginManager", "skills", "agents", "webServer", "agentPresets"]),
	adaptationPoints: Object.freeze([
		"configEditor.entries() -> plain {id,name,disabled,config} rows via mcpEntriesFromConfigEditor",
		"pluginManager.listPlugins() awaited; setPluginEnabled awaited per action",
		"skills.register/list wrapped in try/catch",
		"optional services resolved via ctx.inject and stored as handles"
	])
});

function readService(ctx, name) {
	if (!ctx) return undefined;
	try {
		if (typeof ctx.get === "function") {
			const value = ctx.get(name);
			if (value !== undefined) return value;
		}
	} catch { /* fall through to property access */ }
	try {
		return ctx[name];
	} catch {
		return undefined;
	}
}

/**
 * Getter handles for the optional host services. Each property is re-read on
 * access, so a handle stays valid if the host replaces the service instance.
 */
export function collectHostServices(ctx) {
	const getter = (name) => function service() { return readService(ctx, name); };
	const out = {};
	for (const name of HOST_COMPAT.capabilities) out[name] = getter(name);
	out.service = (name) => readService(ctx, name);
	return out;
}

/** Map configEditor.entries() to plain rows; never throws on a missing service. */
export function mcpEntriesFromConfigEditor(configEditor) {
	if (!configEditor || typeof configEditor.entries !== "function") return [];
	let rows;
	try {
		rows = configEditor.entries();
	} catch {
		return [];
	}
	const out = [];
	for (const entry of Array.isArray(rows) ? rows : []) {
		if (!entry || typeof entry !== "object") continue;
		const options = entry.options ?? {};
		const id = String(options.id ?? entry.id ?? "");
		if (id === "") continue;
		const disabled = typeof entry.disabled === "boolean" ? entry.disabled : options.disabled === true;
		out.push({
			id,
			name: String(options.name ?? entry.name ?? ""),
			disabled,
			config: options.config ?? entry.config ?? {}
		});
	}
	return out;
}
