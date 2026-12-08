# Native Module Contract

This is the single consumer-side table for every third-party native module DouXia
loads. It follows `dependency-library-module-management.md` (sections 2 and 5) and
is the source of truth for dependency restore, build staging, packaging, uninstall
and E2E verification. No module is located through a system environment variable.

| Field | KylinMask | LianXia |
|---|---|---|
| Module id | `kylinmask` | `lianxia` |
| Version pin | `v0.1.0-rc4` (`kylinartifacts.json` / `kylinartifacts.lock`) | `v0.1.0` (`kylinartifacts.json` / `kylinartifacts.lock`) |
| Platform slices | `darwin-x64`, `windows-x64` (TS binding `ts-any`) | `darwin-x64`, `windows-x64`, `ts-any` |
| Language binding | NAPI addon `@kylinlab/kylinmask` (`file:vendor/kylinmask/ts`; wrapper binding at `douxia-app/vendor/kylinmask/ts/binding.gyp`, consumed from `douxia-app/src/shared/logger.ts`) | koffi `@lianxia/sdk` (`douxia-app/src/main/lianxia/`) |
| Native file name | `libkylinmask.dylib` / `kylinmask.dll` (+ `kylinmask.dll.lib` import library) | `liblianxia_sdk.dylib` / `lianxia_sdk.dll` (staged canonical name `liblianxia_sdk.<ext>`) |
| Dev materialization path | `douxia-app/vendor/kylinmask/lib/<os>-<arch>/<native-file>` (kyart store link, dereferenced for npm scripts) | `douxia-app/vendor/lianxia/lib/<os>-<arch>/<native-file>` (kyart store core); `douxia-app/package.json` declares the app-owned copy `file:vendor/lianxia-app` prepared by `scripts/pull-lianxia.mjs` |
| Build stage path | `douxia-app/node_modules/@kylinlab/kylinmask/build/Release/` (node-gyp links the core from the assembled version root `../lib/<os>-<arch>`) | `douxia-app/node_modules/@lianxia/sdk/lib/<os>-<arch>/<native-file>` (`scripts/materialize-lianxia.mjs` merges the platform core from the store) |
| Install path | `node_modules/@kylinlab/kylinmask/**` (electron-builder `asarUnpack`) | `node_modules/@lianxia/sdk/**`, with the platform core under `lib/<os>-<arch>/` (electron-builder `files` + `asarUnpack` anchors) |
| Runtime resolver | `require('@kylinlab/kylinmask')` resolves the addon relative to the installed package; the addon uses the platform loader for its private core. No module-location environment variable. | `@lianxia/sdk` resolves `<pkg>/lib/<os>-<arch>/liblianxia_sdk.<ext>` relative to the materialized package. `LIANXIA_LIB` is an optional SDK diagnostic and is never set by DouXia. |
| Integrity proof | `kylinartifacts.lock` sha256 per slice (`darwin-x64`: `eeacf06e…`, `windows-x64`: `f97818f0…`), verified by `kyart install` | `kylinartifacts.lock` sha256 per slice (`darwin-x64`: `465879ae…`, `windows-x64`: `8174952e…`, `ts-any`: `b176d1a5…`), verified by `kyart install` |

## Environment policy

`KYLINMASK_DIR` is retired: no build step, test, launcher, installer or user
instruction may export it. `KYLINMASK_LIB_DIR` is an SDK-side optional build-time
diagnostic hook read by `vendor/kylinmask/ts/binding.gyp`; DouXia never sets or
propagates it, and node-gyp uses the bundle-relative path recorded above. Optional
SDK diagnostics such as `LIANXIA_LIB` may exist for direct SDK debugging but are
never required by DouXia and are never propagated by this repository.

A missing or wrong-architecture slice fails with an actionable message naming the
expected path in this table. There is no fallback to a system library and no pure
language substitute introduced merely to hide a missing module. Adding or removing
a module updates this table, the manifest, the lock, staging, packaging, tests and
user docs together.
