/*
 * Standalone freestanding wasm32 Base58, Base58Check, and Bech32/Bech32m core.
 *
 * Specifications:
 *   - FIPS 180-4: Secure Hash Standard (SHA-256)
 *   - Bitcoin Base58 / Base58Check encoding with 4-byte double-SHA256 checksum
 *   - BIP-173: Base32 address format for native v0-16 witness outputs (Bech32)
 *   - BIP-350: Bech32m format for v1+ and future SegWit addresses
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define B58_OK                  0
#define B58_ERR_INVALID        -1
#define B58_ERR_BUFFER_SMALL   -2
#define B58_ERR_BAD_CHAR       -3
#define B58_ERR_BAD_LENGTH     -4
#define B58_ERR_BAD_CHECKSUM   -5
#define B58_ERR_MIXED_CASE     -6
#define B58_ERR_BAD_HRP        -7
#define B58_ERR_BAD_SEPARATOR  -8
#define B58_ERR_BAD_PADDING    -9
#define B58_ERR_BAD_WITVER    -10
#define B58_ERR_BAD_WITPROG   -11
#define B58_ERR_OVERFLOW      -12
#define B58_ERR_WRONG_SPEC    -13
#define B58_ERR_HRP_MISMATCH  -14

/* ---- Bech32 encoding identifiers and constants ---- */

#define BECH32_ENC_INVALID      0
#define BECH32_ENC_BECH32       1
#define BECH32_ENC_BECH32M      2

#define BECH32_CONST            0x00000001u
#define BECH32M_CONST           0x2BC830A3u

#define BECH32_MAX_LEN          90u
#define BECH32_MIN_LEN          8u
#define BECH32_MAX_HRP_LEN      83u
#define BECH32_CHECKSUM_LEN     6u

/* ---- Static scratch and working buffers (avoid 64 KiB wasm32 stack) ---- */

#define B58_WORK_CAP            4096u
#define BECH32_WORK_CAP         256u
#define SCRATCH_CAP             8192u

static BYTE g_b58_work[B58_WORK_CAP];
static BYTE g_b58_chk_work[B58_WORK_CAP];
static BYTE g_bech32_expand[BECH32_WORK_CAP];
static BYTE g_bech32_data[BECH32_WORK_CAP];
static BYTE g_bech32_hrp[BECH32_WORK_CAP];
static BYTE g_bech32_chk[BECH32_CHECKSUM_LEN];
static BYTE g_sha_tmp1[32];
static BYTE g_sha_tmp2[32];
static BYTE g_scratch[SCRATCH_CAP];

/* ---- Freestanding memory helpers ---- */

