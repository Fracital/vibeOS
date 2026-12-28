/*
 * Standalone freestanding wasm32 HOTP / TOTP and otpauth:// URI parser core.
 *
 * Specifications:
 *   - FIPS 180-4: Secure Hash Standard (SHA-1, SHA-256, SHA-512)
 *   - RFC 2104:   HMAC: Keyed-Hashing for Message Authentication
 *   - RFC 4226:   HOTP: An HMAC-Based One-Time Password Algorithm
 *   - RFC 6238:   TOTP: Time-Based One-Time Password Algorithm
 *   - RFC 4648:   The Base16, Base32, and Base64 Data Encodings (Base32)
 *   - Key URI Format: otpauth://totp|hotp/<label>?secret=...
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

#define OTP_ALG_SHA1   1u
#define OTP_ALG_SHA256 2u
#define OTP_ALG_SHA512 3u

/* ---- URI types ---- */

#define OTP_TYPE_INVALID 0u
#define OTP_TYPE_HOTP    1u
#define OTP_TYPE_TOTP    2u

/* ---- Digest and block sizes (bytes) ---- */

#define OTP_SHA1_DIGEST_LEN    20u
#define OTP_SHA1_BLOCK_LEN     64u

#define OTP_SHA256_DIGEST_LEN  32u
#define OTP_SHA256_BLOCK_LEN   64u

#define OTP_SHA512_DIGEST_LEN  64u
#define OTP_SHA512_BLOCK_LEN   128u

#define OTP_MAX_DIGEST_LEN     64u
#define OTP_MAX_BLOCK_LEN      128u

/* ---- Error codes ---- */

#define OTP_OK                 0
#define OTP_ERR_INVALID_ARG   (-1)
#define OTP_ERR_BAD_ALG       (-2)
#define OTP_ERR_BAD_DIGITS    (-3)
#define OTP_ERR_BAD_PERIOD    (-4)
#define OTP_ERR_BAD_BASE32    (-5)
#define OTP_ERR_BUF_TOO_SMALL (-6)
#define OTP_ERR_BAD_URI       (-7)
#define OTP_ERR_NO_SECRET     (-8)
#define OTP_ERR_BAD_CODE      (-9)

/* ---- Limits ---- */

#define OTP_SCRATCH_SIZE       16384u
#define OTP_URI_LABEL_MAX      256u
#define OTP_URI_ISSUER_MAX     128u
#define OTP_URI_ACCOUNT_MAX    128u
#define OTP_URI_SECRET_B32_MAX 256u
#define OTP_URI_SECRET_MAX     128u
#define OTP_DEFAULT_DIGITS     6u
#define OTP_DEFAULT_PERIOD     30u
#define OTP_MAX_SKEW           100u

/* ---- Parsed otpauth:// URI structure ---- */

typedef struct {
    DWORD type;
    DWORD algorithm;
    DWORD digits;
    DWORD period;
    QWORD counter;
    DWORD has_counter;
    DWORD has_issuer;
    DWORD label_len;
    DWORD issuer_len;
    DWORD account_len;
    DWORD secret_b32_len;
    DWORD secret_len;
    BYTE  label[OTP_URI_LABEL_MAX];
    BYTE  issuer[OTP_URI_ISSUER_MAX];
    BYTE  account[OTP_URI_ACCOUNT_MAX];
    BYTE  secret_b32[OTP_URI_SECRET_B32_MAX];
    BYTE  secret[OTP_URI_SECRET_MAX];
} otp_uri_t;

/* ---- Hash contexts ---- */

typedef struct {
    DWORD state[5];
    QWORD bit_count;
    BYTE  buffer[64];
    DWORD buf_len;
} otp_sha1_ctx_t;

typedef struct {
    DWORD state[8];
    QWORD bit_count;
    BYTE  buffer[64];
    DWORD buf_len;
} otp_sha256_ctx_t;

typedef struct {
    QWORD state[8];
    QWORD count_lo;
    QWORD count_hi;
    BYTE  buffer[128];
    DWORD buf_len;
} otp_sha512_ctx_t;

/* ---- Static scratch and working buffers (avoid wasm32 64 KiB stack pressure) ---- */

static BYTE g_scratch[OTP_SCRATCH_SIZE];
static otp_uri_t g_uri;
static otp_sha1_ctx_t g_sha1_ctx;
static otp_sha256_ctx_t g_sha256_ctx;
static otp_sha512_ctx_t g_sha512_ctx;
static BYTE g_hmac_key_block[OTP_MAX_BLOCK_LEN];
static BYTE g_hmac_ipad[OTP_MAX_BLOCK_LEN];
static BYTE g_hmac_opad[OTP_MAX_BLOCK_LEN];
static BYTE g_hmac_inner[OTP_MAX_DIGEST_LEN];
static BYTE g_otp_digest[OTP_MAX_DIGEST_LEN];
static BYTE g_uri_tmp_key[64];
static BYTE g_uri_tmp_val[OTP_URI_SECRET_B32_MAX];

/* ---- Freestanding memory helpers (volatile to prevent clang libcall lowering) ---- */

INTERNAL void otp_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void otp_set(void *dst, BYTE val, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = val;
    }
}

INTERNAL void otp_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD otp_ct_eq(const BYTE *a, const BYTE *b, size_t n) {
    volatile BYTE diff = 0u;
    size_t i;
    for (i = 0; i < n; i++) {
        diff = (BYTE)(diff | (BYTE)(a[i] ^ b[i]));
    }
    return diff == 0u ? 1u : 0u;
}

INTERNAL DWORD otp_ct_eq_u32(DWORD a, DWORD b) {
    volatile DWORD x = a ^ b;
    x |= x >> 16;
    x |= x >> 8;
    x |= x >> 4;
    x |= x >> 2;
    x |= x >> 1;
    return (x & 1u) ^ 1u;
}

INTERNAL BYTE otp_tolower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL DWORD otp_eq_ci_lit(const BYTE *a, DWORD a_len, const char *lit) {
    DWORD i = 0u;
    while (lit[i] != '\0') {
        if (i >= a_len) {
            return 0u;
        }
        if (otp_tolower(a[i]) != otp_tolower((BYTE)lit[i])) {
            return 0u;
        }
        i++;
    }
    return i == a_len ? 1u : 0u;
}

INTERNAL DWORD otp_rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32u - n));
}

INTERNAL DWORD otp_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL QWORD otp_rotr64(QWORD x, DWORD n) {
    return (x >> n) | (x << (64u - n));
}

INTERNAL DWORD otp_load_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void otp_store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL QWORD otp_load_be64(const BYTE *p) {
    return ((QWORD)p[0] << 56) |
           ((QWORD)p[1] << 48) |
           ((QWORD)p[2] << 40) |
           ((QWORD)p[3] << 32) |
           ((QWORD)p[4] << 24) |
           ((QWORD)p[5] << 16) |
           ((QWORD)p[6] << 8)  |
           ((QWORD)p[7]);
}

INTERNAL void otp_store_be64(BYTE *p, QWORD v) {
    p[0] = (BYTE)((v >> 56) & 0xFFu);
    p[1] = (BYTE)((v >> 48) & 0xFFu);
    p[2] = (BYTE)((v >> 40) & 0xFFu);
    p[3] = (BYTE)((v >> 32) & 0xFFu);
    p[4] = (BYTE)((v >> 24) & 0xFFu);
    p[5] = (BYTE)((v >> 16) & 0xFFu);
    p[6] = (BYTE)((v >> 8)  & 0xFFu);
    p[7] = (BYTE)(v & 0xFFu);
}

