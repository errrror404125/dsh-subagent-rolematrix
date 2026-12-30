# dsh-subagent-rolematrix 原生功能增强改造计划（历史计划归档）

状态：**已实施**——0.5.0 切换到 DSH 原生协作基座并收敛重复工具，0.6.0 完成工具子代理与 MCP worker 清理、改组为原生增强插件。本文件是 2026-12-30 的改造计划与决策记录，下文阶段与文件清单均为当时快照，不再逐条维护；现行定位与行为以 [README](../README.md) 和 [CHANGELOG](../CHANGELOG.md) 的 0.6.0 条目为准。

后续变化（0.6.0）：计划中列为「保留」的 `lib/mcp-servers.mjs` 与工具子代理（工具卡、MCP worker、`team-mcp-worker` skill）已进一步删除；插件不再生成 MCP 行或检测宿主 MCP，原生 MCP 统一由 profile 的 `@deepseek-ai/dsh-mcp-client` 配置 `toolLoading: on-demand` 承担。

日期：2026-12-30

## 1. 结论

DSH 0.4 的原生智能体协作已覆盖插件的委派、通信、任务板、团队模式、上限/模型设置等大部分能力。
改造方向：**原生能力归原生，插件只保留两层增强**：
1. **角色层**：角色卡（人格、工具面裁剪、技能、MCP、模型/思考强度偏好）编译为原生 Agent Preset，并提供按任务推荐角色。
2. **质量层**：brief lint、plan 切片、评审门禁与台账（self/auto/llm、visual、hard、diagnose）、提示词分层与工作流 skill。

## 2. 与原生功能的重合矩阵

| 插件能力 | DSH 0.4 原生对应 | 重合度 | 处置 |
| --- | --- | --- | --- |
| `team_spawn` 的 spawn/dispatch/wait/prune | `subagent` / `subagent_fork`；`list_agents` / `wait_agent` / `send_message` / `interrupt_agent`；`ctx.subagents` 托管生命周期；`ctx.agentTeams` 任务板 | 高 | wait/prune/dispatch 删除；spawn 收缩为按角色卡委派的薄封装（或同步原生 `allowedAgentPresets` 后删除） |
| `team_comm`（list/send/interrupt） | `list_agents` / `send_message` / `interrupt_agent` | 完全 | 删除 |
| `team_task`（任务板 CRUD） | `ctx.agentTeams` + `team_task_create` / `team_task_list` / `team_task_get` / `team_task_update` | 完全 | 删除插件包装，重新启用原生 `tool-agent-team` |
| `team_role({action:"mode"})` 与输入框「团队」chip | `ctx.agentTeams.isEnabled/setEnabled`、原生 TeamModeToggle | 完全 | 删除插件 chip 与 mode 动作 |
| `host-bridge.mjs` / `teams-compat.mjs`（0.2 团队服务方言、运行期包 `startActivation` 注入 `agentPreset`/`agentOptions`） | DSH 0.4 `ctx.subagents.startActivation` 原生接受 `agentPreset` 与 `agentOptions` | 完全 | 删除桥接与兼容层，直接调用原生 seam |
| `maxMembers` / `autoPrune` | 原生子智能体设置：递归深度、并发容量；原生生命周期管理 | 高 | 删除插件自管限制/回收，复用原生设置 |
| 角色卡模型/思考强度 | 原生子智能体默认模型、可选模型白名单、委派参数 `model`/`reasoning_effort`；原生模型目录 `remote.models.catalog()` | 部分 | 角色卡与设置页保留；目录与模型选择复用原生（本次已修） |
| 角色卡 → 原生 preset（`buildRolePreset` → `agentPresets.register`） | 原生 `agentPresets` 注册表 + `subagent` 的 `agent_preset` 选择 | 部分 | 保留并作为核心增强：把角色卡统一编译为原生 preset（`role-<id>`） |

### 独有增强（保留）
- 角色卡设置页与元数据：`enabled`、`kind`、`costTier`、`tags`、能力维度、`lifecycle`、`fallback`、`suggest`。
- 角色工具面裁剪（0.6.0 起仅保留普通角色卡的工具面裁剪；当时列出的 `team-mcp-worker` skill 与 MCP worker 卡已于 0.6.0 移除）。
- `brief lint`、`plan_path`+`plan_section` 切片注入。
- `team_review`：`self`/`auto`/`llm` 门禁、评审台账、`visual`/`hard`/`fallback`/`diagnose`。
- 提示词分层（compact/standard/minimal/custom）、M0/M1/M2 分级与 `team-workflow` skill。

## 3. 目标架构

