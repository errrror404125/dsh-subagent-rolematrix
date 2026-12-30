# Changelog

本文件记录 `dsh-subagent-rolematrix` 的重要变更。格式参考 Keep a Changelog，版本号遵循 SemVer。
本项目为个人自用项目，仅在 0.4.0 起整理公开发布，不编造更早的版本记录。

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
