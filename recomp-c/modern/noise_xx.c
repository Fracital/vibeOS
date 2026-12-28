/*
 * Standalone freestanding wasm32 Noise Protocol Framework crypto core.
 *
 * Implements the Noise_XX_25519_ChaChaPoly_SHA256 symmetric layer
 * (Noise Protocol Framework Specification, Revision 34):
 *   - FIPS 180-4 SHA-256 (HASHLEN = 32, BLOCKLEN = 64)
 *   - RFC 2104 HMAC-SHA256
 *   - Noise HKDF (2-output and 3-output)
 *   - RFC 8439 ChaCha20-Poly1305 AEAD (96-bit nonce = 4 zero bytes + LE64 n)
 *   - CipherState: InitializeKey, HasKey, SetNonce, EncryptWithAd,
 *                  DecryptWithAd, Rekey, nonce exhaustion check (2^64 - 1)
 *   - SymmetricState: InitializeSymmetric, MixKey, MixHash, MixKeyAndHash,
 *                     GetHandshakeHash, EncryptAndHash, DecryptAndHash, Split
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static scratch and state pools (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + byte loops).
 *   - All 8-bit parameters callable from JS wasm use uint8_t.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))
#define NOINLINE    __attribute__((noinline))

/* ---- Constants ---- */

#define NOISE_VERSION           0x00010000u

#define NOISE_HASH_LEN          32u
#define NOISE_BLOCK_LEN         64u
#define NOISE_KEY_LEN           32u
#define NOISE_NONCE_LEN         12u
#define NOISE_TAG_LEN           16u
#define NOISE_CHACHA_BLOCK_LEN  64u

#define NOISE_MAX_NONCE         UINT64_MAX

#define NOISE_MAX_CS_SLOTS      16u
#define NOISE_MAX_SS_SLOTS      8u

/* ---- Status codes ---- */

#define NOISE_OK                 0
#define NOISE_ERR_INVALID       -1
#define NOISE_ERR_BAD_HANDLE    -2
#define NOISE_ERR_BAD_LEN       -3
#define NOISE_ERR_BUFFER_SMALL  -4
#define NOISE_ERR_AUTH_FAIL     -6
#define NOISE_ERR_NO_KEY        -9
#define NOISE_ERR_NONCE_MAX     -10

/* ---- Freestanding byte helpers (avoid clang lowering to libc imports) ---- */

static INTERNAL NOINLINE void noise_memzero(void *dst, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static INTERNAL NOINLINE void noise_memcpy(uint8_t *dst, const uint8_t *src, size_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    size_t i;
    if (dst == src || n == 0u) {
        return;
    }
    if (dst < src || dst >= src + n) {
        for (i = 0; i < n; i++) {
            d[i] = src[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            d[i - 1u] = src[i - 1u];
        }
    }
}

static INTERNAL NOINLINE int noise_ct_memeq(const uint8_t *a, const uint8_t *b, size_t n) {
    uint8_t diff = 0u;
    size_t i;
    for (i = 0; i < n; i++) {
        diff |= (uint8_t)(a[i] ^ b[i]);
    }
    return diff == 0u;
}

static INTERNAL uint32_t load_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static INTERNAL void store_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu);
    p[3] = (uint8_t)((v >> 24) & 0xffu);
}

static INTERNAL void store_le64(uint8_t *p, uint64_t v) {
    store_le32(p, (uint32_t)(v & 0xffffffffu));
    store_le32(p + 4, (uint32_t)(v >> 32));
}

static INTERNAL uint32_t load_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           ((uint32_t)p[3]);
}

static INTERNAL void store_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xffu);
    p[1] = (uint8_t)((v >> 16) & 0xffu);
    p[2] = (uint8_t)((v >> 8) & 0xffu);
    p[3] = (uint8_t)(v & 0xffu);
}

static INTERNAL void store_be64(uint8_t *p, uint64_t v) {
    store_be32(p, (uint32_t)(v >> 32));
    store_be32(p + 4, (uint32_t)(v & 0xffffffffu));
}

static INTERNAL uint32_t rotl32(uint32_t x, uint32_t n) {
    return (x << n) | (x >> (32u - n));
}

static INTERNAL uint32_t rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

#define NOISE_DATA_CAP          65536u
#define NOISE_AD_CAP            8192u
#define NOISE_KEY_CAP           64u
#define NOISE_NONCE_CAP         16u
#define NOISE_TAG_CAP           16u

static uint8_t g_in_buf[NOISE_DATA_CAP];
static uint8_t g_out_buf[NOISE_DATA_CAP + NOISE_TAG_LEN];
static uint8_t g_ad_buf[NOISE_AD_CAP];
static uint8_t g_key_buf[NOISE_KEY_CAP];
static uint8_t g_nonce_buf[NOISE_NONCE_CAP];
static uint8_t g_tag_buf[NOISE_TAG_CAP];

/* ---- FIPS 180-4 SHA-256 ---- */