- 原生负责：委派与 fork、成员名册、消息/等待/中断、共享任务 DAG 与写集警告、团队模式、深度/并发/默认模型/模型白名单、模型目录。
- 插件负责：角色卡存储与设置 UI → 原生 Agent Preset 同步；角色推荐/回退；按角色委派（薄封装）；brief/plan 增强；评审门禁与台账。
- 改造后模型可见的工具面：原生 `subagent`、`subagent_fork`、`list_agents`、`send_message`、`wait_agent`、`interrupt_agent`、`team_task_*`、`list_subagent_models`；插件保留 `team_role`（角色元数据/推荐）、`team_spawn`（按角色卡委派，可评估后删除）、`team_review`。

## 4. 分阶段实施

### P0（已完成）设置页模型/思考强度下拉修复
- 根因：DSH 0.4 模型目录 API 由 `remote.session.modelCatalog()` 迁移为 `remote.models.catalog()`。
- 修改：`lib/client.js` `loadCatalog` 优先 `remote.models.catalog()`，保留旧路径回退；`exports.inject` 增加 `remote:models`、`remote:session`；`scripts/smoke-client.mjs` mock 同步。

### P1 基座切换（保留旧工具，先通新路）
- `lib/index.js` 直接读取 `ctx.subagents` / `ctx.agentTeams`；移除对 `host-bridge.mjs`、`teams-compat.mjs` 的依赖。
- profile 重新启用原生 `tool-subagent`、`tool-subagent-control`、`tool-subagent-fork`、`tool-agent-team`；保留 `agent-team`、`ui-agent-team`。
- 增加适配测试：0.4 flat activation、`agentPreset`/`agentOptions` 透传、原生任务板调用。

### P2 收敛重复工具与 UI
- 删除 `team_comm`、`team_task`、`team_role.mode`、`team_spawn` 的 dispatch/wait/prune。
- 删除 `lib/client.js` 中 `conversation.input.right` 的团队 chip；设置页保留角色卡编辑。
- 更新 prompt/skill 指引：任务用原生 `team_task_*`，通信/等待用原生控制工具。

### P3 角色卡对接原生 preset/model
- 保留 `buildRolePreset` 与 `role-<id>` 命名；角色编辑后增量重注册原生 preset。
- 角色委派走原生 `ctx.subagents.startActivation`，模型/思考强度按原生委派模型参数传递，不再走宿主包装。
- 决策点：若能把 `role-*` 同步进 `tool-subagent` 的 `allowedAgentPresets`，删除插件 `team_spawn`；否则保留最小角色委派封装。

### P4 增强能力迁移
- 保留 `brief-lint`、`plan-slice`、`verdict-gate`、`tool-scope`、`mcp-servers`、`prompt-profiles`、`traits`。
- 检查 `verdict-gate` 台账结构，与原生任务 id/revision 对齐。
- 删除 `autoPrune` 相关配置/状态文件（`team-spawns.json`）。

### P5 清理与验收
- 移除 `team-core.patch.yml` 的 0.2 时代 overlay（其中会禁用原生子智能体工具）；更新 README/安装脚本/CHANGELOG。
- 更新并新增测试，覆盖去重后的工具面与原生集成。
- 真实 DSH 0.4 验收：设置页模型/思考强度下拉可用；原生团队任务板/模式开关可用；按角色卡委派保持人格/工具裁剪/模型；评审门禁落台账。

## 5. 文件级影响预估

- 删除/退役：`lib/host-bridge.mjs`、`lib/teams-compat.mjs`、`lib/host-adapter.mjs`（先确认无引用）、`team-core.patch.yml`。
- 大改：`lib/index.js`（服务注入、工具注册、spawn/review 路径）、`lib/client.js`（移除 chip/mode UI）。
- 保留微调：`lib/verdict-gate.mjs`、`lib/brief-lint.mjs`、`lib/plan-slice.mjs`、`lib/tool-scope.mjs`、`lib/mcp-servers.mjs`、`lib/prompt-profiles.mjs`。
- 测试：`test/teams-compat.test.mjs` 等兼容层用例退场；新增原生注入与工具去重用例。

## 6. 风险与待确认

- 角色卡动态新增时，原生 `allowedAgentPresets` 是静态配置；需要决定「同步 profile 配置」还是「保留最小 `team_spawn` 封装」。
- 原生团队任务工具仅在 Team 模式下暴露/生效，需统一插件文档与提示词。
- profile 目前显式禁用了原生子智能体与 `tool-agent-team`；切换时必须成对调整并备份 `cordis.patch.yml`。
- 并发写冲突仍只做写集警告，不做文件锁（沿用原生限制）。
