/*
 * Standalone freestanding wasm32 AEAD and symmetric cipher core.
 *
 * Backing libraries:
 *   - bcrypt.dll   (BCryptEncrypt, BCryptDecrypt, BCryptGenerateSymmetricKey,
 *                   BCRYPT_AES_ALGORITHM, BCRYPT_CHAIN_MODE_CBC,
 *                   BCRYPT_CHAIN_MODE_GCM, BCRYPT_CHACHA20_POLY1305_ALGORITHM)
 *   - schannel.dll (TLS 1.2 / 1.3 record layer AEAD protection)
 *   - ncrypt.dll   (symmetric key operations and wrapping primitives)
 *
 * Specifications:
 *   - FIPS 197:        Advanced Encryption Standard (AES-128, AES-192, AES-256)
 *   - NIST SP 800-38A: Block cipher modes of operation (CBC, CTR)
 *   - RFC 5652 / 8018: PKCS#7 padding for CBC mode
 *   - NIST SP 800-38D: Galois/Counter Mode (AES-GCM, GHASH over GF(2^128), J0)
 *   - RFC 8439:        ChaCha20 (96-bit nonce), Poly1305, ChaCha20-Poly1305 AEAD
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static scratch and context buffers (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + byte loops).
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

/* ---- Constants ---- */

#define AEAD_VERSION          0x00010000u

#define AES_BLOCK_SIZE        16u
#define AES_MAX_ROUNDS        14u
#define AES_MAX_ROUND_KEYS    (4u * (AES_MAX_ROUNDS + 1u)) /* 60 DWORDs */
#define AES_GCM_TAG_MAX       16u

#define CHACHA20_KEY_SIZE     32u
#define CHACHA20_NONCE_SIZE   12u
#define CHACHA20_BLOCK_SIZE   64u
#define POLY1305_KEY_SIZE     32u
#define POLY1305_TAG_SIZE     16u

/* ---- Status codes ---- */

#define AEAD_OK               0
#define AEAD_ERR_INVALID     -1
#define AEAD_ERR_BAD_KEYLEN  -2
#define AEAD_ERR_BAD_NONCE   -3
#define AEAD_ERR_BAD_LEN     -4
#define AEAD_ERR_BAD_TAGLEN  -5
#define AEAD_ERR_AUTH_FAIL   -6
#define AEAD_ERR_BAD_PADDING -7
#define AEAD_ERR_BUFFER_SMALL -8

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

#define AEAD_DATA_CAP         65536u
#define AEAD_AAD_CAP           8192u
#define AEAD_KEY_CAP             64u
#define AEAD_IV_CAP             256u
#define AEAD_TAG_CAP             32u

static BYTE g_key_buf[AEAD_KEY_CAP];
static BYTE g_iv_buf[AEAD_IV_CAP];
static BYTE g_aad_buf[AEAD_AAD_CAP];
static BYTE g_in_buf[AEAD_DATA_CAP];
static BYTE g_out_buf[AEAD_DATA_CAP + AES_BLOCK_SIZE];
static BYTE g_tag_buf[AEAD_TAG_CAP];

/* ---- Memory and constant-time helpers (no libc imports) ---- */

INTERNAL void aead_copy(BYTE *dst, const BYTE *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL void aead_fill(BYTE *dst, BYTE val, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = val;
    }
}

INTERNAL void aead_zero(void *dst, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0u;
    }
}

INTERNAL int aead_ct_eq_raw(const BYTE *a, const BYTE *b, size_t n) {
    BYTE diff = 0u;
    size_t i;
    for (i = 0; i < n; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1 : 0;
}

INTERNAL DWORD load_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)(v >> 16);
    p[2] = (BYTE)(v >> 8);
    p[3] = (BYTE)(v);
}

INTERNAL void store_be64(BYTE *p, QWORD v) {
    p[0] = (BYTE)(v >> 56);
    p[1] = (BYTE)(v >> 48);
    p[2] = (BYTE)(v >> 40);
    p[3] = (BYTE)(v >> 32);
    p[4] = (BYTE)(v >> 24);
    p[5] = (BYTE)(v >> 16);
    p[6] = (BYTE)(v >> 8);
    p[7] = (BYTE)(v);
}

INTERNAL DWORD load_le32(const BYTE *p) {
    return ((DWORD)p[0])       |
           ((DWORD)p[1] << 8)  |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void store_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v);
    p[1] = (BYTE)(v >> 8);
    p[2] = (BYTE)(v >> 16);
    p[3] = (BYTE)(v >> 24);
}

INTERNAL void store_le64(BYTE *p, QWORD v) {
    p[0] = (BYTE)(v);
    p[1] = (BYTE)(v >> 8);
    p[2] = (BYTE)(v >> 16);
    p[3] = (BYTE)(v >> 24);
    p[4] = (BYTE)(v >> 32);
    p[5] = (BYTE)(v >> 40);
    p[6] = (BYTE)(v >> 48);
    p[7] = (BYTE)(v >> 56);
}

INTERNAL DWORD rotl32(DWORD x, unsigned n) {
    return (x << n) | (x >> (32u - n));
}

/* ==========================================================================
 * FIPS 197: AES-128 / AES-192 / AES-256
 * ========================================================================== */

static const BYTE AES_SBOX[256] = {
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16
};

static const BYTE AES_INV_SBOX[256] = {
    0x52,0x09,0x6a,0xd5,0x30,0x36,0xa5,0x38,0xbf,0x40,0xa3,0x9e,0x81,0xf3,0xd7,0xfb,
    0x7c,0xe3,0x39,0x82,0x9b,0x2f,0xff,0x87,0x34,0x8e,0x43,0x44,0xc4,0xde,0xe9,0xcb,
    0x54,0x7b,0x94,0x32,0xa6,0xc2,0x23,0x3d,0xee,0x4c,0x95,0x0b,0x42,0xfa,0xc3,0x4e,
    0x08,0x2e,0xa1,0x66,0x28,0xd9,0x24,0xb2,0x76,0x5b,0xa2,0x49,0x6d,0x8b,0xd1,0x25,
    0x72,0xf8,0xf6,0x64,0x86,0x68,0x98,0x16,0xd4,0xa4,0x5c,0xcc,0x5d,0x65,0xb6,0x92,
    0x6c,0x70,0x48,0x50,0xfd,0xed,0xb9,0xda,0x5e,0x15,0x46,0x57,0xa7,0x8d,0x9d,0x84,
    0x90,0xd8,0xab,0x00,0x8c,0xbc,0xd3,0x0a,0xf7,0xe4,0x58,0x05,0xb8,0xb3,0x45,0x06,
    0xd0,0x2c,0x1e,0x8f,0xca,0x3f,0x0f,0x02,0xc1,0xaf,0xbd,0x03,0x01,0x13,0x8a,0x6b,
    0x3a,0x91,0x11,0x41,0x4f,0x67,0xdc,0xea,0x97,0xf2,0xcf,0xce,0xf0,0xb4,0xe6,0x73,
    0x96,0xac,0x74,0x22,0xe7,0xad,0x35,0x85,0xe2,0xf9,0x37,0xe8,0x1c,0x75,0xdf,0x6e,
    0x47,0xf1,0x1a,0x71,0x1d,0x29,0xc5,0x89,0x6f,0xb7,0x62,0x0e,0xaa,0x18,0xbe,0x1b,
    0xfc,0x56,0x3e,0x4b,0xc6,0xd2,0x79,0x20,0x9a,0xdb,0xc0,0xfe,0x78,0xcd,0x5a,0xf4,
    0x1f,0xdd,0xa8,0x33,0x88,0x07,0xc7,0x31,0xb1,0x12,0x10,0x59,0x27,0x80,0xec,0x5f,
    0x60,0x51,0x7f,0xa9,0x19,0xb5,0x4a,0x0d,0x2d,0xe5,0x7a,0x9f,0x93,0xc9,0x9c,0xef,
    0xa0,0xe0,0x3b,0x4d,0xae,0x2a,0xf5,0xb0,0xc8,0xeb,0xbb,0x3c,0x83,0x53,0x99,0x61,
    0x17,0x2b,0x04,0x7e,0xba,0x77,0xd6,0x26,0xe1,0x69,0x14,0x63,0x55,0x21,0x0c,0x7d
};

