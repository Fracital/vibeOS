/*
 * Standalone freestanding wasm32 binary-to-text and percent-encoding core.
 *
 * Backing libraries:
 *   - crypt32.dll (CryptBinaryToStringA/W, CryptStringToBinaryA/W core)
 *   - urlmon.dll  (RFC 3986 percent-encoding / decoding core)
 *
 * Specifications:
 *   - RFC 4648: The Base16, Base32, and Base64 Data Encodings
 *       Section 4: Base 64 Encoding (standard alphabet)
 *       Section 5: Base 64 Encoding with URL and Filename Safe Alphabet
 *       Section 6: Base 32 Encoding (standard alphabet)
 *       Section 7: Base 32 Encoding with Extended Hex Alphabet
 *       Section 8: Base 16 Encoding (hexadecimal)
 *   - RFC 3986: Uniform Resource Identifier (URI): Generic Syntax
 *       Section 2.1: Percent-Encoding
 *       Section 2.3: Unreserved Characters (ALPHA / DIGIT / "-" / "." / "_" / "~")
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
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define BE_OK                  0
#define BE_ERR_INVALID        -1
#define BE_ERR_BUFFER_SMALL   -2
#define BE_ERR_BAD_CHAR       -3
#define BE_ERR_BAD_LENGTH     -4
#define BE_ERR_BAD_PADDING    -5
#define BE_ERR_NON_CANONICAL  -6
#define BE_ERR_BAD_ESCAPE     -7
#define BE_ERR_OVERFLOW       -8

/* ---- Base64 flags ---- */

#define BE_B64_STANDARD           0x00u
#define BE_B64_URLSAFE            0x01u
#define BE_B64_NO_PAD             0x02u
#define BE_B64_WRAP_64            0x04u
#define BE_B64_WRAP_76            0x08u
#define BE_B64_CRLF_END           0x10u

#define BE_B64_DEC_STRICT         0x00u
#define BE_B64_DEC_URLSAFE        0x01u
#define BE_B64_DEC_NO_PAD         0x02u
#define BE_B64_DEC_IGNORE_WS      0x04u
#define BE_B64_DEC_AUTO_ALPHA     0x08u
#define BE_B64_DEC_ALLOW_NONCANON 0x10u

/* ---- Base32 flags ---- */

#define BE_B32_STANDARD           0x00u
#define BE_B32_HEX                0x01u
#define BE_B32_NO_PAD             0x02u
#define BE_B32_WRAP_64            0x04u
#define BE_B32_WRAP_76            0x08u
#define BE_B32_CRLF_END           0x10u

#define BE_B32_DEC_STRICT         0x00u
#define BE_B32_DEC_HEX            0x01u
#define BE_B32_DEC_NO_PAD         0x02u
#define BE_B32_DEC_IGNORE_WS      0x04u
#define BE_B32_DEC_CASE_INSENS    0x08u
#define BE_B32_DEC_ALLOW_NONCANON 0x10u

/* ---- Base16 / Hex flags ---- */

#define BE_HEX_LOWER              0x00u
#define BE_HEX_UPPER              0x01u
#define BE_HEX_WRAP_64            0x04u
#define BE_HEX_WRAP_76            0x08u
#define BE_HEX_CRLF_END           0x10u

#define BE_HEX_DEC_STRICT         0x00u
#define BE_HEX_DEC_TOLERANT       0x01u

/* ---- RFC 3986 percent-encoding flags ---- */

#define BE_PCT_UPPER              0x00u
#define BE_PCT_LOWER              0x01u
#define BE_PCT_FORM_PLUS          0x02u

/* ---- crypt32.dll compatible flag subset ---- */

#define CRYPT_STR_BASE64          0x00000001u
#define CRYPT_STR_HEX             0x00000004u
#define CRYPT_STR_HEXRAW          0x0000000Cu
#define CRYPT_STR_BASE64URI       0x0000000Du
#define CRYPT_STR_STRICT          0x20000000u
#define CRYPT_STR_NOCRLF          0x40000000u
#define CRYPT_STR_NOCR            0x80000000u

/* ---- Static scratch buffers (keep large buffers off 64 KiB wasm stack) ---- */

#define BE_IN_CAP   65536u
#define BE_OUT_CAP  262144u

static BYTE g_in_buf[BE_IN_CAP];
static BYTE g_out_buf[BE_OUT_CAP];
static LONG g_last_error = BE_OK;

/* ---- Alphabets ---- */

