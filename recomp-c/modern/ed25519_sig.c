/*
 * Standalone freestanding wasm32 Ed25519 and X25519 cryptography core.
 *
 * Backing libraries:
 *   - bcrypt.dll   (ECDSA / EdDSA / ECDHCurve25519 primitives)
 *   - schannel.dll (TLS 1.3 X25519 key share and Ed25519 certificate signatures)
 *   - OpenSSH      (ssh-ed25519 signatures and curve25519-sha256 key exchange)
 *
 * Specifications:
 *   - FIPS 180-4: SHA-512 (streaming and one-shot)
 *   - RFC 7748:   Elliptic Curves for Security (X25519 Montgomery ladder)
 *   - RFC 8032:   Edwards-Curve Digital Signature Algorithm (Ed25519)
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

#define ED25519_VERSION       0x00010000u

#define ED25519_SEED_LEN      32u
#define ED25519_PUBKEY_LEN    32u
#define ED25519_PRIVKEY_LEN   64u
#define ED25519_SIG_LEN       64u
#define X25519_KEY_LEN        32u
#define SHA512_DIGEST_LEN     64u
#define SHA512_BLOCK_LEN      128u

/* ---- Status codes ---- */

#define ED25519_OK             0
#define ED25519_ERR_INVALID   -1
#define ED25519_ERR_BAD_SIG   -2
#define ED25519_ERR_BAD_PUB   -3
#define ED25519_ERR_BAD_SCALAR -4
#define ED25519_ERR_LOW_ORDER -5
#define ED25519_ERR_TOO_LONG  -6

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

#define ED25519_MSG_CAP       65536u

static BYTE g_msg_buf[ED25519_MSG_CAP];
static BYTE g_seed_buf[ED25519_SEED_LEN];
static BYTE g_sk_buf[ED25519_PRIVKEY_LEN];
static BYTE g_pk_buf[ED25519_PUBKEY_LEN];
static BYTE g_sig_buf[ED25519_SIG_LEN];
static BYTE g_scalar_buf[X25519_KEY_LEN];
static BYTE g_point_buf[X25519_KEY_LEN];
static BYTE g_shared_buf[X25519_KEY_LEN];
static BYTE g_hash_buf[SHA512_DIGEST_LEN];

/* ---- Memory and constant-time helpers (no libc imports) ---- */

