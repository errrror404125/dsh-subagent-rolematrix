/**
 * dsh-subagent-rolematrix — role cards for the DSH agent-team workflow.
 *
 * The card library lives in the user settings namespace "dsh-subagent-rolematrix"
 * (~/.dsh/profiles/web/settings.yaml), so it is editable from the settings page
 * this package ships and readable by the tools below without a restart.
 *
 * @module dsh-subagent-rolematrix
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import zlib from "node:zlib";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import z from "@deepseek-ai/schemastery";
import { verdictGate, readOnlyGate, isSelfReview } from "./verdict-gate.mjs";
import { syncRolesMirror } from "./roles-mirror.mjs";
import { decideHardMode } from "./hard-mode.mjs";
import { MCP_CLIENT_MODULE, normalizeMcpConfig, collectMcpServers, publicMcpServer, mcpServerConfigs } from "./mcp-servers.mjs";
import { TOOL_WORKER_SKILL, resolveSkillNames, buildToolWorkerSection, buildToolWorkerPersona, pruneCandidates, TEAM_MCP_WORKER_SKILL } from "./tool-cards.mjs";
import { mcpEntriesFromConfigEditor } from "./host-adapter.mjs";
import { TRAIT_LIBRARY, TRAIT_GROUPS, TRAITS_ROUTE, traitsPayload } from "./traits.mjs";
import { PROMPT_PROFILES, TEAM_PROTOCOL, TEAM_CONTEXT, TEAM_ENTRY_DIRECTIVE, TEAM_WORKER_DIRECTIVE, TEAM_WORKFLOW_SKILL, resolvePromptFragments } from "./prompt-profiles.mjs";
import { normalizeAutoPruneConfig, sessionLastActiveMs, startAutoPruneTimer } from "./tool-cards.mjs";
import { restrictChildAgent } from "./tool-scope.mjs";
import { lintBrief } from "./brief-lint.mjs";
import { loadPlanSlice, composeSpawnPrompt } from "./plan-slice.mjs";
import { createSubagentsPresetBridge } from "./host-bridge.mjs";
import { createTeamsCompat } from "./teams-compat.mjs";

export const name = "dsh-subagent-rolematrix";

// v2 re-exports (values unchanged; standard profile uses them).
export { TEAM_PROTOCOL, TEAM_CONTEXT, TEAM_ENTRY_DIRECTIVE, TEAM_WORKER_DIRECTIVE, PROMPT_PROFILES, TEAM_WORKFLOW_SKILL, resolvePromptFragments, TRAITS_ROUTE, TRAIT_LIBRARY, TRAIT_GROUPS };

/** Declare the services this plugin needs; the loader then orders apply() after them. */
export const inject = ["tools"];

/** Diagnostics stay off unless DSH_TEAM_ROLES_DEBUG is set. */
const MARK = process.env.DSH_TEAM_ROLES_DEBUG ? join(homedir(), ".dsh", "teams", "logs", "apply.log") : null;
function mark(message) {
	if (MARK === null) return;
	try {
		appendFileSync(MARK, new Date().toISOString() + " " + message + "\n");
	} catch {
		/* diagnostics only */
	}
}

/** Settings namespace / configForms entry id. Keep equal to the package row id. */
export const NS = "dsh-subagent-rolematrix";

/** agent-team 缺失时的统一报错文案（附安装指引）。 */
const AGENT_TEAMS_INSTALL_HINT = "（安装指引：运行 node scripts/team.mjs install --profile web --write 并重启 DSH）";
const AGENT_TEAMS_UNAVAILABLE = "agentTeams 服务不可用" + AGENT_TEAMS_INSTALL_HINT;

export const DIMENSIONS = [
	"planning", "decomposition", "implementation", "refactor", "debugging", "testing",
	"review", "security", "docs", "research", "ui-visual", "ui-impl", "data"
];

export const DIMENSION_LABELS = {
	planning: "规划", decomposition: "拆解", implementation: "实现", refactor: "重构",
	debugging: "调试", testing: "测试", review: "评审", security: "安全", docs: "文档",
	research: "调研", "ui-visual": "视觉评审", "ui-impl": "视觉实现", data: "数据"
};

const COST_PENALTY = 0.12;

/**
 * DeepSeek 官方峰谷价（2026-11 现行）：峰值 UTC 周一至周五 01:00-04:00 与
 * 06:00-10:00（北京时间 09:00-12:00、14:00-18:00），中国法定节假日除外；
 * 其余时段全部按谷时价（约为峰值的一半）。
 */
export const DEEPSEEK_PEAK_UTC_RANGES = [[1, 4], [6, 10]];

export function isDeepSeekPeak(now = new Date(), holidays = []) {
	const day = now.getUTCDay();
	if (day === 0 || day === 6) return false;
	const ymd = now.toISOString().slice(0, 10);
	if (Array.isArray(holidays) && holidays.includes(ymd)) return false;
	const hour = now.getUTCHours() + now.getUTCMinutes() / 60;
	return DEEPSEEK_PEAK_UTC_RANGES.some(([from, to]) => hour >= from && hour < to);
}

export function isDeepSeekRole(role) {
	return /deepseek/i.test(String(role?.provider ?? "")) || /deepseek/i.test(String(role?.model ?? ""));
}

/** Seed cards; exactly two sample cards so a fresh install is usable without shipping personal cards. */
export const SEED_ROLES = {
	"example-executor": {
		name: "示例·执行者", enabled: true,
		provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "low", maxTokens: 16000,
		costTier: 1, description: "示例卡：按任务说明做最小必要改动，跑通验证并回传命令与结果",
		tags: { implementation: 4, testing: 3, docs: 3 },
		tools: { read: true, write: true, edit: true, applyPatch: true, search: true, pwsh: true },
		fallback: "", sample: true,
		prompt: "你是执行者。严格按任务说明做最小必要改动，不改范围外的文件；每步留下可复现的验证命令与真实输出。结尾只回一行 JSON 回执。"
	},
	"example-reviewer": {
		name: "示例·评审者", enabled: true,
		provider: "deepseek-official", model: "deepseek-flash", reasoningEffort: "high", maxTokens: 16000,
		costTier: 2, description: "示例卡：只读审查，找漏洞/反例/偏离验收标准并给出结构化 findings",
		tags: { review: 5, security: 4, testing: 3 },
		tools: { read: true, search: true },
		fallback: "", sample: true,
		prompt: "你是评审者。以 fresh 上下文只读审查产物，不许改文件：输出 verdict 与 findings[{severity:SEV1|SEV2|SEV3,file,line,issue,fix}]。SEV1 必须阻断；不要重写实现。"
	}
};

/** Text → dimension hints for team_role(action=suggest) when explicit tags are absent. */
const KEYWORD_DIMENSIONS = [
	[/评审|审查|review|audit/i, { review: 4, security: 3 }],
	[/安全|权限|越权|security|credential|secret/i, { security: 5 }],
	[/测试|test|spec|回归/i, { testing: 4, debugging: 2 }],
	[/重构|refactor|cleanup|拆分/i, { refactor: 4, implementation: 3 }],
	[/调试|bug|报错|崩溃|debug|fix/i, { debugging: 4 }],
	[/界面|布局|样式|ui|css|前端/i, { "ui-impl": 4, implementation: 3 }],
	[/文档|readme|教程|docs?/i, { docs: 4 }],
	[/调研|比较|资料|research|survey/i, { research: 4, docs: 2 }],
	[/数据|sql|迁移|统计|data|etl/i, { data: 4, implementation: 2 }],
	[/规划|计划|拆解|plan|design/i, { planning: 4, decomposition: 3 }],
	[/实现|功能|开发|implement|feature|code/i, { implementation: 4 }]
];

const roleSchema = (z) => z.object({
	name: z.string(),
	enabled: z.boolean().default(true),
	aestheticJudge: z.boolean().default(false),
	provider: z.string(),
	model: z.string(),
	reasoningEffort: z.string(),
	maxTokens: z.number().step(1).min(0).default(0),
	costTier: z.number().step(1).min(1).max(3).default(2),
	description: z.string().default(""),
	prompt: z.string().default(""),
	tags: z.dict(z.number()),
	/** 兜底角色 id（同一任务返工超限或评审者起不来时接手）；空 = 按全局兜底链。 */
	fallback: z.string().default(""),
	/** agent = 普通队友卡；tool = 工具卡（把某个 MCP 服务器包装成工具子代理）。 */
	kind: z.union([z.const("agent"), z.const("tool")]).default("agent"),
	/** 工具卡绑定的 MCP 服务器（serverName，与主配置的 mcp-client 行同名）。 */
	mcp: z.object({ serverName: z.string() }),
	/** 额外要求 worker 加载的技能名（工具卡）。 */
	skills: z.array(z.string()),
	/** 回收时机：once / warm / keep；缺省 tool -> warm，agent -> once。 */
	lifecycle: z.union([z.const("once"), z.const("warm"), z.const("keep")]),
	/** 示例卡标记。 */
	sample: z.boolean(),
	/**
	 * 逐工具曝露开关（工具裁剪）。缺省 = 继承父会话全工具面（不裁剪，现状行为）；
	 * 存在 = 允许清单语义：只有 === true 的键曝露给子代理 preset，缺键一律视为关。
	 * 键取自 TOOL_KEYS；设置页只回写 true 键。{} 也算裁剪（生成空工具面 preset）。
	 */
	tools: z.dict(z.boolean())
});

/**
 * Role-card library schema.
 *
 * Both fields are volatile: the Web settings page edits them through
 * `settings.mutate` and the loader swaps the values into the running plugin
 * (plugin-loader `_commitVolatile`), so the tools below read the live cards
 * without a reload. `apply` receives a ref per volatile field — call `.get()`.
 */
/**
 * 工具调用类子代理（dsh-tool-subagent + agentPreset）的默认白名单。
 * 它们只给主模型开一个有工具的 worker，不是团队协作；团队开关关闭时放行。
 */
export const TOOL_WORKER_ALLOWLIST = Object.freeze(["sonar_worker", "matlab_worker"]);

/**
 * 角色卡可裁剪的工具开关清单（与设置页 UI、buildRolePreset 生成器一一对应）。
 * search = glob+grep 同一个包（dsh-tool-fs-search），不可拆分，故合并为一个开关。
 * run_code 不在此列：它由子代理运行时的执行器模式（ptc）提供，不随 preset 挂载。
 */
export const TOOL_KEYS = Object.freeze([
	"read", "readImage", "write", "edit", "applyPatch",
	"search", "pwsh", "bash", "cakewalk", "matlab"
]);

/** 角色卡工具裁剪 preset 的 id：role-<cardId>。 */
export const rolePresetId = (id) => "role-" + id;

/** Tool exposure is "trimmed" iff tools is a plain object (an empty {} still trims to an empty tool surface). */
export const isTrim = (tools) => tools !== null && typeof tools === "object" && !Array.isArray(tools);

/** Tool card = a role card that wraps one MCP server as a delegated worker. */
export const isToolCard = (role) => role?.kind === "tool";

/** Effective recycle lifecycle: explicit value, else tool -> "warm", agent -> "once". */
export const effectiveLifecycle = (role) => role?.lifecycle ?? (isToolCard(role) ? "warm" : "once");

const DEFAULT_TOOL_WORKER_TOOLS = Object.freeze({ read: true, write: true, search: true, pwsh: true });
const LEGACY_MCP_KEYS = Object.freeze(["cakewalk", "matlab"]);

function normalizedMcpRow(id, serverName, rawConfig) {
	return {
		id: "mcp-" + id,
		name: MCP_CLIENT_MODULE,
		config: { ...normalizeMcpConfig(rawConfig), serverName, failOnStartupError: false }
	};
}

function uniqueNames(list) {
	const out = [];
	for (const value of Array.isArray(list) ? list : []) {
		const name = typeof value === "string" ? value.trim() : "";
		if (name !== "" && !out.includes(name)) out.push(name);
	}
	return out;
}

/**
 * 由角色卡生成 PresetDefinition（agentPresets.register 的入参）。
 * 返回 null = 该卡不裁剪且不是工具卡（子代理照旧继承父会话全工具面）。
 * options: { mcpServers: Record<serverName, rawConfig>, skills: string[] }.
 * MCP 行只从 options.mcpServers 取配置（不含任何机器相关绝对路径）；
 * 挂载失败只 warn（failOnStartupError:false）。fs-search 的 sampleOverCapGlobResults 是 required，必须显式给。
 */
export function buildRolePreset(id, role, options = {}) {
	const toolCard = isToolCard(role);
	const rawTools = role?.tools;
	if (!toolCard && !isTrim(rawTools)) return null;
	const mcpServers = options?.mcpServers !== null && typeof options?.mcpServers === "object" ? options.mcpServers : {};
	const tools = toolCard ? (isTrim(rawTools) ? rawTools : DEFAULT_TOOL_WORKER_TOOLS) : rawTools;
	const on = (key) => tools?.[key] === true;
	const name = String(role?.name ?? id);
	const description = String(role?.description ?? "");
	const serverName = toolCard && typeof role?.mcp?.serverName === "string" ? role.mcp.serverName.trim() : "";
	const mcpMissing = toolCard && (serverName === "" || !Object.hasOwn(mcpServers, serverName));
	const skillNames = toolCard
		? uniqueNames(Array.isArray(options?.skills) ? options.skills : [TOOL_WORKER_SKILL, ...(Array.isArray(role?.skills) ? role.skills : [])])
		: [];
	const plugins = [{
		id: "persona",
		name: "@deepseek-ai/dsh-persona",
		config: {
			prefix: toolCard
				? buildToolWorkerPersona(role, { skillNames, mcpMissing })
				: "你是" + name + "。" + (description ? description + " " : "") + "本 preset 的工具面按角色卡裁剪：只用已曝露的工具；工具不够时在回传里说明，不要假设未曝露的工具存在。"
		}
	}];
	if (on("read") || on("readImage") || on("write") || on("edit") || on("applyPatch")) {
		plugins.push({
			id: "tool-fs", name: "@deepseek-ai/dsh-tool-fs",
			config: { read: on("read"), readImage: on("readImage"), write: on("write"), edit: on("edit"), applyPatch: on("applyPatch") }
		});
	}
	if (on("search")) {
		plugins.push({ id: "tool-fs-search", name: "@deepseek-ai/dsh-tool-fs-search", config: { sampleOverCapGlobResults: false } });
	}
	if (on("pwsh")) {
		plugins.push({ id: "tool-pwsh", name: "@deepseek-ai/dsh-tool-pwsh" });
	}
	if (on("bash")) {
		plugins.push({ id: "tool-bash", name: "@deepseek-ai/dsh-tool-bash" });
	}
	if (toolCard) {
		if (serverName !== "" && Object.hasOwn(mcpServers, serverName)) {
			plugins.push(normalizedMcpRow(serverName, serverName, mcpServers[serverName]));
		}
	} else {
		// Legacy agent cards: expose the MCP row only when the host actually has that server configured.
		for (const key of LEGACY_MCP_KEYS) {
			if (on(key) && Object.hasOwn(mcpServers, key)) plugins.push(normalizedMcpRow(key, key, mcpServers[key]));
		}
	}
	if (skillNames.length > 0) {
		plugins.push({ id: "tool-skill", name: "@deepseek-ai/dsh-tool-skill" });
	}
	plugins.push({
		id: "compaction", name: "cordis:group", group: true, isolate: { compaction: true },
		config: [{ id: "compaction-basic", name: "@deepseek-ai/dsh-compaction-basic" }]
	});
	return { id: rolePresetId(id), name: "role:" + name, description: (toolCard ? "工具子代理「" : "角色卡「") + name + "」的 preset", order: 30, plugins };
}

export const Config = z.object({
	/**
	 * 已弃用：团队开关改为按会话（输入框右侧「团队」chip），本字段不再参与注入。
	 * 保留只为兼容已写进 settings.yaml 的旧值，不再从设置页暴露。
	 */
	enabled: z.boolean().default(false).volatile(),
	roles: z.dict(roleSchema(z)).default(SEED_ROLES).volatile(),
	/** 中国法定节假日 YYYY-MM-DD；这些日期全天按谷时价。 */
	holidays: z.array(z.string()).default([]),
	/**
	 * B 方案总开关，默认关：团队模式不自动把 Lead 的 deepseek-flash 升到 deepseek-v4-pro。
	 * flash 已能覆盖编排工作，升档只会拉高成本（含 compaction / 标题等辅助调用），
	 * 所以默认保持用户手选的模型；要试升档先在 settings.yaml 写成 true 并做对照评估。
	 */
	escalateLeadModel: z.boolean().default(false),
	/** 返工兜底阈值：同一 taskId 第 N 轮 needs_revision 起，verdict 工具直接指定换更强的执行卡。 */
	escalateAfterReworks: z.number().default(2),
	/**
	 * 工具调用类子代理白名单：这些工具本质是「给主模型开一个带工具的 worker」
	 * （dsh-tool-subagent + agentPreset，例如 sonar_worker / matlab_worker），
	 * 不是团队协作，团队开关关闭时也应放行。只按工具名精确匹配。
	 */
	allowToolSubagents: z.array(z.string()).default(TOOL_WORKER_ALLOWLIST),
	/** 单会话成员上限（不含 lead）；到达上限时可按 lifecycle 自动回收空闲成员。 */
	maxMembers: z.number().step(1).min(1).max(32).default(16),
	/** team_spawn 到达成员上限时自动回收可回收的空闲成员。 */
	autoPrune: z.boolean().default(true),
	/** v5：按角色卡 tools 白名单裁剪子代理的全局工具面（只留 read/write/edit/apply_patch/glob/grep/pwsh/bash 中启用项）；失败 fail-open。 */
	restrictChildTools: z.boolean().default(true),
	/** 自动回收的挂机时长阈值（分钟，0..1440，0=不限挂机；非法值回退默认 30）。 */
	autoPruneIdleMinutes: z.number().default(30),
	/** 自动回收定时检查间隔（分钟，0..240，0=仅 team_spawn 满员时触发；非法值回退默认 10）。 */
	autoPruneIntervalMinutes: z.number().default(10),
	/** 提示词档位：compact（默认）/ standard / minimal / custom；非法值回退 compact。 */
	promptProfile: z.string().default("compact"),
	/** 提示词单项覆盖 {protocol,entry,context,toolWorkers}；非空项覆盖，单值 ≤8000 字符。 */
	promptOverrides: z.dict(z.string()).default({}),
	/** 视觉检查角色链。 */
	visualReviewChain: z.array(z.string()).default(["aesthetic-executor", "planner-astra"]),
	/** 美学终审角色链。 */
	aestheticJudgeChain: z.array(z.string()).default(["aesthetic-director"]),
	/** @deprecated 使用 visualReviewChain / aestheticJudgeChain。 */
	aestheticReviewChain: z.array(z.string()).default(["aesthetic-director", "aesthetic-executor"])
});