/* ---- SHA-1 (FIPS 180-4) ---- */

INTERNAL void sha1_transform(otp_sha1_ctx_t *ctx, const BYTE block[64]) {
    DWORD w[80];
    DWORD a, b, c, d, e, f, k, temp;
    DWORD i;

    for (i = 0u; i < 16u; i++) {
        w[i] = otp_load_be32(block + (i * 4u));
    }
    for (i = 16u; i < 80u; i++) {
        w[i] = otp_rotl32(w[i - 3u] ^ w[i - 8u] ^ w[i - 14u] ^ w[i - 16u], 1u);
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];

    for (i = 0u; i < 80u; i++) {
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
        temp = otp_rotl32(a, 5u) + f + e + k + w[i];
        e = d;
        d = c;
        c = otp_rotl32(b, 30u);
        b = a;
        a = temp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    otp_zero(w, sizeof(w));
}

INTERNAL void sha1_init(otp_sha1_ctx_t *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->bit_count = 0u;
    ctx->buf_len = 0u;
    otp_zero(ctx->buffer, sizeof(ctx->buffer));
}

INTERNAL void sha1_update(otp_sha1_ctx_t *ctx, const BYTE *data, size_t len) {
    size_t offset = 0u;
    ctx->bit_count += (QWORD)len * 8u;

    if (ctx->buf_len > 0u) {
        size_t need = 64u - ctx->buf_len;
        if (len < need) {
            otp_copy(ctx->buffer + ctx->buf_len, data, len);
            ctx->buf_len += (DWORD)len;
            return;
        }
        otp_copy(ctx->buffer + ctx->buf_len, data, need);
        sha1_transform(ctx, ctx->buffer);
        offset += need;
        ctx->buf_len = 0u;
    }

    while (offset + 64u <= len) {
        sha1_transform(ctx, data + offset);
        offset += 64u;
    }

    if (offset < len) {
        size_t rem = len - offset;
        otp_copy(ctx->buffer, data + offset, rem);
        ctx->buf_len = (DWORD)rem;
    }
}

INTERNAL void sha1_final(otp_sha1_ctx_t *ctx, BYTE out[20]) {
    DWORD i;
    ctx->buffer[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < 64u) {
            ctx->buffer[ctx->buf_len++] = 0u;
        }
        sha1_transform(ctx, ctx->buffer);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 56u) {
        ctx->buffer[ctx->buf_len++] = 0u;
    }
    otp_store_be64(ctx->buffer + 56u, ctx->bit_count);
    sha1_transform(ctx, ctx->buffer);

    for (i = 0u; i < 5u; i++) {
        otp_store_be32(out + (i * 4u), ctx->state[i]);
    }
    otp_zero(ctx, sizeof(*ctx));
}

/* ---- SHA-256 (FIPS 180-4) ---- */

static const DWORD K_SHA256[64] = {
    0x428A2F98u, 0x71374491u, 0xB5C0FBCFu, 0xE9B5DBA5u,
    0x3956C25Bu, 0x59F111F1u, 0x923F82A4u, 0xAB1C5ED5u,
    0xD807AA98u, 0x12835B01u, 0x243185BEu, 0x550C7DC3u,
    0x72BE5D74u, 0x80DEB1FEu, 0x9BDC06A7u, 0xC19BF174u,
    0xE49B69C1u, 0xEFBE4786u, 0x0FC19DC6u, 0x240CA1CCu,
    0x2DE92C6Fu, 0x4A7484AAu, 0x5CB0A9DCu, 0x76F988DAu,
    0x983E5152u, 0xA831C66Du, 0xB00327C8u, 0xBF597FC7u,
    0xC6E00BF3u, 0xD5A79147u, 0x06CA6351u, 0x14292967u,
    0x27B70A85u, 0x2E1B2138u, 0x4D2C6DFCu, 0x53380D13u,
    0x650A7354u, 0x766A0ABBu, 0x81C2C92Eu, 0x92722C85u,
    0xA2BFE8A1u, 0xA81A664Bu, 0xC24B8B70u, 0xC76C51A3u,
    0xD192E819u, 0xD6990624u, 0xF40E3585u, 0x106AA070u,
    0x19A4C116u, 0x1E376C08u, 0x2748774Cu, 0x34B0BCB5u,
    0x391C0CB3u, 0x4ED8AA4Au, 0x5B9CCA4Fu, 0x682E6FF3u,
    0x748F82EEu, 0x78A5636Fu, 0x84C87814u, 0x8CC70208u,
    0x90BEFFFAu, 0xA4506CEBu, 0xBEF9A3F7u, 0xC67178F2u
};

INTERNAL void sha256_transform(otp_sha256_ctx_t *ctx, const BYTE block[64]) {
    DWORD w[64];
    DWORD a, b, c, d, e, f, g, h;
    DWORD s0, s1, ch, maj, t1, t2;
    DWORD i;

    for (i = 0u; i < 16u; i++) {
        w[i] = otp_load_be32(block + (i * 4u));
    }
    for (i = 16u; i < 64u; i++) {
        s0 = otp_rotr32(w[i - 15u], 7u) ^ otp_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        s1 = otp_rotr32(w[i - 2u], 17u) ^ otp_rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];
    f = ctx->state[5];
    g = ctx->state[6];
    h = ctx->state[7];

    for (i = 0u; i < 64u; i++) {
        s1 = otp_rotr32(e, 6u) ^ otp_rotr32(e, 11u) ^ otp_rotr32(e, 25u);
        ch = (e & f) ^ ((~e) & g);
        t1 = h + s1 + ch + K_SHA256[i] + w[i];
        s0 = otp_rotr32(a, 2u) ^ otp_rotr32(a, 13u) ^ otp_rotr32(a, 22u);
        maj = (a & b) ^ (a & c) ^ (b & c);
        t2 = s0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + t1;
        d = c;
        c = b;
        b = a;
        a = t1 + t2;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    ctx->state[5] += f;
    ctx->state[6] += g;
    ctx->state[7] += h;
    otp_zero(w, sizeof(w));
}

INTERNAL void sha256_init(otp_sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6A09E667u;
    ctx->state[1] = 0xBB67AE85u;
    ctx->state[2] = 0x3C6EF372u;
    ctx->state[3] = 0xA54FF53Au;
    ctx->state[4] = 0x510E527Fu;
    ctx->state[5] = 0x9B05688Cu;
    ctx->state[6] = 0x1F83D9ABu;
    ctx->state[7] = 0x5BE0CD19u;
    ctx->bit_count = 0u;
    ctx->buf_len = 0u;
    otp_zero(ctx->buffer, sizeof(ctx->buffer));
}

INTERNAL void sha256_update(otp_sha256_ctx_t *ctx, const BYTE *data, size_t len) {
    size_t offset = 0u;
    ctx->bit_count += (QWORD)len * 8u;

    if (ctx->buf_len > 0u) {
        size_t need = 64u - ctx->buf_len;
        if (len < need) {
            otp_copy(ctx->buffer + ctx->buf_len, data, len);
            ctx->buf_len += (DWORD)len;
            return;
        }
        otp_copy(ctx->buffer + ctx->buf_len, data, need);
        sha256_transform(ctx, ctx->buffer);
        offset += need;
        ctx->buf_len = 0u;
    }

    while (offset + 64u <= len) {
        sha256_transform(ctx, data + offset);
        offset += 64u;
    }

    if (offset < len) {
        size_t rem = len - offset;
        otp_copy(ctx->buffer, data + offset, rem);
        ctx->buf_len = (DWORD)rem;
    }
}

INTERNAL void sha256_final(otp_sha256_ctx_t *ctx, BYTE out[32]) {
    DWORD i;
    ctx->buffer[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < 64u) {
            ctx->buffer[ctx->buf_len++] = 0u;
        }
        sha256_transform(ctx, ctx->buffer);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 56u) {
        ctx->buffer[ctx->buf_len++] = 0u;
    }
    otp_store_be64(ctx->buffer + 56u, ctx->bit_count);
    sha256_transform(ctx, ctx->buffer);

    for (i = 0u; i < 8u; i++) {
        otp_store_be32(out + (i * 4u), ctx->state[i]);
    }
    otp_zero(ctx, sizeof(*ctx));
}

