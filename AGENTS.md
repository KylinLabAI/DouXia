# AGENTS.md

> Behavioral guidelines adapted from [Karpathy's CLAUDE.md template](https://github.com/multica-ai/andrej-karpathy-skills/blob/main/CLAUDE.md).

Project-specific guidance for agents working in the DouXia (豆匣) project.


<!-- ════════════════════════════════════════════════════════════════════════
     PART 1 — STANDARD (generated & maintained by repo-instruction-files skill)
     Do not hand-edit. Regenerate via the skill instead.
     ════════════════════════════════════════════════════════════════════════ -->

## BLOCKING REQUIREMENT — READ THIS FIRST

Before doing any work in any session, your FIRST action MUST be to use the
Read tool to read [README.md](README.md). README.md contains the project
purpose, repository layout, common commands, and development workflow —
all of which OVERRIDE your default assumptions about this repo. Do not
skip this step.


## BLOCKING REQUIREMENT — Read Engineering Docs First

Before implementing ANY feature, you MUST understand the design. Follow these steps in order:

1. **Read [`docs/references.md`](docs/references.md)** — it lists all engineering documents and where to find them.
2. **Read the relevant design doc(s)** from one of these sources (try local first, fall back to repo):
   - **Local** (fastest): use the local path listed in `references.md`
   - **Repo** (if local unavailable): fetch from the Gitee URL listed in `references.md`
3. **Do NOT guess or assume** — if a design doc doesn't cover something, flag it. If you can't access a doc, say so.

Which docs to read by task type:

| Task Type | Docs to Read |
|-----------|--------------|
| New feature | `requirement.md` → `tech_design.md` → `ui_design.md` (if UI-facing) |
| API endpoint | `tech_design.md` → `core_module_design.md` |
| Database change | `tech_design.md` §2 (DDL) → `core_module_design.md` |
| Bug fix | `requirement.md` → `tech_design.md` |
| UI change | `ui_design.md` → `requirement.md` |
| Architecture change | `solution.md` → `core_module_design.md` |


## Behavioral Guidelines

### 1. Think Before Coding
*Don't assume. Don't hide confusion. Surface tradeoffs.*

- State assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.

### 2. Simplicity First
*Minimum code that solves the problem. Nothing speculative.*

- No features beyond what was asked.
- No abstractions for single-use code.
- If you write 200 lines and it could be 50, rewrite it.

### 3. Surgical Changes
*Touch only what you must. Clean up only your own mess.*

- Don't "improve" adjacent code, comments, or formatting.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.
- Every changed line should trace directly to the user's request.

### 4. Multi-Vendor Isolation — No Regression for Working Platforms

*Each AI chat platform is independent. Common code changes must be justified.*

- The app supports multiple AI chat platforms (doubao, yuanbao, deepseek, gpt) via a `VendorEngine` abstract interface (`src/main/engines/types.ts`). Each platform has its own engine class (`src/main/engines/*.ts`) and preload capture script (`src/preload/*-capture.ts`). They are decoupled by design.
- **Prefer vendor-specific files.** When adding or modifying a platform, change only its engine class and preload script. Never touch other vendors' engine/preload files unless fixing a cross-platform bug.
- **Avoid changing common code.** Files like `src/main/ipc.ts`, `src/main/database.ts`, `src/main/index.ts`, `src/renderer/src/App.vue`, and `src/renderer/src/views/ConversationList.vue` are shared across all vendors. Changing them easily triggers regressions in already-working platforms (especially doubao, which is fully functional). If you must change common code:
  - State explicitly why the change cannot be done in vendor-specific files.
  - Deep-evaluate the impact on all existing vendors.
  - Describe the verification steps to ensure no regression.
- **Placeholder engines.** New platforms start as stub `VendorEngine` implementations + minimal preload scripts that respond to IPC with empty/null results. They are registered in `src/main/engines/registry.ts` so they appear in the UI sidebar. Full capture/scraping logic is added later when the platform's DOM structure is analyzed.

### 5. Goal-Driven Execution
*Define success criteria. Loop until verified.*

- Transform tasks into verifiable goals with success criteria.
- For multi-step tasks, state a brief plan with verification checks.

### 6. Document First, Then Implement
*Keep docs and code in sync. Docs lead, code follows.*

- Review `doc/` before making changes.
- Update the relevant doc before implementing.
- If docs and code contradict each other, treat it as a bug.

### 7. E2E Tests for New Features
- Add Playwright E2E test cases for new features.
- Run `npm run test:e2e` to verify nothing regresses.

### 8. E2E Verification for Bug Fixes
- Write a Playwright test that reproduces the bug before fixing it.
- Confirm the test fails without the fix and passes with it.


## Editing Rules

- Always run tests after changes.
- Database operations go in `src/main/` — never access better-sqlite3 from the renderer.
- Use IPC (contextBridge + ipcMain/ipcRenderer) for main–renderer communication.
- Do not edit `douxia-app/dist/` or `douxia-app/out/` — they are generated.
- **Never create temporary test/scratch files in the repo folder.** If temp files are needed (scratch scripts, test data, logs), write them to the system temp folder (`os.tmpdir()`, `%TEMP%`) instead, and clean them up afterwards.
- Keep UI text in Chinese.
- **Do NOT add `Co-Authored-By: Claude ...` to commit messages.** Commits are authored by the human committer only.


## Quality Bar

- All tests pass before committing — **never commit code that has failing test cases**. Run `npm run test:unit`, `npm run test:db`, and `npm run test:ipc`; all must be green before any commit.
- TypeScript checks pass: `npm run typecheck`
- No lint errors: `npm run lint`
- E2E tests pass: `npm run test:e2e`


## Test Automation Layout (MANDATORY)

All committed test cases, fixtures, and test helpers MUST live under the
top-level `test/` tree. Keep the peer suites `unit/`, `integration/`, `e2e/`,
`performance/`, `fixtures/`, and `tools/` under `test/`, with `test/README.md`
as the suite map and one runner entry per suite. A missing suite is valid only
with a written reason in `test/README.md`. Do NOT create or keep a second
top-level `tests/` tree beside `test/`, even when a language's native tooling
discovers cases there — route discovery through the repo's single build/test
entrypoint documented in PART 2. If PART 2 declares no entry yet, flag the gap
and do not invent a second `tests/` tree.
Passing `check_test_layout.py` is not sufficient proof when a top-level `tests/`
exists; the canonical tree and its suite map are the contract.

This rule supersedes any `native-convention exception` in the referenced
guideline for source repos; aligning the checker and guideline is a separate
follow-up.

Reference: `repo-skeleton-creator` Test Automation Layout;
`KylinLab.OPC.Engineering/guidelines/test-folder-compliance.md`.


## Runtime & Temp Files (MANDATORY)

Any runtime-generated artifact — debug screenshots, logs, cloned working
copies, sync/mirror scratch dirs, downloaded fixtures, Playwright profiles,
caches — MUST be written to the **system temp folder**, NEVER into the
repository tree:

- macOS / Linux: `$TMPDIR` (e.g. `/tmp`, `/var/folders/.../T/`)
- Windows: `$TEMP` (e.g. `%TEMP%\`)
- Fallback when the env var is unset: `/tmp` (macOS/Linux) or `%TEMP%` (Windows)

Rules:
- Do NOT create temp files/screenshots inside `scripts/`, `assets/`, or any
  repo subfolder. A prior incident left debug `.png` files committed under a
  `scripts/` folder — this is forbidden.
- Prefer a repo-scoped subdir of the temp folder, e.g.
  `$TMPDIR/<repo-name>/<purpose>/`, so artifacts stay isolated and cleanup-able.
- Never `git add` temp artifacts. If a script emits debug output, write it to
  the temp folder and reference the path in chat instead of committing it.


## Secrets In Config / Env Files (MANDATORY)

When the user supplies a config or env file containing secrets, never expose those
values in the chat session or as command-line arguments. Load them into the process
environment at runtime and use them silently; keep `.env` / credential files
gitignored and never commit them.

<!-- ────────────────────────────────────────────────────────────────────────
     END OF PART 1 — STANDARD
     ──────────────────────────────────────────────────────────────────────── -->

<!-- ════════════════════════════════════════════════════════════════════════
     PART 2 — REPO-SPECIFIC GUIDELINES
     Owned by the repo maintainer. Add repo-specific rules below this line.
     You may freely edit here; try to keep PART 1 untouched.
     ════════════════════════════════════════════════════════════════════════ -->

## Tech Stack Rules

- Runtime: Electron 42.x with electron-vite 3.x build tooling
- Frontend: Vue 3 Composition API + Element Plus + Pinia + Vue Router
- Database: better-sqlite3 (synchronous API, FTS5 for full-text search)
- Language: TypeScript throughout (main, preload, renderer)
- Package manager: npm


## Coding Conventions

1. Use TypeScript strict mode for all source files.
2. Use Vue 3 Composition API (`<script setup lang="ts">`) for components.
3. Use Pinia for state management.
4. Database operations go in `src/main/` — never access better-sqlite3 from the renderer process.
5. Use IPC (contextBridge + ipcMain/ipcRenderer) for main–renderer communication.
6. Keep UI text in Chinese (this is a Chinese-user-facing product).


## Build & Run

所有本地操作都从仓库根目录走统一入口 `python3 scripts/build.py <cmd>`，**dev 也不例外**：

```bash
python3 scripts/build.py dev                                      # 开发 / 调试（热重载），Ctrl-C 停止
python3 scripts/build.py test                                     # lint + typecheck + 单测
python3 scripts/build.py build --no-install --no-sdk --no-package # 只编译，约 10s
python3 scripts/build.py build --platform <os>-<arch> --version v<ver>  # 完整交付构建（CI 同一入口 + --strict）
python3 scripts/build.py clean                                    # 清理产物
```

入口太重时用开关调轻，**不要绕开它直接手跑 npm**：

| 开关 | 作用 |
|------|------|
| `--dry-run` | 只打印将执行的命令，不执行 |
| `--no-install` | 跳过依赖安装，复用现有 `node_modules` |
| `--no-sdk` | 跳过 KylinMask SDK 拉取 |
| `--no-package` | 只编译，跳过打包 |

`build.py` 的内部实现（包装了哪些 npm 命令、各阶段做什么）见 [`scripts/README.md`](scripts/README.md)。


## Documentation Reference

Before making changes, review the relevant doc:

| Doc | Content |
|-----|---------|
| `doc/00-requirement.md` | Functional and non-functional requirements |
| `doc/01-solution.md` | Architecture and tech stack decisions |
| `doc/05-ui_design.md` | UI layout and interaction flows |
| `doc/10-tech_design.md` | Database schema, API contracts, detailed design |
| `doc/15-ta_solution.md` | Test automation approach |
| `doc/20-plan.md` | Development phases and milestones |
| `doc/30-user_manual.md` | End-user documentation |


## Troubleshooting

### ELECTRON_RUN_AS_NODE — Electron window never appears

**Symptom**: `npm run dev` builds successfully and says "start electron app...", but no Electron window appears. The error is:

```
TypeError: Cannot read properties of undefined (reading 'isPackaged')
```

or `process.type` is `undefined` instead of `'browser'`.

**Root cause**: The `ELECTRON_RUN_AS_NODE=1` environment variable is set (commonly inherited from VS Code's extension host or other Electron-based editors). This forces the Electron binary to run in plain Node.js mode, where the Electron API (`app`, `BrowserWindow`, etc.) is unavailable. `require('electron')` resolves to the npm package's path string instead of the built-in Electron module.

**Fix**: The `dev`/`preview`/test scripts in `package.json` run Electron through `scripts/no-run-as-node.js`, which `delete`s the variable before spawning. Just use:

```bash
npm run dev          # wrapper strips ELECTRON_RUN_AS_NODE automatically
```

If running Electron directly outside npm, use:

```bash
ELECTRON_RUN_AS_NODE= npx electron .   # preferred (POSIX shells)
# or:
unset ELECTRON_RUN_AS_NODE && npx electron .
```

**Verification**: Check if the variable is set in your current shell:

```bash
echo $ELECTRON_RUN_AS_NODE   # should be empty
```


## Build script: required `dev` subcommand

dev 循环同样走统一入口（构建 + 启动，ScriptContract section 2.6），不要用裸 `npm run dev`：

```bash
python3 scripts/build.py dev            # 启动开发模式（热重载），Ctrl-C 停止
python3 scripts/build.py dev --dry-run  # 只打印，不启动
```

**单一入口原则**：任务重就加开关让它变轻，绝不允许因为重而绕开 `build.py` 直接手跑 npm ——
入口失去日常执行就会腐化（详见 §Unified Build）。

## Unified Build

- Single entrypoint: `python3 scripts/build.py build` from the repo root; it drives
  the app under `douxia-app/` — prefer it over hand-running `npm` commands inside
  that folder.

- CI parity: use the same script entrypoint CI calls in `.github/workflows/ci.yml` (and
  `release.yml` for release-shaped builds). CI adds its own selectors/flags (`--lang`,
  `--platform`, `--version`, `--strict`) — the shared part is the script and the build
  steps inside it, so changing those means changing both.

- Dev loop: `python3 scripts/build.py dev` (long-running / interactive; produces no artifacts).
- Release-shaped build: `python3 scripts/build.py build` followed by
  `python3 scripts/build.py package`, as `release.yml` invokes them.

- Output lands in `build/` (the single artifact root, gitignored). Never `git add`
  build artifacts.

## SDK / Tool Detection & Install

- Required: Node.js (`node`, `npm`) — `LANGS = ("node",)`.

  External CLIs must resolve on `$PATH` (Windows `%PATH%`) at runtime, never via a
  hardcoded absolute path.

- Detect before build: `scripts/build.py` probes the toolchain of every language it is
  about to build and reports what is missing; without `--strict` it skips the affected
  language, so treat a `skip [lang]` line as a failure. There is no `doctor` subcommand.

- Install: language toolchains via the platform package manager / version manager;
  anything installed by hand goes to `~/dev-tools/<tool>-<version>` (one canonical
  version per tool — see the `dev-tools-policy` skill).
