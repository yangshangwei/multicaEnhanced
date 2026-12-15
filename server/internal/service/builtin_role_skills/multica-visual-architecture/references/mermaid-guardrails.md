# Mermaid 语法防错与正反例

Multica 桌面端与 Web 端渲染器（`MermaidDiagram`）固定启用：
- `htmlLabels: false`（强制 SVG `<text>` 渲染，确保 PNG 导出可用）
- `securityLevel: "strict"`
- `suppressErrorRendering: true`（语法错误将直接进入错误占位态）

## 必守红线

1. **特殊字符一律双引号包裹**：节点或边标签含 `()`、`[]`、`{}`、`:`、`/`、`<`、`>`、引号或中文括号时，统一使用双引号。
2. **禁止在节点中使用 HTML 标签**：在 `htmlLabels: false` 下，`<br/>`、`<b>`、`<span>` 会被原样渲染成乱码文本或破坏布局；需要简洁表达时缩短标签，或用空格/斜杠分隔。
3. **仅使用稳定受支持的图型**：`flowchart LR` / `TD`、`sequenceDiagram`、`stateDiagram-v2`、`erDiagram`。
4. **避免裸关键字冲突**：节点 ID 使用简短英文标识符（如 `api`、`worker`、`db`），避免使用 `end`、`subgraph`、`style` 等保留字作为节点 ID。
5. **不做点击交互**：`strict` 模式下 `click` 指令无效，勿写。

## 正反例对照

### Flowchart（跨模块与关键数据节点）

错误写法（裸括号 + HTML 标签 + 保留字 ID）：
```mermaid
flowchart LR
  end[处理模块(v2)<br/>校验数据] --> B[数据库:写入]
```

正确写法（英文 ID + 双引号标签 + 边上载荷）：
```mermaid
flowchart LR
  req["handler/task.go: CreateTask"] -->|"TaskInput (wsId, agentId)"| svc["service/task.go: Enqueue"]
  svc -->|"status=queued"| db[("PostgreSQL: tasks")]
  svc -->|"WS: task.created"| daemon["daemon/runner.go: ClaimTask"]
```

### SequenceDiagram（跨进程异步时序）

正确写法（参与者锚定真实组件 + 标明关键载荷与状态）：
```mermaid
sequenceDiagram
  participant UI as "views/issue-page"
  participant API as "handler/comment.go"
  participant Daemon as "daemon/prompt.go"
  UI->>API: POST /comments (body, mentions)
  API-->>UI: 201 Created (commentId)
  API->>Daemon: WS wakeup (taskId, triggerCommentId)
  Daemon->>Daemon: BuildPrompt(task, provider)
```

### StateDiagram-v2（核心状态流转）

正确写法（真实状态值 + 转换条件）：
```mermaid
stateDiagram-v2
  [*] --> queued: Enqueue
  queued --> running: ClaimTask (daemon lease)
  running --> done: Exit 0 + final reply
  running --> failed: Timeout / non-zero exit
  failed --> queued: Manual retry
```
