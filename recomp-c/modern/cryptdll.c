/*
 * Modern Windows cryptdll.dll core cryptographic and Kerberos profile library
 * ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - RFC 3961 (Encryption and Checksum Specifications for Kerberos 5):
 *     n-fold bit-mixing function, DR(key, constant), and DK(key, constant)
 *     key derivation framework.
 *   - RFC 3962 (Advanced Encryption Standard (AES) Encryption for Kerberos 5):
 *     AES128-CTS-HMAC-SHA1-96 (etype 17, checksum 15) and
 *     AES256-CTS-HMAC-SHA1-96 (etype 18, checksum 16) parameters and
 *     string-to-key via PBKDF2-HMAC-SHA1 + DK("kerberos").
 *   - RFC 4757 (The RC4-HMAC Kerberos Encryption Types Used by Microsoft Windows):
 *     RC4-HMAC (etype 23) and RC4-HMAC-EXP (etype 24) parameters,
 *     MD4 UTF-16LE string-to-key, HMAC-MD5 checksum (-138), and RC4 KSA/PRGA.
 *   - RFC 2898 (PKCS #5 v2.0) / RFC 6070:
 *     PBKDF2-HMAC-SHA1 key derivation function.
 *   - FIPS 180-4 (Secure Hash Standard):
 *     SHA-1 message digest (20-byte output, 64-byte block).
 *   - RFC 1320 (The MD4 Message-Digest Algorithm):
 *     MD4 digest for RFC 4757 RC4-HMAC string-to-key.
 *   - RFC 2104 (HMAC: Keyed-Hashing for Message Authentication):
 *     HMAC-SHA1 and HMAC-MD5 message authentication codes.
 *   - FIPS 197 (Advanced Encryption Standard):
 *     AES-128 and AES-256 single-block encryption for RFC 3961 DR/DK.
 *   - ISO 3309 / IEEE 802.3:
 *     CRC-32 checksum (etype 1 / checksum 1).
 *   - Windows cryptdll.dll / ntsecapi.h / ntstatus.h contract:
 *     CDLocateCSystem, CDLocateCheckSum, CDRegisterCSystem, CDRegisterCheckSum,
 *     CDBuildVect, CDBuildIntegrityVect, CDFindCommonCSystem, CDLocateRng,
 *     CDRegisterRng, CDGenerateRandomBits.
 *
 * Notes on standalone behavior:
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 *   - All 8-bit parameters exported to JS use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef int32_t  LONG;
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
#define STATUS_BUFFER_TOO_SMALL   ((NTSTATUS)0xC0000023)
#define STATUS_NOT_FOUND          ((NTSTATUS)0xC0000225)
#define STATUS_INVALID_HANDLE     ((NTSTATUS)0xC0000008)
#define STATUS_OBJECT_NAME_EXISTS ((NTSTATUS)0x40000000)

/* ---- Kerberos encryption type IDs (RFC 3961 / RFC 3962 / RFC 4757) ---- */

#define KERB_ETYPE_NULL                   0
#define KERB_ETYPE_DES_CBC_CRC            1
#define KERB_ETYPE_DES_CBC_MD5            3
#define KERB_ETYPE_AES128_CTS_HMAC_SHA1_96 17
#define KERB_ETYPE_AES256_CTS_HMAC_SHA1_96 18
#define KERB_ETYPE_RC4_HMAC_NT            23
#define KERB_ETYPE_RC4_HMAC_NT_EXP        24
#define KERB_ETYPE_RC4_PLAIN              (-140)
#define KERB_ETYPE_RC4_PLAIN_EXP          (-141)

/* ---- Kerberos checksum type IDs ---- */

#define KERB_CHECKSUM_NONE                0
#define KERB_CHECKSUM_CRC32               1
#define KERB_CHECKSUM_MD5                 7
#define KERB_CHECKSUM_SHA1                9
#define KERB_CHECKSUM_HMAC_SHA1_96_AES128 15
#define KERB_CHECKSUM_HMAC_SHA1_96_AES256 16
#define KERB_CHECKSUM_HMAC_MD5            (-138)

/* ---- Checksum / etype flags ---- */

#define KERB_CHECKSUM_FLAG_KEYED          0x00000001u
#define KERB_CSYSTEM_FLAG_NO_INTEGRITY    0x00000001u
#define KERB_CSYSTEM_FLAG_EXPORTABLE      0x00000002u

/* ---- Registry and pool limits ---- */

#define CD_MAX_CSYSTEMS   24u
#define CD_MAX_CHECKSUMS  24u
#define CD_MAX_RNGS       8u
#define CD_SCRATCH_SIZE   16384u
#define CD_NAME_MAX       40u
#define CD_MAX_RC4_CTXS   16u
#define CD_MAX_SHA1_CTXS  16u
#define CD_MAX_MD4_CTXS   8u

#define SHA1_BLOCK_SIZE   64u
#define SHA1_DIGEST_SIZE  20u
#define MD4_BLOCK_SIZE    64u
#define MD4_DIGEST_SIZE   16u
#define AES_BLOCK_SIZE    16u
#define CD_MAX_PBKDF2_DK  256u

/* ---- Freestanding memory and endian helpers ---- */

INTERNAL void cd_memcpy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = src[i];
    }
}

INTERNAL void cd_memset(BYTE *dst, BYTE val, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = val;
    }
}

INTERNAL void cd_memzero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL DWORD cd_ct_memeq(const BYTE *a, const BYTE *b, DWORD len) {
    BYTE diff = 0u;
    DWORD i;
    for (i = 0u; i < len; ++i) {
        diff = (BYTE)(diff | (BYTE)(a[i] ^ b[i]));
    }
    return diff == 0u ? 1u : 0u;
}

INTERNAL void cd_strcpy_bounded(char *dst, const char *src, DWORD max_len) {
    DWORD i = 0u;
    if (max_len == 0u) {
        return;
    }
    if (src != NULL) {
        while (i + 1u < max_len && src[i] != '\0') {
            dst[i] = src[i];
            ++i;
        }
    }
    dst[i] = '\0';
}

INTERNAL DWORD cd_load32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  | (DWORD)p[3];
}

INTERNAL void cd_store32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)(v >> 16);
    p[2] = (BYTE)(v >> 8);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD cd_load32_le(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24);
}

INTERNAL void cd_store32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)(v >> 8);
    p[2] = (BYTE)(v >> 16);
    p[3] = (BYTE)(v >> 24);
}

INTERNAL void cd_store64_be(BYTE *p, uint64_t v) {
    cd_store32_be(p, (DWORD)(v >> 32));
    cd_store32_be(p + 4, (DWORD)(v & 0xFFFFFFFFu));
}

INTERNAL void cd_store64_le(BYTE *p, uint64_t v) {
    cd_store32_le(p, (DWORD)(v & 0xFFFFFFFFu));
    cd_store32_le(p + 4, (DWORD)(v >> 32));
}

INTERNAL DWORD cd_rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32u - n));
}

/* ---- Static scratch pool ---- */

static BYTE  g_scratch[CD_SCRATCH_SIZE];
static DWORD g_scratch_off = 0u;

WASM_EXPORT DWORD cryptdll_scratch_ptr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD cryptdll_scratch_size(void) {
    return CD_SCRATCH_SIZE;
}

WASM_EXPORT void cryptdll_scratch_reset(void) {
    g_scratch_off = 0u;
}

WASM_EXPORT DWORD cryptdll_scratch_alloc(DWORD size) {
    DWORD aligned = (size + 7u) & ~7u;
    DWORD ptr;
    if (size == 0u || aligned > CD_SCRATCH_SIZE - g_scratch_off) {
        return 0u;
    }
    ptr = (DWORD)(uintptr_t)(g_scratch + g_scratch_off);
    g_scratch_off += aligned;
    return ptr;
}

