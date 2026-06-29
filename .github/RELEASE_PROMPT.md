# Release Prompt

当用户要求发布新版本时，按以下步骤操作：

## 发布流程

### 1. 获取变更记录

比较上一个 tag（例如 `v1.0.0`）与当前最新 commit 之间的所有提交：

```bash
git log v1.0.0..HEAD --oneline --no-merges
```

### 2. 汇总变更摘要

根据 commit 列表，总结面向最终用户的功能变更，包括：
- ✨ 新增功能
- 🐛 问题修复
- ⚡ 性能优化
- 🎨 UI/UX 改进

**排除**以下内部任务（不对用户可见）：
- 测试用例添加/修改
- 文档更新
- CI/CD 配置变更
- 代码重构（无功能变化）
- 开发工具配置

### 3. 创建带注释的 tag

用汇总的变更摘要作为 tag message：

```bash
git tag -a v1.0.1 -m "新版本 v1.0.1

✨ 新增功能
- xxx

🐛 问题修复
- xxx"
```

### 4. 推送 tag 触发构建

```bash
git push origin v1.0.1
```

推送后 GitHub Actions 会自动触发 [release workflow](.github/workflows/release.yml)：
1. 构建 Windows 安装包 (`.exe`)
2. 构建 macOS DMG（x64 + arm64）
3. 将构建产物发布到 [KylinLabAI/DouXia-App](https://github.com/KylinLabAI/DouXia-App) 仓库的 Release 页面
4. Release 描述会自动使用 tag message 作为发布说明

## CI/CD 工作流说明

- **触发条件**: 推送 `v*` 格式的 tag（如 `v1.0.1`、`v2.0.0-beta`）
- **构建平台**: Windows (windows-latest) + macOS (macos-latest)
- **发布目标**: KylinLabAI/DouXia-App 仓库的 Release
- **预发布标记**: tag 中包含 `beta` 或 `rc` 时自动标记为 prerelease
