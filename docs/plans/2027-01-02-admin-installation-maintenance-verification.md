# 第十三批 · 单机终端维护验收

2027-01-02。从 [第十二批验收](2027-01-02-admin-agent-directory-verification.md) 和本地 `bfff84bfd` 接续。沿用 24 个管理页面、50 个接口、7 个角色和 8 条告警规则。两个受管终端读接口增加可选的维护进度，单机操作、调度、告警、终端协议和数据库结构保持原样。

## 值班复验

| 场景 | 结果 |
| --- | --- |
| 停止新领取 | 使用运维管理员提交停接。原先已经派发的 A 在停接后启动并正常完成。另一智能体的 B 在 A 运行期间、结束后都未领到，恢复后按新版本领到 B。既有 HTTP、WebSocket、批量领取和并发保护回归通过。 |
| 等待在途结束 | 两个工作空间内各运行时合计三条在途，覆盖已派发、运行中、等待本地目录。排队、延后、仅从本机提交而由其他终端执行的任务不计入。列表和详情同时显示 3。 |
| 无法确认 | 失联后即使桌面仍活动也撤下可维护。另一个在线绑定不能替失联执行作证。认证前或未来心跳、满 150 秒、离线运行时残留时间、仅缓存命中、心跳读取失败、执行归属不明和证据超过 2,000 行均不能给出可维护。详情用户和历史绑定展示截断单独处理。 |
| 已取消仍需核实 | 同一数据库语句读取策略、在途和取消确认。取消提交前看到原执行，提交后看到未确认操作。跟随请求不重复计数，操作已成功但未获终端确认仍列入。超时或人工复核不会解除，匹配的迟到确认到达后重新判断。 |
| 可维护和恢复 | 停接、有效心跳、已核实无在途且无未确认取消时显示可维护。恢复后撤下维护进度。七角色可读，只有超级管理员和运维管理员有接单操作。只读账号在窄屏详情没有写按钮。 |
| 观测失效 | 缺少新字段、时间或数量畸形、数据矛盾时保守降级。注入一次读取 503 后撤下可维护并禁用过期操作，成功刷新后恢复。窄屏键盘进入终端详情，拦住刷新请求并触发断网和重连事件，放行旧响应后仍无法确认，新读取才恢复可维护。 |

## 独立复验与证据

本机输出目录为 `output/playwright/admin-maintenance.u2gb3ML5/`。模板库迁移至 982，按分配记录逐库比对实际库名。使用不同的本机库运行服务、handler、路由、竞态、独立复核、性能和浏览器检查。共分配并回收 9 库，包括模板和预留库。API 与生产构建 Web 只在回环地址监听 19761 和 19762，已停止。18892 预览保持原状。

1. 使用每包独立的 `DATABASE_URL` 和 `TASK_DATABASE_NAME`。先比对 URL、分配记录和 `SELECT current_database()`。在空库运行 `go -C server run ./cmd/migrate up` 后执行下列检查。定向服务 30、handler 60、路由 27、离线文档 6，合计 123 个顶层用例，另有 23 个服务竞态用例。四包 `go vet`、变更文件 `gofmt` 及 sqlc 1.31.1 独立生成的 168 个文件比对通过。
2. Core 管理模块 361、Views 管理模块与双语一致性 322、Web 管理及视觉规范 126、Docs 68，合计 877 项 Vitest。四包类型检查、定向 ESLint、浏览器测试严格类型检查、Web 与 Docs 生产构建通过。独立生成离线内容，与完整工作树逐文件一致，含 44 页、112 个资源、560 条检索记录。另以起点和本批文档单独生成索引，比对管理章节一致，其他章节保持起点内容。
3. Web 使用起点代码与本批管理模块的隔离副本，避免其他窗口并行修改影响构建。API 使用同一工作区的服务端代码，构建时仅将监听地址限定为回环。密码模式、单进程限流、有效部署 ID、开启受管终端及平台管理，只用合成账号，验证渠道列表为空。指定本机地址和独立库，配置 `NEXT_PUBLIC_API_URL`、`PLAYWRIGHT_BASE_URL`、`MULTICA_DEPLOYMENT_ID`、`E2E_PLATFORM_ADMIN_USERNAME` 和 `E2E_PLATFORM_ADMIN_PASSWORD`，运行下方浏览器命令。单条 Chromium 用例三轮通过，最后一次见 `playwright-final.log`。停接、恢复和取消调用真实 API，执行状态、心跳和迟到确认使用合成数据。原执行完成与新领取由服务层验证。断网事件与旧响应延迟另见 `reconnect.log`。
4. 以原终端页面为参照，在英文、简体中文、浅色、深色、1366×768 和 390×844 下复验列表和详情。首轮发现英文在途数字折行和窄屏计数对齐问题，修改后复验。最终 16 组各一次目标读取，无页面错误、横向溢出和遗留翻译键。见 `final/visual.json`、`final/compare.jpg` 和 `verdict-final.json`。

