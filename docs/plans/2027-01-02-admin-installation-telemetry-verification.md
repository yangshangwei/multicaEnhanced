# 第十三批 · 受管终端在线率与资源采样验收

2027-01-02，从 `a652bfe9e` 和[批量停接与恢复](2027-01-02-admin-batch-admission-verification.md)接续。保留 24 个管理页面、7 个角色和 8 条告警规则。新增一个管理端 GET，管理接口共 51 个。另有一个守护进程上报 POST。无新增依赖。

本机证据在 `output/playwright/admin-telemetry.whXwxNjX/`，包含本批文件清单 `scope-files`、测试日志、合成数据演练脚本及最终截图。仅对本机隔离环境和合成样本负责。未接入生产、真实终端或通知渠道。

## 运维人员复验

| 场景 | 结果和证据 |
| --- | --- |
| 在线与覆盖 | 详情固定十分钟，可达 6 次、不可达 2 次、证据不足 1 次、未采 1 次。页面分别显示 75% 和 80%，展开可区分无可信心跳和未采。点击最近 7 天保留列表返回位置。模拟旧服务 404 后只撤下历史，单机停接仍可用，恢复读取后重新显示。见 `playwright-final.log`。 |
| 无样本、缺口和时区 | 启用前与无完整分钟时两项均无样本。有应采、无有效观测时覆盖率 0%，在线率无样本。跨夏令时边界按 UTC 完整分钟对账。204 个缺口只显示最近 100 个，全窗的计数和比率仍保留。见 `gotest-handler.log`。 |
| 资源与授权 | CPU 实测 0 与内存缺报可同时出现，旧读数标明历史。七角色可查当前组织和部署内的在线率，仅超级管理员、运维管理员和值班人员可读取资源。被撤权和跨作用域访问不能读到历史。 |
| 采集与调度 | 覆盖 HTTP、WebSocket 单条及批量、149/150 秒边界、重绑旧心跳、凭据过期、多工作空间、重复运行时、停接、监测失效与租约丢失。资源先到时后台观测仍为空。原单机维护和按组批量停接与恢复浏览器用例通过。 |
| 双 API | 两个本机 API 共享独立数据库及回环 Redis。受管合成运行时同时请求同一分钟，一次返回 204，一次 409。停接终端未开浏览器仍获得连续可达记录。最后一次演练中，两个副本均连续覆盖后，07:19 UTC 的记录为不可达。停止一个预期接收副本后，07:20 UTC 的记录为监测不完整。见 `exercise-final.log`、`silence-final.log`。 |

历史观测只接收当前绑定代次下、经过授权且已成功记录的守护进程心跳。运行时注册会写最后活跃时间，Redis 命中也缺少历史代次，均无法单独证明过去在线。采集时保留最初接收时间。历史接口按单台、最长 31 天的索引范围取数，Go 对有序结果反向遍历一次，同时汇总两率、连续缺口和每项最新读数。最多检查 44,640 个分钟，前端不下载逐分钟明细。单独读取历史，保留原 5 秒维护刷新。

## 独立检查

- Go 定向顶层测试共 369 项。服务 113、handler 80、路由 29、离线文档 6、迁移 4、守护进程 71、WebSocket 4、协议 62。另有竞态 51 项，含服务 34、守护进程 17。日志见 `gotest-*.log`、`daemon-review/`、`native/daemonws.log`。检查变更文件格式、相关包 `go vet`、Windows x64 静态检查和七个无 CGO 的 CLI 交叉编译目标。
- 空库从旧版本升级，逐个核对 5 个并发索引有效。专属库试验回退 988 至 983 再升级，已有监测记录后 988 和 983 拒绝下迁。并发索引清理映射和异常遗留恢复测试通过。sqlc 1.31.1 独立生成 169 个文件逐字节一致。见 `rollback.log`、`gotest-migration.log`、`collector-sqlc.log`。
- Vitest 共 960 项，Core 415、Views 和双语 351、Web 管理与视觉规范 126、Docs 68。四包类型检查、定向 ESLint、浏览器脚本严格类型检查通过。Web 与 Docs 在起点加本批改动的隔离副本生产构建。Web 保留原 `::highlight` 警告。离线包 44 页、112 个资源、563 条检索记录。平台管理章节和检索内容与本批独立生成结果相符，其他窗口的六处检索差异保留。
- Chromium 单独验收历史，再与单机、批量维护一起复验两轮。最终一轮 3 条均通过，无跳过、无重试。对照原终端详情，增大了刷新、区间和展开控件的触控区域。英文、简体中文、明暗主题、1366×768 和 390×844 下分别检查完整和缺报，共 16 组。每组一次历史请求、零管理写入。无横向溢出、未翻译文本或页面异常。见 `final/visual.json`、`verdict-final.json`。
- 首次集成遇到服务尚在编写、根目录没有 ESLint 配置，分别等待依赖落盘和指定 Core 的 ESLint 配置后复验。300 次时钟对照中数据库时钟相对 API 主机偏差约 −6 至 −3 毫秒。改以单调经过时间投影到数据库时钟，修复立即合并时的误拒。复核发现同一工作空间但不属于当前连接订阅范围的心跳确认可能触发采样，已加订阅校验，回归连续十轮通过。旧协议的畸形可选字段不影响待办动作，前端拒绝互相矛盾的计数和时间。

