# P0-B 第五批值班升级验收

2027-01-02 从 main `f736938b3` 和 239 项未提交变化接续 `01-01-admin-ops-alerts`。核对前四批清单共 182 个不同文件、22 个管理页面、48 个接口及迁移 966–978。继续使用原通知队列和历史页面。下列日志和截图位于 `output/playwright/admin-escalation.iUHsiNA3/`。

## 实测结果

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 计时与确认 | 生产构建的 Web 和本机 API 检出同任务下两条排队超时。值班人员在浏览器确认其中一条后，该升级标为已抑制，尝试次数为 0。另一条在真实一分钟等待、合并窗口和轮询后发出。两次演练距入队分别为 65.110 秒和 75.610 秒 | `playwright-escalation.log`、`playwright-final.log`、`summary.log` |
| 重试与恢复 | 两轮的值班接收端都先返回 503，分别在 15.052 秒和 15.110 秒后收到相同的请求体、幂等头和事件编号并返回 200。两个执行都恢复后，值班渠道只收到未提前确认的那条恢复，事件编号独立。原 Webhook 保留两个开启和两个恢复 | `previous-final-delivery.ndjson`、`previous-normal-delivery.ndjson`、`summary.cjs` |
| 静默与取消 | 静默暂停新领和重试，解除后按原编号继续。指派后仍可升级。提前恢复、确认、人工关闭历史失败均抑制未发送的升级。拒收无值班恢复。部分成员确认后，剩余成员按单条重试 | `TestAdminAlertDeliveryEscalationScheduleAndRecovery`、`CancellationAndRejection`、`PartialGroupRetry` |
| 在途回执 | 确认或恢复发生在请求发出后，等待已有租约。成功回执与对应恢复在同一条 SQL 内生效。503 和租约过期不再触发已取消的升级。检测器按回执的逆序提交 10 条恢复，竞态复跑 10 次通过 | `race-final.log`、`group-race.log` |
| 混合积压 | 8 个连接同时处理领取、恢复和回执。10,000 条静默事件尝试次数保持为 0。300 条升级合并成 30 批，首次模拟失败后均重试成功。300 条恢复独立合并为 30 批。累计 90 次领取、600 个事件，未重复领取或跨任务合并 | `mixed.cjs`、`mixed.log` |
| 通知历史 | 兼容缺字段的旧响应，支持按值班 Webhook 和告警筛选。核对首次计划、重试、接收、抑制和恢复。英文浅色桌面及窄屏、中文暗色 1366×768 和 390×844 通过，未见整页横向溢出或未翻译键。关闭升级重跑原合并用例通过 | `results-final/`、`visual.json`、`zh-390-details.png`、`playwright-normal.log` |

## 复验

1. 使用全新本机 PostgreSQL 模板，先核验 `current_database()`，迁移到 978 后执行 979。分别为 service、handler、cmd/server、竞态、Web、回退和混合队列分配副本，逐次检查实际库名。保留普通通知执行 down/up 成功，6 种不合法的渠道、事件和在途状态组合被拒绝。单有升级启用记录或单有升级投递记录时均拒绝下迁。测试完成后停止 API、Web 和接收端，核验 8 个本轮数据库回收后剩余 0 个。参见 `template.log`、`rollback.log`、`cleanup.log`。
2. 分库运行 `go -C server test <包> -run '^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup)' -count=1 -v`，handler 另含 Docs。service 143、handler 51、cmd/server 27，共 221 项，零跳过。服务层 `-race -run '^TestAdminAlert(Threshold|Silence|Delivery)'` 28 项，另跑 `-race -run '^TestAdminAlertDeliveryEscalationGroupRecoveryRace$' -count=10`。独立探针竞态、迁移检查、6 包 go vet、gofmt 和 sqlc 1.31.1 独立生成的 167 个文件比对通过。参见 `go-check-final.log`、`checks.log`、`vet-final.log`、`sqlc-recheck.log`。
3. `pnpm --dir packages/core test admin` 323 项，Views 同范围 217 项，Web 管理和视觉约束 126 项，Docs 68 项，共 734 项。四包类型检查、管理目录和 API 客户端 ESLint、平台 E2E 严格 tsc、Web 与 Docs 生产构建、离线中文包比对、Compose 默认关闭和配置 30 分钟、`git diff --check` 通过。离线包为 44 页、112 个资源、556 条检索记录。最终帮助更新后重跑 Docs 测试、构建、类型和 handler 的 3 条 Docs 用例。参见 `verify.log`、`checks.log`、`web-build.log`、`docs-build-last.log`、`bundle.log`、`compose.log`。
4. 在隔离库运行密码模式 API、生产 Next.js 和本机回环接收端。指定 `TASK_DATABASE_NAME`、`DATABASE_URL`、`NEXT_PUBLIC_API_URL`、`PLAYWRIGHT_BASE_URL` 和合成管理员变量。启用平台管理、`MULTICA_ADMIN_ALERT_GROUP_BY_ISSUE=true`、`MULTICA_ADMIN_ALERT_ESCALATION_MINUTES=1`。只配置本机普通 Webhook 与值班 Webhook，使用不同路径。普通路径返回 200，值班路径只对第一次 escalated 返回 503。按 `local.cjs` 核对 JSON 字段及幂等头。设置 `E2E_PLATFORM_ADMIN=1`、`E2E_ADMIN_LOOPBACK_DELIVERY=1`、`E2E_ADMIN_ESCALATION_TEST=1`，运行 `pnpm exec playwright test --workers=1 --retries=0 platform-admin-alert-escalation.spec.ts`。每轮重置接收端计数。关闭升级后按第四批的接收端和开关运行 `platform-admin-alert-groups.spec.ts`。
5. 混合队列脚本使用额外专属库中的实际 sqlc 查询及模拟回执。并发覆盖来自数据库连接，真实 HTTP 和重试时间由浏览器场景核实。未评估生产容量。

