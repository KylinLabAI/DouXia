﻿---
title: "豆匣 DouXia：把散落的 AI 对话变成可复用的本地知识库"
platform: juejin
language: zh-CN
date: 2026-07-19
description: "豆匣 DouXia 通过内嵌 AI 平台并自动捕获对话，将跨平台碎片化对话变成本地可搜索、可整理、可导出的个人知识库。"
keywords: ["豆匣", "DouXia", "AI 对话", "知识管理", "桌面应用"]
tags: ["AI", "效率工具", "知识管理", "桌面应用"]
category: Tech
word_count: 1500
author: "kylinlab.tech"
juejin_category: "前端"
juejin_tags: ["AI", "效率工具", "知识管理", "桌面应用", "Electron"]
---

# 豆匣 DouXia：把散落的 AI 对话变成可复用的本地知识库

## TL;DR（先给结论）

- 豆匣将豆包、元宝、DeepSeek、ChatGPT 内嵌到桌面应用，对话自动捕获到本地 SQLite
- 全文搜索（FTS5）跨所有平台一次搜遍，深藏的答案也能秒找
- AI 自动打标签、话题聚类、知识图谱可视化，对话变知识结构
- 一键导出 Markdown/HTML/PDF，支持局域网分享
- 所有数据留在本机，不上传任何服务器

## 背景

作为重度 AI 用户，我在豆包、元宝、DeepSeek、ChatGPT 上积累了数百条对话。这些对话散落在不同平台，搜不了、整理不了、也导不出。当我想复用上个月某次对话里的答案时，只能一条条翻找——AI 用得越多，知识越散。

## 功能特性

豆匣 DouXia 是一款桌面应用，把 AI 平台直接内嵌进来，你照常对话，它在本地悄然捕获、存储并整理每一条对话。

- **内嵌 AI 对话 + 自动捕获**：在豆匣中直接使用豆包、元宝、DeepSeek、ChatGPT，对话实时自动捕获到本地 SQLite
- **统一对话管理**：一处浏览、全文搜索（FTS5）、筛选所有 AI 对话，不受平台限制
- **智能整理**：AI 自动打标签、话题聚类、知识图谱可视化、自定义标签管理
- **AI 知识抽取**：精炼摘要 + 结构化知识卡片 + 智能推荐清理低价值对话
- **灵活导出与分享**：一键导出 Markdown/HTML/PDF，支持局域网分享及数据库备份/恢复
- **离线可用**：所有数据保存在本机，搜索、浏览、导出无需联网

## 技术实现

- **桌面端**：原生桌面应用（Electron）
- **存储**：本地 SQLite 数据库 + FTS5 全文搜索
- **AI 流水线**：用户自配 AI 服务商，用于打标签、摘要、知识卡片抽取
- **捕获/导入策略**：按平台差异化——豆包走主进程 IM API、元宝走 DOM 抓取、API 注入（Bearer token）、网络层请求拦截（fetch/XHR）
- **分享**：基于局域网的浏览器知识库浏览

| 平台 | 捕获方式 | 删除 |
|------|----------|------|
| 豆包 | 主进程 IM API（`recent_conv`） | 永久删除 |
| 元宝 | DOM 抓取 + React Fiber 兜底 | 永久删除 |
| DeepSeek | API 注入 + Bearer token | 永久删除 |
| ChatGPT | 网络层请求拦截（fetch/XHR） | 永久删除 |

## 使用指南

1. 从 GitHub Releases 下载安装包（Windows 或 macOS）
2. 运行安装程序并按提示操作
3. 启动豆匣，选择偏好的 AI 平台并登录
4. 开始对话——默认自动捕获
5. 在"知识"标签页搜索、筛选与整理

## 总结

豆匣把跨平台的碎片化 AI 对话，变成一个本地、可搜索、可整理、可导出的个人知识库。数据始终留在你的电脑上，不上传任何服务器。你的对话，你的电脑，你做主。

下载：https://github.com/KylinLabAI/DouXia-App/releases/latest

---
作者简介：kylinlab.tech
GitHub：https://github.com/KylinLabAI

大家在开发中遇到过类似问题吗？评论区交流～