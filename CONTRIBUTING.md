# 贡献指南

感谢你愿意花时间改进这个项目。先说清楚：`dsh-subagent-rolematrix` 是一个**个人自用项目**，按现状开源，**没有 SLA，也没有支持保证**。Issue 和 PR 可能被延迟处理甚至忽略，请理解。

## 提交 Issue

- 先搜索已有 issue，避免重复。
- Bug 请使用 [Bug report](.github/ISSUE_TEMPLATE/bug_report.yml) 模板，尽量提供：插件版本（当前 0.6.x 为原生增强插件）、DSH 版本（0.4.x+，含 profile）、Node.js 版本与操作系统、最小复现步骤、脱敏后的日志或命令输出（例如 `node scripts/team.mjs doctor --json`、`team_role({action:"status"})` 中的 `host` / `scope`）。
- 功能建议请使用 [Feature request](.github/ISSUE_TEMPLATE/feature_request.yml) 模板，说明使用场景和预期行为。
- **提交前务必删除 API key、token、cookie、私人提示词、真实本机用户名/路径等敏感信息。**
- 安全问题不要开公开 issue，请按 [SECURITY.md](SECURITY.md) 私下报告。

## 提交 Pull Request

1. 先开 issue 说明要解决的问题（小修小补可直接提 PR）。
2. Fork 仓库，从 `main` 创建分支；**不要**在 PR 中夹带无关改动或格式化全仓库。
3. 保持改动最小，只改与问题相关的文件。
4. 不提交本机文件：`node_modules/`、`tmp/`、`*.bak*`、`*.log`、`.env`、个人角色卡/会话数据、打包产物等（已列入 `.gitignore`）。
5. **不要提交任何凭据、令牌、私钥、真实用户目录路径或内网地址**；文档里的示例路径请使用 `<repo>`、`~/...` 或占位符。
6. 如改动了运行行为，请同步更新 `README.md` 与相关文档；如仅文档改动，请在 PR 说明中标注。
7. 除非任务明确要求，不要修改 `package.json` 的 `version`（版本由维护者发布时统一调整）。
8. PR 描述请使用 [PULL_REQUEST_TEMPLATE](.github/PULL_REQUEST_TEMPLATE.md)，附上实际运行的验证命令与输出摘要。

## 开发与测试

在仓库根目录执行：

```bash
node --test test/*.test.mjs
node scripts/team.mjs verify
node scripts/team.mjs doctor
```

- 提交前至少保证 `node --test test/*.test.mjs` 全部通过，`node scripts/team.mjs verify` 无 FAIL。
- 测试数量与结果可能随本机 Windows / DSH 环境变化，以实际输出为准；请在 PR 中贴出真实输出，而不是"应该能通过"。
- 不要在 PR 中附带临时测试脚本、调试夹具或生成产物；如确需新增测试，请放到 `test/` 并遵循现有 `node:test` 风格。

## 代码风格

- 纯 Node ESM（`.mjs` / `.js`），后端不引入构建步骤；前端 `lib/client.js` 为手写 `React.createElement` bundle，无 JSX。
- 工具返回紧凑单行 JSON；保持现有 `team_*` 工具的 action 形态与 schema 兼容。
- 不新增运行时依赖，除非有充分理由（目前仅依赖 `@deepseek-ai/schemastery`）。
- 遵循所在文件已有风格：两空格缩进、双引号为主、中文注释/提示文案与现有保持一致。
- 涉及宿主的可选服务一律经 `ctx.inject` 获取，缺失时优雅降级、不抛错（fail-open）。
- 中文文案统一；不要随意改动已有提示词预算与测试断言。

## 许可

提交贡献即表示你同意以 [MIT License](LICENSE) 授权你的贡献。
