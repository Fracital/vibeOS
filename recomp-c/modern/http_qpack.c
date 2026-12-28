/*
 * RFC 9204 QPACK (Field Compression for HTTP/3) core ported to
 * standalone C for wasm32-freestanding (backing msquic.dll / HTTP/3).
 *
 * Origins and specifications:
 *   - IETF RFC 9204 (QPACK: Field Compression for HTTP/3):
 *       Section 3.2   (Dynamic table, capacity, eviction, absolute indexing)
 *       Section 3.2.4 (Relative indexing on encoder stream)
 *       Section 3.2.5 (Relative indexing in field sections)
 *       Section 3.2.6 (Post-base indexing in field sections)
 *       Section 4.1.1 (Prefix integers, overflow-safe)
 *       Section 4.1.2 (String literals, H bit)
 *       Section 4.3.1 (Set Dynamic Table Capacity: 001xxxxx)
 *       Section 4.3.2 (Insert with Name Reference: 1Txxxxxx)
 *       Section 4.3.3 (Insert with Literal Name: 01xxxxxx)
 *       Section 4.3.4 (Duplicate: 000xxxxx)
 *       Section 4.4.1 (Section Acknowledgment: 1xxxxxxx)
 *       Section 4.4.2 (Stream Cancellation: 01xxxxxx)
 *       Section 4.4.3 (Insert Count Increment: 00xxxxxx)
 *       Section 4.5.1 (Encoded Field Section Prefix: RIC + S + Delta Base)
 *       Section 4.5.2 (Indexed Field Line: 1Txxxxxx)
 *       Section 4.5.3 (Indexed Field Line with Post-Base Index: 0001xxxx)
 *       Section 4.5.4 (Literal Field Line with Name Reference: 01NTxxxx)
 *       Section 4.5.5 (Literal Field Line with Post-Base Name Ref: 0000Nxxx)
 *       Section 4.5.6 (Literal Field Line with Literal Name: 001Nxxxx)
 *       Appendix A    (Static Table, 99 entries, indices 0..98)
 *
 * Standalone freestanding wasm32 build:
 *   - 0 imports, 0 warnings, static pools only.
 *   - All 8-bit parameters use BYTE (uint8_t) to avoid signed char ABI.
 *   - No libc memcpy/memset/memcmp calls. Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef uint64_t QWORD;

/* ---- Error codes ---- */

#define QPACK_OK                    0
#define QPACK_ERR_INVALID_ARG      -1
#define QPACK_ERR_NEED_MORE        -2
#define QPACK_ERR_BUFFER_TOO_SMALL -3
#define QPACK_ERR_INT_OVERFLOW     -4
#define QPACK_ERR_BAD_INDEX        -5
#define QPACK_ERR_HUFF_UNSUPPORTED -6
#define QPACK_ERR_TABLE_SIZE       -7
#define QPACK_ERR_NO_CTX           -8
#define QPACK_ERR_ENTRY_TOO_LARGE  -9
#define QPACK_ERR_TOO_MANY_HEADERS -10
#define QPACK_ERR_PROTOCOL         -11
#define QPACK_ERR_BLOCKED          -12
#define QPACK_ERR_DECOMPRESSION    -13

/* ---- RFC 9204 constants ---- */

#define QPACK_STATIC_COUNT          99u
#define QPACK_ENTRY_OVERHEAD        32u
#define QPACK_DEFAULT_MAX_CAPACITY  4096u
#define QPACK_MAX_CONTEXTS          8u
#define QPACK_MAX_DYN_ENTRIES       128u
#define QPACK_DYN_BUF_SIZE          16384u
#define QPACK_SCRATCH_SIZE          16384u
#define QPACK_DECODE_MAX_HEADERS    128u
#define QPACK_DECODE_BUF_SIZE       16384u

/* ---- Field line flags ---- */

#define QPACK_FLAG_NEVER_INDEX      1u
#define QPACK_FLAG_STATIC_INDEXED   2u
#define QPACK_FLAG_DYN_INDEXED      4u
#define QPACK_FLAG_POST_BASE        8u

/* ---- Decoder stream instruction types ---- */

#define QPACK_DEC_INSTR_SECTION_ACK   1u
#define QPACK_DEC_INSTR_STREAM_CANCEL 2u
#define QPACK_DEC_INSTR_INSERT_INC    3u

/* ---- Freestanding byte helpers ---- */