static const BYTE B64_STD_ALPHA[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
static const BYTE B64_URL_ALPHA[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

static const BYTE B32_STD_ALPHA[33] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
static const BYTE B32_HEX_ALPHA[33] =
    "0123456789ABCDEFGHIJKLMNOPQRSTUV";

static const BYTE HEX_LOWER_ALPHA[17] = "0123456789abcdef";
static const BYTE HEX_UPPER_ALPHA[17] = "0123456789ABCDEF";

/* ---- Internal helpers ---- */

INTERNAL LONG be_set_err(LONG err) {
    g_last_error = err;
    return err;
}

INTERNAL int be_is_ws(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t' || c == (BYTE)'\r' ||
            c == (BYTE)'\n' || c == (BYTE)'\v' || c == (BYTE)'\f');
}

INTERNAL int be_is_unreserved(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') return 1;
    if (c >= (BYTE)'a' && c <= (BYTE)'z') return 1;
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return 1;
    return (c == (BYTE)'-' || c == (BYTE)'.' || c == (BYTE)'_' || c == (BYTE)'~');
}

INTERNAL DWORD be_wrap_width(DWORD flags) {
    if ((flags & BE_B64_WRAP_64) != 0u) return 64u;
    if ((flags & BE_B64_WRAP_76) != 0u) return 76u;
    return 0u;
}

INTERNAL int be_emit_char(BYTE *dst, DWORD dst_cap, DWORD *pos, DWORD *col,
                          DWORD wrap, BYTE c) {
    if (wrap != 0u && *col == wrap) {
        if (*pos > dst_cap || dst_cap - *pos < 2u) {
            return BE_ERR_BUFFER_SMALL;
        }
        dst[(*pos)++] = (BYTE)'\r';
        dst[(*pos)++] = (BYTE)'\n';
        *col = 0u;
    }
    if (*pos >= dst_cap) {
        return BE_ERR_BUFFER_SMALL;
    }
    dst[(*pos)++] = c;
    if (wrap != 0u) {
        (*col)++;
    }
    return BE_OK;
}

INTERNAL int be_emit_crlf(BYTE *dst, DWORD dst_cap, DWORD *pos) {
    if (*pos > dst_cap || dst_cap - *pos < 2u) {
        return BE_ERR_BUFFER_SMALL;
    }
    dst[(*pos)++] = (BYTE)'\r';
    dst[(*pos)++] = (BYTE)'\n';
    return BE_OK;
}

INTERNAL int be_b64_val(BYTE c, DWORD flags) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') return (int)(c - (BYTE)'A');
    if (c >= (BYTE)'a' && c <= (BYTE)'z') return (int)(c - (BYTE)'a' + 26u);
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return (int)(c - (BYTE)'0' + 52u);
    if ((flags & BE_B64_DEC_AUTO_ALPHA) != 0u) {
        if (c == (BYTE)'+' || c == (BYTE)'-') return 62;
        if (c == (BYTE)'/' || c == (BYTE)'_') return 63;
        return -1;
    }
    if ((flags & BE_B64_DEC_URLSAFE) != 0u) {
        if (c == (BYTE)'-') return 62;
        if (c == (BYTE)'_') return 63;
        return -1;
    }
    if (c == (BYTE)'+') return 62;
    if (c == (BYTE)'/') return 63;
    return -1;
}

INTERNAL int be_b32_val(BYTE c, DWORD flags) {
    BYTE uc = c;
    if ((flags & BE_B32_DEC_CASE_INSENS) != 0u &&
        uc >= (BYTE)'a' && uc <= (BYTE)'z') {
        uc = (BYTE)(uc - (BYTE)('a' - 'A'));
    }
    if ((flags & BE_B32_DEC_HEX) != 0u) {
        if (uc >= (BYTE)'0' && uc <= (BYTE)'9') return (int)(uc - (BYTE)'0');
        if (uc >= (BYTE)'A' && uc <= (BYTE)'V') return (int)(uc - (BYTE)'A' + 10u);
        return -1;
    }
    if (uc >= (BYTE)'A' && uc <= (BYTE)'Z') return (int)(uc - (BYTE)'A');
    if (uc >= (BYTE)'2' && uc <= (BYTE)'7') return (int)(uc - (BYTE)'2' + 26u);
    return -1;
}

INTERNAL int be_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return (int)(c - (BYTE)'0');
    if (c >= (BYTE)'A' && c <= (BYTE)'F') return (int)(c - (BYTE)'A' + 10u);
    if (c >= (BYTE)'a' && c <= (BYTE)'f') return (int)(c - (BYTE)'a' + 10u);
    return -1;
}

INTERNAL LONG be_add_wrap_len(DWORD raw_len, DWORD flags) {
    DWORD wrap = be_wrap_width(flags);
    DWORD total = raw_len;
    if (wrap != 0u && raw_len > 0u) {
        DWORD lines = (raw_len - 1u) / wrap;
        DWORD crlfs = lines * 2u;
        if ((flags & BE_B64_CRLF_END) != 0u) {
            crlfs += 2u;
        }
        if (total > 0x7FFFFFFFu - crlfs) {
            return BE_ERR_OVERFLOW;
        }
        total += crlfs;
    } else if ((flags & BE_B64_CRLF_END) != 0u && raw_len > 0u) {
        if (total > 0x7FFFFFFFu - 2u) {
            return BE_ERR_OVERFLOW;
        }
        total += 2u;
    }
    if (total > 0x7FFFFFFFu) {
        return BE_ERR_OVERFLOW;
    }
    return (LONG)total;
}

