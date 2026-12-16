# 并行委派（fan-out）模板

适用：互不依赖、writeScope 不重叠的子任务。收益来自并行线程数；同一本地串行模型（本地 Qwen）不会真正并行，不要为了并行而拆单 worker 任务。

## 流程

1. 拆分：每个子任务写集互斥，验收命令可独立执行；任务书用四段极简合同（见 `handoff-templates.md`）。
2. 同一轮多次 `team_spawn`（默认非阻塞）：`action:"spawn"` 直接委派，`action:"dispatch"` 同时建任务板任务。
3. Lead 不空等：在等待期间做独立工作——读方案/文档、写验收命令、改不重叠的独立模块、准备集成检查。
4. 一次 `team_spawn({action:"wait", timeout_ms:...})` 收结果（不要求 lead；`timeout_ms` 10000..3600000，默认 60000 越界夹到范围；可传 `target` 等待单个；返回 `{ ok, waitedMs, timedOut, target?, activeCount, members? }`）；禁止用 `list_agents` / `wait_agent` 短轮询。
5. 汇总验收；需要独立判断的用 `team_review({action:"verdict", gate:"llm", ...})`，自动验收全绿且低风险可用 `gate:"auto"`（仍写评审台账）。

## 示例

```
// 同一轮派发两个写集不重叠的子任务（默认非阻塞）
team_spawn({ action:"spawn", role_id:"executor-a",
  prompt:"目标：实现模块 A …\n允许改的文件：src/a.js, test/a.test.mjs\n验收命令：node --test test/a.test.mjs\n回执：一行 JSON + report" })
team_spawn({ action:"spawn", role_id:"executor-b",
  prompt:"目标：实现模块 B …\n允许改的文件：src/b.js, test/b.test.mjs\n验收命令：node --test test/b.test.mjs\n回执：一行 JSON + report" })

// Lead 继续做独立工作：读文档 / 写集成验收 / 改独立模块

// 一次等待全部结果（不要循环短轮询）
team_spawn({ action:"wait", timeout_ms:120000 })
```

## 约束

- 同一文件写集不重叠；共享文件（如 README、公共 index）只由 Lead 或单个任务修改。
- 同一本地串行模型（本地 Qwen）不并行；需真并行用云端算力或不同模型。
- 并发成员数 ≤ `maxMembers`（宿主 `agent-team.maxMembers` 也应足够）。
- reviewer 只读 diff + 验收输出，≤5 条 findings、≤1 轮返工；worker 不注入团队协议/名册。
- 每个子任务结束只回一行 JSON（≤500 字）+ report 路径；不贴长日志。
