# dsh-subagent-rolematrix

> **由deepseekflash vibecoding实现，纯自用**
>
> 这是一个个人自用的 DSH 插件，按现状（AS IS）开源，不提供任何支持、SLA 或兼容性保证。欢迎阅读、参考和 Fork，使用风险请自负。

## 原生插件增强定位（0.6.0 改组）

自 `0.6.0` 起，本项目已由独立团队插件改组为 **DSH 原生智能体协作与原生 MCP 的增强插件（enhancement plugin）**：不再自带团队/通信/任务板、工具子代理或 MCP worker，也不接管原生 MCP。原生协作（委派、通信、等待、任务板、团队开关）与原生 MCP（profile 配置 `toolLoading: on-demand`）是基座，本插件只在其上加一层角色与质量增强。

DSH（DeepSeek Harness）的原生智能体协作与原生 MCP 增强插件：用可编辑的**角色卡**描述子代理，把角色卡编译为原生 `role-<id>` Agent Preset，并提供角色推荐、按角色委派、工具面裁剪、brief lint、plan 切片、评审门禁与分层提示词。协作基座（子代理委派/通信/等待/任务板、原生「智能体团队协作」开关与上限/模型设置）全部复用 DSH 0.4 原生能力，插件不再维护自己的团队开关、通信或任务板。

- 当前版本：`0.6.1`（未发布到 npm，直接从仓库 checkout 安装）
- 许可证：MIT
- 宿主：DSH 0.4.0+（依赖原生 `subagent` / `subagent_fork` / `list_agents` / `send_message` / `wait_agent` / `interrupt_agent` / `team_task_*` 与 `agent-team` 插件；`tool-subagent` / `tool-subagent-fork` / `tool-agent-team` 需在 profile 启用）
- 仓库：<https://github.com/errrror404125/dsh-subagent-rolematrix>

## 功能概览

### 角色卡设置页
- Web 设置页（`lib/client.js`，手写 `React.createElement` bundle，无 JSX、无构建步骤）可增删改普通角色卡：`enabled`、`provider`、`model`、`reasoningEffort`、`maxTokens`、`maxConcurrent`、`costTier`、`tags`、`lifecycle`、`fallback`、`tools`、`description`、`prompt` 等。
- 角色卡支持 `maxConcurrent`（并发上限）：在卡片上直接输入正整数（0 或留空 = 不限制），失焦或回车即写回配置；`team_spawn` 按角色计数，达到上限时直接拒绝新派单并列出正在运行的成员，子代理结束后会释放名额。当前本地 Qwen 角色 `执行者qwen4-默认2` 配为 1。
- 支持卡片搜索/过滤、"最近使用"词条分组、示例 chip、模型/思考强度下拉与刷新，"恢复示例卡"不会覆盖已有卡片；不再提供工具卡/MCP worker 字段。
- 角色数据以纯 JSON 存放，默认 `~/.dsh/teams/roles.json`（可用 `DSH_TEAM_ROLES_FILE` / `DSH_TEAMS_DIR` 覆盖）；内置两张示例卡 `example-executor`、`example-reviewer`。

### 3 个角色/质量增强工具
原生子代理/团队工具负责协作，本插件只保留角色与质量增强工具，返回紧凑单行 JSON：

| 工具 | action | 用途 |
| --- | --- | --- |
| `team_role` | `list` / `get` / `suggest` / `status` | 查看角色卡、按任务推荐角色、查看宿主服务与原生团队开关状态（不再提供 `mode` 写开关） |
| `team_spawn` | `spawn`（默认） | 按 `role_id` 通过原生 `subagents.startActivation` 委派子代理；支持原生 preset、模型/思考强度覆盖、plan 切片与 brief lint，并按角色卡 `maxConcurrent` 硬限制并发。`dispatch`/`prune`/`wait` 已移除，请改用原生 `team_task_create`、`interrupt_agent`/`list_agents`、`wait_agent` |
| `team_review` | `verdict` / `visual` / `hard` / `fallback` / `diagnose` | 落库评审结论（`pass`/`needs_revision`/`reject`）、视觉/困难模式评审、兜底选人、子代理失败诊断 |

