# Release Prompt / 发布提示

When the user asks to publish a new release, follow these steps:

当用户要求发布新版本时，按以下步骤操作：

---

## Release Process / 发布流程

### 1. Get Changelog / 获取变更记录

Compare the previous tag (e.g., `v1.0.0`) with the latest commit:

比较上一个 tag（例如 `v1.0.0`）与当前最新 commit 之间的所有提交：

```bash
git log v1.0.0..HEAD --oneline --no-merges
```

### 2. Summarize Changes / 汇总变更摘要

Write the summary in **both English and Chinese**. The approach differs for initial release vs. later releases:

用**中英双语**编写摘要。初始版本和后续版本的策略不同：

#### Initial Release (e.g. v1.0.0) / 初始版本

**Do NOT rely on commit messages alone** — the initial commit history often lacks context. Instead, synthesize from docs and source code to describe **what the app is and what it does**:

**不要仅依赖 commit 信息** —— 初始版本的 commit 记录通常缺少上下文。应结合文档和源码，描述**这个应用是什么、能做什么**：

- Read `doc/` for product positioning and feature overview / 阅读 `doc/` 了解产品定位和功能概览
- Read `README.md` and any product pages / 阅读 README 和产品页面
- Scan the vendor engines to identify supported platforms / 扫描厂商引擎确认支持的平台
- **Do NOT include a "Bug Fixes" section** — no prior release exists, everything is new / **不要包含"问题修复"分类** —— 没有前一个版本，一切都是新的

#### Later Releases (e.g. v1.0.1, v1.1.0) / 后续版本

Commit messages between the previous tag and HEAD are sufficient:

上一个 tag 到 HEAD 之间的 commit 信息即可覆盖：

```bash
git log <previous_tag>..HEAD --oneline --no-merges
```

Categorize the filtered commits using:

| Emoji | Category / 分类 |
|-------|-----------------|
| ✨ | New Features / 新增功能 |
| 🐛 | Bug Fixes / 问题修复 |
| ⚡ | Performance / 性能优化 |
| 🎨 | UI/UX / 界面改进 |

**Exclude / 排除** the following internal tasks (not user-facing / 不对用户可见)：

- Test additions/modifications / 测试用例添加/修改
- Documentation updates / 文档更新
- CI/CD configuration changes / CI/CD 配置变更
- Code refactoring (no functional change) / 代码重构（无功能变化）
- Dev tooling configuration / 开发工具配置

### 3. Update package.json Version / 更新 package.json 版本号

Update the `version` field in `douxia-app/package.json` to match the release version (without the `v` prefix). This is required because `electron-builder` reads the version from `package.json` to generate the installer filename (e.g., `douxia-1.0.1-setup.exe`).

将 `douxia-app/package.json` 中的 `version` 字段更新为目标版本号（去掉 `v` 前缀）。这是必须的，因为 `electron-builder` 从 `package.json` 读取版本号来生成安装包文件名（如 `douxia-1.0.1-setup.exe`）。

```bash
# Example / 示例 (v1.0.1):
# Change "version": "1.0.0" → "version": "1.0.1" in douxia-app/package.json
```

Commit the version bump before creating the tag:

提交版本号变更，然后再创建 tag：

```bash
git add douxia-app/package.json
git commit -m "chore: bump version to 1.0.1"
```

### 4. Create Annotated Tag / 创建带注释的 tag

Use the bilingual summary as the tag message. Write the English section first, then the Chinese section, separated by `---`.

用双语摘要作为 tag message。先写英文部分，再写中文部分，用 `---` 分隔。

**Template / 模板**：

*Initial release / 初始版本 (v1.0.0) — no Bug Fixes, describe the app itself:*

```bash
git tag -a v1.0.0 -m "v1.0.0

## What's New

### ✨ Features
- Initial release of <app name> — <one-line description of what the app does>
- <key capability 1>
- <key capability 2>
- ...

---

## 更新内容

### ✨ 功能特性
- <应用名称> 首个正式版本 —— <一句话描述应用功能>
- <核心能力 1>
- <核心能力 2>
- ...
"
```

*Later release / 后续版本 (v1.0.1+) — categorize from commits:*