## 部署和边界

- 执行迁移 979，升级所有 API 副本与 Web 后再开启。所有 API 设置相同的 `MULTICA_ADMIN_ALERT_ESCALATION_URL` 和 `MULTICA_ADMIN_ALERT_ESCALATION_MINUTES` 并重启。URL 留空关闭。等待时长为 1–43200 整分钟，默认 15，非法值停用该渠道。前端只展示有效时长与计划时间。修改时长只影响新告警。旧告警不补建升级。
- 每个告警最多一轮升级，暂不提供具名排班或多级轮值。静默期间继续计时。合并窗口、轮询、积压和重试可能增加延迟。已发出的请求不能撤回。确认或恢复后若接收回执丢失，接收端可能看到升级而没有恢复。按成员事件编号去重并核实告警详情。停用会暂停已有队列，更换地址前须核对未恢复事件，值班恢复仍沿用升级时的合并方式。
- 早期测试在配置字段接入前编译失败，补齐后通过。复核发现同批恢复与回执可能锁序相反，现改为整批按投递编号加锁，领取跳过已锁成员。保留原有 Web 构建的 `::highlight` 警告。本机 6060 已占用，隔离 API 的 pprof 未启动，不影响告警路径。
- 未接入生产、真实企业渠道或模型，未做多 API 实例压测、真人值班计时或全仓回归。保留旧工作树，未暂存、提交或发布。

## 本批文件

以下 27 项根据接手时内容校验值比对。另有本文、根目录 `HANDOFF.md`、本地 Trellis 任务和平台观测规范。

- `.env.example`
- `apps/docs/content/docs/platform-administration.mdx`
- `apps/docs/content/docs/platform-administration.zh.mdx`
- `docker-compose.selfhost.yml`
- `e2e/platform-admin-alert-escalation.spec.ts`
- `packages/core/admin/alert-delivery-schema.test.ts`
- `packages/core/admin/alert-delivery-schema.ts`
- `packages/views/admin/alerts/alert-deliveries-page.test.tsx`
- `packages/views/admin/alerts/alert-deliveries-page.tsx`
- `packages/views/locales/en/admin.json`
- `packages/views/locales/zh-Hans/admin.json`
- `server/cmd/server/main.go`
- `server/internal/docs/content/pages/platform-administration.json`
- `server/internal/docs/content/search-index.json`
- `server/internal/handler/admin_alert_delivery.go`
- `server/internal/handler/admin_alert_delivery_test.go`
- `server/internal/handler/admin_settings.go`
- `server/internal/service/admin_alert.go`
- `server/internal/service/admin_alert_delivery.go`
- `server/internal/service/admin_alert_delivery_escalation_test.go`
- `server/internal/service/admin_alert_delivery_test.go`
- `server/internal/service/admin_alert_threshold.go`
- `server/migrations/979_admin_alert_escalation.down.sql`
- `server/migrations/979_admin_alert_escalation.up.sql`
- `server/pkg/db/generated/admin_alert_delivery.sql.go`
- `server/pkg/db/generated/models.go`
- `server/pkg/db/queries/admin_alert_delivery.sql`
