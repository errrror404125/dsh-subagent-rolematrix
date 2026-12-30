> **历史归档（非现行说明）**：本文是 dsh-subagent-rolematrix 在 v0.4.0 时期的开发与内部工程笔记，保留迭代过程中的实现细节、实验记录与本机环境说明，仅供查阅参考。文中「5 个 action 工具」「工具子代理（工具卡）/MCP worker」「自动回收 / `maxMembers`」「mcp-lazy 管理主会话 MCP」等描述均为当时状态：0.5.0 起已切换到 DSH 原生协作基座，0.6.0 起改组为原生智能体协作与原生 MCP 的增强插件并移除工具子代理/MCP worker。现行说明请看 [README](../README.md) 与 [CHANGELOG](../CHANGELOG.md) 的 0.6.0 条目。

> **脱敏与路径说明**：原文中的本机用户目录前缀已替换为 `~`，原仓库在本机的绝对路径已替换为 `<repo>`。文中其余 `D:/DSH/...` 路径（例如工作区、备份目录）是作者本机的示例/备份路径，并非仓库内容，请按自己的环境替换。

---
# dsh-subagent-rolematrix

DSH 共享团队角色卡插件：角色卡设置页编辑器 + 团队工具（5 个 action 工具：`team_role`/`team_spawn`/`team_review`/`team_comm`/`team_task`）+ 工具子代理（仅限机械/大量/重复/低难度 MCP 批处理）+ 提示词分层/词条库/自动回收/CLI + 子代理工具面裁剪/worker 纪律/brief lint/plan 切片/分层评审 `gate:"self"` + v7 缓存友好协议/轻量通信/任务板封装。
包名 `dsh-subagent-rolematrix`，v0.4.0。历史包名：v8/v9 曾名 `dsh-subgant-rolematrix`（拼写修正于 0.4.0），v7 及以前名为 `dsh-team-roles`；仓库目录 `<repo>` 保持不变。从 `dsh-subgant-rolematrix` 升级无需手动改名：`node scripts/team.mjs install --profile web --write` 会自动迁移旧名（见第 2 节）。

## 1. 概述

- 共享化团队插件：角色卡（roleSchema）是纯数据，团队委派走插件工具 `team_spawn`（按 `action` 分派），**不走** patched `spawn_teammate`。
- 无本机 core 补丁依赖：agent-team 两件套（agent-team / ui-agent-team；v6 起不再挂 tool-agent-team，团队工具由本插件自带）由官方 experimental profile 或随包 `team-core.patch.yml` 提供（见第 2 节）。
- **运行期兼容桥（v0.4.0）**：stock（未打补丁）DSH 0.2.x 的 `dsh-experimental-agent-team` 转发 teammate 请求时不带角色卡的 `agentPreset`/`agentOptions`。`lib/host-bridge.mjs` 在运行期包装 `subagents.startActivation`，只对本插件注册过的 spawn prompt 注入这两个字段；宿主已原生透传时不覆盖，无关激活原样通过，attach 失败只记录原因不抛错。**不再依赖「本机已打补丁的 agent-team」**，也不需要改宿主包。`team_role({action:"status"})` 返回的 `host.presetBridge` 可查看桥接状态（attached/wrapped/reason）。
- 兼容 DSH 0.2.x（stock 宿主经上述桥接即可工作）；0.3 适配层在 `lib/host-adapter.mjs`（HOST_COMPAT 注释说明差异），可选服务一律经 `ctx.inject` 获取，缺失时对应功能优雅降级而不报错。
- 前端为手写 bundle：`require("react")` + `React.createElement`，无 JSX、无构建步骤，随 `dsh.client.platform: web` 注入。
- **Token 架构优化（v4）**：原 13 个团队工具收敛为 3 个 action 工具（`team_role` / `team_spawn` / `team_review`），系统工具声明与固定上下文大幅下降；子会话不再注入团队协议/名册，worker 只挂裁剪工具面；工作流分 M0/M1/M2 三级，默认简单任务不委派；支持并行 fan-out 与一次 `wait`；自动验收门禁 `gate:"auto"` 仍写评审台账保留审计。
- **v5 精简与分层**（2026-12）：① 子代理**全局工具面裁剪**——按角色卡 `tools` 白名单映射全局工具（`read/read_image/write/edit/apply_patch/glob/grep/pwsh/bash`），通过子代理 scoped `tools.restrict({allow})` 隐藏 `team_*`、`spawn_teammate`、web/jobs/workflow 等无关工具（42 → 约 8 个全局工具），scoped MCP/skill 不受影响；`config.restrictChildTools` 默认 `true`，失败只 warn、fail-open，每 agent 只应用一次。② 子代理**worker 纪律注入**（`team:worker-directive`，仅子代理）：不重读已读文件全文、只读目标段、不重复已给检查、只改 writeScope、只跑验收必需命令、一行 JSON 回执。③ **brief lint**：`team_spawn` 返回 `brief:{chars,estTokens,warnings}`，只警告不阻断（阈值 1800 字符）。④ **plan 切片**：`plan_path`+`plan_section` 成对参数，只注入 plan 的对应一节（≤8000 字符）。⑤ 分层评审门禁 `gate:"self"`（lead 自检）与既有 `gate:"auto"` / `gate:"llm"` 并存。v5 不改 UI、不改 `lib/client.js`。
- **v6 迭代（基于 L1 基准分析）**：① 修复 `team_spawn wait` 在真实宿主的 `cannot get property "agentTeams" without inject` 报错——工具内统一走安全取服务函数（优先 `ctx.inject` 得到的 `helpers.services.agentTeams`，其次 try/catch 取 `ctx.agentTeams`），`wait` 与 `team_role`/`team_review`（verdict/visual/hard）等路径不再直接读受保护 getter。② `wait` 默认超时 60000→**300000ms**（范围仍 10000..3600000）。③ `team-core.patch.yml` 不再 insert `tool-agent-team`（避免旧团队工具 + 旧长提示词重复计费；保留 `agent-team`、`ui-agent-team`；profile 已有该行须 `disabled: true`）。④ 提示词 v6：≥2 个互不依赖写集同一轮并发 `team_spawn`、`wait` 默认 300000 一次等完；worker 工单纪律（按规格一次写完整文件、单模块 ≤12 步、最多 1 轮集中修复（v6.1 收紧为 ≤10 步/1 次集中修复编辑）、只跑任务书验收/公共测试、禁建临时测试/probe、只读分配到的 spec 节/必要文件、不做无关重构，`team:worker-directive` ≤400 字符）；评审瘦身（`gate:"llm"` 仅高风险/视觉/对外交付/验收疑点，只读、不写文件/不建临时测试/不跑全量、≤5 findings、≤8 步、≤1 轮；其余 `gate:"self"`；用了 teammate 仍必须 verdict）；Lead 只跑任务书验收/公共测试（一次，失败最小修复后复跑一次），不另写临时测试/probe；M2 先出简短 PLAN（Lead 可自写 ≤15 步）再并行派单。⑤ 提示词预算不变：compact protocol ≤900、compact entry ≤450、workflow skill ≤1500、minimal 各自预算。
- **v6.1 微调（基于 v6-bench 两臂分析：耗时降 38%，tokens 多 9.9%，诱因为 Lead 自写 verify.mjs 与 worker 步数超限）**：① 提示词收紧且预算不变——Lead 验收硬纪律：即使任务书说「可自查/自查脚本放临时目录」，也禁新建 `verify/test/probe` 脚本文件或临时夹具、不补写测试（公共测试少也不补）；只跑任务书给定验收/公共测试（一次，失败最小修复后复跑一次）；临时检查用 `node -e` 单行（≤2 次）或只读失败相关文件，不重读全部实现；不用 write 新建验证脚本、不反复 edit 脚本。Lead/worker 分工：并行 worker 覆盖各独立写集，Lead 优先承担一个独立写集（集成/CLI/入口）或只做验收，不另写自检套件。Worker 纪律：单模块 **≤10 步**（原 12 收紧），一次 write 写完整文件、最多 1 次集中修复编辑、只跑一次给定验收/公共测试、禁止新建临时测试/probe/夹具、只读分配到的 spec 节/必要文件与目标段、结束只回一行 JSON。同步 compact/standard/minimal/entry/context/skill 与 tool-cards。② `team_spawn wait` 完成返回新增短 `hint` 字段（约 50 字中文，见 5.1；timeout 不加、既有字段不变）。实测预算：compact protocol 898/900、compact entry 450/450、minimal 471/600 与 273/300、workflow skill 1489/1500、worker directive 228/400。
- **提示词分层**：`promptProfile` 四档 compact（默认）/ standard（旧全文）/ minimal / custom；`promptOverrides.protocol/entry/context/toolWorkers` 非空字符串覆盖对应段；compact 常驻 protocol/entry 极简（相对 standard 节省约 80%）；完整旧协议搬进内置 skill `team-workflow`（已修复 `source` 字段可正常加载，内容压到 ≤1500 字符）；compact prompt 不再强制每次加载，仅需要细则时按需加载；`team:tool-workers` 段支持 toolWorkers 覆盖；standard 保持旧全文不变。

