/*
 * Standalone freestanding wasm32 AWS Signature Version 4 (SigV4) signer.
 *
 * Implements the full AWS SigV4 signing pipeline for S3 / Cloudflare R2 and
 * compatible object storage clients:
 *   - FIPS 180-4 SHA-256 (streaming + one-shot + lowercase hex)
 *   - RFC 2104 HMAC-SHA256 (raw + lowercase hex)
 *   - RFC 3986 SigV4 URI encoding (uppercase hex, optional preserve '/')
 *   - Canonical URI normalization
 *   - Canonical query string percent-normalization and lexicographical sorting
 *   - Canonical headers lowercasing, whitespace collapsing, merging, and sorting
 *   - Canonical request builder and SHA-256 hash
 *   - Credential scope and "AWS4-HMAC-SHA256" string-to-sign builder
 *   - 4-step derived signing key (kDate / kRegion / kService / kSigning)
 *   - Request signature hex and Authorization header formatter
 *   - One-shot end-to-end request signing helper
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large scratch and work buffers are static (64 KiB wasm32 stack limit).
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

/* ---- Version and status codes ---- */

#define SIGV4_VERSION            0x00010000u

#define SIGV4_OK                 0
#define SIGV4_ERR_NULL          (-1)
#define SIGV4_ERR_BUF_TOO_SMALL (-2)
#define SIGV4_ERR_INVALID_INPUT (-3)
#define SIGV4_ERR_TOO_MANY_ITEMS (-4)
#define SIGV4_ERR_OVERFLOW      (-5)

/* ---- Constants and static buffer limits ---- */

#define SIGV4_SHA256_BLOCK_LEN   64u
#define SIGV4_SHA256_DIGEST_LEN  32u
#define SIGV4_SHA256_HEX_LEN     64u

#define SIGV4_MAX_QUERY_PARAMS   256u
#define SIGV4_MAX_HEADERS        128u
#define SIGV4_SCRATCH_CAP        65536u
#define SIGV4_WORK_CAP           32768u
#define SIGV4_CANON_URI_CAP      8192u
#define SIGV4_CANON_QUERY_CAP    16384u
#define SIGV4_CANON_HDRS_CAP     16384u
#define SIGV4_SIGNED_HDRS_CAP    4096u
#define SIGV4_CANON_REQ_CAP      32768u
#define SIGV4_STS_CAP            1024u
#define SIGV4_SCOPE_CAP          256u

#define SIGV4_ALG_NAME           "AWS4-HMAC-SHA256"
#define SIGV4_ALG_NAME_LEN       16u
#define SIGV4_TERM_STR           "aws4_request"
#define SIGV4_TERM_LEN           12u
#define SIGV4_SECRET_PREFIX      "AWS4"
#define SIGV4_SECRET_PREFIX_LEN  4u

#define SIGV4_EMPTY_SHA256_HEX \
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

/* ---- Static buffers (keep wasm32 stack tiny) ---- */

typedef struct {
    DWORD state[8];
    QWORD bitlen;
    DWORD buflen;
    BYTE  buf[SIGV4_SHA256_BLOCK_LEN];
} SigV4Sha256Ctx;

typedef struct {
    DWORD key_off;
    DWORD key_len;
    DWORD val_off;
    DWORD val_len;
} SigV4Pair;

static BYTE s_scratch[SIGV4_SCRATCH_CAP];
static LONG s_last_error = SIGV4_OK;

static SigV4Sha256Ctx s_sha_ctx;
static SigV4Sha256Ctx s_hmac_inner_ctx;
static SigV4Sha256Ctx s_hmac_outer_ctx;
static BYTE s_hmac_kpad[SIGV4_SHA256_BLOCK_LEN];
static BYTE s_hmac_key_hash[SIGV4_SHA256_DIGEST_LEN];
static BYTE s_hmac_inner_dig[SIGV4_SHA256_DIGEST_LEN];

static BYTE s_qwork[SIGV4_WORK_CAP];
static SigV4Pair s_qpairs[SIGV4_MAX_QUERY_PARAMS];

static BYTE s_hwork[SIGV4_WORK_CAP];
static SigV4Pair s_hpairs[SIGV4_MAX_HEADERS];

static BYTE s_canon_uri[SIGV4_CANON_URI_CAP];
static BYTE s_canon_query[SIGV4_CANON_QUERY_CAP];
static BYTE s_canon_hdrs[SIGV4_CANON_HDRS_CAP];
static BYTE s_signed_hdrs[SIGV4_SIGNED_HDRS_CAP];
static BYTE s_canon_req[SIGV4_CANON_REQ_CAP];
static BYTE s_scope_buf[SIGV4_SCOPE_CAP];
static BYTE s_sts_buf[SIGV4_STS_CAP];
static BYTE s_key_buf[SIGV4_SHA256_DIGEST_LEN];
static BYTE s_key_next[SIGV4_SHA256_DIGEST_LEN];
static BYTE s_signing_key[SIGV4_SHA256_DIGEST_LEN];
static BYTE s_key_secret[SIGV4_WORK_CAP];
static BYTE s_hash_bin[SIGV4_SHA256_DIGEST_LEN];
static BYTE s_hash_hex[SIGV4_SHA256_HEX_LEN];
static BYTE s_sig_hex[SIGV4_SHA256_HEX_LEN];

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void s_zero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void s_fill(BYTE *dst, BYTE v, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = v;
    }
}

