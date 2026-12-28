/*
 * Standalone freestanding wasm32 RFC 7519 JWT / RFC 7515 JWS core.
 *
 * Specifications:
 *   - FIPS 180-4: Secure Hash Standard (SHA-256, SHA-384, SHA-512)
 *   - RFC 2104:   HMAC: Keyed-Hashing for Message Authentication
 *   - RFC 4648:   Section 5 unpadded Base64URL (strict canonical decoding)
 *   - RFC 7515:   JSON Web Signature (JWS) HS256/HS384/HS512
 *   - RFC 7518:   JSON Web Algorithms (JWA) HMAC with SHA-2 algorithms
 *   - RFC 7519:   JSON Web Token (JWT) claims extraction and time validation
 *   - RFC 8725:   JWT Best Current Practices (reject "none", strict alg allow-list)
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
typedef int64_t  LONGLONG;

/* ---- Version ---- */

#define JWT_VERSION 0x00010000u

/* ---- Algorithm IDs and allow-list bitmask ---- */

#define JWT_ALG_INVALID   0u
#define JWT_ALG_HS256     1u
#define JWT_ALG_HS384     2u
#define JWT_ALG_HS512     3u

#define JWT_ALLOW_HS256   (1u << 0)
#define JWT_ALLOW_HS384   (1u << 1)
#define JWT_ALLOW_HS512   (1u << 2)
#define JWT_ALLOW_ALL_HS  (JWT_ALLOW_HS256 | JWT_ALLOW_HS384 | JWT_ALLOW_HS512)

/* ---- Hash and HMAC constants ---- */

#define JWT_SHA256_BLOCK_LEN   64u
#define JWT_SHA256_DIGEST_LEN  32u
#define JWT_SHA384_BLOCK_LEN   128u
#define JWT_SHA384_DIGEST_LEN  48u
#define JWT_SHA512_BLOCK_LEN   128u
#define JWT_SHA512_DIGEST_LEN  64u
#define JWT_MAX_BLOCK_LEN      128u
#define JWT_MAX_DIGEST_LEN     64u

/* ---- Time validation requirement flags ---- */

#define JWT_REQ_EXP            (1u << 0)
#define JWT_REQ_NBF            (1u << 1)
#define JWT_REQ_IAT            (1u << 2)
#define JWT_CHECK_IAT_FUTURE   (1u << 3)

/* ---- Claim presence bitmask (returned by jwt_parse_claims_buf) ---- */

#define JWT_CLAIM_HAS_ALG   (1u << 0)
#define JWT_CLAIM_HAS_TYP   (1u << 1)
#define JWT_CLAIM_HAS_KID   (1u << 2)
#define JWT_CLAIM_HAS_ISS   (1u << 3)
#define JWT_CLAIM_HAS_SUB   (1u << 4)
#define JWT_CLAIM_HAS_AUD   (1u << 5)
#define JWT_CLAIM_HAS_JTI   (1u << 6)
#define JWT_CLAIM_HAS_EXP   (1u << 7)
#define JWT_CLAIM_HAS_NBF   (1u << 8)
#define JWT_CLAIM_HAS_IAT   (1u << 9)

/* ---- Status / error codes ---- */

#define JWT_OK                  0
#define JWT_ERR_INVALID        -1
#define JWT_ERR_BUFFER_SMALL   -2
#define JWT_ERR_BAD_ALG        -3
#define JWT_ERR_BAD_B64        -4
#define JWT_ERR_BAD_FORMAT     -5
#define JWT_ERR_BAD_SIG        -6
#define JWT_ERR_BAD_JSON       -7
#define JWT_ERR_NOT_FOUND      -8
#define JWT_ERR_EXPIRED        -9
#define JWT_ERR_NOT_YET_VALID  -10
#define JWT_ERR_IAT_FUTURE     -11
#define JWT_ERR_MISSING_CLAIM  -12
#define JWT_ERR_TOO_OLD        -13
#define JWT_ERR_BAD_TYPE       -14
#define JWT_ERR_DUP_KEY        -15

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

#define JWT_TOKEN_CAP     16384u
#define JWT_PART_CAP       8192u
#define JWT_KEY_CAP        4096u
#define JWT_OUT_CAP       16384u
#define JWT_CLAIM_STR_CAP   512u

static BYTE g_token_buf[JWT_TOKEN_CAP];
static BYTE g_header_buf[JWT_PART_CAP];
static BYTE g_payload_buf[JWT_PART_CAP];
static BYTE g_sig_buf[JWT_MAX_DIGEST_LEN + 64u];
static BYTE g_key_buf[JWT_KEY_CAP];
static BYTE g_out_buf[JWT_OUT_CAP];
static BYTE g_b64_scratch[JWT_PART_CAP * 2u];
static BYTE g_claim_scratch[JWT_CLAIM_STR_CAP];
static BYTE g_key_match_scratch[1024u];

static BYTE g_last_alg = JWT_ALG_INVALID;
static DWORD g_last_header_len = 0u;
static DWORD g_last_payload_len = 0u;
static DWORD g_last_sig_len = 0u;
static DWORD g_last_out_len = 0u;
static LONG g_last_error = JWT_OK;

typedef struct JwtClaims {
    DWORD present_mask;
    BYTE  alg_id;
    BYTE  alg[32];
    DWORD alg_len;
    BYTE  typ[64];
    DWORD typ_len;
    BYTE  kid[256];
    DWORD kid_len;
    BYTE  iss[512];
    DWORD iss_len;
    BYTE  sub[512];
    DWORD sub_len;
    BYTE  aud[512];
    DWORD aud_len;
    BYTE  jti[256];
    DWORD jti_len;
    LONGLONG exp;
    LONGLONG nbf;
    LONGLONG iat;
} JwtClaims;

static JwtClaims g_claims;

/* ---- Internal freestanding memory helpers ---- */

INTERNAL void jwt_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0u; i < len; ++i) {
        vd[i] = src[i];
    }
}

INTERNAL void jwt_zero(BYTE *dst, DWORD len) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0u; i < len; ++i) {
        vd[i] = 0u;
    }
}

INTERNAL int jwt_bytes_eq(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    BYTE diff = 0u;
    if (a_len != b_len) {
        return 0;
    }
    for (i = 0u; i < a_len; ++i) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u;
}

INTERNAL int jwt_ct_eq_fixed(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    BYTE diff = 0u;
    for (i = 0u; i < len; ++i) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u;
}

INTERNAL int jwt_is_ws(BYTE c) {
    return (c == 0x20u || c == 0x09u || c == 0x0Au || c == 0x0Du);
}