// [E1 兼容补丁] 过滤 undefined 键：dsh 0.2.2-rc.1 的 tool-output 校验要求 lossless JSON
const plain = (role) => Object.fromEntries(Object.entries({
	id: role.id,
	name: role.name,
	enabled: role.enabled,
	kind: isToolCard(role) ? "tool" : "agent",
	mcp: role.mcp,
	skills: role.skills,
	lifecycle: role.lifecycle,
	sample: role.sample === true ? true : undefined,
	aestheticJudge: role.aestheticJudge === true,
	provider: role.provider,
	model: role.model,
	reasoningEffort: role.reasoningEffort,
	maxTokens: role.maxTokens,
	costTier: role.costTier,
	description: role.description,
	tags: role.tags,
	prompt: role.prompt,
	fallback: role.fallback,
	// Tool exposure: only preserve when at least one tool is enabled (inherited cards don't have this key, and serialization discards undefined);
	// the mirror and dsh-experimental-tool-agent-team use this to mount role-<id> presets.
	tools: isTrim(role.tools) ? role.tools : void 0
}).filter(([, value]) => value !== undefined));

/** 上游改过名的模型 id → 现行 id。GUI 手填出过 "deepseek-v41-flash"，spawn 直接 400。 */
export const MODEL_RENAMES = {
	"deepseek-v41-flash": "deepseek-flash",
	"deepseek-v41-pro": "deepseek-v4-pro",
	"deepseek-v4.1-flash": "deepseek-flash",
	"deepseek-v4.1-pro": "deepseek-v4-pro",
	"deepseek-v41": "deepseek-v4-pro"
};

/** DeepSeek 官方目录里现存的模型 id（仅供提示，不阻断第三方 provider）。 */
export const DEEPSEEK_MODELS = ["deepseek-flash", "deepseek-v4-pro"];

/**
 * 角色卡体检：把已知的旧模型 id 就地改成现行 id，其余只是提示。
 * 返回的 roles 就是下游 rankRoles / spawnArgs 用的值，所以改名对 spawn 立即生效。
 */
export function normalizeRoles(roles) {
	const warnings = [];
	const out = {};
	for (const [id, role] of Object.entries(roles ?? {})) {
		if (role == null) continue;
		const next = { ...role };
		const model = String(role.model ?? "");
		const renamed = MODEL_RENAMES[model];
		if (renamed !== void 0) {
			next.model = renamed;
			warnings.push({ role: id, field: "model", from: model, to: renamed, reason: "上游已改名；用旧 id spawn 会 400 INVALID_REQUEST" });
		} else if (/deepseek/i.test(String(next.provider ?? "")) && model !== "" && !DEEPSEEK_MODELS.includes(model)) {
			warnings.push({ role: id, field: "model", value: model, reason: "deepseek provider 当前只接受 " + DEEPSEEK_MODELS.join(" / ") });
		}
		for (const dim of Object.keys(next.tags ?? {})) {
			if (!DIMENSIONS.includes(dim)) warnings.push({ role: id, field: "tags", value: dim, reason: "未知维度，打分时会被忽略" });
		}
		const effort = String(next.reasoningEffort ?? "");
		if (/deepseek/i.test(String(next.provider ?? "")) && effort !== "" && !["low", "medium", "high", "max"].includes(effort)) {
			warnings.push({ role: id, field: "reasoningEffort", value: effort, reason: "deepseek 只接受 low / medium / high / max" });
		}
		out[id] = next;
	}
	return { roles: out, warnings };
}

export function rankRoles(roles, tags, top = 3, opts = {}) {
	const deepseekPeak = opts.deepseekPeak === true;
	const weights = {};
	let total = 0;
	let heaviest = "";
	let heaviestW = 0;
	for (const [dim, raw] of Object.entries(tags || {})) {
		if (!DIMENSIONS.includes(dim)) continue;
		const w = Number(raw);
		if (!Number.isFinite(w) || w <= 0) continue;
		weights[dim] = w;
		total += w;
		if (w > heaviestW) {
			heaviest = dim;
			heaviestW = w;
		}
	}
	const ranked = [];
	for (const [id, role] of Object.entries(roles || {})) {
		if (role == null || role.enabled === false) continue;
		let sum = 0;
		let denom = 0;
		const why = [];
		const missing = [];
		for (const [dim, w] of Object.entries(weights)) {
			const tag = Number(role.tags?.[dim] ?? 0);
			const weight = dim === heaviest ? w * 2 : w;
			sum += weight * tag;
			denom += weight;
			for (const label of [dim]) void label;
		}
		for (const [dim, w] of Object.entries(weights)) {
			const tag = Number(role.tags?.[dim] ?? 0);
			if (tag <= 0) missing.push(dim);
			else if (tag >= 4 && w >= 2) why.push(DIMENSION_LABELS[dim] + " " + tag + "/5");
		}
		const base = denom > 0 ? sum / denom : 0;
		const baseTier = Number(role.costTier) || 2;
		// 峰时 DeepSeek 价格翻倍：等价于把成本档位调高一级，打分自动偏向别的家族。
		const peakSurcharge = deepseekPeak && isDeepSeekRole(role) ? 1 : 0;
		const effectiveTier = baseTier + peakSurcharge;
		const score = denom > 0 ? base - COST_PENALTY * (effectiveTier - 1) : 0;
		ranked.push({
			id,
			name: role.name,
			score: Math.round(score * 100) / 100,
			costTier: role.costTier,
			effectiveCostTier: effectiveTier,
			peakSurcharge,
			description: role.description,
			why: why.length > 0 ? why.join("、") : "无高匹配维度",
			missing: missing.filter((d, i, a) => a.indexOf(d) === i),
			spawnArgs: (() => {
				const args = { agentProvider: role.provider, agentModel: role.model };
				if (role.reasoningEffort) args.agentReasoningEffort = role.reasoningEffort;
				if (role.maxTokens > 0) args.agentMaxTokens = role.maxTokens;
				return args;
			})()
		});
	}
	ranked.sort((a, b) => b.score - a.score || a.costTier - b.costTier);
	const top3 = ranked.slice(0, Math.max(1, Math.min(10, top)));
	const gapWarnings = [];
	if (top3.length > 0 && top3[0].score < 2.5) {
		for (const [dim, w] of Object.entries(weights)) {
			if (w >= 3 && !top3.some((r) => Number(roles?.[r.id]?.tags?.[dim] ?? 0) >= 3)) {
				gapWarnings.push("无角色在 " + DIMENSION_LABELS[dim] + " 上达到 3/5（权重 " + w + "）");
			}
		}
	}
	return { ranked: top3, best: top3[0] ?? null, gapWarnings };
}

/** 角色卡 → spawn_teammate 的 agent* 参数（与 team_role(action=suggest) 的 spawnArgs 同形）。 */
export function spawnArgsOf(role) {
	const args = { agentProvider: role?.provider ?? "", agentModel: role?.model ?? "" };
	if (role?.reasoningEffort) args.agentReasoningEffort = role.reasoningEffort;
	if (Number(role?.maxTokens) > 0) args.agentMaxTokens = role.maxTokens;
	return args;
}

/** 美学终审资格由角色卡显式授权。 */
export function isAestheticReviewer(role) {
	return role?.aestheticJudge === true;
}

/** 视觉核验资格可由视觉检查或高阶视觉实现能力满足。 */
export function isVisualVerifier(role) {
	const visual = Number(role?.tags?.["ui-visual"] ?? 0);
	return visual >= 3 || (Number(role?.tags?.["ui-impl"] ?? 0) >= 5 && visual >= 2);
}

/**
 * 工程兜底：同一任务返工到阈值（或 reject）时，挑一张比当前更强的执行卡。
 * 三条硬条件：①没停用（rankRoles 已保证）②与当前卡不同模型 ③成本档位不低于当前。
 * 找不到就返回 null —— 由调用方升级给人，绝不悄悄用同一张卡重试。
 */
export function pickEngineeringFallback(roles, { executedBy = "", tags = {}, round = 0, after = 2, verdict = "", force = false } = {}) {
	const current = roles?.[executedBy] ?? null;
	const trigger = verdict === "reject"
		? "reject：不修，直接换更强的卡"
		: force === true
			? "评审者不可用 / 手动触发兜底"
			: round >= Math.max(1, Number(after) || 2)
				? "同一任务返工 " + round + " 轮仍未通过"
				: "";
	if (trigger === "") return null;
	const profile = tags !== null && typeof tags === "object" && Object.keys(tags).length > 0 ? tags : (current?.tags ?? {});
	const currentTier = Number(current?.costTier) || 0;
	const currentModel = String(current?.model ?? "");
	const pool = rankRoles(roles, profile, 50).ranked.filter((row) => row.id !== executedBy);
	const pick = pool.find((row) => Number(row.costTier) >= currentTier && String(roles?.[row.id]?.model ?? "") !== currentModel)
		?? pool.find((row) => String(roles?.[row.id]?.model ?? "") !== currentModel)
		?? null;
	if (pick === null) return null;
	const role = roles[pick.id];
	return { roleId: pick.id, name: role.name, provider: role.provider, model: role.model, costTier: role.costTier, score: pick.score, why: pick.why, reason: trigger, spawnArgs: spawnArgsOf(role) };
}

/** 美学兜底链：按顺序取第一张可用、非实现者、非刚评过的达标卡；全链不可用返回 roleId=null。 */
export function pickAestheticReviewer(roles, { reviewer = "", executedBy = "", chain = [] } = {}) {
	const skipped = [];
	for (const id of [...new Set((chain ?? []).map((x) => String(x ?? "")))]) {
		if (id === "") continue;
		const role = roles?.[id];
		if (role == null) { skipped.push({ roleId: id, why: "角色不存在" }); continue; }
		if (role.enabled === false) { skipped.push({ roleId: id, why: "已停用" }); continue; }
		if (id === executedBy) { skipped.push({ roleId: id, why: "就是本次实现者，禁止自评" }); continue; }
		if (id === reviewer) { skipped.push({ roleId: id, why: "刚由它评过，不重复" }); continue; }
		if (!isAestheticReviewer(role)) { skipped.push({ roleId: id, why: "未标记为美学终审角色（aestheticJudge=true）" }); continue; }
		return { roleId: id, name: role.name, provider: role.provider, model: role.model, costTier: role.costTier, spawnArgs: spawnArgsOf(role), skipped };
	}
	return { roleId: null, skipped };
}

/** 按视觉检查链挑选有效的非实现者、非重复评审者。 */
export function pickVisualReviewer(roles, { reviewer = "", executedBy = "", chain = [] } = {}) {
	const skipped = [];
	for (const id of [...new Set((chain ?? []).map((x) => String(x ?? "")))]) {
		if (id === "") continue;
		const role = roles?.[id];
		if (role == null) { skipped.push({ roleId: id, why: "角色不存在" }); continue; }
		if (role.enabled === false) { skipped.push({ roleId: id, why: "已停用" }); continue; }
		if (id === executedBy) { skipped.push({ roleId: id, why: "就是本次实现者，禁止自评" }); continue; }
		if (id === reviewer) { skipped.push({ roleId: id, why: "刚由它评过，不重复" }); continue; }
		if (!isVisualVerifier(role)) { skipped.push({ roleId: id, why: "视觉检查权重不足（ui-visual<3 且 ui-impl<5）" }); continue; }
		return { roleId: id, name: role.name, provider: role.provider, model: role.model, costTier: role.costTier, spawnArgs: spawnArgsOf(role), skipped };
	}
	return { roleId: null, skipped };
}

// Arrow function on purpose: a constructible `function apply` is instantiated
// with `new` by cordis (it treats constructible callbacks as classes), so the
// plugin body would run against a throwaway instance instead of the context.
// v2: TEAM_PROTOCOL / TEAM_CONTEXT / TEAM_ENTRY_DIRECTIVE live in prompt-profiles.mjs (re-exported above).

/** B 方案：团队模式下把 Lead 的弱模型换成强模型（子 agent 与用户手选的强模型不动）。 */
export const LEAD_ESCALATION = Object.freeze({
	provider: "deepseek-official",
	model: "deepseek-v4-pro",
	reasoningEffort: "high"
});

/** 子 agent 判定：teammate / subagent 都带 parentSession 或 delegationDepth>0。 */
export function isChildSession(agent) {
	const header = agent?.session?.header;
	if (header === null || typeof header !== "object") return false;
	if (typeof header.parentSession === "string" && header.parentSession !== "") return true;
	return Number(header.delegationDepth ?? 0) > 0;
}

/** 深层冻结，形状对齐 dsh-llm 的 createUserMessage（它 deepFreeze(structuredClone(...))）。 */
function deepFreeze(value) {
	if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
	for (const key of Object.keys(value)) deepFreeze(value[key]);
	return Object.freeze(value);
}

/** 自造 notice 型 user 消息（先例：meow-memory 同款 source.form="notice"）。 */
export function teamDirectiveMessage(text = TEAM_ENTRY_DIRECTIVE) {
	const summary = String(text).replace(/\s+/g, " ").slice(0, 120);
	return deepFreeze({
		id: randomUUID(),
		role: "user",
		content: [{ type: "text", text }],
		source: { kind: "plugin:dsh-subagent-rolematrix", form: "notice", summary }
	});
}

/**
 * 团队开关关闭时的硬约束指令：开关是用户意志，关闭即禁止一切子代理调用。
 * 与工具层 guard（subagentToolDenial）配套，模型不遵守也会被拒绝。
 */
export const TEAM_OFF_DIRECTIVE = `【团队模式已关闭 · 硬约束】
本会话「团队」开关关闭：spawn_teammate / subagent / subagent_fork / send_message / team_task_* / team_review（hard status 只读除外）等子代理/团队写工具一律不可用（工具守卫会硬拒）；工具子代理（sonar_worker / matlab_worker 直接调用，以及 kind="tool" 的工具卡）不受此限，可直接调用。
若确需拉起普通角色卡子代理，必须调用 team_spawn：团队关闭时每次拉起普通卡都会通过 DSH 审批向用户请求一次性同意（仅 allowed-once 继续；审批策略 never 自动拒绝）；工具卡（kind="tool"）拉起免审批。用户未批准时只许你单模型直接完成，或请用户点输入框「团队」开关。`;

/** 子代理/团队写工具：开关关闭时在工具层直接拒绝。 */
export const SUBAGENT_TOOL_NAMES = Object.freeze([
	"spawn_teammate", "send_message", "wait_agent", "interrupt_agent",
	"subagent", "subagent_fork",
	"team_comm", "team_task",
	"team_task_create", "team_task_update", "team_task_claim", "team_task_delete",
	"team_review"
]);

/** 宿主直连委派工具：团队模式开启时禁用，委派必须走 team_spawn + 已启用角色卡。 */
export const HOST_DIRECT_DELEGATION_TOOLS = Object.freeze(["subagent", "subagent_fork", "spawn_teammate"]);
export const TEAM_ON_DELEGATION_DENIAL = "团队模式开启（硬约束）：委派必须走 team_spawn + 已启用角色卡；宿主 subagent/subagent_fork/spawn_teammate 已禁用（避免绕过角色卡与模型白名单）。sonar_worker/matlab_worker 工具卡仍可直接调用。";

/** 团队开关关闭时：普通子代理入口拒绝（team_spawn 走一次性审批）；工具子代理不受此限。 */
export const TEAM_OFF_CONSENT_DENIAL = "团队模式关闭：拉起子代理需要用户同意。请调用 team_spawn（会向用户请求一次性批准）；工具子代理（sonar_worker/matlab_worker 及工具卡）不受此限。";

/**
 * 纯决策：该工具在开关关闭时是否必须拒绝。
 * @returns 拒绝原因，或 undefined 表示放行。
 */
export function subagentToolDenial(toolName, on, args, allowToolSubagents = TOOL_WORKER_ALLOWLIST) {
	const tool = String(toolName ?? "");
	const allow = Array.isArray(allowToolSubagents) ? allowToolSubagents : TOOL_WORKER_ALLOWLIST;
	if (on === true) {
		// 团队模式开启：白名单（工具卡）放行；宿主直连委派工具会绕过角色卡 enabled=false 与模型白名单，硬拒。
		if (allow.includes(tool)) return undefined;
		return HOST_DIRECT_DELEGATION_TOOLS.includes(tool) ? TEAM_ON_DELEGATION_DENIAL : undefined;
	}
	// 团队模式关闭：team_spawn 放行到 handler（spawn/dispatch 在 handler 内走一次性审批；wait/prune 不审批）。
	if (tool === "team_spawn") {
		const action = args?.action === undefined || args?.action === null || args?.action === "" ? "spawn" : String(args.action);
		return ["spawn", "dispatch", "prune", "wait"].includes(action)
			? undefined
			: "团队模式关闭：team_spawn 仅支持 action ∈ spawn|dispatch|prune|wait";
	}
	// 只读旁路：team_comm list 与 team_task list/get 只看台账不写盘，开关关闭时也应可用。
	if (tool === "team_comm" && args?.action === "list") return undefined;
	if (tool === "team_task" && (args?.action === "list" || args?.action === "get")) return undefined;
	// 只读旁路：team_review({action:"hard", hard_action:"status"}) 只看台账不写盘，开关关闭时也应可用。
	if (tool === "team_review" && args?.action === "hard" && (args?.hard_action ?? "status") === "status") return undefined;
	// 关闭时工具子代理（allowToolSubagents 白名单，默认 sonar_worker/matlab_worker）免审批放行。
	if (allow.includes(tool)) return undefined;
	// 其余会拉起普通子代理的团队写工具默认拒绝；team_spawn 在 handler 内按卡类型决定是否审批。
	if (SUBAGENT_TOOL_NAMES.includes(tool)) return TEAM_OFF_CONSENT_DENIAL;
	return undefined;
}

/** Pure decision for MCP workers restricted by a child role card. */
export function roleCardWorkerDenial(toolName, roleId, roles) {
	const key = toolName === "sonar_worker" ? "cakewalk" : toolName === "matlab_worker" ? "matlab" : undefined;
	if (!key || typeof roleId !== "string" || !roleId || !roles || typeof roles !== "object") return undefined;
	const role = roles[roleId];
	if (!role || !role.tools || typeof role.tools !== "object" || Array.isArray(role.tools)) return undefined;
	return role.tools[key] === true ? undefined : `Tool ${toolName} denied by role card ${roleId}: tools.${key} is not enabled.`;
}

/**
 * 该 agent 是否处于开团队模式的会话：先看自己，再看父会话（teammate/子代理用 lead 的开关）。
 * isOn 可注入，便于单测。
 */
export function sessionSwitchOn(agent, isOn = isSessionOn) {
	const header = agent?.session?.header;
	const selfId = typeof header?.id === "string" ? header.id : agent?.id;
	if (isOn(selfId)) return true;
	const parent = header?.parentSession;
	return typeof parent === "string" && parent !== "" ? isOn(parent) : false;
}

