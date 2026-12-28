/*
 * Standalone freestanding wasm32 NIST P-256 (secp256r1) cryptography core.
 *
 * Backing libraries:
 *   - bcrypt.dll   (ECDSA_P256 / ECDH_P256 primitives)
 *   - schannel.dll (TLS 1.3 secp256r1 key share and certificate signatures)
 *   - webauthn.dll (ES256 COSE / FIDO2 assertions)
 *   - JWT ES256    (JWS signing and verification)
 *
 * Specifications:
 *   - FIPS 180-4: SHA-256 (streaming and one-shot)
 *   - RFC 2104:   HMAC-SHA256
 *   - RFC 6979:   Deterministic ECDSA nonce generation
 *   - FIPS 186-4: Digital Signature Standard (P-256 / Solinas reduction)
 *   - SEC 1 v2.0: Elliptic Curve point compression and ECDSA
 *   - SEC 2 v2.0: secp256r1 domain parameters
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

/* ---- Constants and sizes ---- */

#define P256_VERSION          0x00010000u

#define P256_SCALAR_LEN       32u
#define P256_COORD_LEN        32u
#define P256_COMPRESSED_LEN   33u
#define P256_UNCOMPRESSED_LEN 65u
#define P256_SIG_RAW_LEN      64u
#define P256_SIG_DER_MAX      72u
#define SHA256_DIGEST_LEN     32u
#define SHA256_BLOCK_LEN      64u
#define P256_MSG_CAP          65536u

/* ---- Status codes ---- */

#define P256_OK                0
#define P256_ERR_INVALID      -1
#define P256_ERR_BAD_SIG      -2
#define P256_ERR_BAD_PUB      -3
#define P256_ERR_BAD_SCALAR   -4
#define P256_ERR_INFINITY     -5
#define P256_ERR_TOO_LONG     -6
#define P256_ERR_BAD_LEN      -7
#define P256_ERR_DER          -8
#define P256_ERR_NONCE        -9

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

static BYTE g_msg_buf[P256_MSG_CAP];
static BYTE g_priv_buf[P256_SCALAR_LEN];
static BYTE g_pub_buf[P256_UNCOMPRESSED_LEN];
static BYTE g_peer_buf[P256_UNCOMPRESSED_LEN];
static BYTE g_sig_buf[P256_SIG_RAW_LEN];
static BYTE g_der_buf[P256_SIG_DER_MAX];
static BYTE g_nonce_buf[P256_SCALAR_LEN];
static BYTE g_hash_buf[SHA256_DIGEST_LEN];
static BYTE g_shared_buf[P256_COORD_LEN];

/* ---- Memory and constant-time helpers (no libc imports) ---- */

INTERNAL void p256_copy(BYTE *dst, const BYTE *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL void p256_zero(BYTE *dst, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

INTERNAL void p256_fill(BYTE *dst, BYTE val, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = val;
    }
}

INTERNAL int p256_ct_eq(const BYTE *a, const BYTE *b, size_t n) {
    BYTE diff = 0;
    size_t i;
    for (i = 0; i < n; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0 ? 1 : 0;
}

INTERNAL DWORD p256_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL DWORD p256_load_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void p256_store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)(v >> 16);
    p[2] = (BYTE)(v >> 8);
    p[3] = (BYTE)v;
}

/* ---- SHA-256 (FIPS 180-4) ---- */

typedef struct {
    DWORD  state[8];
    QWORD  count;
    BYTE   buf[SHA256_BLOCK_LEN];
    size_t buf_len;
} sha256_ctx_t;

static sha256_ctx_t g_sha256_ctx;
static sha256_ctx_t g_sha256_tmp;
static sha256_ctx_t g_hmac_ctx;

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

