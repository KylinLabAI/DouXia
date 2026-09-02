// KylinMask — TypeScript/Node.js SDK (vendored into DouXia).
//
// Vendored from KylinMask wrappers/node v1.1.0. Adaptations vs upstream:
//   - Compiled to CommonJS (upstream ships ESM) so Electron main / vitest can
//     load it via plain require().
//   - Engine.maskJson() added: binds the C-FFI kylinmask_mask_json entry for
//     structured (key-based deny-list) masking.
//
// Wraps the native NAPI addon (build/Release/kylinmask.node) which itself calls
// the libkylinmask C-FFI core. Zero masking logic here.

/* eslint-disable @typescript-eslint/no-explicit-any */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const native: any = require("../build/Release/kylinmask.node");

export interface Stats {
  total: number;
  rules: Record<string, number>;
}

/** Streaming masker bound to an Engine. */
export class Stream {
  private handle: any;
  constructor(handle: any) {
    this.handle = handle;
  }
  /** Feed a chunk; returns the masked prefix safe to emit now. */
  push(chunk: string): string {
    return this.handle.push(chunk);
  }
  /** Finish; returns any remaining masked text. */
  finish(): string {
    return this.handle.finish();
  }
}

/** The masking engine. */
export class Engine {
  private handle: any;
  /** @param json JSON config string; omit for built-in default rules. */
  constructor(json?: string) {
    this.handle = new native.Engine(json ?? null);
  }
  /** Mask a single string. */
  mask(text: string): string {
    return this.handle.mask(text);
  }
  /** Structured (key-based) masking of a JSON string. Requires an engine
   *  created with a structured config (see configs/profiles/logger-v1.json);
   *  returns undefined when the engine has no structured config or the input
   *  is invalid JSON (C-FFI kylinmask_mask_json contract). */
  maskJson(json: string): string {
    return this.handle.maskJson(json);
  }
  /** Mask a batch of strings. */
  maskBatch(texts: string[]): string[] {
    return this.handle.maskBatch(texts);
  }
  /** Start a streaming session. */
  stream(): Stream {
    return new Stream(this.handle.stream());
  }
  /** Hit statistics. */
  stats(): Stats {
    return this.handle.stats();
  }
}

/** Library version string. */
export function version(): string {
  return native.version();
}
