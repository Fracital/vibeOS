/*
 * Modern RFC 2865 / RFC 2866 RADIUS wire-format packet codec ported to
 * standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 1321 (The MD5 Message-Digest Algorithm)
 *   - IETF RFC 2865 (Remote Authentication Dial In User Service (RADIUS)):
 *       Section 3:   20-byte Packet Format (Code, Identifier, Length, Authenticator)
 *       Section 5:   Attributes (TLV encoding, Vendor-Specific 26)
 *       Section 5.2: User-Password obfuscation (iterated MD5 XOR)
 *       Section 7.1: Access-Request / Access-Accept reference vectors
 *   - IETF RFC 2866 (RADIUS Accounting):
 *       Section 3:   Accounting-Request (4) & Accounting-Response (5) Authenticator
 *       Section 5.1: Acct-Status-Type (40)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define RAD_ABI_VERSION         0x00010000u
#define RAD_SCRATCH_SIZE        8192u
#define RAD_PKT_BUF_SIZE        4096u
#define RAD_AUX_BUF_SIZE        1024u

static BYTE g_rad_scratch[RAD_SCRATCH_SIZE];
static BYTE g_rad_pkt_buf[RAD_PKT_BUF_SIZE];
static BYTE g_rad_aux_buf[RAD_AUX_BUF_SIZE];

/* ---- Status / error codes ---- */

#define RAD_OK                   0
#define RAD_ERR_INVALID         -1
#define RAD_ERR_BUFFER_SMALL    -2
#define RAD_ERR_TRUNCATED       -3
#define RAD_ERR_BAD_CODE        -4
#define RAD_ERR_BAD_LENGTH      -5
#define RAD_ERR_BAD_AVP         -6
#define RAD_ERR_BAD_VSA         -7
#define RAD_ERR_BAD_SECRET      -8
#define RAD_ERR_BAD_PASSWORD    -9
#define RAD_ERR_NOT_FOUND       -10
#define RAD_ERR_OVERFLOW        -11

/* ---- RFC 2865 / RFC 2866 packet constants ---- */

#define RAD_HEADER_LEN          20u
#define RAD_MIN_PACKET_LEN      20u
#define RAD_MAX_PACKET_LEN      4096u
#define RAD_AUTH_LEN            16u
#define RAD_AVP_HDR_LEN         2u
#define RAD_AVP_MIN_LEN         2u
#define RAD_AVP_MAX_LEN         255u
#define RAD_AVP_MAX_VAL_LEN     253u
#define RAD_VSA_HDR_LEN         6u      /* Vendor-Id (4) + VSA-Type (1) + VSA-Len (1) */
#define RAD_PASS_BLOCK_LEN      16u
#define RAD_PASS_MAX_LEN        128u    /* RFC 2865 Section 5.2 */

/* Packet Codes (RFC 2865 Section 3, RFC 2866 Section 3) */
#define RAD_CODE_ACCESS_REQUEST         1u
#define RAD_CODE_ACCESS_ACCEPT          2u
#define RAD_CODE_ACCESS_REJECT          3u
#define RAD_CODE_ACCOUNTING_REQUEST     4u
#define RAD_CODE_ACCOUNTING_RESPONSE    5u
#define RAD_CODE_ACCESS_CHALLENGE       11u
#define RAD_CODE_STATUS_SERVER          12u
#define RAD_CODE_STATUS_CLIENT          13u
#define RAD_CODE_RESERVED               255u

/* Standard Attribute Types (RFC 2865 Section 5, RFC 2866 Section 5) */
#define RAD_ATTR_USER_NAME              1u
#define RAD_ATTR_USER_PASSWORD          2u
#define RAD_ATTR_CHAP_PASSWORD          3u
#define RAD_ATTR_NAS_IP_ADDRESS         4u
#define RAD_ATTR_NAS_PORT               5u
#define RAD_ATTR_SERVICE_TYPE           6u
#define RAD_ATTR_FRAMED_PROTOCOL        7u
#define RAD_ATTR_FRAMED_IP_ADDRESS      8u
#define RAD_ATTR_REPLY_MESSAGE          18u
#define RAD_ATTR_STATE                  24u
#define RAD_ATTR_VENDOR_SPECIFIC        26u
#define RAD_ATTR_SESSION_TIMEOUT        27u
#define RAD_ATTR_CALLED_STATION_ID      30u
#define RAD_ATTR_CALLING_STATION_ID     31u
#define RAD_ATTR_NAS_IDENTIFIER         32u
#define RAD_ATTR_ACCT_STATUS_TYPE       40u

/* Acct-Status-Type values (RFC 2866 Section 5.1) */
#define RAD_ACCT_START                  1u
#define RAD_ACCT_STOP                   2u
#define RAD_ACCT_INTERIM_UPDATE         3u
#define RAD_ACCT_ON                     7u
#define RAD_ACCT_OFF                    8u

/* ---- Freestanding byte helpers (avoid compiler-synthesized libc calls) ---- */

INTERNAL void rad_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void rad_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    if (d == src || len == 0u) {
        return;
    }
    if ((uintptr_t)dst < (uintptr_t)src) {
        for (i = 0u; i < len; i++) {
            d[i] = src[i];
        }
    } else {
        for (i = len; i > 0u; i--) {
            d[i - 1u] = src[i - 1u];
        }
    }
}

