/*
 * Standalone freestanding wasm32 WireGuard packet codec, BLAKE2s MAC1/MAC2,
 * and RFC 6479 2048-bit sliding-window anti-replay filter.
 *
 * Origins / standards:
 *   - WireGuard protocol whitepaper (Jason A. Donenfeld, Section 5.4):
 *       Type 1: Handshake Initiation  (148 bytes)
 *       Type 2: Handshake Response    ( 92 bytes)
 *       Type 3: Cookie Reply          ( 64 bytes)
 *       Type 4: Transport Data        ( 16 B header + 16 B-aligned payload + 16 B tag)
 *   - RFC 7693: The BLAKE2 Cryptographic Hash and Message Authentication Code (MAC)
 *       BLAKE2s (32-bit words, 10 rounds, up to 32 B key, 1..32 B digest)
 *       WireGuard label derivations: "mac1----" and "cookie--"
 *   - RFC 6479: IPsec Anti-Replay Algorithm without Bit Shifting
 *       2048-bit sliding window over 64-bit packet counters
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers and replay state pool are static (64 KiB wasm32 stack limit).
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

/* ---- Version and constants ---- */

#define WG_CODEC_VERSION      0x00010000u

#define WG_MSG_INITIATION     1u
#define WG_MSG_RESPONSE       2u
#define WG_MSG_COOKIE         3u
#define WG_MSG_DATA           4u

#define WG_SIZE_INITIATION    148u
#define WG_SIZE_RESPONSE      92u
#define WG_SIZE_COOKIE        64u
#define WG_SIZE_DATA_HEADER   16u
#define WG_SIZE_TAG           16u
#define WG_SIZE_DATA_MIN      (WG_SIZE_DATA_HEADER + WG_SIZE_TAG)
#define WG_DATA_PAD_ALIGN     16u

#define WG_SIZE_KEY           32u
#define WG_SIZE_MAC           16u
#define WG_SIZE_COOKIE_VALUE  16u
#define WG_SIZE_NONCE         24u
#define WG_SIZE_TIMESTAMP     12u
#define WG_SIZE_ENC_STATIC    (WG_SIZE_KEY + WG_SIZE_TAG)
#define WG_SIZE_ENC_TIMESTAMP (WG_SIZE_TIMESTAMP + WG_SIZE_TAG)
#define WG_SIZE_ENC_NOTHING   WG_SIZE_TAG
#define WG_SIZE_ENC_COOKIE    (WG_SIZE_COOKIE_VALUE + WG_SIZE_TAG)

#define WG_INIT_MAC1_OFFSET   116u
#define WG_INIT_MAC2_OFFSET   132u
#define WG_RESP_MAC1_OFFSET   60u
#define WG_RESP_MAC2_OFFSET   76u

/* Error codes for packet validation and pack/unpack */
#define WG_ERR_NULL_OR_SHORT  (-1)
#define WG_ERR_BAD_TYPE       (-2)
#define WG_ERR_BAD_RESERVED   (-3)
#define WG_ERR_BAD_LENGTH     (-4)
#define WG_ERR_BAD_PARAM      (-5)
#define WG_ERR_BAD_COUNTER    (-6)
#define WG_ERR_MAC_MISMATCH   (-7)

/* BLAKE2s constants (RFC 7693) */
#define BLAKE2S_BLOCK_BYTES   64u
#define BLAKE2S_OUT_BYTES     32u
#define BLAKE2S_KEY_BYTES     32u

/* RFC 6479 2048-bit sliding window */
#define WG_REPLAY_WINDOW_BITS 2048u
#define WG_REPLAY_WORDS       (WG_REPLAY_WINDOW_BITS / 64u) /* 32 x uint64_t */
#define WG_REPLAY_POOL_SIZE   16u
#define WG_COUNTER_MAX        0xFFFFFFFFFFFFFFFFULL

#define WG_REPLAY_ACCEPT      1
#define WG_REPLAY_DUP         0
#define WG_REPLAY_TOO_OLD     (-1)
#define WG_REPLAY_OVERFLOW    (-2)
#define WG_REPLAY_BAD_HANDLE  (-3)

/* ---- Scratch buffer for JS/wasm interop ---- */

#define WG_SCRATCH_CAP        16384u
static BYTE g_scratch[WG_SCRATCH_CAP];

/* ---- Data structures ---- */

typedef struct {
    DWORD h[8];
    DWORD t[2];
    DWORD f[2];
    BYTE  buf[BLAKE2S_BLOCK_BYTES];
    DWORD buflen;
    DWORD outlen;
} wg_blake2s_ctx;

typedef struct {
    DWORD initialized;
    DWORD _pad;
    QWORD last_counter;
    QWORD accepted_count;
    QWORD rejected_dup_count;
    QWORD rejected_old_count;
    QWORD bitmap[WG_REPLAY_WORDS];
} wg_replay_state;

typedef struct {
    DWORD sender_index;
    BYTE  unencrypted_ephemeral[WG_SIZE_KEY];
    BYTE  encrypted_static[WG_SIZE_ENC_STATIC];
    BYTE  encrypted_timestamp[WG_SIZE_ENC_TIMESTAMP];
    BYTE  mac1[WG_SIZE_MAC];
    BYTE  mac2[WG_SIZE_MAC];
} wg_init_pkt;

