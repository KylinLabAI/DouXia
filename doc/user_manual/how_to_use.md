---
layout: demo-article
title: "How to Use DouXia"
date: 2026-07-07
category: documentation
lang: en
slug: douxia-how-to-use
permalink: /en/docs/douxia-how-to-use.html
tags: ["Electron", "Vue", "AI", "Desktop App", "User Guide"]
description: "Step-by-step guide on how to use DouXia app — capture, organize, and export your AI conversations."
---

# How to Use DouXia

**A comprehensive guide to mastering DouXia — your AI conversation management tool.**

[中文使用指南](how_to_use.zh.md)

> **Note:** This guide is based on the product overview documentation and screenshot filenames. For the most accurate instructions, please verify against the actual application UI.

---

## Table of Contents

1. [Getting Started](#getting-started)
2. [Import Conversations](#import-conversations)
3. [Knowledge Management](#knowledge-management)
4. [AI-Powered Features](#ai-powered-features)
5. [Settings](#settings)
6. [About](#about)

---

<a name="getting-started"></a>

## 1. Getting Started

### Installation

1. Download the installer from [GitHub Releases](https://github.com/KylinLabAI/DouXia-App/releases/latest)
2. Run the installer and follow the prompts
3. Launch DouXia from your applications folder

### First Launch

When you first open DouXia:

1. Choose your preferred AI platform (Doubao, Yuanbao, DeepSeek, or ChatGPT)
2. Log in to your AI account within the embedded browser
3. Start chatting — conversations are automatically captured by default

---

<a name="import-conversations"></a>

## 2. Import Conversations

Before you can manage your knowledge, you need to import existing conversations from your AI platforms. The Import dialog allows you to bring your historical conversations into DouXia:

![Import](resources/DouXia_Knowledge_Import.png)

From this interface, you can select which platform to import from and configure the import scope (all conversations or recent ones only). Importing conversations creates the foundation for your knowledge base, enabling you to search, organize, and analyze your AI interactions across all platforms.

---

<a name="knowledge-management"></a>

## 3. Knowledge Management

Once you have imported conversations, the Knowledge tab is where you organize, search, and manage all your captured conversations.

### Knowledge Graph

The knowledge graph visualizes connections between your conversation topics:

![Knowledge Graph](resources/DouXia_Knowledge_Graph.png)

- Nodes represent conversation topics
- Edges show relationships between topics
- Click on nodes to view related conversations
- Use the zoom controls to explore the graph

### Topic Clusters

DouXia automatically groups related conversations into clusters:

![Topic Clusters](resources/DouXia_Knowledge_Topic_Clusters.png)

- Conversations are grouped by semantic similarity
- Each cluster shows a summary of the topic
- Click a cluster to view all conversations within it
- Rename clusters for better organization

### Filter Conversations

Use the filter panel to narrow down your conversation list:

![Filter](resources/DouXia_Knowledge_Filter.png)

**Available filters:**
- **Platform** — Filter by AI platform (Doubao, Yuanbao, DeepSeek, ChatGPT)
- **Date Range** — Select a specific time period
- **Tags** — Filter by custom tags
- **Status** — Filter by conversation status

### Delete Conversations

The Delete interface provides options for removing unwanted conversations:

![Delete](resources/DouXia_Knowledge_Delete.png)

Both single conversation deletion and batch deletion are supported, allowing you to efficiently manage your conversation archive.

---

<a name="ai-powered-features"></a>

## 4. AI-Powered Features

DouXia uses AI to help you extract value from your conversations.

### AI Summary

The AI Summary feature generates concise summaries of long conversations:

![AI Summary](resources/DouXia_Knowledge_AI_Summary.png)

When you select a conversation and trigger the summary, DouXia analyzes the content and generates a concise overview. The summary is saved alongside the conversation for quick reference.

### AI Notes (Knowledge Cards)

AI Notes extracts structured knowledge cards from conversations:

![AI Notes](resources/DouXia_Knowledge_AI_Notes.png)

This feature analyzes one or more conversations and extracts key points, actionable items, and insights into structured notes. You can review and edit the generated content before saving to your knowledge base.

### AI Recommended Delete

AI Recommended Delete helps identify low-value conversations for cleanup:

![AI Recommend Delete](resources/DouXia_Knowledge_AI_Recommend_Delete.png)

The AI analyzes all your conversations and recommends which ones are outdated or low-value. You can review these recommendations and delete conversations in bulk.

---

<a name="settings"></a>

## 5. Settings

Customize DouXia to fit your workflow.

### AI Configuration

Configure the AI service used for smart features:

![AI Config](resources/DouXia_Settings_AI_Config.png)

- Set your API key for AI services
- Configure model parameters (temperature, max tokens)
- Choose between different AI providers

### AI Platform

Manage connected AI platforms:

![AI Platform](resources/DouXia_Settings_AI_Platform.png)

- Enable/disable specific AI platforms
- Configure platform-specific settings
- Set default platform for new sessions

### Data Folder

Set where your data is stored:

![Data Folder](resources/DouXia_Settings_Data_Folder.png)

- Choose the directory for your SQLite database
- View database size and storage usage
- Move database to a different location

### File Export Folder

Configure default export location:

![File Export Folder](resources/DouXia_Settings_File_Export_Folder.png)

- Set a default folder for exports
- Choose export format (Markdown, HTML, PDF)
- Configure export options (include timestamps, format style)

### Auto Import Settings

Set up automatic import rules:

![Import Auto](resources/DouXia_Settings_Import_Auto.png)

- Enable/disable automatic import
- Set import frequency
- Configure which platforms to auto-import from

### LAN Sharing

Share your knowledge base on your local network:

![LAN Share](resources/DouXia_Settings_Lan_Share.png)

- Enable LAN sharing
- Set the port number
- Share the URL with other devices on your network
- Other devices can browse your knowledge via any web browser

### Language Settings

Switch between English and Chinese interface:

![Language](resources/DouXia_Settings_Language.png)

- Choose between English and Chinese
- Changes take effect immediately
- All UI text and menus are translated

---

<a name="about"></a>

## 6. About

View information about DouXia:

![About](resources/DouXia_About.png)

- Current version number
- Project website and GitHub repository
- License information (MIT)
- Credits and acknowledgments

---

## Quick Reference

| Action | Location |
|--------|----------|
| Start a new chat | Chat tab → Select platform |
| Capture conversation | Chat tab → Capture button |
| Import conversations | Knowledge tab → Import button |
| Search conversations | Knowledge tab → Search bar |
| Filter conversations | Knowledge tab → Filter button |
| Generate summary | Knowledge tab → AI Summary |
| Export conversations | Knowledge tab → Export button |
| Configure settings | Settings tab |
| Switch language | Settings → Language |

---

## Need Help?

- [Report an issue](https://github.com/KylinLabAI/DouXia-App/issues)
- [Check releases](https://github.com/KylinLabAI/DouXia-App/releases)
