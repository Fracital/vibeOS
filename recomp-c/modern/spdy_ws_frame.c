/*
 * Modern RFC 6455 WebSocket wire-format framing codec, masking XOR, close
 * status validator, and Sec-WebSocket-Accept SHA-1 + Base64 generator ported
 * to standalone C for wasm32-freestanding (backing websocket.dll / wisp).
 *
 * Specifications:
 *   - RFC 6455: The WebSocket Protocol
 *       Section 1.3:   Opening handshake test vector
 *       Section 4.2.2: Sec-WebSocket-Accept computation with GUID
 *                      258EAFA5-E914-47DA-95CA-C5AB0DC85B11
 *       Section 5.2:   Base Framing Protocol (FIN, RSV1-3, opcode, MASK,
 *                      7/16/64-bit payload length, minimal encoding)
 *       Section 5.3:   Client-to-Server Masking (4-byte XOR)
 *       Section 5.5:   Control Frames (<= 125 bytes, non-fragmented)
 *       Section 7.4:   Status Codes (1000..1011 excl 1004/1005/1006, 3000..4999)
 *       Section 8.1:   Handling Errors in UTF-8-Encoded Data
 *   - FIPS 180-4: Secure Hash Standard (SHA-1)
 *   - RFC 4648:   The Base16, Base32, and Base64 Data Encodings (Section 4)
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
typedef uint64_t QWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define WS_ABI_VERSION          0x00010000u
#define WS_SCRATCH_SIZE         8192u
#define WS_FRAME_BUF_SIZE       8192u
#define WS_ACCEPT_BUF_SIZE      32u

static BYTE g_ws_scratch[WS_SCRATCH_SIZE];
static BYTE g_ws_frame_buf[WS_FRAME_BUF_SIZE];
static BYTE g_ws_accept_buf[WS_ACCEPT_BUF_SIZE];

/* ---- Status / error codes ---- */

#define WS_OK                    0
#define WS_MORE                  1
#define WS_ERR_INVALID          -1
#define WS_ERR_BUFFER_SMALL     -2
#define WS_ERR_TRUNCATED        -3
#define WS_ERR_BAD_OPCODE       -4
#define WS_ERR_BAD_RSV          -5
#define WS_ERR_BAD_LENGTH       -6
#define WS_ERR_NON_MINIMAL_LEN  -7
#define WS_ERR_CTRL_TOO_LARGE   -8
#define WS_ERR_CTRL_FRAGMENTED  -9
#define WS_ERR_BAD_CLOSE_LEN    -10
#define WS_ERR_BAD_CLOSE_CODE   -11
#define WS_ERR_BAD_BASE64       -12
#define WS_ERR_BAD_KEY          -13
#define WS_ERR_BAD_UTF8         -14
#define WS_ERR_MASK_REQUIRED    -15
#define WS_ERR_MASK_FORBIDDEN   -16

/* ---- RFC 6455 constants ---- */

#define WS_OP_CONT              0x0u
#define WS_OP_TEXT              0x1u
#define WS_OP_BINARY            0x2u
#define WS_OP_CLOSE             0x8u
#define WS_OP_PING              0x9u
#define WS_OP_PONG              0xAu

#define WS_MAX_HEADER_LEN       14u
#define WS_MIN_HEADER_LEN       2u
#define WS_MAX_CTRL_PAYLOAD     125u
#define WS_LEN_EXT16_MARKER     126u
#define WS_LEN_EXT64_MARKER     127u
#define WS_LEN_MAX_7BIT         125u
#define WS_LEN_MAX_16BIT        65535u
#define WS_LEN_MAX_63BIT        0x7FFFFFFFFFFFFFFFULL

#define WS_ACCEPT_LEN           28u
#define WS_KEY_RAW_LEN          16u
#define WS_KEY_B64_LEN          24u
#define WS_SHA1_DIGEST_LEN      20u
#define WS_SHA1_BLOCK_LEN       64u

#define WS_GUID_LEN             36u
static const BYTE g_ws_guid[WS_GUID_LEN] = {
    '2','5','8','E','A','F','A','5','-',
    'E','9','1','4','-',
    '4','7','D','A','-',
    '9','5','C','A','-',
    'C','5','A','B','0','D','C','8','5','B','1','1'
};

/* ---- Decoded frame header structure ---- */