/* ---- SHA-512 (FIPS 180-4) ---- */

static const QWORD K_SHA512[80] = {
    0x428A2F98D728AE22ULL, 0x7137449123EF65CDULL, 0xB5C0FBCFEC4D3B2FULL, 0xE9B5DBA58189DBBCULL,
    0x3956C25BF348B538ULL, 0x59F111F1B605D019ULL, 0x923F82A4AF194F9BULL, 0xAB1C5ED5DA6D8118ULL,
    0xD807AA98A3030242ULL, 0x12835B0145706FBEULL, 0x243185BE4EE4B28CULL, 0x550C7DC3D5FFB4E2ULL,
    0x72BE5D74F27B896FULL, 0x80DEB1FE3B1696B1ULL, 0x9BDC06A725C71235ULL, 0xC19BF174CF692694ULL,
    0xE49B69C19EF14AD2ULL, 0xEFBE4786384F25E3ULL, 0x0FC19DC68B8CD5B5ULL, 0x240CA1CC77AC9C65ULL,
    0x2DE92C6F592B0275ULL, 0x4A7484AA6EA6E483ULL, 0x5CB0A9DCBD41FBD4ULL, 0x76F988DA831153B5ULL,
    0x983E5152EE66DFABULL, 0xA831C66D2DB43210ULL, 0xB00327C898FB213FULL, 0xBF597FC7BEEF0EE4ULL,
    0xC6E00BF33DA88FC2ULL, 0xD5A79147930AA725ULL, 0x06CA6351E003826FULL, 0x142929670A0E6E70ULL,
    0x27B70A8546D22FFCULL, 0x2E1B21385C26C926ULL, 0x4D2C6DFC5AC42AEDULL, 0x53380D139D95B3DFULL,
    0x650A73548BAF63DEULL, 0x766A0ABB3C77B2A8ULL, 0x81C2C92E47EDAEE6ULL, 0x92722C851482353BULL,
    0xA2BFE8A14CF10364ULL, 0xA81A664BBC423001ULL, 0xC24B8B70D0F89791ULL, 0xC76C51A30654BE30ULL,
    0xD192E819D6EF5218ULL, 0xD69906245565A910ULL, 0xF40E35855771202AULL, 0x106AA07032BBD1B8ULL,
    0x19A4C116B8D2D0C8ULL, 0x1E376C085141AB53ULL, 0x2748774CDF8EEB99ULL, 0x34B0BCB5E19B48A8ULL,
    0x391C0CB3C5C95A63ULL, 0x4ED8AA4AE3418ACBULL, 0x5B9CCA4F7763E373ULL, 0x682E6FF3D6B2B8A3ULL,
    0x748F82EE5DEFB2FCULL, 0x78A5636F43172F60ULL, 0x84C87814A1F0AB72ULL, 0x8CC702081A6439ECULL,
    0x90BEFFFA23631E28ULL, 0xA4506CEBDE82BDE9ULL, 0xBEF9A3F7B2C67915ULL, 0xC67178F2E372532BULL,
    0xCA273ECEEA26619CULL, 0xD186B8C721C0C207ULL, 0xEADA7DD6CDE0EB1EULL, 0xF57D4F7FEE6ED178ULL,
    0x06F067AA72176FBAULL, 0x0A637DC5A2C898A6ULL, 0x113F9804BEF90DAEULL, 0x1B710B35131C471BULL,
    0x28DB77F523047D84ULL, 0x32CAAB7B40C72493ULL, 0x3C9EBE0A15C9BEBCULL, 0x431D67C49C100D4CULL,
    0x4CC5D4BECB3E42B6ULL, 0x597F299CFC657E2AULL, 0x5FCB6FAB3AD6FAECULL, 0x6C44198C4A475817ULL
};

static QWORD g_sha512_w[80];