typedef struct {
    DWORD sender_index;
    DWORD receiver_index;
    BYTE  unencrypted_ephemeral[WG_SIZE_KEY];
    BYTE  encrypted_nothing[WG_SIZE_ENC_NOTHING];
    BYTE  mac1[WG_SIZE_MAC];
    BYTE  mac2[WG_SIZE_MAC];
} wg_resp_pkt;

typedef struct {
    DWORD receiver_index;
    BYTE  nonce[WG_SIZE_NONCE];
    BYTE  encrypted_cookie[WG_SIZE_ENC_COOKIE];
} wg_cookie_pkt;

/* Static state pool for simple handle-based JS usage */
static wg_replay_state g_replay_pool[WG_REPLAY_POOL_SIZE];
static wg_blake2s_ctx  g_b2s_ctx;
static BYTE            g_b2s_block[BLAKE2S_BLOCK_BYTES];

/* ---- Volatile memory helpers (prevent clang emitting memcpy/memset imports) ---- */

INTERNAL void wg_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void wg_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD wg_ct_eq(const BYTE *a, const BYTE *b, size_t n) {
    BYTE diff = 0u;
    size_t i;
    for (i = 0u; i < n; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1u : 0u;
}

INTERNAL DWORD wg_load_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void wg_store_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL QWORD wg_load_le64(const BYTE *p) {
    return ((QWORD)wg_load_le32(p))
         | ((QWORD)wg_load_le32(p + 4u) << 32);
}

INTERNAL void wg_store_le64(BYTE *p, QWORD v) {
    wg_store_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    wg_store_le32(p + 4u, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

INTERNAL DWORD wg_rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

/* ---- RFC 7693 BLAKE2s tables ---- */

static const DWORD g_b2s_iv[8] = {
    0x6A09E667u, 0xBB67AE85u, 0x3C6EF372u, 0xA54FF53Au,
    0x510E527Fu, 0x9B05688Cu, 0x1F83D9ABu, 0x5BE0CD19u
};

static const BYTE g_b2s_sigma[10][16] = {
    {  0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15 },
    { 14, 10,  4,  8,  9, 15, 13,  6,  1, 12,  0,  2, 11,  7,  5,  3 },
    { 11,  8, 12,  0,  5,  2, 15, 13, 10, 14,  3,  6,  7,  1,  9,  4 },
    {  7,  9,  3,  1, 13, 12, 11, 14,  2,  6,  5, 10,  4,  0, 15,  8 },
    {  9,  0,  5,  7,  2,  4, 10, 15, 14,  1, 11, 12,  6,  8,  3, 13 },
    {  2, 12,  6, 10,  0, 11,  8,  3,  4, 13,  7,  5, 15, 14,  1,  9 },
    { 12,  5,  1, 15, 14, 13,  4, 10,  0,  7,  6,  3,  9,  2,  8, 11 },
    { 13, 11,  7, 14, 12,  1,  3,  9,  5,  0, 15,  4,  8,  6,  2, 10 },
    {  6, 15, 14,  9, 11,  3,  0,  8, 12,  2, 13,  7,  1,  4, 10,  5 },
    { 10,  2,  8,  4,  7,  6,  1,  5, 15, 11,  9, 14,  3, 12, 13,  0 }
};

static const BYTE g_wg_label_mac1[8]   = { 'm', 'a', 'c', '1', '-', '-', '-', '-' };
static const BYTE g_wg_label_cookie[8] = { 'c', 'o', 'o', 'k', 'i', 'e', '-', '-' };

/* ---- RFC 7693 BLAKE2s core ---- */

INTERNAL void b2s_increment_counter(wg_blake2s_ctx *ctx, DWORD inc) {
    ctx->t[0] += inc;
    if (ctx->t[0] < inc) {
        ctx->t[1] += 1u;
    }
}

#define B2S_G(r, i, a, b, c, d)                                  \
    do {                                                         \
        a = a + b + m[g_b2s_sigma[r][2u * (i) + 0u]];            \
        d = wg_rotr32(d ^ a, 16u);                               \
        c = c + d;                                               \
        b = wg_rotr32(b ^ c, 12u);                               \
        a = a + b + m[g_b2s_sigma[r][2u * (i) + 1u]];            \
        d = wg_rotr32(d ^ a, 8u);                                \
        c = c + d;                                               \
        b = wg_rotr32(b ^ c, 7u);                                \
    } while (0)

INTERNAL void b2s_compress(wg_blake2s_ctx *ctx, const BYTE block[BLAKE2S_BLOCK_BYTES]) {
    DWORD m[16];
    DWORD v[16];
    DWORD i;
    DWORD r;

    for (i = 0u; i < 16u; i++) {
        m[i] = wg_load_le32(block + i * 4u);
    }
    for (i = 0u; i < 8u; i++) {
        v[i] = ctx->h[i];
        v[i + 8u] = g_b2s_iv[i];
    }

    v[12] ^= ctx->t[0];
    v[13] ^= ctx->t[1];
    v[14] ^= ctx->f[0];
    v[15] ^= ctx->f[1];

    for (r = 0u; r < 10u; r++) {
        B2S_G(r, 0u, v[0], v[4], v[8],  v[12]);
        B2S_G(r, 1u, v[1], v[5], v[9],  v[13]);
        B2S_G(r, 2u, v[2], v[6], v[10], v[14]);
        B2S_G(r, 3u, v[3], v[7], v[11], v[15]);
        B2S_G(r, 4u, v[0], v[5], v[10], v[15]);
        B2S_G(r, 5u, v[1], v[6], v[11], v[12]);
        B2S_G(r, 6u, v[2], v[7], v[8],  v[13]);
        B2S_G(r, 7u, v[3], v[4], v[9],  v[14]);
    }

    for (i = 0u; i < 8u; i++) {
        ctx->h[i] ^= v[i] ^ v[i + 8u];
    }
}

#undef B2S_G

INTERNAL LONG b2s_init(wg_blake2s_ctx *ctx, DWORD outlen, const BYTE *key, DWORD keylen) {
    DWORD i;
    if (!ctx || outlen == 0u || outlen > BLAKE2S_OUT_BYTES) {
        return WG_ERR_BAD_PARAM;
    }
    if (keylen > BLAKE2S_KEY_BYTES || (keylen > 0u && !key)) {
        return WG_ERR_BAD_PARAM;
    }

    wg_memzero(ctx, sizeof(*ctx));
    for (i = 0u; i < 8u; i++) {
        ctx->h[i] = g_b2s_iv[i];
    }
    /* Parameter block word 0: fanout=1, depth=1, keylen, outlen */
    ctx->h[0] ^= 0x01010000u ^ (keylen << 8) ^ outlen;
    ctx->outlen = outlen;

    if (keylen > 0u) {
        wg_memzero(g_b2s_block, BLAKE2S_BLOCK_BYTES);
        wg_memcpy(g_b2s_block, key, keylen);
        wg_memcpy(ctx->buf, g_b2s_block, BLAKE2S_BLOCK_BYTES);
        ctx->buflen = BLAKE2S_BLOCK_BYTES;
        wg_memzero(g_b2s_block, BLAKE2S_BLOCK_BYTES);
    }
    return 0;
}

INTERNAL LONG b2s_update(wg_blake2s_ctx *ctx, const BYTE *in, DWORD inlen) {
    DWORD pos = 0u;
    if (!ctx) {
        return WG_ERR_BAD_PARAM;
    }
    if (inlen == 0u) {
        return 0;
    }
    if (!in) {
        return WG_ERR_BAD_PARAM;
    }

    while (pos < inlen) {
        if (ctx->buflen == BLAKE2S_BLOCK_BYTES) {
            b2s_increment_counter(ctx, BLAKE2S_BLOCK_BYTES);
            b2s_compress(ctx, ctx->buf);
            ctx->buflen = 0u;
        }
        {
            DWORD avail = BLAKE2S_BLOCK_BYTES - ctx->buflen;
            DWORD take = inlen - pos;
            if (take > avail) {
                take = avail;
            }
            wg_memcpy(ctx->buf + ctx->buflen, in + pos, take);
            ctx->buflen += take;
            pos += take;
        }
    }
    return 0;
}

INTERNAL LONG b2s_final(wg_blake2s_ctx *ctx, BYTE *out) {
    BYTE digest[BLAKE2S_OUT_BYTES];
    DWORD i;
    if (!ctx || !out || ctx->outlen == 0u || ctx->outlen > BLAKE2S_OUT_BYTES) {
        return WG_ERR_BAD_PARAM;
    }

    b2s_increment_counter(ctx, ctx->buflen);
    ctx->f[0] = 0xFFFFFFFFu;
    if (ctx->buflen < BLAKE2S_BLOCK_BYTES) {
        wg_memzero(ctx->buf + ctx->buflen, BLAKE2S_BLOCK_BYTES - ctx->buflen);
    }
    b2s_compress(ctx, ctx->buf);

    for (i = 0u; i < 8u; i++) {
        wg_store_le32(digest + i * 4u, ctx->h[i]);
    }
    wg_memcpy(out, digest, ctx->outlen);
    wg_memzero(digest, sizeof(digest));
    wg_memzero(ctx, sizeof(*ctx));
    return 0;
}

/* ---- Exported utilities and metadata ---- */

WASM_EXPORT DWORD wg_version(void) {
    return WG_CODEC_VERSION;
}

WASM_EXPORT BYTE *wg_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD wg_scratch_cap(void) {
    return WG_SCRATCH_CAP;
}

WASM_EXPORT DWORD wg_msg_size(DWORD msg_type) {
    switch (msg_type) {
        case WG_MSG_INITIATION: return WG_SIZE_INITIATION;
        case WG_MSG_RESPONSE:   return WG_SIZE_RESPONSE;
        case WG_MSG_COOKIE:     return WG_SIZE_COOKIE;
        case WG_MSG_DATA:       return WG_SIZE_DATA_MIN;
        default:                return 0u;
    }
}

WASM_EXPORT DWORD wg_data_padded_len(DWORD plain_len) {
    return (plain_len + (WG_DATA_PAD_ALIGN - 1u)) & ~(WG_DATA_PAD_ALIGN - 1u);
}

WASM_EXPORT DWORD wg_data_wire_len(DWORD plain_len) {
    DWORD padded = wg_data_padded_len(plain_len);
    if (padded < plain_len) {
        return 0u;
    }
    if (padded > 0xFFFFFFFFu - WG_SIZE_DATA_MIN) {
        return 0u;
    }
    return WG_SIZE_DATA_HEADER + padded + WG_SIZE_TAG;
}

/* ---- Exported BLAKE2s and WireGuard MAC1/MAC2 helpers ---- */

WASM_EXPORT LONG wg_blake2s_init(DWORD outlen, const BYTE *key, DWORD keylen) {
    return b2s_init(&g_b2s_ctx, outlen, key, keylen);
}

WASM_EXPORT LONG wg_blake2s_update(const BYTE *in, DWORD inlen) {
    return b2s_update(&g_b2s_ctx, in, inlen);
}

WASM_EXPORT LONG wg_blake2s_final(BYTE *out) {
    return b2s_final(&g_b2s_ctx, out);
}

WASM_EXPORT LONG wg_blake2s_mac(
    BYTE *out,
    DWORD outlen,
    const BYTE *key,
    DWORD keylen,
    const BYTE *in,
    DWORD inlen
) {
    LONG rc;
    if (!out) {
        return WG_ERR_BAD_PARAM;
    }
    rc = b2s_init(&g_b2s_ctx, outlen, key, keylen);
    if (rc != 0) {
        return rc;
    }
    rc = b2s_update(&g_b2s_ctx, in, inlen);
    if (rc != 0) {
        return rc;
    }
    return b2s_final(&g_b2s_ctx, out);
}

WASM_EXPORT LONG wg_blake2s_hash(BYTE *out, DWORD outlen, const BYTE *in, DWORD inlen) {
    return wg_blake2s_mac(out, outlen, NULL, 0u, in, inlen);
}

WASM_EXPORT LONG wg_blake2s_256(BYTE *out32, const BYTE *in, DWORD inlen) {
    return wg_blake2s_mac(out32, BLAKE2S_OUT_BYTES, NULL, 0u, in, inlen);
}

WASM_EXPORT LONG wg_derive_mac1_key(BYTE *out32, const BYTE *static_pub32) {
    LONG rc;
    if (!out32 || !static_pub32) {
        return WG_ERR_BAD_PARAM;
    }
    rc = b2s_init(&g_b2s_ctx, BLAKE2S_OUT_BYTES, NULL, 0u);
    if (rc != 0) {
        return rc;
    }
    rc = b2s_update(&g_b2s_ctx, g_wg_label_mac1, sizeof(g_wg_label_mac1));
    if (rc != 0) {
        return rc;
    }
    rc = b2s_update(&g_b2s_ctx, static_pub32, WG_SIZE_KEY);
    if (rc != 0) {
        return rc;
    }
    return b2s_final(&g_b2s_ctx, out32);
}

WASM_EXPORT LONG wg_derive_cookie_key(BYTE *out32, const BYTE *static_pub32) {
    LONG rc;
    if (!out32 || !static_pub32) {
        return WG_ERR_BAD_PARAM;
    }
    rc = b2s_init(&g_b2s_ctx, BLAKE2S_OUT_BYTES, NULL, 0u);
    if (rc != 0) {
        return rc;
    }
    rc = b2s_update(&g_b2s_ctx, g_wg_label_cookie, sizeof(g_wg_label_cookie));
    if (rc != 0) {
        return rc;
    }
    rc = b2s_update(&g_b2s_ctx, static_pub32, WG_SIZE_KEY);
    if (rc != 0) {
        return rc;
    }
    return b2s_final(&g_b2s_ctx, out32);
}

WASM_EXPORT LONG wg_mac1_compute(BYTE *out16, const BYTE *mac1_key32, const BYTE *msg, DWORD msg_len) {
    if (!out16 || !mac1_key32 || !msg) {
        return WG_ERR_BAD_PARAM;
    }
    return wg_blake2s_mac(out16, WG_SIZE_MAC, mac1_key32, WG_SIZE_KEY, msg, msg_len);
}

WASM_EXPORT LONG wg_mac2_compute(BYTE *out16, const BYTE *cookie16, const BYTE *msg, DWORD msg_len) {
    if (!out16 || !cookie16 || !msg) {
        return WG_ERR_BAD_PARAM;
    }
    return wg_blake2s_mac(out16, WG_SIZE_MAC, cookie16, WG_SIZE_COOKIE_VALUE, msg, msg_len);
}

WASM_EXPORT DWORD wg_const_time_eq(const BYTE *a, const BYTE *b, DWORD len) {
    if (!a || !b) {
        return 0u;
    }
    return wg_ct_eq(a, b, len);
}

/* ---- WireGuard packet validator ---- */

WASM_EXPORT LONG wg_validate_packet(const BYTE *buf, DWORD len) {
    BYTE msg_type;
    if (!buf || len < 4u) {
        return WG_ERR_NULL_OR_SHORT;
    }
    msg_type = buf[0];
    if (buf[1] != 0u || buf[2] != 0u || buf[3] != 0u) {
        return WG_ERR_BAD_RESERVED;
    }

    switch (msg_type) {
        case WG_MSG_INITIATION:
            return len == WG_SIZE_INITIATION ? (LONG)WG_MSG_INITIATION : WG_ERR_BAD_LENGTH;
        case WG_MSG_RESPONSE:
            return len == WG_SIZE_RESPONSE ? (LONG)WG_MSG_RESPONSE : WG_ERR_BAD_LENGTH;
        case WG_MSG_COOKIE:
            return len == WG_SIZE_COOKIE ? (LONG)WG_MSG_COOKIE : WG_ERR_BAD_LENGTH;
        case WG_MSG_DATA:
            if (len < WG_SIZE_DATA_MIN || (len & (WG_DATA_PAD_ALIGN - 1u)) != 0u) {
                return WG_ERR_BAD_LENGTH;
            }
            return (LONG)WG_MSG_DATA;
        default:
            return WG_ERR_BAD_TYPE;
    }
}

WASM_EXPORT DWORD wg_packet_type(const BYTE *buf, DWORD len) {
    LONG rc = wg_validate_packet(buf, len);
    return rc > 0 ? (DWORD)rc : 0u;
}

/* ---- Type 1: Handshake Initiation (148 B) ---- */

WASM_EXPORT LONG wg_pack_initiation(
    BYTE *out148,
    DWORD sender_index,
    const BYTE *ephemeral32,
    const BYTE *enc_static48,
    const BYTE *enc_timestamp28,
    const BYTE *mac1_16,
    const BYTE *mac2_16
) {
    if (!out148 || !ephemeral32 || !enc_static48 || !enc_timestamp28) {
        return WG_ERR_BAD_PARAM;
    }
    out148[0] = (BYTE)WG_MSG_INITIATION;
    out148[1] = 0u;
    out148[2] = 0u;
    out148[3] = 0u;
    wg_store_le32(out148 + 4u, sender_index);
    wg_memcpy(out148 + 8u, ephemeral32, WG_SIZE_KEY);
    wg_memcpy(out148 + 40u, enc_static48, WG_SIZE_ENC_STATIC);
    wg_memcpy(out148 + 88u, enc_timestamp28, WG_SIZE_ENC_TIMESTAMP);
    if (mac1_16) {
        wg_memcpy(out148 + WG_INIT_MAC1_OFFSET, mac1_16, WG_SIZE_MAC);
    } else {
        wg_memzero(out148 + WG_INIT_MAC1_OFFSET, WG_SIZE_MAC);
    }
    if (mac2_16) {
        wg_memcpy(out148 + WG_INIT_MAC2_OFFSET, mac2_16, WG_SIZE_MAC);
    } else {
        wg_memzero(out148 + WG_INIT_MAC2_OFFSET, WG_SIZE_MAC);
    }
    return (LONG)WG_SIZE_INITIATION;
}

WASM_EXPORT LONG wg_unpack_initiation(const BYTE *in148, DWORD len, wg_init_pkt *out) {
    LONG v = wg_validate_packet(in148, len);
    if (v != (LONG)WG_MSG_INITIATION) {
        return v < 0 ? v : WG_ERR_BAD_TYPE;
    }
    if (!out) {
        return WG_ERR_BAD_PARAM;
    }
    out->sender_index = wg_load_le32(in148 + 4u);
    wg_memcpy(out->unencrypted_ephemeral, in148 + 8u, WG_SIZE_KEY);
    wg_memcpy(out->encrypted_static, in148 + 40u, WG_SIZE_ENC_STATIC);
    wg_memcpy(out->encrypted_timestamp, in148 + 88u, WG_SIZE_ENC_TIMESTAMP);
    wg_memcpy(out->mac1, in148 + WG_INIT_MAC1_OFFSET, WG_SIZE_MAC);
    wg_memcpy(out->mac2, in148 + WG_INIT_MAC2_OFFSET, WG_SIZE_MAC);
    return 0;
}

/* ---- Type 2: Handshake Response (92 B) ---- */

WASM_EXPORT LONG wg_pack_response(
    BYTE *out92,
    DWORD sender_index,
    DWORD receiver_index,
    const BYTE *ephemeral32,
    const BYTE *enc_nothing16,
    const BYTE *mac1_16,
    const BYTE *mac2_16
) {
    if (!out92 || !ephemeral32 || !enc_nothing16) {
        return WG_ERR_BAD_PARAM;
    }
    out92[0] = (BYTE)WG_MSG_RESPONSE;
    out92[1] = 0u;
    out92[2] = 0u;
    out92[3] = 0u;
    wg_store_le32(out92 + 4u, sender_index);
    wg_store_le32(out92 + 8u, receiver_index);
    wg_memcpy(out92 + 12u, ephemeral32, WG_SIZE_KEY);
    wg_memcpy(out92 + 44u, enc_nothing16, WG_SIZE_ENC_NOTHING);
    if (mac1_16) {
        wg_memcpy(out92 + WG_RESP_MAC1_OFFSET, mac1_16, WG_SIZE_MAC);
    } else {
        wg_memzero(out92 + WG_RESP_MAC1_OFFSET, WG_SIZE_MAC);
    }
    if (mac2_16) {
        wg_memcpy(out92 + WG_RESP_MAC2_OFFSET, mac2_16, WG_SIZE_MAC);
    } else {
        wg_memzero(out92 + WG_RESP_MAC2_OFFSET, WG_SIZE_MAC);
    }
    return (LONG)WG_SIZE_RESPONSE;
}

WASM_EXPORT LONG wg_unpack_response(const BYTE *in92, DWORD len, wg_resp_pkt *out) {
    LONG v = wg_validate_packet(in92, len);
    if (v != (LONG)WG_MSG_RESPONSE) {
        return v < 0 ? v : WG_ERR_BAD_TYPE;
    }
    if (!out) {
        return WG_ERR_BAD_PARAM;
    }
    out->sender_index = wg_load_le32(in92 + 4u);
    out->receiver_index = wg_load_le32(in92 + 8u);
    wg_memcpy(out->unencrypted_ephemeral, in92 + 12u, WG_SIZE_KEY);
    wg_memcpy(out->encrypted_nothing, in92 + 44u, WG_SIZE_ENC_NOTHING);
    wg_memcpy(out->mac1, in92 + WG_RESP_MAC1_OFFSET, WG_SIZE_MAC);
    wg_memcpy(out->mac2, in92 + WG_RESP_MAC2_OFFSET, WG_SIZE_MAC);
    return 0;
}

/* ---- Type 3: Cookie Reply (64 B) ---- */

WASM_EXPORT LONG wg_pack_cookie(
    BYTE *out64,
    DWORD receiver_index,
    const BYTE *nonce24,
    const BYTE *enc_cookie32
) {
    if (!out64 || !nonce24 || !enc_cookie32) {
        return WG_ERR_BAD_PARAM;
    }
    out64[0] = (BYTE)WG_MSG_COOKIE;
    out64[1] = 0u;
    out64[2] = 0u;
    out64[3] = 0u;
    wg_store_le32(out64 + 4u, receiver_index);
    wg_memcpy(out64 + 8u, nonce24, WG_SIZE_NONCE);
    wg_memcpy(out64 + 32u, enc_cookie32, WG_SIZE_ENC_COOKIE);
    return (LONG)WG_SIZE_COOKIE;
}

WASM_EXPORT LONG wg_unpack_cookie(const BYTE *in64, DWORD len, wg_cookie_pkt *out) {
    LONG v = wg_validate_packet(in64, len);
    if (v != (LONG)WG_MSG_COOKIE) {
        return v < 0 ? v : WG_ERR_BAD_TYPE;
    }
    if (!out) {
        return WG_ERR_BAD_PARAM;
    }
    out->receiver_index = wg_load_le32(in64 + 4u);
    wg_memcpy(out->nonce, in64 + 8u, WG_SIZE_NONCE);
    wg_memcpy(out->encrypted_cookie, in64 + 32u, WG_SIZE_ENC_COOKIE);
    return 0;
}

/* ---- Type 4: Transport Data (16 B header + 16 B-aligned payload + 16 B tag) ---- */

WASM_EXPORT LONG wg_pack_data(
    BYTE *out,
    DWORD out_cap,
    DWORD receiver_index,
    QWORD counter,
    const BYTE *payload,
    DWORD payload_len,
    const BYTE *tag16
) {
    DWORD padded_len;
    DWORD total_len;
    if (!out || (payload_len > 0u && !payload)) {
        return WG_ERR_BAD_PARAM;
    }
    if (counter == WG_COUNTER_MAX) {
        return WG_ERR_BAD_COUNTER;
    }
    padded_len = wg_data_padded_len(payload_len);
    total_len = wg_data_wire_len(payload_len);
    if (total_len == 0u || total_len > out_cap) {
        return WG_ERR_BAD_LENGTH;
    }

    out[0] = (BYTE)WG_MSG_DATA;
    out[1] = 0u;
    out[2] = 0u;
    out[3] = 0u;
    wg_store_le32(out + 4u, receiver_index);
    wg_store_le64(out + 8u, counter);
    if (payload_len > 0u) {
        wg_memcpy(out + WG_SIZE_DATA_HEADER, payload, payload_len);
    }
    if (padded_len > payload_len) {
        wg_memzero(out + WG_SIZE_DATA_HEADER + payload_len, padded_len - payload_len);
    }
    if (tag16) {
        wg_memcpy(out + WG_SIZE_DATA_HEADER + padded_len, tag16, WG_SIZE_TAG);
    } else {
        wg_memzero(out + WG_SIZE_DATA_HEADER + padded_len, WG_SIZE_TAG);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG wg_unpack_data_header(
    const BYTE *in,
    DWORD len,
    DWORD *out_receiver_index,
    QWORD *out_counter,
    DWORD *out_payload_len
) {
    LONG v = wg_validate_packet(in, len);
    if (v != (LONG)WG_MSG_DATA) {
        return v < 0 ? v : WG_ERR_BAD_TYPE;
    }
    if (out_receiver_index) {
        *out_receiver_index = wg_load_le32(in + 4u);
    }
    if (out_counter) {
        *out_counter = wg_load_le64(in + 8u);
    }
    if (out_payload_len) {
        *out_payload_len = len - WG_SIZE_DATA_MIN;
    }
    return 0;
}

/* ---- Handshake MAC1/MAC2 sign and verify for Type 1 and Type 2 ---- */

INTERNAL LONG wg_mac_offsets(const BYTE *msg, DWORD len, DWORD *mac1_off, DWORD *mac2_off) {
    LONG v = wg_validate_packet(msg, len);
    if (v == (LONG)WG_MSG_INITIATION) {
        *mac1_off = WG_INIT_MAC1_OFFSET;
        *mac2_off = WG_INIT_MAC2_OFFSET;
        return 0;
    }
    if (v == (LONG)WG_MSG_RESPONSE) {
        *mac1_off = WG_RESP_MAC1_OFFSET;
        *mac2_off = WG_RESP_MAC2_OFFSET;
        return 0;
    }
    return v < 0 ? v : WG_ERR_BAD_TYPE;
}

WASM_EXPORT LONG wg_sign_mac1(BYTE *msg, DWORD len, const BYTE *mac1_key32) {
    DWORD mac1_off = 0u;
    DWORD mac2_off = 0u;
    LONG rc;
    if (!mac1_key32) {
        return WG_ERR_BAD_PARAM;
    }
    rc = wg_mac_offsets(msg, len, &mac1_off, &mac2_off);
    if (rc != 0) {
        return rc;
    }
    (void)mac2_off;
    return wg_mac1_compute(msg + mac1_off, mac1_key32, msg, mac1_off);
}

WASM_EXPORT LONG wg_verify_mac1(const BYTE *msg, DWORD len, const BYTE *mac1_key32) {
    BYTE expected[WG_SIZE_MAC];
    DWORD mac1_off = 0u;
    DWORD mac2_off = 0u;
    LONG rc;
    if (!mac1_key32) {
        return WG_ERR_BAD_PARAM;
    }
    rc = wg_mac_offsets(msg, len, &mac1_off, &mac2_off);
    if (rc != 0) {
        return rc;
    }
    (void)mac2_off;
    rc = wg_mac1_compute(expected, mac1_key32, msg, mac1_off);
    if (rc != 0) {
        return rc;
    }
    return wg_ct_eq(expected, msg + mac1_off, WG_SIZE_MAC) ? 1 : WG_ERR_MAC_MISMATCH;
}

WASM_EXPORT LONG wg_sign_mac2(BYTE *msg, DWORD len, const BYTE *cookie16) {
    DWORD mac1_off = 0u;
    DWORD mac2_off = 0u;
    LONG rc;
    if (!cookie16) {
        return WG_ERR_BAD_PARAM;
    }
    rc = wg_mac_offsets(msg, len, &mac1_off, &mac2_off);
    if (rc != 0) {
        return rc;
    }
    (void)mac1_off;
    return wg_mac2_compute(msg + mac2_off, cookie16, msg, mac2_off);
}

WASM_EXPORT LONG wg_verify_mac2(const BYTE *msg, DWORD len, const BYTE *cookie16) {
    BYTE expected[WG_SIZE_MAC];
    DWORD mac1_off = 0u;
    DWORD mac2_off = 0u;
    LONG rc;
    if (!cookie16) {
        return WG_ERR_BAD_PARAM;
    }
    rc = wg_mac_offsets(msg, len, &mac1_off, &mac2_off);
    if (rc != 0) {
        return rc;
    }
    (void)mac1_off;
    rc = wg_mac2_compute(expected, cookie16, msg, mac2_off);
    if (rc != 0) {
        return rc;
    }
    return wg_ct_eq(expected, msg + mac2_off, WG_SIZE_MAC) ? 1 : WG_ERR_MAC_MISMATCH;
}

/* ---- RFC 6479 2048-bit sliding-window anti-replay filter ---- */

INTERNAL wg_replay_state *replay_slot(DWORD handle) {
    if (handle >= WG_REPLAY_POOL_SIZE) {
        return NULL;
    }
    return &g_replay_pool[handle];
}

INTERNAL void replay_shift_left(QWORD bitmap[WG_REPLAY_WORDS], DWORD shift_bits) {
    DWORD word_shift = shift_bits / 64u;
    DWORD bit_shift = shift_bits & 63u;
    LONG i;

    if (word_shift >= WG_REPLAY_WORDS) {
        for (i = 0; i < (LONG)WG_REPLAY_WORDS; i++) {
            bitmap[i] = 0ULL;
        }
        return;
    }

    if (bit_shift == 0u) {
        for (i = (LONG)WG_REPLAY_WORDS - 1; i >= (LONG)word_shift; i--) {
            bitmap[i] = bitmap[i - (LONG)word_shift];
        }
    } else {
        DWORD inv_shift = 64u - bit_shift;
        for (i = (LONG)WG_REPLAY_WORDS - 1; i > (LONG)word_shift; i--) {
            bitmap[i] = (bitmap[i - (LONG)word_shift] << bit_shift)
                      | (bitmap[i - (LONG)word_shift - 1] >> inv_shift);
        }
        bitmap[word_shift] = bitmap[0] << bit_shift;
    }

    for (i = 0; i < (LONG)word_shift; i++) {
        bitmap[i] = 0ULL;
    }
}

INTERNAL LONG replay_check_impl(const wg_replay_state *st, QWORD counter) {
    QWORD diff;
    DWORD word_idx;
    DWORD bit_idx;

    if (!st) {
        return WG_REPLAY_BAD_HANDLE;
    }
    if (counter == WG_COUNTER_MAX) {
        return WG_REPLAY_OVERFLOW;
    }
    if (!st->initialized) {
        return WG_REPLAY_ACCEPT;
    }
    if (counter > st->last_counter) {
        return WG_REPLAY_ACCEPT;
    }

    diff = st->last_counter - counter;
    if (diff >= (QWORD)WG_REPLAY_WINDOW_BITS) {
        return WG_REPLAY_TOO_OLD;
    }

    word_idx = (DWORD)(diff / 64u);
    bit_idx = (DWORD)(diff & 63u);
    if ((st->bitmap[word_idx] & (1ULL << bit_idx)) != 0ULL) {
        return WG_REPLAY_DUP;
    }
    return WG_REPLAY_ACCEPT;
}

INTERNAL LONG replay_commit_impl(wg_replay_state *st, QWORD counter) {
    LONG chk = replay_check_impl(st, counter);
    if (chk != WG_REPLAY_ACCEPT) {
        if (st) {
            if (chk == WG_REPLAY_DUP) {
                st->rejected_dup_count += 1ULL;
            } else if (chk == WG_REPLAY_TOO_OLD) {
                st->rejected_old_count += 1ULL;
            }
        }
        return chk;
    }

    if (!st->initialized) {
        wg_memzero(st->bitmap, sizeof(st->bitmap));
        st->bitmap[0] = 1ULL;
        st->last_counter = counter;
        st->initialized = 1u;
        st->accepted_count += 1ULL;
        return WG_REPLAY_ACCEPT;
    }

    if (counter > st->last_counter) {
        QWORD diff = counter - st->last_counter;
        if (diff >= (QWORD)WG_REPLAY_WINDOW_BITS) {
            wg_memzero(st->bitmap, sizeof(st->bitmap));
        } else {
            replay_shift_left(st->bitmap, (DWORD)diff);
        }
        st->bitmap[0] |= 1ULL;
        st->last_counter = counter;
    } else {
        QWORD diff = st->last_counter - counter;
        DWORD word_idx = (DWORD)(diff / 64u);
        DWORD bit_idx = (DWORD)(diff & 63u);
        st->bitmap[word_idx] |= (1ULL << bit_idx);
    }

    st->accepted_count += 1ULL;
    return WG_REPLAY_ACCEPT;
}

WASM_EXPORT LONG wg_replay_init(DWORD handle) {
    wg_replay_state *st = replay_slot(handle);
    if (!st) {
        return WG_REPLAY_BAD_HANDLE;
    }
    wg_memzero(st, sizeof(*st));
    return 0;
}

WASM_EXPORT LONG wg_replay_check(DWORD handle, QWORD counter) {
    return replay_check_impl(replay_slot(handle), counter);
}

WASM_EXPORT LONG wg_replay_commit(DWORD handle, QWORD counter) {
    return replay_commit_impl(replay_slot(handle), counter);
}

WASM_EXPORT QWORD wg_replay_last_counter(DWORD handle) {
    wg_replay_state *st = replay_slot(handle);
    return st && st->initialized ? st->last_counter : 0ULL;
}

WASM_EXPORT QWORD wg_replay_accepted(DWORD handle) {
    wg_replay_state *st = replay_slot(handle);
    return st ? st->accepted_count : 0ULL;
}

WASM_EXPORT QWORD wg_replay_rejected_dup(DWORD handle) {
    wg_replay_state *st = replay_slot(handle);
    return st ? st->rejected_dup_count : 0ULL;
}

WASM_EXPORT QWORD wg_replay_rejected_old(DWORD handle) {
    wg_replay_state *st = replay_slot(handle);
    return st ? st->rejected_old_count : 0ULL;
}

WASM_EXPORT DWORD wg_replay_window_bits(void) {
    return WG_REPLAY_WINDOW_BITS;
}

WASM_EXPORT DWORD wg_replay_pool_size(void) {
    return WG_REPLAY_POOL_SIZE;
}

WASM_EXPORT DWORD wg_replay_state_size(void) {
    return (DWORD)sizeof(wg_replay_state);
}

WASM_EXPORT LONG wg_replay_ptr_init(wg_replay_state *st) {
    if (!st) {
        return WG_REPLAY_BAD_HANDLE;
    }
    wg_memzero(st, sizeof(*st));
    return 0;
}

WASM_EXPORT LONG wg_replay_ptr_check(const wg_replay_state *st, QWORD counter) {
    return replay_check_impl(st, counter);
}

WASM_EXPORT LONG wg_replay_ptr_commit(wg_replay_state *st, QWORD counter) {
    return replay_commit_impl(st, counter);
}