INTERNAL DWORD rad_ct_eq(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD diff = 0u;
    DWORD i;
    for (i = 0u; i < len; i++) {
        diff |= (DWORD)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

INTERNAL WORD rad_rd_be16(const BYTE *p) {
    return (WORD)(((DWORD)p[0] << 8) | (DWORD)p[1]);
}

INTERNAL void rad_wr_be16(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD rad_rd_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           (DWORD)p[3];
}

INTERNAL void rad_wr_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD rad_rd_le32(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void rad_wr_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD rad_rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32u - n));
}

/* ============================================================================
 * Self-contained RFC 1321 MD5 implementation (zero imports)
 * ============================================================================ */

typedef struct {
    DWORD state[4];
    DWORD count[2];     /* bit count, little-endian (low, high) */
    BYTE  buffer[64];
} rad_md5_ctx_t;

static rad_md5_ctx_t g_md5_ctx;
static DWORD g_md5_w[16];
static BYTE g_md5_pad_buf[64];
static BYTE g_md5_len_buf[8];

static const DWORD g_md5_k[64] = {
    0xd76aa478u, 0xe8c7b756u, 0x242070dbu, 0xc1bdceeeu,
    0xf57c0fafu, 0x4787c62au, 0xa8304613u, 0xfd469501u,
    0x698098d8u, 0x8b44f7afu, 0xffff5bb1u, 0x895cd7beu,
    0x6b901122u, 0xfd987193u, 0xa679438eu, 0x49b40821u,
    0xf61e2562u, 0xc040b340u, 0x265e5a51u, 0xe9b6c7aau,
    0xd62f105du, 0x02441453u, 0xd8a1e681u, 0xe7d3fbc8u,
    0x21e1cde6u, 0xc33707d6u, 0xf4d50d87u, 0x455a14edu,
    0xa9e3e905u, 0xfcefa3f8u, 0x676f02d9u, 0x8d2a4c8au,
    0xfffa3942u, 0x8771f681u, 0x6d9d6122u, 0xfde5380cu,
    0xa4beea44u, 0x4bdecfa9u, 0xf6bb4b60u, 0xbebfbc70u,
    0x289b7ec6u, 0xeaa127fau, 0xd4ef3085u, 0x04881d05u,
    0xd9d4d039u, 0xe6db99e5u, 0x1fa27cf8u, 0xc4ac5665u,
    0xf4292244u, 0x432aff97u, 0xab9423a7u, 0xfc93a039u,
    0x655b59c3u, 0x8f0ccc92u, 0xffeff47du, 0x85845dd1u,
    0x6fa87e4fu, 0xfe2ce6e0u, 0xa3014314u, 0x4e0811a1u,
    0xf7537e82u, 0xbd3af235u, 0x2ad7d2bbu, 0xeb86d391u
};

static const BYTE g_md5_s[64] = {
    7u, 12u, 17u, 22u, 7u, 12u, 17u, 22u, 7u, 12u, 17u, 22u, 7u, 12u, 17u, 22u,
    5u,  9u, 14u, 20u, 5u,  9u, 14u, 20u, 5u,  9u, 14u, 20u, 5u,  9u, 14u, 20u,
    4u, 11u, 16u, 23u, 4u, 11u, 16u, 23u, 4u, 11u, 16u, 23u, 4u, 11u, 16u, 23u,
    6u, 10u, 15u, 21u, 6u, 10u, 15u, 21u, 6u, 10u, 15u, 21u, 6u, 10u, 15u, 21u
};

