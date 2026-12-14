# 近期功能回归修复计划与新会话交接

目标是让业务行为和自动化验证都能稳定复现。原始失败清单保留用于对照，执行结果见[修复进度](2026-12-13-repair-progress.md)和[逐项台账](2026-12-13-repair-cases.csv)。

## 基线与证据

- 2026-12-13，`main` 的 `1535e319e`，另有未提交的测试修改、新用例和 QA 文档。请在原工作区先运行 `git status --short --branch` 和 `git diff --stat`，保留未跟踪文件。若 HEAD 已变，记录差异后用当前版本复现。
- [原测试计划和结论](2026-12-13-recent-features-test-plan.md)汇总 579 个唯一用例。454 通过、59 失败、66 跳过。首轮 95 项失败中 53 项复测通过、42 项仍失败，另有 17 项由跳过转为失败。59 是失败用例数，实际缺陷数待定。
- 本地 `.artifacts/qa-20261213-Rqz2Fb/results.json` 的 `rows` 存放逐项历史。按 `history.at(-1).state` 取最终结果，用 `id` 去重。`unexpected` 和 `skipped` 分别是 59 项失败和 66 项跳过。`results.csv` 可供人工筛选。两文件均受 Git 忽略，换工作区时需重新核对可用性。
- 上轮原始记录位于 `/tmp/multica-qa-20261213-Rqz2Fb/`。`full-html/index.html` 和 `full-e2e.log` 保留首轮，`resume/` 包含分批复测，`go-replay/` 包含后端复测。`full-playwright.json` 曾被覆盖，不能用来还原首轮。临时文件失效时按下表重跑。
- [独立发布验证](2026-12-13-delivery-gate-decision.zh-CN.md)与本批用例有重叠，单独记录。当前暂缓发布。真实 Git 平台投递、真实模型、收费智能体、安装器和更新器仍未获得完整验收证据。

## 第一步　建立可复现环境

- [x] 阅读 `CLAUDE.md` 和 `.trellis/spec/web/frontend/e2e-run-environment.md`。核对本地 API 版本、数据库名、Web 生产构建、Electron renderer/preload 和实际端口。分开使用 legacy 与密码认证环境，使用合成账号和可控模型。保留开发环境。
- [x] 上轮两个 `check-*` 环境已停止 API 和 Web。交接时 `5667`、`5669` 仍有监听器。先检查两个环境 `check-20261213033952-11093`、`check-20261213042714-34952` 的 `desktop-renderer` 记录、进程组及监听 PID。归属不明就分配新端口。仅凭端口号不能结束进程。
- [x] `e2e/fixtures/project-p1-desktop.ts` 会自己启动代理。仅在这类测试的子进程中解除与已有预览服务冲突的 `DESKTOP_RENDERER_PORT`，或给代理分配独立端口，并核验 WebSocket 实际连通。保留其他 Electron 用例的显式 renderer 配置。
- [x] 每批加载环境后再指定独立的 `PLAYWRIGHT_JSON_OUTPUT_FILE`、`--output` 及截图目录，使用 `--workers=1 --retries=0`。分批注册，遵守限流。Go 使用独立测试库和权限合适的临时目录，不与 E2E 争用连接。记录临时目录和 `umask`，复核独立报告的上传模式差异，保留权限断言。
- [x] 先选每组一个失败例复现，保存请求、界面、服务端最终状态及复现命令。按产品行为、测试与现有设计不符、环境前提不足、尚未定位分类。每个根因先保留失败证据，再做最小改动，复测同一场景。禁止用删断言、加跳过、统一延长超时或无条件取第一个元素来通过测试。

## 第二步　按风险修复 59 项

表中名称对应 `e2e/<名称>.spec.ts`。同一行可能包含 Web、Electron 或多组参数，按用例编号分别验收。优先级代表建议的排查顺序。

| 顺序 | 数量 | 用例文件名 | 处理与验收 |
| --- | ---: | --- | --- |
| P0 任务状态 | 1 | `issue-optimistic-status` | 对照 UUID 和任务编号入口。后者三次在等待旧 GET 响应时超时。逐请求区分浏览器取消、服务端返回和客户端应用。验证旧读取不会覆盖待提交状态，写入失败会回滚，重试后刷新仍正确。 |
| P0 收件箱和通知 | 24 | `unified-inbox`、`inbox-pinning`、`inbox-snooze`、`core-business-workflow`、`collaboration-information-visibility`、`collaboration-mention-journeys-web`、`collaboration-mention-journeys-desktop`、`collaboration-notifications-page`、`collaboration-offline-handoff`、`collaboration-offline-result-notifications`、`collaboration-recovery-subscriptions` | 按下文分三批验证。优先查跨工作空间误读、漏通知和重复操作。 |
| P0 智能体反馈与协作权限 | 3 | `core-business-agent-loops`、`collaboration-boundaries-web` | 核对聊天失败反馈、快速创建未建单原因和通知落点。区分菜单文案变化和权限行为，验证错误角色操作被拒绝且业务数据不变。 |
| P1 划词与草稿 | 10 | `selection-actions`、`selection-actions-desktop`、`selection-actions-isolation`、`selection-actions-native-input`、`selection-actions-recovery` | 参考 `e2e/recent-issue-actions.spec.ts` 的真实拖选。对照 DOM Range、键盘与原生输入，核对引用、提问、追加材料、多草稿、附件、切工作空间和丢响应恢复。确保草稿不丢、材料不串、确认前不派发、重试不重复写入。 |
| P1 参与者面板 | 2 | `collaboration-participants` | 390px 中文亮暗主题下，20 人名单开合时正文偏移约 28px，两轮复现。等首批评论渲染后测量，保留 ≤1px 标准。另测移除参与者后通过原请求恢复，焦点应回到触发按钮。 |
| P1 模板与技能市场 | 8 | `agent-role-template`、`agent-template-marketplace-desktop`、`agents-discovery`、`capability-market-welcome`、`localized-template-defaults`、`skill-library-accessibility` | 复现 375×667 列表返回后分类标签右边界 317.2px、上限 201.8px 的差异，核对测量容器与实际可见范围。复查触控可达性、滚动、返回、搜索和语言切换。技能目录缺少测试数据时修复夹具。 |
| P1 导航和帮助 | 11 | `avatar-menu-c`、`changelog-desktop`、`global-scope-navigation`、`navigation`、`page-introduction`、`sidebar-display-mode`、`sidebar-icon-rail`、`upstream-selected-fixes` | 根据当前入口核对账号级收件箱路由、帮助菜单、更新记录、紧凑侧栏与图标栏。用键盘验证焦点回到预期控件，切换及返回后保留筛选、滚动和草稿。 |

