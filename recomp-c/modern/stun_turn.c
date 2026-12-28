/*
 * Standalone wasm32 RFC 8489 / RFC 5389 STUN and RFC 5766 TURN attribute
 * wire-format codec, XOR-MAPPED-ADDRESS, MESSAGE-INTEGRITY (HMAC-SHA1),
 * and FINGERPRINT (IEEE CRC-32 ^ 0x5354554E).
 *
 * Origins and specifications:
 *   - RFC 8489 (Session Traversal Utilities for NAT, STUN)
 *   - RFC 5389 (legacy STUN wire compatibility)
 *   - RFC 5766 (Traversal Using Relays around NAT, TURN attribute subset)
 *   - RFC 5769 (Test Vectors for STUN)
 *   - FIPS 180-4 (SHA-1) and RFC 2104 (HMAC)
 *   - IEEE 802.3 CRC-32 (polynomial 0xEDB88320 reflected)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32: 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static scratch buffer only (64 KiB wasm32 stack limit).
 *   - No signed char ABI parameters (uint8_t / uint32_t / int32_t only).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- ABI version, constants, and status codes ---- */

#define STUN_ABI_VERSION          0x00010000u
#define STUN_MAGIC_COOKIE         0x2112A442u
#define STUN_HEADER_SIZE          20u
#define STUN_TX_ID_SIZE           12u
#define STUN_FINGERPRINT_XOR      0x5354554Eu
#define STUN_SCRATCH_CAP          65536u

#define STUN_OK                    0
#define STUN_ERR_NULL             -1
#define STUN_ERR_SHORT            -2
#define STUN_ERR_MAGIC            -3
#define STUN_ERR_TOP_BITS         -4
#define STUN_ERR_LENGTH           -5
#define STUN_ERR_BOUNDS           -6
#define STUN_ERR_FAMILY           -7
#define STUN_ERR_NOT_FOUND        -8
#define STUN_ERR_INTEGRITY        -9
#define STUN_ERR_FINGERPRINT     -10
#define STUN_ERR_PARAM           -11
#define STUN_ERR_ATTR_LEN        -12

/* Message classes */
#define STUN_CLASS_REQUEST         0u
#define STUN_CLASS_INDICATION      1u
#define STUN_CLASS_SUCCESS         2u
#define STUN_CLASS_ERROR           3u

/* Methods (STUN + TURN subset) */
#define STUN_METHOD_BINDING        0x0001u
#define TURN_METHOD_ALLOCATE       0x0003u
#define TURN_METHOD_REFRESH        0x0004u
#define TURN_METHOD_SEND           0x0006u
#define TURN_METHOD_DATA           0x0007u
#define TURN_METHOD_CREATE_PERM    0x0008u
#define TURN_METHOD_CHANNEL_BIND   0x0009u

/* Attribute types (comprehension-required 0x0000-0x7FFF, optional 0x8000-0xFFFF) */
#define STUN_ATTR_MAPPED_ADDRESS       0x0001u
#define STUN_ATTR_USERNAME             0x0006u
#define STUN_ATTR_MESSAGE_INTEGRITY    0x0008u
#define STUN_ATTR_ERROR_CODE           0x0009u
#define STUN_ATTR_UNKNOWN_ATTRIBUTES   0x000Au
#define TURN_ATTR_CHANNEL_NUMBER       0x000Cu
#define TURN_ATTR_LIFETIME             0x000Du
#define TURN_ATTR_XOR_PEER_ADDRESS     0x0012u
#define TURN_ATTR_DATA                 0x0013u
#define STUN_ATTR_REALM                0x0014u
#define STUN_ATTR_NONCE                0x0015u
#define TURN_ATTR_XOR_RELAYED_ADDRESS  0x0016u
#define TURN_ATTR_EVEN_PORT            0x0018u
#define TURN_ATTR_REQUESTED_TRANSPORT  0x0019u
#define TURN_ATTR_DONT_FRAGMENT        0x001Au
#define STUN_ATTR_XOR_MAPPED_ADDRESS   0x0020u
#define TURN_ATTR_RESERVATION_TOKEN    0x0022u
#define STUN_ATTR_SOFTWARE             0x8022u
#define STUN_ATTR_ALTERNATE_SERVER     0x8023u
#define STUN_ATTR_FINGERPRINT          0x8028u

/* Address families */
#define STUN_FAM_IPV4              0x01u
#define STUN_FAM_IPV6              0x02u

/* Static scratch buffer to avoid blowing the 64 KiB wasm32 stack */
static uint8_t g_stun_scratch[STUN_SCRATCH_CAP];

/* ---- Freestanding memory helpers ---- */

static void stun_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static void stun_fill(uint8_t *dst, uint8_t val, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = val;
    }
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t rotl32(uint32_t x, uint32_t n) {
    return (x << n) | (x >> (32u - n));
}

static uint32_t pad4_u32(uint32_t len) {
    return (len + 3u) & ~3u;
}

/* ---- Metadata and scratch exports ---- */

WASM_EXPORT uint32_t stun_abi_version(void) {
    return STUN_ABI_VERSION;
}

WASM_EXPORT uint32_t stun_magic_cookie(void) {
    return STUN_MAGIC_COOKIE;
}

WASM_EXPORT uint32_t stun_header_size(void) {
    return STUN_HEADER_SIZE;
}

