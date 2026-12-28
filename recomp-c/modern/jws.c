/*
 * Standalone wasm32 JWS/HS256 core.
 *
 * Specifications implemented:
 * - RFC 4648 Section 5: Base64url encoding/decoding (unpadded, strict canonical trailing bits)
 * - FIPS 180-4: SHA-256 hash function
 * - RFC 2104: HMAC-SHA256 message authentication code
 * - RFC 7515: JSON Web Signature (JWS) compact serialization (HS256)
 *
 * Zero imports, freestanding C, static memory pools only.
 * All 8-bit parameters callable from JS wasm use uint8_t (unsigned).
 */

typedef unsigned char      uint8_t;
typedef signed char        int8_t;
typedef unsigned short     uint16_t;
typedef unsigned int       uint32_t;
typedef int                int32_t;
typedef unsigned long long uint64_t;
typedef unsigned int       size_t;

/* Error codes */
#define JWS_OK                   0
#define JWS_ERR_NULL            -1
#define JWS_ERR_OVERFLOW        -2
#define JWS_ERR_B64_INVALID     -3
#define JWS_ERR_B64_LENGTH      -4
#define JWS_ERR_B64_TRAILING    -5
#define JWS_ERR_FORMAT          -6
#define JWS_ERR_HEADER_JSON     -7
#define JWS_ERR_ALG_MISSING     -8
#define JWS_ERR_ALG_MISMATCH    -9
#define JWS_ERR_SIG_LENGTH     -10
#define JWS_ERR_SIG_MISMATCH   -11
#define JWS_ERR_BAD_HANDLE     -12

/* Constants */
#define JWS_SHA256_BLOCK_SIZE   64u
#define JWS_SHA256_DIGEST_SIZE  32u
#define JWS_HS256_SIG_B64_LEN   43u
#define JWS_CTX_POOL_SIZE       8u
#define JWS_SCRATCH_SIZE        16384u
#define JWS_IO_BUF_SIZE         16384u
#define JWS_KEY_BUF_SIZE        1024u
#define JWS_HDR_DECODE_MAX      4096u
#define JWS_ALG_BUF_SIZE        64u

#define JWS_EXPORT __attribute__((visibility("default")))

/* Static pools and IO buffers */
typedef struct {
    uint32_t state[8];
    uint64_t bit_len;
    uint8_t  buf[JWS_SHA256_BLOCK_SIZE];
    uint32_t buf_len;
    uint8_t  in_use;
} jws_sha256_ctx_t;

static jws_sha256_ctx_t g_sha_pool[JWS_CTX_POOL_SIZE];
static uint8_t          g_scratch[JWS_SCRATCH_SIZE];
static uint8_t          g_in_buf[JWS_IO_BUF_SIZE];
static uint8_t          g_out_buf[JWS_IO_BUF_SIZE];
static uint8_t          g_key_buf[JWS_KEY_BUF_SIZE];
static int32_t          g_last_error = JWS_OK;
static uint32_t         g_last_len   = 0u;

/* Freestanding memory helpers */
static void jws_memzero(void *dst, uint32_t len) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    while (len--) {
        *p++ = 0u;
    }
}

static void jws_memcpy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t jws_set_err(int32_t code) {
    g_last_error = code;
    g_last_len = 0u;
    return (uint32_t)code;
}

/* Buffer accessors for JS wasm callers */
JWS_EXPORT uint8_t *jws_in_buf_ptr(void)   { return g_in_buf; }
JWS_EXPORT uint32_t jws_in_buf_size(void)  { return JWS_IO_BUF_SIZE; }
JWS_EXPORT uint8_t *jws_out_buf_ptr(void)  { return g_out_buf; }
JWS_EXPORT uint32_t jws_out_buf_size(void) { return JWS_IO_BUF_SIZE; }
JWS_EXPORT uint8_t *jws_key_buf_ptr(void)  { return g_key_buf; }
JWS_EXPORT uint32_t jws_key_buf_size(void) { return JWS_KEY_BUF_SIZE; }
JWS_EXPORT uint8_t *jws_scratch_ptr(void)  { return g_scratch; }
JWS_EXPORT uint32_t jws_scratch_size(void) { return JWS_SCRATCH_SIZE; }
JWS_EXPORT int32_t  jws_last_error(void)   { return g_last_error; }
JWS_EXPORT uint32_t jws_last_len(void)     { return g_last_len; }

JWS_EXPORT void jws_pool_reset(void) {
    uint32_t i;
    for (i = 0u; i < JWS_CTX_POOL_SIZE; i++) {
        jws_memzero(&g_sha_pool[i], (uint32_t)sizeof(g_sha_pool[i]));
    }
    jws_memzero(g_scratch, JWS_SCRATCH_SIZE);
    jws_memzero(g_key_buf, JWS_KEY_BUF_SIZE);
    g_last_error = JWS_OK;
    g_last_len = 0u;
}

