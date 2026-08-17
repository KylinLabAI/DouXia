# DouXia — Local Build (`build/build.py`)

A cross-platform (Python 3.8+, stdlib only) build helper that reproduces the
exact arch matrix and packaging commands of `.github/workflows/release.yml`,
so a locally built installer equals what CI ships.

## Platform matrix (parity with `release.yml`)

| Target            | Command                                            |
| ----------------- | -------------------------------------------------- |
| `windows-x64`     | `npm run build && npx electron-builder --win --publish=never` |
| `darwin-x64`      | `npm run build && npx electron-rebuild --arch x64 && npx electron-builder --mac --x64 --publish=never` |
| `darwin-arm64`    | `npm run build && npx electron-rebuild --arch arm64 && npx electron-builder --mac --arm64 --publish=never` |

Linux is **not** built (matches `release.yml`). Electron is **non-cross-compilable**:
you can only build the **host OS** on a given machine. Requesting a foreign OS
(e.g. `--os windows` on macOS) prints a skip note rather than building the wrong
thing.

## CLI flags

| Flag             | Description                                                       |
| ---------------- | ----------------------------------------------------------------- |
| `--all`          | Build every matrix target for the host OS.                        |
| `--os OS`        | `windows` / `darwin` / `linux` (host only for Electron).          |
| `--arch ARCH`    | `x64` / `arm64`.                                                  |
| `--version V`    | Version to stamp. Default: `DOUXIA_VERSION` env > `git describe` > `dev`. |
| `--test`         | Run `npm test` in `douxia-app/` before building.                 |
| `--list`         | Print the matrix and exit.                                        |

Examples:

```bash
python build/build.py --list
python build/build.py --all              # host OS only
python build/build.py --os darwin --arch arm64
DOUXIA_VERSION=1.0.2 python build/build.py --os darwin --arch x64
```

## CI-parity contract

- `build_cmd` / packaging flags are byte-identical to `release.yml` (the same
  `npm run build`, `electron-rebuild --arch`, and `electron-builder --mac/--win
  --x64/--arm64 --publish=never` invocations).
- Version is resolved from `douxia-app/package.json` (the same source `release.yml`
  gates against the git tag — Rule 4), surfaced via `DOUXIA_VERSION` env override.
- Toolchain is tech-agnostic: `node` is detected via `TOOLCHAIN_BIN`; when missing,
  `build.py` best-effort auto-installs it via your OS package manager
  (`AUTO_INSTALL_TOOLCHAIN = True`). Mismatch of the `node` version vs
  `NODE_VERSION` is only a warning.

## Output layout

- Artifacts land in `build/out/` (gitignored): `douxia-<os>-<arch>.{exe,dmg,zip}`
  plus sibling `.sha256` checksums — same as the release assets.
- `build/build.py` itself is committed as a dev tool.
