/**
 * UI spec v1 — static checks on lib/client.js (no browser, no deps, <2s).
 * Reads the bundle source and asserts the contract literals from
 * current spec: local-only TOOL_KEYS subset (no tool-card / MCP worker UI), Tip/HELP,
 * isTrim semantics, restoreSamples (agent cards only), Tip-wrapped controls (no leftover title=),
 * CSS classes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const client = readFileSync(join(root, "lib", "client.js"), "utf8");
const server = readFileSync(join(root, "lib", "index.js"), "utf8");

const parseKeys = (literal) =>
	literal.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter((s) => s !== "");

test("client TOOL_KEYS literal equals the local (non-MCP) server TOOL_KEYS", () => {
	const cm = client.match(/const TOOL_KEYS = \[([^\]]*)\]/);
	const sm = server.match(/export const TOOL_KEYS = Object\.freeze\(\[([\s\S]*?)\]\)/);
	assert.ok(cm !== null, "client TOOL_KEYS literal not found");
	assert.ok(sm !== null, "server TOOL_KEYS literal not found");
	// 工具卡与 MCP worker 已移除：客户端只保留本地工具开关，服务端 MCP 工具键不再下发到 UI。
	const remote = ["cakewalk", "matlab"];
	assert.deepEqual(parseKeys(cm[1]), parseKeys(sm[1]).filter((k) => !remote.includes(k)));
	assert.deepEqual(parseKeys(cm[1]), ["read", "readImage", "write", "edit", "applyPatch", "search", "pwsh", "bash"]);
});

test("tool-card helpers and cakewalk/matlab toggles are removed from the client", () => {
	for (const dead of ["LOCAL_TOOL_KEYS", "allowedKeys", "TOOL_DEFAULTS", "cakewalk", "matlab"]) {
		assert.equal(client.includes(dead), false, "removed helper/toggle still present: " + dead);
	}
});

test("isTrim treats any plain object (including {}) as trimmed", () => {
	const line = client.match(/const isTrim = \(\{ tools \}\) => ([^;]+);/);
	assert.ok(line !== null, "isTrim definition not found");
	assert.match(line[1], /tools !== null && typeof tools === "object" && !Array\.isArray\(tools\)/);
	assert.doesNotMatch(line[1], /\.some\(/, "isTrim must not require a true value");
});

test("Tip component + HELP dictionary present with every required key", () => {
	assert.match(client, /function Tip\(props\)/);
	assert.match(client, /tr_tip_wrap/);
	assert.match(client, /tr_tip_bubble/);
	assert.match(client, /role: "tooltip"/);
	assert.match(client, /350/, "hover delay ~350ms");
	const helpBlock = client.match(/const HELP = \{([\s\S]*?)\n\t\t\};/);
	assert.ok(helpBlock !== null, "HELP dictionary not found");
	const required = [
		"newCard", "restoreSamples", "enable", "toolsBadge", "modelPicker", "effortPicker",
		"promptToggle", "advanced", "delete", "save", "cancel", "description", "tags", "provider",
		"model", "effort", "costTier", "maxTokens", "fallback", "name", "nameEdit", "descEdit",
		"sampleBadge", "pickerClose", "toolsInherit", "toolToggle"
	];
	for (const key of required) {
		assert.ok(new RegExp("(^|[\\s{])" + key + ":").test(helpBlock[1]), "HELP missing key: " + key);
	}
	// 工具卡 / MCP worker 的 HELP 词条已随功能移除。
	for (const gone of ["kind", "mcpServer", "refreshMcp", "lifecycle", "skills", "kindBadge", "mcpWarning"]) {
		assert.equal(new RegExp("(^|[\\s{])" + gone + ":").test(helpBlock[1]), false, "removed HELP key still present: " + gone);
	}
});

test("package identity kept; MCP route, state and refresh removed", () => {
	// 更名契约（task-43）：ModuleLoader id / NS / cssId 都用新包名。
	assert.match(client, /id: "dsh-subagent-rolematrix"/);
	assert.match(client, /const NS = "dsh-subagent-rolematrix"/);
	assert.match(client, /const cssId = "dsh-subagent-rolematrix-css"/);
	for (const dead of ["MCP_ROUTE", "/mcp", "reloadMcp", "setMcp", "未检测到已安装的 MCP server", "正在检测已安装的 MCP 服务器"]) {
		assert.equal(client.includes(dead), false, "MCP UI/request still present: " + dead);
	}
});

test("tool-card editor fields and payload removed; agent save keeps tools + sample flags", () => {
	for (const dead of [
		"卡片类型", "普通角色", "工具子代理", "选择 MCP 服务器", "额外 skills", "team-mcp-worker",
		"单任务（空闲即可回收）", "可复用（槽位紧张时回收）", "常驻（不自动回收）",
		"工具子代理必须选择一个 MCP 服务器", "role.mcp = { serverName }", 'kind: "agent"', "role.lifecycle", "role.skills"
	]) {
		assert.equal(client.includes(dead), false, "removed tool-card UI/payload still present: " + dead);
	}
	// save payload：普通角色工具裁剪只存 TOOL_KEYS 的 true 键；sample / aestheticJudge 原样保留。
	assert.match(client, /existing\?\.sample === true\) role\.sample = true/);
	assert.match(client, /existing\?\.aestheticJudge === true\) role\.aestheticJudge = true/);
	assert.match(client, /if \(draft\.tools !== null && typeof draft\.tools === "object"\) \{[\s\S]{0,220}?for \(const key of TOOL_KEYS\) if \(draft\.tools\[key\] === true\) kept\[key\] = true;/);
	assert.match(client, /const startEdit = \(id\) => \{[\s\S]{0,900}?tools: isTrim\(role\) \? \{ \.\.\.role\.tools \} : null/);
	assert.doesNotMatch(client, /kind === "tool"|roleKind|draftKind/);
});

test("restoreSamples builds only the two agent sample cards, never overwrites", () => {
	assert.match(client, /const restoreSamples = async \(\)/);
	assert.match(client, /恢复示例卡/);
	assert.match(client, /example-executor/);
	assert.match(client, /example-reviewer/);
	assert.equal(client.includes("example-tool-"), false, "tool sample cards must be gone");
	assert.equal(client.includes("示例·工具子代理"), false, "tool sample card label must be gone");
	assert.match(client, /示例·执行者/);
	assert.match(client, /示例·评审者/);
	assert.match(client, /模型目录加载中/);
	assert.match(client, /示例卡已存在/);
	assert.match(client, /已恢复 " \+ added \+ " 张示例卡/);
	// 只补缺失 id：两个示例块都在 existence guard 里，且不再遍历 MCP servers。
	assert.match(client, /if \(next\["example-executor"\] === void 0\)/);
	assert.match(client, /if \(next\["example-reviewer"\] === void 0\)/);
	assert.equal(client.includes("mcp.servers"), false, "restoreSamples must not scan MCP servers");
});

test("no leftover title attributes on controls (Tip wrappers instead)", () => {
	assert.doesNotMatch(client, /(^|[\s{,])title:/, "found a leftover title: prop");
	assert.ok(client.includes("h(Tip, { text: HELP."), "Tip wrappers not used");
});

test("CSS classes appended for tooltip / sample chip; removed MCP/kind classes are gone", () => {
	for (const cls of [".tr_tip_wrap", ".tr_tip_bubble", ".tr_chip.sample", ".tr_tools", ".tr_toolgrid"]) {
		assert.ok(client.includes('"' + cls + "{") || client.includes(cls), "missing CSS for " + cls);
	}
	for (const dead of [".tr_kind", ".tr_mcp", ".tr_chip.warn", ".tr_hint", ".tr_mcp_row"]) {
		assert.equal(client.includes(dead), false, "removed CSS class still present: " + dead);
	}
	assert.match(client, /max-width:280px/);
});

test("repair r1: card meta row, wrapping header and TOOL_KEYS-scoped tool count", () => {
	assert.match(client, /const toolCount = isTrim\(role\) \? TOOL_KEYS\.filter\(\(k\) => role\.tools\[k\] === true\)\.length : 0;/);
	assert.doesNotMatch(client, /Object\.values\(role\.tools\)\.filter/, "tool count must not count arbitrary legacy keys");
	assert.match(client, /tr_card_top\{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap\}/);
	assert.match(client, /\.tr_name\{[^}]*flex:1 1 auto;min-width:110px/);
	assert.match(client, /className: "tr_chips tr_card_meta"/);
	assert.match(client, /tr_card_meta[\s\S]{0,260}tr_chip sample/);
	assert.doesNotMatch(client, /tr_kind|tr_mcp|tr_chip warn/, "kind/MCP chips must be removed");
	assert.match(client, /\.tr_card_meta\{/);
});

test("repair r1: Tip measures the bubble and clamps inside the viewport", () => {
	assert.match(client, /React\.useLayoutEffect\(\(\) => \{/);
	assert.match(client, /bubble\.offsetHeight/);
	assert.match(client, /bubble\.offsetWidth/);
	assert.match(client, /Math\.min\(vh - bh - 8, r\.bottom \+ 6\)/);
	assert.doesNotMatch(client, /rect\.top > 90/, "fixed top threshold must be gone");
	assert.match(client, /\.tr_tip_bubble\{[^}]*box-sizing:border-box/);
});

test("team switch comes from native collaboration UI; plugin mounts no chip and HELP keys stay wired", () => {
	assert.equal(client.includes("function TeamModeChip"), false, "legacy TeamModeChip must be removed");
	assert.equal(client.includes("conversation.input.right"), false, "plugin must not register a duplicate team toggle slot");
	assert.match(client, /HELP\.pickerClose/);
	assert.match(client, /h\(Tip, \{ text: HELP\.pickerClose \}/);
	assert.match(client, /tr_menu_head/);
	assert.match(client, /tr_menu_close/);
});

/* ---------------- UI spec v2 (task-7) ---------------- */

