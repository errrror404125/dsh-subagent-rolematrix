/**
 * v5 task-brief lint: length + required-element reminders. Never blocks or truncates.
 * Pure module (no host imports).
 */

export const BRIEF_MAX_CHARS = 1800;
export const BRIEF_RECOMMENDED_CHARS = 1600;

export const BRIEF_WARNING_TEXT = Object.freeze({
	brief_too_long: "任务书超过 1800 字符：建议 ≤1600 字符，长内容写文件只给路径",
	missing_acceptance: "缺验收要素：给出可直接复制的验收/test 命令与期望输出",
	missing_write_scope: "缺写集要素：写明 writeScope / 只改 / 允许改 / 禁改",
	missing_context_packet: "缺上下文包：给出已知事实、已读清单或背景/hash"
});

const ACCEPTANCE_PATTERN = /验收|test|命令|verify|npm |node |pytest|断言|期望输出|powershell|pwsh/i;
const WRITE_SCOPE_PATTERN = /writeScope|write_scope|writeScopes|write_scopes|只改|允许改|文件白名单|禁改|禁区|写集/i;
const CONTEXT_PACKET_PATTERN = /已知|已读|上下文|背景|hash|上下文包|read\s*list|context\s*packet/i;
const CJK_PATTERN = /[\u3400-\u9fff\uf900-\ufaff]/g;

/**
 * Rough token estimate: one token per CJK character plus one per 4 other chars.
 * Cheap and monotonic; only meant for budget awareness.
 */
export function estimateTokens(text) {
	const s = String(text ?? "");
	const cjk = (s.match(CJK_PATTERN) ?? []).length;
	return cjk + Math.ceil((s.length - cjk) / 4);
}

/**
 * lintBrief(text) -> { chars, estTokens, warnings:[code...] }
 * warnings codes: brief_too_long, missing_acceptance, missing_write_scope, missing_context_packet.
 */
export function lintBrief(text) {
	const s = typeof text === "string" ? text : String(text ?? "");
	const warnings = [];
	if (s.length > BRIEF_MAX_CHARS) warnings.push("brief_too_long");
	if (!ACCEPTANCE_PATTERN.test(s)) warnings.push("missing_acceptance");
	if (!WRITE_SCOPE_PATTERN.test(s)) warnings.push("missing_write_scope");
	if (!CONTEXT_PACKET_PATTERN.test(s)) warnings.push("missing_context_packet");
	return { chars: s.length, estTokens: estimateTokens(s), warnings };
}