WASM_EXPORT uint32_t stun_pad4(uint32_t len) {
    return pad4_u32(len);
}

WASM_EXPORT uint8_t *stun_scratch_ptr(void) {
    return g_stun_scratch;
}

WASM_EXPORT uint32_t stun_scratch_cap(void) {
    return STUN_SCRATCH_CAP;
}

/* ---- Self-contained SHA-1 (FIPS 180-4) ---- */

typedef struct {
    uint32_t h[5];
    uint64_t total_len;
    uint32_t buf_len;
    uint8_t  buf[64];
} stun_sha1_ctx;

static void sha1_init(stun_sha1_ctx *ctx) {
    ctx->h[0] = 0x67452301u;
    ctx->h[1] = 0xEFCDAB89u;
    ctx->h[2] = 0x98BADCFEu;
    ctx->h[3] = 0x10325476u;
    ctx->h[4] = 0xC3D2E1F0u;
    ctx->total_len = 0u;
    ctx->buf_len = 0u;
}

static void sha1_compress(stun_sha1_ctx *ctx, const uint8_t block[64]) {
    uint32_t w[80];
    uint32_t a, b, c, d, e, f, k, temp;
    uint32_t i;

    for (i = 0u; i < 16u; i++) {
        w[i] = read_be32(block + (i * 4u));
    }
    for (i = 16u; i < 80u; i++) {
        w[i] = rotl32(w[i - 3u] ^ w[i - 8u] ^ w[i - 14u] ^ w[i - 16u], 1u);
    }

    a = ctx->h[0];
    b = ctx->h[1];
    c = ctx->h[2];
    d = ctx->h[3];
    e = ctx->h[4];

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
        temp = rotl32(a, 5u) + f + e + k + w[i];
        e = d;
        d = c;
        c = rotl32(b, 30u);
        b = a;
        a = temp;
    }

    ctx->h[0] += a;
    ctx->h[1] += b;
    ctx->h[2] += c;
    ctx->h[3] += d;
    ctx->h[4] += e;
}

static void sha1_update(stun_sha1_ctx *ctx, const uint8_t *data, uint32_t len) {
    uint32_t idx = 0u;
    ctx->total_len += (uint64_t)len;

    if (ctx->buf_len > 0u) {
        uint32_t need = 64u - ctx->buf_len;
        if (len < need) {
            stun_copy(ctx->buf + ctx->buf_len, data, len);
            ctx->buf_len += len;
            return;
        }
        stun_copy(ctx->buf + ctx->buf_len, data, need);
        sha1_compress(ctx, ctx->buf);
        ctx->buf_len = 0u;
        idx += need;
    }

    while (len - idx >= 64u) {
        sha1_compress(ctx, data + idx);
        idx += 64u;
    }

    if (idx < len) {
        uint32_t rem = len - idx;
        stun_copy(ctx->buf, data + idx, rem);
        ctx->buf_len = rem;
    }
}

static void sha1_final(stun_sha1_ctx *ctx, uint8_t out[20]) {
    uint64_t bit_len = ctx->total_len * 8u;
    uint8_t pad = 0x80u;
    uint8_t zero = 0x00u;
    uint8_t len_be[8];
    uint32_t i;

    sha1_update(ctx, &pad, 1u);
    while (ctx->buf_len != 56u) {
        sha1_update(ctx, &zero, 1u);
    }

    for (i = 0u; i < 8u; i++) {
        len_be[7u - i] = (uint8_t)(bit_len & 0xFFu);
        bit_len >>= 8;
    }
    sha1_update(ctx, len_be, 8u);

    for (i = 0u; i < 5u; i++) {
        write_be32(out + (i * 4u), ctx->h[i]);
    }
}

/* ---- Self-contained HMAC-SHA1 (RFC 2104) ---- */

typedef struct {
    stun_sha1_ctx inner;
    uint8_t       opad[64];
} stun_hmac_ctx;

static void hmac_sha1_init(stun_hmac_ctx *hctx, const uint8_t *key, uint32_t key_len) {
    uint8_t kblock[64];
    uint8_t ipad[64];
    uint32_t i;

    stun_fill(kblock, 0u, 64u);
    if (key_len > 64u) {
        stun_sha1_ctx tctx;
        sha1_init(&tctx);
        sha1_update(&tctx, key, key_len);
        sha1_final(&tctx, kblock);
    } else if (key_len > 0u) {
        stun_copy(kblock, key, key_len);
    }

    for (i = 0u; i < 64u; i++) {
        ipad[i] = (uint8_t)(kblock[i] ^ 0x36u);
        hctx->opad[i] = (uint8_t)(kblock[i] ^ 0x5Cu);
    }

    sha1_init(&hctx->inner);
    sha1_update(&hctx->inner, ipad, 64u);
}

static void hmac_sha1_update(stun_hmac_ctx *hctx, const uint8_t *data, uint32_t len) {
    sha1_update(&hctx->inner, data, len);
}

static void hmac_sha1_final(stun_hmac_ctx *hctx, uint8_t out[20]) {
    uint8_t inner_digest[20];
    stun_sha1_ctx outer;

    sha1_final(&hctx->inner, inner_digest);
    sha1_init(&outer);
    sha1_update(&outer, hctx->opad, 64u);
    sha1_update(&outer, inner_digest, 20u);
    sha1_final(&outer, out);
}