/* ---- Scratch buffer and diagnostic exports ---- */

WASM_EXPORT BYTE *be_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD be_get_in_cap(void) {
    return BE_IN_CAP;
}

WASM_EXPORT BYTE *be_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD be_get_out_cap(void) {
    return BE_OUT_CAP;
}

WASM_EXPORT LONG be_last_error(void) {
    return g_last_error;
}

/* ---- Constant-time byte buffer equality comparison ---- */

WASM_EXPORT LONG be_ct_equal(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    DWORD diff = 0u;
    if (len > 0u && (a == NULL || b == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }
    for (i = 0u; i < len; i++) {
        diff |= (DWORD)(a[i] ^ b[i]);
        __asm__ volatile("" : "+r"(diff));
    }
    g_last_error = BE_OK;
    return (LONG)(1u ^ ((diff | (0u - diff)) >> 31));
}

WASM_EXPORT LONG be_ct_equal_len(const BYTE *a, DWORD a_len,
                                 const BYTE *b, DWORD b_len) {
    DWORD i;
    DWORD diff = a_len ^ b_len;
    DWORD n = (a_len < b_len) ? a_len : b_len;
    if ((a_len > 0u && a == NULL) || (b_len > 0u && b == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }
    for (i = 0u; i < n; i++) {
        diff |= (DWORD)(a[i] ^ b[i]);
        __asm__ volatile("" : "+r"(diff));
    }
    g_last_error = BE_OK;
    return (LONG)(1u ^ ((diff | (0u - diff)) >> 31));
}

/* ---- Base64 size calculation (RFC 4648 Section 4 & 5) ---- */

WASM_EXPORT LONG be_b64_encode_len(DWORD src_len, DWORD flags) {
    DWORD raw_len;
    DWORD full = src_len / 3u;
    DWORD rem = src_len % 3u;
    if (full > (0x7FFFFFFFu / 4u)) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    raw_len = full * 4u;
    if (rem > 0u) {
        DWORD extra = ((flags & BE_B64_NO_PAD) != 0u) ? (rem + 1u) : 4u;
        if (raw_len > 0x7FFFFFFFu - extra) {
            return be_set_err(BE_ERR_OVERFLOW);
        }
        raw_len += extra;
    }
    return be_add_wrap_len(raw_len, flags);
}

WASM_EXPORT LONG be_b64_decode_max_len(DWORD src_len) {
    DWORD groups = (src_len + 3u) / 4u;
    if (groups > (0x7FFFFFFFu / 3u)) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    return (LONG)(groups * 3u);
}

/* ---- Base64 encode (RFC 4648 Section 4 & 5) ---- */

WASM_EXPORT LONG be_b64_encode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    const BYTE *alpha = ((flags & BE_B64_URLSAFE) != 0u)
                            ? B64_URL_ALPHA : B64_STD_ALPHA;
    DWORD no_pad = (flags & BE_B64_NO_PAD) != 0u;
    DWORD wrap = be_wrap_width(flags);
    DWORD pos = 0u;
    DWORD col = 0u;
    DWORD i = 0u;
    int rc;

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }
    if (src_len == 0u) {
        g_last_error = BE_OK;
        return 0;
    }

    while (i + 3u <= src_len) {
        DWORD v = ((DWORD)src[i] << 16) |
                  ((DWORD)src[i + 1u] << 8) |
                  (DWORD)src[i + 2u];
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[(v >> 18) & 0x3Fu]);
        if (rc != BE_OK) return be_set_err(rc);
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[(v >> 12) & 0x3Fu]);
        if (rc != BE_OK) return be_set_err(rc);
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[(v >> 6) & 0x3Fu]);
        if (rc != BE_OK) return be_set_err(rc);
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[v & 0x3Fu]);
        if (rc != BE_OK) return be_set_err(rc);
        i += 3u;
    }

    if (i < src_len) {
        DWORD rem = src_len - i;
        DWORD v = (DWORD)src[i] << 16;
        if (rem == 2u) {
            v |= (DWORD)src[i + 1u] << 8;
        }
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[(v >> 18) & 0x3Fu]);
        if (rc != BE_OK) return be_set_err(rc);
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[(v >> 12) & 0x3Fu]);
        if (rc != BE_OK) return be_set_err(rc);
        if (rem == 2u) {
            rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[(v >> 6) & 0x3Fu]);
            if (rc != BE_OK) return be_set_err(rc);
            if (!no_pad) {
                rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, (BYTE)'=');
                if (rc != BE_OK) return be_set_err(rc);
            }
        } else if (!no_pad) {
            rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, (BYTE)'=');
            if (rc != BE_OK) return be_set_err(rc);
            rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, (BYTE)'=');
            if (rc != BE_OK) return be_set_err(rc);
        }
    }

    if ((flags & BE_B64_CRLF_END) != 0u && pos > 0u) {
        rc = be_emit_crlf(dst, dst_cap, &pos);
        if (rc != BE_OK) return be_set_err(rc);
    }

    if (pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)pos;
}

