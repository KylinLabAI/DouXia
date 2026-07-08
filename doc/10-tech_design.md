# 豆匣 (DouXia) — 详细技术设计

## 1. 需求与架构追溯

| 需求编号 | 架构模块 (solution.md) | UI 交互流程 (ui_design.md) | 本文涉及章节 |
|----------|------------------------|---------------------------|-------------|
| §3.1 | 内嵌浏览器模块 | — | §4.1 |
| §3.2 | 采集引擎 | §5.1, §5.2 | §3.1, §4.2 |
| §3.3 | 管理界面 + 数据层 | §5.4 | §2, §3.2 |
| §3.4 | 管理界面 + 数据层 + 内嵌浏览器 | §5.3, §5.8 | §2, §3.3, §4.3 |
| §3.5 | 数据层 + AI 引擎 | §5.6 | §2, §3.4, §4.4 |
| §3.6 | AI 引擎 + 数据层 | §5.7 | §2, §3.5, §4.4 |
| §3.7 | 导出模块 | §5.5 | §3.6, §4.5 |
| §3.8 | 配置模块 | — | §2, §3.7 |

## 2. 数据库设计

### 2.1 ER 图

```mermaid
flowchart LR
  conversations["conversations"]
  messages["messages"]
  tags["tags"]
  conversation_tags["conversation_tags"]
  knowledge_cards["knowledge_cards"]
  settings["settings"]

  conversations --> messages
  conversations --> conversation_tags
  conversation_tags --> tags
  conversations --> knowledge_cards
```

### 2.2 DDL

#### 2.2.1 conversations

```sql
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,                          -- UUID（本地ID）
  vendor TEXT NOT NULL DEFAULT 'doubao',        -- AI 平台标识（'doubao' | 'yuanbao' | 'deepseek' | 'gpt'）
  vendor_id TEXT,                               -- 平台端原始对话ID（用于去重和同步删除）
  title TEXT NOT NULL DEFAULT '',
  source_url TEXT,                              -- 平台原始URL
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active','expired','pending','archived','deleted')),
  summary TEXT,                                 -- AI生成的摘要
  quality_score REAL,                           -- AI评估的价值分（0.0-1.0）
  message_count INTEGER NOT NULL DEFAULT 0,     -- 消息数量（冗余，加速列表查询）
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT                               -- 软删除时间，30天后自动清除
);

CREATE INDEX idx_conversations_status ON conversations(status);
CREATE INDEX idx_conversations_created_at ON conversations(created_at);
CREATE INDEX idx_conversations_doubao_id ON conversations(doubao_id);
```

#### 2.2.2 messages

```sql
CREATE TABLE messages (
  id TEXT PRIMARY KEY,                          -- UUID
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')),
  content TEXT NOT NULL,
  seq_order INTEGER NOT NULL,                   -- 消息在对话中的顺序
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_messages_conversation_id ON messages(conversation_id);
CREATE INDEX idx_messages_seq_order ON messages(conversation_id, seq_order);
```

#### 2.2.3 tags

```sql
CREATE TABLE tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  color TEXT DEFAULT '#409EFF',                 -- 标签颜色（Element Plus Tag 颜色）
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

#### 2.2.4 conversation_tags

```sql
CREATE TABLE conversation_tags (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, tag_id)
);

CREATE INDEX idx_ct_tag_id ON conversation_tags(tag_id);
```

#### 2.2.5 knowledge_cards

```sql
CREATE TABLE knowledge_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,                        -- Markdown 格式
  source_conversation_ids TEXT NOT NULL DEFAULT '[]', -- JSON array of conversation IDs
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

#### 2.2.6 settings

```sql
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

#### 2.2.7 全文搜索虚拟表

```sql
CREATE VIRTUAL TABLE messages_fts USING fts5(
  content,
  content='messages',
  content_rowid='rowid'
);

-- 同步触发器
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
END;

CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
END;

CREATE TRIGGER messages_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
  INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
