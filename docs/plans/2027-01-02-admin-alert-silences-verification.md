# P0-B 限时告警静默验收

2027-01-02，沿用 `01-01-admin-ops-alerts`。接手时 main 为 `993188397`，有 221 项未提交变化。已按[首批验收](2027-01-01-admin-ops-verification.md)和[阈值验收](2027-01-02-admin-alert-thresholds-verification.md)核对两批文件和功能入口。期间 main 增加的 `f736938b3` 仅修改 README，与本批无关。管理页面仍为 22 个，管理接口由 47 增至 48 个。以下证据路径相对 `output/playwright/admin-silence.7Ojmz9BE/`。

## 实际结果

| 验收点 | 结果 | 证据 |
| --- | --- | --- |
| 控制台操作 | 超级管理员在部署设置为排队超时设置 1 分钟静默。实测到期后可再次设置 30 分钟，刷新后可提前解除。运维管理员可编辑，值班人员只读。四条规则各有状态和独立版本 | `playwright-silences.log`、`results-silences/`、`role-views.json` |
| 证据留存 | 两个合成排队任务都产生开启事件。一个在静默期间取消，检测器据此记录恢复。开启与恢复两条发送记录均为 suppressed，尝试次数为 0，可从发送历史筛选。手动关闭历史失败也会抑制尚未发送的开启通知 | `result-summary.log`、`TestAdminAlertDeliverySilenceClosedFailure` |
| 到期与去重 | 另一个任务在真实到期后按原编号发送。两轮均只成功开启一次、恢复一次。第二轮接收端先返回 503，相同事件编号重试后返回 200。两名发送者并发领取时仅有一次请求。静默不消耗重试次数，不阻塞其他规则 | `delivery-first.ndjson`、`delivery.ndjson`、`TestAdminAlertDeliverySilenceExpiry` |
| 已发送和在途事件 | 同一告警按渠道分别处理。已送达开启的渠道在解除后可发送恢复。若开启在恢复时仍在发送，保留租约和事件编号，响应丢失时到期后按原顺序重试 | `TestAdminAlertDeliverySilenceRecovery`、`TestAdminAlertDeliverySilenceInFlightOpening` |
| 操作与审计 | 设置和解除都保存操作者、原因、规则、版本和截止时间。两轮各写入三次，静默版本最终为 7。并发冲突返回 409、保留失败回执和不变的前后状态。按原键重放不会延长时限。审计失败回滚，越权、跨组织和撤权后重放均拒绝 | `result-summary.log`、`handler.log`、`service.log`、`server.log`、`race.log` |
| 视觉与兼容 | 旧服务缺少字段时保留原设置，无法确认规则时隐藏静默控制。中文暗色设置、确认、审计和发送历史在 1366×768 与 390×844 下共 8 组，未见横向溢出、未翻译键或页面异常。英文覆盖桌面设置与窄屏提前解除 | `visual.json`、`zh-ops_admin-settings.png`、`zh-on_call-settings.png`、`zh-390-edit.png`、`zh-ops-audit.png` |

## 复验方法

1. 单独分配本地模板库，核验 `current_database()` 与分配名一致后执行迁移至 976。复制出 service、handler、server、浏览器与回退库，每次使用前重新核验身份。空配置 down/up 成功，拒绝 3 种无效配置。已到期、手动解除或有抑制记录时均拒绝破坏性下迁。见 `template.log`、`rollback.log`。验收结束已停止测试 API、Web 和回环接收端，回收 6 个自建库，复查剩余 0 个。见 `cleanup.log`。
2. 在对应专属库运行 `go -C server test <包> -count=1 -v -run '^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup)'`，handler 正则另含 Docs。service 133、handler 50、cmd/server 27，共 210 个顶层用例，未跳过。另跑 `-race -run '^TestAdminAlert(Threshold|Silence|Delivery)'` 共 18 个顶层用例、独立探针 race、迁移文件检查、6 包 go vet。sqlc 1.31.1 独立生成的 167 个 Go 文件逐个比对一致。
3. `pnpm --dir packages/core test admin` 通过 320 项，Views 同范围 212 项，Web 的 admin、text-contrast、type-scale、brand-variant-cascade、visual-system-guard 共 126 项，Docs 68 项。Vitest 合计 726 项。四包 typecheck、Core 与 Views 管理模块和 API 客户端 ESLint、后台 E2E 严格 tsc、Web 与 Docs 生产构建、离线帮助独立生成比对和 `git diff --check` 通过。见 `verify.log`、`checks-final.log`、`web-build.log`。离线包为 44 页、112 个资源和 554 条检索记录。
4. 用生产 Next.js 和本地密码模式 API、合成平台管理员、仅启用回环 Webhook 的专属浏览器库。指定 `TASK_DATABASE_NAME`、`DATABASE_URL`、`PLAYWRIGHT_BASE_URL`、`NEXT_PUBLIC_API_URL` 及测试管理员变量。设置 `E2E_PLATFORM_ADMIN=1`、`E2E_ADMIN_LOOPBACK_DELIVERY=1`、`E2E_ADMIN_SILENCE_TEST=1`，执行 `pnpm exec playwright test --workers=1 --retries=0 platform-admin-silences.spec.ts`。另以 `E2E_ADMIN_THRESHOLD_TEST=1` 回归 thresholds 及 inbox、observability、roles、workbench。6 条均通过，见 `playwright-{silences,thresholds,regression-final}.log`。静默和阈值测试会留下组织历史，必须使用可回收库。
5. 在回退库事务内构造 10,000 条静默的排队超时和 60 条可发的运行超时。对领取 SQL 运行 EXPLAIN ANALYZE 后串行领取 50 次，全部命中可发规则。静默记录尝试次数全为零。客户端耗时中位数 2.87 毫秒、P95 3.46 毫秒，结束后回滚。该查询仍会检查队首积压，单机结果不能外推生产并发。见 `perf.log`。