INTERNAL void sha512_transform(otp_sha512_ctx_t *ctx, const BYTE block[128]) {
    QWORD a, b, c, d, e, f, g, h;
    QWORD s0, s1, ch, maj, t1, t2;
    DWORD i;

    for (i = 0u; i < 16u; i++) {
        g_sha512_w[i] = otp_load_be64(block + (i * 8u));
    }
    for (i = 16u; i < 80u; i++) {
        s0 = otp_rotr64(g_sha512_w[i - 15u], 1u) ^ otp_rotr64(g_sha512_w[i - 15u], 8u) ^ (g_sha512_w[i - 15u] >> 7);
        s1 = otp_rotr64(g_sha512_w[i - 2u], 19u) ^ otp_rotr64(g_sha512_w[i - 2u], 61u) ^ (g_sha512_w[i - 2u] >> 6);
        g_sha512_w[i] = g_sha512_w[i - 16u] + s0 + g_sha512_w[i - 7u] + s1;
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];
    f = ctx->state[5];
    g = ctx->state[6];
    h = ctx->state[7];

    for (i = 0u; i < 80u; i++) {
        s1 = otp_rotr64(e, 14u) ^ otp_rotr64(e, 18u) ^ otp_rotr64(e, 41u);
        ch = (e & f) ^ ((~e) & g);
        t1 = h + s1 + ch + K_SHA512[i] + g_sha512_w[i];
        s0 = otp_rotr64(a, 28u) ^ otp_rotr64(a, 34u) ^ otp_rotr64(a, 39u);
        maj = (a & b) ^ (a & c) ^ (b & c);
        t2 = s0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + t1;
        d = c;
        c = b;
        b = a;
        a = t1 + t2;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    ctx->state[5] += f;
    ctx->state[6] += g;
    ctx->state[7] += h;
    otp_zero(g_sha512_w, sizeof(g_sha512_w));
}

INTERNAL void sha512_init(otp_sha512_ctx_t *ctx) {
    ctx->state[0] = 0x6A09E667F3BCC908ULL;
    ctx->state[1] = 0xBB67AE8584CAA73BULL;
    ctx->state[2] = 0x3C6EF372FE94F82BULL;
    ctx->state[3] = 0xA54FF53A5F1D36F1ULL;
    ctx->state[4] = 0x510E527FADE682D1ULL;
    ctx->state[5] = 0x9B05688C2B3E6C1FULL;
    ctx->state[6] = 0x1F83D9ABFB41BD6BULL;
    ctx->state[7] = 0x5BE0CD19137E2179ULL;
    ctx->count_lo = 0u;
    ctx->count_hi = 0u;
    ctx->buf_len = 0u;
    otp_zero(ctx->buffer, sizeof(ctx->buffer));
}

INTERNAL void sha512_update(otp_sha512_ctx_t *ctx, const BYTE *data, size_t len) {
    size_t offset = 0u;
    QWORD add_lo = (QWORD)len << 3;
    QWORD add_hi = (QWORD)len >> 61;
    QWORD new_lo = ctx->count_lo + add_lo;
    if (new_lo < ctx->count_lo) {
        ctx->count_hi++;
    }
    ctx->count_lo = new_lo;
    ctx->count_hi += add_hi;

    if (ctx->buf_len > 0u) {
        size_t need = 128u - ctx->buf_len;
        if (len < need) {
            otp_copy(ctx->buffer + ctx->buf_len, data, len);
            ctx->buf_len += (DWORD)len;
            return;
        }
        otp_copy(ctx->buffer + ctx->buf_len, data, need);
        sha512_transform(ctx, ctx->buffer);
        offset += need;
        ctx->buf_len = 0u;
    }

    while (offset + 128u <= len) {
        sha512_transform(ctx, data + offset);
        offset += 128u;
    }

    if (offset < len) {
        size_t rem = len - offset;
        otp_copy(ctx->buffer, data + offset, rem);
        ctx->buf_len = (DWORD)rem;
    }
}

INTERNAL void sha512_final(otp_sha512_ctx_t *ctx, BYTE out[64]) {
    DWORD i;
    ctx->buffer[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 112u) {
        while (ctx->buf_len < 128u) {
            ctx->buffer[ctx->buf_len++] = 0u;
        }
        sha512_transform(ctx, ctx->buffer);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 112u) {
        ctx->buffer[ctx->buf_len++] = 0u;
    }
    otp_store_be64(ctx->buffer + 112u, ctx->count_hi);
    otp_store_be64(ctx->buffer + 120u, ctx->count_lo);
    sha512_transform(ctx, ctx->buffer);

    for (i = 0u; i < 8u; i++) {
        otp_store_be64(out + (i * 8u), ctx->state[i]);
    }
    otp_zero(ctx, sizeof(*ctx));
}

/* ---- Generic hash metadata ---- */

INTERNAL DWORD otp_alg_digest_len(DWORD alg) {
    if (alg == OTP_ALG_SHA1) return OTP_SHA1_DIGEST_LEN;
    if (alg == OTP_ALG_SHA256) return OTP_SHA256_DIGEST_LEN;
    if (alg == OTP_ALG_SHA512) return OTP_SHA512_DIGEST_LEN;
    return 0u;
}

INTERNAL DWORD otp_alg_block_len(DWORD alg) {
    if (alg == OTP_ALG_SHA1) return OTP_SHA1_BLOCK_LEN;
    if (alg == OTP_ALG_SHA256) return OTP_SHA256_BLOCK_LEN;
    if (alg == OTP_ALG_SHA512) return OTP_SHA512_BLOCK_LEN;
    return 0u;
}

/* ---- Exported scratch buffer ---- */

WASM_EXPORT BYTE *otp_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD otp_scratch_size(void) {
    return OTP_SCRATCH_SIZE;
}

/* ---- Exported SHA functions ---- */

WASM_EXPORT LONG otp_sha1(const BYTE *data, DWORD len, BYTE *out) {
    if (!out || (len > 0u && !data)) {
        return OTP_ERR_INVALID_ARG;
    }
    sha1_init(&g_sha1_ctx);
    if (len > 0u) {
        sha1_update(&g_sha1_ctx, data, (size_t)len);
    }
    sha1_final(&g_sha1_ctx, out);
    return (LONG)OTP_SHA1_DIGEST_LEN;
}

WASM_EXPORT LONG otp_sha256(const BYTE *data, DWORD len, BYTE *out) {
    if (!out || (len > 0u && !data)) {
        return OTP_ERR_INVALID_ARG;
    }
    sha256_init(&g_sha256_ctx);
    if (len > 0u) {
        sha256_update(&g_sha256_ctx, data, (size_t)len);
    }
    sha256_final(&g_sha256_ctx, out);
    return (LONG)OTP_SHA256_DIGEST_LEN;
}

WASM_EXPORT LONG otp_sha512(const BYTE *data, DWORD len, BYTE *out) {
    if (!out || (len > 0u && !data)) {
        return OTP_ERR_INVALID_ARG;
    }
    sha512_init(&g_sha512_ctx);
    if (len > 0u) {
        sha512_update(&g_sha512_ctx, data, (size_t)len);
    }
    sha512_final(&g_sha512_ctx, out);
    return (LONG)OTP_SHA512_DIGEST_LEN;
}

WASM_EXPORT LONG otp_hash(DWORD alg, const BYTE *data, DWORD len, BYTE *out, DWORD out_cap) {
    DWORD dlen = otp_alg_digest_len(alg);
    if (dlen == 0u) {
        return OTP_ERR_BAD_ALG;
    }
    if (!out || out_cap < dlen) {
        return OTP_ERR_BUF_TOO_SMALL;
    }
    if (alg == OTP_ALG_SHA1) return otp_sha1(data, len, out);
    if (alg == OTP_ALG_SHA256) return otp_sha256(data, len, out);
    return otp_sha512(data, len, out);
}

/* ---- HMAC (RFC 2104) ---- */

WASM_EXPORT LONG otp_hmac(DWORD alg, const BYTE *key, DWORD key_len, const BYTE *data, DWORD data_len, BYTE *out, DWORD out_cap) {
    DWORD dlen = otp_alg_digest_len(alg);
    DWORD blen = otp_alg_block_len(alg);
    DWORD i;

    if (dlen == 0u || blen == 0u) {
        return OTP_ERR_BAD_ALG;
    }
    if (!out || (key_len > 0u && !key) || (data_len > 0u && !data)) {
        return OTP_ERR_INVALID_ARG;
    }
    if (out_cap < dlen) {
        return OTP_ERR_BUF_TOO_SMALL;
    }

    otp_zero(g_hmac_key_block, sizeof(g_hmac_key_block));
    if (key_len > blen) {
        if (alg == OTP_ALG_SHA1) {
            sha1_init(&g_sha1_ctx);
            sha1_update(&g_sha1_ctx, key, (size_t)key_len);
            sha1_final(&g_sha1_ctx, g_hmac_key_block);
        } else if (alg == OTP_ALG_SHA256) {
            sha256_init(&g_sha256_ctx);
            sha256_update(&g_sha256_ctx, key, (size_t)key_len);
            sha256_final(&g_sha256_ctx, g_hmac_key_block);
        } else {
            sha512_init(&g_sha512_ctx);
            sha512_update(&g_sha512_ctx, key, (size_t)key_len);
            sha512_final(&g_sha512_ctx, g_hmac_key_block);
        }
    } else if (key_len > 0u) {
        otp_copy(g_hmac_key_block, key, (size_t)key_len);
    }

    for (i = 0u; i < blen; i++) {
        g_hmac_ipad[i] = (BYTE)(g_hmac_key_block[i] ^ 0x36u);
        g_hmac_opad[i] = (BYTE)(g_hmac_key_block[i] ^ 0x5Cu);
    }

    if (alg == OTP_ALG_SHA1) {
        sha1_init(&g_sha1_ctx);
        sha1_update(&g_sha1_ctx, g_hmac_ipad, blen);
        if (data_len > 0u) sha1_update(&g_sha1_ctx, data, (size_t)data_len);
        sha1_final(&g_sha1_ctx, g_hmac_inner);

        sha1_init(&g_sha1_ctx);
        sha1_update(&g_sha1_ctx, g_hmac_opad, blen);
        sha1_update(&g_sha1_ctx, g_hmac_inner, dlen);
        sha1_final(&g_sha1_ctx, out);
    } else if (alg == OTP_ALG_SHA256) {
        sha256_init(&g_sha256_ctx);
        sha256_update(&g_sha256_ctx, g_hmac_ipad, blen);
        if (data_len > 0u) sha256_update(&g_sha256_ctx, data, (size_t)data_len);
        sha256_final(&g_sha256_ctx, g_hmac_inner);

        sha256_init(&g_sha256_ctx);
        sha256_update(&g_sha256_ctx, g_hmac_opad, blen);
        sha256_update(&g_sha256_ctx, g_hmac_inner, dlen);
        sha256_final(&g_sha256_ctx, out);
    } else {
        sha512_init(&g_sha512_ctx);
        sha512_update(&g_sha512_ctx, g_hmac_ipad, blen);
        if (data_len > 0u) sha512_update(&g_sha512_ctx, data, (size_t)data_len);
        sha512_final(&g_sha512_ctx, g_hmac_inner);

        sha512_init(&g_sha512_ctx);
        sha512_update(&g_sha512_ctx, g_hmac_opad, blen);
        sha512_update(&g_sha512_ctx, g_hmac_inner, dlen);
        sha512_final(&g_sha512_ctx, out);
    }

    otp_zero(g_hmac_key_block, sizeof(g_hmac_key_block));
    otp_zero(g_hmac_ipad, sizeof(g_hmac_ipad));
    otp_zero(g_hmac_opad, sizeof(g_hmac_opad));
    otp_zero(g_hmac_inner, sizeof(g_hmac_inner));
    return (LONG)dlen;
}

WASM_EXPORT LONG otp_hmac_sha1(const BYTE *key, DWORD key_len, const BYTE *data, DWORD data_len, BYTE *out) {
    return otp_hmac(OTP_ALG_SHA1, key, key_len, data, data_len, out, OTP_SHA1_DIGEST_LEN);
}

WASM_EXPORT LONG otp_hmac_sha256(const BYTE *key, DWORD key_len, const BYTE *data, DWORD data_len, BYTE *out) {
    return otp_hmac(OTP_ALG_SHA256, key, key_len, data, data_len, out, OTP_SHA256_DIGEST_LEN);
}

WASM_EXPORT LONG otp_hmac_sha512(const BYTE *key, DWORD key_len, const BYTE *data, DWORD data_len, BYTE *out) {
    return otp_hmac(OTP_ALG_SHA512, key, key_len, data, data_len, out, OTP_SHA512_DIGEST_LEN);
}

/* ---- RFC 4226 dynamic truncation and HOTP ---- */

INTERNAL DWORD otp_pow10(DWORD digits) {
    if (digits == 6u) return 1000000u;
    if (digits == 7u) return 10000000u;
    if (digits == 8u) return 100000000u;
    return 0u;
}

INTERNAL LONG otp_format_code(DWORD code, DWORD digits, BYTE *out, DWORD out_cap) {
    DWORD i;
    DWORD v = code;
    if (digits < 6u || digits > 8u) {
        return OTP_ERR_BAD_DIGITS;
    }
    if (!out || out_cap < digits + 1u) {
        return OTP_ERR_BUF_TOO_SMALL;
    }
    for (i = 0u; i < digits; i++) {
        out[digits - 1u - i] = (BYTE)((BYTE)'0' + (BYTE)(v % 10u));
        v /= 10u;
    }
    out[digits] = 0u;
    return (LONG)digits;
}

INTERNAL LONG otp_parse_code_str(const BYTE *code_str, DWORD code_len, DWORD digits, DWORD *out_code) {
    DWORD i;
    DWORD val = 0u;
    if (!code_str || !out_code) {
        return OTP_ERR_INVALID_ARG;
    }
    if (digits < 6u || digits > 8u) {
        return OTP_ERR_BAD_DIGITS;
    }
    if (code_len != digits) {
        return OTP_ERR_BAD_CODE;
    }
    for (i = 0u; i < code_len; i++) {
        BYTE c = code_str[i];
        if (c < (BYTE)'0' || c > (BYTE)'9') {
            return OTP_ERR_BAD_CODE;
        }
        val = val * 10u + (DWORD)(c - (BYTE)'0');
    }
    *out_code = val;
    return OTP_OK;
}

WASM_EXPORT LONG otp_dynamic_truncate(const BYTE *digest, DWORD digest_len, DWORD digits) {
    DWORD offset;
    DWORD bin_code;
    DWORD mod;

    if (!digest || digest_len < 4u) {
        return OTP_ERR_INVALID_ARG;
    }
    mod = otp_pow10(digits);
    if (mod == 0u) {
        return OTP_ERR_BAD_DIGITS;
    }
    offset = (DWORD)(digest[digest_len - 1u] & 0x0Fu);
    if (offset + 4u > digest_len) {
        return OTP_ERR_INVALID_ARG;
    }
    bin_code = ((DWORD)(digest[offset] & 0x7Fu) << 24) |
               ((DWORD)(digest[offset + 1u] & 0xFFu) << 16) |
               ((DWORD)(digest[offset + 2u] & 0xFFu) << 8)  |
               ((DWORD)(digest[offset + 3u] & 0xFFu));
    return (LONG)(bin_code % mod);
}

WASM_EXPORT LONG otp_hotp(DWORD alg, const BYTE *key, DWORD key_len, QWORD counter, DWORD digits) {
    BYTE msg[8];
    LONG dlen;
    LONG code;

    if (digits < 6u || digits > 8u) {
        return OTP_ERR_BAD_DIGITS;
    }
    if (otp_alg_digest_len(alg) == 0u) {
        return OTP_ERR_BAD_ALG;
    }
    if (key_len > 0u && !key) {
        return OTP_ERR_INVALID_ARG;
    }

    otp_store_be64(msg, counter);
    dlen = otp_hmac(alg, key, key_len, msg, 8u, g_otp_digest, sizeof(g_otp_digest));
    if (dlen < 0) {
        return dlen;
    }
    code = otp_dynamic_truncate(g_otp_digest, (DWORD)dlen, digits);
    otp_zero(g_otp_digest, sizeof(g_otp_digest));
    return code;
}

WASM_EXPORT LONG otp_hotp_str(DWORD alg, const BYTE *key, DWORD key_len, QWORD counter, DWORD digits, BYTE *out, DWORD out_cap) {
    LONG code = otp_hotp(alg, key, key_len, counter, digits);
    if (code < 0) {
        return code;
    }
    return otp_format_code((DWORD)code, digits, out, out_cap);
}

WASM_EXPORT LONG otp_hotp_verify(
    DWORD alg,
    const BYTE *key,
    DWORD key_len,
    QWORD counter,
    DWORD digits,
    DWORD code,
    DWORD skew,
    LONG *out_offset
) {
    DWORD mod;
    LONG delta;
    LONG s;
    DWORD matched = 0u;
    LONG best_offset = 0;
    DWORD best_dist = 0xFFFFFFFFu;

    if (otp_alg_digest_len(alg) == 0u) {
        return OTP_ERR_BAD_ALG;
    }
    mod = otp_pow10(digits);
    if (mod == 0u) {
        return OTP_ERR_BAD_DIGITS;
    }
    if (key_len > 0u && !key) {
        return OTP_ERR_INVALID_ARG;
    }
    if (skew > OTP_MAX_SKEW) {
        skew = OTP_MAX_SKEW;
    }
    if (code >= mod) {
        return 0;
    }

    s = (LONG)skew;
    for (delta = -s; delta <= s; delta++) {
        QWORD c;
        DWORD valid_step = 1u;
        LONG cand;
        DWORD is_eq;
        DWORD dist;
        DWORD take;

        if (delta < 0) {
            QWORD back = (QWORD)(-delta);
            if (counter < back) {
                valid_step = 0u;
                c = 0u;
            } else {
                c = counter - back;
            }
        } else {
            QWORD fwd = (QWORD)delta;
            if (counter > (QWORD)(~0ULL) - fwd) {
                valid_step = 0u;
                c = 0u;
            } else {
                c = counter + fwd;
            }
        }

        cand = otp_hotp(alg, key, key_len, c, digits);
        if (cand < 0) {
            return cand;
        }
        is_eq = otp_ct_eq_u32((DWORD)cand, code) & valid_step;
        dist = (DWORD)(delta < 0 ? -delta : delta);
        take = is_eq & (dist < best_dist ? 1u : 0u);
        best_dist = take ? dist : best_dist;
        best_offset = take ? delta : best_offset;
        matched |= is_eq;
    }

    if (out_offset) {
        *out_offset = matched ? best_offset : 0;
    }
    return matched ? 1 : 0;
}

WASM_EXPORT LONG otp_hotp_verify_str(
    DWORD alg,
    const BYTE *key,
    DWORD key_len,
    QWORD counter,
    DWORD digits,
    const BYTE *code_str,
    DWORD code_len,
    DWORD skew,
    LONG *out_offset
) {
    DWORD code = 0u;
    LONG rc = otp_parse_code_str(code_str, code_len, digits, &code);
    if (rc != OTP_OK) {
        return rc == OTP_ERR_BAD_CODE ? 0 : rc;
    }
    return otp_hotp_verify(alg, key, key_len, counter, digits, code, skew, out_offset);
}

/* ---- RFC 6238 TOTP ---- */

WASM_EXPORT QWORD otp_totp_step(QWORD timestamp, DWORD period, QWORD t0) {
    DWORD p = period == 0u ? OTP_DEFAULT_PERIOD : period;
    if (timestamp < t0) {
        return 0u;
    }
    return (timestamp - t0) / (QWORD)p;
}

WASM_EXPORT DWORD otp_totp_remaining(QWORD timestamp, DWORD period, QWORD t0) {
    DWORD p = period == 0u ? OTP_DEFAULT_PERIOD : period;
    QWORD rem;
    if (timestamp < t0) {
        return p;
    }
    rem = (timestamp - t0) % (QWORD)p;
    return p - (DWORD)rem;
}

WASM_EXPORT LONG otp_totp(DWORD alg, const BYTE *key, DWORD key_len, QWORD timestamp, DWORD period, QWORD t0, DWORD digits) {
    QWORD step = otp_totp_step(timestamp, period, t0);
    return otp_hotp(alg, key, key_len, step, digits);
}

WASM_EXPORT LONG otp_totp_str(DWORD alg, const BYTE *key, DWORD key_len, QWORD timestamp, DWORD period, QWORD t0, DWORD digits, BYTE *out, DWORD out_cap) {
    QWORD step = otp_totp_step(timestamp, period, t0);
    return otp_hotp_str(alg, key, key_len, step, digits, out, out_cap);
}

WASM_EXPORT LONG otp_totp_verify(
    DWORD alg,
    const BYTE *key,
    DWORD key_len,
    QWORD timestamp,
    DWORD period,
    QWORD t0,
    DWORD digits,
    DWORD code,
    DWORD skew,
    LONG *out_offset
) {
    QWORD step = otp_totp_step(timestamp, period, t0);
    return otp_hotp_verify(alg, key, key_len, step, digits, code, skew, out_offset);
}

WASM_EXPORT LONG otp_totp_verify_str(
    DWORD alg,
    const BYTE *key,
    DWORD key_len,
    QWORD timestamp,
    DWORD period,
    QWORD t0,
    DWORD digits,
    const BYTE *code_str,
    DWORD code_len,
    DWORD skew,
    LONG *out_offset
) {
    QWORD step = otp_totp_step(timestamp, period, t0);
    return otp_hotp_verify_str(alg, key, key_len, step, digits, code_str, code_len, skew, out_offset);
}

/* ---- RFC 4648 Base32 decoder and encoder ---- */

INTERNAL LONG b32_val(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (LONG)(c - (BYTE)'A');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (LONG)(c - (BYTE)'a');
    }
    if (c >= (BYTE)'2' && c <= (BYTE)'7') {
        return (LONG)(c - (BYTE)'2' + 26u);
    }
    return -1;
}

