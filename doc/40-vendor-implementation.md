# 多厂商对话采集实现方案

> 本文档介绍豆包(Doubao)、元宝(Yuanbao)、DeepSeek、ChatGPT 四个平台的对话采集实现细节。

## 1. 整体架构

### 1.1 VendorEngine 抽象接口

所有平台通过 `VendorEngine` 接口（`src/main/engines/types.ts`）统一抽象，每个平台实现一个引擎类：

```
VendorEngine
├── name / displayName / homeUrl / preloadScript
├── parseConversationUrl(url) → 从 URL 解析对话 ID
├── getChatPageUrl(vendorId) → 构造对话详情页 URL
├── buildDeleteRequest(...)  → 构造批量删除请求
├── parseDeleteResponse(...) → 解析删除响应
└── getExtractQueryParamsScript() → 提取查询参数的 JS 代码
```

引擎注册在 `src/main/engines/registry.ts`：

| 引擎类 | 注册名 | 文件 |
|--------|--------|------|
| `DoubaoEngine` | `doubao` | `engines/doubao.ts` |
| `YuanbaoEngine` | `yuanbao` | `engines/yuanbao.ts` |
| `DeepseekEngine` | `deepseek` | `engines/deepseek.ts` |
| `GptEngine` | `gpt` | `engines/gpt.ts` |

### 1.2 Preload 脚本

每个平台有独立的 preload 捕获脚本（`src/preload/*-capture.ts`），注入到对应的 BrowserView 中，负责平台特有的 DOM 操作和 API 拦截。

### 1.3 统一导入流程（ipc.ts）

`capture:import-all-vendor` IPC 处理器实现了通用导入管道：

```
Phase 1: API 拦截 → 获取对话列表（含时间戳等元数据）
    ↓
Phase 2: Preload 侧边栏滚动抓取 → 获取可见对话列表
    ↓
Phase 2.5: React Fiber 元数据提取（可选）→ 补充标题和时间戳
    ↓
合并: API + DOM + Fiber → 去重、补充元数据
    ↓
逐条导入: 导航到对话页 → 提取消息 → 存入数据库
```

### 1.4 Electron 上下文隔离

所有 BrowserView 使用 `contextIsolation: true`（默认），这意味着：
- Preload 脚本和 `executeJavaScript` 运行在**隔离世界（isolated world）**中
- DOM 可以共享访问，但 JS 全局变量（fetch、cookie、localStorage）不共享
- 页面的 fetch/XHR 调用**不会**经过 preload 中对 `window.fetch` 的覆写

> **关键影响**：各平台的消息提取策略必须考虑这一限制。

---

## 2. 豆包 (Doubao)

### 2.1 平台特征

- **URL**：`https://www.doubao.com/chat/{numericId}`
- **对话 ID**：纯数字（如 `7348592017...`）
- **技术栈**：React SPA，使用混淆类名
- **侧边栏**：按日期分组（今天/昨天/7天内/30天内/更早），可折叠
- **消息容器**：`.list_items` 虚拟列表

### 2.2 侧边栏抓取

**文件**：`src/preload/doubao-capture.ts`

策略：
1. **链接扫描**：查找所有 `a[href*="/chat/"]` 元素，用正则 `/\/chat\/(\d+)/` 提取 ID
2. **滚动加载**：找到侧边栏可滚动容器，逐步滚动触发懒加载（最多 150 轮）
3. **折叠展开**：自动点击日期分组标题展开折叠区域
4. **去重**：通过 `Set<string>` 按 ID 去重

### 2.3 消息提取

**方式**：DOM 抓取（主要方式）

```
.list_items > children
  ├── 跳过 v_list_top_indicator / v_list_bottom_indicator
  ├── [data-copy-telemetry] → assistant
  └── 其余 → user
```

- 角色判断：`row.querySelector('[data-copy-telemetry]')` 存在 → assistant，否则 → user
- 文本提取：`row.textContent.trim()`，截断 30000 字符
- 标题提取：优先从活动侧边栏项 → `document.title` → 首条用户消息

