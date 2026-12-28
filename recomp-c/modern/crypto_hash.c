/*
 * Standalone freestanding wasm32 cryptographic hash and KDF core.
 *
 * Backing libraries:
 *   - bcrypt.dll   (BCryptHash, BCryptCreateHash, BCryptHashData,
 *                   BCryptFinishHash, BCryptDeriveKeyPBKDF2, BCryptDeriveKey)
 *   - advapi32.dll (CryptCreateHash, CryptHashData, CryptGetHashParam,
 *                   CALG_MD5 / CALG_SHA1 / CALG_SHA_256 / CALG_SHA_512)
 *   - crypt32.dll  (CryptHashCertificate, digest verification core)
 *
 * Specifications:
 *   - RFC 1321:  The MD5 Message-Digest Algorithm
 *   - FIPS 180-4: Secure Hash Standard (SHA-1, SHA-256, SHA-512)
 *   - RFC 2104:  HMAC: Keyed-Hashing for Message Authentication (SHA-256, SHA-512)
 *   - RFC 5869:  HMAC-based Extract-and-Expand Key Derivation Function (HKDF-SHA256)
 *   - RFC 2898 / RFC 6070: PKCS #5 PBKDF2-HMAC-SHA256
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

/* ---- Algorithm IDs ---- */

#define CH_ALG_MD5     1u
#define CH_ALG_SHA1    2u
#define CH_ALG_SHA256  3u
#define CH_ALG_SHA512  4u

/* ---- Digest and block sizes (bytes) ---- */

#define CH_MD5_DIGEST_LEN     16u
#define CH_MD5_BLOCK_LEN      64u

#define CH_SHA1_DIGEST_LEN    20u
#define CH_SHA1_BLOCK_LEN     64u

#define CH_SHA256_DIGEST_LEN  32u
#define CH_SHA256_BLOCK_LEN   64u

#define CH_SHA512_DIGEST_LEN  64u
#define CH_SHA512_BLOCK_LEN   128u

#define CH_MAX_DIGEST_LEN     64u
#define CH_MAX_BLOCK_LEN      128u
#define CH_HKDF_MAX_OKM_LEN   (255u * CH_SHA256_DIGEST_LEN)

/* ---- Status / error codes ---- */

#define CH_OK                 0
#define CH_ERR_INVALID       -1
#define CH_ERR_BUFFER_SMALL  -2
#define CH_ERR_BAD_ALG       -3
#define CH_ERR_NO_HANDLE     -4
#define CH_ERR_BAD_HANDLE    -5
#define CH_ERR_TOO_LONG      -6
#define CH_ERR_FINALIZED     -7

/* ---- Version ---- */

#define CH_VERSION            0x00010000u

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

#define CH_IN_CAP    65536u
#define CH_KEY_CAP    4096u
#define CH_SALT_CAP   4096u
#define CH_INFO_CAP   4096u
#define CH_OUT_CAP   16384u

static BYTE g_in_buf[CH_IN_CAP];
static BYTE g_key_buf[CH_KEY_CAP];
static BYTE g_salt_buf[CH_SALT_CAP];
static BYTE g_info_buf[CH_INFO_CAP];
static BYTE g_out_buf[CH_OUT_CAP];
static LONG g_last_error = CH_OK;

/* ---- Internal freestanding memory helpers ---- */

INTERNAL void ch_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0; i < len; ++i) {
        vd[i] = src[i];
    }
}

INTERNAL void ch_fill_bytes(BYTE *dst, BYTE value, DWORD len) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0; i < len; ++i) {
        vd[i] = value;
    }
}

INTERNAL void ch_wipe_bytes(BYTE *dst, DWORD len) {
    ch_fill_bytes(dst, 0u, len);
}

INTERNAL DWORD ch_rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32u - n));
}

INTERNAL DWORD ch_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL QWORD ch_rotr64(QWORD x, DWORD n) {
    return (x >> n) | (x << (64u - n));
}

INTERNAL DWORD ch_load_le32(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void ch_store_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void ch_store_le64(BYTE *p, QWORD v) {
    ch_store_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    ch_store_le32(p + 4, (DWORD)(v >> 32));
}

INTERNAL DWORD ch_load_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           ((DWORD)p[3]);
}

INTERNAL void ch_store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL QWORD ch_load_be64(const BYTE *p) {
    return ((QWORD)ch_load_be32(p) << 32) | (QWORD)ch_load_be32(p + 4);
}

INTERNAL void ch_store_be64(BYTE *p, QWORD v) {
    ch_store_be32(p, (DWORD)(v >> 32));
    ch_store_be32(p + 4, (DWORD)(v & 0xFFFFFFFFu));
}

/* ============================================================================
 * MD5 (RFC 1321)
 * ============================================================================ */

typedef struct {
    DWORD state[4];
    QWORD bit_len;
    BYTE  buf[64];
    DWORD buf_len;
} ChMd5Ctx;

static const DWORD k_md5_k[64] = {
    0xd76aa478u, 0xe8c7b756u, 0x242070dbu, 0xc1bdceeeu,
    0xf57c0fafu, 0x4787c62au, 0xa8304613u, 0xfd469501u,
    0x698098d8u, 0x8b44f7afu, 0xffff5bb1u, 0x895cd7beu,
    0x6b901122u, 0xfd987193u, 0xa679438eu, 0x49b40821u,
    0xf61e2562u, 0xc040b340u, 0x265e5a51u, 0xe9b6c7aau,
    0xd62f105du, 0x02441453u, 0xd8a1e681u, 0xe7d3fbc8u,
    0x21e1cde6u, 0xc33707d6u, 0xf4d50d87u, 0x455a14edu,
    0xa9e3e905u, 0xfcefa3f8u, 0x676f02d9u, 0x8d2a4c8au,
    0xfffa3942u, 0x8771f681u, 0x6d9d6122u, 0xfde5380cu,
    0xa4beea44u, 0x4bdecfa9u, 0xf6bb4b60u, 0xbebfbc70u,
    0x289b7ec6u, 0xeaa127fau, 0xd4ef3085u, 0x04881d05u,
    0xd9d4d039u, 0xe6db99e5u, 0x1fa27cf8u, 0xc4ac5665u,
    0xf4292244u, 0x432aff97u, 0xab9423a7u, 0xfc93a039u,
    0x655b59c3u, 0x8f0ccc92u, 0xffeff47du, 0x85845dd1u,
    0x6fa87e4fu, 0xfe2ce6e0u, 0xa3014314u, 0x4e0811a1u,
    0xf7537e82u, 0xbd3af235u, 0x2ad7d2bbu, 0xeb86d391u
};