/* ---- FIPS 180-4 SHA-1 ---- */

typedef struct {
    BOOL     used;
    DWORD    state[5];
    uint64_t bit_len;
    BYTE     buf[SHA1_BLOCK_SIZE];
    DWORD    buf_len;
} CdSha1Ctx;

static CdSha1Ctx g_sha1_pool[CD_MAX_SHA1_CTXS];

INTERNAL void cd_sha1_init_ctx(CdSha1Ctx *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->bit_len = 0u;
    ctx->buf_len = 0u;
    cd_memset(ctx->buf, 0u, SHA1_BLOCK_SIZE);
}

INTERNAL void cd_sha1_compress(CdSha1Ctx *ctx, const BYTE block[SHA1_BLOCK_SIZE]) {
    DWORD w[80];
    DWORD a, b, c, d, e, f, k, temp;
    DWORD i;

    for (i = 0u; i < 16u; ++i) {
        w[i] = cd_load32_be(block + (i * 4u));
    }
    for (i = 16u; i < 80u; ++i) {
        w[i] = cd_rotl32(w[i - 3u] ^ w[i - 8u] ^ w[i - 14u] ^ w[i - 16u], 1u);
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];

    for (i = 0u; i < 80u; ++i) {
        if (i < 20u) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999u;
        } else if (i < 40u) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1u;
        } else if (i < 60u) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCu;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6u;
        }
        temp = cd_rotl32(a, 5u) + f + e + k + w[i];
        e = d;
        d = c;
        c = cd_rotl32(b, 30u);
        b = a;
        a = temp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
}

