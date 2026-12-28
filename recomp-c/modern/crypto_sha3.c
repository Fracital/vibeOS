/*
 * Standalone freestanding wasm32 Keccak/SHA-3 and BLAKE2 cryptographic hash core.
 *
 * Backing libraries:
 *   - bcrypt.dll (BCryptHash, BCryptCreateHash, BCryptHashData,
 *                 BCryptFinishHash for modern Windows CNG hash algorithms)
 *   - bcryptprimitives.dll (low-level cryptographic primitive core)
 *
 * Specifications:
 *   - FIPS 202: SHA-3 Standard: Permutation-Based Hash and
 *               Extendable-Output Functions
 *               (Keccak-f[1600], SHA3-224, SHA3-256, SHA3-384, SHA3-512,
 *                SHAKE128, SHAKE256)
 *   - RFC 7693: The BLAKE2 Cryptographic Hash and Message Authentication Code
 *               (BLAKE2b 1-64 byte digest / 0-64 byte key,
 *                BLAKE2s 1-32 byte digest / 0-32 byte key)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large scratch and context buffers are static (64 KiB wasm32 stack limit).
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

/* ---- Version ---- */

#define CS3_VERSION 0x00010000u

/* ---- Algorithm IDs ---- */

#define CS3_ALG_SHA3_224  1u
#define CS3_ALG_SHA3_256  2u
#define CS3_ALG_SHA3_384  3u
#define CS3_ALG_SHA3_512  4u
#define CS3_ALG_SHAKE128  5u
#define CS3_ALG_SHAKE256  6u
#define CS3_ALG_BLAKE2B   7u
#define CS3_ALG_BLAKE2S   8u

/* ---- Rates, digests, and block sizes (bytes) ---- */

#define CS3_SHA3_224_RATE    144u
#define CS3_SHA3_224_DIGEST   28u
#define CS3_SHA3_256_RATE    136u
#define CS3_SHA3_256_DIGEST   32u
#define CS3_SHA3_384_RATE    104u
#define CS3_SHA3_384_DIGEST   48u
#define CS3_SHA3_512_RATE     72u
#define CS3_SHA3_512_DIGEST   64u
#define CS3_SHAKE128_RATE    168u
#define CS3_SHAKE256_RATE    136u

#define CS3_DOMAIN_SHA3      0x06u
#define CS3_DOMAIN_SHAKE     0x1Fu

#define CS3_BLAKE2B_BLOCK    128u
#define CS3_BLAKE2B_MAX_OUT   64u
#define CS3_BLAKE2B_MAX_KEY   64u

#define CS3_BLAKE2S_BLOCK     64u
#define CS3_BLAKE2S_MAX_OUT   32u
#define CS3_BLAKE2S_MAX_KEY   32u

#define CS3_MAX_CTX           16u

/* ---- Status / error codes ---- */

#define CS3_OK                0
#define CS3_ERR_INVALID      -1
#define CS3_ERR_BUFFER_SMALL -2
#define CS3_ERR_BAD_ALG      -3
#define CS3_ERR_NO_HANDLE    -4
#define CS3_ERR_BAD_HANDLE   -5
#define CS3_ERR_TOO_LONG     -6
#define CS3_ERR_FINALIZED    -7
#define CS3_ERR_BAD_MODE     -8

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

#define CS3_IN_CAP   65536u
#define CS3_KEY_CAP    128u
#define CS3_OUT_CAP  16384u

static BYTE g_in_buf[CS3_IN_CAP];
static BYTE g_key_buf[CS3_KEY_CAP];
static BYTE g_out_buf[CS3_OUT_CAP];
static LONG g_last_error = CS3_OK;

/* ---- Internal freestanding helpers ---- */

INTERNAL void cs3_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0; i < len; ++i) {
        vd[i] = src[i];
    }
}

INTERNAL void cs3_fill_bytes(BYTE *dst, BYTE value, DWORD len) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0; i < len; ++i) {
        vd[i] = value;
    }
}

INTERNAL void cs3_wipe_bytes(BYTE *dst, DWORD len) {
    cs3_fill_bytes(dst, 0u, len);
}

INTERNAL DWORD cs3_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL QWORD cs3_rotl64(QWORD x, DWORD n) {
    return (x << n) | (x >> (64u - n));
}

INTERNAL QWORD cs3_rotr64(QWORD x, DWORD n) {
    return (x >> n) | (x << (64u - n));
}