## 2. 安装与前置

- **一条命令安装（推荐，v0.4.0）**：解压/checkout 本仓库后执行：

  ```
  node scripts/team.mjs install --profile web --write
  ```

  不带 `--write` 时默认 **dry-run**，只打印将执行的动作（migrate/insert/plugin add），不写任何文件。`--write` 时会：
  1. 自动迁移旧名 `dsh-subgant-rolematrix` → `dsh-subagent-rolematrix`（profile 的 `cordis.patch.yml` 行 id/name、profile `package.json` 的 dependencies 与 `dsh.profile.bundles`、`node_modules` 链接目录；roles 配置原样保留，改前备份 `cordis.patch.yml.bak-*`）；
  2. 幂等插入缺失的 `agent-team`/`ui-agent-team` 行与 legacy/`tool-agent-team` 的 `disabled: true`（已手动挂载或使用官方 profile 时报告无变更）；
  3. profile 尚未引用本插件时调用 `dsh plugin --profile web add link:<仓库目录>`；`--no-plugin` 可跳过这一步（只做迁移与 overlay，之后手动 add）。

  完成后重启 DSH 生效。手动等价流程：`dsh plugin --profile web add "link:<repo>"`（或 tarball 路径）+ `node scripts/team.mjs install --profile web --write`。

- 开发期安装（link，改代码即生效）：

  ```
  dsh plugin --profile web add "link:<repo>"
  ```

- 分享安装：`npm pack` 产出 tarball，对方 `dsh plugin add <tarball>`。
- 前置：profile 需挂载 agent-team / ui-agent-team 两件套（v6 起不再需要 tool-agent-team；团队工具由本插件自带）。两种方式二选一：
  - 使用官方 `@deepseek-ai/dsh-experimental-agent-team-profile`；
  - 或把随包 `team-core.patch.yml` 的 rows 合并进 profile 的 `cordis.patch.yml`，或作为 `--patch` overlay 使用。
- 注意：
  - `agent-team.maxMembers` 应 ≥ 插件 config 的 `maxMembers`（插件默认 16，建议 32）：宿主上限低于插件上限时，spawn 会被宿主直接拒绝（Team member limit），插件的自动回收来不及生效；并行 fan-out 的并发数同时受 `≤maxMembers` 约束。
  - 若 profile 已手动挂载 `agent-team` / `ui-agent-team`，**不要重复挂载**（同 id 重复会冲突）。
  - v6：`team-core.patch.yml` 不再 insert `tool-agent-team`。若 profile 其它地方已有 `tool-agent-team` 行，请显式 `disabled: true`——它会再挂一套旧团队工具 + 旧长提示词，与本插件的 `team_role`/`team_spawn`/`team_review` 重复计费并撑大工具 schema。
  - 插件自身 bundle patch（`cordis.patch.yml`）只插入 `dsh-subagent-rolematrix` 一行，不含这些 rows，避免与既有手动挂载重复。
  - headless / teamtest 运行环境需先提供 agentPresets registry 与 provider adapter（宿主服务）：`team_spawn` 通过前者解析角色 preset（普通卡按 id、工具卡按 `role-<id>`），由后者按最终 provider/model 创建成员会话；纯无头或测试宿主缺少这两个服务时 spawn 会失败。
  - headless 下 worker 的工具面由角色卡 `tools` 裁剪（preset 工具面 + v5 全局工具面 `tools.restrict`）；没有团队协调工具，也不需要加载团队协议。全局裁剪依赖宿主在 `agent/created` 时提供子代理 scoped `tools.view(agent).restrictableNames` 与 `tools.restrict({allow})`；服务缺失/报错只 warn 并放行（fail-open），不阻断 spawn。
  - **团队开关关闭时的子代理审批（v7 追加）**：团队关闭时**普通角色卡子代理**拉起（`team_spawn` 的 spawn/dispatch，卡 `kind !== "tool"` 或未写 kind/无法解析到角色）都必须经 DSH 自带 `@deepseek-ai/dsh-user-approval`（ctx 服务 `approval`）的一次性用户审批：审批弹窗/会话审批策略 `ask` 下用户同意才放行，策略 `never` 自动拒绝（提示改为 `ask` 或开启团队开关），`rejected`/`cancelled`/`unavailable` 一律拒绝且不创建成员或任务；插件未 inject 到 approval 服务时按 `unavailable` 拒绝并提示检查 DSH 是否挂载 dsh-user-approval。**工具子代理（MCP worker）免审批放行**：`sonar_worker`/`matlab_worker` 直连（`allowToolSubagents` 白名单，默认含两者）与 `kind:"tool"` 工具卡的 `team_spawn` spawn/dispatch 直接放行，不调用 approval。

## 3. 配置（roleSchema 与 Config）

- 角色卡新增字段：
  - `kind`: `agent`（普通执行卡）| `tool`（工具子代理卡）；
  - `mcp`: `{ serverName }`，工具卡对应的 MCP 服务器；
  - `skills`: 额外 skill 名列表；
  - `lifecycle`: `once`（一次性）| `warm`（可复用）| `keep`（常驻）；
  - `sample`: 示例卡标记。
- 插件 Config：`maxMembers`（1..32，默认 16）、`autoPrune`（默认 true）、`restrictChildTools`（v5，默认 true；设 false 关闭子代理全局工具面裁剪）。
- v2 Config 新增：`promptProfile`（默认 "compact"）、`promptOverrides`（dict<string>，默认 {}）、`autoPruneIdleMinutes`（0..1440，默认 30，0=不限挂机）、`autoPruneIntervalMinutes`（0..240，默认 10，0=仅 team_spawn 满员时触发）。非法/越界值回退默认。
- 自动回收细则：挂机时长取成员会话文件 mtime（`~/.dsh/sessions/<ws>/session-<id>/session*.jsonl(.zstd)` 取最大 mtime），未命中回退 spawnMap 的 `at`，仍未知则跳过该成员；手动 `team_spawn({action:"prune"})` / `POST /dsh-subagent-rolematrix/prune` **不受**挂机阈值限制；定时回收器 `unref()`、插件卸载时清理，每 tick 重读 autoPrune 与阈值，但修改 interval 需重载插件才生效。
- `SEED_ROLES` 内置两张示例卡：`example-executor`、`example-reviewer`。

## 4. 设置页（v1–v4；v5 不改 UI）

