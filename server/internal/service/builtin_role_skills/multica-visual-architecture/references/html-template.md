# 单文件自包含 HTML 可视化模板

当 Mermaid 不足以表达多维对比、交互式节点检视或高信息密度方案总览时，输出一个 ```` ```html ```` 代码块。

## 沙箱约束（`HtmlPreviewBody`）

- 预览容器固定为 `srcDoc` + `sandbox="allow-scripts"`（无 `allow-same-origin`）。
- **零外部依赖**：全部 CSS 与 JS 内联在单个 HTML 文档中，不引用任何外部 CDN、字体或图片 URL。
- **不访问浏览器存储**：不调用 `localStorage`、`sessionStorage`、`document.cookie` 或同源 `fetch`。
- **适配明暗与视口**：默认使用清晰的高对比度配色，支持响应式布局，在 480px 高度预览框与全屏模式下均易于阅读；页面内目录跳转可直接使用 `#section-id` 锚点（预览器已内置锚点滚动支持）。

## 推荐骨架

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>方案可视化总览</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #ffffff;
      --surface: #f6f8fa;
      --border: #d0d7de;
      --text: #1f2328;
      --muted: #656d76;
      --accent: #0969da;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d1117;
        --surface: #161b22;
        --border: #30363d;
        --text: #e6edf3;
        --muted: #8b949e;
        --accent: #58a6ff;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px 14px;
    }
    .card h3 { margin: 0 0 6px; font-size: 14px; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 12px;
      border: 1px solid var(--border);
      color: var(--accent);
    }
    .muted { color: var(--muted); font-size: 13px; }
  </style>
</head>
<body>
  <h2 style="margin: 0 0 12px; font-size: 16px;">核心链路与数据节点总览</h2>
  <div class="grid">
    <section class="card">
      <span class="badge">入口层</span>
      <h3>handler/task.go</h3>
      <p class="muted">校验请求载荷，写入 tasks 表并触发调度事件。</p>
    </section>
    <section class="card">
      <span class="badge">执行层</span>
      <h3>daemon/prompt.go</h3>
      <p class="muted">组装系统简报、Skill 列表与任务上下文后拉起运行时。</p>
    </section>
  </div>
</body>
</html>
```

## 精简原则

- 仅当需要筛选、折叠、Tab 切换或节点高亮等交互时再写内联 `<script>`；纯静态结构优先用纯 CSS 实现。
- HTML 文本聚焦关键结论与数据节点，避免把整篇 Markdown 文档重复搬进 HTML。
