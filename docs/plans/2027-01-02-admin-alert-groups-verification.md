# P0-B 按业务任务合并告警通知验收

2027-01-02 在 main `f736938b3` 和 232 项未提交变化上沿用 `01-01-admin-ops-alerts`。已核对前三批清单中的 153、47、52 个文件。沿用 22 个管理页面、48 个管理接口及现有投递队列。以下日志和截图相对 `output/playwright/admin-group.7VCs4Q1p/`。

## 验收结果

| 验收点 | 实测结果 | 证据 |
| --- | --- | --- |
| 同任务通知与重试 | 未打开控制台，两个智能体在同一任务下排队超时。Webhook 首次返回 503，再次收到完全相同的请求体和批号，返回 200。取消两次执行后收到另一个批号的恢复通知。共两条告警、四条独立事件、三个请求 | `delivery.ndjson`、`summary.log`、`playwright-group.log` |
| 分组范围 | 不同任务、规则、渠道、事件及窗口分开。13 条同任务开启中 1 条在较早窗口单发，余下 12 条分成 10 和 2。未启用、无法确认任务归属和严重告警仍立即进入单发队列。恢复沿用开启时的归属 | `TestAdminAlertDeliveryGroupScopeAndLimit`、`TestAdminAlertDeliveryGroupLeaseAndRecovery` |
| 静默与失联 | 8 个并发发送者对 3 条事件只发一次请求。模拟临时失败后静默，1 条恢复，其开启及恢复被抑制。其余 2 条用新批号继续重试。再次静默后仅剩 1 条，恢复单条格式及原编号，与同截止时间的新事件分开。过期租约和部分确认均写入 0 行 | `group-final.log`、`race.log` |
| 通知历史 | 按告警筛选仍保留合并条数，技术详情显示批号、投递编号和告警 ID。旧响应、无效字段和越权读取有回归测试。中英文、深浅色，1366×768 及 390×844 均可核对。4 组中文暗色检查无整页横向溢出、可见未翻译键或页面异常 | `results-group/`、`visual.json`、`zh-390-details.png`、`zh-1366-history.png` |
| 混合积压 | 8 个连接并发执行实际领取和确认 SQL。10,000 条已静默通知全部保持零次尝试。300 条开启分为 30 批，模拟每批首次失败并立即到期，重试均成功。再按每条开启的终态处理 300 条恢复。共 90 次领取、60 个批号、600 条独立事件，无跨任务或重复领取 | `mixed.cjs`、`mixed.log` |

## 复验方法

1. 在本机 PostgreSQL 单独创建模板库，核验 `current_database()`，迁移至 976 后执行 977 和 978。分别为 service、handler、cmd/server、竞态、浏览器、回退和积压验证分配专属副本并再次核对库名。回退库先按逆序执行 978、977 的 down，再正序 up，检查新索引有效。6 种无效组合被拒绝。已有合并证据时 977 拒绝下迁。验收后 API、Web、回环接收端均已停止，8 个库已回收并核对剩余 0 个。见 `template.log`、`rollback.log`、`cleanup.log`。
2. 分库运行 `go -C server test <包> -run '^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup)' -count=1 -v`，handler 另含 Docs。service 137 项、handler 50 项、cmd/server 27 项，合计 214 项，无跳过。另跑 `-race -run '^TestAdminAlert(Threshold|Silence|Delivery)'` 22 项。补充单条剩余重试断言后，对 `^TestAdminAlertDeliveryGroup` 用 `-race -count=3` 复验。独立探针竞态、迁移检查、6 包 go vet、gofmt、sqlc 1.31.1 独立生成 167 个文件比对通过。见 `go-check.log`、`checks.log`、`group-final.log`、`sqlc-recheck.log`。
3. `pnpm --dir packages/core test admin` 321 项，Views 同范围 214 项，Web 管理及视觉约束 126 项，Docs 68 项，共 729 项通过。四包类型检查、管理目录和 API 客户端 ESLint、平台 E2E 严格 tsc、Web 与 Docs 生产构建、离线包及 `git diff --check` 通过。离线中文包共 44 页、112 个资源和 555 条检索记录。见 `verify.log`、`checks.log`、`web-build.log`、`bundle.log`。
4. 使用生产 Next.js、本机密码模式 API 和合成管理员，配置专属的 `TASK_DATABASE_NAME`、`DATABASE_URL`、`NEXT_PUBLIC_API_URL`、`PLAYWRIGHT_BASE_URL`、测试管理员变量。仅配置本机回环 Webhook，在所有 API 副本设置 `MULTICA_ADMIN_ALERT_GROUP_BY_ISSUE=true`。接收端应校验字段及幂等头，首个合并开启请求返回 503，其后返回 200。设置 `E2E_PLATFORM_ADMIN=1`、`E2E_ADMIN_LOOPBACK_DELIVERY=1`、`E2E_ADMIN_GROUP_TEST=1` 后运行 `pnpm exec playwright test --workers=1 --retries=0 platform-admin-alert-groups.spec.ts`。再分别启用静默、阈值测试开关，回归 silences、thresholds、inbox、observability、roles、workbench。7 条均通过。复跑合并用例须重置本地接收端的首次失败计数。
5. `perf.cjs` 在事务内构造 10,000 条静默和 600 条可发通知，运行 EXPLAIN ANALYZE 及 50 次串行领取，每次都领取 10 条其他规则的通知。查询使用 `admin_alert_delivery_group_idx`。并行运行多套检查时客户端中位数为 13.50 毫秒、P95 为 23.46 毫秒，复跑分别为 4.34 和 5.96 毫秒。见 `perf.log`、`perf-run.log`。混合验证另用 `mixed.cjs`，只模拟数据库层回执，真实重试计时由浏览器用例验证。

