export function verdictGate({ role, callerSessionId, callerParentSession, leadSessionId, ownSwitchOn, leadSwitchOn, serviceAvailable }) {
	const hasParent = typeof callerParentSession === "string" && callerParentSession !== "";
	if (role === "lead") return { allowed: true };
	if (hasParent ? leadSwitchOn === true : ownSwitchOn === true) return { allowed: true };
	return { allowed: false, reason: "本会话不是团队 lead 且团队未开启：请把 findings 原样发给 lead，由 lead 在已开启团队的会话代落库（不要重复重试本工具）"
		+ `（诊断：role=${role ?? "?"}, parent=${hasParent ? "yes" : "no"}, ownSwitch=${ownSwitchOn === true}, leadSwitch=${leadSwitchOn === true}, svc=${serviceAvailable === true}）` };
}

// Read-only role helpers may remain usable if the optional team service is absent.
// Do not change verdictGate's stricter write-path behavior.
export function readOnlyGate(facts) {
 if (facts.serviceAvailable === false) return { allowed: true, gate: { mode: "degraded", reason: "team service unavailable" } };
 if (verdictGate(facts).allowed) return { allowed: true, gate: { mode: "identity" } };
 return { allowed: false, reason: "本会话未开启团队模式：点输入框右侧「团队」开关后重试（开关按会话独立，默认关闭）。" };
}

// 只回答"是不是自评"。冒用 lead 名义（非 lead 传 reviewer=lead/leadSessionId）由调用方在写盘前拦截（index.js:1137），
// 不在此处判断，否则会把 lead 用 lead 名义评自己产物的自评也放过去。
export function isSelfReview({ reviewer, executedBy }) {
	if (typeof reviewer !== "string" || reviewer === "") return false;
	return reviewer === executedBy;
}
