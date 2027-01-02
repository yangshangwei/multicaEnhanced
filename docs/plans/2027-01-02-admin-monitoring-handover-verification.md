# 平台管理第七至十一批验收

2027-01-02。接续[第六批](2027-01-02-admin-alert-consecutive-verification.md)，开发起点为 `a039ec1d9`，验收时主线已前进至 `db13d872b`。保留现有 22 个管理页面、48 个管理接口和 7 个角色。以下记录来自本机独立数据库、合成账号、合成执行及回环接收端。主要输出目录为 `output/playwright/admin-opsnext.us9DrrR2/`，原预览未切换版本。

## 实际交付

| 批次 | 核验结果 | 复验入口 |
| --- | --- | --- |
| 7 · 长离线 | 默认 30 分钟，组织可设置 3 至 1439 分钟，旧请求不重置时长。有效绑定、接单中且无在途执行才新开提醒。浏览器实测 45 分钟阈值前后、跳转终端、暂停接单后仍然活动、后台心跳回来后恢复 | `TestAdminAlertLongOffline*`、`TestAdminAlertThresholdSettings`、`platform-admin-alert-offline.spec.ts` |
| 8 · 失败率 | 按组织取最近 15 分钟，至少 20 次完成或失败。20% 警告，40% 严重。浏览器从 4/20 升至 14/30，保持同一编号和两组时间边界，分别打开 4 条、14 条失败执行。两段各有足够样本、均低于 20% 的 15 分钟窗口后才恢复。升级严重级别保留原确认状态和原投递记录 | `TestAdminAlertFailureRate*`、`TestAdminAlertRate*`、`platform-admin-alert-monitor.spec.ts` |
| 9 · 容量 | 最长排队达到组织阈值且同一智能体的排队执行均有明确障碍时告警。区分运行时不可用、权限、停接单、并发、串行和预留。浏览器核对离线运行时、排队明细、清空队列的恢复原因及外发关闭 | `TestAdminAlertCapacity*`、`platform-admin-alert-monitor.spec.ts` |
| 10 · 指定交班 | 公共交班保留。待接收时双方均可在“我的待办”查到，发起人负责至接收成功。交接说明仅向仍有权的当前双方开放。验证退回、并发接收、降权、重复请求、复核及迟到确认 | `TestAdminInbox*`、`platform-admin-inbox.spec.ts` |
| 11 · 故障分析和处置 | 总览增加今日与昨日当地同期对比，按原因、空间、智能体、终端、单一模型各列失败前五。下钻保留准确时间。执行详情追踪最近一次能核实的直接重试或重跑。批量取消限本页 10 项，逐条确认版本、授权、原键与回执。浏览器模拟第三条请求已生效但响应丢失，第四条未送出 | `TestAdminOverview*`、`TestAdminExecution*`、`platform-admin-workbench.spec.ts`、`platform-admin-batch-cancel.spec.ts` |

## 复验方法

