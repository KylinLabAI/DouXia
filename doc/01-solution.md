# 豆匣 (DouXia) — 技术方案

## 1. 需求摘要

| 需求编号 | 需求简述 | 对应架构组件 |
|----------|----------|--------------|
| §3.1 | 在应用内使用 AI 平台 | 内嵌浏览器模块 + 平台引擎层 |
| §3.2 | 对话采集 | 采集引擎（各平台适配） |
| §3.3 | 对话浏览与搜索 | 管理界面 + 数据层 |
| §3.4 | 批量管理与清理 | 管理界面 + 数据层 + 内嵌浏览器模块 |
| §3.5 | 标签与分类 | 数据层 + AI 引擎 |
| §3.6 | 知识组织 | AI 引擎 + 数据层 |
| §3.7 | 对话导出与引用 | 导出模块 |
| §3.8 | 设置与偏好 | 配置模块 |
| §4 性能 | 千级对话秒级响应 | 数据层（FTS5） |
| §4 隐私 | 数据本地存储 | 本地数据库 |
| §4 离线 | 管理/搜索/导出离线可用 | 本地数据库 + 离线渲染 |

## 2. 技术架构

### 2.1 技术栈选型

| 层级 | 技术选择 | 版本 | 选型理由 | 版本选择依据 |
|------|----------|------|----------|--------------|
| 桌面框架 | Electron | 33.x LTS | 内嵌浏览器（BrowserView）加载多个 AI 平台网页 + Node.js 主进程处理数据，单应用同时承载多平台浏览和本地管理 | LTS 稳定版，Chromium 内核兼容各平台网页 |
| 构建工具 | electron-vite | 3.x | Electron 专属 Vite 集成，统一管理 main/preload/renderer 三端构建 | 社区活跃，electron-forge 替代方案更重但灵活度低 |
| 前端框架 | Vue 3 | 3.5.x | Composition API 适合中等复杂度管理界面，生态成熟 | 稳定版，长期维护 |
| UI 组件库 | Element Plus | 2.9.x | 表格、批量操作、表单、标签等管理类组件开箱即用 | 与 Vue 3 配套的主流企业级组件库 |
| 数据库 | better-sqlite3 | 11.x | 同步 API 简洁可靠，内嵌零部署，支持 FTS5 全文搜索满足千级对话秒级搜索需求 | Node.js 生态最快的 SQLite 绑定 |
| AI 引擎 | 豆包 API / Qwen API | — | 用于自动分类、摘要、清理建议、知识提炼。两套 API 用户可选，降低单一供应商依赖 | 用户自选，通过配置切换 |
| 打包分发 | electron-builder | 25.x | 生成 Windows .exe 安装包（NSIS），支持自动更新 | 社区最广泛使用的 Electron 打包工具 |

### 2.2 系统架构图

```mermaid
flowchart LR
  main["Main Process<br/>Node.js 主进程"]
  main --> engine_layer["平台引擎层<br/>VendorEngine 抽象"]
  engine_layer --> doubao_engine["DoubaoEngine<br/>豆包适配"]
  engine_layer --> yuanbao_engine["YuanbaoEngine<br/>元宝适配"]
  engine_layer --> deepseek_engine["DeepseekEngine<br/>DeepSeek 适配"]
  engine_layer --> chatgpt_engine["GptEngine<br/>ChatGPT 适配"]
  main --> browser_view["内嵌浏览器模块<br/>多 BrowserView"]
  main --> data_layer["数据层<br/>better-sqlite3"]
  main --> ai_engine["AI 引擎<br/>豆包API / Qwen API"]
  main --> renderer["管理界面<br/>Vue 3 Renderer"]
  main --> export_mod["导出模块"]
  main --> config_mod["配置模块"]
  browser_view -->|"preload 采集脚本"| main
  renderer -->|"IPC 通信"| main
```

### 2.3 模块划分

| 模块 | 职责 | 输入/输出 |
|------|------|-----------|
| 内嵌浏览器模块 | 加载 AI 平台网页，提供正常的使用体验；注入 preload 脚本实现数据采集；执行页面操作实现远程删除。支持多个 BrowserView 同时加载不同平台 | 输入：AI 平台 URL / 输出：对话数据（JSON）、删除操作结果 |
| 平台引擎层 | 抽象不同 AI 平台的差异（URL、采集选择器、删除API、协议字段），提供统一接口 | 输入：平台名称 / 输出：采集、删除、导航等能力 |
| 采集引擎 | 接收 preload 脚本发来的对话数据，解析、去重、写入数据库。通过平台引擎获取平台特定的解析规则 | 输入：原始对话 JSON / 输出：结构化对话记录入库 |
| 数据层 | 提供 SQLite 数据存储，支持 CRUD、FTS5 全文搜索、标签关联 | 输入：查询条件 / 输出：对话、消息、标签等数据 |
| AI 引擎 | 调用豆包 API 或 Qwen API 进行自动分类、摘要生成、清理建议、知识提炼 | 输入：对话文本 / 输出：标签建议、摘要文本、清理建议列表、知识卡片 |
| 管理界面 | Vue 3 渲染的管理界面，提供对话列表、搜索、批量操作、标签管理、知识卡片等功能 | 输入：用户操作 / 输出：IPC 请求到主进程 |
| 导出模块 | 将对话渲染为 Markdown / HTML / PDF 文件，生成引用片段 | 输入：对话 ID / 输出：文件 |
| 配置模块 | 管理用户设置（AI 引擎选择、API Key、数据路径、采集策略） | 输入：用户设置 / 输出：持久化配置 |