static const BYTE AES_RCON[11] = {
    0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36
};

typedef struct {
    BYTE rk[15][16];
    uint32_t nr;
} AesCtx;

static AesCtx g_aes_ctx;

INTERNAL BYTE aes_xtime(BYTE x) {
    return (BYTE)((x << 1) ^ ((x & 0x80u) ? 0x1bu : 0x00u));
}

INTERNAL BYTE aes_mul(BYTE a, BYTE b) {
    BYTE p = 0u;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        if (b & 1u) {
            p ^= a;
        }
        a = aes_xtime(a);
        b >>= 1;
    }
    return p;
}

INTERNAL int aes_key_expand(AesCtx *ctx, const BYTE *key, uint32_t key_len) {
    uint32_t nk;
    uint32_t nr;
    uint32_t total_words;
    uint32_t i;
    DWORD w[AES_MAX_ROUND_KEYS];

    if (ctx == NULL || key == NULL) {
        return AEAD_ERR_INVALID;
    }
    if (key_len == 16u) {
        nk = 4u;
        nr = 10u;
    } else if (key_len == 24u) {
        nk = 6u;
        nr = 12u;
    } else if (key_len == 32u) {
        nk = 8u;
        nr = 14u;
    } else {
        return AEAD_ERR_BAD_KEYLEN;
    }

    total_words = 4u * (nr + 1u);
    for (i = 0u; i < nk; i++) {
        w[i] = load_be32(key + 4u * i);
    }

    for (i = nk; i < total_words; i++) {
        DWORD tmp = w[i - 1u];
        if ((i % nk) == 0u) {
            /* RotWord + SubWord + Rcon */
            tmp = ((DWORD)AES_SBOX[(tmp >> 16) & 0xffu] << 24) |
                  ((DWORD)AES_SBOX[(tmp >> 8)  & 0xffu] << 16) |
                  ((DWORD)AES_SBOX[ tmp        & 0xffu] << 8)  |
                  ((DWORD)AES_SBOX[(tmp >> 24) & 0xffu]);
            tmp ^= ((DWORD)AES_RCON[i / nk] << 24);
        } else if (nk > 6u && (i % nk) == 4u) {
            /* SubWord only for AES-256 */
            tmp = ((DWORD)AES_SBOX[(tmp >> 24) & 0xffu] << 24) |
                  ((DWORD)AES_SBOX[(tmp >> 16) & 0xffu] << 16) |
                  ((DWORD)AES_SBOX[(tmp >> 8)  & 0xffu] << 8)  |
                  ((DWORD)AES_SBOX[ tmp        & 0xffu]);
        }
        w[i] = w[i - nk] ^ tmp;
    }

    ctx->nr = nr;
    for (i = 0u; i <= nr; i++) {
        store_be32(ctx->rk[i] + 0u,  w[4u * i + 0u]);
        store_be32(ctx->rk[i] + 4u,  w[4u * i + 1u]);
        store_be32(ctx->rk[i] + 8u,  w[4u * i + 2u]);
        store_be32(ctx->rk[i] + 12u, w[4u * i + 3u]);
    }
    aead_zero(w, sizeof(w));
    return AEAD_OK;
}

INTERNAL void aes_add_round_key(BYTE s[16], const BYTE rk[16]) {
    uint32_t i;
    for (i = 0u; i < 16u; i++) {
        s[i] ^= rk[i];
    }
}

INTERNAL void aes_sub_bytes(BYTE s[16]) {
    uint32_t i;
    for (i = 0u; i < 16u; i++) {
        s[i] = AES_SBOX[s[i]];
    }
}

INTERNAL void aes_inv_sub_bytes(BYTE s[16]) {
    uint32_t i;
    for (i = 0u; i < 16u; i++) {
        s[i] = AES_INV_SBOX[s[i]];
    }
}

INTERNAL void aes_shift_rows(BYTE s[16]) {
    BYTE t;
    /* Row 1: left shift by 1 */
    t = s[1];
    s[1]  = s[5];
    s[5]  = s[9];
    s[9]  = s[13];
    s[13] = t;
    /* Row 2: left shift by 2 */
    t = s[2];  s[2]  = s[10]; s[10] = t;
    t = s[6];  s[6]  = s[14]; s[14] = t;
    /* Row 3: left shift by 3 (right by 1) */
    t = s[15];
    s[15] = s[11];
    s[11] = s[7];
    s[7]  = s[3];
    s[3]  = t;
}

INTERNAL void aes_inv_shift_rows(BYTE s[16]) {
    BYTE t;
    /* Row 1: right shift by 1 */
    t = s[13];
    s[13] = s[9];
    s[9]  = s[5];
    s[5]  = s[1];
    s[1]  = t;
    /* Row 2: right shift by 2 */
    t = s[2];  s[2]  = s[10]; s[10] = t;
    t = s[6];  s[6]  = s[14]; s[14] = t;
    /* Row 3: right shift by 3 (left by 1) */
    t = s[3];
    s[3]  = s[7];
    s[7]  = s[11];
    s[11] = s[15];
    s[15] = t;
}

INTERNAL void aes_mix_columns(BYTE s[16]) {
    uint32_t c;
    for (c = 0u; c < 4u; c++) {
        BYTE *col = s + 4u * c;
        BYTE a0 = col[0], a1 = col[1], a2 = col[2], a3 = col[3];
        BYTE t = (BYTE)(a0 ^ a1 ^ a2 ^ a3);
        col[0] ^= (BYTE)(t ^ aes_xtime((BYTE)(a0 ^ a1)));
        col[1] ^= (BYTE)(t ^ aes_xtime((BYTE)(a1 ^ a2)));
        col[2] ^= (BYTE)(t ^ aes_xtime((BYTE)(a2 ^ a3)));
        col[3] ^= (BYTE)(t ^ aes_xtime((BYTE)(a3 ^ a0)));
    }
}

