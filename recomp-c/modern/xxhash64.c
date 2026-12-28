/*
 * Standalone freestanding wasm32 fast non-cryptographic hash core.
 *
 * Backing origins:
 *   - xxHash (XXH64 and XXH32) by Yann Collet (BSD 2-Clause specification)
 *   - SipHash-1-3 by Jean-Philippe Aumasson and Daniel J. Bernstein (c=1, d=3)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers and context pools are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- Module metadata ---- */

#define XXH_VERSION     0x00010000u
#define XXH_SCRATCH_CAP 65536u
#define XXH_MAX_CTX     8u

static BYTE g_scratch[XXH_SCRATCH_CAP];
static BYTE g_key_buf[16];
static BYTE g_out_buf[8];

/* ---- Volatile memory helpers (prevent clang emitting memset/memcpy imports) ---- */

INTERNAL void xxh_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void xxh_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD xxh_load_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD xxh_load_le64(const BYTE *p) {
    return ((QWORD)p[0])
         | ((QWORD)p[1] << 8)
         | ((QWORD)p[2] << 16)
         | ((QWORD)p[3] << 24)
         | ((QWORD)p[4] << 32)
         | ((QWORD)p[5] << 40)
         | ((QWORD)p[6] << 48)
         | ((QWORD)p[7] << 56);
}

INTERNAL void xxh_store_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v);
    p[1] = (BYTE)(v >> 8);
    p[2] = (BYTE)(v >> 16);
    p[3] = (BYTE)(v >> 24);
}

INTERNAL void xxh_store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)(v >> 16);
    p[2] = (BYTE)(v >> 8);
    p[3] = (BYTE)(v);
}

INTERNAL void xxh_store_le64(BYTE *p, QWORD v) {
    p[0] = (BYTE)(v);
    p[1] = (BYTE)(v >> 8);
    p[2] = (BYTE)(v >> 16);
    p[3] = (BYTE)(v >> 24);
    p[4] = (BYTE)(v >> 32);
    p[5] = (BYTE)(v >> 40);
    p[6] = (BYTE)(v >> 48);
    p[7] = (BYTE)(v >> 56);
}

INTERNAL void xxh_store_be64(BYTE *p, QWORD v) {
    p[0] = (BYTE)(v >> 56);
    p[1] = (BYTE)(v >> 48);
    p[2] = (BYTE)(v >> 40);
    p[3] = (BYTE)(v >> 32);
    p[4] = (BYTE)(v >> 24);
    p[5] = (BYTE)(v >> 16);
    p[6] = (BYTE)(v >> 8);
    p[7] = (BYTE)(v);
}

INTERNAL DWORD xxh_rotl32(DWORD x, unsigned r) {
    return (x << r) | (x >> (32u - r));
}

INTERNAL QWORD xxh_rotl64(QWORD x, unsigned r) {
    return (x << r) | (x >> (64u - r));
}

/* ---- Metadata and scratch exports ---- */

WASM_EXPORT DWORD xxh_version(void) {
    return XXH_VERSION;
}

WASM_EXPORT BYTE *xxh_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD xxh_scratch_cap(void) {
    return XXH_SCRATCH_CAP;
}

WASM_EXPORT BYTE *xxh_key_ptr(void) {
    return g_key_buf;
}

WASM_EXPORT BYTE *xxh_out_ptr(void) {
    return g_out_buf;
}

/* ============================================================================
 * XXH64 (Yann Collet specification)
 * ============================================================================ */

#define PRIME64_1 0x9E3779B185EBCA87ULL
#define PRIME64_2 0xC2B2AE3D27D4EB4FULL
#define PRIME64_3 0x165667B19E3779F9ULL
#define PRIME64_4 0x85EBCA77C2B2AE63ULL
#define PRIME64_5 0x27D4EB2F165667C5ULL

INTERNAL QWORD xxh64_round(QWORD acc, QWORD input) {
    acc += input * PRIME64_2;
    acc  = xxh_rotl64(acc, 31u);
    acc *= PRIME64_1;
    return acc;
}

INTERNAL QWORD xxh64_merge_round(QWORD acc, QWORD val) {
    val  = xxh64_round(0ULL, val);
    acc ^= val;
    acc  = acc * PRIME64_1 + PRIME64_4;
    return acc;
}

