# 豆匣 (DouXia) — 实现指南

> 本文档从源码层面介绍豆匣应用的完整实现，包括架构分层、模块职责、数据流和关键设计决策。

## 1. 项目概览

豆匣是一款 Electron 桌面应用，用于管理和组织多个 AI 聊天平台的对话数据。核心能力包括：

- **内嵌浏览器**：在应用内使用多个 AI 聊天平台（豆包、元宝、DeepSeek、ChatGPT）
- **对话采集**：从各平台批量导入对话到本地数据库
- **搜索与管理**：全文搜索、标签分类、批量操作、归档与回收站
- **AI 增强**：自动分类、摘要生成、智能清理建议、知识提炼、主题聚类
- **导出与分享**：Markdown/HTML/PDF 导出，局域网分享

## 2. 技术栈

| 层级 | 技术 | 版本 |
|------|------|------|
| 桌面框架 | Electron | 41.x |
| 构建工具 | electron-vite | 3.x |
| 前端框架 | Vue 3 (Composition API) | 3.5.x |
| UI 组件库 | Element Plus | 2.9.x |
| 状态管理 | Pinia | 2.3.x |
| 路由 | Vue Router | 4.5.x |
| 国际化 | vue-i18n | 10.x |
| 数据库 | better-sqlite3 (WAL 模式) | 12.x |
| Markdown 渲染 | marked | 15.x |
| 图表 | vis-network | 10.x |
| 打包 | electron-builder | 25.x |
| 测试 | Vitest + Playwright | — |

## 3. 架构分层

```
┌─────────────────────────────────────────────────────┐
│                   Renderer Process                   │
│  Vue 3 + Element Plus + Pinia + Vue Router          │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐            │
│  │ VendorChat│ │ConvList  │ │ Settings │  ...views   │
│  └──────────┘ └──────────┘ └──────────┘            │
│  contextBridge (preload/index.ts)  → window.api.*   │
├─────────────────────────────────────────────────────┤
│                     IPC Channel                      │
│  ipcRenderer.invoke ↔ ipcMain.handle                │
├─────────────────────────────────────────────────────┤
│                    Main Process                       │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐            │
│  │ ipc.ts   │ │database  │ │ai-engine │             │
│  │ export   │ │share-srv │ │engines/* │             │
│  └──────────┘ └──────────┘ └──────────┘            │
│  ┌──────────────────────────────────────┐           │
│  │      BrowserView (per vendor)         │           │
│  │  doubao / yuanbao / deepseek / gpt    │           │
│  │  preload: *-capture.ts (per vendor)   │           │
│  └──────────────────────────────────────┘           │
└─────────────────────────────────────────────────────┘
```

### 3.1 进程模型

- **Main Process** (Node.js)：数据库、IPC 处理、AI 引擎、导出、BrowserView 管理
- **Renderer Process** (Chromium)：Vue 3 管理界面
- **BrowserView** (多个)：每个 AI 平台一个，加载平台网页，注入采集脚本

## 4. 目录结构