> v5 新增的 `restrictChildTools` 仅在 Config 中（默认 true），设置页不暴露；其余 v5 能力（worker 纪律、brief lint、plan 切片、gate:self）都在后端工具/提示词层。

- 可编辑：卡片类型（agent/tool）、MCP 服务器下拉（带刷新按钮）、生命周期、额外 skills、描述。
- 「恢复示例卡」：不覆盖已有卡；检测到 MCP 服务器时额外补一张**停用状态**的示例工具卡。
- 卡片标识：工具卡徽标、MCP 缺失警告 chip、示例 chip；悬停 Tip 覆盖按钮与主要控件（含选择菜单关闭按钮）。
- `isTrim` 语义：角色卡 `tools` 字段为对象即算裁剪——普通对象含 `{}` 也算（空对象 = 全部裁掉）。
- 工具卡本地工具默认 `read` / `write` / `search` / `pwsh`；cakewalk / matlab 不在工具卡默认集合内。
- **v2 团队设置折叠面板**：成员上限、自动回收开关、挂机阈值(分)、检查间隔(分)、提示词档位下拉、custom 时 protocol/entry 覆盖文本框；自动回收关闭时挂机/间隔输入禁用；空输入回退默认值（16/30/10）；保存走 `scope.set`，写失败经页面错误条提示。
- **v3 词条库：双击提示词框自动展开**（v2 的「插入词条 ▾」独立按钮已移除）：双击提示词 textarea（新建卡编辑器与已有卡展开面板）即在框旁展开词条下拉（复用 PickerMenu），点词条插入光标/选区处（光标前非换行且非空则前置换行，不判重），Esc/点外面/滚动关闭；文本框仍可自由编辑、保持未保存草稿，失焦按既有逻辑提交。提示词旁保留「双击提示词框插入词条」小字与 Tip 说明。
- **词条库内嵌回退**：client.js 内嵌与 `lib/traits.mjs` 一致的 22 条词条（6 组：定位/工作纪律/验收/汇报/协作/工具）作为初始/回退数据；挂载仍尝试 `GET /dsh-subagent-rolematrix/traits`，后端未重载/404 时**静默**使用内嵌库（仅 console.warn，不再显示「词条库读取失败」），下拉始终可用；后端返回有效 traits 则覆盖内嵌。测试校验内嵌 id 集合与 `lib/traits.mjs` 一致（防漂移）。
- **Tip 气泡 portal + 内联加固**：Tip 气泡经 `require("react-dom").createPortal` 挂 `document.body`（与宿主 Tooltip portal 一致），且气泡**内联** `position:fixed / zIndex:3000 / boxSizing / maxWidth / pointerEvents:none` 等关键浮层样式——即使外部 CSS 缺失或过期也不进文档流、不撑滚动高度、不挤压布局；class 仅用于美化与动画；react-dom 缺失时回退内联渲染（同样带内联样式）。
- **CSS 热更新**：`installCss()` 发现旧版 `<style data-plugin-css="dsh-subagent-rolematrix-css">`（当前 id）或两个旧包名遗留标签（`dsh-team-roles-css`、`dsh-subgant-rolematrix-css`）残留时不再直接 return，而是复用该标签、把 textContent 刷成最新 CSS 并把 `data-plugin-css` 迁移到新 id，确保旧页面也能拿到 `.tr_tip_*` 等新规则（修复「残留旧样式导致气泡失效/整页左移」）。
- **v4 词条下拉「最近使用」分组**：插入词条后记录到 localStorage `tr_trait_recent`（最近在前、去重、最多 5 条；失效/非法数据或存储不可用静默降级）。展开词条下拉时「最近使用」分组置顶（key 带 `recent:` 前缀，选中时按 `traitId` 解析插入），无有效最近项不显示该分组。
- **v4 角色卡搜索**：角色卡标题旁搜索框实时过滤（受控 `query` 状态），大小写不敏感匹配 name / id / description / tags（键与值）/ `mcp.serverName` / skills；标题计数显示过滤后张数；有输入时显示「清除」按钮；无匹配显示「无匹配角色卡」，角色库为空仍保留原提示。

## 5. 工具与工作流

### 5.1 注册工具（5 个）

插件注册 5 个工具：`team_role`、`team_spawn`、`team_review`、`team_comm`、`team_task`；旧工具名全部并入 `action`。所有工具输出为紧凑单行 JSON（`JSON.stringify(value)`，schema 声明关键字段 + `additionalProperties:true`）。

- **`team_comm`**（v7 轻量团队通信，仅 lead 持有）：`action:"list"|"send"|"interrupt"`。`list` 返回轻量成员列表（name/target/role/status/phase/description）；`send` 向 `target` 发送 `message`（运行中成员在最近步骤边界接收，inactive 成员被唤醒/冷恢复；返回 `{ok,sent:true,target}`）；`interrupt` 仅 lead，中断目标当前轮但保留队列。团队开关关闭时 send/interrupt 被拒，list 只读放行。
- **`team_task`**（v7 任务板完整语义）：`action:"create"|"list"|"get"|"update"`。`create` 需 subject/description，可带 blocked_by/write_scopes；`list` 可按 status/owner/ready 过滤；`get` 按 task_id；`update` 需 task_id、expected_revision（CAS）与 `op`（claim/release/edit/set_dependencies/complete/reopen/reassign/delete），可带 subject/description/blocked_by/write_scopes/owner；返回规范化 task（id/revision/status/ownerName/blockedBy/writeScopes/ready/writeScopeWarnings）。过期 revision 等服务错误转为 `{ok:false,error}`。

- **`team_role`**（角色卡与模式）：
  - `action:"list"`（默认）：返回紧凑摘要（含 id/name/enabled/kind/provider/model/reasoningEffort/maxTokens/costTier/tags/lifecycle/fallback 等，不含 description/prompt/mcp/skills）；传 `full:true` 或 `includePrompt:true` 返回完整卡；
  - `action:"get"`：返回完整角色卡（`id` 指定）；
  - `action:"suggest"`：按能力打分推荐角色卡（`task` 或 `tags`，`top`）；
  - `action:"status"`：团队开关/角色库状态（启用数、可用维度等）；
  - `action:"mode"`：读写全局默认 `enabled`（传 `enabled` 写盘，省略只读当前默认）。
