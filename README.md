<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg">
  <img alt="Multica Nexus" src="docs/assets/logo-light.svg" width="52">
</picture>

# Multica Nexus

**让人和 AI 智能体成为一支真正的团队。**

像给同事派任务一样，把工作交给 AI 智能体。它会在看板上接手任务、汇报进展，遇到阻碍时向你求助，完成后交回成果供你审阅。

Multica Nexus 是基于 [Multica](https://github.com/multica-ai/multica) 的自托管研发协作平台。你可以在控制台查看执行拓扑、审阅代码、提交 PR 或 MR，并把经验存入知识库，供下一次任务使用。

[![CI](https://github.com/yangshangwei/multica-nexus/actions/workflows/ci.yml/badge.svg)](https://github.com/yangshangwei/multica-nexus/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/yangshangwei/multica-nexus?style=flat)](https://github.com/yangshangwei/multica-nexus/releases)
[![Stars](https://img.shields.io/github/stars/yangshangwei/multica-nexus?style=flat)](https://github.com/yangshangwei/multica-nexus/stargazers)
[![License](https://img.shields.io/badge/License-Multica_License-blue?style=flat)](LICENSE)

[从 SDLC 到 ADLC](#从-sdlc-到-adlc) · [协作示例](#从缺陷报告到验收) · [快速开始](#快速开始) · [团队与部署](#核心增强特性) · [26 种 CLI](#支持的智能体运行时) · [文档](#文档导航) · [开发](#本地开发)

</div>

<p align="center">
  <img src="docs/assets/workspace-overview.webp" alt="Multica Nexus 工作空间看板总览" width="100%">
</p>

## Multica 的核心理念

[Multica](docs/VISION.zh.md) 把人和智能体放在同一张看板上。打开一条任务，接手的同事就能看到最初的目标、讨论中做出的决定、智能体执行过的操作和交付成果。

- **智能体可以担任任务负责人。** 你可以指派同事、[智能体](apps/docs/content/docs/agents.zh.mdx)或 [AI 小队](apps/docs/content/docs/squads.zh.mdx)。小队由队长协调分工，重复性工作可以[定时或通过 Webhook 触发](apps/docs/content/docs/autopilots.zh.mdx)。
- **团队选择工具和执行环境。** 在自己的电脑或服务器上运行 Claude Code、Codex、Cursor 等 [26 种智能体 CLI](#支持的智能体运行时)，通过项目仓库、Skills 和 MCP 提供工作所需的代码、方法和工具。
- **人决定方向，也对结果负责。** 你可以随时补充要求、查看[执行日志](apps/docs/content/docs/tasks.zh.mdx)和[用量](apps/docs/content/docs/usage.zh.mdx)，通过[收件箱](apps/docs/content/docs/inbox.zh.mdx)处理审批请求，最后根据实际成果决定是否验收。

团队可以通过 Web、桌面端和 iOS 跟进工作，连接 GitHub、GitLab、Gitea、Forgejo，也可以通过 Slack、飞书、钉钉、企业微信或 Telegram 与智能体协作。

## 从 SDLC 到 ADLC

软件开发生命周期（**SDLC**，Software Development Lifecycle）涵盖需求、设计、编码、测试、部署和维护。当多个智能体同时参与开发时，你怎么知道谁在执行、改动是否符合预期，以及哪些经验值得复用？

在 Nexus 中，**ADLC**（Agentic Development Lifecycle）指智能体驱动的研发生命周期。人定义目标和验收条件，智能体结合项目上下文分工完成编码和测试。团队通过执行可视化及时发现阻塞，在审阅时提出修改意见，再把验证过的做法留给下一次任务。

```mermaid
flowchart LR
    goal["人定义目标"] --> work["智能体编码与测试"]
    work --> review{"人审阅变更"}
    review -->|行级反馈| work
    review -->|通过| pr["提交 PR 或 MR"]
    pr --> accept["交付与验收"]
    accept --> knowledge["整理知识"]
    knowledge -.->|下次复用| goal
```

### Nexus 控制台的可视化观测与代码审阅

| 工作中想知道什么 | 在哪里看、怎么处理 |
| --- | --- |
| 智能体做到哪一步了？ | 在任务的 **实时轨迹** 中查看代码检索、修改、测试和交付各阶段的耗时，点击 **定位日志** 查看对应命令和输出。小队轨迹会显示角色交接、退回和复测。 |
| 哪个环节在等待？ | 打开 **执行拓扑**，从当前任务切换到整个工作空间，沿着触发源、执行任务和运行时查看排队、目录占用、长时间无输出等情况。 |
| 换一种方案会更好吗？ | 从支持的执行节点发起 **Fork 重试**，补充修改要求。在 **分支对比** 中比较候选方案的耗时、Token 用量和代码差异，再选择后续执行沿用的方案。 |
| 从哪里找到相关代码？ | 在项目的[源码](apps/docs/content/docs/project-resources.zh.mdx)页搜索文件、查看提交历史。选中代码就能提问、建任务或补充到已有任务。 |
| 智能体改了哪些代码？ | 在任务的 **代码变更** 中查看本轮增量、自上次审阅后的差异或累计变更。可以逐行批注、提交审阅结论，并让原智能体按意见返修。 |
| 如何把改动交给团队评审？ | 在[代码审阅窗口](apps/docs/content/docs/vcs-integration.zh.mdx)插入审阅摘要，创建或更新 **GitHub PR** 或 **GitLab MR**。工作空间需配置对应的仓库连接和写入权限。尚未推送的分支可由在线守护进程推送。 |

### 知识库如何帮助下一次开发

- **个人知识库** 可以从 AI 对话、任务和代码审阅中提炼笔记。你可以对照差异，采纳草稿或合并到已有笔记，再跨工作空间用 `@` 引用。智能体可以通过 [`multica kb`](apps/docs/content/docs/cli.zh.mdx) 在授权范围内只读检索。
- **项目知识** 来自团队确认过的实践。启用自动整理后，归属项目的协作任务通过验收时，系统会从交付材料中提炼经验。后续执行按来源、权限和有效期使用[已采纳的知识](apps/docs/content/docs/collaboration-knowledge.zh.mdx)。

## 从缺陷报告到验收

测试人员用 Excel 打开导出的 CSV，发现中文姓名全是乱码。测试和研发分属同一台服务器上的不同工作空间，可以这样协作。

1. **定义验收条件。** 测试人员附上样例，要求 Excel 直接打开时中文可读，含逗号的姓名也要保留在同一列。选择 **转为协作并派发**，核对共享资料后派给研发同事。任务保留原编号和链接，接收人无需加入测试工作空间。
2. **跟踪修复。** 研发人员选择 **用我的 Agent 处理**，在自己的工作空间创建关联任务，让 Codex 复现并修复问题。看到轨迹停在测试阶段时，可以定位到最后一条命令，检查测试输出。
3. **审阅并返修。** 第一轮解决了乱码，却漏测了含逗号的姓名。研发人员在导出逻辑旁添加行级批注，选择 **需修改** 并通知原智能体。第二轮切换到 **自上次审阅后**，核对新增的测试用例，再创建 PR 或 MR。
4. **交付并复用。** 研发人员把修复说明、变更链接和测试结果带回协作任务。测试人员用样例复测并验收，再把两条检查项保存为个人知识库里的 "CSV 导出回归清单"。下次创建报表任务时，用 `@` 引用这份清单即可。

[查看协作空间操作指南](apps/docs/content/docs/collaboration.zh.mdx) · [维护交接说明与任务经验](apps/docs/content/docs/collaboration-knowledge.zh.mdx)

## 快速开始

### 1. 在本机启动服务

准备好 Git、Make、curl、OpenSSL 和带 Compose v2 的 Docker，确认本机端口 `3000` 和 `8080` 可用。

```bash
git clone https://github.com/yangshangwei/multica-nexus.git
cd multica-nexus
make selfhost-build
```

`make selfhost-build` 从当前源码构建 Multica Nexus，启动 PostgreSQL、Go 后端和 Web 前端。`make selfhost` 默认拉取上游 Multica 的预构建镜像。

> [!TIP]
> 首次安装时无需手动复制 `.env.example`。如果目录里没有 `.env`，构建命令会自动创建它，并随机生成数据库密码、`JWT_SECRET` 和 `MULTICA_VCS_SECRET_KEY`。已有 `.env` 时会沿用原配置，请确认 `JWT_SECRET` 已填写。

### 2. 打开工作空间

访问 [http://localhost:3000](http://localhost:3000)，按引导创建工作空间。可以用下面的命令检查后端是否就绪。

```bash
curl -fsS http://localhost:8080/readyz
```

返回 `{"status":"ok","checks":{"db":"ok","migrations":"ok"}}` 表示数据库连接和迁移检查均已通过。需要停止服务时，运行 `make selfhost-stop`。

> [!IMPORTANT]
> 默认配置只监听本机，并开启设备身份登录。能访问 API 的客户端可以直接创建身份。向团队开放前，请先配置[登录方式](apps/docs/content/docs/auth-setup.zh.mdx)和[反向代理](apps/docs/content/docs/self-host-quickstart.zh.mdx)。

### 3. 把第一条任务交给智能体

1. 在执行任务的电脑上[安装并登录一款 AI 编程工具](apps/docs/content/docs/install-agent-runtime.zh.mdx)，例如 Claude Code 或 Codex。
2. 使用 Web 时，在执行电脑上安装 [Multica CLI](apps/docs/content/docs/cli.zh.mdx)。如果服务也在这台电脑上，运行 `multica setup self-host` 即可连接。使用[桌面端](apps/docs/content/docs/desktop-app.zh.mdx)时，登录后应用会自动启动守护进程。设备身份模式下，浏览器和桌面端各自保存身份。
3. 进入 **智能体 → 新建智能体**，选择在线运行时并完成创建。给它分配一条任务，再到任务详情中查看执行记录和回复。可以先试试下面这条任务。

> 在 Excel 中打开导出的 CSV 文件时，中文姓名显示为乱码。请列出最小复现步骤、需要补充的信息和修复后的验收条件。

[从零完成一个示例项目](apps/docs/content/docs/tutorial.zh.mdx) · [内网部署与离线升级](#内网部署与离线升级) · [本地开发](#本地开发)

## 核心增强特性

| 场景 | 可以做什么 |
| --- | --- |
| 跨团队协作 | 在[协作空间](apps/docs/content/docs/collaboration.zh.mdx)查看当前待办、转交任务、请求补充信息，按时间顺序回看每次交付和验收意见。 |
| 需求与迭代 | 用[分拣台](docs/triage.zh-CN.md)批量导入和审核需求，接纳后安排到[迭代](apps/docs/content/docs/iterations.zh.mdx)，或直接派为协作任务。 |
| 个人工作台 | 在 **我的任务** 中查看分配给自己、由自己创建或交给智能体和 AI 小队的工作。切换到精简导航后，可以固定常用入口。 |
| 需求描述辅助 | 配置[兼容 OpenAI API 的模型服务](docs/ai-instruction-optimization-setup.zh-CN.md)后，创建任务时可用 **帮我完善** 整理描述、列出待澄清的问题。 |
| 能力市场 | 集中选用 MCP、Skills、AI 小队模板和智能体模板。团队可以共享 [MCP 配置](apps/docs/content/docs/mcp.zh.mdx)，按需分配给智能体。 |
| 平台管理 | 使用密码登录的自托管部署可以启用 [`/admin` 后台](apps/docs/content/docs/platform-administration.zh.mdx)，管理账号、查看安装实例和执行状态、处理告警、查询审计记录。平台角色与工作空间角色分别授权。 |

### 内网部署与离线升级

| 需求 | 操作入口 |
| --- | --- |
| 首次离线安装 | 在联网机器上用 [`make offline-bundle`](scripts/offline-bundle.sh) 打包镜像、Compose 文件和环境变量模板，再将安装包转入内网。 |
| 升级已有服务 | 用 [`make offline-upgrade-bundle`](scripts/build-offline-upgrade.sh) 构建升级包，按[离线升级手册](docs/offline-upgrade.zh-CN.md)核对版本、备份数据、[执行升级](scripts/offline-upgrade.sh)并验证服务。 |
| 分发桌面端 | 按[桌面端内网更新手册](docs/desktop-intranet-update-runbook.zh-CN.md)使用 [Nginx 配置](docker-compose.desktop-updates.yml)和[管理脚本](scripts/desktop-updates.sh)提供下载与自动更新。 |
| 发布内部资源 | 通过[资源发布配置](docker-compose.resource-publishing.yml)挂载内部目录，维护 [Skill 模板](docs/admin-resource-publishing.zh-CN.md)和 [MCP 目录](docs/mcp-intranet-setup.md)。 |

服务端[内嵌中文使用文档](docs/design/docs-in-app-design.md)，Web 和桌面端可直接读取对应版本的说明。智能体调用哪些模型服务由执行工具的配置决定。部署在隔离网络时，还需确认所选工具和模型在内网可用。

## 支持的智能体运行时

[守护进程](apps/docs/content/docs/daemon-runtimes.zh.mdx)会检测执行电脑上已安装的工具。可以为不同智能体选择不同的工具和执行电脑。

| 工具 | CLI 命令 | 工具 | CLI 命令 |
| --- | --- | --- | --- |
| Claude Code | `claude` | OpenAI Codex | `codex` |
| Cursor Agent | `cursor-agent` | GitHub Copilot CLI | `copilot` |
| OpenCode | `opencode` | OpenClaw | `openclaw` |
| Antigravity | `agy` | Hermes | `hermes` |
| Pi | `pi` | Oh-My-Pi | `omp` |
| Kimi CLI | `kimi` | Kiro CLI | `kiro-cli` |
| Qwen Code | `qwen` | QwenPaw | `qwenpaw` |
| Qoder CLI | `qodercli` | Qoder CN CLI | `qoderclicn` |
| CodeBuddy | `codebuddy` | Trae CLI | `traecli` |
| DeepSeek Harness | `dsh` | MiniMax Code | `mcode` |
| DevEco Code | `deveco` | 华为云 CodeArts | `codearts` |
| Grok | `grok` | Reasonix | `reasonix` |
| Dim | `dim` | ZeroClaw | `zeroclaw` |

各工具的会话恢复、MCP 托管与 Skill 注入差异见[工具支持范围说明](apps/docs/content/docs/providers.zh.mdx)。

## 文档导航

| 主题 | 文档入口 |
| --- | --- |
| **功能全景与使用指南** | [功能总览与入口](apps/docs/content/docs/feature-overview.zh.mdx) · [核心概念](apps/docs/content/docs/concepts.zh.mdx) · [上手教程](apps/docs/content/docs/tutorial.zh.mdx) |
| **跨空间协作与研发流程** | [协作空间](apps/docs/content/docs/collaboration.zh.mdx) · [交接说明与知识](apps/docs/content/docs/collaboration-knowledge.zh.mdx) · [分拣台说明](docs/triage.zh-CN.md) · [迭代管理](apps/docs/content/docs/iterations.zh.mdx) |
| **执行观测与代码审阅** | [执行记录与诊断](apps/docs/content/docs/tasks.zh.mdx) · [统计与用量](apps/docs/content/docs/usage.zh.mdx) · [项目源码](apps/docs/content/docs/project-resources.zh.mdx) · [代码审阅与 PR / MR](apps/docs/content/docs/vcs-integration.zh.mdx) |
| **知识复用** | [个人知识库与 CLI](apps/docs/content/docs/cli.zh.mdx) · [项目知识与验收](apps/docs/content/docs/collaboration-knowledge.zh.mdx) |
| **智能体与工具** | [智能体](apps/docs/content/docs/agents.zh.mdx) · [AI 小队](apps/docs/content/docs/squads.zh.mdx) · [MCP 配置](apps/docs/content/docs/mcp.zh.mdx) · [Skills](apps/docs/content/docs/skills.zh.mdx) · [配置需求描述助手](docs/ai-instruction-optimization-setup.zh-CN.md) |
| **自托管与企业治理** | [自托管指南](docs/SELF_HOSTING.md) · [高级配置](docs/SELF_HOSTING_ADVANCED.md) · [平台管理后台](apps/docs/content/docs/platform-administration.zh.mdx) · [安全模型](apps/docs/content/docs/security-model.zh.mdx) |
| **内网运维与离线升级** | [离线升级手册](docs/offline-upgrade.zh-CN.md) · [桌面端内网更新手册](docs/desktop-intranet-update-runbook.zh-CN.md) · [后台资源发布](docs/admin-resource-publishing.zh-CN.md) · [内网 MCP 配置](docs/mcp-intranet-setup.md) |
| **客户端、CLI 与排障** | [桌面应用](apps/docs/content/docs/desktop-app.zh.mdx) · [CLI 与守护进程手册](docs/CLI_AND_DAEMON.md) · [环境变量参考](apps/docs/content/docs/environment-variables.zh.mdx) · [故障排查](apps/docs/content/docs/troubleshooting.zh.mdx) |
| **产品愿景与开发贡献** | [愿景](docs/VISION.zh.md) · [本地启停指南](docs/RUNNING.zh.md) · [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) |

## 技术架构

Web、桌面端和 iOS 连接同一套 Go 服务。服务端将任务、评论和执行记录保存在 PostgreSQL 中，通过 WebSocket 通知守护进程领取任务。守护进程在连接的电脑上调用智能体 CLI，将进度和结果写回任务。

| 层级 | 技术栈 | 目录 |
| --- | --- | --- |
| Web 前端 | Next.js 16（App Router） | [`apps/web/`](apps/web/) |
| 桌面端 | Electron（复用共享视图包，内置守护进程） | [`apps/desktop/`](apps/desktop/) |
| 移动端 | Expo / React Native（iOS） | [`apps/mobile/`](apps/mobile/) |
| 文档源码 | Fumadocs（同时嵌入后端提供内网文档） | [`apps/docs/`](apps/docs/) |
| 共享前端包 | React Query + Zustand + shadcn/Base UI | [`packages/core/`](packages/core/) · [`packages/ui/`](packages/ui/) · [`packages/views/`](packages/views/) |
| 后端与 CLI | Go（Chi Router、sqlc、gorilla/websocket） | [`server/`](server/) |
| 数据库 | PostgreSQL 17（`pgcrypto` + `pg_trgm`） | [`server/migrations/`](server/migrations/) |
| 部署与脚本 | Docker Compose、Helm Chart、离线打包与更新脚本 | [`deploy/`](deploy/) · [`scripts/`](scripts/) |

## 本地开发

准备 Node.js 22+、pnpm 10.28.2、Go 1.26.11 和 Docker。版本要求见 [`package.json`](package.json) 和 [`server/go.mod`](server/go.mod)。

```bash
pnpm install
make up C=api,web,desktop
make status
```

只开发 Web 时可直接运行 `make up`，默认启动 API 和 Web。`make down` 停止本地进程并保留数据库。提交前可用 `make check` 运行完整检查。

更多启动方式（含 `make dev`）、Git worktree 多实例和开发规范见[本地启停指南](docs/RUNNING.zh.md)、[贡献指南](CONTRIBUTING.md)和[仓库约定](CLAUDE.md)。

## 致谢与许可

Multica Nexus 基于 [Multica](https://github.com/multica-ai/multica) 开发。感谢 Multica 团队和社区贡献者。

本项目遵循 [Multica License](LICENSE)。许可包含 Apache License 2.0 条款及附加条件，涉及向第三方提供托管服务、商业嵌入和品牌标识。版权与署名见 [NOTICE](NOTICE)。

欢迎阅读[贡献指南](CONTRIBUTING.md)和[行为准则](CODE_OF_CONDUCT.md)。如需报告安全问题，请使用[安全策略](SECURITY.md)中的私密渠道。