INTERNAL void aes_inv_mix_columns(BYTE s[16]) {
    uint32_t c;
    for (c = 0u; c < 4u; c++) {
        BYTE *col = s + 4u * c;
        BYTE a0 = col[0], a1 = col[1], a2 = col[2], a3 = col[3];
        col[0] = (BYTE)(aes_mul(a0, 0x0eu) ^ aes_mul(a1, 0x0bu) ^ aes_mul(a2, 0x0du) ^ aes_mul(a3, 0x09u));
        col[1] = (BYTE)(aes_mul(a0, 0x09u) ^ aes_mul(a1, 0x0eu) ^ aes_mul(a2, 0x0bu) ^ aes_mul(a3, 0x0du));
        col[2] = (BYTE)(aes_mul(a0, 0x0du) ^ aes_mul(a1, 0x09u) ^ aes_mul(a2, 0x0eu) ^ aes_mul(a3, 0x0bu));
        col[3] = (BYTE)(aes_mul(a0, 0x0bu) ^ aes_mul(a1, 0x0du) ^ aes_mul(a2, 0x09u) ^ aes_mul(a3, 0x0eu));
    }
}

INTERNAL void aes_encrypt_block_ctx(const AesCtx *ctx, const BYTE in[16], BYTE out[16]) {
    BYTE s[16];
    uint32_t r;
    aead_copy(s, in, 16u);
    aes_add_round_key(s, ctx->rk[0]);
    for (r = 1u; r < ctx->nr; r++) {
        aes_sub_bytes(s);
        aes_shift_rows(s);
        aes_mix_columns(s);
        aes_add_round_key(s, ctx->rk[r]);
    }
    aes_sub_bytes(s);
    aes_shift_rows(s);
    aes_add_round_key(s, ctx->rk[ctx->nr]);
    aead_copy(out, s, 16u);
}

INTERNAL void aes_decrypt_block_ctx(const AesCtx *ctx, const BYTE in[16], BYTE out[16]) {
    BYTE s[16];
    uint32_t r;
    aead_copy(s, in, 16u);
    aes_add_round_key(s, ctx->rk[ctx->nr]);
    for (r = ctx->nr - 1u; r >= 1u; r--) {
        aes_inv_shift_rows(s);
        aes_inv_sub_bytes(s);
        aes_add_round_key(s, ctx->rk[r]);
        aes_inv_mix_columns(s);
    }
    aes_inv_shift_rows(s);
    aes_inv_sub_bytes(s);
    aes_add_round_key(s, ctx->rk[0]);
    aead_copy(out, s, 16u);
}

/* ==========================================================================
 * AES-CBC (raw and PKCS#7) and AES-CTR
 * ========================================================================== */

INTERNAL int aes_cbc_encrypt_raw_impl(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    BYTE prev[16];
    BYTE blk[16];
    uint32_t off;
    uint32_t i;
    int rc;

    if (key == NULL || iv == NULL || (in_len > 0u && (in == NULL || out == NULL))) {
        return AEAD_ERR_INVALID;
    }
    if ((in_len % AES_BLOCK_SIZE) != 0u) {
        return AEAD_ERR_BAD_LEN;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }

    aead_copy(prev, iv, 16u);
    for (off = 0u; off < in_len; off += AES_BLOCK_SIZE) {
        for (i = 0u; i < 16u; i++) {
            blk[i] = (BYTE)(in[off + i] ^ prev[i]);
        }
        aes_encrypt_block_ctx(&g_aes_ctx, blk, out + off);
        aead_copy(prev, out + off, 16u);
    }
    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    aead_zero(prev, sizeof(prev));
    aead_zero(blk, sizeof(blk));
    return (int)in_len;
}

INTERNAL int aes_cbc_decrypt_raw_impl(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    BYTE prev[16];
    BYTE ct[16];
    BYTE pt[16];
    uint32_t off;
    uint32_t i;
    int rc;

    if (key == NULL || iv == NULL || (in_len > 0u && (in == NULL || out == NULL))) {
        return AEAD_ERR_INVALID;
    }
    if ((in_len % AES_BLOCK_SIZE) != 0u) {
        return AEAD_ERR_BAD_LEN;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }

    aead_copy(prev, iv, 16u);
    for (off = 0u; off < in_len; off += AES_BLOCK_SIZE) {
        aead_copy(ct, in + off, 16u);
        aes_decrypt_block_ctx(&g_aes_ctx, ct, pt);
        for (i = 0u; i < 16u; i++) {
            out[off + i] = (BYTE)(pt[i] ^ prev[i]);
        }
        aead_copy(prev, ct, 16u);
    }
    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    aead_zero(prev, sizeof(prev));
    aead_zero(ct, sizeof(ct));
    aead_zero(pt, sizeof(pt));
    return (int)in_len;
}

INTERNAL int aes_cbc_encrypt_pkcs7_impl(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out, uint32_t out_cap
) {
    uint32_t pad_len = AES_BLOCK_SIZE - (in_len % AES_BLOCK_SIZE);
    uint32_t total = in_len + pad_len;
    BYTE prev[16];
    BYTE blk[16];
    uint32_t full = in_len - (in_len % AES_BLOCK_SIZE);
    uint32_t rem = in_len % AES_BLOCK_SIZE;
    uint32_t off;
    uint32_t i;
    int rc;

    if (key == NULL || iv == NULL || out == NULL || (in_len > 0u && in == NULL)) {
        return AEAD_ERR_INVALID;
    }
    if (total < in_len || out_cap < total) {
        return AEAD_ERR_BUFFER_SMALL;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }

    aead_copy(prev, iv, 16u);
    for (off = 0u; off < full; off += AES_BLOCK_SIZE) {
        for (i = 0u; i < 16u; i++) {
            blk[i] = (BYTE)(in[off + i] ^ prev[i]);
        }
        aes_encrypt_block_ctx(&g_aes_ctx, blk, out + off);
        aead_copy(prev, out + off, 16u);
    }
    /* Final block with PKCS#7 padding */
    for (i = 0u; i < rem; i++) {
        blk[i] = (BYTE)(in[full + i] ^ prev[i]);
    }
    for (i = rem; i < AES_BLOCK_SIZE; i++) {
        blk[i] = (BYTE)((BYTE)pad_len ^ prev[i]);
    }
    aes_encrypt_block_ctx(&g_aes_ctx, blk, out + full);

    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    aead_zero(prev, sizeof(prev));
    aead_zero(blk, sizeof(blk));
    return (int)total;
}

INTERNAL int aes_cbc_decrypt_pkcs7_impl(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out, uint32_t out_cap
) {
    BYTE pad;
    BYTE bad = 0u;
    uint32_t i;
    uint32_t pt_len;
    int rc;

    if (in_len == 0u || (in_len % AES_BLOCK_SIZE) != 0u) {
        return AEAD_ERR_BAD_LEN;
    }
    if (out_cap < in_len) {
        return AEAD_ERR_BUFFER_SMALL;
    }
    rc = aes_cbc_decrypt_raw_impl(key, key_len, iv, in, in_len, out);
    if (rc < 0) {
        return rc;
    }

    /* Constant-time PKCS#7 padding validation */
    pad = out[in_len - 1u];
    if (pad == 0u || pad > AES_BLOCK_SIZE) {
        bad = 1u;
    }
    for (i = 0u; i < AES_BLOCK_SIZE; i++) {
        BYTE mask = (i < (uint32_t)pad) ? 0xffu : 0x00u;
        BYTE expected = (BYTE)(out[in_len - 1u - i] ^ pad);
        bad |= (BYTE)(expected & mask);
    }
    if (bad != 0u) {
        aead_zero(out, in_len);
        return AEAD_ERR_BAD_PADDING;
    }
    pt_len = in_len - (uint32_t)pad;
    return (int)pt_len;
}

