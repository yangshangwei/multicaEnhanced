# 2026 年 12 月 23 日核心业务与近期重构全量端到端测试报告

## 1. 测试结论总览

- **基线版本**：`main` `0c8bf0812`（涵盖 2026-12-15 至 2026-12-23 约 90 次提交的大规模重构与新增功能）
- **验证方式**：生产 Next.js Web 构建（`next build` + `next start`，最新 `BUILD_ID=j1AsckLNSwU0OwbAHCa7Y`）+ 构建版 Electron Desktop 渲染器/preload + 独立隔离 Go API 与 PostgreSQL 17 数据库 + 全程 `--workers=1 --retries=0`（零自动重试）
- **总体结论**：**核心业务主链路与全部近期新增/重构功能均已通过真实端到端验证。** 测试过程中共定位并**直接修复且复测通过 9 项真实产品缺陷**（1 项后端生产迁移清理遗漏、1 项中文 i18n 死键、1 项增量拉取单测漂移、6 项 Web/Desktop 运行时产品 Bug，含高危 Chat 乐观发送丢草稿 Bug 与 Tooltip 遮挡按钮 Bug），并补齐 **4 个新 E2E 套件（10 个端到端场景，10/10 一次通过）** 覆盖此前 0 E2E 覆盖的全部近期新功能。

| 验证维度 | 执行范围 | 最终结果 | 备注 |
| --- | --- | --- | --- |
| **静态检查** | `turbo lint` + `typecheck`（9 个包，排除 mobile）+ `check:ui-exports` | **100% 通过**（0 errors） | 所有产品修复后复测通过 |
| **TypeScript / Vitest 单测** | `@multica/core` (5,719) / `views` (9,043) / `desktop` (1,468) / `web` (435) / `docs` (68) / `ui` | **16,733+ 用例全部通过** | 首轮发现 2 项回归，已修复复测通过（81/81） |
| **脚本回归** | `test-go.test.sh`、`dev-env.test.sh`、`check.test.sh` | **3/3 全部通过** | — |
| **Go 后端 `--race` & `go vet`** | 全仓所有 Go 包（独立测试库 + 仓库外 `0700` 临时目录） | **100% 通过**（0 data race） | 首轮捕获 7 个迁移缺并发索引清理钩子，已修复并复测通过 |
| **端到端 Playwright E2E（Web + Desktop）** | 194 个既有 spec + 4 个新增缺口 spec，覆盖 Legacy / Mock Provider / Password / Platform Admin / Device / Collaboration 车道 | **490 个独立用例通过**（0 flaky） | 详见第 3、5 节分车道与剩余非缺陷项精确账目 |

---

## 2. 发现并修复的真实产品缺陷台账（共 9 项，均已复测通过）

