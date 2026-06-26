---
layout: demo-article
title: "DouXia — Own Your AI Conversations"
date: 2026-06-09
category: development
lang: en
slug: doujia
permalink: /en/demos/doujia.html
tags: ["Electron", "Vue", "AI", "Desktop App"]
description: "Turn your AI chat history into searchable, organized, exportable knowledge. Auto-capture conversations from Doubao, Yuanbao, DeepSeek & ChatGPT. Local-first, privacy-respecting."
demo_link: "#"
---

<div align="center">

# 🫛 DouXia — Own Your AI Conversations

**The desktop app that turns your scattered AI chats into organized, searchable, exportable knowledge.**

[Download for Windows](#download) · [Download for macOS](#download) · [中文介绍](doujia.zh.md)

</div>

---

## The Problem

You ask AI assistants dozens of questions every day — coding problems, research deep-dives, writing drafts, life advice. Over months, you've built up hundreds of valuable conversations across Doubao, Yuanbao, DeepSeek, ChatGPT, and others.

But all that knowledge is **trapped**:

- **Can't find it** — You remember asking about Docker networking last month, but good luck scrolling through hundreds of chats to find it
- **Can't export it** — No platform lets you bulk-export your conversations into a usable format
- **Can't organize it** — Conversations pile up in a single timeline with no way to tag, group, or prioritize
- **Can't clean up** — Deleting outdated chats one by one across multiple platforms? Nobody has time for that
- **Can't reference it** — When you need to reuse an answer, you're stuck copy-pasting line by line

The more you use AI, the worse this gets. Your best insights are scattered across platforms you don't control.

## The Solution

**DouXia** embeds your AI platforms directly inside a native desktop app. You chat as usual — DouXia quietly captures, stores, and organizes every conversation on your own computer. Search across all platforms at once, tag and categorize with AI assistance, export to Markdown or PDF, and clean up hundreds of chats in seconds.

Your conversations. Your computer. Your rules.

---

## Core Value

| What You Get | How It Works |
|---|---|
| **Never lose a conversation** | Auto-capture saves every chat in real time to your local SQLite database |
| **Find anything instantly** | Full-text search (FTS5) across all your AI conversations, all platforms |
| **Organize at scale** | AI-powered tagging, topic clustering, and knowledge graph visualization |
| **Export freely** | One-click export to Markdown, HTML, or PDF — your data, your format |
| **Extract real knowledge** | AI generates summaries and structured knowledge cards from scattered chats |
| **Works offline** | All data lives on your computer — search, browse, and export without internet |

---

## Key Features

### 1. Embedded AI Chat + Auto-Capture

Use Doubao, Yuanbao, DeepSeek, or ChatGPT directly inside DouXia — the experience is identical to using them in your browser. Every conversation is automatically captured and stored locally. No manual copying, no extra steps.

### 2. Unified Conversation Management

Browse, search, and filter all your AI conversations in one place — regardless of which platform they came from. Filter by date range, platform, status, or tags. Full-text search (FTS5) finds answers buried deep in long conversations.

### 3. Smart Organization

- **AI Auto-Tagging** — One click to analyze and tag conversations by topic
- **Topic Clustering** — Automatically group related conversations together
- **Knowledge Graph** — Visualize how your topics and ideas connect to each other
- **Tag Management** — Create custom tags with colors; browse conversations by tag

### 4. AI-Powered Knowledge Extraction

Turn fragmented Q&A sessions into structured knowledge:

- **AI Summary** — Generate a concise summary of any conversation
- **Knowledge Cards** — Extract structured notes from one or multiple conversations
- **Smart Cleanup** — AI recommends which conversations are outdated or low-value, so you can clean up in bulk

### 5. Flexible Export & Sharing

- Export individual conversations or entire collections as **Markdown**, **HTML**, or **PDF**
- Set a default export folder for one-click export
- **LAN sharing** — other devices on your local network can browse your knowledge base via browser
- Database backup and restore

### 6. Multi-Platform Support

| Platform | Capture | Delete | Status |
|----------|---------|--------|--------|
| Doubao (豆包) | DOM scraping + scroll loading | ✅ Permanent delete | ✅ Available |
| Yuanbao (元宝) | DOM scraping + React Fiber fallback | ✅ Permanent delete | ✅ Available |
| DeepSeek | API injection with Bearer token | ✅ Permanent delete | ✅ Available |
| ChatGPT | CDP network-layer interception | ⚠️ Archive only | ✅ Available |

> ChatGPT conversations are archived rather than permanently deleted due to API limitations.

---

## Quick Start

1. **Download** the installer for your platform from the [Download](#download) section
2. **Install and launch** DouXia
3. **Start chatting** — your AI platform loads right inside the app
4. **Capture conversations** — click the capture button or enable auto-capture in Settings
5. **Browse your knowledge** — switch to the Knowledge tab to search, organize, and export

---

<a name="download"></a>

## Download

| Platform | Download | Size | Requirements |
|----------|----------|------|--------------|
| Windows (x64) | [DouXia-Setup-x.x.x.exe](https://github.com/KylinLabAI/DouJia-App/releases/latest) | ~113 MB | Windows 10+ |
| macOS (Apple Silicon) | [DouXia-x.x.x-arm64.dmg](https://github.com/KylinLabAI/DouJia-App/releases/latest) | ~136 MB | macOS 11+ (M1/M2/M3/M4) |
| macOS (Intel) | [DouXia-x.x.x-x64.dmg](https://github.com/KylinLabAI/DouJia-App/releases/latest) | ~141 MB | macOS 11+ (Intel) |

> All releases: [GitHub Releases page](https://github.com/KylinLabAI/DouJia-App/releases)

---

## Privacy & Data

- **Your data stays on your device** — All conversations are stored locally in SQLite. Nothing is uploaded to any server, ever.
- **No account required** — DouXia works out of the box. No sign-up, no cloud sync, no tracking.
- **You control the AI** — Smart features (tagging, summaries, clustering) use your own API key. You decide which AI provider to use and when.
- **Works offline** — Core features (search, browse, export, organize) work without internet. You only need a connection when chatting with AI platforms.
- **Open source (MIT)** — The code is open. You can inspect, modify, and contribute.

---

## Roadmap

DouXia v1.0.0 is **stable and released**.

**Available now (v1.0.0):**
- Embedded chat for Doubao, Yuanbao, DeepSeek, and ChatGPT
- One-click and automatic conversation capture
- Full-text search (FTS5) and tag-based filtering
- Batch management (delete, archive, tag, export)
- Platform-side delete (Doubao, Yuanbao, DeepSeek)
- Markdown, HTML, and PDF export
- AI-powered tagging, summarization, and knowledge card extraction
- Topic clustering and knowledge graph visualization
- LAN sharing
- Database backup and restore
- Chinese & English interface

**Coming next:**
- Auto-update via electron-updater
- More AI provider options for smart features
- Conversation merge and deduplication
- Enhanced knowledge graph interactions

---

## Community & Support

- [Report an issue](https://github.com/KylinLabAI/DouJia-App/issues)
- [Release notes](https://github.com/KylinLabAI/DouJia-App/releases)

---

<div align="center">

**Ready to take control of your AI conversations?**

[Download DouXia](https://github.com/KylinLabAI/DouJia-App/releases/latest)

</div>