test("v2: Tip bubble renders through react-dom createPortal into document.body", () => {
	assert.match(client, /reactDom = require\("react-dom"\)/, "react-dom is required for the portal");
	const tipStart = client.indexOf("function Tip(props)");
	const tipEnd = client.indexOf("let hostCtx", tipStart);
	const tip = client.slice(tipStart, tipEnd);
	assert.match(tip, /reactDom\?\.createPortal != null/, "Tip guards createPortal availability");
	assert.match(tip, /reactDom\.createPortal\(bubble, document\.body\)/, "bubble is portaled to document.body");
	// 回退路径仍在（react-dom 缺失时内联渲染），且 wrapper 仍带 wrapRef 供定位测量。
	assert.match(tip, /props\.children, bubble/, "wrapper still renders children + bubble fallback");
	assert.match(tip, /wrapRef/, "wrapper ref kept for measurement");
});

test("v2: team settings panel fields + scope.set writes + Tip coverage", () => {
	assert.match(client, /function TeamSettingsPanel\(props\)/);
	assert.match(client, /exports\.TeamSettingsPanel = TeamSettingsPanel/);
	for (const needle of [
		"提示词档位",
		"覆盖 protocol", "覆盖 entry", "精简（默认）", "标准（旧全文）", "极简", "自定义"
	]) {
		assert.ok(client.includes(needle), "settings panel missing label: " + needle);
	}
	// 全部经 scope.set 落盘（成员上限/两个分钟数/开关/档位/overrides）。
	assert.match(client, /const commit = async \(key, val\)[\s\S]{0,120}scope\.set\(key, val\)/);
	for (const key of ["promptProfile", "promptOverrides"]) {
		assert.ok(client.includes('"' + key + '"'), "settings panel never writes key: " + key);
	}
	for (const dead of ["maxMembers", "autoPrune", "autoPruneIdleMinutes", "autoPruneIntervalMinutes", "成员上限", "挂机阈值", "检查间隔"]) {
		assert.equal(client.includes(dead), false, "legacy team limit control must be gone: " + dead);
	}
	// custom 档位才显示覆盖文本框；离开 custom 清理残留覆盖。
	assert.match(client, /profile === "custom"\s*\?\s*h\("div"/);
	assert.match(client, /id !== "custom"[\s\S]{0,400}delete next\.protocol/);
	// 每个设置控件都包了 Tip。
	const panelStart = client.indexOf("function TeamSettingsPanel");
	const panelEnd = client.indexOf("function RolesSection", panelStart);
	const panel = client.slice(panelStart, panelEnd);
	assert.equal((panel.match(/h\(Tip, \{ text: HELP\./g) ?? []).length >= 3, true, "settings controls must be Tip-wrapped");
	// 面板挂进 RolesSection，带展开开关。
	assert.match(client, /h\(TeamSettingsPanel, \{ scope, value, readOnly, setError \}\)/);
	assert.match(client, /团队设置/);
	assert.match(client, /settingsOpen/);
	assert.equal(client.includes("commitNumber"), false, "legacy clamp controls removed");
});

test("v2: trait library fetch + dropdown insert wired (free text kept)", () => {
	assert.match(client, /const TRAITS_ROUTE = "\/dsh-subagent-rolematrix\/traits"/);
	assert.match(client, /fetch\(TRAITS_ROUTE, \{ headers: \{ accept: "application\/json" \} \}\)/);
	// 后端有效 traits 覆盖内嵌库。
	assert.match(client, /Array\.isArray\(value\?\.groups\) \? value\.groups : FALLBACK_GROUPS\.slice\(\), list: value\.traits/);
	assert.match(client, /toggleTraitMenu/);
	assert.match(client, /onPick: pickTrait/);
	assert.match(client, /searchPlaceholder: "过滤词条…"/);
	// 插入后不自动保存：只改 DOM 值 + input 事件，提交仍走既有 onBlur/onChange。
	assert.match(client, /el\.dispatchEvent\(new Event\("input", \{ bubbles: true \}\)\)/);
	assert.doesNotMatch(client, /pickTrait[\s\S]{0,600}commitRole\(/, "trait pick must not commit by itself");
	// Esc / 外点关闭下拉。
	assert.match(client, /if \(e\.key === "Escape"\) setTraitMenu\(null\)/);
	assert.match(client, /inside\(e\.target, "\.tr_prompt_area"\)/);
	// 自由文本保留：已有卡提示词为受控本地草稿（r1 修复），新建编辑器仍受控 draft.prompt。
	assert.match(client, /value: promptDrafts\[id\]\?\.value \?\? String\(role\.prompt \?\? ""\)/);
	assert.match(client, /value: draft\.prompt/);
});

/* ---------------- UI v3 (task-12) ---------------- */

/** 把 JS 对象数组字面量（无引号键）转成 JSON 后解析，用于整对象比对。 */
const parseObjectArray = (block) => JSON.parse("[" + block.replace(/([{,]\s*)(id|group|label|description|text|appliesTo)\s*:/g, '$1"$2":') + "]");

test("v3: embedded trait fallback mirrors lib/traits.mjs TRAIT_LIBRARY (no drift)", () => {
	const traits = readFileSync(join(root, "lib", "traits.mjs"), "utf8");
	const fbBlock = client.match(/const FALLBACK_TRAITS = Object\.freeze\(\[([\s\S]*?)\n\t\t\]\);/);
	assert.ok(fbBlock !== null, "FALLBACK_TRAITS literal not found");
	const serverBlock = traits.match(/export const TRAIT_LIBRARY = Object\.freeze\(\[([\s\S]*?)\n\]\);/);
	assert.ok(serverBlock !== null, "TRAIT_LIBRARY literal not found");
	const fb = parseObjectArray(fbBlock[1]);
	const server = parseObjectArray(serverBlock[1]);
	assert.equal(fb.length, 22, "embedded fallback must carry 22 traits");
	assert.equal(server.length, 22, "lib/traits.mjs must carry 22 traits");
	// 整对象 deepEqual：id/group/label/description/text/appliesTo 逐条一致（不仅 id 集合）。
	assert.deepEqual(fb, server, "embedded fallback drifted from lib/traits.mjs TRAIT_LIBRARY");
	// 分组顺序一致。
	const fbGroups = client.match(/const FALLBACK_GROUPS = Object\.freeze\(\[([^\]]*)\]\)/);
	assert.ok(fbGroups !== null, "FALLBACK_GROUPS literal not found");
	assert.deepEqual(parseKeys(fbGroups[1]), ["定位", "工作纪律", "验收", "汇报", "协作", "工具"]);
	const serverGroups = traits.match(/export const TRAIT_GROUPS = Object\.freeze\(\[([^\]]*)\]\)/);
	assert.ok(serverGroups !== null, "TRAIT_GROUPS literal not found");
	assert.deepEqual(parseKeys(serverGroups[1]), ["定位", "工作纪律", "验收", "汇报", "协作", "工具"]);
});

test("v3: late commit resolve keeps a newer prompt draft instead of overwriting it (SEV3)", () => {
	// onBlur 提交在途时双击插入词条会改草稿；commitRole resolve 写回前必须校验草稿仍是本次提交值。
	const commitAt = client.indexOf("void commitRole(id, { prompt: value }).then((ok) =>");
	assert.ok(commitAt > 0, "prompt commit not found");
	const commitBlock = client.slice(commitAt, commitAt + 800);
	assert.match(commitBlock, /d\.value !== value \|\| d\.dirty !== true/, "must guard against a newer draft");
	assert.match(commitBlock, /return cur;/, "must keep the newer draft untouched");
	// 守卫在写回 { value, dirty: false } 之前。
	assert.ok(commitBlock.indexOf("return cur;") < commitBlock.indexOf("dirty: false"), "guard must precede the write-back");
});

test("v3: double-click on prompt textarea opens the trait dropdown; no insert button remains", () => {
	// 新建卡与已有卡两个提示词 textarea 都带 onDoubleClick + tr_prompt_area。
	assert.equal((client.match(/onDoubleClick: \(e\) => toggleTraitMenu\(/g) ?? []).length, 2, "both prompt textareas need onDoubleClick");
	assert.equal((client.match(/tr_area tr_prompt_area/g) ?? []).length, 2, "both prompt textareas need tr_prompt_area class");
	// 不再有独立插入按钮。
	assert.doesNotMatch(client, /tr_trait_btn/, "insert-trait button class must be gone");
	assert.doesNotMatch(client, />"插入词条", h\("span"/, "insert-trait button label must be gone");
	// 提示文案仍在（Tip + 小字）。
	assert.equal((client.match(/双击提示词框插入词条/g) ?? []).length >= 2, true, "double-click hint missing");
	assert.match(client, /h\(Tip, \{ text: HELP\.insertTrait \}/);
	// toggleTraitMenu 直接收 rect（锚定 textarea）。
	assert.match(client, /const toggleTraitMenu = \(id, rect\) =>/);
});

test("v3: /traits failure falls back to the embedded library silently", () => {
	assert.doesNotMatch(client, /词条库读取失败/, "no visible trait-load error anymore");
	// 初始 state 即内嵌回退库。
	assert.match(client, /React\.useState\(\{ loading: true, groups: FALLBACK_GROUPS\.slice\(\), list: FALLBACK_TRAITS\.slice\(\) \}\)/);
	// 失败路径：console.warn + 静默保留回退，不 setError。
	const fetchAt = client.indexOf("// 词条库：挂载即拉一次");
	const fetchBlock = client.slice(fetchAt, fetchAt + 1400);
	assert.match(fetchBlock, /console\.warn\("\[team-roles\] \/traits 请求失败，使用内嵌词条库回退"\)/);
	assert.match(fetchBlock, /keepFallback\(\)/);
	assert.match(fetchBlock, /setTraits\(\{ loading: false, groups: FALLBACK_GROUPS\.slice\(\), list: FALLBACK_TRAITS\.slice\(\) \}\)/);
	assert.doesNotMatch(fetchBlock, /setError\(/, "trait fetch failure must not surface an error");
});

test("v3: installCss refreshes a stale style tag instead of bailing out", () => {
	const cssAt = client.indexOf("function installCss()");
	const cssBlock = client.slice(cssAt, client.indexOf("function slug", cssAt));
	assert.ok(cssAt > 0, "installCss not found");
	// 新 cssId + 两个旧包名标签（dsh-team-roles-css / dsh-subgant-rolematrix-css）都要被复用迁移。
	assert.match(cssBlock, /const existing = document\.querySelector\("style\[data-plugin-css='" \+ cssId \+ "'\],style\[data-plugin-css='dsh-team-roles-css'\],style\[data-plugin-css='dsh-subgant-rolematrix-css'\]"\)/);
	// 旧 id 只出现在清理选择器里，不再作为新标签 id。
	assert.equal((client.match(/dsh-subgant-rolematrix-css/g) ?? []).length, 1, "old css id must only remain in the cleanup selector");
	assert.match(cssBlock, /if \(existing\.textContent !== css\) existing\.textContent = css;/, "stale tag content is refreshed");
	// 旧「存在即 return」的 bail-out 不再位于 content 更新之前。
	const bailAt = cssBlock.indexOf("cssInstalled = true;\n\t\t\t\treturn;");
	const updAt = cssBlock.indexOf("existing.textContent = css");
	assert.ok(updAt > 0 && (bailAt < 0 || bailAt > updAt), "existing-tag path must update content before returning");
});

test("v3: Tip bubble carries inline position:fixed/z-index (survives missing CSS)", () => {
	const tipStart = client.indexOf("function Tip(props)");
	const tipEnd = client.indexOf("let hostCtx", tipStart);
	const tip = client.slice(tipStart, tipEnd);
	assert.match(tip, /position: "fixed"/, "bubble must inline position:fixed");
	assert.match(tip, /zIndex: 3000/, "bubble must inline a high z-index");
	assert.match(tip, /boxSizing: "border-box"/);
	assert.match(tip, /maxWidth: "280px"/);
	assert.match(tip, /width: "max-content"/);
	assert.match(tip, /pointerEvents: "none"/);
	// class 仍保留（美化/动画），portal 与回退内联分支都渲染同一带内联样式的 bubble。
	assert.match(tip, /className: "tr_tip_bubble"/);
	assert.match(tip, /props\.children, bubble/);
});

/* ---------------- UI repair r1 (task-10) ---------------- */

test("r1: legacy autoPrune/limit controls removed from the role settings page", () => {
	assert.equal(client.includes("value.autoPrune === false"), false);
	assert.equal(client.includes("commitNumber"), false);
	assert.match(client, /function TeamSettingsPanel\(props\)/);
});

test("r1: clampInt falls back on empty/blank input (behavioral)", () => {
	const m = client.match(/const clampInt = \(v, lo, hi, fallback\) => \{[\s\S]*?\n\t\t\};/);
	assert.ok(m !== null, "clampInt not found");
	const clampInt = new Function(m[0] + "; return clampInt;")();
	assert.equal(clampInt("", 1, 32, 16), 16, "empty maxMembers falls back to 16");
	assert.equal(clampInt("  ", 0, 1440, 30), 30, "blank idle minutes falls back to 30");
	assert.equal(clampInt(null, 0, 240, 10), 10, "null interval falls back to 10");
	assert.equal(clampInt(void 0, 1, 32, 16), 16);
	assert.equal(clampInt("5", 1, 32, 16), 5);
	assert.equal(clampInt("99", 1, 32, 16), 32, "clamped to hi");
	assert.equal(clampInt("-3", 0, 240, 10), 0, "clamped to lo");
	assert.equal(clampInt("0", 0, 1440, 30), 0, "explicit 0 stays 0 (server-legal)");
});

test("r1: existing-card prompt is a controlled local draft with external sync", () => {
	assert.match(client, /const \[promptDrafts, setPromptDrafts\] = React\.useState\(\{\}\)/);
	assert.match(client, /const promptFocusRef = React\.useRef\(\{\}\)/);
	// 同步 effect：监听 roles，未聚焦才同步外部变化。
	const syncAt = client.indexOf("// 外部 prompt 变化");
	assert.ok(syncAt > 0, "external-sync effect comment missing");
	const syncBlock = client.slice(syncAt, syncAt + 900);
	assert.match(syncBlock, /React\.useEffect\(/);
	assert.match(syncBlock, /promptFocusRef\.current\[id\] === true\) continue/, "focused cards keep local draft");
	assert.match(syncBlock, /next\[id\] = \{ value: String\(role\?\.prompt \?\? ""\), dirty: false \}/);
	// 受控 + onChange/onFocus/onBlur；失焦仅在与外部值不同时提交，失败清草稿回退外部值。
	const areaStart = client.indexOf('className: "tr_area tr_prompt_area",\n\t\t\t\t\t\t\t\tvalue: promptDrafts[id]');
	assert.ok(areaStart > 0, "controlled card textarea not found");
	const areaBlock = client.slice(areaStart, areaStart + 1400);
	assert.match(areaBlock, /onChange: \(e\) => setPromptDrafts\(\(cur\) => \(\{ \.\.\.cur, \[id\]: \{ value: e\.target\.value, dirty: true \} \}\)\)/);
	assert.match(areaBlock, /onFocus: \(\) => \{ promptFocusRef\.current\[id\] = true; \}/);
	assert.match(areaBlock, /const external = String\(roles\[id\]\?\.prompt \?\? ""\)/);
	assert.match(areaBlock, /if \(value !== external\)/, "blur commits only when changed");
	assert.match(areaBlock, /delete next\[id\]/, "failed/unchanged blur clears the draft entry");
});

test("r1: pickTrait uses native value setter so controlled inputs receive onChange", () => {
	const start = client.indexOf("const pickTrait = (entry) =>");
	const end = client.indexOf("traitMenuData", start);
	const block = client.slice(start, end);
	assert.match(block, /Object\.getOwnPropertyDescriptor\(HTMLTextAreaElement\.prototype, "value"\)\?\.set/);
	assert.match(block, /nativeSetter\.call\(el, next\.text\)/);
	// 顺序：setter → dispatch input → focus → 恢复光标（dispatch 在 focus 前，React 重渲不夺焦点）。
	assert.ok(block.indexOf("nativeSetter.call") < block.indexOf('dispatchEvent(new Event("input"'), "setter before input event");
	assert.ok(block.indexOf('dispatchEvent(new Event("input"') < block.indexOf("el.setSelectionRange"), "input event before caret restore");
	assert.match(block, /else el\.value = next\.text/, "non-native fallback kept");
});

test("r1: settings panel write failures surface via setError", () => {
	assert.match(client, /props\.setError === "function"\) props\.setError\("写入被 Host 拒绝：" \+ key\)/);
	assert.match(client, /props\.setError === "function"\) props\.setError\(null\)/);
	assert.match(client, /h\(TeamSettingsPanel, \{ scope, value, readOnly, setError \}\)/);
	// commit 失败路径：ok !== true 时提示并返回 false。
	const commitAt = client.indexOf("const commit = async (key, val) =>");
	const commitBlock = client.slice(commitAt, commitAt + 400);
	assert.match(commitBlock, /if \(ok !== true\)/);
});

test("v2: insertTraitText splices at the caret with newline guard (behavioral)", () => {
	// 从 bundle 源码提取纯函数并求值（无 DOM 依赖）。
	const m = client.match(/function insertTraitText\(value, start, end, traitText\) \{[\s\S]*?\n\t\t\}/);
	assert.ok(m !== null, "insertTraitText not found");
	const insertTraitText = new Function(m[0] + "; return insertTraitText;")();
	// 空文本：直接插入，不补换行。
	assert.deepEqual(insertTraitText("", 0, 0, "T"), { text: "T", caret: 1 });
	// 光标前是普通字符：先补 '\n' 再插入。
	assert.deepEqual(insertTraitText("abc", 3, 3, "T"), { text: "abc\nT", caret: 5 });
	// 光标前已是换行：不重复补。
	assert.deepEqual(insertTraitText("abc\n", 4, 4, "T"), { text: "abc\nT", caret: 5 });
	// 选区替换：选中内容被词条替换，且按选区前字符决定是否补换行。
	assert.deepEqual(insertTraitText("xxhelloxx", 2, 7, "T"), { text: "xx\nTxx", caret: 4 });
	assert.deepEqual(insertTraitText("xx\nhello", 2, 7, "T"), { text: "xx\nTo", caret: 4 });
	// 越界 caret 夹取；不判重（重复插入允许）。
	assert.deepEqual(insertTraitText("ab", 99, 99, "T"), { text: "ab\nT", caret: 4 });
	assert.deepEqual(insertTraitText("T", 1, 1, "T"), { text: "T\nT", caret: 3 });
	// 空词条文本仍按规则插入换行前缀逻辑（防御）。
	assert.deepEqual(insertTraitText("ab", 2, 2, ""), { text: "ab", caret: 2 });
});

/* ---------------- T4: role search ---------------- */

test("T4 search: filterRoles is case-insensitive across name/id/description/tags; legacy mcp/skills tolerated but not indexed (behavioral)", () => {
	// 从 bundle 抽取纯函数做行为断言（无 DOM 依赖）。
	const start = client.indexOf("// >>> role-search");
	const end = client.indexOf("// <<< role-search");
	assert.ok(start > 0 && end > start, "role-search helper block markers not found");
	const block = client.slice(start, end);
	assert.doesNotMatch(block, /role\?\.mcp|role\?\.skills/, "removed mcp/skills fields must not be indexed");
	const { filterRoles, roleMatchesQuery } = new Function(block + "\nreturn { filterRoles, roleMatchesQuery };")();
	const roles = {
		"alpha-id": { name: "Alpha 执行者", description: "Primary executor" },
		"reviewer-id": { name: "评审者", description: "Performance Audit specialist" },
		"tag-role": { name: "标签卡", description: "", tags: { security: 5, region: "Apac" } },
		// 旧配置里的 kind/mcp/skills/lifecycle 字段：搜索不崩，也不再把它们当索引字段。
		"legacy-role": { name: "旧配置卡", description: "", kind: "tool", mcp: { serverName: "Server-MCP" }, skills: ["team-mcp-worker", "Code-Review"], lifecycle: "warm" }
	};
	const ids = (q) => filterRoles(roles, q).map(([id]) => id).sort();
	// 空 / 空白 query（含非字符串）返回全部角色卡。
	assert.deepEqual(ids(""), Object.keys(roles).sort());
	assert.deepEqual(ids("   "), Object.keys(roles).sort());
	assert.deepEqual(ids(null), Object.keys(roles).sort());
	assert.equal(filterRoles(null, "x").length, 0);
	// name（大小写不敏感，含中文）。
	assert.deepEqual(ids("alpha 执行者"), ["alpha-id"]);
	assert.deepEqual(ids("ALPHA 执行者"), ["alpha-id"]);
	// id（大小写不敏感）。
	assert.deepEqual(ids("ALPHA-ID"), ["alpha-id"]);
	// description（大小写不敏感）。
	assert.deepEqual(ids("audit"), ["reviewer-id"]);
	assert.deepEqual(ids("PRIMARY EXECUTOR"), ["alpha-id"]);
	// tags 键与值（大小写不敏感；含数值）。
	assert.deepEqual(ids("SECURITY"), ["tag-role"]);
	assert.deepEqual(ids("apac"), ["tag-role"]);
	assert.deepEqual(ids("5"), ["tag-role"]);
	// 旧配置卡仍能按 name/id 命中，旧 mcp/skills 值不再参与匹配。
	assert.deepEqual(ids("旧配置卡"), ["legacy-role"]);
	assert.deepEqual(ids("LEGACY-ROLE"), ["legacy-role"]);
	assert.deepEqual(ids("server-mcp"), []);
	assert.deepEqual(ids("team-mcp-worker"), []);
	assert.deepEqual(ids("code-review"), []);
	// 无匹配 → 空集；清除查询（空串）→ 恢复全部。
	assert.deepEqual(ids("zzz-no-such-role"), []);
	assert.deepEqual(filterRoles(roles, "").length, Object.keys(roles).length);
	// 单条判定：空白 query 一律匹配；词命中判定大小写不敏感。
	assert.equal(roleMatchesQuery("x", {}, "  "), true);
	assert.equal(roleMatchesQuery("x", {}, "zzz"), false);
	assert.equal(roleMatchesQuery("x", { name: "Foo Bar" }, "foo"), true);
});

test("T4 search: RolesSection header wires query state, search input, filtered count and filtered cards (static)", () => {
	assert.match(client, /const \[query, setQuery\] = React\.useState\(""\)/, "query state missing");
	const sectionStart = client.indexOf("function RolesSection(props)");
	const sectionEnd = client.indexOf("exports.", sectionStart);
	const section = client.slice(sectionStart, sectionEnd);
	// 搜索框：placeholder + aria-label 含「搜索」，受控 value 与 onChange 实时写 query。
	assert.match(section, /className: "tr_search"/);
	assert.match(section, /placeholder: "搜索角色卡（名称 \/ ID \/ 描述 \/ 标签）"/);
	assert.doesNotMatch(section, /MCP|skills/, "search box must not advertise removed mcp/skills fields");
	// 旧配置卡字段不参与渲染/保存：RolesSection 不再读取 role.kind / role.mcp / role.lifecycle / role.skills。
	assert.doesNotMatch(section, /role\.kind|role\.mcp|role\.lifecycle|role\.skills|roleKind|\.mcp\?/);
	assert.match(section, /"aria-label": "搜索角色卡"/);
	assert.match(section, /value: query,/);
	assert.match(section, /onChange: \(e\) => setQuery\(e\.target\.value\)/);
	// 渲染集合与计数都来自过滤结果（N 与卡片数一致）；不再用全量 Object.keys(roles).length 计数。
	assert.match(section, /const filteredEntries = filterRoles\(roles, query\);/);
	assert.match(section, /const cards = filteredEntries\.map\(\(\[id, role\]\) => \{/);
	assert.match(section, /filteredEntries\.length \+ " 张角色卡"/);
	assert.doesNotMatch(client, /Object\.keys\(roles\)\.length \+ " 张"/, "count must use filtered length");
	// 原有卡片操作仍在（展开/编辑/删除/启用/高级/恢复示例卡/新建）。
	for (const needle of ["startEdit(id)", "void remove(id)", "commitRole", "restoreSamples", "startNew()", "toggleExpanded(id)"]) {
		assert.ok(section.includes(needle), "existing card action missing: " + needle);
	}
});

test("T4 search: clear button resets query; empty state shows 无匹配角色卡 while role-empty hint stays (static)", () => {
	// 清除按钮：query 非空时渲染，点击 setQuery("")，文案/aria-label 含「清除」。
	assert.match(client, /query !== ""[\s\S]{0,120}\? h\("button", \{/);
	assert.match(client, /"aria-label": "清除搜索"/);
	assert.match(client, /onClick: \(\) => setQuery\(""\)/);
	assert.match(client, /className: "tr_btn tr_search_clear"/);
	assert.ok(client.includes('}, "清除")'), "clear button label 清除 missing");
	// 空态：非空角色库但过滤无结果 → 「无匹配角色卡」；角色库本身为空 → 保留原提示。
	assert.match(client, /const rolesEmpty = Object\.keys\(roles\)\.length === 0;/);
	assert.match(client, /cards\.length === 0 && editing === null\s*\?\s*rolesEmpty/);
	assert.ok(client.includes("角色库为空。点右上角「＋ 新建角色」开始；种子角色可参考 teams/README.md。"), "original empty hint must stay");
	assert.ok(client.includes('h("div", { className: "tr_empty" }, "无匹配角色卡")'), "search empty state 无匹配角色卡 missing");
	// 搜索 UI 关键字：搜索 / 清除 / 无匹配角色卡 均在源码中。
	for (const needle of ["搜索角色卡", "清除搜索", "无匹配角色卡"]) {
		assert.ok(client.includes(needle), "client missing search keyword: " + needle);
	}
});

test("v2: HELP dictionary carries the new v2 keys", () => {
	const helpBlock = client.match(/const HELP = \{([\s\S]*?)\n\t\t\};/);
	assert.ok(helpBlock !== null);
	for (const key of ["insertTrait", "settingsToggle", "promptProfile", "promptOverride"]) {
		assert.ok(new RegExp("(^|[\\s{])" + key + ":").test(helpBlock[1]), "HELP missing v2 key: " + key);
	}
});

/* ---------------- T1: 最近使用词条分组 ---------------- */

/** 从 bundle 源码提取函数体（工厂作用域，函数闭合为 2 个 tab）。 */
const extractBundleFn = (name, src = client) => {
	const m = src.match(new RegExp("function " + name + "\\([^)]*\\) \\{[\\s\\S]*?\\n\\t\\t\\}"));
	assert.ok(m !== null, name + " not found in lib/client.js");
	return m[0];
};

/** 提取最近使用相关常量 + 纯函数并在隔离作用域求值（无 DOM / 无 localStorage 依赖）。 */
const loadTraitRecent = () => {
	const keyM = client.match(/const TRAIT_RECENT_KEY = "([^"]*)";/);
	const maxM = client.match(/const TRAIT_RECENT_MAX = (\d+);/);
	assert.ok(keyM !== null, "TRAIT_RECENT_KEY literal not found");
	assert.ok(maxM !== null, "TRAIT_RECENT_MAX literal not found");
	const src = [
		"const TRAIT_RECENT_KEY = " + JSON.stringify(keyM[1]) + ";",
		"const TRAIT_RECENT_MAX = " + maxM[1] + ";",
		extractBundleFn("readRecentTraitIds"),
		extractBundleFn("writeRecentTraitIds"),
		extractBundleFn("rememberRecentTrait"),
		extractBundleFn("buildTraitMenuEntries")
	].join("\n");
	return new Function(src + "\nreturn { TRAIT_RECENT_KEY, TRAIT_RECENT_MAX, readRecentTraitIds, writeRecentTraitIds, rememberRecentTrait, buildTraitMenuEntries };")();
};

/** 内存 fake storage（映射 localStorage 接口）。 */
const makeFakeStorage = (initial) => {
	const map = new Map(Object.entries(initial ?? {}));
	return {
		map,
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => { map.set(k, String(v)); }
	};
};

test("T1: recent trait wiring contract (static)", () => {
	assert.ok(client.includes("localStorage"), "client must read/write localStorage");
	assert.ok(client.includes("tr_trait_recent"), "client must carry tr_trait_recent key");
	assert.ok(client.includes("最近使用"), "client must carry the 最近使用 group label");
	assert.match(client, /const TRAIT_RECENT_KEY = "tr_trait_recent";/);
	assert.match(client, /const TRAIT_RECENT_MAX = 5;/);
	// traitMenuData 展开时读 localStorage 并交给纯函数构建（含最近使用分组）。
	assert.match(client, /const traitMenuData = \(\) => buildTraitMenuEntries\(traits\.list, traits\.groups, readRecentTraitIds\(\)\);/);
	// pickTrait：按 traitId ?? key 解析，成功写入并派发 input 后记录最近使用。
	const pickStart = client.indexOf("const pickTrait = (entry) =>");
	const pickEnd = client.indexOf("const traitMenuData = () =>", pickStart);
	assert.ok(pickStart > 0 && pickEnd > pickStart, "pickTrait block not found");
	const pick = client.slice(pickStart, pickEnd);
	assert.match(pick, /entry\.traitId \?\? entry\.key/, "recent entries must resolve via traitId ?? key");
	assert.match(pick, /rememberRecentTrait\(trait\.id\)/, "pickTrait must record recent usage");
	const dispatchAt = pick.indexOf('dispatchEvent(new Event("input"');
	const focusAt = pick.indexOf("el.focus()");
	const caretAt = pick.indexOf("el.setSelectionRange");
	const rememberAt = pick.indexOf("rememberRecentTrait(trait.id)");
	assert.ok(dispatchAt > 0 && focusAt > dispatchAt && caretAt > focusAt && rememberAt > caretAt, "setter → input → focus → caret → remember order");
	assert.ok(pick.indexOf("if (trait === void 0) return;") < rememberAt, "unknown trait returns before remember");
	assert.ok(pick.indexOf("el === null || el === void 0") < rememberAt, "missing textarea returns before remember");
	// 最近使用记录不是自动保存：pickTrait 仍不 commitRole。
	assert.doesNotMatch(client, /pickTrait[\s\S]{0,600}commitRole\(/, "trait pick must not commit by itself");
	// PickerMenu 仍按 groupLabel 变化插组标题，最近使用 key 用 recent: 前缀避免撞 key。
	assert.match(client, /if \(e\.groupLabel !== void 0 && e\.groupLabel !== lastGroup\) \{ rows\.push\(\{ kind: "group", label: e\.groupLabel \}\); lastGroup = e\.groupLabel; \}/);
	assert.match(client, /key: "recent:" \+ raw/);
});

test("T1: rememberRecentTrait / readRecentTraitIds round-trip with fake storage (behavioral)", () => {
	const { TRAIT_RECENT_KEY, TRAIT_RECENT_MAX, readRecentTraitIds, writeRecentTraitIds, rememberRecentTrait } = loadTraitRecent();
	assert.equal(TRAIT_RECENT_KEY, "tr_trait_recent");
	assert.equal(TRAIT_RECENT_MAX, 5);
	const store = makeFakeStorage();
	// 首次写入：最近在前。
	assert.deepEqual(rememberRecentTrait("a", store), ["a"]);
	assert.equal(store.map.get("tr_trait_recent"), '["a"]');
	assert.deepEqual(rememberRecentTrait("b", store), ["b", "a"]);
	assert.deepEqual(rememberRecentTrait("c", store), ["c", "b", "a"]);
	// 重复 id 提升到最前且不重复。
	assert.deepEqual(rememberRecentTrait("a", store), ["a", "c", "b"]);
	assert.deepEqual(readRecentTraitIds(store), ["a", "c", "b"]);
	// 超过 5 条截断为 5。
	rememberRecentTrait("d", store);
	rememberRecentTrait("e", store);
	assert.deepEqual(rememberRecentTrait("f", store), ["f", "e", "d", "a", "c"]);
	assert.equal(readRecentTraitIds(store).length, 5);
	// 空 / 非字符串 id 不污染列表。
	assert.deepEqual(rememberRecentTrait("", store), ["f", "e", "d", "a", "c"]);
	assert.deepEqual(rememberRecentTrait("   ", store), ["f", "e", "d", "a", "c"]);
	assert.deepEqual(rememberRecentTrait(null, store), ["f", "e", "d", "a", "c"]);
	assert.deepEqual(rememberRecentTrait(42, store), ["f", "e", "d", "a", "c"]);
	assert.deepEqual(readRecentTraitIds(store), ["f", "e", "d", "a", "c"]);
	// writeRecentTraitIds 直接写 JSON。
	writeRecentTraitIds(["x", "y"], store);
	assert.equal(store.map.get("tr_trait_recent"), '["x","y"]');
});

test("T1: recent storage tolerates bad data / missing / throwing storage (behavioral)", () => {
	const { readRecentTraitIds, writeRecentTraitIds, rememberRecentTrait } = loadTraitRecent();
	// 缺失 key。
	assert.deepEqual(readRecentTraitIds(makeFakeStorage()), []);
	// 非法 JSON / 非数组。
	assert.deepEqual(readRecentTraitIds(makeFakeStorage({ tr_trait_recent: "{not json" })), []);
	assert.deepEqual(readRecentTraitIds(makeFakeStorage({ tr_trait_recent: '{"a":1}' })), []);
	assert.deepEqual(readRecentTraitIds(makeFakeStorage({ tr_trait_recent: '"a"' })), []);
	assert.deepEqual(readRecentTraitIds(makeFakeStorage({ tr_trait_recent: "null" })), []);
	// 无效项过滤 + 去重 + 截断（只保留非空字符串，保持首次出现顺序）。
	assert.deepEqual(readRecentTraitIds(makeFakeStorage({ tr_trait_recent: JSON.stringify(["a", "", "  ", 3, null, { id: "x" }, "b", "a"]) })), ["a", "b"]);
	assert.deepEqual(readRecentTraitIds(makeFakeStorage({ tr_trait_recent: JSON.stringify(["a", "b", "c", "d", "e", "f", "g"]) })), ["a", "b", "c", "d", "e"]);
	// storage 缺失（本进程无 localStorage）不抛错。
	assert.deepEqual(readRecentTraitIds(), []);
	assert.deepEqual(rememberRecentTrait("z"), ["z"]);
	// getItem 抛错 / 无 getItem 方法 / getItem 非函数。
	assert.deepEqual(readRecentTraitIds({ getItem: () => { throw new Error("denied"); } }), []);
	assert.deepEqual(readRecentTraitIds({}), []);
	assert.deepEqual(readRecentTraitIds({ getItem: "nope" }), []);
	// setItem 抛错：read 仍可用；remember 返回按规则计算的列表且不抛错；write 静默吞掉。
	const quotaStore = { getItem: () => '["old"]', setItem: () => { throw new Error("quota"); } };
	assert.deepEqual(readRecentTraitIds(quotaStore), ["old"]);
	assert.deepEqual(rememberRecentTrait("new", quotaStore), ["new", "old"]);
	assert.doesNotThrow(() => writeRecentTraitIds(["a"], quotaStore));
	assert.doesNotThrow(() => writeRecentTraitIds(["a"], {}));
	assert.doesNotThrow(() => writeRecentTraitIds(["a"], null));
	// getItem 正常但 setItem 缺失：remember 不抛错并返回计算结果。
	assert.deepEqual(rememberRecentTrait("k", { getItem: () => '["p"]' }), ["k", "p"]);
	// 全坏 storage：read []、remember 仅含新 id。
	assert.deepEqual(rememberRecentTrait("only", { getItem: () => { throw new Error("boom"); } }), ["only"]);
});

test("T1: buildTraitMenuEntries recent group first, originals preserved (behavioral)", () => {
	const { buildTraitMenuEntries } = loadTraitRecent();
	const list = [
		{ id: "t-b", group: "定位", label: "B", description: "desc b", text: "..." },
		{ id: "t-a", group: "定位", label: "A", description: "desc a", text: "..." },
		{ id: "t-c", group: "验收", label: "C", description: "desc c", text: "..." },
		{ id: "t-u", group: "未知组", label: "U", description: "desc u", text: "..." },
		{ id: "t-1", group: "工作纪律", label: "One", description: "", text: "..." }
	];
	const groups = ["定位", "工作纪律", "验收"];
	const original = [
		{ key: "t-a", label: "A", sub: "desc a", groupLabel: "定位" },
		{ key: "t-b", label: "B", sub: "desc b", groupLabel: "定位" },
		{ key: "t-1", label: "One", sub: "", groupLabel: "工作纪律" },
		{ key: "t-c", label: "C", sub: "desc c", groupLabel: "验收" },
		{ key: "t-u", label: "U", sub: "desc u", groupLabel: "未知组" }
	];
	// 原有分组/词条全部保留且顺序不变（groups 顺序 + 未知组最后 + 组内 id localeCompare）。
	const base = buildTraitMenuEntries(list, groups, []);
	assert.deepEqual(base, original);
	// recentIds 为空 / 全无效：不得出现 groupLabel === "最近使用" 的 entry（隐藏空标题）。
	for (const recentIds of [[], null, void 0, ["no-such-id", "", 42, null]]) {
		const out = buildTraitMenuEntries(list, groups, recentIds);
		assert.equal(out.some((e) => e.groupLabel === "最近使用"), false, "empty recent must not render a heading");
		assert.deepEqual(out, original);
	}
	// 最近使用排在最前、按 recentIds 顺序、去重、无效 id 忽略，带 traitId 且 key 有 recent: 前缀。
	const recent = buildTraitMenuEntries(list, groups, ["t-c", "no-such-id", "t-c", "t-b", "", 7]);
	const recentEntries = recent.filter((e) => e.groupLabel === "最近使用");
	assert.deepEqual(recentEntries, [
		{ key: "recent:t-c", traitId: "t-c", label: "C", sub: "desc c", groupLabel: "最近使用" },
		{ key: "recent:t-b", traitId: "t-b", label: "B", sub: "desc b", groupLabel: "最近使用" }
	]);
	assert.deepEqual(recent.slice(0, recentEntries.length), recentEntries, "recent group must come first");
	assert.deepEqual(recent.slice(recentEntries.length), original, "original entries must follow unchanged");
	// 最多 5 条最近（即使 recentIds 更长/有重复）。
	const capped = buildTraitMenuEntries(list, groups, ["t-c", "t-b", "t-a", "t-u", "t-1", "t-c", "t-b"]);
	assert.deepEqual(capped.filter((e) => e.groupLabel === "最近使用").map((e) => e.traitId), ["t-c", "t-b", "t-a", "t-u", "t-1"]);
	assert.equal(new Set(capped.map((e) => e.key)).size, capped.length, "all entry keys must be unique");
	// 纯函数：不改写输入 list 顺序。
	assert.deepEqual(list.map((t) => t.id), ["t-b", "t-a", "t-c", "t-u", "t-1"]);
});