/**
 * 纯决策：该不该插入口指令。
 * 只对本会话 root agent、每轮第一个 step、且本批消息里有真实用户发言时注入：
 * 开关开启 → 团队入口指令；开关关闭 → 硬约束禁令（禁止一切子代理）。
 */
export function planTeamEntryDirective(payload, state) {
	if (state?.isChild === true) return null;
	if (Number(payload?.step) !== 1) return null;
	const messages = payload?.messages;
	if (!Array.isArray(messages) || messages.length === 0) return null;
	const hasUserSpeech = messages.some((message) => message?.role === "user" && message?.source?.kind === "user");
	if (!hasUserSpeech) return null;
	return state?.on === true
		? (typeof state?.entry === "string" && state.entry !== "" ? state.entry : TEAM_ENTRY_DIRECTIVE)
		: TEAM_OFF_DIRECTIVE;
}

/**
 * 纯决策：该不该把 Lead 的模型升档。
 * 只换 deepseek-flash（团队模式下 Lead 默认落在便宜档）；用户已手选强模型、
 * 非 deepseek-official 供应商、子 agent 一律不动，避免偷偷改成本结构。
 */
export function planLeadEscalation(config, state) {
	if (state?.on !== true || state?.isChild === true) return config;
	// 默认关闭：只有显式配置 escalateLeadModel: true 才升级，避免偷偷改成本结构。
	if (state?.escalate !== true) return config;
	if (config === null || typeof config !== "object") return config;
	if (config.provider !== LEAD_ESCALATION.provider) return config;
	if (config.model !== "deepseek-flash") return config;
	return { ...config, model: LEAD_ESCALATION.model, reasoningEffort: LEAD_ESCALATION.reasoningEffort };
}
// Raw ids only: normalization aliases are a read compatibility feature, not save permission.
export function validateRoleModels(roles, catalogByProvider = {}, fallbackByProvider = {}) {
 const errors = [];
 for (const [roleId, role] of Object.entries(roles ?? {})) {
  if (role?.enabled === false) continue;
  const provider = String(role?.provider ?? "");
  const model = String(role?.model ?? "");
  const catalog = catalogByProvider[provider];
  const legalIds = (Array.isArray(catalog) && catalog.length ? catalog : fallbackByProvider[provider] ?? [])
   .map(item => typeof item === "string" ? item : item.id).filter(Boolean);
  if (!legalIds.includes(model)) errors.push({ roleId, provider, model, legalIds,
   reason: legalIds.length ? "unknown model" : "catalog unavailable" });
 }
 return errors;
}

export const apply = (ctx, config = {}) => {
 const fallback = JSON.parse(readFileSync(new URL("../model-allowlist.json", import.meta.url), "utf8"));
 const catalog = Object.create(null);
 const ownFiber = ctx.fiber;
 let disposed = false;
 let llm;
 const disposers = [];
 const rawRoles = () => unwrap(config?.roles, SEED_ROLES);
 /** Optional host services; resolved lazily, may stay undefined. */
	const services = { agentTeams: undefined, configEditor: undefined, pluginManager: undefined, skills: undefined, agents: undefined, approval: undefined, subagents: undefined };
	/** DSH 0.4 compat: expose the 0.2 team API over ctx.subagents when the host removed it. */
	const resolveTeamsService = () => {
		let real;
		try { real = services.agentTeams; } catch { real = undefined; }
		if (!real) { try { real = ctx.agentTeams; } catch { real = undefined; } }
		if (!real) return undefined;
		if (typeof real.spawnTeammate === "function") return real;
		const sub = services.subagents;
		if (!sub || typeof sub.listDescendants !== "function" || typeof sub.rootOf !== "function") return real;
		return createTeamsCompat(real, sub);
	};
	/** Stock-host bridge: injects agentPreset/agentOptions into subagents.startActivation. */
	const presetBridge = createSubagentsPresetBridge({ warn: (reason) => mark("preset bridge: " + reason) });
 /** Cached host discovery results (MCP client rows + skill summaries). */
 let hostLoaded = false;
 let hostCache = { mcpServers: {}, servers: [], mcpWarnings: [], skillSummaries: [] };

 // 工具曝露裁剪：给每张带 tools 的角色卡与工具卡生成并注册 role-<cardId> preset。
 // 孩子 spawn 时带 agentPreset:"role-<cardId>" 即挂载该工具面；注册失败只 warn（回落继承父面）。
 let agentPresets;
 let presetSync = Promise.resolve();
 const presetState = new Map();
 const syncRolePresets = () => {
  presetSync = presetSync.then(async () => {
   if (!agentPresets || disposed) return;
   let roles = {};
   try { roles = readConfig(config).roles ?? {}; } catch { roles = {}; }
   const seen = new Set();
   for (const [id, role] of Object.entries(roles)) {
    seen.add(id);
    const preset = buildRolePreset(id, role, {
     mcpServers: hostCache.mcpServers,
     skills: resolveSkillNames(role, hostCache.skillSummaries)
    });
    const prev = presetState.get(id);
    if (!preset) {
     if (prev) { try { prev.disposer?.(); } catch { /* ignore */ } presetState.delete(id); }
     continue;
    }
    const serialized = JSON.stringify(preset);
    if (prev && prev.serialized === serialized) continue;
    if (prev) { try { prev.disposer?.(); } catch { /* ignore */ } }
    try {
     const disposer = agentPresets.register(preset);
     presetState.set(id, { disposer, serialized });
     mark("role preset registered: " + id);
    } catch (error) {
     mark("role preset register failed: " + id + " " + String(error?.message ?? error));
    }
   }
   for (const [id, rec] of [...presetState]) {
    if (!seen.has(id)) { try { rec.disposer?.(); } catch { /* ignore */ } presetState.delete(id); }
   }
  }).catch((error) => mark("role preset sync failed: " + String(error?.message ?? error)));
 };
 ctx.inject?.(["agentPresets"], scoped => {
  agentPresets = typeof scoped.get === "function" ? scoped.get("agentPresets") : void 0;
  void syncRolePresets();
 });
 const refresh = async () => {
  if (!llm || disposed) return;
  try {
   for (const provider of llm.listProviders()) {
    const id = typeof provider === "string" ? provider : provider.id;
    try {
     const models = await llm.listModels(id);
     if (!disposed && Array.isArray(models)) catalog[id] = models;
    } catch { /* retain the last successful catalog */ }
   }
  } catch { /* unavailable service must not invalidate cached results */ }
 };

 // --- spawn map (~/.dsh/teams/team-spawns.json): {[leadAgentId]: {[memberName]: {roleId, at}}} ---
 const spawnMapPath = () => process.env.DSH_TEAM_SPAWNS_FILE || join(homedir(), ".dsh", "teams", "team-spawns.json");
 const readSpawnMapAll = () => {
  try {
   const parsed = JSON.parse(readFileSync(spawnMapPath(), "utf8"));
   return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
 };
 const readSpawnMap = (leadId) => {
  const all = readSpawnMapAll();
  const own = all?.[leadId];
  return own !== null && typeof own === "object" && !Array.isArray(own) ? { ...own } : {};
 };
 const writeSpawnMap = (leadId, map) => {
  try {
   const all = readSpawnMapAll();
   all[leadId] = map;
   const file = spawnMapPath();
   mkdirSync(dirname(file), { recursive: true });
   writeFileSync(file + ".tmp", JSON.stringify(all, null, 2) + "\n", "utf8");
   renameSync(file + ".tmp", file);
  } catch (error) { mark("spawn map write failed: " + String(error?.message ?? error)); }
 };

  /** Read host MCP rows + skill summaries (read-only; never toggles host MCP rows), cache them, then refresh presets. Serialized. */
 let hostSync = Promise.resolve();
 const refreshHostState = () => {
  hostSync = hostSync.then(async () => {
   if (disposed) return;
   const entries = mcpEntriesFromConfigEditor(services.configEditor);
   let pluginRows = [];
   try {
    if (typeof services.pluginManager?.listPlugins === "function") pluginRows = await services.pluginManager.listPlugins();
   } catch (error) { mark("listPlugins failed: " + String(error?.message ?? error)); }
   let summaries = [];
   try {
    if (typeof services.skills?.list === "function") summaries = await services.skills.list({});
   } catch (error) { mark("skills.list failed: " + String(error?.message ?? error)); }
   if (disposed) return;
   const collected = collectMcpServers(entries, Array.isArray(pluginRows) ? pluginRows : []);
    // Keep disabled rows too: tool-card presets still need the config regardless of the root row state.
   const mcpServers = mcpServerConfigs(collected.servers);
   hostCache = {
    mcpServers,
    servers: collected.servers,
    mcpWarnings: collected.warnings,
    skillSummaries: Array.isArray(summaries) ? summaries : []
   };
    hostLoaded = true;
    syncRolePresets();
    await presetSync;
  }).catch((error) => mark("host refresh failed: " + String(error?.message ?? error)));
  return hostSync;
 };

 const markConfigChanged = (before, roles) => Object.fromEntries(Object.entries(roles).filter(([id, role]) => {
  const old = before[id];
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return !old || old.enabled !== role.enabled || old.provider !== role.provider || old.model !== role.model
   || old.kind !== role.kind || old.lifecycle !== role.lifecycle
   || !same(old.mcp, role.mcp) || !same(old.skills, role.skills)
   || !same(isTrim(old.tools) ? old.tools : null, isTrim(role.tools) ? role.tools : null);
 }));

 ctx.on?.("internal/config", function(nextConfig, next) {
  const result = next();
  if (this !== ownFiber) return result;
  const before = rawRoles();
  const roles = nextConfig?.roles ?? {};
  const changed = markConfigChanged(before, roles);
  const errors = validateRoleModels(changed, catalog, fallback);
  if (errors.length) throw new Error("Invalid role models: " + JSON.stringify(errors));
  queueMicrotask(() => { void refresh(); void refreshHostState(); });
  return result;
 }, { global: true, prepend: true });
 ctx.inject?.(["llm"], scoped => { llm = scoped.get("llm"); void refresh(); });
  ctx.effect?.(() => () => {
   disposed = true; llm = undefined;
   try { presetBridge.detach(); } catch { /* bridge detach must not block unload */ }
   for (const id of Object.keys(catalog)) delete catalog[id];
  });

 // Optional host services: agentTeams / configEditor / pluginManager / skills / agents.
 // Wiring them through ctx.inject keeps the plugin working when one is absent.
 if (typeof ctx.inject === "function") {
  for (const serviceName of Object.keys(services)) {
   try {
    ctx.inject([serviceName], (scoped) => {
     if (disposed) return;
     services[serviceName] = typeof scoped.get === "function" ? scoped.get(serviceName) : scoped[serviceName];
     if (serviceName === "subagents") {
      try { presetBridge.attach(services.subagents); } catch (error) { mark("preset bridge attach failed: " + String(error?.message ?? error)); }
     }
     if (serviceName === "skills") {
      for (const builtinSkill of [TEAM_MCP_WORKER_SKILL, TEAM_WORKFLOW_SKILL]) {
       try {
        if (typeof services.skills?.register === "function") {
         const disposeSkill = services.skills.register(builtinSkill);
         if (typeof disposeSkill === "function") {
          if (typeof ctx.effect === "function") ctx.effect(() => () => { try { disposeSkill(); } catch { /* ignore */ } });
          else disposers.push(disposeSkill);
         }
         mark("builtin skill registered: " + builtinSkill.name);
        }
       } catch (error) { mark("builtin skill register failed: " + String(error?.message ?? error)); }
      }
     }
     void refreshHostState();
    });
   } catch (error) { mark("service inject failed: " + serviceName + " " + String(error?.message ?? error)); }
  }
 }
	// Volatile config values arrive as refs; read them per call so a settings
	// save is visible immediately (no reload of this plugin).
	let mirrorWarned = false;
	const warnMirror = (reason) => {
		if (mirrorWarned) return;
		mirrorWarned = true;
		console.warn("[dsh-subagent-rolematrix] roles mirror: " + reason);
	};
	const readLive = () => {
		const live = readConfig(config);
  const errors = validateRoleModels(rawRoles(), catalog, fallback).filter(error => error.legalIds.length);
  for (const error of errors) {
   delete live.roles[error.roleId];
   live.warnings.push("Invalid role model: " + JSON.stringify(error));
  }
		// Tool cards whose MCP server is not detected are kept, but surfaced as warnings.
		if (hostLoaded) {
			const detected = new Set((hostCache.servers ?? []).filter((server) => server.enabled === true).map((server) => server.serverName));
			for (const [id, role] of Object.entries(live.roles ?? {})) {
				if (!isToolCard(role) || role.enabled === false) continue;
				const serverName = typeof role.mcp?.serverName === "string" ? role.mcp.serverName.trim() : "";
				if (serverName === "") live.warnings.push("MCP server not configured for tool card: " + id);
				else if (!detected.has(serverName)) live.warnings.push("MCP server not found: " + serverName);
			}
		}
		// Only mirror successfully read, non-empty live cards; never seed/clear on failure.
		try {
			const roles = Object.fromEntries(Object.entries(live.roles ?? {}).map(([id, role]) => [id, plain({ ...role, id })]));
   // A definitively rejected last card must not survive in the spawn mirror.
   if (errors.length && Object.keys(roles).length === 0) {
    const file = process.env.DSH_TEAM_ROLES_FILE || join(homedir(), ".dsh", "teams", "roles.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file + ".tmp", JSON.stringify({ version: 1, roles: [] }) + "\n", "utf8");
    renameSync(file + ".tmp", file);
   }
			const result = syncRolesMirror({
				filePath: process.env.DSH_TEAM_ROLES_FILE || join(homedir(), ".dsh", "teams", "roles.json"),
				roles, fsLike: { readFileSync, mkdirSync, writeFileSync, renameSync }
			});
			if (result.reason.startsWith("mirror failed:")) warnMirror(result.reason);
		} catch (error) { warnMirror(String(error?.message ?? error)); }
		return live;
	};
	const readLiveSafe = () => { try { return readLive(); } catch { return { roles: {} }; } };
	// Startup export is best-effort: a failed volatile read must not stop registration.
	try { readLive(); } catch (error) { warnMirror(String(error?.message ?? error)); }

	/**
	 * Retire idle members picked by pruneCandidates (once first, then warm).
	 * activeLimit: stop once active teammates drop below this count (auto-prune path).
	 */
	const pruneGroup = async (agent, target, options = {}) => {
		const teams = resolveTeamsService();
		if (!teams || typeof teams.listMembers !== "function" || typeof teams.retireTeammate !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
		let members = [];
		try { members = (await teams.listMembers(agent)) ?? []; } catch (error) { return { ok: false, error: "读取成员失败：" + String(error?.message ?? error) }; }
		let tasks = [];
		try { if (typeof teams.listTasks === "function") tasks = teams.listTasks(agent) ?? []; } catch { tasks = []; }
		const live = readLive();
		const leadId = String(agent?.id ?? "");
		const spawnMap = readSpawnMap(leadId);
		const lifecycleOf = (name) => effectiveLifecycle(live.roles?.[spawnMap[name]?.roleId]);
		const targetName = typeof target === "string" && target.trim() !== "" ? target.trim() : undefined;
		const minIdleMs = Number(options.minIdleMs) > 0 ? Number(options.minIdleMs) : 0;
		const memberByName = new Map((Array.isArray(members) ? members : []).map((member) => [String(member?.name ?? ""), member]));
		const idleOf = (name) => {
			const member = memberByName.get(name);
			const bySession = sessionLastActiveMs(member?.id ?? member?.name ?? name);
			if (bySession !== undefined) return bySession;
			const at = Date.parse(spawnMap[name]?.at ?? "");
			return Number.isFinite(at) ? at : undefined;
		};
		const plan = pruneCandidates({
			members, tasks, lifecycleOf, target: targetName, allowKeep: targetName !== undefined,
			minIdleMs, idleOf, now: options.now
		});
		const retired = [];
		const skipped = [...plan.skipped];
		let active = options.activeLimit === undefined ? undefined : (Array.isArray(members) ? members.filter(isActiveTeammate).length : 0);
		let changed = false;
		for (const name of plan.retirable) {
			if (active !== undefined && active < options.activeLimit) break;
			try {
				await teams.retireTeammate(agent, name);
				retired.push(name);
				if (active !== undefined) active -= 1;
				if (spawnMap[name]) { delete spawnMap[name]; changed = true; }
			} catch (error) {
				skipped.push({ name, reason: "回收失败：" + String(error?.message ?? error) });
			}
		}
		if (changed) writeSpawnMap(leadId, spawnMap);
		return { ok: true, retired, skipped };
	};
	const toolHelpers = { pruneGroup, refreshHostState, services, presetBridge, readSpawnMap, writeSpawnMap, config, resolveTeamsService };

	mark("apply: tools=" + typeof ctx.tools?.register + " config=" + describeConfig(config));

	// Tools are registered on the plugin context itself (the service proxies are
	// live), with an inject() fallback for a context that has no tools yet.
	try {
		registerTools(ctx, readLive, disposers, toolHelpers);
		mark("tools registered directly: " + disposers.length);
	} catch (error) {
		mark("direct tool registration failed: " + String(error?.message ?? error));
		if (typeof ctx.inject === "function") {
			ctx.inject(["tools"], (scoped) => {
				try {
					registerTools(scoped, readLive, disposers, toolHelpers);
					mark("tools registered via inject: " + disposers.length);
				} catch (nested) {
					mark("inject tool registration failed: " + String(nested?.message ?? nested));
				}
			});
		}
	}
	// 硬约束：开关关闭时在工具层拒绝子代理/团队写工具，模型「自觉」不再是唯一防线。
	if (typeof ctx.tools?.guard === "function") {
		try {
			const allowToolSubagents = unwrap(config?.allowToolSubagents, TOOL_WORKER_ALLOWLIST);
			disposers.push(ctx.tools.guard((execution) => {
				const teamDenial = subagentToolDenial(execution?.name, sessionSwitchOn(execution?.agent), execution?.arguments, allowToolSubagents);
				if (teamDenial) return teamDenial;
				const toolName = String(execution?.name ?? "");
				if (!TOOL_WORKER_ALLOWLIST.includes(toolName)) return undefined;
				try {
					const childCtx = execution?.agent?.ctx;
					const presetId = agentPresets?.composedPreset?.(childCtx);
					if (typeof presetId !== "string" || !presetId.startsWith("role-")) return undefined;
					const roleId = presetId.slice(5);
					return roleCardWorkerDenial(toolName, roleId, readLive().roles);
				} catch (error) {
					console.warn("[dsh-subagent-rolematrix] role-card worker guard lookup failed; allowing " + toolName + ": " + String(error?.message ?? error));
					return undefined;
				}
			}));
			mark("subagent guard registered");
		} catch (error) {
			mark("subagent guard registration failed: " + String(error?.message ?? error));
		}
	}
	// v5：子代理全局工具面裁剪。按角色卡 tools 白名单把 team_*/goals/web/jobs 等
	// 无关全局工具从子代理的 scoped 视图里隐藏（scoped MCP/skill 不受影响）；失败只 warn、fail-open。
	const restrictedChildren = new WeakSet();
	if (typeof ctx.on === "function") {
		try {
			ctx.on("agent/created", (payload) => {
				try {
					const agent = payload?.agent ?? payload;
					const result = restrictChildAgent(agent, {
						enabled: unwrap(config?.restrictChildTools, true) !== false,
						isChild: isChildSession(agent),
						roles: readLiveSafe().roles ?? {},
						composedPreset: (target) => agentPresets?.composedPreset?.(target),
						applied: restrictedChildren,
						warn: (message) => {
							console.warn("[dsh-subagent-rolematrix] restrictChildTools " + message);
							mark("restrictChildTools warn: " + message);
						}
					});
					if (result.applied) {
						if (typeof result.disposer === "function") disposers.push(result.disposer);
						mark("child tools restricted role=" + result.roleId + " allow=" + result.allow.join(","));
					} else if (result.reason === "error") {
						mark("child tools restrict failed (fail-open) role=" + String(result.roleId ?? "") + " " + String(result.error ?? ""));
					}
				} catch (error) {
					console.warn("[dsh-subagent-rolematrix] restrictChildTools handler failed; fail-open: " + String(error?.message ?? error));
					mark("restrictChildTools handler failed: " + String(error?.message ?? error));
				}
			});
			mark("agent/created listener registered");
		} catch (error) {
			mark("agent/created registration failed: " + String(error?.message ?? error));
		}
	}

	ctx.effect?.(() => () => {
		for (const [, rec] of presetState) {
			try { rec.disposer?.(); } catch { /* ignore */ }
		}
		presetState.clear();
		for (const dispose of disposers) {
			try {
				dispose?.();
			} catch {
				/* ignore */
			}
		}
	});

	// Model-facing workflow guidance, empty while the team-mode switch is off.
	if (typeof ctx.inject === "function") {
		ctx.inject(["systemPrompt"], (scoped) => {
			try {
				const sp = scoped.systemPrompt;
				// v7: the lead workflow protocol is a cache-friendly runtime-context entry
				// (dynamic, not part of the cached systemPrompt section list).
				if (typeof sp?.context === "function") {
					const ctxOrder = typeof sp.getContextOrder === "function"
						? sp.getContextOrder("SUBAGENT_DELEGATION") + 1
						: 121;
					disposers.push(sp.context({
						name: "team:roles-workflow",
						order: ctxOrder,
						text: (assembleContext) => (isChildSession(assembleContext?.agent) ? "" : (sessionSwitchOn(assembleContext?.agent) ? resolvePromptFragments(readLiveSafe()).protocol : ""))
					}));
					disposers.push(sp.context({
						name: "team:mode",
						order: ctxOrder + 1,
						text: (assembleContext) => (isChildSession(assembleContext?.agent) ? "" : (sessionSwitchOn(assembleContext?.agent) ? resolvePromptFragments(readLiveSafe()).context : ""))
					}));
					mark("systemPrompt context registered protocol+mode order=" + ctxOrder);
				}
				if (typeof sp?.section !== "function") return;
				// Tool-worker roster: lead only (child sessions get ""); shown even with the switch off; empty without tool cards.
				try {
					const toolOrder = typeof sp.getSectionOrder === "function" ? sp.getSectionOrder("TEAM_POLICY") + 2 : 602;
					const disposeTool = sp.section({
						name: "team:tool-workers",
						order: toolOrder,
						text: (assembleContext) => {
							try {
								if (isChildSession(assembleContext?.agent)) return "";
								const live = readLiveSafe();
								const override = resolvePromptFragments(live).toolWorkers;
								return override !== "" ? override : buildToolWorkerSection(live.roles);
							} catch { return ""; }
						}
					});
					disposers.push(disposeTool);
					mark("systemPrompt tool-workers section registered order=" + toolOrder);
				} catch (error) {
					mark("tool-workers section registration failed: " + String(error?.message ?? error));
				}
				// v5: worker discipline, child sessions only (lead gets "").
				try {
					const workerOrder = typeof sp.getSectionOrder === "function" ? sp.getSectionOrder("TEAM_POLICY") + 3 : 603;
					const disposeWorker = sp.section({
						name: "team:worker-directive",
						order: workerOrder,
						text: (assembleContext) => (isChildSession(assembleContext?.agent) ? TEAM_WORKER_DIRECTIVE : "")
					});
					disposers.push(disposeWorker);
					mark("systemPrompt worker-directive section registered order=" + workerOrder);
				} catch (error) {
					mark("worker-directive section registration failed: " + String(error?.message ?? error));
				}
			} catch (error) {
				mark("systemPrompt registration failed: " + String(error?.message ?? error));
			}
		});
	}

	// A/B（2026-11-14）：开关只"告诉"模型拦不住 Lead 单干 → 每轮第一步把入口指令前插到
	// messages 队首（位置/role 都最重），并把便宜档 Lead 换成强模型。开关关闭时两条都是 no-op。
	if (typeof ctx.on === "function") {
		const onEntry = async ({ agent, messages, signal, step }, next) => {
			const decision = await next();
			if (decision?.kind !== "enter" || signal?.aborted) return decision;
			const on = isSessionOn(agent?.id);
			const text = planTeamEntryDirective(
				{ step, messages },
				{ on, isChild: isChildSession(agent), entry: on ? resolvePromptFragments(readLiveSafe()).entry : undefined }
			);
			if (text === null) return decision;
			mark("pre-step directive injected step=" + step + " session=" + String(agent?.id ?? ""));
			return { ...decision, messages: [teamDirectiveMessage(text), ...decision.messages] };
		};
		// 注册顺序选项在 cordis 里既可解释为 boolean prepend、也可解释为 {prepend} 对象；
		// 不允许它成为静默失败点：带选项注册失败就退回两参注册（消息仍由我们自己前插）。
		try {
			ctx.on("agent/pre-step", onEntry, { prepend: true });
			mark("agent/pre-step listener registered (prepend)");
		} catch (error) {
			try {
				ctx.on("agent/pre-step", onEntry);
				mark("agent/pre-step listener registered (plain, prepend option rejected: " + String(error?.message ?? error) + ")");
			} catch (inner) {
				mark("agent/pre-step registration failed: " + String(inner?.message ?? inner));
			}
		}
		try {
			ctx.on("agent/request", async ({ agent }, next) => {
				const config = await next();
				if (readLive().escalateLeadModel !== true) return config;
				const escalated = planLeadEscalation(
					config,
					{ on: isSessionOn(agent?.id), isChild: isChildSession(agent), escalate: true }
				);
				if (escalated !== config) mark("lead escalated model=" + escalated?.model + " session=" + String(agent?.id ?? ""));
				return escalated;
			});
			mark("agent/request listener registered");
		} catch (error) {
			mark("agent/request registration failed: " + String(error?.message ?? error));
		}
	}

	// The settings service exposes this entry through the volatile Config above;
	// suppress its auto-generated form so the role-card page is the only editor.
	if (typeof ctx.inject === "function") {
		ctx.inject(["settings"], (scoped) => {
			try {
				if (typeof scoped.settings?.configure === "function") {
					scoped.settings.configure({ auto: false }, ctx.fiber);
				}
			} catch (error) {
				mark("settings.configure failed: " + String(error?.message ?? error));
			}
		});
	}

	// --- HTTP routes (exact paths, loopback-only writes) ---
	const mcpRouteHandler = async (req, res) => {
		if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "仅支持 GET" });
		return sendJson(res, 200, {
			ok: true,
			servers: (hostCache.servers ?? []).map(publicMcpServer),
			warnings: [...(hostCache.mcpWarnings ?? [])]
		});
	};
	const traitsRouteHandler = async (req, res) => {
		if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "仅支持 GET" });
		return sendJson(res, 200, traitsPayload());
	};
	const pruneRouteHandler = async (req, res) => {
		if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "仅支持 POST" });
		if (!isLoopbackRequest(req)) return sendJson(res, 403, { ok: false, error: "仅接受 loopback 写入" });
		try {
			const body = await readJsonBody(req);
			const sessionId = typeof body?.sessionId === "string" ? body.sessionId : "";
			if (!SESSION_ID_PATTERN.test(sessionId)) return sendJson(res, 400, { ok: false, error: "sessionId 非法" });
			const agentsService = services.agents ?? ctx.agents;
			const agents = typeof agentsService?.list === "function" ? agentsService.list() : [];
			const lead = Array.from(agents ?? []).find((agent) => sameSessionId(agent?.id, sessionId));
			if (!lead) return sendJson(res, 200, { ok: false, error: "找不到该会话的 lead agent" });
			const result = await pruneGroup(lead);
			if (!result?.ok) return sendJson(res, 200, { ok: false, error: result?.error ?? "回收失败" });
			return sendJson(res, 200, { ok: true, retired: result.retired, skipped: result.skipped });
		} catch (error) {
			return sendJson(res, 400, { ok: false, error: String(error?.message ?? error) });
		}
	};

	// 输入框 chip 没有通用宿主写入口（session RPC 不含 command/config 通道），开关走同源 HTTP：
	// GET 读、POST 写（仅 loopback）。精确路径注册，重复注册会抛错 → 只注册一次。
	if (typeof ctx.inject === "function") {
		ctx.inject(["webServer"], (scoped) => {
			for (const [route, handler] of [[MODE_ROUTE, modeHandler], [MCP_ROUTE, mcpRouteHandler], [PRUNE_ROUTE, pruneRouteHandler], [TRAITS_ROUTE, traitsRouteHandler]]) {
				try {
					const dispose = scoped.webServer.register({ kind: "exact", path: route, handler });
					if (typeof dispose === "function") disposers.push(dispose);
					mark("route registered: " + route);
				} catch (error) {
					mark("route registration failed: " + route + " " + String(error?.message ?? error));
				}
			}
		});
	}

	// Periodic auto-prune (v2): visits every lead that currently has teammates.
	try {
		const disposeTimer = startAutoPruneTimer({
			getConfig: () => readConfig(config),
			getAgents: () => { try { return services.agents ?? ctx.agents; } catch { return services.agents; } },
			teams: resolveTeamsService,
			pruneGroup
		});
		if (typeof disposeTimer === "function") disposers.push(disposeTimer);
		mark("auto-prune timer registered");
	} catch (error) { mark("auto-prune timer registration failed: " + String(error?.message ?? error)); }
}