1. 每个数据库测试包、浏览器和回退测试分别分配可回收的本地空库，逐一核实 `current_database()`。从 980 升至 982。保留原运行超时记录，依次执行 982、981 的 down 和 981、982 的 up。验证新增规则有告警、进度、投递或非默认时长时 981 分别拒绝下迁，982 有指定交班记录时拒绝下迁。另测非法证据、阈值和交班说明。见 `rollback2.log` 和 `output/playwright/inbox-named.YgJGoaig/verify-rollback.log`。
2. 使用对应库的 `DATABASE_URL` 运行 `go -C server test <包> -count=1 -v -run '^Test(Admin|Platform|ManagedInstallation|PasswordPreviouslyAuthenticatedSetup)'`。handler 另含 Docs。service、handler 和 cmd/server 分别 161、56、27 项，共 244 项，无跳过。服务层用独立库加 `-race -run '^TestAdminAlert(Threshold|Silence|Delivery|Consecutive|LongOffline|FailureRate|Rate|Capacity)|^TestAdminInbox'` 通过 45 项。另跑探针竞态、迁移约束、六包 go vet、gofmt 和 sqlc 1.31.1 独立生成比对。
3. 执行 `pnpm --dir packages/core test admin`、Views 的同范围测试、Web 管理与视觉约束和 Docs 测试，分别 344、240、126、68 项，共 778 项。四包类型检查、管理目录与 API 客户端 ESLint、管理 E2E 严格类型检查、Web 和 Docs 生产构建通过。离线中文包逐文件一致，共 44 页、112 个资源、558 条检索记录。
4. 浏览器用密码模式、平台管理、受管终端、合成管理员和本机生产构建。设置 `E2E_PLATFORM_ADMIN=1`、`TASK_DATABASE_NAME`、`DATABASE_URL`、`MULTICA_DEPLOYMENT_ID`、`PLAYWRIGHT_BASE_URL`、`NEXT_PUBLIC_API_URL` 和测试账号变量。关闭所有通知，设置 `E2E_ADMIN_MONITOR_TEST=1`、`E2E_ADMIN_OFFLINE_TEST=1`、`E2E_ADMIN_BATCH_CANCEL=1`，空库串行运行 `pnpm exec playwright test --workers=1 --retries=0 platform-admin-alert-monitor.spec.ts platform-admin-alert-offline.spec.ts platform-admin-batch-cancel.spec.ts platform-admin-inbox.spec.ts`。监测测试保留告警及审计记录，复跑需全新隔离库。见 `playwright-final.log`。
5. 第二个独立场景运行两个 API 副本，配置相同的普通回环 Webhook，关闭值班渠道。设置 `E2E_ADMIN_LOOPBACK_DELIVERY=1` 和 `E2E_ADMIN_THRESHOLD_TEST=1`。依次运行工作台、阈值用例。接收端记录 3 对开启和恢复，6 个不同事件，均为 200。只证明本次样本，接收端仍需按事件去重。见 `playwright-workbench-final.log`、`playwright-thresholds-final.log` 和 `receiver-final.ndjson`。
6. 使用 `admin-watchdog -once` 实测 API 离线、恢复和八条规则的检测进度。首次清理合成空间后，探针正确报告连续失败证据不完整。最终用例在删除前生成真实成功执行并等到该条恢复，结束后四项检查均为健康。见 `down.log`、`resumed.log`、`post-cleanup-watch.log`。中文暗色设置、三种告警详情、待办和总览各测 1366×768 和 390×844，共 12 组，无页面溢出、未翻译键或页面错误。见 `visual.json`。本轮临时进程与 11 个专属库已回收。
7. 合成 1,000 个智能体、5,000 个排队执行和 30,000 个已结束执行。预热后 5 轮各取到 1,000 个不同智能体，30 次分页读取 P50/P95 为 7.22/8.87 毫秒，5 次失败率读取为 17.39/17.96 毫秒。另以 10,000 条失败、30,000 条上报测排行，20 次读取 P50/P95 为 33.51/40.05 毫秒。仅含本地 SQL 和数据库往返，见 `perf.log`、`output/playwright/admin-impact.LtAcTaBx/impact-perf.log`。

## 发布与剩余风险

- 先检查接收端兼容新规则、停止旧通知发送进程，再执行 981 和 982，统一升级 API、Web 和独立探针。旧进程可能拒收新规则。长离线使用现有渠道。失败率和容量先在后台观察，校准后可在所有 API 副本设置 `MULTICA_ADMIN_ALERT_NOTIFY_AGGREGATES=true` 并重启。该开关只影响新告警。已有证据时保留迁移，优先前向修复。
- 用例曾在前端路由完成前读取筛选参数，现已等待目标地址。回归覆盖 Redis 恢复后旧心跳重开、过期凭据误判可调度、交班冲突重放、失权后缓存说明和快速创建重试回填。保留既有 Web CSS `::highlight` 构建警告。本机 6060 被占用，临时 API 的 pprof 未启动。
- 容量反映扫描时的候选障碍，调度时仍须重新加锁核验。批量取消逐条生效，不能原子撤回。管理员仍需通过原业务入口按权限重试。未接入真实企业群、生产数据和真实模型，未验证跨主机连续探针投递、生产负载、人工 30 秒计时或全仓回归。