通信、任务板、会话开关与团队上限/回收由 DSH 原生工具和原生「智能体团队协作」开关负责；插件不再提供 `team_comm` / `team_task` 工具、`mode` 路由或输入框团队 chip。

### 与原生 MCP 的分工（工具子代理与 MCP worker 已于 0.6.0 移除）
- 插件不再提供工具子代理（工具卡/worker）或 MCP 绑定：原生 MCP 由 profile 中的 `@deepseek-ai/dsh-mcp-client` 条目管理，统一设置 `toolLoading: on-demand`，模型通过 `mcp__<serverName>__load_tools` 按需加载工具。
- 工具卡角色、MCP 绑定 UI/路由与 `team-mcp-worker` skill 已移除；子代理委派统一走原生 `subagent` 或本插件的普通角色卡 `team_spawn`。

### 原生协作基座
- 协作、通信、等待、任务板与团队开关都走 DSH 0.4 原生能力（`subagent` / `subagent_fork` / `list_agents` / `send_message` / `wait_agent` / `interrupt_agent` / `team_task_*`、原生「智能体团队协作」开关）；插件不再像 0.2/0.3 时代那样包装或改写 `subagents.startActivation`，也不维护自管 mode/prune 路由。
- `team_spawn` 只是直接调用原生 `subagents.startActivation` 传递角色卡 preset 与模型偏好，因此需启用原生 `tool-subagent` / `tool-subagent-fork` / `tool-agent-team`。

### Token 优化与工作流护栏
- **提示词分层**：`promptProfile` 支持 `compact`（默认）/ `standard` / `minimal` / `custom`，`promptOverrides` 可按段覆盖；完整协议放进内置 skill `team-workflow`，按需加载。
- **子代理全局工具面裁剪**：按角色卡 `tools` 白名单映射 `read`/`read_image`/`write`/`edit`/`apply_patch`/`glob`/`grep`/`pwsh`/`bash`，对子代理隐藏 `team_*`、`spawn_teammate`、web/jobs/workflow 等无关工具（fail-open）。`config.restrictChildTools` 默认 `true`。
- **worker 纪律注入**：只读分配到的片段、不重读全文、只改 `writeScope`、只跑验收命令、结束只回一行 JSON。
- **brief lint**：`team_spawn` 返回 `brief:{chars, estTokens, warnings}`，超长或缺少验收/writeScope/上下文包只警告不阻断。
- **plan 切片**：`plan_path` + `plan_section` 成对使用，只把 PLAN 的对应一节（≤8000 字符）注入任务书。
- **分层评审门禁**：`gate:"self"`（lead 自检）/ `gate:"auto"`（确定性验收门禁）/ `gate:"llm"`（独立评审），均写入评审台账。
- **原生生命周期**：成员上限、回收与团队开关由原生 `agent-team` 管理；插件不再提供 `autoPrune` / `prune`。
- **工作流分级**：M0（lead 自己做）/ M1（单 worker + 确定性验收）/ M2（跨模块，多角色并行 fan-out，`writeScope` 互斥）。

## 安装

### 环境要求
- DSH 0.4.0+（stock 即可，需要原生 `agent-team` / `ui-agent-team` 服务与 `tool-subagent-control` / `tool-subagent-list-agents` / `tool-subagent` / `tool-subagent-fork` / `tool-agent-team` 工具；`agent-team` 配置只接受 `maxTasks`，旧字段 `maxMembers` 等会报 TeamError）。
- Node.js 18+（使用内置 `node --test`；本仓库在 Windows + Node 24 环境下开发和测试）。
- DSH CLI 在 `PATH` 中；找不到时可用环境变量 `DSH_TEAM_DSH_BIN` 指定二进制。

### 一条命令安装（推荐）
将仓库 checkout（或解压）后，在仓库根目录执行：

```bash
node scripts/team.mjs install --profile web --write
```