/* ---- Base64 decode (RFC 4648 Section 4 & 5) ---- */

WASM_EXPORT LONG be_b64_decode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    DWORD ignore_ws = (flags & BE_B64_DEC_IGNORE_WS) != 0u;
    DWORD no_pad = (flags & BE_B64_DEC_NO_PAD) != 0u;
    DWORD allow_noncanon = (flags & BE_B64_DEC_ALLOW_NONCANON) != 0u;
    DWORD out_pos = 0u;
    DWORD i = 0u;
    DWORD qlen = 0u;
    DWORD pad_count = 0u;
    BYTE  q[4];

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }

    while (i < src_len) {
        BYTE c = src[i++];
        int v;

        if (ignore_ws && be_is_ws(c)) {
            continue;
        }
        if (c == (BYTE)'=') {
            if (no_pad) {
                return be_set_err(BE_ERR_BAD_PADDING);
            }
            if (pad_count == 0u && (qlen == 2u || qlen == 3u)) {
                pad_count = 1u;
                qlen++;
            } else if (pad_count == 1u && qlen == 3u) {
                pad_count = 2u;
                qlen++;
            } else {
                return be_set_err(BE_ERR_BAD_PADDING);
            }
        } else {
            if (pad_count != 0u) {
                return be_set_err(BE_ERR_BAD_PADDING);
            }
            v = be_b64_val(c, flags);
            if (v < 0) {
                return be_set_err(BE_ERR_BAD_CHAR);
            }
            q[qlen++] = (BYTE)v;
        }

        if (qlen == 4u) {
            if (pad_count == 0u) {
                DWORD bits = ((DWORD)q[0] << 18) | ((DWORD)q[1] << 12) |
                             ((DWORD)q[2] << 6) | (DWORD)q[3];
                if (out_pos > dst_cap || dst_cap - out_pos < 3u) {
                    return be_set_err(BE_ERR_BUFFER_SMALL);
                }
                dst[out_pos++] = (BYTE)((bits >> 16) & 0xFFu);
                dst[out_pos++] = (BYTE)((bits >> 8) & 0xFFu);
                dst[out_pos++] = (BYTE)(bits & 0xFFu);
            } else if (pad_count == 1u) {
                DWORD bits = ((DWORD)q[0] << 18) | ((DWORD)q[1] << 12) |
                             ((DWORD)q[2] << 6);
                if (!allow_noncanon && (q[2] & 0x03u) != 0u) {
                    return be_set_err(BE_ERR_NON_CANONICAL);
                }
                if (out_pos > dst_cap || dst_cap - out_pos < 2u) {
                    return be_set_err(BE_ERR_BUFFER_SMALL);
                }
                dst[out_pos++] = (BYTE)((bits >> 16) & 0xFFu);
                dst[out_pos++] = (BYTE)((bits >> 8) & 0xFFu);
            } else {
                DWORD bits = ((DWORD)q[0] << 18) | ((DWORD)q[1] << 12);
                if (!allow_noncanon && (q[1] & 0x0Fu) != 0u) {
                    return be_set_err(BE_ERR_NON_CANONICAL);
                }
                if (out_pos >= dst_cap) {
                    return be_set_err(BE_ERR_BUFFER_SMALL);
                }
                dst[out_pos++] = (BYTE)((bits >> 16) & 0xFFu);
            }
            qlen = 0u;
            if (pad_count != 0u) {
                /* After a padded final quantum, only ignored whitespace may follow. */
                while (i < src_len) {
                    BYTE tc = src[i++];
                    if (ignore_ws && be_is_ws(tc)) {
                        continue;
                    }
                    return be_set_err(BE_ERR_BAD_PADDING);
                }
                break;
            }
        }
    }

    if (qlen != 0u) {
        if (!no_pad || pad_count != 0u) {
            return be_set_err(BE_ERR_BAD_LENGTH);
        }
        if (qlen == 1u) {
            return be_set_err(BE_ERR_BAD_LENGTH);
        }
        if (qlen == 2u) {
            DWORD bits = ((DWORD)q[0] << 18) | ((DWORD)q[1] << 12);
            if (!allow_noncanon && (q[1] & 0x0Fu) != 0u) {
                return be_set_err(BE_ERR_NON_CANONICAL);
            }
            if (out_pos >= dst_cap) {
                return be_set_err(BE_ERR_BUFFER_SMALL);
            }
            dst[out_pos++] = (BYTE)((bits >> 16) & 0xFFu);
        } else if (qlen == 3u) {
            DWORD bits = ((DWORD)q[0] << 18) | ((DWORD)q[1] << 12) |
                         ((DWORD)q[2] << 6);
            if (!allow_noncanon && (q[2] & 0x03u) != 0u) {
                return be_set_err(BE_ERR_NON_CANONICAL);
            }
            if (out_pos > dst_cap || dst_cap - out_pos < 2u) {
                return be_set_err(BE_ERR_BUFFER_SMALL);
            }
            dst[out_pos++] = (BYTE)((bits >> 16) & 0xFFu);
            dst[out_pos++] = (BYTE)((bits >> 8) & 0xFFu);
        }
    }

    if (out_pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)out_pos;
}

