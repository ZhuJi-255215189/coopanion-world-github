# CHANGELOG

## 0.2.0 — 2026-11-07

- 新增 `github_upload`：把本地一个文件或整个项目传到 GitHub。
  - 两步确认：先给计划（文件数、大小、公开/私有、会覆盖什么、跳过了什么），确认后才写。
  - 走 Git Data API，所有文件合成一个 commit，不刷「Add file」。
  - 自动跳过 `.env`、密钥、`node_modules` 等；没有强制上传开关。
  - 默认私有仓库、仓库根、`main`；不删除已有文件，同名覆盖会提前列出。
  - 上限：单文件 20 MB、总计 50 MB、800 个文件。
- 新增配置项 `allowUpload`（默认开），关掉后上传工具只拒绝。
- 面板的 Token 说明补上写权限要求；扩展不再是全局「只读」。
- 工具与提示词同步更新。

## 0.1.0 — 2026-11-07

第一个版本。

- 读 GitHub 公开动态（提交、PR、issue、release、新建仓库、star/fork）与自己的仓库计数。
- 可选的只读 Token：读未读通知（评论、review、@、指派、状态变化、安全提醒）与私有仓库。
- 定时检查，只把新出现的条目整理成 `github.report` 推给桌宠；有每日汇总与免打扰时段。
- 工具：`github_brief`、`github_check`、`github_watch`。
- World 页签面板：最近看到的条目、API 余量、暂停/继续、Token 测试与保存。