/**
 * 每会话团队开关。
 *
 * `settings.yaml` 是 profile 级配置（所有会话共用一份），存不住「这个对话开、那个对话关」，
 * 所以开关落到一个独立的小 JSON：`~/.dsh/teams/session-mode.json` = `{sessions:{"<id>":true}}`，
 * 只记开启的会话（关闭 = 删键），最多留 200 条。缺文件/坏 JSON 一律视为全部关闭。
 */
export function modeFilePath() {
	return join(homedir(), ".dsh", "teams", "session-mode.json");
}

/** Exact-path HTTP route the input-box chip reads and writes through. */
export const MODE_ROUTE = "/dsh-subagent-rolematrix/mode";
/** Detected MCP servers (public view only) for the settings page. */
export const MCP_ROUTE = "/dsh-subagent-rolematrix/mcp";
/** Explicit prune of idle teammates for one session (loopback POST only). */
export const PRUNE_ROUTE = "/dsh-subagent-rolematrix/prune";

const MODE_MAX_SESSIONS = 200;
const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

export function readSessionModes() {
	try {
		const parsed = JSON.parse(readFileSync(modeFilePath(), "utf8"));
		return parsed !== null && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

/** 文件里的 {`default`} 是本机全局默认（新会话不再逐个点开关）。 */
export function readGlobalDefault() {
	return readSessionModes().default === true;
}

function sessionsMap() {
	const sessions = readSessionModes().sessions;
	return sessions !== null && typeof sessions === "object" ? sessions : {};
}

/**
 * 客户端的 sessionId 与宿主 agent.id 可能差一个 `session-` 前缀（目录名带、投影 id 不一定带），
 * 所以按「原样 / 补前缀 / 去前缀」三种写法查，任一枚举命中即视为开启。
 */
function modeKeyVariants(sessionId) {
	const keys = [sessionId];
	if (sessionId.startsWith("session-")) keys.push(sessionId.slice("session-".length));
	else keys.push("session-" + sessionId);
	return keys;
}

/** 两个会话 id 是否指同一个会话（容忍 session- 前缀差异）；空值一律不等。 */
export function sameSessionId(a, b) {
	if (typeof a !== "string" || typeof b !== "string" || a === "" || b === "") return false;
	const left = new Set(modeKeyVariants(a));
	return modeKeyVariants(b).some((key) => left.has(key));
}

export function isSessionOn(sessionId) {
	if (typeof sessionId !== "string" || sessionId === "") return false;
	const sessions = sessionsMap();
	for (const key of modeKeyVariants(sessionId)) {
		if (typeof sessions[key] === "boolean") return sessions[key] === true;
	}
	return readGlobalDefault();
}

function writeSessionFile(next) {
	const file = modeFilePath();
	mkdirSync(dirname(file), { recursive: true });
	const temp = file + ".tmp";
	writeFileSync(temp, JSON.stringify(next) + "\n", "utf8");
	renameSync(temp, file);
}

export function setSessionOn(sessionId, enabled) {
	const current = readSessionModes();
	const sessions = { ...sessionsMap(), [sessionId]: enabled === true };
	const ids = Object.keys(sessions);
	for (const stale of ids.slice(0, Math.max(0, ids.length - MODE_MAX_SESSIONS))) delete sessions[stale];
	writeSessionFile({ ...current, sessions });
	return enabled === true;
}

/** 全局默认：只影响没被逐个开/关过的会话。 */
export function setGlobalDefault(enabled) {
	const current = readSessionModes();
	writeSessionFile({ ...current, default: enabled === true });
	return enabled === true;
}

/** Writes are loopback-only: the chip is same-origin, nothing else should flip a session. */
function isLoopbackRequest(req) {
	const address = req.socket?.remoteAddress ?? "";
	return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function sendJson(res, status, value) {
	res.statusCode = status;
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.setHeader("cache-control", "no-store");
	res.end(JSON.stringify(value));
}

function readJsonBody(req, limit = 4096) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > limit) {
				reject(new Error("请求体过大"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
			} catch (error) {
				reject(error);
			}
		});
		req.on("error", reject);
	});
}

/** GET ?sessionId= → {enabled}；POST {sessionId,enabled} → 写入（仅 loopback）。 */
export async function modeHandler(req, res) {
	if (req.method === "GET") {
		const url = new URL(req.url ?? MODE_ROUTE, "http://127.0.0.1");
		const sessionId = url.searchParams.get("sessionId") ?? "";
		return sendJson(res, 200, { ok: true, sessionId, enabled: isSessionOn(sessionId), default: readGlobalDefault() });
	}
	if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "仅支持 GET / POST" });
	if (!isLoopbackRequest(req)) return sendJson(res, 403, { ok: false, error: "仅接受 loopback 写入" });
	try {
		const body = await readJsonBody(req);
		const sessionId = typeof body?.sessionId === "string" ? body.sessionId : "";
		if (!SESSION_ID_PATTERN.test(sessionId)) return sendJson(res, 400, { ok: false, error: "sessionId 非法" });
		const enabled = setSessionOn(sessionId, body.enabled === true);
		return sendJson(res, 200, { ok: true, sessionId, enabled });
	} catch (error) {
		return sendJson(res, 400, { ok: false, error: String(error?.message ?? error) });
	}
}

/** Unwrap a volatile config field (ref) or accept a plain JSON value. */
function unwrap(field, fallback) {
	if (field === undefined || field === null) return fallback;
	if (typeof field.get === "function") {
		const value = field.get();
		return value === undefined ? fallback : value;
	}
	return field;
}

function readConfig(config) {
	const checked = normalizeRoles(unwrap(config?.roles, SEED_ROLES));
	const autoPruneCfg = normalizeAutoPruneConfig({
		autoPrune: unwrap(config?.autoPrune, true),
		autoPruneIdleMinutes: unwrap(config?.autoPruneIdleMinutes, 30),
		autoPruneIntervalMinutes: unwrap(config?.autoPruneIntervalMinutes, 10)
	});
	const rawOverrides = unwrap(config?.promptOverrides, {});
	return {
		roles: checked.roles,
		warnings: checked.warnings,
		holidays: unwrap(config?.holidays, []),
		escalateLeadModel: unwrap(config?.escalateLeadModel, false) === true,
		escalateAfterReworks: Math.max(1, Number(unwrap(config?.escalateAfterReworks, 2)) || 2),
		maxMembers: Math.min(32, Math.max(1, Math.trunc(Number(unwrap(config?.maxMembers, 16)) || 16))),
		autoPrune: autoPruneCfg.autoPrune,
		autoPruneIdleMinutes: autoPruneCfg.idleMinutes,
		autoPruneIntervalMinutes: autoPruneCfg.intervalMinutes,
		promptProfile: unwrap(config?.promptProfile, "compact"),
		promptOverrides: rawOverrides !== null && typeof rawOverrides === "object" && !Array.isArray(rawOverrides) ? rawOverrides : {},
		visualReviewChain: (() => { const xs = unwrap(config?.visualReviewChain, ["aesthetic-executor", "planner-astra"]); return (Array.isArray(xs) ? xs : []).map(String).filter(Boolean); })(),
		aestheticJudgeChain: (() => { const xs = unwrap(config?.aestheticJudgeChain, ["aesthetic-director"]); return (Array.isArray(xs) ? xs : []).map(String).filter(Boolean); })(),
		aestheticReviewChain: (() => { const xs = unwrap(config?.aestheticReviewChain, ["aesthetic-director", "aesthetic-executor"]); return (Array.isArray(xs) ? xs : []).map(String).filter(Boolean); })()
	};
}

function describeConfig(config) {
	const enabled = config?.enabled;
	const roles = config?.roles;
	return [
		"enabled=" + (typeof enabled?.get === "function" ? "ref" : typeof enabled),
		"roles=" + (typeof roles?.get === "function" ? "ref:" + Object.keys(roles.get() ?? {}).length : typeof roles)
	].join(" ");
}

/** Active teammate for member-cap purposes (lead excluded). */
export function isActiveTeammate(member) {
	return !!member && member.role !== "lead"
		&& (member.phase === "active" || member.phase === "provisioning" || member.status === "running" || member.status === "provisioning");
}