## 上线与风险

- 先执行迁移 976，升级所有 API 副本与 Web 再启用静默。旧发送进程会忽略静默。保留检测器行及历史，发生问题时优先前向修复。已有静默配置时，即使过期或解除也拒绝回退。
- 本批采用当前组织单条规则、全部已启用渠道的范围。支持 1 至 1440 分钟，表单默认 30 分钟。提前解除用显式 0，缺失、空值、越界及小数均拒绝。只限制新的领取，不能撤回在途请求。接收端仍应按事件编号去重。独立探针不受静默约束。未做通知聚合、轮值升级或新增检测。
- 接入前 3 条投递回归如预期失败，见 `delivery-red.log`。修复后全部通过。复查时已统一设置、审计和投递接口的 UTC 截止时间精度。Web 构建仍有既有 `::highlight` 样式警告。本机 6060 端口已占用，本轮 API 的 pprof 监听未启动，未影响管理接口或告警服务。
- 未触及生产、真人收件人或真实模型。未跑全仓、真人 30 秒计时或生产并发。本批未暂存、提交或发布。

## 文件清单

相对接手时内容校验值，以下是本批 52 个代码、测试、文档和生成文件。另更新本文、根目录 `HANDOFF.md`、本地 Trellis 任务和平台观测规范。

### `apps/docs`

- `apps/docs/content/docs/platform-administration.mdx`
- `apps/docs/content/docs/platform-administration.zh.mdx`

### `e2e`

- `e2e/platform-admin-silences.spec.ts`

### `packages/core`

- `packages/core/admin/alert-delivery-schema.test.ts`
- `packages/core/admin/alert-delivery-schema.ts`
- `packages/core/admin/alert-schema.ts`
- `packages/core/admin/alert-silence-schema.test.ts`
- `packages/core/admin/alert-silence-schema.ts`
- `packages/core/admin/control-schema.ts`
- `packages/core/admin/index.ts`
- `packages/core/admin/observability-schema.ts`
- `packages/core/admin/operation-draft.test.ts`
- `packages/core/admin/operation-draft.ts`
- `packages/core/admin/operation-queries.test.ts`
- `packages/core/admin/operation-queries.ts`
- `packages/core/admin/operation-refresh.test.tsx`
- `packages/core/api/client.ts`

### `packages/views`

- `packages/views/admin/alerts/alert-deliveries-page.test.tsx`
- `packages/views/admin/alerts/alert-deliveries-page.tsx`
- `packages/views/admin/audit/audit-code-labels.ts`
- `packages/views/admin/audit/audit-page.tsx`
- `packages/views/admin/observability/read-pages.test.tsx`
- `packages/views/admin/operations/control-form.tsx`
- `packages/views/admin/operations/control-panel.tsx`
- `packages/views/admin/operations/operation-receipt.tsx`
- `packages/views/admin/settings/settings-page.test.tsx`
- `packages/views/admin/settings/settings-page.tsx`
- `packages/views/locales/en/admin.json`
- `packages/views/locales/zh-Hans/admin.json`

### `server/cmd`

- `server/cmd/server/platform_roles_test.go`
- `server/cmd/server/router.go`

### `server/internal`

- `server/internal/docs/content/pages/platform-administration.json`
- `server/internal/docs/content/search-index.json`
- `server/internal/handler/admin_alert_delivery.go`
- `server/internal/handler/admin_alert_delivery_test.go`
- `server/internal/handler/admin_alert_silence_test.go`
- `server/internal/handler/admin_audit.go`
- `server/internal/handler/admin_settings.go`
- `server/internal/service/admin_alert.go`
- `server/internal/service/admin_alert_delivery_silence_test.go`
- `server/internal/service/admin_alert_silence.go`
- `server/internal/service/admin_alert_silence_test.go`
- `server/internal/service/platform_admin.go`
- `server/internal/service/platform_roles.go`

### `server/migrations`

- `server/migrations/976_admin_alert_silence.down.sql`
- `server/migrations/976_admin_alert_silence.up.sql`

### `server/pkg`

- `server/pkg/db/generated/admin_alert.sql.go`
- `server/pkg/db/generated/admin_alert_delivery.sql.go`
- `server/pkg/db/generated/admin_alert_silence.sql.go`
- `server/pkg/db/generated/models.go`
- `server/pkg/db/queries/admin_alert_delivery.sql`
- `server/pkg/db/queries/admin_alert_silence.sql`
