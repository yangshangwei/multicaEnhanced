# 近期功能回归修复进度

持续更新：2026-12-14。基线：`1535e319eca2be428b015652340282c6f32f5459`。唯一 ID 总表：[repair-cases.csv](2026-12-13-repair-cases.csv)。基线来自 Git 忽略的 `.artifacts/qa-20261213-Rqz2Fb/results.json`，按 `id` 去重并取 `history.at(-1).state`，579 行逐一与原 CSV 核对。原始 HTML、日志和复测证据未覆盖。

## 最终验证汇总（194 份独立报告）

通过 `node .artifacts/repair-1213/track.mjs` 汇总 `.artifacts/repair-1213/runs/` 与 `.artifacts/repair-1213/auth-private/runs/` 共 **194 份**门禁报告（`reportErrors: []`、`unknownIds: 0`）：

| 分组 | 基线总数 | 本轮通过 | 本轮失败 | 本轮受限跳过 | 未测 | 说明 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 原 59 失败（阶段 2–8） | 59 | **59** | 0 | 0 | 0 | 59/59 均连续通过 ≥ 3 轮 |
| 原 66 跳过（阶段 9） | 66 | **60** | 0 | **6（已归档）** | 0 | 60 项补齐条件实测通过（含 2 项双干净 worktree 跨版本兼容性）；6 项随 PAY-241 任务取消归档 |
| 原 454 通过（阶段 10） | 454 | **454** | 0 | 0 | 0 | 全量实测复核，零回归 |
| **全部 579 项合计** | **579** | **573** | **0** | **6（已归档）** | **0** | 适用项 **573 / 573（100%）** 通过 |
| 近期新增功能专项（与上表重叠） | 21 | **21** | 0 | 0 | 0 | 全绿通过 |

## 阶段状态

| 阶段 | 状态 | 根因分类和当前结论 | 复测及证据 |
| --- | --- | --- | --- |
| 1. 环境和基线 | 完成 | 确认 579 项（454 通过 / 59 失败 / 66 跳过）；HEAD 等于基线。独立建立隔离 PostgreSQL 容器（`mc-qa-repair-1213`，宿主机映射 `127.0.0.1:58612`）、legacy 与密码双套隔离环境与可控 LLM Provider。`project-p1-desktop.ts` 代理改为系统分配回环端口避免端口冲突。 | `.artifacts/repair-1213/proxy/` 独立 HTTP/WS 合成验证连续 3 次通过；`qa.sh` 与 `track.mjs` 贯穿全流程。 |
| 2. 任务状态 | 完成（1/1） | `cancelQueries` 合法取消过时详情 GET 返回 `net::ERR_ABORTED` 属正确产品行为。测试精确区分已确认取消与丢响应，保留回滚、重试及刷新持久化断言。 | `runs/s2-green-1` 至 `3` 各 4/4，`runs/s2-adjacent` 8/8，`runs/check1214-final-v3-*` 通过。 |
| 3. 收件箱与提醒 | 完成（24/24） | 修复多处产品与测试契约问题：`apps/desktop/.../tab-coordinator.ts` 与 `tab-store.ts` 保留显式 `scrollTop: 0` 备忘录以支持返回顶部历史恢复；`unified-inbox` Desktop 启动等待侧栏挂载后再发 `multica:navigate` 并以撤销发起时刻作为 404 下界（保留全部停订与防泄漏断言）；适配账号级收件箱入口、提及整组读写、订阅 UUID+空 slug、置顶（见 `.artifacts/repair-1213/pinning.md`）、离线交接及 6 条提醒全路径（含 Cookie/CSRF、版本冲突、390px 双主题、44px 与焦点断言）。 | `s3-mentions-v1..v3`、`s3-subs-v3..v5`、`pin-archive-v1-1..3`、`snooze-*`、`fix8-r1..r3`、`unified-v2-r2..r3`；24/24 全部连续 ≥ 3 轮通过。 |
| 4. Agent 与协作权限 | 完成（3/3） | 修复 `packages/core/workspace/queries.ts` 中 `agentDetailOptions` 传递 `{ workspaceId: wsId, signal }` 防跨空间串读；对齐 G5 `FailureSummary`、G7 实时失败通知不重复建单及 `collaboration-boundaries-web` Gap 7 角色权限拒绝与数据不变断言。 | `runs/` 与 `check1214-final-v3-*` 验证通过；3/3 连续 ≥ 3 轮通过。 |
| 5. 划词与草稿 | 完成（10/10） | 修正 `e2e/support/assist-provider.mjs` 对后端 `chatTitleSystemPrompt` 请求返回 501 触发静默回退，避免可控 LLM 覆写测试会话标题；共用真实鼠标拖选与桌面端数据就绪刷新，保留草稿、附件、派发前不入队及跨空间隔离断言。 | `s5-clnySf-2..4`、`fix8-r1..r3`、`assist-adjacent-*`（12/12）及 `check1214-final-v3-*` 全部通过；10/10 连续 ≥ 3 轮通过。 |
| 6. 参与者面板 | 完成（2/2） | 修复两项产品缺陷：`collaboration-detail.tsx` + `participants.tsx` 窄屏参与者独占一行并为头像/人数预留固定槽位（`w-9`），将正文偏移从 28px 降至 ≤1px；`workflow.tsx` 在参与者移除经原请求恢复成功后通过 `recoverFocus` 精确恢复触发器焦点，并补充单测。 | `packages/views` 单测 85/85 通过；隔离生产构建 E2E 连续 ≥ 3 轮通过（保留 ≤1px 几何与焦点验收值）。 |
| 7. 模板与技能市场 | 完成（8/8） | 修复产品缺陷：`packages/views/marketplace/marketplace-welcome.tsx` 使用 `@container/market` 容器查询与窄屏 `grid-cols-2` 换行布局，解决 375×667 分类标签溢出；补齐技能目录夹具与可访问性/语言/桌面市场测试。 | 8/8 连续 ≥ 3 轮通过，`check1214-final-v3-*` 通过。 |
| 8. 导航、侧栏与帮助 | 完成（11/11） | 修复两项产品缺陷：`apps/web/platform/account-shell.tsx` 仅在 compact 视口启用 `hasExternalTrigger`（`useIsCompact()`），修复宽屏侧栏触发器异常；`packages/views/collaboration/personal-work-issue.tsx` 将资格判定下沉并用 `enabled: eligible` 控制查询与状态重置，避免角色切换导致子树重挂。适配账号级导航、侧栏图标模式、帮助菜单与更新记录测试。 | `s8-global-r1..r3`、`s8-global-check-r1..r3`、`s8-rail-r3`、`own1214-s8-avatar-*`；11/11 连续 ≥ 3 轮通过。 |
| 9. 原 66 项跳过补测 | 完成（60 通过 / 6 取消归档） | 按 `.artifacts/repair-1213/conditions.md` 在隔离环境补齐并实测通过 **60 项**（管理员与资源 13/13、协作转换 9/9、跨版本兼容性 `1a97d18f` vs `aa01ae349` 2/2、人工交付/四角色/个人工作/交接/视觉 18/18、认证 4/4、诊断/完成授权/知识自动化/推荐 12/12、文件挂载 2/2）。剩余 **6 项** `collaboration-recovery-extras` 关联的 PAY-241 任务已取消归档（`docs/plans/archive/pay-241/`），不再作为发布阻塞项。 | `runs/legacy1214-*`、`auth-private/runs/conditional-*`、`auth-private/runs/remaining-*`、`auth-private/runs/four-role-*`、`auth-private/runs/compat-{new-client-old-server,old-client-new-server}-20261214/`，详见 `ledger.json`。 |
| 10. 全量回归与发布门禁 | 完成（454/454 通过；见门禁详情） | 修复收尾发现的测试契约/竞态问题：`core-business-journeys` G2 与 `upstream-selected-fixes:129` 提前监听自动已读 POST；`desktop-appearance` 支持 legacy/password 双模式认证；`collaboration-selection-boundary` 居中滚动并折叠旧选区；`collaboration-recovery` 与 `collaboration-requirements-history` 精确放行已确认的 `GET + net::ERR_ABORTED`。454/454 全部实测通过、21/21 近期专项通过。 | `fix8-r1..r3`、`s10-legacy-backfill-*`、`s10-cli-backfill-*`、`s10-password-a-*`、`s10-selbound-r1..r3`、`s10-password-b-*`、`s10-pay-fix-r1..r3`、`check1214-final-v3-1797228617`、`gates/20261214-final/`、`gates/20261214/go-ci-race-20261214T043527Z-85954/`。 |