INTERNAL void q_copy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void q_zero(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL INT q_eq(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return 0;
    }
    for (i = 0u; i < a_len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- RFC 9204 Appendix A Static Table (99 entries, 0..98) ---- */

typedef struct {
    const char *name;
    DWORD name_len;
    const char *val;
    DWORD val_len;
} QpackStaticEntry;

#define SE(n, v) { (n), (DWORD)(sizeof(n) - 1u), (v), (DWORD)(sizeof(v) - 1u) }

static const QpackStaticEntry g_static_table[QPACK_STATIC_COUNT] = {
    /* 0  */ SE(":authority", ""),
    /* 1  */ SE(":path", "/"),
    /* 2  */ SE("age", "0"),
    /* 3  */ SE("content-disposition", ""),
    /* 4  */ SE("content-length", "0"),
    /* 5  */ SE("cookie", ""),
    /* 6  */ SE("date", ""),
    /* 7  */ SE("etag", ""),
    /* 8  */ SE("if-modified-since", ""),
    /* 9  */ SE("if-none-match", ""),
    /* 10 */ SE("last-modified", ""),
    /* 11 */ SE("link", ""),
    /* 12 */ SE("location", ""),
    /* 13 */ SE("referer", ""),
    /* 14 */ SE("set-cookie", ""),
    /* 15 */ SE(":method", "CONNECT"),
    /* 16 */ SE(":method", "DELETE"),
    /* 17 */ SE(":method", "GET"),
    /* 18 */ SE(":method", "HEAD"),
    /* 19 */ SE(":method", "OPTIONS"),
    /* 20 */ SE(":method", "POST"),
    /* 21 */ SE(":method", "PUT"),
    /* 22 */ SE(":scheme", "http"),
    /* 23 */ SE(":scheme", "https"),
    /* 24 */ SE(":status", "103"),
    /* 25 */ SE(":status", "200"),
    /* 26 */ SE(":status", "304"),
    /* 27 */ SE(":status", "404"),
    /* 28 */ SE(":status", "503"),
    /* 29 */ SE("accept", "*/*"),
    /* 30 */ SE("accept", "application/dns-message"),
    /* 31 */ SE("accept-encoding", "gzip, deflate, br"),
    /* 32 */ SE("accept-ranges", "bytes"),
    /* 33 */ SE("access-control-allow-headers", "cache-control"),
    /* 34 */ SE("access-control-allow-headers", "content-type"),
    /* 35 */ SE("access-control-allow-origin", "*"),
    /* 36 */ SE("cache-control", "max-age=0"),
    /* 37 */ SE("cache-control", "max-age=2592000"),
    /* 38 */ SE("cache-control", "max-age=604800"),
    /* 39 */ SE("cache-control", "no-cache"),
    /* 40 */ SE("cache-control", "no-store"),
    /* 41 */ SE("cache-control", "public, max-age=31536000"),
    /* 42 */ SE("content-encoding", "br"),
    /* 43 */ SE("content-encoding", "gzip"),
    /* 44 */ SE("content-type", "application/dns-message"),
    /* 45 */ SE("content-type", "application/javascript"),
    /* 46 */ SE("content-type", "application/json"),
    /* 47 */ SE("content-type", "application/x-www-form-urlencoded"),
    /* 48 */ SE("content-type", "image/gif"),
    /* 49 */ SE("content-type", "image/jpeg"),
    /* 50 */ SE("content-type", "image/png"),
    /* 51 */ SE("content-type", "text/css"),
    /* 52 */ SE("content-type", "text/html; charset=utf-8"),
    /* 53 */ SE("content-type", "text/plain"),
    /* 54 */ SE("content-type", "text/plain;charset=utf-8"),
    /* 55 */ SE("range", "bytes=0-"),
    /* 56 */ SE("strict-transport-security", "max-age=31536000"),
    /* 57 */ SE("strict-transport-security", "max-age=31536000; includesubdomains"),
    /* 58 */ SE("strict-transport-security", "max-age=31536000; includesubdomains; preload"),
    /* 59 */ SE("vary", "accept-encoding"),
    /* 60 */ SE("vary", "origin"),
    /* 61 */ SE("x-content-type-options", "nosniff"),
    /* 62 */ SE("x-xss-protection", "1; mode=block"),
    /* 63 */ SE(":status", "100"),
    /* 64 */ SE(":status", "204"),
    /* 65 */ SE(":status", "206"),
    /* 66 */ SE(":status", "302"),
    /* 67 */ SE(":status", "400"),
    /* 68 */ SE(":status", "403"),
    /* 69 */ SE(":status", "421"),
    /* 70 */ SE(":status", "425"),
    /* 71 */ SE(":status", "500"),
    /* 72 */ SE("accept-language", ""),
    /* 73 */ SE("access-control-allow-credentials", "FALSE"),
    /* 74 */ SE("access-control-allow-credentials", "TRUE"),
    /* 75 */ SE("access-control-allow-headers", "*"),
    /* 76 */ SE("access-control-allow-methods", "get"),
    /* 77 */ SE("access-control-allow-methods", "get, post, options"),
    /* 78 */ SE("access-control-allow-methods", "options"),
    /* 79 */ SE("access-control-expose-headers", "content-length"),
    /* 80 */ SE("access-control-request-headers", "content-type"),
    /* 81 */ SE("access-control-request-method", "get"),
    /* 82 */ SE("access-control-request-method", "post"),
    /* 83 */ SE("alt-svc", "clear"),
    /* 84 */ SE("authorization", ""),
    /* 85 */ SE("content-security-policy", "script-src 'none'; object-src 'none'; base-uri 'none'"),
    /* 86 */ SE("early-data", "1"),
    /* 87 */ SE("expect-ct", ""),
    /* 88 */ SE("forwarded", ""),
    /* 89 */ SE("if-range", ""),
    /* 90 */ SE("origin", ""),
    /* 91 */ SE("purpose", "prefetch"),
    /* 92 */ SE("server", ""),
    /* 93 */ SE("timing-allow-origin", "*"),
    /* 94 */ SE("upgrade-insecure-requests", "1"),
    /* 95 */ SE("user-agent", ""),
    /* 96 */ SE("x-forwarded-for", ""),
    /* 97 */ SE("x-frame-options", "deny"),
    /* 98 */ SE("x-frame-options", "sameorigin")
};

#undef SE

/* ---- Dynamic table context and static pools ---- */

typedef struct {
    DWORD abs_index;
    DWORD name_off;
    DWORD name_len;
    DWORD val_off;
    DWORD val_len;
    DWORD entry_size;
} QpackDynEntry;

typedef struct {
    DWORD used;
    DWORD max_capacity;
    DWORD capacity;
    DWORD size;
    DWORD max_entries;
    DWORD insert_count;
    DWORD dropped_count;
    DWORD known_received_count;
    DWORD head;
    DWORD count;
    DWORD data_head;
    DWORD data_tail;
    DWORD alloc_end;
    QpackDynEntry entries[QPACK_MAX_DYN_ENTRIES];
    BYTE buf[QPACK_DYN_BUF_SIZE];
} QpackCtx;

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD val_off;
    DWORD val_len;
    DWORD flags;
} QpackDecodedHeader;

static QpackCtx g_ctx[QPACK_MAX_CONTEXTS];
static BYTE g_scratch[QPACK_SCRATCH_SIZE];

static QpackDecodedHeader g_decoded[QPACK_DECODE_MAX_HEADERS];
static BYTE g_decoded_buf[QPACK_DECODE_BUF_SIZE];
static DWORD g_decoded_count = 0u;
static DWORD g_decoded_buf_used = 0u;
static DWORD g_decoded_ric = 0u;
static DWORD g_decoded_base = 0u;

/* ---- Internal context helpers ---- */

INTERNAL QpackCtx *get_ctx(INT ctx_id) {
    if (ctx_id < 0 || (DWORD)ctx_id >= QPACK_MAX_CONTEXTS) {
        return NULL;
    }
    if (!g_ctx[ctx_id].used) {
        return NULL;
    }
    return &g_ctx[ctx_id];
}

INTERNAL void ctx_reset_dynamic(QpackCtx *ctx) {
    ctx->size = 0u;
    ctx->insert_count = 0u;
    ctx->dropped_count = 0u;
    ctx->known_received_count = 0u;
    ctx->head = 0u;
    ctx->count = 0u;
    ctx->data_head = 0u;
    ctx->data_tail = 0u;
    ctx->alloc_end = QPACK_DYN_BUF_SIZE;
}

INTERNAL void ctx_evict_one(QpackCtx *ctx) {
    QpackDynEntry *e;
    if (ctx->count == 0u) {
        return;
    }
    e = &ctx->entries[ctx->head];
    ctx->size -= e->entry_size;
    ctx->head = (ctx->head + 1u) % QPACK_MAX_DYN_ENTRIES;
    ctx->count -= 1u;
    ctx->dropped_count += 1u;
    if (ctx->count == 0u) {
        ctx->data_head = 0u;
        ctx->data_tail = 0u;
        ctx->alloc_end = QPACK_DYN_BUF_SIZE;
    } else {
        QpackDynEntry *next = &ctx->entries[ctx->head];
        ctx->data_tail = next->name_off;
        if (ctx->data_tail < ctx->data_head) {
            ctx->alloc_end = QPACK_DYN_BUF_SIZE;
        }
    }
}

INTERNAL void ctx_evict_to_capacity(QpackCtx *ctx) {
    while (ctx->count > 0u && ctx->size > ctx->capacity) {
        ctx_evict_one(ctx);
    }
}

INTERNAL INT ctx_dyn_reserve_bytes(QpackCtx *ctx, DWORD need, DWORD *out_off) {
    if (need > QPACK_DYN_BUF_SIZE) {
        return QPACK_ERR_ENTRY_TOO_LARGE;
    }
    for (;;) {
        if (ctx->count == 0u) {
            ctx->data_head = 0u;
            ctx->data_tail = 0u;
            ctx->alloc_end = QPACK_DYN_BUF_SIZE;
            *out_off = 0u;
            return QPACK_OK;
        }
        if (ctx->data_head >= ctx->data_tail) {
            if (QPACK_DYN_BUF_SIZE - ctx->data_head >= need) {
                *out_off = ctx->data_head;
                return QPACK_OK;
            }
            /* Wrap to offset 0 only if it fits strictly before data_tail. */
            if (ctx->data_tail >= need) {
                ctx->alloc_end = ctx->data_head;
                ctx->data_head = 0u;
                *out_off = 0u;
                return QPACK_OK;
            }
        } else {
            if (ctx->data_tail - ctx->data_head >= need) {
                *out_off = ctx->data_head;
                return QPACK_OK;
            }
        }
        ctx_evict_one(ctx);
    }
}

INTERNAL INT ctx_dyn_insert_internal(
    QpackCtx *ctx,
    const BYTE *name, DWORD name_len,
    const BYTE *val, DWORD val_len
) {
    QWORD entry_sz64 = (QWORD)name_len + (QWORD)val_len + (QWORD)QPACK_ENTRY_OVERHEAD;
    DWORD entry_sz;
    DWORD total_bytes;
    DWORD off;
    DWORD slot;
    QpackDynEntry *e;
    INT rc;

    if (entry_sz64 > 0xFFFFFFFFull) {
        return QPACK_ERR_ENTRY_TOO_LARGE;
    }
    entry_sz = (DWORD)entry_sz64;
    if (entry_sz > ctx->capacity) {
        return QPACK_ERR_ENTRY_TOO_LARGE;
    }
    total_bytes = name_len + val_len;
    if (total_bytes > QPACK_DYN_BUF_SIZE) {
        return QPACK_ERR_ENTRY_TOO_LARGE;
    }

    while (ctx->count > 0u &&
           ((ctx->size + entry_sz > ctx->capacity) ||
            (ctx->count >= QPACK_MAX_DYN_ENTRIES))) {
        ctx_evict_one(ctx);
    }

    rc = ctx_dyn_reserve_bytes(ctx, total_bytes, &off);
    if (rc != QPACK_OK) {
        return rc;
    }

    if (name_len > 0u) {
        q_copy(&ctx->buf[off], name, name_len);
    }
    if (val_len > 0u) {
        q_copy(&ctx->buf[off + name_len], val, val_len);
    }

    slot = (ctx->head + ctx->count) % QPACK_MAX_DYN_ENTRIES;
    e = &ctx->entries[slot];
    e->abs_index = ctx->insert_count;
    e->name_off = off;
    e->name_len = name_len;
    e->val_off = off + name_len;
    e->val_len = val_len;
    e->entry_size = entry_sz;

    ctx->data_head = off + total_bytes;
    ctx->size += entry_sz;
    ctx->count += 1u;
    ctx->insert_count += 1u;
    return QPACK_OK;
}

INTERNAL const QpackDynEntry *ctx_dyn_get_abs(const QpackCtx *ctx, DWORD abs_index) {
    DWORD delta;
    DWORD slot;
    if (abs_index < ctx->dropped_count || abs_index >= ctx->insert_count) {
        return NULL;
    }
    delta = abs_index - ctx->dropped_count;
    if (delta >= ctx->count) {
        return NULL;
    }
    slot = (ctx->head + delta) % QPACK_MAX_DYN_ENTRIES;
    return &ctx->entries[slot];
}

INTERNAL INT resolve_name_ref(
    const QpackCtx *ctx,
    INT is_static,
    INT is_post_base,
    DWORD base,
    DWORD idx,
    const BYTE **out_name,
    DWORD *out_name_len,
    DWORD *out_abs_ref,
    INT *out_has_dyn_ref
) {
    if (is_static) {
        if (idx >= QPACK_STATIC_COUNT) {
            return QPACK_ERR_BAD_INDEX;
        }
        *out_name = (const BYTE *)g_static_table[idx].name;
        *out_name_len = g_static_table[idx].name_len;
        if (out_has_dyn_ref) {
            *out_has_dyn_ref = 0;
        }
        return QPACK_OK;
    } else {
        DWORD abs_idx;
        const QpackDynEntry *e;
        if (is_post_base) {
            if (idx > 0xFFFFFFFFu - base) {
                return QPACK_ERR_INT_OVERFLOW;
            }
            abs_idx = base + idx;
        } else {
            if (idx >= base) {
                return QPACK_ERR_BAD_INDEX;
            }
            abs_idx = base - idx - 1u;
        }
        e = ctx_dyn_get_abs(ctx, abs_idx);
        if (!e) {
            return QPACK_ERR_BAD_INDEX;
        }
        *out_name = &ctx->buf[e->name_off];
        *out_name_len = e->name_len;
        if (out_abs_ref) {
            *out_abs_ref = abs_idx;
        }
        if (out_has_dyn_ref) {
            *out_has_dyn_ref = 1;
        }
        return QPACK_OK;
    }
}

/* ---- Prefix integer encode/decode (overflow-safe) ---- */

INTERNAL INT pref_int_encode_qword(
    BYTE *dst, DWORD dst_cap,
    BYTE prefix_bits, BYTE high_bits,
    QWORD value
) {
    BYTE max_prefix;
    BYTE masked_high;
    DWORD pos = 0u;

    if (!dst || prefix_bits < 1u || prefix_bits > 8u) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (dst_cap == 0u) {
        return QPACK_ERR_BUFFER_TOO_SMALL;
    }
    max_prefix = (BYTE)((1u << prefix_bits) - 1u);
    masked_high = (BYTE)(high_bits & (BYTE)(~max_prefix));

    if (value < (QWORD)max_prefix) {
        dst[0] = (BYTE)(masked_high | (BYTE)value);
        return 1;
    }

    dst[pos++] = (BYTE)(masked_high | max_prefix);
    value -= (QWORD)max_prefix;

    while (value >= 128ull) {
        if (pos >= dst_cap) {
            return QPACK_ERR_BUFFER_TOO_SMALL;
        }
        dst[pos++] = (BYTE)((value & 0x7Full) | 0x80u);
        value >>= 7u;
    }
    if (pos >= dst_cap) {
        return QPACK_ERR_BUFFER_TOO_SMALL;
    }
    dst[pos++] = (BYTE)(value & 0x7Full);
    return (INT)pos;
}

INTERNAL INT pref_int_decode_qword(
    const BYTE *src, DWORD src_len,
    BYTE prefix_bits,
    QWORD *out_val,
    DWORD *out_consumed
) {
    BYTE max_prefix;
    QWORD val;
    DWORD pos = 1u;
    DWORD shift = 0u;

    if (!src || !out_val || !out_consumed || prefix_bits < 1u || prefix_bits > 8u) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (src_len == 0u) {
        return QPACK_ERR_NEED_MORE;
    }
    max_prefix = (BYTE)((1u << prefix_bits) - 1u);
    val = (QWORD)(src[0] & max_prefix);

    if (val < (QWORD)max_prefix) {
        *out_val = val;
        *out_consumed = 1u;
        return QPACK_OK;
    }

    for (;;) {
        BYTE b;
        QWORD low;
        QWORD add;
        if (pos >= src_len) {
            return QPACK_ERR_NEED_MORE;
        }
        b = src[pos++];
        low = (QWORD)(b & 0x7Fu);
        if (shift >= 64u) {
            if (low != 0ull) {
                return QPACK_ERR_INT_OVERFLOW;
            }
        } else {
            if (low > (0xFFFFFFFFFFFFFFFFull >> shift)) {
                return QPACK_ERR_INT_OVERFLOW;
            }
            add = low << shift;
            if (val > 0xFFFFFFFFFFFFFFFFull - add) {
                return QPACK_ERR_INT_OVERFLOW;
            }
            val += add;
        }
        if ((b & 0x80u) == 0u) {
            break;
        }
        if (shift >= 63u) {
            return QPACK_ERR_INT_OVERFLOW;
        }
        shift += 7u;
    }

    *out_val = val;
    *out_consumed = pos;
    return QPACK_OK;
}

INTERNAL INT pref_int_decode_dword(
    const BYTE *src, DWORD src_len,
    BYTE prefix_bits,
    DWORD *out_val,
    DWORD *out_consumed
) {
    QWORD v = 0ull;
    INT rc = pref_int_decode_qword(src, src_len, prefix_bits, &v, out_consumed);
    if (rc != QPACK_OK) {
        return rc;
    }
    if (v > 0xFFFFFFFFull) {
        return QPACK_ERR_INT_OVERFLOW;
    }
    *out_val = (DWORD)v;
    return QPACK_OK;
}

/* ---- String literal encode/decode (Section 4.1.2) ---- */

INTERNAL INT string_encode_raw(
    BYTE *dst, DWORD dst_cap,
    BYTE prefix_bits, BYTE high_bits,
    const BYTE *str, DWORD str_len
) {
    BYTE h_mask = (BYTE)(1u << prefix_bits);
    BYTE cleared_high = (BYTE)(high_bits & (BYTE)(~h_mask));
    INT n = pref_int_encode_qword(dst, dst_cap, prefix_bits, cleared_high, (QWORD)str_len);
    if (n < 0) {
        return n;
    }
    if ((DWORD)n + str_len > dst_cap) {
        return QPACK_ERR_BUFFER_TOO_SMALL;
    }
    if (str_len > 0u && str) {
        q_copy(&dst[n], str, str_len);
    }
    return n + (INT)str_len;
}

INTERNAL INT string_decode_raw(
    const BYTE *src, DWORD src_len,
    BYTE prefix_bits,
    const BYTE **out_ptr,
    DWORD *out_len,
    DWORD *out_consumed
) {
    BYTE h_mask;
    DWORD slen = 0u;
    DWORD hdr_len = 0u;
    INT rc;

    if (!src || !out_ptr || !out_len || !out_consumed || prefix_bits < 1u || prefix_bits > 7u) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (src_len == 0u) {
        return QPACK_ERR_NEED_MORE;
    }
    h_mask = (BYTE)(1u << prefix_bits);
    if ((src[0] & h_mask) != 0u) {
        return QPACK_ERR_HUFF_UNSUPPORTED;
    }
    rc = pref_int_decode_dword(src, src_len, prefix_bits, &slen, &hdr_len);
    if (rc != QPACK_OK) {
        return rc;
    }
    if (slen > src_len - hdr_len) {
        return QPACK_ERR_NEED_MORE;
    }
    *out_ptr = src + hdr_len;
    *out_len = slen;
    *out_consumed = hdr_len + slen;
    return QPACK_OK;
}

/* ---- Decoded header buffer push helper ---- */

INTERNAL INT push_decoded(
    const BYTE *name, DWORD name_len,
    const BYTE *val, DWORD val_len,
    DWORD flags
) {
    QpackDecodedHeader *h;
    if (g_decoded_count >= QPACK_DECODE_MAX_HEADERS) {
        return QPACK_ERR_TOO_MANY_HEADERS;
    }
    if (name_len > QPACK_DECODE_BUF_SIZE - g_decoded_buf_used) {
        return QPACK_ERR_BUFFER_TOO_SMALL;
    }
    if (val_len > QPACK_DECODE_BUF_SIZE - (g_decoded_buf_used + name_len)) {
        return QPACK_ERR_BUFFER_TOO_SMALL;
    }
    h = &g_decoded[g_decoded_count++];
    h->name_off = g_decoded_buf_used;
    h->name_len = name_len;
    if (name_len > 0u) {
        q_copy(&g_decoded_buf[g_decoded_buf_used], name, name_len);
        g_decoded_buf_used += name_len;
    }
    h->val_off = g_decoded_buf_used;
    h->val_len = val_len;
    if (val_len > 0u) {
        q_copy(&g_decoded_buf[g_decoded_buf_used], val, val_len);
        g_decoded_buf_used += val_len;
    }
    h->flags = flags;
    return QPACK_OK;
}

/* ---- Required Insert Count & Delta Base (Section 4.5.1.1 / 4.5.1.2) ---- */

WASM_EXPORT INT qpack_encode_ric(DWORD req_insert_count, DWORD max_entries) {
    QWORD full_range;
    if (req_insert_count == 0u) {
        return 0;
    }
    if (max_entries == 0u) {
        return QPACK_ERR_TABLE_SIZE;
    }
    full_range = (QWORD)max_entries * 2ull;
    return (INT)(((QWORD)req_insert_count % full_range) + 1ull);
}

WASM_EXPORT INT qpack_decode_ric(
    DWORD encoded_ric,
    DWORD max_entries,
    DWORD total_insert_count,
    DWORD *out_ric
) {
    QWORD full_range;
    QWORD max_value;
    QWORD max_wrapped;
    QWORD ric;

    if (!out_ric) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (encoded_ric == 0u) {
        *out_ric = 0u;
        return QPACK_OK;
    }
    if (max_entries == 0u) {
        return QPACK_ERR_DECOMPRESSION;
    }
    full_range = (QWORD)max_entries * 2ull;
    if ((QWORD)encoded_ric > full_range) {
        return QPACK_ERR_DECOMPRESSION;
    }
    max_value = (QWORD)total_insert_count + (QWORD)max_entries;
    max_wrapped = (max_value / full_range) * full_range;
    ric = max_wrapped + (QWORD)encoded_ric - 1ull;

    if (ric > max_value) {
        if (ric <= full_range) {
            return QPACK_ERR_DECOMPRESSION;
        }
        ric -= full_range;
    }
    if (ric == 0ull || ric > 0xFFFFFFFFull) {
        return QPACK_ERR_DECOMPRESSION;
    }
    *out_ric = (DWORD)ric;
    return QPACK_OK;
}

WASM_EXPORT INT qpack_encode_delta_base(
    DWORD req_insert_count,
    DWORD base,
    DWORD *out_sign,
    DWORD *out_delta
) {
    if (!out_sign || !out_delta) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (base >= req_insert_count) {
        *out_sign = 0u;
        *out_delta = base - req_insert_count;
    } else {
        *out_sign = 1u;
        *out_delta = req_insert_count - base - 1u;
    }
    return QPACK_OK;
}

WASM_EXPORT INT qpack_decode_delta_base(
    DWORD req_insert_count,
    DWORD sign,
    DWORD delta_base,
    DWORD *out_base
) {
    if (!out_base) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (sign == 0u) {
        if (delta_base > 0xFFFFFFFFu - req_insert_count) {
            return QPACK_ERR_DECOMPRESSION;
        }
        *out_base = req_insert_count + delta_base;
    } else {
        if (delta_base >= req_insert_count) {
            return QPACK_ERR_DECOMPRESSION;
        }
        *out_base = req_insert_count - delta_base - 1u;
    }
    return QPACK_OK;
}

/* ---- Exported scratch & decoded accessors ---- */

WASM_EXPORT BYTE *qpack_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD qpack_scratch_size(void) {
    return QPACK_SCRATCH_SIZE;
}

WASM_EXPORT DWORD qpack_decoded_count(void) {
    return g_decoded_count;
}

WASM_EXPORT const BYTE *qpack_decoded_name_ptr(DWORD idx) {
    if (idx >= g_decoded_count) {
        return NULL;
    }
    return &g_decoded_buf[g_decoded[idx].name_off];
}

WASM_EXPORT DWORD qpack_decoded_name_len(DWORD idx) {
    if (idx >= g_decoded_count) {
        return 0u;
    }
    return g_decoded[idx].name_len;
}

WASM_EXPORT const BYTE *qpack_decoded_val_ptr(DWORD idx) {
    if (idx >= g_decoded_count) {
        return NULL;
    }
    return &g_decoded_buf[g_decoded[idx].val_off];
}

WASM_EXPORT DWORD qpack_decoded_val_len(DWORD idx) {
    if (idx >= g_decoded_count) {
        return 0u;
    }
    return g_decoded[idx].val_len;
}

WASM_EXPORT DWORD qpack_decoded_flags(DWORD idx) {
    if (idx >= g_decoded_count) {
        return 0u;
    }
    return g_decoded[idx].flags;
}

WASM_EXPORT DWORD qpack_decoded_ric(void) {
    return g_decoded_ric;
}

WASM_EXPORT DWORD qpack_decoded_base(void) {
    return g_decoded_base;
}

/* ---- Exported prefix integer API ---- */

WASM_EXPORT INT qpack_pref_int_encode(
    BYTE *dst, DWORD dst_cap,
    BYTE prefix_bits, BYTE high_bits,
    DWORD value
) {
    return pref_int_encode_qword(dst, dst_cap, prefix_bits, high_bits, (QWORD)value);
}

WASM_EXPORT INT qpack_pref_int_encode64(
    BYTE *dst, DWORD dst_cap,
    BYTE prefix_bits, BYTE high_bits,
    QWORD value
) {
    return pref_int_encode_qword(dst, dst_cap, prefix_bits, high_bits, value);
}

WASM_EXPORT INT qpack_pref_int_decode(
    const BYTE *src, DWORD src_len,
    BYTE prefix_bits,
    DWORD *out_val,
    DWORD *out_consumed
) {
    return pref_int_decode_dword(src, src_len, prefix_bits, out_val, out_consumed);
}

WASM_EXPORT INT qpack_pref_int_decode64(
    const BYTE *src, DWORD src_len,
    BYTE prefix_bits,
    QWORD *out_val,
    DWORD *out_consumed
) {
    return pref_int_decode_qword(src, src_len, prefix_bits, out_val, out_consumed);
}

/* ---- Exported static table API ---- */

WASM_EXPORT DWORD qpack_static_count(void) {
    return QPACK_STATIC_COUNT;
}

WASM_EXPORT const BYTE *qpack_static_name_ptr(DWORD idx) {
    if (idx >= QPACK_STATIC_COUNT) {
        return NULL;
    }
    return (const BYTE *)g_static_table[idx].name;
}

WASM_EXPORT DWORD qpack_static_name_len(DWORD idx) {
    if (idx >= QPACK_STATIC_COUNT) {
        return 0u;
    }
    return g_static_table[idx].name_len;
}

WASM_EXPORT const BYTE *qpack_static_val_ptr(DWORD idx) {
    if (idx >= QPACK_STATIC_COUNT) {
        return NULL;
    }
    return (const BYTE *)g_static_table[idx].val;
}

WASM_EXPORT DWORD qpack_static_val_len(DWORD idx) {
    if (idx >= QPACK_STATIC_COUNT) {
        return 0u;
    }
    return g_static_table[idx].val_len;
}

WASM_EXPORT INT qpack_static_find(
    const BYTE *name, DWORD name_len,
    const BYTE *val, DWORD val_len,
    DWORD *out_exact
) {
    DWORD i;
    INT name_match = -1;
    if (!name && name_len > 0u) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (out_exact) {
        *out_exact = 0u;
    }
    for (i = 0u; i < QPACK_STATIC_COUNT; i++) {
        if (q_eq((const BYTE *)g_static_table[i].name, g_static_table[i].name_len, name, name_len)) {
            if (name_match < 0) {
                name_match = (INT)i;
            }
            if (q_eq((const BYTE *)g_static_table[i].val, g_static_table[i].val_len, val, val_len)) {
                if (out_exact) {
                    *out_exact = 1u;
                }
                return (INT)i;
            }
        }
    }
    return name_match;
}

/* ---- Exported context management API ---- */

WASM_EXPORT INT qpack_ctx_create(DWORD max_capacity) {
    DWORD i;
    if (max_capacity == 0u) {
        max_capacity = QPACK_DEFAULT_MAX_CAPACITY;
    }
    for (i = 0u; i < QPACK_MAX_CONTEXTS; i++) {
        if (!g_ctx[i].used) {
            QpackCtx *ctx = &g_ctx[i];
            ctx->used = 1u;
            ctx->max_capacity = max_capacity;
            ctx->capacity = max_capacity;
            ctx->max_entries = max_capacity / QPACK_ENTRY_OVERHEAD;
            ctx_reset_dynamic(ctx);
            return (INT)i;
        }
    }
    return QPACK_ERR_NO_CTX;
}

WASM_EXPORT INT qpack_ctx_destroy(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    ctx->used = 0u;
    ctx_reset_dynamic(ctx);
    return QPACK_OK;
}

WASM_EXPORT INT qpack_ctx_reset(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    ctx->capacity = ctx->max_capacity;
    ctx_reset_dynamic(ctx);
    return QPACK_OK;
}

WASM_EXPORT INT qpack_ctx_set_capacity(INT ctx_id, DWORD new_capacity) {
    QpackCtx *ctx = get_ctx(ctx_id);
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    if (new_capacity > ctx->max_capacity) {
        return QPACK_ERR_TABLE_SIZE;
    }
    ctx->capacity = new_capacity;
    ctx_evict_to_capacity(ctx);
    return QPACK_OK;
}

WASM_EXPORT DWORD qpack_ctx_get_capacity(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    return ctx ? ctx->capacity : 0u;
}

WASM_EXPORT DWORD qpack_ctx_get_max_capacity(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    return ctx ? ctx->max_capacity : 0u;
}

WASM_EXPORT DWORD qpack_ctx_get_size(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    return ctx ? ctx->size : 0u;
}

WASM_EXPORT DWORD qpack_ctx_get_count(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    return ctx ? ctx->count : 0u;
}

WASM_EXPORT DWORD qpack_ctx_get_insert_count(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    return ctx ? ctx->insert_count : 0u;
}

WASM_EXPORT DWORD qpack_ctx_get_dropped_count(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    return ctx ? ctx->dropped_count : 0u;
}

WASM_EXPORT DWORD qpack_ctx_get_known_received(INT ctx_id) {
    QpackCtx *ctx = get_ctx(ctx_id);
    return ctx ? ctx->known_received_count : 0u;
}

/* ---- Exported dynamic table API ---- */

WASM_EXPORT INT qpack_dyn_insert(
    INT ctx_id,
    const BYTE *name, DWORD name_len,
    const BYTE *val, DWORD val_len
) {
    QpackCtx *ctx = get_ctx(ctx_id);
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    if ((!name && name_len > 0u) || (!val && val_len > 0u)) {
        return QPACK_ERR_INVALID_ARG;
    }
    return ctx_dyn_insert_internal(ctx, name, name_len, val, val_len);
}

WASM_EXPORT INT qpack_dyn_duplicate(INT ctx_id, DWORD rel_idx) {
    QpackCtx *ctx = get_ctx(ctx_id);
    const QpackDynEntry *e;
    DWORD abs_idx;
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    if (rel_idx >= ctx->insert_count) {
        return QPACK_ERR_BAD_INDEX;
    }
    abs_idx = ctx->insert_count - rel_idx - 1u;
    e = ctx_dyn_get_abs(ctx, abs_idx);
    if (!e) {
        return QPACK_ERR_BAD_INDEX;
    }
    if (e->name_len + e->val_len > QPACK_SCRATCH_SIZE) {
        return QPACK_ERR_ENTRY_TOO_LARGE;
    }
    if (e->name_len > 0u) {
        q_copy(g_scratch, &ctx->buf[e->name_off], e->name_len);
    }
    if (e->val_len > 0u) {
        q_copy(g_scratch + e->name_len, &ctx->buf[e->val_off], e->val_len);
    }
    return ctx_dyn_insert_internal(
        ctx,
        g_scratch, e->name_len,
        g_scratch + e->name_len, e->val_len
    );
}

WASM_EXPORT INT qpack_dyn_lookup_abs(
    INT ctx_id,
    DWORD abs_idx,
    const BYTE **out_name, DWORD *out_name_len,
    const BYTE **out_val, DWORD *out_val_len
) {
    QpackCtx *ctx = get_ctx(ctx_id);
    const QpackDynEntry *e;
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    e = ctx_dyn_get_abs(ctx, abs_idx);
    if (!e) {
        return QPACK_ERR_BAD_INDEX;
    }
    if (out_name) {
        *out_name = &ctx->buf[e->name_off];
    }
    if (out_name_len) {
        *out_name_len = e->name_len;
    }
    if (out_val) {
        *out_val = &ctx->buf[e->val_off];
    }
    if (out_val_len) {
        *out_val_len = e->val_len;
    }
    return QPACK_OK;
}

WASM_EXPORT INT qpack_dyn_find(
    INT ctx_id,
    const BYTE *name, DWORD name_len,
    const BYTE *val, DWORD val_len,
    DWORD *out_exact
) {
    QpackCtx *ctx = get_ctx(ctx_id);
    DWORD i;
    INT name_match = -1;
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    if (out_exact) {
        *out_exact = 0u;
    }
    /* Scan newest to oldest so the most recent absolute index is returned. */
    for (i = 0u; i < ctx->count; i++) {
        DWORD abs_idx = ctx->insert_count - 1u - i;
        const QpackDynEntry *e = ctx_dyn_get_abs(ctx, abs_idx);
        if (!e) {
            continue;
        }
        if (q_eq(&ctx->buf[e->name_off], e->name_len, name, name_len)) {
            if (name_match < 0) {
                name_match = (INT)abs_idx;
            }
            if (q_eq(&ctx->buf[e->val_off], e->val_len, val, val_len)) {
                if (out_exact) {
                    *out_exact = 1u;
                }
                return (INT)abs_idx;
            }
        }
    }
    return name_match;
}

/* ---- Section 4.5 Field Line Section Encoder ---- */

WASM_EXPORT INT qpack_encode_section_prefix(
    BYTE *dst, DWORD dst_cap,
    INT ctx_id,
    DWORD req_insert_count,
    DWORD base
) {
    QpackCtx *ctx = get_ctx(ctx_id);
    INT enc_ric;
    DWORD sign = 0u;
    DWORD delta = 0u;
    INT n1, n2;

    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    enc_ric = qpack_encode_ric(req_insert_count, ctx->max_entries);
    if (enc_ric < 0) {
        return enc_ric;
    }
    qpack_encode_delta_base(req_insert_count, base, &sign, &delta);

    n1 = pref_int_encode_qword(dst, dst_cap, 8u, 0u, (QWORD)(DWORD)enc_ric);
    if (n1 < 0) {
        return n1;
    }
    n2 = pref_int_encode_qword(
        dst + n1,
        dst_cap - (DWORD)n1,
        7u,
        (BYTE)(sign ? 0x80u : 0x00u),
        (QWORD)delta
    );
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

/* 4.5.2 Indexed Field Line: 1 T index(6+) */
WASM_EXPORT INT qpack_encode_field_indexed(
    BYTE *dst, DWORD dst_cap,
    DWORD is_static,
    DWORD index
) {
    BYTE high = is_static ? 0xC0u : 0x80u;
    return pref_int_encode_qword(dst, dst_cap, 6u, high, (QWORD)index);
}

/* 4.5.3 Indexed Field Line with Post-Base Index: 0001 index(4+) */
WASM_EXPORT INT qpack_encode_field_indexed_post_base(
    BYTE *dst, DWORD dst_cap,
    DWORD post_base_idx
) {
    return pref_int_encode_qword(dst, dst_cap, 4u, 0x10u, (QWORD)post_base_idx);
}

/* 4.5.4 Literal Field Line with Name Reference: 01 N T name_idx(4+) value */
WASM_EXPORT INT qpack_encode_field_lit_name_ref(
    BYTE *dst, DWORD dst_cap,
    DWORD never_index,
    DWORD is_static,
    DWORD name_idx,
    const BYTE *val, DWORD val_len
) {
    BYTE high = 0x40u;
    INT n1, n2;
    if (never_index) {
        high |= 0x20u;
    }
    if (is_static) {
        high |= 0x10u;
    }
    n1 = pref_int_encode_qword(dst, dst_cap, 4u, high, (QWORD)name_idx);
    if (n1 < 0) {
        return n1;
    }
    n2 = string_encode_raw(dst + n1, dst_cap - (DWORD)n1, 7u, 0u, val, val_len);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

/* 4.5.5 Literal Field Line with Post-Base Name Ref: 0000 N name_idx(3+) value */
WASM_EXPORT INT qpack_encode_field_lit_post_base_ref(
    BYTE *dst, DWORD dst_cap,
    DWORD never_index,
    DWORD post_base_name_idx,
    const BYTE *val, DWORD val_len
) {
    BYTE high = never_index ? 0x08u : 0x00u;
    INT n1, n2;
    n1 = pref_int_encode_qword(dst, dst_cap, 3u, high, (QWORD)post_base_name_idx);
    if (n1 < 0) {
        return n1;
    }
    n2 = string_encode_raw(dst + n1, dst_cap - (DWORD)n1, 7u, 0u, val, val_len);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

/* 4.5.6 Literal Field Line with Literal Name: 001 N H name_len(3+) name value */
WASM_EXPORT INT qpack_encode_field_lit_name(
    BYTE *dst, DWORD dst_cap,
    DWORD never_index,
    const BYTE *name, DWORD name_len,
    const BYTE *val, DWORD val_len
) {
    BYTE high = (BYTE)(0x20u | (never_index ? 0x10u : 0x00u));
    INT n1, n2;
    n1 = string_encode_raw(dst, dst_cap, 3u, high, name, name_len);
    if (n1 < 0) {
        return n1;
    }
    n2 = string_encode_raw(dst + n1, dst_cap - (DWORD)n1, 7u, 0u, val, val_len);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

/* ---- Section 4.5 Field Line Section Decoder ---- */

WASM_EXPORT INT qpack_decode_section(INT ctx_id, const BYTE *src, DWORD src_len) {
    QpackCtx *ctx = get_ctx(ctx_id);
    DWORD pos = 0u;
    DWORD enc_ric = 0u;
    DWORD consumed = 0u;
    DWORD ric = 0u;
    DWORD sign = 0u;
    DWORD delta_base = 0u;
    DWORD base = 0u;
    DWORD max_dyn_ref = 0u;
    INT any_dyn_ref = 0;
    INT rc;

    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    if (!src || src_len < 2u) {
        return QPACK_ERR_NEED_MORE;
    }

    g_decoded_count = 0u;
    g_decoded_buf_used = 0u;
    g_decoded_ric = 0u;
    g_decoded_base = 0u;

    /* Decode Encoded Insert Count (8-bit prefix) */
    rc = pref_int_decode_dword(src + pos, src_len - pos, 8u, &enc_ric, &consumed);
    if (rc != QPACK_OK) {
        return rc;
    }
    pos += consumed;

    rc = qpack_decode_ric(enc_ric, ctx->max_entries, ctx->insert_count, &ric);
    if (rc != QPACK_OK) {
        return rc;
    }

    /* Decode Sign (1 bit) + Delta Base (7-bit prefix) */
    if (pos >= src_len) {
        return QPACK_ERR_NEED_MORE;
    }
    sign = (src[pos] & 0x80u) ? 1u : 0u;
    rc = pref_int_decode_dword(src + pos, src_len - pos, 7u, &delta_base, &consumed);
    if (rc != QPACK_OK) {
        return rc;
    }
    pos += consumed;

    rc = qpack_decode_delta_base(ric, sign, delta_base, &base);
    if (rc != QPACK_OK) {
        return rc;
    }

    g_decoded_ric = ric;
    g_decoded_base = base;

    if (ric > ctx->insert_count) {
        return QPACK_ERR_BLOCKED;
    }

    while (pos < src_len) {
        BYTE first = src[pos];
        if ((first & 0x80u) != 0u) {
            /* 4.5.2 Indexed Field Line: 1 T index(6+) */
            INT is_static = (first & 0x40u) ? 1 : 0;
            DWORD idx = 0u;
            rc = pref_int_decode_dword(src + pos, src_len - pos, 6u, &idx, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;
            if (is_static) {
                if (idx >= QPACK_STATIC_COUNT) {
                    return QPACK_ERR_BAD_INDEX;
                }
                rc = push_decoded(
                    (const BYTE *)g_static_table[idx].name,
                    g_static_table[idx].name_len,
                    (const BYTE *)g_static_table[idx].val,
                    g_static_table[idx].val_len,
                    QPACK_FLAG_STATIC_INDEXED
                );
            } else {
                DWORD abs_idx;
                const QpackDynEntry *e;
                if (idx >= base) {
                    return QPACK_ERR_BAD_INDEX;
                }
                abs_idx = base - idx - 1u;
                e = ctx_dyn_get_abs(ctx, abs_idx);
                if (!e) {
                    return QPACK_ERR_BAD_INDEX;
                }
                if (!any_dyn_ref || abs_idx > max_dyn_ref) {
                    max_dyn_ref = abs_idx;
                    any_dyn_ref = 1;
                }
                rc = push_decoded(
                    &ctx->buf[e->name_off], e->name_len,
                    &ctx->buf[e->val_off], e->val_len,
                    QPACK_FLAG_DYN_INDEXED
                );
            }
            if (rc != QPACK_OK) {
                return rc;
            }
        } else if ((first & 0x40u) != 0u) {
            /* 4.5.4 Literal Field Line with Name Reference: 01 N T name_idx(4+) value */
            DWORD never_idx = (first & 0x20u) ? QPACK_FLAG_NEVER_INDEX : 0u;
            INT is_static = (first & 0x10u) ? 1 : 0;
            DWORD name_idx = 0u;
            const BYTE *name_ptr = NULL;
            DWORD name_len = 0u;
            const BYTE *val_ptr = NULL;
            DWORD val_len = 0u;
            DWORD abs_ref = 0u;
            INT has_dyn = 0;

            rc = pref_int_decode_dword(src + pos, src_len - pos, 4u, &name_idx, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;

            rc = resolve_name_ref(ctx, is_static, 0, base, name_idx, &name_ptr, &name_len, &abs_ref, &has_dyn);
            if (rc != QPACK_OK) {
                return rc;
            }
            if (has_dyn && (!any_dyn_ref || abs_ref > max_dyn_ref)) {
                max_dyn_ref = abs_ref;
                any_dyn_ref = 1;
            }

            rc = string_decode_raw(src + pos, src_len - pos, 7u, &val_ptr, &val_len, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;

            rc = push_decoded(name_ptr, name_len, val_ptr, val_len, never_idx);
            if (rc != QPACK_OK) {
                return rc;
            }
        } else if ((first & 0x20u) != 0u) {
            /* 4.5.6 Literal Field Line with Literal Name: 001 N H name(3+) value(7+) */
            DWORD never_idx = (first & 0x10u) ? QPACK_FLAG_NEVER_INDEX : 0u;
            const BYTE *name_ptr = NULL;
            DWORD name_len = 0u;
            const BYTE *val_ptr = NULL;
            DWORD val_len = 0u;

            rc = string_decode_raw(src + pos, src_len - pos, 3u, &name_ptr, &name_len, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;

            rc = string_decode_raw(src + pos, src_len - pos, 7u, &val_ptr, &val_len, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;

            rc = push_decoded(name_ptr, name_len, val_ptr, val_len, never_idx);
            if (rc != QPACK_OK) {
                return rc;
            }
        } else if ((first & 0x10u) != 0u) {
            /* 4.5.3 Indexed Field Line with Post-Base Index: 0001 index(4+) */
            DWORD post_idx = 0u;
            DWORD abs_idx;
            const QpackDynEntry *e;

            rc = pref_int_decode_dword(src + pos, src_len - pos, 4u, &post_idx, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;

            if (post_idx > 0xFFFFFFFFu - base) {
                return QPACK_ERR_INT_OVERFLOW;
            }
            abs_idx = base + post_idx;
            e = ctx_dyn_get_abs(ctx, abs_idx);
            if (!e) {
                return QPACK_ERR_BAD_INDEX;
            }
            if (!any_dyn_ref || abs_idx > max_dyn_ref) {
                max_dyn_ref = abs_idx;
                any_dyn_ref = 1;
            }
            rc = push_decoded(
                &ctx->buf[e->name_off], e->name_len,
                &ctx->buf[e->val_off], e->val_len,
                QPACK_FLAG_DYN_INDEXED | QPACK_FLAG_POST_BASE
            );
            if (rc != QPACK_OK) {
                return rc;
            }
        } else {
            /* 4.5.5 Literal Field Line with Post-Base Name Ref: 0000 N name_idx(3+) value */
            DWORD never_idx = (first & 0x08u) ? QPACK_FLAG_NEVER_INDEX : 0u;
            DWORD post_name_idx = 0u;
            const BYTE *name_ptr = NULL;
            DWORD name_len = 0u;
            const BYTE *val_ptr = NULL;
            DWORD val_len = 0u;
            DWORD abs_ref = 0u;
            INT has_dyn = 0;

            rc = pref_int_decode_dword(src + pos, src_len - pos, 3u, &post_name_idx, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;

            rc = resolve_name_ref(ctx, 0, 1, base, post_name_idx, &name_ptr, &name_len, &abs_ref, &has_dyn);
            if (rc != QPACK_OK) {
                return rc;
            }
            if (has_dyn && (!any_dyn_ref || abs_ref > max_dyn_ref)) {
                max_dyn_ref = abs_ref;
                any_dyn_ref = 1;
            }

            rc = string_decode_raw(src + pos, src_len - pos, 7u, &val_ptr, &val_len, &consumed);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;

            rc = push_decoded(name_ptr, name_len, val_ptr, val_len, never_idx | QPACK_FLAG_POST_BASE);
            if (rc != QPACK_OK) {
                return rc;
            }
        }
    }

    /* RFC 9204 Section 4.5.1.1: RIC must be >= actual max dynamic reference + 1. */
    if (any_dyn_ref && ric < max_dyn_ref + 1u) {
        return QPACK_ERR_DECOMPRESSION;
    }

    return (INT)g_decoded_count;
}

/* ---- Section 4.3 Encoder Stream Instructions ---- */

/* 4.3.1 Set Dynamic Table Capacity: 001 capacity(5+) */
WASM_EXPORT INT qpack_enc_write_set_capacity(BYTE *dst, DWORD dst_cap, DWORD capacity) {
    return pref_int_encode_qword(dst, dst_cap, 5u, 0x20u, (QWORD)capacity);
}

/* 4.3.2 Insert with Name Reference: 1 T name_idx(6+) value(7+) */
WASM_EXPORT INT qpack_enc_write_insert_ref(
    BYTE *dst, DWORD dst_cap,
    DWORD is_static,
    DWORD name_idx,
    const BYTE *val, DWORD val_len
) {
    BYTE high = is_static ? 0xC0u : 0x80u;
    INT n1, n2;
    n1 = pref_int_encode_qword(dst, dst_cap, 6u, high, (QWORD)name_idx);
    if (n1 < 0) {
        return n1;
    }
    n2 = string_encode_raw(dst + n1, dst_cap - (DWORD)n1, 7u, 0u, val, val_len);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

/* 4.3.3 Insert with Literal Name: 01 H name(5+) value(7+) */
WASM_EXPORT INT qpack_enc_write_insert_lit(
    BYTE *dst, DWORD dst_cap,
    const BYTE *name, DWORD name_len,
    const BYTE *val, DWORD val_len
) {
    INT n1, n2;
    n1 = string_encode_raw(dst, dst_cap, 5u, 0x40u, name, name_len);
    if (n1 < 0) {
        return n1;
    }
    n2 = string_encode_raw(dst + n1, dst_cap - (DWORD)n1, 7u, 0u, val, val_len);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

/* 4.3.4 Duplicate: 000 index(5+) */
WASM_EXPORT INT qpack_enc_write_duplicate(BYTE *dst, DWORD dst_cap, DWORD rel_idx) {
    return pref_int_encode_qword(dst, dst_cap, 5u, 0x00u, (QWORD)rel_idx);
}

/* Apply a buffer of encoder stream instructions to ctx. Returns instructions applied. */
WASM_EXPORT INT qpack_enc_stream_apply(
    INT ctx_id,
    const BYTE *src, DWORD src_len,
    DWORD *out_consumed
) {
    QpackCtx *ctx = get_ctx(ctx_id);
    DWORD pos = 0u;
    INT applied = 0;

    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    if (!src && src_len > 0u) {
        return QPACK_ERR_INVALID_ARG;
    }

    while (pos < src_len) {
        BYTE first = src[pos];
        DWORD consumed = 0u;
        INT rc;

        if ((first & 0x80u) != 0u) {
            /* 4.3.2 Insert with Name Reference: 1 T name_idx(6+) value(7+) */
            INT is_static = (first & 0x40u) ? 1 : 0;
            DWORD name_idx = 0u;
            const BYTE *val_ptr = NULL;
            DWORD val_len = 0u;
            const BYTE *name_ptr = NULL;
            DWORD name_len = 0u;
            DWORD n_consumed = 0u;
            DWORD v_consumed = 0u;

            rc = pref_int_decode_dword(src + pos, src_len - pos, 6u, &name_idx, &n_consumed);
            if (rc != QPACK_OK) {
                if (rc == QPACK_ERR_NEED_MORE) {
                    break;
                }
                return rc;
            }
            if (pos + n_consumed >= src_len) {
                break;
            }
            rc = string_decode_raw(
                src + pos + n_consumed,
                src_len - pos - n_consumed,
                7u, &val_ptr, &val_len, &v_consumed
            );
            if (rc != QPACK_OK) {
                if (rc == QPACK_ERR_NEED_MORE) {
                    break;
                }
                return rc;
            }

            if (is_static) {
                if (name_idx >= QPACK_STATIC_COUNT) {
                    return QPACK_ERR_BAD_INDEX;
                }
                name_ptr = (const BYTE *)g_static_table[name_idx].name;
                name_len = g_static_table[name_idx].name_len;
            } else {
                const QpackDynEntry *e;
                DWORD abs_idx;
                if (name_idx >= ctx->insert_count) {
                    return QPACK_ERR_BAD_INDEX;
                }
                abs_idx = ctx->insert_count - name_idx - 1u;
                e = ctx_dyn_get_abs(ctx, abs_idx);
                if (!e) {
                    return QPACK_ERR_BAD_INDEX;
                }
                name_ptr = &ctx->buf[e->name_off];
                name_len = e->name_len;
            }

            /* Copy name into scratch first if it came from ctx->buf in case insert evicts it. */
            if (!is_static) {
                if (name_len > QPACK_SCRATCH_SIZE) {
                    return QPACK_ERR_ENTRY_TOO_LARGE;
                }
                q_copy(g_scratch, name_ptr, name_len);
                name_ptr = g_scratch;
            }

            rc = ctx_dyn_insert_internal(ctx, name_ptr, name_len, val_ptr, val_len);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += n_consumed + v_consumed;
            applied += 1;
        } else if ((first & 0x40u) != 0u) {
            /* 4.3.3 Insert with Literal Name: 01 H name(5+) value(7+) */
            const BYTE *name_ptr = NULL;
            DWORD name_len = 0u;
            const BYTE *val_ptr = NULL;
            DWORD val_len = 0u;
            DWORD n_consumed = 0u;
            DWORD v_consumed = 0u;

            rc = string_decode_raw(src + pos, src_len - pos, 5u, &name_ptr, &name_len, &n_consumed);
            if (rc != QPACK_OK) {
                if (rc == QPACK_ERR_NEED_MORE) {
                    break;
                }
                return rc;
            }
            if (pos + n_consumed >= src_len) {
                break;
            }
            rc = string_decode_raw(
                src + pos + n_consumed,
                src_len - pos - n_consumed,
                7u, &val_ptr, &val_len, &v_consumed
            );
            if (rc != QPACK_OK) {
                if (rc == QPACK_ERR_NEED_MORE) {
                    break;
                }
                return rc;
            }
            rc = ctx_dyn_insert_internal(ctx, name_ptr, name_len, val_ptr, val_len);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += n_consumed + v_consumed;
            applied += 1;
        } else if ((first & 0x20u) != 0u) {
            /* 4.3.1 Set Dynamic Table Capacity: 001 capacity(5+) */
            DWORD cap = 0u;
            rc = pref_int_decode_dword(src + pos, src_len - pos, 5u, &cap, &consumed);
            if (rc != QPACK_OK) {
                if (rc == QPACK_ERR_NEED_MORE) {
                    break;
                }
                return rc;
            }
            if (cap > ctx->max_capacity) {
                return QPACK_ERR_TABLE_SIZE;
            }
            ctx->capacity = cap;
            ctx_evict_to_capacity(ctx);
            pos += consumed;
            applied += 1;
        } else {
            /* 4.3.4 Duplicate: 000 index(5+) */
            DWORD rel_idx = 0u;
            const QpackDynEntry *e;
            DWORD abs_idx;
            BYTE *tmp_name;
            BYTE *tmp_val;

            rc = pref_int_decode_dword(src + pos, src_len - pos, 5u, &rel_idx, &consumed);
            if (rc != QPACK_OK) {
                if (rc == QPACK_ERR_NEED_MORE) {
                    break;
                }
                return rc;
            }
            if (rel_idx >= ctx->insert_count) {
                return QPACK_ERR_BAD_INDEX;
            }
            abs_idx = ctx->insert_count - rel_idx - 1u;
            e = ctx_dyn_get_abs(ctx, abs_idx);
            if (!e) {
                return QPACK_ERR_BAD_INDEX;
            }
            if (e->name_len + e->val_len > QPACK_SCRATCH_SIZE) {
                return QPACK_ERR_ENTRY_TOO_LARGE;
            }
            tmp_name = g_scratch;
            tmp_val = g_scratch + e->name_len;
            if (e->name_len > 0u) {
                q_copy(tmp_name, &ctx->buf[e->name_off], e->name_len);
            }
            if (e->val_len > 0u) {
                q_copy(tmp_val, &ctx->buf[e->val_off], e->val_len);
            }
            rc = ctx_dyn_insert_internal(ctx, tmp_name, e->name_len, tmp_val, e->val_len);
            if (rc != QPACK_OK) {
                return rc;
            }
            pos += consumed;
            applied += 1;
        }
    }

    if (out_consumed) {
        *out_consumed = pos;
    }
    return applied;
}

/* ---- Section 4.4 Decoder Stream Instructions ---- */

/* 4.4.1 Section Acknowledgment: 1 stream_id(7+) */
WASM_EXPORT INT qpack_dec_write_section_ack(BYTE *dst, DWORD dst_cap, QWORD stream_id) {
    return pref_int_encode_qword(dst, dst_cap, 7u, 0x80u, stream_id);
}

/* 4.4.2 Stream Cancellation: 01 stream_id(6+) */
WASM_EXPORT INT qpack_dec_write_stream_cancel(BYTE *dst, DWORD dst_cap, QWORD stream_id) {
    return pref_int_encode_qword(dst, dst_cap, 6u, 0x40u, stream_id);
}

/* 4.4.3 Insert Count Increment: 00 increment(6+) */
WASM_EXPORT INT qpack_dec_write_insert_inc(BYTE *dst, DWORD dst_cap, QWORD increment) {
    if (increment == 0ull) {
        return QPACK_ERR_PROTOCOL;
    }
    return pref_int_encode_qword(dst, dst_cap, 6u, 0x00u, increment);
}

WASM_EXPORT INT qpack_dec_stream_decode(
    const BYTE *src, DWORD src_len,
    DWORD *out_type,
    QWORD *out_val,
    DWORD *out_consumed
) {
    BYTE first;
    QWORD val = 0ull;
    DWORD consumed = 0u;
    INT rc;

    if (!src || !out_type || !out_val || !out_consumed) {
        return QPACK_ERR_INVALID_ARG;
    }
    if (src_len == 0u) {
        return QPACK_ERR_NEED_MORE;
    }
    first = src[0];
    if ((first & 0x80u) != 0u) {
        rc = pref_int_decode_qword(src, src_len, 7u, &val, &consumed);
        if (rc != QPACK_OK) {
            return rc;
        }
        *out_type = QPACK_DEC_INSTR_SECTION_ACK;
    } else if ((first & 0x40u) != 0u) {
        rc = pref_int_decode_qword(src, src_len, 6u, &val, &consumed);
        if (rc != QPACK_OK) {
            return rc;
        }
        *out_type = QPACK_DEC_INSTR_STREAM_CANCEL;
    } else {
        rc = pref_int_decode_qword(src, src_len, 6u, &val, &consumed);
        if (rc != QPACK_OK) {
            return rc;
        }
        if (val == 0ull) {
            return QPACK_ERR_PROTOCOL;
        }
        *out_type = QPACK_DEC_INSTR_INSERT_INC;
    }
    *out_val = val;
    *out_consumed = consumed;
    return QPACK_OK;
}

WASM_EXPORT INT qpack_dec_apply_insert_inc(INT ctx_id, DWORD increment) {
    QpackCtx *ctx = get_ctx(ctx_id);
    if (!ctx) {
        return QPACK_ERR_NO_CTX;
    }
    if (increment == 0u) {
        return QPACK_ERR_PROTOCOL;
    }
    if (increment > ctx->insert_count - ctx->known_received_count) {
        return QPACK_ERR_PROTOCOL;
    }
    ctx->known_received_count += increment;
    return QPACK_OK;
}