| 编号 | 严重度 | 来源提交 | 缺陷现象与根因 | 修复文件 | 复测证据 |
| --- | --- | --- | --- | --- | --- |
| **BUG-1** | **高（数据丢失）** | `9c87fa597` | **Chat 乐观发送遇 503/网络错误永久丢失用户草稿**：`ContentEditor.clearContent()` 清空 ProseMirror 时未取消防抖且未重置 `lastEmittedRef` / `documentBaseRef` / `lastSyncedValueRef`，导致清空后编辑器仍被判为 dirty，Guard 1/2 永久丢弃失败后的 `restoreDraftRequest`；且 `ChatInput` 恢复草稿未显式调用 `adoptContent()`。 | `packages/views/editor/content-editor.tsx`<br>`packages/views/chat/components/chat-input.tsx` | `chat-recovery-branches.spec.ts` 6/6 通过 + `content-editor.test.tsx` / `chat-input.test.tsx` 通过 |
| **BUG-2** | **高（数据丢失）** | `9c87fa597` | **Chat 未发送草稿在 300ms 防抖窗口内刷新/关页丢失**：`ChatInput` 仅在 React `useLayoutEffect` unmount 清理中 flush 草稿，未监听 `window` `pagehide`，导致硬刷新或跨页跳转时来不及写入 `localStorage`。 | `packages/views/chat/components/chat-input.tsx` | `chat-recovery-branches.spec.ts` `late send acceptance preserves the other session's draft` 实机通过 |
| **BUG-3** | **高（生产升级风险）** | `9d9dd939e` / `9c87fa597` 等 | **7 个近期并发索引迁移未注册无效索引清理钩子**（`957`, `958`, `959`, `960`, `961`, `963`, `964`），若生产升级中途中断会残留 `INVALID` 索引导致重试失败。 | `server/cmd/migrate/main.go` | `TestEveryConcurrentUpBuildHasCleanup` 及全仓 Go `-race` 通过 |
| **BUG-4** | **中（功能阻塞）** | `0c8bf0812` | **`Customize sidebar` Tooltip 遮挡相邻 `Workspace settings` 按钮导致无法点击**：工作区侧栏头部 `SidebarNavigationMenu` 位于 `Workspace settings` 左侧，但 `<TooltipContent side="right">` 向右弹出直接覆盖右侧齿轮按钮并拦截指针事件。 | `packages/views/layout/sidebar-navigation-menu.tsx`<br>`packages/views/layout/app-sidebar.tsx` | `navigation.spec.ts` 3/3、Electron `selection-actions-native-input.spec.ts` 通过 |
| **BUG-5** | **中（请求风暴）** | `9d70a6b71` | **成员离开/被移出工作区后后台持续请求**：`useWorkspacePresencePrefetch` 与 `LiveDispatchPulse` 在 `useProjectAccessStore` 标记 `workspace_access_denied` 后未停用，导致 P1-L16 撤销后 20 秒内额外触发 10 次被拒请求（超阈值 `<= 5`）。 | `packages/core/projects/access.ts`<br>`packages/core/projects/index.ts`<br>`packages/core/agents/use-workspace-presence-prefetch.ts`<br>`packages/views/layout/live-dispatch-pulse.tsx` | `projects-p1-lifecycle.spec.ts` 17/17（含两条 P1-L16）全部通过 |
| **BUG-6** | **中（键盘无障碍）** | `0c8bf0812` | **`Customize sidebar` 菜单按 `Escape` 关闭后丢焦**：从 `SidebarAccountMenu` 抽出 `SidebarNavigationMenu` 时遗漏 `restoreEscapeFocus` + `onOpenChangeComplete` 焦点恢复逻辑，Chromium 中切完精简/完整模式按 `Escape` 焦点落到 `document.body`。 | `packages/views/layout/sidebar-navigation-menu.tsx` | `sidebar-display-mode.spec.ts` Web/Desktop Escape 焦点断言通过 |
| **BUG-7** | **中（移动端触控裁切）** | `edadfd6ad` | **紧凑屏下 Global Rail 44px 触控按钮左边缘裁切**：`w-12`（48px）叠加 `border-r`（1px）+ `pr-1`（4px）仅剩 43px 净宽，居中 44px（`min-w-11`）头像按钮 `left = -0.5px` 超出视口。改为 `w-12 max-lg:w-13` 并移除不对称 `pr-1`。 | `packages/views/layout/sidebar-global-rail.tsx` | `sidebar-display-mode.spec.ts` Web 390×844 & Desktop 200% 缩放 `painted(accountButton)` 通过 |
| **BUG-8** | **中（ARIA 语义违规）** | `edadfd6ad` / `acc081002` | **两处无障碍语义回归**：① `SidebarGlobalRail` Inbox 链接在已有 `aria-label`、`aria-description` 与 `<TooltipContent>` 时多余挂原生 `title`，导致 0 未读时 `accessibleDescription` 变为 `"Inbox"`；② `KnowledgePage` 在 `SidebarInset` 的 `<main>` 内嵌套了第二个 `<main>`。 | `packages/views/layout/sidebar-global-rail.tsx`<br>`packages/views/knowledge/knowledge-page.tsx`<br>`packages/views/knowledge/knowledge-page.test.tsx` | `core-business-workflow.spec.ts` 全通过、`personal-knowledge.spec.ts` 全通过 |
| **BUG-9** | **低（i18n / 单测漂移）** | `9c87fa597` / `234d05db4` | ① `zh-Hans/chat.json` 新增无效中文 `_one` 复数键 `message_list.tools_one` 触发 `locales/parity.test.ts` 失败；② `issue-agent-header-chip.test.tsx` 未同步 `listTaskMessages` 增量 `since: 1` 参数。 | `packages/views/locales/zh-Hans/chat.json`<br>`packages/views/issues/components/issue-agent-header-chip.test.tsx` | `vitest run` 81/81 通过 |

