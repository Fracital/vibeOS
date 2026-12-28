/*
 * Modern Unicode transcoding core (UTF-8 / UTF-16LE/BE / UTF-32LE/BE /
 * Windows-1252) ported to standalone wasm32 C.
 *
 * Backs kernelbase.dll MultiByteToWideChar / WideCharToMultiByte.
 *
 * Verified specification origins:
 *   - IETF RFC 3629: UTF-8, a transformation format of ISO 10646
 *       (strict 1..4 byte decoding/encoding, overlong rejection,
 *        surrogate range U+D800..U+DFFF rejection, >U+10FFFF rejection,
 *        truncated sequence detection)
 *   - Unicode Standard / IETF RFC 2781: UTF-16LE and UTF-16BE
 *       (surrogate pair encode/decode for U+10000..U+10FFFF,
 *        lone surrogate rejection)
 *   - Unicode Standard: UTF-32LE and UTF-32BE
 *   - Microsoft Windows-1252 (CP1252) single-byte encoding table
 *       (full 0x80..0x9F mapping with undefined slots 0x81, 0x8D, 0x8F,
 *        0x90, 0x9D)
 *   - Unicode BOM signatures (UTF-8, UTF-16LE, UTF-16BE, UTF-32LE, UTF-32BE)
 *   - ASCII and ISO 8859-1 (Latin-1) case folding tables
 *   - Win32 kernelbase.dll MultiByteToWideChar / WideCharToMultiByte semantics
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;

/* ---- Status / error codes ---- */

#define UNICODE_OK              0
#define UNICODE_ERR_INVALID     (-1)
#define UNICODE_ERR_TRUNCATED   (-2)
#define UNICODE_ERR_OVERLONG    (-3)
#define UNICODE_ERR_SURROGATE   (-4)
#define UNICODE_ERR_RANGE       (-5)
#define UNICODE_ERR_BUF         (-6)
#define UNICODE_ERR_PARAM       (-7)
#define UNICODE_ERR_UNMAPPABLE  (-8)

/* ---- Transcoding flags ---- */

#define UNICODE_FLAG_STRICT     0u
#define UNICODE_FLAG_REPLACE    1u

/* ---- Win32 code pages and flags ---- */

#define CP_ACP_ID               0u
#define CP_WIN1252_ID           1252u
#define CP_UTF16LE_ID           1200u
#define CP_UTF16BE_ID           1201u
#define CP_UTF32LE_ID           12000u
#define CP_UTF32BE_ID           12001u
#define CP_US_ASCII_ID          20127u
#define CP_ISO8859_1_ID         28591u
#define CP_UTF8_ID              65001u

#define MB_ERR_INVALID_CHARS_F  0x00000008u
#define WC_ERR_INVALID_CHARS_F  0x00000080u

/* ---- BOM types ---- */

#define UNICODE_BOM_NONE        0u
#define UNICODE_BOM_UTF8        1u
#define UNICODE_BOM_UTF16LE     2u
#define UNICODE_BOM_UTF16BE     3u
#define UNICODE_BOM_UTF32LE     4u
#define UNICODE_BOM_UTF32BE     5u

#define UNICODE_REPLACEMENT     0xFFFDu
#define UNICODE_MAX_CP          0x10FFFFu
#define UNICODE_SURR_HIGH_START 0xD800u
#define UNICODE_SURR_HIGH_END   0xDBFFu
#define UNICODE_SURR_LOW_START  0xDC00u
#define UNICODE_SURR_LOW_END    0xDFFFu

/* ---- Static scratch pools (zero heap, zero imports) ---- */

#define UNICODE_POOL_CAP        (64u * 1024u)

static BYTE g_in_pool[UNICODE_POOL_CAP];
static BYTE g_out_pool[UNICODE_POOL_CAP];
static INT  g_last_error = UNICODE_OK;

WASM_EXPORT BYTE *unicode_in_buf(void) {
    return g_in_pool;
}

WASM_EXPORT BYTE *unicode_out_buf(void) {
    return g_out_pool;
}

WASM_EXPORT DWORD unicode_buf_cap(void) {
    return UNICODE_POOL_CAP;
}

WASM_EXPORT INT unicode_get_last_error(void) {
    return g_last_error;
}

/* ---- Windows-1252 mapping table for 0x80..0x9F ---- */
/* 0xFFFFFFFFu marks the five undefined slots: 0x81, 0x8D, 0x8F, 0x90, 0x9D. */

static const DWORD g_win1252_80_9f[32] = {
    0x20ACu,     /* 0x80 EURO SIGN */
    0xFFFFFFFFu, /* 0x81 undefined */
    0x201Au,     /* 0x82 SINGLE LOW-9 QUOTATION MARK */
    0x0192u,     /* 0x83 LATIN SMALL LETTER F WITH HOOK */
    0x201Eu,     /* 0x84 DOUBLE LOW-9 QUOTATION MARK */
    0x2026u,     /* 0x85 HORIZONTAL ELLIPSIS */
    0x2020u,     /* 0x86 DAGGER */
    0x2021u,     /* 0x87 DOUBLE DAGGER */
    0x02C6u,     /* 0x88 MODIFIER LETTER CIRCUMFLEX ACCENT */
    0x2030u,     /* 0x89 PER MILLE SIGN */
    0x0160u,     /* 0x8A LATIN CAPITAL LETTER S WITH CARON */
    0x2039u,     /* 0x8B SINGLE LEFT-POINTING ANGLE QUOTATION MARK */
    0x0152u,     /* 0x8C LATIN CAPITAL LIGATURE OE */
    0xFFFFFFFFu, /* 0x8D undefined */
    0x017Du,     /* 0x8E LATIN CAPITAL LETTER Z WITH CARON */
    0xFFFFFFFFu, /* 0x8F undefined */
    0xFFFFFFFFu, /* 0x90 undefined */
    0x2018u,     /* 0x91 LEFT SINGLE QUOTATION MARK */
    0x2019u,     /* 0x92 RIGHT SINGLE QUOTATION MARK */
    0x201Cu,     /* 0x93 LEFT DOUBLE QUOTATION MARK */
    0x201Du,     /* 0x94 RIGHT DOUBLE QUOTATION MARK */
    0x2022u,     /* 0x95 BULLET */
    0x2013u,     /* 0x96 EN DASH */
    0x2014u,     /* 0x97 EM DASH */
    0x02DCu,     /* 0x98 SMALL TILDE */
    0x2122u,     /* 0x99 TRADE MARK SIGN */
    0x0161u,     /* 0x9A LATIN SMALL LETTER S WITH CARON */
    0x203Au,     /* 0x9B SINGLE RIGHT-POINTING ANGLE QUOTATION MARK */
    0x0153u,     /* 0x9C LATIN SMALL LIGATURE OE */
    0xFFFFFFFFu, /* 0x9D undefined */
    0x017Eu,     /* 0x9E LATIN SMALL LETTER Z WITH CARON */
    0x0178u      /* 0x9F LATIN CAPITAL LETTER Y WITH DIAERESIS */
};