END;
```

### 2.3 索引策略

| 表 | 索引 | 用途 |
|----|------|------|
| conversations | idx_conversations_status | 按状态筛选（活跃/归档/已删除） |
| conversations | idx_conversations_created_at | 按时间排序和范围查询 |
| conversations | idx_conversations_doubao_id | 采集时去重查询（兼容旧数据） |
| conversations | idx_conversations_vendor_id | 按平台+平台ID去重（新平台用这个） |
| conversations | idx_conversations_vendor | 按平台筛选 |
| messages | idx_messages_conversation_id | 加载对话详情时查询消息 |
| messages | idx_messages_seq_order | 消息排序 |
| conversation_tags | idx_ct_tag_id | 按标签筛选对话 |
| messages_fts | FTS5 内置 | 全文搜索 |

### 2.4 数据迁移方案

使用 SQLite 版本号管理迁移。`settings` 表中存储 `schema_version`，应用启动时检查并执行增量 SQL 迁移脚本。

```typescript
// migration 目录结构
// migrations/001-init.sql
// migrations/002-add-quality-score.sql
// ...
```

## 3. API 设计

豆匣是 Electron 桌面应用，"API" 采用 IPC 通道（`ipcMain.handle` / `ipcRenderer.invoke`），而非 HTTP REST。以下按模块定义 IPC 通道接口。

### 3.1 IPC 规范总则

- **调用方式**：Renderer 通过 `window.api.xxx()` 调用（contextBridge 暴露），Main 进程 `ipcMain.handle` 处理。
- **错误格式**：所有通道返回 `{ success: boolean, data?: T, error?: { code: string, message: string } }`。
- **分页约定**：列表查询接受 `{ page: number, pageSize: number }`，返回 `{ items: T[], total: number }`。

```typescript
// 统一响应类型
interface IpcResponse<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

