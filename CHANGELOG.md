# Changelog

本文件记录 `dsh-subagent-rolematrix` 的重要变更。格式参考 Keep a Changelog，版本号遵循 SemVer。
本项目为个人自用项目，仅在 0.4.0 起整理公开发布，不编造更早的版本记录。

## Unreleased - 2027-01-01

### 角色级并发上限（`maxConcurrent`）
- 角色卡 schema 新增 `maxConcurrent`（非负整数，0 = 不限制，默认 0），角色镜像 `plain()` 同步保留。
- 设置卡片新增“并发上限”数字输入，卡片与新建/编辑弹窗都可填；失焦或回车自动经 `scope.set("roles", ...)` 写回配置，Esc 还原。
- `team_spawn` 新增进程级角色槽位闸门（`lib/role-concurrency.mjs`）：同步检查并占位，同一角色并发达到上限时直接拒绝并列出运行中成员；激活启动失败或 `activation.result` 结束后自动释放，`Promise.all` 同时派单不会击穿限制。
- 实测：`test/role-concurrency.test.mjs` 7 项通过，全量 `npm test` 183 项 175 通过 / 0 失败 / 8 跳过；本机 `执行者qwen4-默认2` 角色已配置 `maxConcurrent: 1`。

## 0.6.1 - 2026-12-31

### 模型校验以实时模型目录为准
- 移除 `lib/index.js` 与 `lib/client.js` 中硬编码的 `MODEL_RENAMES` / `DEEPSEEK_MODELS`：不再跨 provider 把 `deepseek-v4.1-flash` 改名为 `deepseek-flash`，模型 id 合法性只按宿主实时模型目录（`catalog.models[provider]`）判断。
- 修复 `executor-ds`（`opencode-go/deepseek-v4.1-flash`）经角色卡校验后被误改成 `opencode-go/deepseek-flash` 导致 `team_spawn` 报 `provider "opencode-go" has no configured model "deepseek-flash"` 的问题；模型目录未加载时不在前端预判或拒绝。
- 实测：角色卡保持 `opencode-go/deepseek-v4.1-flash (high)`，`team_spawn` 使用 `executor-ds` 不覆盖 provider/model 可成功拉起并完成回复；`node --test` 176 项 168 通过 / 0 失败 / 8 跳过。

## 0.6.0 - 2026-12-31

> 定位变更：自 0.6.0 起，本项目已由独立团队插件改组为 **DSH 原生智能体协作与原生 MCP 的增强插件（enhancement plugin）**——不再自带团队、通信、任务板、工具子代理或 MCP worker，也不接管原生 MCP；原生协作与原生 MCP 是基座，本插件只加角色卡与质量增强层（角色卡编辑器、`role-<id>` Agent Preset 编译、工具面裁剪、brief lint、plan 切片、评审门禁与分层提示词）。

### 原生 MCP 动态加载与工具子代理清理
- 移除插件内工具子代理（`kind: "tool"` 工具卡）、`role.mcp` / `role.skills` worker 字段、`TOOL_WORKER_ALLOWLIST` / `allowToolSubagents`、MCP worker guard、`team-mcp-worker` skill 及 `/dsh-subagent-rolematrix/mcp` 路由。
- 删除 `lib/tool-cards.mjs`、`lib/mcp-servers.mjs`；插件不再生成 MCP 行或检测主机 MCP，也不再暴露 `cakewalk` / `matlab` 旧角色工具键；旧配置中的 `kind` / `mcp` / `skills` 字段兼容忽略。
- 原生 MCP 统一走 profile 中的 `@deepseek-ai/dsh-mcp-client` 条目并设置 `toolLoading: on-demand`（`mcp__<serverName>__load_tools` 按需加载）；移除 profile 遗留的 `preset-mcp-sonar` / `preset-mcp-matlab` 与 `tool-mcp-sonar` / `tool-mcp-matlab` 工具子代理行。
- 设置页移除工具卡选择、MCP 绑定/刷新、worker 技能与相关提示；保留「团队角色」普通角色卡编辑、模型/思考强度下拉与工具裁剪。
- 插件仅保留原生协作增强层：角色卡/设置页、`role-<id>` preset 编译、`team_role` / `team_spawn` / `team_review`、brief lint、plan 切片、工具面裁剪与评审门禁。
- 修复 `teamDirectiveMessage` 对 null 的兜底与 pre-step 指令 null 早退。

## 0.5.0 - 2026-12-30