- **不带 `--write` 时默认 dry-run**，只打印将要执行的 migrate / insert / plugin add 动作，不写任何文件。
- `--write` 会依次：
  1. 自动迁移旧包名 `dsh-subgant-rolematrix` → `dsh-subagent-rolematrix`（profile 的 `cordis.patch.yml` 中 id/name、`package.json` 的 dependencies 与 `dsh.profile.bundles`、`node_modules` 链接目录；角色配置原样保留，修改前备份为 `cordis.patch.yml.bak-*`）；
  2. 将 profile 中被禁用的原生协作工具行 `tool-subagent-control` / `tool-subagent-list-agents` / `tool-subagent` / `tool-subagent-fork` / `tool-agent-team` 重新启用（`disabled: false`），并幂等补插缺失的原生 `agent-team`（`config.maxTasks: 256`）/ `tool-agent-team` / `ui-agent-team` 行；
  3. profile 尚未引用本插件时，调用 `dsh plugin --profile web add link:<仓库目录>`（`--no-plugin` 可跳过，只做迁移与 overlay）。

完成后**重启 DSH** 生效。profile 未挂载 `agent-team` / `ui-agent-team` 时，可叠加官方 experimental profile，或使用随包的 `team-core.patch.yml`（该文件不自动加载，用法见文件顶部注释）。

### 手动 link 安装（改代码即生效）
```bash
dsh plugin --profile web add "link:<仓库绝对路径>"
node scripts/team.mjs install --profile web --write
```
手动方式下，profile 的 `cordis.patch.yml` 需包含引用 `dsh-subagent-rolematrix` 的行；`install` 会幂等补齐。重启 DSH 后生效。

### Tarball 安装（分享给他人）
```bash
npm pack
dsh plugin --profile web add <生成的 dsh-subagent-rolematrix-0.6.1.tgz>
```
tarball 不包含 `test/`，`node scripts/team.mjs verify` 会把测试项记为 `skipped`，这是预期行为。

## 基本用法

### 角色卡示例
```json
{
  "version": 1,
  "roles": [
    {
      "id": "my-executor",
      "name": "执行者",
      "enabled": true,
      "kind": "agent",
      "provider": "your-provider",
      "model": "your-model",
      "reasoningEffort": "medium",
      "lifecycle": "warm",
      "tags": ["executor"]
    }
  ]
}
```
- `lifecycle`：`once`（一次性）/ `warm`（可复用）/ `keep`（常驻）。
- 旧配置里的 `kind`、`mcp`、`skills` 字段会被忽略，不再启用工具卡功能。
- CLI 的 `roles add` / `roles set` 会校验 `provider` 与 `model` 必须位于 `model-allowlist.json` 白名单内。

### 一次典型委派
```js
// 1) 选卡（可选）
team_role({ action: "suggest", task: "把 docs/ 下的旧链接改成新地址" })

// 2) 委派（默认 action:"spawn"，异步返回；任务书写清 目标 / 允许改的文件 / 验收命令 / 回执）
team_spawn({
  action: "spawn",
  role_id: "my-executor",
  name: "w1",
  prompt: "目标：...\n写入范围：...\n验收：node --test test/*.test.mjs\n回执：一行 JSON + report 路径",
  plan_path: "./PLAN.md",
  plan_section: "2. 实现"
})

// 3) 用原生 wait_agent 等待结果（team_spawn 的 wait action 已移除）
wait_agent({ timeout_ms: 300000 })

// 4) 落库评审结论（self / auto / llm 三档门禁）
team_review({ action: "verdict", taskId: "T1", gate: "self", verdict: "pass", acceptance: "node --test => 全部通过" })
```

### 主要配置项（插件 Config）
| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `restrictChildTools` | `true` | 是否按角色卡 `tools` 白名单对子代理做全局工具面裁剪（fail-open） |
| `promptProfile` | `"compact"` | 常驻提示词档位：`compact`（精简，默认）/ `standard`（旧全文）/ `minimal`（极简）/ `custom`（自定义） |
| `promptOverrides` | `{}` | `custom` 档下按段覆盖 `protocol` / `entry` / `context`；非空项生效，单值 ≤8000 字符 |
| `escalateLeadModel` | `false` | 团队模式下是否自动把 Lead 的 `deepseek-flash` 升到 `deepseek-v4-pro`（默认关，保持手选模型） |
| `escalateAfterReworks` | `2` | 同一 `taskId` 第 N 轮 `needs_revision` 起，`team_review` 兜底指定换更强的执行卡 |
| `visualReviewChain` | `["aesthetic-executor", "planner-astra"]` | 视觉检查角色链 |
| `aestheticJudgeChain` | `["aesthetic-director"]` | 美学终审角色链 |
| `holidays` | `[]` | 中国法定节假日 `YYYY-MM-DD`；这些日期全天按谷时价 |