INTERNAL void md5_transform(DWORD state[4], const BYTE block[64]) {
    DWORD a = state[0];
    DWORD b = state[1];
    DWORD c = state[2];
    DWORD d = state[3];
    DWORD i;

    for (i = 0u; i < 16u; i++) {
        g_md5_w[i] = rad_rd_le32(&block[i * 4u]);
    }

    for (i = 0u; i < 64u; i++) {
        DWORD f;
        DWORD g;
        DWORD tmp;

        if (i < 16u) {
            f = (b & c) | ((~b) & d);
            g = i;
        } else if (i < 32u) {
            f = (d & b) | ((~d) & c);
            g = (5u * i + 1u) & 15u;
        } else if (i < 48u) {
            f = b ^ c ^ d;
            g = (3u * i + 5u) & 15u;
        } else {
            f = c ^ (b | (~d));
            g = (7u * i) & 15u;
        }

        tmp = d;
        d = c;
        c = b;
        b = b + rad_rotl32(a + f + g_md5_k[i] + g_md5_w[g], (DWORD)g_md5_s[i]);
        a = tmp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
}

INTERNAL void md5_init(rad_md5_ctx_t *ctx) {
    ctx->count[0] = 0u;
    ctx->count[1] = 0u;
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xefcdab89u;
    ctx->state[2] = 0x98badcfeu;
    ctx->state[3] = 0x10325476u;
}

INTERNAL void md5_update(rad_md5_ctx_t *ctx, const BYTE *input, DWORD len) {
    DWORD idx;
    DWORD part_len;
    DWORD i = 0u;

    if (len == 0u || !input) {
        return;
    }

    idx = (ctx->count[0] >> 3) & 0x3Fu;
    ctx->count[0] += len << 3;
    if (ctx->count[0] < (len << 3)) {
        ctx->count[1] += 1u;
    }
    ctx->count[1] += len >> 29;

    part_len = 64u - idx;
    if (len >= part_len) {
        rad_copy(&ctx->buffer[idx], input, part_len);
        md5_transform(ctx->state, ctx->buffer);
        for (i = part_len; i + 63u < len; i += 64u) {
            md5_transform(ctx->state, &input[i]);
        }
        idx = 0u;
    }

    if (i < len) {
        rad_copy(&ctx->buffer[idx], &input[i], len - i);
    }
}

INTERNAL void md5_final(rad_md5_ctx_t *ctx, BYTE digest[16]) {
    DWORD idx;
    DWORD pad_len;

    rad_wr_le32(&g_md5_len_buf[0], ctx->count[0]);
    rad_wr_le32(&g_md5_len_buf[4], ctx->count[1]);

    idx = (ctx->count[0] >> 3) & 0x3Fu;
    pad_len = (idx < 56u) ? (56u - idx) : (120u - idx);

    rad_zero(g_md5_pad_buf, pad_len);
    g_md5_pad_buf[0] = 0x80u;
    md5_update(ctx, g_md5_pad_buf, pad_len);
    md5_update(ctx, g_md5_len_buf, 8u);

    rad_wr_le32(&digest[0], ctx->state[0]);
    rad_wr_le32(&digest[4], ctx->state[1]);
    rad_wr_le32(&digest[8], ctx->state[2]);
    rad_wr_le32(&digest[12], ctx->state[3]);

    rad_zero((BYTE *)ctx, (DWORD)sizeof(rad_md5_ctx_t));
}

INTERNAL void md5_oneshot(const BYTE *data, DWORD len, BYTE out16[16]) {
    md5_init(&g_md5_ctx);
    if (len > 0u) {
        md5_update(&g_md5_ctx, data, len);
    }
    md5_final(&g_md5_ctx, out16);
}

/* ---- Exported MD5 API ---- */

WASM_EXPORT void rad_md5_reset(void) {
    md5_init(&g_md5_ctx);
}

WASM_EXPORT LONG rad_md5_update(const BYTE *data, DWORD len) {
    if (len > 0u && !data) {
        return RAD_ERR_INVALID;
    }
    md5_update(&g_md5_ctx, data, len);
    return RAD_OK;
}

WASM_EXPORT LONG rad_md5_final(BYTE *out16) {
    if (!out16) {
        return RAD_ERR_INVALID;
    }
    md5_final(&g_md5_ctx, out16);
    return RAD_OK;
}

WASM_EXPORT LONG rad_md5_digest(const BYTE *data, DWORD len, BYTE *out16) {
    if (!out16 || (len > 0u && !data)) {
        return RAD_ERR_INVALID;
    }
    md5_oneshot(data, len, out16);
    return RAD_OK;
}

/* ============================================================================
 * Exported ABI & buffer accessors
 * ============================================================================ */

WASM_EXPORT DWORD rad_abi_version(void) {
    return RAD_ABI_VERSION;
}

WASM_EXPORT BYTE *rad_scratch_ptr(void) {
    return g_rad_scratch;
}

WASM_EXPORT DWORD rad_scratch_size(void) {
    return RAD_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *rad_pkt_buf_ptr(void) {
    return g_rad_pkt_buf;
}

WASM_EXPORT DWORD rad_pkt_buf_size(void) {
    return RAD_PKT_BUF_SIZE;
}

WASM_EXPORT BYTE *rad_aux_buf_ptr(void) {
    return g_rad_aux_buf;
}

WASM_EXPORT DWORD rad_aux_buf_size(void) {
    return RAD_AUX_BUF_SIZE;
}

WASM_EXPORT DWORD rad_str_len(const BYTE *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

/* ============================================================================
 * RADIUS codes, names, and 20-byte header encode/decode
 * ============================================================================ */

WASM_EXPORT DWORD rad_code_is_valid(DWORD code) {
    if ((code >= 1u && code <= 5u) || (code >= 11u && code <= 13u)) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT const char *rad_code_name(DWORD code) {
    switch (code) {
        case RAD_CODE_ACCESS_REQUEST:      return "Access-Request";
        case RAD_CODE_ACCESS_ACCEPT:       return "Access-Accept";
        case RAD_CODE_ACCESS_REJECT:       return "Access-Reject";
        case RAD_CODE_ACCOUNTING_REQUEST:  return "Accounting-Request";
        case RAD_CODE_ACCOUNTING_RESPONSE: return "Accounting-Response";
        case RAD_CODE_ACCESS_CHALLENGE:    return "Access-Challenge";
        case RAD_CODE_STATUS_SERVER:       return "Status-Server";
        case RAD_CODE_STATUS_CLIENT:       return "Status-Client";
        case RAD_CODE_RESERVED:            return "Reserved";
        default:                           return "Unknown";
    }
}

WASM_EXPORT const char *rad_attr_name(DWORD type) {
    switch (type) {
        case RAD_ATTR_USER_NAME:          return "User-Name";
        case RAD_ATTR_USER_PASSWORD:      return "User-Password";
        case RAD_ATTR_CHAP_PASSWORD:      return "CHAP-Password";
        case RAD_ATTR_NAS_IP_ADDRESS:     return "NAS-IP-Address";
        case RAD_ATTR_NAS_PORT:           return "NAS-Port";
        case RAD_ATTR_SERVICE_TYPE:       return "Service-Type";
        case RAD_ATTR_FRAMED_PROTOCOL:    return "Framed-Protocol";
        case RAD_ATTR_FRAMED_IP_ADDRESS:  return "Framed-IP-Address";
        case RAD_ATTR_REPLY_MESSAGE:      return "Reply-Message";
        case RAD_ATTR_STATE:              return "State";
        case RAD_ATTR_VENDOR_SPECIFIC:    return "Vendor-Specific";
        case RAD_ATTR_SESSION_TIMEOUT:    return "Session-Timeout";
        case RAD_ATTR_CALLED_STATION_ID:  return "Called-Station-Id";
        case RAD_ATTR_CALLING_STATION_ID: return "Calling-Station-Id";
        case RAD_ATTR_NAS_IDENTIFIER:     return "NAS-Identifier";
        case RAD_ATTR_ACCT_STATUS_TYPE:   return "Acct-Status-Type";
        default:                          return "Unknown";
    }
}

WASM_EXPORT const char *rad_acct_status_name(DWORD status) {
    switch (status) {
        case RAD_ACCT_START:          return "Start";
        case RAD_ACCT_STOP:           return "Stop";
        case RAD_ACCT_INTERIM_UPDATE: return "Interim-Update";
        case RAD_ACCT_ON:             return "Accounting-On";
        case RAD_ACCT_OFF:            return "Accounting-Off";
        default:                      return "Unknown";
    }
}

WASM_EXPORT LONG rad_header_encode(
    BYTE *buf,
    DWORD cap,
    DWORD code,
    DWORD id,
    DWORD length,
    const BYTE *auth16
) {
    if (!buf) {
        return RAD_ERR_INVALID;
    }
    if (cap < RAD_HEADER_LEN) {
        return RAD_ERR_BUFFER_SMALL;
    }
    if (!rad_code_is_valid(code)) {
        return RAD_ERR_BAD_CODE;
    }
    if (length < RAD_MIN_PACKET_LEN || length > RAD_MAX_PACKET_LEN) {
        return RAD_ERR_BAD_LENGTH;
    }

    buf[0] = (BYTE)(code & 0xFFu);
    buf[1] = (BYTE)(id & 0xFFu);
    rad_wr_be16(&buf[2], length);
    if (auth16) {
        rad_copy(&buf[4], auth16, RAD_AUTH_LEN);
    } else {
        rad_zero(&buf[4], RAD_AUTH_LEN);
    }
    return (LONG)RAD_HEADER_LEN;
}

WASM_EXPORT LONG rad_header_decode(
    const BYTE *buf,
    DWORD len,
    DWORD *out_code,
    DWORD *out_id,
    DWORD *out_length,
    BYTE *out_auth16
) {
    DWORD code;
    DWORD pkt_len;

    if (!buf) {
        return RAD_ERR_INVALID;
    }
    if (len < RAD_HEADER_LEN) {
        return RAD_ERR_TRUNCATED;
    }

    code = (DWORD)buf[0];
    pkt_len = (DWORD)rad_rd_be16(&buf[2]);

    if (!rad_code_is_valid(code)) {
        return RAD_ERR_BAD_CODE;
    }
    if (pkt_len < RAD_MIN_PACKET_LEN || pkt_len > RAD_MAX_PACKET_LEN) {
        return RAD_ERR_BAD_LENGTH;
    }
    if (pkt_len > len) {
        return RAD_ERR_TRUNCATED;
    }

    if (out_code) {
        *out_code = code;
    }
    if (out_id) {
        *out_id = (DWORD)buf[1];
    }
    if (out_length) {
        *out_length = pkt_len;
    }
    if (out_auth16) {
        rad_copy(out_auth16, &buf[4], RAD_AUTH_LEN);
    }
    return RAD_OK;
}

WASM_EXPORT LONG rad_packet_init(
    BYTE *buf,
    DWORD cap,
    DWORD code,
    DWORD id,
    const BYTE *auth16
) {
    return rad_header_encode(buf, cap, code, id, RAD_HEADER_LEN, auth16);
}

WASM_EXPORT LONG rad_packet_finalize_len(BYTE *buf, DWORD len) {
    if (!buf) {
        return RAD_ERR_INVALID;
    }
    if (len < RAD_MIN_PACKET_LEN || len > RAD_MAX_PACKET_LEN) {
        return RAD_ERR_BAD_LENGTH;
    }
    rad_wr_be16(&buf[2], len);
    return (LONG)len;
}

/* ============================================================================
 * AVP TLV builder and walker
 * ============================================================================ */

WASM_EXPORT LONG rad_avp_append(
    BYTE *pkt,
    DWORD cap,
    DWORD cur_len,
    DWORD type,
    const BYTE *val,
    DWORD val_len
) {
    DWORD avp_len;
    DWORD new_len;

    if (!pkt) {
        return RAD_ERR_INVALID;
    }
    if (type == 0u || type > 255u) {
        return RAD_ERR_BAD_AVP;
    }
    if (val_len > 0u && !val) {
        return RAD_ERR_INVALID;
    }
    if (val_len > RAD_AVP_MAX_VAL_LEN) {
        return RAD_ERR_BAD_AVP;
    }
    if (cur_len < RAD_HEADER_LEN || cur_len > RAD_MAX_PACKET_LEN) {
        return RAD_ERR_BAD_LENGTH;
    }

    avp_len = RAD_AVP_HDR_LEN + val_len;
    if (avp_len > RAD_MAX_PACKET_LEN - cur_len) {
        return RAD_ERR_OVERFLOW;
    }
    new_len = cur_len + avp_len;
    if (new_len > cap) {
        return RAD_ERR_BUFFER_SMALL;
    }

    pkt[cur_len] = (BYTE)type;
    pkt[cur_len + 1u] = (BYTE)avp_len;
    if (val_len > 0u) {
        rad_copy(&pkt[cur_len + 2u], val, val_len);
    }
    rad_wr_be16(&pkt[2], new_len);
    return (LONG)new_len;
}

WASM_EXPORT LONG rad_avp_append_u32(
    BYTE *pkt,
    DWORD cap,
    DWORD cur_len,
    DWORD type,
    DWORD value
) {
    BYTE tmp[4];
    rad_wr_be32(tmp, value);
    return rad_avp_append(pkt, cap, cur_len, type, tmp, 4u);
}

WASM_EXPORT LONG rad_avp_append_ipv4(
    BYTE *pkt,
    DWORD cap,
    DWORD cur_len,
    DWORD type,
    DWORD a,
    DWORD b,
    DWORD c,
    DWORD d
) {
    BYTE tmp[4];
    tmp[0] = (BYTE)(a & 0xFFu);
    tmp[1] = (BYTE)(b & 0xFFu);
    tmp[2] = (BYTE)(c & 0xFFu);
    tmp[3] = (BYTE)(d & 0xFFu);
    return rad_avp_append(pkt, cap, cur_len, type, tmp, 4u);
}

WASM_EXPORT LONG rad_avp_append_vsa(
    BYTE *pkt,
    DWORD cap,
    DWORD cur_len,
    DWORD vendor_id,
    DWORD vendor_type,
    const BYTE *val,
    DWORD val_len
) {
    DWORD sub_len;
    DWORD avp_len;
    DWORD new_len;

    if (!pkt) {
        return RAD_ERR_INVALID;
    }
    if (vendor_type == 0u || vendor_type > 255u) {
        return RAD_ERR_BAD_VSA;
    }
    if (val_len > 0u && !val) {
        return RAD_ERR_INVALID;
    }
    if (val_len > (RAD_AVP_MAX_VAL_LEN - RAD_VSA_HDR_LEN)) {
        return RAD_ERR_BAD_VSA;
    }
    if (cur_len < RAD_HEADER_LEN || cur_len > RAD_MAX_PACKET_LEN) {
        return RAD_ERR_BAD_LENGTH;
    }

    sub_len = 2u + val_len;
    avp_len = RAD_AVP_HDR_LEN + 4u + sub_len;
    if (avp_len > RAD_MAX_PACKET_LEN - cur_len) {
        return RAD_ERR_OVERFLOW;
    }
    new_len = cur_len + avp_len;
    if (new_len > cap) {
        return RAD_ERR_BUFFER_SMALL;
    }

    pkt[cur_len] = (BYTE)RAD_ATTR_VENDOR_SPECIFIC;
    pkt[cur_len + 1u] = (BYTE)avp_len;
    rad_wr_be32(&pkt[cur_len + 2u], vendor_id);
    pkt[cur_len + 6u] = (BYTE)vendor_type;
    pkt[cur_len + 7u] = (BYTE)sub_len;
    if (val_len > 0u) {
        rad_copy(&pkt[cur_len + 8u], val, val_len);
    }
    rad_wr_be16(&pkt[2], new_len);
    return (LONG)new_len;
}

WASM_EXPORT LONG rad_avp_append_vsa_u32(
    BYTE *pkt,
    DWORD cap,
    DWORD cur_len,
    DWORD vendor_id,
    DWORD vendor_type,
    DWORD value
) {
    BYTE tmp[4];
    rad_wr_be32(tmp, value);
    return rad_avp_append_vsa(pkt, cap, cur_len, vendor_id, vendor_type, tmp, 4u);
}

WASM_EXPORT LONG rad_avp_next(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *inout_offset,
    DWORD *out_type,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    DWORD off;
    DWORD avp_type;
    DWORD avp_len;

    if (!pkt || !inout_offset) {
        return RAD_ERR_INVALID;
    }
    if (pkt_len < RAD_MIN_PACKET_LEN || pkt_len > RAD_MAX_PACKET_LEN) {
        return RAD_ERR_BAD_LENGTH;
    }

    off = *inout_offset;
    if (off == 0u) {
        off = RAD_HEADER_LEN;
    }
    if (off == pkt_len) {
        return 0;
    }
    if (off < RAD_HEADER_LEN || off > pkt_len) {
        return RAD_ERR_BAD_AVP;
    }
    if (pkt_len - off < RAD_AVP_MIN_LEN) {
        return RAD_ERR_TRUNCATED;
    }

    avp_type = (DWORD)pkt[off];
    avp_len = (DWORD)pkt[off + 1u];
    if (avp_len < RAD_AVP_MIN_LEN) {
        return RAD_ERR_BAD_AVP;
    }
    if (avp_len > pkt_len - off) {
        return RAD_ERR_TRUNCATED;
    }

    if (out_type) {
        *out_type = avp_type;
    }
    if (out_val_off) {
        *out_val_off = off + 2u;
    }
    if (out_val_len) {
        *out_val_len = avp_len - 2u;
    }
    *inout_offset = off + avp_len;
    return 1;
}

WASM_EXPORT LONG rad_packet_validate(const BYTE *pkt, DWORD buf_len) {
    DWORD code = 0u;
    DWORD id = 0u;
    DWORD pkt_len = 0u;
    DWORD off = RAD_HEADER_LEN;
    LONG rc;
    LONG count = 0;

    rc = rad_header_decode(pkt, buf_len, &code, &id, &pkt_len, NULL);
    if (rc != RAD_OK) {
        return rc;
    }

    while ((rc = rad_avp_next(pkt, pkt_len, &off, NULL, NULL, NULL)) > 0) {
        count++;
    }
    if (rc < 0) {
        return rc;
    }
    return count;
}

WASM_EXPORT LONG rad_avp_find(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD target_type,
    DWORD occurrence,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    DWORD off = RAD_HEADER_LEN;
    DWORD t = 0u;
    DWORD voff = 0u;
    DWORD vlen = 0u;
    DWORD seen = 0u;
    LONG rc;

    while ((rc = rad_avp_next(pkt, pkt_len, &off, &t, &voff, &vlen)) > 0) {
        if (t == target_type) {
            if (seen == occurrence) {
                if (out_val_off) {
                    *out_val_off = voff;
                }
                if (out_val_len) {
                    *out_val_len = vlen;
                }
                return 1;
            }
            seen++;
        }
    }
    if (rc < 0) {
        return rc;
    }
    return RAD_ERR_NOT_FOUND;
}

WASM_EXPORT LONG rad_avp_read_u32(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD target_type,
    DWORD *out_value
) {
    DWORD voff = 0u;
    DWORD vlen = 0u;
    LONG rc;

    if (!out_value) {
        return RAD_ERR_INVALID;
    }
    rc = rad_avp_find(pkt, pkt_len, target_type, 0u, &voff, &vlen);
    if (rc <= 0) {
        return rc;
    }
    if (vlen != 4u) {
        return RAD_ERR_BAD_AVP;
    }
    *out_value = rad_rd_be32(&pkt[voff]);
    return RAD_OK;
}

WASM_EXPORT LONG rad_avp_vsa_next(
    const BYTE *val,
    DWORD val_len,
    DWORD *inout_off,
    DWORD *out_vendor_id,
    DWORD *out_vtype,
    DWORD *out_voff,
    DWORD *out_vlen
) {
    DWORD off;
    DWORD vtype;
    DWORD vlen;

    if (!val || !inout_off) {
        return RAD_ERR_INVALID;
    }
    if (val_len < RAD_VSA_HDR_LEN) {
        return RAD_ERR_BAD_VSA;
    }

    off = *inout_off;
    if (off == 0u) {
        off = 4u;
    }
    if (off == val_len) {
        return 0;
    }
    if (off < 4u || off > val_len) {
        return RAD_ERR_BAD_VSA;
    }
    if (val_len - off < 2u) {
        return RAD_ERR_TRUNCATED;
    }

    vtype = (DWORD)val[off];
    vlen = (DWORD)val[off + 1u];
    if (vlen < 2u || vlen > val_len - off) {
        return RAD_ERR_BAD_VSA;
    }

    if (out_vendor_id) {
        *out_vendor_id = rad_rd_be32(val);
    }
    if (out_vtype) {
        *out_vtype = vtype;
    }
    if (out_voff) {
        *out_voff = off + 2u;
    }
    if (out_vlen) {
        *out_vlen = vlen - 2u;
    }
    *inout_off = off + vlen;
    return 1;
}

/* ============================================================================
 * Authenticator computation, signing, and verification
 *   - RFC 2865 Section 3: Response Authenticator (Access-Accept/Reject/Challenge)
 *   - RFC 2866 Section 3: Accounting-Request / Accounting-Response Authenticator
 * ============================================================================ */

static BYTE g_zero_auth[RAD_AUTH_LEN];
static BYTE g_calc_auth[RAD_AUTH_LEN];

INTERNAL LONG rad_compute_auth_with_ref(
    const BYTE *pkt,
    DWORD pkt_len,
    const BYTE ref_auth16[RAD_AUTH_LEN],
    const BYTE *secret,
    DWORD secret_len,
    BYTE out_auth16[RAD_AUTH_LEN]
) {
    DWORD hdr_len;

    if (!pkt || !ref_auth16 || !out_auth16) {
        return RAD_ERR_INVALID;
    }
    if (secret_len > 0u && !secret) {
        return RAD_ERR_BAD_SECRET;
    }
    if (pkt_len < RAD_MIN_PACKET_LEN || pkt_len > RAD_MAX_PACKET_LEN) {
        return RAD_ERR_BAD_LENGTH;
    }
    hdr_len = (DWORD)rad_rd_be16(&pkt[2]);
    if (hdr_len != pkt_len) {
        return RAD_ERR_BAD_LENGTH;
    }

    md5_init(&g_md5_ctx);
    md5_update(&g_md5_ctx, pkt, 4u);
    md5_update(&g_md5_ctx, ref_auth16, RAD_AUTH_LEN);
    if (pkt_len > RAD_HEADER_LEN) {
        md5_update(&g_md5_ctx, &pkt[RAD_HEADER_LEN], pkt_len - RAD_HEADER_LEN);
    }
    if (secret_len > 0u) {
        md5_update(&g_md5_ctx, secret, secret_len);
    }
    md5_final(&g_md5_ctx, out_auth16);
    return RAD_OK;
}

WASM_EXPORT LONG rad_compute_response_auth(
    const BYTE *resp_pkt,
    DWORD resp_len,
    const BYTE *req_auth16,
    const BYTE *secret,
    DWORD secret_len,
    BYTE *out_auth16
) {
    return rad_compute_auth_with_ref(resp_pkt, resp_len, req_auth16, secret, secret_len, out_auth16);
}

WASM_EXPORT LONG rad_sign_response(
    BYTE *resp_pkt,
    DWORD resp_len,
    const BYTE *req_auth16,
    const BYTE *secret,
    DWORD secret_len
) {
    LONG rc = rad_compute_auth_with_ref(resp_pkt, resp_len, req_auth16, secret, secret_len, g_calc_auth);
    if (rc != RAD_OK) {
        return rc;
    }
    rad_copy(&resp_pkt[4], g_calc_auth, RAD_AUTH_LEN);
    return RAD_OK;
}

WASM_EXPORT LONG rad_verify_response(
    const BYTE *resp_pkt,
    DWORD resp_len,
    const BYTE *req_auth16,
    const BYTE *secret,
    DWORD secret_len
) {
    LONG rc = rad_compute_auth_with_ref(resp_pkt, resp_len, req_auth16, secret, secret_len, g_calc_auth);
    if (rc != RAD_OK) {
        return rc;
    }
    return (LONG)rad_ct_eq(&resp_pkt[4], g_calc_auth, RAD_AUTH_LEN);
}

WASM_EXPORT LONG rad_compute_acct_req_auth(
    const BYTE *req_pkt,
    DWORD req_len,
    const BYTE *secret,
    DWORD secret_len,
    BYTE *out_auth16
) {
    rad_zero(g_zero_auth, RAD_AUTH_LEN);
    return rad_compute_auth_with_ref(req_pkt, req_len, g_zero_auth, secret, secret_len, out_auth16);
}

WASM_EXPORT LONG rad_sign_acct_request(
    BYTE *req_pkt,
    DWORD req_len,
    const BYTE *secret,
    DWORD secret_len
) {
    LONG rc = rad_compute_acct_req_auth(req_pkt, req_len, secret, secret_len, g_calc_auth);
    if (rc != RAD_OK) {
        return rc;
    }
    rad_copy(&req_pkt[4], g_calc_auth, RAD_AUTH_LEN);
    return RAD_OK;
}

WASM_EXPORT LONG rad_verify_acct_request(
    const BYTE *req_pkt,
    DWORD req_len,
    const BYTE *secret,
    DWORD secret_len
) {
    LONG rc = rad_compute_acct_req_auth(req_pkt, req_len, secret, secret_len, g_calc_auth);
    if (rc != RAD_OK) {
        return rc;
    }
    return (LONG)rad_ct_eq(&req_pkt[4], g_calc_auth, RAD_AUTH_LEN);
}

WASM_EXPORT LONG rad_verify_acct_response(
    const BYTE *resp_pkt,
    DWORD resp_len,
    const BYTE *req_auth16,
    const BYTE *secret,
    DWORD secret_len
) {
    return rad_verify_response(resp_pkt, resp_len, req_auth16, secret, secret_len);
}

/* ============================================================================
 * RFC 2865 Section 5.2 User-Password obfuscation (encrypt / decrypt)
 * ============================================================================ */

static BYTE g_pw_padded[RAD_PASS_MAX_LEN];
static BYTE g_pw_block[RAD_PASS_BLOCK_LEN];

WASM_EXPORT LONG rad_encrypt_password(
    const BYTE *plain,
    DWORD plain_len,
    const BYTE *secret,
    DWORD secret_len,
    const BYTE *req_auth16,
    BYTE *out_enc,
    DWORD out_cap
) {
    DWORD padded_len;
    DWORD off;
    DWORD i;

    if (!secret || secret_len == 0u) {
        return RAD_ERR_BAD_SECRET;
    }
    if (!req_auth16 || !out_enc) {
        return RAD_ERR_INVALID;
    }
    if (plain_len > 0u && !plain) {
        return RAD_ERR_INVALID;
    }
    if (plain_len > RAD_PASS_MAX_LEN) {
        return RAD_ERR_BAD_PASSWORD;
    }

    if (plain_len == 0u) {
        padded_len = RAD_PASS_BLOCK_LEN;
    } else {
        padded_len = (plain_len + (RAD_PASS_BLOCK_LEN - 1u)) & ~(RAD_PASS_BLOCK_LEN - 1u);
    }
    if (out_cap < padded_len) {
        return RAD_ERR_BUFFER_SMALL;
    }

    rad_zero(g_pw_padded, padded_len);
    if (plain_len > 0u) {
        rad_copy(g_pw_padded, plain, plain_len);
    }

    for (off = 0u; off < padded_len; off += RAD_PASS_BLOCK_LEN) {
        md5_init(&g_md5_ctx);
        md5_update(&g_md5_ctx, secret, secret_len);
        if (off == 0u) {
            md5_update(&g_md5_ctx, req_auth16, RAD_AUTH_LEN);
        } else {
            md5_update(&g_md5_ctx, &out_enc[off - RAD_PASS_BLOCK_LEN], RAD_PASS_BLOCK_LEN);
        }
        md5_final(&g_md5_ctx, g_pw_block);

        for (i = 0u; i < RAD_PASS_BLOCK_LEN; i++) {
            out_enc[off + i] = (BYTE)(g_pw_padded[off + i] ^ g_pw_block[i]);
        }
    }

    rad_zero(g_pw_padded, padded_len);
    rad_zero(g_pw_block, RAD_PASS_BLOCK_LEN);
    return (LONG)padded_len;
}

WASM_EXPORT LONG rad_decrypt_password(
    const BYTE *enc,
    DWORD enc_len,
    const BYTE *secret,
    DWORD secret_len,
    const BYTE *req_auth16,
    BYTE *out_plain,
    DWORD out_cap,
    DWORD trim_nul
) {
    DWORD off;
    DWORD i;
    DWORD out_len;

    if (!secret || secret_len == 0u) {
        return RAD_ERR_BAD_SECRET;
    }
    if (!enc || !req_auth16 || !out_plain) {
        return RAD_ERR_INVALID;
    }
    if (enc_len < RAD_PASS_BLOCK_LEN || enc_len > RAD_PASS_MAX_LEN || (enc_len & 15u) != 0u) {
        return RAD_ERR_BAD_PASSWORD;
    }
    if (out_cap < enc_len) {
        return RAD_ERR_BUFFER_SMALL;
    }

    for (off = 0u; off < enc_len; off += RAD_PASS_BLOCK_LEN) {
        md5_init(&g_md5_ctx);
        md5_update(&g_md5_ctx, secret, secret_len);
        if (off == 0u) {
            md5_update(&g_md5_ctx, req_auth16, RAD_AUTH_LEN);
        } else {
            md5_update(&g_md5_ctx, &enc[off - RAD_PASS_BLOCK_LEN], RAD_PASS_BLOCK_LEN);
        }
        md5_final(&g_md5_ctx, g_pw_block);

        for (i = 0u; i < RAD_PASS_BLOCK_LEN; i++) {
            out_plain[off + i] = (BYTE)(enc[off + i] ^ g_pw_block[i]);
        }
    }

    rad_zero(g_pw_block, RAD_PASS_BLOCK_LEN);

    out_len = enc_len;
    if (trim_nul) {
        while (out_len > 0u && out_plain[out_len - 1u] == 0u) {
            out_len--;
        }
    }
    return (LONG)out_len;
}

WASM_EXPORT LONG rad_avp_append_user_password(
    BYTE *pkt,
    DWORD cap,
    DWORD cur_len,
    const BYTE *plain,
    DWORD plain_len,
    const BYTE *secret,
    DWORD secret_len,
    const BYTE *req_auth16
) {
    BYTE enc[RAD_PASS_MAX_LEN];
    LONG enc_len;

    enc_len = rad_encrypt_password(plain, plain_len, secret, secret_len, req_auth16, enc, RAD_PASS_MAX_LEN);
    if (enc_len < 0) {
        return enc_len;
    }
    return rad_avp_append(pkt, cap, cur_len, RAD_ATTR_USER_PASSWORD, enc, (DWORD)enc_len);
}

/* ============================================================================
 * Built-in self-tests (RFC 1321 MD5 + RFC 2865/2866 codec)
 * ============================================================================ */

WASM_EXPORT LONG rad_md5_selftest(void) {
    static const BYTE exp_empty[16] = {
        0xd4u, 0x1du, 0x8cu, 0xd9u, 0x8fu, 0x00u, 0xb2u, 0x04u,
        0xe9u, 0x80u, 0x09u, 0x98u, 0xecu, 0xf8u, 0x42u, 0x7eu
    };
    static const BYTE abc[3] = { 'a', 'b', 'c' };
    static const BYTE exp_abc[16] = {
        0x90u, 0x01u, 0x50u, 0x98u, 0x3cu, 0xd2u, 0x4fu, 0xb0u,
        0xd6u, 0x96u, 0x3fu, 0x7du, 0x28u, 0xe1u, 0x7fu, 0x72u
    };
    BYTE digest[16];

    md5_oneshot((const BYTE *)"", 0u, digest);
    if (!rad_ct_eq(digest, exp_empty, 16u)) {
        return -1;
    }
    md5_oneshot(abc, 3u, digest);
    if (!rad_ct_eq(digest, exp_abc, 16u)) {
        return -2;
    }
    return RAD_OK;
}
