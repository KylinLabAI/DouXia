# How to Build and Launch DouXia

This guide explains how to rebuild and launch DouXia locally for development and verification.

All commands are run from `DouXia/DouXia/`. The single cross-platform build entry is `scripts/build.py` (macOS / Linux / Windows); it delegates to the app tooling in `douxia-app/`.

DouXia is a **client-only Electron desktop app** (single-user, local SQLite) with a headless CLI. It has **no server component and no listening port**.

---

## 1. Prerequisites

- **Node.js and npm** — the app is Electron 42.11.6 (dev dependency) and is built with electron-vite 3.
- **Python 3** — required to run `scripts/build.py`.
- **Native build toolchain** — `postinstall` runs `electron-builder install-app-deps`, which rebuilds `better-sqlite3` (node-gyp). The required toolchain is platform-specific; see **Platform notes**.
- **Network on first install** — `preinstall` runs `scripts/pull-lianxia.mjs` to fetch/materialize the Lianxia SDK, and `build.py` pulls the KylinMask SDK (`kyart install`) unless `--no-sdk` is passed.
- First install must be able to write `node_modules`; use `npm ci` (the repo never uses `npm install`).

---

## 2. Start development mode (most common = rebuild + hot reload + window)

```bash
python3 scripts/build.py dev
```

Startup flow:

1. `DEV_PLAN.prepare` (`ensure_dev_dependencies`) checks the locked install marker (`douxia-app/node_modules/.package-lock.json`), the `douxia-app/node_modules/electron-vite` package directory, and the command shim (`douxia-app/node_modules/.bin/electron-vite.cmd` on Windows; `douxia-app/node_modules/.bin/electron-vite` on POSIX). If any item is missing, it runs `npm ci` in `douxia-app/` before the ready banner; with `--no-install` the same unhealthy state fails before the banner and names the missing items and repair command. A healthy tree skips installation.
2. `npm run dev` runs `node scripts/no-run-as-node.js electron-vite dev` — the wrapper removes the inherited `ELECTRON_RUN_AS_NODE` variable so a real Electron window opens.
3. electron-vite builds main / preload / renderer into `out/` and starts the renderer Vite dev server on **port 5273** (`strictPort: true`).
4. The Electron window opens.

Code changes:

- Renderer changes hot-reload.
- Main / preload changes are rebuilt and restart the Electron process.

Runs in the foreground; press `Ctrl-C` to stop.

---

## 3. Compile only (no package, no window)

```bash
python3 scripts/build.py build --no-install --no-sdk --no-package   # ~10s
```

This runs `npm run build` (`electron-vite build`) and writes `douxia-app/out/`. It is **not** a packaging build and does not launch anything. `--no-sdk` is only safe when `vendor/kylinmask` already exists.

---

## 4. Restart (kill the old process first)

```bash
cd douxia-app
npm run stop        # scripts/stop-app.js: matches DouXia/electron-vite processes by command line
cd ..
python3 scripts/build.py dev
```

`npm run restart` in `douxia-app/` does `stop && dev` in one step, but the supported normal loop is still `build.py dev`. Always stop the old instance first to avoid two apps sharing the same SQLite file.

---

## 5. Production installers

```bash
python3 scripts/build.py build   --platform <platform> --version v1.0.3
python3 scripts/build.py package --platform <platform> --version v1.0.3
```

`build` runs, in order: KylinMask consumption, `npm ci`, `npm run build`, `npx electron-rebuild --arch <arch>`, then `npx electron-builder` with `--publish=never`. Installers are copied into `build/<platform>/<config>/pkg`.

Targets configured in `douxia-app/electron-builder.yml` are listed in **Platform notes**. The packaged app is `asar: true`; `better-sqlite3` and `@kylinlab/kylinmask` are unpacked.

`npm run dist` (inside `douxia-app/`) runs `electron-vite build && electron-builder` directly; prefer `build.py` so staging and artifact layout stay consistent.

The current app version is `1.0.3` in `douxia-app/package.json`.

---

## 6. Headless CLI