```sh
go -C server test ./internal/service -count=1 -v -run '^Test(ManagedAdmission|ManagedReclaim|AdminCancellation|AdminAlertLongOffline|AdminAlertOffline|AdminAlertCapacityManagedAdmission|PlatformRoleMatrix)'
go -C server test ./internal/handler -count=1 -v -run '^Test(Admin|ManagedAdmission|ManagedBatchClaimLostResponseRecovery)'
go -C server test ./cmd/server -count=1 -v -run '^Test(Admin|Platform)'
go -C server test ./internal/docs/... -count=1 -v
go -C server test -race ./internal/service -count=1 -v -run '^Test(ManagedAdmission|ManagedReclaim|AdminCancellation)'
pnpm --dir packages/core test admin
pnpm --dir packages/views test admin locales/parity.test.ts
pnpm --dir apps/web test admin app/text-contrast.test.ts app/type-scale.test.ts app/visual-system-guard.test.ts app/brand-variant-cascade.test.ts
pnpm --dir apps/docs test
E2E_PLATFORM_ADMIN=1 E2E_ADMIN_MAINTENANCE_TEST=1 pnpm exec playwright test --workers=1 --retries=0 platform-admin-maintenance.spec.ts
```

## 数据库样本

同库同一批合成数据，500 台均已停接，两条绑定各有一个运行时，共 1,000 个运行时、49,920 条执行、30,000 份回执。一个热点终端含 10,000 条执行。交替调用改动前后 sqlc 的选页和证据查询，核对在途、未确认、授权与原绑定匹配数。每项预热后各测 30 次。下表为无构建并行时的本机数据库往返及结果核对时间，单位毫秒。详情只含选页和证据查询。四批样本模拟稀疏筛选连续读取 400 台。

| 样本 | 之前 P50 / P95 | 本批 P50 / P95 |
| --- | ---: | ---: |
| 首页 100 台 | 19.76 / 22.04 | 25.79 / 27.62 |
| 第二页 100 台 | 19.58 / 22.03 | 23.70 / 25.80 |
| 热点终端详情 | 4.46 / 5.01 | 4.25 / 5.15 |
| 连续四批 | 78.99 / 89.97 | 100.22 / 144.33 |

查询计划命中原执行终端与回执索引。每批仍为一次选页和一次证据读取。停接时需额外核对当前运行时，热点运行时查询仍会过滤已结束的历史记录。构建并行时四批 P95 为 234.37 毫秒。样本见 `perf.cjs`、`perf-quiet.log`、`perf.log` 和 `explain-*.txt`。这些数据不能推算生产容量。

## 发布与限制

先更新 API 再更新 Web。旧版 Web 忽略新字段，旧 API 缺少进度时新页面保留原操作并显示无法确认。回退先 Web 后 API，无需下迁。退回页面版本不会解除已有停接策略。

结论只反映观测时刻可核实的受管执行与管理取消，无法证明其他进程已退出。旧协议或缺少回执的记录可能长期显示无法确认，需要人工核查。其他管理员可随后改变策略，操作前应再刷新。原有 Web 构建保留 `::highlight` 提示，隔离 Docs 构建有多份锁文件的根目录提示。未进行全仓回归、真实终端维护、实际外发、生产负载或生产部署。分组、批量回执、历史在线率及资源采样留给后续。