## 部署、回退和边界

- 为兼容既有 Webhook，默认关闭。先执行 977、978，核实并发索引有效，升级全部 API 和 Web，确认接收端兼容合并消息后再开启。Compose 已核实默认值及显式 true。开关仅影响新入队事件，停用后需让新版处理完存量。已有业务归属数据时保留 977，优先前向修复。
- 固定 15 秒窗口按数据库入队事务时间计算，整点边界归下一窗口。只合并同一组织、任务、渠道、规则、级别和事件类型中当前可发的成员。窗口、扫描、轮询、积压和静默均可能影响延迟。恢复只说明列出的告警。投递仍可能因响应丢失而重复，接收端应按成员 `event_id` 去重。历史显示每条事件最近一次发送的批号，不逐次归档旧批次。任务 ID 和工作空间内容不会进入通知载荷。
- 初次编译时 sqlc 字段尚未生成。首次新增 Go 夹具使用重复智能体名称，改为独立名称后通过。同机 6060 端口已有占用，测试 API 的 pprof 未启动。Web 构建保留原有 `::highlight` 样式警告。
- 本轮未连接生产、真实企业渠道或模型。机器人及邮件只做本地协议测试。未跑全仓、真人计时或多台 API 实例的生产负载测试。保留前序工作树，未暂存、提交或发布。

## 本批文件

以下 28 项按接手时内容校验值比对。另更新本文、根目录 `HANDOFF.md`、本地 Trellis 任务和平台观测规范。

- `.env.example`
- `apps/docs/content/docs/platform-administration.mdx`
- `apps/docs/content/docs/platform-administration.zh.mdx`
- `docker-compose.selfhost.yml`
- `e2e/platform-admin-alert-groups.spec.ts`
- `packages/core/admin/alert-delivery-schema.test.ts`
- `packages/core/admin/alert-delivery-schema.ts`
- `packages/views/admin/alerts/alert-deliveries-page.test.tsx`
- `packages/views/admin/alerts/alert-deliveries-page.tsx`
- `packages/views/locales/en/admin.json`
- `packages/views/locales/zh-Hans/admin.json`
- `server/cmd/migrate/main.go`
- `server/internal/docs/content/pages/platform-administration.json`
- `server/internal/docs/content/search-index.json`
- `server/internal/handler/admin_alert_delivery.go`
- `server/internal/handler/admin_alert_delivery_test.go`
- `server/internal/service/admin_alert.go`
- `server/internal/service/admin_alert_delivery.go`
- `server/internal/service/admin_alert_delivery_group_test.go`
- `server/internal/service/admin_alert_delivery_silence_test.go`
- `server/internal/service/admin_alert_delivery_test.go`
- `server/migrations/977_admin_alert_delivery_group.down.sql`
- `server/migrations/977_admin_alert_delivery_group.up.sql`
- `server/migrations/978_admin_alert_delivery_group_idx.down.sql`
- `server/migrations/978_admin_alert_delivery_group_idx.up.sql`
- `server/pkg/db/generated/admin_alert_delivery.sql.go`
- `server/pkg/db/generated/models.go`
- `server/pkg/db/queries/admin_alert_delivery.sql`
