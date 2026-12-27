/**
 * KylinMask prebuilt-core loader for DouXia (logger-v1 profile).
 *
 * Loads the published C-ABI core directly through koffi (no npm `file:`
 * dependency, no node-gyp build, no writes into the read-only KylinArtifacts
 * store):
 *   - dev:  <repo>/vendor/kylinmask/ts/native/<lib>
 *   - installed: <resourcesPath>/vendor/kylinmask/ts/native/<lib>
 *   - fallback: <root>/vendor/kylinmask/lib/<slice>/<lib> (core-only slots)
 *
 * Any failure returns null so the caller fails closed via fallbackRedact().
 */

// Node builtins are required lazily inside node-only functions: this module is
// imported by shared/logger.ts, which is also bundled for the renderer where
// static `node:*` imports are externalized to __vite-browser-external.

export interface KylinMaskEngine {
  maskJson(json: string): string;
}

interface KoffiBindings {
  create(configJson: string): unknown;
  maskJson(handle: unknown, json: string): unknown;
  destroy(handle: unknown): void;
  version(): unknown;
}

const NATIVE_BUNDLES: Record<string, { slice: string; file: string }> = {
  "win32-x64": { slice: "windows-x64", file: "kylinmask.dll" },
  "win32-arm64": { slice: "windows-arm64", file: "kylinmask.dll" },
  "darwin-x64": { slice: "darwin-x64", file: "libkylinmask.dylib" },
  "darwin-arm64": { slice: "darwin-arm64", file: "libkylinmask.dylib" },
  "linux-x64": { slice: "linux-x64", file: "libkylinmask.so" },
  "linux-arm64": { slice: "linux-arm64", file: "libkylinmask.so" },
};

let bindings: KoffiBindings | null = null;
let bindingsTried = false;
let engine: KylinMaskEngine | null = null;
let engineTried = false;
let cleanupRegistered = false;

/** @internal Resolve the prebuilt core path for a given bundle root/platform. */
export function _kylinMaskNativePath(
  bundleRoot: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { join } = require("node:path") as typeof import("node:path");
  const bundle = NATIVE_BUNDLES[`${platform}-${arch}`];
  if (!bundle) throw new Error(`unsupported KylinMask platform slice ${platform}-${arch}`);
  return join(bundleRoot, "vendor", "kylinmask", "ts", "native", bundle.file);
}

function bundleRoots(): string[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { dirname } = require("node:path") as typeof import("node:path");
  const roots: string[] = [];
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources) roots.push(resources);
  const starts: string[] = [];
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { fileURLToPath } = require("node:url") as typeof import("node:url");
    starts.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    /* import.meta.url unavailable in CJS build */
  }
  if (typeof __dirname !== "undefined") starts.push(__dirname);
  for (const start of starts) {
    let current = start;
    for (let i = 0; i < 6; i += 1) {
      if (!roots.includes(current)) roots.push(current);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return roots;
}

function findPrebuiltCore(): string | null {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { existsSync } = require("node:fs") as typeof import("node:fs");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { join } = require("node:path") as typeof import("node:path");
  const bundle = NATIVE_BUNDLES[`${process.platform}-${process.arch}`];
  if (!bundle) return null;
  for (const root of bundleRoots()) {
    const candidates = [
      _kylinMaskNativePath(root),
      join(root, "vendor", "kylinmask", "lib", bundle.slice, bundle.file),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function loadKoffiBindings(libPath: string): KoffiBindings | null {
  if (bindingsTried) return bindings;
  bindingsTried = true;
  try {
    // Lazily required so koffi is never bundled into renderer code.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const koffi = require("koffi");
    const lib = koffi.load(libPath);
    // C-ABI v2 (include/kylinmask.h): UTF-8 inputs carry an explicit byte
    // length; fallible calls take a nullable int32_t *err out-parameter.
    // Returned heap strings are freed by kylinmask_free_string via a
    // disposable type, never by libc free.
    const kmFreeString = lib.func("kylinmask_free_string", "void", ["void *"]);
    const KmHeapStr = koffi.disposable("KmHeapStr", "str", kmFreeString);
    const kmCreate = lib.func("kylinmask_create", "void *", ["const char *", "size_t", "int32_t *"]);
    const kmMaskJson = lib.func(
      "kylinmask_mask_json", KmHeapStr, ["void *", "const char *", "size_t", "int32_t *"],
    );
    const kmDestroy = lib.func("kylinmask_destroy", "void", ["void *"]);
    const kmVersion = lib.func("kylinmask_version", "const char *", []);
    const kmLastError = lib.func("kylinmask_last_error", "const char *", []);

    bindings = {
      create: (configJson: string) => {
        const errBuf = Buffer.alloc(4);
        const handle = kmCreate(configJson, Buffer.byteLength(configJson, "utf8"), errBuf);
        if (!handle) {
          const code = errBuf.readInt32LE(0);
          console.error("[kylinmask] kylinmask_create failed (err=%d): %s",
            code, String(kmLastError()));
          return null;
        }
        return handle;
      },
      maskJson: (handle: unknown, json: string) => {
        const errBuf = Buffer.alloc(4);
        const out = kmMaskJson(handle, json, Buffer.byteLength(json, "utf8"), errBuf);
        const code = errBuf.readInt32LE(0);
        if (code !== 0 && !out) {
          console.error("[kylinmask] kylinmask_mask_json failed (err=%d): %s",
            code, String(kmLastError()));
        }
        return out;
      },
      destroy: (handle: unknown) => kmDestroy(handle),
      version: () => kmVersion(),
    };
  } catch {
    bindings = null;
  }
  return bindings;
}

function registerCleanup(handle: unknown): void {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  const cleanup = () => {
    try {
      bindings?.destroy(handle);
    } catch {
      /* ignore */
    }
  };
  process.once("beforeExit", cleanup);
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require("electron");
    electron?.app?.on?.("before-quit", cleanup);
  } catch {
    /* not running under Electron — beforeExit covers it */
  }
}

/** Create the native masking engine from the prebuilt core, or null. */
export function loadKylinMaskEngine(denylist: readonly string[]): KylinMaskEngine | null {
  if (engineTried) return engine;
  engineTried = true;
  if (typeof require !== "function") return null;
  const libPath = findPrebuiltCore();
  if (!libPath) return null;
  const api = loadKoffiBindings(libPath);
  if (!api) return null;
  const config = JSON.stringify({
    version: 1,
    include_builtin: false,
    rules: [],
    structured: {
      key_denylist: [...denylist],
      value_mask: "***",
      max_depth: 64,
    },
  });
  const handle = api.create(config);
  if (!handle) return null;
  engine = {
    maskJson: (json: string): string => {
      const out: unknown = api.maskJson(handle, json);
      return typeof out === "string" && out.length > 0 ? out : "";
    },
  };
  registerCleanup(handle);
  return engine;
}