/* ------------------------------------------------------------------------- */
/* Constant-time byte comparison                                             */
/* ------------------------------------------------------------------------- */

JWS_EXPORT uint32_t jws_ct_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    volatile uint32_t diff = 0u;
    if (!a || !b) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

JWS_EXPORT uint32_t jws_ct_equal_len(const uint8_t *a, uint32_t a_len,
                                     const uint8_t *b, uint32_t b_len) {
    uint32_t i;
    uint32_t min_len;
    volatile uint32_t diff = a_len ^ b_len;
    if (!a || !b) {
        return 0u;
    }
    min_len = (a_len < b_len) ? a_len : b_len;
    for (i = 0u; i < min_len; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

/* ------------------------------------------------------------------------- */
/* RFC 4648 Section 5: Base64url (unpadded)                                  */
/* ------------------------------------------------------------------------- */

static const uint8_t k_b64url_alphabet[64] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

static int32_t b64url_char_val(uint8_t c) {
    if (c >= 'A' && c <= 'Z') { return (int32_t)(c - 'A'); }
    if (c >= 'a' && c <= 'z') { return (int32_t)(c - 'a' + 26); }
    if (c >= '0' && c <= '9') { return (int32_t)(c - '0' + 52); }
    if (c == '-')             { return 62; }
    if (c == '_')             { return 63; }
    return -1;
}

JWS_EXPORT uint32_t jws_b64url_encode_len(uint32_t in_len) {
    uint32_t full = in_len / 3u;
    uint32_t rem  = in_len % 3u;
    uint32_t out  = full * 4u;
    if (rem == 1u) { out += 2u; }
    else if (rem == 2u) { out += 3u; }
    return out;
}

JWS_EXPORT int32_t jws_b64url_encode(const uint8_t *in, uint32_t in_len,
                                     uint8_t *out, uint32_t out_cap) {
    uint32_t need;
    uint32_t i = 0u;
    uint32_t o = 0u;

    if ((!in && in_len > 0u) || !out) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    need = jws_b64url_encode_len(in_len);
    if (need > out_cap) {
        return (int32_t)jws_set_err(JWS_ERR_OVERFLOW);
    }

    while (i + 3u <= in_len) {
        uint32_t v = ((uint32_t)in[i] << 16) |
                     ((uint32_t)in[i + 1u] << 8) |
                     ((uint32_t)in[i + 2u]);
        out[o++] = k_b64url_alphabet[(v >> 18) & 0x3Fu];
        out[o++] = k_b64url_alphabet[(v >> 12) & 0x3Fu];
        out[o++] = k_b64url_alphabet[(v >> 6)  & 0x3Fu];
        out[o++] = k_b64url_alphabet[ v        & 0x3Fu];
        i += 3u;
    }

    if (i < in_len) {
        uint32_t rem = in_len - i;
        uint32_t v = (uint32_t)in[i] << 16;
        if (rem == 2u) {
            v |= (uint32_t)in[i + 1u] << 8;
        }
        out[o++] = k_b64url_alphabet[(v >> 18) & 0x3Fu];
        out[o++] = k_b64url_alphabet[(v >> 12) & 0x3Fu];
        if (rem == 2u) {
            out[o++] = k_b64url_alphabet[(v >> 6) & 0x3Fu];
        }
    }

    g_last_error = JWS_OK;
    g_last_len = o;
    return (int32_t)o;
}

JWS_EXPORT int32_t jws_b64url_decode_len(uint32_t in_len) {
    uint32_t full = in_len / 4u;
    uint32_t rem  = in_len % 4u;
    if (rem == 1u) {
        return JWS_ERR_B64_LENGTH;
    }
    if (rem == 0u) { return (int32_t)(full * 3u); }
    if (rem == 2u) { return (int32_t)(full * 3u + 1u); }
    return (int32_t)(full * 3u + 2u);
}

JWS_EXPORT int32_t jws_b64url_decode(const uint8_t *in, uint32_t in_len,
                                     uint8_t *out, uint32_t out_cap) {
    int32_t  need;
    uint32_t i = 0u;
    uint32_t o = 0u;
    uint32_t rem;

    if ((!in && in_len > 0u) || !out) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    need = jws_b64url_decode_len(in_len);
    if (need < 0) {
        return (int32_t)jws_set_err(need);
    }
    if ((uint32_t)need > out_cap) {
        return (int32_t)jws_set_err(JWS_ERR_OVERFLOW);
    }

    while (i + 4u <= in_len) {
        int32_t v0 = b64url_char_val(in[i]);
        int32_t v1 = b64url_char_val(in[i + 1u]);
        int32_t v2 = b64url_char_val(in[i + 2u]);
        int32_t v3 = b64url_char_val(in[i + 3u]);
        uint32_t v;
        if ((v0 | v1 | v2 | v3) < 0) {
            return (int32_t)jws_set_err(JWS_ERR_B64_INVALID);
        }
        v = ((uint32_t)v0 << 18) | ((uint32_t)v1 << 12) |
            ((uint32_t)v2 << 6)  |  (uint32_t)v3;
        out[o++] = (uint8_t)((v >> 16) & 0xFFu);
        out[o++] = (uint8_t)((v >> 8)  & 0xFFu);
        out[o++] = (uint8_t)( v        & 0xFFu);
        i += 4u;
    }

    rem = in_len - i;
    if (rem == 2u) {
        int32_t v0 = b64url_char_val(in[i]);
        int32_t v1 = b64url_char_val(in[i + 1u]);
        uint32_t v;
        if ((v0 | v1) < 0) {
            return (int32_t)jws_set_err(JWS_ERR_B64_INVALID);
        }
        /* RFC 4648 Section 3.5: low 4 bits of final 2-char quantum must be zero */
        if (((uint32_t)v1 & 0x0Fu) != 0u) {
            return (int32_t)jws_set_err(JWS_ERR_B64_TRAILING);
        }
        v = ((uint32_t)v0 << 18) | ((uint32_t)v1 << 12);
        out[o++] = (uint8_t)((v >> 16) & 0xFFu);
    } else if (rem == 3u) {
        int32_t v0 = b64url_char_val(in[i]);
        int32_t v1 = b64url_char_val(in[i + 1u]);
        int32_t v2 = b64url_char_val(in[i + 2u]);
        uint32_t v;
        if ((v0 | v1 | v2) < 0) {
            return (int32_t)jws_set_err(JWS_ERR_B64_INVALID);
        }
        /* RFC 4648 Section 3.5: low 2 bits of final 3-char quantum must be zero */
        if (((uint32_t)v2 & 0x03u) != 0u) {
            return (int32_t)jws_set_err(JWS_ERR_B64_TRAILING);
        }
        v = ((uint32_t)v0 << 18) | ((uint32_t)v1 << 12) | ((uint32_t)v2 << 6);
        out[o++] = (uint8_t)((v >> 16) & 0xFFu);
        out[o++] = (uint8_t)((v >> 8)  & 0xFFu);
    }

    g_last_error = JWS_OK;
    g_last_len = o;
    return (int32_t)o;
}

JWS_EXPORT uint32_t jws_validate_b64url(const uint8_t *in, uint32_t len) {
    uint32_t i;
    uint32_t rem;
    if (!in && len > 0u) {
        return 0u;
    }
    rem = len % 4u;
    if (rem == 1u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (b64url_char_val(in[i]) < 0) {
            return 0u;
        }
    }
    if (rem == 2u) {
        if (((uint32_t)b64url_char_val(in[len - 1u]) & 0x0Fu) != 0u) {
            return 0u;
        }
    } else if (rem == 3u) {
        if (((uint32_t)b64url_char_val(in[len - 1u]) & 0x03u) != 0u) {
            return 0u;
        }
    }
    return 1u;
}

/* ------------------------------------------------------------------------- */
/* FIPS 180-4: SHA-256                                                       */
/* ------------------------------------------------------------------------- */

static const uint32_t k_sha256_k[64] = {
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

static uint32_t rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

static uint32_t load_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void store_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)( v        & 0xFFu);
}

static void sha256_ctx_reset(jws_sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bit_len  = 0u;
    ctx->buf_len  = 0u;
    ctx->in_use   = 1u;
}

static void sha256_compress(jws_sha256_ctx_t *ctx, const uint8_t block[64]) {
    uint32_t w[64];
    uint32_t a, b, c, d, e, f, g, h;
    uint32_t i;

    for (i = 0u; i < 16u; i++) {
        w[i] = load_be32(block + i * 4u);
    }
    for (i = 16u; i < 64u; i++) {
        uint32_t s0 = rotr32(w[i - 15u], 7u) ^ rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3u);
        uint32_t s1 = rotr32(w[i - 2u], 17u) ^ rotr32(w[i - 2u], 19u)  ^ (w[i - 2u] >> 10u);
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
        uint32_t S1  = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
        uint32_t ch  = (e & f) ^ ((~e) & g);
        uint32_t t1  = h + S1 + ch + k_sha256_k[i] + w[i];
        uint32_t S0  = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2  = S0 + maj;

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

static void sha256_update_internal(jws_sha256_ctx_t *ctx, const uint8_t *data, uint32_t len) {
    uint32_t offset = 0u;
    if (len == 0u) {
        return;
    }
    ctx->bit_len += ((uint64_t)len) << 3;

    if (ctx->buf_len > 0u) {
        uint32_t space = JWS_SHA256_BLOCK_SIZE - ctx->buf_len;
        uint32_t take  = (len < space) ? len : space;
        jws_memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        offset += take;
        if (ctx->buf_len == JWS_SHA256_BLOCK_SIZE) {
            sha256_compress(ctx, ctx->buf);
            ctx->buf_len = 0u;
        }
    }

    while (offset + JWS_SHA256_BLOCK_SIZE <= len) {
        sha256_compress(ctx, data + offset);
        offset += JWS_SHA256_BLOCK_SIZE;
    }

    if (offset < len) {
        uint32_t rem = len - offset;
        jws_memcpy(ctx->buf, data + offset, rem);
        ctx->buf_len = rem;
    }
}

static void sha256_final_internal(jws_sha256_ctx_t *ctx, uint8_t out[32]) {
    uint32_t i;
    uint64_t bits = ctx->bit_len;

    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < JWS_SHA256_BLOCK_SIZE) {
            ctx->buf[ctx->buf_len++] = 0u;
        }
        sha256_compress(ctx, ctx->buf);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 56u) {
        ctx->buf[ctx->buf_len++] = 0u;
    }

    for (i = 0u; i < 8u; i++) {
        ctx->buf[56u + i] = (uint8_t)((bits >> (56u - i * 8u)) & 0xFFu);
    }
    sha256_compress(ctx, ctx->buf);

    for (i = 0u; i < 8u; i++) {
        store_be32(out + i * 4u, ctx->state[i]);
    }
    jws_memzero(ctx, (uint32_t)sizeof(*ctx));
}