INTERNAL void s_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL LONG s_set_err(LONG err) {
    s_last_error = err;
    return err;
}

INTERNAL LONG s_cmp_bytes(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD min_len = (a_len < b_len) ? a_len : b_len;
    DWORD i;
    for (i = 0; i < min_len; i++) {
        if (a[i] != b[i]) {
            return (a[i] < b[i]) ? -1 : 1;
        }
    }
    if (a_len == b_len) {
        return 0;
    }
    return (a_len < b_len) ? -1 : 1;
}

INTERNAL BYTE s_hex_upper(BYTE nibble) {
    static const BYTE tbl[16] = {
        '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'
    };
    return tbl[nibble & 0x0Fu];
}

INTERNAL BYTE s_hex_lower(BYTE nibble) {
    static const BYTE tbl[16] = {
        '0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'
    };
    return tbl[nibble & 0x0Fu];
}

INTERNAL LONG s_from_hex(BYTE c) {
    if (c >= '0' && c <= '9') return (LONG)(c - '0');
    if (c >= 'A' && c <= 'F') return (LONG)(c - 'A' + 10);
    if (c >= 'a' && c <= 'f') return (LONG)(c - 'a' + 10);
    return -1;
}

INTERNAL void s_to_hex_lower(const BYTE *in, DWORD in_len, BYTE *out) {
    DWORD i;
    for (i = 0; i < in_len; i++) {
        out[i * 2u]      = s_hex_lower((BYTE)(in[i] >> 4));
        out[i * 2u + 1u] = s_hex_lower((BYTE)(in[i] & 0x0Fu));
    }
}

INTERNAL DWORD s_is_unreserved(BYTE c) {
    if (c >= 'A' && c <= 'Z') return 1u;
    if (c >= 'a' && c <= 'z') return 1u;
    if (c >= '0' && c <= '9') return 1u;
    if (c == '-' || c == '.' || c == '_' || c == '~') return 1u;
    return 0u;
}

INTERNAL DWORD s_is_ws(BYTE c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\f' || c == '\v') ? 1u : 0u;
}