static int32_t ct_equal(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t diff = 0u;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1 : 0;
}

WASM_EXPORT int32_t stun_sha1(const uint8_t *data, uint32_t len, uint8_t *out20) {
    stun_sha1_ctx ctx;
    if (!out20) {
        return STUN_ERR_NULL;
    }
    if (len > 0u && !data) {
        return STUN_ERR_NULL;
    }
    sha1_init(&ctx);
    if (len > 0u) {
        sha1_update(&ctx, data, len);
    }
    sha1_final(&ctx, out20);
    return STUN_OK;
}

WASM_EXPORT int32_t stun_hmac_sha1(const uint8_t *key, uint32_t key_len,
                                   const uint8_t *data, uint32_t data_len,
                                   uint8_t *out20) {
    stun_hmac_ctx hctx;
    if (!out20) {
        return STUN_ERR_NULL;
    }
    if (key_len > 0u && !key) {
        return STUN_ERR_NULL;
    }
    if (data_len > 0u && !data) {
        return STUN_ERR_NULL;
    }
    hmac_sha1_init(&hctx, key, key_len);
    if (data_len > 0u) {
        hmac_sha1_update(&hctx, data, data_len);
    }
    hmac_sha1_final(&hctx, out20);
    return STUN_OK;
}

/* ---- Self-contained IEEE 802.3 CRC-32 ---- */