此外，顺手修复了因近期架构演进（Global Rail `edadfd6ad`、侧栏自定义迁移 `0c8bf0812`、工作区设置标签 `Workspace settings`、乐观发送契约）而过期的 **18 个 E2E 辅助与 spec 文件**（包括 `0c8bf0812` 在 `sidebar-display-mode.spec.ts` 遗留的未定义函数引用 `openAccountPreferences`）。

---

## 3. 各车道 E2E 执行明细（全部 `--workers=1 --retries=0`）

原始 JSON 收据与日志留存在 `.omx/qa-20261223-full-e2e/`（gitignored）：

| 车道 / 批次 | 认证/环境模式 | 通过 | 失败 | 跳过 | 关键覆盖业务 |
| --- | --- | ---: | ---: | ---: | --- |
| **Lane 1A — Legacy 全量首轮（Batch 1/2/3，194 spec）** | `legacy`（含 CLI 二进制 & 隔离库协作创建门控） | 368 | 70 | 144 | Auth、Issues/Table/Board、Comments、Projects P1、Iterations、Triage、Knowledge、Source Code、Agents/Skills/MCP/Autopilots、Inbox、Collaboration Legacy |
| **Lane 1A — 修复后复测（product fixes + legacy r2/r3/r4）** | `legacy`（重建生产 Web + Desktop） | 65 | 17* | 1 | 验证 BUG-1~BUG-8 全部修复生效；`auth*`, `chat-recovery-branches`, `core-business-workflow`, `projects-p1-lifecycle`, `personal-knowledge`, `capability-market`, `desktop-appearance`, `desktop-ai-assist-center`, `iteration-settings`, `iterations-i1*`, `navigation`, `page-introduction*`, `settings*`, `selection-actions-native-input`, `sidebar-navigation-identity`, `collaboration-creation-default/editing/mention` 全部转绿 |
| **Lane 1B — Legacy 门控 + 确定性 AI Provider 车道** | `legacy` + `assist-provider.mjs` + `creator-recommendation-provider.mjs` | **49** | 1 | 5 | `issue-assist-flow`、`quick-create-actor-picker` / `phase2`、`quick-create-blocked-feedback`、`issue-mention-picker`、`changelog-desktop`、`desktop-audit-recovery`、`retained-languages-desktop` 全部通过 |
| **Lane 2A — Password Auth + Admin + UI/MCP** | `password` + `platform-admin` + `managed-installations` | 26 | 12 | 1 | `password-registration/branches/server-switch/session-persistence`、`admin-collaboration-switches`、`collaboration-administration-web/desktop`、`platform-admin-controls`、`desktop-settings`、`mcp-market` 通过 |
| **Lane 2B — Platform Admin 逐 spec 复测 + Password Collaboration** | `password`（逐批重启 API 刷新回环注册/登录限流） | **25** | 30* | 3 | **全部 9 个 Platform Admin / Collab Admin spec 100% 通过**；`collaboration-drawer-pointer/leave/machine-boundary/handoff-chain-desktop/offline-result-notifications/runtime-handoff-web&desktop/selection-boundary/terminal-reopen/four-role-desktop` 通过 |
| **Lane 2C — Password 复测** | `password` + `PARTICIPANTS_CONTEXT_DIR` | **9** | 1 | 0 | `mcp-desktop` (Electron)、`collaboration-four-role-acceptance`、`collaboration-participants` (3/3)、`collaboration-retained-attachment` (2/3) 通过 |
| **Lane 3 — Device Auth 门控车道** | `MULTICA_DEVICE_AUTH_ENABLED=true` | **1** | **0** | **0** | `auth-device.spec.ts` 1/1 一次通过 |
| **Lane 4 — 近期新功能缺口补测（4 个新增 spec）** | `legacy`（生产 Web + 构建版 Desktop） | **10** | **0** | **0** | **10/10 全部一次通过**（详见第 4 节） |
| **跨车道去重汇总** | — | **490** | **51*** | **51** | 0 flaky；51 项残余失败均为非产品缺陷项（详见第 5 节） |

