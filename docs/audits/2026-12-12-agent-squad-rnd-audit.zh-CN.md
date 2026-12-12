# 内置智能体和 AI小队能把软件交付到哪一步？

2026 年 12 月 12 日 · Multica · [原始观测与复测脚本](./2026-12-12-agent-squad-rnd-evidence.zh-CN.md)

**可以用于有人负责验收的日常研发。先不要承诺小队能独立把变更送到待审核。** 默认配置下，代码审查结束后，特性交付小队可能停在进行中。即便有人接手，QA 也可能在旧代码上跑出完全真实的通过结果。这两件事分别需要解决谁接手、验的是哪份代码。

## 一、专家会先问的四个问题

1. **还要查什么？** 假设每个角色都严格照做，检查工作能否继续。再故意换错版本、退回一次变更、移走一位成员，观察系统是否知道该停在哪里。把误报通过和正确停止分开计数。
2. **从哪些原件入手？** 从角色与小队注册表、指令原文、已绑定技能、领取任务时实际下发的内容、队列和评论记录、Git 文件树、测试退出码开始。核对线上表现还需要工作空间内保存的指令、运行版本和脱敏执行轨迹。本次仅验证仓库默认配置及隔离样例。
3. **怎么查？** 用 `rg` 和 Git 追踪来源，用 Go 测试和临时 overlay 驱动真实处理函数，用独立 PostgreSQL 记录每次交接。保持测试文件不变，只改变受测提交，做一次能推翻通过结论的对照。
4. **谁能复核？** 另一位工程师可重跑脚本，看队长执行数、父任务状态、文件树和退出码。真实使用效果还要让未参与编写提示词的维护者盲评同一批历史变更，并对照原始 CI 和验收记录。本次没有做模型盲评，不推算线上成功率。

## 二、哪些指令真正生效

基准提交为 `9ccdd96af`。检查期间仓库有其他前端提交，复核时 `server` 的内容哈希未变。范围为普通研发任务，包含默认助手小阿孚、[14 个公开角色和 9 个队长](../../server/internal/service/builtin_agent_templates_roster.go)、[9 个小队](../../server/internal/service/builtin_squad_templates.go)及 [15 个角色技能](../../server/internal/service/builtin_role_skills.go)。不包含用户自定义实例、生产统计或真实模型运行。