INTERNAL void ed_copy(BYTE *dst, const BYTE *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL void ed_zero(BYTE *dst, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

INTERNAL int ed_ct_eq(const BYTE *a, const BYTE *b, size_t n) {
    BYTE diff = 0;
    size_t i;
    for (i = 0; i < n; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0 ? 1 : 0;
}

INTERNAL int ed_ct_is_zero(const BYTE *a, size_t n) {
    BYTE acc = 0;
    size_t i;
    for (i = 0; i < n; i++) {
        acc |= a[i];
    }
    return acc == 0 ? 1 : 0;
}

/* ---- SHA-512 (FIPS 180-4) ---- */

typedef struct {
    QWORD  state[8];
    QWORD  count_lo;
    QWORD  count_hi;
    BYTE   buf[SHA512_BLOCK_LEN];
    size_t buf_len;
} sha512_ctx_t;

static sha512_ctx_t g_sha512_ctx;
static sha512_ctx_t g_sha512_tmp;

static const QWORD SHA512_K[80] = {
    0x428a2f98d728ae22ULL, 0x7137449123ef65cdULL,
    0xb5c0fbcfec4d3b2fULL, 0xe9b5dba58189dbbcULL,
    0x3956c25bf348b538ULL, 0x59f111f1b605d019ULL,
    0x923f82a4af194f9bULL, 0xab1c5ed5da6d8118ULL,
    0xd807aa98a3030242ULL, 0x12835b0145706fbeULL,
    0x243185be4ee4b28cULL, 0x550c7dc3d5ffb4e2ULL,
    0x72be5d74f27b896fULL, 0x80deb1fe3b1696b1ULL,
    0x9bdc06a725c71235ULL, 0xc19bf174cf692694ULL,
    0xe49b69c19ef14ad2ULL, 0xefbe4786384f25e3ULL,
    0x0fc19dc68b8cd5b5ULL, 0x240ca1cc77ac9c65ULL,
    0x2de92c6f592b0275ULL, 0x4a7484aa6ea6e483ULL,
    0x5cb0a9dcbd41fbd4ULL, 0x76f988da831153b5ULL,
    0x983e5152ee66dfabULL, 0xa831c66d2db43210ULL,
    0xb00327c898fb213fULL, 0xbf597fc7beef0ee4ULL,
    0xc6e00bf33da88fc2ULL, 0xd5a79147930aa725ULL,
    0x06ca6351e003826fULL, 0x142929670a0e6e70ULL,
    0x27b70a8546d22ffcULL, 0x2e1b21385c26c926ULL,
    0x4d2c6dfc5ac42aedULL, 0x53380d139d95b3dfULL,
    0x650a73548baf63deULL, 0x766a0abb3c77b2a8ULL,
    0x81c2c92e47edaee6ULL, 0x92722c851482353bULL,
    0xa2bfe8a14cf10364ULL, 0xa81a664bbc423001ULL,
    0xc24b8b70d0f89791ULL, 0xc76c51a30654be30ULL,
    0xd192e819d6ef5218ULL, 0xd69906245565a910ULL,
    0xf40e35855771202aULL, 0x106aa07032bbd1b8ULL,
    0x19a4c116b8d2d0c8ULL, 0x1e376c085141ab53ULL,
    0x2748774cdf8eeb99ULL, 0x34b0bcb5e19b48a8ULL,
    0x391c0cb3c5c95a63ULL, 0x4ed8aa4ae3418acbULL,
    0x5b9cca4f7763e373ULL, 0x682e6ff3d6b2b8a3ULL,
    0x748f82ee5defb2fcULL, 0x78a5636f43172f60ULL,
    0x84c87814a1f0ab72ULL, 0x8cc702081a6439ecULL,
    0x90befffa23631e28ULL, 0xa4506cebde82bde9ULL,
    0xbef9a3f7b2c67915ULL, 0xc67178f2e372532bULL,
    0xca273eceea26619cULL, 0xd186b8c721c0c207ULL,
    0xeada7dd6cde0eb1eULL, 0xf57d4f7fee6ed178ULL,
    0x06f067aa72176fbaULL, 0x0a637dc5a2c898a6ULL,
    0x113f9804bef90daeULL, 0x1b710b35131c471bULL,
    0x28db77f523047d84ULL, 0x32caab7b40c72493ULL,
    0x3c9ebe0a15c9bebcULL, 0x431d67c49c100d4cULL,
    0x4cc5d4becb3e42b6ULL, 0x597f299cfc657e2aULL,
    0x5fcb6fab3ad6faecULL, 0x6c44198c4a475817ULL
};

INTERNAL QWORD rotr64(QWORD x, unsigned n) {
    return (x >> n) | (x << (64u - n));
}

INTERNAL QWORD load_be64(const BYTE *p) {
    return ((QWORD)p[0] << 56) | ((QWORD)p[1] << 48) |
           ((QWORD)p[2] << 40) | ((QWORD)p[3] << 32) |
           ((QWORD)p[4] << 24) | ((QWORD)p[5] << 16) |
           ((QWORD)p[6] << 8)  |  (QWORD)p[7];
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

INTERNAL void sha512_compress(QWORD state[8], const BYTE block[128]) {
    QWORD w[80];
    QWORD a, b, c, d, e, f, g, h;
    size_t i;

    for (i = 0; i < 16; i++) {
        w[i] = load_be64(block + i * 8u);
    }
    for (i = 16; i < 80; i++) {
        QWORD s0 = rotr64(w[i - 15], 1u) ^ rotr64(w[i - 15], 8u) ^ (w[i - 15] >> 7u);
        QWORD s1 = rotr64(w[i - 2], 19u) ^ rotr64(w[i - 2], 61u) ^ (w[i - 2] >> 6u);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];
    f = state[5];
    g = state[6];
    h = state[7];

    for (i = 0; i < 80; i++) {
        QWORD S1 = rotr64(e, 14u) ^ rotr64(e, 18u) ^ rotr64(e, 41u);
        QWORD ch = (e & f) ^ ((~e) & g);
        QWORD temp1 = h + S1 + ch + SHA512_K[i] + w[i];
        QWORD S0 = rotr64(a, 28u) ^ rotr64(a, 34u) ^ rotr64(a, 39u);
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

INTERNAL void sha512_init(sha512_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667f3bcc908ULL;
    ctx->state[1] = 0xbb67ae8584caa73bULL;
    ctx->state[2] = 0x3c6ef372fe94f82bULL;
    ctx->state[3] = 0xa54ff53a5f1d36f1ULL;
    ctx->state[4] = 0x510e527fade682d1ULL;
    ctx->state[5] = 0x9b05688c2b3e6c1fULL;
    ctx->state[6] = 0x1f83d9abfb41bd6bULL;
    ctx->state[7] = 0x5be0cd19137e2179ULL;
    ctx->count_lo = 0;
    ctx->count_hi = 0;
    ctx->buf_len = 0;
}

INTERNAL void sha512_update(sha512_ctx_t *ctx, const BYTE *data, size_t len) {
    QWORD add_lo = (QWORD)len << 3;
    QWORD add_hi = (QWORD)len >> 61;
    ctx->count_lo += add_lo;
    if (ctx->count_lo < add_lo) {
        ctx->count_hi += 1u;
    }
    ctx->count_hi += add_hi;

    while (len > 0) {
        size_t take = SHA512_BLOCK_LEN - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        ed_copy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        data += take;
        len -= take;
        if (ctx->buf_len == SHA512_BLOCK_LEN) {
            sha512_compress(ctx->state, ctx->buf);
            ctx->buf_len = 0;
        }
    }
}

INTERNAL void sha512_final(sha512_ctx_t *ctx, BYTE out[SHA512_DIGEST_LEN]) {
    size_t i;
    BYTE len_bytes[16];
    store_be64(len_bytes, ctx->count_hi);
    store_be64(len_bytes + 8, ctx->count_lo);

    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 112u) {
        while (ctx->buf_len < SHA512_BLOCK_LEN) {
            ctx->buf[ctx->buf_len++] = 0;
        }
        sha512_compress(ctx->state, ctx->buf);
        ctx->buf_len = 0;
    }
    while (ctx->buf_len < 112u) {
        ctx->buf[ctx->buf_len++] = 0;
    }
    ed_copy(ctx->buf + 112u, len_bytes, 16u);
    sha512_compress(ctx->state, ctx->buf);

    for (i = 0; i < 8; i++) {
        store_be64(out + i * 8u, ctx->state[i]);
    }
}

INTERNAL void sha512_once(const BYTE *data, size_t len, BYTE out[SHA512_DIGEST_LEN]) {
    sha512_init(&g_sha512_tmp);
    sha512_update(&g_sha512_tmp, data, len);
    sha512_final(&g_sha512_tmp, out);
}

/* ---- GF(2^255 - 19) field arithmetic (16 signed int64_t limbs) ---- */

typedef int64_t fe[16];

INTERNAL void fe_zero(fe o) {
    size_t i;
    for (i = 0; i < 16; i++) {
        o[i] = 0;
    }
}

INTERNAL void fe_one(fe o) {
    fe_zero(o);
    o[0] = 1;
}

INTERNAL void fe_copy(fe o, const fe a) {
    size_t i;
    for (i = 0; i < 16; i++) {
        o[i] = a[i];
    }
}

/* Constant-time conditional swap: b must be 0 or 1. */
INTERNAL void fe_cswap(fe p, fe q, int64_t b) {
    int64_t mask = -b;
    size_t i;
    for (i = 0; i < 16; i++) {
        int64_t t = mask & (p[i] ^ q[i]);
        p[i] ^= t;
        q[i] ^= t;
    }
}

/* Constant-time conditional move: if b == 1, copy g into f. */
INTERNAL void fe_cmov(fe f, const fe g, int64_t b) {
    int64_t mask = -b;
    size_t i;
    for (i = 0; i < 16; i++) {
        f[i] ^= mask & (f[i] ^ g[i]);
    }
}

INTERNAL void fe_carry(fe o) {
    int64_t c;
    size_t i;
    for (i = 0; i < 16; i++) {
        o[i] += (int64_t)1 << 16;
        c = o[i] >> 16;
        if (i < 15) {
            o[i + 1] += c - 1;
        } else {
            o[0] += 38 * (c - 1);
        }
        o[i] -= c << 16;
    }
}

INTERNAL void fe_add(fe o, const fe a, const fe b) {
    size_t i;
    for (i = 0; i < 16; i++) {
        o[i] = a[i] + b[i];
    }
}

INTERNAL void fe_sub(fe o, const fe a, const fe b) {
    size_t i;
    for (i = 0; i < 16; i++) {
        o[i] = a[i] - b[i];
    }
}

INTERNAL void fe_neg(fe o, const fe a) {
    size_t i;
    for (i = 0; i < 16; i++) {
        o[i] = -a[i];
    }
}

INTERNAL void fe_mul(fe o, const fe a, const fe b) {
    int64_t t[31];
    size_t i, j;

    for (i = 0; i < 31; i++) {
        t[i] = 0;
    }
    for (i = 0; i < 16; i++) {
        for (j = 0; j < 16; j++) {
            t[i + j] += a[i] * b[j];
        }
    }
    for (i = 0; i < 15; i++) {
        t[i] += 38 * t[i + 16];
    }
    for (i = 0; i < 16; i++) {
        o[i] = t[i];
    }
    fe_carry(o);
    fe_carry(o);
}

INTERNAL void fe_sq(fe o, const fe a) {
    fe_mul(o, a, a);
}

/* Compute a^(2^255 - 21) = a^(-1) mod (2^255 - 19). */
INTERNAL void fe_inv(fe o, const fe i) {
    fe c;
    int a;
    fe_copy(c, i);
    for (a = 253; a >= 0; a--) {
        fe_sq(c, c);
        if (a != 2 && a != 4) {
            fe_mul(c, c, i);
        }
    }
    fe_copy(o, c);
}

/* Compute a^(2^252 - 3) mod (2^255 - 19) for Ed25519 point decompression. */
INTERNAL void fe_pow2523(fe o, const fe i) {
    fe c;
    int a;
    fe_copy(c, i);
    for (a = 250; a >= 0; a--) {
        fe_sq(c, c);
        if (a != 1) {
            fe_mul(c, c, i);
        }
    }
    fe_copy(o, c);
}

INTERNAL void fe_pack(BYTE o[32], const fe n) {
    int64_t b;
    fe m, t;
    size_t i, j;

    fe_copy(t, n);
    fe_carry(t);
    fe_carry(t);
    fe_carry(t);

    for (j = 0; j < 2; j++) {
        m[0] = t[0] - 0xffed;
        for (i = 1; i < 15; i++) {
            m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1);
            m[i - 1] &= 0xffff;
        }
        m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
        b = (m[15] >> 16) & 1;
        m[14] &= 0xffff;
        fe_cmov(t, m, 1 - b);
    }

    for (i = 0; i < 16; i++) {
        o[2 * i]     = (BYTE)(t[i] & 0xff);
        o[2 * i + 1] = (BYTE)((t[i] >> 8) & 0xff);
    }
}

INTERNAL void fe_unpack(fe o, const BYTE n[32]) {
    size_t i;
    for (i = 0; i < 16; i++) {
        o[i] = (int64_t)n[2 * i] + ((int64_t)n[2 * i + 1] << 8);
    }
    o[15] &= 0x7fff;
}

/* Check whether the 255-bit little-endian integer n[0..31] (bit 255 cleared) is < p. */
INTERNAL int fe_is_canonical_encoding(const BYTE n[32]) {
    static const BYTE P_LE[32] = {
        0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f
    };
    int i;
    int lt = 0;
    int gt = 0;
    for (i = 31; i >= 0; i--) {
        BYTE a = (i == 31) ? (BYTE)(n[i] & 0x7fu) : n[i];
        BYTE b = P_LE[i];
        int is_lt = (a < b) ? 1 : 0;
        int is_gt = (a > b) ? 1 : 0;
        lt |= (is_lt & (1 ^ gt) & (1 ^ lt));
        gt |= (is_gt & (1 ^ lt) & (1 ^ gt));
    }
    return lt;
}

INTERNAL int fe_parity(const fe f) {
    BYTE s[32];
    fe_pack(s, f);
    return (int)(s[0] & 1u);
}

INTERNAL int fe_is_zero_val(const fe f) {
    BYTE s[32];
    fe_pack(s, f);
    return ed_ct_is_zero(s, 32u);
}

/* ---- X25519 (RFC 7748) ---- */

static const fe X25519_A24 = { 0xdb41, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 }; /* 121665 */

INTERNAL void x25519_clamp(BYTE k[32]) {
    k[0] &= 248u;
    k[31] &= 127u;
    k[31] |= 64u;
}

INTERNAL int x25519_scalarmult(BYTE out[32], const BYTE scalar_in[32], const BYTE u_in[32]) {
    BYTE e[32];
    fe x1, x2, z2, x3, z3, tmp0, tmp1;
    int64_t swap = 0;
    int pos;

    ed_copy(e, scalar_in, 32u);
    x25519_clamp(e);

    fe_unpack(x1, u_in);
    fe_one(x2);
    fe_zero(z2);
    fe_copy(x3, x1);
    fe_one(z3);

    for (pos = 254; pos >= 0; pos--) {
        int64_t bit = (int64_t)((e[pos >> 3] >> (pos & 7)) & 1u);
        swap ^= bit;
        fe_cswap(x2, x3, swap);
        fe_cswap(z2, z3, swap);
        swap = bit;

        /* RFC 7748 Section 5 ladder step */
        fe_add(tmp0, x3, z3);     /* C = x3 + z3 */
        fe_sub(tmp1, x3, z3);     /* D = x3 - z3 */
        fe_add(x3, x2, z2);       /* A = x2 + z2 */
        fe_sub(z3, x2, z2);       /* B = x2 - z2 */
        fe_mul(x2, x3, tmp1);     /* DA = A * D */
        fe_mul(z2, z3, tmp0);     /* CB = B * C */
        fe_add(tmp0, x2, z2);     /* DA + CB */
        fe_sub(tmp1, x2, z2);     /* DA - CB */
        fe_sq(x3, x3);            /* AA = A^2 */
        fe_sq(z3, z3);            /* BB = B^2 */
        fe_mul(x2, x3, z3);       /* x2 = AA * BB */
        fe_sub(z3, x3, z3);       /* E = AA - BB */
        fe_mul(z2, z3, X25519_A24);
        fe_add(z2, z2, x3);       /* AA + a24 * E */
        fe_mul(z2, z2, z3);       /* z2 = E * (AA + a24 * E) */
        fe_sq(x3, tmp0);          /* x3 = (DA + CB)^2 */
        fe_sq(z3, tmp1);          /* (DA - CB)^2 */
        fe_mul(z3, z3, x1);       /* z3 = u * (DA - CB)^2 */
    }

    fe_cswap(x2, x3, swap);
    fe_cswap(z2, z3, swap);

    fe_inv(z2, z2);
    fe_mul(x2, x2, z2);
    fe_pack(out, x2);

    if (ed_ct_is_zero(out, 32u)) {
        return ED25519_ERR_LOW_ORDER;
    }
    return ED25519_OK;
}

/* ---- Ed25519 curve constants and group arithmetic (RFC 8032 Section 5.1) ---- */

static const fe ED_D = {
    0x78a3, 0x1359, 0x4dca, 0x75eb, 0xd8ab, 0x4141, 0x0a4d, 0x0070,
    0xe898, 0x7779, 0x4079, 0x8cc7, 0xfe73, 0x2b6f, 0x6cee, 0x5203
};

static const fe ED_D2 = {
    0xf159, 0x26b2, 0x9b94, 0xebd6, 0xb156, 0x8283, 0x149a, 0x00e0,
    0xd130, 0xeef3, 0x80f2, 0x198e, 0xfce7, 0x56df, 0xd9dc, 0x2406
};

static const fe ED_SQRT_M1 = {
    0xa0b0, 0x4a0e, 0x1b27, 0xc4ee, 0xe478, 0xad2f, 0x1806, 0x2f43,
    0xd7a7, 0x3dfb, 0x0099, 0x2b4d, 0xdf0b, 0x4fc1, 0x2480, 0x2b83
};

static const fe ED_BX = {
    0xd51a, 0x8f25, 0x2d60, 0xc956, 0xa7b2, 0x9525, 0xc760, 0x692c,
    0xdc5c, 0xfdd6, 0xe231, 0xc0a4, 0x53fe, 0xcd6e, 0x36d3, 0x2169
};

static const fe ED_BY = {
    0x6658, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666,
    0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666, 0x6666
};

/* Group order L = 2^252 + 27742317777372353535851937790883648493 */
static const BYTE ED_L[32] = {
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58,
    0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10
};

/* Extended Twisted Edwards coordinates: (X, Y, Z, T), x=X/Z, y=Y/Z, xy=T/Z */
typedef struct {
    fe x;
    fe y;
    fe z;
    fe t;
} ge_ext;

INTERNAL void ge_identity(ge_ext *p) {
    fe_zero(p->x);
    fe_one(p->y);
    fe_one(p->z);
    fe_zero(p->t);
}

INTERNAL void ge_copy(ge_ext *dst, const ge_ext *src) {
    fe_copy(dst->x, src->x);
    fe_copy(dst->y, src->y);
    fe_copy(dst->z, src->z);
    fe_copy(dst->t, src->t);
}

INTERNAL void ge_basepoint(ge_ext *p) {
    fe_copy(p->x, ED_BX);
    fe_copy(p->y, ED_BY);
    fe_one(p->z);
    fe_mul(p->t, ED_BX, ED_BY);
}

INTERNAL void ge_cswap(ge_ext *p, ge_ext *q, int64_t b) {
    fe_cswap(p->x, q->x, b);
    fe_cswap(p->y, q->y, b);
    fe_cswap(p->z, q->z, b);
    fe_cswap(p->t, q->t, b);
}

/* Complete unified point addition on a = -1 Twisted Edwards curve. */
INTERNAL void ge_add(ge_ext *r, const ge_ext *p, const ge_ext *q) {
    fe a, b, c, d, e, f, g, h, t;

    fe_sub(a, p->y, p->x);
    fe_sub(t, q->y, q->x);
    fe_mul(a, a, t);

    fe_add(b, p->y, p->x);
    fe_add(t, q->y, q->x);
    fe_mul(b, b, t);

    fe_mul(c, p->t, q->t);
    fe_mul(c, c, ED_D2);

    fe_mul(d, p->z, q->z);
    fe_add(d, d, d);

    fe_sub(e, b, a);
    fe_sub(f, d, c);
    fe_add(g, d, c);
    fe_add(h, b, a);

    fe_mul(r->x, e, f);
    fe_mul(r->y, g, h);
    fe_mul(r->t, e, h);
    fe_mul(r->z, f, g);
}

INTERNAL void ge_double(ge_ext *r, const ge_ext *p) {
    ge_add(r, p, p);
}

INTERNAL void ge_pack(BYTE out[32], const ge_ext *p) {
    fe zi, tx, ty;
    fe_inv(zi, p->z);
    fe_mul(tx, p->x, zi);
    fe_mul(ty, p->y, zi);
    fe_pack(out, ty);
    out[31] ^= (BYTE)(fe_parity(tx) << 7);
}

/* Strict RFC 8032 Section 5.1.3 decoding. Returns 0 on success, -1 on invalid encoding. */
INTERNAL int ge_unpack(ge_ext *r, const BYTE s[32]) {
    fe y, u, v, v3, v7, x, vx2, check, neg_u;
    int sign = (int)((s[31] >> 7) & 1u);

    if (!fe_is_canonical_encoding(s)) {
        return -1;
    }

    fe_unpack(y, s);
    fe_copy(r->y, y);

    /* u = y^2 - 1, v = d * y^2 + 1 */
    fe_sq(u, y);
    fe_mul(v, u, ED_D);
    fe_one(check);
    fe_sub(u, u, check);
    fe_add(v, v, check);

    /* Candidate x = u * v^3 * (u * v^7)^((p - 5) / 8) */
    fe_sq(v3, v);
    fe_mul(v3, v3, v);     /* v^3 */
    fe_sq(v7, v3);
    fe_mul(v7, v7, v);     /* v^7 */
    fe_mul(x, u, v7);      /* u * v^7 */
    fe_pow2523(x, x);      /* (u * v^7)^((p - 5) / 8) */
    fe_mul(x, x, u);
    fe_mul(x, x, v3);      /* candidate x */

    /* Check v * x^2 == u or == -u */
    fe_sq(vx2, x);
    fe_mul(vx2, vx2, v);

    fe_sub(check, vx2, u);
    if (!fe_is_zero_val(check)) {
        fe_add(neg_u, vx2, u);
        if (!fe_is_zero_val(neg_u)) {
            return -1;
        }
        fe_mul(x, x, ED_SQRT_M1);
    }

    /* RFC 8032 Section 5.1.3: if x == 0 and sign bit is 1, decoding fails. */
    if (fe_is_zero_val(x) && sign == 1) {
        return -1;
    }

    if (fe_parity(x) != sign) {
        fe_neg(x, x);
    }

    fe_copy(r->x, x);
    fe_one(r->z);
    fe_mul(r->t, r->x, r->y);
    return 0;
}

/* Constant-time scalar multiplication r = [s]p using Montgomery-style ladder on extended coords. */
INTERNAL void ge_scalarmult(ge_ext *r, const BYTE s[32], const ge_ext *p) {
    ge_ext q, add_p;
    int i;

    ge_identity(&q);
    ge_copy(&add_p, p);

    for (i = 0; i < 256; i++) {
        int64_t bit = (int64_t)((s[i >> 3] >> (i & 7)) & 1u);
        ge_ext sum;
        ge_add(&sum, &q, &add_p);
        ge_cswap(&q, &sum, bit);
        ge_double(&add_p, &add_p);
    }
    ge_copy(r, &q);
}

INTERNAL void ge_scalarmult_base(ge_ext *r, const BYTE s[32]) {
    ge_ext base;
    ge_basepoint(&base);
    ge_scalarmult(r, s, &base);
}

/* ---- Scalar arithmetic mod L ---- */

INTERNAL void sc_mod_l(BYTE r[32], int64_t x[64]) {
    int64_t carry;
    int i, j;

    for (i = 63; i >= 32; i--) {
        carry = 0;
        for (j = i - 32; j < i - 12; j++) {
            x[j] += carry - 16 * x[i] * (int64_t)ED_L[j - (i - 32)];
            carry = (x[j] + 128) >> 8;
            x[j] -= carry * 256;
        }
        x[j] += carry;
        x[i] = 0;
    }

    carry = 0;
    for (j = 0; j < 32; j++) {
        x[j] += carry - (x[31] >> 4) * (int64_t)ED_L[j];
        carry = x[j] >> 8;
        x[j] &= 255;
    }

    for (j = 0; j < 32; j++) {
        x[j] -= carry * (int64_t)ED_L[j];
    }
    for (i = 0; i < 32; i++) {
        x[i + 1] += x[i] >> 8;
        r[i] = (BYTE)(x[i] & 255);
    }
}

INTERNAL void sc_reduce(BYTE s[64]) {
    int64_t x[64];
    size_t i;
    for (i = 0; i < 64; i++) {
        x[i] = (int64_t)s[i];
    }
    for (i = 0; i < 64; i++) {
        s[i] = 0;
    }
    sc_mod_l(s, x);
}

/* Check strictly 0 <= s < L in constant time. */
INTERNAL int sc_is_canonical(const BYTE s[32]) {
    int i;
    int lt = 0;
    int gt = 0;
    for (i = 31; i >= 0; i--) {
        int is_lt = (s[i] < ED_L[i]) ? 1 : 0;
        int is_gt = (s[i] > ED_L[i]) ? 1 : 0;
        lt |= (is_lt & (1 ^ gt) & (1 ^ lt));
        gt |= (is_gt & (1 ^ lt) & (1 ^ gt));
    }
    return lt;
}

/* Clamp 32-byte expanded secret scalar per RFC 8032 Section 5.1.5. */
INTERNAL void ed_clamp_scalar(BYTE a[32]) {
    a[0] &= 248u;
    a[31] &= 127u;
    a[31] |= 64u;
}

/* ---- Core Ed25519 operations (RFC 8032 Section 5.1) ---- */

INTERNAL void ed25519_derive_pubkey(BYTE pk[32], const BYTE seed[32]) {
    BYTE az[64];
    ge_ext a_pt;

    sha512_once(seed, 32u, az);
    ed_clamp_scalar(az);
    ge_scalarmult_base(&a_pt, az);
    ge_pack(pk, &a_pt);
    ed_zero(az, sizeof(az));
}

INTERNAL void ed25519_make_keypair(BYTE pk[32], BYTE sk[64], const BYTE seed[32]) {
    ed25519_derive_pubkey(pk, seed);
    ed_copy(sk, seed, 32u);
    ed_copy(sk + 32u, pk, 32u);
}

INTERNAL void ed25519_sign_internal(
    BYTE sig[64],
    const BYTE *msg,
    size_t msg_len,
    const BYTE sk[64]
) {
    BYTE az[64];
    BYTE r_hash[64];
    BYTE h_ram[64];
    int64_t x[64];
    ge_ext r_pt;
    size_t i, j;

    /* 1. az = SHA-512(seed), clamp az[0..31], keep prefix = az[32..63]. */
    sha512_once(sk, 32u, az);
    ed_clamp_scalar(az);

    /* 2. r = SHA-512(prefix || msg) mod L. */
    sha512_init(&g_sha512_tmp);
    sha512_update(&g_sha512_tmp, az + 32u, 32u);
    if (msg_len > 0) {
        sha512_update(&g_sha512_tmp, msg, msg_len);
    }
    sha512_final(&g_sha512_tmp, r_hash);
    sc_reduce(r_hash);

    /* 3. R = [r]B, sig[0..31] = encode(R). */
    ge_scalarmult_base(&r_pt, r_hash);
    ge_pack(sig, &r_pt);

    /* 4. h = SHA-512(R || A || msg) mod L. */
    sha512_init(&g_sha512_tmp);
    sha512_update(&g_sha512_tmp, sig, 32u);
    sha512_update(&g_sha512_tmp, sk + 32u, 32u);
    if (msg_len > 0) {
        sha512_update(&g_sha512_tmp, msg, msg_len);
    }
    sha512_final(&g_sha512_tmp, h_ram);
    sc_reduce(h_ram);

    /* 5. S = (r + h * a) mod L. */
    for (i = 0; i < 64; i++) {
        x[i] = 0;
    }
    for (i = 0; i < 32; i++) {
        x[i] = (int64_t)r_hash[i];
    }
    for (i = 0; i < 32; i++) {
        for (j = 0; j < 32; j++) {
            x[i + j] += (int64_t)h_ram[i] * (int64_t)az[j];
        }
    }
    sc_mod_l(sig + 32u, x);

    ed_zero(az, sizeof(az));
    ed_zero(r_hash, sizeof(r_hash));
    ed_zero(h_ram, sizeof(h_ram));
}

/* Strict RFC 8032 Section 5.1.7 verification: checks S < L, canonical A and R, and [S]B == R + [k]A. */
INTERNAL int ed25519_verify_internal(
    const BYTE sig[64],
    const BYTE *msg,
    size_t msg_len,
    const BYTE pk[32]
) {
    BYTE h_ram[64];
    BYTE lhs_enc[32];
    BYTE rhs_enc[32];
    ge_ext a_pt, r_pt, sb_pt, ka_pt, rhs_pt;

    /* 1. Strict canonical S check: 0 <= S < L. */
    if (!sc_is_canonical(sig + 32u)) {
        return ED25519_ERR_BAD_SCALAR;
    }

    /* 2. Strict public key decoding. */
    if (ge_unpack(&a_pt, pk) != 0) {
        return ED25519_ERR_BAD_PUB;
    }

    /* 3. Strict signature R decoding. */
    if (ge_unpack(&r_pt, sig) != 0) {
        return ED25519_ERR_BAD_SIG;
    }

    /* 4. k = SHA-512(R || A || msg) mod L. */
    sha512_init(&g_sha512_tmp);
    sha512_update(&g_sha512_tmp, sig, 32u);
    sha512_update(&g_sha512_tmp, pk, 32u);
    if (msg_len > 0) {
        sha512_update(&g_sha512_tmp, msg, msg_len);
    }
    sha512_final(&g_sha512_tmp, h_ram);
    sc_reduce(h_ram);

    /* 5. Check [S]B == R + [k]A. */
    ge_scalarmult_base(&sb_pt, sig + 32u);
    ge_scalarmult(&ka_pt, h_ram, &a_pt);
    ge_add(&rhs_pt, &r_pt, &ka_pt);

    ge_pack(lhs_enc, &sb_pt);
    ge_pack(rhs_enc, &rhs_pt);

    if (!ed_ct_eq(lhs_enc, rhs_enc, 32u)) {
        return ED25519_ERR_BAD_SIG;
    }
    return ED25519_OK;
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD ed25519_version(void) {
    return ED25519_VERSION;
}

/* Static buffer accessors for zero-malloc JS callers. */
WASM_EXPORT BYTE *ed25519_msg_ptr(void)    { return g_msg_buf; }
WASM_EXPORT DWORD ed25519_msg_cap(void)    { return ED25519_MSG_CAP; }
WASM_EXPORT BYTE *ed25519_seed_ptr(void)   { return g_seed_buf; }
WASM_EXPORT BYTE *ed25519_sk_ptr(void)     { return g_sk_buf; }
WASM_EXPORT BYTE *ed25519_pk_ptr(void)     { return g_pk_buf; }
WASM_EXPORT BYTE *ed25519_sig_ptr(void)    { return g_sig_buf; }
WASM_EXPORT BYTE *ed25519_scalar_ptr(void) { return g_scalar_buf; }
WASM_EXPORT BYTE *ed25519_point_ptr(void)  { return g_point_buf; }
WASM_EXPORT BYTE *ed25519_shared_ptr(void) { return g_shared_buf; }
WASM_EXPORT BYTE *ed25519_hash_ptr(void)   { return g_hash_buf; }

/* SHA-512 streaming and one-shot exports. */
WASM_EXPORT void ed25519_sha512_reset(void) {
    sha512_init(&g_sha512_ctx);
}

WASM_EXPORT void ed25519_sha512_update(const BYTE *data, DWORD len) {
    if (data != NULL && len > 0) {
        sha512_update(&g_sha512_ctx, data, (size_t)len);
    }
}

WASM_EXPORT void ed25519_sha512_final(BYTE *out) {
    if (out != NULL) {
        sha512_final(&g_sha512_ctx, out);
    }
}

WASM_EXPORT LONG ed25519_sha512(const BYTE *msg, DWORD msg_len, BYTE *out) {
    if (out == NULL || (msg_len > 0 && msg == NULL)) {
        return ED25519_ERR_INVALID;
    }
    sha512_once(msg, (size_t)msg_len, out);
    return ED25519_OK;
}

WASM_EXPORT LONG ed25519_sha512_scratch(DWORD msg_len) {
    if (msg_len > ED25519_MSG_CAP) {
        return ED25519_ERR_TOO_LONG;
    }
    sha512_once(g_msg_buf, (size_t)msg_len, g_hash_buf);
    return ED25519_OK;
}

/* X25519 exports (RFC 7748). */
WASM_EXPORT LONG x25519_scalarmult_bytes(BYTE *out, const BYTE *scalar, const BYTE *u_point) {
    if (out == NULL || scalar == NULL || u_point == NULL) {
        return ED25519_ERR_INVALID;
    }
    return x25519_scalarmult(out, scalar, u_point);
}

WASM_EXPORT LONG x25519_public_from_private(BYTE *pub_out, const BYTE *priv_in) {
    static const BYTE BASE_U[32] = { 9 };
    if (pub_out == NULL || priv_in == NULL) {
        return ED25519_ERR_INVALID;
    }
    return x25519_scalarmult(pub_out, priv_in, BASE_U);
}

WASM_EXPORT LONG x25519_dh_scratch(void) {
    return x25519_scalarmult(g_shared_buf, g_scalar_buf, g_point_buf);
}

WASM_EXPORT LONG x25519_keygen_scratch(void) {
    static const BYTE BASE_U[32] = { 9 };
    return x25519_scalarmult(g_point_buf, g_scalar_buf, BASE_U);
}

/* Ed25519 exports (RFC 8032). */
WASM_EXPORT LONG ed25519_keypair(BYTE *pk_out, BYTE *sk_out, const BYTE *seed_in) {
    if (pk_out == NULL || sk_out == NULL || seed_in == NULL) {
        return ED25519_ERR_INVALID;
    }
    ed25519_make_keypair(pk_out, sk_out, seed_in);
    return ED25519_OK;
}

WASM_EXPORT LONG ed25519_public_from_seed(BYTE *pk_out, const BYTE *seed_in) {
    if (pk_out == NULL || seed_in == NULL) {
        return ED25519_ERR_INVALID;
    }
    ed25519_derive_pubkey(pk_out, seed_in);
    return ED25519_OK;
}

WASM_EXPORT LONG ed25519_sign(BYTE *sig_out, const BYTE *msg, DWORD msg_len, const BYTE *sk_in) {
    if (sig_out == NULL || sk_in == NULL || (msg_len > 0 && msg == NULL)) {
        return ED25519_ERR_INVALID;
    }
    ed25519_sign_internal(sig_out, msg, (size_t)msg_len, sk_in);
    return ED25519_OK;
}

WASM_EXPORT LONG ed25519_verify(const BYTE *sig_in, const BYTE *msg, DWORD msg_len, const BYTE *pk_in) {
    if (sig_in == NULL || pk_in == NULL || (msg_len > 0 && msg == NULL)) {
        return ED25519_ERR_INVALID;
    }
    return ed25519_verify_internal(sig_in, msg, (size_t)msg_len, pk_in);
}

/* Scratch buffer Ed25519 wrappers. */
WASM_EXPORT LONG ed25519_keypair_scratch(void) {
    ed25519_make_keypair(g_pk_buf, g_sk_buf, g_seed_buf);
    return ED25519_OK;
}

WASM_EXPORT LONG ed25519_sign_scratch(DWORD msg_len) {
    if (msg_len > ED25519_MSG_CAP) {
        return ED25519_ERR_TOO_LONG;
    }
    ed25519_sign_internal(g_sig_buf, g_msg_buf, (size_t)msg_len, g_sk_buf);
    return ED25519_OK;
}

WASM_EXPORT LONG ed25519_verify_scratch(DWORD msg_len) {
    if (msg_len > ED25519_MSG_CAP) {
        return ED25519_ERR_TOO_LONG;
    }
    return ed25519_verify_internal(g_sig_buf, g_msg_buf, (size_t)msg_len, g_pk_buf);
}

WASM_EXPORT LONG ed25519_check_scalar(const BYTE *s_in) {
    if (s_in == NULL) {
        return ED25519_ERR_INVALID;
    }
    return sc_is_canonical(s_in) ? ED25519_OK : ED25519_ERR_BAD_SCALAR;
}
