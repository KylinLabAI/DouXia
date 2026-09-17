# douxia in-repo build script

The **single build entry point** shared by local + CI. The command an engineer runs locally is exactly what the CI runner runs
(ScriptContract §0 / §2; Engine §4.1).

Recommended path: `scripts/build.py` (alias `scripts/build.sh`).

## Subcommands (ScriptContract §2; missing any one is non-compliant)

| Call | Purpose | Network |
|------|---------|:---:|
| `build build --platform <p> --version <v> [--lang …] [--strict]` | build; artifacts land in `build/<p>/<c>/` | No |
| `build test [--lang …] [--strict]` | per-language smoke + cross-language conformance | No |
| `build clean[:artifact\|:obj\|:cache\|:all]` | graded cleanup | No |
| `build package --platform <p> --version <v> [--allow-cross]` | collect + rename by asset name, land in `build/dist/` | No |
| `build publish …` | build + publish to KylinArtifacts (the only step that necessarily touches the network) | Yes |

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

## To fill in

`build.py`'s `run_step()` is a placeholder: fill in the per-language standard tool calls (thin wrapper, zero business
logic), and ensure output is redirected to the three-way subdirectory structure under `build/<p>/<c>/`.