INTERNAL QWORD xxh64_avalanche(QWORD h64) {
    h64 ^= h64 >> 33;
    h64 *= PRIME64_2;
    h64 ^= h64 >> 29;
    h64 *= PRIME64_3;
    h64 ^= h64 >> 32;
    return h64;
}

INTERNAL QWORD xxh64_finalize(QWORD h64, const BYTE *ptr, DWORD len) {
    while (len >= 8u) {
        QWORD k1 = xxh64_round(0ULL, xxh_load_le64(ptr));
        h64 ^= k1;
        h64  = xxh_rotl64(h64, 27u) * PRIME64_1 + PRIME64_4;
        ptr += 8u;
        len -= 8u;
    }

    if (len >= 4u) {
        h64 ^= (QWORD)xxh_load_le32(ptr) * PRIME64_1;
        h64  = xxh_rotl64(h64, 23u) * PRIME64_2 + PRIME64_3;
        ptr += 4u;
        len -= 4u;
    }

    while (len > 0u) {
        h64 ^= (QWORD)(*ptr) * PRIME64_5;
        h64  = xxh_rotl64(h64, 11u) * PRIME64_1;
        ptr += 1u;
        len -= 1u;
    }

    return xxh64_avalanche(h64);
}

WASM_EXPORT QWORD xxh64(const BYTE *data, DWORD len, QWORD seed) {
    const BYTE *ptr = data;
    const BYTE *end;
    QWORD h64;

    if (!data) {
        len = 0u;
    }

    if (len >= 32u) {
        QWORD v1 = seed + PRIME64_1 + PRIME64_2;
        QWORD v2 = seed + PRIME64_2;
        QWORD v3 = seed;
        QWORD v4 = seed - PRIME64_1;
        end = ptr + len;

        do {
            v1 = xxh64_round(v1, xxh_load_le64(ptr));
            v2 = xxh64_round(v2, xxh_load_le64(ptr + 8u));
            v3 = xxh64_round(v3, xxh_load_le64(ptr + 16u));
            v4 = xxh64_round(v4, xxh_load_le64(ptr + 24u));
            ptr += 32u;
        } while (ptr <= end - 32u);

        h64 = xxh_rotl64(v1, 1u)
            + xxh_rotl64(v2, 7u)
            + xxh_rotl64(v3, 12u)
            + xxh_rotl64(v4, 18u);
        h64 = xxh64_merge_round(h64, v1);
        h64 = xxh64_merge_round(h64, v2);
        h64 = xxh64_merge_round(h64, v3);
        h64 = xxh64_merge_round(h64, v4);
    } else {
        h64 = seed + PRIME64_5;
    }

    h64 += (QWORD)len;
    return xxh64_finalize(h64, ptr, (DWORD)(len & 31u));
}

WASM_EXPORT DWORD xxh64_le(const BYTE *data, DWORD len, QWORD seed, BYTE *out8) {
    if (!out8) {
        return 0u;
    }
    xxh_store_le64(out8, xxh64(data, len, seed));
    return 8u;
}

WASM_EXPORT DWORD xxh64_be(const BYTE *data, DWORD len, QWORD seed, BYTE *out8) {
    if (!out8) {
        return 0u;
    }
    xxh_store_be64(out8, xxh64(data, len, seed));
    return 8u;
}

typedef struct {
    int   active;
    QWORD total_len;
    QWORD v1;
    QWORD v2;
    QWORD v3;
    QWORD v4;
    BYTE  mem[32];
    DWORD memsize;
} Xxh64Ctx;

static Xxh64Ctx g_xxh64_ctx[XXH_MAX_CTX];

INTERNAL void xxh64_ctx_reset(Xxh64Ctx *ctx, QWORD seed) {
    ctx->active    = 1;
    ctx->total_len = 0ULL;
    ctx->v1        = seed + PRIME64_1 + PRIME64_2;
    ctx->v2        = seed + PRIME64_2;
    ctx->v3        = seed;
    ctx->v4        = seed - PRIME64_1;
    ctx->memsize   = 0u;
    xxh_memzero(ctx->mem, sizeof(ctx->mem));
}

