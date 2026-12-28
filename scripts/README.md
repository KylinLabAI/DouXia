# douxia in-repo build script

The **single build entry point** shared by local + CI. The command an engineer runs locally is exactly what the CI runner runs
(ScriptContract §0 / §2; Engine §4.1).

Recommended path: `scripts/build.py` (alias `scripts/build.sh`).

## Subcommands (ScriptContract §2; missing any of the six required is non-compliant — only `deps` is optional)

| Call | Purpose | Network |
|------|---------|:---:|
| `build build --platform <p> --version <v> [--lang …] [--strict]` | build; artifacts land in `build/<p>/<c>/` | No |
| `build test [--lang …] [--strict]` | per-language smoke + cross-language conformance | No |
| `build clean[:artifact\|:obj\|:cache\|:all]` | graded cleanup | No |
| `build package --platform <p> --version <v> [--allow-cross]` | collect + rename by asset name, land in `build/dist/` | No |
| `build publish --version <v> [--channels github-release,gitee-release]` | publish the staged `build/dist/` to KylinArtifacts, then deliver the requested declared release channels (`gh release …` / `scripts/gitee_release.py`) | Yes |

## Parameters (ScriptContract §3)

| Parameter | Rule | Anchor |
|-----------|------|--------|
| `--lang` | language subset; full value set: ScriptContract §3.1; the value → asset-token mapping in this section is the sole authority (copy: `app-release-build-script-creator/references/lang-token-map.md`) | §3.1 |
| `--platform` | `any` or `<os>-<arch>`; **must be explicitly pinned**; anything outside the set errors directly, no silent downgrade | §3.2 |
| `--version` | CI passes an exact v-prefixed version, strictly consistent with the source tag; when omitted, read the repo package manifest (a `dev` fallback is an anti-pattern) | §3.3 |
| `--strict` | **required for CI**: missing toolchain = fatal; local best-effort (prints `skip [lang]`) | §3.4 |
| `--allow-cross` | `build`/`package`/`publish` share the same semantics: open non-host-native targets within the Engine §3 matrix | §3.2 |

### `--strict` two-tier semantics (ScriptContract §3.4)

| Mode | When toolchain missing | Usage |
|------|------------------------|-------|
| default (local) | prints `skip [lang]`, continues with other languages | runs on any machine |
| `--strict` (CI) | **fatal error**, fails immediately | ensures CI is not "green but missing pieces" |

### `clean` gradient (OutputFolder §6.2)

| Form | Action | Clears `build/.cache` |
|------|--------|:---:|
| `clean` (default) | `rm -rf build/<p>/<c>` | **No** |
| `clean:artifact` | clears only `bin` / `lib` / `pkg` / `stage` | **No** |
| `clean:obj` | clears `obj` / `gen` | **No** |
| `clean:cache` | `rm -rf build/.cache` | Yes (only this tier, and explicit) |
| `clean:all` | `rm -rf build` | Yes (full restart) |

> Red line: the default `clean` **must not** delete `build/.cache`, otherwise every clean triggers a full re-download of dependencies.

## Output layout (OutputFolder §0 / §2)

```
build/
├─ .cache/<tool>/                      # dependency cache: the only directory that should be cached by default
├─ 3rd/<platform>/<config>/            # third-party dependency materialization prefix
├─ host/<config>/{obj,bin}             # build-machine tools (used during cross-compilation)
├─ <platform>/<config>/{gen,obj,lib,bin,stage,test,pkg}
└─ dist/                               # delivery staging root: output of package, input of publish
```

## host → target matrix (Engine §3 · sole authority)

| Build host | Buildable / publishable targets |
|---|---|
| macOS | `darwin-arm64` `darwin-x64` `ios-arm64` `ios-sim-*` `android-*` `linux-*` `wasm32` |
| Windows | `windows-x64` `ohos-arm64` |
| Linux | `linux-x64` `linux-arm64` `android-*` `ohos-arm64` `wasm32` |

`wasm32` / `ios-sim-*` are **build-time** slugs only, and **never enter asset names** (Engine §3 "build-time vs publish-time").

## CI wiring (Engine §4.1 / §6.1)

The workflow YAML only does thin orchestration: triggers, matrix→script-parameter mapping, secrets, publish glue.
Every build/test step is a single line `build <cmd>` and **must carry `--strict`**; the full YAML text
should yield **0 hits** when searching for `g++` / `npm run` / `cargo build` / `gradle` / `swift build`.

## How `build.py` works (internals)

`build.py` is a thin wrapper with zero business logic (ScriptContract §0): it resolves
arguments, then shells out to the app's own tooling in `douxia-app/`. The tables below are
**what the script runs for you** — invoke `build.py`, not these commands directly.

### Phases → commands (`run_step`)

