/*
 * Modern Windows bcryptprimitives.dll core cryptographic primitives ported to
 * standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - FIPS 197 (Advanced Encryption Standard):
 *     AES-128, AES-192, and AES-256 key expansion, Cipher, InvCipher,
 *     plus CBC and CTR modes.
 *   - NIST SP 800-38D (Galois/Counter Mode and GMAC):
 *     128-bit GHASH multiplication over GF(2^128) and AES-GCM authenticated
 *     encryption and decryption with constant-time tag verification.
 *   - RFC 8439 (ChaCha20 and Poly1305 for IETF Protocols):
 *     ChaCha20 20-round quarter-round block function, stream cipher, and
 *     Windows ProcessPrng CSPRNG backed by ChaCha20.
 *   - FIPS 180-4 (Secure Hash Standard):
 *     SHA-256 and SHA-512 streaming and one-shot message digests.
 *   - RFC 2104 (HMAC: Keyed-Hashing for Message Authentication):
 *     HMAC-SHA256 and HMAC-SHA512 streaming and one-shot MACs.
 *   - Windows bcryptprimitives.dll / ntstatus.h contract:
 *     ProcessPrng(BYTE *pbData, DWORD cbData), STATUS_SUCCESS,
 *     STATUS_INVALID_PARAMETER, STATUS_NO_MEMORY, STATUS_AUTH_TAG_MISMATCH.
 *
 * Notes on standalone behavior:
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 *   - All 8-bit parameters exported to JS use BYTE (uint8_t).
 *   - Constant-time tag comparison is used for AES-GCM decryption.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef int32_t  NTSTATUS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (ntstatus.h) ---- */

#define STATUS_SUCCESS            ((NTSTATUS)0x00000000)
#define STATUS_INVALID_PARAMETER  ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY          ((NTSTATUS)0xC0000017)
#define STATUS_INVALID_HANDLE     ((NTSTATUS)0xC0000008)
#define STATUS_AUTH_TAG_MISMATCH  ((NTSTATUS)0xC000A002)
#define STATUS_BUFFER_TOO_SMALL   ((NTSTATUS)0xC0000023)

/* ---- Pool limits ---- */

#define BCP_MAX_AES_CTXS     16u
#define BCP_MAX_GCM_CTXS     16u
#define BCP_MAX_SHA256_CTXS  16u
#define BCP_MAX_SHA512_CTXS  16u
#define BCP_MAX_HMAC256_CTXS 16u
#define BCP_MAX_HMAC512_CTXS 16u
#define BCP_SCRATCH_SIZE     16384u

/* ---- Freestanding memory and endian helpers ---- */

INTERNAL void bcp_memcpy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = src[i];
    }
}

INTERNAL void bcp_memset(BYTE *dst, BYTE val, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = val;
    }
}

INTERNAL void bcp_memzero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL DWORD bcp_ct_memeq(const BYTE *a, const BYTE *b, DWORD len) {
    BYTE diff = 0u;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        diff = (BYTE)(diff | (BYTE)(a[i] ^ b[i]));
    }
    return diff == 0u ? 1u : 0u;
}

INTERNAL DWORD bcp_load32_le(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void bcp_store32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD bcp_load32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           ((DWORD)p[3]);
}

INTERNAL void bcp_store32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL uint64_t bcp_load64_be(const BYTE *p) {
    return ((uint64_t)p[0] << 56) |
           ((uint64_t)p[1] << 48) |
           ((uint64_t)p[2] << 40) |
           ((uint64_t)p[3] << 32) |
           ((uint64_t)p[4] << 24) |
           ((uint64_t)p[5] << 16) |
           ((uint64_t)p[6] << 8) |
           ((uint64_t)p[7]);
}

INTERNAL void bcp_store64_be(BYTE *p, uint64_t v) {
    p[0] = (BYTE)((v >> 56) & 0xFFu);
    p[1] = (BYTE)((v >> 48) & 0xFFu);
    p[2] = (BYTE)((v >> 40) & 0xFFu);
    p[3] = (BYTE)((v >> 32) & 0xFFu);
    p[4] = (BYTE)((v >> 24) & 0xFFu);
    p[5] = (BYTE)((v >> 16) & 0xFFu);
    p[6] = (BYTE)((v >> 8) & 0xFFu);
    p[7] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD bcp_rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32u - n));
}

INTERNAL DWORD bcp_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL uint64_t bcp_rotr64(uint64_t x, DWORD n) {
    return (x >> n) | (x << (64u - n));
}

/* ---- FIPS 197 AES-128 / AES-192 / AES-256 ---- */

static const BYTE AES_SBOX[256] = {
    0x63u, 0x7cu, 0x77u, 0x7bu, 0xf2u, 0x6bu, 0x6fu, 0xc5u,
    0x30u, 0x01u, 0x67u, 0x2bu, 0xfeu, 0xd7u, 0xabu, 0x76u,
    0xcau, 0x82u, 0xc9u, 0x7du, 0xfau, 0x59u, 0x47u, 0xf0u,
    0xadu, 0xd4u, 0xa2u, 0xafu, 0x9cu, 0xa4u, 0x72u, 0xc0u,
    0xb7u, 0xfdu, 0x93u, 0x26u, 0x36u, 0x3fu, 0xf7u, 0xccu,
    0x34u, 0xa5u, 0xe5u, 0xf1u, 0x71u, 0xd8u, 0x31u, 0x15u,
    0x04u, 0xc7u, 0x23u, 0xc3u, 0x18u, 0x96u, 0x05u, 0x9au,
    0x07u, 0x12u, 0x80u, 0xe2u, 0xebu, 0x27u, 0xb2u, 0x75u,
    0x09u, 0x83u, 0x2cu, 0x1au, 0x1bu, 0x6eu, 0x5au, 0xa0u,
    0x52u, 0x3bu, 0xd6u, 0xb3u, 0x29u, 0xe3u, 0x2fu, 0x84u,
    0x53u, 0xd1u, 0x00u, 0xedu, 0x20u, 0xfcu, 0xb1u, 0x5bu,
    0x6au, 0xcbu, 0xbeu, 0x39u, 0x4au, 0x4cu, 0x58u, 0xcfu,
    0xd0u, 0xefu, 0xaau, 0xfbu, 0x43u, 0x4du, 0x33u, 0x85u,
    0x45u, 0xf9u, 0x02u, 0x7fu, 0x50u, 0x3cu, 0x9fu, 0xa8u,
    0x51u, 0xa3u, 0x40u, 0x8fu, 0x92u, 0x9du, 0x38u, 0xf5u,
    0xbcu, 0xb6u, 0xdau, 0x21u, 0x10u, 0xffu, 0xf3u, 0xd2u,
    0xcdu, 0x0cu, 0x13u, 0xecu, 0x5fu, 0x97u, 0x44u, 0x17u,
    0xc4u, 0xa7u, 0x7eu, 0x3du, 0x64u, 0x5du, 0x19u, 0x73u,
    0x60u, 0x81u, 0x4fu, 0xdcu, 0x22u, 0x2au, 0x90u, 0x88u,
    0x46u, 0xeeu, 0xb8u, 0x14u, 0xdeu, 0x5eu, 0x0bu, 0xdbu,
    0xe0u, 0x32u, 0x3au, 0x0au, 0x49u, 0x06u, 0x24u, 0x5cu,
    0xc2u, 0xd3u, 0xacu, 0x62u, 0x91u, 0x95u, 0xe4u, 0x79u,
    0xe7u, 0xc8u, 0x37u, 0x6du, 0x8du, 0xd5u, 0x4eu, 0xa9u,
    0x6cu, 0x56u, 0xf4u, 0xeau, 0x65u, 0x7au, 0xaeu, 0x08u,
    0xbau, 0x78u, 0x25u, 0x2eu, 0x1cu, 0xa6u, 0xb4u, 0xc6u,
    0xe8u, 0xddu, 0x74u, 0x1fu, 0x4bu, 0xbdu, 0x8bu, 0x8au,
    0x70u, 0x3eu, 0xb5u, 0x66u, 0x48u, 0x03u, 0xf6u, 0x0eu,
    0x61u, 0x35u, 0x57u, 0xb9u, 0x86u, 0xc1u, 0x1du, 0x9eu,
    0xe1u, 0xf8u, 0x98u, 0x11u, 0x69u, 0xd9u, 0x8eu, 0x94u,
    0x9bu, 0x1eu, 0x87u, 0xe9u, 0xceu, 0x55u, 0x28u, 0xdfu,
    0x8cu, 0xa1u, 0x89u, 0x0du, 0xbfu, 0xe6u, 0x42u, 0x68u,
    0x41u, 0x99u, 0x2du, 0x0fu, 0xb0u, 0x54u, 0xbbu, 0x16u
};

