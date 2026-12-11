﻿# DouXia — Demo Documentation

[中文介绍](demo.zh.md)

![DouXia Logo](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/logo_256.png)

---

## I. Product Overview

DouXia (Chinese: 豆匣) is an AI knowledge management desktop app that turns scattered AI conversations across Doubao, Yuanbao, DeepSeek, and ChatGPT into organized, searchable, exportable knowledge. It embeds AI platforms directly inside a native desktop app, automatically capturing every conversation to a local SQLite database, then helping users search, organize, extract, and reuse knowledge — all stored on the user's own computer.

### 1.1 Core Value

| Value Dimension | Description | Interface Preview |
|-----------------|-------------|-------------------|
| **Never lose a conversation** | Auto-capture saves every chat in real time to the local SQLite database | ![Import](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Import.png) |
| **Find anything instantly** | Full-text search (FTS5) across all AI conversations, all platforms | ![Filter](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Filter.png) |
| **Organize at scale** | AI-powered tagging, topic clustering, and knowledge graph visualization | ![Graph](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Graph.png) |
| **Extract real knowledge** | AI summaries and structured knowledge cards from scattered chats | ![AI Summary](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_AI_Summary.png) |

### 1.2 Applicable Users

DouXia is a single-user desktop app for individuals who rely heavily on AI assistants:

| User Type | Core Use Case | Interface Example |
|-----------|---------------|-------------------|
| **AI Power Users** | Capture and search daily AI conversations across multiple platforms | ![Knowledge Graph](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Graph.png) |
| **Researchers** | Organize research Q&A into a searchable, structured knowledge base | ![AI Notes](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_AI_Notes.png) |
| **Developers** | Retrieve past coding solutions and export them for reuse | ![Export Settings](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_File_Export_Folder.png) |
| **Writers** | Collect writing drafts and AI suggestions for later reference | ![Topic Clusters](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Topic_Clusters.png) |

---

## II. Business Process Overview

```
Connect AI Platform → Chat & Auto-Capture → Import History
    ↓
Search & Filter → Organize (Tags / Clusters / Graph)
    ↓
AI Extract Knowledge (Summary / Knowledge Cards) → Smart Cleanup
    ↓
Export (Markdown / HTML / PDF) → LAN Share / Backup
```

| Phase | Operating Role | Core Action |
|-------|----------------|-------------|
| **Connect & Capture** | User | Log in to AI platform inside DouXia, chat auto-captured |
| **Import History** | User | Import existing conversations from supported platforms |
| **Search & Organize** | User | Full-text search, filter, tag, cluster, visualize graph |
| **AI Knowledge Extraction** | AI | Generate summaries and structured knowledge cards |
| **AI Cleanup** | AI | Recommend cleanup actions (delete / archive / merge) |
| **Export & Share** | User | Export to Markdown/HTML/PDF, share via LAN, backup database |

---

## III. Feature Details

### 3.1 Knowledge Management

#### 3.1.1 Import Conversations

Bring your existing conversations into DouXia from any supported AI platform. Select the source platform and import scope (all conversations or recent ones):

![Import Conversations](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Import.png)

Importing conversations creates the foundation for your knowledge base, enabling search, organization, and analysis across all platforms.

#### 3.1.2 Knowledge Graph

The knowledge graph visualizes connections between your conversation topics. Nodes represent topics, edges show relationships, and clicking nodes navigates to related conversations:

![Knowledge Graph](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Graph.png)

#### 3.1.3 Topic Clusters

DouXia automatically groups related conversations into clusters by semantic similarity. Each cluster shows a topic summary and can be renamed for better organization:

![Topic Clusters](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Topic_Clusters.png)

#### 3.1.4 Filter Conversations

The filter panel narrows down the conversation list by platform, date range, tags, and status:

![Filter](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Filter.png)

#### 3.1.5 Delete Conversations

Both single and batch deletion are supported for efficient archive management:

![Delete](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_Delete.png)

---

### 3.2 AI-Powered Features

#### 3.2.1 AI Summary

AI Summary generates a concise overview of long conversations, saved alongside the conversation for quick reference:

![AI Summary](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_AI_Summary.png)

#### 3.2.2 Extract Card (Knowledge Cards)

Extract Card distills structured knowledge cards — key points, actionable items, and insights — from one or multiple conversations. Generated content can be reviewed and edited before saving:

![AI Notes](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_AI_Notes.png)

#### 3.2.3 Smart Cleanup

AI analyzes the conversation history and recommends cleanup actions — delete, archive, or merge. Users review the suggestions and apply or ignore them:

![Smart Cleanup](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Knowledge_AI_Recommend_Delete.png)

---

### 3.3 Settings

#### 3.3.1 AI

Configure the AI service used for smart features — pick a provider (doubao / qwen / deepseek / openai / anthropic) and enter its Base URL, model and API key. Credentials are stored per provider; temperature and max tokens use built-in defaults.

![AI Config](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_AI_Config.png)

#### 3.3.2 AI Platform

Manage connected AI platforms (Settings → AI → Platform Management) — enable or disable the platforms shown in the sidebar:

![AI Platform](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_AI_Platform.png)

#### 3.3.3 Data Management (Data & Export)

Choose the SQLite database directory, view database size and storage usage, and move the database to a different location:

![Data Management](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_Data_Folder.png)

#### 3.3.4 Export Settings (Default Export Directory)

Set a default export directory so exports save without prompting — the format (Markdown, HTML, PDF) is chosen at export time:

![Export Settings](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_File_Export_Folder.png)

#### 3.3.5 Auto-Capture

Toggle auto-capture on to save conversations automatically once they complete
(Settings → General). There is no import schedule or per-platform selection.

![Auto-Capture](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_Import_Auto.png)

#### 3.3.6 LAN Sharing

Share your knowledge base on the local network (Settings → General → LAN Sharing) — turn sharing on to get a shareable URL that other devices can open in a web browser:

![LAN Share](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_Lan_Share.png)

#### 3.3.7 Language Settings

Switch between English and Chinese interface; changes take effect immediately:

![Language](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_Settings_Language.png)

---

### 3.4 About

View application information — app name, current version and build commit:

![About](https://gitee.com/KylinLab/DouXia/raw/master/demo/resources/DouXia_About.png)

---

## IV. Technical Architecture

### 4.1 Overall Architecture

DouXia adopts a local-first desktop architecture:

- **Desktop Application**: Native desktop app (Electron) embedding AI platform webviews
- **Storage Layer**: Local SQLite database with FTS5 full-text search index
- **Capture/Import Layer**: Doubao import via the main-process IM API (`recent_conv`); DOM scraping for Yuanbao live capture and sidebar enumeration; API injection with Bearer token (DeepSeek); network-layer fetch/XHR interception (ChatGPT)
- **AI Pipeline**: User-configured AI provider for tagging, summarization, clustering, and knowledge card extraction
- **Sharing Layer**: Local HTTP server for LAN browser-based knowledge base browsing

### 4.2 Technical Highlights

| Technical Highlight | Description |
|---------------------|-------------|
| **Local-first storage** | All conversations stored in local SQLite — no server uploads, ever |
| **FTS5 full-text search** | Instant search across all platforms and conversations |
| **Platform-specific capture** | Tailored capture strategy per AI platform for reliable extraction |
| **User-owned AI key** | Smart features use the user's own API key — full control over provider and cost |
| **Offline-capable** | Core features (search, browse, export, organize) work without internet |

---

## V. Business Scale and Constraints

| Item | Description |
|------|-------------|
| Applicable scale | Individual users with hundreds to thousands of AI conversations across platforms |
| Supported platforms | Doubao, Yuanbao, DeepSeek, ChatGPT (capture + permanent delete) |
| System requirements | Windows 10+ or macOS 11+ (Apple Silicon / Intel) |
| AI feature dependency | Smart features (tagging, summaries, clustering) require a configured AI API key |
| Data storage | Local disk only; storage size depends on conversation volume |
| Network dependency | Core features work offline; chat and capture require internet to reach AI platforms |

---

## VI. Summary

DouXia digitizes the full lifecycle of AI conversation knowledge for individuals — from capture and import, through search and organization, to AI-powered extraction and cleanup, and finally to export and sharing.

Core value: **Your conversations. Your computer. Your rules.** — DouXia turns months of fragmented AI Q&A into a structured, searchable, reusable personal knowledge base that never leaves your device.

> **System Name**: 豆匣 DouXia AI 知识库收纳工具
> **Core Vision**: Turn scattered AI conversations into organized, searchable, exportable knowledge stored locally.