JWS_EXPORT int32_t jws_sha256_init(uint32_t handle) {
    if (handle >= JWS_CTX_POOL_SIZE) {
        return (int32_t)jws_set_err(JWS_ERR_BAD_HANDLE);
    }
    sha256_ctx_reset(&g_sha_pool[handle]);
    g_last_error = JWS_OK;
    return JWS_OK;
}

JWS_EXPORT int32_t jws_sha256_update(uint32_t handle, const uint8_t *data, uint32_t len) {
    if (handle >= JWS_CTX_POOL_SIZE || !g_sha_pool[handle].in_use) {
        return (int32_t)jws_set_err(JWS_ERR_BAD_HANDLE);
    }
    if (!data && len > 0u) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    sha256_update_internal(&g_sha_pool[handle], data, len);
    g_last_error = JWS_OK;
    return JWS_OK;
}

JWS_EXPORT int32_t jws_sha256_final(uint32_t handle, uint8_t *out32) {
    if (handle >= JWS_CTX_POOL_SIZE || !g_sha_pool[handle].in_use) {
        return (int32_t)jws_set_err(JWS_ERR_BAD_HANDLE);
    }
    if (!out32) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    sha256_final_internal(&g_sha_pool[handle], out32);
    g_last_error = JWS_OK;
    g_last_len = JWS_SHA256_DIGEST_SIZE;
    return JWS_OK;
}

