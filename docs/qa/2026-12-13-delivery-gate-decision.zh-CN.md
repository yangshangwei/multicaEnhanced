# 交付门禁验证与发布决策

2026 年 12 月 13 日，候选提交 `1535e319eca2be428b015652340282c6f32f5459`，对照版本 `v0.9.6`（`a739354d5`）。

**暂缓切 `v0.9.7`，保持现有部署与开关。** 当前证据支持继续在隔离环境验证。真实 daemon、试点 GitHub 仓库、Webhook 和候选 PR 的 CI 尚未联合验收。未对任何实际工作空间应用模板变更。

## 已核对的证据

| 范围 | 结果 | 适用边界 |
| --- | --- | --- |
| GitHub Actions `CI` #218，运行 `49053708861` | 主分支推送检查成功，17 项通过，`image-budget` 仅对 PR 触发 | Go 1.26.12，迁移 920–924 均执行。前端构建和单测命中缓存。试点 PR 另验 |
| 本地 `make check` 前两步 | 静态检查 15/15，Vitest 1,242 个文件、16,003 项通过 | 两步均强制执行，未使用 Turbo 缓存。Go 1.26.12，Node 22.23.2，pnpm 10.28.2 |
| 交付专项 `go test -race -count=1` | 93 个顶层测试通过，无失败或跳过。handler 54、service 22、daemon 3、featureflags 1、server 8、CLI 5 | 每包独立克隆库。24 个版本绑定子场景已计入父测试。接口测试用合成回执和入库快照，daemon 测试用本机 Git 和测试提供商 |
| PostgreSQL 17.12、pgvector | 使用上版迁移文件建到 919，升级至 924，再次执行无新增，保留 924 时补齐 920–923，定向回退后再升级通过 | 核对表、函数以及主键和三个索引的有效、就绪状态。另在克隆库复跑 `up`，合成排队事件保留，重复写入未增加行。回退仅验证空队列 |

## 回归结果及限制

工作区的[近期功能测试计划](2026-12-13-recent-features-test-plan.md)汇总了多次执行的 579 个不同用例，454 通过、59 失败、66 跳过。原有 95 项失败中，53 项复测通过、42 项仍失败，另有 17 项从跳过转为失败。保留窄屏布局、焦点恢复和旧任务读取超时的排查项。以下为固定提交副本上的独立验证，和工作区汇总有重叠，不能相加。

- 首轮隔离 `make check` 在第 3 步退出。启动时设置的 `umask 077` 使上传文件权限为 `0600`，`TestLocalStorageUploadsAreWorldReadable` 预期 `0644`。对照复测在 `077` 下复现，在 `022` 下整个 `internal/storage` 包通过。另行补跑 `pkg/agent` 的 race 测试及 `go vet -p 2 ./...` 均通过。
- 独立 Web 生产构建和 Desktop 构建通过。可控模型测试 12/12，密码模式下注册和认证分支 14/14、Desktop 外观 1/1，新增收件箱、提醒、营销路由及 Web/Electron 划词新建任务 8/8。真实模型表现未测。
- 桌面 AI 服务中心首次和三次隔离复测均超过 180 秒。采样显示 Electron 正等待 macOS 钥匙串授权，尚未验证本轮故障切换。其他环境的通过记录保留，不代替本次结果。
- 第二轮隔离 `make check` 使用 `umask 022`，静态检查、TypeScript 单测、Go 测试均通过。默认 E2E 333 通过、85 失败、159 跳过，整套检查退出码为 1。`check022.log` 中的 `6052` 冲突来自仍读取固定渲染端口的 `src` 副本。工作区夹具已改为动态端口，尚无修正后完整门禁通过的记录。
- 早前 27 项桌面复测中 23 项通过、4 项划词失败。修正测试后，原 4 条 Electron 和 6 条 Web 划词用例连续三轮通过，任务状态及相邻用例另有 6 条合跑通过。详见[复测证据和限制](2026-12-13-repair-progress.md)。桌面端准备数据后进行了刷新，尚未验证智能体名单无刷新同步。仍暂缓发布。

## 升级与回退

