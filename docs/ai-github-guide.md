# AI GitHub 提交与协作指南

> 本文档面向协作开发本项目的 AI Agent 与人类贡献者，完整规则同步配置于 [`.agents/rules/github-submission.md`](../.agents/rules/github-submission.md)。

## 1. 标准提交流程

1. **同步主干**：修改前确认当前分支与远程最新状态一致（`git status` / `git fetch`）。
2. **小步修改**：保持单次提交职责单一，避免跨无关模块的顺带重构。
3. **本地门禁**：提交前依次运行：
   ```bash
   npm run check
   npm run test:unit
   npm test
   ```
   （如涉及 CDN/缓存逻辑，额外运行 `npm run test:cdn`。）
4. **安全自检**：使用 `git diff --cached` 检查暂存区，确保无 `.env`、`.sqlite`、密钥、Token 等敏感内容。
5. **规范提交**：按 Conventional Commits 格式撰写 Commit Message。
6. **提交 PR / 发布 Release**：在 PR 中附带验证结果；发布 Release 时使用 `vX.Y.Z` 标签与结构化 Markdown 更新日志。

## 2. Commit Message 模板

```text
<type>(<scope>): <short summary>

- 关键改动说明 1
- 关键改动说明 2
```

常用 `type`：`feat`、`fix`、`docs`、`refactor`、`test`、`perf`、`chore`。