### 架构调整（原生智能体协作增强）
- 协作基座改为 DSH 0.4 原生 `agent-team` / `subagent` / `subagent_fork` / `list_agents` / `send_message` / `wait_agent` / `interrupt_agent` / `team_task_*`；角色卡编译为 `role-<id>` 原生 Agent Preset。
- 移除插件自管的团队开关（`/mode` 路由与输入框 chip）、`team_comm`、`team_task`、`team_role(mode)`、`team_spawn` 的 dispatch/prune/wait 旧 action，以及 custom `/prune` 路由和自动回收定时器。
- `team_spawn` 收窄为按角色卡委派子代理的薄封装：调用原生 `subagents.startActivation`，保留 role/model/reasoningEffort/maxTokens 默认值、工具面 preset、plan 切片、brief lint；不再走一次性审批。
- `team_review` 的读写门禁改为读取原生 `agentTeams.isEnabled` 与 `subagents.rootOf`；`team_role` status 返回原生开关状态。
- 设置页保留「团队角色」编辑器；移除输入框团队开关和 `HELP.modeChip`。
- 删除 `lib/host-bridge.mjs`、`lib/teams-compat.mjs` 及对应测试；`team-core.patch.yml` 改为原生协作行 overlay，不再禁用原生子代理工具。
- CLI `install` 改为启用（而非禁用）原生协作工具行，并补插 DSH 0.4 原生 `agent-team` / `tool-agent-team` / `ui-agent-team`。
- 模型目录修复：客户端优先调用 `remote.models.catalog()` 并保留旧 `session.modelCatalog()` 回退。
- 默认 profile 重新启用原生 `tool-subagent-control` / `tool-subagent-list-agents` / `tool-subagent` / `tool-subagent-fork` / `tool-agent-team`。

## 0.4.0 - 2026-12-17

### 更名
- 包名由 `dsh-subgant-rolematrix`（0.3.0 的拼写笔误）更正为 **`dsh-subagent-rolematrix`**；bundle patch 行 id、`package.json`、CLI bin 名同步更新。
- 旧名 `dsh-team-roles`（v7 及以前）与 `dsh-subgant-rolematrix` 的 profile 残留由 `install` 命令自动迁移，角色配置原样保留。

### 新增
- **运行期 host bridge**（`lib/host-bridge.mjs`）：在 stock（未打补丁）DSH 0.2.x 上包装 `subagents.startActivation`，仅对本插件注册的 spawn prompt 注入 `agentPreset` / `agentOptions`；宿主已原生透传时不覆盖，无关激活原样通过，attach 失败只记录原因、不抛错。不再依赖本机补丁版 agent-team，也无需修改宿主包。
- **一条命令安装**（`node scripts/team.mjs install --profile web --write`）：默认 dry-run；`--write` 时自动迁移旧包名、幂等补插 `agent-team` / `ui-agent-team`、禁用 legacy `tool-agent-team`、按需 `dsh plugin add link:<repo>`；修改 profile 前自动备份 `cordis.patch.yml.bak-*`。支持 `--no-plugin` 与 `--json`。
- `team_role({action:"status"})` 返回 `host.presetBridge`（`attached` / `wrapped` / `reason` / `registrations`），用于排查 stock 宿主上的桥接状态。
- 开源发布配套文件：`LICENSE`（MIT）、`CONTRIBUTING.md`、`SECURITY.md`、`CHANGELOG.md`、`.gitignore`、`.github/` issue 与 PR 模板、公开版 `README.md`；原开发/内部笔记脱敏后存档为 `docs/engineering-notes.md`。
- `package.json` 补充 `license`、`author`、`repository`、`homepage`、`bugs`、`keywords` 等开源元数据，`files` 补充文档与许可文件。

### 修复
- 修复 `team_role status` 的返回 schema/字段声明，使 `host.presetBridge` 等新增状态字段可正常输出与展示。
- 修复旧名迁移时 profile 的 `cordis.patch.yml`、`package.json`（dependencies / `dsh.profile.bundles`）与 `node_modules` 链接目录可能不一致的问题。

### 保持不变
- 5 个 action 工具（`team_role` / `team_spawn` / `team_review` / `team_comm` / `team_task`）的对外行为与旧版兼容。
- 主会话 MCP 仍完全由 mcp-lazy 管理，本插件不禁用、不接管。
- 子代理工具面裁剪、brief lint、plan 切片、分层评审门禁（`self` / `auto` / `llm`）、自动回收、提示词分层等既有能力。