static uint32_t crc32_update(uint32_t crc, const uint8_t *data, uint32_t len) {
    uint32_t i, j;
    for (i = 0u; i < len; i++) {
        crc ^= (uint32_t)data[i];
        for (j = 0u; j < 8u; j++) {
            uint32_t mask = (uint32_t)(-(int32_t)(crc & 1u));
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return crc;
}

WASM_EXPORT uint32_t stun_crc32(const uint8_t *data, uint32_t len) {
    uint32_t crc = 0xFFFFFFFFu;
    if (!data || len == 0u) {
        return 0u;
    }
    crc = crc32_update(crc, data, len);
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t stun_fingerprint_compute(const uint8_t *data, uint32_t len) {
    if (!data || len == 0u) {
        return STUN_FINGERPRINT_XOR;
    }
    return stun_crc32(data, len) ^ STUN_FINGERPRINT_XOR;
}

/* ---- STUN message type bit packing (RFC 8489 Section 5) ---- */

WASM_EXPORT uint32_t stun_make_type(uint32_t method, uint32_t msg_class) {
    uint32_t m = method & 0x0FFFu;
    uint32_t c = msg_class & 0x03u;
    uint32_t t = (m & 0x000Fu)
               | ((m & 0x0070u) << 1)
               | ((m & 0x0F80u) << 2)
               | ((c & 0x01u) << 4)
               | ((c & 0x02u) << 7);
    return t & 0x3FFFu;
}

WASM_EXPORT uint32_t stun_type_class(uint32_t msg_type) {
    return ((msg_type >> 4) & 0x01u) | ((msg_type >> 7) & 0x02u);
}

WASM_EXPORT uint32_t stun_type_method(uint32_t msg_type) {
    return (msg_type & 0x000Fu)
         | ((msg_type >> 1) & 0x0070u)
         | ((msg_type >> 2) & 0x0F80u);
}

/* ---- 20-byte STUN header encode / decode / validate ---- */

WASM_EXPORT int32_t stun_header_encode(uint8_t *buf, uint32_t cap,
                                       uint32_t method, uint32_t msg_class,
                                       uint32_t body_len,
                                       const uint8_t *tx_id) {
    uint32_t msg_type;
    if (!buf || !tx_id) {
        return STUN_ERR_NULL;
    }
    if (cap < STUN_HEADER_SIZE) {
        return STUN_ERR_BOUNDS;
    }
    if (method > 0x0FFFu || msg_class > 3u) {
        return STUN_ERR_PARAM;
    }
    if ((body_len & 3u) != 0u || body_len > 0xFFFFu) {
        return STUN_ERR_LENGTH;
    }
    msg_type = stun_make_type(method, msg_class);
    write_be16(buf + 0, (uint16_t)msg_type);
    write_be16(buf + 2, (uint16_t)body_len);
    write_be32(buf + 4, STUN_MAGIC_COOKIE);
    stun_copy(buf + 8, tx_id, STUN_TX_ID_SIZE);
    return (int32_t)STUN_HEADER_SIZE;
}

WASM_EXPORT int32_t stun_header_validate(const uint8_t *buf, uint32_t len) {
    uint16_t msg_type;
    uint16_t body_len;
    uint32_t cookie;
    if (!buf) {
        return STUN_ERR_NULL;
    }
    if (len < STUN_HEADER_SIZE) {
        return STUN_ERR_SHORT;
    }
    msg_type = read_be16(buf + 0);
    if ((msg_type & 0xC000u) != 0u) {
        return STUN_ERR_TOP_BITS;
    }
    body_len = read_be16(buf + 2);
    if ((body_len & 3u) != 0u) {
        return STUN_ERR_LENGTH;
    }
    cookie = read_be32(buf + 4);
    if (cookie != STUN_MAGIC_COOKIE) {
        return STUN_ERR_MAGIC;
    }
    if (STUN_HEADER_SIZE + (uint32_t)body_len > len) {
        return STUN_ERR_SHORT;
    }
    return STUN_OK;
}

WASM_EXPORT int32_t stun_header_decode(const uint8_t *buf, uint32_t len,
                                       uint32_t *out_type,
                                       uint32_t *out_method,
                                       uint32_t *out_class,
                                       uint32_t *out_body_len,
                                       uint8_t *out_tx_id) {
    int32_t rc = stun_header_validate(buf, len);
    uint32_t msg_type;
    if (rc != STUN_OK) {
        return rc;
    }
    msg_type = (uint32_t)read_be16(buf + 0);
    if (out_type) {
        *out_type = msg_type;
    }
    if (out_method) {
        *out_method = stun_type_method(msg_type);
    }
    if (out_class) {
        *out_class = stun_type_class(msg_type);
    }
    if (out_body_len) {
        *out_body_len = (uint32_t)read_be16(buf + 2);
    }
    if (out_tx_id) {
        stun_copy(out_tx_id, buf + 8, STUN_TX_ID_SIZE);
    }
    return STUN_OK;
}

WASM_EXPORT int32_t stun_header_get_length(const uint8_t *buf, uint32_t len) {
    if (!buf) {
        return STUN_ERR_NULL;
    }
    if (len < STUN_HEADER_SIZE) {
        return STUN_ERR_SHORT;
    }
    return (int32_t)read_be16(buf + 2);
}

WASM_EXPORT int32_t stun_header_set_length(uint8_t *buf, uint32_t len, uint32_t body_len) {
    if (!buf) {
        return STUN_ERR_NULL;
    }
    if (len < STUN_HEADER_SIZE) {
        return STUN_ERR_SHORT;
    }
    if ((body_len & 3u) != 0u || body_len > 0xFFFFu) {
        return STUN_ERR_LENGTH;
    }
    write_be16(buf + 2, (uint16_t)body_len);
    return STUN_OK;
}

/* ---- 4-byte-padded TLV attribute builder and walker ---- */

WASM_EXPORT int32_t stun_attr_append(uint8_t *buf, uint32_t cap,
                                     uint32_t attr_type,
                                     const uint8_t *val, uint32_t val_len) {
    uint32_t cur_body;
    uint32_t padded;
    uint32_t attr_off;
    uint32_t new_body;
    uint32_t new_total;
    int32_t rc;

    if (!buf) {
        return STUN_ERR_NULL;
    }
    if (val_len > 0u && !val) {
        return STUN_ERR_NULL;
    }
    if (attr_type > 0xFFFFu || val_len > 0xFFFFu) {
        return STUN_ERR_PARAM;
    }
    rc = stun_header_validate(buf, cap);
    if (rc != STUN_OK) {
        return rc;
    }
    cur_body = (uint32_t)read_be16(buf + 2);
    padded = pad4_u32(val_len);
    if (padded > 0xFFFFu - 4u || cur_body > 0xFFFFu - 4u - padded) {
        return STUN_ERR_LENGTH;
    }
    attr_off = STUN_HEADER_SIZE + cur_body;
    new_body = cur_body + 4u + padded;
    new_total = STUN_HEADER_SIZE + new_body;
    if (new_total > cap) {
        return STUN_ERR_BOUNDS;
    }
    write_be16(buf + attr_off, (uint16_t)attr_type);
    write_be16(buf + attr_off + 2u, (uint16_t)val_len);
    if (val_len > 0u) {
        stun_copy(buf + attr_off + 4u, val, val_len);
    }
    if (padded > val_len) {
        stun_fill(buf + attr_off + 4u + val_len, 0u, padded - val_len);
    }
    write_be16(buf + 2, (uint16_t)new_body);
    return (int32_t)new_total;
}

WASM_EXPORT int32_t stun_attr_next(const uint8_t *buf, uint32_t msg_len,
                                   uint32_t offset,
                                   uint32_t *out_type,
                                   uint32_t *out_val_off,
                                   uint32_t *out_val_len) {
    uint32_t body_len;
    uint32_t end;
    uint32_t attr_type;
    uint32_t val_len;
    uint32_t padded;
    uint32_t next_off;
    int32_t rc = stun_header_validate(buf, msg_len);
    if (rc != STUN_OK) {
        return rc;
    }
    body_len = (uint32_t)read_be16(buf + 2);
    end = STUN_HEADER_SIZE + body_len;
    if (offset == 0u) {
        offset = STUN_HEADER_SIZE;
    }
    if (offset < STUN_HEADER_SIZE || offset > end) {
        return STUN_ERR_BOUNDS;
    }
    if (offset == end) {
        return 0;
    }
    if (end - offset < 4u) {
        return STUN_ERR_ATTR_LEN;
    }
    attr_type = (uint32_t)read_be16(buf + offset);
    val_len = (uint32_t)read_be16(buf + offset + 2u);
    padded = pad4_u32(val_len);
    if (padded > end - offset - 4u) {
        return STUN_ERR_ATTR_LEN;
    }
    if (out_type) {
        *out_type = attr_type;
    }
    if (out_val_off) {
        *out_val_off = offset + 4u;
    }
    if (out_val_len) {
        *out_val_len = val_len;
    }
    next_off = offset + 4u + padded;
    return (int32_t)next_off;
}

WASM_EXPORT int32_t stun_attr_find(const uint8_t *buf, uint32_t msg_len,
                                   uint32_t target_type,
                                   uint32_t *out_val_off,
                                   uint32_t *out_val_len) {
    uint32_t off = STUN_HEADER_SIZE;
    for (;;) {
        uint32_t a_type = 0u;
        uint32_t v_off = 0u;
        uint32_t v_len = 0u;
        int32_t next = stun_attr_next(buf, msg_len, off, &a_type, &v_off, &v_len);
        if (next < 0) {
            return next;
        }
        if (next == 0) {
            return STUN_ERR_NOT_FOUND;
        }
        if (a_type == target_type) {
            if (out_val_off) {
                *out_val_off = v_off;
            }
            if (out_val_len) {
                *out_val_len = v_len;
            }
            return (int32_t)off;
        }
        off = (uint32_t)next;
    }
}

WASM_EXPORT int32_t stun_attr_count(const uint8_t *buf, uint32_t msg_len) {
    uint32_t off = STUN_HEADER_SIZE;
    int32_t count = 0;
    for (;;) {
        int32_t next = stun_attr_next(buf, msg_len, off, NULL, NULL, NULL);
        if (next < 0) {
            return next;
        }
        if (next == 0) {
            return count;
        }
        count++;
        off = (uint32_t)next;
    }
}

/* ---- MAPPED-ADDRESS (0x0001) and XOR-MAPPED-ADDRESS (0x0020) ---- */

static void build_xor_mask16(uint8_t mask[16], const uint8_t tx_id[12]) {
    write_be32(mask, STUN_MAGIC_COOKIE);
    stun_copy(mask + 4, tx_id, STUN_TX_ID_SIZE);
}

WASM_EXPORT int32_t stun_encode_mapped_addr(uint8_t *out, uint32_t cap,
                                            uint32_t family, uint32_t port,
                                            const uint8_t *addr) {
    if (!out || !addr) {
        return STUN_ERR_NULL;
    }
    if (port > 0xFFFFu) {
        return STUN_ERR_PARAM;
    }
    if (family == STUN_FAM_IPV4) {
        if (cap < 8u) {
            return STUN_ERR_BOUNDS;
        }
        out[0] = 0u;
        out[1] = (uint8_t)STUN_FAM_IPV4;
        write_be16(out + 2, (uint16_t)port);
        stun_copy(out + 4, addr, 4u);
        return 8;
    }
    if (family == STUN_FAM_IPV6) {
        if (cap < 20u) {
            return STUN_ERR_BOUNDS;
        }
        out[0] = 0u;
        out[1] = (uint8_t)STUN_FAM_IPV6;
        write_be16(out + 2, (uint16_t)port);
        stun_copy(out + 4, addr, 16u);
        return 20;
    }
    return STUN_ERR_FAMILY;
}

WASM_EXPORT int32_t stun_decode_mapped_addr(const uint8_t *val, uint32_t val_len,
                                            uint32_t *out_family,
                                            uint32_t *out_port,
                                            uint8_t *out_addr) {
    uint32_t fam;
    if (!val) {
        return STUN_ERR_NULL;
    }
    if (val_len < 4u) {
        return STUN_ERR_ATTR_LEN;
    }
    fam = (uint32_t)val[1];
    if (fam == STUN_FAM_IPV4) {
        if (val_len != 8u) {
            return STUN_ERR_ATTR_LEN;
        }
        if (out_addr) {
            stun_copy(out_addr, val + 4, 4u);
        }
    } else if (fam == STUN_FAM_IPV6) {
        if (val_len != 20u) {
            return STUN_ERR_ATTR_LEN;
        }
        if (out_addr) {
            stun_copy(out_addr, val + 4, 16u);
        }
    } else {
        return STUN_ERR_FAMILY;
    }
    if (out_family) {
        *out_family = fam;
    }
    if (out_port) {
        *out_port = (uint32_t)read_be16(val + 2);
    }
    return STUN_OK;
}

WASM_EXPORT int32_t stun_encode_xor_addr(uint8_t *out, uint32_t cap,
                                         uint32_t family, uint32_t port,
                                         const uint8_t *addr,
                                         const uint8_t *tx_id) {
    uint8_t mask[16];
    uint16_t xport;
    uint32_t i;
    if (!out || !addr || !tx_id) {
        return STUN_ERR_NULL;
    }
    if (port > 0xFFFFu) {
        return STUN_ERR_PARAM;
    }
    build_xor_mask16(mask, tx_id);
    xport = (uint16_t)(port ^ (STUN_MAGIC_COOKIE >> 16));
    if (family == STUN_FAM_IPV4) {
        if (cap < 8u) {
            return STUN_ERR_BOUNDS;
        }
        out[0] = 0u;
        out[1] = (uint8_t)STUN_FAM_IPV4;
        write_be16(out + 2, xport);
        for (i = 0u; i < 4u; i++) {
            out[4u + i] = (uint8_t)(addr[i] ^ mask[i]);
        }
        return 8;
    }
    if (family == STUN_FAM_IPV6) {
        if (cap < 20u) {
            return STUN_ERR_BOUNDS;
        }
        out[0] = 0u;
        out[1] = (uint8_t)STUN_FAM_IPV6;
        write_be16(out + 2, xport);
        for (i = 0u; i < 16u; i++) {
            out[4u + i] = (uint8_t)(addr[i] ^ mask[i]);
        }
        return 20;
    }
    return STUN_ERR_FAMILY;
}

WASM_EXPORT int32_t stun_decode_xor_addr(const uint8_t *val, uint32_t val_len,
                                         const uint8_t *tx_id,
                                         uint32_t *out_family,
                                         uint32_t *out_port,
                                         uint8_t *out_addr) {
    uint8_t mask[16];
    uint32_t fam;
    uint32_t i;
    if (!val || !tx_id) {
        return STUN_ERR_NULL;
    }
    if (val_len < 4u) {
        return STUN_ERR_ATTR_LEN;
    }
    fam = (uint32_t)val[1];
    build_xor_mask16(mask, tx_id);
    if (fam == STUN_FAM_IPV4) {
        if (val_len != 8u) {
            return STUN_ERR_ATTR_LEN;
        }
        if (out_addr) {
            for (i = 0u; i < 4u; i++) {
                out_addr[i] = (uint8_t)(val[4u + i] ^ mask[i]);
            }
        }
    } else if (fam == STUN_FAM_IPV6) {
        if (val_len != 20u) {
            return STUN_ERR_ATTR_LEN;
        }
        if (out_addr) {
            for (i = 0u; i < 16u; i++) {
                out_addr[i] = (uint8_t)(val[4u + i] ^ mask[i]);
            }
        }
    } else {
        return STUN_ERR_FAMILY;
    }
    if (out_family) {
        *out_family = fam;
    }
    if (out_port) {
        *out_port = (uint32_t)(read_be16(val + 2) ^ (uint16_t)(STUN_MAGIC_COOKIE >> 16));
    }
    return STUN_OK;
}

static int32_t add_xor_addr_attr(uint8_t *buf, uint32_t cap, uint32_t attr_type,
                                 uint32_t family, uint32_t port,
                                 const uint8_t *addr) {
    uint8_t tmp[20];
    int32_t rc = stun_header_validate(buf, cap);
    int32_t n;
    if (rc != STUN_OK) {
        return rc;
    }
    n = stun_encode_xor_addr(tmp, sizeof(tmp), family, port, addr, buf + 8);
    if (n < 0) {
        return n;
    }
    return stun_attr_append(buf, cap, attr_type, tmp, (uint32_t)n);
}

WASM_EXPORT int32_t stun_attr_add_mapped_address(uint8_t *buf, uint32_t cap,
                                                 uint32_t family, uint32_t port,
                                                 const uint8_t *addr) {
    uint8_t tmp[20];
    int32_t n = stun_encode_mapped_addr(tmp, sizeof(tmp), family, port, addr);
    if (n < 0) {
        return n;
    }
    return stun_attr_append(buf, cap, STUN_ATTR_MAPPED_ADDRESS, tmp, (uint32_t)n);
}

WASM_EXPORT int32_t stun_attr_add_xor_mapped_address(uint8_t *buf, uint32_t cap,
                                                     uint32_t family, uint32_t port,
                                                     const uint8_t *addr) {
    return add_xor_addr_attr(buf, cap, STUN_ATTR_XOR_MAPPED_ADDRESS, family, port, addr);
}

WASM_EXPORT int32_t stun_attr_add_xor_peer_address(uint8_t *buf, uint32_t cap,
                                                   uint32_t family, uint32_t port,
                                                   const uint8_t *addr) {
    return add_xor_addr_attr(buf, cap, TURN_ATTR_XOR_PEER_ADDRESS, family, port, addr);
}

WASM_EXPORT int32_t stun_attr_add_xor_relayed_address(uint8_t *buf, uint32_t cap,
                                                      uint32_t family, uint32_t port,
                                                      const uint8_t *addr) {
    return add_xor_addr_attr(buf, cap, TURN_ATTR_XOR_RELAYED_ADDRESS, family, port, addr);
}

/* ---- ERROR-CODE (0x0009) ---- */

WASM_EXPORT int32_t stun_encode_error_code(uint8_t *out, uint32_t cap,
                                           uint32_t code,
                                           const uint8_t *reason,
                                           uint32_t reason_len) {
    uint32_t err_class;
    uint32_t err_num;
    if (!out) {
        return STUN_ERR_NULL;
    }
    if (reason_len > 0u && !reason) {
        return STUN_ERR_NULL;
    }
    if (code < 300u || code > 699u) {
        return STUN_ERR_PARAM;
    }
    err_class = code / 100u;
    err_num = code % 100u;
    if (reason_len > 763u) {
        return STUN_ERR_PARAM;
    }
    if (4u + reason_len > cap) {
        return STUN_ERR_BOUNDS;
    }
    out[0] = 0u;
    out[1] = 0u;
    out[2] = (uint8_t)(err_class & 0x07u);
    out[3] = (uint8_t)(err_num & 0xFFu);
    if (reason_len > 0u) {
        stun_copy(out + 4, reason, reason_len);
    }
    return (int32_t)(4u + reason_len);
}

WASM_EXPORT int32_t stun_decode_error_code(const uint8_t *val, uint32_t val_len,
                                           uint32_t *out_code,
                                           uint32_t *out_reason_off,
                                           uint32_t *out_reason_len) {
    uint32_t err_class;
    uint32_t err_num;
    if (!val) {
        return STUN_ERR_NULL;
    }
    if (val_len < 4u) {
        return STUN_ERR_ATTR_LEN;
    }
    err_class = (uint32_t)(val[2] & 0x07u);
    err_num = (uint32_t)val[3];
    if (err_num >= 100u) {
        return STUN_ERR_PARAM;
    }
    if (out_code) {
        *out_code = err_class * 100u + err_num;
    }
    if (out_reason_off) {
        *out_reason_off = 4u;
    }
    if (out_reason_len) {
        *out_reason_len = val_len - 4u;
    }
    return STUN_OK;
}

WASM_EXPORT int32_t stun_attr_add_error_code(uint8_t *buf, uint32_t cap,
                                             uint32_t code,
                                             const uint8_t *reason,
                                             uint32_t reason_len) {
    uint8_t tmp[4u + 763u];
    int32_t n = stun_encode_error_code(tmp, sizeof(tmp), code, reason, reason_len);
    if (n < 0) {
        return n;
    }
    return stun_attr_append(buf, cap, STUN_ATTR_ERROR_CODE, tmp, (uint32_t)n);
}

/* ---- String and TURN attribute helpers ---- */

WASM_EXPORT int32_t stun_attr_add_username(uint8_t *buf, uint32_t cap,
                                           const uint8_t *val, uint32_t len) {
    return stun_attr_append(buf, cap, STUN_ATTR_USERNAME, val, len);
}

WASM_EXPORT int32_t stun_attr_add_realm(uint8_t *buf, uint32_t cap,
                                        const uint8_t *val, uint32_t len) {
    return stun_attr_append(buf, cap, STUN_ATTR_REALM, val, len);
}

WASM_EXPORT int32_t stun_attr_add_nonce(uint8_t *buf, uint32_t cap,
                                        const uint8_t *val, uint32_t len) {
    return stun_attr_append(buf, cap, STUN_ATTR_NONCE, val, len);
}

WASM_EXPORT int32_t stun_attr_add_software(uint8_t *buf, uint32_t cap,
                                           const uint8_t *val, uint32_t len) {
    return stun_attr_append(buf, cap, STUN_ATTR_SOFTWARE, val, len);
}

WASM_EXPORT int32_t turn_attr_add_channel_number(uint8_t *buf, uint32_t cap,
                                                 uint32_t channel) {
    uint8_t tmp[4];
    if (channel < 0x4000u || channel > 0x7FFEu) {
        return STUN_ERR_PARAM;
    }
    write_be16(tmp, (uint16_t)channel);
    tmp[2] = 0u;
    tmp[3] = 0u;
    return stun_attr_append(buf, cap, TURN_ATTR_CHANNEL_NUMBER, tmp, 4u);
}

WASM_EXPORT int32_t turn_attr_add_lifetime(uint8_t *buf, uint32_t cap,
                                           uint32_t seconds) {
    uint8_t tmp[4];
    write_be32(tmp, seconds);
    return stun_attr_append(buf, cap, TURN_ATTR_LIFETIME, tmp, 4u);
}

WASM_EXPORT int32_t turn_attr_add_requested_transport(uint8_t *buf, uint32_t cap,
                                                      uint32_t protocol) {
    uint8_t tmp[4];
    if (protocol > 0xFFu) {
        return STUN_ERR_PARAM;
    }
    tmp[0] = (uint8_t)protocol;
    tmp[1] = 0u;
    tmp[2] = 0u;
    tmp[3] = 0u;
    return stun_attr_append(buf, cap, TURN_ATTR_REQUESTED_TRANSPORT, tmp, 4u);
}

WASM_EXPORT int32_t turn_attr_add_even_port(uint8_t *buf, uint32_t cap,
                                            uint32_t reserve_flag) {
    uint8_t b = reserve_flag ? 0x80u : 0x00u;
    return stun_attr_append(buf, cap, TURN_ATTR_EVEN_PORT, &b, 1u);
}

WASM_EXPORT int32_t turn_attr_add_dont_fragment(uint8_t *buf, uint32_t cap) {
    return stun_attr_append(buf, cap, TURN_ATTR_DONT_FRAGMENT, NULL, 0u);
}

WASM_EXPORT int32_t turn_attr_add_data(uint8_t *buf, uint32_t cap,
                                       const uint8_t *data, uint32_t len) {
    return stun_attr_append(buf, cap, TURN_ATTR_DATA, data, len);
}

/* ---- MESSAGE-INTEGRITY (0x0008, HMAC-SHA1) ---- */

WASM_EXPORT int32_t stun_attr_add_message_integrity(uint8_t *buf, uint32_t cap,
                                                    const uint8_t *key,
                                                    uint32_t key_len) {
    uint32_t cur_body;
    uint32_t msg_len;
    uint8_t len_be[2];
    uint8_t digest[20];
    stun_hmac_ctx hctx;
    int32_t rc;

    if (!buf) {
        return STUN_ERR_NULL;
    }
    if (key_len > 0u && !key) {
        return STUN_ERR_NULL;
    }
    rc = stun_header_validate(buf, cap);
    if (rc != STUN_OK) {
        return rc;
    }
    cur_body = (uint32_t)read_be16(buf + 2);
    if (cur_body > 0xFFFFu - 24u) {
        return STUN_ERR_LENGTH;
    }
    msg_len = STUN_HEADER_SIZE + cur_body;
    if (msg_len + 24u > cap) {
        return STUN_ERR_BOUNDS;
    }

    /* Per RFC 8489 Section 14.5, length covers up to and including MESSAGE-INTEGRITY (24 bytes). */
    write_be16(len_be, (uint16_t)(cur_body + 24u));
    hmac_sha1_init(&hctx, key, key_len);
    hmac_sha1_update(&hctx, buf, 2u);
    hmac_sha1_update(&hctx, len_be, 2u);
    hmac_sha1_update(&hctx, buf + 4u, msg_len - 4u);
    hmac_sha1_final(&hctx, digest);

    return stun_attr_append(buf, cap, STUN_ATTR_MESSAGE_INTEGRITY, digest, 20u);
}

WASM_EXPORT int32_t stun_verify_message_integrity(const uint8_t *buf, uint32_t msg_len,
                                                  const uint8_t *key, uint32_t key_len) {
    uint32_t v_off = 0u;
    uint32_t v_len = 0u;
    int32_t attr_off;
    uint32_t adjusted_body;
    uint8_t len_be[2];
    uint8_t expected[20];
    stun_hmac_ctx hctx;

    if (!buf) {
        return STUN_ERR_NULL;
    }
    if (key_len > 0u && !key) {
        return STUN_ERR_NULL;
    }
    attr_off = stun_attr_find(buf, msg_len, STUN_ATTR_MESSAGE_INTEGRITY, &v_off, &v_len);
    if (attr_off < 0) {
        return attr_off;
    }
    if (v_len != 20u) {
        return STUN_ERR_ATTR_LEN;
    }
    adjusted_body = (uint32_t)attr_off - STUN_HEADER_SIZE + 24u;
    write_be16(len_be, (uint16_t)adjusted_body);

    hmac_sha1_init(&hctx, key, key_len);
    hmac_sha1_update(&hctx, buf, 2u);
    hmac_sha1_update(&hctx, len_be, 2u);
    hmac_sha1_update(&hctx, buf + 4u, (uint32_t)attr_off - 4u);
    hmac_sha1_final(&hctx, expected);

    return ct_equal(expected, buf + v_off, 20u) ? STUN_OK : STUN_ERR_INTEGRITY;
}

/* ---- FINGERPRINT (0x8028, IEEE CRC-32 ^ 0x5354554E) ---- */

WASM_EXPORT int32_t stun_attr_add_fingerprint(uint8_t *buf, uint32_t cap) {
    uint32_t cur_body;
    uint32_t msg_len;
    uint8_t len_be[2];
    uint8_t fp_be[4];
    uint32_t crc = 0xFFFFFFFFu;
    uint32_t fp;
    int32_t rc;

    if (!buf) {
        return STUN_ERR_NULL;
    }
    rc = stun_header_validate(buf, cap);
    if (rc != STUN_OK) {
        return rc;
    }
    cur_body = (uint32_t)read_be16(buf + 2);
    if (cur_body > 0xFFFFu - 8u) {
        return STUN_ERR_LENGTH;
    }
    msg_len = STUN_HEADER_SIZE + cur_body;
    if (msg_len + 8u > cap) {
        return STUN_ERR_BOUNDS;
    }

    /* Per RFC 8489 Section 14.7, length covers up to and including FINGERPRINT (8 bytes). */
    write_be16(len_be, (uint16_t)(cur_body + 8u));
    crc = crc32_update(crc, buf, 2u);
    crc = crc32_update(crc, len_be, 2u);
    crc = crc32_update(crc, buf + 4u, msg_len - 4u);
    fp = (crc ^ 0xFFFFFFFFu) ^ STUN_FINGERPRINT_XOR;
    write_be32(fp_be, fp);

    return stun_attr_append(buf, cap, STUN_ATTR_FINGERPRINT, fp_be, 4u);
}

WASM_EXPORT int32_t stun_verify_fingerprint(const uint8_t *buf, uint32_t msg_len) {
    uint32_t v_off = 0u;
    uint32_t v_len = 0u;
    int32_t attr_off;
    uint32_t adjusted_body;
    uint8_t len_be[2];
    uint32_t crc = 0xFFFFFFFFu;
    uint32_t expected;
    uint32_t actual;

    if (!buf) {
        return STUN_ERR_NULL;
    }
    attr_off = stun_attr_find(buf, msg_len, STUN_ATTR_FINGERPRINT, &v_off, &v_len);
    if (attr_off < 0) {
        return attr_off;
    }
    if (v_len != 4u) {
        return STUN_ERR_ATTR_LEN;
    }
    adjusted_body = (uint32_t)attr_off - STUN_HEADER_SIZE + 8u;
    write_be16(len_be, (uint16_t)adjusted_body);

    crc = crc32_update(crc, buf, 2u);
    crc = crc32_update(crc, len_be, 2u);
    crc = crc32_update(crc, buf + 4u, (uint32_t)attr_off - 4u);
    expected = (crc ^ 0xFFFFFFFFu) ^ STUN_FINGERPRINT_XOR;
    actual = read_be32(buf + v_off);

    return (expected == actual) ? STUN_OK : STUN_ERR_FINGERPRINT;
}