The CLI is the same app running in Electron's Node mode; it uses the same database as the GUI.

```bash
cd douxia-app
npm run cli -- help
npm run cli -- list --json
npm run cli -- export --vendor doubao --format md --out ./out
npm run cli -- import --vendor all --limit 20 --json
npm run cli -- cleanup --expire 30 --dry-run
npm run cli -- auth login --vendor doubao
```

Global options: `--json` (single JSON envelope on stdout), `--db <path>` (default config-dir `douxia.db`, also `DOUXIA_DB_PATH`), `-h/--help`. Exit codes: `0` success, `1` runtime error, `2` usage error.

---

## 7. Data, config, and log locations

Resolved through Electron's platform paths (`douxia-app/src/main/paths.ts`). Concrete per-OS roots are listed in **Platform notes**:

- **Config + data (userData)**: `{configDir}`.
- **Database**: `{configDir}/douxia.db`. A custom path can be set through the in-app `db_path` setting (the `db:set-path` action migrates the file), the CLI `--db <path>` option, or the `DOUXIA_DB_PATH` environment variable.
- **Attachments**: `{configDir}/attachments`.
- **Logs**: `{logsDir}/douxia`.
- **Cache**: `{cacheDir}/douxia`.

---

## 8. Tests

```bash
python3 scripts/build.py test
```

`test` runs `npm run lint` → `npm run typecheck` → `npm run test:unit` → `npm run test:ipc` (Electron main process), plus `npm run test:e2e` (under a virtual display on Linux, silently on macOS / Windows). E2E runs in silent mode: Playwright sets `DOUXIA_E2E=1`, so no native window is shown or focused and a scratch `userData` is used. It also loads identity-less LianXia defaults and keeps the SDK credential storage in memory, so it never reads/writes the real OS keychain and never calls the account/license API. Set `DOUXIA_E2E_SHOW_WINDOW=1` locally to watch the window for debugging (never in CI). See **Platform notes** for the headless Linux case.

Individual gates from `douxia-app/`:

```bash
npm run lint
npm run typecheck
npm run test:unit
npm run test:db
npm run test:ipc
npm run test:e2e        # electron-vite build + Playwright
```

---

## Platform notes

- **Build toolchain for node-gyp**: Windows — Visual Studio Build Tools; macOS — Xcode Command Line Tools; Linux — `build-essential`.
- **Installer targets** (`electron-builder.yml`): Windows — NSIS installer, x64; macOS — DMG and ZIP, x64 and arm64. Windows executables carry the `.exe` suffix.
- **Concrete data roots**:
  - macOS — config `~/Library/Application Support/douxia`, logs `~/Library/Logs/douxia`
  - Windows — config `%APPDATA%\douxia`, logs `%APPDATA%\douxia\logs`
  - Linux — XDG config/state directories resolved by Electron
- **Headless Linux tests**: `test:ipc` / `test:e2e` need a display; the CI wrapper uses a virtual X server (`xvfb-run`).
- **Python launcher**: commands use `python3`; substitute `python` where that is the installed name.

---

## Key notes

- **No server**: DouXia never listens on a port. Its network use is outbound only — embedded AI-platform pages and provider APIs. There is no server to start, no port to configure, and no client-to-server pointing step.
- **`ELECTRON_RUN_AS_NODE`**: never launch Electron directly; use the npm scripts, which strip that variable. Otherwise the process starts as plain Node and no window appears.
- **CLI bootstrap**: `npm run cli` runs `scripts/cli.js`, which builds `out/cli/douxia-cli.js` on first run (and when sources are newer) and respawns itself under Electron with `ELECTRON_RUN_AS_NODE=1` when `better-sqlite3`'s Electron ABI cannot load in plain Node.
- **KylinMask fail-closed**: without `vendor/kylinmask`, sensitive values are redacted to `***`; `--no-sdk` skips the pull but does not create the SDK.
- **Not verified in this repo**: no code-signing / notarization configuration exists in `electron-builder.yml`, so signed distribution is outside the documented local build (see **Platform notes** for target formats).