- **`team_spawn`**（委派与回收，默认 `action:"spawn"`，`action` 可省略；`spawn`/`dispatch`/`prune` 为 lead-only，`wait` 不要求 lead；旧 `team_spawn({ role_id, ... })` 调用保持兼容）：
  - `action:"spawn"`：按 `role_id` 起成员，支持覆盖参数；团队开关开启时无需审批（普通卡/工具卡均可，宿主直连委派被守卫拒绝）；**团队开关关闭时，普通角色卡拉起子代理必须经 DSH 一次性用户审批**（`@deepseek-ai/dsh-user-approval`，ctx 服务 `approval`；仅 `allowed-once` 继续，`rejected`/`cancelled`/`unavailable` 或调用异常一律 `{ok:false,error}` 且不建成员/任务；审批策略 `never` 直接拒绝并提示改 `ask` 或开启团队开关；未挂载审批服务按 `unavailable` 拒绝；无法解析到角色时也先走审批，保守）；**`kind:"tool"` 工具卡免审批直接放行**；`maxMembers` 满时自动回收 `once`→`warm` 成员；返回形状 `{ ok, role_id, target, sessionId, member, agentPreset, brief, plan? }`（v5：`brief:{chars,estTokens,warnings}` 始终返回；带 plan 时 `plan:{path,section,chars,sha256,truncated}`，均不含任务书/切片全文）。角色卡上的 `provider` / `model` / `reasoningEffort` / `maxTokens` 经 `spawnArgsOf(card)` 合并进 `agentOptions`，调用参数（`args`）覆盖优先；`spawnTeammate` 返回 `{ member }` 时自动解包。可选 `plan_path` + `plan_section`（必须成对，缺一 `ok:false` 且不 spawn；详见 5.7）。
  - `action:"dispatch"`：建任务板任务（createTask）→ claim → 按 `role_id` 委派 teammate 的原子化封装，复用 spawn 逻辑；团队关闭时普通角色卡先完成一次性审批再建任务（拒绝则零任务残留、不 spawn），`kind:"tool"` 工具卡免审批直接建任务并 spawn；失败 best-effort release 任务、claim 失败 delete 任务；返回 `{ ok, taskId, task, ...spawnResult }` 或 `{ ok:false, error }`；`name` 省略时由 role_id 生成唯一成员名；需要 fork/临时覆盖模型仍用 `action:"spawn"`。v5：`dispatch` 同样支持 `plan_path`/`plan_section`（坏参数在 createTask 之前返回 `ok:false`，零任务残留），返回的 `brief`/`plan` 元数据随 `spawnResult` 保留；原 `subject`/`description`/`writeScopes`/`blockedBy` 行为不变。
  - `action:"prune"`：手动回收；`target` 指定时忽略 lifecycle、只回收该成员（忙碌/有待办任务的成员仍跳过）；不指定 `target` 时 `keep` 卡跳过，`once` 优先于 `warm` 回收。
  - `action:"wait"`：阻塞等待成员完成或状态变化；`timeout_ms` 10000..3600000（**默认 300000**，越界夹到范围），可选 `target`；返回 `{ ok, waitedMs, timedOut, target?, activeCount, members? }`（`members` 为 `[{name,status,phase}]`）；**禁止短轮询**。v6 修复：真实宿主中 `ctx.agentTeams` 是 inject 保护的 getter（未 inject 读取会抛错），`wait` 现统一经安全取服务函数（`helpers.services?.agentTeams` 优先，其次 try/catch 取 `ctx.agentTeams`）；`team_role`/`team_review`（verdict/visual/hard）等路径同样走该函数。v6.1：全部 active 成员结束且未超时（`ok:true, timedOut:false`）的返回对象额外带短 `hint` 字段（中文约 50 字：只跑任务书给定验收/公共测试一次、失败只读相关文件、不要新建 verify 脚本或临时测试、不要重读全部实现）；timeout 返回不加该字段，既有字段不变。
  - `spawn`/`dispatch`/`prune` 返回的 `member` 为精简字段（仅保留 name/role/phase/status 等短字段）。
- **`team_review`**（评审与治理）：
  - `action:"verdict"`：落库评审裁决（`verdict: pass|needs_revision|reject` + `findings`，按 `taskId` 记账）；可选 `gate:"llm"|"auto"|"self"`（默认 `"llm"`）与 `acceptance`（写入评审台账）；`gate:"auto"` 时 `reviewer` 默认 `acceptance-gate`、无需 `executedBy`、`findings` 可为空；`gate:"self"`（v5）时 `reviewer` 默认 `self-review`、跳过 `isSelfReview` 拒绝与 `executedBy`/`reviewer` 必填硬检查、`findings` 可为空、仍写台账（`gate:"self"`、保留 `acceptance`）；`gate:"llm"` 保持独立 LLM 评审语义，且 v7 收紧：`reviewer` 必须非空，且不能是 `lead`/leadSessionId/`self-review`/`acceptance-gate`/`executedBy`；违反直接拒绝且不写台账（普通任务用 `gate:"self"`/`"auto"`）。needs_revision 无 findings 仍拒绝。三种 gate 都遵守「未修 SEV1/SEV2 不能 pass」；`kind:"visual"/"aesthetic"` 的 reviewer 资格校验不放宽。台账行含 `gate` 与 `acceptance`，返回带 `gate`/`acceptance`。
  - `action:"visual"`：视觉验收分流（V1 视觉核对 / V2 美学终审）。
  - `action:"hard"`：困难任务状态机（NORMAL/HARD_PLAN/HARD_EXEC/HARD_SOLO）；子动作参数 `hard_action: status|enter|report`（默认 `status`），例 `team_review({action:"hard", hard_action:"enter", taskId, mode})`；`status` 在团队关闭时仍只读放行。
  - `action:"fallback"`：评审者起不来/需换更强执行卡时的兜底选人。
  - `action:"diagnose"`：子代理失败诊断（按 sessionId 取错误/结束原因）。

旧工具名全部废弃（原 13 工具中除 `team_spawn` 外的 12 个）：`team_roles_list`、`team_role_get`、`team_role_suggest`、`team_mode_status`、`team_review_verdict`、`team_visual_plan`、`team_hard_mode`、`team_fallback_plan`、`team_diagnose`、`team_mode_global`、`team_prune`、`team_dispatch`（对应能力见上面 `action`）。原生 `spawn_teammate` 仅作兼容保留。

其他：

- `team:tool-workers` 注入段：存在工具卡即显示；团队开关关闭时也显示。
- 角色卡不注入子会话：worker 子会话不注入 team 协议/名册，只拿裁剪工具面；team 协议/名册只给 lead。
- HTTP 路由：`GET /dsh-subagent-rolematrix/traits` → `{ ok:true, groups, traits }`（非 GET 405）；`GET /dsh-subagent-rolematrix/mcp` → `{ ok, servers: [{ serverName, transport, enabled }], warnings }`；`POST /dsh-subagent-rolematrix/prune`（仅 loopback，body 带 sessionId）。

### 5.2 工作流分级（M0 / M1 / M2）

- **M0（默认）**：单文件 / 机械改 / 明确验收 → Lead 自己做，不 spawn、不评审。
- **M1**：单 worker + 确定性验收；改动 ≤2 文件、无安全/视觉/跨模块风险且验收命令全绿 → 用 `gate:"self"` 记 lead 自检并落库（`gate:"auto"` 保留兼容）；验收有疑点/范围外 → 走 `gate:"llm"` 独立评审。
- **M2**：跨 ≥3 文件 / 需求模糊 / 高风险 / 不可逆 / 视觉 / 对外交付 / 验收有疑点 → 规划 + worker + 独立评审（`gate:"llm"`）。
- 旧「实现类任务必须先委派」的强制规则已取消；先判断是否 M0，只有上下文隔离/并行收益明显才 M1，M2 才需要多角色。
- 委派前用 `team_role({action:"suggest"})` 选卡（需要时），`team_task({action:"get"})` 只读台账。

### 5.3 并行委派（fan-out）

- 适用：≥2 个互不依赖、`writeScope` 不重叠的子任务。**同一轮并发**多次 `team_spawn`（`action:"spawn"` 或 `"dispatch"`，默认非阻塞）；Lead 同时做自己的独立工作，随后用 `team_spawn({action:"wait", timeout_ms:300000})` 一次等完（默认即 300000）。**禁止先等一个再派下一个**，禁止短轮询 `wait_agent` / `list_agents`；同一文件写集重叠或同一本地串行模型不并行。
- Lead 等待期间做什么：读方案/文档、写验收命令、改不重叠的独立模块、准备集成检查（只跑任务书给定验收/公共测试，一次；失败最小修复后复跑一次；v6.1：即使任务书说可自查/临时目录，也不新建 verify/test/probe 脚本或临时夹具、不补写测试，临时检查用 `node -e` 单行 ≤2 次或只读失败文件）。
- 约束：
  - 同一文件写集不重叠（各任务 writeScope 互斥）；
  - 同一本地串行模型（本地 Qwen）不并行（请求串行排队，要并行需云端算力）；
  - 并发成员数 ≤ `maxMembers`；
  - 子代理不再委派团队流程，reviewer 只读 diff + 验收输出。

示例：