```
doujia-app/
├── src/
│   ├── main/                      # Electron 主进程
│   │   ├── index.ts               # 窗口创建、BrowserView 管理、生命周期
│   │   ├── ipc.ts                 # 所有 IPC 处理器（~3200 行）
│   │   ├── database.ts            # SQLite 数据库操作
│   │   ├── ai-engine.ts           # AI 引擎（豆包/Qwen）
│   │   ├── export.ts              # Markdown/HTML/PDF 导出
│   │   ├── share-server.ts        # 局域网 HTTP 分享服务
│   │   └── engines/               # 平台引擎层
│   │       ├── types.ts           # VendorEngine 接口
│   │       ├── registry.ts        # 引擎注册表
│   │       ├── doubao.ts          # 豆包引擎
│   │       ├── yuanbao.ts         # 元宝引擎
│   │       ├── deepseek.ts        # DeepSeek 引擎
│   │       └── gpt.ts             # ChatGPT 引擎
│   │
│   ├── preload/                   # 预加载脚本
│   │   ├── index.ts               # Renderer 的 contextBridge（window.api）
│   │   ├── doubao-capture.ts      # 豆包采集脚本（542 行）
│   │   ├── yuanbao-capture.ts     # 元宝采集脚本（524 行）
│   │   ├── deepseek-capture.ts    # DeepSeek 采集脚本（204 行）
│   │   └── gpt-capture.ts         # ChatGPT 采集脚本（345 行）
│   │
│   └── renderer/                  # Vue 3 渲染进程
│       ├── src/
│       │   ├── App.vue            # 主布局（Tab Bar + Sidebar + Content）
│       │   ├── main.ts            # Vue 应用入口
│       │   ├── router/index.ts    # Vue Router 路由配置
│       │   ├── stores/            # Pinia 状态管理
│       │   │   ├── conversations.ts
│       │   │   ├── tags.ts
│       │   │   └── settings.ts
│       │   ├── i18n/              # 国际化（中文/英文）
│       │   └── views/             # 页面组件
│       │       ├── VendorChat.vue       # 平台聊天视图（嵌入 BrowserView）
│       │       ├── ConversationList.vue # 对话列表（搜索、批量、筛选）
│       │       ├── ConversationDetail.vue # 对话详情（消息渲染）
│       │       ├── TagManager.vue       # 标签管理
│       │       ├── KnowledgeCards.vue   # 知识卡片
│       │       ├── SmartCleanup.vue     # 智能清理
│       │       ├── TopicClusters.vue    # 主题聚类
│       │       ├── KnowledgeGraph.vue   # 知识图谱
│       │       ├── Settings.vue         # 设置页
│       │       ├── DoubaoChat.vue       # 豆包聊天（旧版，已弃用）
│       │       └── ErrorPage.vue        # 错误页
│       └── index.html
│
├── tests/                         # 测试文件
├── scripts/                       # 辅助脚本
├── resources/                     # 图标资源
├── electron-builder.yml           # 打包配置
├── electron.vite.config.ts        # Vite 构建配置
├── tsconfig.json                  # TypeScript 配置
└── package.json
```

## 5. Main Process 模块详解

### 5.1 index.ts — 窗口与 BrowserView 管理

**核心职责**：应用生命周期、窗口创建、BrowserView 懒创建和管理。

**BrowserView 懒创建机制**：
```
getOrCreateVendorView(vendorName)
  ├── 检查缓存 Map<vendorName, BrowserView>
  ├── 获取 VendorEngine 配置
  ├── 创建 BrowserView（注入 preload 脚本）
  ├── 设置沙箱：yuanbao 为 sandbox:true（防止 Next.js hydration 崩溃）
  ├── 加载平台首页 URL
  ├── 注册事件监听：
  │   ├── render-process-gone → 崩溃恢复（重试 2 次后回退首页）
  │   ├── console-message → 过滤采集日志输出到主进程
  │   ├── will-navigate → 阻止崩溃 URL 的导航
  │   ├── did-finish-load → 自动启动采集
  │   └── setWindowOpenHandler → 阻止弹出窗口
  └── 全局暴露 __getOrCreateVendorView
```

**布局**：BrowserView 定位在主窗口的侧边栏右侧、Tab Bar 下方区域。

### 5.2 ipc.ts — IPC 处理器（~3200 行）

这是应用的核心文件，包含所有业务逻辑。按模块组织：

#### 对话管理
| IPC 通道 | 功能 |
|----------|------|
| `conversations:list` | 分页列表（支持状态/平台/标签/关键词/日期筛选） |
| `conversations:get` | 对话详情（含消息和标签） |
| `conversations:batch-delete` | 批量软删除（设置 `deleted_at`） |
| `conversations:batch-archive` | 批量归档 |
| `conversations:restore` | 从回收站恢复 |
| `conversations:purge` | 永久删除 |
| `conversations:search` | FTS5 全文搜索（含高亮片段） |

#### 多平台操作
| IPC 通道 | 功能 |
|----------|------|
| `vendor:list` | 获取所有平台列表及启用状态 |
| `vendor:switch` | 切换活跃平台（隐藏旧的 BrowserView，显示新的） |
| `vendor:show-view` | 控制 BrowserView 的显示/隐藏 |
| `vendor:sync-delete` | 同步删除平台端对话 |
| `capture:import-all-vendor` | **批量导入**（核心流程，见下文） |

#### 批量导入流程（capture:import-all-vendor）

这是最复杂的 IPC 处理器，完整流程：

