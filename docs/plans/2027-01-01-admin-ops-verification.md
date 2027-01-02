# 管理后台 P0 第一批验收

2027-01-01 至 01-02。基于 main 8242158a0 和上轮未提交工作树，按初始文件校验值区分增量。[总体方案与差距清单](2027-01-01-admin-ops.md) 记录原始目标。本次为第一批集成，未发布、未使用生产数据或调用真实模型与企业收件人。

## 已交付与边界

| 模块 | 实际结果 | 仍有差距 |
|---|---|---|
| 运维工作台 | 6 组菜单，现有 22 页、46 个管理路由。服务与检测器分别报告，未处理告警、严重告警、超时与断连驱动降级。24 小时按小时，7 天和 30 天按经过的 24 小时。显式历史固定。今日按执行创建时间和责任主体去重。失败影响按完成窗口聚合 | 无真实登录活跃度和空闲并发槽。存在缺失证据时按未知显示。30 秒识别目标未做真人计时 |
| 异常排查 | 客户端活跃、后台连接、可执行性和停接单分开。终端条件最多扫描 4 批再提供续页。按队列、超时、最近三次结果均失败、智能体、失败码下钻 | 连续失败只作查询。缺失责任人单列。精确等待排除迁移观测，告警可由已超阈值的等待下限触发 |
| 告警与通知 | 新增运行超时。排队及运行按部署分钟数配置。企业微信、钉钉、飞书、SMTP、Webhook 默认关闭。首次开启及明确恢复有持久记录、租约、最多 5 次尝试。独立探针支持 API、就绪、数据库、检测器和可选模型网关健康入口 | 尚无控制台规则编辑、长离线/连续失败/失败率/容量专用告警、按业务合并、静默、轮值和通用升级。探针需要独立部署，事件状态为内存。机器人和邮件仅本地协议验证，渠道接收不证明人员已读 |
| 运维待办 | 根操作按失败、超时、待确认、无法确认分类。领取、交回、复核沿用原因、版本、原键、审计。跨人不展示原始回执。迟到确认独立更新 | 交班回到公共队列，没有按姓名指定下一班。未统一独立资源发布回执。人工复核不消除机器未确认 |
| 权限 | 七种平台角色，按动作及受管目标约束，锁后重验，保留协作和工作空间内容边界 | 审计与观察者均只读，专属导出待后续实现 |
| 使用与成本 | 保留 Token 数据质量，新增已上报费用小计，十进制字符串避免精度损失。中英文在线及离线帮助同步 | 缺报和未定价不补零，尚无估价、榜单、对账或预算 |

## 验证与可复核证据

所有路径相对 output/playwright/admin-ops/。库在既有本机 PostgreSQL 容器内按用途单独创建，执行前核实 current_database()。结束后本批 8 个库已按分配记录回收，API、Web 和本地接收端已停止。未改仓库 .env。数据库重新验证须用新的专属库。

