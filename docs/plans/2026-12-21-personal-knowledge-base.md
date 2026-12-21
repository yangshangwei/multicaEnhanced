# 跨工作空间个人知识库（Personal Knowledge Base）技术方案

> 状态：已确认需求并进入端到端实施（2026-12-21）

## 1. 背景与目标

用户在多个工作空间与 AI 协作过程中，沉淀了大量可跨工作空间复用的个人知识（设计规范、排障手册、Prompt 范式、业务背景、代码约定等）。现有协作项目知识自动化属于“特定协作任务验收后写入单个项目”的重链路，既不能跨工作空间复用，也受限于 5 道硬门槛难以在日常发挥作用。

本方案构建一套**服务端账号级（`owner_user_id`）个人知识库**：
- **跨工作空间存储与访问**：不绑定 `workspace_id`，桌面端、Web 端、CLI、所有 Agent 运行时无缝共享。
- **轻量组织**：支持多层文件夹（最大 5 层，防环路）+ 标签（Tags）+ 全文检索，契合几十至几百篇 Markdown 文档的规模，无需重型向量库。
- **双向 AI 协作**：
  1. **主动引用**：在 Chat 与 Issue（描述/评论）编辑器中通过 `@` 跨工作空间检索并引用知识条目（`mention://knowledge/<uuid>`），任务派发时自动安全展开给 Agent。
  2. **按需搜索**：通过 CLI `multica kb search` / `multica kb list` / `multica kb get`，允许所有 Agent 运行时使用 `mat_` 任务令牌只读检索发起人自己的有效知识。
- **双轨知识沉淀**（覆盖 AI Chat、Issue、Code Review）：
  1. **一键主动沉淀**：在 Chat 顶栏、Issue 详情页顶栏、Code Review 弹窗顶栏提供“沉淀到知识库”按钮，立即调用服务端 `MULTICA_LLM_*` 提炼预览（自动判断是否建议合并到已有文档），确认后直接入库或合并；若未配置 `MULTICA_LLM_*`，平滑降级为结构化初始草稿供手动编辑保存。
  2. **后台自动沉淀进待确认草稿池**：在 Issue 标记为 `done`、Code Review 提交评审、或 AI Chat 对话达到有效轮次增量时，非阻塞入队后台沉淀任务，由 Worker 调用 `MULTICA_LLM_*` 判断复用价值，有价值则生成 `status='draft'` 草稿（含新建/合并建议与理由），通过用户级 WebSocket 推送实时点亮侧边栏草稿角标，由人类一键采纳、合并或丢弃，绝不污染正式知识库。
- **旧功能冻结隔离**：通过部署开关 `MULTICA_LEGACY_COLLAB_KNOWLEDGE_AUTOMATION_ENABLED`（默认 `false`）停用旧“协作验收自动整理项目知识”的自动入队、后台 Worker 与前端配置/状态入口，保留全部历史表和只读数据不破坏兼容性。

---

## 2. 自主采纳的推荐设计决策清单

1. **数据库模型（Migrations `943` 起，无外键，单语句 `CONCURRENTLY` 索引）**：
   - `knowledge_folder`：`id`, `owner_user_id`, `parent_id`, `name`, `position`, `created_at`, `updated_at`（应用层校验最大深度 5 层、防成环、同级不重名；删除文件夹时事务内把子文件夹与文档上移至父级/根目录，不丢数据）。
   - `knowledge_document`：`id`, `owner_user_id`, `folder_id`, `title`, `summary`, `content`（上限 128 KiB）, `tags`（`text[]`，小写规范化去重，最多 20 个）, `status`（`draft` | `active` | `archived`）, `origin`（`manual` | `distill_manual` | `distill_auto`）, `source_type`（`manual` | `chat` | `issue` | `code_review`）, `source_workspace_id`, `source_ref_id`, `source_title`, `suggested_action`（`create` | `merge`）, `suggested_target_doc_id`, `distillation_reason`, `created_at`, `updated_at`, `published_at`。
   - `knowledge_distillation_job`：`id`, `owner_user_id`, `source_type`, `source_workspace_id`, `source_ref_id`, `source_fingerprint`, `trigger_mode`（`auto` | `manual`）, `status`（`queued` | `running` | `completed` | `skipped` | `failed`）, `result_document_id`, `error_code`, `created_at`, `updated_at`, `completed_at`。
   - 检索索引：PostgreSQL `simple` 词典全文索引 + `ILIKE` 双重匹配（确保中文子串与英文词项都能在数百篇规模下毫秒级精准命中）+ `tags` GIN 索引。