INTERNAL void ctr_inc128(BYTE ctr[16]) {
    int i;
    for (i = 15; i >= 0; i--) {
        ctr[i] = (BYTE)(ctr[i] + 1u);
        if (ctr[i] != 0u) {
            break;
        }
    }
}

INTERNAL int aes_ctr_crypt_impl(
    const BYTE *key, uint32_t key_len,
    const BYTE *nonce_ctr,
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    BYTE ctr[16];
    BYTE ks[16];
    uint32_t off = 0u;
    uint32_t chunk;
    uint32_t i;
    int rc;

    if (key == NULL || nonce_ctr == NULL || (in_len > 0u && (in == NULL || out == NULL))) {
        return AEAD_ERR_INVALID;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }

    aead_copy(ctr, nonce_ctr, 16u);
    while (off < in_len) {
        aes_encrypt_block_ctx(&g_aes_ctx, ctr, ks);
        ctr_inc128(ctr);
        chunk = in_len - off;
        if (chunk > 16u) {
            chunk = 16u;
        }
        for (i = 0u; i < chunk; i++) {
            out[off + i] = (BYTE)(in[off + i] ^ ks[i]);
        }
        off += chunk;
    }
    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    aead_zero(ctr, sizeof(ctr));
    aead_zero(ks, sizeof(ks));
    return (int)in_len;
}

/* ==========================================================================
 * NIST SP 800-38D: AES-GCM (GHASH over GF(2^128), J0, GCTR)
 * ========================================================================== */

INTERNAL void ghash_mul(const BYTE x[16], const BYTE y[16], BYTE out[16]) {
    BYTE z[16];
    BYTE v[16];
    uint32_t i;
    uint32_t j;

    aead_zero(z, 16u);
    aead_copy(v, y, 16u);

    for (i = 0u; i < 16u; i++) {
        BYTE xb = x[i];
        for (j = 0u; j < 8u; j++) {
            BYTE bit = (BYTE)((xb >> (7u - j)) & 1u);
            BYTE mask = (BYTE)(0u - bit);
            uint32_t k;
            BYTE lsb;
            BYTE rmask;

            for (k = 0u; k < 16u; k++) {
                z[k] ^= (BYTE)(v[k] & mask);
            }

            lsb = (BYTE)(v[15] & 1u);
            rmask = (BYTE)(0u - lsb);
            for (k = 15u; k > 0u; k--) {
                v[k] = (BYTE)((v[k] >> 1) | ((v[k - 1u] & 1u) << 7));
            }
            v[0] = (BYTE)((v[0] >> 1) ^ (0xe1u & rmask));
        }
    }
    aead_copy(out, z, 16u);
}

INTERNAL void ghash_xor_block(BYTE y[16], const BYTE h[16], const BYTE blk[16]) {
    uint32_t i;
    BYTE tmp[16];
    for (i = 0u; i < 16u; i++) {
        tmp[i] = (BYTE)(y[i] ^ blk[i]);
    }
    ghash_mul(tmp, h, y);
}

INTERNAL void ghash_feed(BYTE y[16], const BYTE h[16], const BYTE *data, uint32_t len) {
    uint32_t off = 0u;
    BYTE pad[16];
    while (off + 16u <= len) {
        ghash_xor_block(y, h, data + off);
        off += 16u;
    }
    if (off < len) {
        uint32_t rem = len - off;
        aead_zero(pad, 16u);
        aead_copy(pad, data + off, rem);
        ghash_xor_block(y, h, pad);
    }
}

INTERNAL void gcm_inc32(BYTE ctr[16]) {
    DWORD c = load_be32(ctr + 12u);
    store_be32(ctr + 12u, c + 1u);
}

INTERNAL void gcm_compute_j0(const BYTE h[16], const BYTE *iv, uint32_t iv_len, BYTE j0[16]) {
    if (iv_len == 12u) {
        aead_copy(j0, iv, 12u);
        j0[12] = 0u;
        j0[13] = 0u;
        j0[14] = 0u;
        j0[15] = 1u;
    } else {
        BYTE len_blk[16];
        aead_zero(j0, 16u);
        ghash_feed(j0, h, iv, iv_len);
        aead_zero(len_blk, 16u);
        store_be64(len_blk + 8u, (QWORD)iv_len * 8u);
        ghash_xor_block(j0, h, len_blk);
    }
}

INTERNAL void gcm_gctr(const AesCtx *ctx, const BYTE icb[16], const BYTE *in, uint32_t len, BYTE *out) {
    BYTE cb[16];
    BYTE ks[16];
    uint32_t off = 0u;
    uint32_t chunk;
    uint32_t i;

    aead_copy(cb, icb, 16u);
    while (off < len) {
        aes_encrypt_block_ctx(ctx, cb, ks);
        gcm_inc32(cb);
        chunk = len - off;
        if (chunk > 16u) {
            chunk = 16u;
        }
        for (i = 0u; i < chunk; i++) {
            out[off + i] = (BYTE)(in[off + i] ^ ks[i]);
        }
        off += chunk;
    }
    aead_zero(cb, 16u);
    aead_zero(ks, 16u);
}

INTERNAL void gcm_compute_tag(
    const AesCtx *ctx,
    const BYTE h[16],
    const BYTE j0[16],
    const BYTE *aad, uint32_t aad_len,
    const BYTE *ct, uint32_t ct_len,
    BYTE tag_out[16]
) {
    BYTE s[16];
    BYTE len_blk[16];
    BYTE ek0[16];
    uint32_t i;

    aead_zero(s, 16u);
    if (aad_len > 0u) {
        ghash_feed(s, h, aad, aad_len);
    }
    if (ct_len > 0u) {
        ghash_feed(s, h, ct, ct_len);
    }
    store_be64(len_blk + 0u, (QWORD)aad_len * 8u);
    store_be64(len_blk + 8u, (QWORD)ct_len * 8u);
    ghash_xor_block(s, h, len_blk);

    aes_encrypt_block_ctx(ctx, j0, ek0);
    for (i = 0u; i < 16u; i++) {
        tag_out[i] = (BYTE)(s[i] ^ ek0[i]);
    }
    aead_zero(s, 16u);
    aead_zero(ek0, 16u);
}

INTERNAL int aes_gcm_seal_impl(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv, uint32_t iv_len,
    const BYTE *aad, uint32_t aad_len,
    const BYTE *pt, uint32_t pt_len,
    BYTE *ct,
    BYTE *tag, uint32_t tag_len
) {
    BYTE h[16];
    BYTE j0[16];
    BYTE icb[16];
    BYTE full_tag[16];
    BYTE zero[16];
    int rc;

    if (key == NULL || iv == NULL || iv_len == 0u || tag == NULL) {
        return AEAD_ERR_INVALID;
    }
    if (tag_len == 0u || tag_len > 16u) {
        return AEAD_ERR_BAD_TAGLEN;
    }
    if ((aad_len > 0u && aad == NULL) || (pt_len > 0u && (pt == NULL || ct == NULL))) {
        return AEAD_ERR_INVALID;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }

    aead_zero(zero, 16u);
    aes_encrypt_block_ctx(&g_aes_ctx, zero, h);
    gcm_compute_j0(h, iv, iv_len, j0);

    aead_copy(icb, j0, 16u);
    gcm_inc32(icb);
    if (pt_len > 0u) {
        gcm_gctr(&g_aes_ctx, icb, pt, pt_len, ct);
    }

    gcm_compute_tag(&g_aes_ctx, h, j0, aad, aad_len, ct, pt_len, full_tag);
    aead_copy(tag, full_tag, tag_len);

    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    aead_zero(h, 16u);
    aead_zero(j0, 16u);
    aead_zero(icb, 16u);
    aead_zero(full_tag, 16u);
    return (int)pt_len;
}

