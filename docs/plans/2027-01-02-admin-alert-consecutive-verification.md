# P0-B 第六批连续失败检测验收

2027-01-02 沿用 `01-01-admin-ops-alerts`，接手时为 main `f736938b3` 及 244 项未提交变化。与第五批最终状态清单一致。已核对前五批 186 个不同文件、22 个管理页面、48 个管理接口和迁移 966–979。保留单次执行失败记录和原来的执行筛选。日志、复验脚本与截图在 `output/playwright/admin-consecutive.BkKo5FJe/`。

## 验收结果

| 项目 | 实测 | 依据 |
| --- | --- | --- |
| 触发 | 组织内按智能体检查固定的 24 小时窗口。完成时间左闭右开，同一时刻按执行 ID 降序。仅取最近 3 个成功或失败终态，全部失败才告警。取消、在途、缺时间和未来记录不参与 | `TestAdminAlertConsecutiveWindowAndEvidence`、`IssueAttribution` |
| 去重 | 第 2 次失败后等到整轮扫描完成仍无告警，第 3 次开启，第 4 次沿用同一告警和原 3 个执行编号。并发扫描同一组织未重复建单。两个智能体同一任务各有一条告警 | `playwright-first.log`、`playwright-final.log`、`service.log` |
| 恢复和复发 | 确认、删除来源、过期、失去组织归属均不会恢复。相同智能体后续成功时记录恢复执行。两轮之间先成功再三连败时，同次扫描恢复原告警并开启新告警。成功记录被删除后旧失败不能重开 | `TestAdminAlertConsecutiveSuccessBetweenScans`、`ActivationAndSilence`、`WindowAndEvidence` |
| 静默与升级 | 渠道启用前的连续失败可追踪，无历史补发。静默期间恢复的待发开启、恢复、升级均已抑制，尝试次数为 0。两轮浏览器均在确认后抑制升级，普通 Webhook 各收到一个开启和一个恢复，事件编号不同 | `race.log`、`first-delivery.ndjson`、`delivery.ndjson` |
| 任务合并与重试 | 三条失败分属不同业务任务时单发。两个智能体各三次失败均属于同一任务时开启合并。两条均未确认，入队 70.319 秒后值班接收端返回 503，15.021 秒后相同幂等键和请求体重试成功。两条随后都恢复，普通与值班渠道各收一批恢复，合计 8 个独立事件 | `unacknowledged.cjs`、`unacknowledged.log`、`delivery.ndjson` |
| 权限与界面 | 无工作空间成员身份时隐藏私有智能体名称。浏览器从告警查看失败执行、成功执行并返回通知历史。英文浅色桌面及窄屏通过。设置、告警详情、通知历史在中文暗色 1366×768 及 390×844 下共 6 组，无页面横向溢出、未翻译键或页面错误 | `TestAdminAlertConsecutiveAgentEvidence`、`results-final/`、`visual.json`、`zh-*.png` |
| 分页与开销 | 201 个智能体跨两批扫描，第二批仍使用第一批窗口。在另一个隔离库中，1,000 个活动智能体、10,000 条失败执行，5 轮共 30 次查询，每轮 1,000 个不同主体。客户端中位数 8.66 毫秒，P95 为 11.97 毫秒，最大 14.34 毫秒。只统计候选读取 | `TestAdminAlertConsecutiveBoundedCycle`、`streak-perf.cjs`、`perf.log`、`plan.log` |

## 复验