已弃用但为兼容旧 `settings.yaml` 保留：`enabled`、`maxMembers`、`autoPrune`、`autoPruneIdleMinutes`、`autoPruneIntervalMinutes`、`aestheticReviewChain`。团队开关、成员上限与自动回收由原生子智能体/`agent-team` 管理，这些字段不再驱动插件行为。

### CLI（`scripts/team.mjs`，零依赖纯 Node ESM）
```bash
node scripts/team.mjs doctor            # 只读体检
node scripts/team.mjs verify            # 语法检查 + 单测 + pack 自检
node scripts/team.mjs roles             # 输出当前角色卡摘要
node scripts/team.mjs roles export --out ./roles-export.json
node scripts/team.mjs roles add my-role --file ./my-role.json --dry-run
node scripts/team.mjs roles set my-role --file ./my-role.json
node scripts/team.mjs traits            # 词条库
node scripts/team.mjs prompts           # 提示词分层预算指标
```
- 通用选项：`--json`、`--strict`（仅 `doctor`）；`roles add/set` 真实写入前会在角色文件同目录生成 `.bak-<时间戳>` 备份，并原子写回；`--dry-run` 不写文件、不建备份。
- 数据文件默认 `~/.dsh/teams/roles.json`；评审台账存于 `~/.dsh/teams/reviews/<taskId>.jsonl`。

## 目录结构

```
dsh-subagent-rolematrix/
├─ lib/
│  ├─ index.js            # 后端插件主体：角色存储、3 个增强工具（team_role/team_spawn/team_review）、HTTP 路由、内置 skill
│  ├─ client.js           # 设置页前端 bundle（手写 React.createElement）
│  ├─ host-adapter.mjs    # 宿主服务适配（可选服务缺失时优雅降级）
│  ├─ prompt-profiles.mjs # 提示词分层与内置 skill 文本
│  ├─ tool-scope.mjs      # 角色卡 tools → 全局工具映射与裁剪
│  ├─ plan-slice.mjs      # PLAN 切片注入
│  ├─ brief-lint.mjs      # 任务书 lint 警告
│  ├─ traits.mjs / roles-mirror.mjs / verdict-gate.mjs / handoff-schema.mjs / hard-mode.mjs
├─ scripts/team.mjs       # CLI（install/doctor/verify/roles/traits/prompts）
├─ docs/
│  ├─ handoff-templates.md
│  ├─ parallel-workflow.md
│  ├─ native-enhancement-plan.md  # 0.4 原生改造计划（已实施，历史计划归档）
│  └─ engineering-notes.md  # 0.4.0 时期开发/内部笔记（历史归档，非现行说明，含本机路径标注）
├─ test/                  # node --test 测试
├─ tools/                 # 开发辅助脚本
├─ cordis.patch.yml       # bundle patch（仅插入 dsh-subagent-rolematrix 一行）
├─ team-core.patch.yml    # agent-team overlay（随包分发，不自动加载）
├─ model-allowlist.json
├─ package.json
└─ README.md / LICENSE / CONTRIBUTING.md / SECURITY.md / CHANGELOG.md
```

## 兼容性与已知限制

