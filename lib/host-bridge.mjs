/**
 * Host bridge for unpatched ("stock") DSH hosts.
 *
 * Stock dsh-experimental-agent-team forwards a teammate request to
 * `ctx.subagents.startActivation({ request: { prompt, parent, ... } })` without
 * the role-card `agentPreset` / `agentOptions` fields. This bridge wraps
 * `subagents.startActivation` and injects those two fields only when the
 * activation's `request.prompt` array is one this plugin registered for a
 * spawn. Already-forwarded fields are never overwritten (so a patched host
 * keeps its native behaviour), and unrelated activations pass through
 * untouched.
 *
 * Shared state lives under `globalThis[Symbol.for(...)]` so hot-reloaded
 * copies of this module reuse the same prompt-blocks registry and never wrap
 * the same service twice. `attach()` never throws; a failure is recorded and
 * surfaced through `status()`.
 */

const SHARED_KEY = Symbol.for("dsh-subagent-rolematrix.host-bridge.v1");

function sharedState() {
	let state = globalThis[SHARED_KEY];
	if (!state || typeof state !== "object") {
		state = { registry: new WeakMap(), attached: new WeakMap() };
		globalThis[SHARED_KEY] = state;
	}
	if (!(state.registry instanceof WeakMap)) state.registry = new WeakMap();
	if (!(state.attached instanceof WeakMap)) state.attached = new WeakMap();
	return state;
}

function errorText(error) {
	return String(error?.message ?? error);
}

/**
 * Create one bridge instance. Register prompt-block arrays before spawning and
 * release them in a finally block; attach to the host's `subagents` service.
 *
 * @param {{ warn?: (reason: string) => void }} [options]
 */
export function createSubagentsPresetBridge(options = {}) {
	const shared = sharedState();
	const token = {};
	const entries = new Map();
	const attachedServices = new Set();
	let wrapped = 0;
	let reason = "";

	const note = (text) => {
		reason = text;
		try {
			options.warn?.(text);
		} catch {
			/* diagnostics only */
		}
	};

	const register = (promptBlocks, entry = {}) => {
		try {
			if (!promptBlocks || (typeof promptBlocks !== "object" && typeof promptBlocks !== "function")) return false;
			const agentPreset = entry?.agentPreset === undefined ? undefined : entry.agentPreset;
			const agentOptions = entry?.agentOptions === undefined ? undefined : entry.agentOptions;
			if (agentPreset === undefined && agentOptions === undefined) return false;
			const value = { agentPreset, agentOptions };
			shared.registry.set(promptBlocks, value);
			entries.set(promptBlocks, value);
			return true;
		} catch (error) {
			note("register failed: " + errorText(error));
			return false;
		}
	};

	const release = (promptBlocks) => {
		try {
			const own = entries.get(promptBlocks);
			if (own && shared.registry.get(promptBlocks) === own) shared.registry.delete(promptBlocks);
			entries.delete(promptBlocks);
		} catch {
			/* release must never throw */
		}
	};

	const attach = (subagents) => {
		try {
			if (!subagents || typeof subagents !== "object" || typeof subagents.startActivation !== "function") {
				note("subagents service unavailable: startActivation missing");
				return false;
			}
			const existing = shared.attached.get(subagents);
			if (existing) {
				existing.owners.add(token);
				attachedServices.add(subagents);
				reason = "";
				return true;
			}
			const original = subagents.startActivation;
			const wrapper = function bridgedStartActivation(spec, ...rest) {
				let nextSpec = spec;
				try {
					const request = spec && typeof spec === "object" ? spec.request : undefined;
					const prompt = request && typeof request === "object" ? request.prompt : undefined;
					if (prompt && typeof prompt === "object") {
						const value = shared.registry.get(prompt);
						if (value) {
							const lacksPreset = request.agentPreset === undefined;
							const lacksOptions = request.agentOptions === undefined;
							if ((lacksPreset && value.agentPreset !== undefined) || (lacksOptions && value.agentOptions !== undefined)) {
								const nextRequest = { ...request };
								if (lacksPreset && value.agentPreset !== undefined) nextRequest.agentPreset = value.agentPreset;
								if (lacksOptions && value.agentOptions !== undefined) nextRequest.agentOptions = value.agentOptions;
								nextSpec = { ...spec, request: nextRequest };
							}
						}
					}
				} catch {
					/* fail-open: call the original with the untouched spec */
					nextSpec = spec;
				}
				return original.call(this, nextSpec, ...rest);
			};
			subagents.startActivation = wrapper;
			shared.attached.set(subagents, { original, wrapper, owners: new Set([token]) });
			attachedServices.add(subagents);
			wrapped += 1;
			reason = "";
			return true;
		} catch (error) {
			note("attach failed: " + errorText(error));
			return false;
		}
	};

	const detach = () => {
		try {
			for (const subagents of [...attachedServices]) {
				const rec = shared.attached.get(subagents);
				if (rec) {
					rec.owners.delete(token);
					if (rec.owners.size === 0) {
						if (subagents.startActivation === rec.wrapper) subagents.startActivation = rec.original;
						shared.attached.delete(subagents);
					}
				}
				attachedServices.delete(subagents);
			}
			for (const [promptBlocks, value] of [...entries]) {
				if (shared.registry.get(promptBlocks) === value) shared.registry.delete(promptBlocks);
			}
			entries.clear();
			wrapped = 0;
			reason = "";
		} catch (error) {
			note("detach failed: " + errorText(error));
		}
	};

	const status = () => ({
		attached: attachedServices.size > 0,
		wrapped: wrapped > 0,
		reason: reason || null,
		registrations: entries.size,
	});

	return { register, release, attach, detach, status };
}
