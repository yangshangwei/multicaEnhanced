# 第十二批 · 智能体目录和详情验收

2027-01-02。从 [第七至十一批验收](2027-01-02-admin-monitoring-handover-verification.md) 和 `cd44bbf22` 接续。Web 后台共 24 页、50 个接口（31 GET、19 POST）、7 个角色、8 条规则。新增两个只读页面和两个 GET。无新依赖、迁移、写权限或检测器。原 18892 预览仍使用第六批版本。

## 实际结果

| 场景 | 观察结果 |
| --- | --- |
| 目录 | `/admin/agents` 支持可见名称、精确 ID、工作空间、归档和固定统计区间。未执行过的智能体仍在目录。翻页保持首次观测上界。服务端先限定组织和当页，再分别汇总执行和用量 |
| 权限 | 七个角色可读受限元数据，普通账号不能读。非成员看不到新页面的工作空间名称、入口和智能体名称，搜索也无法匹配隐藏名称。临时授予空间管理员后可见智能体，仍看不到别人的私有运行时。撤回成员资格后，已打开的详情在下次读取时隐藏原名称和入口 |
| 追溯 | 连续失败告警已有三条原始执行链接。在第四次失败后打开 `/admin/agents/{id}`，最近失败指向第四次，告警仍按原顺序保留前三次。完成一次成功执行后原告警恢复。移除合成工作空间后告警保留原证据并隐藏失效的智能体入口 |
| 统计 | 一次成功、一次失败、一次取消的成功率为 50%。浏览器样本中四次失败，第一条有两份报告，共 30 Token、缺报 3 次、未计价 1 次、已报小计为零。仅取消、无有效时钟、真实零秒、全未计价和补报另有 Go 覆盖 |
| 页面 | Chrome 引擎下英文和简体中文、浅色和深色、1366×768 和 390×844，目录与详情共 16 组，另有工作空间目录参照 8 组。每次导航各一次目标数据读取，无页面错误、横向溢出或翻译键残留。窄屏键盘搜索、近 7 天、打开智能体及工作空间入口通过 |

## 独立复验

本机证据位于 `output/playwright/admin-agents.Jut1A8A3/`。模板、服务、handler、路由、性能、浏览器各有一个独立本地库。模板迁移至 982，再克隆空库，逐库确认 `current_database()` 与分配记录一致。API 和 Web 只在回环地址监听，使用密码模式、合成账号、关闭所有通知，未调用真实模型。已停止临时服务并回收 6 个库。

1. 使用各包单独的 `DATABASE_URL`，运行 `go -C server test <包> -count=1 -v -run '^Test(Admin|Platform|Docs)'`，`./internal/handler` 58 项、`./cmd/server` 27 项。服务包使用 `-run '^Test(PlatformRoleMatrix|AdminAlertConsecutive)'` 6 项，`go -C server test ./internal/docs/... -count=1 -v` 6 项，共 97 个顶层用例。另查 gofmt、三个包的 go vet 和 sqlc 1.31.1 独立生成的 168 个文件，均通过。
2. `pnpm --dir packages/core test admin`、`pnpm --dir packages/views test admin` 分别通过 355、247 项。Web 的 admin、text-contrast、type-scale、brand-variant-cascade、visual-system-guard 共 126 项。Docs 68 项。合计 796 项 Vitest。四包类型检查、定向 ESLint、管理 E2E 严格类型检查、Docs 和 Web 生产构建通过。中文离线包逐文件比对通过，基线加本批共 44 页、112 个资源、559 条检索记录。
3. Web 使用上述基线加本批管理模块构建，避开其他窗口的并行改动。设置本机 `NEXT_PUBLIC_API_URL`、`PLAYWRIGHT_BASE_URL`、独立的 `DATABASE_URL` 和 `TASK_DATABASE_NAME` 以及合成管理员的 `E2E_PLATFORM_ADMIN_USERNAME`、`E2E_PLATFORM_ADMIN_PASSWORD`。API 使用有效部署 ID，开启平台管理，确认投递渠道列表为空。运行 `E2E_PLATFORM_ADMIN=1 E2E_ADMIN_AGENTS_TEST=1 pnpm exec playwright test --workers=1 --retries=0 platform-admin-agents.spec.ts`。同一用例两轮通过。首次截图发现 P95 小数尾差及窄屏筛选占满首屏，已优化数字显示与精确时间折叠，再次验证通过。证据见 `playwright-final.log`、`visual.json` 和 `keyboard.log`。

## 性能样本

每组 1,000 个智能体，含无执行和单个 10,030 次执行的智能体，执行均有两份报告。每页取 50 条及一条续页判断记录。两组均遍历 20 页取得 1,000 个不同 ID，逐行核对报告与运行样本。预热后每项串行测量 30 次，下表为本机 SQL 与数据库往返的 P50 / P95 毫秒，详见 `perf.log` 和 `plan-*.log`。

| 工作空间 | 结束执行 | 用量报告 | 首页 | 第二页 | 高执行量详情 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 39,970 | 79,940 | 18.89 / 21.21 | 9.99 / 12.02 | 37.06 / 41.31 |
| 10 | 39,700 | 79,400 | 19.54 / 21.06 | 31.13 / 44.37 | 39.84 / 53.31 |

## 发布和已知限制

先更新 API，再更新 Web。旧告警响应缺少详情可用标记时隐藏新入口。需要停用时先回退 Web，再回退 API，无需下迁。原告警和工作空间目录的名称规则保持原样。当前环境仅说明关联，历史执行以当时记录为准。固定窗口会反映迟到的用量报告，当前权限在每次请求重新核实。活动告警不限历史时间。真实企业触达、跨主机探针、真人计时、生产并发与全仓回归未验证。Web 保留已有的 `::highlight` 构建警告。