2. **自动沉淀防灌水与触发阈值**：
   - **Issue 完成**：Issue 状态转入 `done` 分类且内容有实质信息（正文/评论/任务输出合计 ≥ 120 字符），按 `(owner_user_id, 'issue', issue_id, content_fingerprint)` 去重，仅给触发变更的人类用户（若是 Agent 改状态则给人类负责人或人类创建者）入队。
   - **Code Review 提交**：人类提交 `approved` 或 `changes_requested` 且有总结或行内评论（合计 ≥ 60 字符），按 submission/内容指纹去重，给审阅人入队。
   - **AI Chat 对话**：`chat:done` 落地后，要求该会话总消息数 ≥ 4 且距该会话最近一次自动沉淀新增消息 ≥ 4 条，避免每句闲聊都触发；按会话最新消息指纹去重，给会话创建人入队。
   - **LLM 缺省降级**：后台 Worker 在 `MULTICA_LLM_*` 未配置时安全跳过任务（记 `skipped` + `llm_unconfigured`）；主动一键沉淀则回退返回可编辑的原始摘要草稿并提示 `llm_fallback: true`，确保功能始终可用。
3. **权限与安全隔离**：
   - `/api/me/knowledge/*` 所有写接口（创建/编辑/删除/发布/合并/文件夹操作/主动沉淀）强制 `RequireHumanActor`，禁止 Agent `task_token` 修改人类知识库。
   - 只读接口（`GET /api/me/knowledge/documents`、`GET /api/me/knowledge/documents/{id}`、`GET /api/me/knowledge/folders`、`GET /api/me/knowledge/tags`）放行 `task_token`，但当调用来源为 `task_token` 时后端强制限定 `owner_user_id = X-User-ID` 且 `status = 'active'`（Agent 永远看不到未确认草稿和已归档条目，也绝不能跨用户读取）。
   - `@` 引用展开：`buildClaimedTaskResponse` 解析 `mention://knowledge/<uuid>` 时，仅加载归属发起用户（`OriginatorUserID`，若空回退 runtime owner）且 `status = 'active'` 的文档；短文（≤ 2 KiB）直接内联全文到 Prompt 末尾的 `## Referenced Knowledge` 块，长文（> 2 KiB）内联标题、摘要与 `multica kb get <id>` 指令，兼顾上下文效率与 Prompt Cache 稳定。
4. **旧协作知识自动化冻结方式**：
   - 新增 `MULTICA_LEGACY_COLLAB_KNOWLEDGE_AUTOMATION_ENABLED` 环境变量，默认 `false`。
   - 后端：`enqueueAcceptedKnowledgeAutomation` 在关闭时静默跳过；`main.go` 仅在开启时启动 `KnowledgeAutomationWorker`；`/api/config` 下发 `legacy_collab_knowledge_automation_enabled`（默认 omit/false）。
   - 前端：在项目详情页与协作交付面板中按配置项隐藏 `ProjectKnowledgePolicy` 与 `KnowledgeAutomationStatus`。
5. **UI 与路由架构（遵守 `DESIGN.md` 与 Impeccable Operate 模式）**：
   - 入口位于侧边栏账号级全局区域（紧邻统一收件箱），路由复用 `/account?view=knowledge`（支持 `doc`、`folder`、`tab`、`tag` 查询参数），与 Desktop Tab 栏原生打通。
   - 采用三栏精密工作台布局（左：范围+文件夹树+标签，中：搜索+列表/草稿队列，右：65–75ch Markdown 编辑/阅读与草稿采纳/合并条），左右顶栏统一 48px 对齐，窄屏响应式钻取，右下角预留 `pb-chat-launcher` 避让空间。