static const uint32_t SHA256_K[64] = {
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

typedef struct {
    uint32_t state[8];
    uint64_t total_len;
    uint8_t  buf[NOISE_BLOCK_LEN];
    size_t   buf_len;
} sha256_ctx;

static INTERNAL void sha256_compress(uint32_t state[8], const uint8_t block[64]) {
    uint32_t w[64];
    uint32_t a, b, c, d, e, f, g, h;
    uint32_t s0, s1, ch, maj, temp1, temp2;
    size_t i;

    for (i = 0; i < 16u; i++) {
        w[i] = load_be32(block + i * 4u);
    }
    for (i = 16u; i < 64u; i++) {
        s0 = rotr32(w[i - 15u], 7u) ^ rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        s1 = rotr32(w[i - 2u], 17u) ^ rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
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

    for (i = 0; i < 64u; i++) {
        s1 = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
        ch = (e & f) ^ ((~e) & g);
        temp1 = h + s1 + ch + SHA256_K[i] + w[i];
        s0 = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
        maj = (a & b) ^ (a & c) ^ (b & c);
        temp2 = s0 + maj;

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

static INTERNAL void sha256_init(sha256_ctx *ctx) {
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
    noise_memzero(ctx->buf, sizeof(ctx->buf));
}

static INTERNAL void sha256_update(sha256_ctx *ctx, const uint8_t *data, size_t len) {
    size_t off = 0u;
    if (len == 0u || data == NULL) {
        return;
    }
    ctx->total_len += (uint64_t)len;

    if (ctx->buf_len > 0u) {
        size_t need = NOISE_BLOCK_LEN - ctx->buf_len;
        if (len < need) {
            noise_memcpy(ctx->buf + ctx->buf_len, data, len);
            ctx->buf_len += len;
            return;
        }
        noise_memcpy(ctx->buf + ctx->buf_len, data, need);
        sha256_compress(ctx->state, ctx->buf);
        off = need;
        ctx->buf_len = 0u;
    }

    while (len - off >= NOISE_BLOCK_LEN) {
        sha256_compress(ctx->state, data + off);
        off += NOISE_BLOCK_LEN;
    }

    if (off < len) {
        size_t rem = len - off;
        noise_memcpy(ctx->buf, data + off, rem);
        ctx->buf_len = rem;
    }
}

static INTERNAL void sha256_final(sha256_ctx *ctx, uint8_t out[NOISE_HASH_LEN]) {
    uint64_t bit_len = ctx->total_len << 3;
    size_t i;

    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        noise_memzero(ctx->buf + ctx->buf_len, NOISE_BLOCK_LEN - ctx->buf_len);
        sha256_compress(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    noise_memzero(ctx->buf + ctx->buf_len, 56u - ctx->buf_len);
    store_be64(ctx->buf + 56u, bit_len);
    sha256_compress(ctx->state, ctx->buf);

    for (i = 0; i < 8u; i++) {
        store_be32(out + i * 4u, ctx->state[i]);
    }
    noise_memzero(ctx, sizeof(*ctx));
}

static INTERNAL void sha256_hash(const uint8_t *data, size_t len, uint8_t out[NOISE_HASH_LEN]) {
    sha256_ctx ctx;
    sha256_init(&ctx);
    sha256_update(&ctx, data, len);
    sha256_final(&ctx, out);
}

/* ---- RFC 2104 HMAC-SHA256 ---- */

static INTERNAL void hmac_sha256_compute(
    const uint8_t *key, size_t key_len,
    const uint8_t *data, size_t data_len,
    uint8_t out[NOISE_HASH_LEN]
) {
    uint8_t k_pad[NOISE_BLOCK_LEN];
    uint8_t inner_hash[NOISE_HASH_LEN];
    uint8_t block[NOISE_BLOCK_LEN];
    sha256_ctx ctx;
    size_t i;

    noise_memzero(k_pad, sizeof(k_pad));
    if (key_len > NOISE_BLOCK_LEN) {
        sha256_hash(key, key_len, k_pad);
    } else if (key_len > 0u && key != NULL) {
        noise_memcpy(k_pad, key, key_len);
    }

    for (i = 0; i < NOISE_BLOCK_LEN; i++) {
        block[i] = (uint8_t)(k_pad[i] ^ 0x36u);
    }
    sha256_init(&ctx);
    sha256_update(&ctx, block, NOISE_BLOCK_LEN);
    sha256_update(&ctx, data, data_len);
    sha256_final(&ctx, inner_hash);

    for (i = 0; i < NOISE_BLOCK_LEN; i++) {
        block[i] = (uint8_t)(k_pad[i] ^ 0x5cu);
    }
    sha256_init(&ctx);
    sha256_update(&ctx, block, NOISE_BLOCK_LEN);
    sha256_update(&ctx, inner_hash, NOISE_HASH_LEN);
    sha256_final(&ctx, out);

    noise_memzero(k_pad, sizeof(k_pad));
    noise_memzero(inner_hash, sizeof(inner_hash));
    noise_memzero(block, sizeof(block));
}

/* ---- Noise HKDF (Section 4.3: 2-output and 3-output) ---- */

static INTERNAL void hmac_sha256_pair(
    const uint8_t key[NOISE_HASH_LEN],
    const uint8_t *a, size_t a_len,
    uint8_t b_byte,
    uint8_t out[NOISE_HASH_LEN]
) {
    uint8_t buf[NOISE_HASH_LEN + 1u];
    if (a_len > NOISE_HASH_LEN) {
        noise_memzero(out, NOISE_HASH_LEN);
        return;
    }
    if (a_len > 0u && a != NULL) {
        noise_memcpy(buf, a, a_len);
    }
    buf[a_len] = b_byte;
    hmac_sha256_compute(key, NOISE_HASH_LEN, buf, a_len + 1u, out);
    noise_memzero(buf, sizeof(buf));
}

static INTERNAL int noise_hkdf_compute(
    const uint8_t *ck, size_t ck_len,
    const uint8_t *ikm, size_t ikm_len,
    uint32_t num_outputs,
    uint8_t out1[NOISE_HASH_LEN],
    uint8_t out2[NOISE_HASH_LEN],
    uint8_t out3[NOISE_HASH_LEN]
) {
    uint8_t temp_key[NOISE_HASH_LEN];

    if (num_outputs != 2u && num_outputs != 3u) {
        return NOISE_ERR_INVALID;
    }
    if (out1 == NULL || out2 == NULL || (num_outputs == 3u && out3 == NULL)) {
        return NOISE_ERR_INVALID;
    }

    hmac_sha256_compute(ck, ck_len, ikm, ikm_len, temp_key);
    hmac_sha256_pair(temp_key, NULL, 0u, 0x01u, out1);
    hmac_sha256_pair(temp_key, out1, NOISE_HASH_LEN, 0x02u, out2);
    if (num_outputs == 3u) {
        hmac_sha256_pair(temp_key, out2, NOISE_HASH_LEN, 0x03u, out3);
    }

    noise_memzero(temp_key, sizeof(temp_key));
    return NOISE_OK;
}

/* ---- RFC 8439 ChaCha20 ---- */

#define CHACHA_QROUND(a, b, c, d) \
    do { \
        (a) += (b); (d) ^= (a); (d) = rotl32((d), 16u); \
        (c) += (d); (b) ^= (c); (b) = rotl32((b), 12u); \
        (a) += (b); (d) ^= (a); (d) = rotl32((d), 8u);  \
        (c) += (d); (b) ^= (c); (b) = rotl32((b), 7u);  \
    } while (0)

static INTERNAL void chacha20_block(
    const uint8_t key[NOISE_KEY_LEN],
    uint32_t counter,
    const uint8_t nonce[NOISE_NONCE_LEN],
    uint8_t out[NOISE_CHACHA_BLOCK_LEN]
) {
    uint32_t state[16];
    uint32_t x[16];
    size_t i;

    state[0]  = 0x61707865u;
    state[1]  = 0x3320646eu;
    state[2]  = 0x79622d32u;
    state[3]  = 0x6b206574u;
    for (i = 0; i < 8u; i++) {
        state[4u + i] = load_le32(key + i * 4u);
    }
    state[12] = counter;
    state[13] = load_le32(nonce);
    state[14] = load_le32(nonce + 4u);
    state[15] = load_le32(nonce + 8u);

    for (i = 0; i < 16u; i++) {
        x[i] = state[i];
    }

    for (i = 0; i < 10u; i++) {
        /* Column rounds */
        CHACHA_QROUND(x[0], x[4], x[8],  x[12]);
        CHACHA_QROUND(x[1], x[5], x[9],  x[13]);
        CHACHA_QROUND(x[2], x[6], x[10], x[14]);
        CHACHA_QROUND(x[3], x[7], x[11], x[15]);
        /* Diagonal rounds */
        CHACHA_QROUND(x[0], x[5], x[10], x[15]);
        CHACHA_QROUND(x[1], x[6], x[11], x[12]);
        CHACHA_QROUND(x[2], x[7], x[8],  x[13]);
        CHACHA_QROUND(x[3], x[4], x[9],  x[14]);
    }

    for (i = 0; i < 16u; i++) {
        store_le32(out + i * 4u, x[i] + state[i]);
    }
}

static INTERNAL void chacha20_xor(
    const uint8_t key[NOISE_KEY_LEN],
    uint32_t counter,
    const uint8_t nonce[NOISE_NONCE_LEN],
    const uint8_t *in,
    uint8_t *out,
    size_t len
) {
    uint8_t stream[NOISE_CHACHA_BLOCK_LEN];
    size_t off = 0u;

    while (off < len) {
        size_t chunk = len - off;
        size_t i;
        if (chunk > NOISE_CHACHA_BLOCK_LEN) {
            chunk = NOISE_CHACHA_BLOCK_LEN;
        }
        chacha20_block(key, counter, nonce, stream);
        counter += 1u;
        for (i = 0; i < chunk; i++) {
            out[off + i] = (uint8_t)(in[off + i] ^ stream[i]);
        }
        off += chunk;
    }

    noise_memzero(stream, sizeof(stream));
}

/* ---- RFC 8439 Poly1305 (5 x 26-bit limbs, constant-time) ---- */

typedef struct {
    uint32_t r[5];
    uint32_t h[5];
    uint32_t pad[4];
    uint8_t  buf[16];
    size_t   leftover;
    uint8_t  final_flag;
} poly1305_ctx;

static INTERNAL void poly1305_init(poly1305_ctx *st, const uint8_t key[32]) {
    /* Clamp r per RFC 8439 Section 2.5 */
    st->r[0] = (load_le32(key + 0)) & 0x3ffffffu;
    st->r[1] = (load_le32(key + 3) >> 2) & 0x3ffff03u;
    st->r[2] = (load_le32(key + 6) >> 4) & 0x3ffc0ffu;
    st->r[3] = (load_le32(key + 9) >> 6) & 0x3f03fffu;
    st->r[4] = (load_le32(key + 12) >> 8) & 0x00fffffu;

    st->h[0] = 0u;
    st->h[1] = 0u;
    st->h[2] = 0u;
    st->h[3] = 0u;
    st->h[4] = 0u;

    st->pad[0] = load_le32(key + 16);
    st->pad[1] = load_le32(key + 20);
    st->pad[2] = load_le32(key + 24);
    st->pad[3] = load_le32(key + 28);

    st->leftover = 0u;
    st->final_flag = 0u;
    noise_memzero(st->buf, sizeof(st->buf));
}

static INTERNAL void poly1305_blocks(poly1305_ctx *st, const uint8_t *m, size_t bytes) {
    uint32_t hibit = st->final_flag ? 0u : (1u << 24);
    uint32_t r0 = st->r[0], r1 = st->r[1], r2 = st->r[2], r3 = st->r[3], r4 = st->r[4];
    uint32_t s1 = r1 * 5u, s2 = r2 * 5u, s3 = r3 * 5u, s4 = r4 * 5u;
    uint32_t h0 = st->h[0], h1 = st->h[1], h2 = st->h[2], h3 = st->h[3], h4 = st->h[4];

    while (bytes >= 16u) {
        uint64_t d0, d1, d2, d3, d4, c;

        h0 += (load_le32(m + 0)) & 0x3ffffffu;
        h1 += (load_le32(m + 3) >> 2) & 0x3ffffffu;
        h2 += (load_le32(m + 6) >> 4) & 0x3ffffffu;
        h3 += (load_le32(m + 9) >> 6) & 0x3ffffffu;
        h4 += (load_le32(m + 12) >> 8) | hibit;

        d0 = (uint64_t)h0 * r0 + (uint64_t)h1 * s4 + (uint64_t)h2 * s3 + (uint64_t)h3 * s2 + (uint64_t)h4 * s1;
        d1 = (uint64_t)h0 * r1 + (uint64_t)h1 * r0 + (uint64_t)h2 * s4 + (uint64_t)h3 * s3 + (uint64_t)h4 * s2;
        d2 = (uint64_t)h0 * r2 + (uint64_t)h1 * r1 + (uint64_t)h2 * r0 + (uint64_t)h3 * s4 + (uint64_t)h4 * s3;
        d3 = (uint64_t)h0 * r3 + (uint64_t)h1 * r2 + (uint64_t)h2 * r1 + (uint64_t)h3 * r0 + (uint64_t)h4 * s4;
        d4 = (uint64_t)h0 * r4 + (uint64_t)h1 * r3 + (uint64_t)h2 * r2 + (uint64_t)h3 * r1 + (uint64_t)h4 * r0;

        c = d0 >> 26; h0 = (uint32_t)d0 & 0x3ffffffu;
        d1 += c; c = d1 >> 26; h1 = (uint32_t)d1 & 0x3ffffffu;
        d2 += c; c = d2 >> 26; h2 = (uint32_t)d2 & 0x3ffffffu;
        d3 += c; c = d3 >> 26; h3 = (uint32_t)d3 & 0x3ffffffu;
        d4 += c; c = d4 >> 26; h4 = (uint32_t)d4 & 0x3ffffffu;
        h0 += (uint32_t)(c * 5u);
        c = h0 >> 26;
        h0 &= 0x3ffffffu;
        h1 += (uint32_t)c;

        m += 16u;
        bytes -= 16u;
    }

    st->h[0] = h0;
    st->h[1] = h1;
    st->h[2] = h2;
    st->h[3] = h3;
    st->h[4] = h4;
}

static INTERNAL void poly1305_update(poly1305_ctx *st, const uint8_t *m, size_t bytes) {
    if (bytes == 0u || m == NULL) {
        return;
    }
    if (st->leftover > 0u) {
        size_t want = 16u - st->leftover;
        if (want > bytes) {
            want = bytes;
        }
        noise_memcpy(st->buf + st->leftover, m, want);
        st->leftover += want;
        m += want;
        bytes -= want;
        if (st->leftover < 16u) {
            return;
        }
        poly1305_blocks(st, st->buf, 16u);
        st->leftover = 0u;
    }
    if (bytes >= 16u) {
        size_t full = bytes & ~(size_t)15u;
        poly1305_blocks(st, m, full);
        m += full;
        bytes -= full;
    }
    if (bytes > 0u) {
        noise_memcpy(st->buf, m, bytes);
        st->leftover = bytes;
    }
}

static INTERNAL void poly1305_pad16(poly1305_ctx *st, size_t len) {
    static const uint8_t zeros[16] = { 0 };
    size_t rem = len & 15u;
    if (rem != 0u) {
        poly1305_update(st, zeros, 16u - rem);
    }
}

static INTERNAL void poly1305_final(poly1305_ctx *st, uint8_t tag[NOISE_TAG_LEN]) {
    uint32_t h0, h1, h2, h3, h4, c;
    uint32_t g0, g1, g2, g3, g4;
    uint32_t mask;
    uint64_t f;

    if (st->leftover > 0u) {
        size_t i = st->leftover;
        st->buf[i++] = 1u;
        while (i < 16u) {
            st->buf[i++] = 0u;
        }
        st->final_flag = 1u;
        poly1305_blocks(st, st->buf, 16u);
    }

    h0 = st->h[0];
    h1 = st->h[1];
    h2 = st->h[2];
    h3 = st->h[3];
    h4 = st->h[4];

    c = h1 >> 26; h1 &= 0x3ffffffu;
    h2 += c; c = h2 >> 26; h2 &= 0x3ffffffu;
    h3 += c; c = h3 >> 26; h3 &= 0x3ffffffu;
    h4 += c; c = h4 >> 26; h4 &= 0x3ffffffu;
    h0 += c * 5u; c = h0 >> 26; h0 &= 0x3ffffffu;
    h1 += c;

    /* Compute h + 5 - 2^130 */
    g0 = h0 + 5u; c = g0 >> 26; g0 &= 0x3ffffffu;
    g1 = h1 + c;  c = g1 >> 26; g1 &= 0x3ffffffu;
    g2 = h2 + c;  c = g2 >> 26; g2 &= 0x3ffffffu;
    g3 = h3 + c;  c = g3 >> 26; g3 &= 0x3ffffffu;
    g4 = h4 + c - (1u << 26);

    /* mask = 0xffffffff if h >= p, 0 otherwise */
    mask = (g4 >> 31) - 1u;
    h0 = (h0 & ~mask) | (g0 & mask);
    h1 = (h1 & ~mask) | (g1 & mask);
    h2 = (h2 & ~mask) | (g2 & mask);
    h3 = (h3 & ~mask) | (g3 & mask);
    h4 = (h4 & ~mask) | (g4 & mask);

    /* Pack into 4 x 32-bit words */
    h0 = ((h0) | (h1 << 26)) & 0xffffffffu;
    h1 = ((h1 >> 6) | (h2 << 20)) & 0xffffffffu;
    h2 = ((h2 >> 12) | (h3 << 14)) & 0xffffffffu;
    h3 = ((h3 >> 18) | (h4 << 8)) & 0xffffffffu;

    /* Add pad mod 2^128 */
    f = (uint64_t)h0 + st->pad[0]; h0 = (uint32_t)f;
    f = (uint64_t)h1 + st->pad[1] + (f >> 32); h1 = (uint32_t)f;
    f = (uint64_t)h2 + st->pad[2] + (f >> 32); h2 = (uint32_t)f;
    f = (uint64_t)h3 + st->pad[3] + (f >> 32); h3 = (uint32_t)f;

    store_le32(tag + 0, h0);
    store_le32(tag + 4, h1);
    store_le32(tag + 8, h2);
    store_le32(tag + 12, h3);

    noise_memzero(st, sizeof(*st));
}

/* ---- RFC 8439 ChaCha20-Poly1305 AEAD ---- */

static INTERNAL void aead_compute_tag(
    const uint8_t poly_key[32],
    const uint8_t *ad, size_t ad_len,
    const uint8_t *ct, size_t ct_len,
    uint8_t tag[NOISE_TAG_LEN]
) {
    poly1305_ctx pctx;
    uint8_t lens[16];

    poly1305_init(&pctx, poly_key);
    poly1305_update(&pctx, ad, ad_len);
    poly1305_pad16(&pctx, ad_len);
    poly1305_update(&pctx, ct, ct_len);
    poly1305_pad16(&pctx, ct_len);
    store_le64(lens, (uint64_t)ad_len);
    store_le64(lens + 8, (uint64_t)ct_len);
    poly1305_update(&pctx, lens, 16u);
    poly1305_final(&pctx, tag);
}

static INTERNAL void noise_format_nonce(uint64_t n, uint8_t nonce[NOISE_NONCE_LEN]) {
    nonce[0] = 0u;
    nonce[1] = 0u;
    nonce[2] = 0u;
    nonce[3] = 0u;
    store_le64(nonce + 4, n);
}

static INTERNAL void aead_encrypt_raw(
    const uint8_t key[NOISE_KEY_LEN],
    const uint8_t nonce[NOISE_NONCE_LEN],
    const uint8_t *ad, size_t ad_len,
    const uint8_t *pt, size_t pt_len,
    uint8_t *ct,
    uint8_t tag[NOISE_TAG_LEN]
) {
    uint8_t block0[NOISE_CHACHA_BLOCK_LEN];
    chacha20_block(key, 0u, nonce, block0);
    chacha20_xor(key, 1u, nonce, pt, ct, pt_len);
    aead_compute_tag(block0, ad, ad_len, ct, pt_len, tag);
    noise_memzero(block0, sizeof(block0));
}

static INTERNAL int aead_decrypt_raw(
    const uint8_t key[NOISE_KEY_LEN],
    const uint8_t nonce[NOISE_NONCE_LEN],
    const uint8_t *ad, size_t ad_len,
    const uint8_t *ct, size_t ct_len,
    const uint8_t tag[NOISE_TAG_LEN],
    uint8_t *pt
) {
    uint8_t block0[NOISE_CHACHA_BLOCK_LEN];
    uint8_t expected[NOISE_TAG_LEN];

    chacha20_block(key, 0u, nonce, block0);
    aead_compute_tag(block0, ad, ad_len, ct, ct_len, expected);
    noise_memzero(block0, sizeof(block0));

    if (!noise_ct_memeq(expected, tag, NOISE_TAG_LEN)) {
        noise_memzero(expected, sizeof(expected));
        noise_memzero(pt, ct_len);
        return NOISE_ERR_AUTH_FAIL;
    }

    noise_memzero(expected, sizeof(expected));
    chacha20_xor(key, 1u, nonce, ct, pt, ct_len);
    return NOISE_OK;
}

static INTERNAL void noise_rekey_raw(uint8_t key[NOISE_KEY_LEN]) {
    static const uint8_t zeros[NOISE_KEY_LEN] = { 0 };
    uint8_t nonce[NOISE_NONCE_LEN];
    uint8_t out[NOISE_KEY_LEN];
    uint8_t tag[NOISE_TAG_LEN];

    noise_format_nonce(NOISE_MAX_NONCE, nonce);
    aead_encrypt_raw(key, nonce, NULL, 0u, zeros, NOISE_KEY_LEN, out, tag);
    noise_memcpy(key, out, NOISE_KEY_LEN);

    noise_memzero(nonce, sizeof(nonce));
    noise_memzero(out, sizeof(out));
    noise_memzero(tag, sizeof(tag));
}

/* ---- CipherState (Noise Spec Section 5.1) ---- */

typedef struct {
    uint8_t  k[NOISE_KEY_LEN];
    uint64_t n;
    uint8_t  has_key;
} noise_cipher_state;

static noise_cipher_state g_cs_pool[NOISE_MAX_CS_SLOTS];

static INTERNAL void cs_initialize_key(noise_cipher_state *cs, const uint8_t *key) {
    if (key == NULL) {
        noise_memzero(cs->k, NOISE_KEY_LEN);
        cs->has_key = 0u;
    } else {
        noise_memcpy(cs->k, key, NOISE_KEY_LEN);
        cs->has_key = 1u;
    }
    cs->n = 0u;
}

static INTERNAL int cs_has_key(const noise_cipher_state *cs) {
    return cs->has_key ? 1 : 0;
}

static INTERNAL void cs_set_nonce(noise_cipher_state *cs, uint64_t n) {
    cs->n = n;
}

static INTERNAL int32_t cs_encrypt_with_ad(
    noise_cipher_state *cs,
    const uint8_t *ad, size_t ad_len,
    const uint8_t *pt, size_t pt_len,
    uint8_t *out, size_t out_cap
) {
    uint8_t nonce[NOISE_NONCE_LEN];
    uint8_t tag[NOISE_TAG_LEN];

    if (!cs->has_key) {
        if (out_cap < pt_len) {
            return NOISE_ERR_BUFFER_SMALL;
        }
        noise_memcpy(out, pt, pt_len);
        return (int32_t)pt_len;
    }

    if (cs->n == NOISE_MAX_NONCE) {
        return NOISE_ERR_NONCE_MAX;
    }
    if (out_cap < pt_len + NOISE_TAG_LEN) {
        return NOISE_ERR_BUFFER_SMALL;
    }

    noise_format_nonce(cs->n, nonce);
    aead_encrypt_raw(cs->k, nonce, ad, ad_len, pt, pt_len, out, tag);
    noise_memcpy(out + pt_len, tag, NOISE_TAG_LEN);
    cs->n += 1u;

    noise_memzero(nonce, sizeof(nonce));
    noise_memzero(tag, sizeof(tag));
    return (int32_t)(pt_len + NOISE_TAG_LEN);
}

static INTERNAL int32_t cs_decrypt_with_ad(
    noise_cipher_state *cs,
    const uint8_t *ad, size_t ad_len,
    const uint8_t *ct, size_t ct_len,
    uint8_t *out, size_t out_cap
) {
    uint8_t nonce[NOISE_NONCE_LEN];
    size_t pt_len;
    int rc;

    if (!cs->has_key) {
        if (out_cap < ct_len) {
            return NOISE_ERR_BUFFER_SMALL;
        }
        noise_memcpy(out, ct, ct_len);
        return (int32_t)ct_len;
    }

    if (cs->n == NOISE_MAX_NONCE) {
        return NOISE_ERR_NONCE_MAX;
    }
    if (ct_len < NOISE_TAG_LEN) {
        return NOISE_ERR_AUTH_FAIL;
    }
    pt_len = ct_len - NOISE_TAG_LEN;
    if (out_cap < pt_len) {
        return NOISE_ERR_BUFFER_SMALL;
    }

    noise_format_nonce(cs->n, nonce);
    rc = aead_decrypt_raw(cs->k, nonce, ad, ad_len, ct, pt_len, ct + pt_len, out);
    noise_memzero(nonce, sizeof(nonce));

    if (rc != NOISE_OK) {
        return rc;
    }
    cs->n += 1u;
    return (int32_t)pt_len;
}

static INTERNAL int32_t cs_rekey(noise_cipher_state *cs) {
    if (!cs->has_key) {
        return NOISE_ERR_NO_KEY;
    }
    noise_rekey_raw(cs->k);
    return NOISE_OK;
}

/* ---- SymmetricState (Noise Spec Section 5.2) ---- */

typedef struct {
    noise_cipher_state cs;
    uint8_t ck[NOISE_HASH_LEN];
    uint8_t h[NOISE_HASH_LEN];
} noise_symmetric_state;

static noise_symmetric_state g_ss_pool[NOISE_MAX_SS_SLOTS];

static INTERNAL void ss_initialize_symmetric(
    noise_symmetric_state *ss,
    const uint8_t *protocol_name,
    size_t protocol_name_len
) {
    noise_memzero(ss->h, NOISE_HASH_LEN);
    if (protocol_name_len <= NOISE_HASH_LEN) {
        if (protocol_name_len > 0u && protocol_name != NULL) {
            noise_memcpy(ss->h, protocol_name, protocol_name_len);
        }
    } else {
        sha256_hash(protocol_name, protocol_name_len, ss->h);
    }
    noise_memcpy(ss->ck, ss->h, NOISE_HASH_LEN);
    cs_initialize_key(&ss->cs, NULL);
}

static INTERNAL void ss_mix_key(
    noise_symmetric_state *ss,
    const uint8_t *ikm,
    size_t ikm_len
) {
    uint8_t new_ck[NOISE_HASH_LEN];
    uint8_t temp_k[NOISE_HASH_LEN];

    noise_hkdf_compute(ss->ck, NOISE_HASH_LEN, ikm, ikm_len, 2u, new_ck, temp_k, NULL);
    noise_memcpy(ss->ck, new_ck, NOISE_HASH_LEN);
    cs_initialize_key(&ss->cs, temp_k);

    noise_memzero(new_ck, sizeof(new_ck));
    noise_memzero(temp_k, sizeof(temp_k));
}

static INTERNAL void ss_mix_hash(
    noise_symmetric_state *ss,
    const uint8_t *data,
    size_t data_len
) {
    sha256_ctx ctx;
    sha256_init(&ctx);
    sha256_update(&ctx, ss->h, NOISE_HASH_LEN);
    sha256_update(&ctx, data, data_len);
    sha256_final(&ctx, ss->h);
}

static INTERNAL void ss_mix_key_and_hash(
    noise_symmetric_state *ss,
    const uint8_t *ikm,
    size_t ikm_len
) {
    uint8_t new_ck[NOISE_HASH_LEN];
    uint8_t temp_h[NOISE_HASH_LEN];
    uint8_t temp_k[NOISE_HASH_LEN];

    noise_hkdf_compute(ss->ck, NOISE_HASH_LEN, ikm, ikm_len, 3u, new_ck, temp_h, temp_k);
    noise_memcpy(ss->ck, new_ck, NOISE_HASH_LEN);
    ss_mix_hash(ss, temp_h, NOISE_HASH_LEN);
    cs_initialize_key(&ss->cs, temp_k);

    noise_memzero(new_ck, sizeof(new_ck));
    noise_memzero(temp_h, sizeof(temp_h));
    noise_memzero(temp_k, sizeof(temp_k));
}

static INTERNAL int32_t ss_encrypt_and_hash(
    noise_symmetric_state *ss,
    const uint8_t *pt,
    size_t pt_len,
    uint8_t *out,
    size_t out_cap
) {
    int32_t written = cs_encrypt_with_ad(&ss->cs, ss->h, NOISE_HASH_LEN, pt, pt_len, out, out_cap);
    if (written < 0) {
        return written;
    }
    ss_mix_hash(ss, out, (size_t)written);
    return written;
}

static INTERNAL int32_t ss_decrypt_and_hash(
    noise_symmetric_state *ss,
    const uint8_t *ct,
    size_t ct_len,
    uint8_t *out,
    size_t out_cap
) {
    int32_t written = cs_decrypt_with_ad(&ss->cs, ss->h, NOISE_HASH_LEN, ct, ct_len, out, out_cap);
    if (written < 0) {
        return written;
    }
    ss_mix_hash(ss, ct, ct_len);
    return written;
}

static INTERNAL void ss_split(
    const noise_symmetric_state *ss,
    noise_cipher_state *c1,
    noise_cipher_state *c2
) {
    uint8_t temp_k1[NOISE_HASH_LEN];
    uint8_t temp_k2[NOISE_HASH_LEN];

    noise_hkdf_compute(ss->ck, NOISE_HASH_LEN, NULL, 0u, 2u, temp_k1, temp_k2, NULL);
    cs_initialize_key(c1, temp_k1);
    cs_initialize_key(c2, temp_k2);

    noise_memzero(temp_k1, sizeof(temp_k1));
    noise_memzero(temp_k2, sizeof(temp_k2));
}

/* ---- Exported buffer accessors ---- */

WASM_EXPORT uint32_t noise_version(void) {
    return NOISE_VERSION;
}

WASM_EXPORT uint8_t *noise_get_in_buf(void) { return g_in_buf; }
WASM_EXPORT uint32_t noise_get_in_cap(void) { return NOISE_DATA_CAP; }
WASM_EXPORT uint8_t *noise_get_out_buf(void) { return g_out_buf; }
WASM_EXPORT uint32_t noise_get_out_cap(void) { return NOISE_DATA_CAP + NOISE_TAG_LEN; }
WASM_EXPORT uint8_t *noise_get_ad_buf(void) { return g_ad_buf; }
WASM_EXPORT uint32_t noise_get_ad_cap(void) { return NOISE_AD_CAP; }
WASM_EXPORT uint8_t *noise_get_key_buf(void) { return g_key_buf; }
WASM_EXPORT uint32_t noise_get_key_cap(void) { return NOISE_KEY_CAP; }
WASM_EXPORT uint8_t *noise_get_nonce_buf(void) { return g_nonce_buf; }
WASM_EXPORT uint8_t *noise_get_tag_buf(void) { return g_tag_buf; }

/* ---- Exported primitive APIs ---- */

WASM_EXPORT int32_t noise_sha256(const uint8_t *in_ptr, uint32_t in_len, uint8_t *out_ptr) {
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    sha256_hash(in_ptr, (size_t)in_len, out_ptr);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_hmac_sha256(
    const uint8_t *key_ptr, uint32_t key_len,
    const uint8_t *data_ptr, uint32_t data_len,
    uint8_t *out_ptr
) {
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    hmac_sha256_compute(key_ptr, (size_t)key_len, data_ptr, (size_t)data_len, out_ptr);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_hkdf2(
    const uint8_t *ck_ptr, uint32_t ck_len,
    const uint8_t *ikm_ptr, uint32_t ikm_len,
    uint8_t *out1_ptr, uint8_t *out2_ptr
) {
    return noise_hkdf_compute(ck_ptr, (size_t)ck_len, ikm_ptr, (size_t)ikm_len, 2u, out1_ptr, out2_ptr, NULL);
}

WASM_EXPORT int32_t noise_hkdf3(
    const uint8_t *ck_ptr, uint32_t ck_len,
    const uint8_t *ikm_ptr, uint32_t ikm_len,
    uint8_t *out1_ptr, uint8_t *out2_ptr, uint8_t *out3_ptr
) {
    return noise_hkdf_compute(ck_ptr, (size_t)ck_len, ikm_ptr, (size_t)ikm_len, 3u, out1_ptr, out2_ptr, out3_ptr);
}

WASM_EXPORT int32_t noise_chacha20_poly1305_encrypt(
    const uint8_t *key_ptr,
    const uint8_t *nonce_ptr,
    const uint8_t *ad_ptr, uint32_t ad_len,
    const uint8_t *pt_ptr, uint32_t pt_len,
    uint8_t *ct_ptr,
    uint8_t *tag_ptr
) {
    if (key_ptr == NULL || nonce_ptr == NULL || ct_ptr == NULL || tag_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    aead_encrypt_raw(key_ptr, nonce_ptr, ad_ptr, (size_t)ad_len, pt_ptr, (size_t)pt_len, ct_ptr, tag_ptr);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_chacha20_poly1305_decrypt(
    const uint8_t *key_ptr,
    const uint8_t *nonce_ptr,
    const uint8_t *ad_ptr, uint32_t ad_len,
    const uint8_t *ct_ptr, uint32_t ct_len,
    const uint8_t *tag_ptr,
    uint8_t *pt_ptr
) {
    if (key_ptr == NULL || nonce_ptr == NULL || ct_ptr == NULL || tag_ptr == NULL || pt_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    return aead_decrypt_raw(key_ptr, nonce_ptr, ad_ptr, (size_t)ad_len, ct_ptr, (size_t)ct_len, tag_ptr, pt_ptr);
}

/* ---- Exported CipherState API ---- */

WASM_EXPORT int32_t noise_cs_reset(uint32_t cs_id) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    cs_initialize_key(&g_cs_pool[cs_id], NULL);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_cs_init_key(uint32_t cs_id, const uint8_t *key_ptr, uint32_t has_key) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (has_key && key_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    cs_initialize_key(&g_cs_pool[cs_id], has_key ? key_ptr : NULL);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_cs_has_key(uint32_t cs_id) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    return cs_has_key(&g_cs_pool[cs_id]);
}

WASM_EXPORT int32_t noise_cs_set_nonce(uint32_t cs_id, uint32_t n_lo, uint32_t n_hi) {
    uint64_t n;
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    n = ((uint64_t)n_hi << 32) | (uint64_t)n_lo;
    cs_set_nonce(&g_cs_pool[cs_id], n);
    return NOISE_OK;
}

WASM_EXPORT uint32_t noise_cs_get_nonce_lo(uint32_t cs_id) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return 0u;
    }
    return (uint32_t)(g_cs_pool[cs_id].n & 0xffffffffu);
}

WASM_EXPORT uint32_t noise_cs_get_nonce_hi(uint32_t cs_id) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return 0u;
    }
    return (uint32_t)(g_cs_pool[cs_id].n >> 32);
}

WASM_EXPORT int32_t noise_cs_get_key(uint32_t cs_id, uint8_t *out_ptr) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    if (!g_cs_pool[cs_id].has_key) {
        return NOISE_ERR_NO_KEY;
    }
    noise_memcpy(out_ptr, g_cs_pool[cs_id].k, NOISE_KEY_LEN);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_cs_encrypt_with_ad(
    uint32_t cs_id,
    const uint8_t *ad_ptr, uint32_t ad_len,
    const uint8_t *pt_ptr, uint32_t pt_len,
    uint8_t *out_ptr, uint32_t out_cap
) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    return cs_encrypt_with_ad(
        &g_cs_pool[cs_id],
        ad_ptr, (size_t)ad_len,
        pt_ptr, (size_t)pt_len,
        out_ptr, (size_t)out_cap
    );
}

WASM_EXPORT int32_t noise_cs_decrypt_with_ad(
    uint32_t cs_id,
    const uint8_t *ad_ptr, uint32_t ad_len,
    const uint8_t *ct_ptr, uint32_t ct_len,
    uint8_t *out_ptr, uint32_t out_cap
) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    return cs_decrypt_with_ad(
        &g_cs_pool[cs_id],
        ad_ptr, (size_t)ad_len,
        ct_ptr, (size_t)ct_len,
        out_ptr, (size_t)out_cap
    );
}

WASM_EXPORT int32_t noise_cs_rekey(uint32_t cs_id) {
    if (cs_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    return cs_rekey(&g_cs_pool[cs_id]);
}

/* ---- Exported SymmetricState API ---- */

WASM_EXPORT int32_t noise_ss_init_symmetric(
    uint32_t ss_id,
    const uint8_t *protocol_name_ptr,
    uint32_t protocol_name_len
) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    ss_initialize_symmetric(&g_ss_pool[ss_id], protocol_name_ptr, (size_t)protocol_name_len);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_ss_mix_key(
    uint32_t ss_id,
    const uint8_t *ikm_ptr,
    uint32_t ikm_len
) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    ss_mix_key(&g_ss_pool[ss_id], ikm_ptr, (size_t)ikm_len);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_ss_mix_hash(
    uint32_t ss_id,
    const uint8_t *data_ptr,
    uint32_t data_len
) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    ss_mix_hash(&g_ss_pool[ss_id], data_ptr, (size_t)data_len);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_ss_mix_key_and_hash(
    uint32_t ss_id,
    const uint8_t *ikm_ptr,
    uint32_t ikm_len
) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    ss_mix_key_and_hash(&g_ss_pool[ss_id], ikm_ptr, (size_t)ikm_len);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_ss_get_handshake_hash(uint32_t ss_id, uint8_t *out_ptr) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    noise_memcpy(out_ptr, g_ss_pool[ss_id].h, NOISE_HASH_LEN);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_ss_get_chaining_key(uint32_t ss_id, uint8_t *out_ptr) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    noise_memcpy(out_ptr, g_ss_pool[ss_id].ck, NOISE_HASH_LEN);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_ss_has_key(uint32_t ss_id) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    return cs_has_key(&g_ss_pool[ss_id].cs);
}

WASM_EXPORT int32_t noise_ss_encrypt_and_hash(
    uint32_t ss_id,
    const uint8_t *pt_ptr, uint32_t pt_len,
    uint8_t *out_ptr, uint32_t out_cap
) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    return ss_encrypt_and_hash(
        &g_ss_pool[ss_id],
        pt_ptr, (size_t)pt_len,
        out_ptr, (size_t)out_cap
    );
}

WASM_EXPORT int32_t noise_ss_decrypt_and_hash(
    uint32_t ss_id,
    const uint8_t *ct_ptr, uint32_t ct_len,
    uint8_t *out_ptr, uint32_t out_cap
) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    if (out_ptr == NULL) {
        return NOISE_ERR_INVALID;
    }
    return ss_decrypt_and_hash(
        &g_ss_pool[ss_id],
        ct_ptr, (size_t)ct_len,
        out_ptr, (size_t)out_cap
    );
}

WASM_EXPORT int32_t noise_ss_split(uint32_t ss_id, uint32_t out_cs1_id, uint32_t out_cs2_id) {
    if (ss_id >= NOISE_MAX_SS_SLOTS ||
        out_cs1_id >= NOISE_MAX_CS_SLOTS ||
        out_cs2_id >= NOISE_MAX_CS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    ss_split(&g_ss_pool[ss_id], &g_cs_pool[out_cs1_id], &g_cs_pool[out_cs2_id]);
    return NOISE_OK;
}

WASM_EXPORT int32_t noise_ss_set_nonce(uint32_t ss_id, uint32_t n_lo, uint32_t n_hi) {
    if (ss_id >= NOISE_MAX_SS_SLOTS) {
        return NOISE_ERR_BAD_HANDLE;
    }
    cs_set_nonce(&g_ss_pool[ss_id].cs, ((uint64_t)n_hi << 32) | (uint64_t)n_lo);
    return NOISE_OK;
}
