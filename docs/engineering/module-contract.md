# Native Module Contract

This is the single consumer-side table for every third-party native module DouXia
loads. It follows `dependency-library-module-management.md` (sections 2 and 5) and
is the source of truth for dependency restore, build staging, packaging, uninstall
and E2E verification. No module is located through a system environment variable.

| Field | KylinMask | LianXia |
|---|---|---|
| Module id | `kylinmask` | `lianxia` |
| Version pin | `v0.1.6` (`kylinartifacts.json` / `kylinartifacts.lock`) | `v0.1.15` (`kylinartifacts.json` / `kylinartifacts.lock`) |
| Platform slices | `darwin-x64`, `windows-x64` (TS binding `ts-any`) | `darwin-x64`, `windows-x64`, `ts-any` |
| Language binding | koffi C-ABI bridge (`douxia-app/src/shared/kylinmask-native.ts`, consumed from `douxia-app/src/shared/logger.ts`) loading the prebuilt core directly from `vendor/kylinmask/ts/native/` — no npm `file:` dependency, no node-gyp build | koffi `@lianxia/sdk` (`douxia-app/src/main/lianxia/`) |
| Native file name | `libkylinmask.dylib` / `kylinmask.dll` (+ `kylinmask.dll.lib` import library) | `liblianxia_sdk.dylib` / `lianxia_sdk.dll` (staged canonical name `liblianxia_sdk.<ext>`) |
| Dev materialization path | `douxia-app/vendor/kylinmask/lib/<os>-<arch>/<native-file>` (kyart store link, dereferenced for npm scripts) | `douxia-app/vendor/lianxia/lib/<os>-<arch>/<native-file>` (kyart store core); `douxia-app/package.json` declares the app-owned copy `file:vendor/lianxia-app` prepared by `scripts/pull-lianxia.mjs` |
| Build stage path | none — the prebuilt core ships inside `douxia-app/vendor/kylinmask/ts/native/` | `douxia-app/node_modules/@lianxia/sdk/lib/<os>-<arch>/<native-file>` (`scripts/materialize-lianxia.mjs` merges the platform core from the store) |
| Install path | `resources/vendor/kylinmask/ts/native/<native-file>` (electron-builder `extraResources`) | `node_modules/@lianxia/sdk/**`, with the platform core under `lib/<os>-<arch>/` (electron-builder `files` + `asarUnpack` anchors) |
| Runtime resolver | `_kylinMaskNativePath` in `douxia-app/src/shared/kylinmask-native.ts` resolves `vendor/kylinmask/ts/native/<native-file>` from the app bundle root / `process.resourcesPath` and loads it via `koffi`. No module-location environment variable. | `@lianxia/sdk` resolves `<pkg>/lib/<os>-<arch>/liblianxia_sdk.<ext>` relative to the materialized package. `LIANXIA_LIB` is an optional SDK diagnostic and is never set by DouXia. |
| Integrity proof | `kylinartifacts.lock` sha256 per slice (`darwin-x64`: `5fc117df…`; `windows-x64` appended on the Windows builder by `kyart install --frozen`), verified by `kyart install` | `kylinartifacts.lock` sha256 per slice (`darwin-x64`: `468e2a97…`, `windows-x64`: `ac4ff02b…`, `ts-any`: `c0042417…`), verified by `kyart install` |

## Environment policy

`KYLINMASK_DIR` is retired: no build step, test, launcher, installer or user
instruction may export it. `KYLINMASK_LIB_DIR` is an SDK-side optional build-time
override; DouXia never sets or propagates it, and the koffi loader uses the
bundle-relative path recorded above. Optional
SDK diagnostics such as `LIANXIA_LIB` may exist for direct SDK debugging but are
never required by DouXia and are never propagated by this repository.

A missing or wrong-architecture slice fails with an actionable message naming the
expected path in this table. There is no fallback to a system library and no pure
language substitute introduced merely to hide a missing module. Adding or removing
a module updates this table, the manifest, the lock, staging, packaging, tests and
user docs together.