/** Agent options only for the defined optional overrides; undefined when none. */
function spawnAgentOptionsFrom(args) {
	const options = {};
	if (typeof args?.agentProvider === "string" && args.agentProvider !== "") options.provider = args.agentProvider;
	if (typeof args?.agentModel === "string" && args.agentModel !== "") options.model = args.agentModel;
	if (typeof args?.agentReasoningEffort === "string" && args.agentReasoningEffort !== "") options.reasoningEffort = args.agentReasoningEffort;
	const maxTokens = args?.agentMaxTokens;
	if (maxTokens !== undefined && maxTokens !== null && maxTokens !== "" && Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0) options.maxTokens = Number(maxTokens);
	return Object.keys(options).length > 0 ? options : undefined;
}

/** Lead-only membership check for team_spawn (spawn/dispatch/prune). Returns an error string or undefined. */
function leadOnlyError(agentTeams, agent) {
	if (!agentTeams || typeof agentTeams.spawnTeammate !== "function") return AGENT_TEAMS_UNAVAILABLE;
	let membership;
	try { membership = typeof agentTeams.membership === "function" ? agentTeams.membership(agent) : undefined; } catch (error) {
		return "无法确认调用者身份：" + String(error?.message ?? error);
	}
	if (membership?.role !== "lead") return "只有团队 lead 可以委派/回收队友";
	return undefined;
}