INTERNAL DWORD cs3_load32_le(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void cs3_store32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL QWORD cs3_load64_le(const BYTE *p) {
    return ((QWORD)p[0])
         | ((QWORD)p[1] << 8)
         | ((QWORD)p[2] << 16)
         | ((QWORD)p[3] << 24)
         | ((QWORD)p[4] << 32)
         | ((QWORD)p[5] << 40)
         | ((QWORD)p[6] << 48)
         | ((QWORD)p[7] << 56);
}

INTERNAL void cs3_store64_le(BYTE *p, QWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
    p[4] = (BYTE)((v >> 32) & 0xFFu);
    p[5] = (BYTE)((v >> 40) & 0xFFu);
    p[6] = (BYTE)((v >> 48) & 0xFFu);
    p[7] = (BYTE)((v >> 56) & 0xFFu);
}

INTERNAL LONG cs3_set_error(LONG err) {
    g_last_error = err;
    return err;
}

/* ---- FIPS 202 Keccak-f[1600] ---- */

static const QWORD k_keccak_rndc[24] = {
    0x0000000000000001ULL, 0x0000000000008082ULL,
    0x800000000000808aULL, 0x8000000080008000ULL,
    0x000000000000808bULL, 0x0000000080000001ULL,
    0x8000000080008081ULL, 0x8000000000008009ULL,
    0x000000000000008aULL, 0x0000000000000088ULL,
    0x0000000080008009ULL, 0x000000008000000aULL,
    0x000000008000808bULL, 0x800000000000008bULL,
    0x8000000000008089ULL, 0x8000000000008003ULL,
    0x8000000000008002ULL, 0x8000000000000080ULL,
    0x000000000000800aULL, 0x800000008000000aULL,
    0x8000000080008081ULL, 0x8000000000008080ULL,
    0x0000000080000001ULL, 0x8000000080008008ULL
};

static const DWORD k_keccak_rotc[24] = {
    1u,  3u,  6u,  10u, 15u, 21u, 28u, 36u,
    45u, 55u, 2u,  14u, 27u, 41u, 56u, 8u,
    25u, 43u, 62u, 18u, 39u, 61u, 20u, 44u
};

static const DWORD k_keccak_piln[24] = {
    10u, 7u,  11u, 17u, 18u, 3u,  5u,  16u,
    8u,  21u, 24u, 4u,  15u, 23u, 19u, 13u,
    12u, 2u,  20u, 14u, 22u, 9u,  6u,  1u
};

INTERNAL void keccak_f1600_internal(QWORD st[25]) {
    DWORD round;
    DWORD i;
    DWORD j;
    QWORD t;
    QWORD bc[5];

    for (round = 0u; round < 24u; ++round) {
        /* Theta */
        for (i = 0u; i < 5u; ++i) {
            bc[i] = st[i] ^ st[i + 5u] ^ st[i + 10u] ^ st[i + 15u] ^ st[i + 20u];
        }
        for (i = 0u; i < 5u; ++i) {
            t = bc[(i + 4u) % 5u] ^ cs3_rotl64(bc[(i + 1u) % 5u], 1u);
            for (j = 0u; j < 25u; j += 5u) {
                st[j + i] ^= t;
            }
        }

        /* Rho and Pi */
        t = st[1];
        for (i = 0u; i < 24u; ++i) {
            j = k_keccak_piln[i];
            bc[0] = st[j];
            st[j] = cs3_rotl64(t, k_keccak_rotc[i]);
            t = bc[0];
        }

        /* Chi */
        for (j = 0u; j < 25u; j += 5u) {
            for (i = 0u; i < 5u; ++i) {
                bc[i] = st[j + i];
            }
            for (i = 0u; i < 5u; ++i) {
                st[j + i] ^= (~bc[(i + 1u) % 5u]) & bc[(i + 2u) % 5u];
            }
        }

        /* Iota */
        st[0] ^= k_keccak_rndc[round];
    }
}

/* ---- Keccak sponge context ---- */

typedef struct {
    QWORD st[25];
    BYTE  buf[200];
    DWORD rate;
    DWORD digest_len;
    DWORD pos;
    BYTE  domain;
    BYTE  is_xof;
    BYTE  finalized;
} cs3_keccak_ctx_t;

INTERNAL void keccak_absorb_block(cs3_keccak_ctx_t *ctx, const BYTE *block) {
    DWORD i;
    DWORD lanes = ctx->rate / 8u;
    for (i = 0u; i < lanes; ++i) {
        ctx->st[i] ^= cs3_load64_le(block + i * 8u);
    }
    keccak_f1600_internal(ctx->st);
}

INTERNAL void keccak_init_internal(cs3_keccak_ctx_t *ctx, DWORD rate, DWORD digest_len, BYTE domain, BYTE is_xof) {
    DWORD i;
    for (i = 0u; i < 25u; ++i) {
        ctx->st[i] = 0ULL;
    }
    cs3_wipe_bytes(ctx->buf, 200u);
    ctx->rate = rate;
    ctx->digest_len = digest_len;
    ctx->pos = 0u;
    ctx->domain = domain;
    ctx->is_xof = is_xof;
    ctx->finalized = 0u;
}

INTERNAL void keccak_update_internal(cs3_keccak_ctx_t *ctx, const BYTE *data, DWORD len) {
    DWORD offset = 0u;
    while (offset < len) {
        DWORD take = ctx->rate - ctx->pos;
        if (take > (len - offset)) {
            take = len - offset;
        }
        if (ctx->pos == 0u && take == ctx->rate) {
            keccak_absorb_block(ctx, data + offset);
            offset += take;
        } else {
            cs3_copy_bytes(ctx->buf + ctx->pos, data + offset, take);
            ctx->pos += take;
            offset += take;
            if (ctx->pos == ctx->rate) {
                keccak_absorb_block(ctx, ctx->buf);
                ctx->pos = 0u;
            }
        }
    }
}

INTERNAL void keccak_pad_and_permute(cs3_keccak_ctx_t *ctx) {
    DWORD i;
    DWORD lanes = ctx->rate / 8u;
    if (ctx->pos < ctx->rate) {
        cs3_wipe_bytes(ctx->buf + ctx->pos, ctx->rate - ctx->pos);
    }
    ctx->buf[ctx->pos] ^= ctx->domain;
    ctx->buf[ctx->rate - 1u] ^= 0x80u;
    for (i = 0u; i < lanes; ++i) {
        ctx->st[i] ^= cs3_load64_le(ctx->buf + i * 8u);
    }
    keccak_f1600_internal(ctx->st);
    for (i = 0u; i < lanes; ++i) {
        cs3_store64_le(ctx->buf + i * 8u, ctx->st[i]);
    }
    ctx->pos = 0u;
    ctx->finalized = 1u;
}

INTERNAL void keccak_squeeze_internal(cs3_keccak_ctx_t *ctx, BYTE *out, DWORD out_len) {
    DWORD offset = 0u;
    DWORD lanes = ctx->rate / 8u;
    if (!ctx->finalized) {
        keccak_pad_and_permute(ctx);
    }
    while (offset < out_len) {
        DWORD take = ctx->rate - ctx->pos;
        if (take > (out_len - offset)) {
            take = out_len - offset;
        }
        cs3_copy_bytes(out + offset, ctx->buf + ctx->pos, take);
        ctx->pos += take;
        offset += take;
        if (ctx->pos == ctx->rate && offset < out_len) {
            DWORD i;
            keccak_f1600_internal(ctx->st);
            for (i = 0u; i < lanes; ++i) {
                cs3_store64_le(ctx->buf + i * 8u, ctx->st[i]);
            }
            ctx->pos = 0u;
        }
    }
}

/* ---- RFC 7693 BLAKE2 common sigma table ---- */

static const BYTE k_blake2_sigma[12][16] = {
    {  0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15 },
    { 14, 10,  4,  8,  9, 15, 13,  6,  1, 12,  0,  2, 11,  7,  5,  3 },
    { 11,  8, 12,  0,  5,  2, 15, 13, 10, 14,  3,  6,  7,  1,  9,  4 },
    {  7,  9,  3,  1, 13, 12, 11, 14,  2,  6,  5, 10,  4,  0, 15,  8 },
    {  9,  0,  5,  7,  2,  4, 10, 15, 14,  1, 11, 12,  6,  8,  3, 13 },
    {  2, 12,  6, 10,  0, 11,  8,  3,  4, 13,  7,  5, 15, 14,  1,  9 },
    { 12,  5,  1, 15, 14, 13,  4, 10,  0,  7,  6,  3,  9,  2,  8, 11 },
    { 13, 11,  7, 14, 12,  1,  3,  9,  5,  0, 15,  4,  8,  6,  2, 10 },
    {  6, 15, 14,  9, 11,  3,  0,  8, 12,  2, 13,  7,  1,  4, 10,  5 },
    { 10,  2,  8,  4,  7,  6,  1,  5, 15, 11,  9, 14,  3, 12, 13,  0 },
    {  0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15 },
    { 14, 10,  4,  8,  9, 15, 13,  6,  1, 12,  0,  2, 11,  7,  5,  3 }
};

/* ---- RFC 7693 BLAKE2b ---- */

static const QWORD k_blake2b_iv[8] = {
    0x6a09e667f3bcc908ULL, 0xbb67ae8584caa73bULL,
    0x3c6ef372fe94f82bULL, 0xa54ff53a5f1d36f1ULL,
    0x510e527fade682d1ULL, 0x9b05688c2b3e6c1fULL,
    0x1f83d9abfb41bd6bULL, 0x5be0cd19137e2179ULL
};

typedef struct {
    QWORD h[8];
    QWORD t[2];
    BYTE  buf[CS3_BLAKE2B_BLOCK];
    DWORD buflen;
    DWORD out_len;
    BYTE  finalized;
} cs3_blake2b_ctx_t;

#define B2B_G(v, a, b, c, d, x, y) \
    do { \
        v[a] = v[a] + v[b] + (x); \
        v[d] = cs3_rotr64(v[d] ^ v[a], 32u); \
        v[c] = v[c] + v[d]; \
        v[b] = cs3_rotr64(v[b] ^ v[c], 24u); \
        v[a] = v[a] + v[b] + (y); \
        v[d] = cs3_rotr64(v[d] ^ v[a], 16u); \
        v[c] = v[c] + v[d]; \
        v[b] = cs3_rotr64(v[b] ^ v[c], 63u); \
    } while (0)

INTERNAL void blake2b_compress(cs3_blake2b_ctx_t *ctx, const BYTE block[CS3_BLAKE2B_BLOCK], BYTE is_last) {
    QWORD m[16];
    QWORD v[16];
    DWORD i;

    for (i = 0u; i < 16u; ++i) {
        m[i] = cs3_load64_le(block + i * 8u);
    }
    for (i = 0u; i < 8u; ++i) {
        v[i] = ctx->h[i];
        v[i + 8u] = k_blake2b_iv[i];
    }
    v[12] ^= ctx->t[0];
    v[13] ^= ctx->t[1];
    if (is_last) {
        v[14] = ~v[14];
    }

    for (i = 0u; i < 12u; ++i) {
        const BYTE *s = k_blake2_sigma[i];
        B2B_G(v, 0, 4,  8, 12, m[s[0]],  m[s[1]]);
        B2B_G(v, 1, 5,  9, 13, m[s[2]],  m[s[3]]);
        B2B_G(v, 2, 6, 10, 14, m[s[4]],  m[s[5]]);
        B2B_G(v, 3, 7, 11, 15, m[s[6]],  m[s[7]]);
        B2B_G(v, 0, 5, 10, 15, m[s[8]],  m[s[9]]);
        B2B_G(v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
        B2B_G(v, 2, 7,  8, 13, m[s[12]], m[s[13]]);
        B2B_G(v, 3, 4,  9, 14, m[s[14]], m[s[15]]);
    }

    for (i = 0u; i < 8u; ++i) {
        ctx->h[i] ^= v[i] ^ v[i + 8u];
    }
}

INTERNAL void blake2b_inc(cs3_blake2b_ctx_t *ctx, QWORD inc) {
    ctx->t[0] += inc;
    if (ctx->t[0] < inc) {
        ctx->t[1] += 1ULL;
    }
}

INTERNAL LONG blake2b_init_internal(cs3_blake2b_ctx_t *ctx, DWORD out_len, const BYTE *key, DWORD key_len) {
    DWORD i;
    if (out_len == 0u || out_len > CS3_BLAKE2B_MAX_OUT) {
        return CS3_ERR_INVALID;
    }
    if (key_len > CS3_BLAKE2B_MAX_KEY) {
        return CS3_ERR_INVALID;
    }
    if (key_len > 0u && key == NULL) {
        return CS3_ERR_INVALID;
    }

    for (i = 0u; i < 8u; ++i) {
        ctx->h[i] = k_blake2b_iv[i];
    }
    ctx->h[0] ^= 0x01010000ULL ^ ((QWORD)key_len << 8) ^ (QWORD)out_len;
    ctx->t[0] = 0ULL;
    ctx->t[1] = 0ULL;
    ctx->buflen = 0u;
    ctx->out_len = out_len;
    ctx->finalized = 0u;
    cs3_wipe_bytes(ctx->buf, CS3_BLAKE2B_BLOCK);

    if (key_len > 0u) {
        cs3_copy_bytes(ctx->buf, key, key_len);
        ctx->buflen = CS3_BLAKE2B_BLOCK;
    }
    return CS3_OK;
}

INTERNAL void blake2b_update_internal(cs3_blake2b_ctx_t *ctx, const BYTE *data, DWORD len) {
    DWORD offset = 0u;
    while (offset < len) {
        if (ctx->buflen == CS3_BLAKE2B_BLOCK) {
            blake2b_inc(ctx, CS3_BLAKE2B_BLOCK);
            blake2b_compress(ctx, ctx->buf, 0u);
            ctx->buflen = 0u;
        }
        {
            DWORD take = CS3_BLAKE2B_BLOCK - ctx->buflen;
            if (take > (len - offset)) {
                take = len - offset;
            }
            cs3_copy_bytes(ctx->buf + ctx->buflen, data + offset, take);
            ctx->buflen += take;
            offset += take;
        }
    }
}

INTERNAL void blake2b_final_internal(cs3_blake2b_ctx_t *ctx, BYTE *out) {
    BYTE digest[CS3_BLAKE2B_MAX_OUT];
    DWORD i;
    blake2b_inc(ctx, (QWORD)ctx->buflen);
    if (ctx->buflen < CS3_BLAKE2B_BLOCK) {
        cs3_wipe_bytes(ctx->buf + ctx->buflen, CS3_BLAKE2B_BLOCK - ctx->buflen);
    }
    blake2b_compress(ctx, ctx->buf, 1u);
    for (i = 0u; i < 8u; ++i) {
        cs3_store64_le(digest + i * 8u, ctx->h[i]);
    }
    cs3_copy_bytes(out, digest, ctx->out_len);
    cs3_wipe_bytes(digest, CS3_BLAKE2B_MAX_OUT);
    ctx->finalized = 1u;
}

/* ---- RFC 7693 BLAKE2s ---- */

static const DWORD k_blake2s_iv[8] = {
    0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
    0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u
};

typedef struct {
    DWORD h[8];
    DWORD t[2];
    BYTE  buf[CS3_BLAKE2S_BLOCK];
    DWORD buflen;
    DWORD out_len;
    BYTE  finalized;
} cs3_blake2s_ctx_t;

#define B2S_G(v, a, b, c, d, x, y) \
    do { \
        v[a] = v[a] + v[b] + (x); \
        v[d] = cs3_rotr32(v[d] ^ v[a], 16u); \
        v[c] = v[c] + v[d]; \
        v[b] = cs3_rotr32(v[b] ^ v[c], 12u); \
        v[a] = v[a] + v[b] + (y); \
        v[d] = cs3_rotr32(v[d] ^ v[a], 8u); \
        v[c] = v[c] + v[d]; \
        v[b] = cs3_rotr32(v[b] ^ v[c], 7u); \
    } while (0)

INTERNAL void blake2s_compress(cs3_blake2s_ctx_t *ctx, const BYTE block[CS3_BLAKE2S_BLOCK], BYTE is_last) {
    DWORD m[16];
    DWORD v[16];
    DWORD i;

    for (i = 0u; i < 16u; ++i) {
        m[i] = cs3_load32_le(block + i * 4u);
    }
    for (i = 0u; i < 8u; ++i) {
        v[i] = ctx->h[i];
        v[i + 8u] = k_blake2s_iv[i];
    }
    v[12] ^= ctx->t[0];
    v[13] ^= ctx->t[1];
    if (is_last) {
        v[14] = ~v[14];
    }

    for (i = 0u; i < 10u; ++i) {
        const BYTE *s = k_blake2_sigma[i];
        B2S_G(v, 0, 4,  8, 12, m[s[0]],  m[s[1]]);
        B2S_G(v, 1, 5,  9, 13, m[s[2]],  m[s[3]]);
        B2S_G(v, 2, 6, 10, 14, m[s[4]],  m[s[5]]);
        B2S_G(v, 3, 7, 11, 15, m[s[6]],  m[s[7]]);
        B2S_G(v, 0, 5, 10, 15, m[s[8]],  m[s[9]]);
        B2S_G(v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
        B2S_G(v, 2, 7,  8, 13, m[s[12]], m[s[13]]);
        B2S_G(v, 3, 4,  9, 14, m[s[14]], m[s[15]]);
    }

    for (i = 0u; i < 8u; ++i) {
        ctx->h[i] ^= v[i] ^ v[i + 8u];
    }
}

INTERNAL void blake2s_inc(cs3_blake2s_ctx_t *ctx, DWORD inc) {
    ctx->t[0] += inc;
    if (ctx->t[0] < inc) {
        ctx->t[1] += 1u;
    }
}

INTERNAL LONG blake2s_init_internal(cs3_blake2s_ctx_t *ctx, DWORD out_len, const BYTE *key, DWORD key_len) {
    DWORD i;
    if (out_len == 0u || out_len > CS3_BLAKE2S_MAX_OUT) {
        return CS3_ERR_INVALID;
    }
    if (key_len > CS3_BLAKE2S_MAX_KEY) {
        return CS3_ERR_INVALID;
    }
    if (key_len > 0u && key == NULL) {
        return CS3_ERR_INVALID;
    }

    for (i = 0u; i < 8u; ++i) {
        ctx->h[i] = k_blake2s_iv[i];
    }
    ctx->h[0] ^= 0x01010000u ^ (key_len << 8) ^ out_len;
    ctx->t[0] = 0u;
    ctx->t[1] = 0u;
    ctx->buflen = 0u;
    ctx->out_len = out_len;
    ctx->finalized = 0u;
    cs3_wipe_bytes(ctx->buf, CS3_BLAKE2S_BLOCK);

    if (key_len > 0u) {
        cs3_copy_bytes(ctx->buf, key, key_len);
        ctx->buflen = CS3_BLAKE2S_BLOCK;
    }
    return CS3_OK;
}

INTERNAL void blake2s_update_internal(cs3_blake2s_ctx_t *ctx, const BYTE *data, DWORD len) {
    DWORD offset = 0u;
    while (offset < len) {
        if (ctx->buflen == CS3_BLAKE2S_BLOCK) {
            blake2s_inc(ctx, CS3_BLAKE2S_BLOCK);
            blake2s_compress(ctx, ctx->buf, 0u);
            ctx->buflen = 0u;
        }
        {
            DWORD take = CS3_BLAKE2S_BLOCK - ctx->buflen;
            if (take > (len - offset)) {
                take = len - offset;
            }
            cs3_copy_bytes(ctx->buf + ctx->buflen, data + offset, take);
            ctx->buflen += take;
            offset += take;
        }
    }
}

INTERNAL void blake2s_final_internal(cs3_blake2s_ctx_t *ctx, BYTE *out) {
    BYTE digest[CS3_BLAKE2S_MAX_OUT];
    DWORD i;
    blake2s_inc(ctx, ctx->buflen);
    if (ctx->buflen < CS3_BLAKE2S_BLOCK) {
        cs3_wipe_bytes(ctx->buf + ctx->buflen, CS3_BLAKE2S_BLOCK - ctx->buflen);
    }
    blake2s_compress(ctx, ctx->buf, 1u);
    for (i = 0u; i < 8u; ++i) {
        cs3_store32_le(digest + i * 4u, ctx->h[i]);
    }
    cs3_copy_bytes(out, digest, ctx->out_len);
    cs3_wipe_bytes(digest, CS3_BLAKE2S_MAX_OUT);
    ctx->finalized = 1u;
}

/* ---- Static one-shot working contexts ---- */

static cs3_keccak_ctx_t  g_oneshot_keccak;
static cs3_blake2b_ctx_t g_oneshot_b2b;
static cs3_blake2s_ctx_t g_oneshot_b2s;

/* ---- Streaming handle table ---- */

typedef struct {
    BYTE  in_use;
    DWORD alg;
    DWORD out_len;
    DWORD key_len;
    BYTE  key_copy[CS3_BLAKE2B_MAX_KEY];
    union {
        cs3_keccak_ctx_t  keccak;
        cs3_blake2b_ctx_t b2b;
        cs3_blake2s_ctx_t b2s;
    } u;
} cs3_ctx_slot_t;

static cs3_ctx_slot_t g_ctx_slots[CS3_MAX_CTX];

INTERNAL LONG cs3_init_slot(cs3_ctx_slot_t *slot, DWORD alg, DWORD out_len, const BYTE *key, DWORD key_len) {
    switch (alg) {
        case CS3_ALG_SHA3_224:
            keccak_init_internal(&slot->u.keccak, CS3_SHA3_224_RATE, CS3_SHA3_224_DIGEST, CS3_DOMAIN_SHA3, 0u);
            slot->out_len = CS3_SHA3_224_DIGEST;
            slot->key_len = 0u;
            return CS3_OK;
        case CS3_ALG_SHA3_256:
            keccak_init_internal(&slot->u.keccak, CS3_SHA3_256_RATE, CS3_SHA3_256_DIGEST, CS3_DOMAIN_SHA3, 0u);
            slot->out_len = CS3_SHA3_256_DIGEST;
            slot->key_len = 0u;
            return CS3_OK;
        case CS3_ALG_SHA3_384:
            keccak_init_internal(&slot->u.keccak, CS3_SHA3_384_RATE, CS3_SHA3_384_DIGEST, CS3_DOMAIN_SHA3, 0u);
            slot->out_len = CS3_SHA3_384_DIGEST;
            slot->key_len = 0u;
            return CS3_OK;
        case CS3_ALG_SHA3_512:
            keccak_init_internal(&slot->u.keccak, CS3_SHA3_512_RATE, CS3_SHA3_512_DIGEST, CS3_DOMAIN_SHA3, 0u);
            slot->out_len = CS3_SHA3_512_DIGEST;
            slot->key_len = 0u;
            return CS3_OK;
        case CS3_ALG_SHAKE128:
            keccak_init_internal(&slot->u.keccak, CS3_SHAKE128_RATE, 0u, CS3_DOMAIN_SHAKE, 1u);
            slot->out_len = 0u;
            slot->key_len = 0u;
            return CS3_OK;
        case CS3_ALG_SHAKE256:
            keccak_init_internal(&slot->u.keccak, CS3_SHAKE256_RATE, 0u, CS3_DOMAIN_SHAKE, 1u);
            slot->out_len = 0u;
            slot->key_len = 0u;
            return CS3_OK;
        case CS3_ALG_BLAKE2B: {
            LONG rc = blake2b_init_internal(&slot->u.b2b, out_len, key, key_len);
            if (rc != CS3_OK) {
                return rc;
            }
            slot->out_len = out_len;
            slot->key_len = key_len;
            if (key_len > 0u) {
                cs3_copy_bytes(slot->key_copy, key, key_len);
            }
            return CS3_OK;
        }
        case CS3_ALG_BLAKE2S: {
            LONG rc = blake2s_init_internal(&slot->u.b2s, out_len, key, key_len);
            if (rc != CS3_OK) {
                return rc;
            }
            slot->out_len = out_len;
            slot->key_len = key_len;
            if (key_len > 0u) {
                cs3_copy_bytes(slot->key_copy, key, key_len);
            }
            return CS3_OK;
        }
        default:
            return CS3_ERR_BAD_ALG;
    }
}

INTERNAL LONG cs3_validate_handle(LONG handle) {
    if (handle < 0 || (DWORD)handle >= CS3_MAX_CTX) {
        return CS3_ERR_BAD_HANDLE;
    }
    if (!g_ctx_slots[handle].in_use) {
        return CS3_ERR_BAD_HANDLE;
    }
    return CS3_OK;
}

/* ---- Exported info and scratch buffer helpers ---- */

WASM_EXPORT DWORD sha3_version(void) {
    return CS3_VERSION;
}

WASM_EXPORT LONG sha3_last_error(void) {
    return g_last_error;
}

WASM_EXPORT BYTE *sha3_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD sha3_get_in_cap(void) {
    return CS3_IN_CAP;
}

WASM_EXPORT BYTE *sha3_get_key_buf(void) {
    return g_key_buf;
}

WASM_EXPORT DWORD sha3_get_key_cap(void) {
    return CS3_KEY_CAP;
}

WASM_EXPORT BYTE *sha3_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD sha3_get_out_cap(void) {
    return CS3_OUT_CAP;
}

WASM_EXPORT void sha3_reset_all(void) {
    cs3_wipe_bytes(g_in_buf, CS3_IN_CAP);
    cs3_wipe_bytes(g_key_buf, CS3_KEY_CAP);
    cs3_wipe_bytes(g_out_buf, CS3_OUT_CAP);
    cs3_wipe_bytes((BYTE *)&g_oneshot_keccak, (DWORD)sizeof(g_oneshot_keccak));
    cs3_wipe_bytes((BYTE *)&g_oneshot_b2b, (DWORD)sizeof(g_oneshot_b2b));
    cs3_wipe_bytes((BYTE *)&g_oneshot_b2s, (DWORD)sizeof(g_oneshot_b2s));
    cs3_wipe_bytes((BYTE *)g_ctx_slots, (DWORD)sizeof(g_ctx_slots));
    g_last_error = CS3_OK;
}

WASM_EXPORT DWORD sha3_digest_len(DWORD alg) {
    switch (alg) {
        case CS3_ALG_SHA3_224: return CS3_SHA3_224_DIGEST;
        case CS3_ALG_SHA3_256: return CS3_SHA3_256_DIGEST;
        case CS3_ALG_SHA3_384: return CS3_SHA3_384_DIGEST;
        case CS3_ALG_SHA3_512: return CS3_SHA3_512_DIGEST;
        case CS3_ALG_BLAKE2B:  return CS3_BLAKE2B_MAX_OUT;
        case CS3_ALG_BLAKE2S:  return CS3_BLAKE2S_MAX_OUT;
        default:               return 0u;
    }
}

WASM_EXPORT DWORD sha3_block_len(DWORD alg) {
    switch (alg) {
        case CS3_ALG_SHA3_224: return CS3_SHA3_224_RATE;
        case CS3_ALG_SHA3_256: return CS3_SHA3_256_RATE;
        case CS3_ALG_SHA3_384: return CS3_SHA3_384_RATE;
        case CS3_ALG_SHA3_512: return CS3_SHA3_512_RATE;
        case CS3_ALG_SHAKE128: return CS3_SHAKE128_RATE;
        case CS3_ALG_SHAKE256: return CS3_SHAKE256_RATE;
        case CS3_ALG_BLAKE2B:  return CS3_BLAKE2B_BLOCK;
        case CS3_ALG_BLAKE2S:  return CS3_BLAKE2S_BLOCK;
        default:               return 0u;
    }
}

WASM_EXPORT LONG sha3_ct_equal(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    BYTE diff = 0u;
    if (a == NULL || b == NULL) {
        return 0;
    }
    for (i = 0u; i < len; ++i) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1 : 0;
}

/* ---- Exported raw Keccak-f[1600] permutation ---- */

WASM_EXPORT LONG keccak_f1600(QWORD *state) {
    if (state == NULL) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    keccak_f1600_internal(state);
    return cs3_set_error(CS3_OK);
}

/* ---- Exported one-shot hash APIs ---- */

INTERNAL LONG cs3_keccak_oneshot(DWORD rate, DWORD digest_len, BYTE domain, BYTE is_xof,
                                 const BYTE *in, DWORD in_len, BYTE *out, DWORD out_len) {
    if (out == NULL) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    if (in_len > 0u && in == NULL) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    if (!is_xof && out_len < digest_len) {
        return cs3_set_error(CS3_ERR_BUFFER_SMALL);
    }
    keccak_init_internal(&g_oneshot_keccak, rate, digest_len, domain, is_xof);
    if (in_len > 0u) {
        keccak_update_internal(&g_oneshot_keccak, in, in_len);
    }
    if (out_len > 0u) {
        keccak_squeeze_internal(&g_oneshot_keccak, out, is_xof ? out_len : digest_len);
    }
    cs3_wipe_bytes((BYTE *)&g_oneshot_keccak, (DWORD)sizeof(g_oneshot_keccak));
    return cs3_set_error(is_xof ? (LONG)out_len : (LONG)digest_len);
}

WASM_EXPORT LONG sha3_224(const BYTE *in, DWORD in_len, BYTE *out) {
    return cs3_keccak_oneshot(CS3_SHA3_224_RATE, CS3_SHA3_224_DIGEST, CS3_DOMAIN_SHA3, 0u,
                              in, in_len, out, CS3_SHA3_224_DIGEST);
}

WASM_EXPORT LONG sha3_256(const BYTE *in, DWORD in_len, BYTE *out) {
    return cs3_keccak_oneshot(CS3_SHA3_256_RATE, CS3_SHA3_256_DIGEST, CS3_DOMAIN_SHA3, 0u,
                              in, in_len, out, CS3_SHA3_256_DIGEST);
}

WASM_EXPORT LONG sha3_384(const BYTE *in, DWORD in_len, BYTE *out) {
    return cs3_keccak_oneshot(CS3_SHA3_384_RATE, CS3_SHA3_384_DIGEST, CS3_DOMAIN_SHA3, 0u,
                              in, in_len, out, CS3_SHA3_384_DIGEST);
}

WASM_EXPORT LONG sha3_512(const BYTE *in, DWORD in_len, BYTE *out) {
    return cs3_keccak_oneshot(CS3_SHA3_512_RATE, CS3_SHA3_512_DIGEST, CS3_DOMAIN_SHA3, 0u,
                              in, in_len, out, CS3_SHA3_512_DIGEST);
}

WASM_EXPORT LONG shake128(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_len) {
    if (out_len > 0x7FFFFFFFu) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    return cs3_keccak_oneshot(CS3_SHAKE128_RATE, 0u, CS3_DOMAIN_SHAKE, 1u,
                              in, in_len, out, out_len);
}

WASM_EXPORT LONG shake256(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_len) {
    if (out_len > 0x7FFFFFFFu) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    return cs3_keccak_oneshot(CS3_SHAKE256_RATE, 0u, CS3_DOMAIN_SHAKE, 1u,
                              in, in_len, out, out_len);
}

WASM_EXPORT LONG blake2b(const BYTE *in, DWORD in_len, const BYTE *key, DWORD key_len,
                         BYTE *out, DWORD out_len) {
    LONG rc;
    if (out == NULL || (in_len > 0u && in == NULL)) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    rc = blake2b_init_internal(&g_oneshot_b2b, out_len, key, key_len);
    if (rc != CS3_OK) {
        return cs3_set_error(rc);
    }
    if (in_len > 0u) {
        blake2b_update_internal(&g_oneshot_b2b, in, in_len);
    }
    blake2b_final_internal(&g_oneshot_b2b, out);
    cs3_wipe_bytes((BYTE *)&g_oneshot_b2b, (DWORD)sizeof(g_oneshot_b2b));
    return cs3_set_error((LONG)out_len);
}

WASM_EXPORT LONG blake2s(const BYTE *in, DWORD in_len, const BYTE *key, DWORD key_len,
                         BYTE *out, DWORD out_len) {
    LONG rc;
    if (out == NULL || (in_len > 0u && in == NULL)) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    rc = blake2s_init_internal(&g_oneshot_b2s, out_len, key, key_len);
    if (rc != CS3_OK) {
        return cs3_set_error(rc);
    }
    if (in_len > 0u) {
        blake2s_update_internal(&g_oneshot_b2s, in, in_len);
    }
    blake2s_final_internal(&g_oneshot_b2s, out);
    cs3_wipe_bytes((BYTE *)&g_oneshot_b2s, (DWORD)sizeof(g_oneshot_b2s));
    return cs3_set_error((LONG)out_len);
}

WASM_EXPORT LONG sha3_hash_alg(DWORD alg, const BYTE *in, DWORD in_len,
                               const BYTE *key, DWORD key_len, BYTE *out, DWORD out_len) {
    switch (alg) {
        case CS3_ALG_SHA3_224:
            if (out_len < CS3_SHA3_224_DIGEST) {
                return cs3_set_error(CS3_ERR_BUFFER_SMALL);
            }
            return sha3_224(in, in_len, out);
        case CS3_ALG_SHA3_256:
            if (out_len < CS3_SHA3_256_DIGEST) {
                return cs3_set_error(CS3_ERR_BUFFER_SMALL);
            }
            return sha3_256(in, in_len, out);
        case CS3_ALG_SHA3_384:
            if (out_len < CS3_SHA3_384_DIGEST) {
                return cs3_set_error(CS3_ERR_BUFFER_SMALL);
            }
            return sha3_384(in, in_len, out);
        case CS3_ALG_SHA3_512:
            if (out_len < CS3_SHA3_512_DIGEST) {
                return cs3_set_error(CS3_ERR_BUFFER_SMALL);
            }
            return sha3_512(in, in_len, out);
        case CS3_ALG_SHAKE128:
            return shake128(in, in_len, out, out_len);
        case CS3_ALG_SHAKE256:
            return shake256(in, in_len, out, out_len);
        case CS3_ALG_BLAKE2B:
            return blake2b(in, in_len, key, key_len, out, out_len);
        case CS3_ALG_BLAKE2S:
            return blake2s(in, in_len, key, key_len, out, out_len);
        default:
            return cs3_set_error(CS3_ERR_BAD_ALG);
    }
}

WASM_EXPORT LONG sha3_hash_scratch(DWORD alg, DWORD in_len, DWORD key_len, DWORD out_len) {
    if (in_len > CS3_IN_CAP || key_len > CS3_KEY_CAP || out_len > CS3_OUT_CAP) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    return sha3_hash_alg(alg, g_in_buf, in_len, key_len > 0u ? g_key_buf : NULL, key_len, g_out_buf, out_len);
}

/* ---- Exported streaming context APIs ---- */

WASM_EXPORT LONG sha3_ctx_create_blake2(DWORD alg, DWORD out_len, const BYTE *key, DWORD key_len) {
    DWORD i;
    LONG rc;
    for (i = 0u; i < CS3_MAX_CTX; ++i) {
        if (!g_ctx_slots[i].in_use) {
            cs3_wipe_bytes((BYTE *)&g_ctx_slots[i], (DWORD)sizeof(g_ctx_slots[i]));
            rc = cs3_init_slot(&g_ctx_slots[i], alg, out_len, key, key_len);
            if (rc != CS3_OK) {
                cs3_wipe_bytes((BYTE *)&g_ctx_slots[i], (DWORD)sizeof(g_ctx_slots[i]));
                return cs3_set_error(rc);
            }
            g_ctx_slots[i].in_use = 1u;
            g_ctx_slots[i].alg = alg;
            cs3_set_error(CS3_OK);
            return (LONG)i;
        }
    }
    return cs3_set_error(CS3_ERR_NO_HANDLE);
}

WASM_EXPORT LONG sha3_ctx_create_blake2_scratch(DWORD alg, DWORD out_len, DWORD key_len) {
    if (key_len > CS3_KEY_CAP) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    return sha3_ctx_create_blake2(alg, out_len, key_len > 0u ? g_key_buf : NULL, key_len);
}

WASM_EXPORT LONG sha3_ctx_create(DWORD alg) {
    DWORD def_out = 0u;
    if (alg == CS3_ALG_BLAKE2B) {
        def_out = CS3_BLAKE2B_MAX_OUT;
    } else if (alg == CS3_ALG_BLAKE2S) {
        def_out = CS3_BLAKE2S_MAX_OUT;
    }
    return sha3_ctx_create_blake2(alg, def_out, NULL, 0u);
}

WASM_EXPORT LONG sha3_ctx_update(LONG handle, const BYTE *data, DWORD len) {
    cs3_ctx_slot_t *slot;
    LONG rc = cs3_validate_handle(handle);
    if (rc != CS3_OK) {
        return cs3_set_error(rc);
    }
    if (len > 0u && data == NULL) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    slot = &g_ctx_slots[handle];
    switch (slot->alg) {
        case CS3_ALG_SHA3_224:
        case CS3_ALG_SHA3_256:
        case CS3_ALG_SHA3_384:
        case CS3_ALG_SHA3_512:
        case CS3_ALG_SHAKE128:
        case CS3_ALG_SHAKE256:
            if (slot->u.keccak.finalized) {
                return cs3_set_error(CS3_ERR_FINALIZED);
            }
            if (len > 0u) {
                keccak_update_internal(&slot->u.keccak, data, len);
            }
            return cs3_set_error(CS3_OK);
        case CS3_ALG_BLAKE2B:
            if (slot->u.b2b.finalized) {
                return cs3_set_error(CS3_ERR_FINALIZED);
            }
            if (len > 0u) {
                blake2b_update_internal(&slot->u.b2b, data, len);
            }
            return cs3_set_error(CS3_OK);
        case CS3_ALG_BLAKE2S:
            if (slot->u.b2s.finalized) {
                return cs3_set_error(CS3_ERR_FINALIZED);
            }
            if (len > 0u) {
                blake2s_update_internal(&slot->u.b2s, data, len);
            }
            return cs3_set_error(CS3_OK);
        default:
            return cs3_set_error(CS3_ERR_BAD_ALG);
    }
}

WASM_EXPORT LONG sha3_ctx_update_scratch(LONG handle, DWORD len) {
    if (len > CS3_IN_CAP) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    return sha3_ctx_update(handle, g_in_buf, len);
}

WASM_EXPORT LONG sha3_ctx_squeeze(LONG handle, BYTE *out, DWORD out_len) {
    cs3_ctx_slot_t *slot;
    LONG rc = cs3_validate_handle(handle);
    if (rc != CS3_OK) {
        return cs3_set_error(rc);
    }
    if (out == NULL) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    if (out_len > 0x7FFFFFFFu) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    slot = &g_ctx_slots[handle];
    if (slot->alg != CS3_ALG_SHAKE128 && slot->alg != CS3_ALG_SHAKE256) {
        return cs3_set_error(CS3_ERR_BAD_MODE);
    }
    if (out_len > 0u) {
        keccak_squeeze_internal(&slot->u.keccak, out, out_len);
    }
    return cs3_set_error((LONG)out_len);
}

WASM_EXPORT LONG sha3_ctx_squeeze_scratch(LONG handle, DWORD out_len) {
    if (out_len > CS3_OUT_CAP) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    return sha3_ctx_squeeze(handle, g_out_buf, out_len);
}

WASM_EXPORT LONG sha3_ctx_finalize(LONG handle, BYTE *out, DWORD out_len) {
    cs3_ctx_slot_t *slot;
    LONG rc = cs3_validate_handle(handle);
    if (rc != CS3_OK) {
        return cs3_set_error(rc);
    }
    if (out == NULL) {
        return cs3_set_error(CS3_ERR_INVALID);
    }
    slot = &g_ctx_slots[handle];
    switch (slot->alg) {
        case CS3_ALG_SHA3_224:
        case CS3_ALG_SHA3_256:
        case CS3_ALG_SHA3_384:
        case CS3_ALG_SHA3_512:
            if (slot->u.keccak.finalized) {
                return cs3_set_error(CS3_ERR_FINALIZED);
            }
            if (out_len < slot->out_len) {
                return cs3_set_error(CS3_ERR_BUFFER_SMALL);
            }
            keccak_squeeze_internal(&slot->u.keccak, out, slot->out_len);
            return cs3_set_error((LONG)slot->out_len);
        case CS3_ALG_SHAKE128:
        case CS3_ALG_SHAKE256:
            return sha3_ctx_squeeze(handle, out, out_len);
        case CS3_ALG_BLAKE2B:
            if (slot->u.b2b.finalized) {
                return cs3_set_error(CS3_ERR_FINALIZED);
            }
            if (out_len < slot->out_len) {
                return cs3_set_error(CS3_ERR_BUFFER_SMALL);
            }
            blake2b_final_internal(&slot->u.b2b, out);
            return cs3_set_error((LONG)slot->out_len);
        case CS3_ALG_BLAKE2S:
            if (slot->u.b2s.finalized) {
                return cs3_set_error(CS3_ERR_FINALIZED);
            }
            if (out_len < slot->out_len) {
                return cs3_set_error(CS3_ERR_BUFFER_SMALL);
            }
            blake2s_final_internal(&slot->u.b2s, out);
            return cs3_set_error((LONG)slot->out_len);
        default:
            return cs3_set_error(CS3_ERR_BAD_ALG);
    }
}

WASM_EXPORT LONG sha3_ctx_finalize_scratch(LONG handle, DWORD out_len) {
    if (out_len > CS3_OUT_CAP) {
        return cs3_set_error(CS3_ERR_TOO_LONG);
    }
    return sha3_ctx_finalize(handle, g_out_buf, out_len);
}

WASM_EXPORT LONG sha3_ctx_reset(LONG handle) {
    cs3_ctx_slot_t *slot;
    LONG rc = cs3_validate_handle(handle);
    if (rc != CS3_OK) {
        return cs3_set_error(rc);
    }
    slot = &g_ctx_slots[handle];
    rc = cs3_init_slot(slot, slot->alg, slot->out_len,
                       slot->key_len > 0u ? slot->key_copy : NULL, slot->key_len);
    return cs3_set_error(rc);
}

WASM_EXPORT LONG sha3_ctx_destroy(LONG handle) {
    LONG rc = cs3_validate_handle(handle);
    if (rc != CS3_OK) {
        return cs3_set_error(rc);
    }
    cs3_wipe_bytes((BYTE *)&g_ctx_slots[handle], (DWORD)sizeof(g_ctx_slots[handle]));
    return cs3_set_error(CS3_OK);
}