```
// 同一轮并行派发两个写集不重叠的子任务（默认非阻塞）
team_spawn({ action:"spawn", role_id:"executor-a", prompt:"<四段极简合同，写 src/a.js>" })
team_spawn({ action:"spawn", role_id:"executor-b", prompt:"<四段极简合同，写 src/b.js>" })
// Lead 继续做独立工作：读文档 / 写验收命令 / 改独立模块
// 一次性等待（可选 target；禁止短轮询）
team_spawn({ action:"wait", timeout_ms:300000 })
```

### 5.4 子代理合同（极简四段 + 上下文包）

- 任务书四段：**目标** / **允许改的文件**（writeScope）/ **验收命令** / **回执**（一行 JSON ≤500 字 + report 路径）；另附**上下文包**（已知事实、已读清单、关键 hash）。任务书推荐 ≤1600 字符（硬上限 1800，超长只由 brief lint 警告），引用文件 ≤5 个。模板见 `docs/handoff-templates.md`。
- 子会话不注入 team 协议/名册，也不注入团队入口指令；只向其注入 `team:worker-directive`（静态纪律，v6.1 ≤400 字符，实测 228）：按规格一次 write 写完整文件；单模块 ≤10 步、最多 1 次集中修复编辑；只跑一次任务书给的验收/公共测试，禁止新建临时测试/probe/夹具或额外验证脚本；只读分配到的 spec 节/必要文件与目标段，不重读已读全文、不重复已给检查、不通读其他模块；不做无关重构、只改 writeScope；缺信息在回执 `notes`/`needs_section` 说明；结束只回一行 JSON（≤500 字，完整报告写 report 文件）。
- worker 只挂裁剪工具面（preset 工具面 + 全局工具面裁剪，见 5.8）。
- reviewer（`gate:"llm"`）只读 diff + 验收输出 + plan 切片，不写/改文件、不建临时测试、不跑全量测试，≤5 条 findings、≤8 步、≤1 轮返工，不重读全 plan/通读文件。
- Lead 验收硬纪律（v6.1）：即使任务书说可自查/自查脚本放临时目录，也禁止新建 verify/test/probe 脚本文件或临时夹具、不补写测试；只跑任务书给定验收命令/公共测试（一次；失败最小修复后复跑一次）；临时检查用 `node -e` 单行（≤2 次）或只读失败相关文件，不重读全部实现；不用 write 新建验证脚本、不反复 edit 脚本；Lead 优先承担一个独立写集或只做验收，不另写自检套件。不要把规格全文贴进 prompt（用 `plan_path`+`plan_section` 或路径+节号）。
- 完整报告写文件，正文只回一行 JSON（模板见 5.6）。

### 5.5 分层评审门禁（gate:self / gate:auto / gate:llm）与审计

- **`gate:"self"`（v5，v6 的默认推荐）**：确定性验收全绿、无高风险/视觉/对外交付/验收疑点时，由 lead 对照验收证据自检落库：`team_review({action:"verdict", taskId, gate:"self", verdict:"pass", acceptance:"node --test => 全 pass"})`。`reviewer` 缺省 `self-review`，跳过 `isSelfReview` 与 `executedBy`/`reviewer` 必填硬检查，`findings` 可为空；仍写评审台账（`gate:"self"`、保留 `acceptance`）。M1 默认走 self；M2 也只把高风险/视觉/交付/验收疑点交给 llm。
- **`gate:"auto"`（兼容保留）**：确定性验收门禁，`reviewer` 缺省 `acceptance-gate`，`findings` 可为空，仍写台账（`gate:"auto"`、保留 `acceptance`）。
- **`gate:"llm"`（仅高风险/视觉/对外交付/验收有疑点）**：独立 reviewer 评审，只读（不许写/改文件、不建临时测试、不跑全量测试），只读 diff/验收输出/切片；自评（reviewer=executedBy）、缺 `executedBy` 的 pass、needs_revision 无 findings 均被拒绝，受 ≤5 findings、≤8 步、≤1 轮返工约束；`kind:"visual"/"aesthetic"` 的 reviewer 资格校验照旧。
- **用了 teammate 仍必须 `team_review({action:"verdict"})` 落库**（无论 self/auto/llm）。
- 三者共同规则：带未修 SEV1/SEV2 的 `verdict:"pass"` 一律拒绝；台账只增不删，`gate` 与 `acceptance` 字段保留审计。
- 常用验收命令：`node --test test/*.test.mjs`、`node scripts/team.mjs verify`（测试数以实际输出为准，不在此写死）。

### 5.6 输出摘要 / 极简回执

- 工具输出默认摘要化：`team_role action:list` 不含 prompt/完整描述（需时传 `full`/`includePrompt`）；长内容落文件只给路径。
- 任务书推荐 ≤1600 字符（>1800 触发 `brief_too_long` 警告，不阻断）；`team_spawn`（spawn 与 dispatch）返回 `brief:{chars,estTokens,warnings}`（不含全文）。M2 由 Lead 先写简短 PLAN（≤15 步）再并行派单；验收时 Lead 即使被任务书允许自查，也禁止新建 verify/test/probe 脚本或临时夹具、不补写测试，只跑任务书给定验收命令/公共测试（一次；失败最小修复后复跑一次），临时检查用 `node -e` 单行（≤2 次）或只读失败文件。回执一行 JSON ≤500 字 + report 路径，例如：

  ```
  {"status":"ok","files":["lib/x.js"],"verify":"node --test test/x.test.mjs => 12 pass / 0 fail","result":"一句话结论","notes":"偏差/未决","report":"D:/DSH/workspace2/tmp/team-reports/task-1.md"}
  ```

- 不在正文贴完整测试日志/代码/diff；lead 不复述 diff。
- brief lint 警告码（只警告，不阻断、不截断）：`brief_too_long`（>1800 字符）、`missing_acceptance`（无 验收/test/命令 等关键词）、`missing_write_scope`（无 writeScope/只改/允许改/文件白名单/禁改/禁区）、`missing_context_packet`（无 已知/已读/上下文/背景/hash）。`estTokens` 为粗估（CJK≈1 token/字，其他≈4 字符/token）；`chars/estTokens` 统计 Lead 的 `prompt` 参数（不含角色卡固定 prompt 与 plan 切片）。

### 5.7 plan 切片（plan_path + plan_section，v5）

- 用途：长 PLAN.md 只把 worker 负责的一节注入任务书（progressive disclosure），不把整份 plan 塞进 prompt。`team_spawn` 的 `spawn` 与 `dispatch` 都可用。
- 成对校验：`plan_path` 与 `plan_section` **必须成对**；缺一返回 `{ok:false,error:"plan_path 与 plan_section 必须成对提供"}`，不 spawn；`dispatch` 在 createTask 之前校验，不产生任务残留（零副作用）。
- 标题匹配：按 Markdown 标题文本匹配；`plan_section` 可带/不带 `#`；先精确相等，再按包含匹配（大小写不敏感）；提取包含起始标题，止于下一个同级或更高级标题之前。空 section、找不到标题、文件读不到 → `{ok:false,error}`（可读错误，无半成品）。
- 注入格式：切片以 `\n\n[Plan slice <basename>#<section> sha256:<sha256 前 12>]\n<slice text>` 追加在任务书后；上限 8000 字符，超出截断并 `truncated:true`，sha256 为返回切片的 SHA-256 前 12 位十六进制。
- 返回元数据：`plan:{path,section,chars,sha256,truncated}`（不含全文；无 plan 参数时不返回该字段）。
- 协议：Lead 只注入 worker 负责的一节；worker 缺信息在回执 `needs_section`/`notes` 说明，不自行通读全 plan。

示例：

