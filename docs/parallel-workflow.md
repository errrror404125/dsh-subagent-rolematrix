# 并行委派（fan-out）模板

适用：互不依赖、writeScope 不重叠的子任务。收益来自并行线程数；同一本地串行模型（本地 Qwen）不会真正并行，不要为了并行而拆单 worker 任务。

## 流程

1. 拆分：每个子任务写集互斥，验收命令可独立执行；任务书用四段极简合同（见 `handoff-templates.md`）。
2. 同一轮多次 `team_spawn({action:"spawn", role_id, ...})` 发起委派（异步返回，不阻塞 lead）；需要任务板时先用原生 `team_task_create` 建任务，再委派。
3. Lead 不空等：在等待期间做独立工作——读方案/文档、写验收命令、改不重叠的独立模块、准备集成检查。
4. 用原生 `wait_agent({ timeout_ms: ... })` 收结果（`timeout_ms` 为毫秒，范围 10000..3600000；有新输入会提前返回）；成员与状态用原生 `list_agents`。不要用短轮询刷 `list_agents` / `wait_agent`。
5. 汇总验收；需要独立判断的用 `team_review({action:"verdict", gate:"llm", ...})`，自动验收全绿且低风险可用 `gate:"auto"`（仍写评审台账）。

> 0.5.0 起 `team_spawn` 只保留 `action:"spawn"`（默认）：旧 `dispatch` / `wait` / `prune` 已从插件移除，分别改用原生 `team_task_create`、`wait_agent`、`interrupt_agent` / `list_agents`。

## 示例

```
// 同一轮派发两个写集不重叠的子任务（默认 action:"spawn"，异步返回）
team_spawn({ action:"spawn", role_id:"executor-a",
  prompt:"目标：实现模块 A …\n允许改的文件：src/a.js, test/a.test.mjs\n验收命令：node --test test/a.test.mjs\n回执：一行 JSON + report" })
team_spawn({ action:"spawn", role_id:"executor-b",
  prompt:"目标：实现模块 B …\n允许改的文件：src/b.js, test/b.test.mjs\n验收命令：node --test test/b.test.mjs\n回执：一行 JSON + report" })

// Lead 继续做独立工作：读文档 / 写集成验收 / 改独立模块

// 用原生 wait_agent 等待结果（不要循环短轮询）
wait_agent({ timeout_ms:120000 })
```

## 约束

- 同一文件写集不重叠；共享文件（如 README、公共 index）只由 Lead 或单个任务修改。
- 同一本地串行模型（本地 Qwen）不并行；需真并行用云端算力或不同模型。
- 并发成员数受原生子智能体设置（递归深度、并发容量）与原生 `agent-team` 配置（`config.maxTasks`）约束；插件不再读取 `maxMembers` / `autoPrune`。
- reviewer 只读 diff + 验收输出，≤5 条 findings、≤1 轮返工；worker 不注入团队协议/名册。
- 每个子任务结束只回一行 JSON（≤500 字）+ report 路径；不贴长日志。
