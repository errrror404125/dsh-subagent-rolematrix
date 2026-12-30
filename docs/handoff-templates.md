# 交接模板（极简四段任务书 / 一行 JSON 回执）

子代理合同按极简四段书写：目标 / 允许改的文件 / 验收命令 / 回执（一行 JSON ≤500 字 + report 路径）。
完整报告、日志、diff 落 report 文件，正文不贴长文。

## 任务书（极简四段）

```
目标：<一句话，动词开头；需要时附预算 ≤¥2 与禁区>
允许改的文件：<writeScope 路径列表；不得改范围外文件>
验收命令：<可直接复制执行 + 期望输出，如 exit 0 / PASS / 实际测试数>
回执：一行 JSON（≤500 字）+ report 绝对路径，见下
```

- 任务书 ≤1.5KB；不留待定问句（子代理无法回问）。
- 背景只给文件路径，不贴全文/长日志；并行任务写清互不重叠的 writeScope。
- M0（单文件/机械改/明确验收）Lead 自己做，不发任务书；M1 单 worker + 自动验收；M2 跨 ≥3 文件/模糊/高风险/视觉/交付品才加独立评审。

## 回执（一行 JSON ≤500 字）

```json
{"status":"ok|partial|fail","files":["<改动路径>"],"verify":"<命令> => <输出摘要>","result":"<一句话结论>","notes":"<偏差/未决；无则空>","report":"<绝对路径>"}
```

- `status` 只取 `ok|partial|fail`；`verify` 写最能证明结果的一条命令与输出摘要（如 `node --test test/x.test.mjs => 12 pass / 0 fail`）。
- `notes` 放偏差与待 Lead 拍板的问题；`report` 指向完整报告（验证命令与真实输出、diff 说明）。
- 正文不贴长日志/代码；report 写全即可，回执保持一行。

## 任务板（M2 / 需要协作时）

- 任务板走 DSH 原生工具：先用原生 `team_task_create` 建任务，再由 `team_spawn({action:"spawn",...})`（按角色卡委派）或原生 `subagent` / `subagent_fork` 委派；不需要多人协作的 M1 可直接 `team_spawn({action:"spawn",...})`，不必先建任务板。
- 任务书正文仍按上面四段书写。任务板状态用原生 `team_task_update` 维护：先 claim，完成后再 complete。
- `team_spawn` 只保留 `action:"spawn"`（默认），旧 `dispatch` / `wait` / `prune` action 已在 0.5.0 移除：等待用原生 `wait_agent`，通信与成员查询用原生 `send_message` / `list_agents` / `interrupt_agent`。

## 兼容：结构化 TaskBrief / ResultPacket（可选）

需要 JSON schema 校验的任务书/回报可继续用 `lib/handoff-schema.mjs` 的结构化定义（`validateBrief` / `validateResult`），回归自检：`node tools/handoff-lint.mjs`（退出码 0 = 通过）。

- TaskBrief：`{ goal, inputs[], writeScope[], acceptance[], budgetMaxCny?, dependsOn? }`
- ResultPacket：`{ taskId, deliverables[], verification[{ command, exitCode, excerpt }], deviations[], openQuestions[] }`

该结构化格式仅作可选兼容，不强制；日常委派以极简四段 + 一行 JSON 回执为准。