/* ---- Base32 size calculation (RFC 4648 Section 6 & 7) ---- */

WASM_EXPORT LONG be_b32_encode_len(DWORD src_len, DWORD flags) {
    DWORD full = src_len / 5u;
    DWORD rem = src_len % 5u;
    DWORD raw_len;
    static const BYTE rem_chars[5] = { 0u, 2u, 4u, 5u, 7u };

    if (full > (0x7FFFFFFFu / 8u)) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    raw_len = full * 8u;
    if (rem > 0u) {
        DWORD extra = ((flags & BE_B32_NO_PAD) != 0u) ? (DWORD)rem_chars[rem] : 8u;
        if (raw_len > 0x7FFFFFFFu - extra) {
            return be_set_err(BE_ERR_OVERFLOW);
        }
        raw_len += extra;
    }
    return be_add_wrap_len(raw_len, flags);
}

WASM_EXPORT LONG be_b32_decode_max_len(DWORD src_len) {
    DWORD groups = (src_len + 7u) / 8u;
    if (groups > (0x7FFFFFFFu / 5u)) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    return (LONG)(groups * 5u);
}

/* ---- Base32 encode (RFC 4648 Section 6 & 7) ---- */

WASM_EXPORT LONG be_b32_encode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    const BYTE *alpha = ((flags & BE_B32_HEX) != 0u)
                            ? B32_HEX_ALPHA : B32_STD_ALPHA;
    DWORD no_pad = (flags & BE_B32_NO_PAD) != 0u;
    DWORD wrap = be_wrap_width(flags);
    DWORD pos = 0u;
    DWORD col = 0u;
    DWORD i = 0u;
    int rc;

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }
    if (src_len == 0u) {
        g_last_error = BE_OK;
        return 0;
    }

    while (i < src_len) {
        DWORD rem = src_len - i;
        BYTE b0 = src[i];
        BYTE b1 = (rem > 1u) ? src[i + 1u] : 0u;
        BYTE b2 = (rem > 2u) ? src[i + 2u] : 0u;
        BYTE b3 = (rem > 3u) ? src[i + 3u] : 0u;
        BYTE b4 = (rem > 4u) ? src[i + 4u] : 0u;
        BYTE out_chars[8];
        DWORD emit_count;
        DWORD j;

        out_chars[0] = alpha[(b0 >> 3) & 0x1Fu];
        out_chars[1] = alpha[((b0 & 0x07u) << 2) | ((b1 >> 6) & 0x03u)];
        out_chars[2] = alpha[(b1 >> 1) & 0x1Fu];
        out_chars[3] = alpha[((b1 & 0x01u) << 4) | ((b2 >> 4) & 0x0Fu)];
        out_chars[4] = alpha[((b2 & 0x0Fu) << 1) | ((b3 >> 7) & 0x01u)];
        out_chars[5] = alpha[(b3 >> 2) & 0x1Fu];
        out_chars[6] = alpha[((b3 & 0x03u) << 3) | ((b4 >> 5) & 0x07u)];
        out_chars[7] = alpha[b4 & 0x1Fu];

        if (rem >= 5u) {
            emit_count = 8u;
            i += 5u;
        } else {
            static const BYTE rem_map[5] = { 0u, 2u, 4u, 5u, 7u };
            emit_count = rem_map[rem];
            i += rem;
        }

        for (j = 0u; j < emit_count; j++) {
            rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, out_chars[j]);
            if (rc != BE_OK) return be_set_err(rc);
        }
        if (!no_pad) {
            for (j = emit_count; j < 8u; j++) {
                rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, (BYTE)'=');
                if (rc != BE_OK) return be_set_err(rc);
            }
        }
    }

    if ((flags & BE_B32_CRLF_END) != 0u && pos > 0u) {
        rc = be_emit_crlf(dst, dst_cap, &pos);
        if (rc != BE_OK) return be_set_err(rc);
    }

    if (pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)pos;
}