```
1. 禁用自动采集（防止导入期间标题被覆盖）
2. 确保在平台首页

Phase 1: API 拦截
  └── 检查缓存的 API 列表数据（__lastApiListData）
  └── 解析对话列表（id, title, created_at, updated_at）

Phase 2: Preload 侧边栏抓取
  └── 发送 capture:list-sidebar IPC 到 preload
  └── preload 执行滚动加载 + 折叠展开
  └── 等待 capture:sidebar-result 返回

Phase 2.5: React Fiber 元数据提取（可选）
  └── executeJavaScript 遍历 fiber 树补充标题和时间戳

合并: API + DOM + Fiber
  └── 按 vendor_id 去重
  └── Fiber 数据补充标题和时间戳
  └── 跳过已有且未变更的对话（基于 updated_at 时间戳）

逐条导入:
  └── 导航到对话详情页
  └── 等待页面加载
  └── 提取消息（各平台不同策略）：
  │   ├── doubao: executeJavaScript DOM 抓取
  │   ├── yuanbao: preload capture:do-scrape
  │   ├── deepseek: executeJavaScript + fetch API 调用
  │   └── gpt: CDP Network 拦截
  └── 过滤问候消息
  └── upsertConversation 写入数据库
  └── 发送进度通知 capture:import-progress
```

#### 标签管理
| IPC 通道 | 功能 |
|----------|------|
| `tags:list` | 获取所有标签（含对话计数） |
| `tags:create` / `update` / `delete` | 标签 CRUD |
| `tags:batch-assign` / `batch-remove` | 批量打标签/移除标签 |

#### AI 引擎
| IPC 通道 | 功能 |
|----------|------|
| `ai:classify` | 自动分类（返回标签建议） |
| `ai:summarize` | 生成对话摘要 |
| `ai:suggest-cleanup` | 智能清理建议（返回评分） |
| `ai:extract-knowledge` | 知识提炼（Markdown 格式） |
| `ai:cluster` | 主题聚类 |

#### 导出
| IPC 通道 | 功能 |
|----------|------|
| `export:markdown` / `html` / `pdf` | 单条导出 |
| `export:batch-markdown` | 批量 Markdown 导出 |
| `export:snippet` | 生成引用片段 |
| `export:card-markdown` | 知识卡片导出 |

#### 设置与数据库
| IPC 通道 | 功能 |
|----------|------|
| `settings:get` / `set` / `get-all` | 配置读写 |
| `settings:test-ai` | AI 连接测试 |
| `db:backup` / `restore` | 数据库备份/恢复 |
| `db:stats` | 数据库统计信息 |

#### 局域网分享
| IPC 通道 | 功能 |
|----------|------|
| `share:start` / `stop` / `status` | HTTP 分享服务控制 |

### 5.3 database.ts — 数据层

**SQLite 配置**：
- WAL 模式（写前日志，支持并发读写）
- 外键约束
- 数据库文件路径：`%APPDATA%/doujia/doujia.db`

**数据库迁移**：使用 `PRAGMA user_version` 管理版本号，启动时执行增量迁移：

| 版本 | 变更 |
|------|------|
| v1 | 初始 Schema（conversations, messages, tags, conversation_tags, knowledge_cards, settings, messages_fts） |
| v2 | 添加 `vendor` + `vendor_id` 列（多平台支持） |
| v3 | 添加 `max_msg_index` 列（导入优化） |

**全文搜索**：FTS5 虚拟表 + 自动触发器同步，支持中文分词和高亮片段。

**核心函数**：
- `upsertConversation()` — 插入或更新对话（事务内完成）
- `listConversations()` — 动态条件分页查询
- `searchConversations()` — FTS5 全文搜索
- `getLocalTimestampMapByVendor()` — 获取本地时间戳映射（用于跳过未变更的对话）

### 5.4 ai-engine.ts — AI 引擎

**支持的提供商**：
- 豆包 (doubao-1.5-pro-32k)：火山引擎 Ark API
- 通义千问 (qwen-plus)：阿里云 DashScope API

**统一接口**：`callAi(systemPrompt, userPrompt)` → 返回 AI 生成的文本。