JWS_EXPORT int32_t jws_sha256(const uint8_t *data, uint32_t len, uint8_t *out32) {
    jws_sha256_ctx_t ctx;
    if ((!data && len > 0u) || !out32) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    sha256_ctx_reset(&ctx);
    sha256_update_internal(&ctx, data, len);
    sha256_final_internal(&ctx, out32);
    g_last_error = JWS_OK;
    g_last_len = JWS_SHA256_DIGEST_SIZE;
    return JWS_OK;
}

/* ------------------------------------------------------------------------- */
/* RFC 2104: HMAC-SHA256                                                     */
/* ------------------------------------------------------------------------- */

static void hmac_sha256_internal(const uint8_t *key, uint32_t key_len,
                                 const uint8_t *msg, uint32_t msg_len,
                                 uint8_t out32[32]) {
    uint8_t k_pad[JWS_SHA256_BLOCK_SIZE];
    uint8_t ipad[JWS_SHA256_BLOCK_SIZE];
    uint8_t opad[JWS_SHA256_BLOCK_SIZE];
    uint8_t inner_hash[JWS_SHA256_DIGEST_SIZE];
    jws_sha256_ctx_t ctx;
    uint32_t i;

    jws_memzero(k_pad, JWS_SHA256_BLOCK_SIZE);
    if (key_len > JWS_SHA256_BLOCK_SIZE) {
        sha256_ctx_reset(&ctx);
        sha256_update_internal(&ctx, key, key_len);
        sha256_final_internal(&ctx, k_pad);
    } else if (key_len > 0u) {
        jws_memcpy(k_pad, key, key_len);
    }

    for (i = 0u; i < JWS_SHA256_BLOCK_SIZE; i++) {
        ipad[i] = (uint8_t)(k_pad[i] ^ 0x36u);
        opad[i] = (uint8_t)(k_pad[i] ^ 0x5Cu);
    }

    /* Inner hash: SHA256(ipad || msg) */
    sha256_ctx_reset(&ctx);
    sha256_update_internal(&ctx, ipad, JWS_SHA256_BLOCK_SIZE);
    if (msg_len > 0u) {
        sha256_update_internal(&ctx, msg, msg_len);
    }
    sha256_final_internal(&ctx, inner_hash);

    /* Outer hash: SHA256(opad || inner_hash) */
    sha256_ctx_reset(&ctx);
    sha256_update_internal(&ctx, opad, JWS_SHA256_BLOCK_SIZE);
    sha256_update_internal(&ctx, inner_hash, JWS_SHA256_DIGEST_SIZE);
    sha256_final_internal(&ctx, out32);

    jws_memzero(k_pad, JWS_SHA256_BLOCK_SIZE);
    jws_memzero(ipad, JWS_SHA256_BLOCK_SIZE);
    jws_memzero(opad, JWS_SHA256_BLOCK_SIZE);
    jws_memzero(inner_hash, JWS_SHA256_DIGEST_SIZE);
}

