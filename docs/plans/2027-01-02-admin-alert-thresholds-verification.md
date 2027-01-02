# P0-B 组织级告警阈值验收

2027-01-02，基于 main `8242158a0` 和接手时 209 项未提交工作树。沿用 `01-01-admin-ops-alerts`。已核对[首批记录](2027-01-01-admin-ops-verification.md)中的 153 个文件、22 页、46 个接口及迁移 966–974。本次在原设置页增加编辑，管理接口增至 47 个。下列日志与截图相对 `output/playwright/admin-thresholds.HmeW4lHW/`。

## 已验证的结果

| 验收点 | 实测结果 | 证据 |
| --- | --- | --- |
| 控制台与权限 | 超级管理员实际保存，运维管理员可编辑并通过服务层写入测试。值班人员看到相同的只读值。对其余角色、跨组织、撤权后重放及越界输入的请求均拒绝 | `role-views.json`、`zh-ops-edit.png`、`zh-on_call-settings.png`、`server.log`、`handler.log`、`service.log` |
| 保存与持久化 | 排队与运行阈值均为 1 至 43,200 的整数分钟。版本 1 沿用部署值 5、60。控制台保存为 30、90 后，版本升到 2。总览与长队、长运行筛选读取同一配置。对应分钟数改变后拒绝旧分页游标 | `result-summary.log`、`TestAdminAlertThresholdSettings` |
| 版本、幂等与审计 | 在浏览器提交途中，另一请求先写入 2、4 并将版本升到 3。旧请求收到 409，界面按原键找回失败回执。冲突审计前后均为版本 3。成功回执链接到单条审计，可见修改人、原因、前后值。重放不会重复记账，注入审计失败后配置和检测状态一起回滚 | `playwright-thresholds.log`、`race.log`、`result-summary.log`、`zh-ops-audit.png` |
| 扫描与通知 | 两个已持续 8 分钟的合成执行在 2、4 分钟阈值下分别触发排队和运行超时。恢复到 30、90 后版本为 4，两条告警各恢复一次。每种规则在本地接收器各有一次成功开启和一次成功恢复。暂停的旧批次不能在保存后写回，下限观测不会单独证明恢复 | `result-summary.log`、`delivery.ndjson`、`TestAdminAlertThresholdChangeFencesInFlightScans` |
| 兼容及视觉 | 旧服务缺少可编辑字段时保留只读展示。阈值与协作开关各自保存未决请求。中文暗色 1366×768、390×844 下设置、编辑和审计共 6 组，无横向溢出、未翻译键或页面异常。英文页面核实桌面和窄屏操作 | `visual.json`、`zh-390-edit.png`、`zh-1366-edit.png`、`results-thresholds/` |

## 复验方法与实际范围

使用全新本地 PostgreSQL 测试库，先验证 `current_database()` 与分配名相同，再执行迁移和测试。模板库升级到 975，分别复制给 service、handler、server、浏览器和迁移回退。回退库对 975 单独执行空配置 down/up，检查 5 组无效值被拒绝，再核实边界 1 和 43200 及有配置时的回退保护。结束时停止本批 API、Web、本地接收程序，回收 6 个自建库。参见 `template.log`、`rollback.log` 和 `cleanup.log`。