function registerTools(ctx, readLive, disposers, helpers = {}) {
 // Stock-host bridge passed from apply(); a no-op fallback keeps direct registerTools callers safe.
 const presetBridge = helpers.presetBridge ?? {
  register: () => false,
  release: () => {},
  status: () => ({ attached: false, wrapped: false, reason: "bridge unavailable", registrations: 0 })
 };
 const services = helpers.services ?? {};
 // v6: safe service access — ctx.agentTeams is an inject-guarded proxy and throws
 // "cannot get property agentTeams without inject" on the real host; prefer the
 // declared inject (helpers.services) and only touch ctx.agentTeams inside try/catch.
 const teamsService = () => helpers.resolveTeamsService ? helpers.resolveTeamsService() : (() => {
  try { const svc = helpers.services?.agentTeams; if (svc) return svc; } catch { /* ignore */ }
  try { return ctx.agentTeams; } catch { return undefined; }
 })();
 // v7-consent: DSH one-shot user approval (@deepseek-ai/dsh-user-approval, ctx service "approval").
 // Resolved through helpers.services (filled by ctx.inject in apply); never touch protected getters unprotected.
 const approvalService = () => {
  try { const svc = helpers.services?.approval; if (svc) return svc; } catch { /* ignore */ }
  try { return typeof ctx.get === "function" ? ctx.get("approval") : undefined; } catch { return undefined; }
 };
 const requestSpawnApproval = async (exec, roleId) => {
  const approval = approvalService();
  if (!approval || typeof approval.request !== "function") return "unavailable";
  try {
   const outcome = await approval.request({
    agent: exec?.agent,
    toolName: "team_spawn",
    callId: exec?.callId,
    reason: "团队开关关闭：请求拉起子代理（" + (roleId || "未指定角色") + "）",
    signal: exec?.signal
   });
   return typeof outcome === "string" ? outcome : "unavailable";
  } catch { return "unavailable"; }
 };
 const approvalDeniedMessage = (outcome, exec) => {
  let message = "团队模式关闭：拉起子代理需要用户同意（审批结果：" + outcome + "）";
  if (outcome === "rejected") {
   let policy;
   try { policy = approvalService()?.effectivePolicy?.(exec?.agent?.session); } catch { policy = undefined; }
   if (policy === "never") message += "；当前会话审批策略为 never，请先在会话设置把审批策略改为 ask，或开启团队开关";
  }
  if (outcome === "unavailable") message += "；未取到 DSH approval 服务，请检查 DSH 是否挂载 dsh-user-approval";
  return message;
 };
 // Same authoritative membership/header fallback as D2; never use a child's own switch for its lead.
 const roleReadGate = (exec) => {
  const header = exec?.agent?.session?.header;
  const callerSessionId = header?.id ?? exec?.agent?.id;
  const callerParentSession = header?.parentSession;
  let membership;
  let serviceAvailable = false;
  const teams = teamsService();
  try {
   serviceAvailable = typeof teams?.membership === "function";
   if (serviceAvailable && exec?.agent) membership = teams.membership(exec.agent);
  } catch { /* Projected Agent identity can fail; the Session parent remains usable. */ }
  const leadSessionId = membership?.root?.id ?? callerParentSession;
  return readOnlyGate({ role: membership?.role, callerSessionId, callerParentSession, leadSessionId,
   ownSwitchOn: isSessionOn(callerSessionId), leadSwitchOn: isSessionOn(leadSessionId), serviceAvailable });
 };
	const register = (tool) => {
		const dispose = ctx.tools.register(tool);
		if (typeof dispose === "function") disposers.push(dispose);
	};
	// v7: compact JSON render (no pretty-printing) + declared key fields per tool.
	const makeOutput = (properties = {}) => ({
		schema: { type: "object", additionalProperties: true, properties },
		render: (_args, value) => {
			let text;
			try {
				const s = JSON.stringify(value ?? null);
				text = s === undefined ? String(value) : s;
			} catch {
				text = String(value);
			}
			return [{ type: "text", text }];
		}
	});
	const outFlag = { type: "boolean" };
	const outText = { type: "string" };
	const outObj = { type: "object", additionalProperties: true };
	const outObjs = { type: "array", items: { type: "object", additionalProperties: true } };

	// ---- action handlers (internal keys like "team_role/list"; only the 3 public tools are registered) ----
	const roleListAction = {
		name: "team_role/list",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				full: { type: "boolean", description: "true=完整角色卡（含 description/prompt 等）" },
				includePrompt: { type: "boolean", description: "true=完整角色卡（同 full）" }
			}
		},
		async execute(args = {}, exec) {
			const live = readLive();
			const full = args.full === true || args.includePrompt === true;
			const summaryKeys = ["id", "name", "enabled", "kind", "provider", "model", "reasoningEffort", "maxTokens", "costTier", "tags", "lifecycle", "fallback", "aestheticJudge", "sample"];
			const roles = Object.entries(live.roles ?? {}).map(([id, role]) => {
				const card = plain({ ...role, id });
				if (full) return card;
				const brief = {};
				for (const key of summaryKeys) if (card[key] !== undefined) brief[key] = card[key];
				return brief;
			});
			return {
				ok: true,
				enabled: isSessionOn(exec?.agent?.id),
				defaultEnabled: readGlobalDefault(),
				count: roles.length,
				dimensions: DIMENSIONS.map((d) => ({ id: d, label: DIMENSION_LABELS[d] })),
				warnings: live.warnings ?? [],
				roles
			};
		}
	};

	const roleGetAction = {
		name: "team_role/get",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: { id: { type: "string", description: "角色 id" } }
		},
		async execute(args = {}) {
			const live = readLive();
			const role = live.roles?.[args.id];
			if (role == null) return { ok: false, error: "角色不存在: " + args.id };
			return { ok: true, role: plain({ ...role, id: args.id }) };
		}
	};

	const roleSuggestAction = {
		name: "team_role/suggest",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				tags: { type: "object", additionalProperties: { type: "number" }, description: "维度→权重(1-5)" },
				task: { type: "string", description: "任务描述；无 tags 时推断维度" },
				top: { type: "number", description: "返回条数，默认 3" }
			}
		},
		async execute(args = {}, exec) {
			const live = readLive();
			const gate = roleReadGate(exec);
			if (!gate.allowed) return { ok: false, error: gate.reason };
			let tags = args.tags;
			let inferred = false;
			if ((tags == null || Object.keys(tags).length === 0) && typeof args.task === "string") {
				tags = inferTags(args.task);
				inferred = true;
			}
			if (tags == null || Object.keys(tags).length === 0) {
				return { ok: false, error: "需要 tags 或 task 之一" };
			}
			const peak = isDeepSeekPeak(new Date(), live.holidays ?? []);
			const result = rankRoles(live.roles, tags, args.top ?? 3, { deepseekPeak: peak });
			return { ok: true, tags, inferred, deepseekPeak: peak, warnings: live.warnings ?? [], ...result, gate: gate.gate };
		}
	};

	const roleStatusAction = {
		name: "team_role/status",
		parameters: { type: "object", additionalProperties: false, properties: {} },
		async execute(_args, exec) {
			const live = readLive();
			const sessionId = exec?.agent?.id;
			const ids = Object.keys(live.roles ?? {});
			return {
				ok: true,
				sessionId: sessionId ?? null,
				enabled: isSessionOn(sessionId),
				defaultEnabled: readGlobalDefault(),
				scope: "session",
				warnings: live.warnings ?? [],
				roleCount: ids.length,
				roles: ids.map((id) => ({ id })),
				dimensions: DIMENSIONS,
				host: {
					presetBridge: presetBridge.status(),
					services: Object.fromEntries(Object.keys(services).map((key) => [key, !!services[key]]))
				},
				deepseekPeak: isDeepSeekPeak(new Date(), live.holidays ?? []),
				peakWindowsBeiJing: ["周一至周五 09:00-12:00", "周一至周五 14:00-18:00"]
			};
		}
	};

	const roleModeAction = {
		name: "team_role/mode",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: { enabled: { type: "boolean", description: "true=新会话默认开启；false=默认关闭" } }
		},
		async execute(args = {}) {
			if (typeof args.enabled === "boolean") setGlobalDefault(args.enabled);
			return { ok: true, defaultEnabled: readGlobalDefault(), file: modeFilePath() };
		}
	};

	const roleActions = { list: roleListAction, get: roleGetAction, suggest: roleSuggestAction, status: roleStatusAction, mode: roleModeAction };

	register({
		name: "team_role",
		description: "团队角色库。action=list 角色卡摘要（full/includePrompt 取全文）｜get 完整卡｜suggest 按 tags/task 打分｜status 开关与角色库状态｜mode 读写全局默认 enabled。",
		output: makeOutput({
			ok: outFlag, error: outText, enabled: outFlag, defaultEnabled: outFlag, count: { type: "number" },
			roles: outObjs, role: outObj, dimensions: { type: "array" }, warnings: { type: "array" },
			file: outText, tags: outObj, inferred: outFlag, deepseekPeak: outFlag, ranked: outObjs, best: outObj,
			roleCount: { type: "number" }, host: outObj, sessionId: outText, scope: outText,
			peakWindowsBeiJing: { type: "array", items: { type: "string" } }
		}),
		parameters: {
			type: "object",
			additionalProperties: false,
			required: ["action"],
			properties: {
				action: { type: "string", enum: ["list", "get", "suggest", "status", "mode"], description: "list|get|suggest|status|mode" },
				id: roleGetAction.parameters.properties.id,
				full: roleListAction.parameters.properties.full,
				includePrompt: roleListAction.parameters.properties.includePrompt,
				tags: roleSuggestAction.parameters.properties.tags,
				task: roleSuggestAction.parameters.properties.task,
				top: roleSuggestAction.parameters.properties.top,
				enabled: roleModeAction.parameters.properties.enabled
			}
		},
		async execute(args = {}, exec) {
			const action = String(args.action ?? "");
			const handler = roleActions[action];
			if (!handler) return { ok: false, error: "team_role 需要 action ∈ list|get|suggest|status|mode" };
			return await handler.execute(args, exec);
		}
	});

	const verdictAction = {
		name: "team_review/verdict",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				taskId: { type: "string", description: "被评审的任务/产物标识" },
				reviewer: { type: "string", description: "评审角色 id；gate=auto 默认 acceptance-gate；gate=self 默认 self-review" },
				verdict: { type: "string", enum: ["pass", "needs_revision", "reject"] },
				findings: {
					type: "array",
					description: "评审发现（≤5 条）；needs_revision 至少 1 条（gate=auto/self 可空）",
					items: {
						type: "object",
						additionalProperties: true,
						properties: {
							id: { type: "string" },
							severity: { type: "string", description: "SEV1(阻断)/SEV2(必修)/SEV3(可选)" },
							file: { type: "string" },
							line: { type: "number" },
							issue: { type: "string" },
							fix: { type: "string" }
						}
					}
				},
				summary: { type: "string", description: "一句话结论" },
				kind: { type: "string", enum: ["engineering", "visual", "aesthetic"], description: "engineering（默认）/visual/aesthetic" },
				executedBy: { type: "string", description: "执行角色 id" },
				mode: { type: "string", description: "台账透传：当前困难模式，可空" },
				hardRole: { type: "string", description: "台账透传：困难模式角色，可空" },
				gate: { type: "string", enum: ["llm", "auto", "self"], description: "llm=独立评审（默认）；auto=确定性验收门禁；self=lead 自检（≤2 文件/无风险/验收全绿），默认 self-review，均记对应 gate 并跳过独立 LLM 评审" },
				acceptance: { description: "验收证据（字符串或对象），写入台账" }
			}
		},
		async execute(args = {}, exec) {
			const live = readLive();
			// Tool execution may expose an Agent projection that fails membership identity checks.
			// Fall back to the Session header parent and its switch (also admits forks/subagents).
			const header = exec?.agent?.session?.header;
			const callerSessionId = header?.id ?? exec?.agent?.id;
			const callerParentSession = header?.parentSession;
			let membership;
			let serviceAvailable = false;
			const teams = teamsService();
			try {
				serviceAvailable = typeof teams?.membership === "function";
				if (serviceAvailable && exec?.agent) membership = teams.membership(exec.agent);
			} catch { /* Header facts remain usable when exact runtime membership is unavailable. */ }
			const leadSessionId = membership?.root?.id ?? callerParentSession;
			const gate = verdictGate({ role: membership?.role, callerSessionId, callerParentSession, leadSessionId, ownSwitchOn: isSessionOn(callerSessionId), leadSwitchOn: isSessionOn(leadSessionId), serviceAvailable });
			if (!gate.allowed) return { ok: false, error: gate.reason };
			const taskId = String(args.taskId ?? "").trim();
			if (taskId === "") return { ok: false, error: "taskId 不能为空" };
			const gateMode = args.gate === "auto" ? "auto" : args.gate === "self" ? "self" : "llm";
			const acceptance = args.acceptance ?? null;
			const kind = args.kind === "visual" || args.kind === "aesthetic" ? args.kind : "engineering";
			const reviewerId = String(args.reviewer ?? "").trim() || (gateMode === "auto" ? "acceptance-gate" : gateMode === "self" ? "self-review" : "");
			const history = readReviewRounds(taskId);
			const explicitExecutedBy = String(args.executedBy ?? "").trim();
			const fallbackExecutedBy = [...history].reverse().find((row) => row.kind === "fallback" && typeof row.executedBy === "string" && row.executedBy !== "")?.executedBy;
			const executedBy = explicitExecutedBy || fallbackExecutedBy || [...history].reverse().find((row) => row.kind !== "hard" && typeof row.executedBy === "string" && row.executedBy !== "")?.executedBy || "";
			// v7: gate=llm requires an independent reviewer role id (never empty / lead / self-review / acceptance-gate / the executor).
			if (gateMode === "llm" && (reviewerId === "" || reviewerId === "lead" || (leadSessionId && reviewerId === leadSessionId) || reviewerId === "self-review" || reviewerId === "acceptance-gate" || (executedBy !== "" && reviewerId === executedBy))) {
				return { ok: false, error: "gate=llm 需要独立 reviewer（非 lead/非执行者角色 id）；普通任务用 gate:self/auto" };
			}
			// gate=self / auto: lead 自检/确定性门禁，不做独立评审身份硬检查。
			if (gateMode === "llm" && isSelfReview({ reviewer: reviewerId, executedBy, leadSessionId, callerRole: membership?.role })) return { ok: false, error: "评审者不能是执行者本人：请换另一角色（critic/verifier）评审" };
			if (gateMode !== "auto" && (reviewerId === "lead" || (leadSessionId && reviewerId === leadSessionId)) && membership?.role !== "lead") return { ok: false, error: "只有团队 lead 会话能以 lead 名义落库：请用你自己的角色 id 作为 reviewer（teammate 可以自己落库，不要冒名）。" };
			const verdict = String(args.verdict ?? "");
			if (verdict === "pass" && executedBy === "" && membership?.role !== "lead" && gateMode !== "auto" && gateMode !== "self") return { ok: false, error: "请显式提供 executedBy（实现者角色 id）" };
			if (kind !== "engineering") {
				const reviewerRole = live.roles?.[reviewerId];
				if (kind === "visual") {
					if (reviewerRole == null) return { ok: false, error: "视觉评审要把 reviewer 写成视觉核验角色 id（如 aesthetic-executor），当前是「" + reviewerId + "」。未落库。" };
					if (!isVisualVerifier(reviewerRole)) return { ok: false, error: "「" + reviewerId + "」视觉权重不足（ui-visual<3 且 ui-impl<5），不能做 V1 视觉评审。未落库。" };
				} else {
					if (reviewerRole == null) return { ok: false, error: "美学评审要把 reviewer 写成美学角色 id（如 aesthetic-director），当前是「" + reviewerId + "」。未落库。" };
					if (!isAestheticReviewer(reviewerRole)) return { ok: false, error: "「" + reviewerId + "」未标记 aestheticJudge=true，不能做 V2 美学终审；改用 aesthetic-director（先跑 team_review({action:\"visual\"}) 确认 tier=V2）。未落库。" };
				}
			}
			if (!["pass", "needs_revision", "reject"].includes(verdict)) return { ok: false, error: "verdict 只能是 pass / needs_revision / reject" };
			const normalized = normalizeFindings(args.findings);
			if (normalized.problems.length > 0) return { ok: false, error: "findings 形状非法，未落库（零副作用）", problems: normalized.problems };
			const findings = normalized.findings;
			const blocking = findings.filter((f) => f.severity !== "SEV3" && f.resolved !== true);
			if (verdict === "needs_revision" && findings.length === 0 && gateMode !== "auto" && gateMode !== "self") return { ok: false, error: "needs_revision 必须带 ≥1 条 findings；没有具体问题就是 pass。未落库。" };
			if (verdict === "pass" && blocking.length > 0) return { ok: false, error: "带未修 SEV1/SEV2 的 pass 不被接受；先 repair，或改判 needs_revision。未落库。", blocking };
			const repairs = history.filter((row) => row.verdict === "needs_revision").length;
			const round = repairs + (verdict === "needs_revision" ? 1 : 0);
			const maxRounds = Math.max(1, Number(process.env.DSH_TEAM_REVIEW_MAX_ROUNDS) || 2);
			const escalated = verdict !== "pass" && (verdict === "reject" || round > maxRounds);
			const hardRow = history.filter((r) => r.kind === "hard").pop();
			const row = { ts: new Date().toISOString(), taskId, kind, executedBy, reviewer: reviewerId, verdict, findings, summary: String(args.summary ?? ""), round, escalated, sessionId: (leadSessionId ?? callerSessionId) ?? "", mode: String(args.mode ?? hardRow?.mode ?? "NORMAL"), hardRole: String(args.hardRole ?? hardRow?.roleId ?? ""), gate: gateMode, acceptance };
			try {
				const file = reviewLedgerPath(taskId);
				mkdirSync(dirname(file), { recursive: true });
				appendFileSync(file, JSON.stringify(row) + "\n", "utf8");
			} catch (error) {
				return { ok: false, error: "台账写入失败：" + String(error?.message ?? error) };
			}
			const fallbackAfter = live.escalateAfterReworks;
			const chain = [live.roles?.[reviewerId]?.fallback, ...(kind === "visual" ? (live.visualReviewChain ?? []) : kind === "aesthetic" ? (live.aestheticJudgeChain ?? []) : (live.aestheticReviewChain ?? []))].filter((id) => typeof id === "string" && id !== "");
			const layerPick = kind !== "engineering" && verdict !== "pass"
				? kind === "aesthetic"
					? pickAestheticReviewer(live.roles, { reviewer: reviewerId, executedBy, chain })
					: pickVisualReviewer(live.roles, { reviewer: reviewerId, executedBy, chain })
				: null;
			const fallback = verdict === "pass"
				? null
				: kind !== "engineering"
					? (layerPick?.roleId ? { ...layerPick, reason: kind === "aesthetic" ? "美学终审换一张达标的卡" : "视觉核对换一张达标的卡" } : null)
					: pickEngineeringFallback(live.roles, { executedBy, tags: live.roles?.[executedBy]?.tags ?? {}, round, after: fallbackAfter, verdict });
			const warnings = [...(live.warnings ?? [])];
			if (fallback?.roleId) {
				try { appendFileSync(reviewLedgerPath(taskId), JSON.stringify({ ts: new Date().toISOString(), taskId, kind: "fallback", executedBy: fallback.roleId, reviewer: reviewerId, verdict, round }) + "\n", "utf8"); }
				catch (error) { warnings.push("fallback 台账写入失败：" + String(error?.message ?? error)); }
			}
			const action = verdict === "pass" ? "accept" : fallback !== null ? "fallback" : "escalate";
			const next = action === "accept"
				? "任务通过：置完成并进入验收（证据 = verify 输出/产物路径）。"
				: action === "fallback"
					? "按 findings 生成 repair（不要复用原任务），但执行者/评审者换成 fallback.roleId：team_spawn({action:\"spawn\",role_id:该 id})，把 findings 原文写进 prompt。同一任务不要再让原卡重试。"
					: "兜底链已耗尽或遭 reject：停止自动循环，把 findings 原文交给用户，并说明缺哪张更强的卡。";
			return { ok: true, taskId, kind, verdict, round, maxRounds, fallbackAfter, action, blocking: blocking.length, ...(fallback ? { fallback } : {}), escalated, blocked: action === "escalate", skipped: layerPick?.skipped ?? [], next, ledger: reviewLedgerPath(taskId), warnings, gate: gateMode, acceptance };
		}
	};

	const visualAction = {
		name: "team_review/visual",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				taskId: { type: "string", description: "任务标识" },
				executedBy: { type: "string", description: "执行角色 id" },
				userForcedAesthetic: { type: "boolean", description: "用户点名要美学终审" },
				externalDeliverable: { type: "boolean", description: "对外交付物：置 requiresJudge，不自动升 V2" },
				triggers: { type: "array", items: { type: "string" }, description: "user_forced / astra_2_rounds" }
			}
		},
		async execute(args = {}, exec) {
			const live = readLive();
			const gate = roleReadGate(exec);
			if (!gate.allowed) return { ok: false, error: "本会话未开启团队模式：点输入框右侧「团队」开关后重试。" };
			const taskId = String(args.taskId ?? "").trim();
			const executedBy = String(args.executedBy ?? "").trim();
			const header = exec?.agent?.session?.header;
			const sessionId = header?.id ?? exec?.agent?.id ?? "";
			const parentSession = typeof header?.parentSession === "string" ? header.parentSession : "";
			const rows = taskId === "" ? [] : readReviewRounds(taskId);
			const explicit = Array.isArray(args.triggers) ? args.triggers.map(String) : [];
			const triggers = [];
			let callerRole;
			try { const teams = teamsService(); if (typeof teams?.membership === "function" && exec?.agent) callerRole = teams.membership(exec.agent)?.role; } catch { /* unknown identity has no trigger authority */ }
			if (callerRole === "lead" && (args.userForcedAesthetic === true || explicit.includes("user_forced"))) triggers.push("user_forced");
			const reworks = rows.filter((r) => r.kind === "visual" && r.verdict === "needs_revision").length;
			if (reworks >= 2) triggers.push("astra_2_rounds");
			const requiresJudge = args.externalDeliverable === true;
			const taskUsed = rows.filter((r) => r.kind === "aesthetic").length;
			let sessionUsed = 0;
			try {
				const dir = join(homedir(), ".dsh", "teams", "reviews");
				if (existsSync(dir)) for (const file of readdirSync(dir)) {
					if (!file.endsWith(".jsonl")) continue;
					for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
						if (line.trim() === "") continue;
						try {
							const row = JSON.parse(line);
							if (row.kind !== "aesthetic") continue;
							// 旧行没有 sessionId；有 sessionId 的行可能是 teammate 写的（记的是 lead 会话）
							if (sessionId === "" || typeof row.sessionId !== "string") continue;
							if (sameSessionId(row.sessionId, sessionId) || (parentSession !== "" && sameSessionId(row.sessionId, parentSession))) sessionUsed += 1;
						} catch { /* 半行 */ }
					}
				}
			} catch { /* 台账读不到按 0 计 */ }
			const quota = { task: { used: taskUsed, cap: 1 }, session: { used: sessionUsed, cap: 3 } };
			const exhausted = taskUsed >= 1 || sessionUsed >= 3;
			const wantV2 = triggers.length > 0;
			const judge = wantV2 && !exhausted ? pickAestheticReviewer(live.roles, { executedBy, chain: live.aestheticJudgeChain }) : null;
			const tier = judge?.roleId ? "V2" : "V1";
			const visual = tier === "V1" ? pickVisualReviewer(live.roles, { executedBy, chain: live.visualReviewChain }) : null;
			const roleId = tier === "V2" ? judge.roleId : (visual?.roleId ?? null);
			const role = roleId == null ? null : live.roles?.[roleId];
			const why = roleId == null ? "视觉链无可用角色，请交人工或补充符合条件的角色。" : tier === "V2"
				? "触发 " + triggers.join("/") + "，美学终审配额未耗尽（任务 " + taskUsed + "/1，会话 " + sessionUsed + "/3），交 aestheticJudgeChain 签字。"
				: wantV2
					? "美学终审配额已耗尽（任务 " + taskUsed + "/1，会话 " + sessionUsed + "/3），降级 V1 视觉核对，超配额部分转人工。"
					: "无 V2 触发条件，走 V1 视觉核对；V0 机检仍由 verifier-ds 负责。";
			return {
				ok: true, taskId, tier, blocked: roleId == null, skipped: (tier === "V2" ? judge : visual)?.skipped ?? [],
				machineCheck: { roleId: "verifier-ds", checks: ["尺寸", "裁切", "溢出", "对比度", "像素差"] },
				// V0.5：能看到截图的廉价粗筛，硬伤直接打回，不烧 V1 的 Astra。
				prescreen: { roleId: "gemini-argon-vision", checks: ["裁切", "溢出", "错位", "文字截断"], note: "截图先过粗筛；无截图的任务跳过，直接 V0/V1" },
				roleId, spawnArgs: role == null ? null : spawnArgsOf(role),
				chain: tier === "V2" ? live.aestheticJudgeChain : live.visualReviewChain,
				triggers, requiresHuman: exhausted || roleId == null, requiresJudge, quota, why,
				next: tier === "V2"
					? "先过 V0.5 prescreen（gemini-argon-vision 看截图判硬伤，有硬伤先打回），再 team_spawn(role_id=" + roleId + ")，结论用 team_review({action:\"verdict\",kind:\"aesthetic\"}) 落库。"
					: roleId == null
						? "视觉链无可用卡：先把任务交人工，或补一张 ui-visual>=3 / ui-impl>=5 的角色卡。"
						: "先过 V0.5 prescreen 粗筛（gemini-argon-vision，有硬伤先打回），再 team_spawn(role_id=" + roleId + ")，结论用 team_review({action:\"verdict\",kind:\"visual\"}) 落库；V0 机检仍走 verifier-ds。"
			};
		}
	};

	const hardAction = {
		name: "team_review/hard",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				taskId: { type: "string", description: "任务标识" },
				hard_action: { type: "string", enum: ["status", "enter", "report"], description: "hard 子动作：status 只读（默认）/enter/report 写台账" },
				mode: { type: "string", enum: ["NORMAL", "HARD_PLAN", "HARD_EXEC", "HARD_SOLO"], description: "显式指定当前模式；缺省读台账" },
				rounds: { type: "number", description: "累计返工轮次" },
				repeatedFindings: { type: "boolean", description: "本轮 findings 与上轮重复" },
				escalated: { type: "boolean", description: "评审已升级" },
				userSaidStuck: { type: "boolean", description: "用户明确说卡住了" },
				soloRounds: { type: "number", description: "单线已执行轮次" },
				findingsUnchangedRounds: { type: "number", description: "findings 连续未变化的轮次" },
				planSpawnsUsed: { type: "number", description: "已 spawn 突围规划次数" },
				planSpawnsCap: { type: "number", description: "突围规划配额上限，默认 1；0=直接 HARD_SOLO" },
				maxSoloRounds: { type: "number", description: "单线轮数上限，默认 6" }
			}
		},
		async execute(args = {}, exec) {
			const hardStep = ["enter", "report"].includes(args.hard_action) ? args.hard_action : "status";
			let gate;
			let membership;
			const teams = teamsService();
			try { if (typeof teams?.membership === "function" && exec?.agent) membership = teams.membership(exec.agent); } catch { /* unknown caller cannot downgrade */ }
			if (hardStep === "status") gate = roleReadGate(exec);
			else {
				const header = exec?.agent?.session?.header;
				const callerSessionId = header?.id ?? exec?.agent?.id;
				const callerParentSession = header?.parentSession;
				let serviceAvailable = false;
				try { serviceAvailable = typeof teams?.membership === "function"; if (serviceAvailable && exec?.agent) membership = teams.membership(exec.agent); } catch { /* strict gate below */ }
				const leadSessionId = membership?.root?.id ?? callerParentSession;
				gate = verdictGate({ role: membership?.role, callerSessionId, callerParentSession, leadSessionId, ownSwitchOn: isSessionOn(callerSessionId), leadSwitchOn: isSessionOn(leadSessionId), serviceAvailable });
			}
			if (!gate.allowed) return { ok: false, error: gate.reason };
			const taskId = String(args.taskId ?? "").trim();
			if (taskId === "") return { ok: false, error: "taskId 不能为空" };
			const sessionId = exec?.agent?.session?.header?.id ?? exec?.agent?.id ?? "";
			const rows = readReviewRounds(taskId);
			const previous = rows.filter((r) => r.kind === "hard").pop();
			const modes = ["NORMAL", "HARD_PLAN", "HARD_EXEC", "HARD_SOLO"];
			const previousMode = modes.includes(previous?.mode) ? previous.mode : "NORMAL";
			const requestedMode = modes.includes(args.mode) ? args.mode : previousMode;
			const downgrade = modes.indexOf(requestedMode) < modes.indexOf(previousMode);
			if (downgrade && membership?.role !== "lead") return { ok: false, error: "只有团队 lead 可以降低困难模式" };
			if (downgrade && hardStep === "status") return { ok: false, error: "降级必须使用 enter 或 report 写入台账" };
			const mode = downgrade ? requestedMode : modes[Math.max(modes.indexOf(previousMode), modes.indexOf(requestedMode))];
			const count = (value, fallback = 0) => Number.isFinite(Number(value)) ? Math.max(0, Math.trunc(Number(value))) : fallback;
			const planSpawnsCap = count(args.planSpawnsCap, 1);
			const revisions = rows.filter((row) => row.verdict === "needs_revision");
			const derivedRounds = revisions.length;
			const derivedSoloRounds = rows.filter((row) => row.kind === "hard" && row.mode === "HARD_SOLO").length;
			const latestFindings = revisions.at(-1)?.findings;
			const fingerprint = (findings) => (Array.isArray(findings) ? findings : []).map((f) => [f.severity, f.file, f.line, f.issue].join("|")).sort().join("\n");
			const latestFingerprint = fingerprint(latestFindings);
			let derivedUnchanged = 0;
			for (let i = revisions.length - 1; i >= 0 && fingerprint(revisions[i].findings) === latestFingerprint; i--) derivedUnchanged++;
			const next = decideHardMode({
				mode,
				rounds: Math.max(derivedRounds, count(args.rounds)),
				repeatedFindings: args.repeatedFindings === true,
				escalated: args.escalated === true,
				userSaidStuck: args.userSaidStuck === true,
				planSpawnsUsed: count(args.planSpawnsUsed),
				planSpawnsCap,
				soloRounds: Math.max(derivedSoloRounds, count(args.soloRounds)),
				findingsUnchangedRounds: Math.max(derivedUnchanged, count(args.findingsUnchangedRounds)),
				maxSoloRounds: count(args.maxSoloRounds, 6)
			});
			if (hardStep !== "status") {
				try {
					const file = reviewLedgerPath(taskId);
					mkdirSync(dirname(file), { recursive: true });
					if (downgrade) appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), taskId, kind: "hard", action: "downgrade", mode, sessionId }) + "\n", "utf8");
					appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), taskId, kind: "hard", mode: next.mode, action: next.action, roleId: next.roleId, why: next.why, sessionId }) + "\n", "utf8");
				} catch (error) {
					return { ok: false, error: "台账写入失败：" + String(error?.message ?? error) };
				}
			}
			const line = "[HARD] task=" + taskId + " mode=" + next.mode + " plan=" + count(args.planSpawnsUsed) + "/" + planSpawnsCap + " rounds=" + Math.max(derivedRounds, count(args.rounds)) + " action=" + next.action + " role=" + (next.roleId ?? "-") + " why=" + next.why;
			return { ok: true, taskId, written: hardStep !== "status", ...next, line, ledger: reviewLedgerPath(taskId) };
		}
	};

	const fallbackAction = {
		name: "team_review/fallback",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				taskId: { type: "string", description: "任务 id" },
				kind: { type: "string", enum: ["engineering", "visual", "aesthetic"], description: "默认 engineering" },
				executedBy: { type: "string", description: "当前执行角色 id" },
				failedReviewer: { type: "string", description: "起不来的评审角色 id" },
				round: { type: "number", description: "已返工轮次" },
				reason: { type: "string", description: "兜底原因（写台账）" }
			}
		},
		async execute(args = {}, exec) {
			const live = readLive();
			const gate = roleReadGate(exec);
			if (!gate.allowed) return { ok: false, error: "本会话未开启团队模式：点输入框右侧「团队」开关后重试。" };
			const taskId = String(args.taskId ?? "").trim();
			if (taskId === "") return { ok: false, error: "taskId 不能为空" };
			const kind = args.kind === "aesthetic" ? "aesthetic" : args.kind === "visual" ? "visual" : "engineering";
			const executedBy = String(args.executedBy ?? "").trim();
			const failedReviewer = String(args.failedReviewer ?? "").trim();
			const round = Math.max(0, Math.round(Number(args.round) || 0));
			const chain = [live.roles?.[executedBy]?.fallback, ...(kind === "aesthetic" ? (live.aestheticJudgeChain ?? []) : kind === "visual" ? (live.visualReviewChain ?? []) : (live.aestheticReviewChain ?? []))].filter((id) => typeof id === "string" && id !== "");
			const pick = kind === "aesthetic"
				? pickAestheticReviewer(live.roles, { reviewer: failedReviewer, executedBy, chain })
				: kind === "visual"
					? pickVisualReviewer(live.roles, { reviewer: failedReviewer, executedBy, chain })
					: pickEngineeringFallback(live.roles, { executedBy, tags: live.roles?.[executedBy]?.tags ?? {}, round, after: live.escalateAfterReworks, force: true });
			const fallback = pick?.roleId ? pick : null;
			const row = { ts: new Date().toISOString(), taskId, kind, verdict: "fallback_plan", executedBy, reviewer: failedReviewer, reason: String(args.reason ?? ""), pick: fallback?.roleId ?? null, round };
			try {
				const file = reviewLedgerPath(taskId);
				mkdirSync(dirname(file), { recursive: true });
				appendFileSync(file, JSON.stringify(row) + "\n", "utf8");
			} catch { /* 台账失败不阻断选人 */ }
			return {
				ok: true, taskId, kind, round, ...(fallback ? { fallback } : {}), blocked: fallback === null, chain, gate: gate.gate,
				skipped: pick?.skipped ?? [],
				next: fallback === null
					? "兜底链耗尽：任务不得标 completed；美学项在汇报里单列「技术项通过、美学未评审」，并交用户裁决。"
					: "team_spawn({action:\"spawn\",role_id:\"" + fallback.roleId + "\"})，把任务契约 + findings 原文写进 prompt。"
			};
		}
	};

	const diagnoseAction = {
		name: "team_review/diagnose",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				sessionId: { type: "string", description: "子 agent 的 sessionId；省略则列最近会话错误" },
				limit: { type: "number", description: "每条会话最多返回几条错误，默认 5" }
			}
		},
		async execute(args = {}) {
			const limit = Math.max(1, Math.min(20, Number(args.limit) || 5));
			const wanted = String(args.sessionId ?? "").trim();
			const files = listSessionFiles(wanted);
			if (files.length === 0) return { ok: false, error: "找不到会话记录", sessionId: wanted || null, hint: "sessions 根目录：" + join(homedir(), ".dsh", "sessions") };
			const report = [];
			for (const file of files.slice(0, wanted === "" ? 8 : 3)) {
				let size = 0;
				try { size = statSync(file).size; } catch { /* ignore */ }
				report.push({ file, size, errors: readSessionErrors(file, limit) });
			}
			return { ok: true, sessionId: wanted || null, count: report.length, sessions: report };
		}
	};

	const reviewActions = { verdict: verdictAction, visual: visualAction, hard: hardAction, fallback: fallbackAction, diagnose: diagnoseAction };

	register({
		name: "team_review",
		description: "评审与诊断。action=verdict 落库裁决（gate=llm 独立评审｜auto 确定性验收｜self 自检，默认 reviewer 对应 acceptance-gate/self-review）｜visual 视觉分流｜hard 困难模式（hard_action）｜fallback 兜底选人｜diagnose 会话错误。",
		output: makeOutput({
			ok: outFlag, error: outText, taskId: outText, kind: outText, verdict: outText, round: { type: "number" },
			maxRounds: { type: "number" }, blocking: { type: "number" }, action: outText, fallback: outObj, escalated: outFlag,
			blocked: outFlag, skipped: { type: "array" }, next: outText, ledger: outText, warnings: { type: "array" },
			gate: outText, acceptance: {}, tier: outText, written: outFlag, mode: outText
		}),
		parameters: {
			type: "object",
			additionalProperties: false,
			required: ["action"],
			properties: {
				action: { type: "string", enum: ["verdict", "visual", "hard", "fallback", "diagnose"], description: "verdict|visual|hard|fallback|diagnose" },
				...Object.fromEntries(Object.entries({
					taskId: verdictAction.parameters.properties.taskId,
					reviewer: verdictAction.parameters.properties.reviewer,
					verdict: verdictAction.parameters.properties.verdict,
					findings: verdictAction.parameters.properties.findings,
					summary: verdictAction.parameters.properties.summary,
					kind: verdictAction.parameters.properties.kind,
					executedBy: verdictAction.parameters.properties.executedBy,
					mode: verdictAction.parameters.properties.mode,
					hardRole: verdictAction.parameters.properties.hardRole,
					gate: verdictAction.parameters.properties.gate,
					acceptance: verdictAction.parameters.properties.acceptance,
					userForcedAesthetic: visualAction.parameters.properties.userForcedAesthetic,
					externalDeliverable: visualAction.parameters.properties.externalDeliverable,
					triggers: visualAction.parameters.properties.triggers,
					hard_action: hardAction.parameters.properties.hard_action,
					rounds: hardAction.parameters.properties.rounds,
					repeatedFindings: hardAction.parameters.properties.repeatedFindings,
					escalated: hardAction.parameters.properties.escalated,
					userSaidStuck: hardAction.parameters.properties.userSaidStuck,
					soloRounds: hardAction.parameters.properties.soloRounds,
					findingsUnchangedRounds: hardAction.parameters.properties.findingsUnchangedRounds,
					planSpawnsUsed: hardAction.parameters.properties.planSpawnsUsed,
					planSpawnsCap: hardAction.parameters.properties.planSpawnsCap,
					maxSoloRounds: hardAction.parameters.properties.maxSoloRounds,
					failedReviewer: fallbackAction.parameters.properties.failedReviewer,
					round: fallbackAction.parameters.properties.round,
					reason: fallbackAction.parameters.properties.reason,
					sessionId: diagnoseAction.parameters.properties.sessionId,
					limit: diagnoseAction.parameters.properties.limit
				}))
			}
		},
		async execute(args = {}, exec) {
			const action = String(args.action ?? "");
			const handler = reviewActions[action];
			if (!handler) return { ok: false, error: "team_review 需要 action ∈ verdict|visual|hard|fallback|diagnose" };
			return await handler.execute(args, exec);
		}
	});

	/** plan_path/plan_section must be paired; returns the loaded slice or a readable error. */
	const resolvePlanArgs = (args) => {
		const planPath = typeof args?.plan_path === "string" ? args.plan_path.trim() : "";
		const planSection = typeof args?.plan_section === "string" ? args.plan_section.trim() : "";
		if (planPath === "" && planSection === "") return { ok: true, slice: null };
		if (planPath === "" || planSection === "") return { ok: false, error: "plan_path 与 plan_section 必须成对提供" };
		try { return { ok: true, slice: loadPlanSlice(planPath, planSection) }; }
		catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
	};

	/** Shared spawn path for team_spawn(action=spawn) and team_spawn(action=dispatch) (never throws). */
	const spawnRole = async (agent, args = {}, exec, options = {}) => {
		try {
			const teams = teamsService();
			const denied = leadOnlyError(teams, agent);
			if (denied) return { ok: false, error: denied };
			const roleId = String(args.role_id ?? "").trim();
				if (roleId === "") return { ok: false, error: "role_id 不能为空" };
				const live = readLive();
				const card = live.roles?.[roleId];
				if (card != null && card.enabled === false) return { ok: false, error: "角色已禁用: " + roleId };
				const teamOn = sessionSwitchOn(agent);
				// v7-consent-fix: 工具卡（kind === "tool"）免审批；普通卡/缺省 kind/无法解析到角色走一次性审批（保守）。
				if (!teamOn && options.approvalGranted !== true && !isToolCard(card)) {
					const outcome = await requestSpawnApproval(exec, roleId);
					if (outcome !== "allowed-once") return { ok: false, error: approvalDeniedMessage(outcome, exec) };
				}
				if (card == null) return { ok: false, error: "角色不存在: " + roleId };
				// v5: validate the plan slice pair before any side effect (no half-created members).
				const planArgs = resolvePlanArgs(args);
				if (!planArgs.ok) return { ok: false, error: planArgs.error };
				// Ensure host discovery + preset registration finished before choosing agentPreset / spawning.
				// refreshHostState awaits presetSync internally; a refresh failure must not block the spawn.
				try { await helpers.refreshHostState?.(); } catch { /* continue with the cached host state */ }
				const maxMembers = Math.min(32, Math.max(1, Math.trunc(Number(unwrap(helpers.config?.maxMembers, 16)) || 16)));
				const autoPruneCfg = normalizeAutoPruneConfig({
					autoPrune: unwrap(helpers.config?.autoPrune, true),
					autoPruneIdleMinutes: unwrap(helpers.config?.autoPruneIdleMinutes, 30),
					autoPruneIntervalMinutes: unwrap(helpers.config?.autoPruneIntervalMinutes, 10)
				});
				const autoPrune = autoPruneCfg.autoPrune;
				const minIdleMs = autoPruneCfg.idleMinutes > 0 ? autoPruneCfg.idleMinutes * 60000 : 0;
				let members = [];
				try { members = (await teams.listMembers(agent)) ?? []; } catch (error) { return { ok: false, error: "读取成员失败：" + String(error?.message ?? error) }; }
				let active = members.filter(isActiveTeammate);
				let autoSkipped = [];
				if (active.length >= maxMembers && autoPrune) {
					const pruned = await helpers.pruneGroup?.(agent, undefined, { activeLimit: maxMembers, minIdleMs });
					if (Array.isArray(pruned?.skipped)) autoSkipped = pruned.skipped;
					try { members = (await teams.listMembers(agent)) ?? []; } catch { /* keep the previous count */ }
					active = members.filter(isActiveTeammate);
				}
				if (active.length >= maxMembers) {
					return { ok: false, error: "成员数已达上限（" + maxMembers + "）：先回收空闲成员再委派", skipped: autoSkipped };
				}
				const agentPreset = (isToolCard(card) || isTrim(card.tools)) ? rolePresetId(roleId) : undefined;
				const brief = lintBrief(String(args.prompt ?? "").trim());
				const basePromptText = [String(card.prompt ?? "").trim(), String(args.prompt ?? "").trim()].filter(Boolean).join("\n\n");
				const composed = composeSpawnPrompt(basePromptText, planArgs.slice);
				const promptText = composed.prompt;
				const context = args.context === "fork" ? "fork" : "fresh";
				// [E3 兼容补丁] 角色卡 provider/model/reasoningEffort/maxTokens 默认 + args 覆盖优先（spawnArgsOf→agentOptions 键名转换）
				const mergedAgentOptions = { ...spawnAgentOptionsFrom(spawnArgsOf(card)), ...(spawnAgentOptionsFrom(args) ?? {}) };
				const agentOptions = Object.keys(mergedAgentOptions).length > 0 ? mergedAgentOptions : undefined;
				// Independent promptBlocks array: the stock-host bridge keys on this exact reference
				// and is released in finally; agentPreset/agentOptions are still forwarded for patched hosts.
				const promptBlocks = [{ type: "text", text: promptText }];
				presetBridge.register(promptBlocks, { agentPreset, agentOptions });
				let member;
				try {
					member = await teams.spawnTeammate(agent, {
						name: args.name,
						description: args.description,
						prompt: promptBlocks,
						context,
						provider: context === "fork" ? "fork" : "spawn",
						agentPreset,
						agentOptions,
						signal: exec?.signal
					});
				} finally {
					presetBridge.release(promptBlocks);
				}
				// [E2 兼容补丁] agent-team 的 spawnTeammate 返回 { member: memberView }：解包 member 视图并只保留短字段
				const rawMember = member && typeof member === "object" && member.member && typeof member.member === "object" ? member.member : member;
				const leadId = String(agent?.id ?? "");
				if (leadId !== "") {
					const map = helpers.readSpawnMap ? helpers.readSpawnMap(leadId) : {};
					map[rawMember?.name ?? args.name] = { roleId, at: new Date().toISOString() };
					helpers.writeSpawnMap?.(leadId, map);
				}
				try { void helpers.refreshHostState?.(); } catch { /* refresh is best-effort */ }
				const memberBrief = rawMember && typeof rawMember === "object"
					? Object.fromEntries(["name", "role", "phase", "status"].map((key) => [key, rawMember[key]]).filter(([, value]) => value !== undefined))
					: {};
				return {
					ok: true,
					role_id: roleId,
					target: rawMember?.name ?? args.name,
					sessionId: rawMember?.id ?? null,
					member: memberBrief,
					agentPreset: agentPreset ?? null,
					brief,
					...(composed.plan ? { plan: composed.plan } : {})
				};
		} catch (error) {
			return { ok: false, error: String(error?.message ?? error) };
		}
	};

	const spawnAction = {
		name: "team_spawn/spawn",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				role_id: { type: "string", description: "角色卡 id" },
				name: { type: "string", description: "唯一成员名（lower-kebab-case）" },
				description: { type: "string", description: "spawn=职责简述；dispatch=任务详情与验收标准（首行「执行角色：<roleId>」）" },
				prompt: { type: "string", description: "任务书；角色卡提示词会自动放在前面" },
				context: { type: "string", enum: ["fresh", "fork"], description: "fresh 默认；fork 继承已完成轮次" },
				agentProvider: { type: "string", description: "临时覆盖 provider" },
				agentModel: { type: "string", description: "临时覆盖 model" },
				agentReasoningEffort: { type: "string", description: "临时覆盖思考强度" },
				agentMaxTokens: { type: "number", description: "临时覆盖单轮输出上限" },
				plan_path: { type: "string", description: "可选：PLAN Markdown 路径；与 plan_section 成对，只注入该节（≤8000 字符）" },
				plan_section: { type: "string", description: "可选：plan 标题节（可带/不带 #）；与 plan_path 成对" }
			}
		},
		async execute(args = {}, exec) {
			return await spawnRole(exec?.agent, args, exec);
		}
	};

	const dispatchAction = {
		name: "team_spawn/dispatch",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				subject: { type: "string", description: "任务标题（≤200 字符）" },
				role_id: { type: "string", description: "角色卡 id" },
				prompt: { type: "string", description: "任务书；角色卡提示词会自动放在前面" },
				writeScopes: { type: "array", items: { type: "string" }, description: "写集前缀" },
				blockedBy: { type: "array", items: { type: "string" }, description: "前置任务 id" },
				write_scopes: { type: "array", items: { type: "string" }, description: "writeScopes 别名" },
				blocked_by: { type: "array", items: { type: "string" }, description: "blockedBy 别名" }
			}
		},
		async execute(args = {}, exec) {
			try {
				const teams = teamsService();
				const agent = exec?.agent;
				const denied = leadOnlyError(teams, agent);
				if (denied) return { ok: false, error: denied };
				if (typeof teams.createTask !== "function" || typeof teams.updateTask !== "function") {
					return { ok: false, error: "agentTeams 服务不支持任务板（createTask/updateTask 不可用）" };
				}
				const roleId = String(args.role_id ?? "").trim();
				if (roleId === "") return { ok: false, error: "role_id 不能为空" };
				const live = readLive();
				const card = live.roles?.[roleId];
				if (card != null && card.enabled === false) return { ok: false, error: "角色已禁用: " + roleId };
				const teamOn = sessionSwitchOn(agent);
				// v7-consent-fix: 工具卡免审批；普通卡/无法解析到角色在 createTask 前先审批（保守）。
				if (!teamOn && !isToolCard(card)) {
					const outcome = await requestSpawnApproval(exec, roleId);
					if (outcome !== "allowed-once") return { ok: false, error: approvalDeniedMessage(outcome, exec) };
				}
				if (card == null) return { ok: false, error: "角色不存在: " + roleId };
				// v5: validate the plan slice pair before creating the task (zero side effects on bad input).
				const planArgs = resolvePlanArgs(args);
				if (!planArgs.ok) return { ok: false, error: planArgs.error };
				const subject = String(args.subject ?? "").trim();
				const description = String(args.description ?? "").trim();
				if (subject === "") return { ok: false, error: "subject 不能为空" };
				if (description === "") return { ok: false, error: "description 不能为空" };
				const cleanList = (value) => (Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : []);
				const writeScopes = cleanList(args.writeScopes ?? args.write_scopes);
				const blockedBy = cleanList(args.blockedBy ?? args.blocked_by);
				// Member name: explicit, or derived from role_id with a numeric suffix on conflict.
				let name = typeof args.name === "string" ? args.name.trim() : "";
				if (name === "") {
					const base = roleId.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "worker";
					let members = [];
					try { members = (await teams.listMembers(agent)) ?? []; } catch { members = []; }
					const taken = new Set((Array.isArray(members) ? members : []).map((member) => String(member?.name ?? "")));
					name = base;
					for (let n = 2; taken.has(name); n += 1) name = base + "-" + n;
				}
				// 1) create the task
				let task;
				try {
					task = await teams.createTask(agent, {
						subject, description,
						...(blockedBy.length > 0 ? { blockedBy } : {}),
						...(writeScopes.length > 0 ? { writeScopes } : {})
					});
				} catch (error) {
					return { ok: false, error: "创建任务失败：" + String(error?.message ?? error) };
				}
				const taskId = String(task?.id ?? "");
				if (taskId === "") return { ok: false, error: "创建任务失败：未返回任务 id" };
				// Best-effort cleanup: release a claimed task, delete an unclaimed pending one.
				const cleanupTask = async (view) => {
					try {
						if (!view || typeof view.id !== "string") return false;
						const action = view.status === "in_progress" ? "release" : "delete";
						await teams.updateTask(agent, { taskId: view.id, expectedRevision: view.revision, action });
						return true;
					} catch { return false; }
				};
				// 2) claim it for the member about to spawn
				let claimed;
				try {
					claimed = await teams.updateTask(agent, { taskId, expectedRevision: task.revision, action: "claim" });
				} catch (error) {
					const cleaned = await cleanupTask(task);
					return { ok: false, error: "认领任务失败：" + String(error?.message ?? error), taskId, released: cleaned };
				}
				// 3) spawn via the shared spawn path
				const spawnResult = await spawnRole(agent, {
					role_id: roleId, name, description: subject, prompt: args.prompt, context: "fresh",
					...(args.plan_path !== undefined ? { plan_path: args.plan_path } : {}),
					...(args.plan_section !== undefined ? { plan_section: args.plan_section } : {})
				}, exec, { approvalGranted: true });
				if (!spawnResult?.ok) {
					const released = await cleanupTask(claimed);
					return { ok: false, error: String(spawnResult?.error ?? "委派失败"), taskId, released };
				}
				const taskBrief = claimed && typeof claimed === "object"
					? Object.fromEntries(["id", "revision", "subject", "status", "ownerId", "ownerName", "blockedBy", "writeScopes"].map((key) => [key, claimed[key]]).filter(([, value]) => value !== undefined))
					: claimed;
				return { ok: true, taskId, task: taskBrief, ...spawnResult };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};

	const pruneAction = {
		name: "team_spawn/prune",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: { target: { type: "string", description: "prune=要回收的成员名；wait=等待的成员名（省略=等全部 active 成员结束）" } }
		},
		async execute(args = {}, exec) {
			try {
				const teams = teamsService();
				const agent = exec?.agent;
				const denied = leadOnlyError(teams, agent);
				if (denied) return { ok: false, error: denied };
				const result = await helpers.pruneGroup?.(agent, typeof args.target === "string" ? args.target : undefined);
				if (!result?.ok) return { ok: false, error: result?.error ?? "无法回收成员" };
				try { void helpers.refreshHostState?.(); } catch { /* refresh is best-effort */ }
				return { ok: true, retired: result.retired, skipped: result.skipped };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};

	const waitAction = {
		name: "team_spawn/wait",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				target: { type: "string", description: "可选：只等该成员变为 inactive；省略=等所有 active 成员结束" },
				timeout_ms: { type: "number", description: "等待上限毫秒（10000..3600000，默认 300000）" }
			}
		},
		async execute(args = {}, exec) {
			try {
				const teams = teamsService();
				if (!teams || typeof teams.listMembers !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
				const agent = exec?.agent;
				const signal = exec?.signal;
				const rawTimeout = Number(args.timeout_ms);
				const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(3600000, Math.max(10000, Math.trunc(rawTimeout))) : 300000;
				const targetName = typeof args.target === "string" && args.target.trim() !== "" ? args.target.trim() : undefined;
				const started = Date.now();
				const deadline = started + timeoutMs;
				const aborted = () => ({ ok: false, aborted: true, waitedMs: Date.now() - started, timedOut: false, ...(targetName === undefined ? {} : { target: targetName }), error: "等待已取消" });
				const sleep = (ms) => new Promise((resolve, reject) => {
					const timer = setTimeout(resolve, ms);
					const onAbort = () => { clearTimeout(timer); reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted")); };
					if (signal?.addEventListener) signal.addEventListener("abort", onAbort, { once: true });
				});
				for (;;) {
					if (signal?.aborted) return aborted();
					let members = [];
					try { members = (await teams.listMembers(agent)) ?? []; } catch (error) { return { ok: false, error: "读取成员失败：" + String(error?.message ?? error) }; }
					// Host member view: status=availability(live) is "running"/"provisioning" only while a turn executes; phase stays "active".
					const active = (Array.isArray(members) ? members : []).filter((m) => m && m.role !== "lead" && (m.status === "running" || m.status === "provisioning"));
					const targetActive = targetName === undefined ? undefined : active.some((m) => String(m?.name ?? "") === targetName);
					const done = targetName === undefined ? active.length === 0 : !targetActive;
					const compact = active.map((m) => ({ name: m.name, status: m.status, phase: m.phase }));
					// v6.1 additive hint on completion (timeout results keep their shape without it).
					if (done) return { ok: true, waitedMs: Date.now() - started, timedOut: false, ...(targetName === undefined ? {} : { target: targetName }), activeCount: active.length, members: compact, hint: "worker 已完成：只跑任务书给定验收/公共测试（一次）；失败只读相关文件；不要新建 verify 脚本或临时测试，不要重读全部实现。" };
					const remaining = deadline - Date.now();
					if (remaining <= 0) return { ok: true, waitedMs: Date.now() - started, timedOut: true, ...(targetName === undefined ? {} : { target: targetName }), activeCount: active.length, members: compact };
					try {
						if (typeof teams.waitForChange === "function" && remaining >= 10000) await teams.waitForChange(agent, Math.min(remaining, 3600000), signal);
						else await sleep(remaining);
					} catch (error) {
						if (signal?.aborted) return aborted();
						return { ok: false, waitedMs: Date.now() - started, error: String(error?.message ?? error) };
					}
				}
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};

	const spawnActions = { spawn: spawnAction, dispatch: dispatchAction, prune: pruneAction, wait: waitAction };

	register({
		name: "team_spawn",
		description: "委派与等待。action=spawn（默认）按 role_id 委派｜dispatch 建任务并委派｜prune 回收空闲成员｜wait 阻塞等待（timeout_ms 10000..3600000 默认 300000，可选 target）至 active 成员为空或目标 inactive。工具卡仅限机械批量低难 MCP 操作，Blender 视觉迭代/MATLAB 小 schema/普通交互勿用。",
		output: makeOutput({
			ok: outFlag, error: outText, taskId: outText, target: outText, waitedMs: { type: "number" }, hint: outText,
			role_id: outText, sessionId: outText, member: outObj, agentPreset: outText, brief: outObj, plan: outObj,
			timedOut: outFlag, activeCount: { type: "number" }, members: outObjs, pruned: { type: "array" },
			failed: { type: "array" }, skipped: { type: "array" }, aborted: outFlag
		}),
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				action: { type: "string", enum: ["spawn", "dispatch", "prune", "wait"], description: "spawn（默认）|dispatch|prune|wait" },
				...Object.fromEntries(Object.entries({
					role_id: spawnAction.parameters.properties.role_id,
					name: spawnAction.parameters.properties.name,
					description: spawnAction.parameters.properties.description,
					prompt: spawnAction.parameters.properties.prompt,
					context: spawnAction.parameters.properties.context,
					agentProvider: spawnAction.parameters.properties.agentProvider,
					agentModel: spawnAction.parameters.properties.agentModel,
					agentReasoningEffort: spawnAction.parameters.properties.agentReasoningEffort,
					agentMaxTokens: spawnAction.parameters.properties.agentMaxTokens,
					plan_path: spawnAction.parameters.properties.plan_path,
					plan_section: spawnAction.parameters.properties.plan_section,
					subject: dispatchAction.parameters.properties.subject,
					writeScopes: dispatchAction.parameters.properties.writeScopes,
					blockedBy: dispatchAction.parameters.properties.blockedBy,
					write_scopes: dispatchAction.parameters.properties.write_scopes,
					blocked_by: dispatchAction.parameters.properties.blocked_by,
					target: pruneAction.parameters.properties.target,
					timeout_ms: waitAction.parameters.properties.timeout_ms
				}))
			}
		},
		async execute(args = {}, exec) {
			const action = args.action === undefined || args.action === null || args.action === "" ? "spawn" : String(args.action);
			const handler = spawnActions[action];
			if (!handler) return { ok: false, error: "team_spawn 需要 action ∈ spawn|dispatch|prune|wait" };
			return await handler.execute(args, exec);
		}
	});

	// ---- v7: team_comm — lightweight team messaging / roster (no task board) ----
	const COMM_OFF_ERROR = "团队模式未开启（硬约束）：不能发送/中断成员";
	const MEMBER_LIGHT_KEYS = ["name", "target", "role", "status", "phase", "description", "reason", "retiredAt", "error", "id"];
	const lightMember = (member) => {
		if (member === null || typeof member !== "object") return member;
		const brief = {};
		for (const key of MEMBER_LIGHT_KEYS) if (member[key] !== undefined) brief[key] = member[key];
		return brief;
	};
	const commListAction = {
		name: "team_comm/list",
		async execute(_args = {}, exec) {
			const teams = teamsService();
			if (!teams || typeof teams.listMembers !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
			try {
				const members = (await teams.listMembers(exec?.agent)) ?? [];
				return { ok: true, members: (Array.isArray(members) ? members : []).map(lightMember) };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};
	const commSendAction = {
		name: "team_comm/send",
		async execute(args = {}, exec) {
			if (!sessionSwitchOn(exec?.agent)) return { ok: false, error: COMM_OFF_ERROR };
			const target = typeof args.target === "string" ? args.target.trim() : "";
			const message = typeof args.message === "string" ? args.message.trim() : "";
			if (target === "") return { ok: false, error: "target 不能为空" };
			if (message === "") return { ok: false, error: "message 不能为空" };
			const teams = teamsService();
			if (!teams || typeof teams.sendMessage !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
			try {
				await teams.sendMessage(exec?.agent, { target, content: [{ type: "text", text: message }], signal: exec?.signal });
				return { ok: true, sent: true, target };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};
	const commInterruptAction = {
		name: "team_comm/interrupt",
		async execute(args = {}, exec) {
			if (!sessionSwitchOn(exec?.agent)) return { ok: false, error: COMM_OFF_ERROR };
			const target = typeof args.target === "string" ? args.target.trim() : "";
			if (target === "") return { ok: false, error: "target 不能为空" };
			const teams = teamsService();
			const denied = leadOnlyError(teams, exec?.agent);
			if (denied) return { ok: false, error: denied };
			try {
				await teams.interrupt(exec?.agent, target);
				return { ok: true, interrupted: true, target };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};
	const commActions = { list: commListAction, send: commSendAction, interrupt: commInterruptAction };
	register({
		name: "team_comm",
		description: "轻量团队通信。action=list 成员清单（只读）｜send 给 target 发消息（running 最近步骤边界接收；inactive 启动/冷恢复）｜interrupt 仅 lead 中断成员。开关关闭时 list 可用，send/interrupt 拒绝。",
		output: makeOutput({
			ok: outFlag, members: outObjs, sent: outFlag, interrupted: outFlag, target: outText, error: outText
		}),
		parameters: {
			type: "object",
			additionalProperties: false,
			required: ["action"],
			properties: {
				action: { type: "string", enum: ["list", "send", "interrupt"], description: "list|send|interrupt" },
				target: { type: "string", description: "目标成员名（send/interrupt 必填）" },
				message: { type: "string", description: "消息正文（send 必填）" }
			}
		},
		async execute(args = {}, exec) {
			const action = String(args.action ?? "");
			const handler = commActions[action];
			if (!handler) return { ok: false, error: "team_comm 需要 action ∈ list|send|interrupt" };
			return await handler.execute(args, exec);
		}
	});

	// ---- v7: team_task — full task board semantics (service-enforced permissions) ----
	const TASK_OFF_ERROR = "团队模式未开启（硬约束）：不能修改任务板";
	const TASK_KEYS = ["id", "revision", "subject", "description", "status", "ownerName", "ownerId", "blockedBy", "writeScopes", "ready", "writeScopeWarnings"];
	const normalizeTask = (task) => {
		if (task === null || typeof task !== "object") return task;
		const out = {};
		for (const key of TASK_KEYS) if (task[key] !== undefined) out[key] = task[key];
		return { ...task, ...out };
	};
	const TASK_OPS = ["claim", "release", "edit", "set_dependencies", "complete", "reopen", "reassign", "delete"];
	const taskCreateAction = {
		name: "team_task/create",
		async execute(args = {}, exec) {
			if (!sessionSwitchOn(exec?.agent)) return { ok: false, error: TASK_OFF_ERROR };
			const subject = typeof args.subject === "string" ? args.subject.trim() : "";
			const description = typeof args.description === "string" ? args.description.trim() : "";
			if (subject === "") return { ok: false, error: "subject 不能为空" };
			if (description === "") return { ok: false, error: "description 不能为空" };
			const teams = teamsService();
			if (!teams || typeof teams.createTask !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
			const request = { subject, description };
			if (Array.isArray(args.blocked_by)) request.blockedBy = args.blocked_by;
			if (Array.isArray(args.write_scopes)) request.writeScopes = args.write_scopes;
			try {
				const task = await teams.createTask(exec?.agent, request);
				return { ok: true, task: normalizeTask(task) };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};
	const taskListAction = {
		name: "team_task/list",
		async execute(args = {}, exec) {
			const status = args.status === undefined ? undefined : String(args.status);
			if (status !== undefined && status !== "pending" && status !== "in_progress" && status !== "completed") {
				return { ok: false, error: "status 只能是 pending|in_progress|completed" };
			}
			const owner = args.owner === undefined ? undefined : String(args.owner);
			const ready = typeof args.ready === "boolean" ? args.ready : undefined;
			const teams = teamsService();
			if (!teams || typeof teams.listTasks !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
			try {
				const rows = await teams.listTasks(exec?.agent);
				const tasks = (Array.isArray(rows) ? rows : []).map(normalizeTask).filter((task) => {
					if (status !== undefined && task.status !== status) return false;
					if (owner !== undefined) {
						if (owner === "unowned") {
							if (task.ownerName !== undefined && task.ownerName !== null && task.ownerName !== "") return false;
						} else if (task.ownerName !== owner) return false;
					}
					if (ready !== undefined && Boolean(task.ready) !== ready) return false;
					return true;
				});
				return { ok: true, tasks };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};
	const taskGetAction = {
		name: "team_task/get",
		async execute(args = {}, exec) {
			const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
			if (taskId === "") return { ok: false, error: "task_id 不能为空" };
			const teams = teamsService();
			if (!teams || typeof teams.getTask !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
			try {
				const task = await teams.getTask(exec?.agent, taskId);
				return { ok: true, task: normalizeTask(task) };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};
	const taskUpdateAction = {
		name: "team_task/update",
		async execute(args = {}, exec) {
			if (!sessionSwitchOn(exec?.agent)) return { ok: false, error: TASK_OFF_ERROR };
			const taskId = typeof args.task_id === "string" ? args.task_id.trim() : "";
			if (taskId === "") return { ok: false, error: "task_id 不能为空" };
			const expectedRevision = args.expected_revision;
			if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
				return { ok: false, error: "expected_revision 必须为任务当前整数 revision" };
			}
			const op = String(args.op ?? "");
			if (!TASK_OPS.includes(op)) return { ok: false, error: "op 只能是 " + TASK_OPS.join("|") };
			const teams = teamsService();
			if (!teams || typeof teams.updateTask !== "function") return { ok: false, error: AGENT_TEAMS_UNAVAILABLE };
			const request = { taskId, expectedRevision, action: op };
			if (args.subject !== undefined) request.subject = args.subject;
			if (args.description !== undefined) request.description = args.description;
			if (args.blocked_by !== undefined) request.blockedBy = args.blocked_by;
			if (args.write_scopes !== undefined) request.writeScopes = args.write_scopes;
			if (args.owner !== undefined) request.owner = args.owner;
			try {
				const task = await teams.updateTask(exec?.agent, request);
				return { ok: true, task: normalizeTask(task) };
			} catch (error) {
				return { ok: false, error: String(error?.message ?? error) };
			}
		}
	};
	const taskActions = { create: taskCreateAction, list: taskListAction, get: taskGetAction, update: taskUpdateAction };
	register({
		name: "team_task",
		description: "团队任务板：create 建任务（subject/description 必填，可带 blocked_by/write_scopes）｜list（status/owner=unowned或成员名/ready 过滤）｜get(task_id)｜update（task_id+expected_revision CAS+op，见 enum）；权限/依赖/写集重叠警告由服务校验。",
		output: makeOutput({ ok: outFlag, task: outObj, tasks: outObjs, error: outText }),
		parameters: {
			type: "object",
			additionalProperties: false,
			required: ["action"],
			properties: {
				action: { type: "string", enum: ["create", "list", "get", "update"], description: "create|list|get|update" },
				task_id: { type: "string", description: "任务 id（get/update 必填）" },
				subject: { type: "string", description: "标题（create 必填；edit 可改）" },
				description: { type: "string", description: "说明（create 必填；edit 可改）" },
				blocked_by: { type: "array", items: { type: "string" }, description: "依赖任务 id 列表（set_dependencies 必填）" },
				write_scopes: { type: "array", items: { type: "string" }, description: "写集路径；与其他 in_progress 任务重叠仅警告" },
				status: { type: "string", enum: ["pending", "in_progress", "completed"], description: "list 过滤" },
				owner: { type: "string", description: "list 过滤：unowned 或成员名；update(reassign)：目标成员名（空串清空，仅 lead）" },
				ready: { type: "boolean", description: "list 过滤：是否就绪" },
				expected_revision: { type: "number", description: "update 必填 CAS 版本号，必须为任务当前整数 revision（拒绝小数/负数/NaN，过期会被服务拒绝）" },
				op: { type: "string", enum: ["claim", "release", "edit", "set_dependencies", "complete", "reopen", "reassign", "delete"], description: "update 动作（claim/release/complete/reopen/delete 需 owner 或 lead；reassign 仅 lead）" }
			}
		},
		async execute(args = {}, exec) {
			const action = String(args.action ?? "");
			const handler = taskActions[action];
			if (!handler) return { ok: false, error: "team_task 需要 action ∈ create|list|get|update" };
			return await handler.execute(args, exec);
		}
	});

	return disposers;
}

/** 评审裁决台账：每个 taskId 一个 jsonl，一裁决一行。 */
export function reviewLedgerPath(taskId) {
	const safe = String(taskId).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "task";
	return join(homedir(), ".dsh", "teams", "reviews", safe + ".jsonl");
}

export function readReviewRounds(taskId) {
	const file = reviewLedgerPath(taskId);
	if (!existsSync(file)) return [];
	const rows = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (line.trim() === "") continue;
		try { rows.push(JSON.parse(line)); } catch { /* 半行 */ }
	}
	return rows;
}

const SEVERITY_ALIASES = {
	sev1: "SEV1", blocker: "SEV1", critical: "SEV1", p0: "SEV1", fatal: "SEV1",
	sev2: "SEV2", high: "SEV2", major: "SEV2", p1: "SEV2",
	sev3: "SEV3", medium: "SEV3", minor: "SEV3", low: "SEV3", p2: "SEV3", p3: "SEV3"
};

/** 把 critic 自由发挥的字段收敛成 {id,severity,file,line,issue,fix,resolved}。 */
export function normalizeFindings(findings) {
	const out = [];
	const problems = [];
	(findings ?? []).forEach((raw, index) => {
		if (raw === null || typeof raw !== "object") { problems.push("findings[" + index + "] 不是对象"); return; }
		const severity = SEVERITY_ALIASES[String(raw.severity ?? "").toLowerCase()];
		const issue = String(raw.issue ?? raw.problem ?? raw.description ?? "").trim();
		const fix = String(raw.fix ?? raw.requiredFix ?? raw.suggestion ?? "").trim();
		if (severity === void 0) problems.push("findings[" + index + "] severity 非法（要 SEV1/SEV2/SEV3）");
		if (issue === "") problems.push("findings[" + index + "] 缺 issue");
		if (severity === void 0 || issue === "") return;
		out.push({
			id: String(raw.id ?? "F" + (index + 1)),
			severity,
			file: raw.file === void 0 ? null : String(raw.file),
			line: raw.line === void 0 ? null : Number(raw.line),
			issue,
			fix,
			resolved: raw.resolved === true
		});
	});
	return { findings: out, problems };
}

/** 递归找某 sessionId 的会话记录（sessions/<workspace>/<session>/session.jsonl[.zstd]）。 */
export function listSessionFiles(sessionId) {
	const root = join(homedir(), ".dsh", "sessions");
	const hits = [];
	const walk = (dir, depth) => {
		let entries = [];
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const full = join(dir, entry.name);
			const match = sessionId === "" ? true : entry.name === sessionId || entry.name === "session-" + sessionId || entry.name === sessionId.replace(/^session-/, "");
			if (match) {
				// 实际存储形如 session.v4.jsonl.zstd，旧版是 session.jsonl；.corrupt-bak 不是可用记录。
				let entries2 = [];
				try { entries2 = readdirSync(full); } catch { entries2 = []; }
				for (const name of entries2) {
					if (!/^session(\.[A-Za-z0-9_-]+)*\.jsonl(\.zstd)?$/.test(name)) continue;
					const file = join(full, name);
					try { hits.push({ file, mtime: statSync(file).mtimeMs }); } catch { /* ignore */ }
				}
			}
			if (depth > 0) walk(full, depth - 1);
		}
	};
	walk(root, 2);
	hits.sort((a, b) => b.mtime - a.mtime);
	return hits.map((hit) => hit.file);
}

/**
 * 会话文件是「多帧 zstd 追加」写出来的：单次 zstdDecompressSync 只解第一帧（往往只有几百字节），
 * 所以按 zstd 魔数切帧逐帧解压再拼接。
 */
export function decompressZstdFrames(buffer) {
	const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
	const parts = [];
	let start = buffer.indexOf(MAGIC);
	while (start !== -1) {
		const next = buffer.indexOf(MAGIC, start + 4);
		const end = next === -1 ? buffer.length : next;
		try {
			parts.push(zlib.zstdDecompressSync(buffer.subarray(start, end)));
		} catch {
			/* 半帧/损坏帧跳过 */
		}
		start = next;
	}
	return Buffer.concat(parts).toString("utf8");
}

/** 从会话 jsonl 里抽出最近几条错误：只认带 error / reason / failed 的字段。 */
export function readSessionErrors(file, limit) {
	let text = "";
	try {
		const raw = readFileSync(file);
		if (file.endsWith(".zstd")) {
			if (typeof zlib.zstdDecompressSync !== "function") return [{ error: "当前 Node 不支持 zstd 解压（需 >=22.15）" }];
			text = decompressZstdFrames(raw);
		} else text = raw.toString("utf8");
	} catch (error) {
		return [{ error: "读取失败：" + String(error?.message ?? error) }];
	}
	const found = [];
	for (const line of text.split("\n")) {
		if (line === "") continue;
		if (!line.includes("\"turn/end\"") && !line.includes("\"error\"")) continue;
		let rec;
		try { rec = JSON.parse(line); } catch { continue; }
		const type = String(rec?.type ?? "");
		const data = rec?.data ?? {};
		if (type === "turn/end") {
			const reason = data?.reason ?? {};
			const kind = String(reason?.kind ?? "");
			if (kind === "error") {
				const err = reason?.error ?? {};
				found.push({
					type,
					turn: data?.turn ?? null,
					kind,
					code: err?.code ?? null,
					status: err?.status ?? null,
					message: String(err?.message ?? "").slice(0, 900)
				});
			} else if (kind !== "" && !["completed", "complete", "stop", "done"].includes(kind)) {
				found.push({ type, turn: data?.turn ?? null, kind, message: JSON.stringify(reason).slice(0, 300) });
			}
		} else if (type.endsWith("/error") || type === "error") {
			found.push({ type, message: JSON.stringify(data).slice(0, 600) });
		}
	}
	return found.slice(-limit);
}

function inferTags(task) {
	const tags = {};
	for (const [pattern, dims] of KEYWORD_DIMENSIONS) {
		if (!pattern.test(task)) continue;
		for (const [dim, w] of Object.entries(dims)) tags[dim] = Math.max(tags[dim] ?? 0, w);
	}
	return tags;
}