JWS_EXPORT int32_t jws_hmac_sha256(const uint8_t *key, uint32_t key_len,
                                   const uint8_t *msg, uint32_t msg_len,
                                   uint8_t *out32) {
    if ((!key && key_len > 0u) || (!msg && msg_len > 0u) || !out32) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    hmac_sha256_internal(key, key_len, msg, msg_len, out32);
    g_last_error = JWS_OK;
    g_last_len = JWS_SHA256_DIGEST_SIZE;
    return JWS_OK;
}

/* ------------------------------------------------------------------------- */
/* Minimal strict JSON scanner for JWS protected header "alg"                */
/* ------------------------------------------------------------------------- */

static uint32_t is_json_ws(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t skip_json_ws(const uint8_t *s, uint32_t len, uint32_t pos) {
    while (pos < len && is_json_ws(s[pos])) {
        pos++;
    }
    return pos;
}

static int32_t skip_json_string(const uint8_t *s, uint32_t len, uint32_t pos) {
    if (pos >= len || s[pos] != '"') {
        return -1;
    }
    pos++;
    while (pos < len) {
        uint8_t c = s[pos++];
        if (c == '\\') {
            if (pos >= len) { return -1; }
            pos++;
        } else if (c == '"') {
            return (int32_t)pos;
        } else if (c < 0x20u) {
            return -1;
        }
    }
    return -1;
}

static int32_t skip_json_value(const uint8_t *s, uint32_t len, uint32_t pos, uint32_t depth) {
    uint8_t c;
    if (depth > 16u) {
        return -1;
    }
    pos = skip_json_ws(s, len, pos);
    if (pos >= len) {
        return -1;
    }
    c = s[pos];
    if (c == '"') {
        return skip_json_string(s, len, pos);
    }
    if (c == '{' || c == '[') {
        uint8_t close = (c == '{') ? '}' : ']';
        pos++;
        pos = skip_json_ws(s, len, pos);
        if (pos < len && s[pos] == close) {
            return (int32_t)(pos + 1u);
        }
        while (pos < len) {
            int32_t next;
            if (c == '{') {
                next = skip_json_string(s, len, pos);
                if (next < 0) { return -1; }
                pos = skip_json_ws(s, len, (uint32_t)next);
                if (pos >= len || s[pos] != ':') { return -1; }
                pos++;
            }
            next = skip_json_value(s, len, pos, depth + 1u);
            if (next < 0) { return -1; }
            pos = skip_json_ws(s, len, (uint32_t)next);
            if (pos >= len) { return -1; }
            if (s[pos] == close) {
                return (int32_t)(pos + 1u);
            }
            if (s[pos] != ',') {
                return -1;
            }
            pos = skip_json_ws(s, len, pos + 1u);
        }
        return -1;
    }
    if (c == 't' && pos + 4u <= len &&
        s[pos + 1u] == 'r' && s[pos + 2u] == 'u' && s[pos + 3u] == 'e') {
        return (int32_t)(pos + 4u);
    }
    if (c == 'f' && pos + 5u <= len &&
        s[pos + 1u] == 'a' && s[pos + 2u] == 'l' && s[pos + 3u] == 's' && s[pos + 4u] == 'e') {
        return (int32_t)(pos + 5u);
    }
    if (c == 'n' && pos + 4u <= len &&
        s[pos + 1u] == 'u' && s[pos + 2u] == 'l' && s[pos + 3u] == 'l') {
        return (int32_t)(pos + 4u);
    }
    if (c == '-' || (c >= '0' && c <= '9')) {
        if (c == '-') { pos++; }
        if (pos >= len || s[pos] < '0' || s[pos] > '9') { return -1; }
        while (pos < len && s[pos] >= '0' && s[pos] <= '9') { pos++; }
        if (pos < len && s[pos] == '.') {
            pos++;
            if (pos >= len || s[pos] < '0' || s[pos] > '9') { return -1; }
            while (pos < len && s[pos] >= '0' && s[pos] <= '9') { pos++; }
        }
        if (pos < len && (s[pos] == 'e' || s[pos] == 'E')) {
            pos++;
            if (pos < len && (s[pos] == '+' || s[pos] == '-')) { pos++; }
            if (pos >= len || s[pos] < '0' || s[pos] > '9') { return -1; }
            while (pos < len && s[pos] >= '0' && s[pos] <= '9') { pos++; }
        }
        return (int32_t)pos;
    }
    return -1;
}

JWS_EXPORT int32_t jws_parse_header_alg(const uint8_t *hdr_json, uint32_t hdr_len,
                                        uint8_t *out_alg, uint32_t out_alg_cap) {
    uint32_t pos = 0u;
    uint32_t found = 0u;
    uint32_t alg_len = 0u;

    if (!hdr_json || (!out_alg && out_alg_cap > 0u)) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }

    pos = skip_json_ws(hdr_json, hdr_len, pos);
    if (pos >= hdr_len || hdr_json[pos] != '{') {
        return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
    }
    pos = skip_json_ws(hdr_json, hdr_len, pos + 1u);
    if (pos < hdr_len && hdr_json[pos] == '}') {
        return (int32_t)jws_set_err(JWS_ERR_ALG_MISSING);
    }

    while (pos < hdr_len) {
        uint32_t key_start;
        uint32_t key_end;
        int32_t  next;
        uint32_t is_alg_key = 0u;

        if (hdr_json[pos] != '"') {
            return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
        }
        key_start = pos + 1u;
        next = skip_json_string(hdr_json, hdr_len, pos);
        if (next < 0) {
            return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
        }
        key_end = (uint32_t)next - 1u;
        if ((key_end - key_start) == 3u &&
            hdr_json[key_start] == 'a' &&
            hdr_json[key_start + 1u] == 'l' &&
            hdr_json[key_start + 2u] == 'g') {
            is_alg_key = 1u;
        }

        pos = skip_json_ws(hdr_json, hdr_len, (uint32_t)next);
        if (pos >= hdr_len || hdr_json[pos] != ':') {
            return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
        }
        pos = skip_json_ws(hdr_json, hdr_len, pos + 1u);

        if (is_alg_key) {
            uint32_t val_start;
            uint32_t val_end;
            uint32_t vlen;
            if (found) {
                /* Reject duplicate alg member */
                return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
            }
            if (pos >= hdr_len || hdr_json[pos] != '"') {
                return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
            }
            val_start = pos + 1u;
            next = skip_json_string(hdr_json, hdr_len, pos);
            if (next < 0) {
                return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
            }
            val_end = (uint32_t)next - 1u;
            vlen = val_end - val_start;
            if (vlen > out_alg_cap) {
                return (int32_t)jws_set_err(JWS_ERR_OVERFLOW);
            }
            if (out_alg && vlen > 0u) {
                jws_memcpy(out_alg, hdr_json + val_start, vlen);
            }
            alg_len = vlen;
            found = 1u;
            pos = (uint32_t)next;
        } else {
            next = skip_json_value(hdr_json, hdr_len, pos, 0u);
            if (next < 0) {
                return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
            }
            pos = (uint32_t)next;
        }

        pos = skip_json_ws(hdr_json, hdr_len, pos);
        if (pos >= hdr_len) {
            return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
        }
        if (hdr_json[pos] == '}') {
            pos = skip_json_ws(hdr_json, hdr_len, pos + 1u);
            if (pos != hdr_len) {
                return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
            }
            if (!found) {
                return (int32_t)jws_set_err(JWS_ERR_ALG_MISSING);
            }
            g_last_error = JWS_OK;
            g_last_len = alg_len;
            return (int32_t)alg_len;
        }
        if (hdr_json[pos] != ',') {
            return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
        }
        pos = skip_json_ws(hdr_json, hdr_len, pos + 1u);
    }

    return (int32_t)jws_set_err(JWS_ERR_HEADER_JSON);
}