WASM_EXPORT LONG otp_base32_decode(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap) {
    DWORD i;
    DWORD bits = 0u;
    DWORD acc = 0u;
    DWORD out_len = 0u;
    DWORD data_chars = 0u;
    DWORD saw_pad = 0u;
    DWORD rem;

    if ((src_len > 0u && !src) || (dst_cap > 0u && !dst)) {
        return OTP_ERR_INVALID_ARG;
    }

    for (i = 0u; i < src_len; i++) {
        BYTE c = src[i];
        LONG v;

        if (c == (BYTE)' ' || c == (BYTE)'\t' || c == (BYTE)'\r' || c == (BYTE)'\n' || c == (BYTE)'-') {
            continue;
        }
        if (c == (BYTE)'=') {
            saw_pad = 1u;
            continue;
        }
        if (saw_pad) {
            return OTP_ERR_BAD_BASE32;
        }

        v = b32_val(c);
        if (v < 0) {
            return OTP_ERR_BAD_BASE32;
        }
        data_chars++;
        acc = (acc << 5) | (DWORD)v;
        bits += 5u;
        if (bits >= 8u) {
            bits -= 8u;
            if (out_len >= dst_cap) {
                return OTP_ERR_BUF_TOO_SMALL;
            }
            dst[out_len++] = (BYTE)((acc >> bits) & 0xFFu);
            acc &= (1u << bits) - 1u;
        }
    }

    /* Valid RFC 4648 unpadded quantum lengths mod 8 are 0, 2, 4, 5, 7. */
    rem = data_chars & 7u;
    if (rem == 1u || rem == 3u || rem == 6u) {
        return OTP_ERR_BAD_BASE32;
    }

    return (LONG)out_len;
}

