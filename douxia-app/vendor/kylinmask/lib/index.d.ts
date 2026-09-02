export interface Stats {
    total: number;
    rules: Record<string, number>;
}
/** Streaming masker bound to an Engine. */
export declare class Stream {
    private handle;
    constructor(handle: any);
    /** Feed a chunk; returns the masked prefix safe to emit now. */
    push(chunk: string): string;
    /** Finish; returns any remaining masked text. */
    finish(): string;
}
/** The masking engine. */
export declare class Engine {
    private handle;
    /** @param json JSON config string; omit for built-in default rules. */
    constructor(json?: string);
    /** Mask a single string. */
    mask(text: string): string;
    /** Structured (key-based) masking of a JSON string. Requires an engine
     *  created with a structured config (see configs/profiles/logger-v1.json);
     *  returns undefined when the engine has no structured config or the input
     *  is invalid JSON (C-FFI kylinmask_mask_json contract). */
    maskJson(json: string): string;
    /** Mask a batch of strings. */
    maskBatch(texts: string[]): string[];
    /** Start a streaming session. */
    stream(): Stream;
    /** Hit statistics. */
    stats(): Stats;
}
/** Library version string. */
export declare function version(): string;