- 隔离迁移至 974。rollback.log 中 974、967、966 在存在受保护记录时按预期拒绝。空白副本依次执行 9 份 down 和 9 份 up 均通过。967–971 投递表和索引，972–973 待办索引，974 告警检查约束。先升级全部 API 与 Web 后授权，保持多副本配置一致。停写保留证据，禁止直接下迁删除在用数据。
- go -C server test 按 ^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup) 定向运行，handler-b.log 43、service-b.log 124、server-b.log 27 个顶层用例通过。另含 Docs 的 handler 复跑 46 项通过，其中 43 项重复。独立探针 -race、迁移定向检查、6 包 go vet、sqlc 1.31.1 重新生成差异检查均通过。watch.log 记录在真实隔离栈执行 -once，watch-down.log 记录停止测试 API 后的独立探测。
- pnpm --dir 对应目录 test admin 结果 Core 306、Views 201、Web 15，共 522 项通过。Web 视觉约束 111 项、Docs 49 项通过。三端 typecheck、管理目录 ESLint、平台 E2E 严格 tsc、Web 与文档生产构建、离线帮助文件比对通过。保留此前 CSS ::highlight 构建警告。首轮两个断言同时命中新选项或新链接，已精确定位；待办测试语言类型也已修复。
- Playwright Chromium 单 worker、零自动重试。生产 Next.js + Go + 本地隔离数据库。playwright-b.log 中 platform-admin-{inbox,observability,roles,workbench}.spec.ts 全部通过。工作台测试需要 E2E_PLATFORM_ADMIN=1、独立数据库身份 TASK_DATABASE_NAME、合成管理员及仅配置测试回环 Webhook 时的 E2E_ADMIN_LOOPBACK_DELIVERY=1。未打开控制台先触发排队异常。delivery.ndjson 两次演练均为首次 503、同事件重试 200、同告警恢复 200。未复跑全仓、全部后台浏览器用例或真实客户端升级。
- 中文暗色 1366×768 与 390×844 共 20 组合，visual.json 无整页横向溢出、缺失暗色或可见未翻译键。复核 zh-1366-overview.png、zh-390-overview.png、zh-1366-trend.png、zh-390-notification.png 和 .omx/reports/platform-admin-observability/overview-desktop.png、.omx/reports/platform-admin-inbox/inbox-mobile.png。首版健康提示与在途异常冲突，复核版本显示综合降级，长等待按天和小时展示。windows.json 中滚动两次截止相隔约 15 秒，固定区间轮询两次完全相同。

## 性能

perf.log 使用上轮测量夹具的本地副本 perf_test.go 和 Go overlay。250 个合成安装、750 个运行时、3 万次完成执行、500 个告警。每条路由预热 6 次、串行测量 45 次，共 450 个请求。包括路由鉴权和查询，不含浏览器网络。未构造大量待办、投递或失败积压，不得外推并发容量。与旧功能读取量不同，未主张整体提速。

| GET /api/admin 下的路径 | P50 毫秒 | P95 毫秒 | 单请求 SQL 数 |
|---|---:|---:|---:|
| `overview?range=24h` | 32.68 | 56.81 | 11 |
| `overview?range=7d` | 61.66 | 112.25 | 11 |
| `overview?range=30d` | 55.87 | 60.52 | 11 |
| `installations?condition=blocked` | 15.50 | 18.22 | 6 |
| `tasks?status=failed&problem=consecutive&time_basis=finished` | 5.05 | 8.38 | 5 |
| `tasks` | 7.50 | 12.07 | 5 |
| `alerts` | 1.82 | 3.39 | 6 |
| `operation-inbox` | 0.74 | 0.81 | 5 |
| `alert-deliveries` | 0.76 | 1.96 | 5 |
| `health` | 0.73 | 2.13 | 4 |

## 下一批

先按真实健康信号补规则版本、静默、升级策略和异常聚合，再扩展指定交班、主动容量采集和按价格版本的费用估算。延续平台账号保护、幂等和不可删除历史。P1/P2 项目仍在方案阶段。

## 本批文件

以下按相对最初工作树的实际差异列出，含本文。另有本地 Trellis 父任务和四个子任务、平台观测规范、视觉判定、验收输出及交接记录。未暂存、提交、发布或归档上次任务。

