# Multica 管理后台可用性与性能验收

2027-01-01，源码起点 `8242158a0`。检查范围为 Web 管理入口下的 19 个页面、6 组导航、43 个管理 API 和桌面复用的协作代管视图。路由数量按注册方法计。页面核对、接口实测、专项回归的覆盖范围分别列明。没有使用生产库、历史压测结果或外部模型。

## 问题、优先级及决策

| 优先级 | 触发条件和影响 | 改动与成本 | 验收方式 |
|---|---|---|---|
| P0 | 对象只有 ID，旧名称易被误读，管理员可能选错目标 | 中。补充当前页允许读取的名称，写入账号审计快照，集中复制 | 角色、缺失值、历史改名和私有内容测试 |
| P0 | 详情 5 秒轮询遇 503，确认表单和查询入口消失 | 中。保留编辑与回执，过期时限制提交，目标改变需重确认 | 真实轮询故障注入、操作丢包和重放 |
| P0 | 中文原因超过 Go 字节上限仍可发送 | 低。提交前统一检查 UTF-8，定位到输入框 | 334 个“中”为 1002 字节，另测 1000 字节边界 |
| P1 | 每个挂载的控件都复验身份，负责人每按键搜索，审计经过设置 | 低。复用活动身份、保留路由复验，输入法组合结束后防抖，直接列出目的地 | 真实浏览器请求计数 |
| P1 | 执行列表预热后对全体候选排序，终端列表计算详情才显示的计数 | 中。只在执行列表按参数规划，删除无用计数 | 真实查询追踪、EXPLAIN、A/B 对照 |
| P1 | 实时与历史混读，终端部署标识缺失阻断总览 | 中。独立显示数据时间、原时长更新、终端局部降级 | 返回窗口与空值契约、处理器测试 |
| P2 | 双份响应式列表，未打开筛选就挂载全部时区 | 低。单份表格、聚焦后挂载候选、有限格式化器复用 | DOM、键盘、移动布局及切换路由测试 |

## 对象展示与 19 页核对

只展示当前响应中可验证的信息，不按行请求详情。业务名称和上下文优先，精确 ID 仍用于搜索、定位、幂等、并发版本、审计与排障。技术详情支持完整值、复制反馈与手动选择。已删除需要明确的删除证据，查不到名称不推断删除。未命名、未关联、未记录、内容受限、刷新过期、暂不可用及未知分别按证据提示。没有可靠名称时允许对象类型、时间、归属和短标识联合定位。旧审计不回填当前姓名。

| 页面 | 依据及处理 |
|---|---|
| 1 总览 | me 组织名、角色翻译，overview 当前关注、实时容量、历史截止、用量、耗时与缺失值。普通刷新固定口径，“更新至当前时间”保留窗口时长和时区。终端配置异常单独提示 |
| 2 账号 | users 姓名、用户名、状态、角色、空间数，按姓名、用户名和完整账号 ID 搜索 |
| 3 账号详情 | users/:id 成员关系、空间名及角色，进入对应执行。刷新失败保留原因、查询入口和原回执，密码不写入草稿 |
| 4 管理员 | 同一账号表格按平台角色筛选，详情返回原管理员目录 |
| 5 工作空间 | workspaces 名称、业务标识、成员与执行数。含 UUID 的标识放详情，执行下钻使用服务器窗口 |
| 6 终端 | installations 设备名、负责人、系统、版本、客户端活跃与后台进程连接分列。重名附短标识 |
| 7 终端详情 | installations/:id 结合设备、绑定、心跳、引擎和空间。控制操作使用原版本，保留相关执行链接 |
| 8 未关联运行时 | installations/unassociated 显示可见名称、引擎、负责人、空间和上次观测，不靠名称猜绑定 |
| 9 执行记录 | tasks 分页查询业务编号、可见标题、空间、主体、来源、尝试、时间与状态。来源缺失显示所属空间的执行记录 |
| 10 执行详情 | tasks/:id 展示原因、时间线、用量及质量，连接业务任务和父执行、重试、重跑。私有内容仍受原权限限制 |
| 11 业务任务 | issues 编号、可见标题、空间、自定义或系统状态及关联执行次数 |
| 12 协作代管 | collaboration/issues 业务编号、来源、创建人、处理人和状态，原请求与版本在详情。维持人工操作及历史恢复边界 |
| 13 告警 | alerts 按异常规则、严重性、处理状态和对象识别，区分异常与处置 |
| 14 告警详情 | alerts/:id 关联执行或终端、处置建议和判断信息优先，保留来源，负责人搜索等待输入稳定 |
| 15 服务健康 | health 按实际观测显示来源、时刻和状态，异常时指向检测时间和告警 |
| 16 资源发布 | resources 区分 Skill/MCP、来源、名称、版本与发布状态。长版本、操作号按需查看，变更后只更新对应目录 |
| 17 审计 | audit 展示操作人历史快照、时间、操作、对象、结果。新账号事件使用事务内目标快照，资源事件使用受限的类型与业务键。未知代码留在详情。仅本人可进相关回执 |
| 18 部署设置 | settings 配置值和保留策略翻译，collaboration/gate 独立读写，过期时阻止新确认 |
| 19 操作回执 | operations/:id 区分服务端生效、进程确认及核对结果，链接原对象和审计时间范围。无历史目标名时保留类型和辅助编号 |