static int32_t check_header_is_hs256(const uint8_t *hdr_json, uint32_t hdr_len) {
    uint8_t alg[JWS_ALG_BUF_SIZE];
    int32_t alen = jws_parse_header_alg(hdr_json, hdr_len, alg, JWS_ALG_BUF_SIZE);
    if (alen < 0) {
        return alen;
    }
    if (alen != 5 ||
        alg[0] != 'H' || alg[1] != 'S' || alg[2] != '2' ||
        alg[3] != '5' || alg[4] != '6') {
        return (int32_t)jws_set_err(JWS_ERR_ALG_MISMATCH);
    }
    return JWS_OK;
}

/* ------------------------------------------------------------------------- */
/* RFC 7515: JWS Compact Serialization (HS256)                               */
/* ------------------------------------------------------------------------- */

static int32_t split_compact_internal(const uint8_t *token, uint32_t token_len,
                                      uint32_t *hdr_off, uint32_t *hdr_len,
                                      uint32_t *pay_off, uint32_t *pay_len,
                                      uint32_t *sig_off, uint32_t *sig_len) {
    uint32_t i;
    uint32_t dot1 = 0u;
    uint32_t dot2 = 0u;
    uint32_t dots = 0u;
    uint32_t hl, pl, sl;

    if (!token) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    for (i = 0u; i < token_len; i++) {
        if (token[i] == '.') {
            if (dots == 0u) {
                dot1 = i;
            } else if (dots == 1u) {
                dot2 = i;
            } else {
                return (int32_t)jws_set_err(JWS_ERR_FORMAT);
            }
            dots++;
        }
    }
    if (dots != 2u) {
        return (int32_t)jws_set_err(JWS_ERR_FORMAT);
    }

    hl = dot1;
    pl = dot2 - dot1 - 1u;
    sl = token_len - dot2 - 1u;
    if (hl == 0u || sl == 0u) {
        return (int32_t)jws_set_err(JWS_ERR_FORMAT);
    }
    if (!jws_validate_b64url(token, hl) ||
        !jws_validate_b64url(token + dot1 + 1u, pl) ||
        !jws_validate_b64url(token + dot2 + 1u, sl)) {
        return (int32_t)jws_set_err(JWS_ERR_B64_INVALID);
    }

    *hdr_off = 0u;
    *hdr_len = hl;
    *pay_off = dot1 + 1u;
    *pay_len = pl;
    *sig_off = dot2 + 1u;
    *sig_len = sl;
    return JWS_OK;
}