/* ---- Base32 decode (RFC 4648 Section 6 & 7) ---- */

INTERNAL LONG be_b32_flush_quantum(const BYTE q[8], DWORD data_len,
                                   BYTE *dst, DWORD dst_cap, DWORD *out_pos,
                                   DWORD allow_noncanon) {
    DWORD bytes_out = 0u;

    if (data_len == 0u) {
        return BE_OK;
    }
    if (data_len == 2u) {
        if (!allow_noncanon && (q[1] & 0x03u) != 0u) return BE_ERR_NON_CANONICAL;
        bytes_out = 1u;
    } else if (data_len == 4u) {
        if (!allow_noncanon && (q[3] & 0x0Fu) != 0u) return BE_ERR_NON_CANONICAL;
        bytes_out = 2u;
    } else if (data_len == 5u) {
        if (!allow_noncanon && (q[4] & 0x01u) != 0u) return BE_ERR_NON_CANONICAL;
        bytes_out = 3u;
    } else if (data_len == 7u) {
        if (!allow_noncanon && (q[6] & 0x07u) != 0u) return BE_ERR_NON_CANONICAL;
        bytes_out = 4u;
    } else if (data_len == 8u) {
        bytes_out = 5u;
    } else {
        return BE_ERR_BAD_LENGTH;
    }

    if (*out_pos > dst_cap || dst_cap - *out_pos < bytes_out) {
        return BE_ERR_BUFFER_SMALL;
    }

    dst[(*out_pos)++] = (BYTE)((q[0] << 3) | (q[1] >> 2));
    if (bytes_out >= 2u) {
        dst[(*out_pos)++] = (BYTE)(((q[1] & 0x03u) << 6) | (q[2] << 1) | (q[3] >> 4));
    }
    if (bytes_out >= 3u) {
        dst[(*out_pos)++] = (BYTE)(((q[3] & 0x0Fu) << 4) | (q[4] >> 1));
    }
    if (bytes_out >= 4u) {
        dst[(*out_pos)++] = (BYTE)(((q[4] & 0x01u) << 7) | (q[5] << 2) | (q[6] >> 3));
    }
    if (bytes_out >= 5u) {
        dst[(*out_pos)++] = (BYTE)(((q[6] & 0x07u) << 5) | q[7]);
    }
    return BE_OK;
}

WASM_EXPORT LONG be_b32_decode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    DWORD ignore_ws = (flags & BE_B32_DEC_IGNORE_WS) != 0u;
    DWORD no_pad = (flags & BE_B32_DEC_NO_PAD) != 0u;
    DWORD allow_noncanon = (flags & BE_B32_DEC_ALLOW_NONCANON) != 0u;
    DWORD out_pos = 0u;
    DWORD i = 0u;
    DWORD data_len = 0u;
    DWORD pad_len = 0u;
    BYTE  q[8];
    LONG  rc;

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }

    while (i < src_len) {
        BYTE c = src[i++];
        if (ignore_ws && be_is_ws(c)) {
            continue;
        }
        if (c == (BYTE)'=') {
            if (no_pad) {
                return be_set_err(BE_ERR_BAD_PADDING);
            }
            if (pad_len == 0u &&
                data_len != 2u && data_len != 4u &&
                data_len != 5u && data_len != 7u) {
                return be_set_err(BE_ERR_BAD_PADDING);
            }
            pad_len++;
            if (data_len + pad_len > 8u) {
                return be_set_err(BE_ERR_BAD_PADDING);
            }
        } else {
            int v;
            if (pad_len != 0u) {
                return be_set_err(BE_ERR_BAD_PADDING);
            }
            v = be_b32_val(c, flags);
            if (v < 0) {
                return be_set_err(BE_ERR_BAD_CHAR);
            }
            q[data_len++] = (BYTE)v;
        }

        if (data_len + pad_len == 8u) {
            rc = be_b32_flush_quantum(q, data_len, dst, dst_cap, &out_pos, allow_noncanon);
            if (rc != BE_OK) {
                return be_set_err(rc);
            }
            data_len = 0u;
            if (pad_len != 0u) {
                while (i < src_len) {
                    BYTE tc = src[i++];
                    if (ignore_ws && be_is_ws(tc)) {
                        continue;
                    }
                    return be_set_err(BE_ERR_BAD_PADDING);
                }
                pad_len = 0u;
                break;
            }
        }
    }

    if (data_len != 0u || pad_len != 0u) {
        if (!no_pad || pad_len != 0u) {
            return be_set_err(BE_ERR_BAD_LENGTH);
        }
        rc = be_b32_flush_quantum(q, data_len, dst, dst_cap, &out_pos, allow_noncanon);
        if (rc != BE_OK) {
            return be_set_err(rc);
        }
    }

    if (out_pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)out_pos;
}