## 浏览器实测

本机生产 Next.js、真实 Go API、既有 PostgreSQL 17 容器的专属测试库、Chromium。原版使用工作区已有生产构建和本次从基线源码编译的 API，新版重建 Web 和 API。固定测试账号和合成对象。请求按每次整页导航至主标题可见后 650 ms 内的 /api/admin/ 统计，不含登录、非管理接口和后续轮询。DOM 为 main 下元素数量。每个场景单次计数，不代表页面延迟分位数。

| 页面 | 身份请求 | 后台请求 | 主区域 DOM |
|---|---|---|---|
| 总览 | 2 → 1 | 3 → 2 | 641 → 246 |
| 部署设置 | 3 → 1 | 5 → 3 | 72 → 72 |
| 账号详情 | 2 → 1 | 3 → 2 | 27 → 38 |
| 告警详情 | 3 → 1 | 4 → 2 | 59 → 78 |
| 账号列表 | 2 → 1 | 3 → 2 | 1605 → 1153 |

前四页合计 15 → 9，达到不超过 9 次的目标。账号每页 50 条，详情链接 100 → 50。总览取消初始挂载时区列表，账号和告警详情增加对象信息与恢复控件，节点数如表。没有据此推算内存、CPU 或并发节省比例。

| 操作 | 改前 | 改后 |
|---|---|---|
| 桌面总览到管理审计 | 2 次点击、6 次请求 | 1 次点击、2 次请求 |
| 手机总览到管理审计 | 4 次操作、6 次请求 | 2 次操作含打开菜单、2 次请求 |
| 负责人连续输入 operator | 8 次带搜索词请求 | 1 次，按键间隔 25 ms、人工延时 120 ms，未计初始空查询 |
| 390×844 告警关联执行链接上沿 | 1335 px | 333 px |
| 账号和告警详情下一轮 GET 返回 503 | 两个表单都失去输入，恢复后仍未找回 | 两个表单失败期间及恢复后均保留原因，旧数据不允许新提交 |

其余流程按功能核对。总览可以直达活跃异常或固定统计窗口。告警详情进入执行或终端后可按校验来源返回。用户可按所属空间查执行，终端可按运行时查执行。业务任务与执行双向下钻，操作回执可查目标审计。新路径未逐条测量历史点击数，不作量化对比。只接受经过路径关系、嵌套深度和长度校验的内部返回目标，不将返回参数传给执行查询。

中文深色模式在 1366×768、1440×900、390×844 上各检查 16 条路由。48 组页面记录中，main 没有横向溢出或可见完整 UUID，手机可见的链接、按钮、输入框、选择器和摘要未发现高度低于 44px。其余终端详情、执行详情、回执由真实业务 E2E 和截图补充。英文浅色模式复测导航与详情。第二轮修正了含 UUID 的工作空间标识、仅显示未知的执行标题，以及手机侧栏底部设置项位置。没有逐页穷举语言、主题、浏览器、分辨率和所有弹窗组合。

## 服务端实测

在既有本机 PostgreSQL 实例的独立测试库内，用 Go overlay 按 A1、B1、B2、A2 顺序运行 8242158a0 与本次代码的两个测试二进制。真实路由经过密码会话和多层授权，使用进程内 HTTP Recorder，未包含 TCP 和浏览器延迟。每轮重建隔离测试 schema 和同规模合成夹具，1 个管理员、1 个工作空间、250 个安装实例、750 个运行时、30000 条已完成执行、500 个告警。无业务任务、无用量报告、无外部心跳缓存。每个 GET 预热 6 次再串行测量 45 次，表内分别列两轮结果，单位毫秒。P95 为第 43 个有序样本。SQL 耗时为 pgx QueryTracer 记录的每个请求各语句耗时之和的中位数，包含传输与读取。

