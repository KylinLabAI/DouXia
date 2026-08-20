## 变更说明

将 DouXia Electron 应用的日志实现对齐 `unified-logging-contract.md` 差距 1–6。

### 实现内容

- **§4 初始化日志**：`whenReady` 中 `await L.initLogger()` 后输出启动基线（版本/平台/运行时/模式/配置来源）；异步 sink 带 pending buffer，启动日志不丢失
- **§2/§6.4/§6.8 级别门控**：`configureLogLevel()` 运行时门控（env `DOUXIA_LOG_LEVEL` > 设置 `log_level` > 默认 dev=DEBUG/prod=INFO）；设置面板新增日志级别选择器；补齐 TRACE/detail 方法
- **§5/§10 checkpoint 场景日志**：新增 `checkpoint()` + `scenarioStart/Step/StepEnd/Error/End`；埋点 `vendor:switch`、`vendor:sync-delete`、`capture:import-all-vendor`（含 titles-only 快速路径）
- **§6.5/§6.6 renderer 落盘**：renderer/preload 经 IPC `log:forward` 转发完整 envelope 到主进程 L0 sink；删除字符串化 console-message 转发；保留 ring 兜底
- **§6.1 错误完整性**：新增 `errorWithStack()`，迁移 ipc.ts 中 7 处仅 `err.message` 的错误日志
- **§12 路径规则**：新增 `paths.ts` 集中解析 config/log/cache/db 路径；DB 路径字面量收敛
- **契约 envelope**：pino 输出 `base:undefined, timestamp:false, formatters.level→大写`，与 browser sink 同构

### 验证

- `npm run build` 通过
- 新增 9 个单元测试（`tests/logger.test.ts`）全部通过；全套件零回归（7 个既有失败与基线一致）
- typecheck 错误与基线 stash 对比逐条一致，无新增
- 2 轮独立 sub-agent review，第 3 轮确认 0 critical blocker

### 文件变更（15）

- `douxia-app/src/shared/logger.ts`（重写）
- `douxia-app/src/main/paths.ts`（新增）
- `douxia-app/src/main/index.ts`、`database.ts`、`ipc.ts`
- `douxia-app/src/preload/index.ts` + 4 个 capture preload
- `douxia-app/src/renderer/src/main.ts`、`views/Settings.vue` + i18n ×2
- `douxia-app/tests/logger.test.ts`（新增）

### 已知边界（非阻塞）

- `docs/module_logger_design.md`（§13 交付物）未创建，超范围
- 日志目录从 `~/.douxia/logs` 迁移至平台标准位置，旧日志不自动迁移
- `device_id` 未持久化、`trace_id` 全局单值（差距 7–8，不在本次范围）