WASM_EXPORT LONG xxh64_init(QWORD seed) {
    DWORD slot;
    for (slot = 0u; slot < XXH_MAX_CTX; slot++) {
        if (!g_xxh64_ctx[slot].active) {
            xxh64_ctx_reset(&g_xxh64_ctx[slot], seed);
            return (LONG)slot;
        }
    }
    return -1;
}

WASM_EXPORT LONG xxh64_reset(LONG handle, QWORD seed) {
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh64_ctx[handle].active) {
        return -1;
    }
    xxh64_ctx_reset(&g_xxh64_ctx[handle], seed);
    return 0;
}

WASM_EXPORT LONG xxh64_update(LONG handle, const BYTE *data, DWORD len) {
    Xxh64Ctx *ctx;
    const BYTE *ptr = data;
    DWORD rem;

    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh64_ctx[handle].active) {
        return -1;
    }
    if (!data || len == 0u) {
        return 0;
    }

    ctx = &g_xxh64_ctx[handle];
    ctx->total_len += (QWORD)len;
    rem = len;

    if (ctx->memsize + rem < 32u) {
        xxh_memcpy(ctx->mem + ctx->memsize, ptr, rem);
        ctx->memsize += rem;
        return 0;
    }

    if (ctx->memsize > 0u) {
        DWORD need = 32u - ctx->memsize;
        xxh_memcpy(ctx->mem + ctx->memsize, ptr, need);
        ctx->v1 = xxh64_round(ctx->v1, xxh_load_le64(ctx->mem));
        ctx->v2 = xxh64_round(ctx->v2, xxh_load_le64(ctx->mem + 8u));
        ctx->v3 = xxh64_round(ctx->v3, xxh_load_le64(ctx->mem + 16u));
        ctx->v4 = xxh64_round(ctx->v4, xxh_load_le64(ctx->mem + 24u));
        ptr += need;
        rem -= need;
        ctx->memsize = 0u;
    }

    while (rem >= 32u) {
        ctx->v1 = xxh64_round(ctx->v1, xxh_load_le64(ptr));
        ctx->v2 = xxh64_round(ctx->v2, xxh_load_le64(ptr + 8u));
        ctx->v3 = xxh64_round(ctx->v3, xxh_load_le64(ptr + 16u));
        ctx->v4 = xxh64_round(ctx->v4, xxh_load_le64(ptr + 24u));
        ptr += 32u;
        rem -= 32u;
    }

    if (rem > 0u) {
        xxh_memcpy(ctx->mem, ptr, rem);
        ctx->memsize = rem;
    }
    return 0;
}

WASM_EXPORT QWORD xxh64_digest(LONG handle) {
    Xxh64Ctx *ctx;
    QWORD h64;

    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh64_ctx[handle].active) {
        return 0ULL;
    }
    ctx = &g_xxh64_ctx[handle];

    if (ctx->total_len >= 32ULL) {
        QWORD v1 = ctx->v1;
        QWORD v2 = ctx->v2;
        QWORD v3 = ctx->v3;
        QWORD v4 = ctx->v4;
        h64 = xxh_rotl64(v1, 1u)
            + xxh_rotl64(v2, 7u)
            + xxh_rotl64(v3, 12u)
            + xxh_rotl64(v4, 18u);
        h64 = xxh64_merge_round(h64, v1);
        h64 = xxh64_merge_round(h64, v2);
        h64 = xxh64_merge_round(h64, v3);
        h64 = xxh64_merge_round(h64, v4);
    } else {
        h64 = ctx->v3 + PRIME64_5;
    }

    h64 += ctx->total_len;
    return xxh64_finalize(h64, ctx->mem, ctx->memsize);
}

WASM_EXPORT QWORD xxh64_final(LONG handle) {
    QWORD res;
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh64_ctx[handle].active) {
        return 0ULL;
    }
    res = xxh64_digest(handle);
    xxh_memzero(&g_xxh64_ctx[handle], sizeof(Xxh64Ctx));
    return res;
}

WASM_EXPORT LONG xxh64_free(LONG handle) {
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh64_ctx[handle].active) {
        return -1;
    }
    xxh_memzero(&g_xxh64_ctx[handle], sizeof(Xxh64Ctx));
    return 0;
}

/* ============================================================================
 * XXH32 (Yann Collet specification)
 * ============================================================================ */