- **已验证**：DSH 0.4.x（Windows）原生协作与 MCP `toolLoading: on-demand` 配置；本仓库测试覆盖角色卡、preset 工具裁剪、`team_role` / `team_spawn` / `team_review` 与设置页。
- 插件通过 `ctx.inject` 获取原生宿主服务（`subagents`、`agentTeams`、`agents`、`skills` 等），缺失服务时优雅降级。
- **部分测试依赖本机 Windows DSH 环境**：测试数量与结果会随宿主版本/环境变化，以实际输出为准；tarball 安装无 `test/` 时 verify 的测试项为 `skipped`。
- 未做 worktree/文件锁隔离（共享 checkout；写集重叠只在任务板 `writeScopeWarnings` 中警告），并发写冲突需调用方自行避免。
- 同一本地串行模型（例如本地 Qwen 服务）不能真正并行，fan-out 仅对互不依赖且写集不重叠的子任务有意义。
- 成员上限、自动回收与中断由原生子智能体设置/`interrupt_agent` 接管；插件不再维护 `maxMembers`/`autoPrune` 定时器或 `/prune` 路由。
- 子代理默认没有 `team_*` 工具（工具面裁剪）；需要 worker 间直接通信或自主更新任务板时，需在 profile/工具面显式放开原生工具。
- 通信、任务板与等待由原生 `send_message`、`team_task_*`、`wait_agent` 负责；`team_review` 的写入/读取门禁读取原生 `agentTeams.isEnabled` 与 `subagents.rootOf`。
- 不提供官方式 Web 成员/任务看板，继续复用官方 `ui-agent-team`。
- 未发布 npm；仓库历史包名：`dsh-team-roles` → `dsh-subgant-rolematrix`（0.3.0，拼写笔误）→ `dsh-subagent-rolematrix`（0.4.0 起）。

## 安全与隐私

- 插件不包含遥测、上传或联网收集逻辑；角色卡、评审台账与团队数据保存在本机 `~/.dsh/teams/` 及宿主 DSH 数据目录中。
- 角色卡的 `prompt`、`provider`、`model` 等字段会被写入本机 JSON 并可能被注入子代理提示词；**分享角色卡或 issue 前请自行检查是否夹带 API key、令牌、内网地址或私人提示词**。
- 本仓库公开文档不包含凭据或作者本机用户路径；历史归档文档 `docs/engineering-notes.md`（0.4.0 时期）中的其他本机示例路径仅为历史记录，不代表仓库内容。
- HTTP 路由仅绑定本机供设置页使用：`GET /dsh-subagent-rolematrix/traits` 为只读；设置页不再请求 MCP 检测或 prune 路由。
- 插件不再注册团队/工具子代理守卫或审批逻辑；团队开关与委派规则由原生 `agent-team` 提供。
- `install --write` 会修改 profile 的 `cordis.patch.yml` 与 `package.json`，修改前自动生成 `.bak-*` 备份；**建议在修改 profile 前自行再做一份备份**。`roles add/set` 同样在写入前备份角色文件。
- 发现安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要在公开 issue 中贴出利用细节或密钥。

## 开发与测试

```bash
cd <仓库目录>
node --test test/*.test.mjs      # 全部单元测试
node scripts/team.mjs verify     # node --check + 测试 + npm pack 自检
node scripts/team.mjs doctor     # 环境体检
npm pack --dry-run               # 查看 tarball 文件清单
```

- `verify` 为避免递归会排除 `test/cli.test.mjs`；`DSH_TEAM_CLI_VERIFY=1` 可跳过其中的测试步骤。
- `verify` 内的 `npm pack --dry-run` 自检要求包含 `model-allowlist.json`、`scripts/team.mjs`、`lib/traits.mjs`、`lib/prompt-profiles.mjs`、`team-core.patch.yml`、`docs/handoff-templates.md`、`docs/parallel-workflow.md`，且不包含 `.bak` 文件与已退役的 `lib/mcp-servers.mjs` / `lib/tool-cards.mjs`。
- 测试文件覆盖后端契约、前端静态/行为、CLI、角色写入、host bridge、工具裁剪、brief lint、plan 切片、评审门禁、提示词预算等；通过数以实际输出为准。
- 工单模板见 [docs/handoff-templates.md](docs/handoff-templates.md)，并行委派见 [docs/parallel-workflow.md](docs/parallel-workflow.md)；0.4 原生改造计划见 [docs/native-enhancement-plan.md](docs/native-enhancement-plan.md)（历史计划归档），0.4.0 时期实现细节见 [docs/engineering-notes.md](docs/engineering-notes.md)（历史归档，非现行说明）。

## 贡献与许可

- 这是一个个人项目，**没有 SLA、没有支持保证**，issue/PR 可能被忽略或延迟处理。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 安全问题请按 [SECURITY.md](SECURITY.md) 通过 GitHub Security Advisory 私下报告。
- 版本变更见 [CHANGELOG.md](CHANGELOG.md)。
- 本项目采用 [MIT License](LICENSE) 开源，Copyright (c) 2026 errrror404125。