INTERNAL int aes_gcm_open_impl(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv, uint32_t iv_len,
    const BYTE *aad, uint32_t aad_len,
    const BYTE *ct, uint32_t ct_len,
    const BYTE *tag, uint32_t tag_len,
    BYTE *pt
) {
    BYTE h[16];
    BYTE j0[16];
    BYTE icb[16];
    BYTE expected_tag[16];
    BYTE zero[16];
    int rc;
    int ok;

    if (key == NULL || iv == NULL || iv_len == 0u || tag == NULL) {
        return AEAD_ERR_INVALID;
    }
    if (tag_len == 0u || tag_len > 16u) {
        return AEAD_ERR_BAD_TAGLEN;
    }
    if ((aad_len > 0u && aad == NULL) || (ct_len > 0u && (ct == NULL || pt == NULL))) {
        return AEAD_ERR_INVALID;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }

    aead_zero(zero, 16u);
    aes_encrypt_block_ctx(&g_aes_ctx, zero, h);
    gcm_compute_j0(h, iv, iv_len, j0);

    /* Verify tag over ciphertext before decrypting */
    gcm_compute_tag(&g_aes_ctx, h, j0, aad, aad_len, ct, ct_len, expected_tag);
    ok = aead_ct_eq_raw(expected_tag, tag, tag_len);
    if (!ok) {
        if (ct_len > 0u) {
            aead_zero(pt, ct_len);
        }
        aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
        aead_zero(h, 16u);
        aead_zero(j0, 16u);
        aead_zero(expected_tag, 16u);
        return AEAD_ERR_AUTH_FAIL;
    }

    aead_copy(icb, j0, 16u);
    gcm_inc32(icb);
    if (ct_len > 0u) {
        gcm_gctr(&g_aes_ctx, icb, ct, ct_len, pt);
    }

    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    aead_zero(h, 16u);
    aead_zero(j0, 16u);
    aead_zero(icb, 16u);
    aead_zero(expected_tag, 16u);
    return (int)ct_len;
}

/* ==========================================================================
 * RFC 8439: ChaCha20 (96-bit nonce, 32-bit block counter)
 * ========================================================================== */

#define CHACHA_QR(a, b, c, d) \
    do { \
        (a) += (b); (d) ^= (a); (d) = rotl32((d), 16u); \
        (c) += (d); (b) ^= (c); (b) = rotl32((b), 12u); \
        (a) += (b); (d) ^= (a); (d) = rotl32((d), 8u);  \
        (c) += (d); (b) ^= (c); (b) = rotl32((b), 7u);  \
    } while (0)

INTERNAL void chacha20_block_impl(
    const BYTE key[32],
    DWORD counter,
    const BYTE nonce[12],
    BYTE out[64]
) {
    DWORD st[16];
    DWORD x[16];
    uint32_t i;

    st[0]  = 0x61707865u; /* "expa" */
    st[1]  = 0x3320646eu; /* "nd 3" */
    st[2]  = 0x79622d32u; /* "2-by" */
    st[3]  = 0x6b206574u; /* "te k" */
    st[4]  = load_le32(key + 0u);
    st[5]  = load_le32(key + 4u);
    st[6]  = load_le32(key + 8u);
    st[7]  = load_le32(key + 12u);
    st[8]  = load_le32(key + 16u);
    st[9]  = load_le32(key + 20u);
    st[10] = load_le32(key + 24u);
    st[11] = load_le32(key + 28u);
    st[12] = counter;
    st[13] = load_le32(nonce + 0u);
    st[14] = load_le32(nonce + 4u);
    st[15] = load_le32(nonce + 8u);

    for (i = 0u; i < 16u; i++) {
        x[i] = st[i];
    }

    for (i = 0u; i < 10u; i++) {
        /* Column rounds */
        CHACHA_QR(x[0], x[4], x[8],  x[12]);
        CHACHA_QR(x[1], x[5], x[9],  x[13]);
        CHACHA_QR(x[2], x[6], x[10], x[14]);
        CHACHA_QR(x[3], x[7], x[11], x[15]);
        /* Diagonal rounds */
        CHACHA_QR(x[0], x[5], x[10], x[15]);
        CHACHA_QR(x[1], x[6], x[11], x[12]);
        CHACHA_QR(x[2], x[7], x[8],  x[13]);
        CHACHA_QR(x[3], x[4], x[9],  x[14]);
    }

    for (i = 0u; i < 16u; i++) {
        store_le32(out + 4u * i, x[i] + st[i]);
    }
    aead_zero(st, sizeof(st));
    aead_zero(x, sizeof(x));
}

INTERNAL int chacha20_xor_impl(
    const BYTE key[32],
    DWORD counter,
    const BYTE nonce[12],
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    BYTE block[64];
    uint32_t off = 0u;
    uint32_t chunk;
    uint32_t i;

    if (key == NULL || nonce == NULL || (in_len > 0u && (in == NULL || out == NULL))) {
        return AEAD_ERR_INVALID;
    }

    while (off < in_len) {
        chacha20_block_impl(key, counter, nonce, block);
        counter++;
        chunk = in_len - off;
        if (chunk > 64u) {
            chunk = 64u;
        }
        for (i = 0u; i < chunk; i++) {
            out[off + i] = (BYTE)(in[off + i] ^ block[i]);
        }
        off += chunk;
    }
    aead_zero(block, sizeof(block));
    return (int)in_len;
}

/* ==========================================================================
 * RFC 8439: Poly1305 (5 x 26-bit limbs mod 2^130 - 5)
 * ========================================================================== */

typedef struct {
    DWORD r[5];
    DWORD h[5];
    DWORD pad[4];
    BYTE buf[16];
    uint32_t leftover;
} Poly1305Ctx;

static Poly1305Ctx g_poly_ctx;

INTERNAL void poly1305_init(Poly1305Ctx *st, const BYTE key[32]) {
    /* r = key[0..15] clamped per RFC 8439 Section 2.5 */
    st->r[0] = (load_le32(key + 0u))        & 0x3ffffffu;
    st->r[1] = (load_le32(key + 3u) >> 2)   & 0x3ffff03u;
    st->r[2] = (load_le32(key + 6u) >> 4)   & 0x3ffc0ffu;
    st->r[3] = (load_le32(key + 9u) >> 6)   & 0x3f03fffu;
    st->r[4] = (load_le32(key + 12u) >> 8)  & 0x00fffffu;

    st->h[0] = 0u;
    st->h[1] = 0u;
    st->h[2] = 0u;
    st->h[3] = 0u;
    st->h[4] = 0u;

    /* s = key[16..31] */
    st->pad[0] = load_le32(key + 16u);
    st->pad[1] = load_le32(key + 20u);
    st->pad[2] = load_le32(key + 24u);
    st->pad[3] = load_le32(key + 28u);

    st->leftover = 0u;
}