### 2.4 API 拦截

Preload 覆写 `window.fetch`，拦截包含 `/chat`、`/conversation`、`/message` 等关键词的 JSON 响应，用于对话列表发现。但由于上下文隔离，此拦截**仅在 preload 自身的 fetch 调用时生效**。

### 2.5 逐条消息提取（ipc.ts）

导航到每个对话页面后，通过 `executeJavaScript` 执行 DOM 抓取：
- 查找 `.list_items` 容器
- 遍历子元素提取消息
- 自动滚动确保消息全部加载

---

## 3. 元宝 (Yuanbao)

### 3.1 平台特征

- **URL**：`https://yuanbao.tencent.com/chat/{agentId}/{conversationId}`
- **对话 ID**：UUID 或字符串
- **技术栈**：Next.js SPA + TDesign 组件
- **特殊配置**：`sandbox: true`（唯一启用沙箱的平台，防止 Next.js hydration 崩溃）
- **侧边栏**：`.yb-recent-conv-list`，支持分组/项目对话

### 3.2 侧边栏抓取

**文件**：`src/preload/yuanbao-capture.ts`

策略：
1. **data-item-id 属性**：`.yb-recent-conv-list__item-name[data-item-id]` 直接获取 ID 和名称
2. **React Fiber 回退**：遍历 `__reactFiber$` 键从 fiber 树提取 conversation_id
3. **分组对话**：点击 `.yb-project-list__item` 展开项目组，提取 `.yb-project-chat-item` 子对话
4. **滚动加载**：`WheelEvent` 模拟 + `scrollTop` 递增，最多 200 轮

### 3.3 消息提取

**方式**：DOM 抓取

```
.agent-chat__list
  └── .agent-chat__list__item
        └── .agent-chat__bubble
              ├── .agent-chat__bubble--human → user
              ├── .agent-chat__bubble--ai → assistant
              └── .agent-chat__bubble__content → 文本内容
```

- 标题提取：`.agent-dialogue__content--common__header__name` → `document.title` → 首条用户消息

### 3.4 API 拦截

与豆包类似，覆写 `window.fetch` 拦截 `/api/`、`/conv/` 等端点的 JSON 响应。同样受上下文隔离限制。

### 3.5 逐条消息提取（ipc.ts）

导航到对话页面后，通过 preload 的 `capture:do-scrape` 触发 DOM 抓取，结果通过 `capture:scrape-result` IPC 事件返回。

---

## 4. DeepSeek

### 4.1 平台特征

- **URL**：`https://chat.deepseek.com/a/chat/s/{uuid}`
- **对话 ID**：UUID 格式
- **技术栈**：React SPA
- **消息 API**：`/api/v0/chat/history_messages?chat_session_id={id}`
- **侧边栏**：链接列表，无懒加载

### 4.2 侧边栏抓取

**文件**：`src/preload/deepseek-capture.ts`

策略：
1. **链接扫描**：`a[href*="/a/chat/s/"]` 元素提取 UUID
2. **data 属性回退**：`[data-item-id]`、`[data-session-id]` 等
3. **类名匹配回退**：`.conversation-item`、`[class*="chat-item"]` 等

DeepSeek 侧边栏无虚拟滚动，所有对话项一次性渲染，无需滚动加载。

### 4.3 消息提取

**方式**：SPA 内 API 调用（`executeJavaScript` 注入 fetch）

**核心挑战**：DeepSeek API 需要 Bearer Token 认证，而 `executeJavaScript` 在隔离世界中无法访问页面的 auth cookie。

**解决方案**：从页面的 `localStorage` 提取 `userToken`，注入到 `executeJavaScript` 的 fetch 调用中：

```javascript
// 1. 提取 auth token（ipc.ts 中）
dsAuthToken = await view.webContents.executeJavaScript(`
  JSON.parse(localStorage.getItem('userToken') || '{}').value