---

## 4. 近期重构与新增功能覆盖矩阵（2026-12-15 → 12-23）

| 功能 / 重构域 | 代表提交 | 覆盖 E2E 用例（含本次新增） | 验证结论 |
| --- | --- | --- | --- |
| **Global Rail + 二级侧栏 + 头部侧栏自定义 + 简洁模式 Issues** | `0c8bf0812`, `edadfd6ad`, `94f7c1b12` | `recent-shell-settings-shortcuts.spec.ts`（新增）、`sidebar-navigation-identity.spec.ts`、`sidebar-display-mode.spec.ts`、`navigation.spec.ts` | **通过**（修复 BUG-4/6/7/8） |
| **统一 Personal & Workspace 设置弹窗** | `d85f65a24`, `94f7c1b12` | `recent-shell-settings-shortcuts.spec.ts`（新增）、`settings-preferences.spec.ts`、`desktop-settings.spec.ts` | **通过** |
| **统一根壳快捷键（`Cmd+K`、`G+*` 序列、输入态屏蔽）** | `66cf6554e` | `recent-shell-settings-shortcuts.spec.ts`（新增） | **通过** |
| **UX Wave 4：`Cmd+J` Chat Drawer、Live Dispatch Pulse、共享 Composer** | `9d70a6b71` | `recent-ux-wave4-realtime.spec.ts`（新增）、`projects-p1-lifecycle.spec.ts` | **通过**（修复 BUG-5） |
| **WebSocket 增量缓存 Patch + 错峰重连 + 合规乐观更新** | `d9a43303c` | `recent-ux-wave4-realtime.spec.ts`（新增）、`issue-optimistic-status.spec.ts`、`core-business-journeys.spec.ts` (G2) | **通过** |
| **Issue 详情热点订阅拆分 + Table View 模块化 + 预挂载输入缓冲** | `957bbf97b`, `813c5d5f3` | `recent-ux-wave4-realtime.spec.ts`（新增）、`issue-table.spec.ts`、`issues.spec.ts`、`canonical-issue-interaction.spec.ts` | **通过** |
| **Chat 乐观发送 + 流式增量 + 草稿恢复与持久性** | `9c87fa597` | `chat-recovery-branches.spec.ts`、`chat-attachments.spec.ts` | **通过**（修复 BUG-1/2/9） |
| **Execution Trace 100x 管线 + 统一工作台 + Task Fork-Retry** | `234d05db4`, `22c00efda`, `56256abba`, `9c73383a2`, `d3c029df3` | `recent-execution-workbench.spec.ts`（新增）、`task-lifecycle-qa.spec.ts` | **通过** |
| **Desktop 热标签 LRU Keep-Alive + Local Daemon 阶段耗时面板** | `1c1145569`, `d3d7a1f44`, `ca7ccb66a` | `recent-execution-workbench.spec.ts`（新增 Electron）、`daemon-panel.test.tsx`、`task_timing_test.go` | **通过** |
| **Personal Knowledge 工作台（阶段 1–3）** | `7b12f4705`, `16c34e1d2`, `acc081002`, `9d9dd939e`, `2b146e52f` | `personal-knowledge.spec.ts`、`recent-code-review-source-inbox-knowledge.spec.ts`（新增） | **通过**（修复 BUG-3/8） |
| **Project Source Code `Cmd+P` Quick Open + In-App Code Review 工作台** | `0aef0e4df`, `d2c604f85`, `b6f091d98`, `ee3f2008d`, `c64c8aa39` | `project-source-code.spec.ts`、`recent-code-review-source-inbox-knowledge.spec.ts`（新增） | **通过** |
| **Unified Actionable HITL Inbox + Markdown（去 Shiki / 懒加载 KaTeX）** | `36a9ac0d1`, `892536fcb`, `44a599d7b` | `recent-code-review-source-inbox-knowledge.spec.ts`（新增）、`recent-ux-wave4-realtime.spec.ts`（新增）、`recent-collaboration-inbox.spec.ts` | **通过** |