/* ---- Base16 / Hex (RFC 4648 Section 8) ---- */

WASM_EXPORT LONG be_hex_encode_len(DWORD src_len, DWORD flags) {
    DWORD raw_len;
    if (src_len > (0x7FFFFFFFu / 2u)) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    raw_len = src_len * 2u;
    return be_add_wrap_len(raw_len, flags);
}

WASM_EXPORT LONG be_hex_decode_max_len(DWORD src_len) {
    return (LONG)(src_len / 2u);
}

WASM_EXPORT LONG be_hex_encode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    const BYTE *alpha = ((flags & BE_HEX_UPPER) != 0u)
                            ? HEX_UPPER_ALPHA : HEX_LOWER_ALPHA;
    DWORD wrap = be_wrap_width(flags);
    DWORD pos = 0u;
    DWORD col = 0u;
    DWORD i;
    int rc;

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }

    for (i = 0u; i < src_len; i++) {
        BYTE b = src[i];
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[(b >> 4) & 0x0Fu]);
        if (rc != BE_OK) return be_set_err(rc);
        rc = be_emit_char(dst, dst_cap, &pos, &col, wrap, alpha[b & 0x0Fu]);
        if (rc != BE_OK) return be_set_err(rc);
    }

    if ((flags & BE_HEX_CRLF_END) != 0u && pos > 0u) {
        rc = be_emit_crlf(dst, dst_cap, &pos);
        if (rc != BE_OK) return be_set_err(rc);
    }

    if (pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG be_hex_decode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    DWORD tolerant = (flags & BE_HEX_DEC_TOLERANT) != 0u;
    DWORD i = 0u;
    DWORD out_pos = 0u;
    int   have_hi = 0;
    BYTE  hi = 0u;

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }

    if (tolerant) {
        while (i < src_len && be_is_ws(src[i])) {
            i++;
        }
        if (i + 2u <= src_len && src[i] == (BYTE)'0' &&
            (src[i + 1u] == (BYTE)'x' || src[i + 1u] == (BYTE)'X')) {
            i += 2u;
        }
    }

    while (i < src_len) {
        BYTE c = src[i++];
        int v;
        if (tolerant && (be_is_ws(c) || c == (BYTE)':' || c == (BYTE)'-')) {
            continue;
        }
        v = be_hex_val(c);
        if (v < 0) {
            return be_set_err(BE_ERR_BAD_CHAR);
        }
        if (!have_hi) {
            hi = (BYTE)v;
            have_hi = 1;
        } else {
            if (out_pos >= dst_cap) {
                return be_set_err(BE_ERR_BUFFER_SMALL);
            }
            dst[out_pos++] = (BYTE)((hi << 4) | (BYTE)v);
            have_hi = 0;
        }
    }

    if (have_hi) {
        return be_set_err(BE_ERR_BAD_LENGTH);
    }

    if (out_pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)out_pos;
}

/* ---- RFC 3986 percent-encoding / decoding ---- */

WASM_EXPORT LONG be_pct_encode_len(const BYTE *src, DWORD src_len, DWORD flags) {
    DWORD form_plus = (flags & BE_PCT_FORM_PLUS) != 0u;
    DWORD i;
    DWORD total = 0u;

    if (src_len > 0u && src == NULL) {
        return be_set_err(BE_ERR_INVALID);
    }

    for (i = 0u; i < src_len; i++) {
        BYTE c = src[i];
        DWORD inc;
        if (be_is_unreserved(c) || (form_plus && c == (BYTE)' ')) {
            inc = 1u;
        } else {
            inc = 3u;
        }
        if (total > 0x7FFFFFFFu - inc) {
            return be_set_err(BE_ERR_OVERFLOW);
        }
        total += inc;
    }
    g_last_error = BE_OK;
    return (LONG)total;
}

WASM_EXPORT LONG be_pct_decode_max_len(DWORD src_len) {
    return (LONG)src_len;
}