JWS_EXPORT int32_t jws_split_compact(const uint8_t *token, uint32_t token_len,
                                     uint32_t *out_hdr_off, uint32_t *out_hdr_len,
                                     uint32_t *out_pay_off, uint32_t *out_pay_len,
                                     uint32_t *out_sig_off, uint32_t *out_sig_len) {
    int32_t rc;
    if (!out_hdr_off || !out_hdr_len || !out_pay_off ||
        !out_pay_len || !out_sig_off || !out_sig_len) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    rc = split_compact_internal(token, token_len,
                                out_hdr_off, out_hdr_len,
                                out_pay_off, out_pay_len,
                                out_sig_off, out_sig_len);
    g_last_error = rc;
    return rc;
}

JWS_EXPORT int32_t jws_validate_compact_hs256(const uint8_t *token, uint32_t token_len) {
    uint32_t ho, hl, po, pl, so, sl;
    int32_t  hdr_dec_len;
    int32_t  sig_dec_len;
    uint8_t  sig_raw[JWS_SHA256_DIGEST_SIZE];
    int32_t  rc;

    rc = split_compact_internal(token, token_len, &ho, &hl, &po, &pl, &so, &sl);
    if (rc != JWS_OK) {
        return rc;
    }

    hdr_dec_len = jws_b64url_decode(token + ho, hl, g_scratch, JWS_HDR_DECODE_MAX);
    if (hdr_dec_len < 0) {
        return hdr_dec_len;
    }
    rc = check_header_is_hs256(g_scratch, (uint32_t)hdr_dec_len);
    if (rc != JWS_OK) {
        return rc;
    }

    if (sl != JWS_HS256_SIG_B64_LEN) {
        return (int32_t)jws_set_err(JWS_ERR_SIG_LENGTH);
    }
    sig_dec_len = jws_b64url_decode(token + so, sl, sig_raw, JWS_SHA256_DIGEST_SIZE);
    if (sig_dec_len != (int32_t)JWS_SHA256_DIGEST_SIZE) {
        return (int32_t)jws_set_err(JWS_ERR_SIG_LENGTH);
    }

    g_last_error = JWS_OK;
    return JWS_OK;
}

JWS_EXPORT int32_t jws_sign_hs256(const uint8_t *signing_input, uint32_t input_len,
                                  const uint8_t *key, uint32_t key_len,
                                  uint8_t *out_sig_b64, uint32_t out_cap) {
    uint8_t mac[JWS_SHA256_DIGEST_SIZE];
    int32_t enc_len;

    if ((!signing_input && input_len > 0u) || (!key && key_len > 0u) || !out_sig_b64) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    if (out_cap < JWS_HS256_SIG_B64_LEN) {
        return (int32_t)jws_set_err(JWS_ERR_OVERFLOW);
    }

    hmac_sha256_internal(key, key_len, signing_input, input_len, mac);
    enc_len = jws_b64url_encode(mac, JWS_SHA256_DIGEST_SIZE, out_sig_b64, out_cap);
    jws_memzero(mac, JWS_SHA256_DIGEST_SIZE);
    return enc_len;
}