| GET | SQL 次数 A→B | 请求 P50 A→B | 请求 P95 A→B | SQL P50 A→B |
|---|---|---|---|---|
| me | 6 → 4 | 1.534 / 1.261 → 0.948 / 0.873 | 4.550 / 2.337 → 1.106 / 0.973 | 1.464 / 1.198 → 0.869 / 0.825 |
| settings | 6 → 4 | 1.386 / 1.137 → 0.837 / 0.820 | 2.577 / 2.012 → 1.720 / 1.254 | 1.324 / 1.092 → 0.804 / 0.790 |
| collaboration/gate | 9 → 6 | 1.956 / 1.691 → 1.192 / 1.157 | 3.205 / 2.790 → 2.149 / 1.893 | 1.896 / 1.651 → 1.164 / 1.123 |
| overview | 10 → 8 | 42.516 / 33.486 → 34.483 / 35.724 | 59.353 / 38.640 → 44.668 / 37.561 | 41.471 / 32.367 → 33.530 / 34.935 |
| installations | 8 → 6 | 12.715 / 12.530 → 11.634 / 10.619 | 17.496 / 15.290 → 13.288 / 12.651 | 12.254 / 11.633 → 10.948 / 9.411 |
| tasks | 7 → 5 | 158.040 / 149.858 → 6.043 / 6.874 | 207.611 / 154.904 → 7.536 / 8.997 | 157.448 / 148.735 → 5.535 / 5.230 |
| alerts | 8 → 6 | 2.440 / 2.176 → 2.135 / 2.613 | 3.376 / 4.187 → 2.866 / 2.971 | 2.084 / 1.899 → 1.858 / 1.952 |
| users | 7 → 5 | 1.493 / 1.404 → 1.067 / 1.035 | 2.115 / 2.626 → 1.544 / 1.891 | 1.456 / 1.371 → 1.033 / 1.002 |
| workspaces | 7 → 5 | 8.806 / 7.633 → 6.969 / 6.954 | 10.882 / 10.259 → 9.684 / 9.150 | 8.670 / 7.539 → 6.800 / 6.888 |
| issues | 7 → 5 | 1.474 / 1.457 → 1.108 / 1.124 | 1.998 / 2.737 → 1.262 / 2.261 | 1.436 / 1.414 → 1.048 / 1.065 |

每轮 450 个请求，池获取次数从 3375 下降到 2430（以 measurements.json 逐行求和为准），四轮均无空池等待，无法推断并发容量。

A1 的 ListAdminTasks 在前 5 次自定义计划后选用通用计划 46 次，EXPLAIN ANALYZE EXECUTE 实测 175.854 ms，先连接和排序 3 万行，再取 51 条。B1 仅为该参数化语句选用 pgx 未命名执行，利用已存在的创建时间与 ID 索引，单次 EXPLAIN ANALYZE 执行 0.537 ms，不含计划编制，接口数字包含计划编制。安装列表移除了仅详情才使用的逐运行时在途计数，证据查询 A1/B1 从 6514/5.079 ms 到 43/0.587 ms（共享缓冲区命中次数/执行耗时）。告警新增名称联查单次计划耗时从 0.183 ms 到 0.486 ms，接口 P50 与总览一样有波动，不能声称稳定提速。保留总览原有去重和窗口聚合、会话校验、各层授权与事务锁，不新增索引或跨请求缓存。


## 验证结果和局限