/* ---- Endianness helpers ---- */

static inline WORD read_u16le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static inline WORD read_u16be(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static inline void write_u16le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static inline void write_u16be(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static inline DWORD read_u32le(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24);
}

static inline DWORD read_u32be(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) | (DWORD)p[3];
}

static inline void write_u32le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static inline void write_u32be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static inline int is_cont(BYTE b) {
    return (b & 0xC0u) == 0x80u;
}

static inline int is_valid_scalar(DWORD cp) {
    return cp <= UNICODE_MAX_CP &&
           !(cp >= UNICODE_SURR_HIGH_START && cp <= UNICODE_SURR_LOW_END);
}

/* ---- Codepoint predicates and helpers ---- */

WASM_EXPORT INT unicode_is_valid_codepoint(DWORD cp) {
    return is_valid_scalar(cp) ? 1 : 0;
}

WASM_EXPORT DWORD unicode_utf8_lead_len(BYTE lead) {
    if (lead < 0x80u) return 1u;
    if (lead >= 0xC2u && lead <= 0xDFu) return 2u;
    if (lead >= 0xE0u && lead <= 0xEFu) return 3u;
    if (lead >= 0xF0u && lead <= 0xF4u) return 4u;
    return 0u;
}

WASM_EXPORT INT unicode_utf8_encoded_len(DWORD cp) {
    if (cp >= UNICODE_SURR_HIGH_START && cp <= UNICODE_SURR_LOW_END) {
        return UNICODE_ERR_SURROGATE;
    }
    if (cp > UNICODE_MAX_CP) {
        return UNICODE_ERR_RANGE;
    }
    if (cp <= 0x7Fu) return 1;
    if (cp <= 0x7FFu) return 2;
    if (cp <= 0xFFFFu) return 3;
    return 4;
}

/* ---- BOM detection ---- */

WASM_EXPORT DWORD unicode_detect_bom(const BYTE *src, DWORD src_len) {
    if (!src || src_len < 2u) {
        return UNICODE_BOM_NONE;
    }
    if (src_len >= 4u &&
        src[0] == 0xFFu && src[1] == 0xFEu &&
        src[2] == 0x00u && src[3] == 0x00u) {
        return UNICODE_BOM_UTF32LE;
    }
    if (src_len >= 4u &&
        src[0] == 0x00u && src[1] == 0x00u &&
        src[2] == 0xFEu && src[3] == 0xFFu) {
        return UNICODE_BOM_UTF32BE;
    }
    if (src_len >= 3u &&
        src[0] == 0xEFu && src[1] == 0xBBu && src[2] == 0xBFu) {
        return UNICODE_BOM_UTF8;
    }
    if (src[0] == 0xFFu && src[1] == 0xFEu) {
        return UNICODE_BOM_UTF16LE;
    }
    if (src[0] == 0xFEu && src[1] == 0xFFu) {
        return UNICODE_BOM_UTF16BE;
    }
    return UNICODE_BOM_NONE;
}

WASM_EXPORT DWORD unicode_bom_length(DWORD bom_type) {
    switch (bom_type) {
        case UNICODE_BOM_UTF8:    return 3u;
        case UNICODE_BOM_UTF16LE: return 2u;
        case UNICODE_BOM_UTF16BE: return 2u;
        case UNICODE_BOM_UTF32LE: return 4u;
        case UNICODE_BOM_UTF32BE: return 4u;
        default:                  return 0u;
    }
}

WASM_EXPORT DWORD unicode_strip_bom_offset(const BYTE *src, DWORD src_len) {
    return unicode_bom_length(unicode_detect_bom(src, src_len));
}

/* ---- Strict RFC 3629 UTF-8 decoder / encoder ---- */

