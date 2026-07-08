---
layout: demo-article
title: "豆匣使用指南"
date: 2026-07-07
category: documentation
lang: zh
slug: douxia-how-to-use-zh
permalink: /zh/docs/douxia-how-to-use.html
tags: ["Electron", "Vue", "AI", "桌面应用", "使用指南"]
description: "豆匣应用使用指南 — 采集、整理、导出你的 AI 对话。"
---

# 豆匣使用指南

**豆匣 — 你的 AI 对话管理工具完全指南。**

[English Guide](how_to_use.md)

> **注意：** 本指南基于产品概述文档和截图文件名编写。为确保准确性，请对照实际应用界面进行验证。

---

## 目录

1. [快速入门](#快速入门)
2. [导入对话](#导入对话)
3. [知识管理](#知识管理)
4. [AI 智能功能](#ai-智能功能)
5. [设置](#设置)
6. [关于](#关于)

---

<a name="快速入门"></a>

## 1. 快速入门

### 安装

1. 从 [GitHub Releases](https://github.com/KylinLabAI/DouXia-App/releases/latest) 下载安装包
2. 运行安装程序并按照提示操作
3. 从应用程序文件夹启动豆匣

### 首次启动

第一次打开豆匣时：

1. 选择你常用的 AI 平台（豆包、元宝、DeepSeek 或 ChatGPT）
2. 在内嵌浏览器中登录你的 AI 账号
3. 开始对话 — 默认会自动采集所有对话

---

<a name="导入对话"></a>

## 2. 导入对话

在管理知识之前，你需要先从 AI 平台导入已有对话。导入对话框允许你将历史对话导入到豆匣中：

![导入](resources/DouXia_Knowledge_Import.png)

在此界面中，你可以选择要导入的平台并配置导入范围（所有对话或仅最近对话）。导入对话是构建知识库的基础，只有导入后才能跨平台搜索、整理和分析你的 AI 交互记录。

---

<a name="知识管理"></a>

## 3. 知识管理

导入对话后，知识管理页面是你整理、搜索和管理所有已采集对话的地方。

### 知识图谱

知识图谱可视化展示对话主题之间的关联：

![知识图谱](resources/DouXia_Knowledge_Graph.png)

- 节点代表对话主题
- 连线表示主题之间的关系
- 点击节点查看相关对话
- 使用缩放控件探索图谱

### 主题聚类

豆匣自动将相关对话分组到聚类中：

![主题聚类](resources/DouXia_Knowledge_Topic_Clusters.png)

- 对话按语义相似度自动分组
- 每个聚类显示主题摘要
- 点击聚类查看其中的所有对话
- 可重命名聚类以便更好地组织

### 筛选对话

使用筛选面板缩小对话列表范围：

![筛选](resources/DouXia_Knowledge_Filter.png)

**可用筛选条件：**
- **平台** — 按 AI 平台筛选（豆包、元宝、DeepSeek、ChatGPT）
- **时间范围** — 选择特定时间段
- **标签** — 按自定义标签筛选
- **状态** — 按对话状态筛选

### 删除对话

删除界面提供了移除不需要对话的选项：

![删除](resources/DouXia_Knowledge_Delete.png)

支持单条对话删除和批量删除，让你可以高效地管理对话存档。

---

<a name="ai-智能功能"></a>

## 4. AI 智能功能

豆匣利用 AI 帮助你从对话中提取价值。

### AI 摘要

AI 摘要功能为长对话生成简明摘要：

![AI 摘要](resources/DouXia_Knowledge_AI_Summary.png)

当你选择一条对话并触发摘要生成时，豆匣会分析内容并生成简洁的概述。摘要随对话保存，便于快速查阅。

### AI 笔记（知识卡片）

AI 笔记从对话中提取结构化知识卡片：

![AI 笔记](resources/DouXia_Knowledge_AI_Notes.png)

此功能分析一条或多条对话，并将关键点、可操作项和见解提取为结构化笔记。你可以在保存到知识库之前查看和编辑生成的内容。

### AI 推荐删除

AI 推荐删除帮助识别低价值对话以便清理：

![AI 推荐删除](resources/DouXia_Knowledge_AI_Recommend_Delete.png)

AI 分析所有对话并推荐哪些对话已过期或价值不高。你可以查看这些推荐并批量删除对话。

---

<a name="设置"></a>

## 5. 设置

根据你的工作流程自定义豆匣。

### AI 配置

配置用于智能功能的 AI 服务：

![AI 配置](resources/DouXia_Settings_AI_Config.png)

- 设置 AI 服务的 API 密钥
- 配置模型参数（温度、最大 tokens）
- 在不同 AI 服务商之间选择

### AI 平台

管理已连接的 AI 平台：

![AI 平台](resources/DouXia_Settings_AI_Platform.png)

- 启用/禁用特定 AI 平台
- 配置平台特定设置
- 设置新会话的默认平台

### 数据文件夹

设置数据存储位置：

![数据文件夹](resources/DouXia_Settings_Data_Folder.png)

- 选择 SQLite 数据库的存储目录
- 查看数据库大小和存储空间使用情况
- 将数据库移动到其他位置

### 文件导出文件夹

配置默认导出位置：

![文件导出文件夹](resources/DouXia_Settings_File_Export_Folder.png)

- 设置导出的默认文件夹
- 选择导出格式（Markdown、HTML、PDF）
- 配置导出选项（包含时间戳、格式样式）

### 自动导入设置

设置自动导入规则：

![自动导入](resources/DouXia_Settings_Import_Auto.png)

- 启用/禁用自动导入
- 设置导入频率
- 配置要自动导入的平台

### 局域网分享

在本地网络上分享你的知识库：

![局域网分享](resources/DouXia_Settings_Lan_Share.png)

- 启用局域网分享
- 设置端口号
- 与网络上的其他设备分享 URL
- 其他设备可通过任何浏览器浏览你的知识库

### 语言设置

在中英文界面之间切换：

![语言设置](resources/DouXia_Settings_Language.png)

- 在中文和英文之间选择
- 更改立即生效
- 所有 UI 文本和菜单都会翻译

---

<a name="关于"></a>

## 6. 关于

查看豆匣相关信息：

![关于](resources/DouXia_About.png)

- 当前版本号
- 项目网站和 GitHub 仓库
- 许可证信息（MIT）
- 致谢和鸣谢

---

## 快速参考

| 操作 | 位置 |
|------|------|
| 开始新对话 | 聊天页面 → 选择平台 |
| 采集对话 | 聊天页面 → 采集按钮 |
| 导入对话 | 知识页面 → 导入按钮 |
| 搜索对话 | 知识页面 → 搜索栏 |
| 筛选对话 | 知识页面 → 筛选按钮 |
| 生成摘要 | 知识页面 → AI 摘要 |
| 导出对话 | 知识页面 → 导出按钮 |
| 配置设置 | 设置页面 |
| 切换语言 | 设置 → 语言 |

---

## 需要帮助？

- [反馈问题](https://github.com/KylinLabAI/DouXia-App/issues)
- [查看更新日志](https://github.com/KylinLabAI/DouXia-App/releases)