- 前端管理基线 267 + 164 + 15 = 446 项。最终 Core 291、Views 181、Web 15，共 487 项通过。Web 视觉规则另有 111 项通过。Core、Views、Web 类型检查、管理范围 ESLint、平台管理 E2E 严格类型检查、生产构建、git diff --check 通过。生产构建保留已有的 CSS ::highlight 警告。
- Go 以独立测试库运行匹配 ^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup) 的处理器 40、服务 106、路由 26 个顶层测试，共 172 个通过。四个相关包 go vet 通过。接口契约由 Go 处理器、Core 解析器及端到端测试共同验证。没有进行全仓测试或全量竞态检查。
- Playwright 以完整用例身份去重后 12 项通过。首轮 11 项中的 10 项成功，控制操作用例因短期多次登录触发 429，单独复跑成功。首次管理员初始化另用空白隔离库通过。第二轮执行与可观测性测试通过，新增真实告警编辑和成功回执遇 503 的测试另行通过。保留密码登录限流。测试期间一次独立的页面矩阵登录也遇到 429，后续完整重测通过。
- 真实流程覆盖无工作空间的管理员、普通用户拒绝、观察者只读、动态撤销、密码重设、首次改密、私有信息限制、丢响应后按原键核实、协作创建开关、人工代管、资源上传和撤回。单测补充版本变化、失效范围、输入法、剪贴板失败和历史数据。未启动真实用户 Agent、外部模型或原生桌面市场。未复测历史百万条、千客户端并发、线上心跳或生产容量。日志中另见页面离开时非管理 client-usage 的请求取消，未计入后台请求或收益。
- 未通过延长身份缓存、增加轮询、用零填充未知值、预取全部名称、增加索引或新依赖换速度。未做虚拟化，现有页长下删除重复渲染已达到一条记录一个入口的目标。未改写统计聚合或缓存授权。对历史缺名、无权对象、已无对应记录和独立回执，仍需时间、对象类型或短标识协助定位。页面级临时读取失败的恢复不延伸到整站身份验证失效，后者仍关闭受保护内容。
- 本地证据位于 output/playwright/admin-usability 下，含 before.json、after.json、second.json、before-faults.json、second-faults.json、second-matrix.json、verified-playwright.json、final-results.txt、server/ab/measurement.md 及截图。真实业务环境与测试数据规模不同，结果不可外推。未修改依赖或增加数据库实例。验证后已回收 5 个本次创建的隔离测试库并停止临时服务，未提交或部署。

## 修改文件

以下按工作树列出本次 118 个实现、测试及翻译文件，另有本文和本地 Trellis 任务与规范记录。排除已有的 AGENTS.md、.omo/ 和 HANDOFF.md。

