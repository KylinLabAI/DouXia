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

### 4. Push Commit to Master / 推送 commit 到 master

**MUST push the commit to master BEFORE creating the tag.** The tag must point to a commit that already exists on the remote master branch.

**必须先将 commit 推送到 master，然后再创建 tag。** tag 必须指向已经存在于远程 master 分支上的 commit。

```bash
git push origin master
```

### 5. Create Annotated Tag / 创建带注释的 tag

Use the bilingual summary as the tag message. Write the English section first, then the Chinese section, separated by `---`.

用双语摘要作为 tag message。先写英文部分，再写中文部分，用 `---` 分隔。

> **CRITICAL / 关键**: Do NOT use `git tag -m` with inline markdown — the shell strips `#` characters
> and destroys heading structure. **Always use a temp file** (see below).
>
> **关键**：不要使用 `git tag -m` 内联写 markdown —— shell 会吞掉 `#` 字符，破坏标题结构。
> **务必使用临时文件**（见下方）。

#### Step 5a: Write tag message to temp file / 将 tag message 写入临时文件

Write the tag message to a temp file in the **system temp folder** (not in the project directory):

将 tag message 写入**系统临时目录**下的临时文件（不要写在项目目录中）：

- macOS / Linux: `/tmp/<version>-tag-message.txt` (e.g., `/tmp/v1.0.2-tag-message.txt`)
- Windows: `%TEMP%\<version>-tag-message.txt`

Use the Write tool (not shell heredoc) to preserve `#` characters.

使用 Write 工具（不要用 shell heredoc）写入，以确保 `#` 字符不被吞掉。

**Template / 模板** (later release / 后续版本):

```
v1.0.2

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
```

> **Important / 重要**: Both sections should describe the same changes. Omit a section if it has no items.
> 两个部分应描述相同的变更内容。如果某个分类没有条目，可以省略该分类。

#### Step 5b: Create tag from file / 从文件创建 tag

```bash
git tag -a v1.0.2 -F /tmp/v1.0.2-tag-message.txt
```

#### Step 5c: Verify tag message / 验证 tag message

```bash
git cat-file -p v1.0.2
```

Confirm the output contains `## What's New`, `### ✨` headings, and the `---` separator.
If headings are missing, delete the tag and redo step 5a.

确认输出包含 `## What's New`、`### ✨` 标题和 `---` 分隔符。
如果标题缺失，删除 tag 并重做步骤 5a。

### 6. Push Tag to Trigger Build / 推送 tag 触发构建

```bash
git push origin v1.0.2
```

After pushing, GitHub Actions will automatically trigger the [release workflow](.github/workflows/release.yml):

推送后 GitHub Actions 会自动触发 [release workflow](.github/workflows/release.yml)：

1. Verify `package.json` version matches tag version / 验证 package.json 版本与 tag 版本一致
2. Build Windows installer (`.exe`) / 构建 Windows 安装包
3. Build macOS DMG (x64 + arm64) / 构建 macOS DMG（x64 + arm64）
4. Both platforms must succeed before publishing / 两个平台都构建成功后才发布
5. Publish artifacts to the [KylinLabAI/DouXia-App](https://github.com/KylinLabAI/DouXia-App) Release page / 将构建产物发布到 Release 页面
6. The release description will use the annotated tag message as release notes / Release 描述会自动使用 tag message 作为发布说明

---

### Initial Release Example / 初始版本示例 (v1.0.0)

```bash
# 1. Synthesize from docs & source / 从文档和源码总结
#    Read doc/, README, scan vendor engines, understand what the app does
#    阅读 doc/、README，扫描厂商引擎，理解应用的功能定位

# 2. Update package.json version / 更新 package.json 版本号
#    Change "version": "0.x.x" → "version": "1.0.0"
#    git add douxia-app/package.json && git commit -m "chore: bump version to 1.0.0"

# 3. Push commit to master / 推送 commit 到 master
git push origin master

# 4. Write tag message to temp file / 将 tag message 写入临时文件
#    Write to /tmp/v1.0.0-tag-message.txt (use Write tool, not shell)

# 5. Create tag from file / 从文件创建 tag
git tag -a v1.0.0 -F /tmp/v1.0.0-tag-message.txt

# 6. Verify tag message / 验证 tag message
git cat-file -p v1.0.0

# 7. Push tag / 推送 tag
git push origin v1.0.0
```

### Later Release Example / 后续版本示例 (v1.0.1)

```bash
# 1. Check changes / 查看变更
git log v1.0.0..HEAD --oneline --no-merges

# 2. Update package.json version / 更新 package.json 版本号
#    Change "version": "1.0.0" → "version": "1.0.1"
#    git add douxia-app/package.json && git commit -m "chore: bump version to 1.0.1"

# 3. Push commit to master / 推送 commit 到 master
git push origin master

# 4. Write tag message to temp file / 将 tag message 写入临时文件
#    Write to /tmp/v1.0.1-tag-message.txt (use Write tool, not shell)

# 5. Create tag from file / 从文件创建 tag
git tag -a v1.0.1 -F /tmp/v1.0.1-tag-message.txt

# 6. Verify tag message / 验证 tag message
git cat-file -p v1.0.1

# 7. Push tag / 推送 tag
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