static const BYTE k_md5_s[64] = {
    7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,
    5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,
    4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,
    6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u
};

INTERNAL void md5_compress(DWORD state[4], const BYTE block[64]) {
    DWORD m[16];
    DWORD a = state[0];
    DWORD b = state[1];
    DWORD c = state[2];
    DWORD d = state[3];
    DWORD i;

    for (i = 0; i < 16u; ++i) {
        m[i] = ch_load_le32(block + i * 4u);
    }

    for (i = 0; i < 64u; ++i) {
        DWORD f;
        DWORD g;
        DWORD tmp;
        if (i < 16u) {
            f = (b & c) | ((~b) & d);
            g = i;
        } else if (i < 32u) {
            f = (d & b) | ((~d) & c);
            g = (5u * i + 1u) & 15u;
        } else if (i < 48u) {
            f = b ^ c ^ d;
            g = (3u * i + 5u) & 15u;
        } else {
            f = c ^ (b | (~d));
            g = (7u * i) & 15u;
        }
        tmp = d;
        d = c;
        c = b;
        b = b + ch_rotl32(a + f + k_md5_k[i] + m[g], (DWORD)k_md5_s[i]);
        a = tmp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
}

INTERNAL void md5_init_ctx(ChMd5Ctx *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xefcdab89u;
    ctx->state[2] = 0x98badcfeu;
    ctx->state[3] = 0x10325476u;
    ctx->bit_len = 0u;
    ctx->buf_len = 0u;
}

INTERNAL void md5_update_ctx(ChMd5Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD offset = 0u;
    if (len == 0u) {
        return;
    }
    ctx->bit_len += (QWORD)len * 8u;
    while (offset < len) {
        DWORD take = 64u - ctx->buf_len;
        if (take > len - offset) {
            take = len - offset;
        }
        ch_copy_bytes(ctx->buf + ctx->buf_len, data + offset, take);
        ctx->buf_len += take;
        offset += take;
        if (ctx->buf_len == 64u) {
            md5_compress(ctx->state, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
}

INTERNAL void md5_final_ctx(ChMd5Ctx *ctx, BYTE out[CH_MD5_DIGEST_LEN]) {
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 64u - ctx->buf_len);
        md5_compress(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 56u - ctx->buf_len);
    ch_store_le64(ctx->buf + 56u, ctx->bit_len);
    md5_compress(ctx->state, ctx->buf);
    for (i = 0; i < 4u; ++i) {
        ch_store_le32(out + i * 4u, ctx->state[i]);
    }
    ch_wipe_bytes((BYTE *)ctx, (DWORD)sizeof(*ctx));
}

/* ============================================================================
 * SHA-1 (FIPS 180-4)
 * ============================================================================ */

typedef struct {
    DWORD state[5];
    QWORD bit_len;
    BYTE  buf[64];
    DWORD buf_len;
} ChSha1Ctx;

INTERNAL void sha1_compress(DWORD state[5], const BYTE block[64]) {
    DWORD w[80];
    DWORD a, b, c, d, e;
    DWORD i;

    for (i = 0; i < 16u; ++i) {
        w[i] = ch_load_be32(block + i * 4u);
    }
    for (i = 16u; i < 80u; ++i) {
        w[i] = ch_rotl32(w[i - 3u] ^ w[i - 8u] ^ w[i - 14u] ^ w[i - 16u], 1u);
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];

    for (i = 0; i < 80u; ++i) {
        DWORD f;
        DWORD k;
        DWORD tmp;
        if (i < 20u) {
            f = (b & c) | ((~b) & d);
            k = 0x5a827999u;
        } else if (i < 40u) {
            f = b ^ c ^ d;
            k = 0x6ed9eba1u;
        } else if (i < 60u) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8f1bbcdcu;
        } else {
            f = b ^ c ^ d;
            k = 0xca62c1d6u;
        }
        tmp = ch_rotl32(a, 5u) + f + e + k + w[i];
        e = d;
        d = c;
        c = ch_rotl32(b, 30u);
        b = a;
        a = tmp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
}

INTERNAL void sha1_init_ctx(ChSha1Ctx *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xefcdab89u;
    ctx->state[2] = 0x98badcfeu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xc3d2e1f0u;
    ctx->bit_len = 0u;
    ctx->buf_len = 0u;
}

INTERNAL void sha1_update_ctx(ChSha1Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD offset = 0u;
    if (len == 0u) {
        return;
    }
    ctx->bit_len += (QWORD)len * 8u;
    while (offset < len) {
        DWORD take = 64u - ctx->buf_len;
        if (take > len - offset) {
            take = len - offset;
        }
        ch_copy_bytes(ctx->buf + ctx->buf_len, data + offset, take);
        ctx->buf_len += take;
        offset += take;
        if (ctx->buf_len == 64u) {
            sha1_compress(ctx->state, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
}

INTERNAL void sha1_final_ctx(ChSha1Ctx *ctx, BYTE out[CH_SHA1_DIGEST_LEN]) {
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 64u - ctx->buf_len);
        sha1_compress(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 56u - ctx->buf_len);
    ch_store_be64(ctx->buf + 56u, ctx->bit_len);
    sha1_compress(ctx->state, ctx->buf);
    for (i = 0; i < 5u; ++i) {
        ch_store_be32(out + i * 4u, ctx->state[i]);
    }
    ch_wipe_bytes((BYTE *)ctx, (DWORD)sizeof(*ctx));
}

/* ============================================================================
 * SHA-256 (FIPS 180-4)
 * ============================================================================ */

typedef struct {
    DWORD state[8];
    QWORD bit_len;
    BYTE  buf[64];
    DWORD buf_len;
} ChSha256Ctx;

static const DWORD k_sha256_k[64] = {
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

INTERNAL void sha256_compress(DWORD state[8], const BYTE block[64]) {
    DWORD w[64];
    DWORD a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0; i < 16u; ++i) {
        w[i] = ch_load_be32(block + i * 4u);
    }
    for (i = 16u; i < 64u; ++i) {
        DWORD s0 = ch_rotr32(w[i - 15u], 7u) ^ ch_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        DWORD s1 = ch_rotr32(w[i - 2u], 17u) ^ ch_rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];
    f = state[5];
    g = state[6];
    h = state[7];

    for (i = 0; i < 64u; ++i) {
        DWORD S1 = ch_rotr32(e, 6u) ^ ch_rotr32(e, 11u) ^ ch_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + k_sha256_k[i] + w[i];
        DWORD S0 = ch_rotr32(a, 2u) ^ ch_rotr32(a, 13u) ^ ch_rotr32(a, 22u);
        DWORD maj = (a & b) ^ (a & c) ^ (b & c);
        DWORD temp2 = S0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
    state[5] += f;
    state[6] += g;
    state[7] += h;
}

INTERNAL void sha256_init_ctx(ChSha256Ctx *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bit_len = 0u;
    ctx->buf_len = 0u;
}

INTERNAL void sha256_update_ctx(ChSha256Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD offset = 0u;
    if (len == 0u) {
        return;
    }
    ctx->bit_len += (QWORD)len * 8u;
    while (offset < len) {
        DWORD take = 64u - ctx->buf_len;
        if (take > len - offset) {
            take = len - offset;
        }
        ch_copy_bytes(ctx->buf + ctx->buf_len, data + offset, take);
        ctx->buf_len += take;
        offset += take;
        if (ctx->buf_len == 64u) {
            sha256_compress(ctx->state, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
}

INTERNAL void sha256_final_ctx(ChSha256Ctx *ctx, BYTE out[CH_SHA256_DIGEST_LEN]) {
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 64u - ctx->buf_len);
        sha256_compress(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 56u - ctx->buf_len);
    ch_store_be64(ctx->buf + 56u, ctx->bit_len);
    sha256_compress(ctx->state, ctx->buf);
    for (i = 0; i < 8u; ++i) {
        ch_store_be32(out + i * 4u, ctx->state[i]);
    }
    ch_wipe_bytes((BYTE *)ctx, (DWORD)sizeof(*ctx));
}

/* ============================================================================
 * SHA-512 (FIPS 180-4)
 * ============================================================================ */

typedef struct {
    QWORD state[8];
    QWORD bit_len_lo;
    QWORD bit_len_hi;
    BYTE  buf[128];
    DWORD buf_len;
} ChSha512Ctx;

static const QWORD k_sha512_k[80] = {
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

INTERNAL void sha512_compress(QWORD state[8], const BYTE block[128]) {
    QWORD w[80];
    QWORD a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0; i < 16u; ++i) {
        w[i] = ch_load_be64(block + i * 8u);
    }
    for (i = 16u; i < 80u; ++i) {
        QWORD s0 = ch_rotr64(w[i - 15u], 1u) ^ ch_rotr64(w[i - 15u], 8u) ^ (w[i - 15u] >> 7);
        QWORD s1 = ch_rotr64(w[i - 2u], 19u) ^ ch_rotr64(w[i - 2u], 61u) ^ (w[i - 2u] >> 6);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];
    f = state[5];
    g = state[6];
    h = state[7];

    for (i = 0; i < 80u; ++i) {
        QWORD S1 = ch_rotr64(e, 14u) ^ ch_rotr64(e, 18u) ^ ch_rotr64(e, 41u);
        QWORD ch = (e & f) ^ ((~e) & g);
        QWORD temp1 = h + S1 + ch + k_sha512_k[i] + w[i];
        QWORD S0 = ch_rotr64(a, 28u) ^ ch_rotr64(a, 34u) ^ ch_rotr64(a, 39u);
        QWORD maj = (a & b) ^ (a & c) ^ (b & c);
        QWORD temp2 = S0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
    state[5] += f;
    state[6] += g;
    state[7] += h;
}

INTERNAL void sha512_init_ctx(ChSha512Ctx *ctx) {
    ctx->state[0] = 0x6a09e667f3bcc908ULL;
    ctx->state[1] = 0xbb67ae8584caa73bULL;
    ctx->state[2] = 0x3c6ef372fe94f82bULL;
    ctx->state[3] = 0xa54ff53a5f1d36f1ULL;
    ctx->state[4] = 0x510e527fade682d1ULL;
    ctx->state[5] = 0x9b05688c2b3e6c1fULL;
    ctx->state[6] = 0x1f83d9abfb41bd6bULL;
    ctx->state[7] = 0x5be0cd19137e2179ULL;
    ctx->bit_len_lo = 0u;
    ctx->bit_len_hi = 0u;
    ctx->buf_len = 0u;
}

INTERNAL void sha512_update_ctx(ChSha512Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD offset = 0u;
    QWORD add_bits;
    QWORD prev_lo;
    if (len == 0u) {
        return;
    }
    add_bits = (QWORD)len << 3;
    prev_lo = ctx->bit_len_lo;
    ctx->bit_len_lo += add_bits;
    if (ctx->bit_len_lo < prev_lo) {
        ctx->bit_len_hi += 1u;
    }
    ctx->bit_len_hi += ((QWORD)len >> 61);
    while (offset < len) {
        DWORD take = 128u - ctx->buf_len;
        if (take > len - offset) {
            take = len - offset;
        }
        ch_copy_bytes(ctx->buf + ctx->buf_len, data + offset, take);
        ctx->buf_len += take;
        offset += take;
        if (ctx->buf_len == 128u) {
            sha512_compress(ctx->state, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
}

INTERNAL void sha512_final_ctx(ChSha512Ctx *ctx, BYTE out[CH_SHA512_DIGEST_LEN]) {
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 112u) {
        ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 128u - ctx->buf_len);
        sha512_compress(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    ch_fill_bytes(ctx->buf + ctx->buf_len, 0u, 112u - ctx->buf_len);
    ch_store_be64(ctx->buf + 112u, ctx->bit_len_hi);
    ch_store_be64(ctx->buf + 120u, ctx->bit_len_lo);
    sha512_compress(ctx->state, ctx->buf);
    for (i = 0; i < 8u; ++i) {
        ch_store_be64(out + i * 8u, ctx->state[i]);
    }
    ch_wipe_bytes((BYTE *)ctx, (DWORD)sizeof(*ctx));
}

/* ============================================================================
 * HMAC-SHA256 / HMAC-SHA512 (RFC 2104)
 * ============================================================================ */

typedef struct {
    ChSha256Ctx inner;
    ChSha256Ctx outer;
} ChHmacSha256Ctx;

typedef struct {
    ChSha512Ctx inner;
    ChSha512Ctx outer;
} ChHmacSha512Ctx;

INTERNAL void hmac_sha256_init_ctx(ChHmacSha256Ctx *ctx, const BYTE *key, DWORD key_len) {
    BYTE k_block[CH_SHA256_BLOCK_LEN];
    BYTE pad[CH_SHA256_BLOCK_LEN];
    DWORD i;

    ch_wipe_bytes(k_block, CH_SHA256_BLOCK_LEN);
    if (key_len > CH_SHA256_BLOCK_LEN) {
        ChSha256Ctx hk;
        sha256_init_ctx(&hk);
        sha256_update_ctx(&hk, key, key_len);
        sha256_final_ctx(&hk, k_block);
    } else if (key_len > 0u) {
        ch_copy_bytes(k_block, key, key_len);
    }

    for (i = 0; i < CH_SHA256_BLOCK_LEN; ++i) {
        pad[i] = (BYTE)(k_block[i] ^ 0x36u);
    }
    sha256_init_ctx(&ctx->inner);
    sha256_update_ctx(&ctx->inner, pad, CH_SHA256_BLOCK_LEN);

    for (i = 0; i < CH_SHA256_BLOCK_LEN; ++i) {
        pad[i] = (BYTE)(k_block[i] ^ 0x5cu);
    }
    sha256_init_ctx(&ctx->outer);
    sha256_update_ctx(&ctx->outer, pad, CH_SHA256_BLOCK_LEN);

    ch_wipe_bytes(k_block, CH_SHA256_BLOCK_LEN);
    ch_wipe_bytes(pad, CH_SHA256_BLOCK_LEN);
}

INTERNAL void hmac_sha256_final_ctx(ChHmacSha256Ctx *ctx, BYTE out[CH_SHA256_DIGEST_LEN]) {
    BYTE inner_hash[CH_SHA256_DIGEST_LEN];
    sha256_final_ctx(&ctx->inner, inner_hash);
    sha256_update_ctx(&ctx->outer, inner_hash, CH_SHA256_DIGEST_LEN);
    sha256_final_ctx(&ctx->outer, out);
    ch_wipe_bytes(inner_hash, CH_SHA256_DIGEST_LEN);
}

INTERNAL void hmac_sha512_init_ctx(ChHmacSha512Ctx *ctx, const BYTE *key, DWORD key_len) {
    BYTE k_block[CH_SHA512_BLOCK_LEN];
    BYTE pad[CH_SHA512_BLOCK_LEN];
    DWORD i;

    ch_wipe_bytes(k_block, CH_SHA512_BLOCK_LEN);
    if (key_len > CH_SHA512_BLOCK_LEN) {
        ChSha512Ctx hk;
        sha512_init_ctx(&hk);
        sha512_update_ctx(&hk, key, key_len);
        sha512_final_ctx(&hk, k_block);
    } else if (key_len > 0u) {
        ch_copy_bytes(k_block, key, key_len);
    }

    for (i = 0; i < CH_SHA512_BLOCK_LEN; ++i) {
        pad[i] = (BYTE)(k_block[i] ^ 0x36u);
    }
    sha512_init_ctx(&ctx->inner);
    sha512_update_ctx(&ctx->inner, pad, CH_SHA512_BLOCK_LEN);

    for (i = 0; i < CH_SHA512_BLOCK_LEN; ++i) {
        pad[i] = (BYTE)(k_block[i] ^ 0x5cu);
    }
    sha512_init_ctx(&ctx->outer);
    sha512_update_ctx(&ctx->outer, pad, CH_SHA512_BLOCK_LEN);

    ch_wipe_bytes(k_block, CH_SHA512_BLOCK_LEN);
    ch_wipe_bytes(pad, CH_SHA512_BLOCK_LEN);
}

INTERNAL void hmac_sha512_final_ctx(ChHmacSha512Ctx *ctx, BYTE out[CH_SHA512_DIGEST_LEN]) {
    BYTE inner_hash[CH_SHA512_DIGEST_LEN];
    sha512_final_ctx(&ctx->inner, inner_hash);
    sha512_update_ctx(&ctx->outer, inner_hash, CH_SHA512_DIGEST_LEN);
    sha512_final_ctx(&ctx->outer, out);
    ch_wipe_bytes(inner_hash, CH_SHA512_DIGEST_LEN);
}

/* ============================================================================
 * Static streaming context pools (0 heap allocation)
 * ============================================================================ */

#define CH_POOL_SIZE 8u

typedef struct {
    DWORD in_use;
    DWORD finalized;
    DWORD alg_id;
    union {
        ChMd5Ctx    md5;
        ChSha1Ctx   sha1;
        ChSha256Ctx sha256;
        ChSha512Ctx sha512;
    } u;
} ChHashSlot;

typedef struct {
    DWORD in_use;
    DWORD finalized;
    DWORD alg_id;
    union {
        ChHmacSha256Ctx h256;
        ChHmacSha512Ctx h512;
    } u;
} ChHmacSlot;

static ChHashSlot g_hash_pool[CH_POOL_SIZE];
static ChHmacSlot g_hmac_pool[CH_POOL_SIZE];

/* ============================================================================
 * Exported scratch buffer & info API
 * ============================================================================ */

WASM_EXPORT DWORD ch_version(void) {
    return CH_VERSION;
}

WASM_EXPORT LONG ch_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT BYTE *ch_get_in_buf(void)   { return g_in_buf; }
WASM_EXPORT DWORD ch_get_in_cap(void)   { return CH_IN_CAP; }
WASM_EXPORT BYTE *ch_get_key_buf(void)  { return g_key_buf; }
WASM_EXPORT DWORD ch_get_key_cap(void)  { return CH_KEY_CAP; }
WASM_EXPORT BYTE *ch_get_salt_buf(void) { return g_salt_buf; }
WASM_EXPORT DWORD ch_get_salt_cap(void) { return CH_SALT_CAP; }
WASM_EXPORT BYTE *ch_get_info_buf(void) { return g_info_buf; }
WASM_EXPORT DWORD ch_get_info_cap(void) { return CH_INFO_CAP; }
WASM_EXPORT BYTE *ch_get_out_buf(void)  { return g_out_buf; }
WASM_EXPORT DWORD ch_get_out_cap(void)  { return CH_OUT_CAP; }

WASM_EXPORT DWORD ch_hash_digest_len(DWORD alg_id) {
    switch (alg_id) {
        case CH_ALG_MD5:    return CH_MD5_DIGEST_LEN;
        case CH_ALG_SHA1:   return CH_SHA1_DIGEST_LEN;
        case CH_ALG_SHA256: return CH_SHA256_DIGEST_LEN;
        case CH_ALG_SHA512: return CH_SHA512_DIGEST_LEN;
        default:            return 0u;
    }
}

WASM_EXPORT DWORD ch_hash_block_len(DWORD alg_id) {
    switch (alg_id) {
        case CH_ALG_MD5:    return CH_MD5_BLOCK_LEN;
        case CH_ALG_SHA1:   return CH_SHA1_BLOCK_LEN;
        case CH_ALG_SHA256: return CH_SHA256_BLOCK_LEN;
        case CH_ALG_SHA512: return CH_SHA512_BLOCK_LEN;
        default:            return 0u;
    }
}

/* ============================================================================
 * Exported one-shot hash API
 * ============================================================================ */

WASM_EXPORT LONG ch_md5(const BYTE *data, DWORD len, BYTE *out16) {
    ChMd5Ctx ctx;
    if (out16 == NULL || (data == NULL && len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    md5_init_ctx(&ctx);
    md5_update_ctx(&ctx, data, len);
    md5_final_ctx(&ctx, out16);
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_sha1(const BYTE *data, DWORD len, BYTE *out20) {
    ChSha1Ctx ctx;
    if (out20 == NULL || (data == NULL && len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    sha1_init_ctx(&ctx);
    sha1_update_ctx(&ctx, data, len);
    sha1_final_ctx(&ctx, out20);
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_sha256(const BYTE *data, DWORD len, BYTE *out32) {
    ChSha256Ctx ctx;
    if (out32 == NULL || (data == NULL && len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    sha256_init_ctx(&ctx);
    sha256_update_ctx(&ctx, data, len);
    sha256_final_ctx(&ctx, out32);
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_sha512(const BYTE *data, DWORD len, BYTE *out64) {
    ChSha512Ctx ctx;
    if (out64 == NULL || (data == NULL && len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    sha512_init_ctx(&ctx);
    sha512_update_ctx(&ctx, data, len);
    sha512_final_ctx(&ctx, out64);
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_hash_oneshot(DWORD alg_id, const BYTE *data, DWORD len, BYTE *out, DWORD out_cap) {
    DWORD dlen = ch_hash_digest_len(alg_id);
    if (dlen == 0u) {
        g_last_error = CH_ERR_BAD_ALG;
        return CH_ERR_BAD_ALG;
    }
    if (out == NULL || (data == NULL && len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (out_cap < dlen) {
        g_last_error = CH_ERR_BUFFER_SMALL;
        return CH_ERR_BUFFER_SMALL;
    }
    switch (alg_id) {
        case CH_ALG_MD5:    return ch_md5(data, len, out);
        case CH_ALG_SHA1:   return ch_sha1(data, len, out);
        case CH_ALG_SHA256: return ch_sha256(data, len, out);
        case CH_ALG_SHA512: return ch_sha512(data, len, out);
        default:
            g_last_error = CH_ERR_BAD_ALG;
            return CH_ERR_BAD_ALG;
    }
}

/* ============================================================================
 * Exported streaming hash API
 * ============================================================================ */

WASM_EXPORT LONG ch_hash_init(DWORD alg_id) {
    DWORD i;
    if (ch_hash_digest_len(alg_id) == 0u) {
        g_last_error = CH_ERR_BAD_ALG;
        return CH_ERR_BAD_ALG;
    }
    for (i = 0; i < CH_POOL_SIZE; ++i) {
        if (!g_hash_pool[i].in_use) {
            g_hash_pool[i].in_use = 1u;
            g_hash_pool[i].finalized = 0u;
            g_hash_pool[i].alg_id = alg_id;
            switch (alg_id) {
                case CH_ALG_MD5:    md5_init_ctx(&g_hash_pool[i].u.md5); break;
                case CH_ALG_SHA1:   sha1_init_ctx(&g_hash_pool[i].u.sha1); break;
                case CH_ALG_SHA256: sha256_init_ctx(&g_hash_pool[i].u.sha256); break;
                case CH_ALG_SHA512: sha512_init_ctx(&g_hash_pool[i].u.sha512); break;
                default: break;
            }
            g_last_error = CH_OK;
            return (LONG)i;
        }
    }
    g_last_error = CH_ERR_NO_HANDLE;
    return CH_ERR_NO_HANDLE;
}

WASM_EXPORT LONG ch_hash_update(LONG handle, const BYTE *data, DWORD len) {
    ChHashSlot *slot;
    if (handle < 0 || (DWORD)handle >= CH_POOL_SIZE || !g_hash_pool[handle].in_use) {
        g_last_error = CH_ERR_BAD_HANDLE;
        return CH_ERR_BAD_HANDLE;
    }
    slot = &g_hash_pool[handle];
    if (slot->finalized) {
        g_last_error = CH_ERR_FINALIZED;
        return CH_ERR_FINALIZED;
    }
    if (data == NULL && len > 0u) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    switch (slot->alg_id) {
        case CH_ALG_MD5:    md5_update_ctx(&slot->u.md5, data, len); break;
        case CH_ALG_SHA1:   sha1_update_ctx(&slot->u.sha1, data, len); break;
        case CH_ALG_SHA256: sha256_update_ctx(&slot->u.sha256, data, len); break;
        case CH_ALG_SHA512: sha512_update_ctx(&slot->u.sha512, data, len); break;
        default:
            g_last_error = CH_ERR_BAD_ALG;
            return CH_ERR_BAD_ALG;
    }
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_hash_final(LONG handle, BYTE *out, DWORD out_cap) {
    ChHashSlot *slot;
    DWORD dlen;
    if (handle < 0 || (DWORD)handle >= CH_POOL_SIZE || !g_hash_pool[handle].in_use) {
        g_last_error = CH_ERR_BAD_HANDLE;
        return CH_ERR_BAD_HANDLE;
    }
    slot = &g_hash_pool[handle];
    if (slot->finalized) {
        g_last_error = CH_ERR_FINALIZED;
        return CH_ERR_FINALIZED;
    }
    dlen = ch_hash_digest_len(slot->alg_id);
    if (out == NULL) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (out_cap < dlen) {
        g_last_error = CH_ERR_BUFFER_SMALL;
        return CH_ERR_BUFFER_SMALL;
    }
    switch (slot->alg_id) {
        case CH_ALG_MD5:    md5_final_ctx(&slot->u.md5, out); break;
        case CH_ALG_SHA1:   sha1_final_ctx(&slot->u.sha1, out); break;
        case CH_ALG_SHA256: sha256_final_ctx(&slot->u.sha256, out); break;
        case CH_ALG_SHA512: sha512_final_ctx(&slot->u.sha512, out); break;
        default:
            g_last_error = CH_ERR_BAD_ALG;
            return CH_ERR_BAD_ALG;
    }
    slot->finalized = 1u;
    g_last_error = CH_OK;
    return (LONG)dlen;
}

WASM_EXPORT LONG ch_hash_free(LONG handle) {
    if (handle < 0 || (DWORD)handle >= CH_POOL_SIZE) {
        g_last_error = CH_ERR_BAD_HANDLE;
        return CH_ERR_BAD_HANDLE;
    }
    ch_wipe_bytes((BYTE *)&g_hash_pool[handle], (DWORD)sizeof(g_hash_pool[handle]));
    g_last_error = CH_OK;
    return CH_OK;
}

/* ============================================================================
 * Exported HMAC one-shot and streaming API (RFC 2104)
 * ============================================================================ */

WASM_EXPORT LONG ch_hmac_sha256(
    const BYTE *key, DWORD key_len,
    const BYTE *data, DWORD data_len,
    BYTE *out32
) {
    ChHmacSha256Ctx ctx;
    if (out32 == NULL || (key == NULL && key_len > 0u) || (data == NULL && data_len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    hmac_sha256_init_ctx(&ctx, key, key_len);
    sha256_update_ctx(&ctx.inner, data, data_len);
    hmac_sha256_final_ctx(&ctx, out32);
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_hmac_sha512(
    const BYTE *key, DWORD key_len,
    const BYTE *data, DWORD data_len,
    BYTE *out64
) {
    ChHmacSha512Ctx ctx;
    if (out64 == NULL || (key == NULL && key_len > 0u) || (data == NULL && data_len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    hmac_sha512_init_ctx(&ctx, key, key_len);
    sha512_update_ctx(&ctx.inner, data, data_len);
    hmac_sha512_final_ctx(&ctx, out64);
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_hmac_init(DWORD alg_id, const BYTE *key, DWORD key_len) {
    DWORD i;
    if (alg_id != CH_ALG_SHA256 && alg_id != CH_ALG_SHA512) {
        g_last_error = CH_ERR_BAD_ALG;
        return CH_ERR_BAD_ALG;
    }
    if (key == NULL && key_len > 0u) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    for (i = 0; i < CH_POOL_SIZE; ++i) {
        if (!g_hmac_pool[i].in_use) {
            g_hmac_pool[i].in_use = 1u;
            g_hmac_pool[i].finalized = 0u;
            g_hmac_pool[i].alg_id = alg_id;
            if (alg_id == CH_ALG_SHA256) {
                hmac_sha256_init_ctx(&g_hmac_pool[i].u.h256, key, key_len);
            } else {
                hmac_sha512_init_ctx(&g_hmac_pool[i].u.h512, key, key_len);
            }
            g_last_error = CH_OK;
            return (LONG)i;
        }
    }
    g_last_error = CH_ERR_NO_HANDLE;
    return CH_ERR_NO_HANDLE;
}

WASM_EXPORT LONG ch_hmac_update(LONG handle, const BYTE *data, DWORD len) {
    ChHmacSlot *slot;
    if (handle < 0 || (DWORD)handle >= CH_POOL_SIZE || !g_hmac_pool[handle].in_use) {
        g_last_error = CH_ERR_BAD_HANDLE;
        return CH_ERR_BAD_HANDLE;
    }
    slot = &g_hmac_pool[handle];
    if (slot->finalized) {
        g_last_error = CH_ERR_FINALIZED;
        return CH_ERR_FINALIZED;
    }
    if (data == NULL && len > 0u) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (slot->alg_id == CH_ALG_SHA256) {
        sha256_update_ctx(&slot->u.h256.inner, data, len);
    } else {
        sha512_update_ctx(&slot->u.h512.inner, data, len);
    }
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_hmac_final(LONG handle, BYTE *out, DWORD out_cap) {
    ChHmacSlot *slot;
    DWORD dlen;
    if (handle < 0 || (DWORD)handle >= CH_POOL_SIZE || !g_hmac_pool[handle].in_use) {
        g_last_error = CH_ERR_BAD_HANDLE;
        return CH_ERR_BAD_HANDLE;
    }
    slot = &g_hmac_pool[handle];
    if (slot->finalized) {
        g_last_error = CH_ERR_FINALIZED;
        return CH_ERR_FINALIZED;
    }
    dlen = ch_hash_digest_len(slot->alg_id);
    if (out == NULL) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (out_cap < dlen) {
        g_last_error = CH_ERR_BUFFER_SMALL;
        return CH_ERR_BUFFER_SMALL;
    }
    if (slot->alg_id == CH_ALG_SHA256) {
        hmac_sha256_final_ctx(&slot->u.h256, out);
    } else {
        hmac_sha512_final_ctx(&slot->u.h512, out);
    }
    slot->finalized = 1u;
    g_last_error = CH_OK;
    return (LONG)dlen;
}

WASM_EXPORT LONG ch_hmac_free(LONG handle) {
    if (handle < 0 || (DWORD)handle >= CH_POOL_SIZE) {
        g_last_error = CH_ERR_BAD_HANDLE;
        return CH_ERR_BAD_HANDLE;
    }
    ch_wipe_bytes((BYTE *)&g_hmac_pool[handle], (DWORD)sizeof(g_hmac_pool[handle]));
    g_last_error = CH_OK;
    return CH_OK;
}

/* ============================================================================
 * Exported HKDF-SHA256 API (RFC 5869)
 * ============================================================================ */

WASM_EXPORT LONG ch_hkdf_extract_sha256(
    const BYTE *salt, DWORD salt_len,
    const BYTE *ikm, DWORD ikm_len,
    BYTE *prk_out32
) {
    BYTE zero_salt[CH_SHA256_DIGEST_LEN];
    const BYTE *eff_salt;
    DWORD eff_salt_len;

    if (prk_out32 == NULL || (ikm == NULL && ikm_len > 0u) || (salt == NULL && salt_len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (salt_len == 0u) {
        ch_wipe_bytes(zero_salt, CH_SHA256_DIGEST_LEN);
        eff_salt = zero_salt;
        eff_salt_len = CH_SHA256_DIGEST_LEN;
    } else {
        eff_salt = salt;
        eff_salt_len = salt_len;
    }
    return ch_hmac_sha256(eff_salt, eff_salt_len, ikm, ikm_len, prk_out32);
}

WASM_EXPORT LONG ch_hkdf_expand_sha256(
    const BYTE *prk, DWORD prk_len,
    const BYTE *info, DWORD info_len,
    BYTE *okm_out, DWORD okm_len
) {
    BYTE prev_t[CH_SHA256_DIGEST_LEN];
    BYTE counter;
    DWORD offset = 0u;
    DWORD n;
    DWORD i;

    if (okm_out == NULL || (prk == NULL && prk_len > 0u) || (info == NULL && info_len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (prk_len < CH_SHA256_DIGEST_LEN) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (okm_len > CH_HKDF_MAX_OKM_LEN) {
        g_last_error = CH_ERR_TOO_LONG;
        return CH_ERR_TOO_LONG;
    }
    if (okm_len == 0u) {
        g_last_error = CH_OK;
        return CH_OK;
    }

    n = (okm_len + CH_SHA256_DIGEST_LEN - 1u) / CH_SHA256_DIGEST_LEN;
    for (i = 1u; i <= n; ++i) {
        ChHmacSha256Ctx hctx;
        DWORD copy_len;
        hmac_sha256_init_ctx(&hctx, prk, prk_len);
        if (i > 1u) {
            sha256_update_ctx(&hctx.inner, prev_t, CH_SHA256_DIGEST_LEN);
        }
        if (info_len > 0u) {
            sha256_update_ctx(&hctx.inner, info, info_len);
        }
        counter = (BYTE)i;
        sha256_update_ctx(&hctx.inner, &counter, 1u);
        hmac_sha256_final_ctx(&hctx, prev_t);

        copy_len = okm_len - offset;
        if (copy_len > CH_SHA256_DIGEST_LEN) {
            copy_len = CH_SHA256_DIGEST_LEN;
        }
        ch_copy_bytes(okm_out + offset, prev_t, copy_len);
        offset += copy_len;
    }

    ch_wipe_bytes(prev_t, CH_SHA256_DIGEST_LEN);
    g_last_error = CH_OK;
    return CH_OK;
}

WASM_EXPORT LONG ch_hkdf_sha256(
    const BYTE *salt, DWORD salt_len,
    const BYTE *ikm, DWORD ikm_len,
    const BYTE *info, DWORD info_len,
    BYTE *okm_out, DWORD okm_len
) {
    BYTE prk[CH_SHA256_DIGEST_LEN];
    LONG rc = ch_hkdf_extract_sha256(salt, salt_len, ikm, ikm_len, prk);
    if (rc != CH_OK) {
        return rc;
    }
    rc = ch_hkdf_expand_sha256(prk, CH_SHA256_DIGEST_LEN, info, info_len, okm_out, okm_len);
    ch_wipe_bytes(prk, CH_SHA256_DIGEST_LEN);
    return rc;
}

/* ============================================================================
 * Exported PBKDF2-HMAC-SHA256 API (RFC 2898 / RFC 6070)
 * ============================================================================ */

WASM_EXPORT LONG ch_pbkdf2_hmac_sha256(
    const BYTE *password, DWORD pass_len,
    const BYTE *salt, DWORD salt_len,
    DWORD iterations,
    BYTE *dk_out, DWORD dk_len
) {
    ChHmacSha256Ctx base_hmac;
    ChHmacSha256Ctx work_hmac;
    BYTE u_buf[CH_SHA256_DIGEST_LEN];
    BYTE t_buf[CH_SHA256_DIGEST_LEN];
    BYTE block_idx_be[4];
    DWORD blocks;
    DWORD b;
    DWORD offset = 0u;

    if (dk_out == NULL || (password == NULL && pass_len > 0u) || (salt == NULL && salt_len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (iterations == 0u || dk_len == 0u) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }

    /* Precompute inner/outer SHA-256 states for the password key once. */
    hmac_sha256_init_ctx(&base_hmac, password, pass_len);

    blocks = (dk_len + CH_SHA256_DIGEST_LEN - 1u) / CH_SHA256_DIGEST_LEN;
    for (b = 1u; b <= blocks; ++b) {
        DWORD iter;
        DWORD j;
        DWORD copy_len;

        ch_store_be32(block_idx_be, b);
        ch_copy_bytes((BYTE *)&work_hmac, (const BYTE *)&base_hmac, (DWORD)sizeof(work_hmac));
        if (salt_len > 0u) {
            sha256_update_ctx(&work_hmac.inner, salt, salt_len);
        }
        sha256_update_ctx(&work_hmac.inner, block_idx_be, 4u);
        hmac_sha256_final_ctx(&work_hmac, u_buf);
        ch_copy_bytes(t_buf, u_buf, CH_SHA256_DIGEST_LEN);

        for (iter = 1u; iter < iterations; ++iter) {
            ch_copy_bytes((BYTE *)&work_hmac, (const BYTE *)&base_hmac, (DWORD)sizeof(work_hmac));
            sha256_update_ctx(&work_hmac.inner, u_buf, CH_SHA256_DIGEST_LEN);
            hmac_sha256_final_ctx(&work_hmac, u_buf);
            for (j = 0; j < CH_SHA256_DIGEST_LEN; ++j) {
                t_buf[j] ^= u_buf[j];
            }
        }

        copy_len = dk_len - offset;
        if (copy_len > CH_SHA256_DIGEST_LEN) {
            copy_len = CH_SHA256_DIGEST_LEN;
        }
        ch_copy_bytes(dk_out + offset, t_buf, copy_len);
        offset += copy_len;
    }

    ch_wipe_bytes((BYTE *)&base_hmac, (DWORD)sizeof(base_hmac));
    ch_wipe_bytes((BYTE *)&work_hmac, (DWORD)sizeof(work_hmac));
    ch_wipe_bytes(u_buf, CH_SHA256_DIGEST_LEN);
    ch_wipe_bytes(t_buf, CH_SHA256_DIGEST_LEN);
    g_last_error = CH_OK;
    return CH_OK;
}

/* ============================================================================
 * Constant-time digest comparison & zeroization
 * ============================================================================ */

/* Returns 1 if a[0..len-1] == b[0..len-1], 0 otherwise. */
WASM_EXPORT DWORD ch_ct_equal(const BYTE *a, const BYTE *b, DWORD len) {
    volatile DWORD diff = 0u;
    DWORD i;
    if (len == 0u) {
        return 1u;
    }
    if (a == NULL || b == NULL) {
        return 0u;
    }
    for (i = 0; i < len; ++i) {
        diff |= (DWORD)(a[i] ^ b[i]);
    }
    /* Map 0 -> 1, non-zero -> 0 without branching on secret values. */
    return (DWORD)((diff == 0u) ? 1u : 0u);
}

/* Returns 0 if equal, non-zero bitmask of differing byte positions otherwise. */
WASM_EXPORT DWORD ch_ct_diff(const BYTE *a, const BYTE *b, DWORD len) {
    volatile DWORD diff = 0u;
    DWORD i;
    if (len == 0u) {
        return 0u;
    }
    if (a == NULL || b == NULL) {
        return 0xFFu;
    }
    for (i = 0; i < len; ++i) {
        diff |= (DWORD)(a[i] ^ b[i]);
    }
    return (DWORD)diff;
}

WASM_EXPORT void ch_zero_mem(BYTE *ptr, DWORD len) {
    if (ptr != NULL && len > 0u) {
        ch_wipe_bytes(ptr, len);
    }
}

/* ============================================================================
 * Hex encoding utility
 * ============================================================================ */

WASM_EXPORT LONG ch_hex_encode(
    const BYTE *src, DWORD src_len,
    BYTE *dst, DWORD dst_cap,
    DWORD uppercase
) {
    static const BYTE hex_lo[16] = "0123456789abcdef";
    static const BYTE hex_hi[16] = "0123456789ABCDEF";
    const BYTE *table = uppercase ? hex_hi : hex_lo;
    DWORD i;

    if (dst == NULL || (src == NULL && src_len > 0u)) {
        g_last_error = CH_ERR_INVALID;
        return CH_ERR_INVALID;
    }
    if (src_len > 0x7FFFFFFFu || dst_cap < src_len * 2u) {
        g_last_error = CH_ERR_BUFFER_SMALL;
        return CH_ERR_BUFFER_SMALL;
    }
    for (i = 0; i < src_len; ++i) {
        BYTE b = src[i];
        dst[i * 2u] = table[(b >> 4) & 0x0Fu];
        dst[i * 2u + 1u] = table[b & 0x0Fu];
    }
    g_last_error = CH_OK;
    return (LONG)(src_len * 2u);
}