**功能实现**：
| 函数 | 输入 | 输出 |
|------|------|------|
| `classifyConversations()` | 对话标题+预览 | JSON 标签建议 |
| `summarizeConversation()` | 消息列表 | 50-100 字摘要 |
| `suggestCleanup()` | 对话列表 | 清理建议（含评分） |
| `extractKnowledge()` | 多个对话 | Markdown 知识笔记 |
| `clusterTopics()` | 对话标题+预览 | 主题分组（3-10 个） |
| `testConnection()` | 提供商+API Key | 连接测试结果 |

### 5.5 export.ts — 导出模块

支持三种格式：
- **Markdown**：对话渲染为 `.md` 文件（标题、元数据、问答格式）
- **HTML**：Markdown → HTML 转换 + 内嵌样式
- **PDF**：创建隐藏 BrowserWindow 渲染 HTML → `printToPDF()`

### 5.6 share-server.ts — 局域网分享

内置 HTTP 服务器（默认端口 8230），提供：
- `/` — 对话列表索引页
- `/conversation/{id}` — 对话详情页（服务端渲染 HTML）

局域网内其他设备可通过 `http://{本机IP}:8230` 访问。

## 6. Preload 层

### 6.1 preload/index.ts — Renderer contextBridge

通过 `contextBridge.exposeInMainWorld('api', ...)` 向 Renderer 暴露类型安全的 API。

API 分组：
- `api.conversations.*` — 对话管理
- `api.vendor.*` — 多平台操作
- `api.doubao.*` — 豆包专用（向后兼容）
- `api.tags.*` — 标签管理
- `api.cards.*` — 知识卡片
- `api.export.*` — 导出
- `api.settings.*` — 设置
- `api.db.*` — 数据库
- `api.capture.*` — 采集
- `api.ai.*` — AI 引擎
- `api.share.*` — 局域网分享
- `api.debug.*` — 调试工具

### 6.2 *-capture.ts — 平台采集脚本

每个平台有独立的 preload 脚本，负责：

| 职责 | IPC 通道 | 说明 |
|------|----------|------|
| 侧边栏抓取 | `capture:list-sidebar` → `capture:sidebar-result` | 滚动加载所有可见对话 |
| 手动采集 | `capture:do-scrape` → `capture:scrape-result` | 抓取当前对话消息 |
| 自动采集 | `capture:set-auto` | 启动/停止定时采集（5s 间隔） |
| API 拦截 | `capture:api-intercepted` | 拦截 fetch/XHR 响应 |

**共同模式**：
1. DOM 抓取消息（提取当前可见的对话内容）
2. 侧边栏滚动加载（逐步滚动触发懒加载）
3. fetch/XHR 覆写（拦截 API 响应获取结构化数据）
4. 标题提取（多级回退策略）

**平台差异**：详见 [doc/40-vendor-implementation.md](./40-vendor-implementation.md)

## 7. Renderer 层

### 7.1 布局结构

```
App.vue
├── Tab Bar (顶部)
│   ├── 平台聊天 Tab
│   ├── 知识管理 Tab
│   └── 设置 Tab
├── Main Area
│   ├── Sidebar (左侧 180px)
│   │   ├── 平台列表
│   │   ├── 知识管理菜单
│   │   │   ├── 所有对话
│   │   │   ├── 标签管理
│   │   │   ├── 标签树（可折叠）
│   │   │   ├── 知识卡片
│   │   │   ├── 智能清理
│   │   │   ├── 主题聚类
│   │   │   └── 知识图谱
│   │   ├── 归档
│   │   └── 回收站
│   └── Content (右侧)
│       └── <router-view />
└── Status Bar (底部)
```

### 7.2 路由配置

| 路径 | 组件 | 说明 |
|------|------|------|
| `/vendor/:vendorName` | VendorChat.vue | 嵌入平台 BrowserView |
| `/manage` | ConversationList.vue | 对话列表 |
| `/manage/tag/:tagId` | ConversationList.vue | 按标签筛选 |
| `/manage/detail/:id` | ConversationDetail.vue | 对话详情 |
| `/manage/tags` | TagManager.vue | 标签管理 |
| `/manage/cards` | KnowledgeCards.vue | 知识卡片 |
| `/manage/cleanup` | SmartCleanup.vue | 智能清理 |
| `/manage/topics` | TopicClusters.vue | 主题聚类 |
| `/manage/graph` | KnowledgeGraph.vue | 知识图谱 |
| `/settings` | Settings.vue | 设置 |