#define PRIME32_1 0x9E3779B1u
#define PRIME32_2 0x85EBCA77u
#define PRIME32_3 0xC2B2AE3Du
#define PRIME32_4 0x27D4EB2Fu
#define PRIME32_5 0x165667B1u

INTERNAL DWORD xxh32_round(DWORD acc, DWORD input) {
    acc += input * PRIME32_2;
    acc  = xxh_rotl32(acc, 13u);
    acc *= PRIME32_1;
    return acc;
}

INTERNAL DWORD xxh32_avalanche(DWORD h32) {
    h32 ^= h32 >> 15;
    h32 *= PRIME32_2;
    h32 ^= h32 >> 13;
    h32 *= PRIME32_3;
    h32 ^= h32 >> 16;
    return h32;
}

INTERNAL DWORD xxh32_finalize(DWORD h32, const BYTE *ptr, DWORD len) {
    while (len >= 4u) {
        h32 += xxh_load_le32(ptr) * PRIME32_3;
        h32  = xxh_rotl32(h32, 17u) * PRIME32_4;
        ptr += 4u;
        len -= 4u;
    }

    while (len > 0u) {
        h32 += (DWORD)(*ptr) * PRIME32_5;
        h32  = xxh_rotl32(h32, 11u) * PRIME32_1;
        ptr += 1u;
        len -= 1u;
    }

    return xxh32_avalanche(h32);
}

WASM_EXPORT DWORD xxh32(const BYTE *data, DWORD len, DWORD seed) {
    const BYTE *ptr = data;
    const BYTE *end;
    DWORD h32;

    if (!data) {
        len = 0u;
    }

    if (len >= 16u) {
        DWORD v1 = seed + PRIME32_1 + PRIME32_2;
        DWORD v2 = seed + PRIME32_2;
        DWORD v3 = seed;
        DWORD v4 = seed - PRIME32_1;
        end = ptr + len;

        do {
            v1 = xxh32_round(v1, xxh_load_le32(ptr));
            v2 = xxh32_round(v2, xxh_load_le32(ptr + 4u));
            v3 = xxh32_round(v3, xxh_load_le32(ptr + 8u));
            v4 = xxh32_round(v4, xxh_load_le32(ptr + 12u));
            ptr += 16u;
        } while (ptr <= end - 16u);

        h32 = xxh_rotl32(v1, 1u)
            + xxh_rotl32(v2, 7u)
            + xxh_rotl32(v3, 12u)
            + xxh_rotl32(v4, 18u);
    } else {
        h32 = seed + PRIME32_5;
    }

    h32 += len;
    return xxh32_finalize(h32, ptr, (DWORD)(len & 15u));
}

WASM_EXPORT DWORD xxh32_le(const BYTE *data, DWORD len, DWORD seed, BYTE *out4) {
    if (!out4) {
        return 0u;
    }
    xxh_store_le32(out4, xxh32(data, len, seed));
    return 4u;
}

WASM_EXPORT DWORD xxh32_be(const BYTE *data, DWORD len, DWORD seed, BYTE *out4) {
    if (!out4) {
        return 0u;
    }
    xxh_store_be32(out4, xxh32(data, len, seed));
    return 4u;
}

typedef struct {
    int   active;
    int   large_len;
    DWORD total_len;
    DWORD v1;
    DWORD v2;
    DWORD v3;
    DWORD v4;
    BYTE  mem[16];
    DWORD memsize;
} Xxh32Ctx;

static Xxh32Ctx g_xxh32_ctx[XXH_MAX_CTX];

INTERNAL void xxh32_ctx_reset(Xxh32Ctx *ctx, DWORD seed) {
    ctx->active    = 1;
    ctx->large_len = 0;
    ctx->total_len = 0u;
    ctx->v1        = seed + PRIME32_1 + PRIME32_2;
    ctx->v2        = seed + PRIME32_2;
    ctx->v3        = seed;
    ctx->v4        = seed - PRIME32_1;
    ctx->memsize   = 0u;
    xxh_memzero(ctx->mem, sizeof(ctx->mem));
}

