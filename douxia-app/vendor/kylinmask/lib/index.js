"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.Engine = exports.Stream = void 0;
exports.version = version;
/* eslint-disable @typescript-eslint/no-explicit-any */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const native = require("../build/Release/kylinmask.node");
/** Streaming masker bound to an Engine. */
class Stream {
    constructor(handle) {
        this.handle = handle;
    }
    /** Feed a chunk; returns the masked prefix safe to emit now. */
    push(chunk) {
        return this.handle.push(chunk);
    }
    /** Finish; returns any remaining masked text. */
    finish() {
        return this.handle.finish();
    }
}
exports.Stream = Stream;
/** The masking engine. */
class Engine {
    /** @param json JSON config string; omit for built-in default rules. */
    constructor(json) {
        this.handle = new native.Engine(json ?? null);
    }
    /** Mask a single string. */
    mask(text) {
        return this.handle.mask(text);
    }
    /** Structured (key-based) masking of a JSON string. Requires an engine
     *  created with a structured config (see configs/profiles/logger-v1.json);
     *  returns undefined when the engine has no structured config or the input
     *  is invalid JSON (C-FFI kylinmask_mask_json contract). */
    maskJson(json) {
        return this.handle.maskJson(json);
    }
    /** Mask a batch of strings. */
    maskBatch(texts) {
        return this.handle.maskBatch(texts);
    }
    /** Start a streaming session. */
    stream() {
        return new Stream(this.handle.stream());
    }
    /** Hit statistics. */
    stats() {
        return this.handle.stats();
    }
}
exports.Engine = Engine;
/** Library version string. */
function version() {
    return native.version();
}