INTERNAL void cd_sha1_update_ctx(CdSha1Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD i = 0u;
    if (len == 0u) {
        return;
    }
    ctx->bit_len += (uint64_t)len * 8u;
    if (ctx->buf_len > 0u) {
        DWORD take = SHA1_BLOCK_SIZE - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        cd_memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        i += take;
        if (ctx->buf_len == SHA1_BLOCK_SIZE) {
            cd_sha1_compress(ctx, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
    while (i + SHA1_BLOCK_SIZE <= len) {
        cd_sha1_compress(ctx, data + i);
        i += SHA1_BLOCK_SIZE;
    }
    if (i < len) {
        DWORD rem = len - i;
        cd_memcpy(ctx->buf, data + i, rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void cd_sha1_final_ctx(CdSha1Ctx *ctx, BYTE digest[SHA1_DIGEST_SIZE]) {
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < SHA1_BLOCK_SIZE) {
            ctx->buf[ctx->buf_len++] = 0u;
        }
        cd_sha1_compress(ctx, ctx->buf);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 56u) {
        ctx->buf[ctx->buf_len++] = 0u;
    }
    cd_store64_be(ctx->buf + 56u, ctx->bit_len);
    cd_sha1_compress(ctx, ctx->buf);
    for (i = 0u; i < 5u; ++i) {
        cd_store32_be(digest + (i * 4u), ctx->state[i]);
    }
}

INTERNAL void cd_sha1_compute(const BYTE *data, DWORD len, BYTE digest[SHA1_DIGEST_SIZE]) {
    CdSha1Ctx ctx;
    cd_sha1_init_ctx(&ctx);
    cd_sha1_update_ctx(&ctx, data, len);
    cd_sha1_final_ctx(&ctx, digest);
    cd_memzero((BYTE *)&ctx, (DWORD)sizeof(ctx));
}

/* ---- RFC 2104 HMAC-SHA1 ---- */

INTERNAL void cd_hmac_sha1_compute(const BYTE *key, DWORD key_len,
                                   const BYTE *msg, DWORD msg_len,
                                   BYTE mac[SHA1_DIGEST_SIZE]) {
    BYTE k_pad[SHA1_BLOCK_SIZE];
    BYTE inner[SHA1_DIGEST_SIZE];
    CdSha1Ctx ctx;
    DWORD i;

    cd_memset(k_pad, 0u, SHA1_BLOCK_SIZE);
    if (key_len > SHA1_BLOCK_SIZE) {
        cd_sha1_compute(key, key_len, k_pad);
    } else if (key_len > 0u) {
        cd_memcpy(k_pad, key, key_len);
    }

    for (i = 0u; i < SHA1_BLOCK_SIZE; ++i) {
        k_pad[i] = (BYTE)(k_pad[i] ^ 0x36u);
    }
    cd_sha1_init_ctx(&ctx);
    cd_sha1_update_ctx(&ctx, k_pad, SHA1_BLOCK_SIZE);
    cd_sha1_update_ctx(&ctx, msg, msg_len);
    cd_sha1_final_ctx(&ctx, inner);

    for (i = 0u; i < SHA1_BLOCK_SIZE; ++i) {
        k_pad[i] = (BYTE)((k_pad[i] ^ 0x36u) ^ 0x5Cu);
    }
    cd_sha1_init_ctx(&ctx);
    cd_sha1_update_ctx(&ctx, k_pad, SHA1_BLOCK_SIZE);
    cd_sha1_update_ctx(&ctx, inner, SHA1_DIGEST_SIZE);
    cd_sha1_final_ctx(&ctx, mac);

    cd_memzero(k_pad, SHA1_BLOCK_SIZE);
    cd_memzero(inner, SHA1_DIGEST_SIZE);
    cd_memzero((BYTE *)&ctx, (DWORD)sizeof(ctx));
}

/* ---- RFC 2898 PBKDF2-HMAC-SHA1 ---- */

INTERNAL NTSTATUS cd_pbkdf2_hmac_sha1(const BYTE *password, DWORD password_len,
                                      const BYTE *salt, DWORD salt_len,
                                      DWORD iterations,
                                      BYTE *dk, DWORD dk_len) {
    DWORD blocks;
    DWORD b, i, j, copy_len;
    BYTE u[SHA1_DIGEST_SIZE];
    BYTE t[SHA1_DIGEST_SIZE];
    BYTE k_ipad[SHA1_BLOCK_SIZE];
    BYTE k_opad[SHA1_BLOCK_SIZE];
    BYTE k_norm[SHA1_BLOCK_SIZE];
    BYTE count_be[4];
    CdSha1Ctx ipad_base, opad_base, ctx;

    if (iterations == 0u || dk == NULL || dk_len == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (salt_len > 0u && salt == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (password_len > 0u && password == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (dk_len > CD_MAX_PBKDF2_DK) {
        return STATUS_INVALID_PARAMETER;
    }

    cd_memset(k_norm, 0u, SHA1_BLOCK_SIZE);
    if (password_len > SHA1_BLOCK_SIZE) {
        cd_sha1_compute(password, password_len, k_norm);
    } else if (password_len > 0u) {
        cd_memcpy(k_norm, password, password_len);
    }
    for (i = 0u; i < SHA1_BLOCK_SIZE; ++i) {
        k_ipad[i] = (BYTE)(k_norm[i] ^ 0x36u);
        k_opad[i] = (BYTE)(k_norm[i] ^ 0x5Cu);
    }

    /* Precompute inner and outer SHA-1 states for the password key block. */
    cd_sha1_init_ctx(&ipad_base);
    cd_sha1_update_ctx(&ipad_base, k_ipad, SHA1_BLOCK_SIZE);
    cd_sha1_init_ctx(&opad_base);
    cd_sha1_update_ctx(&opad_base, k_opad, SHA1_BLOCK_SIZE);

    blocks = (dk_len + SHA1_DIGEST_SIZE - 1u) / SHA1_DIGEST_SIZE;
    for (b = 1u; b <= blocks; ++b) {
        cd_store32_be(count_be, b);

        cd_memcpy((BYTE *)&ctx, (const BYTE *)&ipad_base, (DWORD)sizeof(ctx));
        cd_sha1_update_ctx(&ctx, salt, salt_len);
        cd_sha1_update_ctx(&ctx, count_be, 4u);
        cd_sha1_final_ctx(&ctx, u);

        cd_memcpy((BYTE *)&ctx, (const BYTE *)&opad_base, (DWORD)sizeof(ctx));
        cd_sha1_update_ctx(&ctx, u, SHA1_DIGEST_SIZE);
        cd_sha1_final_ctx(&ctx, u);

        cd_memcpy(t, u, SHA1_DIGEST_SIZE);

        for (i = 1u; i < iterations; ++i) {
            cd_memcpy((BYTE *)&ctx, (const BYTE *)&ipad_base, (DWORD)sizeof(ctx));
            cd_sha1_update_ctx(&ctx, u, SHA1_DIGEST_SIZE);
            cd_sha1_final_ctx(&ctx, u);

            cd_memcpy((BYTE *)&ctx, (const BYTE *)&opad_base, (DWORD)sizeof(ctx));
            cd_sha1_update_ctx(&ctx, u, SHA1_DIGEST_SIZE);
            cd_sha1_final_ctx(&ctx, u);

            for (j = 0u; j < SHA1_DIGEST_SIZE; ++j) {
                t[j] = (BYTE)(t[j] ^ u[j]);
            }
        }

        copy_len = dk_len - (b - 1u) * SHA1_DIGEST_SIZE;
        if (copy_len > SHA1_DIGEST_SIZE) {
            copy_len = SHA1_DIGEST_SIZE;
        }
        cd_memcpy(dk + (b - 1u) * SHA1_DIGEST_SIZE, t, copy_len);
    }

    cd_memzero(k_norm, SHA1_BLOCK_SIZE);
    cd_memzero(k_ipad, SHA1_BLOCK_SIZE);
    cd_memzero(k_opad, SHA1_BLOCK_SIZE);
    cd_memzero(u, SHA1_DIGEST_SIZE);
    cd_memzero(t, SHA1_DIGEST_SIZE);
    cd_memzero((BYTE *)&ipad_base, (DWORD)sizeof(ipad_base));
    cd_memzero((BYTE *)&opad_base, (DWORD)sizeof(opad_base));
    cd_memzero((BYTE *)&ctx, (DWORD)sizeof(ctx));
    return STATUS_SUCCESS;
}

/* ---- RFC 1320 MD4 (for RFC 4757 RC4-HMAC string-to-key) ---- */

typedef struct {
    BOOL     used;
    DWORD    state[4];
    uint64_t bit_len;
    BYTE     buf[MD4_BLOCK_SIZE];
    DWORD    buf_len;
} CdMd4Ctx;

static CdMd4Ctx g_md4_pool[CD_MAX_MD4_CTXS];

INTERNAL void cd_md4_init_ctx(CdMd4Ctx *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->bit_len = 0u;
    ctx->buf_len = 0u;
    cd_memset(ctx->buf, 0u, MD4_BLOCK_SIZE);
}

INTERNAL DWORD cd_md4_f(DWORD x, DWORD y, DWORD z) { return (x & y) | ((~x) & z); }
INTERNAL DWORD cd_md4_g(DWORD x, DWORD y, DWORD z) { return (x & y) | (x & z) | (y & z); }
INTERNAL DWORD cd_md4_h(DWORD x, DWORD y, DWORD z) { return x ^ y ^ z; }

INTERNAL void cd_md4_compress(CdMd4Ctx *ctx, const BYTE block[MD4_BLOCK_SIZE]) {
    static const DWORD r1_s[4] = { 3u, 7u, 11u, 19u };
    static const DWORD r2_s[4] = { 3u, 5u, 9u, 13u };
    static const DWORD r3_s[4] = { 3u, 9u, 11u, 15u };
    static const DWORD r2_k[16] = {
        0u, 4u, 8u, 12u, 1u, 5u, 9u, 13u,
        2u, 6u, 10u, 14u, 3u, 7u, 11u, 15u
    };
    static const DWORD r3_k[16] = {
        0u, 8u, 4u, 12u, 2u, 10u, 6u, 14u,
        1u, 9u, 5u, 13u, 3u, 11u, 7u, 15u
    };
    DWORD x[16];
    DWORD a = ctx->state[0];
    DWORD b = ctx->state[1];
    DWORD c = ctx->state[2];
    DWORD d = ctx->state[3];
    DWORD i, tmp;

    for (i = 0u; i < 16u; ++i) {
        x[i] = cd_load32_le(block + (i * 4u));
    }

    for (i = 0u; i < 16u; ++i) {
        DWORD t = cd_rotl32(a + cd_md4_f(b, c, d) + x[i], r1_s[i & 3u]);
        tmp = d; d = c; c = b; b = t; a = tmp;
    }
    for (i = 0u; i < 16u; ++i) {
        DWORD t = cd_rotl32(a + cd_md4_g(b, c, d) + x[r2_k[i]] + 0x5A827999u, r2_s[i & 3u]);
        tmp = d; d = c; c = b; b = t; a = tmp;
    }
    for (i = 0u; i < 16u; ++i) {
        DWORD t = cd_rotl32(a + cd_md4_h(b, c, d) + x[r3_k[i]] + 0x6ED9EBA1u, r3_s[i & 3u]);
        tmp = d; d = c; c = b; b = t; a = tmp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
}

INTERNAL void cd_md4_update_ctx(CdMd4Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD i = 0u;
    if (len == 0u) {
        return;
    }
    ctx->bit_len += (uint64_t)len * 8u;
    if (ctx->buf_len > 0u) {
        DWORD take = MD4_BLOCK_SIZE - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        cd_memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        i += take;
        if (ctx->buf_len == MD4_BLOCK_SIZE) {
            cd_md4_compress(ctx, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
    while (i + MD4_BLOCK_SIZE <= len) {
        cd_md4_compress(ctx, data + i);
        i += MD4_BLOCK_SIZE;
    }
    if (i < len) {
        DWORD rem = len - i;
        cd_memcpy(ctx->buf, data + i, rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void cd_md4_final_ctx(CdMd4Ctx *ctx, BYTE digest[MD4_DIGEST_SIZE]) {
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < MD4_BLOCK_SIZE) {
            ctx->buf[ctx->buf_len++] = 0u;
        }
        cd_md4_compress(ctx, ctx->buf);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 56u) {
        ctx->buf[ctx->buf_len++] = 0u;
    }
    cd_store64_le(ctx->buf + 56u, ctx->bit_len);
    cd_md4_compress(ctx, ctx->buf);
    for (i = 0u; i < 4u; ++i) {
        cd_store32_le(digest + (i * 4u), ctx->state[i]);
    }
}

INTERNAL void cd_md4_compute(const BYTE *data, DWORD len, BYTE digest[MD4_DIGEST_SIZE]) {
    CdMd4Ctx ctx;
    cd_md4_init_ctx(&ctx);
    cd_md4_update_ctx(&ctx, data, len);
    cd_md4_final_ctx(&ctx, digest);
    cd_memzero((BYTE *)&ctx, (DWORD)sizeof(ctx));
}

/* ---- RFC 4757 RC4 stream cipher (KSA + PRGA) ---- */

typedef struct {
    BOOL used;
    BYTE s[256];
    BYTE i;
    BYTE j;
} CdRc4Ctx;

static CdRc4Ctx g_rc4_pool[CD_MAX_RC4_CTXS];

INTERNAL void cd_rc4_init_ctx(CdRc4Ctx *ctx, const BYTE *key, DWORD key_len) {
    DWORD k;
    BYTE j = 0u;
    BYTE tmp;

    for (k = 0u; k < 256u; ++k) {
        ctx->s[k] = (BYTE)k;
    }
    for (k = 0u; k < 256u; ++k) {
        j = (BYTE)(j + ctx->s[k] + key[k % key_len]);
        tmp = ctx->s[k];
        ctx->s[k] = ctx->s[j];
        ctx->s[j] = tmp;
    }
    ctx->i = 0u;
    ctx->j = 0u;
}

INTERNAL void cd_rc4_crypt_ctx(CdRc4Ctx *ctx, const BYTE *in, BYTE *out, DWORD len) {
    DWORD n;
    BYTE i = ctx->i;
    BYTE j = ctx->j;
    BYTE tmp;
    BYTE ks;

    for (n = 0u; n < len; ++n) {
        i = (BYTE)(i + 1u);
        j = (BYTE)(j + ctx->s[i]);
        tmp = ctx->s[i];
        ctx->s[i] = ctx->s[j];
        ctx->s[j] = tmp;
        ks = ctx->s[(BYTE)(ctx->s[i] + ctx->s[j])];
        out[n] = (BYTE)(in[n] ^ ks);
    }
    ctx->i = i;
    ctx->j = j;
}

/* ---- RFC 3961 n-fold ---- */

INTERNAL DWORD cd_gcd(DWORD a, DWORD b) {
    while (b != 0u) {
        DWORD t = b;
        b = a % b;
        a = t;
    }
    return a;
}

INTERNAL NTSTATUS cd_nfold(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_len) {
    DWORD g, lcm, total_bits, byte_acc;
    int32_t i;

    if (in == NULL || out == NULL || in_len == 0u || out_len == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    g = cd_gcd(out_len, in_len);
    lcm = (out_len / g) * in_len;
    total_bits = in_len << 3;

    cd_memset(out, 0u, out_len);
    byte_acc = 0u;

    for (i = (int32_t)lcm - 1; i >= 0; --i) {
        DWORD ui = (DWORD)i;
        DWORD msbit = ((total_bits - 1u)
            + ((total_bits + 13u) * (ui / in_len))
            + ((in_len - (ui % in_len)) << 3)) % total_bits;
        DWORD byte_pos = msbit >> 3;
        DWORD bidx0 = (in_len + in_len - 1u - byte_pos) % in_len;
        DWORD bidx1 = (in_len - byte_pos) % in_len;
        DWORD shift = (msbit & 7u) + 1u;
        DWORD val = (((DWORD)in[bidx0] << 8) | (DWORD)in[bidx1]) >> shift;

        byte_acc += (val & 0xFFu);
        byte_acc += (DWORD)out[ui % out_len];
        out[ui % out_len] = (BYTE)(byte_acc & 0xFFu);
        byte_acc >>= 8;
    }

    if (byte_acc != 0u) {
        for (i = (int32_t)out_len - 1; i >= 0; --i) {
            byte_acc += (DWORD)out[i];
            out[i] = (BYTE)(byte_acc & 0xFFu);
            byte_acc >>= 8;
        }
    }

    return STATUS_SUCCESS;
}

/* ---- FIPS 197 AES-128 / AES-256 block encrypt (for RFC 3961 DR/DK) ---- */

static const BYTE g_aes_sbox[256] = {
    0x63u,0x7cu,0x77u,0x7bu,0xf2u,0x6bu,0x6fu,0xc5u,0x30u,0x01u,0x67u,0x2bu,0xfeu,0xd7u,0xabu,0x76u,
    0xcau,0x82u,0xc9u,0x7du,0xfau,0x59u,0x47u,0xf0u,0xadu,0xd4u,0xa2u,0xafu,0x9cu,0xa4u,0x72u,0xc0u,
    0xb7u,0xfdu,0x93u,0x26u,0x36u,0x3fu,0xf7u,0xccu,0x34u,0xa5u,0xe5u,0xf1u,0x71u,0xd8u,0x31u,0x15u,
    0x04u,0xc7u,0x23u,0xc3u,0x18u,0x96u,0x05u,0x9au,0x07u,0x12u,0x80u,0xe2u,0xebu,0x27u,0xb2u,0x75u,
    0x09u,0x83u,0x2cu,0x1au,0x1bu,0x6eu,0x5au,0xa0u,0x52u,0x3bu,0xd6u,0xb3u,0x29u,0xe3u,0x2fu,0x84u,
    0x53u,0xd1u,0x00u,0xedu,0x20u,0xfcu,0xb1u,0x5bu,0x6au,0xcbu,0xbeu,0x39u,0x4au,0x4cu,0x58u,0xcfu,
    0xd0u,0xefu,0xaau,0xfbu,0x43u,0x4du,0x33u,0x85u,0x45u,0xf9u,0x02u,0x7fu,0x50u,0x3cu,0x9fu,0xa8u,
    0x51u,0xa3u,0x40u,0x8fu,0x92u,0x9du,0x38u,0xf5u,0xbcu,0xb6u,0xdau,0x21u,0x10u,0xffu,0xf3u,0xd2u,
    0xcdu,0x0cu,0x13u,0xecu,0x5fu,0x97u,0x44u,0x17u,0xc4u,0xa7u,0x7eu,0x3du,0x64u,0x5du,0x19u,0x73u,
    0x60u,0x81u,0x4fu,0xdcu,0x22u,0x2au,0x90u,0x88u,0x46u,0xeeu,0xb8u,0x14u,0xdeu,0x5eu,0x0bu,0xdbu,
    0xe0u,0x32u,0x3au,0x0au,0x49u,0x06u,0x24u,0x5cu,0xc2u,0xd3u,0xacu,0x62u,0x91u,0x95u,0xe4u,0x79u,
    0xe7u,0xc8u,0x37u,0x6du,0x8du,0xd5u,0x4eu,0xa9u,0x6cu,0x56u,0xf4u,0xeau,0x65u,0x7au,0xaeu,0x08u,
    0xbau,0x78u,0x25u,0x2eu,0x1cu,0xa6u,0xb4u,0xc6u,0xe8u,0xddu,0x74u,0x1fu,0x4bu,0xbdu,0x8bu,0x8au,
    0x70u,0x3eu,0xb5u,0x66u,0x48u,0x03u,0xf6u,0x0eu,0x61u,0x35u,0x57u,0xb9u,0x86u,0xc1u,0x1du,0x9eu,
    0xe1u,0xf8u,0x98u,0x11u,0x69u,0xd9u,0x8eu,0x94u,0x9bu,0x1eu,0x87u,0xe9u,0xceu,0x55u,0x28u,0xdfu,
    0x8cu,0xa1u,0x89u,0x0du,0xbfu,0xe6u,0x42u,0x68u,0x41u,0x99u,0x2du,0x0fu,0xb0u,0x54u,0xbbu,0x16u
};

static const BYTE g_aes_rcon[11] = {
    0x00u, 0x01u, 0x02u, 0x04u, 0x08u, 0x10u, 0x20u, 0x40u, 0x80u, 0x1bu, 0x36u
};

INTERNAL BYTE cd_xtime(BYTE x) {
    return (BYTE)((x << 1) ^ (((x >> 7) & 1u) * 0x1bu));
}

INTERNAL void cd_aes_expand_key(const BYTE *key, DWORD key_len, BYTE rk[240], DWORD *rounds_out) {
    DWORD nk = key_len / 4u;
    DWORD nr = nk + 6u;
    DWORD total_words = 4u * (nr + 1u);
    DWORD i;

    cd_memcpy(rk, key, key_len);
    for (i = nk; i < total_words; ++i) {
        BYTE tmp[4];
        DWORD prev = (i - 1u) * 4u;
        DWORD src = (i - nk) * 4u;
        DWORD dst = i * 4u;
        cd_memcpy(tmp, rk + prev, 4u);
        if ((i % nk) == 0u) {
            BYTE t = tmp[0];
            tmp[0] = (BYTE)(g_aes_sbox[tmp[1]] ^ g_aes_rcon[i / nk]);
            tmp[1] = g_aes_sbox[tmp[2]];
            tmp[2] = g_aes_sbox[tmp[3]];
            tmp[3] = g_aes_sbox[t];
        } else if (nk > 6u && (i % nk) == 4u) {
            tmp[0] = g_aes_sbox[tmp[0]];
            tmp[1] = g_aes_sbox[tmp[1]];
            tmp[2] = g_aes_sbox[tmp[2]];
            tmp[3] = g_aes_sbox[tmp[3]];
        }
        rk[dst + 0u] = (BYTE)(rk[src + 0u] ^ tmp[0]);
        rk[dst + 1u] = (BYTE)(rk[src + 1u] ^ tmp[1]);
        rk[dst + 2u] = (BYTE)(rk[src + 2u] ^ tmp[2]);
        rk[dst + 3u] = (BYTE)(rk[src + 3u] ^ tmp[3]);
    }
    *rounds_out = nr;
}

INTERNAL void cd_aes_encrypt_block(const BYTE rk[240], DWORD nr,
                                   const BYTE in[AES_BLOCK_SIZE],
                                   BYTE out[AES_BLOCK_SIZE]) {
    BYTE s[16];
    BYTE t;
    DWORD r, i;

    for (i = 0u; i < 16u; ++i) {
        s[i] = (BYTE)(in[i] ^ rk[i]);
    }

    for (r = 1u; r <= nr; ++r) {
        for (i = 0u; i < 16u; ++i) {
            s[i] = g_aes_sbox[s[i]];
        }
        /* ShiftRows */
        t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
        t = s[2]; s[2] = s[10]; s[10] = t;
        t = s[6]; s[6] = s[14]; s[14] = t;
        t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;

        if (r < nr) {
            for (i = 0u; i < 16u; i += 4u) {
                BYTE a = s[i], b = s[i + 1u], c = s[i + 2u], d = s[i + 3u];
                BYTE x = (BYTE)(a ^ b ^ c ^ d);
                s[i]      = (BYTE)(a ^ x ^ cd_xtime((BYTE)(a ^ b)));
                s[i + 1u] = (BYTE)(b ^ x ^ cd_xtime((BYTE)(b ^ c)));
                s[i + 2u] = (BYTE)(c ^ x ^ cd_xtime((BYTE)(c ^ d)));
                s[i + 3u] = (BYTE)(d ^ x ^ cd_xtime((BYTE)(d ^ a)));
            }
        }
        for (i = 0u; i < 16u; ++i) {
            s[i] = (BYTE)(s[i] ^ rk[r * 16u + i]);
        }
    }
    cd_memcpy(out, s, AES_BLOCK_SIZE);
}

/* ---- RFC 3961 DR / DK for AES-128 and AES-256 ---- */

INTERNAL NTSTATUS cd_aes_dk(const BYTE *base_key, DWORD key_len,
                            const BYTE *constant, DWORD const_len,
                            BYTE *out_key) {
    BYTE rk[240];
    BYTE block[AES_BLOCK_SIZE];
    BYTE cipher[AES_BLOCK_SIZE];
    DWORD nr = 0u;
    DWORD produced = 0u;
    NTSTATUS st;

    if (base_key == NULL || out_key == NULL || constant == NULL || const_len == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (key_len != 16u && key_len != 32u) {
        return STATUS_INVALID_PARAMETER;
    }

    st = cd_nfold(constant, const_len, block, AES_BLOCK_SIZE);
    if (st != STATUS_SUCCESS) {
        return st;
    }

    cd_aes_expand_key(base_key, key_len, rk, &nr);
    while (produced < key_len) {
        DWORD take = key_len - produced;
        if (take > AES_BLOCK_SIZE) {
            take = AES_BLOCK_SIZE;
        }
        cd_aes_encrypt_block(rk, nr, block, cipher);
        cd_memcpy(out_key + produced, cipher, take);
        cd_memcpy(block, cipher, AES_BLOCK_SIZE);
        produced += take;
    }

    cd_memzero(rk, (DWORD)sizeof(rk));
    cd_memzero(block, AES_BLOCK_SIZE);
    cd_memzero(cipher, AES_BLOCK_SIZE);
    return STATUS_SUCCESS;
}

/* ---- ISO 3309 / IEEE 802.3 CRC-32 ---- */

INTERNAL DWORD cd_crc32_compute(const BYTE *data, DWORD len) {
    DWORD crc = 0xFFFFFFFFu;
    DWORD i, j;
    for (i = 0u; i < len; ++i) {
        crc ^= (DWORD)data[i];
        for (j = 0u; j < 8u; ++j) {
            if (crc & 1u) {
                crc = (crc >> 1) ^ 0xEDB88320u;
            } else {
                crc >>= 1;
            }
        }
    }
    return ~crc;
}

/* ---- Kerberos EType (KERB_ECRYPT) and Checksum (KERB_CHECKSUM) registry ---- */

typedef struct {
    BOOL  used;
    LONG  type;
    DWORD block_size;
    LONG  exportable_type;
    DWORD key_size;
    DWORD header_size;
    DWORD preferred_check_sum;
    DWORD attributes;
    char  name[CD_NAME_MAX];
} CdCSystemEntry;

typedef struct {
    BOOL  used;
    LONG  checksum_type;
    DWORD check_sum_size;
    DWORD attributes;
    char  name[CD_NAME_MAX];
} CdCheckSumEntry;

typedef struct {
    BOOL  used;
    DWORD id;
    DWORD flags;
    char  name[CD_NAME_MAX];
} CdRngEntry;

static CdCSystemEntry  g_csystems[CD_MAX_CSYSTEMS];
static CdCheckSumEntry g_checksums[CD_MAX_CHECKSUMS];
static CdRngEntry      g_rngs[CD_MAX_RNGS];
static BOOL            g_registry_init = FALSE;

static DWORD g_rng_state[4] = {
    0x243F6A88u, 0x85A308D3u, 0x13198A2Eu, 0x03707344u
};

INTERNAL void cd_add_builtin_csystem(LONG type, DWORD block_size, LONG exp_type,
                                   DWORD key_size, DWORD header_size,
                                   DWORD pref_cksum, DWORD attrs,
                                   const char *name) {
    DWORD i;
    for (i = 0u; i < CD_MAX_CSYSTEMS; ++i) {
        if (!g_csystems[i].used) {
            g_csystems[i].used = TRUE;
            g_csystems[i].type = type;
            g_csystems[i].block_size = block_size;
            g_csystems[i].exportable_type = exp_type;
            g_csystems[i].key_size = key_size;
            g_csystems[i].header_size = header_size;
            g_csystems[i].preferred_check_sum = pref_cksum;
            g_csystems[i].attributes = attrs;
            cd_strcpy_bounded(g_csystems[i].name, name, CD_NAME_MAX);
            return;
        }
    }
}

INTERNAL void cd_add_builtin_checksum(LONG type, DWORD size, DWORD attrs,
                                    const char *name) {
    DWORD i;
    for (i = 0u; i < CD_MAX_CHECKSUMS; ++i) {
        if (!g_checksums[i].used) {
            g_checksums[i].used = TRUE;
            g_checksums[i].checksum_type = type;
            g_checksums[i].check_sum_size = size;
            g_checksums[i].attributes = attrs;
            cd_strcpy_bounded(g_checksums[i].name, name, CD_NAME_MAX);
            return;
        }
    }
}

INTERNAL void cd_ensure_registry(void) {
    if (g_registry_init) {
        return;
    }
    g_registry_init = TRUE;

    /* Built-in Kerberos encryption types (modern cryptdll.dll order: strongest first). */
    cd_add_builtin_csystem(KERB_ETYPE_AES256_CTS_HMAC_SHA1_96, 16u,
                           KERB_ETYPE_AES256_CTS_HMAC_SHA1_96, 32u, 28u,
                           (DWORD)KERB_CHECKSUM_HMAC_SHA1_96_AES256, 0u,
                           "aes256-cts-hmac-sha1-96");
    cd_add_builtin_csystem(KERB_ETYPE_AES128_CTS_HMAC_SHA1_96, 16u,
                           KERB_ETYPE_AES128_CTS_HMAC_SHA1_96, 16u, 28u,
                           (DWORD)KERB_CHECKSUM_HMAC_SHA1_96_AES128, 0u,
                           "aes128-cts-hmac-sha1-96");
    cd_add_builtin_csystem(KERB_ETYPE_RC4_HMAC_NT, 1u,
                           KERB_ETYPE_RC4_HMAC_NT_EXP, 16u, 24u,
                           (DWORD)KERB_CHECKSUM_HMAC_MD5, 0u,
                           "rc4-hmac");
    cd_add_builtin_csystem(KERB_ETYPE_RC4_HMAC_NT_EXP, 1u,
                           KERB_ETYPE_RC4_HMAC_NT_EXP, 16u, 24u,
                           (DWORD)KERB_CHECKSUM_HMAC_MD5,
                           KERB_CSYSTEM_FLAG_EXPORTABLE,
                           "rc4-hmac-exp");
    cd_add_builtin_csystem(KERB_ETYPE_RC4_PLAIN, 1u,
                           KERB_ETYPE_RC4_PLAIN_EXP, 16u, 0u,
                           (DWORD)KERB_CHECKSUM_HMAC_MD5,
                           KERB_CSYSTEM_FLAG_NO_INTEGRITY,
                           "rc4-plain");
    cd_add_builtin_csystem(KERB_ETYPE_RC4_PLAIN_EXP, 1u,
                           KERB_ETYPE_RC4_PLAIN_EXP, 16u, 0u,
                           (DWORD)KERB_CHECKSUM_HMAC_MD5,
                           KERB_CSYSTEM_FLAG_NO_INTEGRITY | KERB_CSYSTEM_FLAG_EXPORTABLE,
                           "rc4-plain-exp");
    cd_add_builtin_csystem(KERB_ETYPE_DES_CBC_MD5, 8u,
                           KERB_ETYPE_DES_CBC_MD5, 8u, 24u,
                           (DWORD)KERB_CHECKSUM_MD5, 0u,
                           "des-cbc-md5");
    cd_add_builtin_csystem(KERB_ETYPE_DES_CBC_CRC, 8u,
                           KERB_ETYPE_DES_CBC_CRC, 8u, 12u,
                           (DWORD)KERB_CHECKSUM_CRC32, 0u,
                           "des-cbc-crc");
    cd_add_builtin_csystem(KERB_ETYPE_NULL, 1u,
                           KERB_ETYPE_NULL, 0u, 0u,
                           (DWORD)KERB_CHECKSUM_NONE,
                           KERB_CSYSTEM_FLAG_NO_INTEGRITY,
                           "null");

    /* Built-in Kerberos checksum types. */
    cd_add_builtin_checksum(KERB_CHECKSUM_HMAC_SHA1_96_AES256, 12u,
                            KERB_CHECKSUM_FLAG_KEYED, "hmac-sha1-96-aes256");
    cd_add_builtin_checksum(KERB_CHECKSUM_HMAC_SHA1_96_AES128, 12u,
                            KERB_CHECKSUM_FLAG_KEYED, "hmac-sha1-96-aes128");
    cd_add_builtin_checksum(KERB_CHECKSUM_HMAC_MD5, 16u,
                            KERB_CHECKSUM_FLAG_KEYED, "hmac-md5");
    cd_add_builtin_checksum(KERB_CHECKSUM_SHA1, 20u,
                            0u, "sha1");
    cd_add_builtin_checksum(KERB_CHECKSUM_MD5, 16u,
                            0u, "md5");
    cd_add_builtin_checksum(KERB_CHECKSUM_CRC32, 4u,
                            0u, "crc32");
    cd_add_builtin_checksum(KERB_CHECKSUM_NONE, 0u,
                            0u, "none");

    /* Built-in default RNG entry (CD_BUILTIN_RNG = 0). */
    g_rngs[0].used = TRUE;
    g_rngs[0].id = 0u;
    g_rngs[0].flags = 0u;
    cd_strcpy_bounded(g_rngs[0].name, "sha1-ctr-rng", CD_NAME_MAX);
}

/* ---- Exported Registry APIs (cryptdll.dll) ---- */

WASM_EXPORT void cryptdll_reset(void) {
    DWORD i;
    for (i = 0u; i < CD_MAX_CSYSTEMS; ++i) {
        g_csystems[i].used = FALSE;
    }
    for (i = 0u; i < CD_MAX_CHECKSUMS; ++i) {
        g_checksums[i].used = FALSE;
    }
    for (i = 0u; i < CD_MAX_RNGS; ++i) {
        g_rngs[i].used = FALSE;
    }
    for (i = 0u; i < CD_MAX_RC4_CTXS; ++i) {
        g_rc4_pool[i].used = FALSE;
    }
    for (i = 0u; i < CD_MAX_SHA1_CTXS; ++i) {
        g_sha1_pool[i].used = FALSE;
    }
    for (i = 0u; i < CD_MAX_MD4_CTXS; ++i) {
        g_md4_pool[i].used = FALSE;
    }
    g_registry_init = FALSE;
    g_scratch_off = 0u;
    g_rng_state[0] = 0x243F6A88u;
    g_rng_state[1] = 0x85A308D3u;
    g_rng_state[2] = 0x13198A2Eu;
    g_rng_state[3] = 0x03707344u;
    cd_ensure_registry();
}

WASM_EXPORT NTSTATUS CDLocateCSystem(LONG etype, DWORD *out_ptr) {
    DWORD i;
    cd_ensure_registry();
    if (out_ptr == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_ptr = 0u;
    for (i = 0u; i < CD_MAX_CSYSTEMS; ++i) {
        if (g_csystems[i].used && g_csystems[i].type == etype) {
            *out_ptr = (DWORD)(uintptr_t)&g_csystems[i];
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NOT_FOUND;
}

WASM_EXPORT NTSTATUS CDLocateCheckSum(LONG checksum_type, DWORD *out_ptr) {
    DWORD i;
    cd_ensure_registry();
    if (out_ptr == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_ptr = 0u;
    for (i = 0u; i < CD_MAX_CHECKSUMS; ++i) {
        if (g_checksums[i].used && g_checksums[i].checksum_type == checksum_type) {
            *out_ptr = (DWORD)(uintptr_t)&g_checksums[i];
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NOT_FOUND;
}

WASM_EXPORT NTSTATUS CDLocateRng(DWORD rng_id, DWORD *out_ptr) {
    DWORD i;
    cd_ensure_registry();
    if (out_ptr == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_ptr = 0u;
    for (i = 0u; i < CD_MAX_RNGS; ++i) {
        if (g_rngs[i].used && g_rngs[i].id == rng_id) {
            *out_ptr = (DWORD)(uintptr_t)&g_rngs[i];
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NOT_FOUND;
}

WASM_EXPORT NTSTATUS CDRegisterCSystem(LONG etype, DWORD block_size, LONG exp_type,
                                       DWORD key_size, DWORD header_size,
                                       DWORD preferred_check_sum, DWORD attributes,
                                       const char *name) {
    DWORD i;
    cd_ensure_registry();
    for (i = 0u; i < CD_MAX_CSYSTEMS; ++i) {
        if (g_csystems[i].used && g_csystems[i].type == etype) {
            return STATUS_OBJECT_NAME_EXISTS;
        }
    }
    for (i = 0u; i < CD_MAX_CSYSTEMS; ++i) {
        if (!g_csystems[i].used) {
            g_csystems[i].used = TRUE;
            g_csystems[i].type = etype;
            g_csystems[i].block_size = block_size;
            g_csystems[i].exportable_type = exp_type;
            g_csystems[i].key_size = key_size;
            g_csystems[i].header_size = header_size;
            g_csystems[i].preferred_check_sum = preferred_check_sum;
            g_csystems[i].attributes = attributes;
            cd_strcpy_bounded(g_csystems[i].name, name != NULL ? name : "custom", CD_NAME_MAX);
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NO_MEMORY;
}

WASM_EXPORT NTSTATUS CDRegisterCheckSum(LONG checksum_type, DWORD check_sum_size,
                                        DWORD attributes, const char *name) {
    DWORD i;
    cd_ensure_registry();
    for (i = 0u; i < CD_MAX_CHECKSUMS; ++i) {
        if (g_checksums[i].used && g_checksums[i].checksum_type == checksum_type) {
            return STATUS_OBJECT_NAME_EXISTS;
        }
    }
    for (i = 0u; i < CD_MAX_CHECKSUMS; ++i) {
        if (!g_checksums[i].used) {
            g_checksums[i].used = TRUE;
            g_checksums[i].checksum_type = checksum_type;
            g_checksums[i].check_sum_size = check_sum_size;
            g_checksums[i].attributes = attributes;
            cd_strcpy_bounded(g_checksums[i].name, name != NULL ? name : "custom", CD_NAME_MAX);
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NO_MEMORY;
}

WASM_EXPORT NTSTATUS CDRegisterRng(DWORD rng_id, DWORD flags, const char *name) {
    DWORD i;
    cd_ensure_registry();
    for (i = 0u; i < CD_MAX_RNGS; ++i) {
        if (g_rngs[i].used && g_rngs[i].id == rng_id) {
            return STATUS_OBJECT_NAME_EXISTS;
        }
    }
    for (i = 0u; i < CD_MAX_RNGS; ++i) {
        if (!g_rngs[i].used) {
            g_rngs[i].used = TRUE;
            g_rngs[i].id = rng_id;
            g_rngs[i].flags = flags;
            cd_strcpy_bounded(g_rngs[i].name, name != NULL ? name : "custom-rng", CD_NAME_MAX);
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NO_MEMORY;
}

WASM_EXPORT NTSTATUS CDBuildVect(DWORD *count_out, LONG *etypes_out, DWORD max_count) {
    DWORD i, n = 0u;
    cd_ensure_registry();
    if (count_out == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < CD_MAX_CSYSTEMS; ++i) {
        if (g_csystems[i].used) {
            if (etypes_out != NULL && n < max_count) {
                etypes_out[n] = g_csystems[i].type;
            }
            ++n;
        }
    }
    *count_out = n;
    if (etypes_out != NULL && max_count < n) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS CDBuildIntegrityVect(DWORD *count_out, LONG *csums_out, DWORD max_count) {
    DWORD i, n = 0u;
    cd_ensure_registry();
    if (count_out == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < CD_MAX_CHECKSUMS; ++i) {
        if (g_checksums[i].used) {
            if (csums_out != NULL && n < max_count) {
                csums_out[n] = g_checksums[i].checksum_type;
            }
            ++n;
        }
    }
    *count_out = n;
    if (csums_out != NULL && max_count < n) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS CDFindCommonCSystem(DWORD client_count, const LONG *client_etypes,
                                         DWORD server_count, const LONG *server_etypes,
                                         LONG *common_etype_out) {
    DWORD i, j;
    cd_ensure_registry();
    if (common_etype_out == NULL ||
        (client_count > 0u && client_etypes == NULL) ||
        (server_count > 0u && server_etypes == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    *common_etype_out = KERB_ETYPE_NULL;
    for (i = 0u; i < server_count; ++i) {
        for (j = 0u; j < client_count; ++j) {
            if (server_etypes[i] == client_etypes[j]) {
                DWORD ptr = 0u;
                if (CDLocateCSystem(server_etypes[i], &ptr) == STATUS_SUCCESS) {
                    *common_etype_out = server_etypes[i];
                    return STATUS_SUCCESS;
                }
            }
        }
    }
    return STATUS_NOT_FOUND;
}

WASM_EXPORT NTSTATUS CDGetCSystemInfo(LONG etype, DWORD *key_size, DWORD *block_size,
                                      DWORD *header_size, DWORD *pref_cksum,
                                      DWORD *attributes) {
    DWORD ptr = 0u;
    const CdCSystemEntry *e;
    NTSTATUS st = CDLocateCSystem(etype, &ptr);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    e = (const CdCSystemEntry *)(uintptr_t)ptr;
    if (key_size != NULL)    { *key_size = e->key_size; }
    if (block_size != NULL)  { *block_size = e->block_size; }
    if (header_size != NULL) { *header_size = e->header_size; }
    if (pref_cksum != NULL)  { *pref_cksum = e->preferred_check_sum; }
    if (attributes != NULL)  { *attributes = e->attributes; }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS CDGetCheckSumInfo(LONG checksum_type, DWORD *size_out,
                                       DWORD *attributes_out) {
    DWORD ptr = 0u;
    const CdCheckSumEntry *e;
    NTSTATUS st = CDLocateCheckSum(checksum_type, &ptr);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    e = (const CdCheckSumEntry *)(uintptr_t)ptr;
    if (size_out != NULL)       { *size_out = e->check_sum_size; }
    if (attributes_out != NULL) { *attributes_out = e->attributes; }
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD CDGetCSystemCount(void) {
    DWORD i, n = 0u;
    cd_ensure_registry();
    for (i = 0u; i < CD_MAX_CSYSTEMS; ++i) {
        if (g_csystems[i].used) {
            ++n;
        }
    }
    return n;
}

WASM_EXPORT DWORD CDGetCheckSumCount(void) {
    DWORD i, n = 0u;
    cd_ensure_registry();
    for (i = 0u; i < CD_MAX_CHECKSUMS; ++i) {
        if (g_checksums[i].used) {
            ++n;
        }
    }
    return n;
}

WASM_EXPORT NTSTATUS CDGenerateRandomBits(BYTE *buf, DWORD len) {
    BYTE seed[16];
    BYTE digest[SHA1_DIGEST_SIZE];
    DWORD produced = 0u;

    if (len > 0u && buf == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    while (produced < len) {
        DWORD take = len - produced;
        if (take > SHA1_DIGEST_SIZE) {
            take = SHA1_DIGEST_SIZE;
        }
        g_rng_state[0] += 1u;
        if (g_rng_state[0] == 0u) {
            g_rng_state[1] += 1u;
        }
        cd_store32_le(seed + 0u,  g_rng_state[0]);
        cd_store32_le(seed + 4u,  g_rng_state[1]);
        cd_store32_le(seed + 8u,  g_rng_state[2]);
        cd_store32_le(seed + 12u, g_rng_state[3]);
        cd_sha1_compute(seed, 16u, digest);
        cd_memcpy(buf + produced, digest, take);
        produced += take;
    }
    cd_memzero(seed, 16u);
    cd_memzero(digest, SHA1_DIGEST_SIZE);
    return STATUS_SUCCESS;
}

/* ---- Exported Crypto Primitives ---- */

WASM_EXPORT NTSTATUS cryptdll_nfold(const BYTE *in, DWORD in_len,
                                    BYTE *out, DWORD out_len) {
    return cd_nfold(in, in_len, out, out_len);
}

WASM_EXPORT NTSTATUS cryptdll_sha1(const BYTE *data, DWORD len, BYTE *digest20) {
    if (digest20 == NULL || (len > 0u && data == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_sha1_compute(data, len, digest20);
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD cryptdll_sha1_create(void) {
    DWORD i;
    for (i = 0u; i < CD_MAX_SHA1_CTXS; ++i) {
        if (!g_sha1_pool[i].used) {
            g_sha1_pool[i].used = TRUE;
            cd_sha1_init_ctx(&g_sha1_pool[i]);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT NTSTATUS cryptdll_sha1_update(DWORD handle, const BYTE *data, DWORD len) {
    if (handle == 0u || handle > CD_MAX_SHA1_CTXS || !g_sha1_pool[handle - 1u].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && data == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_sha1_update_ctx(&g_sha1_pool[handle - 1u], data, len);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS cryptdll_sha1_final(DWORD handle, BYTE *digest20) {
    if (handle == 0u || handle > CD_MAX_SHA1_CTXS || !g_sha1_pool[handle - 1u].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (digest20 == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_sha1_final_ctx(&g_sha1_pool[handle - 1u], digest20);
    cd_memzero((BYTE *)&g_sha1_pool[handle - 1u], (DWORD)sizeof(CdSha1Ctx));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS cryptdll_hmac_sha1(const BYTE *key, DWORD key_len,
                                        const BYTE *msg, DWORD msg_len,
                                        BYTE *mac20) {
    if (mac20 == NULL ||
        (key_len > 0u && key == NULL) ||
        (msg_len > 0u && msg == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_hmac_sha1_compute(key, key_len, msg, msg_len, mac20);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS cryptdll_pbkdf2_hmac_sha1(const BYTE *password, DWORD password_len,
                                               const BYTE *salt, DWORD salt_len,
                                               DWORD iterations,
                                               BYTE *dk, DWORD dk_len) {
    return cd_pbkdf2_hmac_sha1(password, password_len, salt, salt_len,
                               iterations, dk, dk_len);
}

WASM_EXPORT NTSTATUS cryptdll_md4(const BYTE *data, DWORD len, BYTE *digest16) {
    if (digest16 == NULL || (len > 0u && data == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_md4_compute(data, len, digest16);
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD cryptdll_md4_create(void) {
    DWORD i;
    for (i = 0u; i < CD_MAX_MD4_CTXS; ++i) {
        if (!g_md4_pool[i].used) {
            g_md4_pool[i].used = TRUE;
            cd_md4_init_ctx(&g_md4_pool[i]);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT NTSTATUS cryptdll_md4_update(DWORD handle, const BYTE *data, DWORD len) {
    if (handle == 0u || handle > CD_MAX_MD4_CTXS || !g_md4_pool[handle - 1u].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && data == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_md4_update_ctx(&g_md4_pool[handle - 1u], data, len);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS cryptdll_md4_final(DWORD handle, BYTE *digest16) {
    if (handle == 0u || handle > CD_MAX_MD4_CTXS || !g_md4_pool[handle - 1u].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (digest16 == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_md4_final_ctx(&g_md4_pool[handle - 1u], digest16);
    cd_memzero((BYTE *)&g_md4_pool[handle - 1u], (DWORD)sizeof(CdMd4Ctx));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS cryptdll_rc4_crypt(const BYTE *key, DWORD key_len,
                                        const BYTE *in, BYTE *out, DWORD len) {
    CdRc4Ctx ctx;
    if (key == NULL || key_len == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (len > 0u && (in == NULL || out == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_rc4_init_ctx(&ctx, key, key_len);
    if (len > 0u) {
        cd_rc4_crypt_ctx(&ctx, in, out, len);
    }
    cd_memzero((BYTE *)&ctx, (DWORD)sizeof(ctx));
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD cryptdll_rc4_create(const BYTE *key, DWORD key_len) {
    DWORD i;
    if (key == NULL || key_len == 0u) {
        return 0u;
    }
    for (i = 0u; i < CD_MAX_RC4_CTXS; ++i) {
        if (!g_rc4_pool[i].used) {
            g_rc4_pool[i].used = TRUE;
            cd_rc4_init_ctx(&g_rc4_pool[i], key, key_len);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT NTSTATUS cryptdll_rc4_update(DWORD handle, const BYTE *in, BYTE *out, DWORD len) {
    if (handle == 0u || handle > CD_MAX_RC4_CTXS || !g_rc4_pool[handle - 1u].used) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && (in == NULL || out == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (len > 0u) {
        cd_rc4_crypt_ctx(&g_rc4_pool[handle - 1u], in, out, len);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS cryptdll_rc4_destroy(DWORD handle) {
    if (handle == 0u || handle > CD_MAX_RC4_CTXS || !g_rc4_pool[handle - 1u].used) {
        return STATUS_INVALID_HANDLE;
    }
    cd_memzero((BYTE *)&g_rc4_pool[handle - 1u], (DWORD)sizeof(CdRc4Ctx));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS cryptdll_aes_dk(const BYTE *base_key, DWORD key_len,
                                     const BYTE *constant, DWORD const_len,
                                     BYTE *out_key) {
    return cd_aes_dk(base_key, key_len, constant, const_len, out_key);
}

WASM_EXPORT NTSTATUS cryptdll_aes_s2k(const BYTE *password, DWORD password_len,
                                      const BYTE *salt, DWORD salt_len,
                                      DWORD iterations, DWORD key_len,
                                      BYTE *out_key) {
    static const BYTE kerb_const[8] = { 'k', 'e', 'r', 'b', 'e', 'r', 'o', 's' };
    BYTE tkey[32];
    NTSTATUS st;

    if (key_len != 16u && key_len != 32u) {
        return STATUS_INVALID_PARAMETER;
    }
    st = cd_pbkdf2_hmac_sha1(password, password_len, salt, salt_len,
                             iterations, tkey, key_len);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    st = cd_aes_dk(tkey, key_len, kerb_const, 8u, out_key);
    cd_memzero(tkey, 32u);
    return st;
}

WASM_EXPORT NTSTATUS cryptdll_rc4_hmac_s2k_utf16le(const BYTE *utf16le_pwd,
                                                   DWORD byte_len,
                                                   BYTE *out_key16) {
    if (out_key16 == NULL || (byte_len > 0u && utf16le_pwd == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }
    cd_md4_compute(utf16le_pwd, byte_len, out_key16);
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD cryptdll_crc32(const BYTE *data, DWORD len) {
    if (len > 0u && data == NULL) {
        return 0u;
    }
    return cd_crc32_compute(data, len);
}

WASM_EXPORT DWORD cryptdll_ct_equal(const BYTE *a, const BYTE *b, DWORD len) {
    if (len == 0u) {
        return 1u;
    }
    if (a == NULL || b == NULL) {
        return 0u;
    }
    return cd_ct_memeq(a, b, len);
}