`)

// 2. 注入 fetch 调用（ipc.ts 中）
await view.webContents.executeJavaScript(`
  fetch('/api/v0/chat/history_messages?chat_session_id=${id}', {
    headers: { 'Authorization': 'Bearer ${token}' }
  })
  .then(r => r.json())
  .then(data => { /* 提取 messages */ })
`)
```

### 4.4 消息数据结构

```json
{
  "data": {
    "messages": [
      {
        "role": "user",        // 或 "human"
        "content": "...",
        "fragments": [
          { "type": "REQUEST", "content": "..." },
          { "type": "RESPONSE", "content": "..." },
          { "type": "THINK", "content": "..." }
        ]
      }
    ]
  }
}
```

消息提取逻辑：
- `role === 'user' || role === 'human'` → user，否则 → assistant
- 文本优先使用 `content`（字符串），否则拼接 `fragments` 数组
- `THINK` 类型片段包裹为 `[think]...[/think]`

### 4.5 API 拦截（Preload）

Preload 覆写 `window.fetch` 和 `XMLHttpRequest.prototype` 拦截 `/api/v0/chat/history_messages`，但由于上下文隔离，实际**不生效**。消息提取主要依赖 `executeJavaScript` 注入。

---

## 5. ChatGPT (GPT)

### 5.1 平台特征

- **URL**：`https://chatgpt.com/c/{uuid}`
- **对话 ID**：UUID 格式（如 `6a2f4e9f-7818-83ec-9cfa-022a5c2787ec`）
- **技术栈**：Next.js SPA + 虚拟滚动
- **消息 API**：`/backend-api/conversation/{id}`（返回完整对话 JSON）
- **核心难点**：虚拟列表只渲染可见的 ~5 条消息，DOM 抓取无法获取全部消息

### 5.2 侧边栏抓取

**文件**：`src/preload/gpt-capture.ts`

策略：
- 查找 `a[href*="/c/"]` 链接，用正则 `/\/c\/([a-f0-9-]+)/i` 提取 UUID
- ChatGPT 侧边栏无虚拟滚动，所有对话项一次性渲染

### 5.3 消息提取

**方式**：Chrome DevTools Protocol (CDP) Network 拦截

**核心挑战**：
1. `executeJavaScript` 在隔离世界运行，调用 `/backend-api/conversation/{id}` 返回 **401**（无 auth cookie）
2. Preload 的 fetch/XHR 覆写**不生效**（上下文隔离）
3. `<script>` 元素注入也在隔离世界运行
4. DOM 抓取只获取 ~5 条消息（虚拟滚动）

**解决方案**：使用 `webContents.debugger` 连接 Chrome DevTools Protocol，在网络层捕获 API 响应体。

```
1. 附加调试器：dbg.attach() + dbg.sendCommand('Network.enable')
2. 导航到对话页：view.webContents.loadURL(convUrl)
3. 页面 JS 自动发起 /backend-api/conversation/{id} 请求（带正确 auth）
4. CDP 监听 Network.requestWillBeSent → 记录 requestId
5. CDP 监听 Network.responseReceived → 确认 status=200
6. CDP 监听 Network.loadingFinished → 延迟 500ms 后调用 Network.getResponseBody
7. 解析 JSON 响应中的 mapping 结构 → 提取消息
8. 如首次失败，1s 后重试一次
```

### 5.4 消息数据结构

ChatGPT API 返回的 JSON 结构：

```json
{
  "title": "...",
  "conversation_id": "uuid",
  "mapping": {
    "node-id": {
      "id": "...",
      "message": {
        "author": { "role": "user" },  // "user" | "assistant" | "system"
        "content": {
          "content_type": "text",
          "parts": ["消息文本内容", "..."]
        },
        "create_time": 1781485216.305
      },
      "parent": "...",
      "children": ["..."]
    }
  }
}
```

**关键细节**：
- `content` 是对象 `{content_type, parts}`，**不是**数组也不是字符串
- 文本内容在 `content.parts` 数组中，元素为字符串
- `author.role` 为 `system` 的节点（如根节点 `client-created-root`）需跳过
- 只提取 `role === 'user' || role === 'assistant'` 的节点
- 按 `message.create_time` 排序