WASM_EXPORT INT utf8_decode_one(const BYTE *src, DWORD src_len, DWORD *out_cp) {
    BYTE b0, b1, b2, b3;

    if (!src || src_len == 0u) {
        return UNICODE_ERR_TRUNCATED;
    }
    b0 = src[0];

    /* 1-byte ASCII: U+0000..U+007F */
    if (b0 < 0x80u) {
        if (out_cp) *out_cp = (DWORD)b0;
        return 1;
    }

    /* Unexpected continuation byte 0x80..0xBF */
    if (b0 < 0xC0u) {
        return UNICODE_ERR_INVALID;
    }

    /* Overlong 2-byte lead 0xC0..0xC1 */
    if (b0 < 0xC2u) {
        return UNICODE_ERR_OVERLONG;
    }

    /* 2-byte sequence: U+0080..U+07FF */
    if (b0 <= 0xDFu) {
        if (src_len < 2u) return UNICODE_ERR_TRUNCATED;
        b1 = src[1];
        if (!is_cont(b1)) return UNICODE_ERR_INVALID;
        if (out_cp) {
            *out_cp = (((DWORD)b0 & 0x1Fu) << 6) | ((DWORD)b1 & 0x3Fu);
        }
        return 2;
    }

    /* 3-byte sequence: U+0800..U+FFFF (excluding U+D800..U+DFFF) */
    if (b0 <= 0xEFu) {
        if (src_len < 2u) return UNICODE_ERR_TRUNCATED;
        b1 = src[1];
        if (b0 == 0xE0u) {
            if (b1 < 0xA0u) {
                return (b1 >= 0x80u) ? UNICODE_ERR_OVERLONG : UNICODE_ERR_INVALID;
            }
            if (b1 > 0xBFu) return UNICODE_ERR_INVALID;
        } else if (b0 == 0xEDu) {
            if (b1 > 0x9Fu) {
                return (b1 <= 0xBFu) ? UNICODE_ERR_SURROGATE : UNICODE_ERR_INVALID;
            }
            if (b1 < 0x80u) return UNICODE_ERR_INVALID;
        } else {
            if (!is_cont(b1)) return UNICODE_ERR_INVALID;
        }
        if (src_len < 3u) return UNICODE_ERR_TRUNCATED;
        b2 = src[2];
        if (!is_cont(b2)) return UNICODE_ERR_INVALID;
        if (out_cp) {
            *out_cp = (((DWORD)b0 & 0x0Fu) << 12) |
                      (((DWORD)b1 & 0x3Fu) << 6)  |
                      ((DWORD)b2 & 0x3Fu);
        }
        return 3;
    }

    /* 4-byte sequence: U+10000..U+10FFFF */
    if (b0 <= 0xF4u) {
        if (src_len < 2u) return UNICODE_ERR_TRUNCATED;
        b1 = src[1];
        if (b0 == 0xF0u) {
            if (b1 < 0x90u) {
                return (b1 >= 0x80u) ? UNICODE_ERR_OVERLONG : UNICODE_ERR_INVALID;
            }
            if (b1 > 0xBFu) return UNICODE_ERR_INVALID;
        } else if (b0 == 0xF4u) {
            if (b1 > 0x8Fu) {
                return (b1 <= 0xBFu) ? UNICODE_ERR_RANGE : UNICODE_ERR_INVALID;
            }
            if (b1 < 0x80u) return UNICODE_ERR_INVALID;
        } else {
            if (!is_cont(b1)) return UNICODE_ERR_INVALID;
        }
        if (src_len < 3u) return UNICODE_ERR_TRUNCATED;
        b2 = src[2];
        if (!is_cont(b2)) return UNICODE_ERR_INVALID;
        if (src_len < 4u) return UNICODE_ERR_TRUNCATED;
        b3 = src[3];
        if (!is_cont(b3)) return UNICODE_ERR_INVALID;
        if (out_cp) {
            *out_cp = (((DWORD)b0 & 0x07u) << 18) |
                      (((DWORD)b1 & 0x3Fu) << 12) |
                      (((DWORD)b2 & 0x3Fu) << 6)  |
                      ((DWORD)b3 & 0x3Fu);
        }
        return 4;
    }

    /* 0xF5..0xF7 encode > U+10FFFF; 0xF8..0xFF are invalid in RFC 3629 */
    if (b0 <= 0xF7u) {
        return UNICODE_ERR_RANGE;
    }
    return UNICODE_ERR_INVALID;
}

