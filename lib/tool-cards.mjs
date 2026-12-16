/**
 * Pure helpers for "tool cards": role cards that wrap one MCP server as a
 * delegated worker. Tool workers only serve mechanical, high-volume, repetitive,
 * low-difficulty MCP work (batch tasks / long lists / large-schema batch
 * processing). Kept free of host imports so they can be unit-tested.
 */

import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const TOOL_WORKER_SKILL = "team-mcp-worker";

const isToolCard = (role) => role?.kind === "tool";
const lifecycleOf = (role) => role?.lifecycle ?? (isToolCard(role) ? "warm" : "once");
const trimmed = (value) => (typeof value === "string" ? value.trim() : "");

function escapeRegExp(text) {
	return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Skill summaries ([{ name, description? }]) that belong to one MCP server:
 * name looks like mcp-<server>/mcp_<server>, or the description mentions mcp__<server>__.
 */
export function matchMcpSkills(serverName, summaries) {
	const name = trimmed(serverName);
	if (name === "") return [];
	const pattern = new RegExp("^mcp[-_]" + escapeRegExp(name) + "([-_]|$)", "i");
	const marker = "mcp__" + name + "__";
	const out = [];
	for (const summary of Array.isArray(summaries) ? summaries : []) {
		const skillName = trimmed(summary?.name);
		if (skillName === "") continue;
		if (pattern.test(skillName) || String(summary?.description ?? "").includes(marker)) {
			if (!out.includes(skillName)) out.push(skillName);
		}
	}
	return out;
}

/**
 * Skills a role must load: tool cards always get the worker skill plus their
 * extra skills and matching MCP skills; agent cards get none.
 */
export function resolveSkillNames(role, summaries) {
	if (!isToolCard(role)) return [];
	const out = [];
	const add = (value) => {
		const name = trimmed(value);
		if (name !== "" && !out.includes(name)) out.push(name);
	};
	add(TOOL_WORKER_SKILL);
	for (const name of Array.isArray(role.skills) ? role.skills : []) add(name);
	for (const name of matchMcpSkills(role.mcp?.serverName, summaries)) add(name);
	return out;
}

/** Enabled tool cards with an MCP serverName: [{ id, role }]. */
export function enabledToolCards(roles) {
	const entries = Array.isArray(roles)
		? roles.filter((role) => role !== null && typeof role === "object").map((role) => [role.id, role])
		: roles !== null && typeof roles === "object" ? Object.entries(roles) : [];
	const out = [];
	for (const [id, role] of entries) {
		if (!role || typeof role !== "object") continue;
		if (role.enabled === false || role.kind !== "tool") continue;
		if (trimmed(role.mcp?.serverName) === "") continue;
		out.push({ id: String(id ?? role.id ?? ""), role });
	}
	return out;
}

function truncate(text, max) {
	const flat = String(text ?? "").replace(/\s+/g, " ").trim();
	return flat.length > max ? flat.slice(0, max) + "…" : flat;
}

/**
 * System-prompt section telling the Lead which MCP tool workers exist.
 * Empty string when there are no enabled tool cards. Shown even with team switch off.
 */
export function buildToolWorkerSection(roles) {
	const cards = enabledToolCards(roles);
	if (cards.length === 0) return "";
	const lines = [
		"【工具子代理（仅限机械/大量/重复/低难度 MCP 批处理）】",
		"只用于机械、大量、重复、低难度、很费 token 的 MCP 操作（如批量任务/长列表/大 schema 批处理）；Blender 视觉迭代、MATLAB 小 schema、普通交互、需要大量 lead 交流的任务不要用。主会话 MCP 由懒加载 MCP 插件管理，本插件不再自动卸载主 MCP。需要批处理时委派：team_spawn({ action: \"spawn\", role_id: \"<id>\", name: \"<唯一名>\", description: \"...\", prompt: \"<完整任务书>\" })。团队开关关闭时也可用；同一 MCP 同时只允许一个活跃 worker；任务书 ≤1600 字符：目标/写集/验收命令/已知与已读清单/禁区；计划任务用 plan_path+plan_section 只注入一节。"
	];
	for (const { id, role } of cards) {
		lines.push("- " + id + "：MCP " + trimmed(role.mcp?.serverName) + " · " + (truncate(role.description, 80) || "（无描述）") + "（" + lifecycleOf(role) + "）");
	}
	return lines.join("\n");
}

/**
 * Persona prefix for a tool-card preset. MUST load the listed skills first,
 * use only exposed tools, report errors verbatim and finish with a short receipt.
 * mcpMissing: true when role.mcp.serverName is absent or no matching MCP config was detected.
 */
export function buildToolWorkerPersona(role, { skillNames, mcpMissing } = {}) {
	const name = String(role?.name ?? role?.id ?? "工具子代理");
	const description = String(role?.description ?? "").trim();
	const serverName = trimmed(role?.mcp?.serverName);
	const skills = (Array.isArray(skillNames) ? skillNames : []).map((s) => trimmed(s)).filter(Boolean);
	let text = "你是" + name + "。" + (description ? description + " " : "");
	text += "你是工具子代理（MCP 工具 worker" + (serverName ? "，MCP 服务器 " + serverName + "），工具名以 mcp__" + serverName + "__ 开头。" : "）。");
	text += "你只用于机械、大量、重复、低难度的 MCP 批处理（批量任务/长列表/大 schema）；Blender 视觉迭代、MATLAB 小 schema、普通交互或需要大量与 lead 交流的任务直接报告不适合。";
	if (mcpMissing) {
		text += serverName
			? "注意：本机未检测到 MCP 服务器 " + serverName + " 的配置，本 preset 没有挂载该 MCP 行；如任务需要其工具，直接报告配置缺失，不要假装调用。"
			: "注意：角色卡缺少 mcp.serverName 或未检测到对应 MCP 配置，本 preset 没有挂载 MCP 行；如任务需要 MCP 工具，直接报告配置缺失。";
	}
	text += "只用本 preset 曝露的工具；先看任务书已知事实与已读清单，不重读已读文件全文、只读目标段，不重复已给的检查；只改 writeScope 内文件，不做无关重构；按规格一次 write 写完整文件，单模块 ≤10 步、最多 1 次集中修复编辑；只跑一次任务书给的验收/公共测试，禁止新建临时测试/probe/夹具或额外验证脚本；";
	if (skills.length > 0) text += "开工前必须先用 skill 工具加载技能：" + skills.join("、") + "；";
		text += "不要猜测未曝露的工具或参数；报错原样回传，不改写；结束时给一行 JSON 回执（≤500 字）：status / files / verify / result / notes / report（完整报告写文件只给路径）。";
	return text;
}

const LIFECYCLE_RANK = { once: 0, warm: 1 };

/**
 * Which members may be retired. members: agentTeams.listMembers rows;
 * tasks: listTasks rows; lifecycleOf(name) -> "once" | "warm" | "keep";
 * target: optional member name (ignores lifecycle); allowKeep: keep cards eligible when true.
 * idleOf(name) -> lastActiveMs | undefined; minIdleMs > 0 enables the idle threshold
 * (only for non-target members); now defaults to Date.now().
 * Returns { retirable: names (once first, then warm/unknown), skipped: [{ name, reason }] }.
 */
export function pruneCandidates({ members, tasks, lifecycleOf: lifecycleFor, target, allowKeep, idleOf, minIdleMs, now } = {}) {
	const taskRows = Array.isArray(tasks) ? tasks : [];
	const targetName = trimmed(target);
	const retirable = [];
	const skipped = [];
	for (const member of Array.isArray(members) ? members : []) {
		if (!member || typeof member !== "object") continue;
		const name = String(member.name ?? "");
		if (name === "") continue;
		if (targetName !== "" && name !== targetName) continue;
		if (member.role === "lead") continue;
		if (member.phase === "failed" || member.phase === "retired") continue;
		if (member.status === "running" || member.status === "provisioning") {
			skipped.push({ name, reason: "忙碌中" });
			continue;
		}
		const busy = taskRows.some((task) => (task?.status === "pending" || task?.status === "in_progress")
			&& (task?.ownerName === name || (member.id !== undefined && task?.ownerId === member.id)));
		if (busy) {
			skipped.push({ name, reason: "有待办任务" });
			continue;
		}
		const lifecycle = targetName !== "" ? "once" : lifecycleFor?.(name);
		if (targetName === "" && lifecycle === "keep" && allowKeep !== true) {
			skipped.push({ name, reason: "常驻角色" });
			continue;
		}
		// Idle threshold: automatic paths only (minIdleMs > 0), never for an explicit target.
		const minIdle = Number(minIdleMs);
		if (targetName === "" && Number.isFinite(minIdle) && minIdle > 0) {
			const lastActive = typeof idleOf === "function" ? idleOf(name) : undefined;
			if (typeof lastActive !== "number" || !Number.isFinite(lastActive)) {
				skipped.push({ name, reason: "挂机时长未知" });
				continue;
			}
			const current = Number.isFinite(Number(now)) ? Number(now) : Date.now();
			if (current - lastActive < minIdle) {
				skipped.push({ name, reason: "未到挂机阈值" });
				continue;
			}
		}
		retirable.push({ name, rank: LIFECYCLE_RANK[lifecycle] ?? 1 });
	}
	retirable.sort((a, b) => a.rank - b.rank);
	return { retirable: retirable.map((row) => row.name), skipped };
}

/** Built-in skill registered by the host plugin so workers can load it with the skill tool. */
export const TEAM_MCP_WORKER_SKILL = {
	name: "team-mcp-worker",
	description: "工具子代理（MCP 工具 worker）开工规程：仅用于机械、大量、重复、低难度的 MCP 批处理；预检技能与 MCP 工具、调用、原样报错、最终回执。",
	whenToUse: "机械/大量/重复/低难度的 MCP 批处理任务开工前加载（视觉迭代/普通交互不要用）",
	source: "builtin:dsh-subagent-rolematrix",
	content: [
		"# team-mcp-worker",
		"1. 适用：机械、大量、重复、低难度的 MCP 批处理（批量任务/长列表/大 schema）；Blender 视觉迭代、MATLAB 小 schema、普通交互/需大量 lead 交流的任务不适用，直接报告。开工前确认本技能与角色卡要求的其它 MCP 技能已加载，并确认所需 MCP 工具（前缀 mcp__<server>__）在工具表里。",
		"2. 只调用曝露的 MCP 工具；参数照工具 schema，不猜测、不编造结果。",
		"3. 工具报错原样回传（保留 code 与 message），不要改写或忽略。",
		"4. 任务书已给已知事实/已读清单时不重读全文，只读目标段；不重复已给的检查；只改 writeScope 内文件；按规格一次 write 写完整文件，单模块 ≤10 步、最多 1 次集中修复编辑；只跑一次任务书给的验收/公共测试，禁止新建临时测试/probe/夹具或额外验证脚本；不做无关重构；缺信息在回执 needs_section/notes 说明。",
		"5. 完成后回一行回执：status / files / verify / result / notes（≤500 字，完整报告写 report 文件只给路径）。"
	].join("\n")
};

/** Back-compat alias used by the spec. */
export function builtinSkillContent() {
	return TEAM_MCP_WORKER_SKILL;
}

// ---------------------------------------------------------------------------
// v2 auto-prune config + idle helpers
// ---------------------------------------------------------------------------

const unwrapField = (field) => {
	if (field === undefined || field === null) return undefined;
	if (typeof field.get === "function") return field.get();
	return field;
};

/**
 * Normalize auto-prune settings. Invalid values fall back to defaults:
 * idleMinutes default 30 (valid 0..1440, 0 = no idle limit),
 * intervalMinutes default 10 (valid 0..240, 0 = only at team_spawn when full),
 * autoPrune default true.
 */
export function normalizeAutoPruneConfig(config) {
	const raw = config !== null && typeof config === "object" ? config : {};
	const autoPrune = unwrapField(raw.autoPrune) !== false;
	const rawIdle = Number(unwrapField(raw.autoPruneIdleMinutes));
	const idleMinutes = Number.isFinite(rawIdle) && rawIdle >= 0 && rawIdle <= 1440 ? Math.trunc(rawIdle) : 30;
	const rawInterval = Number(unwrapField(raw.autoPruneIntervalMinutes));
	const intervalMinutes = Number.isFinite(rawInterval) && rawInterval >= 0 && rawInterval <= 240 ? Math.trunc(rawInterval) : 10;
	return { autoPrune, idleMinutes, intervalMinutes };
}

/**
 * Last-active timestamp from the member's session log mtime:
 * <root>/<workspace>/session-<id>/session.v4.jsonl.zstd (also plain .jsonl / unprefixed dir).
 * Returns undefined when no matching session file exists.
 */
export function sessionLastActiveMs(sessionId, { root = join(homedir(), ".dsh", "sessions") } = {}) {
	const wanted = trimmed(sessionId);
	if (wanted === "") return undefined;
	const variants = new Set([wanted, wanted.startsWith("session-") ? wanted.slice("session-".length) : "session-" + wanted]);
	let latest;
	let workspaces = [];
	try { workspaces = readdirSync(root, { withFileTypes: true }); } catch { return undefined; }
	for (const workspace of workspaces) {
		if (!workspace.isDirectory()) continue;
		const wsDir = join(root, workspace.name);
		let sessions = [];
		try { sessions = readdirSync(wsDir, { withFileTypes: true }); } catch { continue; }
		for (const session of sessions) {
			if (!session.isDirectory() || !variants.has(session.name)) continue;
			const dir = join(wsDir, session.name);
			let files = [];
			try { files = readdirSync(dir); } catch { continue; }
			for (const name of files) {
				if (!/^session(\.[A-Za-z0-9_-]+)*\.jsonl(\.zstd)?$/.test(name)) continue;
				try {
					const mtime = statSync(join(dir, name)).mtimeMs;
					if (latest === undefined || mtime > latest) latest = mtime;
				} catch { /* ignore */ }
			}
		}
	}
	return latest;
}

/**
 * Periodic auto-prune timer. Every intervalMinutes it iterates agents.list()
 * and calls pruneGroup(lead, undefined, { minIdleMs }) for leads that have
 * teammates. autoPrune=false / intervalMinutes=0 → no timer (no-op disposer).
 * Returns a disposer that clears the interval (idempotent).
 */
export function startAutoPruneTimer({ getConfig, getAgents, teams, pruneGroup, setIntervalFn = setInterval, clearIntervalFn = clearInterval, onError } = {}) {
	const initial = normalizeAutoPruneConfig(typeof getConfig === "function" ? getConfig() : {});
	if (initial.intervalMinutes <= 0) return () => {};
	const tick = async () => {
		try {
			const cfg = normalizeAutoPruneConfig(typeof getConfig === "function" ? getConfig() : {});
			if (!cfg.autoPrune) return;
			const agentsService = typeof getAgents === "function" ? getAgents() : undefined;
			const list = typeof agentsService?.list === "function" ? agentsService.list() : [];
			const teamService = typeof teams === "function" ? teams() : teams;
			const minIdleMs = cfg.idleMinutes > 0 ? cfg.idleMinutes * 60000 : 0;
			for (const agent of Array.from(list ?? [])) {
				let members = [];
				try {
					if (typeof teamService?.listMembers === "function") members = teamService.listMembers(agent) ?? [];
				} catch { continue; }
				const hasTeammate = Array.isArray(members) && members.some((m) => m && m.role !== "lead" && m.phase !== "retired" && m.phase !== "failed");
				if (!hasTeammate) continue;
				try { await pruneGroup?.(agent, undefined, { minIdleMs }); } catch { /* one lead's failure must not stop the rest */ }
			}
		} catch (error) { try { onError?.(error); } catch { /* ignore */ } }
	};
	const handle = setIntervalFn(() => { void tick(); }, initial.intervalMinutes * 60000);
	if (handle && typeof handle.unref === "function") handle.unref();
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		clearIntervalFn(handle);
	};
}
