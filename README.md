# 豆匣 (DouXia)

豆包对话管理桌面应用 — 让用户真正拥有和掌控自己的知识资产。

## 项目背景

豆包用户长期积累大量问答对话，但面临无法导出、无法整理、无法清理、无法引用等问题。豆匣为此提供一站式解决方案。

## 核心功能

- **内嵌豆包**：应用内直接使用豆包，体验与浏览器一致
- **对话采集**：一键采集当前对话，批量采集历史对话，自动去重
- **对话浏览与搜索**：按时间范围筛选、关键词全文搜索、标签筛选
- **批量管理与清理**：批量标记、删除、归档对话
- **标签与分类**：手动打标 + AI 自动分类
- **知识组织**：AI 生成摘要与知识卡片，碎片化问答变成知识体系
- **导出与引用**：支持 Markdown 导出，生成引用链接

## 技术栈

| 层级 | 技术 | 版本 |
|------|------|------|
| 桌面框架 | Electron | 42.x |
| 构建工具 | electron-vite | 3.x |
| 前端框架 | Vue 3 | 3.5.x |
| UI 组件库 | Element Plus | 2.9.x |
| 数据库 | better-sqlite3 | 12.x |
| AI 引擎（智能功能） | 豆包 / 通义千问 / DeepSeek / OpenAI / Anthropic | — |

## 项目结构

```
DouXia documents/
├── doc/                    # 项目文档
│   ├── 00-requirement.md   # 需求文档
│   ├── 01-solution.md      # 技术方案
│   ├── 05-ui_design.md     # UI 设计
│   ├── 10-tech_design.md   # 详细技术设计
│   ├── 15-ta_solution.md   # TA 方案
│   ├── 20-plan.md          # 开发计划
│   └── 30-user_manual.md   # 用户手册
└── douxia-app/             # Electron 应用
    ├── src/
    │   ├── main/           # Electron 主进程
    │   ├── preload/        # 预加载脚本
    │   └── renderer/       # Vue 3 渲染进程
    ├── package.json
    ├── electron.vite.config.ts
    └── electron-builder.yml
```

## 快速开始

所有本地操作都从仓库根目录走统一入口 `scripts/build.py`（**dev 也不例外**）：

```bash
python3 scripts/build.py dev                                      # 开发 / 调试（热重载），Ctrl-C 停止
python3 scripts/build.py test                                     # lint + typecheck + 单测
python3 scripts/build.py build --no-install --no-sdk --no-package # 只编译，约 10s
python3 scripts/build.py build --platform <os>-<arch> --version v<ver>  # 完整交付构建
python3 scripts/build.py clean                                    # 清理产物
```

入口太重时用开关调轻，**不要绕开它直接手跑 npm**：

| 开关 | 作用 |
|------|------|
| `--dry-run` | 只打印将执行的命令，不执行 |
| `--no-install` | 跳过依赖安装，复用现有 `node_modules` |
| `--no-sdk` | 跳过 KylinMask SDK 拉取 |
| `--no-package` | 只编译，跳过打包 |

CI 使用同一入口并额外带 `--strict`；产物落在 `build/`（已 gitignore）。
`build.py` 的内部实现（包装了哪些 npm 命令）见 [`scripts/README.md`](scripts/README.md)。

## 常用命令

> 开发 / 构建 / 测试请用上面的统一入口 `scripts/build.py`；下表是 `douxia-app/` 内的命令，
> 仅供排查问题与使用 CLI 时参考（`build.py` 内部正是包装了它们）。

| 命令 | 说明 |
|------|------|
| `npm run dev` | 启动开发服务器 |
| `npm run build` | 构建应用 |
| `npm run dist` | 构建并打包可分发版本 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm run lint` | ESLint 代码检查 |
| `npm run test` | 运行测试（单元 + 数据库 + CLI） |
| `npm run cli -- <cmd>` | 运行命令行接口（CLI），`-- help` 查看用法 |
| `npm run cli:build` | 构建 CLI bundle（`out/cli/`） |
| `npm run test:cli` | 运行 CLI 测试（Electron 运行时） |

## 命令行接口（CLI）

CLI 是 GUI 的 headless 封装：同一套数据库与采集逻辑，用命令参数替代界面操作，支持全部平台（doubao / yuanbao / deepseek / gpt），便于脚本与 AI agent 自动驱动。

```bash
cd douxia-app

npm run cli -- help                     # 帮助（douxia help <command> 查看子命令）
npm run cli -- list --vendor doubao --json
npm run cli -- export --ids <id1,id2> --format md --out ./out
npm run cli -- export --vendor doubao --format md --out ./out  # 按厂商导出（别名 aggregate）
npm run cli -- import --vendor all --limit 20 --json
npm run cli -- cleanup --expire 30 --dry-run
npm run cli -- auth login --vendor doubao   # 无头导入前的登录态
```

- **JSON 模式**：`--json` 时 stdout 只输出一个 JSON 信封 `{ok, command, data?, error?}`，便于解析。
- **退出码**：`0` 成功 · `1` 运行时错误 · `2` 用法错误。
- **数据库**：与 GUI 共用同一文件（默认配置目录 `douxia.db`，可用 `--db` 或 `DOUXIA_DB_PATH` 覆盖）。
- CLI 输出为英文，便于 AI 解析；详细用法见 `npm run cli -- help`。

## 使用说明

启动后应用内嵌豆包网页，可像在浏览器中一样使用豆包。通过「对话采集」一键或批量抓取当前 / 历史对话；在「浏览与搜索」中按时间、关键词、标签筛选；用「标签与分类」整理；最后通过「导出与引用」生成 Markdown 或引用链接。

## 贡献

1. Fork 本仓库并创建功能分支。
2. 安装依赖：`cd douxia-app && npm install`（或直接 `python3 scripts/build.py dev`，缺依赖时会自动引导）。
3. 开发：`python3 scripts/build.py dev`；类型检查与代码检查：`python3 scripts/build.py test`。
4. 提交 PR 并描述改动。

## 许可证

MIT

## Local dev loop (`build.py dev`)

The build script exposes a `dev` subcommand — the local dev / hot-reload loop, routed
through the script so every local action goes through the single entry point
(ScriptContract section 2.6). Prefer it over a bare `npm run dev`:

```bash
python3 scripts/build.py dev            # 开发模式（热重载），Ctrl-C 停止
python3 scripts/build.py dev --dry-run  # 只打印，不启动
```

It is long-running / interactive (Ctrl-C to stop) and produces no artifacts. The executed
order is: `DEV_PLAN.prepare` checks that the locked install marker, `electron-vite` package,
and platform-correct `electron-vite` shim are present under `douxia-app/node_modules`; if
any is missing, it runs `npm ci` there before the ready banner. With `--no-install`, that
unhealthy state fails before the banner. Then the declared build steps (none) run, and
`npm run dev` launches Electron. `--dry-run` prints the same order without spawning
anything. How the script wraps each phase is documented in
[`scripts/README.md`](scripts/README.md).
