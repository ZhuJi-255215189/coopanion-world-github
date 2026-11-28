# coopanion-world-github

让 Coopanion 的桌宠替你看着 GitHub：她定时读你的公开动态和（配了 Token 时的）未读通知，
有新东西就用她自己的口吻告诉你；你也可以随时问她「我 GitHub 最近怎么样」。
她还能把你给的一个文件或整个项目传到你的仓库——先给计划，你确认后才写。

读取是只读的；上传是这套扩展唯一的写操作，不会替你发评论、点 star 或关 issue。

## 她看得见什么

| 来源 | 没有 Token | 有 Token |
|---|---|---|
| 你自己的动态（提交、PR、issue、release、新建仓库、star/fork） | ✅ 公开仓库 | ✅ |
| 仓库计数（星标、fork、open issue）的变化 | ✅ | ✅ |
| 未读通知：评论、review、@、指派、状态变化、安全提醒 | ❌ | ✅ |
| 公开搜索：你参与过的 issue/PR 的更新 | ✅（有限） | ✅ |
| 私有仓库 | ❌ | ✅（Token 有 `repo` 时） |

GitHub 的公开 API 是 **60 次/小时**（未登录）或 **5000 次/小时**（登录）。这个扩展每轮最多 4 个请求，
默认 15 分钟一轮，正常用不会碰到上限；碰到时会推一条 `github.error`，告诉你什么时候恢复。

## 她会怎么汇报

- **有新的才说**：定时检查只在差出新条目时推 `github.report`；安静的时候不会刷屏。
- **反馈优先**：标题是 `[GitHub 反馈]` 的汇报（评论、@、review、star）会请她一定开口；
  `[GitHub 动态]` 是她自己做的事，可以一句带过。
- **每日汇总**（可选）：在配置里填 `dailyAt`（如 `09:00`），到点把最近 24 小时合成一条。
- **免打扰**：`quietFrom`/`quietTo` 之间不检查；恢复后把积压一起报。
- **叫醒或搭车**：`wake` 打开时立刻打断来说；关掉就随下一批事件送达。

汇报正文是数据，不是台词。桌宠拿到的是整理好的事实（时间、仓库、谁做了什么、链接），
由她用自己的语气转述；这一点写在扩展的环境提示词里。

## 工具

| 工具 | 用途 |
|---|---|
| `github_brief` | 回看最近 N 小时（默认 24）的动态与反馈，返回一份短报。 |
| `github_check` | 立刻检查一次，只把结果交给桌宠，不另外推汇报。 |
| `github_watch` | `status` / `pause` / `resume`，看状态或暂停、恢复定时检查。 |
| `github_upload` | 把本地文件/项目传到 GitHub。**两步**：先出计划，确认后带 `confirm: true` 才写。 |

## 上传文件 / 项目

对她说「把 `C:\path\to\project` 传到 GitHub，仓库叫 xxx」即可。流程是固定的：

1. 她先扫一遍：文件数、总大小、目标仓库、公开/私有、会覆盖哪些同名文件、跳过了什么，给你一张计划。
2. 你说「确认上传」之后，她才真的写；第二次调用必须带 `confirm: true`。
3. 默认**私有**仓库、传到**仓库根**、分支 `main`；要公开必须明说，要子目录用 `target`。

细节：

- 走 GitHub 的 Git Data API：所有文件合成**一个 commit**，不会刷出几十条「Add file」。
- **不会删除**仓库里已有的其他文件；同名路径会被覆盖（计划里会列出来）。
- 自动跳过 `.env`、`id_rsa`、`*.pem`、`.npmrc` 这类凭据文件，以及 `node_modules`、`.git`、`.venv` 等依赖/缓存目录；跳过项会写在计划里。凭据类文件没有「强制上传」开关。
- 上限：单文件 20 MB、总计 50 MB、800 个文件；超过会直接让你缩小范围，不会传到一半。
- 路径可以是绝对路径，也可以是 `mem:` 开头的 workspace 路径（如 `mem:plugins/foo`）。
- 新建仓库需要 Token 有建仓权限；已有仓库只需要 Contents 写权限。
- World 页签的「允许上传文件/项目」关掉后，上传工具只会拒绝。