- `e2e/platform-admin-executions.spec.ts`
- `e2e/platform-admin-installations-read.spec.ts`
- `e2e/platform-admin-observability.spec.ts`
- `e2e/platform-admin.spec.ts`
- `packages/core/admin/alert-schema.test.ts`
- `packages/core/admin/alert-schema.ts`
- `packages/core/admin/control-schema.ts`
- `packages/core/admin/execution-queries.test.ts`
- `packages/core/admin/execution-queries.ts`
- `packages/core/admin/execution-schemas.test.ts`
- `packages/core/admin/execution-schemas.ts`
- `packages/core/admin/installation-queries.ts`
- `packages/core/admin/installation-schemas.test.ts`
- `packages/core/admin/installation-schemas.ts`
- `packages/core/admin/observability-schema.regression-1.test.ts`
- `packages/core/admin/observability-schema.ts`
- `packages/core/admin/operation-draft.ts`
- `packages/core/admin/operation-queries.ts`
- `packages/core/admin/operation-refresh.test.tsx`
- `packages/core/admin/queries.ts`
- `packages/core/admin/resource-queries.ts`
- `packages/core/admin/schema.ts`
- `packages/core/admin/use-admin-access.test.tsx`
- `packages/core/admin/use-admin-access.ts`
- `packages/core/admin/user-queries.test.ts`
- `packages/core/admin/user-queries.ts`
- `packages/core/admin/user-schema.test.ts`
- `packages/core/admin/user-schema.ts`
- `packages/core/admin/view-params.test.ts`
- `packages/core/admin/view-params.ts`
- `packages/views/admin/admin-shell.test.tsx`
- `packages/views/admin/admin-shell.tsx`
- `packages/views/admin/alerts/alert-detail-page.test.tsx`
- `packages/views/admin/alerts/alert-detail-page.tsx`
- `packages/views/admin/alerts/alert-fields.test.tsx`
- `packages/views/admin/alerts/alert-fields.tsx`
- `packages/views/admin/alerts/alert-subject.tsx`
- `packages/views/admin/alerts/alerts-page.tsx`
- `packages/views/admin/audit/audit-code-labels.ts`
- `packages/views/admin/audit/audit-page.tsx`
- `packages/views/admin/collaboration/collaboration-form.tsx`
- `packages/views/admin/collaboration/collaboration-page.tsx`
- `packages/views/admin/collaboration/collaboration-receipt.tsx`
- `packages/views/admin/executions/execution-detail.test.tsx`
- `packages/views/admin/executions/execution-detail.tsx`
- `packages/views/admin/executions/execution-list.test.tsx`
- `packages/views/admin/executions/execution-list.tsx`
- `packages/views/admin/executions/list-controls.test.tsx`
- `packages/views/admin/executions/list-controls.tsx`
- `packages/views/admin/filter-feedback.tsx`
- `packages/views/admin/filter-summary.tsx`
- `packages/views/admin/health/health-page.tsx`
- `packages/views/admin/installations/installation-common.test.tsx`
- `packages/views/admin/installations/installation-common.tsx`
- `packages/views/admin/installations/installation-detail-page.test.tsx`
- `packages/views/admin/installations/installation-detail-page.tsx`
- `packages/views/admin/installations/installation-identity.tsx`
- `packages/views/admin/installations/installations-page.test.tsx`
- `packages/views/admin/installations/installations-page.tsx`
- `packages/views/admin/installations/unassociated-page.test.tsx`
- `packages/views/admin/installations/unassociated-page.tsx`
- `packages/views/admin/issues/issue-list.test.tsx`
- `packages/views/admin/issues/issue-list.tsx`
- `packages/views/admin/observability/common.tsx`
- `packages/views/admin/observability/read-pages.test.tsx`
- `packages/views/admin/operations/control-form.test.tsx`
- `packages/views/admin/operations/control-form.tsx`
- `packages/views/admin/operations/control-panel.tsx`
- `packages/views/admin/operations/operation-detail-page.test.tsx`
- `packages/views/admin/operations/operation-receipt.tsx`
- `packages/views/admin/operations/reason-field.tsx`
- `packages/views/admin/overview/overview-page.test.tsx`
- `packages/views/admin/overview/overview-page.tsx`
- `packages/views/admin/resources/resource-editor.test.tsx`
- `packages/views/admin/resources/resource-editor.tsx`
- `packages/views/admin/resources/resources-page.tsx`
- `packages/views/admin/resources/resources-withdrawal.test.tsx`
- `packages/views/admin/settings/settings-page.test.tsx`
- `packages/views/admin/settings/settings-page.tsx`
- `packages/views/admin/technical-details.tsx`
- `packages/views/admin/users/user-action-form.test.tsx`
- `packages/views/admin/users/user-action-form.tsx`
- `packages/views/admin/users/user-detail-page.tsx`
- `packages/views/admin/users/user-refresh.test.tsx`
- `packages/views/admin/users/users-page.test.tsx`
- `packages/views/admin/users/users-page.tsx`
- `packages/views/admin/workspaces/workspaces-page.tsx`
- `packages/views/locales/en/admin.json`
- `packages/views/locales/zh-Hans/admin.json`
- `server/internal/handler/admin_alert.go`
- `server/internal/handler/admin_alert_test.go`
- `server/internal/handler/admin_audit.go`
- `server/internal/handler/admin_auth.go`
- `server/internal/handler/admin_auth_test.go`
- `server/internal/handler/admin_execution.go`
- `server/internal/handler/admin_execution_test.go`
- `server/internal/handler/admin_installation.go`
- `server/internal/handler/admin_installation_test.go`
- `server/internal/handler/admin_observability_test.go`
- `server/internal/handler/admin_overview.go`
- `server/internal/handler/admin_overview_test.go`
- `server/internal/service/platform_account.go`
- `server/internal/service/platform_admin.go`
- `server/pkg/db/generated/admin.sql.go`
- `server/pkg/db/generated/admin_alert.sql.go`
- `server/pkg/db/generated/admin_audit.sql.go`
- `server/pkg/db/generated/admin_execution.sql.go`
- `server/pkg/db/generated/admin_installation.sql.go`
- `server/pkg/db/generated/admin_overview.sql.go`
- `server/pkg/db/generated/admin_task_filters.go`
- `server/pkg/db/generated/admin_user.sql.go`
- `server/pkg/db/queries/admin.sql`
- `server/pkg/db/queries/admin_alert.sql`
- `server/pkg/db/queries/admin_audit.sql`
- `server/pkg/db/queries/admin_execution.sql`
- `server/pkg/db/queries/admin_installation.sql`
- `server/pkg/db/queries/admin_overview.sql`
- `server/pkg/db/queries/admin_user.sql`