## 3. 数据模型概览

### 3.1 核心实体关系

```mermaid
flowchart LR
  conv["对话<br/>Conversation"] --> msg["消息<br/>Message"]
  conv --> ct["对话-标签<br/>关联"]
  ct --> tag["标签<br/>Tag"]
  conv --> kc["知识卡片<br/>KnowledgeCard"]
```

- **对话 (Conversation)**：一次完整的豆包聊天会话，包含标题、来源、状态、摘要等。
- **消息 (Message)**：对话中的单条消息，区分用户提问和 AI 回答，按顺序排列。
- **标签 (Tag)**：用户定义或 AI 推荐的分类标签，与对话多对多关联。
- **知识卡片 (KnowledgeCard)**：从多个相关对话中提炼出的精华笔记。

### 3.2 数据流向

```
采集方向：豆包网页 → preload 脚本 → IPC → 采集引擎 → SQLite
管理方向：管理界面 → IPC → 数据层 → SQLite
删除同步：管理界面 → IPC → 主进程 → BrowserView executeJavaScript → 豆包页面
AI 处理：数据层读取对话 → AI 引擎 → 结果写回数据层
导出方向：数据层读取对话 → 导出模块 → 文件系统
```

## 4. 部署方案

### 4.1 部署架构

单机桌面应用，无服务器依赖。用户双击安装包完成安装，应用自包含所有运行时。

- Windows：electron-builder 打包为 NSIS 安装包（约 113 MB）
- macOS（Apple Silicon）：打包为 .dmg（约 136 MB）
- macOS（Intel）：打包为 .dmg（约 141 MB）
- SQLite 数据库文件存储在用户数据目录（`%APPDATA%/douxia/` 或 `~/Library/Application Support/douxia/`）
- 配置文件同目录存储

### 4.2 环境规划

| 环境 | 用途 | 说明 |
|------|------|------|
| 开发环境 | 本地开发调试 | `electron-vite dev` 热重载 |
| 测试环境 | 自动化测试 | Vitest 单元测试 + Playwright E2E |
| 生产环境 | 用户电脑 | electron-builder 打包的 .exe 安装包 |

### 4.3 扩展策略

- 数据量扩展：SQLite 单文件可支持百万级记录，远超个人使用场景（数千条对话）。无需考虑数据库扩展。
- 功能扩展：模块化设计，AI 引擎通过接口抽象，后续可增加更多 LLM 提供商。平台引擎层通过 VendorEngine 接口抽象，新增 AI 平台只需实现一个新的 Engine 类。
- **平台扩展**：Electron 天然跨平台，已支持 Windows 和 macOS（Apple Silicon + Intel）。

## 5. 风险与应对

| 风险类型 | 风险描述 | 影响 | 应对措施 |
|----------|----------|------|----------|
| 技术 | 豆包网页前端频繁更新导致采集脚本失效 | 采集功能中断 | 优先使用网络请求拦截（API 级别，比 DOM 更稳定）；DOM 监听作为降级方案；设计采集适配层便于快速更新 |
| 技术 | 豆包检测到非标准浏览器环境并限制访问 | 无法正常使用豆包 | Electron BrowserView 使用标准 Chromium 内核，User-Agent 与普通浏览器一致；保持最小化注入 |
| 技术 | better-sqlite3 需要 native rebuild 以匹配 Electron 版本 | 构建失败 | 使用 electron-rebuild 自动处理；CI 流水线预构建验证 |
| 集成 | 豆包 API / Qwen API 变更或收费调整 | AI 功能不可用或成本上升 | 双引擎可选架构，用户可随时切换；AI 功能为增值功能，核心功能不依赖 AI |
| 运维 | 数据库文件损坏导致数据丢失 | 用户数据丢失 | 提供数据库备份/恢复功能；定期自动备份到用户指定目录 |
| 规模 | 单用户数据量极大时（万级对话）搜索变慢 | 用户体验下降 | FTS5 全文搜索索引；分页加载；后台异步建索引 |