## 安装

### 桌面端（官方 Electron 客户端）

在 Coopanion 的**扩展市场**里填本目录（或本仓库地址）安装：

```
https://github.com/ZhuJi-255215189/coopanion-world-github
```

或者在本机开发时直接用目录：

```powershell
# 在 <数据目录>\extensions 里执行
pnpm add link:C:\path\to\coopanion-world-github
```

扩展装在 `extensions/` 下，**装完要重启 Coopanion**（World 的定义是启动时导入的）。
重启后到 World 页签打开「GitHub」，填上用户名，点「立刻检查」应该就能看到最近的东西。

### 需要什么

- Coopanion ≥ 0.2.18（World API 6）
- Node ≥ 22
- 一个 GitHub 用户名（配置里填，或设环境变量 `GITHUB_USER`）
- 可选：一个 Token。只看动态可以只给读权限；要上传就得带写权限。

## Token 怎么给

在 World 页签的「Token（可选）」卡片里粘贴，先「测试」再「保存」。保存前会先用它调一次
`/user`；认不出身份就不写。Token 写进部署目录的 `.env`（默认变量名 `GITHUB_TOKEN`），
不写进 `config.json`，也不会出现在对话里。

权限建议（fine-grained PAT）：

- **Public repositories** 只读即可看到公开动态；
- 想看私有仓库：勾上对应仓库的 **Contents / Issues / Pull requests** 只读；
- 想看通知和 @：账号权限里的 **Notifications** 只读（classic PAT 则是 `notifications` scope）；
- 想上传到已有仓库：对应仓库的 **Contents** 读写；
- 想新建仓库：账号权限里的 **Administration** 读写（classic PAT 则是 `repo` scope）。

只想看、不想让她写，就别给写权限；也可以在 World 页签把「允许上传文件/项目」关掉。

## 配置项（`config.json` 的 `worlds.github`）

| 键 | 默认 | 说明 |
|---|---|---|
| `username` | `""` | GitHub 登录名，不带 @。空时尝试 `GITHUB_USER`、`git config github.user`。 |
| `intervalMinutes` | `15` | 定时检查间隔（5–360 分钟）。 |
| `notifyActivity` | `true` | 汇报自己的动态。 |
| `notifyFeedback` | `true` | 汇报别人的反馈。 |
| `notifyStars` | `true` | 汇报星标 / fork 变化。 |
| `quietFrom` / `quietTo` | `0` / `0` | 免打扰整点；相等表示关闭。 |
| `dailyAt` | `""` | 本地 `HH:MM` 的每日汇总；空表示关闭。 |
| `maxItems` | `8` | 每类最多列几条。 |
| `wake` | `true` | 有新东西是否叫醒桌宠。 |
| `paused` | `false` | 临时停掉定时检查。 |
| `allowUpload` | `true` | 允许上传工具写仓库；关掉后上传只会被拒绝。 |
| `tokenSecret` | `GITHUB_TOKEN` | Token 在 `.env` 里的变量名。 |

## 状态与数据

- 去重账本：`<dataDir>/github/state.json`（只存 id、仓库计数和时刻，不存评论正文）。
- 日志：`data/logs/core.log` 里的 `worlds.github` 行。
- 面板只读；扩展自己会写的东西只有：保存 Token、暂停开关、上传时对 GitHub 的提交。

## 开发

```powershell
npm test      # 纯逻辑：摘要措辞、去重、免打扰、上传扫描/计划/提交流程、describe.json 一致性
npm run smoke # 真打一次 GitHub API，把汇报打出来（不写状态）
```

`npm test` 用 `node --experimental-strip-types`，不需要构建；`webui/client.js` 是手写的纯 ESM，
也没有构建步骤。

## 隐私

- 只向 `api.github.com` 发请求，不带遥测。
- Token 只在请求头里用，不写日志。
- 汇报会进入会话上下文，这是它工作的方式；如果某些仓库不该进对话，就别给能读它们的 Token。
- 上传只写你确认过的那个路径；凭据类文件和依赖目录会被跳过，计划里会列出来。

## License

MIT