WASM_EXPORT LONG xxh32_init(DWORD seed) {
    DWORD slot;
    for (slot = 0u; slot < XXH_MAX_CTX; slot++) {
        if (!g_xxh32_ctx[slot].active) {
            xxh32_ctx_reset(&g_xxh32_ctx[slot], seed);
            return (LONG)slot;
        }
    }
    return -1;
}

WASM_EXPORT LONG xxh32_reset(LONG handle, DWORD seed) {
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh32_ctx[handle].active) {
        return -1;
    }
    xxh32_ctx_reset(&g_xxh32_ctx[handle], seed);
    return 0;
}

WASM_EXPORT LONG xxh32_update(LONG handle, const BYTE *data, DWORD len) {
    Xxh32Ctx *ctx;
    const BYTE *ptr = data;
    DWORD rem;

    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh32_ctx[handle].active) {
        return -1;
    }
    if (!data || len == 0u) {
        return 0;
    }

    ctx = &g_xxh32_ctx[handle];
    ctx->total_len += len;
    if (len >= 16u || ctx->total_len >= 16u) {
        ctx->large_len = 1;
    }
    rem = len;

    if (ctx->memsize + rem < 16u) {
        xxh_memcpy(ctx->mem + ctx->memsize, ptr, rem);
        ctx->memsize += rem;
        return 0;
    }

    if (ctx->memsize > 0u) {
        DWORD need = 16u - ctx->memsize;
        xxh_memcpy(ctx->mem + ctx->memsize, ptr, need);
        ctx->v1 = xxh32_round(ctx->v1, xxh_load_le32(ctx->mem));
        ctx->v2 = xxh32_round(ctx->v2, xxh_load_le32(ctx->mem + 4u));
        ctx->v3 = xxh32_round(ctx->v3, xxh_load_le32(ctx->mem + 8u));
        ctx->v4 = xxh32_round(ctx->v4, xxh_load_le32(ctx->mem + 12u));
        ptr += need;
        rem -= need;
        ctx->memsize = 0u;
    }

    while (rem >= 16u) {
        ctx->v1 = xxh32_round(ctx->v1, xxh_load_le32(ptr));
        ctx->v2 = xxh32_round(ctx->v2, xxh_load_le32(ptr + 4u));
        ctx->v3 = xxh32_round(ctx->v3, xxh_load_le32(ptr + 8u));
        ctx->v4 = xxh32_round(ctx->v4, xxh_load_le32(ptr + 12u));
        ptr += 16u;
        rem -= 16u;
    }

    if (rem > 0u) {
        xxh_memcpy(ctx->mem, ptr, rem);
        ctx->memsize = rem;
    }
    return 0;
}

WASM_EXPORT DWORD xxh32_digest(LONG handle) {
    Xxh32Ctx *ctx;
    DWORD h32;

    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh32_ctx[handle].active) {
        return 0u;
    }
    ctx = &g_xxh32_ctx[handle];

    if (ctx->large_len) {
        h32 = xxh_rotl32(ctx->v1, 1u)
            + xxh_rotl32(ctx->v2, 7u)
            + xxh_rotl32(ctx->v3, 12u)
            + xxh_rotl32(ctx->v4, 18u);
    } else {
        h32 = ctx->v3 + PRIME32_5;
    }

    h32 += ctx->total_len;
    return xxh32_finalize(h32, ctx->mem, ctx->memsize);
}

WASM_EXPORT DWORD xxh32_final(LONG handle) {
    DWORD res;
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh32_ctx[handle].active) {
        return 0u;
    }
    res = xxh32_digest(handle);
    xxh_memzero(&g_xxh32_ctx[handle], sizeof(Xxh32Ctx));
    return res;
}

WASM_EXPORT LONG xxh32_free(LONG handle) {
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_xxh32_ctx[handle].active) {
        return -1;
    }
    xxh_memzero(&g_xxh32_ctx[handle], sizeof(Xxh32Ctx));
    return 0;
}

/* ============================================================================
 * SipHash-1-3 (128-bit key, 64-bit output, c=1, d=3)
 * ============================================================================ */