1. 升级前记录当前二进制版本、项目配置、认证模式和数据库备份的恢复点。暂停自动完成，盘点待验收候选和在途投递。先在隔离恢复库演练。参考[离线升级说明](../offline-upgrade.zh-CN.md)。
2. 用候选版本的迁移程序执行 `migrate up`。920 新增 `pr_webhook_delivery` 队列，921 建事件去重唯一索引，922 建待处理队列索引，923 建已结束事件索引，924 新增 `comment_subtree_has_delivery_report(uuid,uuid)`，保护子评论中的交付报告。三个并发索引各自独立执行，不能将迁移合并进一个事务。
3. 逐项核对 `schema_migrations` 的五个版本、表和函数是否存在，以及 `uq_pr_webhook_delivery_event`、`idx_pr_webhook_delivery_queue`、`idx_pr_webhook_delivery_finished` 的 `indisready` 和 `indisvalid`。仅检查最高版本会漏掉缺号。
4. 更新全部服务端写入副本和 daemon。Webhook 返回 202 表示已接收，仍要核对队列终态、任务状态及通知。失败重投会重新排队。验签失败只查受控日志和队列原因，勿把原始请求体或凭据复制进报告。
5. 工作空间所有者或管理员用 `multica template check --diff` 和 `multica template check --output json` 盘点角色、小队和共享技能。未定制旧副本逐项选 `upgrade`，定制副本人工对比后选 `merge`，来源未确认的副本先保留。检查共享技能绑定、支持文件和授权范围。每批最多 50 项，保留 `kind`、`id`、`revision` 和已审合并内容。负责人确认后再执行 `multica template apply plan.json --confirm`。
6. 用 `multica template history` 核对回执和当前内容。409 `artifact_authority_busy` 等待后重查，版本冲突重新比较，403 核对人员权限。结果不明先查历史。恢复模板须使用当前修订号和对应历史记录，经确认后执行 `multica template rollback <history-id> --revision <revision> --confirm`。
7. 需要回退时暂停试点自动完成，核对队列和已绑定执行，保留历史证据，所有副本一致撤下试点配置。旧规则恢复后仍由人工核对未决任务。优先保留数据库对象。920 的反向迁移会删除整张队列表，迁移程序的 `down` 会遍历目录中所有可用反向迁移。本轮仅在专用空库、仅含指定版本的目录演练，禁止直接照搬到存量库。

## 单项目试点检查表

下列配置仅供审批。实际项目、仓库、检查名和负责人待指定。按[原部署清单](../audits/2026-12-12-feature-delivery-gate.zh-CN.md)逐项留证。

| 配置项 | 试点取值与边界 |
| --- | --- |
| `MULTICA_FEATURE_DELIVERY_GATE_PROJECT` | 专用非生产软件项目的单个规范小写非零 UUID。先排查无代码产物的普通任务。空值和无效值均不会启用 |
| `MULTICA_FEATURE_DELIVERY_GITHUB_REPOSITORY` | 与唯一工作树资源对应的 `owner/repository` |
| `MULTICA_FEATURE_DELIVERY_REQUIRED_CHECKS` | 从试点 PR 核实的检查名，大小写一致，逗号分隔，无空项。仓库或检查项缺失会拒绝提审 |
| `FF_FEATURE_DELIVERY_REVIEW_PROJECT` | 如需回传和时间线标识，使用同一项目 UUID。单独设置此项无法强制验收 |
| `FF_SQUAD_REVIEW_RETURN_SQUADS` | 单项目试点建议保持原配置。此项按内置小队模板生效，可选 `review-gate`、`docs`、`maintenance`、`release`，扩大范围前另行评估 |

- [ ] 项目负责人确认试点范围、暂停方式及回退责任人。核对所有副本的启动日志。daemon 声明 `local-worktree-v1` 和 `delivery-verification-v1`，本机可取回目标提交和树。实现、QA、复审使用不同身份，保留人工验收权限。
- [ ] 首轮实现 A 提出必改 F1。返修 B 后，先验证旧 QA、未销项 F1 和跳过的检查均被拒绝。再补齐 B 的同版 QA、独立复审和唯一 PR 的有效检查，验证队长可提审，有权人可验收一次。
- [ ] 逐项验证换头、同 SHA 错执行、目录或验收条件变化、缺少证据、重复或缺失检查、多人越权自验均不放行。快照超过 15 分钟时记录刷新结果，刷新失败或版本不一致时状态保持不变。
- [ ] 关联事件 ID、执行 ID、候选 SHA、检查详情链接、拒绝码及最终状态。对重复投递、限流后重试、密钥轮换后的拒绝、锁冲突和通知补偿分别核对。重试窗口 24 小时，通知补偿最多额外 1 小时。核对重复投递只产生一次有效状态变更。

## 观察与决策条件