JWS_EXPORT int32_t jws_build_hs256(const uint8_t *hdr_json, uint32_t hdr_len,
                                   const uint8_t *payload, uint32_t payload_len,
                                   const uint8_t *key, uint32_t key_len,
                                   uint8_t *out_token, uint32_t out_cap) {
    uint32_t b64_hdr_len;
    uint32_t b64_pay_len;
    uint32_t total_len;
    uint32_t signing_input_len;
    uint32_t pos = 0u;
    uint8_t  mac[JWS_SHA256_DIGEST_SIZE];
    int32_t  rc;

    if (!hdr_json || (!payload && payload_len > 0u) || (!key && key_len > 0u) || !out_token) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }

    rc = check_header_is_hs256(hdr_json, hdr_len);
    if (rc != JWS_OK) {
        return rc;
    }

    b64_hdr_len = jws_b64url_encode_len(hdr_len);
    b64_pay_len = jws_b64url_encode_len(payload_len);
    signing_input_len = b64_hdr_len + 1u + b64_pay_len;
    total_len = signing_input_len + 1u + JWS_HS256_SIG_B64_LEN;
    if (total_len > out_cap) {
        return (int32_t)jws_set_err(JWS_ERR_OVERFLOW);
    }

    rc = jws_b64url_encode(hdr_json, hdr_len, out_token + pos, out_cap - pos);
    if (rc < 0) { return rc; }
    pos += (uint32_t)rc;

    out_token[pos++] = '.';

    rc = jws_b64url_encode(payload, payload_len, out_token + pos, out_cap - pos);
    if (rc < 0) { return rc; }
    pos += (uint32_t)rc;

    hmac_sha256_internal(key, key_len, out_token, pos, mac);
    out_token[pos++] = '.';

    rc = jws_b64url_encode(mac, JWS_SHA256_DIGEST_SIZE, out_token + pos, out_cap - pos);
    jws_memzero(mac, JWS_SHA256_DIGEST_SIZE);
    if (rc < 0) { return rc; }
    pos += (uint32_t)rc;

    g_last_error = JWS_OK;
    g_last_len = pos;
    return (int32_t)pos;
}

JWS_EXPORT int32_t jws_verify_hs256(const uint8_t *token, uint32_t token_len,
                                    const uint8_t *key, uint32_t key_len) {
    uint32_t ho, hl, po, pl, so, sl;
    uint8_t  actual_sig[JWS_SHA256_DIGEST_SIZE];
    uint8_t  expected_sig[JWS_SHA256_DIGEST_SIZE];
    int32_t  hdr_dec_len;
    int32_t  sig_dec_len;
    uint32_t match;
    int32_t  rc;

    if (!token || (!key && key_len > 0u)) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }

    rc = split_compact_internal(token, token_len, &ho, &hl, &po, &pl, &so, &sl);
    if (rc != JWS_OK) {
        return rc;
    }

    hdr_dec_len = jws_b64url_decode(token + ho, hl, g_scratch, JWS_HDR_DECODE_MAX);
    if (hdr_dec_len < 0) {
        return hdr_dec_len;
    }
    rc = check_header_is_hs256(g_scratch, (uint32_t)hdr_dec_len);
    if (rc != JWS_OK) {
        return rc;
    }

    if (sl != JWS_HS256_SIG_B64_LEN) {
        return (int32_t)jws_set_err(JWS_ERR_SIG_LENGTH);
    }
    sig_dec_len = jws_b64url_decode(token + so, sl, actual_sig, JWS_SHA256_DIGEST_SIZE);
    if (sig_dec_len != (int32_t)JWS_SHA256_DIGEST_SIZE) {
        return (int32_t)jws_set_err(JWS_ERR_SIG_LENGTH);
    }

    /* Signing input is token[0 .. so - 1], i.e. b64(header) '.' b64(payload) */
    hmac_sha256_internal(key, key_len, token, so - 1u, expected_sig);
    match = jws_ct_equal(actual_sig, expected_sig, JWS_SHA256_DIGEST_SIZE);
    jws_memzero(expected_sig, JWS_SHA256_DIGEST_SIZE);
    jws_memzero(actual_sig, JWS_SHA256_DIGEST_SIZE);

    if (!match) {
        return (int32_t)jws_set_err(JWS_ERR_SIG_MISMATCH);
    }

    g_last_error = JWS_OK;
    return JWS_OK;
}

JWS_EXPORT int32_t jws_extract_payload(const uint8_t *token, uint32_t token_len,
                                       uint8_t *out_payload, uint32_t out_cap) {
    uint32_t ho, hl, po, pl, so, sl;
    int32_t  rc;

    if (!token || !out_payload) {
        return (int32_t)jws_set_err(JWS_ERR_NULL);
    }
    rc = split_compact_internal(token, token_len, &ho, &hl, &po, &pl, &so, &sl);
    if (rc != JWS_OK) {
        return rc;
    }
    return jws_b64url_decode(token + po, pl, out_payload, out_cap);
}

JWS_EXPORT int32_t jws_verify_and_extract_payload(const uint8_t *token, uint32_t token_len,
                                                  const uint8_t *key, uint32_t key_len,
                                                  uint8_t *out_payload, uint32_t out_cap) {
    int32_t rc = jws_verify_hs256(token, token_len, key, key_len);
    if (rc != JWS_OK) {
        return rc;
    }
    return jws_extract_payload(token, token_len, out_payload, out_cap);
}