#define XXH_SIP_ROUND(v0, v1, v2, v3)       \
    do {                                    \
        (v0) += (v1);                       \
        (v1)  = xxh_rotl64((v1), 13u);      \
        (v1) ^= (v0);                       \
        (v0)  = xxh_rotl64((v0), 32u);      \
        (v2) += (v3);                       \
        (v3)  = xxh_rotl64((v3), 16u);      \
        (v3) ^= (v2);                       \
        (v0) += (v3);                       \
        (v3)  = xxh_rotl64((v3), 21u);      \
        (v3) ^= (v0);                       \
        (v2) += (v1);                       \
        (v1)  = xxh_rotl64((v1), 17u);      \
        (v1) ^= (v2);                       \
        (v2)  = xxh_rotl64((v2), 32u);      \
    } while (0)

WASM_EXPORT QWORD siphash13_keys(const BYTE *data, DWORD len, QWORD k0, QWORD k1) {
    QWORD v0 = 0x736F6D6570736575ULL ^ k0;
    QWORD v1 = 0x646F72616E646F6DULL ^ k1;
    QWORD v2 = 0x6C7967656E657261ULL ^ k0;
    QWORD v3 = 0x7465646279746573ULL ^ k1;
    const BYTE *ptr = data;
    DWORD nblocks;
    DWORD i;
    DWORD left;
    QWORD b;

    if (!data) {
        len = 0u;
    }

    nblocks = len >> 3;
    for (i = 0u; i < nblocks; i++) {
        QWORD m = xxh_load_le64(ptr + (i << 3));
        v3 ^= m;
        XXH_SIP_ROUND(v0, v1, v2, v3);
        v0 ^= m;
    }

    ptr += (nblocks << 3);
    left = len & 7u;
    b = ((QWORD)(len & 0xFFu)) << 56;
    switch (left) {
        case 7: b |= ((QWORD)ptr[6]) << 48; /* fallthrough */
        case 6: b |= ((QWORD)ptr[5]) << 40; /* fallthrough */
        case 5: b |= ((QWORD)ptr[4]) << 32; /* fallthrough */
        case 4: b |= ((QWORD)ptr[3]) << 24; /* fallthrough */
        case 3: b |= ((QWORD)ptr[2]) << 16; /* fallthrough */
        case 2: b |= ((QWORD)ptr[1]) << 8;  /* fallthrough */
        case 1: b |= ((QWORD)ptr[0]);       /* fallthrough */
        case 0: break;
    }

    v3 ^= b;
    XXH_SIP_ROUND(v0, v1, v2, v3);
    v0 ^= b;

    v2 ^= 0xFFULL;
    XXH_SIP_ROUND(v0, v1, v2, v3);
    XXH_SIP_ROUND(v0, v1, v2, v3);
    XXH_SIP_ROUND(v0, v1, v2, v3);

    return v0 ^ v1 ^ v2 ^ v3;
}

WASM_EXPORT QWORD siphash13(const BYTE *data, DWORD len, const BYTE *key16) {
    QWORD k0, k1;
    if (!key16) {
        return 0ULL;
    }
    k0 = xxh_load_le64(key16);
    k1 = xxh_load_le64(key16 + 8u);
    return siphash13_keys(data, len, k0, k1);
}

WASM_EXPORT DWORD siphash13_le(const BYTE *data, DWORD len, const BYTE *key16, BYTE *out8) {
    if (!key16 || !out8) {
        return 0u;
    }
    xxh_store_le64(out8, siphash13(data, len, key16));
    return 8u;
}

typedef struct {
    int   active;
    QWORD v0;
    QWORD v1;
    QWORD v2;
    QWORD v3;
    QWORD total_len;
    BYTE  buf[8];
    DWORD buf_len;
} Sip13Ctx;

static Sip13Ctx g_sip13_ctx[XXH_MAX_CTX];

WASM_EXPORT LONG siphash13_init(const BYTE *key16) {
    DWORD slot;
    QWORD k0, k1;
    if (!key16) {
        return -1;
    }
    for (slot = 0u; slot < XXH_MAX_CTX; slot++) {
        if (!g_sip13_ctx[slot].active) {
            break;
        }
    }
    if (slot == XXH_MAX_CTX) {
        return -1;
    }
    k0 = xxh_load_le64(key16);
    k1 = xxh_load_le64(key16 + 8u);
    g_sip13_ctx[slot].active    = 1;
    g_sip13_ctx[slot].v0        = 0x736F6D6570736575ULL ^ k0;
    g_sip13_ctx[slot].v1        = 0x646F72616E646F6DULL ^ k1;
    g_sip13_ctx[slot].v2        = 0x6C7967656E657261ULL ^ k0;
    g_sip13_ctx[slot].v3        = 0x7465646279746573ULL ^ k1;
    g_sip13_ctx[slot].total_len = 0ULL;
    g_sip13_ctx[slot].buf_len   = 0u;
    xxh_memzero(g_sip13_ctx[slot].buf, sizeof(g_sip13_ctx[slot].buf));
    return (LONG)slot;
}