### 5.5 CDP 时序要点

| 事件 | 时机 | 操作 |
|------|------|------|
| `Network.requestWillBeSent` | 请求发出前 | 记录 `requestId`，匹配目标 URL |
| `Network.responseReceived` | 响应头到达 | 记录状态码（仅日志） |
| `Network.loadingFinished` | 响应体完整接收 | **延迟 500ms** 后调用 `getResponseBody` |

> **注意**：在 `responseReceived` 时调用 `getResponseBody` 会返回 "No data found"，必须等待 `loadingFinished` 之后。

### 5.6 API 拦截（Preload）

Preload 中同时覆写了 `window.fetch` 和 `XMLHttpRequest.prototype`，但由于上下文隔离，两者**均不生效**。实际消息提取完全依赖 CDP 方案。

---

## 6. 各平台策略对比

| 特性 | 豆包 | 元宝 | DeepSeek | ChatGPT |
|------|------|------|----------|---------|
| **沙箱** | `false` | `true` | `false` | `false` |
| **侧边栏** | 滚动加载 + 折叠展开 | data-item-id + 分组 | 链接扫描（无懒加载） | 链接扫描（无懒加载） |
| **消息提取** | DOM 抓取 | DOM 抓取 | executeJavaScript + fetch | CDP Network 拦截 |
| **消息格式** | `textContent` | `.bubble__content` | `data.messages[].content` | `mapping[].message.content.parts` |
| **认证方式** | 页面内 cookie | 页面内 cookie | Bearer Token (localStorage) | 页面内 cookie (CDP 自动携带) |
| **虚拟滚动** | 是（`.list_items`） | 否 | 否 | 是（仅渲染 ~5 条） |
| **API 拦截生效** | 部分（preload 自身） | 部分（preload 自身） | 不生效（隔离世界） | 不生效（隔离世界） |

---

## 7. 关键技术挑战与解决

### 7.1 上下文隔离 (Context Isolation)

**问题**：Electron `contextIsolation: true` 导致 preload/executeJavaScript 与页面 JS 运行在不同世界，fetch/XHR 覆写不生效。

**影响**：
- 豆包/元宝：preload fetch 覆写仅对 preload 自身发起的请求生效，页面原生请求不受影响
- DeepSeek/ChatGPT：覆写完全不生效

**解决方案**：
- 豆包/元宝：依赖 DOM 抓取（无需 API 拦截）
- DeepSeek：`executeJavaScript` 注入 fetch + 手动传入 Bearer Token
- ChatGPT：CDP Network 层捕获（绕过隔离世界限制）

### 7.2 虚拟滚动

**问题**：豆包和 ChatGPT 使用虚拟列表，只渲染可见区域的 DOM 节点。

**影响**：DOM 抓取只能获取当前可见的 ~5 条消息。

**解决方案**：
- 豆包：DOM 抓取足够（消息在对话页内全部渲染）
- ChatGPT：CDP 捕获 API 响应获取完整数据

### 7.3 CDP 响应体时序

**问题**：`Network.getResponseBody` 在 `responseReceived` 事件时调用返回 "No data found"。

**原因**：响应头到达时响应体可能尚未完全接收。

**解决**：仅在 `loadingFinished` 事件后延迟 500ms 调用 `getResponseBody`，失败后 1s 重试一次。

### 7.4 Next.js Hydration 崩溃

**问题**：元宝使用 Next.js，`sandbox: false` 时 hydration 会崩溃。

**解决**：为元宝 BrowserView 启用 `sandbox: true`。

### 7.5 消息内容格式差异

| 平台 | content 格式 | 提取方式 |
|------|-------------|---------|
| 豆包 | `string` (textContent) | `el.textContent.trim()` |
| 元宝 | `string` (textContent) | `el.textContent.trim()` |
| DeepSeek | `string` 或 `{fragments: [...]}` | 拼接 fragments |
| ChatGPT | `{content_type, parts: string[]}` | `content.parts.join('\n')` |
