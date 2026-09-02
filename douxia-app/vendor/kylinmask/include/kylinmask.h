/*
 * kylinmask.h — C API for the KylinMask text-masking engine.
 *
 * Single, stable, cross-language ABI. Every binding (C++, Go, Java/JNA,
 * Python/ctypes, Node/NAPI) calls into these functions. All returned
 * strings / arrays are heap-allocated by the library and MUST be freed with
 * the matching kylinmask_free_* function from the same binary (the cdylib).
 */
#ifndef KYLINMASK_H
#define KYLINMASK_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Opaque handles. */
typedef struct KylinMaskEngine KylinMaskEngine;
typedef struct KylinMaskStream KylinMaskStream;

/* Heap array of C strings (free with kylinmask_free_string_array). */
typedef struct KylinMaskStringArray {
    char **data;
    size_t len;
} KylinMaskStringArray;

/* Hit statistics snapshot (free with kylinmask_free_stats). */
typedef struct KylinMaskStats {
    uint64_t total;
    size_t rule_count;
    char **names;
    uint64_t *counts;
} KylinMaskStats;

/* Library version, e.g. "kylinmask/1.0.0". Do NOT free. */
const char *kylinmask_version(void);

/* A default JSON config template (free with kylinmask_free_string). */
char *kylinmask_default_config(void);

/* Create an engine. Pass NULL/empty for the built-in default.
 * Returns NULL on config error. Free with kylinmask_destroy. */
KylinMaskEngine *kylinmask_create(const char *json_config);

/* Destroy an engine. */
void kylinmask_destroy(KylinMaskEngine *e);

/* Mask a single NUL-terminated string. Free with kylinmask_free_string.
 * Returns NULL on bad arguments. */
char *kylinmask_mask_text(KylinMaskEngine *e, const char *text);

/* Structured (key-based) masking of a NUL-terminated JSON string.
 * Requires an engine created with a structured config; returns NULL when the
 * engine has no structured config (unsupported) or the input is invalid JSON.
 * Free with kylinmask_free_string. */
char *kylinmask_mask_json(KylinMaskEngine *e, const char *json);

/* Free a string returned by any kylinmask_* allocator. */
void kylinmask_free_string(char *p);

/* Mask a batch of `count` C strings. Free with kylinmask_free_string_array. */
KylinMaskStringArray kylinmask_mask_batch(KylinMaskEngine *e,
                                         const char *const *texts,
                                         size_t count);

/* Free a batch result. */
void kylinmask_free_string_array(KylinMaskStringArray *a);

/* Create a streaming masker bound to an engine. Free with
 * kylinmask_stream_destroy. */
KylinMaskStream *kylinmask_stream_create(KylinMaskEngine *e);

/* Push a raw byte chunk (len bytes, may contain NUL). Returns the masked
 * prefix that is safe to emit now. Free with kylinmask_free_string. */
char *kylinmask_stream_push(KylinMaskStream *s, const char *chunk, size_t len);

/* Finish streaming; returns any remaining masked text. Free with
 * kylinmask_free_string. */
char *kylinmask_stream_finish(KylinMaskStream *s);

/* Destroy a streaming masker. */
void kylinmask_stream_destroy(KylinMaskStream *s);

/* Read hit statistics. Free with kylinmask_free_stats. */
KylinMaskStats kylinmask_stats(KylinMaskEngine *e);

/* Free a statistics snapshot. */
void kylinmask_free_stats(KylinMaskStats *s);

#ifdef __cplusplus
}
#endif

#endif /* KYLINMASK_H */