| Phase | Subcommand | Commands executed in `douxia-app/` |
|---|---|---|
| dev | `build.py dev` | `DEV_PLAN.prepare` (`ensure_dev_dependencies`: `ensure_pinned_lianxia_sdk()` preflight, then validates the launch dependency health, runs `npm ci` in `douxia-app/` when unhealthy, or fails under `--no-install`) → `DEV_PLAN` build steps (none: `npm run dev` compiles on the fly) → launches `npm run dev` in `douxia-app/`; the app runs in the foreground and Ctrl-C stops it |
| build | `build.py build` | `ensure_pinned_lianxia_sdk()` → `_consume_kylin_sdk()` → `npm ci` → `npm run build` → `npx electron-rebuild --arch <arch>` → `npx electron-builder --mac --config --publish=never --<arch>` (Windows: `--win`), then `_stage()` copies installers into `build/<p>/<c>/pkg` |
| test | `build.py test` | `npm run lint` → `npm run typecheck` → `npm run test:unit` → `npm run test:ipc` (`xvfb-run -a`-wrapped when available, since the Electron main process needs an X server on Linux) → `npm run test:e2e` (under `xvfb-run` on Linux; natively in silent mode on macOS / Windows) |

`clean` / `package` / `publish` do no app compilation: they move or delete files under
`build/`, call `kyart.py publish`, and — when `--channels` names a declared release
channel — deliver the same staged assets to GitHub (`gh release …`) or Gitee
(`scripts/gitee_release.py`). The release hub runs the latter two steps so an official
release reaches both declared channels.

### Why the launch command is `npm run dev`

`npm run dev` is `node scripts/no-run-as-node.js electron-vite dev` — the wrapper deletes
`ELECTRON_RUN_AS_NODE` before spawning Electron. Without it Electron starts in plain Node
mode and no window appears. `DEV_PLAN.launch` therefore names that npm script instead of
spawning `electron-vite` itself, so the workaround can never be bypassed. `build.py dev`
runs the prepare hook (dependency provisioning) and the declared build steps first, then
launches the app in the foreground.

### Dependency provisioning

- `build` always runs `npm ci` (clean, lockfile-exact) — this is what keeps local and CI
  identical. Skip with `--no-install` for a fast recompile.
- `dev` provisions through `DEV_PLAN.prepare`: `ensure_dev_dependencies` requires
  `node_modules/.package-lock.json`, the `node_modules/electron-vite` package directory,
  and `node_modules/.bin/electron-vite.cmd` on Windows or `node_modules/.bin/electron-vite`
  on POSIX. If any item is missing, it runs `npm ci` in `douxia-app/` before build steps
  and the ready banner; `--no-install` fails closed on the same state, naming the app
  directory, missing items, and repair command. A healthy tree skips installation.
  `test` does not install (CI provisions it with its own `npm ci` step before `build.py test`).
- `dev` and `build` run `ensure_pinned_lianxia_sdk()` before Electron starts: it compares
  `kylinartifacts.json` / `kylinartifacts.lock` (version + `ts-any` sha256) with
  `douxia-app/vendor/lianxia` and `douxia-app/node_modules/@lianxia/sdk/package.json`. On mismatch
  it tries `python3 scripts/pull-lianxia.py` (offline verified local-store relink + `materialize-lianxia.mjs`),
  then fails closed with the expected/observed versions and the exact restore command if the pinned
  SDK still cannot be proven. `--no-sdk` explicitly skips the preflight; `--no-install`,
  `--skip-install` and `KYLINARTIFACTS_SKIP_PULL=1` prevent the restore attempt and fail closed on a
  mismatch instead of silently degrading. `--dry-run` prints the preflight without touching the tree.
- The script never uses `npm install` — only `npm ci`.

### Dry-run semantics

`--dry-run` prints every command and executes nothing. Guarded: `run()`, file copies
(`copy2`), deletes (`rmtree`), directory creation (`ensure_layout`), and the SDK fetch
(`_consume_kylin_sdk`, which is a network + `git clone`). Safe to run daily.

### Lightweight switches

The entry point stays single: when a phase is too heavy for everyday use, switch the heavy
steps off instead of bypassing the script (a script nobody executes daily rots).

| Flag | Effect |
|---|---|
| `--dry-run` | print every command, execute nothing |
| `--no-install` | skip `npm ci`; reuse existing `node_modules` |
| `--no-sdk` | skip KylinMask SDK consumption (`kyart install`) |
| `--no-package` | compile only; skip `electron-rebuild` / `electron-builder` |
| `--force-install` | restore the declared SDK closure even when the vendor tree already proves the lock |
| `--skip-install` | hard no-restore override; run against the current vendor tree |

Dependency bootstrap (`build`, `dev`, `pull-kylinmask.py`, and the `pull-lianxia.py`
preinstall path) checks whether the local vendor tree proves the committed lock
before restoring. A ready tree skips KyArt; an unproven tree restores. Every
restore runs Git with a process-scoped empty `credential.helper`, preserving
existing `GIT_CONFIG_*` entries, so macOS does not open a GUI keychain dialog.
Set `KYLIN_ALLOW_GUI_CRED=1` only for a private mirror that genuinely needs the
host's configured helper. See `KylinLab.OPC/KylinLab.OPC.Engineering/best_practice/non-interactive-dependency-bootstrap-keychain-popups.md`.

```bash
python3 scripts/build.py build --no-install --no-sdk --no-package   # ~10s compile
python3 scripts/build.py build --platform darwin-arm64 --dry-run    # inspect the full pipeline
```