```
// 1) spawn：只注入 PLAN.md 的「2. 实现」节
team_spawn({
  action: "spawn", role_id: "executor-ds", name: "w1",
  prompt: "目标：实现第 2 节。writeScope：lib/a.js。验收：node --test test/a.test.mjs（期望全 pass）。已知：hash=abc；已读 lib/a.js。",
  plan_path: "D:/DSH/workspace2/PLAN.md", plan_section: "2. 实现"
})
// 注入后的任务书尾部：
// ...任务书正文
//
// [Plan slice PLAN.md#2. 实现 sha256:abcdef123456]
// ## 2. 实现
// （该节正文，至下一个同级/更高级标题前）
// 返回：{ ok:true, ...原有字段, brief:{chars,estTokens,warnings},
//          plan:{path:"D:/DSH/workspace2/PLAN.md", section:"2. 实现", chars, sha256:"abcdef123456", truncated:false} }

// 2) dispatch 同理（先校验 plan，再建任务并认领）
team_spawn({ action: "dispatch", role_id: "executor-ds", subject: "S", description: "D",
             prompt: "…任务书…", plan_path: "D:/DSH/workspace2/PLAN.md", plan_section: "2. 实现" })
```

### 5.8 子代理全局工具面裁剪（v5）

- 机制：`apply()` 注册 `ctx.on("agent/created", ...)`；对 `isChildSession(agent)`（`parentSession` 或 `delegationDepth>0`）且能从 `session.header.agentPreset` 或 `agentPresets.composedPreset(agent / agent.ctx)` 解出 `role-<id>` 的子代理，按角色卡 `tools` 映射全局工具 allowlist，与子代理 scoped `tools.view(agent).restrictableNames` 求交后调用 `tools.restrict({ allow })`。
- 映射表：`read`→`read`；`readImage`→`read_image`；`write`→`write`；`edit`→`edit`；`applyPatch`→`apply_patch`；`search`→`glob` + `grep`；`pwsh`→`pwsh`；`bash`→`bash`。`cakewalk`/`matlab`（MCP）不映射全局名（由 role preset 以 scoped 方式挂载，restrict 不影响 scoped 工具）；`run_code` 为保留名，不列入 allowlist。
- 默认与例外：工具卡无 `tools` 时用默认 `{read,write,search,pwsh}`；普通角色卡无 `tools`（不裁剪）不 restrict；`tools:{}` → allow 为空（只保留 scoped 工具）；映射出的名字与已知名单一个都不匹配时跳过裁剪，避免误删全部全局工具。
- 开关与容错：`config.restrictChildTools` 默认 `true`；每个 agent 只应用一次（WeakSet）；restrict 失败 / API 缺失只 `console.warn` 并放行（fail-open），不阻断 spawn。
- 预期效果：子代理不再带入 `team_*`、`spawn_teammate`、web/jobs/workflow 等 30+ 个无关全局工具（实测基线每子代理每轮工具 schema 约 30,974 字符/42 工具；目标约 9,000 字符/8 个全局工具 + scoped skill/MCP），并减少无关工具误用。

## 6. CLI（scripts/team.mjs）

零依赖纯 Node ESM，`node scripts/team.mjs <命令> [选项]`，退出码 0/1。角色文件路径取 `DSH_TEAM_ROLES_FILE`，缺省为 `~/.dsh/teams/roles.json`（`DSH_TEAMS_DIR` 可改数据目录）；角色文件可为 `{ version, roles }` 对象或裸角色数组（裸数组按 `version: 1` 处理）。通用选项：`--json`（机器可读输出，错误时输出 `{ ok:false, error }`）、`--strict`（仅 doctor）；`roles add/set` 另支持 `--file <json>`（或 `--file=<json>`）与 `--dry-run`，`roles export` 支持 `--out <file>`（或 `--out=<file>`）。

- `doctor`：只读体检（Node 版本、必需文件、package.json bin/scripts/files/type、lib 导出、`~/.dsh/teams/` 数据文件存在性、当前角色文件结构校验、team-core.patch.yml 非空）；默认仅 FAIL 退出 1，可选文件缺失记 WARN；`--strict` 时 WARN 也退出 1。新增的 `roles-file` 检查对当前角色文件（`DSH_TEAM_ROLES_FILE` 或默认路径）做结构校验：合法 JSON、`roles` 为数组（裸数组亦可）、每个角色有非空 `id`/`provider`/`model`；合法记 PASS、缺文件记 WARN、非法 JSON 或结构错误记 FAIL（`doctor` 退出 1）。
- `verify`：node --check 各入口 + 单元测试（**排除 cli.test.mjs 防递归**；`DSH_TEAM_CLI_VERIFY=1` 时跳过测试步骤；tarball/裁剪安装中无 `test/` 目录时该项记 skipped 而非 fail）+ package.json 解析 + `npm pack --dry-run` tarball 自检（要求含 model-allowlist.json / scripts/team.mjs / lib/traits.mjs / lib/prompt-profiles.mjs / lib/host-bridge.mjs / team-core.patch.yml 且无 .bak）+ lib/index.js 导入校验。输出 `SUMMARY pass=N warn=N fail=N`，以实际运行结果为准。
- `traits`：按组列出 22 条词条；`--json` 输出 `{ok,groups,traits}`。
- `prompts`：compact/standard/minimal 的 protocol/entry 字符数与相对 standard 的节省比例；`--json` 输出各档指标。
- `roles`（无子命令）：读 `DSH_TEAM_ROLES_FILE` 或 `~/.dsh/teams/roles.json`，输出 total/enabled/enabledIds/摘要；文件缺失 exit 0 + WARN，非法 JSON exit 1。
- `roles export --out <file>`：读取当前角色文件，把 `{ version, roles }`（`version` 取原值或 1，角色全部字段原样保留）写到 `<file>`，父目录不存在时自动创建；`--json` 输出 `{ok,out,version,roles,bytes}`；角色文件缺失/非法 JSON 时非零退出且不创建输出目录。
- `roles add <id> --file <json>` / `roles set <id> --file <json>`：`<json>` 为一个角色对象，`id` 取命令行参数（覆盖文件内 `id`），其余字段原样保留。
  - 校验：`name`/`provider`/`model` 必须为非空字符串；`provider` 必须存在于 `model-allowlist.json` 且 `model` 在该 provider 的白名单数组内；`add` 要求 id 不存在（按原顺序追加到末尾），`set` 要求 id 已存在（原位替换，其它角色不变）。
  - `--dry-run`：完成全部校验后只打印计划（文本 `DRY-RUN add ...`，`--json` 为 `{ok,dryRun:true,action,id,provider,model,file,role}`），**不写角色文件、不建备份、不建目录**。
  - 真实写入：先在角色文件同目录生成备份 `<角色文件路径>.bak-<时间戳>`（本地时间 `YYYYMMDD-HHMMSS`，同秒重名自动追加 `-2`/`-3`，内容为写入前原文件字节；原文件不存在时 `add` 生成空备份），再以 `{ version: 原 version 或 1, roles: [...] }` 经同目录临时文件 + `rename` 原子写回；成功后 `--json` 输出 `{ok,action,id,file,backup,roles}`。
  - 错误路径：必需字段缺失/为空、模型或 provider 不在白名单、`--file` 非对象/非法 JSON、`add` 重复 id、`set` 不存在的 id、角色文件非法 JSON/结构错误 → 非零退出（1），不写角色文件、不建备份。角色文件缺失时 `add` 视为空列表（`version: 1`），`set` 非零退出。

示例：

```
node scripts/team.mjs roles export --out ./roles-export.json
node scripts/team.mjs roles add my-role --file ./my-role.json --dry-run --json
node scripts/team.mjs roles add my-role --file ./my-role.json
node scripts/team.mjs roles set my-role --file ./my-role.json --json
node scripts/team.mjs doctor --json
```