- `.env.example`
- `apps/docs/content/docs/platform-administration.mdx`
- `apps/docs/content/docs/platform-administration.zh.mdx`
- `apps/web/app/admin/alert-deliveries/page.tsx`
- `apps/web/app/admin/operations/[id]/review/page.tsx`
- `apps/web/app/admin/operations/page.tsx`
- `docker-compose.selfhost.yml`
- `docs/plans/2027-01-01-admin-ops-verification.md`
- `docs/plans/2027-01-01-admin-ops.md`
- `e2e/platform-admin-accounts.spec.ts`
- `e2e/platform-admin-inbox.spec.ts`
- `e2e/platform-admin-observability.spec.ts`（在上一批未提交改动上增补）
- `e2e/platform-admin-roles.spec.ts`
- `e2e/platform-admin-workbench.spec.ts`
- `packages/core/admin/alert-delivery-schema.test.ts`
- `packages/core/admin/alert-delivery-schema.ts`
- `packages/core/admin/alert-schema.test.ts`（在上一批未提交改动上增补）
- `packages/core/admin/alert-schema.ts`（在上一批未提交改动上增补）
- `packages/core/admin/control-schema.ts`（在上一批未提交改动上增补）
- `packages/core/admin/index.ts`
- `packages/core/admin/observability-queries.ts`
- `packages/core/admin/observability-schema.test.ts`
- `packages/core/admin/observability-schema.ts`（在上一批未提交改动上增补）
- `packages/core/admin/operation-draft.test.ts`
- `packages/core/admin/operation-draft.ts`（在上一批未提交改动上增补）
- `packages/core/admin/operation-inbox-schema.test.ts`
- `packages/core/admin/operation-inbox-schema.ts`
- `packages/core/admin/operation-queries.test.ts`
- `packages/core/admin/operation-queries.ts`（在上一批未提交改动上增补）
- `packages/core/admin/operation-schema.ts`
- `packages/core/admin/roles.ts`
- `packages/core/admin/schema.test.ts`
- `packages/core/admin/schema.ts`（在上一批未提交改动上增补）
- `packages/core/admin/user-schema.ts`（在上一批未提交改动上增补）
- `packages/core/admin/view-params.ts`（在上一批未提交改动上增补）
- `packages/core/api/client.ts`
- `packages/views/admin/admin-shell.test.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/admin-shell.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/alerts/alert-deliveries-page.test.tsx`
- `packages/views/admin/alerts/alert-deliveries-page.tsx`
- `packages/views/admin/alerts/alert-detail-page.test.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/alerts/alert-detail-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/alerts/alert-fields.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/alerts/alerts-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/audit/audit-code-labels.ts`（在上一批未提交改动上增补）
- `packages/views/admin/audit/audit-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/executions/execution-detail.test.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/executions/execution-list.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/executions/list-controls.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/index.ts`
- `packages/views/admin/installations/installation-common.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/installations/installations-page.test.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/installations/installations-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/observability/common.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/operations/control-form.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/operations/control-panel.test.tsx`
- `packages/views/admin/operations/control-panel.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/operations/operation-inbox-page.test.tsx`
- `packages/views/admin/operations/operation-inbox-page.tsx`
- `packages/views/admin/operations/operation-receipt.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/overview/overview-page.test.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/overview/overview-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/overview/workbench.tsx`
- `packages/views/admin/resources/resources-page.test.tsx`
- `packages/views/admin/resources/resources-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/settings/settings-page.test.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/settings/settings-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/users/user-action-form.test.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/users/user-action-form.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/users/user-detail-page.test.tsx`
- `packages/views/admin/users/user-detail-page.tsx`（在上一批未提交改动上增补）
- `packages/views/admin/users/users-page.tsx`（在上一批未提交改动上增补）
- `packages/views/locales/en/admin.json`（在上一批未提交改动上增补）
- `packages/views/locales/zh-Hans/admin.json`（在上一批未提交改动上增补）
- `server/cmd/admin-watchdog/README.md`
- `server/cmd/admin-watchdog/main.go`
- `server/cmd/admin-watchdog/main_test.go`
- `server/cmd/admin-watchdog/notify.go`
- `server/cmd/admin-watchdog/probe.go`
- `server/cmd/migrate/main.go`
- `server/cmd/server/main.go`
- `server/cmd/server/platform_admin.go`
- `server/cmd/server/platform_roles_test.go`
- `server/cmd/server/router.go`
- `server/internal/docs/content/pages/platform-administration.json`
- `server/internal/docs/content/search-index.json`
- `server/internal/handler/admin_admission.go`
- `server/internal/handler/admin_alert.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_alert_delivery.go`
- `server/internal/handler/admin_alert_delivery_test.go`
- `server/internal/handler/admin_audit.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_auth.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_execution.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_inbox.go`
- `server/internal/handler/admin_inbox_test.go`
- `server/internal/handler/admin_installation.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_installation_test.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_observability_test.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_operation.go`
- `server/internal/handler/admin_overview.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_overview_test.go`（在上一批未提交改动上增补）
- `server/internal/handler/admin_query.go`
- `server/internal/handler/admin_resource.go`
- `server/internal/handler/admin_resource_test.go`
- `server/internal/handler/admin_settings.go`
- `server/internal/handler/admin_user.go`
- `server/internal/service/admin_alert.go`
- `server/internal/service/admin_alert_delivery.go`
- `server/internal/service/admin_alert_delivery_test.go`
- `server/internal/service/admin_alert_threshold.go`
- `server/internal/service/admin_alert_threshold_test.go`
- `server/internal/service/admin_inbox.go`
- `server/internal/service/admin_inbox_test.go`
- `server/internal/service/managed_admission.go`
- `server/internal/service/platform_account.go`（在上一批未提交改动上增补）
- `server/internal/service/platform_admin.go`（在上一批未提交改动上增补）
- `server/internal/service/platform_roles.go`
- `server/internal/service/platform_roles_test.go`
- `server/migrations/966_platform_admin_roles.down.sql`
- `server/migrations/966_platform_admin_roles.up.sql`
- `server/migrations/967_admin_alert_delivery.down.sql`
- `server/migrations/967_admin_alert_delivery.up.sql`
- `server/migrations/968_admin_alert_channel_scope.down.sql`
- `server/migrations/968_admin_alert_channel_scope.up.sql`
- `server/migrations/969_admin_alert_delivery_event.down.sql`
- `server/migrations/969_admin_alert_delivery_event.up.sql`
- `server/migrations/970_admin_alert_delivery_due.down.sql`
- `server/migrations/970_admin_alert_delivery_due.up.sql`
- `server/migrations/971_admin_alert_delivery_history.down.sql`
- `server/migrations/971_admin_alert_delivery_history.up.sql`
- `server/migrations/972_admin_operation_inbox_idx.down.sql`
- `server/migrations/972_admin_operation_inbox_idx.up.sql`
- `server/migrations/973_admin_operation_review_idx.down.sql`
- `server/migrations/973_admin_operation_review_idx.up.sql`
- `server/migrations/974_admin_alert_run_timeout.down.sql`
- `server/migrations/974_admin_alert_run_timeout.up.sql`
- `server/pkg/db/generated/admin_alert.sql.go`（在上一批未提交改动上增补）
- `server/pkg/db/generated/admin_alert_delivery.sql.go`
- `server/pkg/db/generated/admin_audit.sql.go`（在上一批未提交改动上增补）
- `server/pkg/db/generated/admin_execution.sql.go`（在上一批未提交改动上增补）
- `server/pkg/db/generated/admin_inbox.sql.go`
- `server/pkg/db/generated/admin_installation.sql.go`（在上一批未提交改动上增补）
- `server/pkg/db/generated/admin_overview.sql.go`（在上一批未提交改动上增补）
- `server/pkg/db/generated/admin_user.sql.go`（在上一批未提交改动上增补）
- `server/pkg/db/generated/models.go`
- `server/pkg/db/queries/admin_alert.sql`（在上一批未提交改动上增补）
- `server/pkg/db/queries/admin_alert_delivery.sql`
- `server/pkg/db/queries/admin_audit.sql`（在上一批未提交改动上增补）
- `server/pkg/db/queries/admin_execution.sql`（在上一批未提交改动上增补）
- `server/pkg/db/queries/admin_inbox.sql`
- `server/pkg/db/queries/admin_installation.sql`（在上一批未提交改动上增补）
- `server/pkg/db/queries/admin_overview.sql`（在上一批未提交改动上增补）
- `server/pkg/db/queries/admin_user.sql`（在上一批未提交改动上增补）