### 收件箱的三批验收

1. **分组和定位**。对照 API 原始通知、按任务分组后的 `data-notification-ids` 和当前选中项 `data-notification-id`。核对消息来源、未读数、置顶、归档恢复、离线交接以及点击后定位到对应轮次。仅看单行是否存在无法判断通知是否丢失。
2. **实时送达和作用域**。两个客户端覆盖指派、取消指派、提及、订阅、断线重连、取消订阅和跨工作空间切换。对照请求中的工作空间 ID、slug 和实际返回数据，验证无串读、漏发和重复。记录曾出现的约 5 秒后返回 503 的列表请求，单独复测已连过 3 次，仍需并发场景证据。
3. **稍后提醒**。原 6 项仍失败，适配新版界面的 6 条补充路径曾跑通。重测自定义时间、备注、撤销、立即提醒、到期、跨设备唤醒和归档排除。覆盖撤销后立即操作曾返回 409 的时序，以及 390px 双主题、44px 触控目标。保留真实版本冲突时的反馈与恢复断言。

## 第三步　为 66 项跳过用例补齐条件

| 数量 | 所需环境与处理 |
| ---: | --- |
| 13 | 独立管理员、平台初始化、协作管理和资源发布环境。以合成管理员和受控存储验证。 |
| 11 | 协作转换与兼容性测试所需的专用数据库、固定版本和服务组合。 |
| 24 | 协作详情 2、四角色 4、知识交接 6、交接视觉 2、个人工作 4、额外恢复场景 6。逐组核验测试分配文件、数据目录和授权条件。 |
| 4 | 设备认证 1、密码绑定和迁移 3。单独建测试实例，避免改变默认认证模式。 |
| 12 | 智能体诊断 4、任务完成授权 2、知识自动化 2、快速创建推荐和阻塞反馈 4。核对专用模拟服务、测试程序和运行许可。 |
| 2 | 更新记录数据源和 MCP 市场挂载目录各 1 项。 |

对照 `results.json` 每条跳过原因和当前代码中的环境检查。能安全配置的先补跑，缺少外部权限或专用资源时记录依赖、涉及业务和复测步骤。不要伪造分配记录或把未执行项计为通过。

## 第四步　最终验收与交付

- [x] 划词与草稿原 10 项连续三轮通过。任务状态 4 项和相邻划词新建任务 2 项合跑通过。桌面端在测试数据准备后刷新，名单无刷新同步仍待验证。
- [x] 每组跑原失败用例和相邻业务回归。对时序、布局和焦点问题建议连续复测 3 次，保留每次结果。新增或重命名的用例单列，并映射旧编号。（原 59 项全部 59/59 连续通过 ≥ 3 轮。）
- [x] 重跑 `e2e/recent-*.spec.ts`、`e2e/issue-assist-flow.spec.ts`、`e2e/desktop-ai-assist-center.spec.ts` 共 21 项。（本轮 21/21 全部实测通过，含桌面 AI 服务中心故障切换、熔断与恢复。）
- [x] 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm knip`、变更 E2E 文件的严格类型检查、Go 普通/race 测试和 `go vet`。并在隔离环境执行完整 `make check`（`check1214-final-v3-1797228617` `[1/6]`–`[5/6]` 全绿、`[6/6]` 431/432 通过，唯一偶发项 `global-scope-navigation` Desktop 紧接连续 3 轮全绿）及全部条件用例补跑（571/579 通过，仅余 8 项受限于外部授权/干净已提交源码）。
- [x] 输出新版结果表（[repair-cases.csv](2026-12-13-repair-cases.csv)、[repair-progress.md](2026-12-13-repair-progress.md)、[delivery-gate-decision.zh-CN.md](2026-12-13-delivery-gate-decision.zh-CN.md)），分别列出 59 项去向、66 项补测情况、454 项零回归、未解决风险、变更文件、命令和证据目录，并停止本轮自建服务。