static const BYTE AES_INV_SBOX[256] = {
    0x52u, 0x09u, 0x6au, 0xd5u, 0x30u, 0x36u, 0xa5u, 0x38u,
    0xbfu, 0x40u, 0xa3u, 0x9eu, 0x81u, 0xf3u, 0xd7u, 0xfbu,
    0x7cu, 0xe3u, 0x39u, 0x82u, 0x9bu, 0x2fu, 0xffu, 0x87u,
    0x34u, 0x8eu, 0x43u, 0x44u, 0xc4u, 0xdeu, 0xe9u, 0xcbu,
    0x54u, 0x7bu, 0x94u, 0x32u, 0xa6u, 0xc2u, 0x23u, 0x3du,
    0xeeu, 0x4cu, 0x95u, 0x0bu, 0x42u, 0xfau, 0xc3u, 0x4eu,
    0x08u, 0x2eu, 0xa1u, 0x66u, 0x28u, 0xd9u, 0x24u, 0xb2u,
    0x76u, 0x5bu, 0xa2u, 0x49u, 0x6du, 0x8bu, 0xd1u, 0x25u,
    0x72u, 0xf8u, 0xf6u, 0x64u, 0x86u, 0x68u, 0x98u, 0x16u,
    0xd4u, 0xa4u, 0x5cu, 0xccu, 0x5du, 0x65u, 0xb6u, 0x92u,
    0x6cu, 0x70u, 0x48u, 0x50u, 0xfdu, 0xedu, 0xb9u, 0xdau,
    0x5eu, 0x15u, 0x46u, 0x57u, 0xa7u, 0x8du, 0x9du, 0x84u,
    0x90u, 0xd8u, 0xabu, 0x00u, 0x8cu, 0xbcu, 0xd3u, 0x0au,
    0xf7u, 0xe4u, 0x58u, 0x05u, 0xb8u, 0xb3u, 0x45u, 0x06u,
    0xd0u, 0x2cu, 0x1eu, 0x8fu, 0xcau, 0x3fu, 0x0fu, 0x02u,
    0xc1u, 0xafu, 0xbdu, 0x03u, 0x01u, 0x13u, 0x8au, 0x6bu,
    0x3au, 0x91u, 0x11u, 0x41u, 0x4fu, 0x67u, 0xdcu, 0xeau,
    0x97u, 0xf2u, 0xcfu, 0xceu, 0xf0u, 0xb4u, 0xe6u, 0x73u,
    0x96u, 0xacu, 0x74u, 0x22u, 0xe7u, 0xadu, 0x35u, 0x85u,
    0xe2u, 0xf9u, 0x37u, 0xe8u, 0x1cu, 0x75u, 0xdfu, 0x6eu,
    0x47u, 0xf1u, 0x1au, 0x71u, 0x1du, 0x29u, 0xc5u, 0x89u,
    0x6fu, 0xb7u, 0x62u, 0x0eu, 0xaau, 0x18u, 0xbeu, 0x1bu,
    0xfcu, 0x56u, 0x3eu, 0x4bu, 0xc6u, 0xd2u, 0x79u, 0x20u,
    0x9au, 0xdbu, 0xc0u, 0xfeu, 0x78u, 0xcdu, 0x5au, 0xf4u,
    0x1fu, 0xddu, 0xa8u, 0x33u, 0x88u, 0x07u, 0xc7u, 0x31u,
    0xb1u, 0x12u, 0x10u, 0x59u, 0x27u, 0x80u, 0xecu, 0x5fu,
    0x60u, 0x51u, 0x7fu, 0xa9u, 0x19u, 0xb5u, 0x4au, 0x0du,
    0x2du, 0xe5u, 0x7au, 0x9fu, 0x93u, 0xc9u, 0x9cu, 0xefu,
    0xa0u, 0xe0u, 0x3bu, 0x4du, 0xaeu, 0x2au, 0xf5u, 0xb0u,
    0xc8u, 0xebu, 0xbbu, 0x3cu, 0x83u, 0x53u, 0x99u, 0x61u,
    0x17u, 0x2bu, 0x04u, 0x7eu, 0xbau, 0x77u, 0xd6u, 0x26u,
    0xe1u, 0x69u, 0x14u, 0x63u, 0x55u, 0x21u, 0x0cu, 0x7du
};

static const BYTE AES_RCON[11] = {
    0x00u, 0x01u, 0x02u, 0x04u, 0x08u, 0x10u, 0x20u, 0x40u, 0x80u, 0x1bu, 0x36u
};

typedef struct BCP_AES_CTX {
    DWORD in_use;
    DWORD rounds;       /* 10, 12, or 14 */
    BYTE  rk[240];      /* up to 15 round keys * 16 bytes */
} BCP_AES_CTX;

typedef struct BCP_GCM_CTX {
    DWORD in_use;
    BCP_AES_CTX aes;
    BYTE  h[16];        /* GHASH subkey H = E_K(0^128) */
} BCP_GCM_CTX;

INTERNAL BYTE aes_xtime(BYTE x) {
    return (BYTE)(((DWORD)x << 1) ^ (((x >> 7) & 1u) * 0x1bu));
}

INTERNAL BYTE aes_gmul(BYTE a, BYTE b) {
    BYTE p = 0u;
    DWORD i;
    for (i = 0u; i < 8u; ++i) {
        if ((b & 1u) != 0u) {
            p = (BYTE)(p ^ a);
        }
        a = aes_xtime(a);
        b = (BYTE)(b >> 1);
    }
    return p;
}

INTERNAL NTSTATUS aes_expand_key(BCP_AES_CTX *ctx, const BYTE *key, DWORD key_len) {
    DWORD nk;
    DWORD nr;
    DWORD total_words;
    DWORD i;
    BYTE tmp[4];

    if (!ctx || !key) {
        return STATUS_INVALID_PARAMETER;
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
        return STATUS_INVALID_PARAMETER;
    }

    ctx->rounds = nr;
    bcp_memcpy(ctx->rk, key, key_len);
    total_words = 4u * (nr + 1u);

    for (i = nk; i < total_words; ++i) {
        DWORD prev = (i - 1u) * 4u;
        DWORD back = (i - nk) * 4u;
        DWORD dst  = i * 4u;

        tmp[0] = ctx->rk[prev + 0u];
        tmp[1] = ctx->rk[prev + 1u];
        tmp[2] = ctx->rk[prev + 2u];
        tmp[3] = ctx->rk[prev + 3u];

        if ((i % nk) == 0u) {
            BYTE t = tmp[0];
            tmp[0] = (BYTE)(AES_SBOX[tmp[1]] ^ AES_RCON[i / nk]);
            tmp[1] = AES_SBOX[tmp[2]];
            tmp[2] = AES_SBOX[tmp[3]];
            tmp[3] = AES_SBOX[t];
        } else if (nk > 6u && (i % nk) == 4u) {
            tmp[0] = AES_SBOX[tmp[0]];
            tmp[1] = AES_SBOX[tmp[1]];
            tmp[2] = AES_SBOX[tmp[2]];
            tmp[3] = AES_SBOX[tmp[3]];
        }

        ctx->rk[dst + 0u] = (BYTE)(ctx->rk[back + 0u] ^ tmp[0]);
        ctx->rk[dst + 1u] = (BYTE)(ctx->rk[back + 1u] ^ tmp[1]);
        ctx->rk[dst + 2u] = (BYTE)(ctx->rk[back + 2u] ^ tmp[2]);
        ctx->rk[dst + 3u] = (BYTE)(ctx->rk[back + 3u] ^ tmp[3]);
    }
    return STATUS_SUCCESS;
}