WASM_EXPORT LONG be_pct_encode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    const BYTE *alpha = ((flags & BE_PCT_LOWER) != 0u)
                            ? HEX_LOWER_ALPHA : HEX_UPPER_ALPHA;
    DWORD form_plus = (flags & BE_PCT_FORM_PLUS) != 0u;
    DWORD i;
    DWORD pos = 0u;

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }

    for (i = 0u; i < src_len; i++) {
        BYTE c = src[i];
        if (be_is_unreserved(c)) {
            if (pos >= dst_cap) return be_set_err(BE_ERR_BUFFER_SMALL);
            dst[pos++] = c;
        } else if (form_plus && c == (BYTE)' ') {
            if (pos >= dst_cap) return be_set_err(BE_ERR_BUFFER_SMALL);
            dst[pos++] = (BYTE)'+';
        } else {
            if (pos > dst_cap || dst_cap - pos < 3u) {
                return be_set_err(BE_ERR_BUFFER_SMALL);
            }
            dst[pos++] = (BYTE)'%';
            dst[pos++] = alpha[(c >> 4) & 0x0Fu];
            dst[pos++] = alpha[c & 0x0Fu];
        }
    }

    if (pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG be_pct_decode(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap, DWORD flags) {
    DWORD form_plus = (flags & BE_PCT_FORM_PLUS) != 0u;
    DWORD i = 0u;
    DWORD pos = 0u;

    if ((src_len > 0u && src == NULL) || (dst_cap > 0u && dst == NULL)) {
        return be_set_err(BE_ERR_INVALID);
    }

    while (i < src_len) {
        BYTE c = src[i++];
        if (c == (BYTE)'%') {
            int hi, lo;
            if (i + 2u > src_len) {
                return be_set_err(BE_ERR_BAD_ESCAPE);
            }
            hi = be_hex_val(src[i]);
            lo = be_hex_val(src[i + 1u]);
            if (hi < 0 || lo < 0) {
                return be_set_err(BE_ERR_BAD_ESCAPE);
            }
            if (pos >= dst_cap) return be_set_err(BE_ERR_BUFFER_SMALL);
            dst[pos++] = (BYTE)((hi << 4) | lo);
            i += 2u;
        } else if (form_plus && c == (BYTE)'+') {
            if (pos >= dst_cap) return be_set_err(BE_ERR_BUFFER_SMALL);
            dst[pos++] = (BYTE)' ';
        } else {
            if (pos >= dst_cap) return be_set_err(BE_ERR_BUFFER_SMALL);
            dst[pos++] = c;
        }
    }

    if (pos > 0x7FFFFFFFu) {
        return be_set_err(BE_ERR_OVERFLOW);
    }
    g_last_error = BE_OK;
    return (LONG)pos;
}

/* ---- crypt32.dll CryptBinaryToString / CryptStringToBinary helpers ---- */

WASM_EXPORT LONG be_crypt_binary_to_string(const BYTE *src, DWORD src_len,
                                           DWORD crypt_flags,
                                           BYTE *dst, DWORD dst_cap) {
    DWORD mode = crypt_flags & 0x0000FFFFu;
    DWORD no_crlf = (crypt_flags & CRYPT_STR_NOCRLF) != 0u;
    DWORD flags = 0u;

    if (mode == CRYPT_STR_BASE64) {
        flags = BE_B64_STANDARD;
        if (!no_crlf) {
            flags |= BE_B64_WRAP_64 | BE_B64_CRLF_END;
        }
        return be_b64_encode(src, src_len, dst, dst_cap, flags);
    }
    if (mode == CRYPT_STR_BASE64URI) {
        flags = BE_B64_URLSAFE | BE_B64_NO_PAD;
        return be_b64_encode(src, src_len, dst, dst_cap, flags);
    }
    if (mode == CRYPT_STR_HEXRAW || mode == CRYPT_STR_HEX) {
        flags = BE_HEX_LOWER;
        if (mode == CRYPT_STR_HEX && !no_crlf) {
            flags |= BE_HEX_WRAP_64 | BE_HEX_CRLF_END;
        }
        return be_hex_encode(src, src_len, dst, dst_cap, flags);
    }
    return be_set_err(BE_ERR_INVALID);
}

WASM_EXPORT LONG be_crypt_string_to_binary(const BYTE *src, DWORD src_len,
                                           DWORD crypt_flags,
                                           BYTE *dst, DWORD dst_cap) {
    DWORD mode = crypt_flags & 0x0000FFFFu;
    DWORD strict = (crypt_flags & CRYPT_STR_STRICT) != 0u;

    if (mode == CRYPT_STR_BASE64) {
        DWORD flags = strict ? BE_B64_DEC_STRICT : BE_B64_DEC_IGNORE_WS;
        return be_b64_decode(src, src_len, dst, dst_cap, flags);
    }
    if (mode == CRYPT_STR_BASE64URI) {
        DWORD flags = BE_B64_DEC_URLSAFE | BE_B64_DEC_NO_PAD;
        if (!strict) {
            flags |= BE_B64_DEC_IGNORE_WS;
        }
        return be_b64_decode(src, src_len, dst, dst_cap, flags);
    }
    if (mode == CRYPT_STR_HEXRAW) {
        DWORD flags = strict ? BE_HEX_DEC_STRICT : BE_HEX_DEC_TOLERANT;
        return be_hex_decode(src, src_len, dst, dst_cap, flags);
    }
    if (mode == CRYPT_STR_HEX) {
        DWORD flags = strict ? BE_HEX_DEC_STRICT : BE_HEX_DEC_TOLERANT;
        return be_hex_decode(src, src_len, dst, dst_cap, flags);
    }
    return be_set_err(BE_ERR_INVALID);
}