WASM_EXPORT LONG siphash13_update(LONG handle, const BYTE *data, DWORD len) {
    Sip13Ctx *ctx;
    DWORD pos = 0u;
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_sip13_ctx[handle].active) {
        return -1;
    }
    if (!data || len == 0u) {
        return 0;
    }
    ctx = &g_sip13_ctx[handle];
    ctx->total_len += (QWORD)len;

    if (ctx->buf_len > 0u) {
        DWORD need = 8u - ctx->buf_len;
        DWORD take = (len < need) ? len : need;
        xxh_memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        pos += take;
        if (ctx->buf_len == 8u) {
            QWORD m = xxh_load_le64(ctx->buf);
            ctx->v3 ^= m;
            XXH_SIP_ROUND(ctx->v0, ctx->v1, ctx->v2, ctx->v3);
            ctx->v0 ^= m;
            ctx->buf_len = 0u;
        }
    }

    while (pos + 8u <= len) {
        QWORD m = xxh_load_le64(data + pos);
        ctx->v3 ^= m;
        XXH_SIP_ROUND(ctx->v0, ctx->v1, ctx->v2, ctx->v3);
        ctx->v0 ^= m;
        pos += 8u;
    }

    if (pos < len) {
        DWORD rem = len - pos;
        xxh_memcpy(ctx->buf, data + pos, rem);
        ctx->buf_len = rem;
    }
    return 0;
}

WASM_EXPORT QWORD siphash13_digest(LONG handle) {
    Sip13Ctx *ctx;
    QWORD v0, v1, v2, v3, b;
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_sip13_ctx[handle].active) {
        return 0ULL;
    }
    ctx = &g_sip13_ctx[handle];
    v0 = ctx->v0;
    v1 = ctx->v1;
    v2 = ctx->v2;
    v3 = ctx->v3;
    b = (ctx->total_len & 0xFFULL) << 56;
    switch (ctx->buf_len) {
        case 7: b |= ((QWORD)ctx->buf[6]) << 48; /* fallthrough */
        case 6: b |= ((QWORD)ctx->buf[5]) << 40; /* fallthrough */
        case 5: b |= ((QWORD)ctx->buf[4]) << 32; /* fallthrough */
        case 4: b |= ((QWORD)ctx->buf[3]) << 24; /* fallthrough */
        case 3: b |= ((QWORD)ctx->buf[2]) << 16; /* fallthrough */
        case 2: b |= ((QWORD)ctx->buf[1]) << 8;  /* fallthrough */
        case 1: b |= ((QWORD)ctx->buf[0]);       /* fallthrough */
        case 0: break;
    }
    v3 ^= b;
    XXH_SIP_ROUND(v0, v1, v2, v3);
    v0 ^= b;

    v2 ^= 0xFFULL;
    XXH_SIP_ROUND(v0, v1, v2, v3);
    XXH_SIP_ROUND(v0, v1, v2, v3);
    XXH_SIP_ROUND(v0, v1, v2, v3);
    return v0 ^ v1 ^ v2 ^ v3;
}

WASM_EXPORT QWORD siphash13_final(LONG handle) {
    QWORD res;
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_sip13_ctx[handle].active) {
        return 0ULL;
    }
    res = siphash13_digest(handle);
    xxh_memzero(&g_sip13_ctx[handle], sizeof(Sip13Ctx));
    return res;
}

WASM_EXPORT LONG siphash13_free(LONG handle) {
    if (handle < 0 || (DWORD)handle >= XXH_MAX_CTX || !g_sip13_ctx[handle].active) {
        return -1;
    }
    xxh_memzero(&g_sip13_ctx[handle], sizeof(Sip13Ctx));
    return 0;
}
