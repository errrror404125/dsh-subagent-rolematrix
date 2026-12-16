/**
 * Trait library (v2): reusable prompt snippets a role card can insert into its
 * free-form prompt textbox. Pure data + constants; no host imports.
 *
 * Each trait: { id, group, label, description, text, appliesTo }.
 *   appliesTo: ["全部"] | ["执行者"] | ["评审者"] | ["规划者"] | ["Lead"] (UI hint only).
 */

/** HTTP route serving the trait library (GET). */
export const TRAITS_ROUTE = "/dsh-subagent-rolematrix/traits";

/** Group display order. */
export const TRAIT_GROUPS = Object.freeze(["定位", "工作纪律", "验收", "汇报", "协作", "工具"]);

export const TRAIT_LIBRARY = Object.freeze([
	{
		id: "role-identity", group: "定位", label: "角色定位",
		description: "一句话说明自己是谁、只做什么",
		text: "你是<角色>。只做任务书要求的范围，范围外的事直接说明不做。",
		appliesTo: ["全部"]
	},
	{
		id: "minimal-change", group: "工作纪律", label: "最小必要改动",
		description: "只改任务必需的文件与行",
		text: "严格按任务说明做最小必要改动，不改范围外的文件；发现范围外问题只记录不顺手改。",
		appliesTo: ["全部"]
	},
	{
		id: "read-before-edit", group: "工作纪律", label: "先读后改",
		description: "改文件前先读当前内容，按最新版本改",
		text: "修改任何文件前先读当前内容；遇到版本冲突先重读重新应用，不盲目覆盖。",
		appliesTo: ["执行者"]
	},
	{
		id: "no-new-deps", group: "工作纪律", label: "不新增依赖",
		description: "优先复用现有实现与依赖",
		text: "不新增外部依赖；先复用已有方案与已装依赖，确需自写时在交付说明里写明原因。",
		appliesTo: ["执行者"]
	},
	{
		id: "step-budget", group: "工作纪律", label: "步数预算",
		description: "限定步骤与失败重试上限",
		text: "本任务 ≤<N> 步。同一路线连续 5 次工具调用无有效结果立即停下报告：试过什么、失败原因、需要什么才能继续。",
		appliesTo: ["全部"]
	},
	{
		id: "cost-gate", group: "工作纪律", label: "成本闸",
		description: "单任务预算上限，超限即停",
		text: "单任务预算 ≤¥<N>；出现 token 急剧消耗或死循环迹象立即中止并报告。",
		appliesTo: ["Lead", "规划者"]
	},
	{
		id: "verify-commands", group: "验收", label: "真实验收命令",
		description: "每步留可复现命令与真实输出",
		text: "每步留下可复现的验证命令与真实输出；只贴实际跑过的结果，不伪造、不转述成自己的结论。",
		appliesTo: ["执行者"]
	},
	{
		id: "self-check", group: "验收", label: "自检清单",
		description: "完成后对照验收标准逐条自检",
		text: "完成后对照任务书的验收标准逐条自检，未通过项如实列出，不声称已完成。",
		appliesTo: ["全部"]
	},
	{
		id: "readonly-review", group: "工作纪律", label: "只读评审",
		description: "评审只读，不许改文件",
		text: "只读审查产物，不许改文件；以 fresh 上下文按验收标准找漏洞、反例与偏离。",
		appliesTo: ["评审者"]
	},
	{
		id: "findings-format", group: "验收", label: "findings 格式",
		description: "结构化 verdict + findings",
		text: "输出 verdict 与 findings[{severity:SEV1|SEV2|SEV3,file,line,issue,fix}]；SEV1 必须阻断，不要重写实现。",
		appliesTo: ["评审者"]
	},
	{
		id: "severity-rubric", group: "验收", label: "严重度口径",
		description: "SEV1/SEV2/SEV3 判定标准",
		text: "SEV1=错误/数据损坏/安全/不可交付；SEV2=逻辑缺陷或偏离验收标准；SEV3=风格与优化。无 findings 不得给 needs_revision。",
		appliesTo: ["评审者"]
	},
	{
		id: "evidence-only", group: "验收", label: "只认证据",
		description: "自称完成不算，必须有证据",
		text: "只认证据（测试输出、diff、截图、量化数字）；自称完成不算，必须贴真实输出。",
		appliesTo: ["Lead", "评审者"]
	},
	{
		id: "receipt-json", group: "汇报", label: "JSON 回执",
		description: "结尾只回一行结构化 JSON",
		text: "结尾只回一行 JSON：{\"status\":\"ok|partial|fail\",\"files\":[...],\"verify\":\"命令 => 输出摘要\",\"result\":\"一句话\",\"report\":\"<报告路径>\"}；正文不贴长文。",
		appliesTo: ["全部"]
	},
	{
		id: "report-file", group: "汇报", label: "报告落盘",
		description: "完整报告/日志/diff 写文件",
		text: "完整报告、日志与 diff 写进报告文件，正文只回路径与一行回执。",
		appliesTo: ["全部"]
	},
	{
		id: "blocked-report", group: "汇报", label: "受阻报告格式",
		description: "受阻时写清路线、失败原因、所需",
		text: "受阻时报告必须写清：试过哪些路线、各自失败原因、需要什么才能继续；不得无休止试错或静默失败。",
		appliesTo: ["全部"]
	},
	{
		id: "scope-boundary", group: "工作纪律", label: "越界即拒",
		description: "需要超出权限或范围时停下上报",
		text: "需要超出授予权限或任务范围的操作时不要自行重试或绕过，直接说明限制并交由上级处理。",
		appliesTo: ["全部"]
	},
	{
		id: "task-book", group: "协作", label: "任务书写法",
		description: "任务书只写已决方案与验收命令",
		text: "任务书只写已决方案与验收命令，不留待定问句；写清产物绝对路径、可直接复制的验收命令与期望输出、writeScope 与禁区。",
		appliesTo: ["Lead", "规划者"]
	},
	{
		id: "delegate-rule", group: "协作", label: "派单判据",
		description: "何时才开子代理",
		text: "估算 >20 步 / 待读 >25KB / 需独立验收 / 需并行才委派；否则自己做。简单任务不空转评审，用了 teammate 必须有结构化裁决。",
		appliesTo: ["Lead"]
	},
	{
		id: "rework-fallback", group: "协作", label: "返工兜底",
		description: "同一任务连续失败换更强角色",
		text: "needs_revision 按 findings 派 repair 后复评；同一任务第 2 轮起换 fallback 角色，兜底链耗尽即停手交人，不重复同一路线。",
		appliesTo: ["Lead"]
	},
	{
		id: "tool-boundary", group: "工具", label: "工具边界",
		description: "只用已曝露工具，不猜参数",
		text: "只用工具表曝露的工具；工具不够时在回传里说明，不要假设未曝露的工具存在，不猜参数。",
		appliesTo: ["全部"]
	},
	{
		id: "plan-output", group: "协作", label: "计划产物",
		description: "规划者输出 DAG 与验收标准",
		text: "输出 PLAN.md：任务 DAG、每任务 acceptance、writeScope、依赖与风险；只出计划，不写实现。",
		appliesTo: ["规划者"]
	},
	{
		id: "visual-check", group: "验收", label: "视觉验收",
		description: "视觉任务分层验收",
		text: "视觉任务先跑 team_review({action:\"visual\"})：V0.5 看截图粗筛 → V1 视觉核对 → 仅 tier=V2 才请美学终审；verifier 不判美学。",
		appliesTo: ["Lead", "评审者"]
	}
]);

/** Payload served by GET /dsh-subagent-rolematrix/traits. */
export function traitsPayload() {
	return { ok: true, groups: [...TRAIT_GROUPS], traits: TRAIT_LIBRARY };
}