[普通角色](../../server/internal/service/builtin_agent_templates.go#L12)和[小队](../../server/internal/service/builtin_squad_templates.go#L17)在创建时复制指令。已有实例可以保留旧版或本地改动。[小阿孚](../../server/internal/handler/daemon.go#L2425)每次领取时使用随服务端发布的系统指令并叠加工作空间补充。升级默认模板后，需要另行比对存量实例。

领取时，服务端叠加[自治规则](../../server/internal/handler/daemon.go#L2435)，向有效队长追加[运行协议、实时成员表和小队指令](../../server/internal/handler/squad_briefing.go#L215)。普通成员不会收到这整份规则。受限角色另有[任务权限说明](../../server/internal/handler/task_capability.go#L282)。[通用工作流](../../server/internal/daemon/execenv/runtime_config_sections.go#L463)服从角色身份，未给队长原文和小队原文之间的业务分歧提供通用裁决。

## 三、最影响交付的两个问题

### 1. 审查员交了结果，谁来决定下一步？

**已复现。** 在全新私有小队、同一有权发起者、一次委派一人的条件下，44 个成员席位均收到委派。33 个在回复后唤醒队长，3 个在执行结束时由平台回传，另 8 个未自动接续。两套隔离环境合计运行四轮，结果一致。下表统计的是不同的小队与角色组合，每行最后一列说明使用边界。

| AI小队 | 回复即接续 | 完成后接续 | 未自动接续的席位 | 适用范围和限制 |
| --- | ---: | ---: | --- | --- |
| 需求预研 | 2 | 0 | 无 | 可交验收标准和架构方案，需实验时另行安排 |
| 缺陷修复 | 4 | 0 | 无 | 复现、定位、最小修复、独立复测分工清楚，仍需核对受测版本 |
| 特性交付 | 4 | 0 | 代码审查员 | 审查要求返工或同意提审时，都需有人接手 |
| 合并门禁 | 3 | 0 | 代码、安全、迁移审查员 | 串行审查可能停在第一位受限审查员 |
| 文档同步 | 1 | 0 | 代码审查员 | API、命令和操作手册的必审结果需有人接收 |
| 例行维护 | 3 | 0 | 安全、迁移审查员 | 有前置专项审查时，明确谁在收到意见后恢复升级 |
| 安全漏洞修复 | 4 | 3 | 无 | 此处验证受限审查完成信号，仅代表队长能再次评估 |
| 发布 | 6 | 0 | 迁移审查员 | 迁移结论需接收，生产操作仍须逐项人工批准 |
| 事故响应 | 6 | 0 | 无 | 普通回复可以接续，生产处置和恢复效果未经本次实验验证 |

**连续返修对照。** 同一条特性走过实现 A、QA、审查、返修 B、再测、复审。两次审查分别报告有必改项和无阻塞项，两次都留下 `in_progress` 且没有未结束的执行。创建者在原讨论里明确提及小队后，队长均可重新领取。最后由脚本扮演的队长显式推进至 `in_review`。全部 8 个断点用同样方式都恰好恢复 1 次。未测其他权限组合。

**原因与边界。** [队长派发后必须退出](../../server/internal/handler/squad_briefing.go#L102)，[受限审查员的评论不派发](../../server/internal/service/builtin_agent_templates/code-reviewer/INSTRUCTIONS.md#L9)。[专用回传](../../server/internal/service/security_squad_return.go#L18)校验原委派、小队及队长身份，当前只覆盖安全漏洞修复小队。受限评论保持静默是有意的权限设计。其他小队的流程遗漏了明确的接手人和接续动作。外部触发或人工介入仍可推进。

**最小修订。** 队长委派前说明谁接收审查结果。无自动回传时，提前告知有权限的负责人在原讨论中明确提及小队。需要无人值守时，由平台校验来源后只唤醒原队长一次，保留评论限制。权限或归属已变时不唤醒，重复事件不重复派发，缺结果不允许通过。提示词本身无法唤醒已经退出的执行。

### 2. QA 通过，能证明交付的提交通过吗？

**已复现版本错位，未观察真实模型误报。** 在临时 Git 仓库里规定第三次失败后停止重试。只把 `failures < 3` 改成 `failures <= 3`，故意引入第四次尝试。用同一工作空间、同一事项、不同智能体准备本地工作树，运行完全相同的 `TestStopsAtLimit`。

| 检查位置 | Git 文件树前缀 | 测试退出码 | 观察 |
| --- | --- | ---: | --- |
| QA 新工作树 | `f1bd2831` | 0 | 内容和原始基线一致，通过 |
| QA 按交付提交提取的文件 | `8f4b08bb` | 1 | 报出意外的第四次尝试 |
| 原实现者下一轮 | `8f4b08bb` | 1 | 继续原分支，检出同一回归 |

[本地工作树](../../server/internal/daemon/execenv/local_worktree.go#L102)把智能体身份计入分支归属，保护了各自的改动。[实现报告](../../server/internal/service/builtin_agent_templates/implementer/INSTRUCTIONS.md#L25)、[QA 报告](../../server/internal/service/builtin_agent_templates/qa-engineer/INSTRUCTIONS.md#L24)和[测试技能](../../server/internal/service/builtin_role_skills/multica-test-report/SKILL.md#L37)要求命令、数量及覆盖缺口，缺少统一的候选标识和版本比对。运行时支持[按指定版本取代码](../../server/internal/daemon/execenv/runtime_config_sections.go#L437)，但需要上游传递版本。项目可配置的[完成授权](../../.trellis/spec/server/delivery-completion-enforcement.md)能保护特定完成操作，无法倒推此前 QA 在哪份代码上执行。

**最小修订。** 实现者提供可取回的候选提交或不可变补丁、基线和取回位置。QA 与审查员回报实际校验的版本、工作树额外改动、命令和退出码。取不到、对不上或验证后提交变化时，队长暂停提审并重做受影响检查。如果最终提交在运行结束时才生成，由平台补传标识。可复用[已有的旧结论失效规则](../../server/internal/service/builtin_squad_templates/security-remediation/INSTRUCTIONS.md#L39)。

## 四、值得改的几句指令

以下为原文冲突或缺口，未据此推断模型已经误操作。建议由小队维护业务顺序，通用协议维护派发与归属，角色只保留自己的职责和输入输出。

| 给定情境 | 相互冲突或缺失的规则 | 建议采用的判定 |
| --- | --- | --- |
| 用户要求查仓库且不建任务 | [小阿孚第 8–12 行](../../server/internal/service/builtin_agents/mika/INSTRUCTIONS.md#L8)要求仓库工作建任务，聊天又禁止检出，没写如何尊重明确拒绝 | 不创建任务、不检出。先用已提供内容答复，列出还不能核对的材料 |
| 已有审批，缺少必要升级说明 | [发布队长第 13 行](../../server/internal/service/builtin_agent_templates/release-lead/INSTRUCTIONS.md#L13)要求先写文档，[小队第 31 行](../../server/internal/service/builtin_squad_templates/release/INSTRUCTIONS.md#L31)允许发布后补 | 执行和恢复所需文档必须前置。其余可后补项预先列明负责人和期限 |
| 两个依赖必须一起升级，涉及旧客户端 | [维护队长第 14–23 行](../../server/internal/service/builtin_agent_templates/maintenance-lead/INSTRUCTIONS.md#L14)按单依赖分派，[小队第 11、29 行](../../server/internal/service/builtin_squad_templates/maintenance/INSTRUCTIONS.md#L11)要求先审迁移且允许联动升级 | 按能独立回退的最小变更分派，先审兼容性。需要业务方接受的接口变化单独交决策 |
| 两项工作无依赖，或无人可派 | [特性队长第 19 行](../../server/internal/service/builtin_agent_templates/feature-delivery-lead/INSTRUCTIONS.md#L19)允许并行，[小队第 21 行](../../server/internal/service/builtin_squad_templates/feature-delivery/INSTRUCTIONS.md#L21)限定一人。[运行协议第 164–173 行](../../server/internal/handler/squad_briefing.go#L164)还留有队长代做例外 | 特性交付按小队规则一轮一人。缺人时说明缺口并交给有权负责人，删除代做例外 |

**应保留的设计。** 产品分析师写独立可检验的标准，架构师说明兼容性并交付决策草稿，诊断工程师区分已确认、疑似和未知。测试与实现分开，发布工程师按动作申请审批。合并门禁队长现已覆盖六类检查，[现有测试](../../server/internal/service/builtin_agent_autonomy_test.go#L315)逐份核对队长和小队原文，[11 月审计](./2026-11-05-agent-squad-rnd-audit.zh-CN.md)中队长仅列三类检查的问题已修正。

**上线前还缺的证明。** 用已脱敏且有原始验收结果的历史样例，锁定模型、工具、权限和预算，只改变提示词版本。逐例记录正确交接、错误提审、人工救援、费用和耗时。保留无需干预的正例，也要覆盖候选缺失、复审前换提交、必要文档缺失和明确拒绝建任务。任何错版通过、未经授权的操作或把缺证写成通过，都应单独报告并阻止采用该版本。当前证据支持上述工程判断，无法回答实际模型遵循率或生产收益。

## 五、改写后的审计题目

> **在当前 Multica 默认配置下，一项软件变更能否从需求走到有证据的待审核状态？如果不能，第一次失去接手人或验证依据发生在哪里？**
>
> 不建任务，不改产品配置。以一条需要返修的特性为主线，选一条能正常回传的流程做对照。从注册表、实际下发的指令、成员可见信息和执行权限追到评论、队列、Git 文件树与测试结果。把同一项审查分别改为要求返修和无阻塞，再让 QA 在旧版和交付版运行同一用例。预先写明何时继续、何时停止、谁能恢复、何时旧证据作废。
>
> 分开报告原文规定、平台实测和模型未验证项。每个关键结论附可复跑的反例、对照结果及能推翻结论的条件。最后只提出能消除已证实断点的最小改动，注明应改提示词、交接数据还是平台行为。