### 7.3 状态管理 (Pinia)

- **conversations store**：对话列表、分页、筛选、批量选择
- **tags store**：标签列表及 CRUD
- **settings store**：应用设置

### 7.4 VendorChat 工作原理

当用户切换到某个平台时：
1. Router 导航到 `/vendor/{vendorName}`
2. VendorChat.vue 发送 `vendor:switch` IPC
3. Main 进程隐藏旧 BrowserView，显示新 BrowserView
4. BrowserView 叠加在 Content 区域上方
5. 用户在 BrowserView 中正常使用 AI 平台

## 8. 数据流

### 8.1 对话采集流

```
AI 平台网页
  │
  ├── preload *-capture.ts (侧边栏抓取 / API 拦截 / DOM 抓取)
  │   └── ipcRenderer.send('capture:sidebar-result' | 'capture:scrape-result' | ...)
  │
  ├── Main ipc.ts (接收数据)
  │   └── upsertConversation() (事务写入)
  │
  └── SQLite (conversations + messages + FTS5 索引)
```

### 8.2 管理操作流

```
Renderer (Vue 组件)
  │
  └── window.api.conversations.list({ ... })
      └── ipcRenderer.invoke('conversations:list', params)
          └── Main: ipcMain.handle('conversations:list', ...)
              └── database.listConversations(params)
                  └── SQLite 查询 → 返回 PaginatedResult
```

### 8.3 AI 处理流

```
Renderer → IPC → Main
  │
  ├── database.ts: 读取对话数据
  ├── ai-engine.ts: 构建 prompt → 调用 AI API → 解析结果
  └── database.ts: 写回结果（标签/摘要/知识卡片）
```

## 9. 关键设计决策

### 9.1 BrowserView 懒创建

BrowserView 在用户首次切换到某平台时才创建，而非启动时全部创建。这减少了启动时间和内存占用。

```typescript
// 启动时只创建上次使用的平台
const lastVendor = getSetting('active_vendor')
if (lastVendor) getOrCreateVendorView(lastVendor)
```

### 9.2 上下文隔离

所有 BrowserView 使用 `contextIsolation: true`（Electron 默认），这意味着：
- Preload 脚本和 `executeJavaScript` 运行在**隔离世界**
- DOM 可共享访问，但 JS 全局变量不共享
- 各平台采集脚本必须考虑这一限制

### 9.3 崩溃恢复

BrowserView 的渲染进程崩溃时自动恢复：
- 记录崩溃 URL，重试最多 2 次
- 如果同一 URL 反复崩溃，回退到平台首页
- 阻止后续对崩溃 URL 的导航

### 9.4 导入跳过策略

批量导入时，通过 `vendor_id + updated_at` 时间戳比较跳过未变更的对话，避免重复处理：

```typescript
const localTimestamps = getLocalTimestampMapByVendor(vendor)
// 如果本地已有且时间戳未变，跳过该对话
```

### 9.5 软删除与自动清理

对话删除采用软删除（设置 `status='deleted'` + `deleted_at`），30 天后由定时任务自动永久删除：

```typescript
// 每小时执行一次
setInterval(() => runCleanup(), 60 * 60 * 1000)
```

## 10. 构建与部署

### 10.1 开发

```bash
cd doujia-app
npm install
npm run dev          # 开发模式（热重载）
```

### 10.2 构建与打包

```bash
npm run build        # 生产构建
npm run dist         # 构建 + 打包为安装包
```

输出：`dist/` 目录下生成 Windows NSIS 安装包（`.exe`）。

### 10.3 测试

```bash
npm run test         # 所有测试（Vitest + Electron 测试）
npm run test:unit    # 单元测试
npm run test:db      # 数据库测试
npm run test:ipc     # IPC 测试
npm run test:e2e     # E2E 测试（Playwright）
npm run typecheck    # TypeScript 类型检查
npm run lint         # ESLint
```

### 10.4 数据存储

- 数据库：`%APPDATA%/doujia/doujia.db`
- 应用数据：`app.getPath('userData')` → `%APPDATA%/doujia/`
- 支持数据库备份/恢复到用户指定路径
