# What's Next — 后续规划

## Auto-Update (electron-updater)

**目标**: 用户启动 App 时自动检查新版本，发现更新后静默下载，下次启动时自动安装。

**前置条件**:
- 发布仓库 `KylinLabAI/DouXia-App` 已有 GitHub Release（CI 自动创建）
- `electron-updater` 依赖已安装（`^6.3.0`）
- `electron-builder.yml` 中 `publish` 已指向 `KylinLabAI/DouXia-App`

**待实现**:
1. 在 `src/main/index.ts` 的 `app.whenReady()` 中引入 `autoUpdater`，调用 `autoUpdater.checkForUpdatesAndNotify()`
2. 可选：在设置页显示"检查更新"按钮，调用 `autoUpdater.checkForUpdates()`
3. 可选：在状态栏显示更新进度（下载中 / 已就绪）

**参考**:
- electron-builder auto-update docs: https://www.electron.build/auto-update
- 发布仓库: https://github.com/KylinLabAI/DouXia-App

## 豆包批量导入只拉取最新 ~22 条对话

**问题**: 用户有 ~100 条豆包对话，但点击"批量导入"后只导入了最新的 ~22 条，其余更早的对话未被导入。

**根因**: `capture:import-all` handler（`src/main/ipc.ts:1294`）在 Phase 1 会先检查 `__lastApiListData` 缓存——这是 preload 脚本中 fetch 拦截器缓存的最新 API 响应。豆包页面加载时，侧边栏通过 API 懒加载对话列表，首次请求通常只返回第一页（~20 条）。拦截器缓存了这个不完整的响应，导致 handler 直接用这 ~20 条作为 `apiConversations`，跳过了后面的分页 API 调用（`if (apiConversations.length === 0)` 检查失败）。DOM 滚动采集因虚拟滚动限制也只能拿到当前渲染的 ~20 条。合并后总共只有 ~22 条最新对话被导入。

**关键代码位置**:
- `src/main/ipc.ts:1316-1343` — 读取缓存并填充 `apiConversations`，导致跳过完整分页
- `src/main/ipc.ts:1345` — `if (apiConversations.length === 0)` 检查，缓存有数据时跳过
- `src/main/ipc.ts:2263` — vendor-agnostic handler **已有** `__lastApiListData = null` 修复，但 doubao 走的是独立 handler 不经过这里
- `src/renderer/src/views/ConversationList.vue:491-493` — doubao 路由到 `capture:import-all`，其他 vendor 走 `capture:import-all-vendor`

**修复方案**:
1. 在 `capture:import-all` handler 开头（~line 1300）添加 `;(global as any).__lastApiListData = null`，与 vendor-agnostic handler 保持一致
2. 清除缓存后，handler 会 fall through 到分页 API 调用（`/im/chain/recent_conv`，`limit: 20`，最多 50 页），完整拉取所有对话

**风险**: 低。单行改动，镜像已有修复，仅影响 doubao handler，不影响其他 platform。