typedef struct ws_frame_header_s {
    DWORD fin;          /* 0 or 1 */
    DWORD rsv1;         /* 0 or 1 */
    DWORD rsv2;         /* 0 or 1 */
    DWORD rsv3;         /* 0 or 1 */
    DWORD opcode;       /* 0..15 */
    DWORD masked;       /* 0 or 1 */
    DWORD header_len;   /* 2..14 bytes */
    DWORD _pad;
    QWORD payload_len;  /* 0..2^63-1 */
    BYTE  mask_key[4];  /* valid when masked != 0 */
    BYTE  _pad2[4];
} ws_frame_header_t;

/* ---- Decode option flags ---- */

#define WS_FLAG_ALLOW_RSV1      0x01u
#define WS_FLAG_ALLOW_RSV2      0x02u
#define WS_FLAG_ALLOW_RSV3      0x04u
#define WS_FLAG_REQUIRE_MASK    0x08u
#define WS_FLAG_FORBID_MASK     0x10u

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void ws_mem_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void ws_mem_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    if (dst == src || len == 0u) {
        return;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL DWORD ws_mem_eq_ct(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD diff = 0u;
    DWORD i;
    for (i = 0u; i < len; i++) {
        diff |= (DWORD)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1u : 0u;
}

INTERNAL WORD ws_read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD ws_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL QWORD ws_read_be64(const BYTE *p) {
    return ((QWORD)ws_read_be32(p) << 32) | (QWORD)ws_read_be32(p + 4);
}

INTERNAL void ws_write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void ws_write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void ws_write_be64(BYTE *p, QWORD v) {
    ws_write_be32(p, (DWORD)(v >> 32));
    ws_write_be32(p + 4, (DWORD)(v & 0xFFFFFFFFu));
}

INTERNAL DWORD ws_rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32u - n));
}

/* ---- FIPS 180-4 SHA-1 ---- */

typedef struct ws_sha1_ctx_s {
    DWORD state[5];
    QWORD bit_count;
    DWORD buf_len;
    DWORD _pad;
    BYTE  buf[WS_SHA1_BLOCK_LEN];
} ws_sha1_ctx_t;

static ws_sha1_ctx_t g_sha1_ctx;

INTERNAL void ws_sha1_compress(DWORD state[5], const BYTE block[64]) {
    DWORD w[80];
    DWORD a, b, c, d, e, f, k, temp;
    DWORD i;

    for (i = 0u; i < 16u; i++) {
        w[i] = ws_read_be32(block + (i * 4u));
    }
    for (i = 16u; i < 80u; i++) {
        w[i] = ws_rotl32(w[i - 3u] ^ w[i - 8u] ^ w[i - 14u] ^ w[i - 16u], 1u);
    }

    a = state[0];
    b = state[1];
    c = state[2];
    d = state[3];
    e = state[4];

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
        temp = ws_rotl32(a, 5u) + f + e + k + w[i];
        e = d;
        d = c;
        c = ws_rotl32(b, 30u);
        b = a;
        a = temp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
}

INTERNAL void ws_sha1_init_internal(ws_sha1_ctx_t *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->bit_count = 0u;
    ctx->buf_len = 0u;
    ws_mem_zero(ctx->buf, WS_SHA1_BLOCK_LEN);
}

INTERNAL void ws_sha1_update_internal(ws_sha1_ctx_t *ctx, const BYTE *data, DWORD len) {
    DWORD i = 0u;
    if (len == 0u) {
        return;
    }
    ctx->bit_count += ((QWORD)len) * 8u;

    if (ctx->buf_len > 0u) {
        DWORD take = WS_SHA1_BLOCK_LEN - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        ws_mem_copy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        i += take;
        if (ctx->buf_len == WS_SHA1_BLOCK_LEN) {
            ws_sha1_compress(ctx->state, ctx->buf);
            ctx->buf_len = 0u;
        }
    }

    while (i + WS_SHA1_BLOCK_LEN <= len) {
        ws_sha1_compress(ctx->state, data + i);
        i += WS_SHA1_BLOCK_LEN;
    }

    if (i < len) {
        DWORD rem = len - i;
        ws_mem_copy(ctx->buf, data + i, rem);
        ctx->buf_len = rem;
    }
}

INTERNAL void ws_sha1_final_internal(ws_sha1_ctx_t *ctx, BYTE out_digest[20]) {
    DWORD i;
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        while (ctx->buf_len < WS_SHA1_BLOCK_LEN) {
            ctx->buf[ctx->buf_len++] = 0u;
        }
        ws_sha1_compress(ctx->state, ctx->buf);
        ctx->buf_len = 0u;
    }
    while (ctx->buf_len < 56u) {
        ctx->buf[ctx->buf_len++] = 0u;
    }
    ws_write_be64(ctx->buf + 56u, ctx->bit_count);
    ws_sha1_compress(ctx->state, ctx->buf);

    for (i = 0u; i < 5u; i++) {
        ws_write_be32(out_digest + (i * 4u), ctx->state[i]);
    }
    ws_sha1_init_internal(ctx);
}