本轮先为每个测试包和用例分配独立环境，迁移、浏览器、性能和双 API 分库。共创建并回收 17 个专属库，含迁移模板和预留库。本次 API、Web、两台副本、性能 API 和 Redis 的六处回环监听均已停止。原 18892 预览未变。见 `cleanup.log`、`ports-final.log`。

## 本机样本

下表为本机毫秒数。写入与扫描通过测试覆盖文件调用服务层，采样前预热两轮，每组 30 轮，每台一个有效绑定。历史读取使用单台 30 天合成数据，43,200 个应采分钟，每 10 分钟有一次未采和一次未知。每组预热一次再串行读取 30 次，逐次核对两率、资源覆盖率和截断前的缺口总数。

| 操作 | 样本规模 | P50 | P95 |
| --- | --- | ---: | ---: |
| 批量写入心跳 | 1 台 | 3.76 | 11.66 |
| 批量写入心跳 | 200 台 | 17.95 | 36.83 |
| 独立观测 | 1 台 | 5.70 | 13.28 |
| 独立观测 | 200 台 | 36.99 | 78.43 |
| 单台历史 GET | 24 小时 | 14.58 | 26.88 |
| 单台历史 GET | 7 天 | 26.11 | 67.35 |
| 单台历史 GET | 30 天 | 98.76 | 149.39 |

心跳记录回调单台 P95 从关闭时 39 纳秒变为启用时 4.13 微秒。双 API 最终 60 个实际 HTTP 心跳 P50/P95 为 9.03/11.54 毫秒。回调测试不含认证、HTTP 和数据库。200 台一天的 288,000 条合成分钟记录，表和唯一索引共约 78.2 MB，带全部资源约 89.7 MB。未计 WAL、更新膨胀、接收副本和绑定元数据。详见 `collector-perf.log`、`perf-first.log`、`performancefirst.json` 及 `perf-plan.log`。这些串行样本不能预测生产并发容量。

## 复验命令

为每个需库的 Go 包、竞态、浏览器、双 API、性能及迁移演练分别分配本机测试库。在同一进程环境核对分配记录、URL、`TASK_DATABASE_NAME` 和 `SELECT current_database()` 后执行 `go -C server run ./cmd/migrate up`。每行需切换到相应环境。浏览器使用生产模式 Web 与密码模式 API、合成管理员，显式配置回环地址、部署标识和完整副本名单。确认通知渠道为空。双 API 用 shared 限流与同一专属 Redis。

```sh
go -C server test ./internal/service -count=1 -run '^Test(InstallationTelemetry|Managed|AdminAlert|PlatformRole|AdminCancellation|AdminInbox)'
go -C server test ./internal/handler -count=1 -run '^Test(Admin|Managed|DaemonHeartbeat|HandleDaemonWSHeartbeat|Heartbeat|InstallationTelemetry)'
go -C server test ./cmd/server -count=1 -run '^Test(Admin|Platform|Managed|InstallationTelemetry)'
go -C server test ./cmd/migrate -count=1 -run '^Test(ConcurrentIndexCleanupsMatchTheirMigrations|EveryConcurrent(Down|Up)BuildHasCleanup|RunMigrationsRepairsInvalidConcurrentIndexBeforeRetry)$'
go -C server test ./internal/docs/... -count=1
go -C server test ./internal/daemon -count=1 -run 'Test.*(ResourceSample|Telemetry|Heartbeat|Managed)'
go -C server test ./internal/daemonws -count=1 -run 'Test.*Heartbeat'
go -C server test ./pkg/protocol -count=1
go -C server test -race ./internal/service -count=1 -run '^Test(InstallationTelemetry|ManagedAdmission|ManagedRuntime|AdminCancellation)'
go -C server test -race ./internal/daemon -count=1 -run 'Test.*(ResourceSample|Telemetry|Heartbeat)'
pnpm --dir packages/core test admin
pnpm --dir packages/views test admin locales/parity.test.ts
pnpm --dir apps/web test admin app/text-contrast.test.ts app/type-scale.test.ts app/visual-system-guard.test.ts app/brand-variant-cascade.test.ts
pnpm --dir apps/docs test
E2E_PLATFORM_ADMIN=1 E2E_ADMIN_INSTALLATION_TELEMETRY=1 E2E_ADMIN_MAINTENANCE_TEST=1 E2E_ADMIN_BATCH_ADMISSION=1 pnpm exec playwright test --workers=1 --retries=0 platform-admin-installation-telemetry.spec.ts platform-admin-maintenance.spec.ts platform-admin-batch-admission.spec.ts
```

## 上线、停用与限制

先备份，执行 983–988，检查并发索引，升级全部 API，再升级 Web。两项开关默认关闭。按[管理员手册](../../apps/docs/content/docs/platform-administration.zh.mdx)配置每个接收副本及完整名单，然后启用历史监测。主机采样另需兼容的 Windows x64 守护进程及部署和本地两端许可。仅提供安装维度的诊断读数，不能推断可用槽位或具体任务的消耗。客户端与服务端跨分钟的时钟偏差可能导致该次资源缺报。

停用先关资源接收和本地许可，再停历史采集并重启对应进程。回退先 Web 后 API，保留现有记录和表。首次启用前无法补算，暂停期间会有缺口。当前没有自动清理，扩大部署前需核定保留策略、存储与查询负载。未运行全仓回归，Windows 原生实机采集、生产负载、真实企业触达与跨主机故障均待授权试点。