package.json 的 `"bin": { "dsh-subagent-rolematrix": "./scripts/team.mjs" }` 与 scripts `test`/`verify`/`doctor`；`files` 含 scripts/team.mjs、lib/traits.mjs、lib/prompt-profiles.mjs、lib/host-bridge.mjs、model-allowlist.json、docs/handoff-templates.md、docs/parallel-workflow.md，以及 lib/tool-scope.mjs、lib/plan-slice.mjs、lib/brief-lint.mjs 等。运行示例：

```
cd <repo>
node scripts/team.mjs doctor
node scripts/team.mjs verify --json
```

## 7. 工具子代理（工具卡）与主会话 MCP（v8 轻量化）

- **定位**：工具子代理（MCP worker）只服务**机械、大量、重复、低难度、很费 token** 的 MCP 操作（如批量任务/长列表/大 schema 批处理）；**不建议**用于 Blender 视觉迭代、MATLAB 小 schema、普通交互或需要大量与 lead 交流的任务。
- **主会话 MCP 与 mcp-lazy 的关系**：v8 起本插件不再自动接管/卸载主会话 MCP——不调用 `planMcpOffload`/`applyMcpOffload` 修改宿主 cordis/profile 行，不读写 `~/.dsh/teams/mcp-offload.json`（`DSH_TEAM_MCP_OFFLOAD_FILE` 不再使用），刷新/启动/改配置也不会自动 disable/enable 主 MCP 行。**主会话 MCP 完全由懒加载 MCP 插件（mcp-lazy）管理，本插件不禁用它**；`GET /dsh-subagent-rolematrix/mcp` 只做只读检测供设置页展示。
- **工具卡能力保留**：角色卡可选一个 MCP server；spawn 时用宿主检测到的该 server 配置生成 worker preset（MCP 行 + 工具面 + `team-mcp-worker` skill + 额外 skills）；团队开关关闭时工具卡仍免审批，工具仍为 5 个 `team_*`。
- 工具卡 preset 始终带 MCP 行：根行启用与否都从 config 读取（MCP 行 config 走白名单 + `failOnStartupError: false`）；spawn 映射：`~/.dsh/teams/team-spawns.json`。
- `lib/mcp-servers.mjs` 的 `planMcpOffload` 仅作为 deprecated 纯函数保留导出（兼容旧调用），插件运行路径不再调用。
- HTTP 路由：`GET /dsh-subagent-rolematrix/mcp`（返回已检测 MCP 服务器列表 `{ ok, servers: [{ serverName, transport, enabled }], warnings }`）、`POST /dsh-subagent-rolematrix/prune`（仅 loopback，body 带 sessionId）。

## 8. skills

- 内置 skill `team-mcp-worker` 与 `team-workflow` 经 `ctx.skills.register` 注册，disposer 随插件卸载清理。
- `team-workflow`：修复了注册对象 `source` 字段（必须是字符串）后可在 skill 工具中正常加载；内容压缩到 ≤1500 字符，只保留复杂任务规则与文档链接；compact prompt 改为「需要细则时加载」，不再强制每次加载（不加载也能按 compact 协议工作）。
- 工具卡自动匹配 `mcp-<server>*` skill + 卡上额外 skills；preset 需要时附 `@deepseek-ai/dsh-tool-skill` 行。

## 9. 测试

```
cd <repo> && node --test test/*.test.mjs
node scripts/team.mjs verify
```

