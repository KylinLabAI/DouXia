# DouXia — Local Build (`tools/build.py`)

A cross-platform (Python 3.8+, stdlib only) build helper that reproduces the
packaging commands of `.github/workflows/release.yml`, so a locally built host
installer equals what CI ships. Its target matrix is a SUPERSET of the CI matrix
(adds the mobile targets iOS/android/ohos as a capability superset — they are
skipped on a local host without the mobile toolchain).

## Platform matrix (SUPERSET of `release.yml`)

| Target            | Command (after `npm ci` → `npm run build`)               |
| ----------------- | --------------------------------------------------------- |
| `windows-x64`     | `npx electron-rebuild … ` (n/a) `&& npx electron-builder --win --config --publish=never` |
| `darwin-x64`      | `npx electron-rebuild --arch x64 && npx electron-builder --mac --x64 --config --publish=never` |
| `darwin-arm64`    | `npx electron-rebuild --arch arm64 && npx electron-builder --mac --arm64 --config --publish=never` |
| `ios-arm64`       | (mobile; skipped locally)                                |
| `android-arm64`   | (mobile; skipped locally)                                |
| `linux-x64`       | `npx electron-builder --linux --x64 --config --publish=never` |
| `ohos-arm64`      | (mobile; skipped locally)                                |

Electron is **non-cross-compilable**: you natively build the **host OS** only; the
mobile rows (iOS/android/ohos) are a declared superset that `target_prereqs` skips
on a local host. Requesting a foreign OS prints a skip note rather than building the
wrong thing. The release/pre-release local-build workflow selects the per-host set:
macOS host -> `--os darwin --os android --os linux`; Windows host -> `--os windows --os ohos`.

`npm ci` and `npm run build` run **per selected target** (DouXia is a monorepo with
the app under `douxia-app/`). Output lands in `douxia-app/dist/`, then is copied into
`out/`.

## CLI flags

| Flag             | Description                                                       |
| ---------------- | ----------------------------------------------------------------- |
| `--os OS`        | `windows` / `darwin` / `linux` / `android` / `ohos` (repeatable; host OS only for Electron; ios is selected via `--os darwin`; no flags builds every host-OS target). |
| `--arch ARCH`    | `x64` / `arm64` (repeatable).                                     |
| `--version V`    | Version label for build logging only — the packaged app version always comes from `douxia-app/package.json`. Default: `DOUXIA_VERSION` env > `git describe` > `package.json`. |
| `--test`         | Run `npm test` in `douxia-app/` before building.                 |
| `--list`         | Print the matrix and exit.                                        |

Examples:

```bash
python tools/build.py --list
python tools/build.py
python tools/build.py --os darwin --arch arm64
DOUXIA_VERSION=1.0.2 python tools/build.py --os darwin --arch x64
python tools/build.py --os darwin --os android --os linux   # macOS host release/pre-release set
python tools/build.py --os windows --os ohos                # Windows host set
```

## CI-parity contract

- Packaging flags are the same set as `release.yml`, order-independent
  (`npm run build`,
  `electron-rebuild --arch`, `electron-builder --mac/--win/--linux
  --x64/--arm64 --publish=never`).
- Version resolution: `--version` > `DOUXIA_VERSION` env > `git describe --tags`
  > `douxia-app/package.json` (the same source `release.yml` gates against the git
  tag — Rule 4).
- Toolchain is tech-agnostic: `node` detected via `TOOLCHAIN_BIN`; when missing,
  `build.py` best-effort auto-installs it via your OS package manager
  (`AUTO_INSTALL_TOOLCHAIN = True`). Mismatch of the `node` version vs
  `NODE_VERSION` is only a warning.

## Output layout

- Artifacts land in `out/` (gitignored): `douxia-<os>-<arch>.{exe,dmg,zip}`
  plus sibling `.sha256` checksums — same as the release assets.
- `tools/build.py` itself is committed as a dev tool.
