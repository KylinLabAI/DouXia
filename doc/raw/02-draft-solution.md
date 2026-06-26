# 豆匣 (DouXia) — High-Level 方案

## 应用名称

**豆匣 (DouXia)** — 豆包里的对话，收进豆匣里整理。

## 应用形态

Electron 桌面应用，内嵌豆包网页 + 本地管理界面 + 本地数据库，一个应用全搞定。

## 架构总览

```mermaid
flowchart LR
  main["Main Process<br/>Node.js 主进程"]
  main --> webview["BrowserView<br/>内嵌豆包网页"]
  main --> db["better-sqlite3<br/>本地数据库"]
  main --> ai["AI 引擎<br/>豆包API / Qwen API<br/>用户可选"]
  main --> ui["Renderer<br/>Vue 3 管理界面"]
  webview -->|"preload 注入采集脚本"| main
  ui -->|"IPC 通信"| main
```

## 双视图窗口布局

```
┌─────────────────────────────────────────────────┐
│  豆匣 (DouXia)                          _ □ ✕   │
├────────┬────────────────────────────────────────┤
│        │                                        │
│  侧边栏  │   ┌─ 标签页 ──────────────────────┐   │
│        │   │  [豆包对话]  [知识管理]  [设置]  │   │
│ 📂 全部  │   ├────────────────────────────────┤   │
│ 🏷 标签  │   │                                │   │
│ 📦 归档  │   │   豆包网页 / 管理界面           │   │
│ 🗑 回收站 │   │   (根据标签页切换)              │   │
│        │   │                                │   │
│        │   └────────────────────────────────┘   │
└────────┴────────────────────────────────────────┘
```

- **豆包对话**标签：BrowserView 加载 doubao.com，正常使用豆包，后台自动采集
- **知识管理**标签：Vue 3 渲染的管理界面，批量操作/搜索/导出
- **设置**标签：配置 AI 引擎（豆包 API / Qwen API）、数据路径、同步策略等

## 四大功能模块

### 模块 1 — 采集层（Preload 脚本注入）

**原理**：Electron 的 BrowserView 加载豆包网页，通过 preload 脚本和 webRequest API 拦截数据。

**两种采集策略**：

| 策略 | 方式 | 优点 | 缺点 |
|------|------|------|------|
| 网络拦截 | webRequest + DevTools Protocol 拦截 API 响应 | 数据最干净（JSON） | 需要逆向 API 格式 |
| DOM 监听 | preload 注入 MutationObserver 监听页面变化 | 不依赖 API 格式 | 受页面结构变化影响 |

**推荐**：优先使用网络拦截，DOM 监听作为降级方案。

**数据流**：

```
采集：豆包网页 → preload 脚本拦截 fetch/XHR → IPC → Main Process → SQLite
删除：管理界面 → IPC → Main Process → BrowserView executeJavaScript → 模拟豆包页面删除
```

**关键实现**：

```typescript
// preload/doubao-capture.ts — 拦截 fetch 获取 API 响应
const originalFetch = window.fetch;
window.fetch = async (...args) => {
  const response = await originalFetch(...args);
  const url = typeof args[0] === 'string' ? args[0] : args[0].url;
  if (url.includes('/api/chat')) {
    const data = await response.clone().json();
    ipcRenderer.send('doubao:conversation-captured', data);
  }
  return response;
};
```

### 模块 2 — 管理层（批量操作引擎）

**功能矩阵**：

| 功能 | 实现方式 |
|------|---------|
| 筛选 | SQLite WHERE 条件 + FTS5 全文搜索 |
| 批量选择 | 前端 checkbox + 全选/反选/条件选 |
| 批量删除（本地） | SQLite 软删除（status='deleted'） |
| 批量删除（同步豆包端） | 通过 BrowserView executeJavaScript 模拟豆包页面删除操作 |
| 批量标记 | UPDATE tags 批量写入 |
| 智能清理建议 | AI 分析 → 标记低质量对话 → 用户确认后删除 |
| 归档 | status='archived'，主视图不显示但可搜索 |

### 模块 3 — 组织层（知识体系构建）

| 功能 | 实现 |
|------|------|
| 手动打标签 | 标签表 + 多对多关联 |
| 全文搜索 | SQLite FTS5 虚拟表 |
| AI 自动分类 | 调用豆包 API / Qwen API，分析对话内容生成标签 |
| 主题聚合 | AI 分析语义相似度，将相关对话归为同一主题 |
| 知识提炼 | AI 从多个对话中提取关键信息，生成 Markdown 笔记 |

### 模块 4 — 引用层（对话快照与链接）

| 功能 | 实现 |
|------|------|
| 本地链接 | `doujia://chat/{id}` 协议，注册为系统协议处理器 |
| Markdown 导出 | 将对话渲染为 Markdown 格式文件 |
| HTML/PDF 导出 | Electron 的 `webContents.printToPDF()` |
| 引用片段 | 生成带摘要的引用块，可粘贴到其他笔记 |
| 分享链接 | 可选启动本地 HTTP 服务器 |

## 技术栈

