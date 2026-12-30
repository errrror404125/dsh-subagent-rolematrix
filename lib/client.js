/**
 * dsh-subagent-rolematrix — browser half.
 *
 * A hand-written __ModuleLoader__ bundle (no build step). It renders the role
 * card editor into the settings page slot "settings.section" and writes through
 * the shared configForms controller, so a save lands in the profile's
 * settings.yaml and the host tools see it live.
 */
window.__ModuleLoader__.load({
	id: "dsh-subagent-rolematrix",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		let React;
		try {
			React = require("react");
		} catch (error) {
			console.error("[team-roles] require('react') failed; the section cannot mount:", error);
			throw error;
		}
		const h = React.createElement;
		// Tip 气泡经 createPortal 挂到 document.body（与宿主 Tooltip portal 一致），
		// 不再嵌在 wrapper 里被卡片 overflow/布局挤压；react-dom 缺失时回退内联渲染。
		let reactDom = null;
		try {
			reactDom = require("react-dom");
		} catch (error) {
			console.warn("[team-roles] require('react-dom') failed; Tip falls back to inline bubble:", error);
		}

		const NS = "dsh-subagent-rolematrix";
		const DIMENSIONS = [
			"planning", "decomposition", "implementation", "refactor", "debugging", "testing",
			"review", "security", "docs", "research", "ui-visual", "ui-impl", "data"
		];
		const LABELS = {
			planning: "规划", decomposition: "拆解", implementation: "实现", refactor: "重构",
			debugging: "调试", testing: "测试", review: "评审", security: "安全", docs: "文档",
			research: "调研", "ui-visual": "视觉评审", "ui-impl": "视觉实现", data: "数据"
		};
		const COST_LABELS = { 1: "1 · 省", 2: "2 · 中", 3: "3 · 贵" };
		/** 工具曝露开关清单：与服务端 lib/index.js 的 TOOL_KEYS 一一对应（search = glob+grep 同包）。 */
		const TOOL_KEYS = ["read", "readImage", "write", "edit", "applyPatch", "search", "pwsh", "bash", "cakewalk", "matlab"];
		/** 与服务端 lib/index.js 的 isTrim 同语义：任何普通对象（含 {}）都算裁剪。 */
		const isTrim = ({ tools }) => tools !== null && typeof tools === "object" && !Array.isArray(tools);
		/** 工具卡只曝露本地键（cakewalk/matlab 由卡的 MCP 服务器提供，不在本地开关里）。 */
		const LOCAL_TOOL_KEYS = TOOL_KEYS.filter((k) => k !== "cakewalk" && k !== "matlab");
		const allowedKeys = (kind) => (kind === "tool" ? LOCAL_TOOL_KEYS : TOOL_KEYS);
		const TOOL_DEFAULTS = { read: true, write: true, search: true, pwsh: true };
		const TOOL_LABELS = {
			read: "read 读文件", readImage: "read_image 读图", write: "write 写文件", edit: "edit 改文件",
			applyPatch: "apply_patch 补丁", search: "glob+grep 搜索", pwsh: "pwsh 命令", bash: "bash 命令",
			cakewalk: "cakewalk MCP", matlab: "matlab MCP"
		};
		const BLANK = {
			name: "", enabled: true, provider: "deepseek-official", model: "deepseek-flash",
			reasoningEffort: "", maxTokens: 0, costTier: 2, description: "", prompt: "", tags: {}, fallback: "",
			kind: "agent", mcp: { serverName: "" }, lifecycle: "", skills: ""
		};
		const MCP_ROUTE = "/dsh-subagent-rolematrix/mcp";
		const TRAITS_ROUTE = "/dsh-subagent-rolematrix/traits";
		/** 词条库离线回退（与 lib/traits.mjs 的 TRAIT_LIBRARY/TRAIT_GROUPS 保持一致）：
		 *  GET /traits 失败（后端未重载/404）时静默使用，下拉始终可用。 */
		const FALLBACK_GROUPS = Object.freeze(["定位", "工作纪律", "验收", "汇报", "协作", "工具"]);
		const FALLBACK_TRAITS = Object.freeze([
			{ id: "role-identity", group: "定位", label: "角色定位", description: "一句话说明自己是谁、只做什么", text: "你是<角色>。只做任务书要求的范围，范围外的事直接说明不做。", appliesTo: ["全部"] },
			{ id: "minimal-change", group: "工作纪律", label: "最小必要改动", description: "只改任务必需的文件与行", text: "严格按任务说明做最小必要改动，不改范围外的文件；发现范围外问题只记录不顺手改。", appliesTo: ["全部"] },
			{ id: "read-before-edit", group: "工作纪律", label: "先读后改", description: "改文件前先读当前内容，按最新版本改", text: "修改任何文件前先读当前内容；遇到版本冲突先重读重新应用，不盲目覆盖。", appliesTo: ["执行者"] },
			{ id: "no-new-deps", group: "工作纪律", label: "不新增依赖", description: "优先复用现有实现与依赖", text: "不新增外部依赖；先复用已有方案与已装依赖，确需自写时在交付说明里写明原因。", appliesTo: ["执行者"] },
			{ id: "step-budget", group: "工作纪律", label: "步数预算", description: "限定步骤与失败重试上限", text: "本任务 ≤<N> 步。同一路线连续 5 次工具调用无有效结果立即停下报告：试过什么、失败原因、需要什么才能继续。", appliesTo: ["全部"] },
			{ id: "cost-gate", group: "工作纪律", label: "成本闸", description: "单任务预算上限，超限即停", text: "单任务预算 ≤¥<N>；出现 token 急剧消耗或死循环迹象立即中止并报告。", appliesTo: ["Lead", "规划者"] },
			{ id: "verify-commands", group: "验收", label: "真实验收命令", description: "每步留可复现命令与真实输出", text: "每步留下可复现的验证命令与真实输出；只贴实际跑过的结果，不伪造、不转述成自己的结论。", appliesTo: ["执行者"] },
			{ id: "self-check", group: "验收", label: "自检清单", description: "完成后对照验收标准逐条自检", text: "完成后对照任务书的验收标准逐条自检，未通过项如实列出，不声称已完成。", appliesTo: ["全部"] },
			{ id: "readonly-review", group: "工作纪律", label: "只读评审", description: "评审只读，不许改文件", text: "只读审查产物，不许改文件；以 fresh 上下文按验收标准找漏洞、反例与偏离。", appliesTo: ["评审者"] },
			{ id: "findings-format", group: "验收", label: "findings 格式", description: "结构化 verdict + findings", text: "输出 verdict 与 findings[{severity:SEV1|SEV2|SEV3,file,line,issue,fix}]；SEV1 必须阻断，不要重写实现。", appliesTo: ["评审者"] },
			{ id: "severity-rubric", group: "验收", label: "严重度口径", description: "SEV1/SEV2/SEV3 判定标准", text: "SEV1=错误/数据损坏/安全/不可交付；SEV2=逻辑缺陷或偏离验收标准；SEV3=风格与优化。无 findings 不得给 needs_revision。", appliesTo: ["评审者"] },
			{ id: "evidence-only", group: "验收", label: "只认证据", description: "自称完成不算，必须有证据", text: "只认证据（测试输出、diff、截图、量化数字）；自称完成不算，必须贴真实输出。", appliesTo: ["Lead", "评审者"] },
			{ id: "receipt-json", group: "汇报", label: "JSON 回执", description: "结尾只回一行结构化 JSON", text: "结尾只回一行 JSON：{\"status\":\"ok|partial|fail\",\"files\":[...],\"verify\":\"命令 => 输出摘要\",\"result\":\"一句话\",\"report\":\"<报告路径>\"}；正文不贴长文。", appliesTo: ["全部"] },
			{ id: "report-file", group: "汇报", label: "报告落盘", description: "完整报告/日志/diff 写文件", text: "完整报告、日志与 diff 写进报告文件，正文只回路径与一行回执。", appliesTo: ["全部"] },
			{ id: "blocked-report", group: "汇报", label: "受阻报告格式", description: "受阻时写清路线、失败原因、所需", text: "受阻时报告必须写清：试过哪些路线、各自失败原因、需要什么才能继续；不得无休止试错或静默失败。", appliesTo: ["全部"] },
			{ id: "scope-boundary", group: "工作纪律", label: "越界即拒", description: "需要超出权限或范围时停下上报", text: "需要超出授予权限或任务范围的操作时不要自行重试或绕过，直接说明限制并交由上级处理。", appliesTo: ["全部"] },
			{ id: "task-book", group: "协作", label: "任务书写法", description: "任务书只写已决方案与验收命令", text: "任务书只写已决方案与验收命令，不留待定问句；写清产物绝对路径、可直接复制的验收命令与期望输出、writeScope 与禁区。", appliesTo: ["Lead", "规划者"] },
			{ id: "delegate-rule", group: "协作", label: "派单判据", description: "何时才开子代理", text: "估算 >20 步 / 待读 >25KB / 需独立验收 / 需并行才委派；否则自己做。简单任务不空转评审，用了 teammate 必须有结构化裁决。", appliesTo: ["Lead"] },
			{ id: "rework-fallback", group: "协作", label: "返工兜底", description: "同一任务连续失败换更强角色", text: "needs_revision 按 findings 派 repair 后复评；同一任务第 2 轮起换 fallback 角色，兜底链耗尽即停手交人，不重复同一路线。", appliesTo: ["Lead"] },
			{ id: "tool-boundary", group: "工具", label: "工具边界", description: "只用已曝露工具，不猜参数", text: "只用工具表曝露的工具；工具不够时在回传里说明，不要假设未曝露的工具存在，不猜参数。", appliesTo: ["全部"] },
			{ id: "plan-output", group: "协作", label: "计划产物", description: "规划者输出 DAG 与验收标准", text: "输出 PLAN.md：任务 DAG、每任务 acceptance、writeScope、依赖与风险；只出计划，不写实现。", appliesTo: ["规划者"] },
			{ id: "visual-check", group: "验收", label: "视觉验收", description: "视觉任务分层验收", text: "视觉任务先跑 team_review({action:\"visual\"})：V0.5 看截图粗筛 → V1 视觉核对 → 仅 tier=V2 才请美学终审；verifier 不判美学。", appliesTo: ["Lead", "评审者"] }
		]);
		/** 提示词档位下拉（与服务端 lib/prompt-profiles.mjs 的 PROMPT_PROFILES 一致）。 */
		const PROMPT_PROFILES = [
			{ id: "compact", label: "精简（默认）" },
			{ id: "standard", label: "标准（旧全文）" },
			{ id: "minimal", label: "极简" },
			{ id: "custom", label: "自定义" }
		];
		const clampInt = (v, lo, hi, fallback) => {
			// 空/空白输入回退默认值（Number("")===0 会把清空误判成 0）。
			if (String(v ?? "").trim() === "") return fallback;
			const n = Math.trunc(Number(v));
			return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
		};

		/** 所有控件的中文提示（Tip 气泡用）。 */
		const HELP = {
			newCard: "创建一张新角色卡；id 由名称自动生成，保存后可在卡片上直接改名称。",
			restoreSamples: "按当前模型目录重建示例卡（执行者/评审者）；同 id 的已有卡不覆盖，并按已检测到的 MCP 服务器补一张示例工具卡。",
			enable: "点击直接在配置里启用/停用该角色（直改 settings.yaml，Host 实时生效）。",
			toolsBadge: "点击展开工具曝露开关：只曝露勾选的工具给子代理，省每轮工具 schema token。",
			modelPicker: "点击从模型目录选模型（直改配置；换模型会清空强度档位）。",
			effortPicker: "点击选思考强度档位（直改配置；「默认」= 不指定，用模型默认档）。",
			promptToggle: "展开/收起子代理自定义提示词；失焦即提交。",
			advanced: "打开高级编辑器：名称、简介、模型、强度、卡片类型与提示词都在这里改。",
			delete: "删除该角色卡（会先弹确认框）。",
			save: "校验后写入 settings.yaml 的 roles；Host 实时生效。",
			cancel: "放弃本次编辑，不写入任何改动。",
			kind: "普通角色 = 团队协作队友卡；工具子代理 = 仅用于机械、大量、重复、低难度的 MCP 操作（如批量任务/长列表/大 schema 批处理）；Blender 视觉迭代、MATLAB 小 schema、普通交互不要用。",
			mcpServer: "工具卡绑定的 MCP 服务器（与 profile 的 cordis.patch.yml 里 mcp-client 行同名）；spawn 时按宿主检测到的该 server 配置生成 worker preset。不修改主会话 MCP（主会话 MCP 由懒加载 MCP 插件管理，本插件不自动 offload）。",
			refreshMcp: "重新扫描 profile 已安装/启用的 MCP 服务器。",
			lifecycle: "子代理槽位回收时机：单任务 = 干完即回收；可复用 = 槽位紧张时回收；常驻 = 不自动回收（占内存）。",
			skills: "额外挂载的 skill 名（逗号分隔，可留空）；team-mcp-worker 与 mcp-<server> 的 skill 自动挂载，不用填。",
			description: "主 agent 分配任务时会读它：写清擅长什么、不擅长什么、验收口径。",
			tags: "能力维度权重 0-5：team_role action=suggest 按任务文本打分选人。",
			provider: "模型提供商；决定下面模型下拉的候选列表。",
			model: "子代理使用的模型；目录里没有的 id 也能手填（校验会提醒）。",
			effort: "推理强度档位；留空 = 用模型默认档。",
			costTier: "成本档位 1 省 / 2 中 / 3 贵：派单时做预算与兜底判断用。",
			maxTokens: "单次回复 token 上限；0 = 不限制（走模型默认）。",
			fallback: "本卡返工超限或评审者起不来时的接手角色；留空 = 按全局兜底链。",
			name: "角色显示名；新卡 id 由名称自动生成，创建后 id 不变。",
			nameEdit: "双击编辑名称：Enter 或失焦提交，Esc 取消；空名回滚。",
			descEdit: "双击编辑简介：Ctrl+Enter 或失焦提交，Esc 取消。",
			modeChip: "本会话的团队模式开关：开 = 主代理可派单给角色卡；只影响当前对话，不改全局配置。",
			sampleBadge: "示例卡：由「恢复示例卡」生成，可随意删除或改造。",
			kindBadge: "工具子代理卡：仅用于机械、大量、重复、低难度的 MCP 批处理；绑定一个 MCP 服务器，spawn 出只带该服务器工具的工作台子代理。Blender 视觉迭代、MATLAB 小 schema、普通交互不要用。",
			mcpWarning: "该卡绑定的 MCP 服务器在 profile 里未检测到：保存不受影响，但 spawn 时可能挂不上，点 MCP 旁的刷新重扫。",
			pickerClose: "关闭选择菜单（Esc 同效）。",
			toolsInherit: "勾上 = 不裁剪，子代理继承父会话全部工具；取消勾选 = 只曝露下面勾选项（{} 也算空工具面）。",
			toolToggle: "勾选 = spawn 该子代理时曝露这个工具；工具卡只列本地工具，MCP 工具由卡的服务器提供。",
			insertTrait: "双击提示词框自动展开词条库：点词条插入到光标/选区处（光标前非空且非换行会先补一个换行）；插入后不自动保存，失焦才提交。Esc/点外面/滚动关闭下拉。",
			settingsToggle: "展开/收起团队设置面板：成员上限、自动回收、提示词档位都在这里改。",
			maxMembers: "单会话成员上限（1–32，不含 lead）；到达上限且开启自动回收时先回收空闲成员。",
			autoPrune: "开启后 team_spawn action=spawn 满员或定时器到点时，自动回收挂机时长 ≥ 阈值的成员；手动 team_spawn({action:\"prune\"}) 不受此开关影响。",
			idleMinutes: "自动回收的挂机阈值（分钟，0–1440，0 = 不限挂机）；挂机时长不足的成员即使满员也不回收。",
			intervalMinutes: "自动回收定时检查间隔（分钟，0–240，0 = 不定时检查，仅在 team_spawn action=spawn 满员时触发）。",
			promptProfile: "常驻团队提示词档位：精简（默认）/ 标准（旧全文）/ 极简 / 自定义；细则在 skill team-workflow（按需加载）。",
			promptOverride: "自定义档位下的单项覆盖：非空即覆盖对应精简片段（单值 ≤8000 字符），留空 = 用精简底稿。"
		};

		/** 悬停提示：hover 延迟 350ms，focus 立即；blur/mouseleave/Esc 关闭；按气泡实测宽高夹取在视口内。 */
		function Tip(props) {
			const [show, setShow] = React.useState(false);
			const [place, setPlace] = React.useState(null);
			const wrapRef = React.useRef(null);
			const bubbleRef = React.useRef(null);
			const timer = React.useRef(null);
			React.useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
			React.useEffect(() => {
				if (!show) return void 0;
				const onKey = (e) => { if (e.key === "Escape") setShow(false); };
				window.addEventListener("keydown", onKey, true);
				return () => window.removeEventListener("keydown", onKey, true);
			}, [show]);
			// 气泡先以 visibility:hidden 渲染，再按实测 offsetWidth/offsetHeight 定位：
			// 上方放得下就放上方，否则放下方；四边都夹在视口内（Math.max(8, …)）。
			React.useLayoutEffect(() => {
				if (!show) { setPlace(null); return; }
				const wrap = wrapRef.current;
				const bubble = bubbleRef.current;
				if (wrap === null || bubble === null) return;
				const r = wrap.getBoundingClientRect();
				const bw = bubble.offsetWidth;
				const bh = bubble.offsetHeight;
				const vw = window.innerWidth;
				const vh = window.innerHeight;
				const left = Math.min(Math.max(8, r.left + r.width / 2 - bw / 2), Math.max(8, vw - bw - 8));
				const above = r.top - bh - 8 >= 8;
				const top = above
					? Math.max(8, r.top - bh - 6)
					: Math.max(8, Math.min(vh - bh - 8, r.bottom + 6));
				setPlace({ left, top });
			}, [show, props.text]);
			const open = (immediate) => {
				if (timer.current !== null) window.clearTimeout(timer.current);
				if (immediate) setShow(true);
				else timer.current = window.setTimeout(() => setShow(true), 350);
			};
			const close = () => {
				if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
				setShow(false);
			};
			let bubble = null;
			if (show) {
				bubble = h("span", {
					className: "tr_tip_bubble", role: "tooltip", ref: bubbleRef,
					style: {
						left: (place === null ? 0 : place.left) + "px",
						top: (place === null ? 0 : place.top) + "px",
						visibility: place === null ? "hidden" : "visible",
						// 内联关键浮层样式：即使外部 CSS 缺失/过期（旧 style 标签残留）也不进
						// 文档流、不撑滚动高度；class 仅用于美化与动画。
						position: "fixed",
						zIndex: 3000,
						boxSizing: "border-box",
						maxWidth: "280px",
						width: "max-content",
						pointerEvents: "none"
					}
				}, props.text);
				if (reactDom?.createPortal != null && typeof document !== "undefined" && document.body !== null) {
					bubble = reactDom.createPortal(bubble, document.body);
				}
			}
			return h("span", {
				className: "tr_tip_wrap", ref: wrapRef,
				onMouseEnter: () => open(false), onMouseLeave: close,
				onFocus: () => open(true), onBlur: close
			}, props.children, bubble);
		}

		/** Module-level host context, captured in apply(): the section reads the
		 *  model catalog from ctx.remote on demand. */
		let hostCtx = null;
		let cssInstalled = false;
		const cssId = "dsh-subagent-rolematrix-css";

		function installCss() {
			if (cssInstalled) return;
			const css = [
				".tr_root{display:flex;flex-direction:column;gap:12px;font-size:13px;color:var(--dsw-alias-label-primary)}",
				".tr_head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
				".tr_title{font-size:14px;font-weight:600;margin:0}",
				".tr_dim{color:var(--dsw-alias-label-tertiary);font-size:12px}",
				".tr_search{display:flex;align-items:center;gap:4px;min-width:180px;flex:1 1 220px;max-width:340px}",
				".tr_search_input{font:inherit;font-size:12px;flex:1 1 auto;min-width:0;box-sizing:border-box;padding:4px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}",
				".tr_spacer{margin-left:auto;display:flex;gap:8px;align-items:center}",
				".tr_btn{font:inherit;font-size:12px;padding:4px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer}",
				".tr_btn:hover{background:var(--dsw-alias-interactive-bg-hover)}",
				".tr_btn.primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-label-inverse, #fff)}",
				".tr_btn.danger{color:#c0392b}",
				".tr_btn[disabled]{opacity:.5;cursor:default}",
				".tr_switch{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;user-select:none}",
				".tr_grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(255px,1fr));gap:10px}",
				".tr_card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:10px 12px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px;min-width:0}",
				".tr_card.off{opacity:.55}",
				".tr_card_top{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}",
				".tr_name{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:110px}",
				".tr_id{font-size:11px;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,monospace;flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
				".tr_badge{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary);border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:0 6px;flex:none;cursor:pointer;background:transparent;font:inherit}",
				".tr_badge[disabled]{opacity:.45;cursor:default}",
				".tr_model{font-size:12px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,monospace;overflow-wrap:anywhere}",
				".tr_desc{font-size:12px;color:var(--dsw-alias-label-secondary);margin:0;line-height:1.45}",
				".tr_chips{display:flex;flex-wrap:wrap;gap:4px}",
				".tr_chip{font-size:11px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover-solid);color:var(--dsw-alias-label-secondary)}",
				".tr_actions{display:flex;gap:6px;margin-top:2px}",
				".tr_editor{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:12px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:10px}",
				".tr_row{display:grid;grid-template-columns:96px 1fr;gap:8px;align-items:start}",
				".tr_row > label{padding-top:5px;font-size:12px;color:var(--dsw-alias-label-secondary)}",
				".tr_input,.tr_select,.tr_area{font:inherit;font-size:12px;width:100%;box-sizing:border-box;padding:5px 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}",
				".tr_area{min-height:64px;resize:vertical;line-height:1.5}",
				".tr_two{display:grid;grid-template-columns:1fr 1fr;gap:8px}",
				".tr_tags{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:4px 12px}",
				".tr_tag{display:grid;grid-template-columns:52px 1fr 16px;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-label-secondary)}",
				".tr_tag input[type=range]{width:100%;accent-color:var(--dsw-alias-brand-primary)}",
				".tr_foot{display:flex;gap:8px;align-items:center}",
				".tr_msg{font-size:12px;margin:0}",
				".tr_msg.err{color:#c0392b}",
				".tr_msg.ok{color:#2e7d32}",
				".tr_empty{font-size:12px;color:var(--dsw-alias-label-tertiary);border:1px dashed var(--dsw-alias-border-l1);border-radius:12px;padding:14px;text-align:center}",
				".tr_mode{display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;cursor:pointer;padding:2px 6px;font:inherit;font-size:12px;line-height:1;border-radius:6px;opacity:.7;color:var(--dsw-alias-label-secondary)}",				".tr_mode:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12));opacity:1}",				".tr_mode.on{opacity:1;color:var(--dsw-alias-label-primary)}",				".tr_mode_dot{width:7px;height:7px;border-radius:999px;background:var(--dsw-alias-label-tertiary);flex:none;transition:background .15s,box-shadow .15s}",				".tr_mode.on .tr_mode_dot{background:#26C6DA;box-shadow:0 0 0 2px rgba(38,198,218,.22)}",				".tr_mode_count{font-size:11px;opacity:.75}",				".tr_mode[disabled]{cursor:default;opacity:.45}",
			/* 下拉菜单（模型/思考强度按钮）：固定定位锚定按钮，避免卡片 overflow 裁切 */
			".tr_menu{position:fixed;z-index:60;min-width:250px;max-width:340px;max-height:320px;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;box-shadow:0 1px 2px rgb(0 0 0/.3),0 6px 18px rgb(0 0 0/.25);overflow:hidden;font-size:12px}",
			".tr_menu_search{font:inherit;font-size:12px;width:100%;box-sizing:border-box;padding:6px 8px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);outline:none}",
			".tr_menu_head{display:flex;align-items:center;border-bottom:1px solid var(--dsw-alias-border-l1)}",
			".tr_menu_head .tr_menu_search{border-bottom:0;flex:1 1 auto;min-width:0}",
			".tr_menu_close{font:inherit;font-size:14px;line-height:1;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:4px 9px;flex:none}",
			".tr_menu_close:hover{color:var(--dsw-alias-label-primary)}",
			".tr_menu_list{overflow:auto;padding:4px}",
			".tr_menu_group{padding:5px 8px 2px;font-size:11px;color:var(--dsw-alias-label-tertiary)}",
			".tr_menu_item{display:flex;align-items:baseline;gap:6px;width:100%;box-sizing:border-box;text-align:left;font:inherit;font-size:12px;padding:5px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}",
			".tr_menu_item:hover,.tr_menu_item.active{background:var(--dsw-alias-interactive-bg-hover)}",
			".tr_menu_item[aria-selected=\"true\"]{color:var(--dsw-alias-brand-primary);font-weight:600}",
			".tr_menu_sub{margin-left:auto;font-family:ui-monospace,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary)}",
			".tr_menu_note{padding:6px 8px;font-size:11px;color:var(--dsw-alias-label-tertiary)}",
			/* 双击内联编辑 */
			".tr_editable{cursor:text;border-radius:6px;padding:1px 3px;margin:-1px -3px;outline:1px dashed transparent;min-width:0}",
			".tr_editable:hover{outline-color:var(--dsw-alias-border-l1)}",
			".tr_inline{font:inherit;font-size:inherit;width:100%;box-sizing:border-box;padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}",
			"textarea.tr_inline{min-height:56px;resize:vertical;line-height:1.45}",
			".tr_flash{font-size:11px;color:#2e7d32;animation:tr_flash_fade 1.2s ease forwards}",
			"@keyframes tr_flash_fade{0%{opacity:0}15%{opacity:1}70%{opacity:1}100%{opacity:0}}",
			/* 提示词展开面板（grid-rows 过渡，参数取 ui-moments radial-menu 的 spring） */
			".tr_expand{display:grid;grid-template-rows:0fr;transition:grid-template-rows .4s cubic-bezier(.3,1.45,.5,1)}",
			".tr_expand.open{grid-template-rows:1fr}",
			".tr_expand > .tr_expand_inner{overflow:hidden;min-height:0}",
			".tr_prompt{display:flex;flex-direction:column;gap:6px;margin-top:6px;padding:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base)}",
			".tr_caret{display:inline-block;font-size:10px;opacity:.7;transition:rotate .4s cubic-bezier(.3,1.45,.5,1)}",
			".tr_pick_btn[aria-expanded=\"true\"] .tr_caret{rotate:180deg}",
			".tr_picks{display:flex;align-items:center;gap:6px;margin:4px 0;flex-wrap:wrap}",
			".tr_prompt_row{display:flex;align-items:center;gap:6px;margin:6px 0 2px}",
			".tr_pick_btn{display:inline-flex;align-items:center;gap:5px;font:inherit;font-size:12px;padding:4px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer}",
			".tr_pick_btn:hover{background:var(--dsw-alias-interactive-bg-hover)}",
			".tr_pick_btn[disabled]{opacity:.5;cursor:not-allowed}",
			/* 工具曝露开关面板 */
			".tr_tools{display:flex;flex-direction:column;gap:6px;margin-top:6px;padding:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base)}",
			".tr_tools_note{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.45;margin:0}",
			".tr_toolgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:4px 12px}",
			".tr_toolrow{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}",
			".tr_toolrow input[type=checkbox]{accent-color:var(--dsw-alias-brand-primary)}",
			".tr_badge+.tr_badge{margin-left:0}",
			/* v1：Tip 气泡 / 类型徽章 / MCP 标签 / 示例与警告 chip */
			".tr_tip_wrap{display:inline-flex;align-items:center;vertical-align:middle;min-width:0}",
			".tr_tip_bubble{position:fixed;z-index:120;box-sizing:border-box;max-width:280px;width:max-content;padding:6px 9px;font-size:12px;line-height:1.45;white-space:normal;color:#f2f3f5;background:#25262b;border:1px solid #3a3b40;border-radius:8px;box-shadow:0 2px 6px rgb(0 0 0/.35),0 8px 24px rgb(0 0 0/.3);pointer-events:none;animation:tr_tip_in .12s ease}",
			"@keyframes tr_tip_in{from{opacity:0;transform:translateY(-2px)}to{opacity:1}}",
			".tr_kind{font-size:11px;padding:0 6px;border-radius:999px;border:1px solid rgba(38,198,218,.45);color:#26C6DA;flex:none}",
			".tr_kind.tool{border-color:rgba(255,167,38,.5);color:#ef9a26}",
			".tr_mcp{font-size:11px;font-family:ui-monospace,monospace;color:var(--dsw-alias-label-secondary)}",
			".tr_chip.sample{background:rgba(38,198,218,.14);color:#26C6DA}",
			".tr_chip.warn{background:rgba(239,154,38,.16);color:#b26a00}",
			".tr_hint{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.45;margin:0}",
			".tr_hint.warn{color:#b26a00}",
			".tr_mcp_row{display:flex;align-items:center;gap:6px}",
			".tr_card_meta{padding-top:1px}",
			/* v2：团队设置面板 */
			".tr_settings{display:flex;flex-direction:column;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}",
			"@media (prefers-reduced-motion: reduce){.tr_expand{transition:none}.tr_flash{animation:none;opacity:1}.tr_caret{transition:none}}"
			].join("\n");
			// 热更新：旧页面可能残留旧版 style 标签（缺 .tr_tip_* 等新规则）——
			// 不再直接 return，复用该标签并把内容刷成最新 CSS（两个旧包名的标签一并迁移到新 id）。
			const existing = document.querySelector("style[data-plugin-css='" + cssId + "'],style[data-plugin-css='dsh-team-roles-css'],style[data-plugin-css='dsh-subgant-rolematrix-css']");
			if (existing !== null) {
				if (existing.textContent !== css) existing.textContent = css;
				existing.dataset.pluginCss = cssId;
				cssInstalled = true;
				return;
			}
			const tag = document.createElement("style");
			tag.dataset.pluginCss = cssId;
			tag.textContent = css;
			document.head.appendChild(tag);
			cssInstalled = true;
		}

		function slug(name) {
			return String(name).trim().toLowerCase()
				.replace(/[^a-z0-9\u4e00-\u9fa5-]+/g, "-")
				.replace(/^-+|-+$/g, "") || "role";
		}

		function tagsOf(role) {
			const out = [];
			for (const dim of DIMENSIONS) {
				const v = Number(role.tags?.[dim] ?? 0);
				if (v > 0) out.push({ dim, v });
			}
			return out;
		}

		// >>> role-search（纯函数，test/client-ui.test.mjs 直接抽取做行为断言）
		// 角色卡搜索：大小写不敏感，覆盖 name / id / description / tags（键与值）/ mcp.serverName / skills。
		function roleSearchText(id, role) {
			const parts = [String(id ?? ""), String(role?.name ?? ""), String(role?.description ?? "")];
			const tags = role?.tags;
			if (tags !== null && typeof tags === "object" && !Array.isArray(tags)) {
				for (const [key, value] of Object.entries(tags)) {
					parts.push(String(key));
					parts.push(value !== null && typeof value === "object" ? JSON.stringify(value) : String(value ?? ""));
				}
			}
			parts.push(String(role?.mcp?.serverName ?? ""));
			if (Array.isArray(role?.skills)) {
				for (const skill of role.skills) parts.push(String(skill ?? ""));
			}
			return parts.join("\n").toLowerCase();
		}

		function roleMatchesQuery(id, role, query) {
			const q = String(query ?? "").trim().toLowerCase();
			if (q === "") return true;
			return roleSearchText(id, role).includes(q);
		}

		function filterRoles(roles, query) {
			const entries = Object.entries(roles ?? {});
			const q = String(query ?? "").trim().toLowerCase();
			if (q === "") return entries;
			return entries.filter(([id, role]) => roleMatchesQuery(id, role, q));
		}
		// <<< role-search

		async function loadCatalog(ctx) {
			// ctx.remote is a service proxy: touching it before the service is
			// resolved throws "cannot get property \"remote\" without inject",
			// which used to disable the model dropdown entirely.
			let remote;
			try {
				remote = ctx?.remote;
			} catch {
				remote = void 0;
			}
			if (remote === void 0) remote = softService(ctx, "remote");
			// DSH 0.4: catalog moved from remote.session.modelCatalog() to
			// remote.models.catalog(). Keep the old path as a fallback for older hosts.
			const models = (() => {
				try { return remote?.models; } catch { return void 0; }
			})();
			if (models !== void 0 && typeof models.catalog === "function") {
				const reply = await models.catalog();
				if (reply !== void 0 && reply.ok === false) {
					throw new Error(reply.error?.message ?? "models.catalog failed");
				}
				const value = reply?.value ?? reply;
				return normalizeGroups(value?.groups ?? []);
			}
			let session;
			try { session = remote?.session; } catch { session = void 0; }
			if (session !== void 0 && typeof session.modelCatalog === "function") {
				const reply = await session.modelCatalog();
				if (reply !== void 0 && reply.ok === false) {
					throw new Error(reply.error?.message ?? "modelCatalog failed");
				}
				return normalizeGroups(reply?.value?.groups ?? []);
			}
			throw new Error("模型目录不可用（ctx.remote.models.catalog 缺失，可直接手填 provider/model）");
		}

		function normalizeGroups(groups) {
			const providers = [];
			const models = {};
			for (const group of groups) {
				if (group?.id === void 0) continue;
				providers.push({ id: group.id, name: group.name ?? group.id });
				models[group.id] = (group.models ?? [])
					.filter((m) => m?.id !== void 0)
					.map((m) => ({
						id: m.id,
						name: m.name ?? m.id,
						efforts: (m.reasoning?.efforts ?? []).map((e) => ({ id: e.id, name: e.name ?? e.id })),
						defaultEffort: m.reasoning?.defaultEffort
					}));
			}
			return { providers, models };
		}

		/** 与 lib/index.js 的 MODEL_RENAMES 保持一致：拦住已改名的 id，别再让 spawn 400。 */
	const MODEL_RENAMES = {
		"deepseek-v41-flash": "deepseek-flash",
		"deepseek-v41-pro": "deepseek-v4-pro",
		"deepseek-v4.1-flash": "deepseek-flash",
		"deepseek-v4.1-pro": "deepseek-v4-pro",
		"deepseek-v41": "deepseek-v4-pro"
	};
	const DEEPSEEK_MODELS = ["deepseek-flash", "deepseek-v4-pro"];

	/** 返回错误文案；null = 通过。catalog 为 null（目录没加载）时只查改名表。 */
	function validateRole(role, catalog) {
		const renamed = MODEL_RENAMES[role.model];
		if (renamed !== void 0) return "模型 " + role.model + " 已改名，请填 " + renamed;
		if (/deepseek/i.test(role.provider) && role.model !== "" && !DEEPSEEK_MODELS.includes(role.model)) {
			return "DeepSeek 目前只有 " + DEEPSEEK_MODELS.join(" / ") + "，请从下拉里选";
		}
		if (catalog !== null && role.provider !== "" && role.model !== "") {
			const list = catalog.models?.[role.provider];
			if (list !== void 0 && list.length > 0 && !list.some((m) => m.id === role.model)) {
				return "目录里没有 " + role.provider + "/" + role.model + "；先从下拉选择，确认这真是手填的再存";
			}
		}
		return null;
	}

	function modelEntry(catalog, provider, modelId) {
			const list = catalog?.models?.[provider] ?? [];
			return list.find((m) => m.id === modelId);
		}

		/** 通用锚定下拉菜单：搜索 + 分组列表 + 键盘导航（↑↓/Enter/Esc）。
		 *  entries: [{key,label,sub?,groupLabel?}]；customEntry = 目录外当前值（选中=保持）。 */
		function PickerMenu(props) {
			const [q, setQ] = React.useState("");
			const [active, setActive] = React.useState(0);
			const searchRef = React.useRef(null);
			React.useEffect(() => { searchRef.current?.focus(); }, []);
			const needle = q.trim().toLowerCase();
			const hit = (s) => needle === "" || String(s ?? "").toLowerCase().includes(needle);
			const rows = [];
			if (props.customEntry !== null && props.customEntry !== void 0 && hit(props.customEntry.label)) rows.push({ kind: "item", entry: props.customEntry });
			let lastGroup = null;
			for (const e of props.entries) {
				if (!hit(e.label) && !hit(e.sub)) continue;
				if (e.groupLabel !== void 0 && e.groupLabel !== lastGroup) { rows.push({ kind: "group", label: e.groupLabel }); lastGroup = e.groupLabel; }
				rows.push({ kind: "item", entry: e });
			}
			const items = rows.filter((r) => r.kind === "item");
			const onKeyDown = (event) => {
				if (event.key === "Escape") { event.preventDefault(); props.onClose(); }
				else if (event.key === "ArrowDown") { event.preventDefault(); setActive((i) => Math.min(items.length - 1, i + 1)); }
				else if (event.key === "ArrowUp") { event.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
				else if (event.key === "Enter") { event.preventDefault(); const r = items[active]; if (r !== void 0) props.onPick(r.entry); }
			};
			const MENU_H = 320;
			const top = props.rect.bottom + MENU_H + 8 > window.innerHeight
				? Math.max(8, props.rect.top - MENU_H - 4)
				: props.rect.bottom + 4;
			const left = Math.min(Math.max(8, props.rect.left), Math.max(8, window.innerWidth - 260));
			return h("div", {
				className: "tr_menu", style: { left: left + "px", top: top + "px" },
				onKeyDown, role: "dialog", "aria-label": props.searchPlaceholder ?? "选择"
			},
				h("div", { className: "tr_menu_head" },
					h("input", {
						ref: searchRef, className: "tr_menu_search", value: q,
						placeholder: props.searchPlaceholder ?? "过滤…",
						onChange: (e) => { setQ(e.target.value); setActive(0); }
					}),
					h(Tip, { text: HELP.pickerClose },
						h("button", { className: "tr_menu_close", type: "button", "aria-label": "关闭选择菜单", onClick: () => props.onClose() }, "×"))),
				h("div", { className: "tr_menu_list" },
					rows.length === 0 ? h("p", { className: "tr_menu_note" }, props.emptyNote ?? "没有匹配项") : null,
					rows.map((r, i) => r.kind === "group"
						? h("div", { className: "tr_menu_group", key: "g" + i }, r.label)
						: h("button", {
							key: r.entry.key, type: "button",
							className: "tr_menu_item" + (items[active] !== void 0 && items[active].entry === r.entry ? " active" : ""),
							"aria-selected": String(props.selectedKey === r.entry.key),
							onMouseEnter: () => setActive(items.indexOf(r)),
							onClick: () => props.onPick(r.entry)
						},
							h("span", null, r.entry.label),
							r.entry.sub ? h("span", { className: "tr_menu_sub" }, r.entry.sub) : null))
			)
		);
		}

		/** 模型菜单数据：目录 providers → 分组模型项；目录外当前值保留为 custom 项。 */
		function modelMenuData(catalog, role) {
			const entries = [];
			for (const p of catalog?.providers ?? []) {
				for (const m of catalog?.models?.[p.id] ?? []) {
					entries.push({ key: p.id + "/" + m.id, label: m.name ?? m.id, sub: m.id, groupLabel: p.name + " (" + p.id + ")" });
				}
			}
			const selectedKey = String(role.provider ?? "") + "/" + String(role.model ?? "");
			let customEntry = null;
			if (role.provider !== "" && role.model !== "" && !entries.some((e) => e.key === selectedKey)) {
				customEntry = { key: "custom", label: selectedKey + "（未在目录中）", sub: "保持" };
			}
			return { entries, customEntry, selectedKey };
		}

		/** 思考强度菜单数据：当前模型声明的档位 + 「默认（不指定）」。 */
		function effortMenuData(catalog, role) {
			const model = modelEntry(catalog, role.provider, role.model);
			const entries = [{ key: "", label: "默认（不指定）", sub: "" }];
			for (const e of model?.efforts ?? []) entries.push({ key: e.id, label: e.name ?? e.id, sub: e.id });
			const selectedKey = String(role.reasoningEffort ?? "");
			let customEntry = null;
			if (selectedKey !== "" && !entries.some((e) => e.key === selectedKey)) {
				customEntry = { key: "custom", label: selectedKey + "（未声明的档位）", sub: "保持" };
			}
			return { entries, customEntry, selectedKey };
		}
		/** 纯函数：在文本的选区/光标处插入词条文本。
		 *  光标前非换行且已有文本时先补 '\n'；文本已含该词条仍可插入（不判重）。
		 *  返回 {text, caret}：新文本与插入后的光标位置。 */
		function insertTraitText(value, start, end, traitText) {
			const text = String(value ?? "");
			const s = Math.max(0, Math.min(Number(start) || 0, text.length));
			const e = Math.max(s, Math.min(Number(end ?? s) || s, text.length));
			const needsBreak = s > 0 && text[s - 1] !== "\n";
			const body = String(traitText ?? "");
			const insert = body === "" ? "" : (needsBreak ? "\n" : "") + body;
			return { text: text.slice(0, s) + insert + text.slice(e), caret: s + insert.length };
		}

		/** 最近使用词条：localStorage key 与保留上限。存储不可用时静默降级（不抛错）。 */
		const TRAIT_RECENT_KEY = "tr_trait_recent";
		const TRAIT_RECENT_MAX = 5;

		/** 容错读取最近使用词条 id：缺失/非法 JSON/非数组/storage 不可用一律返回 []。 */
		function readRecentTraitIds(storage) {
			try {
				const store = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
				if (store === null || store === void 0 || typeof store.getItem !== "function") return [];
				const raw = store.getItem(TRAIT_RECENT_KEY);
				if (typeof raw !== "string" || raw === "") return [];
				const parsed = JSON.parse(raw);
				if (!Array.isArray(parsed)) return [];
				const out = [];
				for (const item of parsed) {
					if (typeof item !== "string" || item.trim() === "" || out.includes(item)) continue;
					out.push(item);
					if (out.length >= TRAIT_RECENT_MAX) break;
				}
				return out;
			} catch {
				return [];
			}
		}

		/** 写入最近使用词条 id：任何失败（隐私模式/配额满）静默吞掉、不抛错。 */
		function writeRecentTraitIds(ids, storage) {
			try {
				const store = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
				if (store === null || store === void 0 || typeof store.setItem !== "function") return;
				store.setItem(TRAIT_RECENT_KEY, JSON.stringify(Array.isArray(ids) ? ids : []));
			} catch {
				/* 存储不可用：静默忽略 */
			}
		}

		/** 记录一次词条使用：最近在前、去重、截断到 TRAIT_RECENT_MAX；空/非字符串 id 不污染列表。 */
		function rememberRecentTrait(id, storage) {
			const current = readRecentTraitIds(storage);
			if (typeof id !== "string" || id.trim() === "") return current;
			const next = [id, ...current.filter((x) => x !== id)].slice(0, TRAIT_RECENT_MAX);
			writeRecentTraitIds(next, storage);
			return next;
		}

		/** 词条菜单数据（纯函数）：「最近使用」分组置顶 + 原有按 groups 顺序分组排序。
		 *  最近使用项带 traitId 供插入时解析，key 加 "recent:" 前缀避免与原有 entry 撞 key；无有效最近项时不出分组。 */
		function buildTraitMenuEntries(list, groups, recentIds) {
			const items = Array.isArray(list) ? list : [];
			const order = Array.isArray(groups) ? groups : [];
			const rank = (g) => { const i = order.indexOf(g); return i < 0 ? order.length : i; };
			const entries = [...items]
				.sort((a, b) => rank(String(a?.group ?? "")) - rank(String(b?.group ?? "")) || String(a?.id ?? "").localeCompare(String(b?.id ?? "")))
				.map((t) => ({
					key: String(t?.id ?? ""),
					label: String(t?.label ?? t?.id ?? ""),
					sub: String(t?.description ?? ""),
					groupLabel: String(t?.group ?? "其他")
				}));
			const byId = new Map();
			for (const t of items) {
				const id = String(t?.id ?? "");
				if (id !== "" && !byId.has(id)) byId.set(id, t);
			}
			const recent = [];
			const seen = new Set();
			for (const raw of Array.isArray(recentIds) ? recentIds : []) {
				if (typeof raw !== "string" || raw === "" || seen.has(raw)) continue;
				const t = byId.get(raw);
				if (t === void 0) continue;
				seen.add(raw);
				recent.push({
					key: "recent:" + raw,
					traitId: raw,
					label: String(t?.label ?? t?.id ?? ""),
					sub: String(t?.description ?? ""),
					groupLabel: "最近使用"
				});
				if (recent.length >= TRAIT_RECENT_MAX) break;
			}
			return [...recent, ...entries];
		}

		/** 团队设置面板（v2）：成员上限 / 自动回收 / 提示词档位；保存走 scope.set(key,value)。
		 *  数字框本地草稿 + 失焦提交（clamp 后写）；开关与下拉即改即写。 */
		function TeamSettingsPanel(props) {
			const scope = props?.scope;
			const value = props?.value ?? {};
			const readOnly = props?.readOnly === true;
			installCss();
			const [draft, setDraft] = React.useState(() => ({
				maxMembers: String(value.maxMembers ?? 16),
				autoPruneIdleMinutes: String(value.autoPruneIdleMinutes ?? 30),
				autoPruneIntervalMinutes: String(value.autoPruneIntervalMinutes ?? 10),
				overrideProtocol: String(value.promptOverrides?.protocol ?? ""),
				overrideEntry: String(value.promptOverrides?.entry ?? "")
			}));
			// 配置被外部改写时同步本地草稿（数字框未获焦才同步，避免打断输入）。
			React.useEffect(() => {
				setDraft((cur) => ({
					...cur,
					maxMembers: String(value.maxMembers ?? 16),
					autoPruneIdleMinutes: String(value.autoPruneIdleMinutes ?? 30),
					autoPruneIntervalMinutes: String(value.autoPruneIntervalMinutes ?? 10),
					overrideProtocol: String(value.promptOverrides?.protocol ?? ""),
					overrideEntry: String(value.promptOverrides?.entry ?? "")
				}));
			}, [value.maxMembers, value.autoPruneIdleMinutes, value.autoPruneIntervalMinutes,
				value.promptOverrides?.protocol, value.promptOverrides?.entry]);

			const commit = async (key, val) => {
				if (scope === void 0 || readOnly) return false;
				const ok = await scope.set(key, val);
				if (ok !== true) {
					if (typeof props.setError === "function") props.setError("写入被 Host 拒绝：" + key);
					return false;
				}
				if (typeof props.setError === "function") props.setError(null);
				return true;
			};
			const commitNumber = async (key, lo, hi, fallback) => {
				await commit(key, clampInt(draft[key], lo, hi, fallback));
			};
			const setProfile = async (id) => {
				await commit("promptProfile", id);
				if (id !== "custom") {
					// 离开 custom：清掉 overrides 里非空的 protocol/entry，避免残留覆盖。
					const cur = value.promptOverrides ?? {};
					const next = { ...cur };
					let dirty = false;
					if (next.protocol !== void 0 && String(next.protocol).trim() !== "") { delete next.protocol; dirty = true; }
					if (next.entry !== void 0 && String(next.entry).trim() !== "") { delete next.entry; dirty = true; }
					if (dirty) await commit("promptOverrides", next);
				}
			};
			const commitOverride = async (key, text) => {
				const cur = value.promptOverrides ?? {};
				const next = { ...cur };
				const trimmed = String(text).trim();
				if (trimmed === "") delete next[key]; else next[key] = trimmed;
				await commit("promptOverrides", next);
			};
			const profile = String(value.promptProfile ?? "compact");
			const patch = (part) => setDraft((cur) => ({ ...cur, ...part }));

			return h("div", { className: "tr_settings" },
				h("div", { className: "tr_two" },
					h("div", { className: "tr_row" },
						h("label", null, "成员上限"),
						h(Tip, { text: HELP.maxMembers },
							h("input", {
								className: "tr_input", type: "number", min: 1, max: 32, step: 1,
								value: draft.maxMembers, disabled: readOnly,
								onChange: (e) => patch({ maxMembers: e.target.value }),
								onBlur: () => void commitNumber("maxMembers", 1, 32, 16)
							}))),
					h("div", { className: "tr_row" },
						h("label", null, "自动回收"),
						h(Tip, { text: HELP.autoPrune },
							h("label", { className: "tr_switch" },
								h("input", {
									type: "checkbox", disabled: readOnly, checked: value.autoPrune !== false,
									onChange: (e) => void commit("autoPrune", e.target.checked)
								}),
								value.autoPrune !== false ? "开（满员/定时回收空闲成员）" : "关"
							)))
				),
				h("div", { className: "tr_two" },
					h("div", { className: "tr_row" },
						h("label", null, "挂机阈值(分)"),
						h(Tip, { text: HELP.idleMinutes },
							h("input", {
								className: "tr_input", type: "number", min: 0, max: 1440, step: 1,
								value: draft.autoPruneIdleMinutes, disabled: readOnly || value.autoPrune === false,
								onChange: (e) => patch({ autoPruneIdleMinutes: e.target.value }),
								onBlur: () => void commitNumber("autoPruneIdleMinutes", 0, 1440, 30)
							}))),
					h("div", { className: "tr_row" },
						h("label", null, "检查间隔(分)"),
						h(Tip, { text: HELP.intervalMinutes },
							h("input", {
								className: "tr_input", type: "number", min: 0, max: 240, step: 1,
								value: draft.autoPruneIntervalMinutes, disabled: readOnly || value.autoPrune === false,
								onChange: (e) => patch({ autoPruneIntervalMinutes: e.target.value }),
								onBlur: () => void commitNumber("autoPruneIntervalMinutes", 0, 240, 10)
							})))
				),
				h("div", { className: "tr_row" },
					h("label", null, "提示词档位"),
					h(Tip, { text: HELP.promptProfile },
						h("select", {
							className: "tr_select", value: profile, disabled: readOnly,
							onChange: (e) => void setProfile(e.target.value)
						}, PROMPT_PROFILES.map((p) => h("option", { key: p.id, value: p.id }, p.label))))
				),
				profile === "custom"
					? h("div", null,
						h("div", { className: "tr_row" },
							h("label", null, "覆盖 protocol"),
							h(Tip, { text: HELP.promptOverride },
								h("textarea", {
									className: "tr_area", value: draft.overrideProtocol, disabled: readOnly,
									placeholder: "留空 = 用精简底稿；非空即整体覆盖常驻协议（≤8000 字符）",
									onChange: (e) => patch({ overrideProtocol: e.target.value }),
									onBlur: () => void commitOverride("protocol", draft.overrideProtocol)
								}))),
						h("div", { className: "tr_row" },
							h("label", null, "覆盖 entry"),
							h(Tip, { text: HELP.promptOverride },
								h("textarea", {
									className: "tr_area", value: draft.overrideEntry, disabled: readOnly,
									placeholder: "留空 = 用精简底稿；非空即整体覆盖每轮入口指令（≤8000 字符）",
									onChange: (e) => patch({ overrideEntry: e.target.value }),
									onBlur: () => void commitOverride("entry", draft.overrideEntry)
								})))
					)
					: null
			);
		}

		function RolesSection(props) {
			const scope = props?.scope;
			installCss();
			const subscribe = React.useCallback((cb) => scope.subscribe(cb), [scope]);
			const readSnapshot = React.useCallback(() => scope.getSnapshot(), [scope]);
			const snap = React.useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
			const value = snap?.value ?? {};
			const roles = value.roles ?? {};

			const [catalog, setCatalog] = React.useState(null);
			const [catalogError, setCatalogError] = React.useState(null);
			const [mcp, setMcp] = React.useState({ loading: true, error: null, servers: [] });
			const [editing, setEditing] = React.useState(null);
			const [draft, setDraft] = React.useState(null);
			const [saving, setSaving] = React.useState(false);
			const [error, setError] = React.useState(null);
			const [notice, setNotice] = React.useState(null);
			const [menu, setMenu] = React.useState(null);			// {id, kind:"model"|"effort", rect}
			const [expanded, setExpanded] = React.useState(() => ({}));	// role id → 提示词面板展开（纯 UI 态）
			const [inline, setInline] = React.useState(null);		// {id, field:"name"|"description"|"prompt", value}
			const [flash, setFlash] = React.useState(null);			// {key:"id:field", at} 保存成功微反馈
			const [toolsOpen, setToolsOpen] = React.useState(() => ({}));			// role id → 工具面板展开（纯 UI 态）
			const [settingsOpen, setSettingsOpen] = React.useState(false);		// 团队设置面板展开（纯 UI 态）
			// 词条库以内嵌 22 条回退数据起步（/traits 404 也静默可用）；后端返回有效 traits 则覆盖。
			const [traits, setTraits] = React.useState({ loading: true, groups: FALLBACK_GROUPS.slice(), list: FALLBACK_TRAITS.slice() });
			const [traitMenu, setTraitMenu] = React.useState(null);			// {id:"new"|roleId, rect} 词条下拉（双击提示词框展开）
			const promptAreaRefs = React.useRef({});						// "new"/roleId → 提示词 textarea DOM
			const [promptDrafts, setPromptDrafts] = React.useState({});		// id → {value, dirty}：已有卡提示词受控本地草稿
			const promptFocusRef = React.useRef({});						// id → 提示词框是否聚焦
			const [query, setQuery] = React.useState("");					// 角色卡搜索框关键词（实时过滤）
			// 外部 prompt 变化（恢复示例卡/别处保存/配置重载）且未聚焦、草稿未脏 → 同步本地草稿。
			React.useEffect(() => {
				setPromptDrafts((cur) => {
					let changed = false;
					const next = { ...cur };
					for (const [id, role] of Object.entries(roles)) {
						const entry = next[id];
						if (entry === void 0 || entry.value === String(role?.prompt ?? "")) continue;
						if (promptFocusRef.current[id] === true) continue;
						next[id] = { value: String(role?.prompt ?? ""), dirty: false };
						changed = true;
					}
					return changed ? next : cur;
				});
			}, [roles]);
			const readOnly = snap?.writable === false;

			React.useEffect(() => {
				let alive = true;
				setCatalogError(null);
				loadCatalog(hostCtx)
					.then((next) => {
						if (alive) setCatalog(next);
					})
					.catch((err) => {
						if (alive) setCatalogError(String(err?.message ?? err));
					});
				return () => {
					alive = false;
				};
			}, []);

			// MCP 服务器清单：挂载即拉一次；编辑器里的刷新按钮重拉。
			const reloadMcp = React.useCallback(() => {
				setMcp((cur) => ({ ...cur, loading: true, error: null }));
				fetch(MCP_ROUTE, { headers: { accept: "application/json" } })
					.then((reply) => reply.json())
					.then((value) => {
						if (value?.ok === false) setMcp({ loading: false, error: String(value.error ?? "读取失败"), servers: [] });
						else setMcp({ loading: false, error: null, servers: Array.isArray(value?.servers) ? value.servers : [] });
					})
					.catch((err) => setMcp({ loading: false, error: String(err?.message ?? err), servers: [] }));
			}, []);
			React.useEffect(() => { reloadMcp(); }, [reloadMcp]);

			// 词条库：挂载即拉一次（GET /dsh-subagent-rolematrix/traits）；后端未重载/404 时
			// 静默保留内嵌回退库（仅 console.warn），下拉始终可用，不显示报错。
			React.useEffect(() => {
				let alive = true;
				const keepFallback = () => {
					if (!alive) return;
					setTraits({ loading: false, groups: FALLBACK_GROUPS.slice(), list: FALLBACK_TRAITS.slice() });
				};
				fetch(TRAITS_ROUTE, { headers: { accept: "application/json" } })
					.then((reply) => { if (!reply.ok) throw new Error("HTTP " + reply.status); return reply.json(); })
					.then((value) => {
						if (!alive) return;
						if (value?.ok === false || !Array.isArray(value?.traits) || value.traits.length === 0) {
							console.warn("[team-roles] /traits 不可用，使用内嵌词条库回退");
							keepFallback();
							return;
						}
						setTraits({ loading: false, groups: Array.isArray(value?.groups) ? value.groups : FALLBACK_GROUPS.slice(), list: value.traits });
					})
					.catch(() => {
						console.warn("[team-roles] /traits 请求失败，使用内嵌词条库回退");
						keepFallback();
					});
				return () => {
					alive = false;
				};
			}, []);

			// 词条下拉：Esc / 外点 / 滚轮 / 窗口尺寸变化关闭；菜单本体与触发按钮排除。
			React.useEffect(() => {
				if (traitMenu === null) return void 0;
				const inside = (target, sel) => {
					const el = target?.closest?.(sel);
					return el !== null && el !== void 0;
				};
				const onPointer = (e) => { if (inside(e.target, ".tr_menu") || inside(e.target, ".tr_prompt_area")) return; setTraitMenu(null); };
				const onKey = (e) => { if (e.key === "Escape") setTraitMenu(null); };
				const onWheel = (e) => { if (!inside(e.target, ".tr_menu")) setTraitMenu(null); };
				const onResize = () => setTraitMenu(null);
				window.addEventListener("pointerdown", onPointer, true);
				window.addEventListener("keydown", onKey, true);
				window.addEventListener("wheel", onWheel, true);
				window.addEventListener("resize", onResize);
				document.addEventListener("scroll", onWheel, true);
				return () => {
					window.removeEventListener("pointerdown", onPointer, true);
					window.removeEventListener("keydown", onKey, true);
					window.removeEventListener("wheel", onWheel, true);
					window.removeEventListener("resize", onResize);
					document.removeEventListener("scroll", onWheel, true);
				};
			}, [traitMenu]);

			// 配置被改写（外部或选中后写入）都经 store 变化：关掉已开菜单，菜单永远对着最新值重开。
			React.useEffect(() => { setMenu(null); }, [snap]);

			// 外点 / 滚轮 / 窗口尺寸变化关菜单；菜单本体与触发按钮排除（按钮自管 toggle）。
			React.useEffect(() => {
				if (menu === null) return void 0;
				const inside = (target, sel) => {
					const el = target?.closest?.(sel);
					return el !== null && el !== void 0;
				};
				const onPointer = (e) => { if (inside(e.target, ".tr_menu") || inside(e.target, ".tr_pick_btn")) return; setMenu(null); };
				const onWheel = (e) => { if (!inside(e.target, ".tr_menu")) setMenu(null); };
				const onResize = () => setMenu(null);
				window.addEventListener("pointerdown", onPointer, true);
				window.addEventListener("wheel", onWheel, true);
				window.addEventListener("resize", onResize);
				document.addEventListener("scroll", onWheel, true);
				return () => {
					window.removeEventListener("pointerdown", onPointer, true);
					window.removeEventListener("wheel", onWheel, true);
					window.removeEventListener("resize", onResize);
					document.removeEventListener("scroll", onWheel, true);
				};
			}, [menu]);

			// 微反馈 1.6s 后自动消失。
			React.useEffect(() => {
				if (flash === null) return void 0;
				const t = window.setTimeout(() => setFlash(null), 1600);
				return () => window.clearTimeout(t);
			}, [flash]);

			if (scope === void 0) {
				return h("p", { className: "tr_empty" }, "设置控制器不可用，无法编辑角色卡。");
			}
			if (snap?.status === "unavailable" || snap?.writable === false) {
				return h("div", { className: "tr_root" },
					h("p", { className: "tr_title" }, "团队角色卡"),
					h("p", { className: "tr_msg err" }, "当前页面没有 Host 设置写权限（非 loopback 连接？），角色卡在此只读。")
				);
			}

			const startNew = () => {
				setError(null);
				setNotice(null);
				setEditing("new");
				setDraft({ ...BLANK, kind: "agent", tags: {} });
			};
			const startEdit = (id) => {
				const role = roles[id];
				if (role == null) return;
				const kind = role.kind === "tool" ? "tool" : "agent";
				setError(null);
				setNotice(null);
				setEditing(id);
				setDraft({
					...BLANK,
					...role,
					name: role.name ?? id,
					kind,
					mcp: { serverName: String(role.mcp?.serverName ?? "") },
					lifecycle: role.lifecycle ?? (kind === "tool" ? "warm" : "once"),
					skills: Array.isArray(role.skills) ? role.skills.join(", ") : "",
					tags: { ...(role.tags ?? {}) },
					// 工具卡没有 tools 对象时用本地默认；agent 卡 null = 继承父会话。
					tools: kind === "tool"
						? (isTrim(role) ? { ...role.tools } : { ...TOOL_DEFAULTS })
						: (isTrim(role) ? { ...role.tools } : null)
				});
			};
			const patch = (part) => setDraft((current) => (current === null ? current : { ...current, ...part }));

			/** 配置直连提交：现读快照避免连点竞态；失败走现有报错位。 */
			const commitRole = async (id, patchObj) => {
				if (scope === void 0) return false;
				const current = scope.getSnapshot()?.value?.roles ?? {};
				const role = current[id];
				if (role === void 0) return false;
				const ok = await scope.set("roles", { ...current, [id]: { ...role, ...patchObj } });
				if (ok !== true) setError("写入被 Host 拒绝：检查设置服务与页面连接（非 loopback 只读）。");
				return ok === true;
			};

			const flashSaved = (id, field) => setFlash({ key: id + ":" + field, at: Date.now() });

			/** 双击编辑提交：Enter/blur 触发；名称空则回滚并提示。 */
			const commitInline = async () => {
				if (inline === null) return;
				const { id, field, value } = inline;
				setInline(null);
				if (field === "name") {
					const trimmed = String(value).trim();
					if (trimmed === "") { setNotice("名称不能为空，已回滚。"); return; }
					if (await commitRole(id, { name: trimmed })) flashSaved(id, field);
					return;
				}
				if (await commitRole(id, { [field]: String(value) })) flashSaved(id, field);
			};

			const openMenu = (id, kind, event) => {
				const rect = event.currentTarget.getBoundingClientRect();
				setMenu((cur) => (cur !== null && cur.id === id && cur.kind === kind) ? null : { id, kind, rect });
			};

			const toggleExpanded = (id) => setExpanded((cur) => ({ ...cur, [id]: cur[id] !== true }));

			const toggleTools = (id) => setToolsOpen((cur) => ({ ...cur, [id]: cur[id] !== true }));

			/** 工具曝露提交：toolsMap=null 删除 tools 键（回到「继承父会话」）；否则只存 true 键（按卡类型限 allowedKeys）。 */
			const setTools = async (id, toolsMap) => {
				if (scope === void 0) return false;
				const current = scope.getSnapshot()?.value?.roles ?? {};
				const role = current[id];
				if (role === void 0) return false;
				const next = { ...role };
				if (toolsMap === null) delete next.tools;
				else {
					const kept = {};
					for (const key of allowedKeys(role.kind)) if (toolsMap[key] === true) kept[key] = true;
					next.tools = kept;
				}
				const ok = await scope.set("roles", { ...current, [id]: next });
				if (ok !== true) setError("写入被 Host 拒绝：检查设置服务与页面连接（非 loopback 只读）。");
				return ok === true;
			};

			/** 单个工具开关：继承态下取消勾选 = 实体化为「除它之外全开」；实体态下直接增删该键。 */
			const toggleTool = (id, key) => {
				const current = scope.getSnapshot()?.value?.roles ?? {};
				const role = current[id];
				if (role === void 0) return;
				let next;
				if (!isTrim(role)) {
					next = {};
					for (const k of allowedKeys(role.kind)) if (k !== key) next[k] = true;
				} else {
					next = { ...role.tools };
					if (next[key] === true) delete next[key]; else next[key] = true;
				}
				void setTools(id, next).then((ok) => { if (ok) flashSaved(id, "tools"); });
			};

			const pickFromMenu = (entry) => {
				if (menu === null) return;
				const { id, kind } = menu;
				setMenu(null);
				if (entry.key === "custom") return; // 目录外当前值：保持不动
				if (kind === "model") {
					const cut = entry.key.indexOf("/");
					void commitRole(id, { provider: entry.key.slice(0, cut), model: entry.key.slice(cut + 1), reasoningEffort: "" }).then((ok) => { if (ok) flashSaved(id, "model"); });
				} else {
					void commitRole(id, { reasoningEffort: entry.key }).then((ok) => { if (ok) flashSaved(id, "effort"); });
				}
			};

			/** 打开/关闭某目标（卡片 id 或 "new"）的词条下拉（双击提示词框触发；rect 为锚点）。 */
			const toggleTraitMenu = (id, rect) => {
				setTraitMenu((cur) => (cur !== null && cur.id === id) ? null : { id, rect });
			};

			/** 词条下拉选中：把词条文本插入目标提示词框的光标/选区处；
			 *  受控输入框（新建编辑器/已有卡草稿）用原生 value setter 绕过 React value tracker，
			 *  使 input 事件必定触发 onChange；不自动保存，失焦才提交。
			 *  entry 可能来自「最近使用」分组（带 traitId，key 为 "recent:"+id），按 traitId ?? key 解析。 */
			const pickTrait = (entry) => {
				if (traitMenu === null) return;
				const { id } = traitMenu;
				setTraitMenu(null);
				const trait = traits.list.find((t) => t?.id === (entry.traitId ?? entry.key));
				if (trait === void 0) return;
				const el = promptAreaRefs.current[id];
				if (el === null || el === void 0) return;
				const value = String(el.value ?? "");
				const start = typeof el.selectionStart === "number" ? el.selectionStart : value.length;
				const end = typeof el.selectionEnd === "number" ? el.selectionEnd : start;
				const next = insertTraitText(value, start, end, trait.text);
				const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
				if (nativeSetter !== void 0) nativeSetter.call(el, next.text); else el.value = next.text;
				el.dispatchEvent(new Event("input", { bubbles: true }));
				el.focus();
				try { el.setSelectionRange(next.caret, next.caret); } catch { /* 个别输入控件不支持选区 */ }
				rememberRecentTrait(trait.id);
			};

			/** 词条下拉数据：最近使用分组置顶 + 按服务端 groups 顺序分组排序，交给 PickerMenu 的 groupLabel 分组渲染。
			 *  展开选择器渲染时读取 localStorage（失效项自动隐藏）；不引入额外状态。 */
			const traitMenuData = () => buildTraitMenuEntries(traits.list, traits.groups, readRecentTraitIds());

			const save = async () => {
				if (draft === null) return;
				let id = editing === "new" ? slug(draft.name) : editing;
				if (editing === "new") {
					let candidate = id;
					let n = 2;
					while (roles[candidate] !== void 0) candidate = id + "-" + n++;
					id = candidate;
				}
				const kind = draft.kind === "tool" ? "tool" : "agent";
				const role = {
					name: draft.name.trim() || id,
					enabled: draft.enabled !== false,
					provider: String(draft.provider ?? "").trim(),
					model: String(draft.model ?? "").trim(),
					reasoningEffort: String(draft.reasoningEffort ?? "").trim(),
					maxTokens: Math.max(0, Math.round(Number(draft.maxTokens) || 0)),
					costTier: Math.min(3, Math.max(1, Math.round(Number(draft.costTier) || 2))),
					description: String(draft.description ?? ""),
					prompt: String(draft.prompt ?? ""),
					tags: Object.fromEntries(
						DIMENSIONS.map((d) => [d, Math.min(5, Math.max(0, Math.round(Number(draft.tags?.[d]) || 0)))]).filter(([, v]) => v > 0)
					),
					fallback: String(draft.fallback ?? "").trim(),
					kind
				};
				if (kind === "tool") {
					const serverName = String(draft.mcp?.serverName ?? "").trim();
					if (serverName === "") {
						setError("工具子代理必须选择一个 MCP 服务器");
						return;
					}
					role.mcp = { serverName };
					role.lifecycle = ["once", "warm", "keep"].includes(String(draft.lifecycle ?? "")) ? String(draft.lifecycle) : "warm";
					const skills = String(draft.skills ?? "").split(",").map((s) => s.trim()).filter((s) => s !== "");
					if (skills.length > 0) role.skills = skills;
					// 工具卡必须有 tools 对象（缺省 = 本地默认），只存 allowedKeys 的 true 键。
					const toolsSrc = draft.tools !== null && typeof draft.tools === "object" ? draft.tools : TOOL_DEFAULTS;
					const kept = {};
					for (const key of LOCAL_TOOL_KEYS) if (toolsSrc[key] === true) kept[key] = true;
					role.tools = kept;
				} else {
					// agent：不写 mcp/skills；lifecycle 只在明确选了时写（服务端缺省 once）。
					const lc = String(draft.lifecycle ?? "");
					if (["once", "warm", "keep"].includes(lc)) role.lifecycle = lc;
					// 工具曝照旧：对象才保留（只存 true 键）；null/缺省 = 继承父会话。
					if (draft.tools !== null && typeof draft.tools === "object") {
						const kept = {};
						for (const key of TOOL_KEYS) if (draft.tools[key] === true) kept[key] = true;
						role.tools = kept;
					}
				}
				// 示例卡标记与美学终审资格（aestheticJudge）：编辑已有卡时原样保留，新建卡不加；
				// UI 不编辑这两项，但保存时绝不能把它们静默丢掉。
				const existing = editing !== "new" ? roles[editing] : void 0;
				if (existing?.sample === true) role.sample = true;
				if (existing?.aestheticJudge === true) role.aestheticJudge = true;
				const invalid = validateRole(role, catalog);
				if (invalid !== null) {
					setError(invalid);
					return;
				}
				setSaving(true);
				setError(null);
				try {
					const next = { ...roles, [id]: role };
					const ok = await scope.set("roles", next);
					if (!ok) {
						setError("写入被 Host 拒绝：检查设置服务与页面连接（非 loopback 只读）。");
						return;
					}
					setEditing(null);
					setDraft(null);
					setNotice("已保存角色「" + role.name + "」。工具读取为实时值。");
				} catch (err) {
					setError("保存失败：" + String(err?.message ?? err));
				} finally {
					setSaving(false);
				}
			};

			const remove = async (id) => {
				if (!window.confirm("删除角色「" + (roles[id]?.name ?? id) + "」？")) return;
				const next = { ...roles };
				delete next[id];
				const ok = await scope.set("roles", next);
				if (!ok) setError("删除被 Host 拒绝。");
				else setNotice("已删除 " + id);
			};

			/** 默认模型：deepseek-official/deepseek-flash 在目录里就用它，否则第一个有模型的提供商 + 其首模型。 */
			const pickDefaultModel = () => {
				const list0 = catalog?.providers ?? [];
				if (list0.some((p) => p.id === "deepseek-official") &&
					(catalog?.models?.["deepseek-official"] ?? []).some((m) => m.id === "deepseek-flash")) {
					return { provider: "deepseek-official", model: "deepseek-flash" };
				}
				for (const p of list0) {
					const list = catalog?.models?.[p.id] ?? [];
					if (list.length > 0) return { provider: p.id, model: list[0].id };
				}
				return { provider: "deepseek-official", model: "deepseek-flash" };
			};

			/** 恢复示例卡：只补缺失 id，不覆盖已有卡；有 MCP 服务器时再补一张示例工具卡。 */
			const restoreSamples = async () => {
				if (catalog === null) { setNotice("模型目录加载中"); return; }
				const dm = pickDefaultModel();
				const next = { ...roles };
				let added = 0;
				if (next["example-executor"] === void 0) {
					next["example-executor"] = {
						name: "示例·执行者", enabled: true,
						provider: dm.provider, model: dm.model, reasoningEffort: "low", maxTokens: 16000,
						costTier: 1, description: "示例卡：按任务说明做最小必要改动，跑通验证并回传命令与结果",
						tags: { implementation: 4, testing: 3, docs: 3 },
						tools: { read: true, write: true, edit: true, applyPatch: true, search: true, pwsh: true },
						fallback: "", sample: true,
						prompt: "你是执行者。严格按任务说明做最小必要改动，不改范围外的文件；每步留下可复现的验证命令与真实输出。结尾只回一行 JSON 回执。"
					};
					added += 1;
				}
				if (next["example-reviewer"] === void 0) {
					next["example-reviewer"] = {
						name: "示例·评审者", enabled: true,
						provider: dm.provider, model: dm.model, reasoningEffort: "high", maxTokens: 16000,
						costTier: 2, description: "示例卡：只读审查，找漏洞/反例/偏离验收标准并给出结构化 findings",
						tags: { review: 5, security: 4, testing: 3 },
						tools: { read: true, search: true },
						fallback: "", sample: true,
						prompt: "你是评审者。以 fresh 上下文只读审查产物，不许改文件：输出 verdict 与 findings[{severity:SEV1|SEV2|SEV3,file,line,issue,fix}]。SEV1 必须阻断；不要重写实现。"
					};
					added += 1;
				}
				for (const server of mcp.servers) {
					const serverName = String(server?.serverName ?? "");
					if (serverName === "") continue;
					const tid = "example-tool-" + serverName;
					if (next[tid] !== void 0) continue;
					next[tid] = {
						name: "示例·工具子代理 " + serverName, enabled: false,
						kind: "tool", mcp: { serverName },
						provider: dm.provider, model: dm.model, reasoningEffort: "low", maxTokens: 16000,
						costTier: 1,
						description: "示例：工具子代理使用 " + serverName + "（仅机械、大量、重复、低难度的 MCP 批处理；视觉迭代/普通交互不要用）",
						prompt: "", tags: { data: 3, implementation: 3 },
						tools: { read: true, write: true, search: true, pwsh: true },
						lifecycle: "warm", sample: true
					};
					added += 1;
				}
				if (added === 0) { setNotice("示例卡已存在"); return; }
				const ok = await scope.set("roles", next);
				if (!ok) setError("写入被 Host 拒绝：检查设置服务与页面连接（非 loopback 只读）。");
				else setNotice("已恢复 " + added + " 张示例卡");
			};

			const providers = catalog?.providers ?? [];
			const providerKnown = draft !== null && providers.some((p) => p.id === draft.provider);
			const providerOptions = providers.map((p) =>
				h("option", { key: p.id, value: p.id }, p.name + " (" + p.id + ")")
			);
			if (draft !== null && draft.provider && !providerKnown) {
				providerOptions.push(h("option", { key: "__custom", value: draft.provider }, draft.provider + "（未在目录中）"));
			}
			const providerModels = catalog?.models?.[draft?.provider] ?? [];
			const modelKnown = draft !== null && providerModels.some((m) => m.id === draft.model);
			const modelOptions = providerModels.map((m) => h("option", { key: m.id, value: m.id }, m.name));
			if (draft !== null && draft.model && !modelKnown) {
				modelOptions.push(h("option", { key: "__custom", value: draft.model }, draft.model + "（未在目录中）"));
			}
			const currentModel = draft === null ? void 0 : modelEntry(catalog, draft.provider, draft.model);
			const effortOptions = (currentModel?.efforts ?? []).map((e) => h("option", { key: e.id, value: e.id }, e.name + " (" + e.id + ")"));
			if (draft !== null && draft.reasoningEffort && !(currentModel?.efforts ?? []).some((e) => e.id === draft.reasoningEffort)) {
				effortOptions.push(h("option", { key: "__custom", value: draft.reasoningEffort }, draft.reasoningEffort + "（未声明的档位）"));
			}

			const field = (label, control) =>
				h("div", { className: "tr_row", key: label }, h("label", null, label), control);

			const isDraftNew = editing === "new";
			const draftKind = draft !== null && draft.kind === "tool" ? "tool" : "agent";
			const mcpNames = (mcp.servers ?? []).map((s) => String(s?.serverName ?? "")).filter((s) => s !== "");
			const mcpServerName = draft === null ? "" : String(draft.mcp?.serverName ?? "");
			/** 切类型时打合理默认：tool 补 tools 默认与 warm；agent 不动 tools。 */
			const changeKind = (kind) => {
				if (draft === null) return;
				if (kind === "tool") {
					const tools = draft.tools !== null && typeof draft.tools === "object" ? draft.tools : { ...TOOL_DEFAULTS };
					const lifecycle = ["once", "warm", "keep"].includes(String(draft.lifecycle ?? "")) ? String(draft.lifecycle) : "warm";
					patch({ kind, tools, lifecycle });
				} else {
					patch({ kind });
				}
			};
			const editor = draft === null ? null : h("div", { className: "tr_editor" },
				h("p", { className: "tr_dim" }, isDraftNew
					? "新建角色：填写全部字段；保存后名称/简介/模型/强度/提示词都可在卡片上直接改。"
					: "高级设置：名称、简介、模型、思考强度与子代理提示词在卡片上直接编辑；这里只留调优项。"),
				h("div", { className: "tr_two" },
					field("卡片类型", h(Tip, { text: HELP.kind },
						h("select", {
							className: "tr_select", value: draftKind,
							onChange: (e) => changeKind(e.target.value)
						},
							h("option", { value: "agent" }, "普通角色"),
							h("option", { value: "tool" }, "工具子代理")
						)))),
					draftKind === "tool"
						? field("MCP 服务器", h("div", { className: "tr_mcp_row" },
							h(Tip, { text: HELP.mcpServer },
								h("select", {
									className: "tr_select", value: mcpServerName,
									onChange: (e) => patch({ mcp: { serverName: e.target.value } })
								},
									h("option", { value: "" }, "— 选择 MCP 服务器 —"),
									...mcpNames.map((name) => h("option", { key: name, value: name }, name)),
									mcpServerName !== "" && !mcpNames.includes(mcpServerName)
										? h("option", { key: "__custom", value: mcpServerName }, mcpServerName + "（未在列表中）")
										: null
								)),
							h(Tip, { text: HELP.refreshMcp },
								h("button", {
									className: "tr_btn", type: "button", disabled: mcp.loading,
									onClick: () => reloadMcp()
								}, mcp.loading ? "刷新中…" : "刷新"))
						))
						: null,
				draftKind === "tool"
					? h("div", null,
						mcp.loading
							? h("p", { className: "tr_hint" }, "正在检测已安装的 MCP 服务器…")
							: mcp.error !== null
								? h("p", { className: "tr_hint warn" }, "MCP 列表读取失败：" + mcp.error)
								: mcpNames.length === 0
									? h("p", { className: "tr_hint warn" }, "未检测到已安装的 MCP server：在 profile 的 cordis.patch.yml 添加 @deepseek-ai/dsh-mcp-client 后点刷新")
									: null,
						field("额外 skills", h(Tip, { text: HELP.skills },
							h("input", {
								className: "tr_input", value: String(draft.skills ?? ""),
								placeholder: "自动挂载 team-mcp-worker 与 mcp-<server>* skill；可加额外名字",
								onChange: (e) => patch({ skills: e.target.value })
							}))),
						field("生命周期", h(Tip, { text: HELP.lifecycle },
							h("select", {
								className: "tr_select", value: String(draft.lifecycle ?? ""),
								onChange: (e) => patch({ lifecycle: e.target.value })
							},
								h("option", { value: "" }, "默认（工具子代理：可复用）"),
								h("option", { value: "once" }, "单任务（空闲即可回收）"),
								h("option", { value: "warm" }, "可复用（槽位紧张时回收）"),
								h("option", { value: "keep" }, "常驻（不自动回收）")
							)))
					)
					: field("生命周期", h(Tip, { text: HELP.lifecycle },
						h("select", {
							className: "tr_select", value: String(draft.lifecycle ?? ""),
							onChange: (e) => patch({ lifecycle: e.target.value })
						},
							h("option", { value: "" }, "默认（单任务）"),
							h("option", { value: "once" }, "单任务（空闲即可回收）"),
							h("option", { value: "warm" }, "可复用（槽位紧张时回收）"),
							h("option", { value: "keep" }, "常驻（不自动回收）")
						))),
				isDraftNew ? h("div", { className: "tr_two" },
					field("名称", h(Tip, { text: HELP.name },
						h("input", {
							className: "tr_input", value: draft.name, placeholder: "如：视觉评审员",
							onChange: (e) => patch({ name: e.target.value })
						}))),
					field("id", h("input", {
						className: "tr_input", value: editing === "new" ? slug(draft.name) : editing,
						disabled: editing !== "new",
						"aria-label": "由名称自动生成，创建后可改名称但 id 不变",
						onChange: () => {}
					}))
				) : null,
				isDraftNew ? h("div", { className: "tr_two" },
					field("提供商", h(Tip, { text: HELP.provider },
						h("select", {
							className: "tr_select", value: draft.provider,
							onChange: (e) => patch({ provider: e.target.value, model: "", reasoningEffort: "" })
						}, providerOptions))),
					field("模型", h(Tip, { text: HELP.model },
						h("select", {
							className: "tr_select", value: draft.model,
							onChange: (e) => patch({ model: e.target.value, reasoningEffort: "" })
						}, [h("option", { key: "", value: "" }, "— 选择模型 —"), ...modelOptions])))
				) : null,
				h("div", { className: "tr_two" },
					isDraftNew ? field("思考强度", h(Tip, { text: HELP.effort },
						h("select", {
							className: "tr_select", value: draft.reasoningEffort,
							onChange: (e) => patch({ reasoningEffort: e.target.value })
						}, [h("option", { key: "", value: "" }, "默认（不指定）"), ...effortOptions]))) : null,
					field("成本档位", h(Tip, { text: HELP.costTier },
						h("select", {
							className: "tr_select", value: String(draft.costTier),
							onChange: (e) => patch({ costTier: Number(e.target.value) })
						}, Object.entries(COST_LABELS).map(([v, label]) => h("option", { key: v, value: v }, label))))),
					isDraftNew ? null : field("最大 token", h(Tip, { text: HELP.maxTokens },
						h("input", {
							className: "tr_input", type: "number", min: 0, step: 1000, value: draft.maxTokens,
							onChange: (e) => patch({ maxTokens: Number(e.target.value) || 0 })
						})))
				),
				isDraftNew ? field("最大 token", h(Tip, { text: HELP.maxTokens },
					h("input", {
						className: "tr_input", type: "number", min: 0, step: 1000, value: draft.maxTokens,
						onChange: (e) => patch({ maxTokens: Number(e.target.value) || 0 })
					}))) : null,
				field("兜底角色", h(Tip, { text: HELP.fallback },
					h("select", {
						className: "tr_select", value: String(draft.fallback ?? ""),
						onChange: (e) => patch({ fallback: e.target.value })
					}, [h("option", { key: "", value: "" }, "— 按全局兜底链 —"),
						...Object.keys(roles).filter((otherId) => otherId !== editing).map((otherId) => h("option", { key: otherId, value: otherId }, otherId + "（" + String(roles[otherId]?.name ?? "") + "）"))]))),
				field("描述", h(Tip, { text: HELP.description },
					h("textarea", {
						className: "tr_area", value: draft.description,
						placeholder: "主 agent 分配任务时会读它，如「视觉能力不行」「价格低，执行速度快」",
						onChange: (e) => patch({ description: e.target.value })
					}))),
				field("能力权重", h(Tip, { text: HELP.tags },
					h("div", { className: "tr_tags" },
						DIMENSIONS.map((dim) => h("div", { className: "tr_tag", key: dim },
							h("span", null, LABELS[dim]),
							h("input", {
								type: "range", min: 0, max: 5, step: 1, value: Number(draft.tags?.[dim] ?? 0),
								onChange: (e) => patch({ tags: { ...(draft.tags ?? {}), [dim]: Number(e.target.value) } })
							}),
							h("span", null, String(Number(draft.tags?.[dim] ?? 0)))
						))
					))),
				isDraftNew ? h("div", { className: "tr_prompt_row" },
					field("角色提示词", h("textarea", {
						className: "tr_area tr_prompt_area", value: draft.prompt,
						ref: (el) => { promptAreaRefs.current["new"] = el; },
						placeholder: "spawn 该角色时作为系统提示词/任务边界使用",
						onChange: (e) => patch({ prompt: e.target.value }),
						onDoubleClick: (e) => toggleTraitMenu("new", e.currentTarget.getBoundingClientRect())
					})),
					h(Tip, { text: HELP.insertTrait },
						h("span", { className: "tr_dim" }, "双击提示词框插入词条"))
				) : null,
				h("div", { className: "tr_foot" },
					h(Tip, { text: HELP.save },
						h("button", { className: "tr_btn primary", disabled: saving, onClick: () => void save() },
							saving ? "保存中…" : "保存")),
					h(Tip, { text: HELP.cancel },
						h("button", { className: "tr_btn", disabled: saving, onClick: () => { setEditing(null); setDraft(null); setError(null); } },
							"取消"))
				)
			);

			const filteredEntries = filterRoles(roles, query);
			const rolesEmpty = Object.keys(roles).length === 0;
			const cards = filteredEntries.map(([id, role]) => {
				const tags = tagsOf(role);
				const menuHere = menu !== null && menu.id === id;
				const inlineName = inline !== null && inline.id === id && inline.field === "name";
				const inlineDesc = inline !== null && inline.id === id && inline.field === "description";
				const isExpanded = expanded[id] === true;
				const flashHere = flash !== null && flash.key.startsWith(id + ":") ? flash.key.slice(id.length + 1) : null;
				const roleKind = role.kind === "tool" ? "tool" : "agent";
				const keys = allowedKeys(roleKind);
				// 只数该卡类型允许的键（工具卡只算本地键；legacy cakewalk/matlab 不计入 N/M）。
				const toolCount = isTrim(role) ? keys.filter((k) => role.tools[k] === true).length : 0;
				const mcpServerName = String(role.mcp?.serverName ?? "");
				const mcpMissing = roleKind === "tool" && mcpServerName !== "" && mcp.loading === false && mcp.error === null && !mcp.servers.some((s) => String(s?.serverName ?? "") === mcpServerName);
				const lifecycleLabels = { once: "单任务", warm: "可复用", keep: "常驻" };
				return h("article", { className: "tr_card" + (role.enabled === false ? " off" : ""), key: id },
					h("div", { className: "tr_card_top" },
						inlineName
							? h("input", {
								className: "tr_inline", value: inline.value, autoFocus: true,
								"aria-label": "角色名",
								onChange: (e) => setInline((p) => (p ? { ...p, value: e.target.value } : p)),
								onKeyDown: (e) => {
									if (e.key === "Enter") void commitInline();
									else if (e.key === "Escape") setInline(null);
								},
								onBlur: () => void commitInline()
							})
							: h(Tip, { text: HELP.nameEdit },
								h("span", {
									className: "tr_name tr_editable",
									onDoubleClick: readOnly ? void 0 : () => setInline({ id, field: "name", value: String(role.name ?? id) })
								}, role.name ?? id)),
						h("code", { className: "tr_id" }, id),
						h(Tip, { text: HELP.enable },
							h("button", { className: "tr_badge", type: "button", disabled: readOnly, onClick: async () => { if (await commitRole(id, { enabled: role.enabled === false })) flashSaved(id, "enabled"); } }, role.enabled === false ? "停用" : "启用")),
						h(Tip, { text: HELP.toolsBadge },
							h("button", { className: "tr_badge", type: "button", disabled: readOnly, "aria-expanded": String(toolsOpen[id] === true), onClick: () => toggleTools(id) }, isTrim(role) ? "工具 " + toolCount + "/" + keys.length : "工具 继承")),
						flashHere === "name" || flashHere === "enabled" || flashHere === "tools" ? h("span", { className: "tr_flash" }, "已保存") : null
					),
					roleKind === "tool" || role.sample === true || (role.lifecycle !== void 0 && lifecycleLabels[role.lifecycle] !== void 0)
						? h("div", { className: "tr_chips tr_card_meta" },
							roleKind === "tool"
								? h(Tip, { text: HELP.kindBadge }, h("span", { className: "tr_kind tool" }, "工具子代理"))
								: null,
							roleKind === "tool" && mcpServerName !== ""
								? h("span", { className: "tr_chip tr_mcp" }, "MCP " + mcpServerName)
								: null,
							mcpMissing
								? h(Tip, { text: HELP.mcpWarning }, h("span", { className: "tr_chip warn" }, "未检测到该 MCP"))
								: null,
							role.lifecycle !== void 0 && lifecycleLabels[role.lifecycle] !== void 0
								? h("span", { className: "tr_chip" }, lifecycleLabels[role.lifecycle])
								: null,
							role.sample === true
								? h(Tip, { text: HELP.sampleBadge }, h("span", { className: "tr_chip sample" }, "示例"))
								: null
						)
						: null,
					h("div", { className: "tr_picks" },
						h(Tip, { text: HELP.modelPicker },
							h("button", {
								className: "tr_pick_btn", type: "button", disabled: readOnly,
								"aria-expanded": String(menuHere && menu.kind === "model"),
								onClick: (e) => openMenu(id, "model", e)
							}, (role.provider || "?") + "/" + (role.model || "?"), h("span", { className: "tr_caret" }, "▾"))),
						h(Tip, { text: HELP.effortPicker },
							h("button", {
								className: "tr_pick_btn", type: "button", disabled: readOnly,
								"aria-expanded": String(menuHere && menu.kind === "effort"),
								onClick: (e) => openMenu(id, "effort", e)
							}, role.reasoningEffort || "默认强度", h("span", { className: "tr_caret" }, "▾"))),
						role.maxTokens > 0 ? h("span", { className: "tr_dim" }, role.maxTokens + " tok") : null,
						flashHere === "model" || flashHere === "effort" ? h("span", { className: "tr_flash" }, "已保存") : null
					),
					role.fallback ? h("div", { className: "tr_dim" }, "兜底 → " + role.fallback) : null,
					inlineDesc
						? h("textarea", {
							className: "tr_inline", value: inline.value, autoFocus: true, rows: 3,
							"aria-label": "角色简介",
							onChange: (e) => setInline((p) => (p ? { ...p, value: e.target.value } : p)),
							onKeyDown: (e) => {
								if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void commitInline();
								else if (e.key === "Escape") setInline(null);
							},
							onBlur: () => void commitInline()
						})
						: h(Tip, { text: HELP.descEdit },
							h("p", {
								className: "tr_desc tr_editable",
								onDoubleClick: readOnly ? void 0 : () => setInline({ id, field: "description", value: String(role.description ?? "") })
							}, role.description || "（双击添加简介：主 agent 分配任务时会读它）")),
					h("div", { className: "tr_prompt_row" },
						h(Tip, { text: HELP.promptToggle },
							h("button", {
								className: "tr_pick_btn", type: "button",
								"aria-expanded": String(isExpanded),
								onClick: () => toggleExpanded(id)
							}, "子代理系统提示词", h("span", { className: "tr_caret" }, "▾"))),
						h(Tip, { text: HELP.insertTrait },
							h("span", { className: "tr_dim" }, "双击提示词框插入词条")),
						flashHere === "prompt" ? h("span", { className: "tr_flash" }, "已保存") : null
					),
					h("div", { className: "tr_expand" + (isExpanded ? " open" : "") },
						h("div", { className: "tr_expand_inner" },
							h("div", { className: "tr_prompt" },
							h("textarea", {
								className: "tr_area tr_prompt_area",
								value: promptDrafts[id]?.value ?? String(role.prompt ?? ""),
								ref: (el) => { promptAreaRefs.current[id] = el; },
								placeholder: "spawn 该角色时作为系统提示词/任务边界使用；失焦提交；双击展开词条库",
								disabled: readOnly,
								onDoubleClick: (e) => toggleTraitMenu(id, e.currentTarget.getBoundingClientRect()),
								onChange: (e) => setPromptDrafts((cur) => ({ ...cur, [id]: { value: e.target.value, dirty: true } })),
								onFocus: () => { promptFocusRef.current[id] = true; },
								onBlur: (e) => {
									promptFocusRef.current[id] = false;
									const value = String(e.target.value);
									const external = String(roles[id]?.prompt ?? "");
									if (value !== external) {
										void commitRole(id, { prompt: value }).then((ok) => {
											if (ok) flashSaved(id, "prompt");
											// 提交在途时用户可能已插入词条/继续编辑：草稿值变了就保留新草稿，不用旧值覆盖。
											setPromptDrafts((cur) => {
												const d = cur[id];
												if (d === undefined || d.value !== value || d.dirty !== true) return cur;
												return ok
													? { ...cur, [id]: { value, dirty: false } }
													: (() => { const next = { ...cur }; delete next[id]; return next; })();
											});
										});
									} else {
										setPromptDrafts((cur) => { const next = { ...cur }; delete next[id]; return next; });
									}
								}
							})
						)
					)
				),
					toolsOpen[id] === true ? h("div", { className: "tr_tools" },
						h("p", { className: "tr_tools_note" }, roleKind === "tool"
							? "工具曝露：spawn 该工具子代理时只曝露勾选的本地工具；MCP 工具由卡片选择的 MCP 服务器挂载，不在这里。"
							: "工具曝露：spawn 该子代理时只曝露勾选的工具（省每轮工具 schema token）；没有勾选项时继承父会话的工具。"),
						roleKind === "tool" ? null : h("label", { className: "tr_toolrow" },
							h(Tip, { text: HELP.toolsInherit },
								h("input", { type: "checkbox", disabled: readOnly, checked: !isTrim(role), onChange: () => { void setTools(id, null).then((ok) => { if (ok) flashSaved(id, "tools"); }); } })),
							"继承父会话全工具面（不裁剪）"
						),
						h("div", { className: "tr_toolgrid" }, keys.map((key) =>
							h("label", { className: "tr_toolrow", key },
								h(Tip, { text: HELP.toolToggle },
									h("input", { type: "checkbox", disabled: readOnly, checked: isTrim(role) ? role.tools[key] === true : true, onChange: () => toggleTool(id, key) })),
								TOOL_LABELS[key]
							)
						))
					) : null,
					tags.length > 0
						? h("div", { className: "tr_chips" }, tags.map((t) => h("span", { className: "tr_chip", key: t.dim }, LABELS[t.dim] + " " + t.v)))
						: h("span", { className: "tr_dim" }, "未标注能力维度"),
					h("div", { className: "tr_actions" },
						h(Tip, { text: HELP.advanced },
							h("button", { className: "tr_btn", onClick: () => startEdit(id) }, "高级")),
						h(Tip, { text: HELP.delete },
							h("button", { className: "tr_btn danger", onClick: () => void remove(id) }, "删除"))
					)
				);
			});

			const menuRole = menu !== null ? roles[menu.id] : void 0;
			const menuData = menu === null || menuRole === void 0 ? null
				: menu.kind === "model" ? modelMenuData(catalog, menuRole)
				: effortMenuData(catalog, menuRole);

			return h("section", { className: "tr_root" },
				h("div", { className: "tr_head" },
					h("h3", { className: "tr_title" }, "团队角色卡"),
					h("span", { className: "tr_dim" }, filteredEntries.length + " 张角色卡"),
					h("div", { className: "tr_search" },
						h("input", {
							className: "tr_search_input",
							type: "search",
							value: query,
							placeholder: "搜索角色卡（名称 / ID / 描述 / 标签 / MCP / skills）",
							"aria-label": "搜索角色卡",
							onChange: (e) => setQuery(e.target.value)
						}),
						query !== ""
							? h("button", {
								className: "tr_btn tr_search_clear",
								type: "button",
								"aria-label": "清除搜索",
								onClick: () => setQuery("")
							}, "清除")
							: null
					),
					h("span", { className: "tr_dim" }, "开关按会话：输入框右侧「团队」，默认关闭"),
					h("div", { className: "tr_spacer" },
						h("span", { className: "tr_dim" },
							catalogError !== null
								? "模型目录不可用：" + catalogError
								: catalog === null ? "模型目录加载中…" : catalog.providers.length + " 提供商 / " +
									Object.values(catalog.models).reduce((n, list) => n + list.length, 0) + " 模型"),
						h(Tip, { text: HELP.settingsToggle },
						h("button", {
							className: "tr_btn", type: "button",
							"aria-expanded": String(settingsOpen),
							onClick: () => setSettingsOpen((v) => !v)
						}, "团队设置", h("span", { className: "tr_caret" }, "▾"))),
						h(Tip, { text: HELP.restoreSamples },
							h("button", { className: "tr_btn", onClick: () => void restoreSamples() }, "恢复示例卡")),
						h(Tip, { text: HELP.newCard },
							h("button", { className: "tr_btn", onClick: () => { setEditing(null); setDraft(null); startNew(); } }, "＋ 新建角色"))
					)
				),
				settingsOpen
					? h(TeamSettingsPanel, { scope, value, readOnly, setError })
					: null,
				h("p", { className: "tr_dim" }, "描述会随卡片交给主 agent；能力权重用于按任务打分选人（主 agent 调 team_role action=suggest）。"),
				error !== null ? h("p", { className: "tr_msg err", role: "alert" }, error) : null,
				notice !== null ? h("p", { className: "tr_msg ok", role: "status" }, notice) : null,
				cards.length === 0 && editing === null
					? rolesEmpty
						? h("div", { className: "tr_empty" }, "角色库为空。点右上角「＋ 新建角色」开始；种子角色可参考 teams/README.md。")
						: h("div", { className: "tr_empty" }, "无匹配角色卡")
					: h("div", { className: "tr_grid" }, cards),
				editor,
				menu !== null && menuData !== null
					? h(PickerMenu, {
						rect: menu.rect,
						entries: menuData.entries,
						selectedKey: menuData.selectedKey,
						customEntry: menuData.customEntry,
						onPick: pickFromMenu,
						onClose: () => setMenu(null),
						searchPlaceholder: menu.kind === "model" ? "过滤模型…" : "过滤思考强度…",
						emptyNote: menu.kind === "model" ? "目录里没有匹配的模型" : "没有匹配的强度档位"
					})
					: null,
				traitMenu !== null && traits.list.length > 0
					? h(PickerMenu, {
						rect: traitMenu.rect,
						entries: traitMenuData(),
						selectedKey: null,
						customEntry: null,
						onPick: pickTrait,
						onClose: () => setTraitMenu(null),
						searchPlaceholder: "过滤词条…",
						emptyNote: "没有匹配的词条"
					})
					: null
			);
		}

		const MODE_ROUTE = "/dsh-subagent-rolematrix/mode";
// useSyncExternalStore 的 getSnapshot 必须返回稳定引用，否则会无限重渲染。
const EMPTY_SNAPSHOT = { value: {} };

		/** 输入框右侧的「团队」开关：作用域是本会话（inject 的第一个实参由框架解析）。 */
		function TeamModeChip(props) {
			// 会话作用域 slot：框架把本会话 id 作为第一个实参交给 inject，再原样塞进 props。
			const sessionId = typeof props?.sessionId === "string" ? props.sessionId : "";
			const scope = props?.scope;
			installCss();
			const subscribe = React.useCallback((cb) => (scope === void 0 ? () => void 0 : scope.subscribe(cb)), [scope]);
			const read = React.useCallback(() => scope?.getSnapshot() ?? EMPTY_SNAPSHOT, [scope]);
			const snap = React.useSyncExternalStore(subscribe, read, read);
			const [on, setOn] = React.useState(false);
			const [busy, setBusy] = React.useState(false);
			const [failed, setFailed] = React.useState(false);

			// 开关存在宿主侧的 per-session 文件里，客户端只能经同源 HTTP 读写。
			// 所有 hook 都在任何提前 return 之前无条件调用（React hooks 顺序必须稳定）。
			React.useEffect(() => {
				if (sessionId === "" || scope === void 0) return void 0;
				let alive = true;
				setFailed(false);
				fetch(MODE_ROUTE + "?sessionId=" + encodeURIComponent(sessionId), { headers: { accept: "application/json" } })
					.then((reply) => reply.json())
					.then((value) => {
						if (alive && value?.ok !== false) setOn(value?.enabled === true);
					})
					.catch(() => {
						if (alive) setFailed(true);
					});
				return () => {
					alive = false;
				};
			}, [sessionId, scope]);

			// hooks 之后才允许提前 return（scope 缺失时不渲染开关）。
			if (scope === void 0) return null;

			const value = snap?.value ?? {};
			const count = Object.entries(value.roles ?? {}).filter(([, role]) => role?.enabled !== false).length;
			const toggle = () => {
				if (busy || sessionId === "") return;
				const next = !on;
				setBusy(true);
				setOn(next); // 乐观更新；失败回滚
				fetch(MODE_ROUTE, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ sessionId, enabled: next })
				})
					.then((reply) => reply.json())
					.then((result) => {
						if (result?.ok === false) throw new Error(result.error ?? "写入被拒绝");
						setFailed(false);
					})
					.catch(() => {
						setOn(!next);
						setFailed(true);
					})
					.finally(() => setBusy(false));
			};
			const hint = (sessionId === ""
				? "本会话 id 未知，开关不可用。"
				: "本会话团队模式：" + (on ? "开" : "关") + " · " + count + " 个角色可用（点击" + (on ? "关闭" : "开启") + "，只影响本对话）。")
				+ " " + HELP.modeChip + (failed ? " · 状态读取失败" : "");
			return h(Tip, { text: hint },
				h("button", {
					type: "button",
					className: "tr_mode" + (on ? " on" : ""),
					"aria-pressed": on,
					role: "switch",
					disabled: busy || sessionId === "",
					onClick: toggle
				},
					h("span", { className: "tr_mode_dot" }),
					h("span", null, "团队"),
					h("span", { className: "tr_mode_count" }, String(count))
				));
		}

		function apply(ctx) {
			hostCtx = ctx;
			installCss();
			const mount = (scope) => {
				let disposeEntry = null;
				let disposeChip = null;
				let disposed = false;
				const register = () => {
					if (disposed) return;
					try {
						disposeEntry?.();
					} catch {
						/* ignore */
					}
					disposeEntry = ctx.slots.register(
						{
							name: "settings.section",
							id: NS,
							order: 36,
							label: "团队角色",
							inject: () => ({ scope })
						},
						RolesSection
					);
				};
				const registerChip = () => {
					if (disposed) return;
					try {
						disposeChip?.();
					} catch {
						/* ignore */
					}
					disposeChip = ctx.slots.register(
						{
							name: "conversation.input.right",
							id: NS + "-mode",
							order: 1,
							inject: (sessionId) => ({ scope, sessionId })
						},
						TeamModeChip
					);
				};
				const disposeInjection = ctx.slots.inject("settings.section", register);
				const disposeChipInjection = ctx.slots.inject("conversation.input.right", registerChip);
				return () => {
					disposed = true;
					try {
						disposeInjection?.();
					} catch {
						/* ignore */
					}
					try {
						disposeChipInjection?.();
					} catch {
						/* ignore */
					}
					try {
						disposeEntry?.();
					} catch {
						/* ignore */
					}
					try {
						disposeChip?.();
					} catch {
						/* ignore */
					}
				};
			};

			let watcher = null;
			let timer;
			let attempts = 0;
			const attach = () => {
				if (watcher !== null) return;
				const configForms = softService(ctx, "configForms");
				if (configForms === void 0 || typeof configForms.get !== "function") return;
				const scope = configForms.get(NS);
				// Official API: keep the section registered only while the Host serves
				// this namespace (a non-volatile or absent entry shows no trace of us).
				watcher = typeof configForms.whileServed === "function"
					? configForms.whileServed([NS], () => mount(scope))
					: mount(scope);
				clearInterval(timer);
				timer = void 0;
			};
			attach();
			if (watcher === null) {
				timer = setInterval(() => {
					attempts += 1;
					attach();
					if (watcher === null && attempts >= 75) {
						clearInterval(timer);
						timer = void 0;
						console.info("[team-roles] configForms 服务未就绪（30s 后放弃）；设置页未注册，其余功能不受影响。");
					}
				}, 400);
			}
			return () => {
				clearInterval(timer);
				try {
					watcher?.();
				} catch {
					/* ignore */
				}
			};
		}

		function softService(ctx, name) {
			try {
				if (typeof ctx?.get === "function") return ctx.get(name);
			} catch {
				/* ignore */
			}
			return void 0;
		}

		exports.apply = apply;
		exports.inject = ["slots", "configForms", "remote", "remote:models", "remote:session"];
		exports.RolesSection = RolesSection;
		exports.TeamSettingsPanel = TeamSettingsPanel;
		exports.insertTraitText = insertTraitText;
		console.info("[team-roles] factory ready");
		return module.exports;
	}
});