INTERNAL void aes_add_round_key(BYTE s[16], const BYTE *rk) {
    DWORD i;
    for (i = 0u; i < 16u; ++i) {
        s[i] = (BYTE)(s[i] ^ rk[i]);
    }
}

INTERNAL void aes_sub_bytes(BYTE s[16]) {
    DWORD i;
    for (i = 0u; i < 16u; ++i) {
        s[i] = AES_SBOX[s[i]];
    }
}

INTERNAL void aes_inv_sub_bytes(BYTE s[16]) {
    DWORD i;
    for (i = 0u; i < 16u; ++i) {
        s[i] = AES_INV_SBOX[s[i]];
    }
}

INTERNAL void aes_shift_rows(BYTE s[16]) {
    BYTE t;
    /* row 1: left by 1 */
    t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
    /* row 2: left by 2 */
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    /* row 3: left by 3 (right by 1) */
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
}

INTERNAL void aes_inv_shift_rows(BYTE s[16]) {
    BYTE t;
    /* row 1: right by 1 */
    t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    /* row 2: right by 2 */
    t = s[2]; s[2] = s[10]; s[10] = t;
    t = s[6]; s[6] = s[14]; s[14] = t;
    /* row 3: right by 3 (left by 1) */
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
}

INTERNAL void aes_mix_columns(BYTE s[16]) {
    DWORD c;
    for (c = 0u; c < 4u; ++c) {
        BYTE *col = &s[c * 4u];
        BYTE a0 = col[0], a1 = col[1], a2 = col[2], a3 = col[3];
        BYTE t  = (BYTE)(a0 ^ a1 ^ a2 ^ a3);
        col[0] = (BYTE)(a0 ^ t ^ aes_xtime((BYTE)(a0 ^ a1)));
        col[1] = (BYTE)(a1 ^ t ^ aes_xtime((BYTE)(a1 ^ a2)));
        col[2] = (BYTE)(a2 ^ t ^ aes_xtime((BYTE)(a2 ^ a3)));
        col[3] = (BYTE)(a3 ^ t ^ aes_xtime((BYTE)(a3 ^ a0)));
    }
}

INTERNAL void aes_inv_mix_columns(BYTE s[16]) {
    DWORD c;
    for (c = 0u; c < 4u; ++c) {
        BYTE *col = &s[c * 4u];
        BYTE a0 = col[0], a1 = col[1], a2 = col[2], a3 = col[3];
        col[0] = (BYTE)(aes_gmul(a0, 0x0eu) ^ aes_gmul(a1, 0x0bu) ^ aes_gmul(a2, 0x0du) ^ aes_gmul(a3, 0x09u));
        col[1] = (BYTE)(aes_gmul(a0, 0x09u) ^ aes_gmul(a1, 0x0eu) ^ aes_gmul(a2, 0x0bu) ^ aes_gmul(a3, 0x0du));
        col[2] = (BYTE)(aes_gmul(a0, 0x0du) ^ aes_gmul(a1, 0x09u) ^ aes_gmul(a2, 0x0eu) ^ aes_gmul(a3, 0x0bu));
        col[3] = (BYTE)(aes_gmul(a0, 0x0bu) ^ aes_gmul(a1, 0x0du) ^ aes_gmul(a2, 0x09u) ^ aes_gmul(a3, 0x0eu));
    }
}

INTERNAL void aes_encrypt_block(const BCP_AES_CTX *ctx, const BYTE in[16], BYTE out[16]) {
    BYTE s[16];
    DWORD r;
    bcp_memcpy(s, in, 16u);
    aes_add_round_key(s, &ctx->rk[0]);
    for (r = 1u; r < ctx->rounds; ++r) {
        aes_sub_bytes(s);
        aes_shift_rows(s);
        aes_mix_columns(s);
        aes_add_round_key(s, &ctx->rk[r * 16u]);
    }
    aes_sub_bytes(s);
    aes_shift_rows(s);
    aes_add_round_key(s, &ctx->rk[ctx->rounds * 16u]);
    bcp_memcpy(out, s, 16u);
}

INTERNAL void aes_decrypt_block(const BCP_AES_CTX *ctx, const BYTE in[16], BYTE out[16]) {
    BYTE s[16];
    DWORD r;
    bcp_memcpy(s, in, 16u);
    aes_add_round_key(s, &ctx->rk[ctx->rounds * 16u]);
    for (r = ctx->rounds - 1u; r >= 1u; --r) {
        aes_inv_shift_rows(s);
        aes_inv_sub_bytes(s);
        aes_add_round_key(s, &ctx->rk[r * 16u]);
        aes_inv_mix_columns(s);
    }
    aes_inv_shift_rows(s);
    aes_inv_sub_bytes(s);
    aes_add_round_key(s, &ctx->rk[0]);
    bcp_memcpy(out, s, 16u);
}

/* ---- NIST SP 800-38D GHASH & AES-GCM ---- */

INTERNAL void ghash_mul(BYTE z[16], const BYTE x[16], const BYTE y[16]) {
    BYTE v[16];
    DWORD i;
    DWORD j;

    bcp_memset(z, 0u, 16u);
    bcp_memcpy(v, y, 16u);

    for (i = 0u; i < 128u; ++i) {
        BYTE xbit = (BYTE)((x[i >> 3] >> (7u - (i & 7u))) & 1u);
        if (xbit != 0u) {
            for (j = 0u; j < 16u; ++j) {
                z[j] = (BYTE)(z[j] ^ v[j]);
            }
        }
        BYTE lsb = (BYTE)(v[15] & 1u);
        for (j = 15u; j > 0u; --j) {
            v[j] = (BYTE)((v[j] >> 1) | ((v[j - 1u] & 1u) << 7));
        }
        v[0] = (BYTE)(v[0] >> 1);
        if (lsb != 0u) {
            v[0] = (BYTE)(v[0] ^ 0xe1u);
        }
    }
}

INTERNAL void ghash_update(const BYTE h[16], BYTE y[16], const BYTE *data, DWORD len) {
    BYTE tmp[16];
    DWORD off = 0u;
    DWORD i;

    while (off + 16u <= len) {
        for (i = 0u; i < 16u; ++i) {
            y[i] = (BYTE)(y[i] ^ data[off + i]);
        }
        ghash_mul(tmp, y, h);
        bcp_memcpy(y, tmp, 16u);
        off += 16u;
    }
    if (off < len) {
        DWORD rem = len - off;
        for (i = 0u; i < rem; ++i) {
            y[i] = (BYTE)(y[i] ^ data[off + i]);
        }
        ghash_mul(tmp, y, h);
        bcp_memcpy(y, tmp, 16u);
    }
}

INTERNAL void gcm_inc32(BYTE ctr[16]) {
    DWORD v = bcp_load32_be(&ctr[12]);
    bcp_store32_be(&ctr[12], v + 1u);
}

INTERNAL void gcm_gctr(const BCP_AES_CTX *aes, const BYTE icb[16], const BYTE *in, BYTE *out, DWORD len) {
    BYTE cb[16];
    BYTE enc[16];
    DWORD off = 0u;
    DWORD i;

    bcp_memcpy(cb, icb, 16u);
    while (off < len) {
        DWORD chunk = (len - off) < 16u ? (len - off) : 16u;
        aes_encrypt_block(aes, cb, enc);
        for (i = 0u; i < chunk; ++i) {
            out[off + i] = (BYTE)(in[off + i] ^ enc[i]);
        }
        gcm_inc32(cb);
        off += chunk;
    }
}