/* ---- RFC 4648 Base64 ---- */

static const BYTE g_b64_table[64] = {
    'A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P',
    'Q','R','S','T','U','V','W','X','Y','Z','a','b','c','d','e','f',
    'g','h','i','j','k','l','m','n','o','p','q','r','s','t','u','v',
    'w','x','y','z','0','1','2','3','4','5','6','7','8','9','+','/'
};

INTERNAL LONG ws_b64_val(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (LONG)(c - 'A');
    if (c >= 'a' && c <= 'z') return (LONG)(c - 'a' + 26u);
    if (c >= '0' && c <= '9') return (LONG)(c - '0' + 52u);
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

INTERNAL DWORD ws_base64_encoded_len_internal(DWORD src_len) {
    return ((src_len + 2u) / 3u) * 4u;
}

INTERNAL LONG ws_base64_encode_internal(const BYTE *src, DWORD src_len,
                                        BYTE *dst, DWORD dst_cap) {
    DWORD needed = ws_base64_encoded_len_internal(src_len);
    DWORD i = 0u;
    DWORD o = 0u;

    if (dst_cap < needed) {
        return WS_ERR_BUFFER_SMALL;
    }

    while (i + 3u <= src_len) {
        DWORD v = ((DWORD)src[i] << 16) |
                  ((DWORD)src[i + 1u] << 8) |
                  ((DWORD)src[i + 2u]);
        dst[o++] = g_b64_table[(v >> 18) & 0x3Fu];
        dst[o++] = g_b64_table[(v >> 12) & 0x3Fu];
        dst[o++] = g_b64_table[(v >> 6)  & 0x3Fu];
        dst[o++] = g_b64_table[v & 0x3Fu];
        i += 3u;
    }

    if (i < src_len) {
        DWORD rem = src_len - i;
        DWORD v = (DWORD)src[i] << 16;
        if (rem == 2u) {
            v |= (DWORD)src[i + 1u] << 8;
        }
        dst[o++] = g_b64_table[(v >> 18) & 0x3Fu];
        dst[o++] = g_b64_table[(v >> 12) & 0x3Fu];
        dst[o++] = (rem == 2u) ? g_b64_table[(v >> 6) & 0x3Fu] : (BYTE)'=';
        dst[o++] = (BYTE)'=';
    }

    return (LONG)o;
}

INTERNAL LONG ws_base64_decode_internal(const BYTE *src, DWORD src_len,
                                        BYTE *dst, DWORD dst_cap) {
    DWORD i = 0u;
    DWORD o = 0u;

    if ((src_len & 3u) != 0u) {
        return WS_ERR_BAD_BASE64;
    }

    while (i < src_len) {
        BYTE c0 = src[i];
        BYTE c1 = src[i + 1u];
        BYTE c2 = src[i + 2u];
        BYTE c3 = src[i + 3u];
        LONG v0 = ws_b64_val(c0);
        LONG v1 = ws_b64_val(c1);
        LONG v2 = (c2 == '=') ? -2 : ws_b64_val(c2);
        LONG v3 = (c3 == '=') ? -2 : ws_b64_val(c3);

        if (v0 < 0 || v1 < 0 || v2 == -1 || v3 == -1) {
            return WS_ERR_BAD_BASE64;
        }
        if (v2 == -2 && v3 != -2) {
            return WS_ERR_BAD_BASE64;
        }
        if ((v2 == -2 || v3 == -2) && (i + 4u != src_len)) {
            return WS_ERR_BAD_BASE64;
        }

        if (o >= dst_cap) {
            return WS_ERR_BUFFER_SMALL;
        }
        dst[o++] = (BYTE)(((DWORD)v0 << 2) | ((DWORD)v1 >> 4));

        if (v2 >= 0) {
            if (o >= dst_cap) {
                return WS_ERR_BUFFER_SMALL;
            }
            dst[o++] = (BYTE)((((DWORD)v1 & 0x0Fu) << 4) | ((DWORD)v2 >> 2));
            if (v3 >= 0) {
                if (o >= dst_cap) {
                    return WS_ERR_BUFFER_SMALL;
                }
                dst[o++] = (BYTE)((((DWORD)v2 & 0x03u) << 6) | (DWORD)v3);
            } else {
                /* RFC 4648 canonical padding bit check */
                if (((DWORD)v2 & 0x03u) != 0u) {
                    return WS_ERR_BAD_BASE64;
                }
            }
        } else {
            if (((DWORD)v1 & 0x0Fu) != 0u) {
                return WS_ERR_BAD_BASE64;
            }
        }
        i += 4u;
    }

    return (LONG)o;
}

/* ---- RFC 6455 opcode & close status validation ---- */

INTERNAL DWORD ws_is_valid_opcode_internal(DWORD opcode) {
    return (opcode == WS_OP_CONT   ||
            opcode == WS_OP_TEXT   ||
            opcode == WS_OP_BINARY ||
            opcode == WS_OP_CLOSE  ||
            opcode == WS_OP_PING   ||
            opcode == WS_OP_PONG) ? 1u : 0u;
}

INTERNAL DWORD ws_is_control_opcode_internal(DWORD opcode) {
    return (opcode >= 0x8u && opcode <= 0xFu) ? 1u : 0u;
}

INTERNAL DWORD ws_is_valid_close_code_internal(DWORD code) {
    if (code >= 1000u && code <= 1011u) {
        if (code == 1004u || code == 1005u || code == 1006u) {
            return 0u;
        }
        return 1u;
    }
    if (code >= 3000u && code <= 4999u) {
        return 1u;
    }
    /* Rejects 1015 (TLS handshake failure), 1012..1014, 1016..2999, <1000, >=5000 */
    return 0u;
}

/* ---- RFC 3629 / RFC 6455 Section 8.1 UTF-8 validation ---- */

INTERNAL DWORD ws_validate_utf8_internal(const BYTE *buf, DWORD len) {
    DWORD i = 0u;
    while (i < len) {
        BYTE b0 = buf[i];
        if (b0 <= 0x7Fu) {
            i += 1u;
        } else if (b0 >= 0xC2u && b0 <= 0xDFu) {
            if (i + 2u > len) return 0u;
            if ((buf[i + 1u] & 0xC0u) != 0x80u) return 0u;
            i += 2u;
        } else if (b0 == 0xE0u) {
            if (i + 3u > len) return 0u;
            if (buf[i + 1u] < 0xA0u || buf[i + 1u] > 0xBFu) return 0u;
            if ((buf[i + 2u] & 0xC0u) != 0x80u) return 0u;
            i += 3u;
        } else if ((b0 >= 0xE1u && b0 <= 0xECu) || (b0 >= 0xEEu && b0 <= 0xEFu)) {
            if (i + 3u > len) return 0u;
            if ((buf[i + 1u] & 0xC0u) != 0x80u) return 0u;
            if ((buf[i + 2u] & 0xC0u) != 0x80u) return 0u;
            i += 3u;
        } else if (b0 == 0xEDu) {
            /* Reject UTF-16 surrogates U+D800..U+DFFF */
            if (i + 3u > len) return 0u;
            if (buf[i + 1u] < 0x80u || buf[i + 1u] > 0x9Fu) return 0u;
            if ((buf[i + 2u] & 0xC0u) != 0x80u) return 0u;
            i += 3u;
        } else if (b0 == 0xF0u) {
            if (i + 4u > len) return 0u;
            if (buf[i + 1u] < 0x90u || buf[i + 1u] > 0xBFu) return 0u;
            if ((buf[i + 2u] & 0xC0u) != 0x80u) return 0u;
            if ((buf[i + 3u] & 0xC0u) != 0x80u) return 0u;
            i += 4u;
        } else if (b0 >= 0xF1u && b0 <= 0xF3u) {
            if (i + 4u > len) return 0u;
            if ((buf[i + 1u] & 0xC0u) != 0x80u) return 0u;
            if ((buf[i + 2u] & 0xC0u) != 0x80u) return 0u;
            if ((buf[i + 3u] & 0xC0u) != 0x80u) return 0u;
            i += 4u;
        } else if (b0 == 0xF4u) {
            /* Max Unicode code point U+10FFFF */
            if (i + 4u > len) return 0u;
            if (buf[i + 1u] < 0x80u || buf[i + 1u] > 0x8Fu) return 0u;
            if ((buf[i + 2u] & 0xC0u) != 0x80u) return 0u;
            if ((buf[i + 3u] & 0xC0u) != 0x80u) return 0u;
            i += 4u;
        } else {
            return 0u;
        }
    }
    return 1u;
}

/* ---- Fast 4-byte XOR masking/unmasking ---- */

INTERNAL void ws_mask_xor_internal(BYTE *dst, const BYTE *src, DWORD len,
                                   const BYTE mask_key[4], DWORD offset) {
    DWORD off = offset & 3u;
    DWORD i = 0u;
    DWORD m0 = (DWORD)mask_key[off];
    DWORD m1 = (DWORD)mask_key[(off + 1u) & 3u];
    DWORD m2 = (DWORD)mask_key[(off + 2u) & 3u];
    DWORD m3 = (DWORD)mask_key[(off + 3u) & 3u];

    /* Process 4 bytes per iteration with byte loads/stores to avoid UB. */
    while (i + 4u <= len) {
        dst[i]      = (BYTE)(src[i]      ^ m0);
        dst[i + 1u] = (BYTE)(src[i + 1u] ^ m1);
        dst[i + 2u] = (BYTE)(src[i + 2u] ^ m2);
        dst[i + 3u] = (BYTE)(src[i + 3u] ^ m3);
        i += 4u;
    }

    while (i < len) {
        dst[i] = (BYTE)(src[i] ^ mask_key[(off + i) & 3u]);
        i += 1u;
    }
}

/* ---- Exported ABI metadata & buffer accessors ---- */

WASM_EXPORT DWORD ws_get_abi_version(void) {
    return WS_ABI_VERSION;
}

WASM_EXPORT BYTE *ws_get_scratch_buf(void) {
    return g_ws_scratch;
}

WASM_EXPORT DWORD ws_get_scratch_size(void) {
    return WS_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *ws_get_frame_buf(void) {
    return g_ws_frame_buf;
}

WASM_EXPORT DWORD ws_get_frame_buf_size(void) {
    return WS_FRAME_BUF_SIZE;
}

WASM_EXPORT BYTE *ws_get_accept_buf(void) {
    return g_ws_accept_buf;
}

/* ---- Exported SHA-1 API ---- */

WASM_EXPORT void ws_sha1_init(void) {
    ws_sha1_init_internal(&g_sha1_ctx);
}

WASM_EXPORT void ws_sha1_update(const BYTE *data, DWORD len) {
    if (data == NULL && len > 0u) {
        return;
    }
    ws_sha1_update_internal(&g_sha1_ctx, data, len);
}

WASM_EXPORT LONG ws_sha1_final(BYTE *out_digest20) {
    if (out_digest20 == NULL) {
        return WS_ERR_INVALID;
    }
    ws_sha1_final_internal(&g_sha1_ctx, out_digest20);
    return (LONG)WS_SHA1_DIGEST_LEN;
}

WASM_EXPORT LONG ws_sha1(const BYTE *data, DWORD len, BYTE *out_digest20) {
    ws_sha1_ctx_t ctx;
    if (out_digest20 == NULL || (data == NULL && len > 0u)) {
        return WS_ERR_INVALID;
    }
    ws_sha1_init_internal(&ctx);
    ws_sha1_update_internal(&ctx, data, len);
    ws_sha1_final_internal(&ctx, out_digest20);
    return (LONG)WS_SHA1_DIGEST_LEN;
}

/* ---- Exported Base64 API ---- */

WASM_EXPORT DWORD ws_base64_encoded_len(DWORD src_len) {
    return ws_base64_encoded_len_internal(src_len);
}

WASM_EXPORT LONG ws_base64_encode(const BYTE *src, DWORD src_len,
                                  BYTE *dst, DWORD dst_cap) {
    if (dst == NULL || (src == NULL && src_len > 0u)) {
        return WS_ERR_INVALID;
    }
    return ws_base64_encode_internal(src, src_len, dst, dst_cap);
}

WASM_EXPORT LONG ws_base64_decode(const BYTE *src, DWORD src_len,
                                  BYTE *dst, DWORD dst_cap) {
    if (dst == NULL || (src == NULL && src_len > 0u)) {
        return WS_ERR_INVALID;
    }
    return ws_base64_decode_internal(src, src_len, dst, dst_cap);
}

/* ---- Exported RFC 6455 Sec-WebSocket-Key / Sec-WebSocket-Accept API ---- */

WASM_EXPORT LONG ws_validate_key(const BYTE *key, DWORD key_len) {
    BYTE raw[WS_KEY_RAW_LEN];
    LONG decoded;
    if (key == NULL || key_len != WS_KEY_B64_LEN) {
        return 0;
    }
    decoded = ws_base64_decode_internal(key, key_len, raw, WS_KEY_RAW_LEN);
    return (decoded == (LONG)WS_KEY_RAW_LEN) ? 1 : 0;
}

WASM_EXPORT LONG ws_compute_accept(const BYTE *key, DWORD key_len,
                                   BYTE *out_buf, DWORD out_cap) {
    ws_sha1_ctx_t ctx;
    BYTE digest[WS_SHA1_DIGEST_LEN];
    LONG b64_len;

    if (key == NULL || key_len == 0u || out_buf == NULL) {
        return WS_ERR_INVALID;
    }
    if (out_cap < WS_ACCEPT_LEN) {
        return WS_ERR_BUFFER_SMALL;
    }

    ws_sha1_init_internal(&ctx);
    ws_sha1_update_internal(&ctx, key, key_len);
    ws_sha1_update_internal(&ctx, g_ws_guid, WS_GUID_LEN);
    ws_sha1_final_internal(&ctx, digest);

    b64_len = ws_base64_encode_internal(digest, WS_SHA1_DIGEST_LEN, out_buf, out_cap);
    if (b64_len < 0) {
        return b64_len;
    }
    if (out_cap > (DWORD)b64_len) {
        out_buf[b64_len] = 0u;
    }
    return b64_len;
}

WASM_EXPORT LONG ws_compute_accept_static(const BYTE *key, DWORD key_len) {
    return ws_compute_accept(key, key_len, g_ws_accept_buf, WS_ACCEPT_BUF_SIZE);
}

WASM_EXPORT LONG ws_verify_accept(const BYTE *key, DWORD key_len,
                                  const BYTE *accept, DWORD accept_len) {
    BYTE expected[WS_ACCEPT_LEN];
    LONG n;
    if (key == NULL || accept == NULL || accept_len != WS_ACCEPT_LEN) {
        return 0;
    }
    n = ws_compute_accept(key, key_len, expected, WS_ACCEPT_LEN);
    if (n != (LONG)WS_ACCEPT_LEN) {
        return 0;
    }
    return (LONG)ws_mem_eq_ct(expected, accept, WS_ACCEPT_LEN);
}

/* ---- Exported validation helpers ---- */

WASM_EXPORT DWORD ws_is_valid_opcode(DWORD opcode) {
    return ws_is_valid_opcode_internal(opcode);
}

WASM_EXPORT DWORD ws_is_control_opcode(DWORD opcode) {
    return ws_is_control_opcode_internal(opcode);
}

WASM_EXPORT DWORD ws_is_valid_close_code(DWORD code) {
    return ws_is_valid_close_code_internal(code);
}

WASM_EXPORT DWORD ws_validate_utf8(const BYTE *buf, DWORD len) {
    if (buf == NULL && len > 0u) {
        return 0u;
    }
    return ws_validate_utf8_internal(buf, len);
}

/* ---- Exported masking XOR API ---- */

WASM_EXPORT LONG ws_mask_xor_inplace(BYTE *buf, DWORD len,
                                     const BYTE *mask_key4, DWORD offset) {
    if (mask_key4 == NULL || (buf == NULL && len > 0u)) {
        return WS_ERR_INVALID;
    }
    ws_mask_xor_internal(buf, buf, len, mask_key4, offset);
    return (LONG)len;
}

WASM_EXPORT LONG ws_mask_xor_copy(BYTE *dst, const BYTE *src, DWORD len,
                                  const BYTE *mask_key4, DWORD offset) {
    if (mask_key4 == NULL || (len > 0u && (dst == NULL || src == NULL))) {
        return WS_ERR_INVALID;
    }
    ws_mask_xor_internal(dst, src, len, mask_key4, offset);
    return (LONG)len;
}

/* ---- Exported frame header size, encode, decode ---- */

WASM_EXPORT DWORD ws_frame_header_size(QWORD payload_len, DWORD masked) {
    DWORD size = 2u;
    if (payload_len <= WS_LEN_MAX_7BIT) {
        size = 2u;
    } else if (payload_len <= WS_LEN_MAX_16BIT) {
        size = 4u;
    } else {
        size = 10u;
    }
    if (masked != 0u) {
        size += 4u;
    }
    return size;
}

WASM_EXPORT LONG ws_encode_frame_header(BYTE *out, DWORD out_cap,
                                        DWORD fin, DWORD rsv_bits,
                                        DWORD opcode, DWORD masked,
                                        const BYTE *mask_key4,
                                        QWORD payload_len) {
    DWORD pos = 0u;
    DWORD is_ctrl;
    DWORD needed;

    if (out == NULL) {
        return WS_ERR_INVALID;
    }
    if (rsv_bits > 7u) {
        return WS_ERR_BAD_RSV;
    }
    if (!ws_is_valid_opcode_internal(opcode)) {
        return WS_ERR_BAD_OPCODE;
    }
    if (payload_len > WS_LEN_MAX_63BIT) {
        return WS_ERR_BAD_LENGTH;
    }
    if (masked != 0u && mask_key4 == NULL) {
        return WS_ERR_INVALID;
    }

    is_ctrl = ws_is_control_opcode_internal(opcode);
    if (is_ctrl) {
        if (fin == 0u) {
            return WS_ERR_CTRL_FRAGMENTED;
        }
        if (payload_len > WS_MAX_CTRL_PAYLOAD) {
            return WS_ERR_CTRL_TOO_LARGE;
        }
    }

    needed = ws_frame_header_size(payload_len, masked);
    if (out_cap < needed) {
        return WS_ERR_BUFFER_SMALL;
    }

    out[pos++] = (BYTE)(((fin != 0u ? 1u : 0u) << 7) |
                        ((rsv_bits & 0x07u) << 4) |
                        (opcode & 0x0Fu));

    if (payload_len <= WS_LEN_MAX_7BIT) {
        out[pos++] = (BYTE)((masked != 0u ? 0x80u : 0u) | (DWORD)payload_len);
    } else if (payload_len <= WS_LEN_MAX_16BIT) {
        out[pos++] = (BYTE)((masked != 0u ? 0x80u : 0u) | WS_LEN_EXT16_MARKER);
        ws_write_be16(out + pos, (WORD)payload_len);
        pos += 2u;
    } else {
        out[pos++] = (BYTE)((masked != 0u ? 0x80u : 0u) | WS_LEN_EXT64_MARKER);
        ws_write_be64(out + pos, payload_len);
        pos += 8u;
    }

    if (masked != 0u) {
        ws_mem_copy(out + pos, mask_key4, 4u);
        pos += 4u;
    }

    return (LONG)pos;
}

WASM_EXPORT LONG ws_decode_frame_header(const BYTE *buf, DWORD len,
                                        DWORD flags,
                                        ws_frame_header_t *out_hdr) {
    BYTE b0, b1;
    DWORD fin, rsv1, rsv2, rsv3, opcode, masked, len7;
    DWORD hdr_len = 2u;
    QWORD payload_len = 0u;

    if (buf == NULL || out_hdr == NULL) {
        return WS_ERR_INVALID;
    }
    if (len < WS_MIN_HEADER_LEN) {
        return WS_MORE;
    }

    b0 = buf[0];
    b1 = buf[1];

    fin    = (DWORD)((b0 >> 7) & 0x01u);
    rsv1   = (DWORD)((b0 >> 6) & 0x01u);
    rsv2   = (DWORD)((b0 >> 5) & 0x01u);
    rsv3   = (DWORD)((b0 >> 4) & 0x01u);
    opcode = (DWORD)(b0 & 0x0Fu);
    masked = (DWORD)((b1 >> 7) & 0x01u);
    len7   = (DWORD)(b1 & 0x7Fu);

    if (rsv1 && !(flags & WS_FLAG_ALLOW_RSV1)) return WS_ERR_BAD_RSV;
    if (rsv2 && !(flags & WS_FLAG_ALLOW_RSV2)) return WS_ERR_BAD_RSV;
    if (rsv3 && !(flags & WS_FLAG_ALLOW_RSV3)) return WS_ERR_BAD_RSV;

    if (!ws_is_valid_opcode_internal(opcode)) {
        return WS_ERR_BAD_OPCODE;
    }

    if (masked && (flags & WS_FLAG_FORBID_MASK)) {
        return WS_ERR_MASK_FORBIDDEN;
    }
    if (!masked && (flags & WS_FLAG_REQUIRE_MASK)) {
        return WS_ERR_MASK_REQUIRED;
    }

    if (ws_is_control_opcode_internal(opcode)) {
        if (!fin) {
            return WS_ERR_CTRL_FRAGMENTED;
        }
        if (len7 > WS_MAX_CTRL_PAYLOAD) {
            return WS_ERR_CTRL_TOO_LARGE;
        }
    }

    if (len7 <= WS_LEN_MAX_7BIT) {
        payload_len = (QWORD)len7;
        hdr_len = 2u;
    } else if (len7 == WS_LEN_EXT16_MARKER) {
        hdr_len = 4u;
        if (len < hdr_len) {
            return WS_MORE;
        }
        payload_len = (QWORD)ws_read_be16(buf + 2u);
        if (payload_len < 126u) {
            return WS_ERR_NON_MINIMAL_LEN;
        }
    } else {
        hdr_len = 10u;
        if (len < hdr_len) {
            return WS_MORE;
        }
        payload_len = ws_read_be64(buf + 2u);
        if (payload_len > WS_LEN_MAX_63BIT) {
            return WS_ERR_BAD_LENGTH;
        }
        if (payload_len < 65536u) {
            return WS_ERR_NON_MINIMAL_LEN;
        }
    }

    if (masked) {
        if (len < hdr_len + 4u) {
            return WS_MORE;
        }
        ws_mem_copy(out_hdr->mask_key, buf + hdr_len, 4u);
        hdr_len += 4u;
    } else {
        ws_mem_zero(out_hdr->mask_key, 4u);
    }

    out_hdr->fin = fin;
    out_hdr->rsv1 = rsv1;
    out_hdr->rsv2 = rsv2;
    out_hdr->rsv3 = rsv3;
    out_hdr->opcode = opcode;
    out_hdr->masked = masked;
    out_hdr->header_len = hdr_len;
    out_hdr->_pad = 0u;
    out_hdr->payload_len = payload_len;
    ws_mem_zero(out_hdr->_pad2, 4u);

    return (LONG)hdr_len;
}

/* ---- Exported full frame encode / close frame helpers ---- */

WASM_EXPORT LONG ws_encode_frame(BYTE *out, DWORD out_cap,
                                 DWORD fin, DWORD rsv_bits,
                                 DWORD opcode, DWORD masked,
                                 const BYTE *mask_key4,
                                 const BYTE *payload, DWORD payload_len) {
    LONG hdr_len;
    DWORD total;

    if (out == NULL || (payload_len > 0u && payload == NULL)) {
        return WS_ERR_INVALID;
    }

    hdr_len = ws_encode_frame_header(out, out_cap, fin, rsv_bits, opcode,
                                     masked, mask_key4, (QWORD)payload_len);
    if (hdr_len < 0) {
        return hdr_len;
    }

    total = (DWORD)hdr_len + payload_len;
    if (total < (DWORD)hdr_len || out_cap < total) {
        return WS_ERR_BUFFER_SMALL;
    }

    if (payload_len > 0u) {
        if (masked != 0u) {
            ws_mask_xor_internal(out + hdr_len, payload, payload_len, mask_key4, 0u);
        } else {
            ws_mem_copy(out + hdr_len, payload, payload_len);
        }
    }

    return (LONG)total;
}

WASM_EXPORT LONG ws_encode_close_frame(BYTE *out, DWORD out_cap,
                                       DWORD code,
                                       const BYTE *reason, DWORD reason_len,
                                       DWORD masked, const BYTE *mask_key4) {
    BYTE body[WS_MAX_CTRL_PAYLOAD];
    DWORD body_len = 0u;

    if (out == NULL || (reason_len > 0u && reason == NULL)) {
        return WS_ERR_INVALID;
    }
    if (reason_len > 0u && code == 0u) {
        return WS_ERR_BAD_CLOSE_LEN;
    }
    if (code != 0u) {
        if (!ws_is_valid_close_code_internal(code)) {
            return WS_ERR_BAD_CLOSE_CODE;
        }
        if (2u + reason_len > WS_MAX_CTRL_PAYLOAD) {
            return WS_ERR_CTRL_TOO_LARGE;
        }
        if (reason_len > 0u && !ws_validate_utf8_internal(reason, reason_len)) {
            return WS_ERR_BAD_UTF8;
        }
        ws_write_be16(body, (WORD)code);
        if (reason_len > 0u) {
            ws_mem_copy(body + 2u, reason, reason_len);
        }
        body_len = 2u + reason_len;
    }

    return ws_encode_frame(out, out_cap, 1u, 0u, WS_OP_CLOSE,
                           masked, mask_key4, body, body_len);
}

WASM_EXPORT LONG ws_validate_close_payload(const BYTE *payload, DWORD len,
                                           WORD *out_code) {
    WORD code;

    if (payload == NULL && len > 0u) {
        return WS_ERR_INVALID;
    }
    if (len == 0u) {
        if (out_code != NULL) {
            *out_code = 0u;
        }
        return WS_OK;
    }
    if (len == 1u) {
        return WS_ERR_BAD_CLOSE_LEN;
    }
    if (len > WS_MAX_CTRL_PAYLOAD) {
        return WS_ERR_CTRL_TOO_LARGE;
    }
    code = ws_read_be16(payload);
    if (!ws_is_valid_close_code_internal((DWORD)code)) {
        return WS_ERR_BAD_CLOSE_CODE;
    }
    if (len > 2u && !ws_validate_utf8_internal(payload + 2u, len - 2u)) {
        return WS_ERR_BAD_UTF8;
    }
    if (out_code != NULL) {
        *out_code = code;
    }
    return (LONG)code;
}
