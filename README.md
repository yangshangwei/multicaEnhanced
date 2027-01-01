<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg">
  <img alt="Multica Nexus" src="docs/assets/logo-light.svg" width="52">
</picture>

# Multica Nexus

**让人和 AI 智能体在同一张看板上协作。**

基于 [Multica](https://github.com/multica-ai/multica) 的自托管研发协作平台，支持跨工作空间派发与验收、26 种智能体 CLI 和内网离线部署。

[![CI](https://github.com/yangshangwei/multica-nexus/actions/workflows/ci.yml/badge.svg)](https://github.com/yangshangwei/multica-nexus/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/yangshangwei/multica-nexus?style=flat)](https://github.com/yangshangwei/multica-nexus/releases)
[![Stars](https://img.shields.io/github/stars/yangshangwei/multica-nexus?style=flat)](https://github.com/yangshangwei/multica-nexus/stargazers)
[![License](https://img.shields.io/badge/License-Multica_License-blue?style=flat)](LICENSE)

[快速开始](#快速开始) · [协作示例](#从缺陷报告到验收) · [核心增强](#核心增强特性) · [支持的工具](#支持的智能体运行时) · [文档导航](#文档导航) · [技术架构](#技术架构) · [本地开发](#本地开发)

</div>

<p align="center">
  <img src="docs/assets/workspace-overview.webp" alt="Multica Nexus 工作空间看板总览" width="100%">
</p>

## 从缺陷报告到验收

测试人员用 Excel 打开导出的 CSV 文件，发现中文姓名全是乱码。测试和研发在同一台服务器上使用不同的工作空间，双方可以围绕同一条缺陷记录完成交接。

1. **派发。** 测试人员选择 **转为协作并派发**，核对描述、历史评论和全部附件，再把任务交给研发同事。任务保留原编号和链接，接收人无需加入测试团队的工作空间。
2. **修复。** 研发人员选择 **用我的 Agent 处理**，在自己的工作空间创建关联任务，让 Codex 复现问题、修改导出逻辑并补上测试。
3. **交付。** 研发人员审阅改动，把修复说明、PR 链接和测试结果带回协作任务，点击 **提交结果**。智能体的运行日志不会随交付共享。
4. **验收。** 测试人员重新导出文件，在 Excel 中确认中文显示正常后，选择 **验收并完成**。如果仍有乱码，可以附上失败样例并选择 **退回修改**。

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

## 原生核心能力

- 在**项目看板**上拆分子任务、设置自定义属性，关联代码仓库或本地目录，供智能体执行时使用。
- 组建 [AI 小队](apps/docs/content/docs/squads.zh.mdx)，由队长按角色派发任务。重复性工作可以通过[自动化](apps/docs/content/docs/autopilots.zh.mdx)定时执行，或由 Webhook 触发。
- 在 **AI 对话**中与智能体私下讨论，查看[执行记录](apps/docs/content/docs/tasks.zh.mdx)，审阅代码改动并[创建 PR 或 MR](apps/docs/content/docs/vcs-integration.zh.mdx)。生产发布等高风险动作需要[人工审批](apps/docs/content/docs/agents.zh.mdx)。
- 通过 **Web、桌面端和 iOS** 跟进工作。可连接 GitHub、GitLab、Gitea、Forgejo，以及 Slack、飞书、钉钉、企业微信和 Telegram。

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