static const BYTE B32_ALPHA[32] = {
    'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H',
    'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P',
    'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X',
    'Y', 'Z', '2', '3', '4', '5', '6', '7'
};

WASM_EXPORT LONG otp_base32_encode(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap, DWORD pad) {
    DWORD i;
    DWORD bits = 0u;
    DWORD acc = 0u;
    DWORD out_len = 0u;

    if ((src_len > 0u && !src) || !dst) {
        return OTP_ERR_INVALID_ARG;
    }

    for (i = 0u; i < src_len; i++) {
        acc = (acc << 8) | (DWORD)src[i];
        bits += 8u;
        while (bits >= 5u) {
            bits -= 5u;
            if (out_len >= dst_cap) {
                return OTP_ERR_BUF_TOO_SMALL;
            }
            dst[out_len++] = B32_ALPHA[(acc >> bits) & 0x1Fu];
            acc &= (1u << bits) - 1u;
        }
    }
    if (bits > 0u) {
        if (out_len >= dst_cap) {
            return OTP_ERR_BUF_TOO_SMALL;
        }
        dst[out_len++] = B32_ALPHA[(acc << (5u - bits)) & 0x1Fu];
    }
    if (pad) {
        while ((out_len & 7u) != 0u) {
            if (out_len >= dst_cap) {
                return OTP_ERR_BUF_TOO_SMALL;
            }
            dst[out_len++] = (BYTE)'=';
        }
    }
    return (LONG)out_len;
}

