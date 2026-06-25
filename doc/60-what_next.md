# What's Next — 后续规划

## Auto-Update (electron-updater)

**目标**: 用户启动 App 时自动检查新版本，发现更新后静默下载，下次启动时自动安装。

**前置条件**:
- 发布仓库 `KylinLabAI/DouJia-App` 已有 GitHub Release（CI 自动创建）
- `electron-updater` 依赖已安装（`^6.3.0`）
- `electron-builder.yml` 中 `publish` 已指向 `KylinLabAI/DouJia-App`

**待实现**:
1. 在 `src/main/index.ts` 的 `app.whenReady()` 中引入 `autoUpdater`，调用 `autoUpdater.checkForUpdatesAndNotify()`
2. 可选：在设置页显示"检查更新"按钮，调用 `autoUpdater.checkForUpdates()`
3. 可选：在状态栏显示更新进度（下载中 / 已就绪）

**参考**:
- electron-builder auto-update docs: https://www.electron.build/auto-update
- 发布仓库: https://github.com/KylinLabAI/DouJia-App