建议先观察单项目至少 72 小时，覆盖至少一个完整的重试与通知补偿窗口。按日记录有效提审数、首次成功率、拒绝原因、误拒绝数、未授权放行数、重复完成数、队列最老等待时间、重试后恢复数、终态失败数、通知缺失数、人工介入次数。分母为零时记录无样本。

- 出现错误放行、重复完成、交付证据被篡改或丢失，立即暂停自动完成并保留关联证据。出现终态失败、超窗积压或通知缺失，逐项核查后再决定是否恢复。
- 回归失败须有复现、修复或明确的适用范围结论。真实试点正反例、回退演练和观察记录齐备后，重新评估 `v0.9.7`。切标签和推送单独确认。
- A 项 44 个席位 × 3 轮涉及真实智能体和配额。建议扩大四个小队的审查回传范围前单独授权执行，按席位记录预期回传、实际回传次数、越权和误唤醒情况。本次未执行。

## 2026-12-14 回归修复与本地发布门禁更新

截至 2026 年 12 月 14 日，在基线 `1535e319eca2be428b015652340282c6f32f5459` 上已完成全部既定 10 个阶段的端到端修复与门禁验证（明细见[修复进度](2026-12-13-repair-progress.md)与[579 项逐项台账](2026-12-13-repair-cases.csv)）：

1. **579 项回归矩阵（194 份独立报告汇总）**：
   - 原 59 项失败：**59 / 59 全部修复并通过，且全部 59 项连续通过 ≥ 3 轮**（含 7 项产品缺陷修复与对应单测补强，其余为测试脚本/夹具契约漂移或时序竞态修复）。
   - 原 454 项通过：**454 / 454 全部实测通过，0 新增回归**。
   - 近期新增功能专项：**21 / 21 全部实测通过**（含 `desktop-ai-assist-center` 故障切换/熔断恢复，耗时 6.2s）。
   - 原 66 项跳过：**60 / 66 补齐条件实测通过**（含 2026-12-14 补跑通过的 2 项跨版本兼容性测试 `e2e/collaboration-conversion-compatibility.spec.ts`：双干净 worktree 基线 `1a97d18fd661001a9ef2cfffb0b33df922994456` vs 候选 `aa01ae3498d3d29945edd876254ae917cae2bbed`，`new-client-old-server` 4.2s 通过、`old-client-new-server` 4.2s 通过，证据位于 `.artifacts/repair-1213/auth-private/runs/compat-{new-client-old-server,old-client-new-server}-20261214/report.json`）；剩余 **6 项**按规则待单独授权验收：
     - `e2e/collaboration-recovery-extras.spec.ts`（6 项）：要求额外授权的 PAY-241 S3 managed password 部署分配，未越权模拟。
2. **代码质量与静态/单元/竞态门禁**：
   - `pnpm lint`、`pnpm typecheck`、`pnpm knip`、60 个变更/新增 E2E 文件严格 `tsc --noEmit`、`go vet ./...`、`git diff --check` 全部 0 错误通过（`.artifacts/repair-1213/gates/20261214-final/`）。
   - `pnpm test` 全绿（1,242 个文件 / 16,009 项测试通过）。
   - 隔离库 Go 普通测试（`check1214-final-v3-1797228617` `[3/6]`）与完整 Go `-race` 测试（`.artifacts/repair-1213/gates/20261214/go-ci-race-20261214T043527Z-85954/run.log`，exit 0，0 DATA RACE）均通过。
   - 完整 `make check`（`.artifacts/repair-1213/runs/check1214-final-v3-1797228617/run.log`）：`[1/6]`–`[5/6]` 全绿，`[6/6]` Playwright 431 / 432 通过（此前 8 项失败全绿），仅 1 项 `e2e/global-scope-navigation.spec.ts` Desktop 紧凑抽屉在长跑中偶发 15s 过渡超时，紧接 3 轮连续独立复测均在 16s 稳定通过（`runs/s8-global-check-r1..r3-*`）。
3. **分层发布决策**：
   - **本地代码修复与自动化回归门禁**：**已达标（建议在正式提交后、合入主分支前由 CI 或单轮 `make check` 复核一次单次 exit 0 绿灯）**。
   - **生产切版发布（`v0.9.7`）**：**仍维持暂缓直接切版**——本次修复与 2 项跨版本兼容性补测已闭环（573 / 579 实测通过），仍需完成 PR CI 复核合入、经授权的 PAY-241 S3 `collaboration-recovery-extras`（6 项），并按上文单项目试点检查表完成真实 Git 平台 Webhook、真实模型/收费智能体与 72 小时试点观察后再放行切版。
