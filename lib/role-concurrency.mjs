/**
 * Per-role concurrency gate for team_spawn.
 *
 * Role cards may set `maxConcurrent` to a positive integer; 0 / missing / invalid
 * means unlimited. A role at its cap rejects new spawns until an active
 * activation's result settles (or activation fails to start).
 *
 * The gate is intentionally synchronous: reserve() performs the limit check and
 * slot reservation in one call, so concurrently issued spawns (for example via
 * Promise.all in a PTC program) cannot both pass the check before either reserves.
 */

/** Normalize a role's maxConcurrent: positive integer limit, or 0 for unlimited. */
export function normalizeMaxConcurrent(value) {
	const n = Math.floor(Number(value));
	return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Create the shared per-role slot gate (one instance per plugin apply). */
export function createRoleSlotGate() {
	/** @type {Map<string, Map<object, { name: string|null, childId: string|null, startedAt: number }>>} */
	const activeByRole = new Map();
	return {
		/**
		 * Check-and-reserve one slot synchronously. No await may separate the check
		 * and the reservation. `name` is only for the busy error message.
		 */
		reserve(roleId, limitValue, name = null) {
			const limit = normalizeMaxConcurrent(limitValue);
			const unlimited = { ok: true, limit: 0, unlimited: true, release() {}, attach() {} };
			if (limit === 0) return unlimited;
			let slots = activeByRole.get(roleId);
			if (slots === void 0) {
				slots = new Map();
				activeByRole.set(roleId, slots);
			}
			if (slots.size >= limit) {
				return { ok: false, limit, active: Array.from(slots.values()).map((entry) => entry.name).filter(Boolean) };
			}
			const entry = { name: name || roleId, childId: null, startedAt: Date.now() };
			slots.set(entry, entry);
			let released = false;
			const release = () => {
				if (released) return;
				released = true;
				const current = activeByRole.get(roleId);
				if (current === void 0) return;
				current.delete(entry);
				if (current.size === 0 && activeByRole.get(roleId) === current) activeByRole.delete(roleId);
			};
			return {
				ok: true, limit,
				/** Bind the real member name / child session id once startActivation returns. */
				attach(actualName, childId) {
					if (actualName) entry.name = String(actualName);
					if (childId) entry.childId = String(childId);
				},
				release
			};
		},
		/** Currently occupied slots for a role (test/diagnostics helper). */
		activeCount(roleId) {
			return activeByRole.get(roleId)?.size ?? 0;
		},
		/** Active member names for a role (diagnostics helper). */
		activeNames(roleId) {
			return Array.from(activeByRole.get(roleId)?.values() ?? []).map((entry) => entry.name).filter(Boolean);
		}
	};
}