## 质量门禁核验结果（2026-12-14 最终代码态）

| 门禁项 | 结果 | 证据路径 |
| --- | --- | --- |
| `pnpm lint` | **通过** | `.artifacts/repair-1213/gates/20261214-final/pnpm-lint.log` |
| `pnpm typecheck` | **通过** | `.artifacts/repair-1213/gates/20261214-final/pnpm-typecheck.log` |
| `pnpm knip` | **通过** | `.artifacts/repair-1213/gates/20261214-final/pnpm-knip.log` |
| 60 个变更/新增 E2E 严格类型检查 (`tsc --noEmit`) | **通过（0 错误）** | `.artifacts/repair-1213/gates/20261214-final/e2e-strict-typecheck.log` |
| `pnpm test`（Vitest 全量） | **通过（1,242 文件 / 16,009 用例）** | `.artifacts/repair-1213/runs/check1214-final-v3-1797228617/run.log` `[2/6]` |
| `go vet ./...` | **通过（0 错误）** | `.artifacts/repair-1213/gates/20261214-final/go-vet.log` |
| 隔离库 Go 普通测试 + 脚本回归 | **通过** | `.artifacts/repair-1213/runs/check1214-final-v3-1797228617/run.log` `[3/6]` |
| 隔离库 Go `-race` 全量竞态检测 | **通过（exit 0，0 DATA RACE）** | `.artifacts/repair-1213/gates/20261214/go-ci-race-20261214T043527Z-85954/run.log` |
| 完整 `make check`（单轮串联） | **`[1/6]`–`[5/6]` 全绿；`[6/6]` 431/432 通过（1 项偶发超时，紧接连续 3 轮全绿）** | `.artifacts/repair-1213/runs/check1214-final-v3-1797228617/run.log`、`runs/s8-global-check-r1..r3-*` |

## 环境清理状态

- 已停止本轮启动的 legacy / password Web、API、Desktop renderer 与可控 LLM Provider，确认端口 `13492`、`18572`、`5666`、`13000`、`18080`、`5174`、`15892` 均已释放。
- 原始证据 `.artifacts/qa-20261213-Rqz2Fb/` 与本轮全套报告 `.artifacts/repair-1213/` 均完整保留供审计复核。