/* ---- Percent-decoding and integer parsing for otpauth:// URIs ---- */

INTERNAL LONG hex_nibble(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return (LONG)(c - (BYTE)'0');
    if (c >= (BYTE)'A' && c <= (BYTE)'F') return (LONG)(c - (BYTE)'A' + 10u);
    if (c >= (BYTE)'a' && c <= (BYTE)'f') return (LONG)(c - (BYTE)'a' + 10u);
    return -1;
}

INTERNAL LONG pct_decode(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap, DWORD *out_len) {
    DWORD i = 0u;
    DWORD n = 0u;
    while (i < src_len) {
        BYTE c = src[i];
        if (c == (BYTE)'%') {
            LONG hi, lo;
            if (i + 2u >= src_len) {
                return OTP_ERR_BAD_URI;
            }
            hi = hex_nibble(src[i + 1u]);
            lo = hex_nibble(src[i + 2u]);
            if (hi < 0 || lo < 0) {
                return OTP_ERR_BAD_URI;
            }
            c = (BYTE)(((DWORD)hi << 4) | (DWORD)lo);
            i += 3u;
        } else {
            i++;
        }
        if (n + 1u >= dst_cap) {
            return OTP_ERR_BUF_TOO_SMALL;
        }
        dst[n++] = c;
    }
    dst[n] = 0u;
    *out_len = n;
    return OTP_OK;
}

INTERNAL LONG parse_u64_dec(const BYTE *src, DWORD src_len, QWORD *out_val) {
    DWORD i;
    QWORD v = 0u;
    if (src_len == 0u) {
        return OTP_ERR_BAD_URI;
    }
    for (i = 0u; i < src_len; i++) {
        BYTE c = src[i];
        QWORD next;
        if (c < (BYTE)'0' || c > (BYTE)'9') {
            return OTP_ERR_BAD_URI;
        }
        next = v * 10u + (QWORD)(c - (BYTE)'0');
        if (next < v) {
            return OTP_ERR_BAD_URI;
        }
        v = next;
    }
    *out_val = v;
    return OTP_OK;
}

/* ---- otpauth:// URI parser ---- */

WASM_EXPORT DWORD otp_uri_struct_size(void) {
    return (DWORD)sizeof(otp_uri_t);
}