INTERNAL void poly1305_blocks(Poly1305Ctx *st, const BYTE *m, uint32_t bytes, int is_final) {
    const DWORD hibit = is_final ? 0u : (1u << 24);
    DWORD r0 = st->r[0], r1 = st->r[1], r2 = st->r[2], r3 = st->r[3], r4 = st->r[4];
    DWORD s1 = r1 * 5u;
    DWORD s2 = r2 * 5u;
    DWORD s3 = r3 * 5u;
    DWORD s4 = r4 * 5u;
    DWORD h0 = st->h[0], h1 = st->h[1], h2 = st->h[2], h3 = st->h[3], h4 = st->h[4];

    while (bytes >= 16u) {
        QWORD d0, d1, d2, d3, d4;
        DWORD c;

        /* h += m[i] */
        h0 += (load_le32(m + 0u))       & 0x3ffffffu;
        h1 += (load_le32(m + 3u) >> 2)  & 0x3ffffffu;
        h2 += (load_le32(m + 6u) >> 4)  & 0x3ffffffu;
        h3 += (load_le32(m + 9u) >> 6)  & 0x3ffffffu;
        h4 += (load_le32(m + 12u) >> 8) | hibit;

        /* h *= r */
        d0 = ((QWORD)h0 * r0) + ((QWORD)h1 * s4) + ((QWORD)h2 * s3) + ((QWORD)h3 * s2) + ((QWORD)h4 * s1);
        d1 = ((QWORD)h0 * r1) + ((QWORD)h1 * r0) + ((QWORD)h2 * s4) + ((QWORD)h3 * s3) + ((QWORD)h4 * s2);
        d2 = ((QWORD)h0 * r2) + ((QWORD)h1 * r1) + ((QWORD)h2 * r0) + ((QWORD)h3 * s4) + ((QWORD)h4 * s3);
        d3 = ((QWORD)h0 * r3) + ((QWORD)h1 * r2) + ((QWORD)h2 * r1) + ((QWORD)h3 * r0) + ((QWORD)h4 * s4);
        d4 = ((QWORD)h0 * r4) + ((QWORD)h1 * r3) + ((QWORD)h2 * r2) + ((QWORD)h3 * r1) + ((QWORD)h4 * r0);

        /* Partial reduction mod 2^130 - 5 */
        c = (DWORD)(d0 >> 26); h0 = (DWORD)d0 & 0x3ffffffu; d1 += c;
        c = (DWORD)(d1 >> 26); h1 = (DWORD)d1 & 0x3ffffffu; d2 += c;
        c = (DWORD)(d2 >> 26); h2 = (DWORD)d2 & 0x3ffffffu; d3 += c;
        c = (DWORD)(d3 >> 26); h3 = (DWORD)d3 & 0x3ffffffu; d4 += c;
        c = (DWORD)(d4 >> 26); h4 = (DWORD)d4 & 0x3ffffffu; h0 += c * 5u;
        c = h0 >> 26;          h0 &= 0x3ffffffu;            h1 += c;

        m += 16u;
        bytes -= 16u;
    }

    st->h[0] = h0;
    st->h[1] = h1;
    st->h[2] = h2;
    st->h[3] = h3;
    st->h[4] = h4;
}

INTERNAL void poly1305_update(Poly1305Ctx *st, const BYTE *m, uint32_t bytes) {
    uint32_t i;

    if (st->leftover > 0u) {
        uint32_t want = 16u - st->leftover;
        if (want > bytes) {
            want = bytes;
        }
        for (i = 0u; i < want; i++) {
            st->buf[st->leftover + i] = m[i];
        }
        bytes -= want;
        m += want;
        st->leftover += want;
        if (st->leftover < 16u) {
            return;
        }
        poly1305_blocks(st, st->buf, 16u, 0);
        st->leftover = 0u;
    }

    if (bytes >= 16u) {
        uint32_t want = bytes & ~15u;
        poly1305_blocks(st, m, want, 0);
        m += want;
        bytes -= want;
    }

    if (bytes > 0u) {
        for (i = 0u; i < bytes; i++) {
            st->buf[i] = m[i];
        }
        st->leftover = bytes;
    }
}

INTERNAL void poly1305_finish(Poly1305Ctx *st, BYTE mac[16]) {
    DWORD h0, h1, h2, h3, h4, c;
    DWORD g0, g1, g2, g3, g4;
    QWORD f;
    DWORD mask;

    if (st->leftover > 0u) {
        uint32_t i = st->leftover;
        st->buf[i++] = 1u;
        while (i < 16u) {
            st->buf[i++] = 0u;
        }
        poly1305_blocks(st, st->buf, 16u, 1);
    }

    /* Full carry chain */
    h0 = st->h[0]; h1 = st->h[1]; h2 = st->h[2]; h3 = st->h[3]; h4 = st->h[4];
    c = h1 >> 26; h1 &= 0x3ffffffu; h2 += c;
    c = h2 >> 26; h2 &= 0x3ffffffu; h3 += c;
    c = h3 >> 26; h3 &= 0x3ffffffu; h4 += c;
    c = h4 >> 26; h4 &= 0x3ffffffu; h0 += c * 5u;
    c = h0 >> 26; h0 &= 0x3ffffffu; h1 += c;

    /* Compute h + 5 - 2^130 */
    g0 = h0 + 5u; c = g0 >> 26; g0 &= 0x3ffffffu;
    g1 = h1 + c;  c = g1 >> 26; g1 &= 0x3ffffffu;
    g2 = h2 + c;  c = g2 >> 26; g2 &= 0x3ffffffu;
    g3 = h3 + c;  c = g3 >> 26; g3 &= 0x3ffffffu;
    g4 = h4 + c - (1u << 26);

    /* Constant-time select h if h < p, else g */
    mask = (g4 >> 31) - 1u;
    g0 &= mask; g1 &= mask; g2 &= mask; g3 &= mask; g4 &= mask;
    mask = ~mask;
    h0 = (h0 & mask) | g0;
    h1 = (h1 & mask) | g1;
    h2 = (h2 & mask) | g2;
    h3 = (h3 & mask) | g3;
    h4 = (h4 & mask) | g4;

    /* Pack h into 4 x 32-bit words (mod 2^128) */
    h0 = (h0)       | (h1 << 26);
    h1 = (h1 >> 6)  | (h2 << 20);
    h2 = (h2 >> 12) | (h3 << 14);
    h3 = (h3 >> 18) | (h4 << 8);

    /* Add s mod 2^128 */
    f = (QWORD)h0 + st->pad[0];              h0 = (DWORD)f;
    f = (QWORD)h1 + st->pad[1] + (f >> 32);  h1 = (DWORD)f;
    f = (QWORD)h2 + st->pad[2] + (f >> 32);  h2 = (DWORD)f;
    f = (QWORD)h3 + st->pad[3] + (f >> 32);  h3 = (DWORD)f;

    store_le32(mac + 0u,  h0);
    store_le32(mac + 4u,  h1);
    store_le32(mac + 8u,  h2);
    store_le32(mac + 12u, h3);

    aead_zero(st, sizeof(*st));
}

INTERNAL void poly1305_pad16(Poly1305Ctx *st, uint32_t len) {
    static const BYTE zeros[16] = { 0 };
    uint32_t rem = len & 15u;
    if (rem != 0u) {
        poly1305_update(st, zeros, 16u - rem);
    }
}

