# 安全策略

## 支持的版本

| 版本 | 是否支持安全修复 |
| --- | --- |
| 0.4.x | 是（当前版本） |
| < 0.4.0 | 否 |

本项目是个人自用项目，按现状开源，不提供 SLA；安全修复会尽量处理，但不保证响应时限。

## 私下报告漏洞

请**不要**在公开 issue、PR、讨论区或社交平台披露漏洞细节、利用代码、凭据或用户数据。

请通过 GitHub 的私密渠道报告：

1. 打开仓库的 **Security** 标签页；
2. 点击 **Report a vulnerability**（GitHub Security Advisory），填写受影响版本、复现步骤、影响范围和（如适用）最小 PoC；
3. 或通过仓库维护者 `errrror404125` 的 GitHub 主页所列联系方式私下联系。

报告中请尽量避免附带真实密钥、他人隐私数据或真实本机用户路径；如必须提供，请先脱敏并说明。

## 范围说明

- 本插件运行在本地 DSH 宿主中，读写本机 `~/.dsh/teams/` 下的角色卡与评审台账；HTTP 路由仅监听本机，供设置页使用。
- 报告时请说明 DSH 版本、插件版本、是否使用 stock 宿主或叠加了 `team-core.patch.yml`。
- 以下内容通常不属于安全漏洞：需要本机已受信任用户权限才能触发的自损行为、非受支持的 DSH 版本环境问题、第三方 MCP 服务器自身的问题、用户自己写入角色卡/提示词中的敏感信息泄露。

## 使用安全建议

- **修改 profile 前请先备份**（`cordis.patch.yml`、`package.json` 等）。`node scripts/team.mjs install --profile web --write` 会自动生成 `.bak-*` 备份，但建议自行额外保留一份。
- `roles add` / `roles set` 在写入角色文件前会自动备份；仍建议定期备份 `~/.dsh/teams/`。
- 分享角色卡、issue 日志或 `team_role({action:"status"})` 输出前，请检查并移除 API key、token、私人提示词、真实本机路径和内网地址。
- 不要在角色卡 `prompt` 或任务书中写入密钥；需要密钥时请使用宿主/环境变量提供。
- 原生 MCP 由 DSH profile 中的 `@deepseek-ai/dsh-mcp-client` 管理（推荐 `toolLoading: on-demand`）；本插件不注册工具子代理/MCP worker，也不接管或修改 MCP 配置。