WASM_EXPORT INT utf8_encode_one(DWORD cp, BYTE *dst, DWORD dst_cap) {
    if (cp >= UNICODE_SURR_HIGH_START && cp <= UNICODE_SURR_LOW_END) {
        return UNICODE_ERR_SURROGATE;
    }
    if (cp > UNICODE_MAX_CP) {
        return UNICODE_ERR_RANGE;
    }
    if (cp <= 0x7Fu) {
        if (dst) {
            if (dst_cap < 1u) return UNICODE_ERR_BUF;
            dst[0] = (BYTE)cp;
        }
        return 1;
    }
    if (cp <= 0x7FFu) {
        if (dst) {
            if (dst_cap < 2u) return UNICODE_ERR_BUF;
            dst[0] = (BYTE)(0xC0u | (cp >> 6));
            dst[1] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
        return 2;
    }
    if (cp <= 0xFFFFu) {
        if (dst) {
            if (dst_cap < 3u) return UNICODE_ERR_BUF;
            dst[0] = (BYTE)(0xE0u | (cp >> 12));
            dst[1] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            dst[2] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
        return 3;
    }
    if (dst) {
        if (dst_cap < 4u) return UNICODE_ERR_BUF;
        dst[0] = (BYTE)(0xF0u | (cp >> 18));
        dst[1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        dst[2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[3] = (BYTE)(0x80u | (cp & 0x3Fu));
    }
    return 4;
}

/* Helper to advance past one ill-formed UTF-8 byte sequence (maximal subpart). */
static DWORD utf8_skip_invalid(const BYTE *src, DWORD src_len) {
    BYTE b0;
    if (src_len == 0u) return 0u;
    b0 = src[0];
    if (src_len >= 2u && b0 >= 0xE0u && b0 <= 0xEFu) {
        BYTE b1 = src[1];
        if ((b0 == 0xE0u && b1 >= 0xA0u && b1 <= 0xBFu) ||
            (b0 == 0xEDu && b1 >= 0x80u && b1 <= 0x9Fu) ||
            (b0 != 0xE0u && b0 != 0xEDu && is_cont(b1))) {
            return (src_len >= 3u && is_cont(src[2])) ? 3u : 2u;
        }
    } else if (src_len >= 2u && b0 >= 0xF0u && b0 <= 0xF4u) {
        BYTE b1 = src[1];
        if ((b0 == 0xF0u && b1 >= 0x90u && b1 <= 0xBFu) ||
            (b0 == 0xF4u && b1 >= 0x80u && b1 <= 0x8Fu) ||
            (b0 >= 0xF1u && b0 <= 0xF3u && is_cont(b1))) {
            if (src_len >= 3u && is_cont(src[2])) {
                return (src_len >= 4u && is_cont(src[3])) ? 4u : 3u;
            }
            return 2u;
        }
    }
    return 1u;
}

WASM_EXPORT INT utf8_validate(const BYTE *src, DWORD src_len) {
    DWORD i = 0u;
    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }
    while (i < src_len) {
        INT n = utf8_decode_one(src + i, src_len - i, NULL);
        if (n < 0) {
            g_last_error = n;
            return n;
        }
        i += (DWORD)n;
    }
    g_last_error = UNICODE_OK;
    return UNICODE_OK;
}

WASM_EXPORT INT utf8_codepoint_count(const BYTE *src, DWORD src_len) {
    DWORD i = 0u;
    DWORD count = 0u;
    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }
    while (i < src_len) {
        INT n = utf8_decode_one(src + i, src_len - i, NULL);
        if (n < 0) {
            g_last_error = n;
            return n;
        }
        i += (DWORD)n;
        count++;
    }
    g_last_error = UNICODE_OK;
    return (INT)count;
}

/* ---- Codepoint count for UTF-16LE / UTF-16BE / UTF-32 ---- */

static INT utf16_codepoint_count_impl(const BYTE *src, DWORD src_bytes, int be) {
    DWORD i = 0u;
    DWORD count = 0u;
    if (!src && src_bytes > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }
    if ((src_bytes & 1u) != 0u) {
        g_last_error = UNICODE_ERR_TRUNCATED;
        return UNICODE_ERR_TRUNCATED;
    }
    while (i < src_bytes) {
        WORD u = be ? read_u16be(src + i) : read_u16le(src + i);
        i += 2u;
        if (u >= UNICODE_SURR_HIGH_START && u <= UNICODE_SURR_HIGH_END) {
            WORD lo;
            if (i >= src_bytes) {
                g_last_error = UNICODE_ERR_TRUNCATED;
                return UNICODE_ERR_TRUNCATED;
            }
            lo = be ? read_u16be(src + i) : read_u16le(src + i);
            if (lo < UNICODE_SURR_LOW_START || lo > UNICODE_SURR_LOW_END) {
                g_last_error = UNICODE_ERR_SURROGATE;
                return UNICODE_ERR_SURROGATE;
            }
            i += 2u;
        } else if (u >= UNICODE_SURR_LOW_START && u <= UNICODE_SURR_LOW_END) {
            g_last_error = UNICODE_ERR_SURROGATE;
            return UNICODE_ERR_SURROGATE;
        }
        count++;
    }
    g_last_error = UNICODE_OK;
    return (INT)count;
}

WASM_EXPORT INT utf16le_codepoint_count(const BYTE *src, DWORD src_bytes) {
    return utf16_codepoint_count_impl(src, src_bytes, 0);
}

WASM_EXPORT INT utf16be_codepoint_count(const BYTE *src, DWORD src_bytes) {
    return utf16_codepoint_count_impl(src, src_bytes, 1);
}

static INT utf32_codepoint_count_impl(const BYTE *src, DWORD src_bytes, int be) {
    DWORD i = 0u;
    DWORD count = 0u;
    if (!src && src_bytes > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }
    if ((src_bytes & 3u) != 0u) {
        g_last_error = UNICODE_ERR_TRUNCATED;
        return UNICODE_ERR_TRUNCATED;
    }
    while (i < src_bytes) {
        DWORD cp = be ? read_u32be(src + i) : read_u32le(src + i);
        i += 4u;
        if (cp >= UNICODE_SURR_HIGH_START && cp <= UNICODE_SURR_LOW_END) {
            g_last_error = UNICODE_ERR_SURROGATE;
            return UNICODE_ERR_SURROGATE;
        }
        if (cp > UNICODE_MAX_CP) {
            g_last_error = UNICODE_ERR_RANGE;
            return UNICODE_ERR_RANGE;
        }
        count++;
    }
    g_last_error = UNICODE_OK;
    return (INT)count;
}

WASM_EXPORT INT utf32le_codepoint_count(const BYTE *src, DWORD src_bytes) {
    return utf32_codepoint_count_impl(src, src_bytes, 0);
}

WASM_EXPORT INT utf32be_codepoint_count(const BYTE *src, DWORD src_bytes) {
    return utf32_codepoint_count_impl(src, src_bytes, 1);
}

/* ---- UTF-16LE / UTF-16BE <-> UTF-8 ---- */

static INT utf16_to_utf8_impl(const BYTE *src, DWORD src_bytes,
                              BYTE *dst, DWORD dst_cap, DWORD flags, int be) {
    DWORD i = 0u;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_bytes > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    while (i + 1u < src_bytes) {
        WORD u = be ? read_u16be(src + i) : read_u16le(src + i);
        DWORD cp;
        INT n;
        i += 2u;

        if (u >= UNICODE_SURR_HIGH_START && u <= UNICODE_SURR_HIGH_END) {
            if (i + 1u < src_bytes) {
                WORD lo = be ? read_u16be(src + i) : read_u16le(src + i);
                if (lo >= UNICODE_SURR_LOW_START && lo <= UNICODE_SURR_LOW_END) {
                    i += 2u;
                    cp = 0x10000u +
                         (((DWORD)u - UNICODE_SURR_HIGH_START) << 10) +
                         ((DWORD)lo - UNICODE_SURR_LOW_START);
                } else if (replace) {
                    cp = UNICODE_REPLACEMENT;
                } else {
                    g_last_error = UNICODE_ERR_SURROGATE;
                    return UNICODE_ERR_SURROGATE;
                }
            } else if (replace) {
                cp = UNICODE_REPLACEMENT;
            } else {
                g_last_error = UNICODE_ERR_TRUNCATED;
                return UNICODE_ERR_TRUNCATED;
            }
        } else if (u >= UNICODE_SURR_LOW_START && u <= UNICODE_SURR_LOW_END) {
            if (replace) {
                cp = UNICODE_REPLACEMENT;
            } else {
                g_last_error = UNICODE_ERR_SURROGATE;
                return UNICODE_ERR_SURROGATE;
            }
        } else {
            cp = (DWORD)u;
        }

        if (dst) {
            n = utf8_encode_one(cp, dst + out_len,
                                (out_len <= dst_cap) ? (dst_cap - out_len) : 0u);
        } else {
            n = utf8_encode_one(cp, NULL, 0u);
        }
        if (n < 0) {
            g_last_error = n;
            return n;
        }
        out_len += (DWORD)n;
    }

    if (i < src_bytes) {
        if (!replace) {
            g_last_error = UNICODE_ERR_TRUNCATED;
            return UNICODE_ERR_TRUNCATED;
        }
        {
            INT n = dst
                ? utf8_encode_one(UNICODE_REPLACEMENT, dst + out_len,
                                  (out_len <= dst_cap) ? (dst_cap - out_len) : 0u)
                : 3;
            if (n < 0) {
                g_last_error = n;
                return n;
            }
            out_len += (DWORD)n;
        }
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT utf16le_to_utf8(const BYTE *src, DWORD src_bytes,
                                BYTE *dst, DWORD dst_cap, DWORD flags) {
    return utf16_to_utf8_impl(src, src_bytes, dst, dst_cap, flags, 0);
}

WASM_EXPORT INT utf16be_to_utf8(const BYTE *src, DWORD src_bytes,
                                BYTE *dst, DWORD dst_cap, DWORD flags) {
    return utf16_to_utf8_impl(src, src_bytes, dst, dst_cap, flags, 1);
}

static INT utf8_to_utf16_impl(const BYTE *src, DWORD src_len,
                              BYTE *dst, DWORD dst_cap_bytes, DWORD flags, int be) {
    DWORD i = 0u;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    while (i < src_len) {
        DWORD cp = 0u;
        INT n = utf8_decode_one(src + i, src_len - i, &cp);
        if (n < 0) {
            if (!replace) {
                g_last_error = n;
                return n;
            }
            cp = UNICODE_REPLACEMENT;
            i += utf8_skip_invalid(src + i, src_len - i);
        } else {
            i += (DWORD)n;
        }

        if (cp <= 0xFFFFu) {
            if (dst) {
                if (out_len + 2u > dst_cap_bytes) {
                    g_last_error = UNICODE_ERR_BUF;
                    return UNICODE_ERR_BUF;
                }
                if (be) write_u16be(dst + out_len, (WORD)cp);
                else    write_u16le(dst + out_len, (WORD)cp);
            }
            out_len += 2u;
        } else {
            DWORD v = cp - 0x10000u;
            WORD hi = (WORD)(UNICODE_SURR_HIGH_START + (v >> 10));
            WORD lo = (WORD)(UNICODE_SURR_LOW_START + (v & 0x3FFu));
            if (dst) {
                if (out_len + 4u > dst_cap_bytes) {
                    g_last_error = UNICODE_ERR_BUF;
                    return UNICODE_ERR_BUF;
                }
                if (be) {
                    write_u16be(dst + out_len, hi);
                    write_u16be(dst + out_len + 2u, lo);
                } else {
                    write_u16le(dst + out_len, hi);
                    write_u16le(dst + out_len + 2u, lo);
                }
            }
            out_len += 4u;
        }
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT utf8_to_utf16le(const BYTE *src, DWORD src_len,
                                BYTE *dst, DWORD dst_cap_bytes, DWORD flags) {
    return utf8_to_utf16_impl(src, src_len, dst, dst_cap_bytes, flags, 0);
}

WASM_EXPORT INT utf8_to_utf16be(const BYTE *src, DWORD src_len,
                                BYTE *dst, DWORD dst_cap_bytes, DWORD flags) {
    return utf8_to_utf16_impl(src, src_len, dst, dst_cap_bytes, flags, 1);
}

WASM_EXPORT INT utf16_swap_endian(const BYTE *src, DWORD src_bytes,
                                  BYTE *dst, DWORD dst_cap_bytes) {
    DWORD i;
    if (!src && src_bytes > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }
    if ((src_bytes & 1u) != 0u) {
        g_last_error = UNICODE_ERR_TRUNCATED;
        return UNICODE_ERR_TRUNCATED;
    }
    if (dst && dst_cap_bytes < src_bytes) {
        g_last_error = UNICODE_ERR_BUF;
        return UNICODE_ERR_BUF;
    }
    if (dst) {
        for (i = 0u; i < src_bytes; i += 2u) {
            BYTE a = src[i];
            BYTE b = src[i + 1u];
            dst[i] = b;
            dst[i + 1u] = a;
        }
    }
    g_last_error = UNICODE_OK;
    return (INT)src_bytes;
}

/* ---- UTF-32LE / UTF-32BE <-> UTF-8 ---- */

static INT utf32_to_utf8_impl(const BYTE *src, DWORD src_bytes,
                              BYTE *dst, DWORD dst_cap, DWORD flags, int be) {
    DWORD i = 0u;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_bytes > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    while (i + 3u < src_bytes) {
        DWORD cp = be ? read_u32be(src + i) : read_u32le(src + i);
        INT n;
        i += 4u;

        if (!is_valid_scalar(cp)) {
            if (!replace) {
                INT err = (cp > UNICODE_MAX_CP)
                    ? UNICODE_ERR_RANGE
                    : UNICODE_ERR_SURROGATE;
                g_last_error = err;
                return err;
            }
            cp = UNICODE_REPLACEMENT;
        }

        if (dst) {
            n = utf8_encode_one(cp, dst + out_len,
                                (out_len <= dst_cap) ? (dst_cap - out_len) : 0u);
        } else {
            n = utf8_encode_one(cp, NULL, 0u);
        }
        if (n < 0) {
            g_last_error = n;
            return n;
        }
        out_len += (DWORD)n;
    }

    if (i < src_bytes) {
        if (!replace) {
            g_last_error = UNICODE_ERR_TRUNCATED;
            return UNICODE_ERR_TRUNCATED;
        }
        {
            INT n = dst
                ? utf8_encode_one(UNICODE_REPLACEMENT, dst + out_len,
                                  (out_len <= dst_cap) ? (dst_cap - out_len) : 0u)
                : 3;
            if (n < 0) {
                g_last_error = n;
                return n;
            }
            out_len += (DWORD)n;
        }
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT utf32le_to_utf8(const BYTE *src, DWORD src_bytes,
                                BYTE *dst, DWORD dst_cap, DWORD flags) {
    return utf32_to_utf8_impl(src, src_bytes, dst, dst_cap, flags, 0);
}

WASM_EXPORT INT utf32be_to_utf8(const BYTE *src, DWORD src_bytes,
                                BYTE *dst, DWORD dst_cap, DWORD flags) {
    return utf32_to_utf8_impl(src, src_bytes, dst, dst_cap, flags, 1);
}

static INT utf8_to_utf32_impl(const BYTE *src, DWORD src_len,
                              BYTE *dst, DWORD dst_cap_bytes, DWORD flags, int be) {
    DWORD i = 0u;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    while (i < src_len) {
        DWORD cp = 0u;
        INT n = utf8_decode_one(src + i, src_len - i, &cp);
        if (n < 0) {
            if (!replace) {
                g_last_error = n;
                return n;
            }
            cp = UNICODE_REPLACEMENT;
            i += utf8_skip_invalid(src + i, src_len - i);
        } else {
            i += (DWORD)n;
        }

        if (dst) {
            if (out_len + 4u > dst_cap_bytes) {
                g_last_error = UNICODE_ERR_BUF;
                return UNICODE_ERR_BUF;
            }
            if (be) write_u32be(dst + out_len, cp);
            else    write_u32le(dst + out_len, cp);
        }
        out_len += 4u;
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT utf8_to_utf32le(const BYTE *src, DWORD src_len,
                                BYTE *dst, DWORD dst_cap_bytes, DWORD flags) {
    return utf8_to_utf32_impl(src, src_len, dst, dst_cap_bytes, flags, 0);
}

WASM_EXPORT INT utf8_to_utf32be(const BYTE *src, DWORD src_len,
                                BYTE *dst, DWORD dst_cap_bytes, DWORD flags) {
    return utf8_to_utf32_impl(src, src_len, dst, dst_cap_bytes, flags, 1);
}

/* ---- Windows-1252 <-> UTF-8 / UTF-16LE ---- */

WASM_EXPORT DWORD win1252_byte_to_cp(BYTE b) {
    if (b >= 0x80u && b <= 0x9Fu) {
        return g_win1252_80_9f[b - 0x80u];
    }
    return (DWORD)b;
}

WASM_EXPORT INT win1252_cp_to_byte(DWORD cp) {
    DWORD i;
    if (cp <= 0x7Fu) {
        return (INT)cp;
    }
    if (cp >= 0xA0u && cp <= 0xFFu) {
        return (INT)cp;
    }
    for (i = 0u; i < 32u; i++) {
        if (g_win1252_80_9f[i] == cp) {
            return (INT)(0x80u + i);
        }
    }
    return -1;
}

WASM_EXPORT INT win1252_to_utf8(const BYTE *src, DWORD src_len,
                                BYTE *dst, DWORD dst_cap, DWORD flags) {
    DWORD i;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    for (i = 0u; i < src_len; i++) {
        DWORD cp = win1252_byte_to_cp(src[i]);
        INT n;
        if (cp == 0xFFFFFFFFu) {
            if (!replace) {
                g_last_error = UNICODE_ERR_INVALID;
                return UNICODE_ERR_INVALID;
            }
            cp = UNICODE_REPLACEMENT;
        }
        if (dst) {
            n = utf8_encode_one(cp, dst + out_len,
                                (out_len <= dst_cap) ? (dst_cap - out_len) : 0u);
        } else {
            n = utf8_encode_one(cp, NULL, 0u);
        }
        if (n < 0) {
            g_last_error = n;
            return n;
        }
        out_len += (DWORD)n;
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT utf8_to_win1252(const BYTE *src, DWORD src_len,
                                BYTE *dst, DWORD dst_cap, DWORD flags) {
    DWORD i = 0u;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    while (i < src_len) {
        DWORD cp = 0u;
        INT n = utf8_decode_one(src + i, src_len - i, &cp);
        INT b;
        if (n < 0) {
            if (!replace) {
                g_last_error = n;
                return n;
            }
            b = (INT)'?';
            i += utf8_skip_invalid(src + i, src_len - i);
        } else {
            i += (DWORD)n;
            b = win1252_cp_to_byte(cp);
            if (b < 0) {
                if (!replace) {
                    g_last_error = UNICODE_ERR_UNMAPPABLE;
                    return UNICODE_ERR_UNMAPPABLE;
                }
                b = (INT)'?';
            }
        }

        if (dst) {
            if (out_len >= dst_cap) {
                g_last_error = UNICODE_ERR_BUF;
                return UNICODE_ERR_BUF;
            }
            dst[out_len] = (BYTE)b;
        }
        out_len++;
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT win1252_to_utf16le(const BYTE *src, DWORD src_len,
                                   BYTE *dst, DWORD dst_cap_bytes, DWORD flags) {
    DWORD i;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    for (i = 0u; i < src_len; i++) {
        DWORD cp = win1252_byte_to_cp(src[i]);
        if (cp == 0xFFFFFFFFu) {
            if (!replace) {
                g_last_error = UNICODE_ERR_INVALID;
                return UNICODE_ERR_INVALID;
            }
            cp = UNICODE_REPLACEMENT;
        }
        if (dst) {
            if (out_len + 2u > dst_cap_bytes) {
                g_last_error = UNICODE_ERR_BUF;
                return UNICODE_ERR_BUF;
            }
            write_u16le(dst + out_len, (WORD)cp);
        }
        out_len += 2u;
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT utf16le_to_win1252(const BYTE *src, DWORD src_bytes,
                                   BYTE *dst, DWORD dst_cap, DWORD flags) {
    DWORD i = 0u;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_bytes > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    while (i + 1u < src_bytes) {
        WORD u = read_u16le(src + i);
        INT b;
        i += 2u;

        if (u >= UNICODE_SURR_HIGH_START && u <= UNICODE_SURR_HIGH_END) {
            if (i + 1u < src_bytes) {
                WORD lo = read_u16le(src + i);
                if (lo >= UNICODE_SURR_LOW_START && lo <= UNICODE_SURR_LOW_END) {
                    i += 2u;
                    if (!replace) {
                        g_last_error = UNICODE_ERR_UNMAPPABLE;
                        return UNICODE_ERR_UNMAPPABLE;
                    }
                    b = (INT)'?';
                } else if (replace) {
                    b = (INT)'?';
                } else {
                    g_last_error = UNICODE_ERR_SURROGATE;
                    return UNICODE_ERR_SURROGATE;
                }
            } else if (replace) {
                b = (INT)'?';
            } else {
                g_last_error = UNICODE_ERR_TRUNCATED;
                return UNICODE_ERR_TRUNCATED;
            }
        } else if (u >= UNICODE_SURR_LOW_START && u <= UNICODE_SURR_LOW_END) {
            if (!replace) {
                g_last_error = UNICODE_ERR_SURROGATE;
                return UNICODE_ERR_SURROGATE;
            }
            b = (INT)'?';
        } else {
            b = win1252_cp_to_byte((DWORD)u);
            if (b < 0) {
                if (!replace) {
                    g_last_error = UNICODE_ERR_UNMAPPABLE;
                    return UNICODE_ERR_UNMAPPABLE;
                }
                b = (INT)'?';
            }
        }

        if (dst) {
            if (out_len >= dst_cap) {
                g_last_error = UNICODE_ERR_BUF;
                return UNICODE_ERR_BUF;
            }
            dst[out_len] = (BYTE)b;
        }
        out_len++;
    }

    if (i < src_bytes) {
        if (!replace) {
            g_last_error = UNICODE_ERR_TRUNCATED;
            return UNICODE_ERR_TRUNCATED;
        }
        if (dst) {
            if (out_len >= dst_cap) {
                g_last_error = UNICODE_ERR_BUF;
                return UNICODE_ERR_BUF;
            }
            dst[out_len] = (BYTE)'?';
        }
        out_len++;
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

/* ---- ASCII and Latin-1 case folding ---- */

WASM_EXPORT DWORD unicode_ascii_to_lower(DWORD cp) {
    if (cp >= 0x41u && cp <= 0x5Au) {
        return cp + 0x20u;
    }
    return cp;
}

WASM_EXPORT DWORD unicode_ascii_to_upper(DWORD cp) {
    if (cp >= 0x61u && cp <= 0x7Au) {
        return cp - 0x20u;
    }
    return cp;
}

WASM_EXPORT DWORD unicode_latin1_to_lower(DWORD cp) {
    if (cp >= 0x41u && cp <= 0x5Au) {
        return cp + 0x20u;
    }
    if ((cp >= 0xC0u && cp <= 0xD6u) || (cp >= 0xD8u && cp <= 0xDEu)) {
        return cp + 0x20u;
    }
    if (cp == 0x0178u) {
        return 0xFFu;
    }
    return cp;
}

WASM_EXPORT DWORD unicode_latin1_to_upper(DWORD cp) {
    if (cp >= 0x61u && cp <= 0x7Au) {
        return cp - 0x20u;
    }
    if ((cp >= 0xE0u && cp <= 0xF6u) || (cp >= 0xF8u && cp <= 0xFEu)) {
        return cp - 0x20u;
    }
    if (cp == 0xFFu) {
        return 0x0178u;
    }
    return cp;
}

WASM_EXPORT DWORD unicode_latin1_case_fold(DWORD cp) {
    return unicode_latin1_to_lower(cp);
}

WASM_EXPORT BYTE win1252_to_lower(BYTE b) {
    DWORD cp = win1252_byte_to_cp(b);
    if (cp == 0xFFFFFFFFu) return b;
    /* Extended Windows-1252 pairs: S-caron, OE, Z-caron, Y-diaeresis */
    if (b == 0x8Au) return 0x9Au;
    if (b == 0x8Cu) return 0x9Cu;
    if (b == 0x8Eu) return 0x9Eu;
    if (b == 0x9Fu) return 0xFFu;
    {
        DWORD lo = unicode_latin1_to_lower(cp);
        INT res = win1252_cp_to_byte(lo);
        return (res >= 0) ? (BYTE)res : b;
    }
}

WASM_EXPORT BYTE win1252_to_upper(BYTE b) {
    DWORD cp = win1252_byte_to_cp(b);
    if (cp == 0xFFFFFFFFu) return b;
    if (b == 0x9Au) return 0x8Au;
    if (b == 0x9Cu) return 0x8Cu;
    if (b == 0x9Eu) return 0x8Eu;
    if (b == 0xFFu) return 0x9Fu;
    {
        DWORD up = unicode_latin1_to_upper(cp);
        INT res = win1252_cp_to_byte(up);
        return (res >= 0) ? (BYTE)res : b;
    }
}

static INT utf8_transform_case_impl(const BYTE *src, DWORD src_len,
                                    BYTE *dst, DWORD dst_cap, DWORD flags, int upper) {
    DWORD i = 0u;
    DWORD out_len = 0u;
    int replace = (flags & UNICODE_FLAG_REPLACE) != 0u;

    if (!src && src_len > 0u) {
        g_last_error = UNICODE_ERR_PARAM;
        return UNICODE_ERR_PARAM;
    }

    while (i < src_len) {
        DWORD cp = 0u;
        INT n = utf8_decode_one(src + i, src_len - i, &cp);
        INT w;
        if (n < 0) {
            if (!replace) {
                g_last_error = n;
                return n;
            }
            cp = UNICODE_REPLACEMENT;
            i += utf8_skip_invalid(src + i, src_len - i);
        } else {
            i += (DWORD)n;
            cp = upper ? unicode_latin1_to_upper(cp)
                       : unicode_latin1_to_lower(cp);
        }
        if (dst) {
            w = utf8_encode_one(cp, dst + out_len,
                                (out_len <= dst_cap) ? (dst_cap - out_len) : 0u);
        } else {
            w = utf8_encode_one(cp, NULL, 0u);
        }
        if (w < 0) {
            g_last_error = w;
            return w;
        }
        out_len += (DWORD)w;
    }

    g_last_error = UNICODE_OK;
    return (INT)out_len;
}

WASM_EXPORT INT utf8_to_lower_latin1(const BYTE *src, DWORD src_len,
                                     BYTE *dst, DWORD dst_cap, DWORD flags) {
    return utf8_transform_case_impl(src, src_len, dst, dst_cap, flags, 0);
}

WASM_EXPORT INT utf8_to_upper_latin1(const BYTE *src, DWORD src_len,
                                     BYTE *dst, DWORD dst_cap, DWORD flags) {
    return utf8_transform_case_impl(src, src_len, dst, dst_cap, flags, 1);
}

WASM_EXPORT INT utf8_casecmp_latin1(const BYTE *a, DWORD a_len,
                                    const BYTE *b, DWORD b_len) {
    DWORD ia = 0u, ib = 0u;
    if ((!a && a_len > 0u) || (!b && b_len > 0u)) {
        g_last_error = UNICODE_ERR_PARAM;
        return 0;
    }
    while (ia < a_len && ib < b_len) {
        DWORD cpa = 0u, cpb = 0u;
        INT na = utf8_decode_one(a + ia, a_len - ia, &cpa);
        INT nb;
        if (na < 0) {
            g_last_error = na;
            return -1;
        }
        nb = utf8_decode_one(b + ib, b_len - ib, &cpb);
        if (nb < 0) {
            g_last_error = nb;
            return 1;
        }
        ia += (DWORD)na;
        ib += (DWORD)nb;
        cpa = unicode_latin1_case_fold(cpa);
        cpb = unicode_latin1_case_fold(cpb);
        if (cpa < cpb) {
            g_last_error = UNICODE_OK;
            return -1;
        }
        if (cpa > cpb) {
            g_last_error = UNICODE_OK;
            return 1;
        }
    }
    g_last_error = UNICODE_OK;
    if (ia < a_len) return 1;
    if (ib < b_len) return -1;
    return 0;
}

/* ---- Win32 kernelbase.dll MultiByteToWideChar / WideCharToMultiByte ---- */

WASM_EXPORT INT unicode_multi_byte_to_wide_char(DWORD code_page, DWORD dw_flags,
                                                const BYTE *src, INT cb_multi_byte,
                                                WORD *dst, INT cch_wide_char) {
    DWORD src_len;
    DWORD flags;
    INT out_bytes;
    BYTE *dst_bytes;
    DWORD dst_cap_bytes;

    if (!src || cb_multi_byte == 0 || cch_wide_char < 0) {
        g_last_error = UNICODE_ERR_PARAM;
        return 0;
    }

    if (cb_multi_byte < 0) {
        src_len = 0u;
        while (src[src_len] != 0u) {
            src_len++;
        }
        src_len++; /* include NUL terminator */
    } else {
        src_len = (DWORD)cb_multi_byte;
    }

    flags = (dw_flags & MB_ERR_INVALID_CHARS_F) ? UNICODE_FLAG_STRICT : UNICODE_FLAG_REPLACE;
    dst_bytes = (cch_wide_char > 0 && dst) ? (BYTE *)dst : NULL;
    dst_cap_bytes = (dst_bytes) ? ((DWORD)cch_wide_char * 2u) : 0u;

    if (code_page == CP_UTF8_ID) {
        out_bytes = utf8_to_utf16le(src, src_len, dst_bytes, dst_cap_bytes, flags);
    } else if (code_page == CP_ACP_ID || code_page == CP_WIN1252_ID) {
        out_bytes = win1252_to_utf16le(src, src_len, dst_bytes, dst_cap_bytes, flags);
    } else if (code_page == CP_ISO8859_1_ID) {
        DWORD i;
        DWORD written = 0u;
        for (i = 0u; i < src_len; i++) {
            if (dst_bytes) {
                if (written + 2u > dst_cap_bytes) {
                    g_last_error = UNICODE_ERR_BUF;
                    return 0;
                }
                write_u16le(dst_bytes + written, (WORD)src[i]);
            }
            written += 2u;
        }
        g_last_error = UNICODE_OK;
        out_bytes = (INT)written;
    } else if (code_page == CP_US_ASCII_ID) {
        DWORD i;
        DWORD written = 0u;
        for (i = 0u; i < src_len; i++) {
            WORD cp = (WORD)src[i];
            if (cp > 0x7Fu) {
                if (flags == UNICODE_FLAG_STRICT) {
                    g_last_error = UNICODE_ERR_INVALID;
                    return 0;
                }
                cp = (WORD)UNICODE_REPLACEMENT;
            }
            if (dst_bytes) {
                if (written + 2u > dst_cap_bytes) {
                    g_last_error = UNICODE_ERR_BUF;
                    return 0;
                }
                write_u16le(dst_bytes + written, cp);
            }
            written += 2u;
        }
        g_last_error = UNICODE_OK;
        out_bytes = (INT)written;
    } else {
        g_last_error = UNICODE_ERR_PARAM;
        return 0;
    }

    if (out_bytes < 0) {
        return 0;
    }
    return out_bytes / 2;
}

WASM_EXPORT INT unicode_wide_char_to_multi_byte(DWORD code_page, DWORD dw_flags,
                                                const WORD *src, INT cch_wide_char,
                                                BYTE *dst, INT cb_multi_byte,
                                                const BYTE *default_char,
                                                DWORD *used_default_char) {
    DWORD src_bytes;
    DWORD flags;
    BYTE *dst_ptr;
    DWORD dst_cap;
    BYTE def_ch = (default_char) ? default_char[0] : (BYTE)'?';
    DWORD used_def = 0u;
    INT out_bytes;

    if (!src || cch_wide_char == 0 || cb_multi_byte < 0) {
        g_last_error = UNICODE_ERR_PARAM;
        return 0;
    }

    if (cch_wide_char < 0) {
        DWORD n = 0u;
        while (src[n] != 0u) {
            n++;
        }
        src_bytes = (n + 1u) * 2u; /* include NUL terminator */
    } else {
        src_bytes = (DWORD)cch_wide_char * 2u;
    }

    flags = (dw_flags & WC_ERR_INVALID_CHARS_F) ? UNICODE_FLAG_STRICT : UNICODE_FLAG_REPLACE;
    dst_ptr = (cb_multi_byte > 0 && dst) ? dst : NULL;
    dst_cap = (dst_ptr) ? (DWORD)cb_multi_byte : 0u;

    if (code_page == CP_UTF8_ID) {
        out_bytes = utf16le_to_utf8((const BYTE *)src, src_bytes, dst_ptr, dst_cap, flags);
    } else if (code_page == CP_ACP_ID || code_page == CP_WIN1252_ID ||
               code_page == CP_ISO8859_1_ID || code_page == CP_US_ASCII_ID) {
        DWORD i = 0u;
        DWORD written = 0u;
        const BYTE *sb = (const BYTE *)src;
        while (i < src_bytes) {
            WORD u = read_u16le(sb + i);
            DWORD cp;
            BYTE out_b;
            i += 2u;

            if (u >= UNICODE_SURR_HIGH_START && u <= UNICODE_SURR_HIGH_END &&
                i + 1u < src_bytes) {
                WORD lo = read_u16le(sb + i);
                if (lo >= UNICODE_SURR_LOW_START && lo <= UNICODE_SURR_LOW_END) {
                    i += 2u;
                    cp = 0x10000u +
                         (((DWORD)u - UNICODE_SURR_HIGH_START) << 10) +
                         ((DWORD)lo - UNICODE_SURR_LOW_START);
                } else {
                    if (flags == UNICODE_FLAG_STRICT) {
                        g_last_error = UNICODE_ERR_SURROGATE;
                        return 0;
                    }
                    cp = UNICODE_REPLACEMENT;
                }
            } else if (u >= UNICODE_SURR_HIGH_START && u <= UNICODE_SURR_LOW_END) {
                if (flags == UNICODE_FLAG_STRICT) {
                    g_last_error = UNICODE_ERR_SURROGATE;
                    return 0;
                }
                cp = UNICODE_REPLACEMENT;
            } else {
                cp = (DWORD)u;
            }

            if (code_page == CP_ISO8859_1_ID) {
                if (cp <= 0xFFu) {
                    out_b = (BYTE)cp;
                } else {
                    out_b = def_ch;
                    used_def = 1u;
                }
            } else if (code_page == CP_US_ASCII_ID) {
                if (cp <= 0x7Fu) {
                    out_b = (BYTE)cp;
                } else {
                    out_b = def_ch;
                    used_def = 1u;
                }
            } else {
                INT m = win1252_cp_to_byte(cp);
                if (m >= 0) {
                    out_b = (BYTE)m;
                } else {
                    out_b = def_ch;
                    used_def = 1u;
                }
            }

            if (dst_ptr) {
                if (written >= dst_cap) {
                    g_last_error = UNICODE_ERR_BUF;
                    return 0;
                }
                dst_ptr[written] = out_b;
            }
            written++;
        }
        g_last_error = UNICODE_OK;
        out_bytes = (INT)written;
    } else {
        g_last_error = UNICODE_ERR_PARAM;
        return 0;
    }

    if (used_default_char) {
        *used_default_char = used_def;
    }
    return (out_bytes < 0) ? 0 : out_bytes;
}