INTERNAL BYTE s_to_lower(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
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

INTERNAL DWORD s_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL void s_sha256_transform(SigV4Sha256Ctx *ctx, const BYTE block[64]) {
    DWORD w[64];
    DWORD a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0; i < 16u; i++) {
        w[i] = ((DWORD)block[i * 4u]      << 24) |
               ((DWORD)block[i * 4u + 1u] << 16) |
               ((DWORD)block[i * 4u + 2u] << 8)  |
               ((DWORD)block[i * 4u + 3u]);
    }
    for (i = 16u; i < 64u; i++) {
        DWORD s0 = s_rotr32(w[i - 15u], 7u) ^ s_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        DWORD s1 = s_rotr32(w[i - 2u], 17u) ^ s_rotr32(w[i - 2u], 19u)  ^ (w[i - 2u] >> 10);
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

    for (i = 0; i < 64u; i++) {
        DWORD S1 = s_rotr32(e, 6u) ^ s_rotr32(e, 11u) ^ s_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD t1 = h + S1 + ch + K256[i] + w[i];
        DWORD S0 = s_rotr32(a, 2u) ^ s_rotr32(a, 13u) ^ s_rotr32(a, 22u);
        DWORD mj = (a & b) ^ (a & c) ^ (b & c);
        DWORD t2 = S0 + mj;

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
}

INTERNAL void s_sha256_init(SigV4Sha256Ctx *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitlen = 0;
    ctx->buflen = 0;
}

INTERNAL void s_sha256_update(SigV4Sha256Ctx *ctx, const BYTE *data, DWORD len) {
    DWORD i = 0;
    if (len == 0u || !data) {
        return;
    }
    ctx->bitlen += (QWORD)len * 8u;
    while (i < len) {
        DWORD take = SIGV4_SHA256_BLOCK_LEN - ctx->buflen;
        if (take > (len - i)) {
            take = len - i;
        }
        s_copy(ctx->buf + ctx->buflen, data + i, take);
        ctx->buflen += take;
        i += take;
        if (ctx->buflen == SIGV4_SHA256_BLOCK_LEN) {
            s_sha256_transform(ctx, ctx->buf);
            ctx->buflen = 0;
        }
    }
}

INTERNAL void s_sha256_final(SigV4Sha256Ctx *ctx, BYTE digest[SIGV4_SHA256_DIGEST_LEN]) {
    DWORD i;
    QWORD bits = ctx->bitlen;

    ctx->buf[ctx->buflen++] = 0x80u;
    if (ctx->buflen > 56u) {
        while (ctx->buflen < 64u) {
            ctx->buf[ctx->buflen++] = 0u;
        }
        s_sha256_transform(ctx, ctx->buf);
        ctx->buflen = 0;
    }
    while (ctx->buflen < 56u) {
        ctx->buf[ctx->buflen++] = 0u;
    }
    for (i = 0; i < 8u; i++) {
        ctx->buf[56u + i] = (BYTE)((bits >> ((7u - i) * 8u)) & 0xFFu);
    }
    s_sha256_transform(ctx, ctx->buf);

    for (i = 0; i < 8u; i++) {
        digest[i * 4u]      = (BYTE)((ctx->state[i] >> 24) & 0xFFu);
        digest[i * 4u + 1u] = (BYTE)((ctx->state[i] >> 16) & 0xFFu);
        digest[i * 4u + 2u] = (BYTE)((ctx->state[i] >> 8)  & 0xFFu);
        digest[i * 4u + 3u] = (BYTE)(ctx->state[i] & 0xFFu);
    }
    s_zero(ctx, (DWORD)sizeof(*ctx));
}

INTERNAL void s_sha256_oneshot(const BYTE *data, DWORD len, BYTE out[SIGV4_SHA256_DIGEST_LEN]) {
    s_sha256_init(&s_sha_ctx);
    s_sha256_update(&s_sha_ctx, data, len);
    s_sha256_final(&s_sha_ctx, out);
}

/* ---- RFC 2104 HMAC-SHA256 ---- */

INTERNAL void s_hmac_sha256(
    const BYTE *key, DWORD key_len,
    const BYTE *msg, DWORD msg_len,
    BYTE out[SIGV4_SHA256_DIGEST_LEN]
) {
    DWORD i;
    s_zero(s_hmac_kpad, SIGV4_SHA256_BLOCK_LEN);

    if (key_len > SIGV4_SHA256_BLOCK_LEN) {
        s_sha256_oneshot(key, key_len, s_hmac_key_hash);
        s_copy(s_hmac_kpad, s_hmac_key_hash, SIGV4_SHA256_DIGEST_LEN);
        s_zero(s_hmac_key_hash, SIGV4_SHA256_DIGEST_LEN);
    } else if (key_len > 0u && key) {
        s_copy(s_hmac_kpad, key, key_len);
    }

    for (i = 0; i < SIGV4_SHA256_BLOCK_LEN; i++) {
        s_hmac_kpad[i] ^= 0x36u;
    }
    s_sha256_init(&s_hmac_inner_ctx);
    s_sha256_update(&s_hmac_inner_ctx, s_hmac_kpad, SIGV4_SHA256_BLOCK_LEN);
    s_sha256_update(&s_hmac_inner_ctx, msg, msg_len);
    s_sha256_final(&s_hmac_inner_ctx, s_hmac_inner_dig);

    for (i = 0; i < SIGV4_SHA256_BLOCK_LEN; i++) {
        s_hmac_kpad[i] ^= (0x36u ^ 0x5cu);
    }
    s_sha256_init(&s_hmac_outer_ctx);
    s_sha256_update(&s_hmac_outer_ctx, s_hmac_kpad, SIGV4_SHA256_BLOCK_LEN);
    s_sha256_update(&s_hmac_outer_ctx, s_hmac_inner_dig, SIGV4_SHA256_DIGEST_LEN);
    s_sha256_final(&s_hmac_outer_ctx, out);

    s_zero(s_hmac_kpad, SIGV4_SHA256_BLOCK_LEN);
    s_zero(s_hmac_inner_dig, SIGV4_SHA256_DIGEST_LEN);
}

/* ---- Append helper with bounds check ---- */

INTERNAL LONG s_append_bytes(BYTE *out, DWORD out_cap, DWORD *pos, const BYTE *src, DWORD len) {
    if (len > out_cap || *pos > out_cap - len) {
        return SIGV4_ERR_BUF_TOO_SMALL;
    }
    if (len > 0u) {
        s_copy(out + *pos, src, len);
        *pos += len;
    }
    return SIGV4_OK;
}

INTERNAL LONG s_append_byte(BYTE *out, DWORD out_cap, DWORD *pos, BYTE c) {
    if (*pos >= out_cap) {
        return SIGV4_ERR_BUF_TOO_SMALL;
    }
    out[(*pos)++] = c;
    return SIGV4_OK;
}

/* ---- URI encoding helpers ---- */

INTERNAL LONG s_uri_encode_internal(
    const BYTE *in, DWORD in_len,
    DWORD encode_slash,
    DWORD decode_pct_first,
    BYTE *out, DWORD out_cap
) {
    DWORD i = 0;
    DWORD pos = 0;

    while (i < in_len) {
        BYTE c = in[i];
        if (decode_pct_first && c == '%' && (i + 2u) < in_len) {
            LONG hi = s_from_hex(in[i + 1u]);
            LONG lo = s_from_hex(in[i + 2u]);
            if (hi >= 0 && lo >= 0) {
                c = (BYTE)((hi << 4) | lo);
                i += 3u;
            } else {
                i += 1u;
            }
        } else {
            i += 1u;
        }

        if (s_is_unreserved(c) || (!encode_slash && c == '/')) {
            if (s_append_byte(out, out_cap, &pos, c) != SIGV4_OK) {
                return SIGV4_ERR_BUF_TOO_SMALL;
            }
        } else {
            if (pos + 3u > out_cap) {
                return SIGV4_ERR_BUF_TOO_SMALL;
            }
            out[pos++] = '%';
            out[pos++] = s_hex_upper((BYTE)(c >> 4));
            out[pos++] = s_hex_upper((BYTE)(c & 0x0Fu));
        }
    }
    return (LONG)pos;
}

/* ---- Exported API: metadata and scratch arena ---- */

WASM_EXPORT DWORD sigv4_get_version(void) {
    return SIGV4_VERSION;
}

WASM_EXPORT LONG sigv4_get_last_error(void) {
    return s_last_error;
}

WASM_EXPORT BYTE *sigv4_scratch_ptr(void) {
    return s_scratch;
}

WASM_EXPORT DWORD sigv4_scratch_cap(void) {
    return SIGV4_SCRATCH_CAP;
}

/* ---- Exported API: crypto primitives ---- */

WASM_EXPORT LONG sigv4_sha256(const BYTE *data, DWORD data_len, BYTE *out32) {
    if (!out32 || (data_len > 0u && !data)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    s_sha256_oneshot(data, data_len, out32);
    return s_set_err(SIGV4_OK);
}

WASM_EXPORT LONG sigv4_sha256_hex(const BYTE *data, DWORD data_len, BYTE *out64) {
    if (!out64 || (data_len > 0u && !data)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    s_sha256_oneshot(data, data_len, s_hash_bin);
    s_to_hex_lower(s_hash_bin, SIGV4_SHA256_DIGEST_LEN, out64);
    s_zero(s_hash_bin, SIGV4_SHA256_DIGEST_LEN);
    return s_set_err((LONG)SIGV4_SHA256_HEX_LEN);
}

WASM_EXPORT LONG sigv4_hmac_sha256(
    const BYTE *key, DWORD key_len,
    const BYTE *msg, DWORD msg_len,
    BYTE *out32
) {
    if (!out32 || (key_len > 0u && !key) || (msg_len > 0u && !msg)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    s_hmac_sha256(key, key_len, msg, msg_len, out32);
    return s_set_err(SIGV4_OK);
}

WASM_EXPORT LONG sigv4_hmac_sha256_hex(
    const BYTE *key, DWORD key_len,
    const BYTE *msg, DWORD msg_len,
    BYTE *out64
) {
    if (!out64 || (key_len > 0u && !key) || (msg_len > 0u && !msg)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    s_hmac_sha256(key, key_len, msg, msg_len, s_hash_bin);
    s_to_hex_lower(s_hash_bin, SIGV4_SHA256_DIGEST_LEN, out64);
    s_zero(s_hash_bin, SIGV4_SHA256_DIGEST_LEN);
    return s_set_err((LONG)SIGV4_SHA256_HEX_LEN);
}

WASM_EXPORT DWORD sigv4_ct_equal(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD diff = 0;
    DWORD i;
    if (!a || !b) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        diff |= (DWORD)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

/* ---- Exported API: URI encoding ---- */

WASM_EXPORT LONG sigv4_uri_encode(
    const BYTE *in, DWORD in_len,
    DWORD encode_slash,
    BYTE *out, DWORD out_cap
) {
    LONG res;
    if (!out || (in_len > 0u && !in)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    res = s_uri_encode_internal(in, in_len, encode_slash, 0u, out, out_cap);
    if (res < 0) {
        return s_set_err(res);
    }
    return s_set_err(res);
}

WASM_EXPORT LONG sigv4_canonical_uri(
    const BYTE *path, DWORD path_len,
    BYTE *out, DWORD out_cap
) {
    LONG res;
    if (!out || (path_len > 0u && !path)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (path_len == 0u) {
        if (out_cap < 1u) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
        out[0] = '/';
        return s_set_err(1);
    }
    res = s_uri_encode_internal(path, path_len, 0u, 1u, out, out_cap);
    if (res < 0) {
        return s_set_err(res);
    }
    if (res == 0) {
        if (out_cap < 1u) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
        out[0] = '/';
        return s_set_err(1);
    }
    return s_set_err(res);
}

/* ---- Exported API: canonical query string ---- */

WASM_EXPORT LONG sigv4_canonical_query_string(
    const BYTE *raw_query, DWORD raw_len,
    BYTE *out, DWORD out_cap
) {
    DWORD i = 0;
    DWORD work_pos = 0;
    DWORD pair_count = 0;
    DWORD out_pos = 0;

    if (!out || (raw_len > 0u && !raw_query)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (raw_len == 0u) {
        return s_set_err(0);
    }
    if (raw_query[0] == '?') {
        i = 1u;
    }

    while (i < raw_len) {
        DWORD seg_start = i;
        DWORD seg_end;
        DWORD eq_pos;
        LONG klen, vlen;

        while (i < raw_len && raw_query[i] != '&') {
            i++;
        }
        seg_end = i;
        if (i < raw_len && raw_query[i] == '&') {
            i++;
        }
        if (seg_end == seg_start) {
            continue;
        }
        if (pair_count >= SIGV4_MAX_QUERY_PARAMS) {
            return s_set_err(SIGV4_ERR_TOO_MANY_ITEMS);
        }

        eq_pos = seg_start;
        while (eq_pos < seg_end && raw_query[eq_pos] != '=') {
            eq_pos++;
        }

        s_qpairs[pair_count].key_off = work_pos;
        klen = s_uri_encode_internal(
            raw_query + seg_start,
            eq_pos - seg_start,
            1u,
            1u,
            s_qwork + work_pos,
            SIGV4_WORK_CAP - work_pos
        );
        if (klen < 0) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
        s_qpairs[pair_count].key_len = (DWORD)klen;
        work_pos += (DWORD)klen;

        s_qpairs[pair_count].val_off = work_pos;
        if (eq_pos < seg_end) {
            vlen = s_uri_encode_internal(
                raw_query + eq_pos + 1u,
                seg_end - (eq_pos + 1u),
                1u,
                1u,
                s_qwork + work_pos,
                SIGV4_WORK_CAP - work_pos
            );
            if (vlen < 0) {
                return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
            }
            s_qpairs[pair_count].val_len = (DWORD)vlen;
            work_pos += (DWORD)vlen;
        } else {
            s_qpairs[pair_count].val_len = 0u;
        }

        pair_count++;
    }

    /* Stable insertion sort by (encoded key, encoded value) unsigned byte order */
    for (i = 1u; i < pair_count; i++) {
        SigV4Pair cur = s_qpairs[i];
        DWORD j = i;
        while (j > 0u) {
            LONG cmp = s_cmp_bytes(
                s_qwork + s_qpairs[j - 1u].key_off, s_qpairs[j - 1u].key_len,
                s_qwork + cur.key_off, cur.key_len
            );
            if (cmp == 0) {
                cmp = s_cmp_bytes(
                    s_qwork + s_qpairs[j - 1u].val_off, s_qpairs[j - 1u].val_len,
                    s_qwork + cur.val_off, cur.val_len
                );
            }
            if (cmp <= 0) {
                break;
            }
            s_qpairs[j] = s_qpairs[j - 1u];
            j--;
        }
        s_qpairs[j] = cur;
    }

    for (i = 0u; i < pair_count; i++) {
        if (i > 0u) {
            if (s_append_byte(out, out_cap, &out_pos, '&') != SIGV4_OK) {
                return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
            }
        }
        if (s_append_bytes(out, out_cap, &out_pos,
                           s_qwork + s_qpairs[i].key_off, s_qpairs[i].key_len) != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
        if (s_append_byte(out, out_cap, &out_pos, '=') != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
        if (s_append_bytes(out, out_cap, &out_pos,
                           s_qwork + s_qpairs[i].val_off, s_qpairs[i].val_len) != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
    }

    return s_set_err((LONG)out_pos);
}

/* ---- Exported API: canonical headers and signed headers ---- */

WASM_EXPORT LONG sigv4_canonical_headers(
    const BYTE *raw_headers, DWORD raw_len,
    BYTE *canon_hdrs_out, DWORD canon_hdrs_cap, DWORD *canon_hdrs_len_out,
    BYTE *signed_hdrs_out, DWORD signed_hdrs_cap, DWORD *signed_hdrs_len_out
) {
    DWORD i = 0;
    DWORD work_pos = 0;
    DWORD hdr_count = 0;
    DWORD canon_pos = 0;
    DWORD signed_pos = 0;

    if (!canon_hdrs_out || !signed_hdrs_out || (raw_len > 0u && !raw_headers)) {
        return s_set_err(SIGV4_ERR_NULL);
    }

    while (i < raw_len) {
        DWORD line_start = i;
        DWORD line_end;
        DWORD colon;
        DWORD k_start, k_end;
        DWORD v_start, v_end;
        DWORD p;
        DWORD in_ws;

        while (i < raw_len && raw_headers[i] != '\n') {
            i++;
        }
        line_end = i;
        if (i < raw_len && raw_headers[i] == '\n') {
            i++;
        }
        while (line_end > line_start && raw_headers[line_end - 1u] == '\r') {
            line_end--;
        }
        if (line_end == line_start) {
            continue;
        }

        colon = line_start;
        while (colon < line_end && raw_headers[colon] != ':') {
            colon++;
        }
        if (colon >= line_end) {
            return s_set_err(SIGV4_ERR_INVALID_INPUT);
        }

        k_start = line_start;
        k_end = colon;
        while (k_start < k_end && s_is_ws(raw_headers[k_start])) {
            k_start++;
        }
        while (k_end > k_start && s_is_ws(raw_headers[k_end - 1u])) {
            k_end--;
        }
        if (k_start == k_end) {
            return s_set_err(SIGV4_ERR_INVALID_INPUT);
        }

        v_start = colon + 1u;
        v_end = line_end;
        while (v_start < v_end && s_is_ws(raw_headers[v_start])) {
            v_start++;
        }
        while (v_end > v_start && s_is_ws(raw_headers[v_end - 1u])) {
            v_end--;
        }

        if (hdr_count >= SIGV4_MAX_HEADERS) {
            return s_set_err(SIGV4_ERR_TOO_MANY_ITEMS);
        }

        s_hpairs[hdr_count].key_off = work_pos;
        for (p = k_start; p < k_end; p++) {
            if (work_pos >= SIGV4_WORK_CAP) {
                return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
            }
            s_hwork[work_pos++] = s_to_lower(raw_headers[p]);
        }
        s_hpairs[hdr_count].key_len = work_pos - s_hpairs[hdr_count].key_off;

        s_hpairs[hdr_count].val_off = work_pos;
        in_ws = 0u;
        for (p = v_start; p < v_end; p++) {
            BYTE ch = raw_headers[p];
            if (s_is_ws(ch)) {
                if (!in_ws) {
                    if (work_pos >= SIGV4_WORK_CAP) {
                        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
                    }
                    s_hwork[work_pos++] = ' ';
                    in_ws = 1u;
                }
            } else {
                if (work_pos >= SIGV4_WORK_CAP) {
                    return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
                }
                s_hwork[work_pos++] = ch;
                in_ws = 0u;
            }
        }
        s_hpairs[hdr_count].val_len = work_pos - s_hpairs[hdr_count].val_off;
        hdr_count++;
    }

    /* Stable insertion sort by lowercased header name (preserves order for duplicates) */
    for (i = 1u; i < hdr_count; i++) {
        SigV4Pair cur = s_hpairs[i];
        DWORD j = i;
        while (j > 0u) {
            LONG cmp = s_cmp_bytes(
                s_hwork + s_hpairs[j - 1u].key_off, s_hpairs[j - 1u].key_len,
                s_hwork + cur.key_off, cur.key_len
            );
            if (cmp <= 0) {
                break;
            }
            s_hpairs[j] = s_hpairs[j - 1u];
            j--;
        }
        s_hpairs[j] = cur;
    }

    /* Emit merged canonical headers and semicolon-delimited signed header names */
    i = 0u;
    while (i < hdr_count) {
        DWORD group_end = i + 1u;
        DWORD g;

        while (group_end < hdr_count &&
               s_cmp_bytes(
                   s_hwork + s_hpairs[i].key_off, s_hpairs[i].key_len,
                   s_hwork + s_hpairs[group_end].key_off, s_hpairs[group_end].key_len
               ) == 0) {
            group_end++;
        }

        if (canon_pos > 0u) {
            if (s_append_byte(signed_hdrs_out, signed_hdrs_cap, &signed_pos, ';') != SIGV4_OK) {
                return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
            }
        }
        if (s_append_bytes(signed_hdrs_out, signed_hdrs_cap, &signed_pos,
                           s_hwork + s_hpairs[i].key_off, s_hpairs[i].key_len) != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }

        if (s_append_bytes(canon_hdrs_out, canon_hdrs_cap, &canon_pos,
                           s_hwork + s_hpairs[i].key_off, s_hpairs[i].key_len) != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
        if (s_append_byte(canon_hdrs_out, canon_hdrs_cap, &canon_pos, ':') != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
        for (g = i; g < group_end; g++) {
            if (g > i) {
                if (s_append_byte(canon_hdrs_out, canon_hdrs_cap, &canon_pos, ',') != SIGV4_OK) {
                    return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
                }
            }
            if (s_append_bytes(canon_hdrs_out, canon_hdrs_cap, &canon_pos,
                               s_hwork + s_hpairs[g].val_off, s_hpairs[g].val_len) != SIGV4_OK) {
                return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
            }
        }
        if (s_append_byte(canon_hdrs_out, canon_hdrs_cap, &canon_pos, '\n') != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }

        i = group_end;
    }

    if (canon_hdrs_len_out) {
        *canon_hdrs_len_out = canon_pos;
    }
    if (signed_hdrs_len_out) {
        *signed_hdrs_len_out = signed_pos;
    }
    return s_set_err(SIGV4_OK);
}

/* ---- Exported API: canonical request, scope, string-to-sign ---- */

WASM_EXPORT LONG sigv4_build_canonical_request(
    const BYTE *method, DWORD method_len,
    const BYTE *canon_uri, DWORD canon_uri_len,
    const BYTE *canon_query, DWORD canon_query_len,
    const BYTE *canon_headers, DWORD canon_headers_len,
    const BYTE *signed_headers, DWORD signed_headers_len,
    const BYTE *payload_hash_hex, DWORD payload_hash_len,
    BYTE *out, DWORD out_cap
) {
    DWORD pos = 0;

    if (!out || !method || method_len == 0u) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (canon_uri_len > 0u && !canon_uri) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (canon_query_len > 0u && !canon_query) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (canon_headers_len > 0u && !canon_headers) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (signed_headers_len > 0u && !signed_headers) {
        return s_set_err(SIGV4_ERR_NULL);
    }

    if (s_append_bytes(out, out_cap, &pos, method, method_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    if (canon_uri_len == 0u) {
        if (s_append_byte(out, out_cap, &pos, '/') != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
    } else {
        if (s_append_bytes(out, out_cap, &pos, canon_uri, canon_uri_len) != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
    }
    if (s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    if (s_append_bytes(out, out_cap, &pos, canon_query, canon_query_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    if (s_append_bytes(out, out_cap, &pos, canon_headers, canon_headers_len) != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }
    if (canon_headers_len == 0u || canon_headers[canon_headers_len - 1u] != '\n') {
        if (s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
    }
    if (s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    if (s_append_bytes(out, out_cap, &pos, signed_headers, signed_headers_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    if (!payload_hash_hex || payload_hash_len == 0u) {
        if (s_append_bytes(out, out_cap, &pos,
                           (const BYTE *)SIGV4_EMPTY_SHA256_HEX,
                           SIGV4_SHA256_HEX_LEN) != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
    } else {
        if (s_append_bytes(out, out_cap, &pos, payload_hash_hex, payload_hash_len) != SIGV4_OK) {
            return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
        }
    }

    return s_set_err((LONG)pos);
}

WASM_EXPORT LONG sigv4_credential_scope(
    const BYTE *date_stamp, DWORD date_len,
    const BYTE *region, DWORD region_len,
    const BYTE *service, DWORD service_len,
    BYTE *out, DWORD out_cap
) {
    DWORD pos = 0;

    if (!out || !date_stamp || !region || !service ||
        date_len == 0u || region_len == 0u || service_len == 0u) {
        return s_set_err(SIGV4_ERR_NULL);
    }

    if (s_append_bytes(out, out_cap, &pos, date_stamp, date_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '/') != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, region, region_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '/') != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, service, service_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '/') != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, (const BYTE *)SIGV4_TERM_STR, SIGV4_TERM_LEN) != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    return s_set_err((LONG)pos);
}

WASM_EXPORT LONG sigv4_build_string_to_sign(
    const BYTE *amz_date, DWORD amz_date_len,
    const BYTE *scope, DWORD scope_len,
    const BYTE *canon_req_hash_hex, DWORD hash_len,
    BYTE *out, DWORD out_cap
) {
    DWORD pos = 0;

    if (!out || !amz_date || !scope || !canon_req_hash_hex ||
        amz_date_len == 0u || scope_len == 0u || hash_len == 0u) {
        return s_set_err(SIGV4_ERR_NULL);
    }

    if (s_append_bytes(out, out_cap, &pos, (const BYTE *)SIGV4_ALG_NAME, SIGV4_ALG_NAME_LEN) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, amz_date, amz_date_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, scope, scope_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '\n') != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, canon_req_hash_hex, hash_len) != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    return s_set_err((LONG)pos);
}

/* ---- Exported API: 4-step signing key derivation and signature ---- */

WASM_EXPORT LONG sigv4_derive_signing_key(
    const BYTE *secret_key, DWORD secret_len,
    const BYTE *date_stamp, DWORD date_len,
    const BYTE *region, DWORD region_len,
    const BYTE *service, DWORD service_len,
    BYTE *out_key32
) {
    DWORD ksecret_len;

    if (!secret_key || !date_stamp || !region || !service || !out_key32 ||
        date_len == 0u || region_len == 0u || service_len == 0u) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (secret_len > SIGV4_WORK_CAP - SIGV4_SECRET_PREFIX_LEN) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    s_copy(s_key_secret, (const BYTE *)SIGV4_SECRET_PREFIX, SIGV4_SECRET_PREFIX_LEN);
    if (secret_len > 0u) {
        s_copy(s_key_secret + SIGV4_SECRET_PREFIX_LEN, secret_key, secret_len);
    }
    ksecret_len = SIGV4_SECRET_PREFIX_LEN + secret_len;

    /* kDate = HMAC("AWS4" + kSecret, Date) */
    s_hmac_sha256(s_key_secret, ksecret_len, date_stamp, date_len, s_key_buf);
    s_zero(s_key_secret, ksecret_len);

    /* kRegion = HMAC(kDate, Region) */
    s_hmac_sha256(s_key_buf, SIGV4_SHA256_DIGEST_LEN, region, region_len, s_key_next);

    /* kService = HMAC(kRegion, Service) */
    s_hmac_sha256(s_key_next, SIGV4_SHA256_DIGEST_LEN, service, service_len, s_key_buf);

    /* kSigning = HMAC(kService, "aws4_request") */
    s_hmac_sha256(s_key_buf, SIGV4_SHA256_DIGEST_LEN,
                  (const BYTE *)SIGV4_TERM_STR, SIGV4_TERM_LEN, out_key32);

    s_zero(s_key_buf, SIGV4_SHA256_DIGEST_LEN);
    s_zero(s_key_next, SIGV4_SHA256_DIGEST_LEN);
    return s_set_err(SIGV4_OK);
}

WASM_EXPORT LONG sigv4_sign_string_bin(
    const BYTE *signing_key32,
    const BYTE *string_to_sign, DWORD sts_len,
    BYTE *out_sig_bin32
) {
    if (!signing_key32 || !out_sig_bin32 || (sts_len > 0u && !string_to_sign)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    s_hmac_sha256(signing_key32, SIGV4_SHA256_DIGEST_LEN,
                  string_to_sign, sts_len, out_sig_bin32);
    return s_set_err(SIGV4_OK);
}

WASM_EXPORT LONG sigv4_sign_string(
    const BYTE *signing_key32,
    const BYTE *string_to_sign, DWORD sts_len,
    BYTE *out_sig_hex64
) {
    if (!signing_key32 || !out_sig_hex64 || (sts_len > 0u && !string_to_sign)) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    s_hmac_sha256(signing_key32, SIGV4_SHA256_DIGEST_LEN,
                  string_to_sign, sts_len, s_hash_bin);
    s_to_hex_lower(s_hash_bin, SIGV4_SHA256_DIGEST_LEN, out_sig_hex64);
    s_zero(s_hash_bin, SIGV4_SHA256_DIGEST_LEN);
    return s_set_err((LONG)SIGV4_SHA256_HEX_LEN);
}

/* ---- Exported API: Authorization header formatter ---- */

WASM_EXPORT LONG sigv4_format_authorization(
    const BYTE *access_key, DWORD access_key_len,
    const BYTE *scope, DWORD scope_len,
    const BYTE *signed_headers, DWORD signed_headers_len,
    const BYTE *sig_hex, DWORD sig_hex_len,
    BYTE *out, DWORD out_cap
) {
    DWORD pos = 0;
    static const BYTE p_cred[] = " Credential=";
    static const BYTE p_sh[]   = ", SignedHeaders=";
    static const BYTE p_sig[]  = ", Signature=";

    if (!out || !access_key || !scope || !signed_headers || !sig_hex ||
        access_key_len == 0u || scope_len == 0u || signed_headers_len == 0u || sig_hex_len == 0u) {
        return s_set_err(SIGV4_ERR_NULL);
    }

    if (s_append_bytes(out, out_cap, &pos, (const BYTE *)SIGV4_ALG_NAME, SIGV4_ALG_NAME_LEN) != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, p_cred, 12u) != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, access_key, access_key_len) != SIGV4_OK ||
        s_append_byte(out, out_cap, &pos, '/') != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, scope, scope_len) != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, p_sh, 16u) != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, signed_headers, signed_headers_len) != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, p_sig, 12u) != SIGV4_OK ||
        s_append_bytes(out, out_cap, &pos, sig_hex, sig_hex_len) != SIGV4_OK) {
        return s_set_err(SIGV4_ERR_BUF_TOO_SMALL);
    }

    return s_set_err((LONG)pos);
}

/* ---- Exported API: full one-shot request signer ---- */

WASM_EXPORT LONG sigv4_sign_request(
    const BYTE *method, DWORD method_len,
    const BYTE *raw_path, DWORD raw_path_len,
    const BYTE *raw_query, DWORD raw_query_len,
    const BYTE *raw_headers, DWORD raw_headers_len,
    const BYTE *payload_hash_hex, DWORD payload_hash_len,
    const BYTE *amz_date, DWORD amz_date_len,
    const BYTE *region, DWORD region_len,
    const BYTE *service, DWORD service_len,
    const BYTE *access_key, DWORD access_key_len,
    const BYTE *secret_key, DWORD secret_key_len,
    BYTE *auth_out, DWORD auth_cap
) {
    LONG uri_len, query_len, rc, creq_len, scope_len, sts_len, sig_len, auth_len;
    DWORD canon_hdrs_len = 0;
    DWORD signed_hdrs_len = 0;
    DWORD date_stamp_len;

    if (!method || !amz_date || !region || !service || !access_key || !secret_key || !auth_out) {
        return s_set_err(SIGV4_ERR_NULL);
    }
    if (amz_date_len < 8u) {
        return s_set_err(SIGV4_ERR_INVALID_INPUT);
    }
    date_stamp_len = 8u;

    uri_len = sigv4_canonical_uri(raw_path, raw_path_len, s_canon_uri, SIGV4_CANON_URI_CAP);
    if (uri_len < 0) return uri_len;

    query_len = sigv4_canonical_query_string(raw_query, raw_query_len, s_canon_query, SIGV4_CANON_QUERY_CAP);
    if (query_len < 0) return query_len;

    rc = sigv4_canonical_headers(
        raw_headers, raw_headers_len,
        s_canon_hdrs, SIGV4_CANON_HDRS_CAP, &canon_hdrs_len,
        s_signed_hdrs, SIGV4_SIGNED_HDRS_CAP, &signed_hdrs_len
    );
    if (rc < 0) return rc;

    creq_len = sigv4_build_canonical_request(
        method, method_len,
        s_canon_uri, (DWORD)uri_len,
        s_canon_query, (DWORD)query_len,
        s_canon_hdrs, canon_hdrs_len,
        s_signed_hdrs, signed_hdrs_len,
        payload_hash_hex, payload_hash_len,
        s_canon_req, SIGV4_CANON_REQ_CAP
    );
    if (creq_len < 0) return creq_len;

    s_sha256_oneshot(s_canon_req, (DWORD)creq_len, s_hash_bin);
    s_to_hex_lower(s_hash_bin, SIGV4_SHA256_DIGEST_LEN, s_hash_hex);

    scope_len = sigv4_credential_scope(
        amz_date, date_stamp_len,
        region, region_len,
        service, service_len,
        s_scope_buf, SIGV4_SCOPE_CAP
    );
    if (scope_len < 0) return scope_len;

    sts_len = sigv4_build_string_to_sign(
        amz_date, amz_date_len,
        s_scope_buf, (DWORD)scope_len,
        s_hash_hex, SIGV4_SHA256_HEX_LEN,
        s_sts_buf, SIGV4_STS_CAP
    );
    if (sts_len < 0) return sts_len;

    rc = sigv4_derive_signing_key(
        secret_key, secret_key_len,
        amz_date, date_stamp_len,
        region, region_len,
        service, service_len,
        s_signing_key
    );
    if (rc < 0) return rc;

    sig_len = sigv4_sign_string(s_signing_key, s_sts_buf, (DWORD)sts_len, s_sig_hex);
    s_zero(s_signing_key, SIGV4_SHA256_DIGEST_LEN);
    if (sig_len < 0) return sig_len;

    auth_len = sigv4_format_authorization(
        access_key, access_key_len,
        s_scope_buf, (DWORD)scope_len,
        s_signed_hdrs, signed_hdrs_len,
        s_sig_hex, (DWORD)sig_len,
        auth_out, auth_cap
    );

    s_zero(s_hash_bin, SIGV4_SHA256_DIGEST_LEN);
    return auth_len;
}