INTERNAL void store_be32(BYTE *out, DWORD v) {
    out[0] = (BYTE)((v >> 24) & 0xFFu);
    out[1] = (BYTE)((v >> 16) & 0xFFu);
    out[2] = (BYTE)((v >> 8) & 0xFFu);
    out[3] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD load_be32(const BYTE *in) {
    return ((DWORD)in[0] << 24) |
           ((DWORD)in[1] << 16) |
           ((DWORD)in[2] << 8)  |
           ((DWORD)in[3]);
}

INTERNAL void store_be64(BYTE *out, QWORD v) {
    out[0] = (BYTE)((v >> 56) & 0xFFu);
    out[1] = (BYTE)((v >> 48) & 0xFFu);
    out[2] = (BYTE)((v >> 40) & 0xFFu);
    out[3] = (BYTE)((v >> 32) & 0xFFu);
    out[4] = (BYTE)((v >> 24) & 0xFFu);
    out[5] = (BYTE)((v >> 16) & 0xFFu);
    out[6] = (BYTE)((v >> 8) & 0xFFu);
    out[7] = (BYTE)(v & 0xFFu);
}

INTERNAL QWORD load_be64(const BYTE *in) {
    return ((QWORD)in[0] << 56) |
           ((QWORD)in[1] << 48) |
           ((QWORD)in[2] << 40) |
           ((QWORD)in[3] << 32) |
           ((QWORD)in[4] << 24) |
           ((QWORD)in[5] << 16) |
           ((QWORD)in[6] << 8)  |
           ((QWORD)in[7]);
}

INTERNAL DWORD rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL QWORD rotr64(QWORD x, DWORD n) {
    return (x >> n) | (x << (64u - n));
}

/* ---- FIPS 180-4 SHA-256 ---- */

static const DWORD K256[64] = {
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

typedef struct Sha256Ctx {
    DWORD state[8];
    QWORD total_len;
    BYTE  buf[64];
    DWORD buf_len;
} Sha256Ctx;

static Sha256Ctx g_sha256_ctx;
static DWORD g_sha256_w[64];

INTERNAL void sha256_init(Sha256Ctx *ctx) {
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

INTERNAL void sha256_compress(Sha256Ctx *ctx, const BYTE block[64]) {
    DWORD i, a, b, c, d, e, f, g, h;
    for (i = 0u; i < 16u; ++i) {
        g_sha256_w[i] = load_be32(block + i * 4u);
    }
    for (i = 16u; i < 64u; ++i) {
        DWORD s0 = rotr32(g_sha256_w[i - 15u], 7u) ^ rotr32(g_sha256_w[i - 15u], 18u) ^ (g_sha256_w[i - 15u] >> 3);
        DWORD s1 = rotr32(g_sha256_w[i - 2u], 17u) ^ rotr32(g_sha256_w[i - 2u], 19u) ^ (g_sha256_w[i - 2u] >> 10);
        g_sha256_w[i] = g_sha256_w[i - 16u] + s0 + g_sha256_w[i - 7u] + s1;
    }

    a = ctx->state[0]; b = ctx->state[1]; c = ctx->state[2]; d = ctx->state[3];
    e = ctx->state[4]; f = ctx->state[5]; g = ctx->state[6]; h = ctx->state[7];

    for (i = 0u; i < 64u; ++i) {
        DWORD S1 = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD t1 = h + S1 + ch + K256[i] + g_sha256_w[i];
        DWORD S0 = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
        DWORD maj = (a & b) ^ (a & c) ^ (b & c);
        DWORD t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }

    ctx->state[0] += a; ctx->state[1] += b; ctx->state[2] += c; ctx->state[3] += d;
    ctx->state[4] += e; ctx->state[5] += f; ctx->state[6] += g; ctx->state[7] += h;
}

INTERNAL void sha256_update(Sha256Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD off = 0u;
    ctx->total_len += (QWORD)len;
    if (ctx->buf_len > 0u) {
        DWORD take = 64u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        jwt_copy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        off += take;
        if (ctx->buf_len == 64u) {
            sha256_compress(ctx, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
    while (len - off >= 64u) {
        sha256_compress(ctx, data + off);
        off += 64u;
    }
    if (off < len) {
        DWORD rem = len - off;
        jwt_copy(ctx->buf, data + off, rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void sha256_final(Sha256Ctx *ctx, BYTE out[32]) {
    QWORD bit_len = ctx->total_len << 3;
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < 64u) {
            ctx->buf[ctx->buf_len++] = 0u;
        }
        sha256_compress(ctx, ctx->buf);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 56u) {
        ctx->buf[ctx->buf_len++] = 0u;
    }
    store_be64(ctx->buf + 56u, bit_len);
    sha256_compress(ctx, ctx->buf);
    for (i = 0u; i < 8u; ++i) {
        store_be32(out + i * 4u, ctx->state[i]);
    }
    jwt_zero((BYTE *)ctx, (DWORD)sizeof(*ctx));
}

/* ---- FIPS 180-4 SHA-384 / SHA-512 ---- */

static const QWORD K512[80] = {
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

typedef struct Sha512Ctx {
    QWORD state[8];
    QWORD total_lo;
    QWORD total_hi;
    BYTE  buf[128];
    DWORD buf_len;
} Sha512Ctx;

static Sha512Ctx g_sha512_ctx;
static QWORD g_sha512_w[80];

INTERNAL void sha384_init(Sha512Ctx *ctx) {
    ctx->state[0] = 0xcbbb9d5dc1059ed8ULL;
    ctx->state[1] = 0x629a292a367cd507ULL;
    ctx->state[2] = 0x9159015a3070dd17ULL;
    ctx->state[3] = 0x152fecd8f70e5939ULL;
    ctx->state[4] = 0x67332667ffc00b31ULL;
    ctx->state[5] = 0x8eb44a8768581511ULL;
    ctx->state[6] = 0xdb0c2e0d64f98fa7ULL;
    ctx->state[7] = 0x47b5481dbefa4fa4ULL;
    ctx->total_lo = 0u;
    ctx->total_hi = 0u;
    ctx->buf_len = 0u;
}

INTERNAL void sha512_init(Sha512Ctx *ctx) {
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

INTERNAL void sha512_compress(Sha512Ctx *ctx, const BYTE block[128]) {
    DWORD i;
    QWORD a, b, c, d, e, f, g, h;
    for (i = 0u; i < 16u; ++i) {
        g_sha512_w[i] = load_be64(block + i * 8u);
    }
    for (i = 16u; i < 80u; ++i) {
        QWORD s0 = rotr64(g_sha512_w[i - 15u], 1u) ^ rotr64(g_sha512_w[i - 15u], 8u) ^ (g_sha512_w[i - 15u] >> 7);
        QWORD s1 = rotr64(g_sha512_w[i - 2u], 19u) ^ rotr64(g_sha512_w[i - 2u], 61u) ^ (g_sha512_w[i - 2u] >> 6);
        g_sha512_w[i] = g_sha512_w[i - 16u] + s0 + g_sha512_w[i - 7u] + s1;
    }

    a = ctx->state[0]; b = ctx->state[1]; c = ctx->state[2]; d = ctx->state[3];
    e = ctx->state[4]; f = ctx->state[5]; g = ctx->state[6]; h = ctx->state[7];

    for (i = 0u; i < 80u; ++i) {
        QWORD S1 = rotr64(e, 14u) ^ rotr64(e, 18u) ^ rotr64(e, 41u);
        QWORD ch = (e & f) ^ ((~e) & g);
        QWORD t1 = h + S1 + ch + K512[i] + g_sha512_w[i];
        QWORD S0 = rotr64(a, 28u) ^ rotr64(a, 34u) ^ rotr64(a, 39u);
        QWORD maj = (a & b) ^ (a & c) ^ (b & c);
        QWORD t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }

    ctx->state[0] += a; ctx->state[1] += b; ctx->state[2] += c; ctx->state[3] += d;
    ctx->state[4] += e; ctx->state[5] += f; ctx->state[6] += g; ctx->state[7] += h;
}

INTERNAL void sha512_update(Sha512Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD off = 0u;
    QWORD prev = ctx->total_lo;
    ctx->total_lo += (QWORD)len;
    if (ctx->total_lo < prev) {
        ctx->total_hi += 1u;
    }
    if (ctx->buf_len > 0u) {
        DWORD take = 128u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        jwt_copy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        off += take;
        if (ctx->buf_len == 128u) {
            sha512_compress(ctx, ctx->buf);
            ctx->buf_len = 0u;
        }
    }
    while (len - off >= 128u) {
        sha512_compress(ctx, data + off);
        off += 128u;
    }
    if (off < len) {
        DWORD rem = len - off;
        jwt_copy(ctx->buf, data + off, rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void sha512_final_n(Sha512Ctx *ctx, BYTE *out, DWORD out_words) {
    QWORD bit_hi = (ctx->total_hi << 3) | (ctx->total_lo >> 61);
    QWORD bit_lo = ctx->total_lo << 3;
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 112u) {
        while (ctx->buf_len < 128u) {
            ctx->buf[ctx->buf_len++] = 0u;
        }
        sha512_compress(ctx, ctx->buf);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 112u) {
        ctx->buf[ctx->buf_len++] = 0u;
    }
    store_be64(ctx->buf + 112u, bit_hi);
    store_be64(ctx->buf + 120u, bit_lo);
    sha512_compress(ctx, ctx->buf);
    for (i = 0u; i < out_words; ++i) {
        store_be64(out + i * 8u, ctx->state[i]);
    }
    jwt_zero((BYTE *)ctx, (DWORD)sizeof(*ctx));
}

/* ---- RFC 2104 HMAC (HS256 / HS384 / HS512) ---- */

static BYTE g_hmac_kpad[JWT_MAX_BLOCK_LEN];
static BYTE g_hmac_inner[JWT_MAX_DIGEST_LEN];
static BYTE g_hmac_key_hash[JWT_MAX_DIGEST_LEN];

INTERNAL DWORD hmac_block_len(BYTE alg_id) {
    if (alg_id == JWT_ALG_HS256) return JWT_SHA256_BLOCK_LEN;
    if (alg_id == JWT_ALG_HS384) return JWT_SHA384_BLOCK_LEN;
    if (alg_id == JWT_ALG_HS512) return JWT_SHA512_BLOCK_LEN;
    return 0u;
}

INTERNAL DWORD hmac_digest_len(BYTE alg_id) {
    if (alg_id == JWT_ALG_HS256) return JWT_SHA256_DIGEST_LEN;
    if (alg_id == JWT_ALG_HS384) return JWT_SHA384_DIGEST_LEN;
    if (alg_id == JWT_ALG_HS512) return JWT_SHA512_DIGEST_LEN;
    return 0u;
}

INTERNAL LONG hmac_compute(BYTE alg_id, const BYTE *key, DWORD key_len,
                           const BYTE *msg, DWORD msg_len, BYTE *out_mac, DWORD *out_len) {
    DWORD block_len = hmac_block_len(alg_id);
    DWORD digest_len = hmac_digest_len(alg_id);
    DWORD i;
    const BYTE *use_key = key;
    DWORD use_key_len = key_len;

    if (block_len == 0u || digest_len == 0u) {
        return JWT_ERR_BAD_ALG;
    }

    if (key_len > block_len) {
        if (alg_id == JWT_ALG_HS256) {
            sha256_init(&g_sha256_ctx);
            sha256_update(&g_sha256_ctx, key, key_len);
            sha256_final(&g_sha256_ctx, g_hmac_key_hash);
        } else if (alg_id == JWT_ALG_HS384) {
            sha384_init(&g_sha512_ctx);
            sha512_update(&g_sha512_ctx, key, key_len);
            sha512_final_n(&g_sha512_ctx, g_hmac_key_hash, 6u);
        } else {
            sha512_init(&g_sha512_ctx);
            sha512_update(&g_sha512_ctx, key, key_len);
            sha512_final_n(&g_sha512_ctx, g_hmac_key_hash, 8u);
        }
        use_key = g_hmac_key_hash;
        use_key_len = digest_len;
    }

    /* ipad */
    jwt_zero(g_hmac_kpad, block_len);
    jwt_copy(g_hmac_kpad, use_key, use_key_len);
    for (i = 0u; i < block_len; ++i) {
        g_hmac_kpad[i] ^= 0x36u;
    }
    if (alg_id == JWT_ALG_HS256) {
        sha256_init(&g_sha256_ctx);
        sha256_update(&g_sha256_ctx, g_hmac_kpad, block_len);
        sha256_update(&g_sha256_ctx, msg, msg_len);
        sha256_final(&g_sha256_ctx, g_hmac_inner);
    } else if (alg_id == JWT_ALG_HS384) {
        sha384_init(&g_sha512_ctx);
        sha512_update(&g_sha512_ctx, g_hmac_kpad, block_len);
        sha512_update(&g_sha512_ctx, msg, msg_len);
        sha512_final_n(&g_sha512_ctx, g_hmac_inner, 6u);
    } else {
        sha512_init(&g_sha512_ctx);
        sha512_update(&g_sha512_ctx, g_hmac_kpad, block_len);
        sha512_update(&g_sha512_ctx, msg, msg_len);
        sha512_final_n(&g_sha512_ctx, g_hmac_inner, 8u);
    }

    /* opad */
    jwt_zero(g_hmac_kpad, block_len);
    jwt_copy(g_hmac_kpad, use_key, use_key_len);
    for (i = 0u; i < block_len; ++i) {
        g_hmac_kpad[i] ^= 0x5Cu;
    }
    if (alg_id == JWT_ALG_HS256) {
        sha256_init(&g_sha256_ctx);
        sha256_update(&g_sha256_ctx, g_hmac_kpad, block_len);
        sha256_update(&g_sha256_ctx, g_hmac_inner, digest_len);
        sha256_final(&g_sha256_ctx, out_mac);
    } else if (alg_id == JWT_ALG_HS384) {
        sha384_init(&g_sha512_ctx);
        sha512_update(&g_sha512_ctx, g_hmac_kpad, block_len);
        sha512_update(&g_sha512_ctx, g_hmac_inner, digest_len);
        sha512_final_n(&g_sha512_ctx, out_mac, 6u);
    } else {
        sha512_init(&g_sha512_ctx);
        sha512_update(&g_sha512_ctx, g_hmac_kpad, block_len);
        sha512_update(&g_sha512_ctx, g_hmac_inner, digest_len);
        sha512_final_n(&g_sha512_ctx, out_mac, 8u);
    }

    jwt_zero(g_hmac_kpad, JWT_MAX_BLOCK_LEN);
    jwt_zero(g_hmac_inner, JWT_MAX_DIGEST_LEN);
    jwt_zero(g_hmac_key_hash, JWT_MAX_DIGEST_LEN);
    *out_len = digest_len;
    return JWT_OK;
}

/* ---- Strict Base64URL (RFC 4648 Section 5, unpadded, canonical) ---- */

static const BYTE B64U_TABLE[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

INTERNAL LONG b64u_val(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (LONG)(c - 'A');
    if (c >= 'a' && c <= 'z') return (LONG)(c - 'a' + 26u);
    if (c >= '0' && c <= '9') return (LONG)(c - '0' + 52u);
    if (c == '-') return 62;
    if (c == '_') return 63;
    return -1;
}

INTERNAL LONG b64u_encode_internal(const BYTE *src, DWORD src_len,
                                   BYTE *dst, DWORD dst_cap, DWORD *out_len) {
    DWORD full = src_len / 3u;
    DWORD rem = src_len % 3u;
    DWORD need = full * 4u + (rem == 0u ? 0u : (rem == 1u ? 2u : 3u));
    DWORD i = 0u, o = 0u;
    if (need > dst_cap) {
        return JWT_ERR_BUFFER_SMALL;
    }
    while (i + 3u <= src_len) {
        DWORD v = ((DWORD)src[i] << 16) | ((DWORD)src[i + 1u] << 8) | (DWORD)src[i + 2u];
        dst[o++] = B64U_TABLE[(v >> 18) & 0x3Fu];
        dst[o++] = B64U_TABLE[(v >> 12) & 0x3Fu];
        dst[o++] = B64U_TABLE[(v >> 6) & 0x3Fu];
        dst[o++] = B64U_TABLE[v & 0x3Fu];
        i += 3u;
    }
    if (rem == 1u) {
        DWORD v = (DWORD)src[i] << 16;
        dst[o++] = B64U_TABLE[(v >> 18) & 0x3Fu];
        dst[o++] = B64U_TABLE[(v >> 12) & 0x3Fu];
    } else if (rem == 2u) {
        DWORD v = ((DWORD)src[i] << 16) | ((DWORD)src[i + 1u] << 8);
        dst[o++] = B64U_TABLE[(v >> 18) & 0x3Fu];
        dst[o++] = B64U_TABLE[(v >> 12) & 0x3Fu];
        dst[o++] = B64U_TABLE[(v >> 6) & 0x3Fu];
    }
    *out_len = o;
    return JWT_OK;
}

INTERNAL LONG b64u_decode_internal(const BYTE *src, DWORD src_len,
                                   BYTE *dst, DWORD dst_cap, DWORD *out_len) {
    DWORD full = src_len / 4u;
    DWORD rem = src_len % 4u;
    DWORD need;
    DWORD i = 0u, o = 0u;

    /* RFC 4648 unpadded base64url can never have length mod 4 == 1 */
    if (rem == 1u) {
        return JWT_ERR_BAD_B64;
    }
    need = full * 3u + (rem == 0u ? 0u : (rem == 2u ? 1u : 2u));
    if (need > dst_cap) {
        return JWT_ERR_BUFFER_SMALL;
    }

    while (i + 4u <= src_len) {
        LONG a = b64u_val(src[i]);
        LONG b = b64u_val(src[i + 1u]);
        LONG c = b64u_val(src[i + 2u]);
        LONG d = b64u_val(src[i + 3u]);
        DWORD v;
        if (a < 0 || b < 0 || c < 0 || d < 0) {
            return JWT_ERR_BAD_B64;
        }
        v = ((DWORD)a << 18) | ((DWORD)b << 12) | ((DWORD)c << 6) | (DWORD)d;
        dst[o++] = (BYTE)((v >> 16) & 0xFFu);
        dst[o++] = (BYTE)((v >> 8) & 0xFFu);
        dst[o++] = (BYTE)(v & 0xFFu);
        i += 4u;
    }

    if (rem == 2u) {
        LONG a = b64u_val(src[i]);
        LONG b = b64u_val(src[i + 1u]);
        DWORD v;
        if (a < 0 || b < 0) {
            return JWT_ERR_BAD_B64;
        }
        /* Reject non-canonical trailing 4 bits */
        if (((DWORD)b & 0x0Fu) != 0u) {
            return JWT_ERR_BAD_B64;
        }
        v = ((DWORD)a << 18) | ((DWORD)b << 12);
        dst[o++] = (BYTE)((v >> 16) & 0xFFu);
    } else if (rem == 3u) {
        LONG a = b64u_val(src[i]);
        LONG b = b64u_val(src[i + 1u]);
        LONG c = b64u_val(src[i + 2u]);
        DWORD v;
        if (a < 0 || b < 0 || c < 0) {
            return JWT_ERR_BAD_B64;
        }
        /* Reject non-canonical trailing 2 bits */
        if (((DWORD)c & 0x03u) != 0u) {
            return JWT_ERR_BAD_B64;
        }
        v = ((DWORD)a << 18) | ((DWORD)b << 12) | ((DWORD)c << 6);
        dst[o++] = (BYTE)((v >> 16) & 0xFFu);
        dst[o++] = (BYTE)((v >> 8) & 0xFFu);
    }

    *out_len = o;
    return JWT_OK;
}

/* ---- Strict algorithm allow-list ---- */

INTERNAL BYTE parse_alg_name_strict(const BYTE *name, DWORD len) {
    /* Exact case-sensitive match; "none" and all variants are always rejected */
    if (len == 5u &&
        name[0] == 'H' && name[1] == 'S' && name[2] == '2' && name[3] == '5' && name[4] == '6') {
        return JWT_ALG_HS256;
    }
    if (len == 5u &&
        name[0] == 'H' && name[1] == 'S' && name[2] == '3' && name[3] == '8' && name[4] == '4') {
        return JWT_ALG_HS384;
    }
    if (len == 5u &&
        name[0] == 'H' && name[1] == 'S' && name[2] == '5' && name[3] == '1' && name[4] == '2') {
        return JWT_ALG_HS512;
    }
    return JWT_ALG_INVALID;
}

INTERNAL int alg_is_allowed(BYTE alg_id, DWORD allow_mask) {
    if (alg_id == JWT_ALG_HS256) return (allow_mask & JWT_ALLOW_HS256) != 0u;
    if (alg_id == JWT_ALG_HS384) return (allow_mask & JWT_ALLOW_HS384) != 0u;
    if (alg_id == JWT_ALG_HS512) return (allow_mask & JWT_ALLOW_HS512) != 0u;
    return 0;
}

/* ---- Minimal strict JSON top-level parser and claim extractor ---- */

INTERNAL LONG hex_digit(BYTE c) {
    if (c >= '0' && c <= '9') return (LONG)(c - '0');
    if (c >= 'a' && c <= 'f') return (LONG)(c - 'a' + 10u);
    if (c >= 'A' && c <= 'F') return (LONG)(c - 'A' + 10u);
    return -1;
}

INTERNAL LONG parse_hex4(const BYTE *p, DWORD *out_val) {
    DWORD v = 0u;
    DWORD i;
    for (i = 0u; i < 4u; ++i) {
        LONG d = hex_digit(p[i]);
        if (d < 0) return JWT_ERR_BAD_JSON;
        v = (v << 4) | (DWORD)d;
    }
    *out_val = v;
    return JWT_OK;
}

INTERNAL LONG append_utf8(BYTE *out, DWORD out_cap, DWORD *out_pos, DWORD cp) {
    if (cp <= 0x7Fu) {
        if (*out_pos + 1u > out_cap) return JWT_ERR_BUFFER_SMALL;
        out[(*out_pos)++] = (BYTE)cp;
    } else if (cp <= 0x7FFu) {
        if (*out_pos + 2u > out_cap) return JWT_ERR_BUFFER_SMALL;
        out[(*out_pos)++] = (BYTE)(0xC0u | (cp >> 6));
        out[(*out_pos)++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp <= 0xFFFFu) {
        if (*out_pos + 3u > out_cap) return JWT_ERR_BUFFER_SMALL;
        out[(*out_pos)++] = (BYTE)(0xE0u | (cp >> 12));
        out[(*out_pos)++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[(*out_pos)++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp <= 0x10FFFFu) {
        if (*out_pos + 4u > out_cap) return JWT_ERR_BUFFER_SMALL;
        out[(*out_pos)++] = (BYTE)(0xF0u | (cp >> 18));
        out[(*out_pos)++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        out[(*out_pos)++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[(*out_pos)++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else {
        return JWT_ERR_BAD_JSON;
    }
    return JWT_OK;
}

INTERNAL void json_skip_ws(const BYTE *src, DWORD len, DWORD *pos) {
    while (*pos < len && jwt_is_ws(src[*pos])) {
        (*pos)++;
    }
}

INTERNAL LONG json_parse_string(const BYTE *src, DWORD len, DWORD *pos,
                                BYTE *out, DWORD out_cap, DWORD *out_len) {
    DWORD p = *pos;
    DWORD o = 0u;
    if (p >= len || src[p] != '"') {
        return JWT_ERR_BAD_JSON;
    }
    p++;
    while (p < len) {
        BYTE c = src[p++];
        if (c == '"') {
            *pos = p;
            if (out_len) {
                *out_len = o;
            }
            return JWT_OK;
        }
        if (c < 0x20u) {
            return JWT_ERR_BAD_JSON;
        }
        if (c == '\\') {
            BYTE esc;
            if (p >= len) {
                return JWT_ERR_BAD_JSON;
            }
            esc = src[p++];
            if (esc == '"' || esc == '\\' || esc == '/') {
                if (out) {
                    if (o >= out_cap) return JWT_ERR_BUFFER_SMALL;
                    out[o] = esc;
                }
                o++;
            } else if (esc == 'b') {
                if (out) {
                    if (o >= out_cap) return JWT_ERR_BUFFER_SMALL;
                    out[o] = 0x08u;
                }
                o++;
            } else if (esc == 'f') {
                if (out) {
                    if (o >= out_cap) return JWT_ERR_BUFFER_SMALL;
                    out[o] = 0x0Cu;
                }
                o++;
            } else if (esc == 'n') {
                if (out) {
                    if (o >= out_cap) return JWT_ERR_BUFFER_SMALL;
                    out[o] = 0x0Au;
                }
                o++;
            } else if (esc == 'r') {
                if (out) {
                    if (o >= out_cap) return JWT_ERR_BUFFER_SMALL;
                    out[o] = 0x0Du;
                }
                o++;
            } else if (esc == 't') {
                if (out) {
                    if (o >= out_cap) return JWT_ERR_BUFFER_SMALL;
                    out[o] = 0x09u;
                }
                o++;
            } else if (esc == 'u') {
                DWORD hi = 0u, cp = 0u;
                if (p + 4u > len || parse_hex4(src + p, &hi) != JWT_OK) {
                    return JWT_ERR_BAD_JSON;
                }
                p += 4u;
                cp = hi;
                if (hi >= 0xD800u && hi <= 0xDBFFu) {
                    DWORD lo = 0u;
                    if (p + 6u > len || src[p] != '\\' || src[p + 1u] != 'u' ||
                        parse_hex4(src + p + 2u, &lo) != JWT_OK ||
                        lo < 0xDC00u || lo > 0xDFFFu) {
                        return JWT_ERR_BAD_JSON;
                    }
                    p += 6u;
                    cp = 0x10000u + (((hi - 0xD800u) << 10) | (lo - 0xDC00u));
                } else if (hi >= 0xDC00u && hi <= 0xDFFFu) {
                    return JWT_ERR_BAD_JSON;
                }
                if (out) {
                    LONG rc = append_utf8(out, out_cap, &o, cp);
                    if (rc != JWT_OK) return rc;
                } else {
                    o += (cp <= 0x7Fu ? 1u : (cp <= 0x7FFu ? 2u : (cp <= 0xFFFFu ? 3u : 4u)));
                }
            } else {
                return JWT_ERR_BAD_JSON;
            }
        } else {
            if (out) {
                if (o >= out_cap) return JWT_ERR_BUFFER_SMALL;
                out[o] = c;
            }
            o++;
        }
    }
    return JWT_ERR_BAD_JSON;
}

INTERNAL LONG json_skip_value(const BYTE *src, DWORD len, DWORD *pos, DWORD depth) {
    DWORD p;
    BYTE c;
    if (depth > 32u) {
        return JWT_ERR_BAD_JSON;
    }
    json_skip_ws(src, len, pos);
    p = *pos;
    if (p >= len) {
        return JWT_ERR_BAD_JSON;
    }
    c = src[p];
    if (c == '"') {
        return json_parse_string(src, len, pos, NULL, 0u, NULL);
    }
    if (c == '{') {
        p++;
        *pos = p;
        json_skip_ws(src, len, pos);
        if (*pos < len && src[*pos] == '}') {
            (*pos)++;
            return JWT_OK;
        }
        for (;;) {
            LONG rc;
            json_skip_ws(src, len, pos);
            rc = json_parse_string(src, len, pos, NULL, 0u, NULL);
            if (rc != JWT_OK) return rc;
            json_skip_ws(src, len, pos);
            if (*pos >= len || src[*pos] != ':') return JWT_ERR_BAD_JSON;
            (*pos)++;
            rc = json_skip_value(src, len, pos, depth + 1u);
            if (rc != JWT_OK) return rc;
            json_skip_ws(src, len, pos);
            if (*pos >= len) return JWT_ERR_BAD_JSON;
            if (src[*pos] == ',') {
                (*pos)++;
                continue;
            }
            if (src[*pos] == '}') {
                (*pos)++;
                return JWT_OK;
            }
            return JWT_ERR_BAD_JSON;
        }
    }
    if (c == '[') {
        p++;
        *pos = p;
        json_skip_ws(src, len, pos);
        if (*pos < len && src[*pos] == ']') {
            (*pos)++;
            return JWT_OK;
        }
        for (;;) {
            LONG rc = json_skip_value(src, len, pos, depth + 1u);
            if (rc != JWT_OK) return rc;
            json_skip_ws(src, len, pos);
            if (*pos >= len) return JWT_ERR_BAD_JSON;
            if (src[*pos] == ',') {
                (*pos)++;
                continue;
            }
            if (src[*pos] == ']') {
                (*pos)++;
                return JWT_OK;
            }
            return JWT_ERR_BAD_JSON;
        }
    }
    if (c == 't') {
        if (p + 4u <= len && src[p + 1u] == 'r' && src[p + 2u] == 'u' && src[p + 3u] == 'e') {
            *pos = p + 4u;
            return JWT_OK;
        }
        return JWT_ERR_BAD_JSON;
    }
    if (c == 'f') {
        if (p + 5u <= len && src[p + 1u] == 'a' && src[p + 2u] == 'l' && src[p + 3u] == 's' && src[p + 4u] == 'e') {
            *pos = p + 5u;
            return JWT_OK;
        }
        return JWT_ERR_BAD_JSON;
    }
    if (c == 'n') {
        if (p + 4u <= len && src[p + 1u] == 'u' && src[p + 2u] == 'l' && src[p + 3u] == 'l') {
            *pos = p + 4u;
            return JWT_OK;
        }
        return JWT_ERR_BAD_JSON;
    }
    if (c == '-' || (c >= '0' && c <= '9')) {
        if (src[p] == '-') {
            p++;
            if (p >= len) return JWT_ERR_BAD_JSON;
        }
        if (src[p] == '0') {
            p++;
        } else if (src[p] >= '1' && src[p] <= '9') {
            while (p < len && src[p] >= '0' && src[p] <= '9') p++;
        } else {
            return JWT_ERR_BAD_JSON;
        }
        if (p < len && src[p] == '.') {
            p++;
            if (p >= len || src[p] < '0' || src[p] > '9') return JWT_ERR_BAD_JSON;
            while (p < len && src[p] >= '0' && src[p] <= '9') p++;
        }
        if (p < len && (src[p] == 'e' || src[p] == 'E')) {
            p++;
            if (p < len && (src[p] == '+' || src[p] == '-')) p++;
            if (p >= len || src[p] < '0' || src[p] > '9') return JWT_ERR_BAD_JSON;
            while (p < len && src[p] >= '0' && src[p] <= '9') p++;
        }
        *pos = p;
        return JWT_OK;
    }
    return JWT_ERR_BAD_JSON;
}

INTERNAL LONG json_parse_int64_strict(const BYTE *src, DWORD len, DWORD *pos, LONGLONG *out_val) {
    DWORD p = *pos;
    int neg = 0;
    QWORD acc = 0u;
    QWORD limit = 9223372036854775807ULL;

    json_skip_ws(src, len, &p);
    if (p >= len) return JWT_ERR_BAD_TYPE;
    if (src[p] == '-') {
        neg = 1;
        limit = 9223372036854775808ULL;
        p++;
    }
    if (p >= len || src[p] < '0' || src[p] > '9') {
        return JWT_ERR_BAD_TYPE;
    }
    if (src[p] == '0' && (p + 1u < len && src[p + 1u] >= '0' && src[p + 1u] <= '9')) {
        return JWT_ERR_BAD_JSON;
    }
    while (p < len && src[p] >= '0' && src[p] <= '9') {
        DWORD d = (DWORD)(src[p] - '0');
        if (acc > (limit - d) / 10u) {
            return JWT_ERR_BAD_TYPE;
        }
        acc = acc * 10u + d;
        p++;
    }
    /* Reject fractional or exponent syntax for integer time claims */
    if (p < len && (src[p] == '.' || src[p] == 'e' || src[p] == 'E')) {
        return JWT_ERR_BAD_TYPE;
    }
    *pos = p;
    if (neg) {
        if (acc == 9223372036854775808ULL) {
            *out_val = (LONGLONG)(-9223372036854775807LL - 1LL);
        } else {
            *out_val = -(LONGLONG)acc;
        }
    } else {
        *out_val = (LONGLONG)acc;
    }
    return JWT_OK;
}

/*
 * Find top-level key in JSON object.
 * Returns JWT_OK with *val_pos pointing at value start, or JWT_ERR_NOT_FOUND.
 * Fails with JWT_ERR_DUP_KEY if the key appears more than once at top level.
 */
INTERNAL LONG json_find_top_key(const BYTE *src, DWORD len,
                                const BYTE *key, DWORD key_len,
                                DWORD *val_pos) {
    DWORD p = 0u;
    int found = 0;
    DWORD found_pos = 0u;

    json_skip_ws(src, len, &p);
    if (p >= len || src[p] != '{') {
        return JWT_ERR_BAD_JSON;
    }
    p++;
    json_skip_ws(src, len, &p);
    if (p < len && src[p] == '}') {
        p++;
        json_skip_ws(src, len, &p);
        if (p != len) return JWT_ERR_BAD_JSON;
        return JWT_ERR_NOT_FOUND;
    }

    for (;;) {
        DWORD klen = 0u;
        DWORD key_start;
        int is_match = 0;
        LONG rc;
        json_skip_ws(src, len, &p);
        key_start = p;
        rc = json_parse_string(src, len, &p, g_key_match_scratch, (DWORD)sizeof(g_key_match_scratch), &klen);
        if (rc == JWT_ERR_BUFFER_SMALL) {
            p = key_start;
            rc = json_parse_string(src, len, &p, NULL, 0u, &klen);
            if (rc != JWT_OK) return rc;
            /* Key exceeds scratch buffer, cannot match short claim names. */
        } else if (rc != JWT_OK) {
            return rc;
        } else {
            is_match = jwt_bytes_eq(g_key_match_scratch, klen, key, key_len);
        }

        json_skip_ws(src, len, &p);
        if (p >= len || src[p] != ':') return JWT_ERR_BAD_JSON;
        p++;
        json_skip_ws(src, len, &p);

        if (is_match) {
            if (found) {
                return JWT_ERR_DUP_KEY;
            }
            found = 1;
            found_pos = p;
        }

        rc = json_skip_value(src, len, &p, 1u);
        if (rc != JWT_OK) return rc;

        json_skip_ws(src, len, &p);
        if (p >= len) return JWT_ERR_BAD_JSON;
        if (src[p] == ',') {
            p++;
            continue;
        }
        if (src[p] == '}') {
            p++;
            json_skip_ws(src, len, &p);
            if (p != len) return JWT_ERR_BAD_JSON;
            break;
        }
        return JWT_ERR_BAD_JSON;
    }

    if (!found) {
        return JWT_ERR_NOT_FOUND;
    }
    *val_pos = found_pos;
    return JWT_OK;
}

INTERNAL LONG json_extract_header(const BYTE *hdr, DWORD hdr_len, JwtClaims *claims, DWORD allow_mask) {
    DWORD pos = 0u;
    DWORD out_len = 0u;
    LONG rc;

    static const BYTE k_alg[3] = { 'a', 'l', 'g' };
    static const BYTE k_typ[3] = { 't', 'y', 'p' };
    static const BYTE k_kid[3] = { 'k', 'i', 'd' };

    rc = json_find_top_key(hdr, hdr_len, k_alg, 3u, &pos);
    if (rc != JWT_OK) {
        return (rc == JWT_ERR_NOT_FOUND) ? JWT_ERR_BAD_ALG : rc;
    }
    rc = json_parse_string(hdr, hdr_len, &pos, claims->alg, (DWORD)sizeof(claims->alg), &out_len);
    if (rc != JWT_OK) {
        return JWT_ERR_BAD_ALG;
    }
    claims->alg_len = out_len;
    claims->alg_id = parse_alg_name_strict(claims->alg, out_len);
    if (!alg_is_allowed(claims->alg_id, allow_mask)) {
        return JWT_ERR_BAD_ALG;
    }
    claims->present_mask |= JWT_CLAIM_HAS_ALG;

    rc = json_find_top_key(hdr, hdr_len, k_typ, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_string(hdr, hdr_len, &pos, claims->typ, (DWORD)sizeof(claims->typ), &out_len);
        if (rc != JWT_OK) return rc;
        claims->typ_len = out_len;
        claims->present_mask |= JWT_CLAIM_HAS_TYP;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    rc = json_find_top_key(hdr, hdr_len, k_kid, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_string(hdr, hdr_len, &pos, claims->kid, (DWORD)sizeof(claims->kid), &out_len);
        if (rc != JWT_OK) return rc;
        claims->kid_len = out_len;
        claims->present_mask |= JWT_CLAIM_HAS_KID;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    return JWT_OK;
}

INTERNAL LONG json_extract_payload_claims(const BYTE *pay, DWORD pay_len, JwtClaims *claims) {
    DWORD pos = 0u;
    DWORD out_len = 0u;
    LONG rc;

    static const BYTE k_iss[3] = { 'i', 's', 's' };
    static const BYTE k_sub[3] = { 's', 'u', 'b' };
    static const BYTE k_aud[3] = { 'a', 'u', 'd' };
    static const BYTE k_jti[3] = { 'j', 't', 'i' };
    static const BYTE k_exp[3] = { 'e', 'x', 'p' };
    static const BYTE k_nbf[3] = { 'n', 'b', 'f' };
    static const BYTE k_iat[3] = { 'i', 'a', 't' };

    /* Validate overall JSON object structure even if optional claims are absent */
    rc = json_find_top_key(pay, pay_len, k_iss, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_string(pay, pay_len, &pos, claims->iss, (DWORD)sizeof(claims->iss), &out_len);
        if (rc != JWT_OK) return rc;
        claims->iss_len = out_len;
        claims->present_mask |= JWT_CLAIM_HAS_ISS;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    rc = json_find_top_key(pay, pay_len, k_sub, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_string(pay, pay_len, &pos, claims->sub, (DWORD)sizeof(claims->sub), &out_len);
        if (rc != JWT_OK) return rc;
        claims->sub_len = out_len;
        claims->present_mask |= JWT_CLAIM_HAS_SUB;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    rc = json_find_top_key(pay, pay_len, k_aud, 3u, &pos);
    if (rc == JWT_OK) {
        if (pay[pos] == '"') {
            rc = json_parse_string(pay, pay_len, &pos, claims->aud, (DWORD)sizeof(claims->aud), &out_len);
            if (rc != JWT_OK) return rc;
            claims->aud_len = out_len;
            claims->present_mask |= JWT_CLAIM_HAS_AUD;
        } else if (pay[pos] == '[') {
            /* Store first string element for convenience; aud_matches checks full array */
            DWORD ap = pos + 1u;
            json_skip_ws(pay, pay_len, &ap);
            if (ap < pay_len && pay[ap] == '"') {
                rc = json_parse_string(pay, pay_len, &ap, claims->aud, (DWORD)sizeof(claims->aud), &out_len);
                if (rc != JWT_OK) return rc;
                claims->aud_len = out_len;
                claims->present_mask |= JWT_CLAIM_HAS_AUD;
            }
        } else {
            return JWT_ERR_BAD_TYPE;
        }
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    rc = json_find_top_key(pay, pay_len, k_jti, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_string(pay, pay_len, &pos, claims->jti, (DWORD)sizeof(claims->jti), &out_len);
        if (rc != JWT_OK) return rc;
        claims->jti_len = out_len;
        claims->present_mask |= JWT_CLAIM_HAS_JTI;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    rc = json_find_top_key(pay, pay_len, k_exp, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_int64_strict(pay, pay_len, &pos, &claims->exp);
        if (rc != JWT_OK) return rc;
        claims->present_mask |= JWT_CLAIM_HAS_EXP;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    rc = json_find_top_key(pay, pay_len, k_nbf, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_int64_strict(pay, pay_len, &pos, &claims->nbf);
        if (rc != JWT_OK) return rc;
        claims->present_mask |= JWT_CLAIM_HAS_NBF;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    rc = json_find_top_key(pay, pay_len, k_iat, 3u, &pos);
    if (rc == JWT_OK) {
        rc = json_parse_int64_strict(pay, pay_len, &pos, &claims->iat);
        if (rc != JWT_OK) return rc;
        claims->present_mask |= JWT_CLAIM_HAS_IAT;
    } else if (rc != JWT_ERR_NOT_FOUND) {
        return rc;
    }

    return JWT_OK;
}

/* ---- JWT 3-part splitter ---- */

INTERNAL LONG jwt_split_3(const BYTE *tok, DWORD tok_len,
                          DWORD *dot1_out, DWORD *dot2_out) {
    DWORD i;
    DWORD dots = 0u;
    DWORD d1 = 0u, d2 = 0u;

    for (i = 0u; i < tok_len; ++i) {
        BYTE c = tok[i];
        if (c == '.') {
            if (dots == 0u) {
                d1 = i;
            } else if (dots == 1u) {
                d2 = i;
            } else {
                return JWT_ERR_BAD_FORMAT;
            }
            dots++;
        }
    }
    if (dots != 2u) {
        return JWT_ERR_BAD_FORMAT;
    }
    if (d1 == 0u || d2 <= d1 + 1u || d2 + 1u >= tok_len) {
        return JWT_ERR_BAD_FORMAT;
    }
    *dot1_out = d1;
    *dot2_out = d2;
    return JWT_OK;
}

/* ---- Overflow-safe time-claim validation ---- */

INTERNAL LONG validate_time_claims_internal(LONGLONG now_epoch, DWORD skew_sec,
                                            DWORD req_flags, DWORD max_age_sec,
                                            int has_exp, LONGLONG exp_val,
                                            int has_nbf, LONGLONG nbf_val,
                                            int has_iat, LONGLONG iat_val) {
    LONGLONG skew = (LONGLONG)skew_sec;

    if ((req_flags & JWT_REQ_EXP) && !has_exp) return JWT_ERR_MISSING_CLAIM;
    if ((req_flags & JWT_REQ_NBF) && !has_nbf) return JWT_ERR_MISSING_CLAIM;
    if ((req_flags & JWT_REQ_IAT) && !has_iat) return JWT_ERR_MISSING_CLAIM;

    if (has_exp) {
        /* Expired if now_epoch >= exp_val + skew_sec  <=>  now_epoch - exp_val >= skew */
        if (now_epoch >= exp_val) {
            QWORD diff = (QWORD)now_epoch - (QWORD)exp_val;
            if (diff >= (QWORD)skew) {
                return JWT_ERR_EXPIRED;
            }
        }
    }

    if (has_nbf) {
        /* Not yet valid if now_epoch + skew_sec < nbf_val  <=>  nbf_val - now_epoch > skew */
        if (nbf_val > now_epoch) {
            QWORD diff = (QWORD)nbf_val - (QWORD)now_epoch;
            if (diff > (QWORD)skew) {
                return JWT_ERR_NOT_YET_VALID;
            }
        }
    }

    if (has_iat) {
        if (req_flags & JWT_CHECK_IAT_FUTURE) {
            if (iat_val > now_epoch) {
                QWORD diff = (QWORD)iat_val - (QWORD)now_epoch;
                if (diff > (QWORD)skew) {
                    return JWT_ERR_IAT_FUTURE;
                }
            }
        }
        if (max_age_sec > 0u) {
            if (now_epoch > iat_val) {
                QWORD age = (QWORD)now_epoch - (QWORD)iat_val;
                if (age > (QWORD)max_age_sec + (QWORD)skew) {
                    return JWT_ERR_TOO_OLD;
                }
            }
        }
    }

    return JWT_OK;
}

/* ============================================================================
 * Exported WASM API
 * ============================================================================ */

WASM_EXPORT DWORD jwt_version(void) {
    return JWT_VERSION;
}

WASM_EXPORT LONG jwt_last_error(void) {
    return g_last_error;
}

WASM_EXPORT BYTE *jwt_get_token_buf(void) { return g_token_buf; }
WASM_EXPORT DWORD jwt_get_token_cap(void) { return JWT_TOKEN_CAP; }

WASM_EXPORT BYTE *jwt_get_header_buf(void) { return g_header_buf; }
WASM_EXPORT DWORD jwt_get_header_cap(void) { return JWT_PART_CAP; }
WASM_EXPORT DWORD jwt_get_last_header_len(void) { return g_last_header_len; }

WASM_EXPORT BYTE *jwt_get_payload_buf(void) { return g_payload_buf; }
WASM_EXPORT DWORD jwt_get_payload_cap(void) { return JWT_PART_CAP; }
WASM_EXPORT DWORD jwt_get_last_payload_len(void) { return g_last_payload_len; }

WASM_EXPORT BYTE *jwt_get_sig_buf(void) { return g_sig_buf; }
WASM_EXPORT DWORD jwt_get_last_sig_len(void) { return g_last_sig_len; }

WASM_EXPORT BYTE *jwt_get_key_buf(void) { return g_key_buf; }
WASM_EXPORT DWORD jwt_get_key_cap(void) { return JWT_KEY_CAP; }

WASM_EXPORT BYTE *jwt_get_out_buf(void) { return g_out_buf; }
WASM_EXPORT DWORD jwt_get_out_cap(void) { return JWT_OUT_CAP; }
WASM_EXPORT DWORD jwt_get_last_out_len(void) { return g_last_out_len; }

WASM_EXPORT BYTE jwt_get_last_alg(void) { return g_last_alg; }

/* ---- Constant-time compare ---- */

WASM_EXPORT LONG jwt_ct_equal(const BYTE *a, const BYTE *b, DWORD len) {
    return jwt_ct_eq_fixed(a, b, len) ? 1 : 0;
}

/* ---- Algorithm allow-list helpers ---- */

WASM_EXPORT BYTE jwt_parse_alg(const BYTE *name, DWORD len) {
    return parse_alg_name_strict(name, len);
}

WASM_EXPORT LONG jwt_is_alg_allowed(BYTE alg_id, DWORD allow_mask) {
    return alg_is_allowed(alg_id, allow_mask) ? 1 : 0;
}

/* ---- SHA-256 / SHA-384 / SHA-512 direct exports ---- */

WASM_EXPORT LONG jwt_sha256(const BYTE *data, DWORD len, BYTE *out32) {
    if (!out32) return (g_last_error = JWT_ERR_INVALID);
    sha256_init(&g_sha256_ctx);
    if (len > 0u && data) {
        sha256_update(&g_sha256_ctx, data, len);
    }
    sha256_final(&g_sha256_ctx, out32);
    g_last_error = JWT_OK;
    return JWT_OK;
}

WASM_EXPORT LONG jwt_sha384(const BYTE *data, DWORD len, BYTE *out48) {
    if (!out48) return (g_last_error = JWT_ERR_INVALID);
    sha384_init(&g_sha512_ctx);
    if (len > 0u && data) {
        sha512_update(&g_sha512_ctx, data, len);
    }
    sha512_final_n(&g_sha512_ctx, out48, 6u);
    g_last_error = JWT_OK;
    return JWT_OK;
}

WASM_EXPORT LONG jwt_sha512(const BYTE *data, DWORD len, BYTE *out64) {
    if (!out64) return (g_last_error = JWT_ERR_INVALID);
    sha512_init(&g_sha512_ctx);
    if (len > 0u && data) {
        sha512_update(&g_sha512_ctx, data, len);
    }
    sha512_final_n(&g_sha512_ctx, out64, 8u);
    g_last_error = JWT_OK;
    return JWT_OK;
}

/* ---- HMAC-SHA256 / 384 / 512 direct export ---- */

WASM_EXPORT LONG jwt_hmac(BYTE alg_id, const BYTE *key, DWORD key_len,
                          const BYTE *msg, DWORD msg_len, BYTE *out_mac, DWORD out_cap) {
    DWORD dlen = hmac_digest_len(alg_id);
    DWORD written = 0u;
    LONG rc;
    if (dlen == 0u) return (g_last_error = JWT_ERR_BAD_ALG);
    if (!out_mac || out_cap < dlen) return (g_last_error = JWT_ERR_BUFFER_SMALL);
    rc = hmac_compute(alg_id, key, key_len, msg, msg_len, out_mac, &written);
    g_last_error = rc;
    return (rc == JWT_OK) ? (LONG)written : rc;
}

/* ---- Base64URL direct exports ---- */

WASM_EXPORT LONG jwt_b64u_encode(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap) {
    DWORD out_len = 0u;
    LONG rc;
    if (!dst) return (g_last_error = JWT_ERR_INVALID);
    rc = b64u_encode_internal(src, src_len, dst, dst_cap, &out_len);
    g_last_error = rc;
    return (rc == JWT_OK) ? (LONG)out_len : rc;
}

WASM_EXPORT LONG jwt_b64u_decode(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap) {
    DWORD out_len = 0u;
    LONG rc;
    if (!dst) return (g_last_error = JWT_ERR_INVALID);
    rc = b64u_decode_internal(src, src_len, dst, dst_cap, &out_len);
    g_last_error = rc;
    return (rc == JWT_OK) ? (LONG)out_len : rc;
}

/* ---- Sign / build JWT from g_header_buf, g_payload_buf, g_key_buf -> g_out_buf ---- */

WASM_EXPORT LONG jwt_sign_parts(BYTE alg_id, DWORD hdr_len, DWORD pay_len, DWORD key_len) {
    DWORD b64h_len = 0u;
    DWORD b64p_len = 0u;
    DWORD b64s_len = 0u;
    DWORD mac_len = 0u;
    DWORD pos = 0u;
    LONG rc;

    if (!alg_is_allowed(alg_id, JWT_ALLOW_ALL_HS)) {
        return (g_last_error = JWT_ERR_BAD_ALG);
    }
    if (hdr_len == 0u || hdr_len > JWT_PART_CAP || pay_len > JWT_PART_CAP || key_len > JWT_KEY_CAP) {
        return (g_last_error = JWT_ERR_INVALID);
    }

    rc = b64u_encode_internal(g_header_buf, hdr_len, g_out_buf, JWT_OUT_CAP, &b64h_len);
    if (rc != JWT_OK) return (g_last_error = rc);
    pos = b64h_len;

    if (pos + 1u > JWT_OUT_CAP) return (g_last_error = JWT_ERR_BUFFER_SMALL);
    g_out_buf[pos++] = '.';

    rc = b64u_encode_internal(g_payload_buf, pay_len, g_out_buf + pos, JWT_OUT_CAP - pos, &b64p_len);
    if (rc != JWT_OK) return (g_last_error = rc);
    pos += b64p_len;

    /* Compute HMAC over "base64url(header).base64url(payload)" */
    rc = hmac_compute(alg_id, g_key_buf, key_len, g_out_buf, pos, g_sig_buf, &mac_len);
    if (rc != JWT_OK) return (g_last_error = rc);
    g_last_sig_len = mac_len;

    if (pos + 1u > JWT_OUT_CAP) return (g_last_error = JWT_ERR_BUFFER_SMALL);
    g_out_buf[pos++] = '.';

    rc = b64u_encode_internal(g_sig_buf, mac_len, g_out_buf + pos, JWT_OUT_CAP - pos, &b64s_len);
    if (rc != JWT_OK) return (g_last_error = rc);
    pos += b64s_len;

    g_last_alg = alg_id;
    g_last_out_len = pos;
    g_last_error = JWT_OK;
    return (LONG)pos;
}

/* Convenience signer that generates the canonical JWS header {"alg":"HSxxx","typ":"JWT"} */
WASM_EXPORT LONG jwt_sign_payload(BYTE alg_id, DWORD pay_len, DWORD key_len) {
    static const BYTE hdr_hs256[27] = "{\"alg\":\"HS256\",\"typ\":\"JWT\"}";
    static const BYTE hdr_hs384[27] = "{\"alg\":\"HS384\",\"typ\":\"JWT\"}";
    static const BYTE hdr_hs512[27] = "{\"alg\":\"HS512\",\"typ\":\"JWT\"}";
    const BYTE *h;

    if (alg_id == JWT_ALG_HS256) h = hdr_hs256;
    else if (alg_id == JWT_ALG_HS384) h = hdr_hs384;
    else if (alg_id == JWT_ALG_HS512) h = hdr_hs512;
    else return (g_last_error = JWT_ERR_BAD_ALG);

    jwt_copy(g_header_buf, h, 27u);
    g_last_header_len = 27u;
    return jwt_sign_parts(alg_id, 27u, pay_len, key_len);
}

/* ---- Verify JWT in g_token_buf with key in g_key_buf ---- */

WASM_EXPORT LONG jwt_verify_token(DWORD tok_len, DWORD key_len, DWORD allow_mask) {
    DWORD dot1 = 0u, dot2 = 0u;
    DWORD sig_b64_len = 0u;
    DWORD decoded_sig_len = 0u;
    DWORD expected_mac_len = 0u;
    LONG rc;

    jwt_zero((BYTE *)&g_claims, (DWORD)sizeof(g_claims));
    g_last_alg = JWT_ALG_INVALID;
    g_last_header_len = 0u;
    g_last_payload_len = 0u;
    g_last_sig_len = 0u;

    if (tok_len == 0u || tok_len > JWT_TOKEN_CAP || key_len > JWT_KEY_CAP) {
        return (g_last_error = JWT_ERR_INVALID);
    }

    rc = jwt_split_3(g_token_buf, tok_len, &dot1, &dot2);
    if (rc != JWT_OK) return (g_last_error = rc);

    /* Decode header */
    rc = b64u_decode_internal(g_token_buf, dot1, g_header_buf, JWT_PART_CAP, &g_last_header_len);
    if (rc != JWT_OK) return (g_last_error = rc);

    /* Extract and strictly validate header alg against allow_mask */
    rc = json_extract_header(g_header_buf, g_last_header_len, &g_claims, allow_mask);
    if (rc != JWT_OK) return (g_last_error = rc);
    g_last_alg = g_claims.alg_id;

    /* Decode signature strictly */
    sig_b64_len = tok_len - (dot2 + 1u);
    rc = b64u_decode_internal(g_token_buf + dot2 + 1u, sig_b64_len, g_b64_scratch, JWT_MAX_DIGEST_LEN + 64u, &decoded_sig_len);
    if (rc != JWT_OK) return (g_last_error = rc);

    /* Compute expected HMAC over signing input (header_b64.payload_b64) */
    rc = hmac_compute(g_claims.alg_id, g_key_buf, key_len, g_token_buf, dot2, g_sig_buf, &expected_mac_len);
    if (rc != JWT_OK) return (g_last_error = rc);
    g_last_sig_len = expected_mac_len;

    if (decoded_sig_len != expected_mac_len) {
        return (g_last_error = JWT_ERR_BAD_SIG);
    }
    if (!jwt_ct_eq_fixed(g_b64_scratch, g_sig_buf, expected_mac_len)) {
        return (g_last_error = JWT_ERR_BAD_SIG);
    }

    /* Decode payload strictly */
    rc = b64u_decode_internal(g_token_buf + dot1 + 1u, dot2 - dot1 - 1u, g_payload_buf, JWT_PART_CAP, &g_last_payload_len);
    if (rc != JWT_OK) return (g_last_error = rc);

    /* Parse and validate top-level payload claims */
    rc = json_extract_payload_claims(g_payload_buf, g_last_payload_len, &g_claims);
    if (rc != JWT_OK) return (g_last_error = rc);

    g_last_error = JWT_OK;
    return JWT_OK;
}

/* Full verify + time-claim validation */
WASM_EXPORT LONG jwt_verify_and_validate(DWORD tok_len, DWORD key_len, DWORD allow_mask,
                                         LONGLONG now_epoch, DWORD skew_sec,
                                         DWORD req_flags, DWORD max_age_sec) {
    LONG rc = jwt_verify_token(tok_len, key_len, allow_mask);
    if (rc != JWT_OK) {
        return rc;
    }
    rc = validate_time_claims_internal(
        now_epoch, skew_sec, req_flags, max_age_sec,
        (g_claims.present_mask & JWT_CLAIM_HAS_EXP) != 0u, g_claims.exp,
        (g_claims.present_mask & JWT_CLAIM_HAS_NBF) != 0u, g_claims.nbf,
        (g_claims.present_mask & JWT_CLAIM_HAS_IAT) != 0u, g_claims.iat
    );
    g_last_error = rc;
    return rc;
}

/* Standalone time-claim validator */
WASM_EXPORT LONG jwt_validate_time_claims(LONGLONG now_epoch, DWORD skew_sec,
                                          DWORD req_flags, DWORD max_age_sec,
                                          LONG has_exp, LONGLONG exp_val,
                                          LONG has_nbf, LONGLONG nbf_val,
                                          LONG has_iat, LONGLONG iat_val) {
    LONG rc = validate_time_claims_internal(
        now_epoch, skew_sec, req_flags, max_age_sec,
        has_exp != 0, exp_val,
        has_nbf != 0, nbf_val,
        has_iat != 0, iat_val
    );
    g_last_error = rc;
    return rc;
}

/* ---- Claim getters from last verified token ---- */

WASM_EXPORT DWORD jwt_claims_present_mask(void) {
    return g_claims.present_mask;
}

WASM_EXPORT LONGLONG jwt_claim_get_exp(void) { return g_claims.exp; }
WASM_EXPORT LONGLONG jwt_claim_get_nbf(void) { return g_claims.nbf; }
WASM_EXPORT LONGLONG jwt_claim_get_iat(void) { return g_claims.iat; }

WASM_EXPORT LONG jwt_claim_copy_str(DWORD claim_id, BYTE *out, DWORD out_cap) {
    const BYTE *src = NULL;
    DWORD len = 0u;
    if (!out) return (g_last_error = JWT_ERR_INVALID);
    switch (claim_id) {
        case JWT_CLAIM_HAS_ALG: src = g_claims.alg; len = g_claims.alg_len; break;
        case JWT_CLAIM_HAS_TYP: src = g_claims.typ; len = g_claims.typ_len; break;
        case JWT_CLAIM_HAS_KID: src = g_claims.kid; len = g_claims.kid_len; break;
        case JWT_CLAIM_HAS_ISS: src = g_claims.iss; len = g_claims.iss_len; break;
        case JWT_CLAIM_HAS_SUB: src = g_claims.sub; len = g_claims.sub_len; break;
        case JWT_CLAIM_HAS_AUD: src = g_claims.aud; len = g_claims.aud_len; break;
        case JWT_CLAIM_HAS_JTI: src = g_claims.jti; len = g_claims.jti_len; break;
        default: return (g_last_error = JWT_ERR_INVALID);
    }
    if ((g_claims.present_mask & claim_id) == 0u) {
        return (g_last_error = JWT_ERR_NOT_FOUND);
    }
    if (len > out_cap) {
        return (g_last_error = JWT_ERR_BUFFER_SMALL);
    }
    jwt_copy(out, src, len);
    g_last_error = JWT_OK;
    return (LONG)len;
}

/* Generic top-level JSON string extractor */
WASM_EXPORT LONG jwt_json_get_string(const BYTE *json, DWORD json_len,
                                     const BYTE *key, DWORD key_len,
                                     BYTE *out, DWORD out_cap) {
    DWORD pos = 0u, out_len = 0u;
    LONG rc;
    if (!json || !key || !out) return (g_last_error = JWT_ERR_INVALID);
    rc = json_find_top_key(json, json_len, key, key_len, &pos);
    if (rc != JWT_OK) return (g_last_error = rc);
    rc = json_parse_string(json, json_len, &pos, out, out_cap, &out_len);
    g_last_error = rc;
    return (rc == JWT_OK) ? (LONG)out_len : rc;
}

/* Check if top-level "aud" matches expected (supports string or array of strings) */
WASM_EXPORT LONG jwt_json_aud_matches(const BYTE *json, DWORD json_len,
                                      const BYTE *expected, DWORD expected_len) {
    static const BYTE k_aud[3] = { 'a', 'u', 'd' };
    DWORD pos = 0u, elem_len = 0u;
    LONG rc;
    if (!json || !expected) return (g_last_error = JWT_ERR_INVALID);
    rc = json_find_top_key(json, json_len, k_aud, 3u, &pos);
    if (rc != JWT_OK) return (g_last_error = rc);
    if (json[pos] == '"') {
        rc = json_parse_string(json, json_len, &pos, g_claim_scratch, JWT_CLAIM_STR_CAP, &elem_len);
        if (rc != JWT_OK) return (g_last_error = rc);
        g_last_error = JWT_OK;
        return jwt_bytes_eq(g_claim_scratch, elem_len, expected, expected_len) ? 1 : 0;
    }
    if (json[pos] == '[') {
        int matched = 0;
        pos++;
        json_skip_ws(json, json_len, &pos);
        if (pos < json_len && json[pos] == ']') {
            g_last_error = JWT_OK;
            return 0;
        }
        for (;;) {
            json_skip_ws(json, json_len, &pos);
            rc = json_parse_string(json, json_len, &pos, g_claim_scratch, JWT_CLAIM_STR_CAP, &elem_len);
            if (rc != JWT_OK) return (g_last_error = rc);
            if (jwt_bytes_eq(g_claim_scratch, elem_len, expected, expected_len)) {
                matched = 1;
            }
            json_skip_ws(json, json_len, &pos);
            if (pos >= json_len) return (g_last_error = JWT_ERR_BAD_JSON);
            if (json[pos] == ',') {
                pos++;
                continue;
            }
            if (json[pos] == ']') {
                break;
            }
            return (g_last_error = JWT_ERR_BAD_JSON);
        }
        g_last_error = JWT_OK;
        return matched ? 1 : 0;
    }
    return (g_last_error = JWT_ERR_BAD_TYPE);
}

/* Generic top-level JSON integer extractor (result stored in g_out_buf as LE i64 or via caller pointer) */
WASM_EXPORT LONG jwt_json_get_int64(const BYTE *json, DWORD json_len,
                                    const BYTE *key, DWORD key_len,
                                    LONGLONG *out_val) {
    DWORD pos = 0u;
    LONG rc;
    if (!json || !key || !out_val) return (g_last_error = JWT_ERR_INVALID);
    rc = json_find_top_key(json, json_len, key, key_len, &pos);
    if (rc != JWT_OK) return (g_last_error = rc);
    rc = json_parse_int64_strict(json, json_len, &pos, out_val);
    g_last_error = rc;
    return rc;
}

/* Split JWT into header/payload/sig dot offsets (writes d1, d2 to out_dots[0..1]) */
WASM_EXPORT LONG jwt_split(const BYTE *tok, DWORD tok_len, DWORD *out_dots) {
    DWORD d1 = 0u, d2 = 0u;
    LONG rc;
    if (!tok || !out_dots) return (g_last_error = JWT_ERR_INVALID);
    rc = jwt_split_3(tok, tok_len, &d1, &d2);
    if (rc != JWT_OK) return (g_last_error = rc);
    out_dots[0] = d1;
    out_dots[1] = d2;
    g_last_error = JWT_OK;
    return JWT_OK;
}
