# 第十三批 · 受管终端批量停接与恢复验收

2027-01-02，从 `bf066da37` 和 [单机维护验收](2027-01-02-admin-installation-maintenance-verification.md) 接续。管理后台仍为 24 页、50 个接口、7 个角色、8 条告警规则。复用终端列表和逐台接单操作，未新增数据库迁移或依赖。本机证据在 `output/playwright/admin-batch-admission.rJeX7kLm/`。目录内含本批清单、测试日志、截图和复验脚本。

## 操作员复验

| 场景 | 实测结果 |
| --- | --- |
| 按分组选择 | 分组精确匹配。两台重名终端、多组成员均按完整 ID 操作，名称相似的另一组未收到请求。每次限本页同一方向最多 10 台，确认前零写入。 |
| 并发与混合结果 | A、B、C 依次停接。确认后第二名操作员通过单机 API 停接再恢复 B，版本从 1 变为 3。原操作员收到两份成功、一份版本冲突。三个回执链接与数据库中的操作 ID 一致。成功分别有 request、applied、succeeded 三条审计，失败只含 request、failed。第二名操作员用第一人的键查不到回执。 |
| 只重试失败 | 重新核对时仅列出 B。再次确认只提交 B 的版本 3，新请求使用新键。四份回执均保留。已达到目标、权限不足、已离组、退役、未决草稿和未知结果不进入重试。 |
| 恢复时丢响应 | 先恢复 A，B 在 API 返回 202 后中断浏览器响应，第一次原键查询模拟查空。页面显示成功、待核实、未提交各 1 台。打开 B 详情用原键找回成功回执。C 未收到请求，再单独选择并确认 C 后，停接筛选变空，回执仍可见。原操作者全程七次 POST、七个键、七份操作记录。A、B、C 与另一组终端的最终接单版本分别为 3、5、3、1。 |
| 中断与权限 | 窄屏键盘选择 10 台后，第 11 台不可选。首台回执延迟期间分别手动停止、触发离线和重连事件，每次只有一条写入、九台未发。正常一轮 10 次写入、10 份回执。模拟旧 API 缺少能力字段，仍显示 10 个原回执链接并停止新提交。明确返回只读时链接全部撤下。详见 `interrupt.log`。 |
| 单机和审计边界 | 服务端复验同键重放、不同载荷、两个操作者争同一版本、离组、退役、版本上限、跨组织与部署、审计失败回滚。仅批量请求保留已授权业务冲突的失败回执。旧单机请求按原方式处理冲突。既有单机维护和执行批量取消浏览器用例通过。 |

## 独立检查

本轮创建并回收 11 个本机专属库，含迁移至 982 的模板、开发复验和预留库。逐库比对分配记录、URL、`TASK_DATABASE_NAME` 和 `SELECT current_database()`。各 Go 包与竞态、浏览器和性能样本分别隔离。3 个临时监听已停止，18892 预览保留。仅使用合成终端、密码模式及回环地址，复核渠道为空。API 使用测试构建覆盖将主监听绑定回环，最终构建让性能分析端口由系统分配，避免与其他进程抢占 6060。未变更产品监听设置。

- Go 顶层服务 31、handler 61、路由 28、离线文档 6，合计 126 项，另有服务竞态 25 项。四包 `go vet`、变更文件 `gofmt` 和独立 sqlc 1.31.1 生成的 168 个文件比对通过。
- Vitest 共 916 项，Core 376、Views 和双语一致性 346、Web 管理与视觉规范 126、Docs 68。四包类型检查、定向 ESLint 和浏览器测试严格类型检查通过。生产 Web 与 Docs 在起点代码加本批改动的隔离副本构建。Web 保留原有 `::highlight` 提示，Docs 提示多份锁文件。完整工作树和本批单独生成的离线包各有 44 页、112 个资源、561 条检索记录。两份平台管理章节相同，本批专属索引保留起点的其他 540 条。
- Chromium 同一批量用例三轮通过。第二轮同时复验单机维护、批量取消，三项无跳过或重试。见 `playwright-{first,second,final}.log`。API 在登录跳转时记录过一次被取消的用量上报，断网演练时记录过一次被取消的列表读取，后续读取成功。这两次取消均未计入操作结果。
- 对照原终端目录，首轮改进结果状态辨识、窄屏数量换行及关闭后的键盘焦点。复验英文、简体中文、明暗主题、1366×768 和 390×844 的预览与混合结果共 16 组。每轮预览前 1 次列表读取、零写入，确认与完成各增 1 次列表读取，三台各 1 次写入。无横向溢出、翻译键残留或页面异常。登录前两次身份探测 401 和八次刻意制造的 409 单列。见 `final/visual.json`、`final/check-390.jpg`、`final/check-1366.jpg` 和 `verdict-final.json`。