INTERNAL void sha256_compress(sha256_ctx_t *ctx, const BYTE block[64]) {
    DWORD w[64];
    DWORD a, b, c, d, e, f, g, h;
    size_t i;

    for (i = 0; i < 16; i++) {
        w[i] = p256_load_be32(block + i * 4);
    }
    for (i = 16; i < 64; i++) {
        DWORD s0 = p256_rotr32(w[i - 15], 7u) ^ p256_rotr32(w[i - 15], 18u) ^ (w[i - 15] >> 3);
        DWORD s1 = p256_rotr32(w[i - 2], 17u) ^ p256_rotr32(w[i - 2], 19u) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];
    f = ctx->state[5];
    g = ctx->state[6];
    h = ctx->state[7];

    for (i = 0; i < 64; i++) {
        DWORD S1 = p256_rotr32(e, 6u) ^ p256_rotr32(e, 11u) ^ p256_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD t1 = h + S1 + ch + SHA256_K[i] + w[i];
        DWORD S0 = p256_rotr32(a, 2u) ^ p256_rotr32(a, 13u) ^ p256_rotr32(a, 22u);
        DWORD maj = (a & b) ^ (a & c) ^ (b & c);
        DWORD t2 = S0 + maj;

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

INTERNAL void sha256_init_ctx(sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->count = 0;
    ctx->buf_len = 0;
}

INTERNAL void sha256_update_ctx(sha256_ctx_t *ctx, const BYTE *data, size_t len) {
    size_t i;
    if (!data || len == 0) {
        return;
    }
    ctx->count += (QWORD)len;
    i = 0;
    if (ctx->buf_len > 0) {
        size_t take = SHA256_BLOCK_LEN - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        p256_copy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        i += take;
        if (ctx->buf_len == SHA256_BLOCK_LEN) {
            sha256_compress(ctx, ctx->buf);
            ctx->buf_len = 0;
        }
    }
    while (i + SHA256_BLOCK_LEN <= len) {
        sha256_compress(ctx, data + i);
        i += SHA256_BLOCK_LEN;
    }
    if (i < len) {
        size_t rem = len - i;
        p256_copy(ctx->buf, data + i, rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void sha256_final_ctx(sha256_ctx_t *ctx, BYTE out[SHA256_DIGEST_LEN]) {
    QWORD bit_len = ctx->count * 8u;
    size_t i;

    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < SHA256_BLOCK_LEN) {
            ctx->buf[ctx->buf_len++] = 0;
        }
        sha256_compress(ctx, ctx->buf);
        ctx->buf_len = 0;
    }
    while (ctx->buf_len < 56u) {
        ctx->buf[ctx->buf_len++] = 0;
    }
    p256_store_be32(ctx->buf + 56, (DWORD)(bit_len >> 32));
    p256_store_be32(ctx->buf + 60, (DWORD)(bit_len));
    sha256_compress(ctx, ctx->buf);

    for (i = 0; i < 8; i++) {
        p256_store_be32(out + i * 4, ctx->state[i]);
    }
    p256_zero((BYTE *)ctx, sizeof(*ctx));
}

INTERNAL void sha256_oneshot(const BYTE *data, size_t len, BYTE out[SHA256_DIGEST_LEN]) {
    sha256_init_ctx(&g_sha256_tmp);
    sha256_update_ctx(&g_sha256_tmp, data, len);
    sha256_final_ctx(&g_sha256_tmp, out);
}

/* ---- HMAC-SHA256 (for RFC 6979 deterministic ECDSA nonce) ---- */

static BYTE g_hmac_ipad[SHA256_BLOCK_LEN];
static BYTE g_hmac_opad[SHA256_BLOCK_LEN];
static BYTE g_hmac_inner[SHA256_DIGEST_LEN];

INTERNAL void hmac_sha256_init_key(const BYTE *key, size_t key_len) {
    BYTE kblock[SHA256_BLOCK_LEN];
    size_t i;
    p256_zero(kblock, sizeof(kblock));
    if (key_len > SHA256_BLOCK_LEN) {
        sha256_oneshot(key, key_len, kblock);
    } else if (key_len > 0) {
        p256_copy(kblock, key, key_len);
    }
    for (i = 0; i < SHA256_BLOCK_LEN; i++) {
        g_hmac_ipad[i] = (BYTE)(kblock[i] ^ 0x36u);
        g_hmac_opad[i] = (BYTE)(kblock[i] ^ 0x5cu);
    }
    sha256_init_ctx(&g_hmac_ctx);
    sha256_update_ctx(&g_hmac_ctx, g_hmac_ipad, SHA256_BLOCK_LEN);
    p256_zero(kblock, sizeof(kblock));
}

INTERNAL void hmac_sha256_update(const BYTE *data, size_t len) {
    sha256_update_ctx(&g_hmac_ctx, data, len);
}

INTERNAL void hmac_sha256_final(BYTE out[SHA256_DIGEST_LEN]) {
    sha256_final_ctx(&g_hmac_ctx, g_hmac_inner);
    sha256_init_ctx(&g_hmac_ctx);
    sha256_update_ctx(&g_hmac_ctx, g_hmac_opad, SHA256_BLOCK_LEN);
    sha256_update_ctx(&g_hmac_ctx, g_hmac_inner, SHA256_DIGEST_LEN);
    sha256_final_ctx(&g_hmac_ctx, out);
    p256_zero(g_hmac_inner, sizeof(g_hmac_inner));
}

/* ---- 256-bit unsigned integer arithmetic (8 x uint32_t little-endian) ---- */

typedef struct {
    DWORD v[8];
} u256_t;

/* NIST P-256 prime p = 2^256 - 2^224 + 2^192 + 2^96 - 1 */
static const u256_t P256_P = {{
    0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u,
    0x00000000u, 0x00000000u, 0x00000001u, 0xFFFFFFFFu
}};

/* Group order n = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551 */
static const u256_t P256_N = {{
    0xFC632551u, 0xF3B9CAC2u, 0xA7179E84u, 0xBCE6FAADu,
    0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u, 0xFFFFFFFFu
}};

/* Curve parameter b = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B */
static const u256_t P256_B = {{
    0x27D2604Bu, 0x3BCE3C3Eu, 0xCC53B0F6u, 0x651D06B0u,
    0x769886BCu, 0xB3EBBD55u, 0xAA3A93E7u, 0x5AC635D8u
}};

/* Base point Gx = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296 */
static const u256_t P256_GX = {{
    0xD898C296u, 0xF4A13945u, 0x2DEB33A0u, 0x77037D81u,
    0x63A440F2u, 0xF8BCE6E5u, 0xE12C4247u, 0x6B17D1F2u
}};

/* Base point Gy = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5 */
static const u256_t P256_GY = {{
    0x37BF51F5u, 0xCBB64068u, 0x6B315ECEu, 0x2BCE3357u,
    0x7C0F9E16u, 0x8EE7EB4Au, 0xFE1A7F9Bu, 0x4FE342E2u
}};

/* p - 2 (for modular inverse mod p via Fermat) */
static const u256_t P256_P_MINUS_2 = {{
    0xFFFFFFFDu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u,
    0x00000000u, 0x00000000u, 0x00000001u, 0xFFFFFFFFu
}};

/* (p + 1) / 4 (for modular square root mod p, since p == 3 mod 4) */
static const u256_t P256_P_PLUS_1_DIV_4 = {{
    0x00000000u, 0x00000000u, 0x40000000u, 0x00000000u,
    0x00000000u, 0x40000000u, 0xC0000000u, 0x3FFFFFFFu
}};

/* n - 2 (for modular inverse mod n via Fermat) */
static const u256_t P256_N_MINUS_2 = {{
    0xFC63254Fu, 0xF3B9CAC2u, 0xA7179E84u, 0xBCE6FAADu,
    0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u, 0xFFFFFFFFu
}};

/* n / 2 (for low-S normalization) */
static const u256_t P256_N_HALF = {{
    0x7E3192A8u, 0xF9DCE561u, 0xD38BCF42u, 0xDE737D56u,
    0xFFFFFFFFu, 0x7FFFFFFFu, 0x80000000u, 0x7FFFFFFFu
}};

INTERNAL void u256_set_zero(u256_t *r) {
    size_t i;
    for (i = 0; i < 8; i++) {
        r->v[i] = 0;
    }
}

INTERNAL void u256_set_one(u256_t *r) {
    size_t i;
    r->v[0] = 1u;
    for (i = 1; i < 8; i++) {
        r->v[i] = 0;
    }
}

INTERNAL void u256_copy(u256_t *dst, const u256_t *src) {
    size_t i;
    for (i = 0; i < 8; i++) {
        dst->v[i] = src->v[i];
    }
}

INTERNAL void u256_from_be(u256_t *out, const BYTE in[32]) {
    size_t i;
    for (i = 0; i < 8; i++) {
        out->v[7 - i] = p256_load_be32(in + i * 4);
    }
}

INTERNAL void u256_to_be(BYTE out[32], const u256_t *a) {
    size_t i;
    for (i = 0; i < 8; i++) {
        p256_store_be32(out + i * 4, a->v[7 - i]);
    }
}

INTERNAL int u256_is_zero(const u256_t *a) {
    DWORD acc = 0;
    size_t i;
    for (i = 0; i < 8; i++) {
        acc |= a->v[i];
    }
    return acc == 0 ? 1 : 0;
}

INTERNAL int u256_eq(const u256_t *a, const u256_t *b) {
    DWORD diff = 0;
    size_t i;
    for (i = 0; i < 8; i++) {
        diff |= (a->v[i] ^ b->v[i]);
    }
    return diff == 0 ? 1 : 0;
}

INTERNAL int u256_cmp(const u256_t *a, const u256_t *b) {
    int i;
    for (i = 7; i >= 0; i--) {
        if (a->v[i] > b->v[i]) {
            return 1;
        }
        if (a->v[i] < b->v[i]) {
            return -1;
        }
    }
    return 0;
}

INTERNAL DWORD u256_get_bit(const u256_t *a, DWORD bit) {
    return (a->v[bit >> 5] >> (bit & 31u)) & 1u;
}

INTERNAL DWORD u256_add(u256_t *r, const u256_t *a, const u256_t *b) {
    QWORD carry = 0;
    size_t i;
    for (i = 0; i < 8; i++) {
        QWORD sum = (QWORD)a->v[i] + (QWORD)b->v[i] + carry;
        r->v[i] = (DWORD)sum;
        carry = sum >> 32;
    }
    return (DWORD)carry;
}

INTERNAL DWORD u256_sub(u256_t *r, const u256_t *a, const u256_t *b) {
    QWORD borrow = 0;
    size_t i;
    for (i = 0; i < 8; i++) {
        QWORD av = (QWORD)a->v[i];
        QWORD bv = (QWORD)b->v[i] + borrow;
        r->v[i] = (DWORD)(av - bv);
        borrow = av < bv ? 1u : 0u;
    }
    return (DWORD)borrow;
}

INTERNAL void u256_cselect(u256_t *r, const u256_t *a, const u256_t *b, DWORD cond) {
    DWORD mask = 0u - (cond & 1u);
    size_t i;
    for (i = 0; i < 8; i++) {
        r->v[i] = (a->v[i] & ~mask) | (b->v[i] & mask);
    }
}

INTERNAL void u256_mul_full(DWORD out[16], const u256_t *a, const u256_t *b) {
    size_t i, j;
    for (i = 0; i < 16; i++) {
        out[i] = 0;
    }
    for (i = 0; i < 8; i++) {
        QWORD carry = 0;
        QWORD ai = (QWORD)a->v[i];
        for (j = 0; j < 8; j++) {
            QWORD prod = ai * (QWORD)b->v[j] + (QWORD)out[i + j] + carry;
            out[i + j] = (DWORD)prod;
            carry = prod >> 32;
        }
        out[i + 8] = (DWORD)carry;
    }
}

/* ---- Field arithmetic mod p (Solinas reduction per FIPS 186-4 D.2.3) ---- */

INTERNAL void fp_add(u256_t *r, const u256_t *a, const u256_t *b) {
    u256_t tmp;
    DWORD carry = u256_add(r, a, b);
    DWORD borrow = u256_sub(&tmp, r, &P256_P);
    DWORD use_sub = carry | (borrow ^ 1u);
    u256_cselect(r, r, &tmp, use_sub);
}

INTERNAL void fp_sub(u256_t *r, const u256_t *a, const u256_t *b) {
    u256_t tmp;
    DWORD borrow = u256_sub(r, a, b);
    u256_add(&tmp, r, &P256_P);
    u256_cselect(r, r, &tmp, borrow);
}

INTERNAL void fp_neg(u256_t *r, const u256_t *a) {
    if (u256_is_zero(a)) {
        u256_set_zero(r);
    } else {
        u256_sub(r, &P256_P, a);
    }
}

INTERNAL void fp_halve(u256_t *r, const u256_t *a) {
    DWORD odd = a->v[0] & 1u;
    u256_t tmp;
    DWORD carry = 0;
    size_t i;

    u256_copy(&tmp, a);
    if (odd) {
        carry = u256_add(&tmp, &tmp, &P256_P);
    }
    for (i = 0; i < 7; i++) {
        r->v[i] = (tmp.v[i] >> 1) | (tmp.v[i + 1] << 31);
    }
    r->v[7] = (tmp.v[7] >> 1) | (carry << 31);
}

/*
 * Fast NIST P-256 reduction of 512-bit integer c[0..15] mod p.
 * Uses the signed 9-term Solinas formula from FIPS 186-4 D.2.3:
 *   r = s1 + 2*s2 + 2*s3 + s4 + s5 - d1 - d2 - d3 - d4 (mod p)
 */
INTERNAL void fp_reduce(u256_t *r, const DWORD c[16]) {
    int64_t carry = 0;
    int64_t t;
    u256_t tmp;

    /* Limb 0: c0 + c8 + c9 - c11 - c12 - c13 - c14 */
    t = carry + (int64_t)c[0] + (int64_t)c[8] + (int64_t)c[9]
        - (int64_t)c[11] - (int64_t)c[12] - (int64_t)c[13] - (int64_t)c[14];
    r->v[0] = (DWORD)t;
    carry = t >> 32;

    /* Limb 1: c1 + c9 + c10 - c12 - c13 - c14 - c15 */
    t = carry + (int64_t)c[1] + (int64_t)c[9] + (int64_t)c[10]
        - (int64_t)c[12] - (int64_t)c[13] - (int64_t)c[14] - (int64_t)c[15];
    r->v[1] = (DWORD)t;
    carry = t >> 32;

    /* Limb 2: c2 + c10 + c11 - c13 - c14 - c15 */
    t = carry + (int64_t)c[2] + (int64_t)c[10] + (int64_t)c[11]
        - (int64_t)c[13] - (int64_t)c[14] - (int64_t)c[15];
    r->v[2] = (DWORD)t;
    carry = t >> 32;

    /* Limb 3: c3 - c8 - c9 + 2*c11 + 2*c12 + c13 - c15 */
    t = carry + (int64_t)c[3] - (int64_t)c[8] - (int64_t)c[9]
        + 2 * (int64_t)c[11] + 2 * (int64_t)c[12] + (int64_t)c[13] - (int64_t)c[15];
    r->v[3] = (DWORD)t;
    carry = t >> 32;

    /* Limb 4: c4 - c9 - c10 + 2*c12 + 2*c13 + c14 */
    t = carry + (int64_t)c[4] - (int64_t)c[9] - (int64_t)c[10]
        + 2 * (int64_t)c[12] + 2 * (int64_t)c[13] + (int64_t)c[14];
    r->v[4] = (DWORD)t;
    carry = t >> 32;

    /* Limb 5: c5 - c10 - c11 + 2*c13 + 2*c14 + c15 */
    t = carry + (int64_t)c[5] - (int64_t)c[10] - (int64_t)c[11]
        + 2 * (int64_t)c[13] + 2 * (int64_t)c[14] + (int64_t)c[15];
    r->v[5] = (DWORD)t;
    carry = t >> 32;

    /* Limb 6: c6 - c8 - c9 + c13 + 3*c14 + 2*c15 */
    t = carry + (int64_t)c[6] - (int64_t)c[8] - (int64_t)c[9]
        + (int64_t)c[13] + 3 * (int64_t)c[14] + 2 * (int64_t)c[15];
    r->v[6] = (DWORD)t;
    carry = t >> 32;

    /* Limb 7: c7 + c8 - c10 - c11 - c12 - c13 + 3*c15 */
    t = carry + (int64_t)c[7] + (int64_t)c[8] - (int64_t)c[10]
        - (int64_t)c[11] - (int64_t)c[12] - (int64_t)c[13] + 3 * (int64_t)c[15];
    r->v[7] = (DWORD)t;
    carry = t >> 32;

    /* Fold signed carry in [-4, 6] into [0, p - 1]. */
    while (carry > 0) {
        DWORD borrow = u256_sub(r, r, &P256_P);
        carry -= (int64_t)borrow;
    }
    while (carry < 0) {
        DWORD c_add = u256_add(r, r, &P256_P);
        carry += (int64_t)c_add;
    }
    {
        DWORD borrow = u256_sub(&tmp, r, &P256_P);
        u256_cselect(r, r, &tmp, borrow ^ 1u);
    }
}

INTERNAL void fp_mul(u256_t *r, const u256_t *a, const u256_t *b) {
    DWORD prod[16];
    u256_mul_full(prod, a, b);
    fp_reduce(r, prod);
}

INTERNAL void fp_sqr(u256_t *r, const u256_t *a) {
    DWORD prod[16];
    u256_mul_full(prod, a, a);
    fp_reduce(r, prod);
}

INTERNAL void fp_pow(u256_t *r, const u256_t *base, const u256_t *exp) {
    u256_t res, b;
    int i;
    u256_set_one(&res);
    u256_copy(&b, base);
    for (i = 255; i >= 0; i--) {
        fp_sqr(&res, &res);
        if (u256_get_bit(exp, (DWORD)i)) {
            fp_mul(&res, &res, &b);
        }
    }
    u256_copy(r, &res);
}

INTERNAL void fp_inv(u256_t *r, const u256_t *a) {
    fp_pow(r, a, &P256_P_MINUS_2);
}

INTERNAL void fp_sqrt(u256_t *r, const u256_t *a) {
    fp_pow(r, a, &P256_P_PLUS_1_DIV_4);
}

/* ---- Scalar arithmetic mod n (group order) ---- */

INTERNAL void fn_reduce_512(u256_t *r, const DWORD prod[16]) {
    u256_t cur, tmp;
    int i;
    u256_set_zero(&cur);

    for (i = 511; i >= 0; i--) {
        DWORD in_bit = (prod[i >> 5] >> (i & 31)) & 1u;
        DWORD msb = cur.v[7] >> 31;
        DWORD c = in_bit;
        size_t j;
        for (j = 0; j < 8; j++) {
            DWORD next = cur.v[j] >> 31;
            cur.v[j] = (cur.v[j] << 1) | c;
            c = next;
        }
        if (msb) {
            u256_sub(&cur, &cur, &P256_N);
        } else {
            DWORD borrow = u256_sub(&tmp, &cur, &P256_N);
            u256_cselect(&cur, &cur, &tmp, borrow ^ 1u);
        }
    }
    u256_copy(r, &cur);
}

INTERNAL void fn_reduce_256(u256_t *r, const u256_t *a) {
    u256_t tmp;
    DWORD borrow;
    u256_copy(r, a);
    borrow = u256_sub(&tmp, r, &P256_N);
    u256_cselect(r, r, &tmp, borrow ^ 1u);
}

INTERNAL void fn_add(u256_t *r, const u256_t *a, const u256_t *b) {
    u256_t tmp;
    DWORD carry = u256_add(r, a, b);
    DWORD borrow = u256_sub(&tmp, r, &P256_N);
    DWORD use_sub = carry | (borrow ^ 1u);
    u256_cselect(r, r, &tmp, use_sub);
}

INTERNAL void fn_sub(u256_t *r, const u256_t *a, const u256_t *b) {
    u256_t tmp;
    DWORD borrow = u256_sub(r, a, b);
    u256_add(&tmp, r, &P256_N);
    u256_cselect(r, r, &tmp, borrow);
}

INTERNAL void fn_mul(u256_t *r, const u256_t *a, const u256_t *b) {
    DWORD prod[16];
    u256_mul_full(prod, a, b);
    fn_reduce_512(r, prod);
}

INTERNAL void fn_sqr(u256_t *r, const u256_t *a) {
    fn_mul(r, a, a);
}

INTERNAL void fn_inv(u256_t *r, const u256_t *a) {
    u256_t res, b;
    int i;
    u256_set_one(&res);
    u256_copy(&b, a);
    for (i = 255; i >= 0; i--) {
        fn_sqr(&res, &res);
        if (u256_get_bit(&P256_N_MINUS_2, (DWORD)i)) {
            fn_mul(&res, &res, &b);
        }
    }
    u256_copy(r, &res);
}

INTERNAL int scalar_is_valid(const u256_t *s) {
    if (u256_is_zero(s)) {
        return 0;
    }
    if (u256_cmp(s, &P256_N) >= 0) {
        return 0;
    }
    return 1;
}

/* ---- Jacobian projective point arithmetic (a = -3) ---- */

typedef struct {
    u256_t x;
    u256_t y;
} aff_t;

typedef struct {
    u256_t x;
    u256_t y;
    u256_t z;
} jac_t;

INTERNAL void jac_set_inf(jac_t *p) {
    u256_set_zero(&p->x);
    u256_set_one(&p->y);
    u256_set_zero(&p->z);
}

INTERNAL int jac_is_inf(const jac_t *p) {
    return u256_is_zero(&p->z);
}

INTERNAL void jac_from_aff(jac_t *r, const aff_t *p) {
    u256_copy(&r->x, &p->x);
    u256_copy(&r->y, &p->y);
    u256_set_one(&r->z);
}

INTERNAL int jac_to_aff(aff_t *out, const jac_t *p) {
    u256_t zinv, zinv2, zinv3;
    if (jac_is_inf(p)) {
        return P256_ERR_INFINITY;
    }
    fp_inv(&zinv, &p->z);
    fp_sqr(&zinv2, &zinv);
    fp_mul(&zinv3, &zinv2, &zinv);
    fp_mul(&out->x, &p->x, &zinv2);
    fp_mul(&out->y, &p->y, &zinv3);
    return P256_OK;
}

INTERNAL int point_is_on_curve(const u256_t *x, const u256_t *y) {
    u256_t lhs, rhs, t;
    if (u256_cmp(x, &P256_P) >= 0 || u256_cmp(y, &P256_P) >= 0) {
        return 0;
    }
    /* lhs = y^2 mod p */
    fp_sqr(&lhs, y);
    /* rhs = x^3 - 3x + b mod p */
    fp_sqr(&rhs, x);
    fp_mul(&rhs, &rhs, x);
    fp_add(&t, x, x);
    fp_add(&t, &t, x);
    fp_sub(&rhs, &rhs, &t);
    fp_add(&rhs, &rhs, &P256_B);
    return u256_eq(&lhs, &rhs);
}

INTERNAL void jac_double(jac_t *r, const jac_t *p) {
    u256_t t1, t2, t3, x3, y3, z3;

    if (jac_is_inf(p) || u256_is_zero(&p->y)) {
        jac_set_inf(r);
        return;
    }

    /* a = -3 shortcut: M = 3*(X - Z^2)*(X + Z^2) */
    fp_sqr(&t1, &p->z);         /* Z^2 */
    fp_sub(&t2, &p->x, &t1);    /* X - Z^2 */
    fp_add(&t1, &p->x, &t1);    /* X + Z^2 */
    fp_mul(&t2, &t2, &t1);      /* X^2 - Z^4 */
    fp_add(&t1, &t2, &t2);      /* 2*(X^2 - Z^4) */
    fp_add(&t2, &t1, &t2);      /* M = 3*(X^2 - Z^4) */

    fp_add(&y3, &p->y, &p->y);  /* 2*Y */
    fp_mul(&z3, &y3, &p->z);    /* Z3 = 2*Y*Z */
    fp_sqr(&y3, &y3);           /* 4*Y^2 */
    fp_mul(&t3, &y3, &p->x);    /* S = 4*X*Y^2 */
    fp_sqr(&y3, &y3);           /* 16*Y^4 */
    fp_halve(&y3, &y3);         /* 8*Y^4 */

    fp_sqr(&x3, &t2);           /* M^2 */
    fp_add(&t1, &t3, &t3);      /* 2*S */
    fp_sub(&x3, &x3, &t1);      /* X3 = M^2 - 2*S */

    fp_sub(&t1, &t3, &x3);      /* S - X3 */
    fp_mul(&t1, &t2, &t1);      /* M*(S - X3) */
    fp_sub(&y3, &t1, &y3);      /* Y3 = M*(S - X3) - 8*Y^4 */

    u256_copy(&r->x, &x3);
    u256_copy(&r->y, &y3);
    u256_copy(&r->z, &z3);
}

INTERNAL void jac_copy(jac_t *dst, const jac_t *src) {
    u256_copy(&dst->x, &src->x);
    u256_copy(&dst->y, &src->y);
    u256_copy(&dst->z, &src->z);
}

INTERNAL void jac_add(jac_t *r, const jac_t *p, const jac_t *q) {
    u256_t z1z1, z2z2, u1, u2, s1, s2, h, h2, h3, rr, v;
    u256_t x3, y3, z3, t;

    if (jac_is_inf(p)) {
        jac_copy(r, q);
        return;
    }
    if (jac_is_inf(q)) {
        jac_copy(r, p);
        return;
    }

    fp_sqr(&z1z1, &p->z);
    fp_sqr(&z2z2, &q->z);
    fp_mul(&u1, &p->x, &z2z2);
    fp_mul(&u2, &q->x, &z1z1);

    fp_mul(&t, &q->z, &z2z2);
    fp_mul(&s1, &p->y, &t);

    fp_mul(&t, &p->z, &z1z1);
    fp_mul(&s2, &q->y, &t);

    if (u256_eq(&u1, &u2)) {
        if (u256_eq(&s1, &s2)) {
            jac_double(r, p);
        } else {
            jac_set_inf(r);
        }
        return;
    }

    fp_sub(&h, &u2, &u1);
    fp_sqr(&h2, &h);
    fp_mul(&h3, &h, &h2);
    fp_sub(&rr, &s2, &s1);
    fp_mul(&v, &u1, &h2);

    /* X3 = rr^2 - h^3 - 2*v */
    fp_sqr(&x3, &rr);
    fp_sub(&x3, &x3, &h3);
    fp_add(&t, &v, &v);
    fp_sub(&x3, &x3, &t);

    /* Y3 = rr*(v - X3) - s1*h^3 */
    fp_sub(&t, &v, &x3);
    fp_mul(&y3, &rr, &t);
    fp_mul(&t, &s1, &h3);
    fp_sub(&y3, &y3, &t);

    /* Z3 = Z1*Z2*h */
    fp_mul(&z3, &p->z, &q->z);
    fp_mul(&z3, &z3, &h);

    u256_copy(&r->x, &x3);
    u256_copy(&r->y, &y3);
    u256_copy(&r->z, &z3);
}

/* Montgomery ladder scalar multiplication: r = k * p */
INTERNAL void jac_mul(jac_t *r, const u256_t *k, const aff_t *p) {
    jac_t r0, r1;
    int i;
    jac_set_inf(&r0);
    jac_from_aff(&r1, p);

    for (i = 255; i >= 0; i--) {
        if (u256_get_bit(k, (DWORD)i) == 0u) {
            jac_add(&r1, &r0, &r1);
            jac_double(&r0, &r0);
        } else {
            jac_add(&r0, &r0, &r1);
            jac_double(&r1, &r1);
        }
    }
    jac_copy(r, &r0);
}

INTERNAL void jac_mul_base(jac_t *r, const u256_t *k) {
    aff_t g;
    u256_copy(&g.x, &P256_GX);
    u256_copy(&g.y, &P256_GY);
    jac_mul(r, k, &g);
}

/* ---- SEC 1 point encode / decode ---- */

INTERNAL void aff_encode_uncompressed(BYTE out[P256_UNCOMPRESSED_LEN], const aff_t *p) {
    out[0] = 0x04u;
    u256_to_be(out + 1, &p->x);
    u256_to_be(out + 33, &p->y);
}

INTERNAL void aff_encode_compressed(BYTE out[P256_COMPRESSED_LEN], const aff_t *p) {
    out[0] = (BYTE)(0x02u | (p->y.v[0] & 1u));
    u256_to_be(out + 1, &p->x);
}

INTERNAL int aff_decode(aff_t *out, const BYTE *in, DWORD len) {
    if (!in) {
        return P256_ERR_INVALID;
    }
    if (len == P256_UNCOMPRESSED_LEN && in[0] == 0x04u) {
        u256_from_be(&out->x, in + 1);
        u256_from_be(&out->y, in + 33);
        if (!point_is_on_curve(&out->x, &out->y)) {
            return P256_ERR_BAD_PUB;
        }
        return P256_OK;
    }
    if (len == P256_COMPRESSED_LEN && (in[0] == 0x02u || in[0] == 0x03u)) {
        u256_t rhs, t, y, y2;
        DWORD want_odd = (DWORD)(in[0] & 1u);
        u256_from_be(&out->x, in + 1);
        if (u256_cmp(&out->x, &P256_P) >= 0) {
            return P256_ERR_BAD_PUB;
        }
        /* rhs = x^3 - 3x + b mod p */
        fp_sqr(&rhs, &out->x);
        fp_mul(&rhs, &rhs, &out->x);
        fp_add(&t, &out->x, &out->x);
        fp_add(&t, &t, &out->x);
        fp_sub(&rhs, &rhs, &t);
        fp_add(&rhs, &rhs, &P256_B);

        fp_sqrt(&y, &rhs);
        fp_sqr(&y2, &y);
        if (!u256_eq(&y2, &rhs)) {
            return P256_ERR_BAD_PUB;
        }
        if ((y.v[0] & 1u) != want_odd) {
            fp_neg(&y, &y);
        }
        u256_copy(&out->y, &y);
        return P256_OK;
    }
    return P256_ERR_BAD_LEN;
}

/* ---- RFC 6979 deterministic nonce generation (HMAC-SHA256) ---- */

INTERNAL void rfc6979_generate_k(u256_t *k_out, const BYTE priv_be[32], const BYTE digest_be[32]) {
    BYTE V[32];
    BYTE K[32];
    BYTE h1[32];
    BYTE b0 = 0x00u;
    BYTE b1 = 0x01u;
    u256_t h_int;
    DWORD iter;

    /* Reduce digest mod n into h1 per RFC 6979 bits2octets */
    u256_from_be(&h_int, digest_be);
    fn_reduce_256(&h_int, &h_int);
    u256_to_be(h1, &h_int);

    /* Step b: V = 0x01 * 32 */
    p256_fill(V, 0x01u, 32);
    /* Step c: K = 0x00 * 32 */
    p256_fill(K, 0x00u, 32);

    /* Step d: K = HMAC(K, V || 0x00 || int2octets(x) || bits2octets(h1)) */
    hmac_sha256_init_key(K, 32);
    hmac_sha256_update(V, 32);
    hmac_sha256_update(&b0, 1);
    hmac_sha256_update(priv_be, 32);
    hmac_sha256_update(h1, 32);
    hmac_sha256_final(K);

    /* Step e: V = HMAC(K, V) */
    hmac_sha256_init_key(K, 32);
    hmac_sha256_update(V, 32);
    hmac_sha256_final(V);

    /* Step f: K = HMAC(K, V || 0x01 || int2octets(x) || bits2octets(h1)) */
    hmac_sha256_init_key(K, 32);
    hmac_sha256_update(V, 32);
    hmac_sha256_update(&b1, 1);
    hmac_sha256_update(priv_be, 32);
    hmac_sha256_update(h1, 32);
    hmac_sha256_final(K);

    /* Step g: V = HMAC(K, V) */
    hmac_sha256_init_key(K, 32);
    hmac_sha256_update(V, 32);
    hmac_sha256_final(V);

    /* Step h: Loop until 1 <= k < n */
    for (iter = 0; iter < 1024u; iter++) {
        hmac_sha256_init_key(K, 32);
        hmac_sha256_update(V, 32);
        hmac_sha256_final(V);

        u256_from_be(k_out, V);
        if (scalar_is_valid(k_out)) {
            break;
        }
        hmac_sha256_init_key(K, 32);
        hmac_sha256_update(V, 32);
        hmac_sha256_update(&b0, 1);
        hmac_sha256_final(K);

        hmac_sha256_init_key(K, 32);
        hmac_sha256_update(V, 32);
        hmac_sha256_final(V);
    }

    p256_zero(V, sizeof(V));
    p256_zero(K, sizeof(K));
    p256_zero(h1, sizeof(h1));
}

/* ---- Internal ECDSA sign / verify core ---- */

INTERNAL int ecdsa_sign_internal(
    const u256_t *d,
    const u256_t *z_raw,
    const u256_t *k,
    BYTE sig64[P256_SIG_RAW_LEN]
) {
    jac_t r_jac;
    aff_t r_aff;
    u256_t r, s, z, kinv, tmp;

    if (!scalar_is_valid(d)) {
        return P256_ERR_BAD_SCALAR;
    }
    if (!scalar_is_valid(k)) {
        return P256_ERR_NONCE;
    }

    jac_mul_base(&r_jac, k);
    if (jac_to_aff(&r_aff, &r_jac) != P256_OK) {
        return P256_ERR_NONCE;
    }

    fn_reduce_256(&r, &r_aff.x);
    if (u256_is_zero(&r)) {
        return P256_ERR_NONCE;
    }

    fn_reduce_256(&z, z_raw);
    fn_inv(&kinv, k);
    fn_mul(&tmp, &r, d);
    fn_add(&tmp, &z, &tmp);
    fn_mul(&s, &kinv, &tmp);
    if (u256_is_zero(&s)) {
        return P256_ERR_NONCE;
    }

    u256_to_be(sig64, &r);
    u256_to_be(sig64 + 32, &s);
    return P256_OK;
}

INTERNAL int ecdsa_verify_internal(
    const aff_t *pub,
    const u256_t *z_raw,
    const BYTE sig64[P256_SIG_RAW_LEN]
) {
    u256_t r, s, z, w, u1, u2, x_mod_n;
    jac_t p1, p2, sum;
    aff_t sum_aff;

    u256_from_be(&r, sig64);
    u256_from_be(&s, sig64 + 32);

    if (!scalar_is_valid(&r) || !scalar_is_valid(&s)) {
        return P256_ERR_BAD_SIG;
    }

    fn_reduce_256(&z, z_raw);
    fn_inv(&w, &s);
    fn_mul(&u1, &z, &w);
    fn_mul(&u2, &r, &w);

    jac_mul_base(&p1, &u1);
    jac_mul(&p2, &u2, pub);
    jac_add(&sum, &p1, &p2);

    if (jac_to_aff(&sum_aff, &sum) != P256_OK) {
        return P256_ERR_BAD_SIG;
    }

    fn_reduce_256(&x_mod_n, &sum_aff.x);
    if (!u256_eq(&x_mod_n, &r)) {
        return P256_ERR_BAD_SIG;
    }
    return P256_OK;
}

/* ---- ASN.1 DER signature helpers ---- */

INTERNAL DWORD der_encode_int(BYTE *out, const BYTE in32[32]) {
    size_t start = 0;
    DWORD need_pad;
    DWORD len;
    while (start < 31 && in32[start] == 0) {
        start++;
    }
    need_pad = (in32[start] & 0x80u) ? 1u : 0u;
    len = (DWORD)(32u - start) + need_pad;
    out[0] = 0x02u;
    out[1] = (BYTE)len;
    if (need_pad) {
        out[2] = 0x00u;
        p256_copy(out + 3, in32 + start, 32u - start);
    } else {
        p256_copy(out + 2, in32 + start, 32u - start);
    }
    return 2u + len;
}

INTERNAL int der_decode_int(const BYTE *in, DWORD in_len, DWORD *pos, BYTE out32[32]) {
    DWORD p = *pos;
    DWORD ilen;
    DWORD src_off;
    DWORD copy_len;

    if (p + 2u > in_len || in[p] != 0x02u) {
        return P256_ERR_DER;
    }
    ilen = in[p + 1u];
    p += 2u;
    if (ilen == 0u || p + ilen > in_len) {
        return P256_ERR_DER;
    }
    /* Negative integers are invalid in ECDSA signatures */
    if (in[p] & 0x80u) {
        return P256_ERR_DER;
    }
    /* Reject non-minimal leading zero padding */
    if (ilen > 1u && in[p] == 0x00u && (in[p + 1u] & 0x80u) == 0u) {
        return P256_ERR_DER;
    }
    src_off = 0u;
    if (ilen == 33u && in[p] == 0x00u) {
        src_off = 1u;
        ilen = 32u;
    } else if (ilen > 32u) {
        return P256_ERR_DER;
    }
    p256_zero(out32, 32);
    copy_len = ilen;
    p256_copy(out32 + (32u - copy_len), in + p + src_off, copy_len);
    *pos = p + src_off + ilen;
    return P256_OK;
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD p256_version(void) {
    return P256_VERSION;
}

/* Static buffer accessors */
WASM_EXPORT BYTE *p256_msg_ptr(void)    { return g_msg_buf; }
WASM_EXPORT DWORD p256_msg_cap(void)    { return P256_MSG_CAP; }
WASM_EXPORT BYTE *p256_priv_ptr(void)   { return g_priv_buf; }
WASM_EXPORT BYTE *p256_pub_ptr(void)    { return g_pub_buf; }
WASM_EXPORT BYTE *p256_peer_ptr(void)   { return g_peer_buf; }
WASM_EXPORT BYTE *p256_sig_ptr(void)    { return g_sig_buf; }
WASM_EXPORT BYTE *p256_der_ptr(void)    { return g_der_buf; }
WASM_EXPORT BYTE *p256_nonce_ptr(void)  { return g_nonce_buf; }
WASM_EXPORT BYTE *p256_hash_ptr(void)   { return g_hash_buf; }
WASM_EXPORT BYTE *p256_shared_ptr(void) { return g_shared_buf; }

/* SHA-256 exports */
WASM_EXPORT LONG p256_sha256(const BYTE *msg, DWORD msg_len, BYTE *out32) {
    if (!out32 || (msg_len > 0u && !msg)) {
        return P256_ERR_INVALID;
    }
    sha256_oneshot(msg, msg_len, out32);
    return P256_OK;
}

WASM_EXPORT void p256_sha256_init(void) {
    sha256_init_ctx(&g_sha256_ctx);
}

WASM_EXPORT void p256_sha256_update(const BYTE *data, DWORD len) {
    sha256_update_ctx(&g_sha256_ctx, data, len);
}

WASM_EXPORT void p256_sha256_final(BYTE *out32) {
    if (out32) {
        sha256_final_ctx(&g_sha256_ctx, out32);
    }
}

/* Point and curve exports */
WASM_EXPORT LONG p256_point_validate(const BYTE *pub, DWORD pub_len) {
    aff_t p;
    return aff_decode(&p, pub, pub_len);
}

WASM_EXPORT LONG p256_point_compress(const BYTE *uncomp65, BYTE *comp33) {
    aff_t p;
    LONG rc;
    if (!uncomp65 || !comp33) {
        return P256_ERR_INVALID;
    }
    rc = aff_decode(&p, uncomp65, P256_UNCOMPRESSED_LEN);
    if (rc != P256_OK) {
        return rc;
    }
    aff_encode_compressed(comp33, &p);
    return P256_OK;
}

WASM_EXPORT LONG p256_point_decompress(const BYTE *comp33, BYTE *uncomp65) {
    aff_t p;
    LONG rc;
    if (!comp33 || !uncomp65) {
        return P256_ERR_INVALID;
    }
    rc = aff_decode(&p, comp33, P256_COMPRESSED_LEN);
    if (rc != P256_OK) {
        return rc;
    }
    aff_encode_uncompressed(uncomp65, &p);
    return P256_OK;
}

WASM_EXPORT LONG p256_point_add(
    const BYTE *p_in, DWORD p_len,
    const BYTE *q_in, DWORD q_len,
    BYTE *out65
) {
    aff_t pa, qa, ra;
    jac_t pj, qj, rj;
    LONG rc;
    if (!out65) {
        return P256_ERR_INVALID;
    }
    rc = aff_decode(&pa, p_in, p_len);
    if (rc != P256_OK) {
        return rc;
    }
    rc = aff_decode(&qa, q_in, q_len);
    if (rc != P256_OK) {
        return rc;
    }
    jac_from_aff(&pj, &pa);
    jac_from_aff(&qj, &qa);
    jac_add(&rj, &pj, &qj);
    rc = jac_to_aff(&ra, &rj);
    if (rc != P256_OK) {
        return rc;
    }
    aff_encode_uncompressed(out65, &ra);
    return P256_OK;
}

WASM_EXPORT LONG p256_point_double(const BYTE *p_in, DWORD p_len, BYTE *out65) {
    aff_t pa, ra;
    jac_t pj, rj;
    LONG rc;
    if (!out65) {
        return P256_ERR_INVALID;
    }
    rc = aff_decode(&pa, p_in, p_len);
    if (rc != P256_OK) {
        return rc;
    }
    jac_from_aff(&pj, &pa);
    jac_double(&rj, &pj);
    rc = jac_to_aff(&ra, &rj);
    if (rc != P256_OK) {
        return rc;
    }
    aff_encode_uncompressed(out65, &ra);
    return P256_OK;
}

WASM_EXPORT LONG p256_scalar_mul(
    const BYTE *scalar32,
    const BYTE *point_in, DWORD point_len,
    BYTE *out65
) {
    u256_t k;
    aff_t pa, ra;
    jac_t rj;
    LONG rc;
    if (!scalar32 || !out65) {
        return P256_ERR_INVALID;
    }
    u256_from_be(&k, scalar32);
    if (!scalar_is_valid(&k)) {
        return P256_ERR_BAD_SCALAR;
    }
    rc = aff_decode(&pa, point_in, point_len);
    if (rc != P256_OK) {
        return rc;
    }
    jac_mul(&rj, &k, &pa);
    rc = jac_to_aff(&ra, &rj);
    if (rc != P256_OK) {
        return rc;
    }
    aff_encode_uncompressed(out65, &ra);
    return P256_OK;
}

WASM_EXPORT LONG p256_scalar_mul_base(const BYTE *scalar32, BYTE *out65) {
    u256_t k;
    aff_t ra;
    jac_t rj;
    LONG rc;
    if (!scalar32 || !out65) {
        return P256_ERR_INVALID;
    }
    u256_from_be(&k, scalar32);
    if (!scalar_is_valid(&k)) {
        return P256_ERR_BAD_SCALAR;
    }
    jac_mul_base(&rj, &k);
    rc = jac_to_aff(&ra, &rj);
    if (rc != P256_OK) {
        return rc;
    }
    aff_encode_uncompressed(out65, &ra);
    return P256_OK;
}

/* Keygen and ECDH */
WASM_EXPORT LONG p256_keygen(const BYTE *priv32, BYTE *pub65) {
    return p256_scalar_mul_base(priv32, pub65);
}

WASM_EXPORT LONG p256_keygen_compressed(const BYTE *priv32, BYTE *pub33) {
    u256_t d;
    jac_t qj;
    aff_t qa;
    LONG rc;
    if (!priv32 || !pub33) {
        return P256_ERR_INVALID;
    }
    u256_from_be(&d, priv32);
    if (!scalar_is_valid(&d)) {
        return P256_ERR_BAD_SCALAR;
    }
    jac_mul_base(&qj, &d);
    rc = jac_to_aff(&qa, &qj);
    if (rc != P256_OK) {
        return rc;
    }
    aff_encode_compressed(pub33, &qa);
    return P256_OK;
}

WASM_EXPORT LONG p256_ecdh(
    const BYTE *priv32,
    const BYTE *peer, DWORD peer_len,
    BYTE *shared32
) {
    u256_t d;
    aff_t peer_aff, res_aff;
    jac_t res_jac;
    LONG rc;
    if (!priv32 || !shared32) {
        return P256_ERR_INVALID;
    }
    u256_from_be(&d, priv32);
    if (!scalar_is_valid(&d)) {
        return P256_ERR_BAD_SCALAR;
    }
    rc = aff_decode(&peer_aff, peer, peer_len);
    if (rc != P256_OK) {
        return rc;
    }
    jac_mul(&res_jac, &d, &peer_aff);
    rc = jac_to_aff(&res_aff, &res_jac);
    if (rc != P256_OK) {
        return rc;
    }
    u256_to_be(shared32, &res_aff.x);
    return P256_OK;
}

/* ECDSA sign and verify */
WASM_EXPORT LONG p256_ecdsa_sign_digest(
    const BYTE *priv32,
    const BYTE *digest32,
    const BYTE *k32,
    BYTE *sig64
) {
    u256_t d, z, k;
    if (!priv32 || !digest32 || !k32 || !sig64) {
        return P256_ERR_INVALID;
    }
    u256_from_be(&d, priv32);
    u256_from_be(&z, digest32);
    u256_from_be(&k, k32);
    return ecdsa_sign_internal(&d, &z, &k, sig64);
}

WASM_EXPORT LONG p256_ecdsa_sign_sha256(
    const BYTE *priv32,
    const BYTE *msg, DWORD msg_len,
    const BYTE *k32,
    BYTE *sig64
) {
    BYTE digest[SHA256_DIGEST_LEN];
    u256_t d, z, k;
    if (!priv32 || !k32 || !sig64 || (msg_len > 0u && !msg)) {
        return P256_ERR_INVALID;
    }
    sha256_oneshot(msg, msg_len, digest);
    u256_from_be(&d, priv32);
    u256_from_be(&z, digest);
    u256_from_be(&k, k32);
    return ecdsa_sign_internal(&d, &z, &k, sig64);
}

WASM_EXPORT LONG p256_ecdsa_sign_sha256_rfc6979(
    const BYTE *priv32,
    const BYTE *msg, DWORD msg_len,
    BYTE *sig64
) {
    BYTE digest[SHA256_DIGEST_LEN];
    u256_t d, z, k;
    LONG rc;
    if (!priv32 || !sig64 || (msg_len > 0u && !msg)) {
        return P256_ERR_INVALID;
    }
    u256_from_be(&d, priv32);
    if (!scalar_is_valid(&d)) {
        return P256_ERR_BAD_SCALAR;
    }
    sha256_oneshot(msg, msg_len, digest);
    rfc6979_generate_k(&k, priv32, digest);
    u256_from_be(&z, digest);
    rc = ecdsa_sign_internal(&d, &z, &k, sig64);
    p256_zero((BYTE *)&k, sizeof(k));
    return rc;
}

WASM_EXPORT LONG p256_ecdsa_verify_digest(
    const BYTE *pub, DWORD pub_len,
    const BYTE *digest32,
    const BYTE *sig64
) {
    aff_t pub_aff;
    u256_t z;
    LONG rc;
    if (!digest32 || !sig64) {
        return P256_ERR_INVALID;
    }
    rc = aff_decode(&pub_aff, pub, pub_len);
    if (rc != P256_OK) {
        return rc;
    }
    u256_from_be(&z, digest32);
    return ecdsa_verify_internal(&pub_aff, &z, sig64);
}

WASM_EXPORT LONG p256_ecdsa_verify_sha256(
    const BYTE *pub, DWORD pub_len,
    const BYTE *msg, DWORD msg_len,
    const BYTE *sig64
) {
    BYTE digest[SHA256_DIGEST_LEN];
    aff_t pub_aff;
    u256_t z;
    LONG rc;
    if (!sig64 || (msg_len > 0u && !msg)) {
        return P256_ERR_INVALID;
    }
    rc = aff_decode(&pub_aff, pub, pub_len);
    if (rc != P256_OK) {
        return rc;
    }
    sha256_oneshot(msg, msg_len, digest);
    u256_from_be(&z, digest);
    return ecdsa_verify_internal(&pub_aff, &z, sig64);
}

WASM_EXPORT LONG p256_sig_raw_to_der(const BYTE *sig64, BYTE *der, DWORD der_cap) {
    BYTE r_enc[35];
    BYTE s_enc[35];
    DWORD r_len, s_len, total;
    if (!sig64 || !der) {
        return P256_ERR_INVALID;
    }
    r_len = der_encode_int(r_enc, sig64);
    s_len = der_encode_int(s_enc, sig64 + 32);
    total = 2u + r_len + s_len;
    if (total > der_cap) {
        return P256_ERR_TOO_LONG;
    }
    der[0] = 0x30u;
    der[1] = (BYTE)(r_len + s_len);
    p256_copy(der + 2, r_enc, r_len);
    p256_copy(der + 2 + r_len, s_enc, s_len);
    return (LONG)total;
}

WASM_EXPORT LONG p256_sig_der_to_raw(const BYTE *der, DWORD der_len, BYTE *sig64) {
    DWORD seq_len;
    DWORD pos;
    LONG rc;
    if (!der || !sig64) {
        return P256_ERR_INVALID;
    }
    if (der_len < 8u || der[0] != 0x30u) {
        return P256_ERR_DER;
    }
    seq_len = der[1];
    if (seq_len + 2u != der_len) {
        return P256_ERR_DER;
    }
    pos = 2u;
    rc = der_decode_int(der, der_len, &pos, sig64);
    if (rc != P256_OK) {
        return rc;
    }
    rc = der_decode_int(der, der_len, &pos, sig64 + 32);
    if (rc != P256_OK) {
        return rc;
    }
    if (pos != der_len) {
        return P256_ERR_DER;
    }
    return P256_OK;
}

WASM_EXPORT LONG p256_ecdsa_verify_der_sha256(
    const BYTE *pub, DWORD pub_len,
    const BYTE *msg, DWORD msg_len,
    const BYTE *der, DWORD der_len
) {
    BYTE raw[P256_SIG_RAW_LEN];
    LONG rc = p256_sig_der_to_raw(der, der_len, raw);
    if (rc != P256_OK) {
        return rc;
    }
    return p256_ecdsa_verify_sha256(pub, pub_len, msg, msg_len, raw);
}

WASM_EXPORT LONG p256_sig_normalize_low_s(BYTE *sig64) {
    u256_t s;
    if (!sig64) {
        return P256_ERR_INVALID;
    }
    u256_from_be(&s, sig64 + 32);
    if (!scalar_is_valid(&s)) {
        return P256_ERR_BAD_SIG;
    }
    if (u256_cmp(&s, &P256_N_HALF) > 0) {
        u256_sub(&s, &P256_N, &s);
        u256_to_be(sig64 + 32, &s);
        return 1;
    }
    return 0;
}