INTERNAL void gcm_compute_j0(const BCP_GCM_CTX *ctx, const BYTE *iv, DWORD iv_len, BYTE j0[16]) {
    if (iv_len == 12u) {
        bcp_memcpy(j0, iv, 12u);
        j0[12] = 0u;
        j0[13] = 0u;
        j0[14] = 0u;
        j0[15] = 1u;
    } else {
        BYTE len_block[16];
        bcp_memset(j0, 0u, 16u);
        ghash_update(ctx->h, j0, iv, iv_len);
        bcp_memset(len_block, 0u, 16u);
        bcp_store64_be(&len_block[8], (uint64_t)iv_len * 8u);
        ghash_update(ctx->h, j0, len_block, 16u);
    }
}

INTERNAL void gcm_compute_tag(const BCP_GCM_CTX *ctx, const BYTE j0[16],
                              const BYTE *aad, DWORD aad_len,
                              const BYTE *ct, DWORD ct_len,
                              BYTE tag_out[16]) {
    BYTE s[16];
    BYTE len_block[16];
    bcp_memset(s, 0u, 16u);
    if (aad_len > 0u) {
        ghash_update(ctx->h, s, aad, aad_len);
    }
    if (ct_len > 0u) {
        ghash_update(ctx->h, s, ct, ct_len);
    }
    bcp_store64_be(&len_block[0], (uint64_t)aad_len * 8u);
    bcp_store64_be(&len_block[8], (uint64_t)ct_len * 8u);
    ghash_update(ctx->h, s, len_block, 16u);
    gcm_gctr(&ctx->aes, j0, s, tag_out, 16u);
}

/* ---- RFC 8439 ChaCha20 & ProcessPrng ---- */

INTERNAL void chacha20_qr(DWORD *a, DWORD *b, DWORD *c, DWORD *d) {
    *a += *b; *d ^= *a; *d = bcp_rotl32(*d, 16u);
    *c += *d; *b ^= *c; *b = bcp_rotl32(*b, 12u);
    *a += *b; *d ^= *a; *d = bcp_rotl32(*d, 8u);
    *c += *d; *b ^= *c; *b = bcp_rotl32(*b, 7u);
}

INTERNAL void chacha20_block(const BYTE key[32], DWORD counter, const BYTE nonce[12], BYTE out[64]) {
    DWORD state[16];
    DWORD x[16];
    DWORD i;

    /* "expand 32-byte k" */
    state[0]  = 0x61707865u;
    state[1]  = 0x3320646eu;
    state[2]  = 0x79622d32u;
    state[3]  = 0x6b206574u;
    for (i = 0u; i < 8u; ++i) {
        state[4u + i] = bcp_load32_le(&key[i * 4u]);
    }
    state[12] = counter;
    state[13] = bcp_load32_le(&nonce[0]);
    state[14] = bcp_load32_le(&nonce[4]);
    state[15] = bcp_load32_le(&nonce[8]);

    for (i = 0u; i < 16u; ++i) {
        x[i] = state[i];
    }
    for (i = 0u; i < 10u; ++i) {
        /* column rounds */
        chacha20_qr(&x[0], &x[4], &x[8],  &x[12]);
        chacha20_qr(&x[1], &x[5], &x[9],  &x[13]);
        chacha20_qr(&x[2], &x[6], &x[10], &x[14]);
        chacha20_qr(&x[3], &x[7], &x[11], &x[15]);
        /* diagonal rounds */
        chacha20_qr(&x[0], &x[5], &x[10], &x[15]);
        chacha20_qr(&x[1], &x[6], &x[11], &x[12]);
        chacha20_qr(&x[2], &x[7], &x[8],  &x[13]);
        chacha20_qr(&x[3], &x[4], &x[9],  &x[14]);
    }
    for (i = 0u; i < 16u; ++i) {
        bcp_store32_le(&out[i * 4u], x[i] + state[i]);
    }
}

/* ---- FIPS 180-4 SHA-256 ---- */

static const DWORD SHA256_K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
    0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
    0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
    0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
    0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
    0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
    0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
    0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

typedef struct BCP_SHA256_CTX {
    DWORD in_use;
    DWORD state[8];
    uint64_t total_len;
    DWORD buf_len;
    BYTE  buf[64];
} BCP_SHA256_CTX;

INTERNAL void sha256_transform(DWORD state[8], const BYTE block[64]) {
    DWORD w[64];
    DWORD a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0u; i < 16u; ++i) {
        w[i] = bcp_load32_be(&block[i * 4u]);
    }
    for (i = 16u; i < 64u; ++i) {
        DWORD s0 = bcp_rotr32(w[i - 15u], 7u) ^ bcp_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        DWORD s1 = bcp_rotr32(w[i - 2u], 17u) ^ bcp_rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    a = state[0]; b = state[1]; c = state[2]; d = state[3];
    e = state[4]; f = state[5]; g = state[6]; h = state[7];

    for (i = 0u; i < 64u; ++i) {
        DWORD S1 = bcp_rotr32(e, 6u) ^ bcp_rotr32(e, 11u) ^ bcp_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + SHA256_K[i] + w[i];
        DWORD S0 = bcp_rotr32(a, 2u) ^ bcp_rotr32(a, 13u) ^ bcp_rotr32(a, 22u);
        DWORD maj = (a & b) ^ (a & c) ^ (b & c);
        DWORD temp2 = S0 + maj;

        h = g; g = f; f = e; e = d + temp1;
        d = c; c = b; b = a; a = temp1 + temp2;
    }

    state[0] += a; state[1] += b; state[2] += c; state[3] += d;
    state[4] += e; state[5] += f; state[6] += g; state[7] += h;
}

INTERNAL void sha256_init_ctx(BCP_SHA256_CTX *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->total_len = 0u;
    ctx->buf_len = 0u;
}