```bash
git tag -a v1.0.1 -m "v1.0.1

## What's New

### ✨ New Features
- Feature A
- Feature B

### 🐛 Bug Fixes
- Fix issue X

---

## 更新内容

### ✨ 新增功能
- 功能 A
- 功能 B

### 🐛 问题修复
- 修复问题 X
"
```

> **Important / 重要**: Both sections should describe the same changes. Omit a section if it has no items.
> 两个部分应描述相同的变更内容。如果某个分类没有条目，可以省略该分类。

### 4. Push Tag to Trigger Build / 推送 tag 触发构建

```bash
git push origin v1.0.1
```

After pushing, GitHub Actions will automatically trigger the [release workflow](.github/workflows/release.yml):

推送后 GitHub Actions 会自动触发 [release workflow](.github/workflows/release.yml)：

1. Build Windows installer (`.exe`) / 构建 Windows 安装包
2. Build macOS DMG (x64 + arm64) / 构建 macOS DMG（x64 + arm64）
3. Publish artifacts to the [KylinLabAI/DouXia-App](https://github.com/KylinLabAI/DouXia-App) Release page / 将构建产物发布到 Release 页面
4. The release description will use the annotated tag message as release notes / Release 描述会自动使用 tag message 作为发布说明

---

### Initial Release Example / 初始版本示例 (v1.0.0)

```bash
# 1. Synthesize from docs & source / 从文档和源码总结
#    Read doc/, README, scan vendor engines, understand what the app does
#    阅读 doc/、README，扫描厂商引擎，理解应用的功能定位

# 2. Create annotated tag / 创建注释 tag
git tag -a v1.0.0 -m "v1.0.0

## What's New

### ✨ Features
- Initial release of DouXia (豆匣) — desktop app for managing AI chat conversations
- Support Doubao (豆包) chat platform with full import, sync, and delete
- Support ChatGPT with message import and permanent delete sync
- Support DeepSeek with message import and API-based sync
- Support Yuanbao (元宝) with message import and sync
- Full-text search across all conversations (FTS5)
- Settings panel for AI engine configuration (model, base URL, API key)
- System tray — close window minimizes to tray instead of quitting
- In-app feedback form

---

## 更新内容

### ✨ 功能特性
- 豆匣 (DouXia) 首个正式版本 — AI 对话管理桌面应用
- 支持豆包平台，完整导入、同步与删除对话
- 支持 ChatGPT，含消息导入与永久删除同步
- 支持 DeepSeek，含消息导入与 API 同步
- 支持元宝，含消息导入与同步
- 全平台对话全文搜索 (FTS5)
- AI 引擎设置面板（模型、Base URL、API Key）
- 系统托盘驻留 — 关闭窗口最小化至托盘而非退出
- 内置用户反馈入口
"

# 3. Push / 推送
git push origin v1.0.0
```

### Later Release Example / 后续版本示例 (v1.0.1)

```bash
# 1. Check changes / 查看变更
git log v1.0.0..HEAD --oneline --no-merges

# 2. Create bilingual annotated tag / 创建双语注释 tag
git tag -a v1.0.1 -m "v1.0.1

## What's New

### ✨ New Features
- Expand AI engine settings — add DeepSeek / OpenAI / Anthropic support
- Support custom base URL configuration for latest models

### 🐛 Bug Fixes
- ChatGPT sync-delete now uses permanent delete instead of archive

---

## 更新内容

### ✨ 新增功能
- 扩展 AI 引擎设置，新增 DeepSeek / OpenAI / Anthropic 支持
- 支持自定义 Base URL 配置，可使用各厂商最新模型

### 🐛 问题修复
- ChatGPT 同步删除改为永久删除，修复归档后仍可见的问题
"

# 3. Push / 推送
git push origin v1.0.1
```

---

## CI/CD Workflow Notes / CI/CD 工作流说明

| Item / 项目 | Detail / 详情 |
|-------------|---------------|
| Trigger / 触发条件 | Push `v*` tags (e.g., `v1.0.1`, `v2.0.0-beta`) |
| Build platforms / 构建平台 | Windows (windows-latest) + macOS (macos-latest) |
| Release target / 发布目标 | [KylinLabAI/DouXia-App](https://github.com/KylinLabAI/DouXia-App) Releases |
| Prerelease flag / 预发布标记 | Tag contains `beta` or `rc` / tag 中包含 `beta` 或 `rc` |