INTERNAL void mem_zero_b(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    for (DWORD i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy_b(BYTE *dst, const BYTE *src, DWORD len) {
    for (DWORD i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL LONG mem_eq_b(const BYTE *a, const BYTE *b, DWORD len) {
    BYTE diff = 0u;
    for (DWORD i = 0; i < len; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1 : 0;
}

/* ---- FIPS 180-4 SHA-256 ---- */

static const DWORD g_sha256_k[64] = {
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
    DWORD state[8];
    QWORD bitlen;
    DWORD buflen;
    BYTE  buf[64];
} SHA256_CTX;

static SHA256_CTX g_sha_ctx;
static DWORD g_sha_w[64];

INTERNAL DWORD rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL void sha256_compress(SHA256_CTX *ctx, const BYTE block[64]) {
    DWORD *w = g_sha_w;
    for (DWORD i = 0; i < 16u; i++) {
        DWORD j = i * 4u;
        w[i] = ((DWORD)block[j] << 24) |
               ((DWORD)block[j + 1u] << 16) |
               ((DWORD)block[j + 2u] << 8) |
               ((DWORD)block[j + 3u]);
    }
    for (DWORD i = 16u; i < 64u; i++) {
        DWORD s0 = rotr32(w[i - 15u], 7u) ^ rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        DWORD s1 = rotr32(w[i - 2u], 17u) ^ rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    DWORD a = ctx->state[0];
    DWORD b = ctx->state[1];
    DWORD c = ctx->state[2];
    DWORD d = ctx->state[3];
    DWORD e = ctx->state[4];
    DWORD f = ctx->state[5];
    DWORD g = ctx->state[6];
    DWORD h = ctx->state[7];

    for (DWORD i = 0; i < 64u; i++) {
        DWORD S1 = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + g_sha256_k[i] + w[i];
        DWORD S0 = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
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

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    ctx->state[5] += f;
    ctx->state[6] += g;
    ctx->state[7] += h;
}

INTERNAL void sha256_ctx_init(SHA256_CTX *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitlen = 0u;
    ctx->buflen = 0u;
}

INTERNAL void sha256_ctx_update(SHA256_CTX *ctx, const BYTE *data, DWORD len) {
    for (DWORD i = 0; i < len; i++) {
        ctx->buf[ctx->buflen++] = data[i];
        if (ctx->buflen == 64u) {
            sha256_compress(ctx, ctx->buf);
            ctx->bitlen += 512u;
            ctx->buflen = 0u;
        }
    }
}

INTERNAL void sha256_ctx_final(SHA256_CTX *ctx, BYTE out[32]) {
    DWORD i = ctx->buflen;
    ctx->bitlen += ((QWORD)ctx->buflen) * 8u;

    ctx->buf[i++] = 0x80u;
    if (i > 56u) {
        while (i < 64u) {
            ctx->buf[i++] = 0u;
        }
        sha256_compress(ctx, ctx->buf);
        i = 0u;
    }
    while (i < 56u) {
        ctx->buf[i++] = 0u;
    }

    for (DWORD k = 0; k < 8u; k++) {
        ctx->buf[56u + k] = (BYTE)(ctx->bitlen >> ((7u - k) * 8u));
    }
    sha256_compress(ctx, ctx->buf);

    for (DWORD k = 0; k < 8u; k++) {
        DWORD v = ctx->state[k];
        out[k * 4u]      = (BYTE)(v >> 24);
        out[k * 4u + 1u] = (BYTE)(v >> 16);
        out[k * 4u + 2u] = (BYTE)(v >> 8);
        out[k * 4u + 3u] = (BYTE)(v);
    }
}

WASM_EXPORT void sha256_init(void) {
    sha256_ctx_init(&g_sha_ctx);
}

WASM_EXPORT LONG sha256_update(const BYTE *data, DWORD len) {
    if (len > 0u && data == NULL) {
        return B58_ERR_INVALID;
    }
    sha256_ctx_update(&g_sha_ctx, data, len);
    return B58_OK;
}

WASM_EXPORT LONG sha256_final(BYTE *out32) {
    if (out32 == NULL) {
        return B58_ERR_INVALID;
    }
    sha256_ctx_final(&g_sha_ctx, out32);
    return B58_OK;
}

WASM_EXPORT LONG sha256_hash(const BYTE *data, DWORD len, BYTE *out32) {
    if (out32 == NULL || (len > 0u && data == NULL)) {
        return B58_ERR_INVALID;
    }
    SHA256_CTX ctx;
    sha256_ctx_init(&ctx);
    if (len > 0u) {
        sha256_ctx_update(&ctx, data, len);
    }
    sha256_ctx_final(&ctx, out32);
    return B58_OK;
}

WASM_EXPORT LONG sha256d_hash(const BYTE *data, DWORD len, BYTE *out32) {
    if (out32 == NULL || (len > 0u && data == NULL)) {
        return B58_ERR_INVALID;
    }
    sha256_hash(data, len, g_sha_tmp1);
    sha256_hash(g_sha_tmp1, 32u, out32);
    return B58_OK;
}

/* ---- Base58 / Base58Check (Bitcoin alphabet) ---- */

static const BYTE g_b58_alphabet[59] =
    "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

static const int8_t g_b58_rev[128] = {
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1, 0, 1, 2, 3, 4, 5, 6, 7, 8,-1,-1,-1,-1,-1,-1,
    -1, 9,10,11,12,13,14,15,16,-1,17,18,19,20,21,-1,
    22,23,24,25,26,27,28,29,30,31,32,-1,-1,-1,-1,-1,
    -1,33,34,35,36,37,38,39,40,41,42,43,-1,44,45,46,
    47,48,49,50,51,52,53,54,55,56,57,-1,-1,-1,-1,-1
};

WASM_EXPORT LONG b58_char_value(BYTE ch) {
    if (ch >= 128u) {
        return -1;
    }
    return (LONG)g_b58_rev[ch];
}

WASM_EXPORT DWORD b58_encode_bound(DWORD in_len) {
    /* Upper bound: ceil(in_len * 138 / 100) + 1 */
    QWORD b = ((QWORD)in_len * 138u) / 100u + 2u;
    if (b > 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return (DWORD)b;
}

WASM_EXPORT DWORD b58_decode_bound(DWORD in_len) {
    /* Upper bound: ceil(in_len * 733 / 1000) + 1 */
    QWORD b = ((QWORD)in_len * 733u) / 1000u + 2u;
    if (b > 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return (DWORD)b;
}

WASM_EXPORT LONG b58_encode(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap) {
    if (out == NULL || (in_len > 0u && in == NULL)) {
        return B58_ERR_INVALID;
    }

    DWORD zeros = 0u;
    while (zeros < in_len && in[zeros] == 0u) {
        zeros++;
    }

    DWORD size = ((in_len - zeros) * 138u) / 100u + 1u;
    if (size > B58_WORK_CAP) {
        return B58_ERR_OVERFLOW;
    }
    mem_zero_b(g_b58_work, size);

    DWORD length = 0u;
    for (DWORD i = zeros; i < in_len; i++) {
        DWORD carry = (DWORD)in[i];
        DWORD j = 0u;
        for (DWORD pos = size; pos > 0u && (carry != 0u || j < length); pos--, j++) {
            DWORD idx = pos - 1u;
            carry += 256u * (DWORD)g_b58_work[idx];
            g_b58_work[idx] = (BYTE)(carry % 58u);
            carry /= 58u;
        }
        if (carry != 0u) {
            return B58_ERR_OVERFLOW;
        }
        length = j;
    }

    DWORD start = size - length;
    while (start < size && g_b58_work[start] == 0u) {
        start++;
    }

    DWORD out_len = zeros + (size - start);
    if (out_len > out_cap) {
        return B58_ERR_BUFFER_SMALL;
    }

    for (DWORD i = 0u; i < zeros; i++) {
        out[i] = (BYTE)'1';
    }
    DWORD pos = zeros;
    for (DWORD i = start; i < size; i++) {
        out[pos++] = g_b58_alphabet[g_b58_work[i]];
    }

    return (LONG)out_len;
}

WASM_EXPORT LONG b58_decode(const BYTE *in, DWORD in_len, BYTE *out, DWORD out_cap) {
    if (out == NULL || (in_len > 0u && in == NULL)) {
        return B58_ERR_INVALID;
    }

    DWORD zeros = 0u;
    while (zeros < in_len && in[zeros] == (BYTE)'1') {
        zeros++;
    }

    DWORD size = ((in_len - zeros) * 733u) / 1000u + 1u;
    if (size > B58_WORK_CAP) {
        return B58_ERR_OVERFLOW;
    }
    mem_zero_b(g_b58_work, size);

    DWORD length = 0u;
    for (DWORD i = zeros; i < in_len; i++) {
        BYTE ch = in[i];
        if (ch >= 128u) {
            return B58_ERR_BAD_CHAR;
        }
        int8_t val = g_b58_rev[ch];
        if (val < 0) {
            return B58_ERR_BAD_CHAR;
        }

        DWORD carry = (DWORD)val;
        DWORD j = 0u;
        for (DWORD pos = size; pos > 0u && (carry != 0u || j < length); pos--, j++) {
            DWORD idx = pos - 1u;
            carry += 58u * (DWORD)g_b58_work[idx];
            g_b58_work[idx] = (BYTE)(carry & 0xFFu);
            carry >>= 8;
        }
        if (carry != 0u) {
            return B58_ERR_OVERFLOW;
        }
        length = j;
    }

    DWORD start = size - length;
    while (start < size && g_b58_work[start] == 0u) {
        start++;
    }

    DWORD out_len = zeros + (size - start);
    if (out_len > out_cap) {
        return B58_ERR_BUFFER_SMALL;
    }

    for (DWORD i = 0u; i < zeros; i++) {
        out[i] = 0u;
    }
    DWORD pos = zeros;
    for (DWORD i = start; i < size; i++) {
        out[pos++] = g_b58_work[i];
    }

    return (LONG)out_len;
}

WASM_EXPORT LONG b58_is_valid(const BYTE *in, DWORD in_len) {
    if (in_len > 0u && in == NULL) {
        return B58_ERR_INVALID;
    }
    for (DWORD i = 0u; i < in_len; i++) {
        BYTE ch = in[i];
        if (ch >= 128u || g_b58_rev[ch] < 0) {
            return 0;
        }
    }
    return 1;
}

WASM_EXPORT LONG b58check_encode(const BYTE *payload, DWORD payload_len,
                                 BYTE *out, DWORD out_cap) {
    if (out == NULL || (payload_len > 0u && payload == NULL)) {
        return B58_ERR_INVALID;
    }
    if (payload_len > B58_WORK_CAP - 4u) {
        return B58_ERR_OVERFLOW;
    }

    if (payload_len > 0u) {
        mem_copy_b(g_b58_chk_work, payload, payload_len);
    }
    sha256d_hash(g_b58_chk_work, payload_len, g_sha_tmp2);
    mem_copy_b(g_b58_chk_work + payload_len, g_sha_tmp2, 4u);

    return b58_encode(g_b58_chk_work, payload_len + 4u, out, out_cap);
}

WASM_EXPORT LONG b58check_encode_versioned(BYTE version,
                                           const BYTE *payload, DWORD payload_len,
                                           BYTE *out, DWORD out_cap) {
    if (out == NULL || (payload_len > 0u && payload == NULL)) {
        return B58_ERR_INVALID;
    }
    if (payload_len > B58_WORK_CAP - 5u) {
        return B58_ERR_OVERFLOW;
    }

    g_b58_chk_work[0] = version;
    if (payload_len > 0u) {
        mem_copy_b(g_b58_chk_work + 1u, payload, payload_len);
    }
    sha256d_hash(g_b58_chk_work, payload_len + 1u, g_sha_tmp2);
    mem_copy_b(g_b58_chk_work + 1u + payload_len, g_sha_tmp2, 4u);

    return b58_encode(g_b58_chk_work, payload_len + 5u, out, out_cap);
}

WASM_EXPORT LONG b58check_decode(const BYTE *in, DWORD in_len,
                                 BYTE *out, DWORD out_cap) {
    if (out == NULL || (in_len > 0u && in == NULL)) {
        return B58_ERR_INVALID;
    }
    LONG decoded = b58_decode(in, in_len, g_b58_chk_work, B58_WORK_CAP);
    if (decoded < 0) {
        return decoded;
    }
    if ((DWORD)decoded < 4u) {
        return B58_ERR_BAD_LENGTH;
    }

    DWORD payload_len = (DWORD)decoded - 4u;
    sha256d_hash(g_b58_chk_work, payload_len, g_sha_tmp2);
    if (!mem_eq_b(g_b58_chk_work + payload_len, g_sha_tmp2, 4u)) {
        return B58_ERR_BAD_CHECKSUM;
    }

    if (payload_len > out_cap) {
        return B58_ERR_BUFFER_SMALL;
    }
    if (payload_len > 0u) {
        mem_copy_b(out, g_b58_chk_work, payload_len);
    }
    return (LONG)payload_len;
}

WASM_EXPORT LONG b58check_decode_versioned(const BYTE *in, DWORD in_len,
                                           BYTE *version_out,
                                           BYTE *out, DWORD out_cap) {
    if (version_out == NULL || out == NULL || (in_len > 0u && in == NULL)) {
        return B58_ERR_INVALID;
    }
    LONG decoded = b58_decode(in, in_len, g_b58_chk_work, B58_WORK_CAP);
    if (decoded < 0) {
        return decoded;
    }
    if ((DWORD)decoded < 5u) {
        return B58_ERR_BAD_LENGTH;
    }

    DWORD full_payload_len = (DWORD)decoded - 4u;
    sha256d_hash(g_b58_chk_work, full_payload_len, g_sha_tmp2);
    if (!mem_eq_b(g_b58_chk_work + full_payload_len, g_sha_tmp2, 4u)) {
        return B58_ERR_BAD_CHECKSUM;
    }

    DWORD body_len = full_payload_len - 1u;
    if (body_len > out_cap) {
        return B58_ERR_BUFFER_SMALL;
    }
    *version_out = g_b58_chk_work[0];
    if (body_len > 0u) {
        mem_copy_b(out, g_b58_chk_work + 1u, body_len);
    }
    return (LONG)body_len;
}

WASM_EXPORT LONG b58check_verify(const BYTE *in, DWORD in_len) {
    if (in == NULL || in_len == 0u) {
        return B58_ERR_INVALID;
    }
    LONG decoded = b58_decode(in, in_len, g_b58_chk_work, B58_WORK_CAP);
    if (decoded < 0) {
        return decoded;
    }
    if ((DWORD)decoded < 4u) {
        return B58_ERR_BAD_LENGTH;
    }
    DWORD payload_len = (DWORD)decoded - 4u;
    sha256d_hash(g_b58_chk_work, payload_len, g_sha_tmp2);
    if (!mem_eq_b(g_b58_chk_work + payload_len, g_sha_tmp2, 4u)) {
        return B58_ERR_BAD_CHECKSUM;
    }
    return B58_OK;
}

/* ---- BIP-173 / BIP-350 Bech32 / Bech32m ---- */

static const BYTE g_bech32_charset[33] = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

static const int8_t g_bech32_rev[128] = {
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    15,-1,10,17,21,20,26,30, 7, 5,-1,-1,-1,-1,-1,-1,
    -1,29,-1,24,13,25, 9, 8,23,-1,18,22,31,27,19,-1,
     1, 0, 3,16,11,28,12,14, 6, 4, 2,-1,-1,-1,-1,-1,
    -1,29,-1,24,13,25, 9, 8,23,-1,18,22,31,27,19,-1,
     1, 0, 3,16,11,28,12,14, 6, 4, 2,-1,-1,-1,-1,-1
};

static const DWORD g_bech32_gen[5] = {
    0x3b6a57b2u, 0x26508e6du, 0x1ea119fau, 0x3d4233ddu, 0x2a1462b3u
};

INTERNAL BYTE ascii_to_lower(BYTE ch) {
    if (ch >= (BYTE)'A' && ch <= (BYTE)'Z') {
        return (BYTE)(ch + 32u);
    }
    return ch;
}

WASM_EXPORT LONG bech32_encoding_const(LONG spec) {
    if (spec == BECH32_ENC_BECH32) {
        return (LONG)BECH32_CONST;
    }
    if (spec == BECH32_ENC_BECH32M) {
        return (LONG)BECH32M_CONST;
    }
    return 0;
}

WASM_EXPORT DWORD bech32_polymod(const BYTE *values, DWORD len) {
    DWORD chk = 1u;
    for (DWORD i = 0u; i < len; i++) {
        DWORD top = chk >> 25;
        chk = ((chk & 0x1ffffffu) << 5) ^ (DWORD)values[i];
        for (DWORD j = 0u; j < 5u; j++) {
            if ((top >> j) & 1u) {
                chk ^= g_bech32_gen[j];
            }
        }
    }
    return chk;
}

INTERNAL LONG bech32_polymod_step(DWORD chk, BYTE v) {
    DWORD top = chk >> 25;
    chk = ((chk & 0x1ffffffu) << 5) ^ (DWORD)v;
    for (DWORD j = 0u; j < 5u; j++) {
        if ((top >> j) & 1u) {
            chk ^= g_bech32_gen[j];
        }
    }
    return (LONG)chk;
}

WASM_EXPORT LONG bech32_hrp_expand(const BYTE *hrp, DWORD hrp_len,
                                   BYTE *out, DWORD out_cap) {
    if (hrp == NULL || out == NULL || hrp_len == 0u || hrp_len > BECH32_MAX_HRP_LEN) {
        return B58_ERR_BAD_HRP;
    }
    DWORD needed = hrp_len * 2u + 1u;
    if (needed > out_cap) {
        return B58_ERR_BUFFER_SMALL;
    }
    for (DWORD i = 0u; i < hrp_len; i++) {
        BYTE ch = hrp[i];
        if (ch < 33u || ch > 126u) {
            return B58_ERR_BAD_HRP;
        }
        out[i] = (BYTE)(ch >> 5);
    }
    out[hrp_len] = 0u;
    for (DWORD i = 0u; i < hrp_len; i++) {
        out[hrp_len + 1u + i] = (BYTE)(hrp[i] & 31u);
    }
    return (LONG)needed;
}

INTERNAL DWORD bech32_hrp_data_polymod(const BYTE *hrp, DWORD hrp_len,
                                       const BYTE *data, DWORD data_len,
                                       DWORD tail_zeros) {
    DWORD chk = 1u;
    for (DWORD i = 0u; i < hrp_len; i++) {
        chk = (DWORD)bech32_polymod_step(chk, (BYTE)(hrp[i] >> 5));
    }
    chk = (DWORD)bech32_polymod_step(chk, 0u);
    for (DWORD i = 0u; i < hrp_len; i++) {
        chk = (DWORD)bech32_polymod_step(chk, (BYTE)(hrp[i] & 31u));
    }
    for (DWORD i = 0u; i < data_len; i++) {
        chk = (DWORD)bech32_polymod_step(chk, data[i]);
    }
    for (DWORD i = 0u; i < tail_zeros; i++) {
        chk = (DWORD)bech32_polymod_step(chk, 0u);
    }
    return chk;
}

WASM_EXPORT LONG bech32_create_checksum(const BYTE *hrp, DWORD hrp_len,
                                        const BYTE *data, DWORD data_len,
                                        LONG spec, BYTE *out6) {
    if (hrp == NULL || out6 == NULL || hrp_len == 0u || hrp_len > BECH32_MAX_HRP_LEN) {
        return B58_ERR_BAD_HRP;
    }
    if (data_len > 0u && data == NULL) {
        return B58_ERR_INVALID;
    }
    DWORD target_const;
    if (spec == BECH32_ENC_BECH32) {
        target_const = BECH32_CONST;
    } else if (spec == BECH32_ENC_BECH32M) {
        target_const = BECH32M_CONST;
    } else {
        return B58_ERR_WRONG_SPEC;
    }

    for (DWORD i = 0u; i < hrp_len; i++) {
        if (hrp[i] < 33u || hrp[i] > 126u) {
            return B58_ERR_BAD_HRP;
        }
        g_bech32_hrp[i] = ascii_to_lower(hrp[i]);
    }
    for (DWORD i = 0u; i < data_len; i++) {
        if (data[i] >= 32u) {
            return B58_ERR_BAD_CHAR;
        }
    }

    DWORD mod = bech32_hrp_data_polymod(g_bech32_hrp, hrp_len, data, data_len, 6u) ^ target_const;
    for (DWORD i = 0u; i < BECH32_CHECKSUM_LEN; i++) {
        out6[i] = (BYTE)((mod >> (5u * (5u - i))) & 31u);
    }
    return B58_OK;
}

WASM_EXPORT LONG bech32_verify_checksum(const BYTE *hrp, DWORD hrp_len,
                                        const BYTE *data_with_chk, DWORD total_len) {
    if (hrp == NULL || data_with_chk == NULL || hrp_len == 0u || hrp_len > BECH32_MAX_HRP_LEN) {
        return BECH32_ENC_INVALID;
    }
    if (total_len < BECH32_CHECKSUM_LEN) {
        return BECH32_ENC_INVALID;
    }
    for (DWORD i = 0u; i < hrp_len; i++) {
        if (hrp[i] < 33u || hrp[i] > 126u) {
            return BECH32_ENC_INVALID;
        }
        g_bech32_hrp[i] = ascii_to_lower(hrp[i]);
    }
    for (DWORD i = 0u; i < total_len; i++) {
        if (data_with_chk[i] >= 32u) {
            return BECH32_ENC_INVALID;
        }
    }
    DWORD check = bech32_hrp_data_polymod(g_bech32_hrp, hrp_len, data_with_chk, total_len, 0u);
    if (check == BECH32_CONST) {
        return BECH32_ENC_BECH32;
    }
    if (check == BECH32M_CONST) {
        return BECH32_ENC_BECH32M;
    }
    return BECH32_ENC_INVALID;
}

WASM_EXPORT LONG bech32_convert_bits(const BYTE *in, DWORD in_len,
                                     DWORD from_bits, DWORD to_bits,
                                     LONG pad,
                                     BYTE *out, DWORD out_cap,
                                     DWORD *out_len_ptr) {
    if (out == NULL || (in_len > 0u && in == NULL)) {
        return B58_ERR_INVALID;
    }
    if (from_bits == 0u || from_bits > 8u || to_bits == 0u || to_bits > 8u) {
        return B58_ERR_INVALID;
    }

    DWORD acc = 0u;
    DWORD bits = 0u;
    DWORD out_len = 0u;
    DWORD maxv = (1u << to_bits) - 1u;
    DWORD max_acc = (1u << (from_bits + to_bits - 1u)) - 1u;

    for (DWORD i = 0u; i < in_len; i++) {
        DWORD value = (DWORD)in[i];
        if ((value >> from_bits) != 0u) {
            return B58_ERR_BAD_CHAR;
        }
        acc = ((acc << from_bits) | value) & max_acc;
        bits += from_bits;
        while (bits >= to_bits) {
            bits -= to_bits;
            if (out_len >= out_cap) {
                return B58_ERR_BUFFER_SMALL;
            }
            out[out_len++] = (BYTE)((acc >> bits) & maxv);
        }
    }

    if (pad != 0) {
        if (bits > 0u) {
            if (out_len >= out_cap) {
                return B58_ERR_BUFFER_SMALL;
            }
            out[out_len++] = (BYTE)((acc << (to_bits - bits)) & maxv);
        }
    } else if (bits >= from_bits || ((acc << (to_bits - bits)) & maxv) != 0u) {
        return B58_ERR_BAD_PADDING;
    }

    if (out_len_ptr != NULL) {
        *out_len_ptr = out_len;
    }
    return (LONG)out_len;
}

WASM_EXPORT LONG bech32_encode_ex(const BYTE *hrp, DWORD hrp_len,
                                  const BYTE *data, DWORD data_len,
                                  LONG spec, DWORD max_len,
                                  BYTE *out, DWORD out_cap) {
    if (hrp == NULL || out == NULL || hrp_len == 0u || hrp_len > BECH32_MAX_HRP_LEN) {
        return B58_ERR_BAD_HRP;
    }
    if (data_len > 0u && data == NULL) {
        return B58_ERR_INVALID;
    }
    if (spec != BECH32_ENC_BECH32 && spec != BECH32_ENC_BECH32M) {
        return B58_ERR_WRONG_SPEC;
    }

    DWORD has_lower = 0u;
    DWORD has_upper = 0u;
    for (DWORD i = 0u; i < hrp_len; i++) {
        BYTE ch = hrp[i];
        if (ch < 33u || ch > 126u) {
            return B58_ERR_BAD_HRP;
        }
        if (ch >= (BYTE)'a' && ch <= (BYTE)'z') {
            has_lower = 1u;
        } else if (ch >= (BYTE)'A' && ch <= (BYTE)'Z') {
            has_upper = 1u;
        }
        g_bech32_expand[i] = ascii_to_lower(ch);
    }
    if (has_lower && has_upper) {
        return B58_ERR_MIXED_CASE;
    }

    DWORD total_len = hrp_len + 1u + data_len + BECH32_CHECKSUM_LEN;
    if (max_len > 0u && total_len > max_len) {
        return B58_ERR_BAD_LENGTH;
    }
    if (total_len > out_cap) {
        return B58_ERR_BUFFER_SMALL;
    }

    LONG rc = bech32_create_checksum(g_bech32_expand, hrp_len, data, data_len,
                                     spec, g_bech32_chk);
    if (rc != B58_OK) {
        return rc;
    }

    DWORD pos = 0u;
    for (DWORD i = 0u; i < hrp_len; i++) {
        out[pos++] = g_bech32_expand[i];
    }
    out[pos++] = (BYTE)'1';
    for (DWORD i = 0u; i < data_len; i++) {
        out[pos++] = g_bech32_charset[data[i]];
    }
    for (DWORD i = 0u; i < BECH32_CHECKSUM_LEN; i++) {
        out[pos++] = g_bech32_charset[g_bech32_chk[i]];
    }
    return (LONG)pos;
}

WASM_EXPORT LONG bech32_encode(const BYTE *hrp, DWORD hrp_len,
                               const BYTE *data, DWORD data_len,
                               LONG spec, BYTE *out, DWORD out_cap) {
    return bech32_encode_ex(hrp, hrp_len, data, data_len, spec,
                            BECH32_MAX_LEN, out, out_cap);
}

WASM_EXPORT LONG bech32_decode_ex(const BYTE *in, DWORD in_len, DWORD max_len,
                                  BYTE *hrp_out, DWORD hrp_cap, DWORD *hrp_len_out,
                                  BYTE *data_out, DWORD data_cap, DWORD *data_len_out) {
    if (in == NULL) {
        return B58_ERR_INVALID;
    }
    if (in_len < BECH32_MIN_LEN) {
        return B58_ERR_BAD_LENGTH;
    }
    if (max_len > 0u && in_len > max_len) {
        return B58_ERR_BAD_LENGTH;
    }

    DWORD has_lower = 0u;
    DWORD has_upper = 0u;
    LONG pos = -1;

    for (DWORD i = 0u; i < in_len; i++) {
        BYTE ch = in[i];
        if (ch < 33u || ch > 126u) {
            return B58_ERR_BAD_CHAR;
        }
        if (ch >= (BYTE)'a' && ch <= (BYTE)'z') {
            has_lower = 1u;
        } else if (ch >= (BYTE)'A' && ch <= (BYTE)'Z') {
            has_upper = 1u;
        }
        if (ch == (BYTE)'1') {
            pos = (LONG)i;
        }
    }

    if (has_lower && has_upper) {
        return B58_ERR_MIXED_CASE;
    }
    if (pos < 0) {
        return B58_ERR_BAD_SEPARATOR;
    }
    DWORD sep = (DWORD)pos;
    if (sep == 0u) {
        return B58_ERR_BAD_HRP;
    }
    if (sep > BECH32_MAX_HRP_LEN) {
        return B58_ERR_BAD_HRP;
    }
    if (sep + 1u + BECH32_CHECKSUM_LEN > in_len) {
        return B58_ERR_BAD_LENGTH;
    }

    DWORD hrp_len = sep;
    DWORD total_data_len = in_len - sep - 1u;
    if (total_data_len > BECH32_WORK_CAP) {
        return B58_ERR_OVERFLOW;
    }

    for (DWORD i = 0u; i < hrp_len; i++) {
        g_bech32_expand[i] = ascii_to_lower(in[i]);
    }
    for (DWORD i = 0u; i < total_data_len; i++) {
        BYTE ch = in[sep + 1u + i];
        int8_t d = g_bech32_rev[ch];
        if (d < 0) {
            return B58_ERR_BAD_CHAR;
        }
        g_bech32_data[i] = (BYTE)d;
    }

    LONG enc = bech32_verify_checksum(g_bech32_expand, hrp_len, g_bech32_data, total_data_len);
    if (enc == BECH32_ENC_INVALID) {
        return B58_ERR_BAD_CHECKSUM;
    }

    DWORD payload_len = total_data_len - BECH32_CHECKSUM_LEN;
    if (hrp_out != NULL) {
        if (hrp_len > hrp_cap) {
            return B58_ERR_BUFFER_SMALL;
        }
        mem_copy_b(hrp_out, g_bech32_expand, hrp_len);
    }
    if (hrp_len_out != NULL) {
        *hrp_len_out = hrp_len;
    }
    if (data_out != NULL) {
        if (payload_len > data_cap) {
            return B58_ERR_BUFFER_SMALL;
        }
        if (payload_len > 0u) {
            mem_copy_b(data_out, g_bech32_data, payload_len);
        }
    }
    if (data_len_out != NULL) {
        *data_len_out = payload_len;
    }
    return enc;
}

WASM_EXPORT LONG bech32_decode(const BYTE *in, DWORD in_len,
                               BYTE *hrp_out, DWORD hrp_cap, DWORD *hrp_len_out,
                               BYTE *data_out, DWORD data_cap, DWORD *data_len_out) {
    return bech32_decode_ex(in, in_len, BECH32_MAX_LEN,
                            hrp_out, hrp_cap, hrp_len_out,
                            data_out, data_cap, data_len_out);
}

WASM_EXPORT LONG bech32_segwit_encode(const BYTE *hrp, DWORD hrp_len,
                                      BYTE witver,
                                      const BYTE *witprog, DWORD witprog_len,
                                      BYTE *out, DWORD out_cap) {
    if (hrp == NULL || witprog == NULL || out == NULL) {
        return B58_ERR_INVALID;
    }
    if (witver > 16u) {
        return B58_ERR_BAD_WITVER;
    }
    if (witprog_len < 2u || witprog_len > 40u) {
        return B58_ERR_BAD_WITPROG;
    }
    if (witver == 0u && witprog_len != 20u && witprog_len != 32u) {
        return B58_ERR_BAD_WITPROG;
    }

    BYTE buf[70];
    DWORD conv_len = 0u;
    buf[0] = witver;
    LONG rc = bech32_convert_bits(witprog, witprog_len, 8u, 5u, 1,
                                  buf + 1u, 69u, &conv_len);
    if (rc < 0) {
        return rc;
    }
    LONG spec = (witver == 0u) ? BECH32_ENC_BECH32 : BECH32_ENC_BECH32M;
    return bech32_encode(hrp, hrp_len, buf, conv_len + 1u, spec, out, out_cap);
}

WASM_EXPORT LONG bech32_segwit_decode(const BYTE *hrp, DWORD hrp_len,
                                      const BYTE *addr, DWORD addr_len,
                                      BYTE *witver_out,
                                      BYTE *witprog_out, DWORD witprog_cap,
                                      DWORD *witprog_len_out) {
    if (hrp == NULL || addr == NULL || hrp_len == 0u || hrp_len > BECH32_MAX_HRP_LEN) {
        return B58_ERR_INVALID;
    }

    DWORD has_lower = 0u;
    DWORD has_upper = 0u;
    BYTE expected_hrp[BECH32_MAX_HRP_LEN];
    for (DWORD i = 0u; i < hrp_len; i++) {
        BYTE ch = hrp[i];
        if (ch < 33u || ch > 126u) {
            return B58_ERR_BAD_HRP;
        }
        if (ch >= (BYTE)'a' && ch <= (BYTE)'z') {
            has_lower = 1u;
        } else if (ch >= (BYTE)'A' && ch <= (BYTE)'Z') {
            has_upper = 1u;
        }
        expected_hrp[i] = ascii_to_lower(ch);
    }
    if (has_lower && has_upper) {
        return B58_ERR_MIXED_CASE;
    }

    BYTE dec_hrp[BECH32_MAX_HRP_LEN];
    BYTE dec_data[BECH32_MAX_LEN];
    DWORD dec_hrp_len = 0u;
    DWORD dec_data_len = 0u;

    LONG enc = bech32_decode(addr, addr_len,
                             dec_hrp, BECH32_MAX_HRP_LEN, &dec_hrp_len,
                             dec_data, BECH32_MAX_LEN, &dec_data_len);
    if (enc < 0) {
        return enc;
    }
    if (dec_hrp_len != hrp_len || !mem_eq_b(dec_hrp, expected_hrp, hrp_len)) {
        return B58_ERR_HRP_MISMATCH;
    }
    if (dec_data_len < 1u) {
        return B58_ERR_BAD_LENGTH;
    }
    BYTE witver = dec_data[0];
    if (witver > 16u) {
        return B58_ERR_BAD_WITVER;
    }

    BYTE prog[64];
    DWORD prog_len = 0u;
    LONG rc = bech32_convert_bits(dec_data + 1u, dec_data_len - 1u, 5u, 8u, 0,
                                  prog, 64u, &prog_len);
    if (rc < 0) {
        return rc;
    }
    if (prog_len < 2u || prog_len > 40u) {
        return B58_ERR_BAD_WITPROG;
    }
    if (witver == 0u) {
        if (prog_len != 20u && prog_len != 32u) {
            return B58_ERR_BAD_WITPROG;
        }
        if (enc != BECH32_ENC_BECH32) {
            return B58_ERR_WRONG_SPEC;
        }
    } else {
        if (enc != BECH32_ENC_BECH32M) {
            return B58_ERR_WRONG_SPEC;
        }
    }

    if (witver_out != NULL) {
        *witver_out = witver;
    }
    if (witprog_out != NULL) {
        if (prog_len > witprog_cap) {
            return B58_ERR_BUFFER_SMALL;
        }
        mem_copy_b(witprog_out, prog, prog_len);
    }
    if (witprog_len_out != NULL) {
        *witprog_len_out = prog_len;
    }
    return enc;
}

/* ---- Utility / scratch exports ---- */

WASM_EXPORT BYTE *b58b32_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD b58b32_scratch_size(void) {
    return SCRATCH_CAP;
}

WASM_EXPORT DWORD b58b32_version(void) {
    return 0x00010000u;
}