1. 在本机创建唯一模板库，核实 `current_database()`。从 979 升级至 980，分别为 service、handler、cmd/server、竞态、Web、回退及查询计划创建副本并逐一核实身份。回退库保留原运行超时记录执行 down/up，10 组非法证据被拒绝。只存在新规则的检测进度、告警或发送历史任一项时，980 均拒绝下迁。见 `db-start.log`、`check-migration.cjs`、`rollback.log`。
2. 在各专属库运行 `go -C server test <包> -run '^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup)' -count=1 -v`，handler 另含 Docs。service 148、handler 52、cmd/server 27 项，共 227 项，无跳过。另跑服务层 `-race -run '^TestAdminAlert(Threshold|Silence|Delivery|Consecutive)'` 33 项、探针竞态、迁移规则检查、六包 go vet 和 gofmt。sqlc 1.31.1 独立生成的 167 个文件与工作树一致。见 `go-check.log`、`verify.log`、`checks-final.log`。
3. `pnpm --dir packages/core test admin` 326 项，Views 同范围 218 项，Web 管理和视觉约束 126 项，Docs 68 项，共 738 项。四包类型检查、Core 和 Views 管理目录及 API 客户端 ESLint、平台 E2E 严格 tsc、Web 与 Docs 生产构建、离线中文包逐文件比对、`git diff --check` 通过。离线包 44 页、112 个资源、557 条检索记录。见 `verify.sh`、`checks.sh`、`web-build.log`、`docs-build.log`、`bundle.log`。
4. 密码模式 API、生产 Next.js 与两个本机回环接收路径共用隔离浏览器库。设置 `TASK_DATABASE_NAME`、`DATABASE_URL`、合成管理员、`NEXT_PUBLIC_API_URL`、`PLAYWRIGHT_BASE_URL`，启用平台管理、`MULTICA_ADMIN_ALERT_GROUP_BY_ISSUE=true` 及 `MULTICA_ADMIN_ALERT_ESCALATION_MINUTES=1`。普通 Webhook 返回 200，值班端对首次连续失败升级返回 503，其后返回 200。设置 `E2E_PLATFORM_ADMIN=1`、`E2E_ADMIN_LOOPBACK_DELIVERY=1`、`E2E_ADMIN_CONSECUTIVE_TEST=1`，运行 `pnpm exec playwright test --workers=1 --retries=0 platform-admin-alert-consecutive.spec.ts`。同一用例两轮通过。另用 `unacknowledged.cjs` 演练未确认场景，按规则和批次筛选，排除单次执行告警干扰。
5. 检查 `admin-watchdog -once`，API、就绪、数据库和包含五条规则的检测器均为健康。见 `watchdog-live.log`。已核实三处本机监听停止，回收本轮 8 个数据库后剩余 0 个，见 `cleanup.log`。

## 部署和边界

- 先确认接收端支持 `consecutive_failures`，停止所有旧版 API 的发送进程，执行迁移 980，再启动匹配版本的 API、Web 与独立探针。旧发送进程若抢到新规则通知会永久拒绝。已有渠道可能收到升级前 24 小时内仍成立的告警。新规则沿用部署通知配置。已有持久证据时保留 980，优先前向修复。
- 检测按轮检查窗口末尾的异常。首次扫描前已经成功结束的连续失败不补建告警。扫描间短暂出现并消失的全新异常也可能不触发。单次执行失败仍有独立的 31 天补扫。失去同一智能体的可信成功证据时，连续失败告警会保留，历史执行被删除后详情链接可能不可用。
- 前端回归用例在实现前按预期失败。首次未确认演练夹具使用了无效的任务创建者类型，事务回滚后改用 `member` 重跑成功。保留原有 Web 构建的 `::highlight` 警告。本机 6060 被占用，隔离 API 未启动 pprof，告警路径通过。
- 未接生产、真实企业通道或模型，未跑全仓回归、真人计时或多 API 副本负载测试。未暂存、提交或发布。

## 本批文件

以下 29 项按接手时校验值比对。另更新本文、根目录 `HANDOFF.md`、本地 Trellis 任务与平台观测规范。

- `apps/docs/content/docs/platform-administration.mdx`
- `apps/docs/content/docs/platform-administration.zh.mdx`
- `e2e/platform-admin-alert-consecutive.spec.ts`
- `packages/core/admin/alert-delivery-schema.test.ts`
- `packages/core/admin/alert-schema.test.ts`
- `packages/core/admin/alert-schema.ts`
- `packages/core/admin/alert-silence-schema.test.ts`
- `packages/core/admin/alert-silence-schema.ts`
- `packages/core/admin/control-schema.ts`
- `packages/views/admin/alerts/alert-detail-page.test.tsx`
- `packages/views/admin/alerts/alert-detail-page.tsx`
- `packages/views/locales/en/admin.json`
- `packages/views/locales/zh-Hans/admin.json`
- `server/cmd/admin-watchdog/README.md`
- `server/cmd/admin-watchdog/main_test.go`
- `server/cmd/admin-watchdog/probe.go`
- `server/internal/docs/content/pages/platform-administration.json`
- `server/internal/docs/content/search-index.json`
- `server/internal/handler/admin_alert.go`
- `server/internal/handler/admin_alert_test.go`
- `server/internal/service/admin_alert.go`
- `server/internal/service/admin_alert_consecutive_test.go`
- `server/migrations/980_admin_alert_consecutive_failures.down.sql`
- `server/migrations/980_admin_alert_consecutive_failures.up.sql`
- `server/pkg/db/generated/admin_alert.sql.go`
- `server/pkg/db/generated/admin_alert_delivery.sql.go`
- `server/pkg/db/generated/models.go`
- `server/pkg/db/queries/admin_alert.sql`
- `server/pkg/db/queries/admin_alert_delivery.sql`