/* ==========================================================================
 * RFC 8439: ChaCha20-Poly1305 AEAD
 * ========================================================================== */

INTERNAL void cp_compute_tag(
    const BYTE poly_key[32],
    const BYTE *aad, uint32_t aad_len,
    const BYTE *ct, uint32_t ct_len,
    BYTE tag_out[16]
) {
    BYTE lens[16];
    poly1305_init(&g_poly_ctx, poly_key);
    if (aad_len > 0u) {
        poly1305_update(&g_poly_ctx, aad, aad_len);
        poly1305_pad16(&g_poly_ctx, aad_len);
    }
    if (ct_len > 0u) {
        poly1305_update(&g_poly_ctx, ct, ct_len);
        poly1305_pad16(&g_poly_ctx, ct_len);
    }
    store_le64(lens + 0u, (QWORD)aad_len);
    store_le64(lens + 8u, (QWORD)ct_len);
    poly1305_update(&g_poly_ctx, lens, 16u);
    poly1305_finish(&g_poly_ctx, tag_out);
}

INTERNAL int chacha20_poly1305_seal_impl(
    const BYTE key[32],
    const BYTE nonce[12],
    const BYTE *aad, uint32_t aad_len,
    const BYTE *pt, uint32_t pt_len,
    BYTE *ct,
    BYTE tag[16]
) {
    BYTE block0[64];

    if (key == NULL || nonce == NULL || tag == NULL) {
        return AEAD_ERR_INVALID;
    }
    if ((aad_len > 0u && aad == NULL) || (pt_len > 0u && (pt == NULL || ct == NULL))) {
        return AEAD_ERR_INVALID;
    }

    /* One-time Poly1305 key from counter 0 */
    chacha20_block_impl(key, 0u, nonce, block0);

    /* Encrypt starting at counter 1 */
    if (pt_len > 0u) {
        chacha20_xor_impl(key, 1u, nonce, pt, pt_len, ct);
    }

    /* Authenticate AAD || pad16 || CT || pad16 || le64(aad_len) || le64(ct_len) */
    cp_compute_tag(block0, aad, aad_len, ct, pt_len, tag);
    aead_zero(block0, sizeof(block0));
    return (int)pt_len;
}

INTERNAL int chacha20_poly1305_open_impl(
    const BYTE key[32],
    const BYTE nonce[12],
    const BYTE *aad, uint32_t aad_len,
    const BYTE *ct, uint32_t ct_len,
    const BYTE tag[16],
    BYTE *pt
) {
    BYTE block0[64];
    BYTE expected[16];
    int ok;

    if (key == NULL || nonce == NULL || tag == NULL) {
        return AEAD_ERR_INVALID;
    }
    if ((aad_len > 0u && aad == NULL) || (ct_len > 0u && (ct == NULL || pt == NULL))) {
        return AEAD_ERR_INVALID;
    }

    chacha20_block_impl(key, 0u, nonce, block0);
    cp_compute_tag(block0, aad, aad_len, ct, ct_len, expected);
    ok = aead_ct_eq_raw(expected, tag, POLY1305_TAG_SIZE);
    aead_zero(block0, sizeof(block0));
    aead_zero(expected, sizeof(expected));

    if (!ok) {
        if (ct_len > 0u) {
            aead_zero(pt, ct_len);
        }
        return AEAD_ERR_AUTH_FAIL;
    }

    if (ct_len > 0u) {
        chacha20_xor_impl(key, 1u, nonce, ct, ct_len, pt);
    }
    return (int)ct_len;
}

/* ==========================================================================
 * Exported ABI: metadata and scratch buffers
 * ========================================================================== */

WASM_EXPORT DWORD aead_version(void) { return AEAD_VERSION; }
WASM_EXPORT BYTE *aead_key_ptr(void) { return g_key_buf; }
WASM_EXPORT uint32_t aead_key_cap(void) { return AEAD_KEY_CAP; }
WASM_EXPORT BYTE *aead_iv_ptr(void) { return g_iv_buf; }
WASM_EXPORT uint32_t aead_iv_cap(void) { return AEAD_IV_CAP; }
WASM_EXPORT BYTE *aead_aad_ptr(void) { return g_aad_buf; }
WASM_EXPORT uint32_t aead_aad_cap(void) { return AEAD_AAD_CAP; }
WASM_EXPORT BYTE *aead_in_ptr(void) { return g_in_buf; }
WASM_EXPORT uint32_t aead_in_cap(void) { return AEAD_DATA_CAP; }
WASM_EXPORT BYTE *aead_out_ptr(void) { return g_out_buf; }
WASM_EXPORT uint32_t aead_out_cap(void) { return (uint32_t)sizeof(g_out_buf); }
WASM_EXPORT BYTE *aead_tag_ptr(void) { return g_tag_buf; }
WASM_EXPORT uint32_t aead_tag_cap(void) { return AEAD_TAG_CAP; }

WASM_EXPORT int aead_ct_eq(const BYTE *a, const BYTE *b, uint32_t len) {
    if (a == NULL || b == NULL) {
        return 0;
    }
    return aead_ct_eq_raw(a, b, (size_t)len);
}

/* ==========================================================================
 * Exported ABI: pointer-based primitives
 * ========================================================================== */

WASM_EXPORT int aead_aes_encrypt_block(
    const BYTE *key, uint32_t key_len,
    const BYTE *in, BYTE *out
) {
    int rc;
    if (in == NULL || out == NULL) {
        return AEAD_ERR_INVALID;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }
    aes_encrypt_block_ctx(&g_aes_ctx, in, out);
    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    return AEAD_OK;
}

WASM_EXPORT int aead_aes_decrypt_block(
    const BYTE *key, uint32_t key_len,
    const BYTE *in, BYTE *out
) {
    int rc;
    if (in == NULL || out == NULL) {
        return AEAD_ERR_INVALID;
    }
    rc = aes_key_expand(&g_aes_ctx, key, key_len);
    if (rc != AEAD_OK) {
        return rc;
    }
    aes_decrypt_block_ctx(&g_aes_ctx, in, out);
    aead_zero(&g_aes_ctx, sizeof(g_aes_ctx));
    return AEAD_OK;
}

WASM_EXPORT int aead_aes_cbc_encrypt_raw(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    return aes_cbc_encrypt_raw_impl(key, key_len, iv, in, in_len, out);
}

WASM_EXPORT int aead_aes_cbc_decrypt_raw(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    return aes_cbc_decrypt_raw_impl(key, key_len, iv, in, in_len, out);
}

WASM_EXPORT int aead_aes_cbc_encrypt_pkcs7(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out, uint32_t out_cap
) {
    return aes_cbc_encrypt_pkcs7_impl(key, key_len, iv, in, in_len, out, out_cap);
}

WASM_EXPORT int aead_aes_cbc_decrypt_pkcs7(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv,
    const BYTE *in, uint32_t in_len,
    BYTE *out, uint32_t out_cap
) {
    return aes_cbc_decrypt_pkcs7_impl(key, key_len, iv, in, in_len, out, out_cap);
}

WASM_EXPORT int aead_aes_ctr_crypt(
    const BYTE *key, uint32_t key_len,
    const BYTE *nonce_ctr,
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    return aes_ctr_crypt_impl(key, key_len, nonce_ctr, in, in_len, out);
}