| 层 | 技术 | 版本 | 说明 |
|----|------|------|------|
| 桌面框架 | Electron | 33+ | 内嵌浏览器 + Node.js |
| 构建工具 | electron-vite | latest | Electron + Vite 集成 |
| 前端框架 | Vue 3 | 3.5+ | Composition API |
| UI 组件库 | Element Plus | latest | 表格/批量操作组件成熟 |
| 数据库 | better-sqlite3 | latest | 同步 API，FTS5 全文搜索 |
| AI 引擎 | 豆包 API / Qwen API | — | 分类/摘要/清理建议，用户在设置中选择 |
| 打包分发 | electron-builder | latest | 生成 .exe / .dmg |

## 项目结构

```
demos/DouJia/
├── doc/                         # 文档
│   └── raw/                     # 原始草稿
├── doujia-app/                  # 应用代码
│   ├── package.json
│   ├── electron.vite.config.ts
│   ├── electron-builder.yml
│   ├── src/
│   │   ├── main/                # Electron 主进程
│   │   │   ├── index.ts         # 应用入口，窗口管理
│   │   │   ├── ipc.ts           # IPC 处理器注册
│   │   │   ├── database.ts      # SQLite 数据层
│   │   │   └── ai-engine.ts     # AI 分类/摘要引擎
│   │   ├── preload/             # 预加载脚本
│   │   │   ├── index.ts         # 管理界面 preload
│   │   │   └── doubao-capture.ts  # 豆包页面采集脚本
│   │   └── renderer/            # Vue 3 管理界面
│   │       ├── index.html
│   │       └── src/
│   │           ├── App.vue
│   │           ├── main.ts
│   │           ├── views/
│   │           │   ├── ConversationList.vue
│   │           │   ├── KnowledgeCards.vue
│   │           │   ├── TagManager.vue
│   │           │   └── Settings.vue
│   │           ├── components/
│   │           └── stores/
│   └── resources/               # 应用图标等资源
```

## 数据模型

```sql
-- 对话
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT,
  source_url TEXT,
  created_at DATETIME,
  updated_at DATETIME,
  status TEXT DEFAULT 'active',   -- active / archived / deleted
  summary TEXT,
  quality_score REAL
);

-- 消息
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES conversations(id),
  role TEXT,                      -- user / assistant
  content TEXT,
  seq_order INTEGER,
  created_at DATETIME
);

-- 标签
CREATE TABLE tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE
);

CREATE TABLE conversation_tags (
  conversation_id TEXT REFERENCES conversations(id),
  tag_id INTEGER REFERENCES tags(id),
  PRIMARY KEY (conversation_id, tag_id)
);

-- 知识卡片（多对话提炼）
CREATE TABLE knowledge_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,
  content TEXT,                   -- Markdown
  source_conversation_ids TEXT,   -- JSON array
  created_at DATETIME
);

-- 全文搜索虚拟表
CREATE VIRTUAL TABLE messages_fts USING fts5(
  content,
  content='messages',
  content_rowid='rowid'
);
```

## IPC 通道设计

```typescript
// === 采集通道（Main ← Preload） ===
'doubao:conversation-captured'     // 捕获到新对话
'doubao:message-stream'            // 流式消息更新

// === 管理通道（Renderer → Main） ===
'db:conversations:list'            // 查询对话列表（筛选/分页）
'db:conversations:batch-delete'    // 批量删除（本地）
'db:conversations:sync-delete'     // 同步删除豆包端对话
'db:conversations:batch-tag'       // 批量打标签
'db:conversations:batch-archive'   // 批量归档
'db:conversations:export'          // 导出 Markdown/HTML/PDF
'db:conversations:search'          // FTS5 全文搜索

// === AI 通道 ===
'ai:auto-classify'                 // 自动分类
'ai:summarize'                     // 生成摘要
'ai:suggest-cleanup'               // 清理建议
'ai:extract-knowledge'             // 知识提炼
```

## MVP 路线

| 阶段 | 目标 | 功能范围 |
|------|------|---------|
| Phase 1 | 能用 | 内嵌豆包网页 + 手动采集当前对话 + 对话列表 + 搜索 + 批量删除 |
| Phase 2 | 好用 | 自动采集 + 增量同步 + 标签系统 + Markdown 导出 + 本地链接 |
| Phase 3 | 智能 | AI 自动分类 + 清理建议 + 主题聚合 + 知识提炼 + 知识图谱 |

## 方案优势（对比浏览器插件方案）

| 维度 | 浏览器插件 + 后端 | Electron 桌面应用 |
|------|------------------|------------------|
| 安装体验 | 需装插件 + 启动后端服务 | 一个 .exe 搞定 |
| 数据采集 | Content Script 权限受限 | webRequest + preload 更强大 |
| 数据库 | 需独立后端服务托管 | better-sqlite3 内嵌 |
| 离线使用 | 依赖后端服务运行 | 完全独立运行 |
| 分发 | Chrome Web Store 审核 | 自由分发 |
| 窗口控制 | 受浏览器沙箱限制 | 完全自定义布局 |