interface PaginatedResult<T> {
  items: T[];
  total: number;
}
```

### 3.2 对话管理 IPC

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `conversations:list` | R→M | 查询对话列表 | `{ page, pageSize, status?, tagIds?, keyword?, dateRange? }` | `PaginatedResult<Conversation>` |
| `conversations:get` | R→M | 获取对话详情（含消息） | `{ id: string }` | `Conversation & { messages: Message[] }` |
| `conversations:batch-delete` | R→M | 批量软删除 | `{ ids: string[] }` | `{ deletedCount: number }` |
| `conversations:batch-archive` | R→M | 批量归档 | `{ ids: string[] }` | `{ archivedCount: number }` |
| `conversations:batch-status` | R→M | 批量更新状态 | `{ ids: string[], status: string }` | `{ updatedCount: number }` |
| `conversations:restore` | R→M | 从回收站恢复 | `{ ids: string[] }` | `{ restoredCount: number }` |
| `conversations:purge` | R→M | 永久删除 | `{ ids: string[] }` | `{ purgedCount: number }` |
| `conversations:search` | R→M | 全文搜索 | `{ query: string, page, pageSize }` | `PaginatedResult<SearchResult>` |

### 3.3 同步删除 IPC（多平台统一）

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `vendor:sync-delete` | R→M | 同步删除平台端对话 | `{ vendor: string, vendorIds: string[] }` | `{ successCount, failedIds: string[] }` |
| `vendor:sync-delete-progress` | M→R | 删除进度推送 | — | `{ current: number, total: number, currentId: string }` |
| `vendor:show-view` | R→M | 切换到指定平台（懒创建BrowserView） | `{ vendor: string, show: boolean }` | `void` |
| `vendor:switch` | R→M | 切换活跃平台（隐藏旧的，显示新的） | `{ vendor: string }` | `void` |
| `vendor:start-network-capture` | R→M | 启动指定平台网络拦截 | `{ vendor: string }` | `{ message: string }` |
| `vendor:get-captured-requests` | R→M | 获取捕获的网络请求 | `{ vendor: string }` | `{ requests: [...] }` |

### 3.4 标签管理 IPC

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `tags:list` | R→M | 获取所有标签 | — | `Tag[]` |
| `tags:create` | R→M | 创建标签 | `{ name, color? }` | `Tag` |
| `tags:update` | R→M | 更新标签 | `{ id, name?, color? }` | `Tag` |
| `tags:delete` | R→M | 删除标签 | `{ id: number }` | `void` |
| `tags:batch-assign` | R→M | 批量给对话打标签 | `{ conversationIds: string[], tagIds: number[] }` | `{ assignedCount: number }` |
| `tags:batch-remove` | R→M | 批量移除标签 | `{ conversationIds: string[], tagIds: number[] }` | `{ removedCount: number }` |

### 3.5 知识卡片 IPC

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `cards:list` | R→M | 获取知识卡片列表 | `{ page, pageSize }` | `PaginatedResult<KnowledgeCard>` |
| `cards:get` | R→M | 获取卡片详情 | `{ id: number }` | `KnowledgeCard` |
| `cards:update` | R→M | 更新卡片内容 | `{ id, title?, content? }` | `KnowledgeCard` |
| `cards:delete` | R→M | 删除卡片 | `{ id: number }` | `void` |

### 3.6 导出 IPC

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `export:markdown` | R→M | 导出为 Markdown | `{ conversationId, savePath? }` | `{ filePath: string }` |
| `export:html` | R→M | 导出为 HTML | `{ conversationId, savePath? }` | `{ filePath: string }` |
| `export:pdf` | R→M | 导出为 PDF | `{ conversationId, savePath? }` | `{ filePath: string }` |
| `export:snippet` | R→M | 生成引用片段 | `{ conversationId }` | `{ snippet: string }` |
| `export:batch-markdown` | R→M | 批量导出 Markdown | `{ conversationIds: string[], saveDir }` | `{ filePaths: string[] }` |

### 3.7 设置与配置 IPC

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `settings:get` | R→M | 获取设置项 | `{ key: string }` | `string \| null` |
| `settings:set` | R→M | 设置配置 | `{ key: string, value: string }` | `void` |
| `settings:get-all` | R→M | 获取所有设置 | — | `Record<string, string>` |
| `settings:test-ai` | R→M | 测试 AI 连接 | `{ provider, apiKey }` | `{ success: boolean, message: string }` |
| `db:backup` | R→M | 备份数据库 | `{ backupPath }` | `{ filePath: string }` |
| `db:restore` | R→M | 恢复数据库 | `{ backupPath }` | `void` |
| `db:stats` | R→M | 数据库统计 | — | `{ size, conversationCount, messageCount }` |

### 3.8 采集 IPC

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `capture:manual` | R→M | 手动采集触发 | — | `{ conversation: Conversation }` |
| `capture:conversation` | P→M | preload 脚本发送采集数据 | `{ rawData: any }` | — |
| `capture:status` | R→M | 查询采集状态 | — | `{ autoEnabled, capturedCount }` |

### 3.9 AI 引擎 IPC

| 通道名 | 方向 | 描述 | 请求参数 | 响应数据 |
|--------|------|------|----------|----------|
| `ai:classify` | R→M | 自动分类 | `{ conversationIds: string[] }` | `{ results: { id, suggestedTags: string[] }[] }` |
| `ai:summarize` | R→M | 生成摘要 | `{ conversationId: string }` | `{ summary: string }` |
| `ai:suggest-cleanup` | R→M | 智能清理建议 | — | `{ suggestions: { id, reason: string, score: number }[] }` |
| `ai:extract-knowledge` | R→M | 知识提炼 | `{ conversationIds: string[] }` | `{ title: string, content: string }` |
| `ai:cluster` | R→M | 主题聚类 | — | `{ clusters: { topic: string, conversationIds: string[] }[] }` |

### 3.10 数据持久化说明

以下功能的结果数据通过 `settings` 表持久化，确保切换页面或重启应用后仍可查看：

| settings key | 功能 | 数据格式 | 写入时机 | 读取时机 |
|---|---|---|---|---|
| `topic_clusters_data` | 主题聚合 | JSON，`TopicCluster[]` | 每次执行聚类后 | 主题聚合页面 `onMounted` |
| `knowledge_graph_data` | 知识图谱 | JSON，`{ topic, conversationIds }[]` | 每次生成图谱后 | 知识图谱页面 `onMounted` |

重新执行聚类/生成图谱时，新数据会覆盖旧数据。

## 4. 组件交互设计

### 4.1 应用启动与窗口初始化

```mermaid
flowchart TD
  start["app.whenReady()"]
  start --> create_window["创建 BrowserWindow"]
  create_window --> load_renderer["加载 Vue 管理界面<br/>renderer/index.html"]
  create_window --> create_bv["创建 BrowserView<br/>加载 doubao.com"]
  create_bv --> inject["注入 preload 脚本<br/>doubao-capture.ts"]
  load_renderer --> init_db["初始化 SQLite<br/>执行迁移"]
  init_db --> register_ipc["注册 IPC handlers"]
  register_ipc --> ready["应用就绪"]
```

### 4.2 平台引擎抽象（VendorEngine）

为支持多个 AI 对话平台，设计 `VendorEngine` 接口抽象各平台差异：

```typescript
// src/main/engines/types.ts
export interface VendorEngine {
  /** 平台标识，如 'doubao' | 'yuanbao' | 'chatgpt' */
  readonly name: string
  /** 平台显示名称 */
  readonly displayName: string
  /** 平台首页 URL */
  readonly homeUrl: string
  /** BrowserView 的 preload 脚本路径 */
  readonly preloadScript: string