- 分库运行 `go -C server test <包> -count=1 -v -run '^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup)'`。对 `./internal/handler` 在正则中另含 `Docs`。service 127、handler 48、cmd/server 27，共 202 个顶层用例。另跑服务层 `-race -run '^TestAdminAlertThreshold'`、独立探针 `-race`、迁移文件检查、6 包 `go vet`。sqlc 1.31.1 在独立目录生成的 166 个文件逐一比对一致。
- `pnpm --dir packages/core test admin` 通过 312 项，Views 同范围 206 项。Web 的 admin、text-contrast、type-scale、brand-variant-cascade、visual-system-guard 合计 126 项，Docs 68 项，Vitest 合计 712 项。四个包的 typecheck、Core 和 Views 管理模块及 API 客户端 ESLint、后台 E2E 严格 tsc 和 `git diff --check` 通过。Web 与 Docs 生产构建成功，中文离线包独立生成 44 页、112 个资源、553 条检索记录，比对一致。
- 使用生产 Next.js、本机 API、合成密码管理员和专属浏览器库。设置 `E2E_PLATFORM_ADMIN=1`、`E2E_ADMIN_THRESHOLD_TEST=1`、`TASK_DATABASE_NAME`、`DATABASE_URL`、`PLAYWRIGHT_BASE_URL`、`NEXT_PUBLIC_API_URL` 和测试管理员环境变量。仅使用回环 Webhook，可设置 `E2E_ADMIN_LOOPBACK_DELIVERY=1` 复跑工作台。执行 `pnpm exec playwright test --workers=1 --retries=0 platform-admin-thresholds.spec.ts`。新增用例 1 项通过，原 inbox、observability、roles、workbench 4 项回归通过。数据库会保留组织覆盖和审计，必须使用可回收的隔离库。

## 上线与边界

1. 执行 975 后升级全部 API 副本和 Web，再允许编辑。保持各副本部署默认值一致。首次保存会同时覆盖排队和运行两项，当前没有恢复继承入口。新配置在后续读取和分批扫描时生效，不保证固定秒数内完成全量判断。需要变更时可通过新版本写回原分钟数。已有覆盖时禁止强制下迁。
2. 现有部署仅支持一个活动内部组织。以外部组织 UUID 验证跨组织拒绝，未模拟多个活动组织并存。未增加静默、升级或新规则，未访问生产、真实企业渠道或真实模型。未跑全仓、生产负载或真人计时。
3. 首次新增测试在写入入口实现前按预期未通过编译，接入后通过。Web 保留既有 `::highlight` 样式警告。本地默认 6060 端口已占用，测试 API 的独立 pprof 监听未启动，应用和告警测试正常。未改动占用端口的进程。

## 本轮文件

以下 47 项为实际实现、测试、帮助与生成文件。另更新 `HANDOFF.md`、本文和本地 Trellis 约定。工作树中并行出现的发布相关文件未计入本轮。

- `.env.example`
- `apps/docs/content/docs/platform-administration.mdx`
- `apps/docs/content/docs/platform-administration.zh.mdx`
- `e2e/platform-admin-thresholds.spec.ts`
- `packages/core/admin/alert-threshold-schema.test.ts`
- `packages/core/admin/alert-threshold-schema.ts`
- `packages/core/admin/index.ts`
- `packages/core/admin/observability-schema.ts`
- `packages/core/admin/operation-draft.test.ts`
- `packages/core/admin/operation-draft.ts`
- `packages/core/admin/operation-queries.test.ts`
- `packages/core/admin/operation-queries.ts`
- `packages/core/admin/operation-refresh.test.tsx`
- `packages/core/api/client.ts`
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
- `server/cmd/server/platform_roles_test.go`
- `server/cmd/server/router.go`
- `server/internal/docs/content/pages/platform-administration.json`
- `server/internal/docs/content/search-index.json`
- `server/internal/handler/admin_alert_threshold_test.go`
- `server/internal/handler/admin_audit.go`
- `server/internal/handler/admin_execution.go`
- `server/internal/handler/admin_overview.go`
- `server/internal/handler/admin_query.go`
- `server/internal/handler/admin_settings.go`
- `server/internal/service/admin_alert.go`
- `server/internal/service/admin_alert_threshold.go`
- `server/internal/service/admin_alert_threshold_test.go`
- `server/internal/service/platform_admin.go`
- `server/internal/service/platform_roles.go`
- `server/internal/service/platform_roles_test.go`
- `server/migrations/975_organization_alert_thresholds.down.sql`
- `server/migrations/975_organization_alert_thresholds.up.sql`
- `server/pkg/db/generated/admin_alert_threshold.sql.go`
- `server/pkg/db/generated/admin_collaboration.sql.go`
- `server/pkg/db/generated/models.go`
- `server/pkg/db/generated/organization.sql.go`
- `server/pkg/db/queries/admin_alert_threshold.sql`