tarball 自检：`npm pack --dry-run` 应产出 `dsh-subagent-rolematrix-<version>.tgz`，`files` 清单内的文件齐全（含 lib/host-bridge.mjs 与 docs/*.md）、无 `.bak`/测试残留；`node scripts/team.mjs verify` 内含同等的 pack 检查。测试与 verify 通过数随版本变化，以实际输出为准。

测试文件：`test/backend-v1.test.mjs`（v1 后端契约）、`test/backend-v2.test.mjs`（提示词分层/词条库/自动回收等）、`test/client-ui.test.mjs`（前端静态 + 行为断言，含最近使用词条分组与角色卡搜索）、`test/cli.test.mjs`（CLI）、`test/roles-write.test.mjs`（roles export/add/set、dry-run、白名单与必需字段拒绝、备份/原子写、doctor 角色文件校验）、`test/token-architecture.test.mjs`（token 架构/门禁/提示词预算）、`test/v5.test.mjs`（v5：工具映射与 `agent/created` 裁剪、fail-open、worker directive 仅子代理注入、brief lint、plan 切片与截断、spawn/dispatch 注入与零副作用、gate:self 与 llm 回归、提示词预算）、`test/v6.test.mjs`（v6：`ctx.agentTeams` getter 抛错时经 inject 服务仍可 wait/verdict/visual；wait 默认 300000；team-core 不再 insert tool-agent-team；worker directive ≤400 与 ≤10 步/1 次集中修复/禁建临时测试；并行/评审瘦身/gate:self/llm 文案与预算；v6.1：wait 完成 hint、Lead 验收硬纪律/不写自检套件/禁 verify 脚本/node -e ≤2 次、worker ≤10 步）、`test/role-card-helpers.test.mjs` 等。

## 10. 文档

- `docs/handoff-templates.md`：子代理任务书（极简四段）与一行 JSON 回执模板。
- `docs/parallel-workflow.md`：并行委派（fan-out）模板与约束。

## 11. 已知限制 / 待办

- 未做真实 DSH headless 端到端冒烟（本轮验证仅单测/CLI；子代理工具 42→目标集合、team_spawn 正常完成任务的真实 headless 冒烟与基准实验另见报告）。
- CLI 写操作范围：`doctor`/`verify`/`traits`/`prompts` 与 `roles`（无子命令摘要）仍只读；`roles add/set` 会写 `DSH_TEAM_ROLES_FILE`（或默认 `~/.dsh/teams/roles.json`），写前必生成 `.bak-<时间戳>` 备份、经白名单与必需字段校验、支持 `--dry-run`、原子写回；`roles export --out` 仅写指定输出文件。`model-allowlist.json` 为只读白名单，CLI 不修改它。
- 自定义词条 UI 未做（词条库为内置只读）。
- 设置节无 sessionId，故 UI 暂无回收按钮（`POST /dsh-subagent-rolematrix/prune` 已备好，等接入点）。
- 定时回收的 interval 修改需重载插件才生效（每 tick 重读 autoPrune 与阈值，但 interval 在 apply 时固定）。
- idle 依据会话文件 mtime，非实时活动追踪；高级策略（如按消息活动）未做。
- 包名沿革：v7 及以前 `dsh-team-roles` → v8 `dsh-subgant-rolematrix`（0.3.0，拼写笔误）→ 0.4.0 起 `dsh-subagent-rolematrix`。旧名升级由 `install` 命令自动迁移；正式发布流程后续再定。
- team-core 的 `agent-team`/`ui-agent-team` 需用户自行叠加（未自动进 bundle patch，以免与既有手动挂载重复）；v6 起不再挂 `tool-agent-team`，profile 已有该行须 `disabled: true`。
- v6 的修复/提示词收紧基于 L1 基准分析；真实 headless 冒烟与基准实验另见报告（见 9 节说明）。
- 同一本地串行模型（本地 Qwen）不能真正并行，fan-out 只对互不依赖且写集不重叠的子任务有意义。

## 12. 模型体验 / Token / KV Cache（v7）

- **模型看到什么**：lead 只看到 5 个团队工具（其他全局工具照常）；子代理只看到角色卡裁剪后的 7 个角色工具，不注入团队协议/名册/工具卡；工具返回紧凑单行 JSON。
- **Token 影响**：固定工具声明从官方 9 团队工具降到 5 个；v7 新增的 `team_comm`/`team_task` 仅 lead 可见，子代理零增量；worker 指令 ≤400 字符、flow skill 按需加载；协议/entry 预算见第 11 节。
- **KV Cache 影响**：v7 把 lead 团队协议 `team:roles-workflow` 从 `systemPrompt.section` 移到 `systemPrompt.context`（runtime-context 快照）。切换会话团队开关或热改角色提示词时，不再改写 system prompt 前缀；动态上下文按变化追加快照。team:mode 仍为独立 context；tool-workers/worker-directive 保持 section（仅 lead/子代理静态文本）。

## 13. 已知限制与延期工作

- `team_task` 不额外做 lead-only 校验，权限由 `agentTeams` 服务执行（任何成员可建/改自己有权操作的任务）；`team_spawn dispatch` 仍是创建+claim+spawn 的原子封装。
- `team_comm interrupt` 只中断当前轮，不删除排队消息；任务归属不变（与官方语义一致）。
- 子代理默认没有 `team_*` 工具（v5 工具面裁剪）；需要 worker 间直接通信或自主更新任务板时，必须在角色卡 `tools` 里显式放开对应 team 工具（并承担 schema/token 成本）。
- runtime-context 条目按变化追加快照，不替代压缩；极长会话仍受上下文预算约束。
- 未实现 worktree/文件锁隔离（共享 checkout；写集重叠仅任务板 `writeScopeWarnings` 警告）；共享路径冲突需调用方自行避免。
- 本地 Qwen 串行服务不能真正并行；fan-out 仅对独立写集有意义。
- 仍未内置官方式 Web 成员/任务看板 UI；继续复用官方 `ui-agent-team`（需核心 overlay 或官方 profile 提供 `agent-team`/`ui-agent-team`）。

## 14. team-core.patch.yml

随包提供 `team-core.patch.yml`（**不自动加载**），内容：

- 3 条 legacy disable：`tool-subagent-control` / `tool-subagent` / `tool-subagent-fork`（由 Team 工具接管）；
- insert `agent-team`（`@deepseek-ai/dsh-experimental-agent-team`，config：`maxMembers: 32`、`maxTasks: 256`、`maxMessageBytes: 65536`、`disposalTimeoutMs: 5000`）；
- insert `ui-agent-team`（`@deepseek-ai/dsh-experimental-client-ui-agent-team`）；
- **v6 起不再 insert `tool-agent-team`**：团队成员委派由本插件自带的 `team_role` / `team_spawn` / `team_review` 承担；`tool-agent-team` 会再挂一套旧团队工具 + 旧长提示词（重复计费、撑大工具 schema）。若 profile 其它地方已有 `tool-agent-team` 行，请显式 `disabled: true`。

用法与「不要重复挂载」的说明写在该文件顶部注释里。

## 15. 故障排查

- **设置页不出现 / 团队开关缺失**：确认 `node scripts/team.mjs install --profile web --write` 已执行且 profile `cordis.patch.yml` 含 `dsh-subagent-rolematrix` 行；重启 DSH。旧名残留（`dsh-subgant-rolematrix`）时重跑 install 自动迁移。
- **`team_spawn` 报 `cannot get property "agentTeams" without inject` 或 spawn 失败**：profile 缺 `agent-team` 服务；用 install 命令补插，或手动挂载 `@deepseek-ai/dsh-experimental-agent-team`（见 team-core.patch.yml）。
- **stock 宿主上子代理拿不到角色卡的模型/prompt**：查看 `team_role({action:"status"})` 的 `host.presetBridge`——`attached:false` 或带 reason 时说明 `lib/host-bridge.mjs` 未能包装 `subagents.startActivation`（服务缺失/attach 失败）；桥接失败只降级不报错，角色卡字段可能不生效。
- **`team_spawn` 报 Team member limit**：宿主 `agent-team.maxMembers` 低于插件 config 的 `maxMembers`；把宿主上限调大（建议 32）或先 `team_spawn({action:"prune"})`。
- **团队开关关闭时普通卡拉不起子代理**：属预期——需 DSH `dsh-user-approval` 一次性审批；策略 `never` 会直接拒绝，改 `ask` 或开启团队开关。
- **词条下拉为空/旧样式错乱**：后端未重载时 `GET /dsh-subagent-rolematrix/traits` 404，client 静默用内嵌 22 条回退库；旧 CSS 标签（`dsh-team-roles-css`/`dsh-subgant-rolematrix-css`）会在 `installCss()` 时自动刷新并迁移到新 id，刷新页面即可。
- **verify/doctor 失败**：`node scripts/team.mjs doctor --strict --json` 看具体 FAIL 项；常见为 profile 路径不对（`--profile` 默认 web）或 `package.json` bin/files 被手改。

## 附：文件结构

- `lib/index.js`：后端插件主体（角色卡存储、5 个 `team_*` action 工具、HTTP 路由、内置 skill；v8 不再自动 offload 主会话 MCP）。
- `lib/client.js`：前端 bundle（设置页、Tip、卡片渲染；手写 React.createElement，无 JSX）。
- `lib/prompt-profiles.mjs`：提示词分层（PROMPT_PROFILES、compact/minimal 片段、TEAM_WORKFLOW_SKILL、TEAM_WORKER_DIRECTIVE、resolvePromptFragments）。
- `lib/tool-scope.mjs`（v5）：角色卡 tools → 全局工具映射、role id 解析、allowlist 求交、`restrictChildAgent`（WeakSet 一次应用、fail-open；纯函数可单测）。
- `lib/plan-slice.mjs`（v5）：`extractPlanSlice` / `loadPlanSlice`（8000 字符截断、sha256 前 12）/ `composeSpawnPrompt`（注入头部与元数据）。
- `lib/brief-lint.mjs`（v5）：`lintBrief(text)` → `{chars, estTokens, warnings}`（1800 阈值与四类警告码，不阻断不截断）。
- `lib/traits.mjs`：词条库（TRAIT_LIBRARY 22 条、TRAIT_GROUPS、TRAITS_ROUTE、traitsPayload）。
- `lib/host-adapter.mjs`：DSH 0.3 适配层（HOST_COMPAT；可选服务经 ctx.inject）。
- `lib/mcp-servers.mjs`：MCP 服务器发现 / 工具卡配置（mcpServerConfigs；`planMcpOffload` 仅 deprecated 保留，插件不再调用）。
- `lib/tool-cards.mjs`：MCP skill 匹配 / 技能解析 / worker 提示段（team:tool-workers）/ persona / pruneCandidates（含 idle 阈值）/ normalizeAutoPruneConfig / sessionLastActiveMs / startAutoPruneTimer / 内置 skill 文本；`isTrim` 在 `lib/index.js`。
- `scripts/team.mjs`：CLI（doctor/verify/traits/prompts/roles，含 roles export/add/set，零依赖）。
- `lib/handoff-schema.mjs` / `lib/hard-mode.mjs` / `lib/roles-mirror.mjs` / `lib/verdict-gate.mjs`：交接 schema、困难模式、角色镜像、评审闸门等辅助模块。
- `cordis.patch.yml`：bundle patch，仅插入 `dsh-subagent-rolematrix` 一行。
- `team-core.patch.yml`：agent-team overlay（agent-team + ui-agent-team；v6 不再挂 tool-agent-team；随包分发，不自动加载）。
- `docs/handoff-templates.md` / `docs/parallel-workflow.md`：交接模板与并行委托模板。
- `test/`：`node --test test/*.test.mjs`（backend-v1、backend-v2、client-ui、cli、host-bridge、roles-write、role-card-helpers、token-architecture、v5、v6 等）；通过数以实际输出为准。
- `lib/host-bridge.mjs`（v0.4.0）：stock 宿主运行期兼容桥（包装 `subagents.startActivation` 注入 agentPreset/agentOptions；`status()` 供 `team_role` status 展示）。
- 历史版本备份：`D:/DSH/dsh-backups/team-roles-before-20261215-221511/`；v5 改动前备份 `D:/DSH/dsh-backups/team-roles-before-20261216-032903/`；0.4.0 更名前备份 `D:/DSH/dsh-backups/20261217-rename-before/`。