  /**
   * 从 BrowserView 执行 JS 提取侧边栏对话列表
   * 返回在页面上下文中可执行的 JS 代码字符串
   */
  getListConversationsScript(): string

  /**
   * 从 BrowserView 执行 JS 提取当前对话的消息
   */
  getCaptureMessagesScript(): string

  /**
   * 构造同步删除请求的 JS 代码
   * @param vendorId 平台端的对话ID
   * @param queryStr 从网络拦截中获取的查询参数字符串
   */
  getDeleteScript(vendorId: string, queryStr: string): string

  /**
   * 构造从 Performance API / 网络拦截中提取查询参数的 JS 代码
   */
  getExtractQueryParamsScript(): string

  /**
   * 判断一个 URL 是否是本平台的对话链接，返回匹配到的对话 ID
   */
  parseConversationUrl(url: string): string | null

  /**
   * 构造平台端对话详情页 URL
   */
  getChatPageUrl(vendorId: string): string
}
```

**已实现的引擎**：

| 引擎 | 文件 | 平台 | 采集方式 | 删除方式 |
|------|------|------|----------|----------|
| DoubaoEngine | `engines/doubao.ts` | 豆包 | DOM 抓取 + 滚动加载 | 内部 API 永久删除 |
| YuanbaoEngine | `engines/yuanbao.ts` | 腾讯元宝 | DOM 抓取 + React Fiber 回退 | 内部 API 永久删除 |
| DeepseekEngine | `engines/deepseek.ts` | DeepSeek | API 注入 + Bearer Token | API 永久删除 |
| GptEngine | `engines/gpt.ts` | ChatGPT | CDP 网络层拦截 | 仅归档（受限于 API） |

**引擎注册表**：

```typescript
// src/main/engines/registry.ts
import { DoubaoEngine } from './doubao'
import { YuanbaoEngine } from './yuanbao'
import { DeepseekEngine } from './deepseek'
import { GptEngine } from './gpt'

const engines = new Map<string, VendorEngine>()
engines.set('doubao', new DoubaoEngine())
engines.set('yuanbao', new YuanbaoEngine())
engines.set('deepseek', new DeepseekEngine())
engines.set('gpt', new GptEngine())

export function getEngine(name: string): VendorEngine { ... }
export function getAllEngines(): VendorEngine[] { ... }
```

### 4.3 对话采集流程（网络拦截）

```mermaid
flowchart TD
  user["用户在 AI 平台页面对话"]
  user --> fetch["平台前端发起请求"]
  fetch --> intercept["preload 脚本拦截<br/>window.fetch / XHR 代理"]
  intercept --> clone["response.clone().json()"]
  clone --> ipc["ipcRenderer.send<br/>capture:conversation"]
  ipc --> main["Main Process 接收"]
  main --> engine["VendorEngine 解析<br/>提取 id/title/messages"]
  engine --> dedup["查询 vendor+vendor_id 去重"]
  dedup --> exists["已存在?"]
  exists -->|"是"| update["更新消息内容"]
  exists -->|"否"| insert["插入 conversation + messages"]
  insert --> fts["FTS5 索引更新<br/>触发器自动执行"]
  update --> fts
```

### 4.4 同步删除流程（多平台统一）

```mermaid
flowchart TD
  user["用户点击 同步删除"]
  user --> ipc["IPC: vendor:sync-delete<br/>发送 vendor + vendorIds"]
  ipc --> main["Main Process"]
  main --> engine["获取 VendorEngine"]
  engine --> extract["执行 getExtractQueryParamsScript<br/>提取查询参数"]
  extract --> loop["遍历 vendorIds"]
  loop --> exec_js["执行 getDeleteScript<br/>调用平台内部 API"]
  exec_js --> progress["发送进度通知<br/>vendor:sync-delete-progress"]
  progress --> next["下一条?"]
  next -->|"是"| exec_js
  next -->|"否"| done["返回结果<br/>成功/失败数量"]