INTERNAL void sha256_update_ctx(BCP_SHA256_CTX *ctx, const BYTE *data, DWORD len) {
    DWORD off = 0u;
    ctx->total_len += (uint64_t)len;

    if (ctx->buf_len > 0u) {
        DWORD take = 64u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        bcp_memcpy(&ctx->buf[ctx->buf_len], data, take);
        ctx->buf_len += take;
        off += take;
        if (ctx->buf_len == 64u) {
            sha256_transform(ctx->state, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
    while (off + 64u <= len) {
        sha256_transform(ctx->state, &data[off]);
        off += 64u;
    }
    if (off < len) {
        DWORD rem = len - off;
        bcp_memcpy(ctx->buf, &data[off], rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void sha256_final_ctx(BCP_SHA256_CTX *ctx, BYTE out[32]) {
    uint64_t bits = ctx->total_len * 8u;
    DWORD i;

    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        bcp_memset(&ctx->buf[ctx->buf_len], 0u, 64u - ctx->buf_len);
        sha256_transform(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    bcp_memset(&ctx->buf[ctx->buf_len], 0u, 56u - ctx->buf_len);
    bcp_store64_be(&ctx->buf[56], bits);
    sha256_transform(ctx->state, ctx->buf);

    for (i = 0u; i < 8u; ++i) {
        bcp_store32_be(&out[i * 4u], ctx->state[i]);
    }
}

INTERNAL void sha256_oneshot(const BYTE *data, DWORD len, BYTE out[32]) {
    BCP_SHA256_CTX ctx;
    sha256_init_ctx(&ctx);
    if (len > 0u) {
        sha256_update_ctx(&ctx, data, len);
    }
    sha256_final_ctx(&ctx, out);
}

/* ---- FIPS 180-4 SHA-512 ---- */

static const uint64_t SHA512_K[80] = {
    0x428a2f98d728ae22ULL, 0x7137449123ef65cdULL, 0xb5c0fbcfec4d3b2fULL, 0xe9b5dba58189dbbcULL,
    0x3956c25bf348b538ULL, 0x59f111f1b605d019ULL, 0x923f82a4af194f9bULL, 0xab1c5ed5da6d8118ULL,
    0xd807aa98a3030242ULL, 0x12835b0145706fbeULL, 0x243185be4ee4b28cULL, 0x550c7dc3d5ffb4e2ULL,
    0x72be5d74f27b896fULL, 0x80deb1fe3b1696b1ULL, 0x9bdc06a725c71235ULL, 0xc19bf174cf692694ULL,
    0xe49b69c19ef14ad2ULL, 0xefbe4786384f25e3ULL, 0x0fc19dc68b8cd5b5ULL, 0x240ca1cc77ac9c65ULL,
    0x2de92c6f592b0275ULL, 0x4a7484aa6ea6e483ULL, 0x5cb0a9dcbd41fbd4ULL, 0x76f988da831153b5ULL,
    0x983e5152ee66dfabULL, 0xa831c66d2db43210ULL, 0xb00327c898fb213fULL, 0xbf597fc7beef0ee4ULL,
    0xc6e00bf33da88fc2ULL, 0xd5a79147930aa725ULL, 0x06ca6351e003826fULL, 0x142929670a0e6e70ULL,
    0x27b70a8546d22ffcULL, 0x2e1b21385c26c926ULL, 0x4d2c6dfc5ac42aedULL, 0x53380d139d95b3dfULL,
    0x650a73548baf63deULL, 0x766a0abb3c77b2a8ULL, 0x81c2c92e47edaee6ULL, 0x92722c851482353bULL,
    0xa2bfe8a14cf10364ULL, 0xa81a664bbc423001ULL, 0xc24b8b70d0f89791ULL, 0xc76c51a30654be30ULL,
    0xd192e819d6ef5218ULL, 0xd69906245565a910ULL, 0xf40e35855771202aULL, 0x106aa07032bbd1b8ULL,
    0x19a4c116b8d2d0c8ULL, 0x1e376c085141ab53ULL, 0x2748774cdf8eeb99ULL, 0x34b0bcb5e19b48a8ULL,
    0x391c0cb3c5c95a63ULL, 0x4ed8aa4ae3418acbULL, 0x5b9cca4f7763e373ULL, 0x682e6ff3d6b2b8a3ULL,
    0x748f82ee5defb2fcULL, 0x78a5636f43172f60ULL, 0x84c87814a1f0ab72ULL, 0x8cc702081a6439ecULL,
    0x90befffa23631e28ULL, 0xa4506cebde82bde9ULL, 0xbef9a3f7b2c67915ULL, 0xc67178f2e372532bULL,
    0xca273eceea26619cULL, 0xd186b8c721c0c207ULL, 0xeada7dd6cde0eb1eULL, 0xf57d4f7fee6ed178ULL,
    0x06f067aa72176fbaULL, 0x0a637dc5a2c898a6ULL, 0x113f9804bef90daeULL, 0x1b710b35131c471bULL,
    0x28db77f523047d84ULL, 0x32caab7b40c72493ULL, 0x3c9ebe0a15c9bebcULL, 0x431d67c49c100d4cULL,
    0x4cc5d4becb3e42b6ULL, 0x597f299cfc657e2aULL, 0x5fcb6fab3ad6faecULL, 0x6c44198c4a475817ULL
};

typedef struct BCP_SHA512_CTX {
    DWORD in_use;
    uint64_t state[8];
    uint64_t total_lo;
    uint64_t total_hi;
    DWORD buf_len;
    BYTE  buf[128];
} BCP_SHA512_CTX;

INTERNAL void sha512_transform(uint64_t state[8], const BYTE block[128]) {
    uint64_t w[80];
    uint64_t a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0u; i < 16u; ++i) {
        w[i] = bcp_load64_be(&block[i * 8u]);
    }
    for (i = 16u; i < 80u; ++i) {
        uint64_t s0 = bcp_rotr64(w[i - 15u], 1u) ^ bcp_rotr64(w[i - 15u], 8u) ^ (w[i - 15u] >> 7);
        uint64_t s1 = bcp_rotr64(w[i - 2u], 19u) ^ bcp_rotr64(w[i - 2u], 61u) ^ (w[i - 2u] >> 6);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    a = state[0]; b = state[1]; c = state[2]; d = state[3];
    e = state[4]; f = state[5]; g = state[6]; h = state[7];

    for (i = 0u; i < 80u; ++i) {
        uint64_t S1 = bcp_rotr64(e, 14u) ^ bcp_rotr64(e, 18u) ^ bcp_rotr64(e, 41u);
        uint64_t ch = (e & f) ^ ((~e) & g);
        uint64_t temp1 = h + S1 + ch + SHA512_K[i] + w[i];
        uint64_t S0 = bcp_rotr64(a, 28u) ^ bcp_rotr64(a, 34u) ^ bcp_rotr64(a, 39u);
        uint64_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint64_t temp2 = S0 + maj;

        h = g; g = f; f = e; e = d + temp1;
        d = c; c = b; b = a; a = temp1 + temp2;
    }

    state[0] += a; state[1] += b; state[2] += c; state[3] += d;
    state[4] += e; state[5] += f; state[6] += g; state[7] += h;
}

INTERNAL void sha512_init_ctx(BCP_SHA512_CTX *ctx) {
    ctx->state[0] = 0x6a09e667f3bcc908ULL;
    ctx->state[1] = 0xbb67ae8584caa73bULL;
    ctx->state[2] = 0x3c6ef372fe94f82bULL;
    ctx->state[3] = 0xa54ff53a5f1d36f1ULL;
    ctx->state[4] = 0x510e527fade682d1ULL;
    ctx->state[5] = 0x9b05688c2b3e6c1fULL;
    ctx->state[6] = 0x1f83d9abfb41bd6bULL;
    ctx->state[7] = 0x5be0cd19137e2179ULL;
    ctx->total_lo = 0u;
    ctx->total_hi = 0u;
    ctx->buf_len = 0u;
}

INTERNAL void sha512_update_ctx(BCP_SHA512_CTX *ctx, const BYTE *data, DWORD len) {
    DWORD off = 0u;
    uint64_t prev = ctx->total_lo;
    ctx->total_lo += (uint64_t)len;
    if (ctx->total_lo < prev) {
        ctx->total_hi += 1u;
    }

    if (ctx->buf_len > 0u) {
        DWORD take = 128u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        bcp_memcpy(&ctx->buf[ctx->buf_len], data, take);
        ctx->buf_len += take;
        off += take;
        if (ctx->buf_len == 128u) {
            sha512_transform(ctx->state, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
    while (off + 128u <= len) {
        sha512_transform(ctx->state, &data[off]);
        off += 128u;
    }
    if (off < len) {
        DWORD rem = len - off;
        bcp_memcpy(ctx->buf, &data[off], rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void sha512_final_ctx(BCP_SHA512_CTX *ctx, BYTE out[64]) {
    uint64_t bits_lo = ctx->total_lo << 3;
    uint64_t bits_hi = (ctx->total_hi << 3) | (ctx->total_lo >> 61);
    DWORD i;

    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 112u) {
        bcp_memset(&ctx->buf[ctx->buf_len], 0u, 128u - ctx->buf_len);
        sha512_transform(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    bcp_memset(&ctx->buf[ctx->buf_len], 0u, 112u - ctx->buf_len);
    bcp_store64_be(&ctx->buf[112], bits_hi);
    bcp_store64_be(&ctx->buf[120], bits_lo);
    sha512_transform(ctx->state, ctx->buf);

    for (i = 0u; i < 8u; ++i) {
        bcp_store64_be(&out[i * 8u], ctx->state[i]);
    }
}

INTERNAL void sha512_oneshot(const BYTE *data, DWORD len, BYTE out[64]) {
    BCP_SHA512_CTX ctx;
    sha512_init_ctx(&ctx);
    if (len > 0u) {
        sha512_update_ctx(&ctx, data, len);
    }
    sha512_final_ctx(&ctx, out);
}

/* ---- RFC 2104 HMAC-SHA256 & HMAC-SHA512 ---- */

typedef struct BCP_HMAC256_CTX {
    DWORD in_use;
    BCP_SHA256_CTX inner;
    BYTE opad[64];
} BCP_HMAC256_CTX;

typedef struct BCP_HMAC512_CTX {
    DWORD in_use;
    BCP_SHA512_CTX inner;
    BYTE opad[128];
} BCP_HMAC512_CTX;

INTERNAL void hmac256_init_ctx(BCP_HMAC256_CTX *ctx, const BYTE *key, DWORD key_len) {
    BYTE kbuf[64];
    BYTE ipad[64];
    DWORD i;

    bcp_memset(kbuf, 0u, 64u);
    if (key_len > 64u) {
        sha256_oneshot(key, key_len, kbuf);
    } else if (key_len > 0u) {
        bcp_memcpy(kbuf, key, key_len);
    }
    for (i = 0u; i < 64u; ++i) {
        ipad[i] = (BYTE)(kbuf[i] ^ 0x36u);
        ctx->opad[i] = (BYTE)(kbuf[i] ^ 0x5cu);
    }
    sha256_init_ctx(&ctx->inner);
    sha256_update_ctx(&ctx->inner, ipad, 64u);
    bcp_memzero(kbuf, 64u);
    bcp_memzero(ipad, 64u);
}

INTERNAL void hmac256_final_ctx(BCP_HMAC256_CTX *ctx, BYTE out[32]) {
    BYTE inner_hash[32];
    BCP_SHA256_CTX outer;
    sha256_final_ctx(&ctx->inner, inner_hash);
    sha256_init_ctx(&outer);
    sha256_update_ctx(&outer, ctx->opad, 64u);
    sha256_update_ctx(&outer, inner_hash, 32u);
    sha256_final_ctx(&outer, out);
    bcp_memzero(inner_hash, 32u);
}

INTERNAL void hmac512_init_ctx(BCP_HMAC512_CTX *ctx, const BYTE *key, DWORD key_len) {
    BYTE kbuf[128];
    BYTE ipad[128];
    DWORD i;

    bcp_memset(kbuf, 0u, 128u);
    if (key_len > 128u) {
        sha512_oneshot(key, key_len, kbuf);
    } else if (key_len > 0u) {
        bcp_memcpy(kbuf, key, key_len);
    }
    for (i = 0u; i < 128u; ++i) {
        ipad[i] = (BYTE)(kbuf[i] ^ 0x36u);
        ctx->opad[i] = (BYTE)(kbuf[i] ^ 0x5cu);
    }
    sha512_init_ctx(&ctx->inner);
    sha512_update_ctx(&ctx->inner, ipad, 128u);
    bcp_memzero(kbuf, 128u);
    bcp_memzero(ipad, 128u);
}

INTERNAL void hmac512_final_ctx(BCP_HMAC512_CTX *ctx, BYTE out[64]) {
    BYTE inner_hash[64];
    BCP_SHA512_CTX outer;
    sha512_final_ctx(&ctx->inner, inner_hash);
    sha512_init_ctx(&outer);
    sha512_update_ctx(&outer, ctx->opad, 128u);
    sha512_update_ctx(&outer, inner_hash, 64u);
    sha512_final_ctx(&outer, out);
    bcp_memzero(inner_hash, 64u);
}

/* ---- Static pools & CSPRNG state ---- */

static BCP_AES_CTX     g_aes_pool[BCP_MAX_AES_CTXS];
static BCP_GCM_CTX     g_gcm_pool[BCP_MAX_GCM_CTXS];
static BCP_SHA256_CTX  g_sha256_pool[BCP_MAX_SHA256_CTXS];
static BCP_SHA512_CTX  g_sha512_pool[BCP_MAX_SHA512_CTXS];
static BCP_HMAC256_CTX g_hmac256_pool[BCP_MAX_HMAC256_CTXS];
static BCP_HMAC512_CTX g_hmac512_pool[BCP_MAX_HMAC512_CTXS];

static BYTE g_scratch[BCP_SCRATCH_SIZE];

static BYTE  g_prng_key[32];
static BYTE  g_prng_nonce[12];
static DWORD g_prng_counter = 1u;
static BYTE  g_prng_buf[64];
static DWORD g_prng_pos = 64u;
static DWORD g_prng_seeded = 0u;

INTERNAL void prng_ensure_seeded(void) {
    if (g_prng_seeded == 0u) {
        /* Deterministic default initial state until caller invokes bcp_prng_seed. */
        static const BYTE default_seed[32] = {
            0x42u, 0x43u, 0x50u, 0x30u, 0x76u, 0x69u, 0x62u, 0x65u,
            0x4fu, 0x53u, 0x2du, 0x43u, 0x53u, 0x50u, 0x52u, 0x4eu,
            0x47u, 0x2du, 0x69u, 0x6eu, 0x69u, 0x74u, 0x2du, 0x73u,
            0x65u, 0x65u, 0x64u, 0x2du, 0x30u, 0x30u, 0x30u, 0x31u
        };
        bcp_memcpy(g_prng_key, default_seed, 32u);
        bcp_memset(g_prng_nonce, 0u, 12u);
        g_prng_counter = 1u;
        g_prng_pos = 64u;
        g_prng_seeded = 1u;
    }
}

INTERNAL void prng_rekey(void) {
    BYTE next_block[64];
    chacha20_block(g_prng_key, g_prng_counter++, g_prng_nonce, next_block);
    bcp_memcpy(g_prng_key, next_block, 32u);
    bcp_memcpy(g_prng_nonce, &next_block[32], 12u);
    g_prng_counter = 1u;
    g_prng_pos = 64u;
    bcp_memzero(next_block, 64u);
}

/* ---- Exported utilities ---- */

WASM_EXPORT BYTE *bcp_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD bcp_get_scratch_size(void) {
    return BCP_SCRATCH_SIZE;
}

WASM_EXPORT void bcp_reset_all(void) {
    bcp_memzero((BYTE *)g_aes_pool, (DWORD)sizeof(g_aes_pool));
    bcp_memzero((BYTE *)g_gcm_pool, (DWORD)sizeof(g_gcm_pool));
    bcp_memzero((BYTE *)g_sha256_pool, (DWORD)sizeof(g_sha256_pool));
    bcp_memzero((BYTE *)g_sha512_pool, (DWORD)sizeof(g_sha512_pool));
    bcp_memzero((BYTE *)g_hmac256_pool, (DWORD)sizeof(g_hmac256_pool));
    bcp_memzero((BYTE *)g_hmac512_pool, (DWORD)sizeof(g_hmac512_pool));
    bcp_memzero(g_scratch, BCP_SCRATCH_SIZE);
    bcp_memzero(g_prng_key, 32u);
    bcp_memzero(g_prng_nonce, 12u);
    bcp_memzero(g_prng_buf, 64u);
    g_prng_counter = 1u;
    g_prng_pos = 64u;
    g_prng_seeded = 0u;
}

/* ---- Exported ChaCha20 & ProcessPrng ---- */

WASM_EXPORT NTSTATUS bcp_prng_seed(const BYTE *seed, DWORD seed_len) {
    BYTE digest[32];
    BCP_SHA256_CTX ctx;

    if (!seed && seed_len > 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    prng_ensure_seeded();
    sha256_init_ctx(&ctx);
    sha256_update_ctx(&ctx, g_prng_key, 32u);
    sha256_update_ctx(&ctx, g_prng_nonce, 12u);
    if (seed_len > 0u) {
        sha256_update_ctx(&ctx, seed, seed_len);
    }
    sha256_final_ctx(&ctx, digest);
    bcp_memcpy(g_prng_key, digest, 32u);
    bcp_memset(g_prng_nonce, 0u, 12u);
    g_prng_counter = 1u;
    g_prng_pos = 64u;
    bcp_memzero(digest, 32u);
    return STATUS_SUCCESS;
}

WASM_EXPORT BOOL ProcessPrng(BYTE *pbData, DWORD cbData) {
    DWORD off = 0u;
    if (cbData == 0u) {
        return TRUE;
    }
    if (!pbData) {
        return FALSE;
    }
    prng_ensure_seeded();
    while (off < cbData) {
        DWORD take;
        if (g_prng_pos >= 64u) {
            chacha20_block(g_prng_key, g_prng_counter++, g_prng_nonce, g_prng_buf);
            g_prng_pos = 0u;
        }
        take = 64u - g_prng_pos;
        if (take > (cbData - off)) {
            take = cbData - off;
        }
        bcp_memcpy(&pbData[off], &g_prng_buf[g_prng_pos], take);
        g_prng_pos += take;
        off += take;
    }
    /* Forward secrecy: rekey after fulfilling the request. */
    prng_rekey();
    return TRUE;
}

WASM_EXPORT NTSTATUS bcp_chacha20_block(const BYTE *key32, DWORD counter,
                                        const BYTE *nonce12, BYTE *out64) {
    if (!key32 || !nonce12 || !out64) {
        return STATUS_INVALID_PARAMETER;
    }
    chacha20_block(key32, counter, nonce12, out64);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_chacha20_crypt(const BYTE *key32, DWORD counter,
                                        const BYTE *nonce12,
                                        const BYTE *in, BYTE *out, DWORD len) {
    BYTE ks[64];
    DWORD off = 0u;
    DWORD i;

    if (!key32 || !nonce12) {
        return STATUS_INVALID_PARAMETER;
    }
    if (len > 0u && (!in || !out)) {
        return STATUS_INVALID_PARAMETER;
    }
    while (off < len) {
        DWORD chunk = (len - off) < 64u ? (len - off) : 64u;
        chacha20_block(key32, counter++, nonce12, ks);
        for (i = 0u; i < chunk; ++i) {
            out[off + i] = (BYTE)(in[off + i] ^ ks[i]);
        }
        off += chunk;
    }
    bcp_memzero(ks, 64u);
    return STATUS_SUCCESS;
}

/* ---- Exported AES-128 / 192 / 256 ---- */

WASM_EXPORT int32_t bcp_aes_create(const BYTE *key, DWORD key_len) {
    DWORD i;
    if (!key) {
        return -1;
    }
    for (i = 0u; i < BCP_MAX_AES_CTXS; ++i) {
        if (g_aes_pool[i].in_use == 0u) {
            if (aes_expand_key(&g_aes_pool[i], key, key_len) != STATUS_SUCCESS) {
                return -1;
            }
            g_aes_pool[i].in_use = 1u;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT NTSTATUS bcp_aes_destroy(int32_t handle) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_AES_CTXS || g_aes_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    bcp_memzero((BYTE *)&g_aes_pool[handle], (DWORD)sizeof(BCP_AES_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_aes_encrypt_block(int32_t handle, const BYTE *in16, BYTE *out16) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_AES_CTXS || g_aes_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!in16 || !out16) {
        return STATUS_INVALID_PARAMETER;
    }
    aes_encrypt_block(&g_aes_pool[handle], in16, out16);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_aes_decrypt_block(int32_t handle, const BYTE *in16, BYTE *out16) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_AES_CTXS || g_aes_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!in16 || !out16) {
        return STATUS_INVALID_PARAMETER;
    }
    aes_decrypt_block(&g_aes_pool[handle], in16, out16);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_aes_cbc_encrypt(int32_t handle, BYTE *iv16,
                                         const BYTE *in, BYTE *out, DWORD len) {
    BYTE blk[16];
    DWORD off;
    DWORD i;

    if (handle < 0 || (DWORD)handle >= BCP_MAX_AES_CTXS || g_aes_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!iv16 || (len & 15u) != 0u || (len > 0u && (!in || !out))) {
        return STATUS_INVALID_PARAMETER;
    }
    for (off = 0u; off < len; off += 16u) {
        for (i = 0u; i < 16u; ++i) {
            blk[i] = (BYTE)(in[off + i] ^ iv16[i]);
        }
        aes_encrypt_block(&g_aes_pool[handle], blk, &out[off]);
        bcp_memcpy(iv16, &out[off], 16u);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_aes_cbc_decrypt(int32_t handle, BYTE *iv16,
                                         const BYTE *in, BYTE *out, DWORD len) {
    BYTE ct_copy[16];
    BYTE dec[16];
    DWORD off;
    DWORD i;

    if (handle < 0 || (DWORD)handle >= BCP_MAX_AES_CTXS || g_aes_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!iv16 || (len & 15u) != 0u || (len > 0u && (!in || !out))) {
        return STATUS_INVALID_PARAMETER;
    }
    for (off = 0u; off < len; off += 16u) {
        bcp_memcpy(ct_copy, &in[off], 16u);
        aes_decrypt_block(&g_aes_pool[handle], ct_copy, dec);
        for (i = 0u; i < 16u; ++i) {
            out[off + i] = (BYTE)(dec[i] ^ iv16[i]);
        }
        bcp_memcpy(iv16, ct_copy, 16u);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_aes_ctr_crypt(int32_t handle, BYTE *ctr16,
                                       const BYTE *in, BYTE *out, DWORD len) {
    BYTE enc[16];
    DWORD off = 0u;
    DWORD i;
    int32_t j;

    if (handle < 0 || (DWORD)handle >= BCP_MAX_AES_CTXS || g_aes_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!ctr16 || (len > 0u && (!in || !out))) {
        return STATUS_INVALID_PARAMETER;
    }
    while (off < len) {
        DWORD chunk = (len - off) < 16u ? (len - off) : 16u;
        aes_encrypt_block(&g_aes_pool[handle], ctr16, enc);
        for (i = 0u; i < chunk; ++i) {
            out[off + i] = (BYTE)(in[off + i] ^ enc[i]);
        }
        for (j = 15; j >= 0; --j) {
            ctr16[j] = (BYTE)(ctr16[j] + 1u);
            if (ctr16[j] != 0u) {
                break;
            }
        }
        off += chunk;
    }
    bcp_memzero(enc, 16u);
    return STATUS_SUCCESS;
}

/* ---- Exported AES-GCM & GHASH ---- */

WASM_EXPORT NTSTATUS bcp_ghash_mul(const BYTE *x16, const BYTE *y16, BYTE *out16) {
    if (!x16 || !y16 || !out16) {
        return STATUS_INVALID_PARAMETER;
    }
    ghash_mul(out16, x16, y16);
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t bcp_aes_gcm_create(const BYTE *key, DWORD key_len) {
    BYTE zero[16];
    DWORD i;

    if (!key) {
        return -1;
    }
    bcp_memset(zero, 0u, 16u);
    for (i = 0u; i < BCP_MAX_GCM_CTXS; ++i) {
        if (g_gcm_pool[i].in_use == 0u) {
            if (aes_expand_key(&g_gcm_pool[i].aes, key, key_len) != STATUS_SUCCESS) {
                return -1;
            }
            aes_encrypt_block(&g_gcm_pool[i].aes, zero, g_gcm_pool[i].h);
            g_gcm_pool[i].in_use = 1u;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT NTSTATUS bcp_aes_gcm_destroy(int32_t handle) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_GCM_CTXS || g_gcm_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    bcp_memzero((BYTE *)&g_gcm_pool[handle], (DWORD)sizeof(BCP_GCM_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_aes_gcm_encrypt(int32_t handle,
                                         const BYTE *iv, DWORD iv_len,
                                         const BYTE *aad, DWORD aad_len,
                                         const BYTE *pt, DWORD pt_len,
                                         BYTE *ct, BYTE *tag, DWORD tag_len) {
    BYTE j0[16];
    BYTE icb[16];
    BYTE full_tag[16];
    BCP_GCM_CTX *ctx;

    if (handle < 0 || (DWORD)handle >= BCP_MAX_GCM_CTXS || g_gcm_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!iv || iv_len == 0u || !tag || tag_len == 0u || tag_len > 16u) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((aad_len > 0u && !aad) || (pt_len > 0u && (!pt || !ct))) {
        return STATUS_INVALID_PARAMETER;
    }

    ctx = &g_gcm_pool[handle];
    gcm_compute_j0(ctx, iv, iv_len, j0);
    bcp_memcpy(icb, j0, 16u);
    gcm_inc32(icb);
    if (pt_len > 0u) {
        gcm_gctr(&ctx->aes, icb, pt, ct, pt_len);
    }
    gcm_compute_tag(ctx, j0, aad, aad_len, ct, pt_len, full_tag);
    bcp_memcpy(tag, full_tag, tag_len);
    bcp_memzero(full_tag, 16u);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_aes_gcm_decrypt(int32_t handle,
                                         const BYTE *iv, DWORD iv_len,
                                         const BYTE *aad, DWORD aad_len,
                                         const BYTE *ct, DWORD ct_len,
                                         const BYTE *tag, DWORD tag_len,
                                         BYTE *pt) {
    BYTE j0[16];
    BYTE icb[16];
    BYTE expected_tag[16];
    BCP_GCM_CTX *ctx;

    if (handle < 0 || (DWORD)handle >= BCP_MAX_GCM_CTXS || g_gcm_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!iv || iv_len == 0u || !tag || tag_len == 0u || tag_len > 16u) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((aad_len > 0u && !aad) || (ct_len > 0u && (!ct || !pt))) {
        return STATUS_INVALID_PARAMETER;
    }

    ctx = &g_gcm_pool[handle];
    gcm_compute_j0(ctx, iv, iv_len, j0);
    gcm_compute_tag(ctx, j0, aad, aad_len, ct, ct_len, expected_tag);
    if (bcp_ct_memeq(expected_tag, tag, tag_len) == 0u) {
        if (ct_len > 0u) {
            bcp_memzero(pt, ct_len);
        }
        bcp_memzero(expected_tag, 16u);
        return STATUS_AUTH_TAG_MISMATCH;
    }
    bcp_memcpy(icb, j0, 16u);
    gcm_inc32(icb);
    if (ct_len > 0u) {
        gcm_gctr(&ctx->aes, icb, ct, pt, ct_len);
    }
    bcp_memzero(expected_tag, 16u);
    return STATUS_SUCCESS;
}

/* ---- Exported SHA-256 ---- */

WASM_EXPORT int32_t bcp_sha256_create(void) {
    DWORD i;
    for (i = 0u; i < BCP_MAX_SHA256_CTXS; ++i) {
        if (g_sha256_pool[i].in_use == 0u) {
            sha256_init_ctx(&g_sha256_pool[i]);
            g_sha256_pool[i].in_use = 1u;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT NTSTATUS bcp_sha256_update(int32_t handle, const BYTE *data, DWORD len) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_SHA256_CTXS || g_sha256_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && !data) {
        return STATUS_INVALID_PARAMETER;
    }
    if (len > 0u) {
        sha256_update_ctx(&g_sha256_pool[handle], data, len);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_sha256_final(int32_t handle, BYTE *out32) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_SHA256_CTXS || g_sha256_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!out32) {
        return STATUS_INVALID_PARAMETER;
    }
    sha256_final_ctx(&g_sha256_pool[handle], out32);
    bcp_memzero((BYTE *)&g_sha256_pool[handle], (DWORD)sizeof(BCP_SHA256_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_sha256_hash(const BYTE *data, DWORD len, BYTE *out32) {
    if (!out32 || (len > 0u && !data)) {
        return STATUS_INVALID_PARAMETER;
    }
    sha256_oneshot(data, len, out32);
    return STATUS_SUCCESS;
}

/* ---- Exported SHA-512 ---- */

WASM_EXPORT int32_t bcp_sha512_create(void) {
    DWORD i;
    for (i = 0u; i < BCP_MAX_SHA512_CTXS; ++i) {
        if (g_sha512_pool[i].in_use == 0u) {
            sha512_init_ctx(&g_sha512_pool[i]);
            g_sha512_pool[i].in_use = 1u;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT NTSTATUS bcp_sha512_update(int32_t handle, const BYTE *data, DWORD len) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_SHA512_CTXS || g_sha512_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && !data) {
        return STATUS_INVALID_PARAMETER;
    }
    if (len > 0u) {
        sha512_update_ctx(&g_sha512_pool[handle], data, len);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_sha512_final(int32_t handle, BYTE *out64) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_SHA512_CTXS || g_sha512_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!out64) {
        return STATUS_INVALID_PARAMETER;
    }
    sha512_final_ctx(&g_sha512_pool[handle], out64);
    bcp_memzero((BYTE *)&g_sha512_pool[handle], (DWORD)sizeof(BCP_SHA512_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_sha512_hash(const BYTE *data, DWORD len, BYTE *out64) {
    if (!out64 || (len > 0u && !data)) {
        return STATUS_INVALID_PARAMETER;
    }
    sha512_oneshot(data, len, out64);
    return STATUS_SUCCESS;
}

/* ---- Exported HMAC-SHA256 & HMAC-SHA512 ---- */

WASM_EXPORT int32_t bcp_hmac256_create(const BYTE *key, DWORD key_len) {
    DWORD i;
    if (key_len > 0u && !key) {
        return -1;
    }
    for (i = 0u; i < BCP_MAX_HMAC256_CTXS; ++i) {
        if (g_hmac256_pool[i].in_use == 0u) {
            hmac256_init_ctx(&g_hmac256_pool[i], key, key_len);
            g_hmac256_pool[i].in_use = 1u;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT NTSTATUS bcp_hmac256_update(int32_t handle, const BYTE *data, DWORD len) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_HMAC256_CTXS || g_hmac256_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && !data) {
        return STATUS_INVALID_PARAMETER;
    }
    if (len > 0u) {
        sha256_update_ctx(&g_hmac256_pool[handle].inner, data, len);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_hmac256_final(int32_t handle, BYTE *out32) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_HMAC256_CTXS || g_hmac256_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!out32) {
        return STATUS_INVALID_PARAMETER;
    }
    hmac256_final_ctx(&g_hmac256_pool[handle], out32);
    bcp_memzero((BYTE *)&g_hmac256_pool[handle], (DWORD)sizeof(BCP_HMAC256_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_hmac_sha256(const BYTE *key, DWORD key_len,
                                     const BYTE *data, DWORD data_len,
                                     BYTE *out32) {
    BCP_HMAC256_CTX ctx;
    if (!out32 || (key_len > 0u && !key) || (data_len > 0u && !data)) {
        return STATUS_INVALID_PARAMETER;
    }
    hmac256_init_ctx(&ctx, key, key_len);
    if (data_len > 0u) {
        sha256_update_ctx(&ctx.inner, data, data_len);
    }
    hmac256_final_ctx(&ctx, out32);
    bcp_memzero((BYTE *)&ctx, (DWORD)sizeof(BCP_HMAC256_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t bcp_hmac512_create(const BYTE *key, DWORD key_len) {
    DWORD i;
    if (key_len > 0u && !key) {
        return -1;
    }
    for (i = 0u; i < BCP_MAX_HMAC512_CTXS; ++i) {
        if (g_hmac512_pool[i].in_use == 0u) {
            hmac512_init_ctx(&g_hmac512_pool[i], key, key_len);
            g_hmac512_pool[i].in_use = 1u;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT NTSTATUS bcp_hmac512_update(int32_t handle, const BYTE *data, DWORD len) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_HMAC512_CTXS || g_hmac512_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && !data) {
        return STATUS_INVALID_PARAMETER;
    }
    if (len > 0u) {
        sha512_update_ctx(&g_hmac512_pool[handle].inner, data, len);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_hmac512_final(int32_t handle, BYTE *out64) {
    if (handle < 0 || (DWORD)handle >= BCP_MAX_HMAC512_CTXS || g_hmac512_pool[handle].in_use == 0u) {
        return STATUS_INVALID_HANDLE;
    }
    if (!out64) {
        return STATUS_INVALID_PARAMETER;
    }
    hmac512_final_ctx(&g_hmac512_pool[handle], out64);
    bcp_memzero((BYTE *)&g_hmac512_pool[handle], (DWORD)sizeof(BCP_HMAC512_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS bcp_hmac_sha512(const BYTE *key, DWORD key_len,
                                     const BYTE *data, DWORD data_len,
                                     BYTE *out64) {
    BCP_HMAC512_CTX ctx;
    if (!out64 || (key_len > 0u && !key) || (data_len > 0u && !data)) {
        return STATUS_INVALID_PARAMETER;
    }
    hmac512_init_ctx(&ctx, key, key_len);
    if (data_len > 0u) {
        sha512_update_ctx(&ctx.inner, data, data_len);
    }
    hmac512_final_ctx(&ctx, out64);
    bcp_memzero((BYTE *)&ctx, (DWORD)sizeof(BCP_HMAC512_CTX));
    return STATUS_SUCCESS;
}