WASM_EXPORT LONG otp_uri_parse(const BYTE *uri, DWORD uri_len, otp_uri_t *out) {
    const char *scheme = "otpauth://";
    DWORD pos = 0u;
    DWORD type_start, type_end;
    DWORD label_start, label_end;
    DWORD query_start = 0u;
    DWORD has_query = 0u;
    DWORD i;
    DWORD colon_pos;
    DWORD has_colon = 0u;
    LONG rc;
    LONG dec_len;

    if (!uri || !out || uri_len < 15u) {
        return OTP_ERR_BAD_URI;
    }

    otp_zero(out, sizeof(*out));
    out->algorithm = OTP_ALG_SHA1;
    out->digits = OTP_DEFAULT_DIGITS;
    out->period = OTP_DEFAULT_PERIOD;

    /* Check scheme "otpauth://" case-insensitively */
    for (i = 0u; scheme[i] != '\0'; i++) {
        if (i >= uri_len || otp_tolower(uri[i]) != (BYTE)scheme[i]) {
            return OTP_ERR_BAD_URI;
        }
    }
    pos = 10u;

    /* Parse type: "totp" or "hotp" */
    type_start = pos;
    while (pos < uri_len && uri[pos] != (BYTE)'/') {
        pos++;
    }
    type_end = pos;
    if (pos >= uri_len || type_end == type_start) {
        return OTP_ERR_BAD_URI;
    }
    if (otp_eq_ci_lit(uri + type_start, type_end - type_start, "totp")) {
        out->type = OTP_TYPE_TOTP;
    } else if (otp_eq_ci_lit(uri + type_start, type_end - type_start, "hotp")) {
        out->type = OTP_TYPE_HOTP;
    } else {
        return OTP_ERR_BAD_URI;
    }

    /* Skip '/' */
    pos++;
    label_start = pos;
    while (pos < uri_len && uri[pos] != (BYTE)'?' && uri[pos] != (BYTE)'#') {
        pos++;
    }
    label_end = pos;
    if (pos < uri_len && uri[pos] == (BYTE)'?') {
        has_query = 1u;
        query_start = pos + 1u;
    }

    /* Percent-decode label */
    if (label_end > label_start) {
        rc = pct_decode(uri + label_start, label_end - label_start, out->label, OTP_URI_LABEL_MAX, &out->label_len);
        if (rc != OTP_OK) {
            return rc;
        }
    }

    /* Split label on first ':' into optional issuer prefix and account */
    colon_pos = 0u;
    for (i = 0u; i < out->label_len; i++) {
        if (out->label[i] == (BYTE)':') {
            colon_pos = i;
            has_colon = 1u;
            break;
        }
    }
    if (has_colon) {
        DWORD acc_start = colon_pos + 1u;
        DWORD iss_len = colon_pos;
        DWORD acc_len;
        while (acc_start < out->label_len && out->label[acc_start] == (BYTE)' ') {
            acc_start++;
        }
        acc_len = out->label_len - acc_start;
        if (iss_len >= OTP_URI_ISSUER_MAX) {
            iss_len = OTP_URI_ISSUER_MAX - 1u;
        }
        if (acc_len >= OTP_URI_ACCOUNT_MAX) {
            acc_len = OTP_URI_ACCOUNT_MAX - 1u;
        }
        otp_copy(out->issuer, out->label, iss_len);
        out->issuer[iss_len] = 0u;
        out->issuer_len = iss_len;
        if (iss_len > 0u) {
            out->has_issuer = 1u;
        }
        otp_copy(out->account, out->label + acc_start, acc_len);
        out->account[acc_len] = 0u;
        out->account_len = acc_len;
    } else {
        DWORD acc_len = out->label_len;
        if (acc_len >= OTP_URI_ACCOUNT_MAX) {
            acc_len = OTP_URI_ACCOUNT_MAX - 1u;
        }
        otp_copy(out->account, out->label, acc_len);
        out->account[acc_len] = 0u;
        out->account_len = acc_len;
    }

    /* Parse query parameters */
    if (has_query) {
        DWORD qpos = query_start;
        while (qpos < uri_len && uri[qpos] != (BYTE)'#') {
            DWORD pair_start = qpos;
            DWORD pair_end;
            DWORD eq_pos = 0u;
            DWORD has_eq = 0u;
            DWORD klen = 0u;
            DWORD vlen = 0u;

            while (qpos < uri_len && uri[qpos] != (BYTE)'&' && uri[qpos] != (BYTE)'#') {
                if (!has_eq && uri[qpos] == (BYTE)'=') {
                    eq_pos = qpos;
                    has_eq = 1u;
                }
                qpos++;
            }
            pair_end = qpos;
            if (qpos < uri_len && uri[qpos] == (BYTE)'&') {
                qpos++;
            }
            if (pair_end == pair_start || !has_eq) {
                continue;
            }

            rc = pct_decode(uri + pair_start, eq_pos - pair_start, g_uri_tmp_key, sizeof(g_uri_tmp_key), &klen);
            if (rc != OTP_OK) {
                return rc;
            }
            rc = pct_decode(uri + eq_pos + 1u, pair_end - (eq_pos + 1u), g_uri_tmp_val, sizeof(g_uri_tmp_val), &vlen);
            if (rc != OTP_OK) {
                return rc;
            }

            if (otp_eq_ci_lit(g_uri_tmp_key, klen, "secret")) {
                if (vlen >= OTP_URI_SECRET_B32_MAX) {
                    return OTP_ERR_BUF_TOO_SMALL;
                }
                otp_copy(out->secret_b32, g_uri_tmp_val, vlen);
                out->secret_b32[vlen] = 0u;
                out->secret_b32_len = vlen;
            } else if (otp_eq_ci_lit(g_uri_tmp_key, klen, "issuer")) {
                if (vlen >= OTP_URI_ISSUER_MAX) {
                    return OTP_ERR_BUF_TOO_SMALL;
                }
                otp_copy(out->issuer, g_uri_tmp_val, vlen);
                out->issuer[vlen] = 0u;
                out->issuer_len = vlen;
                out->has_issuer = 1u;
            } else if (otp_eq_ci_lit(g_uri_tmp_key, klen, "algorithm")) {
                if (otp_eq_ci_lit(g_uri_tmp_val, vlen, "SHA1") || otp_eq_ci_lit(g_uri_tmp_val, vlen, "SHA-1")) {
                    out->algorithm = OTP_ALG_SHA1;
                } else if (otp_eq_ci_lit(g_uri_tmp_val, vlen, "SHA256") || otp_eq_ci_lit(g_uri_tmp_val, vlen, "SHA-256")) {
                    out->algorithm = OTP_ALG_SHA256;
                } else if (otp_eq_ci_lit(g_uri_tmp_val, vlen, "SHA512") || otp_eq_ci_lit(g_uri_tmp_val, vlen, "SHA-512")) {
                    out->algorithm = OTP_ALG_SHA512;
                } else {
                    return OTP_ERR_BAD_ALG;
                }
            } else if (otp_eq_ci_lit(g_uri_tmp_key, klen, "digits")) {
                QWORD d = 0u;
                rc = parse_u64_dec(g_uri_tmp_val, vlen, &d);
                if (rc != OTP_OK || d < 6u || d > 8u) {
                    return OTP_ERR_BAD_DIGITS;
                }
                out->digits = (DWORD)d;
            } else if (otp_eq_ci_lit(g_uri_tmp_key, klen, "period")) {
                QWORD p = 0u;
                rc = parse_u64_dec(g_uri_tmp_val, vlen, &p);
                if (rc != OTP_OK || p == 0u || p > 0xFFFFFFFFULL) {
                    return OTP_ERR_BAD_PERIOD;
                }
                out->period = (DWORD)p;
            } else if (otp_eq_ci_lit(g_uri_tmp_key, klen, "counter")) {
                QWORD c = 0u;
                rc = parse_u64_dec(g_uri_tmp_val, vlen, &c);
                if (rc != OTP_OK) {
                    return OTP_ERR_BAD_URI;
                }
                out->counter = c;
                out->has_counter = 1u;
            }
        }
    }

    otp_zero(g_uri_tmp_key, sizeof(g_uri_tmp_key));
    otp_zero(g_uri_tmp_val, sizeof(g_uri_tmp_val));

    if (out->secret_b32_len == 0u) {
        return OTP_ERR_NO_SECRET;
    }

    dec_len = otp_base32_decode(out->secret_b32, out->secret_b32_len, out->secret, OTP_URI_SECRET_MAX);
    if (dec_len < 0) {
        return dec_len;
    }
    if (dec_len == 0) {
        return OTP_ERR_NO_SECRET;
    }
    out->secret_len = (DWORD)dec_len;

    if (out->type == OTP_TYPE_HOTP && !out->has_counter) {
        out->counter = 0u;
    }
    return OTP_OK;
}

/* ---- Static URI parser helpers for zero-offset JS access ---- */

WASM_EXPORT LONG otp_uri_parse_static(const BYTE *uri, DWORD uri_len) {
    return otp_uri_parse(uri, uri_len, &g_uri);
}

WASM_EXPORT const otp_uri_t *otp_uri_get_ptr(void) {
    return &g_uri;
}

WASM_EXPORT DWORD otp_uri_type(void) { return g_uri.type; }
WASM_EXPORT DWORD otp_uri_algorithm(void) { return g_uri.algorithm; }
WASM_EXPORT DWORD otp_uri_digits(void) { return g_uri.digits; }
WASM_EXPORT DWORD otp_uri_period(void) { return g_uri.period; }
WASM_EXPORT QWORD otp_uri_counter(void) { return g_uri.counter; }
WASM_EXPORT DWORD otp_uri_has_counter(void) { return g_uri.has_counter; }
WASM_EXPORT DWORD otp_uri_has_issuer(void) { return g_uri.has_issuer; }

WASM_EXPORT const BYTE *otp_uri_label_ptr(void) { return g_uri.label; }
WASM_EXPORT DWORD otp_uri_label_len(void) { return g_uri.label_len; }

WASM_EXPORT const BYTE *otp_uri_issuer_ptr(void) { return g_uri.issuer; }
WASM_EXPORT DWORD otp_uri_issuer_len(void) { return g_uri.issuer_len; }

WASM_EXPORT const BYTE *otp_uri_account_ptr(void) { return g_uri.account; }
WASM_EXPORT DWORD otp_uri_account_len(void) { return g_uri.account_len; }

WASM_EXPORT const BYTE *otp_uri_secret_b32_ptr(void) { return g_uri.secret_b32; }
WASM_EXPORT DWORD otp_uri_secret_b32_len(void) { return g_uri.secret_b32_len; }

WASM_EXPORT const BYTE *otp_uri_secret_ptr(void) { return g_uri.secret; }
WASM_EXPORT DWORD otp_uri_secret_len(void) { return g_uri.secret_len; }