```

### 4.5 AI 分类流程

```mermaid
flowchart TD
  user["用户选中对话<br/>点击 AI 分类"]
  user --> ipc["IPC: ai:classify"]
  ipc --> main["Main Process"]
  main --> read_db["读取对话内容"]
  read_db --> build_prompt["构建分类 prompt<br/>包含对话摘要"]
  build_prompt --> call_api["调用 AI API<br/>豆包 / Qwen"]
  call_api --> parse["解析返回的标签建议"]
  parse --> response["返回分类结果"]
  response --> ui["管理界面展示<br/>用户确认/修改"]
  ui --> apply["IPC: tags:batch-assign<br/>应用标签"]
```

### 4.5 导出流程

```mermaid
flowchart TD
  user["用户点击导出"]
  user --> select_fmt["选择格式<br/>Markdown / HTML / PDF"]
  select_fmt --> ipc["IPC: export:xxx"]
  ipc --> main["Main Process"]
  main --> read["读取对话 + 消息"]
  read --> render["渲染为目标格式"]
  render --> md["Markdown: 模板渲染"]
  render --> html["HTML: Markdown→HTML"]
  render --> pdf["PDF: printToPDF()"]
  md --> save["保存到文件系统"]
  html --> save
  pdf --> save
  save --> notify["通知 Renderer<br/>导出完成"]
```

## 5. 状态机设计

### 5.1 对话生命周期

| 当前状态 | 触发事件 | 目标状态 | 副作用 |
|----------|----------|----------|--------|
| — | 采集入库 | active | 写入 conversations + messages，FTS 索引更新 |
| active | 用户标记过期 | expired | 更新 status |
| active | 用户标记待整理 | pending | 更新 status |
| active | 用户归档 | archived | 更新 status |
| active | 用户删除 | deleted | 更新 status，设置 deleted_at |
| expired | 用户恢复为有效 | active | 更新 status |
| expired | 用户删除 | deleted | 更新 status，设置 deleted_at |
| pending | 用户标记有效 | active | 更新 status |
| pending | 用户删除 | deleted | 更新 status，设置 deleted_at |
| archived | 用户取消归档 | active | 更新 status |
| archived | 用户删除 | deleted | 更新 status，设置 deleted_at |
| deleted | 用户恢复 | active | 更新 status，清除 deleted_at |
| deleted | 30天到期 | — | 永久删除记录，清除 FTS 索引 |

## 6. 错误处理策略

### 6.1 各层错误处理

| 层 | 错误类型 | 处理方式 |
|----|---------|---------|
| Preload（采集） | DOM 解析失败 | 静默忽略，记录日志，不影响用户使用豆包 |
| Preload（采集） | 网络请求拦截异常 | 降级到 DOM 监听模式 |
| Main（数据库） | SQLite 写入失败 | 返回错误给 Renderer，Toast 提示用户 |
| Main（数据库） | 数据库文件损坏 | 提示用户恢复备份 |
| Main（AI） | API 调用失败（网络/配额） | 返回错误码，UI 显示友好提示 |
| Main（AI） | API 返回格式异常 | 解析降级，返回原始文本或空结果 |
| Main（同步删除） | 豆包页面操作失败 | 记录失败 ID，返回部分成功结果 |
| Renderer（UI） | IPC 调用超时 | 30秒超时，显示"操作超时，请重试" |

### 6.2 重试与超时策略

| 操作 | 超时 | 重试 | 说明 |
|------|------|------|------|
| 数据库查询 | 5s | 不重试 | 本地操作，超时说明数据库异常 |
| AI API 调用 | 60s | 最多 2 次 | 网络不稳定时重试 |
| 同步删除单条 | 10s | 最多 1 次 | 页面操作可能超时 |
| 文件导出 | 30s | 不重试 | 本地 IO |

### 6.3 边界情况清单

| 场景 | 处理 |
|------|------|
| 豆包登录态过期 | BrowserView 显示豆包登录页，用户重新登录后采集恢复 |
| 采集到相同对话（去重） | 通过 doubao_id 判断，存在则更新消息，不重复插入 |
| 用户未配置 AI API Key | AI 功能按钮置灰，点击提示"请先在设置中配置 AI 服务" |
| 数据库文件被外部删除 | 启动时检测，不存在则重新创建空数据库 |
| 批量操作中途用户关闭应用 | 数据库事务保证原子性，已执行的操作保留 |
| 同步删除时豆包页面结构变化 | 记录失败日志，返回失败 ID 列表，用户可手动处理 |

## 7. UI 设计迭代建议

当前无迭代建议。UI 设计中的所有交互流程均可被上述 IPC 接口支持。