各命令须先为对应测试分配独立库并验证实际库名。在空库执行 `go -C server run ./cmd/migrate up`。生产构建使用显式的 `NEXT_PUBLIC_API_URL`、`PLAYWRIGHT_BASE_URL`、`MULTICA_DEPLOYMENT_ID`、`E2E_PLATFORM_ADMIN_USERNAME` 和 `E2E_PLATFORM_ADMIN_PASSWORD`。浏览器用例只接受本机、以 `multica_test_` 开头的专属库，关闭真实投递。

```sh
go -C server test ./internal/service -count=1 -v -run '^Test(ManagedAdmission|ManagedReclaim|AdminCancellation|AdminInbox|PlatformRole|AdminAlertCapacityManagedAdmission)'
go -C server test ./internal/handler -count=1 -v -run '^Test(Admin|ManagedAdmission|ManagedBatchClaimLostResponseRecovery)'
go -C server test ./cmd/server -count=1 -v -run '^Test(Admin|Platform)'
go -C server test ./internal/docs/... -count=1 -v
go -C server test -race ./internal/service -count=1 -v -run '^Test(ManagedAdmission|ManagedReclaim|AdminCancellation)'
pnpm --dir packages/core test admin
pnpm --dir packages/views test admin locales/parity.test.ts
pnpm --dir apps/web test admin app/text-contrast.test.ts app/type-scale.test.ts app/visual-system-guard.test.ts app/brand-variant-cascade.test.ts
pnpm --dir apps/docs test
E2E_PLATFORM_ADMIN=1 E2E_ADMIN_BATCH_ADMISSION=1 E2E_ADMIN_MAINTENANCE_TEST=1 E2E_ADMIN_BATCH_CANCEL=1 pnpm exec playwright test --workers=1 --retries=0 platform-admin-batch-admission.spec.ts platform-admin-maintenance.spec.ts platform-admin-batch-cancel.spec.ts
```

## 本机 API 样本

使用独立库中的 10 台合成终端。每组预热一次后采样 30 次。计时包含提交前后各一次列表读取和逐台串行写入。冲突组刻意传入一台不匹配的版本，原键核实组对一台已成功的写操作追加查询。后两组各多一次读取。每轮计时后核对策略版本、操作数和审计条数。共 180 组，无意外错误或重复写入。原键核实只测请求成本，真实中断路径由浏览器用例验证。详见 `perf.log` 和 `perfsite/results.json`。

| 台数 | 路径 | GET / POST | P50 毫秒 | P95 毫秒 |
| --- | --- | --- | --- | --- |
| 1 | 正常 | 2 / 1 | 11.44 | 14.72 |
| 1 | 版本冲突 | 3 / 1 | 13.28 | 15.04 |
| 1 | 原键核实 | 3 / 1 | 14.29 | 17.88 |
| 10 | 正常 | 2 / 10 | 61.04 | 71.45 |
| 10 | 版本冲突 | 3 / 10 | 62.28 | 69.74 |
| 10 | 原键核实 | 3 / 10 | 62.35 | 70.13 |

## 升级、停用与限制

先更新全部 API 副本，再更新 Web。旧版 API 缺少 `batch_admission_supported`，新页面不提供批量写入。批量单项带 `batch_item`，混用旧副本时可能被严格解码拒绝，不能去掉该字段重发。停用时先停止发起新批次、用原请求核实未决项，再回退 Web 和 API。无需下迁，回退代码不会自动恢复已停接终端。

批量操作逐台独立提交，已提交的操作无法整批撤销。刷新整个页面后不恢复整批名单，原操作按各自的回执及审计记录核查。失败记录会进入现有运维待办，后续成功不抹去历史。停接成功仍需另行核实维护进度。未进行全仓回归、真实终端操作、外部投递或生产负载测试，本机时间不能推算生产容量。