WASM_EXPORT void aead_ghash_mul(const BYTE *x, const BYTE *y, BYTE *out) {
    if (x == NULL || y == NULL || out == NULL) {
        return;
    }
    ghash_mul(x, y, out);
}

WASM_EXPORT int aead_aes_gcm_seal(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv, uint32_t iv_len,
    const BYTE *aad, uint32_t aad_len,
    const BYTE *pt, uint32_t pt_len,
    BYTE *ct,
    BYTE *tag, uint32_t tag_len
) {
    return aes_gcm_seal_impl(key, key_len, iv, iv_len, aad, aad_len, pt, pt_len, ct, tag, tag_len);
}

WASM_EXPORT int aead_aes_gcm_open(
    const BYTE *key, uint32_t key_len,
    const BYTE *iv, uint32_t iv_len,
    const BYTE *aad, uint32_t aad_len,
    const BYTE *ct, uint32_t ct_len,
    const BYTE *tag, uint32_t tag_len,
    BYTE *pt
) {
    return aes_gcm_open_impl(key, key_len, iv, iv_len, aad, aad_len, ct, ct_len, tag, tag_len, pt);
}

WASM_EXPORT int aead_chacha20_block(
    const BYTE *key,
    DWORD counter,
    const BYTE *nonce,
    BYTE *out
) {
    if (key == NULL || nonce == NULL || out == NULL) {
        return AEAD_ERR_INVALID;
    }
    chacha20_block_impl(key, counter, nonce, out);
    return AEAD_OK;
}

WASM_EXPORT int aead_chacha20_xor(
    const BYTE *key,
    DWORD counter,
    const BYTE *nonce,
    const BYTE *in, uint32_t in_len,
    BYTE *out
) {
    return chacha20_xor_impl(key, counter, nonce, in, in_len, out);
}

WASM_EXPORT int aead_poly1305_mac(
    const BYTE *key,
    const BYTE *msg, uint32_t msg_len,
    BYTE *tag
) {
    if (key == NULL || tag == NULL || (msg_len > 0u && msg == NULL)) {
        return AEAD_ERR_INVALID;
    }
    poly1305_init(&g_poly_ctx, key);
    if (msg_len > 0u) {
        poly1305_update(&g_poly_ctx, msg, msg_len);
    }
    poly1305_finish(&g_poly_ctx, tag);
    return AEAD_OK;
}

WASM_EXPORT int aead_chacha20_poly1305_seal(
    const BYTE *key,
    const BYTE *nonce,
    const BYTE *aad, uint32_t aad_len,
    const BYTE *pt, uint32_t pt_len,
    BYTE *ct,
    BYTE *tag
) {
    return chacha20_poly1305_seal_impl(key, nonce, aad, aad_len, pt, pt_len, ct, tag);
}

WASM_EXPORT int aead_chacha20_poly1305_open(
    const BYTE *key,
    const BYTE *nonce,
    const BYTE *aad, uint32_t aad_len,
    const BYTE *ct, uint32_t ct_len,
    const BYTE *tag,
    BYTE *pt
) {
    return chacha20_poly1305_open_impl(key, nonce, aad, aad_len, ct, ct_len, tag, pt);
}

/* ==========================================================================
 * Exported ABI: scratch-buffer convenience wrappers
 * ========================================================================== */

WASM_EXPORT int aead_buf_aes_encrypt_block(uint32_t key_len) {
    return aead_aes_encrypt_block(g_key_buf, key_len, g_in_buf, g_out_buf);
}

WASM_EXPORT int aead_buf_aes_decrypt_block(uint32_t key_len) {
    return aead_aes_decrypt_block(g_key_buf, key_len, g_in_buf, g_out_buf);
}

WASM_EXPORT int aead_buf_aes_cbc_encrypt_pkcs7(uint32_t key_len, uint32_t in_len) {
    if (in_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return aes_cbc_encrypt_pkcs7_impl(
        g_key_buf, key_len, g_iv_buf, g_in_buf, in_len, g_out_buf, (uint32_t)sizeof(g_out_buf)
    );
}

WASM_EXPORT int aead_buf_aes_cbc_decrypt_pkcs7(uint32_t key_len, uint32_t in_len) {
    if (in_len > AEAD_DATA_CAP + AES_BLOCK_SIZE) {
        return AEAD_ERR_BAD_LEN;
    }
    return aes_cbc_decrypt_pkcs7_impl(
        g_key_buf, key_len, g_iv_buf, g_in_buf, in_len, g_out_buf, (uint32_t)sizeof(g_out_buf)
    );
}

WASM_EXPORT int aead_buf_aes_ctr_crypt(uint32_t key_len, uint32_t in_len) {
    if (in_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return aes_ctr_crypt_impl(g_key_buf, key_len, g_iv_buf, g_in_buf, in_len, g_out_buf);
}

WASM_EXPORT int aead_buf_aes_gcm_seal(
    uint32_t key_len, uint32_t iv_len, uint32_t aad_len, uint32_t pt_len, uint32_t tag_len
) {
    if (iv_len > AEAD_IV_CAP || aad_len > AEAD_AAD_CAP || pt_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return aes_gcm_seal_impl(
        g_key_buf, key_len, g_iv_buf, iv_len, g_aad_buf, aad_len,
        g_in_buf, pt_len, g_out_buf, g_tag_buf, tag_len
    );
}

WASM_EXPORT int aead_buf_aes_gcm_open(
    uint32_t key_len, uint32_t iv_len, uint32_t aad_len, uint32_t ct_len, uint32_t tag_len
) {
    if (iv_len > AEAD_IV_CAP || aad_len > AEAD_AAD_CAP || ct_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return aes_gcm_open_impl(
        g_key_buf, key_len, g_iv_buf, iv_len, g_aad_buf, aad_len,
        g_in_buf, ct_len, g_tag_buf, tag_len, g_out_buf
    );
}

WASM_EXPORT int aead_buf_chacha20_xor(DWORD counter, uint32_t in_len) {
    if (in_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return chacha20_xor_impl(g_key_buf, counter, g_iv_buf, g_in_buf, in_len, g_out_buf);
}

WASM_EXPORT int aead_buf_poly1305_mac(uint32_t msg_len) {
    if (msg_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return aead_poly1305_mac(g_key_buf, g_in_buf, msg_len, g_tag_buf);
}

WASM_EXPORT int aead_buf_chacha20_poly1305_seal(uint32_t aad_len, uint32_t pt_len) {
    if (aad_len > AEAD_AAD_CAP || pt_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return chacha20_poly1305_seal_impl(
        g_key_buf, g_iv_buf, g_aad_buf, aad_len, g_in_buf, pt_len, g_out_buf, g_tag_buf
    );
}

WASM_EXPORT int aead_buf_chacha20_poly1305_open(uint32_t aad_len, uint32_t ct_len) {
    if (aad_len > AEAD_AAD_CAP || ct_len > AEAD_DATA_CAP) {
        return AEAD_ERR_BAD_LEN;
    }
    return chacha20_poly1305_open_impl(
        g_key_buf, g_iv_buf, g_aad_buf, aad_len, g_in_buf, ct_len, g_tag_buf, g_out_buf
    );
}