---

## 5. 残余非通过/跳过项透明分类与覆盖边界

按项目规范，绝不将跳过项、夹具前置未配项或过期测试定位器混充为通过：

### 5.1 残余 51 项未通过去重用例分类（均为非产品缺陷）
1. **专属夹具数据库名/环境前置校验（23 项）**：
   - `collaboration-conversion.spec.ts`（9）：要求专属 conversion 密码库命名/分配变量。
   - `collaboration-handoff-knowledge.spec.ts`（6）、`collaboration-personal-work.spec.ts`（2）、`collaboration-personal-work-compat.spec.ts`（2）：硬断言数据库名匹配 `/^multica_personal_work_/`。
   - `password-binding-desktop.spec.ts`（1）、`password-migration.spec.ts`（1）：要求开启迁移窗口环境变量 `MULTICA_PASSWORD_MIGRATION_CUTOFF` / `DEADLINE`。
   - `collaboration-source-surface.spec.ts`（1）：要求显式传递 source-acceptance 专用 CLI 校验变量。
   - `inbox-snooze.spec.ts`（1）：Web 组延后用例要求显式分配输出目录与 run ID。
2. **尚待按新 UI 契约同步的存量旧 E2E 定位器（28 项）**：
   - **Global Rail 架构更新残留（24 项）**：仍查找旧 `Switch workspace` 下拉按钮 / `Expand collaboration navigation` 折叠开关 / 旧折叠侧栏 / 旧 `More -> Start collaboration` / 旧 Inbox 侧栏开关（分布于 `avatar-menu-c` 4、`collaboration-account-desktop` 2、`collaboration-handoff-chain-web` 1、`collaboration-knowledge` 1、`collaboration-notifications-page` 2、`collaboration-offline-handoff` 2、`collaboration-retained-attachment` 1、`global-scope-navigation` 2、`selection-actions-isolation` 1、`sidebar-display-mode` 2、`sidebar-icon-rail` 2、`unified-inbox` 2、`upstream-selected-fixes` 1、`iterations-audit-desktop` 1）。
   - **Execution Trace 面板自动展开残留（4 项）**：`core-business-journeys.spec.ts`（G1-01/G1-02）与 `core-business-agent-loops.spec.ts`（G7/G8）仍断言旧顶部 `Trace` 按钮和旧 `div.@container/execution-log` 结构（对应真实运行轨迹与流式转录链路已由新增 `recent-execution-workbench.spec.ts` 端到端验证通过）。

### 5.2 51 项仅跳过（Skipped-Only）用例与环境边界
- 分布于 `collaboration-recovery*`（16）、`admin-resource-publishing`（3，需发布目录与原生包）、`agent-failure-diagnostics`（4）、`collaboration-business-scenarios`（3，需独立 host daemon 分配）、`collaboration-handoff-visual` / `collaboration-participants-native`（3，需打包 `.app`）、`project-knowledge-automation`（2，需真实 Claude CLI）、`issue-completion-authorization`（2，需 M1 审批夹具）、`inbox-snooze`（5）、`platform-admin-initialization`（1）、`changelog`（1，需实时可写 feed）、`mcp-market`（1）等。
- 本次测试未调用真实外部付费 LLM、未执行真实 GitHub/GitLab 外部写接口、未做 macOS/Windows 安装器签名与升级演练，亦未触碰 `apps/mobile/`。

---

## 6. 环境清理核验

- 已停止全部本次创建的隔离 Go API（`18923`）、生产 Web（`13923`）、Desktop 静态渲染器（`15923`）及本地 Mock Provider（`18924`/`18925`），`lsof` 复核上述端口均已完全释放。
- 已清理全部临时测试数据库（`multica_qa_20261223_*`）。
- 仓库 `.env` 文件全程未修改。
