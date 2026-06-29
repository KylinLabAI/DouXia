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

Categorize user-facing changes from the commit list. Write the summary in **both English and Chinese**.

根据 commit 列表，总结面向最终用户的功能变更，用**中英双语**编写摘要：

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

### 3. Create Annotated Tag / 创建带注释的 tag

Use the bilingual summary as the tag message. Write the English section first, then the Chinese section, separated by `---`.

用双语摘要作为 tag message。先写英文部分，再写中文部分，用 `---` 分隔。

**Template / 模板**：

```bash
git tag -a v1.0.1 -m "v1.0.1

## What's New

### ✨ New Features
- Feature A
- Feature B

### 🐛 Bug Fixes
- Fix issue X

### ⚡ Performance
- ...

### 🎨 UI/UX
- ...

---

## 更新内容

### ✨ 新增功能
- 功能 A
- 功能 B

### 🐛 问题修复
- 修复问题 X

### ⚡ 性能优化
- ...

### 🎨 界面改进
- ...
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

## Example / 示例

```bash
# 1. Check changes / 查看变更
git log v1.0.0..HEAD --oneline --no-merges

# 2. Create bilingual annotated tag / 创建双语注释 tag
git tag -a v1.1.0 -m "v1.1.0

## What's New

### ✨ New Features
- Add DeepSeek vendor engine support
- Add configurable AI base URL in settings

### 🐛 Bug Fixes
- Fix ChatGPT sync-delete now uses permanent delete
- Fix conversation dedup edge case for empty notes

### 🎨 UI/UX
- Polish sidebar vendor icons

---

## 更新内容

### ✨ 新增功能
- 新增 DeepSeek 厂商引擎支持
- 设置中支持自定义 AI 基础 URL

### 🐛 问题修复
- 修复 ChatGPT 同步删除现使用永久删除
- 修复空笔记场景下的去重边界情况

### 🎨 界面改进
- 优化侧边栏厂商图标
"

# 3. Push / 推送
git push origin v1.1.0
```

---

## CI/CD Workflow Notes / CI/CD 工作流说明

| Item / 项目 | Detail / 详情 |
|-------------|---------------|
| Trigger / 触发条件 | Push `v*` tags (e.g., `v1.0.1`, `v2.0.0-beta`) |
| Build platforms / 构建平台 | Windows (windows-latest) + macOS (macos-latest) |
| Release target / 发布目标 | [KylinLabAI/DouXia-App](https://github.com/KylinLabAI/DouXia-App) Releases |
| Prerelease flag / 预发布标记 | Tag contains `beta` or `rc` / tag 中包含 `beta` 或 `rc` |
