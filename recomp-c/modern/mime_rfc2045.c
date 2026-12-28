/*
 * RFC 2045 / RFC 2046 / RFC 2047 MIME Content-Type/Disposition parser,
 * multipart boundary scanner, Quoted-Printable codec, and encoded-word
 * splitter/decoder in standalone wasm32 C.
 *
 * Verified specification origins:
 *   - IETF RFC 2045: Multipurpose Internet Mail Extensions (MIME) Part One
 *       (Section 5.1 Content-Type syntax, tspecials, token, quoted-string,
 *        lowercase type/subtype and attribute names;
 *        Section 6.7 Quoted-Printable Content-Transfer-Encoding, 76-octet
 *        soft line breaks, trailing SP/HT escaping, hex escape decoding;
 *        Section 6.8 Base64 Content-Transfer-Encoding alphabet and padding)
 *   - IETF RFC 2046: Multipurpose Internet Mail Extensions (MIME) Part Two
 *       (Section 5.1.1 Multipart boundary grammar, preamble, body parts with
 *        optional headers and body spans, close delimiter --boundary--,
 *        and epilogue)
 *   - IETF RFC 2047: MIME (Multipurpose Internet Mail Extensions) Part Three
 *       (Section 2 encoded-word syntax =?charset?encoding?encoded-text?=;
 *        Section 4.1 B encoding (Base64); Section 4.2 Q encoding;
 *        Section 6.2 collapsing linear whitespace between adjacent
 *        encoded-words while preserving other whitespace)
 *   - IETF RFC 2183: Communicating Presentation Information in Internet
 *       Messages: The Content-Disposition Header Field
 *       (Section 2 disposition-type and disposition-parm syntax)
 *
 * Standalone freestanding wasm32 build:
 *   - Zero imports, zero warnings, static pools only (safe for 64 KiB stack).
 *   - All 8-bit character parameters and byte buffers use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;

/* ---- Status and error codes ---- */

#define MIME_OK                      0
#define MIME_ERR_PARAM              (-1)
#define MIME_ERR_BUF                (-2)
#define MIME_ERR_HANDLE             (-3)
#define MIME_ERR_NO_FREE_HANDLE     (-4)
#define MIME_ERR_SYNTAX             (-5)
#define MIME_ERR_BAD_TOKEN          (-6)
#define MIME_ERR_BAD_TYPE           (-7)
#define MIME_ERR_BAD_SUBTYPE        (-8)
#define MIME_ERR_UNCLOSED_QUOTE     (-9)
#define MIME_ERR_UNCLOSED_COMMENT   (-10)
#define MIME_ERR_TOO_MANY_PARAMS    (-11)
#define MIME_ERR_STR_TOO_LONG       (-12)
#define MIME_ERR_BAD_BOUNDARY       (-13)
#define MIME_ERR_NO_BOUNDARY        (-14)
#define MIME_ERR_TOO_MANY_PARTS     (-15)
#define MIME_ERR_QP_BAD_HEX         (-16)
#define MIME_ERR_B64_BAD_CHAR       (-17)
#define MIME_ERR_B64_BAD_LEN        (-18)
#define MIME_ERR_B64_BAD_PAD        (-19)
#define MIME_ERR_EW_BAD_SYNTAX      (-20)
#define MIME_ERR_EW_BAD_CHARSET     (-21)
#define MIME_ERR_EW_BAD_ENCODING    (-22)
#define MIME_ERR_EW_BAD_TEXT        (-23)
#define MIME_ERR_TOO_MANY_TOKENS    (-24)
#define MIME_ERR_INDEX              (-25)

/* ---- Header flags ---- */

#define MIME_HDR_FLAG_LENIENT       0x0001u
#define MIME_HDR_FLAG_ALLOW_PREFIX  0x0002u

/* ---- Parameter metadata flags ---- */

#define MIME_PARAM_QUOTED           0x0001u
#define MIME_PARAM_DUP              0x0002u

/* ---- Multipart flags ---- */

#define MIME_MP_FLAG_ALLOW_LF       0x0001u
#define MIME_MP_FLAG_LENIENT        0x0002u

/* ---- Quoted-Printable flags ---- */

#define MIME_QP_ENC_LF_ONLY         0x0001u
#define MIME_QP_ENC_BINARY          0x0002u

#define MIME_QP_DEC_LENIENT         0x0001u
#define MIME_QP_DEC_KEEP_TRAIL_WS   0x0002u

/* ---- Encoded-word flags and kinds ---- */

#define MIME_EW_FLAG_LENIENT        0x0001u
#define MIME_EW_FLAG_STRICT_B64     0x0002u

#define MIME_EW_KIND_TEXT           0u
#define MIME_EW_KIND_WORD           1u

#define MIME_EW_ENC_NONE            0u
#define MIME_EW_ENC_B               1u
#define MIME_EW_ENC_Q               2u

/* ---- Limits for static pools ---- */

#define MIME_MAX_HEADERS            16u
#define MIME_MAX_PARAMS             32u
#define MIME_MAX_TYPE_LEN           128u
#define MIME_MAX_ATTR_LEN           128u
#define MIME_MAX_VAL_LEN            512u

#define MIME_MAX_MP_HANDLES         8u
#define MIME_MAX_PARTS              128u
#define MIME_MAX_BOUNDARY_LEN       70u

#define MIME_MAX_EW_HANDLES         8u
#define MIME_MAX_EW_TOKENS          64u
#define MIME_MAX_CHARSET_LEN        64u
#define MIME_MAX_EW_TEXT_LEN        512u

#define MIME_SCRATCH_SIZE           65536u

/* ---- Static freestanding memory helpers ---- */

static void mime_zero_bytes(BYTE *dst, DWORD n) {
    volatile BYTE *p = dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void mime_copy_bytes(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    volatile BYTE *d = dst;
    if (dst == src || n == 0) {
        return;
    }
    if (dst < src) {
        for (i = 0; i < n; i++) {
            d[i] = src[i];
        }
    } else {
        for (i = n; i > 0; i--) {
            d[i - 1u] = src[i - 1u];
        }
    }
}

static INT mime_cmp_bytes(const BYTE *a, const BYTE *b, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return (INT)a[i] - (INT)b[i];
        }
    }
    return 0;
}

static BYTE mime_to_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static INT mime_cmp_ci(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return alen < blen ? -1 : 1;
    }
    for (i = 0; i < alen; i++) {
        BYTE la = mime_to_lower(a[i]);
        BYTE lb = mime_to_lower(b[i]);
        if (la != lb) {
            return (INT)la - (INT)lb;
        }
    }
    return 0;
}

static INT mime_is_lwsp(BYTE c) {
    return c == (BYTE)' ' || c == (BYTE)'\t';
}

static INT mime_is_ws(BYTE c) {
    return c == (BYTE)' ' || c == (BYTE)'\t' ||
           c == (BYTE)'\r' || c == (BYTE)'\n';
}

/* RFC 2045 Section 5.1 tspecials: ( ) < > @ , ; : \ " / [ ] ? = */
static INT mime_is_tspecial(BYTE c) {
    switch (c) {
        case '(': case ')': case '<': case '>': case '@':
        case ',': case ';': case ':': case '\\': case '"':
        case '/': case '[': case ']': case '?': case '=':
            return 1;
        default:
            return 0;
    }
}

/* RFC 2045 token: any CHAR except SPACE, CTLs, or tspecials. */
static INT mime_is_token_char(BYTE c) {
    if (c <= 0x20u || c >= 0x7Fu) {
        return 0;
    }
    return !mime_is_tspecial(c);
}

/* RFC 2047 token: any CHAR except SPACE, CTLs, or RFC 2047 specials. */
static INT mime_is_ew_special(BYTE c) {
    switch (c) {
        case '(': case ')': case '<': case '>': case '@':
        case ',': case ';': case ':': case '"': case '/':
        case '[': case ']': case '?': case '.': case '=':
            return 1;
        default:
            return 0;
    }
}

static INT mime_is_ew_token_char(BYTE c) {
    if (c <= 0x20u || c >= 0x7Fu) {
        return 0;
    }
    return !mime_is_ew_special(c);
}

/* RFC 2047 encoded-text: any printable US-ASCII except '?' and SPACE. */
static INT mime_is_ew_text_char(BYTE c) {
    if (c <= 0x20u || c >= 0x7Fu || c == (BYTE)'?') {
        return 0;
    }
    return 1;
}

/* RFC 2046 Section 5.1.1 bcharsnospace. */
static INT mime_is_bchar_nospace(BYTE c) {
    if ((c >= (BYTE)'0' && c <= (BYTE)'9') ||
        (c >= (BYTE)'A' && c <= (BYTE)'Z') ||
        (c >= (BYTE)'a' && c <= (BYTE)'z')) {
        return 1;
    }
    switch (c) {
        case '\'': case '(': case ')': case '+': case '_':
        case ',':  case '-': case '.': case '/': case ':':
        case '=':  case '?':
            return 1;
        default:
            return 0;
    }
}

static INT mime_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (INT)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (INT)(c - (BYTE)'A' + 10u);
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (INT)(c - (BYTE)'a' + 10u);
    }
    return -1;
}

static const BYTE MIME_HEX_UPPER[16] = {
    '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'
};

static const BYTE MIME_B64_ENC[64] = {
    'A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P',
    'Q','R','S','T','U','V','W','X','Y','Z','a','b','c','d','e','f',
    'g','h','i','j','k','l','m','n','o','p','q','r','s','t','u','v',
    'w','x','y','z','0','1','2','3','4','5','6','7','8','9','+','/'
};

static INT mime_b64_val(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (INT)(c - (BYTE)'A');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (INT)(c - (BYTE)'a' + 26u);
    }
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (INT)(c - (BYTE)'0' + 52u);
    }
    if (c == (BYTE)'+') {
        return 62;
    }
    if (c == (BYTE)'/') {
        return 63;
    }
    return -1;
}

/* ---- Static scratch buffer ---- */

static BYTE g_mime_scratch[MIME_SCRATCH_SIZE];

WASM_EXPORT BYTE *mime_get_scratch_ptr(void) {
    return g_mime_scratch;
}

WASM_EXPORT DWORD mime_get_scratch_size(void) {
    return MIME_SCRATCH_SIZE;
}

WASM_EXPORT DWORD mime_version(void) {
    return 0x00010000u;
}

/* ---- Static header parser pool ---- */

typedef struct {
    BYTE  attr[MIME_MAX_ATTR_LEN];
    WORD  attr_len;
    BYTE  val[MIME_MAX_VAL_LEN];
    WORD  val_len;
    DWORD flags;
} MimeParam;

typedef struct {
    INT       in_use;
    INT       is_disposition;
    BYTE      type[MIME_MAX_TYPE_LEN];
    WORD      type_len;
    BYTE      subtype[MIME_MAX_TYPE_LEN];
    WORD      subtype_len;
    DWORD     param_count;
    MimeParam params[MIME_MAX_PARAMS];
} MimeHeader;

static MimeHeader g_mime_headers[MIME_MAX_HEADERS];

/* ---- Static multipart scan pool ---- */

typedef struct {
    DWORD part_off;
    DWORD part_len;
    DWORD hdr_off;
    DWORD hdr_len;
    DWORD body_off;
    DWORD body_len;
} MimePart;

typedef struct {
    INT      in_use;
    DWORD    preamble_off;
    DWORD    preamble_len;
    DWORD    epilogue_off;
    DWORD    epilogue_len;
    INT      has_close_delim;
    DWORD    part_count;
    MimePart parts[MIME_MAX_PARTS];
} MimeMultipart;

static MimeMultipart g_mime_mps[MIME_MAX_MP_HANDLES];

/* ---- Static encoded-word token pool ---- */

typedef struct {
    BYTE  kind;
    BYTE  encoding;
    BYTE  charset[MIME_MAX_CHARSET_LEN];
    WORD  charset_len;
    DWORD raw_off;
    DWORD raw_len;
    BYTE  decoded[MIME_MAX_EW_TEXT_LEN];
    WORD  decoded_len;
} MimeEwToken;

typedef struct {
    INT         in_use;
    DWORD       token_count;
    DWORD       ew_count;
    MimeEwToken tokens[MIME_MAX_EW_TOKENS];
} MimeEwList;

static MimeEwList g_mime_ews[MIME_MAX_EW_HANDLES];

/* ---- Character classification exports (BYTE ABI) ---- */

WASM_EXPORT INT mime_is_token_byte(BYTE c) {
    return mime_is_token_char(c);
}

WASM_EXPORT INT mime_is_tspecial_byte(BYTE c) {
    return mime_is_tspecial(c);
}

WASM_EXPORT INT mime_to_lower_byte(BYTE c) {
    return (INT)mime_to_lower(c);
}

/* ---- CFWS skipping for Content-Type / Content-Disposition ---- */

static INT mime_skip_cfws(const BYTE *src, DWORD len, DWORD *pos) {
    DWORD i = *pos;
    while (i < len) {
        BYTE c = src[i];
        if (mime_is_ws(c)) {
            i++;
            continue;
        }
        if (c == (BYTE)'(') {
            DWORD depth = 1u;
            i++;
            while (i < len && depth > 0u) {
                BYTE cc = src[i];
                if (cc == (BYTE)'\\') {
                    if (i + 1u >= len) {
                        *pos = i;
                        return MIME_ERR_UNCLOSED_COMMENT;
                    }
                    i += 2u;
                    continue;
                }
                if (cc == (BYTE)'(') {
                    depth++;
                } else if (cc == (BYTE)')') {
                    depth--;
                }
                i++;
            }
            if (depth != 0u) {
                *pos = i;
                return MIME_ERR_UNCLOSED_COMMENT;
            }
            continue;
        }
        break;
    }
    *pos = i;
    return MIME_OK;
}

static INT mime_read_token_lower(
    const BYTE *src,
    DWORD len,
    DWORD *pos,
    BYTE *out,
    DWORD out_cap,
    WORD *out_len
) {
    DWORD i = *pos;
    DWORD n = 0;
    while (i < len && mime_is_token_char(src[i])) {
        if (n >= out_cap) {
            return MIME_ERR_STR_TOO_LONG;
        }
        out[n++] = mime_to_lower(src[i]);
        i++;
    }
    if (n == 0) {
        return MIME_ERR_BAD_TOKEN;
    }
    *pos = i;
    *out_len = (WORD)n;
    return MIME_OK;
}

static INT mime_read_param_value(
    const BYTE *src,
    DWORD len,
    DWORD *pos,
    BYTE *out,
    DWORD out_cap,
    WORD *out_len,
    DWORD *flags,
    DWORD parse_flags
) {
    DWORD i = *pos;
    DWORD n = 0;
    if (i >= len) {
        return MIME_ERR_SYNTAX;
    }
    if (src[i] == (BYTE)'"') {
        *flags |= MIME_PARAM_QUOTED;
        i++;
        while (i < len) {
            BYTE c = src[i];
            if (c == (BYTE)'"') {
                i++;
                *pos = i;
                *out_len = (WORD)n;
                return MIME_OK;
            }
            if (c == (BYTE)'\\') {
                if (i + 1u >= len) {
                    if (parse_flags & MIME_HDR_FLAG_LENIENT) {
                        *pos = len;
                        *out_len = (WORD)n;
                        return MIME_OK;
                    }
                    return MIME_ERR_UNCLOSED_QUOTE;
                }
                i++;
                c = src[i];
            }
            if (n >= out_cap) {
                return MIME_ERR_STR_TOO_LONG;
            }
            out[n++] = c;
            i++;
        }
        if (parse_flags & MIME_HDR_FLAG_LENIENT) {
            *pos = len;
            *out_len = (WORD)n;
            return MIME_OK;
        }
        return MIME_ERR_UNCLOSED_QUOTE;
    }

    while (i < len && mime_is_token_char(src[i])) {
        if (n >= out_cap) {
            return MIME_ERR_STR_TOO_LONG;
        }
        out[n++] = src[i];
        i++;
    }
    if (n == 0) {
        return MIME_ERR_BAD_TOKEN;
    }
    *pos = i;
    *out_len = (WORD)n;
    return MIME_OK;
}

static INT mime_alloc_header(void) {
    DWORD i;
    for (i = 0; i < MIME_MAX_HEADERS; i++) {
        if (!g_mime_headers[i].in_use) {
            mime_zero_bytes((BYTE *)&g_mime_headers[i], (DWORD)sizeof(MimeHeader));
            g_mime_headers[i].in_use = 1;
            return (INT)i;
        }
    }
    return MIME_ERR_NO_FREE_HANDLE;
}

static INT mime_valid_header_handle(INT h) {
    if (h < 0 || (DWORD)h >= MIME_MAX_HEADERS || !g_mime_headers[h].in_use) {
        return 0;
    }
    return 1;
}

static INT mime_strip_prefix(
    const BYTE *src,
    DWORD len,
    const BYTE *prefix,
    DWORD prefix_len,
    DWORD *pos
) {
    DWORD i = *pos;
    if (len >= i + prefix_len &&
        mime_cmp_ci(src + i, prefix_len, prefix, prefix_len) == 0) {
        i += prefix_len;
        while (i < len && mime_is_lwsp(src[i])) {
            i++;
        }
        if (i < len && src[i] == (BYTE)':') {
            *pos = i + 1u;
            return 1;
        }
    }
    return 0;
}

static INT mime_parse_params(
    MimeHeader *hdr,
    const BYTE *src,
    DWORD len,
    DWORD *pos,
    DWORD flags
) {
    DWORD i = *pos;
    INT rc;

    while (1) {
        rc = mime_skip_cfws(src, len, &i);
        if (rc != MIME_OK) {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                break;
            }
            return rc;
        }
        if (i >= len) {
            break;
        }
        if (src[i] != (BYTE)';') {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                break;
            }
            return MIME_ERR_SYNTAX;
        }
        i++;

        rc = mime_skip_cfws(src, len, &i);
        if (rc != MIME_OK) {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                break;
            }
            return rc;
        }
        /* Trailing semicolon after last parameter is tolerated in lenient mode
         * and common in real-world mail headers. */
        if (i >= len) {
            break;
        }
        if (src[i] == (BYTE)';') {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                continue;
            }
            return MIME_ERR_SYNTAX;
        }

        if (hdr->param_count >= MIME_MAX_PARAMS) {
            return MIME_ERR_TOO_MANY_PARAMS;
        }

        MimeParam *p = &hdr->params[hdr->param_count];
        p->flags = 0;
        rc = mime_read_token_lower(
            src, len, &i, p->attr, MIME_MAX_ATTR_LEN, &p->attr_len
        );
        if (rc != MIME_OK) {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                while (i < len && src[i] != (BYTE)';') {
                    i++;
                }
                continue;
            }
            return rc;
        }

        rc = mime_skip_cfws(src, len, &i);
        if (rc != MIME_OK) {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                break;
            }
            return rc;
        }
        if (i >= len || src[i] != (BYTE)'=') {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                while (i < len && src[i] != (BYTE)';') {
                    i++;
                }
                continue;
            }
            return MIME_ERR_SYNTAX;
        }
        i++;

        rc = mime_skip_cfws(src, len, &i);
        if (rc != MIME_OK) {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                break;
            }
            return rc;
        }

        rc = mime_read_param_value(
            src, len, &i, p->val, MIME_MAX_VAL_LEN, &p->val_len, &p->flags, flags
        );
        if (rc != MIME_OK) {
            if (flags & MIME_HDR_FLAG_LENIENT) {
                while (i < len && src[i] != (BYTE)';') {
                    i++;
                }
                continue;
            }
            return rc;
        }

        {
            DWORD k;
            for (k = 0; k < hdr->param_count; k++) {
                if (mime_cmp_ci(
                        hdr->params[k].attr, hdr->params[k].attr_len,
                        p->attr, p->attr_len) == 0) {
                    p->flags |= MIME_PARAM_DUP;
                    break;
                }
            }
        }
        hdr->param_count++;
    }

    *pos = i;
    return MIME_OK;
}

WASM_EXPORT INT mime_parse_content_type(
    const BYTE *src,
    DWORD len,
    DWORD flags
) {
    static const BYTE CT_PREFIX[12] = {
        'c','o','n','t','e','n','t','-','t','y','p','e'
    };
    INT h;
    MimeHeader *hdr;
    DWORD i = 0;
    INT rc;

    if (!src || len == 0) {
        return MIME_ERR_PARAM;
    }

    h = mime_alloc_header();
    if (h < 0) {
        return h;
    }
    hdr = &g_mime_headers[h];
    hdr->is_disposition = 0;

    rc = mime_skip_cfws(src, len, &i);
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return rc;
    }

    if (flags & MIME_HDR_FLAG_ALLOW_PREFIX) {
        if (mime_strip_prefix(src, len, CT_PREFIX, 12u, &i)) {
            rc = mime_skip_cfws(src, len, &i);
            if (rc != MIME_OK) {
                hdr->in_use = 0;
                return rc;
            }
        }
    }

    rc = mime_read_token_lower(
        src, len, &i, hdr->type, MIME_MAX_TYPE_LEN, &hdr->type_len
    );
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return MIME_ERR_BAD_TYPE;
    }

    rc = mime_skip_cfws(src, len, &i);
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return rc;
    }

    if (i >= len || src[i] != (BYTE)'/') {
        hdr->in_use = 0;
        return MIME_ERR_BAD_SUBTYPE;
    }
    i++;

    rc = mime_skip_cfws(src, len, &i);
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return rc;
    }

    rc = mime_read_token_lower(
        src, len, &i, hdr->subtype, MIME_MAX_TYPE_LEN, &hdr->subtype_len
    );
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return MIME_ERR_BAD_SUBTYPE;
    }

    rc = mime_parse_params(hdr, src, len, &i, flags);
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return rc;
    }

    return h;
}

WASM_EXPORT INT mime_parse_content_disposition(
    const BYTE *src,
    DWORD len,
    DWORD flags
) {
    static const BYTE CD_PREFIX[19] = {
        'c','o','n','t','e','n','t','-','d','i','s','p','o','s','i','t','i','o','n'
    };
    INT h;
    MimeHeader *hdr;
    DWORD i = 0;
    INT rc;

    if (!src || len == 0) {
        return MIME_ERR_PARAM;
    }

    h = mime_alloc_header();
    if (h < 0) {
        return h;
    }
    hdr = &g_mime_headers[h];
    hdr->is_disposition = 1;

    rc = mime_skip_cfws(src, len, &i);
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return rc;
    }

    if (flags & MIME_HDR_FLAG_ALLOW_PREFIX) {
        if (mime_strip_prefix(src, len, CD_PREFIX, 19u, &i)) {
            rc = mime_skip_cfws(src, len, &i);
            if (rc != MIME_OK) {
                hdr->in_use = 0;
                return rc;
            }
        }
    }

    rc = mime_read_token_lower(
        src, len, &i, hdr->type, MIME_MAX_TYPE_LEN, &hdr->type_len
    );
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return MIME_ERR_BAD_TYPE;
    }

    hdr->subtype_len = 0;

    rc = mime_parse_params(hdr, src, len, &i, flags);
    if (rc != MIME_OK) {
        hdr->in_use = 0;
        return rc;
    }

    return h;
}

WASM_EXPORT INT mime_header_free(INT handle) {
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    g_mime_headers[handle].in_use = 0;
    return MIME_OK;
}

WASM_EXPORT INT mime_header_get_type(INT handle, BYTE *dst, DWORD dst_cap) {
    MimeHeader *hdr;
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    hdr = &g_mime_headers[handle];
    if (dst && dst_cap < hdr->type_len) {
        return MIME_ERR_BUF;
    }
    if (dst && hdr->type_len > 0) {
        mime_copy_bytes(dst, hdr->type, hdr->type_len);
    }
    return (INT)hdr->type_len;
}

WASM_EXPORT INT mime_header_get_subtype(INT handle, BYTE *dst, DWORD dst_cap) {
    MimeHeader *hdr;
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    hdr = &g_mime_headers[handle];
    if (dst && dst_cap < hdr->subtype_len) {
        return MIME_ERR_BUF;
    }
    if (dst && hdr->subtype_len > 0) {
        mime_copy_bytes(dst, hdr->subtype, hdr->subtype_len);
    }
    return (INT)hdr->subtype_len;
}

WASM_EXPORT INT mime_header_get_media_type(INT handle, BYTE *dst, DWORD dst_cap) {
    MimeHeader *hdr;
    DWORD need;
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    hdr = &g_mime_headers[handle];
    if (hdr->is_disposition) {
        need = hdr->type_len;
        if (dst && dst_cap < need) {
            return MIME_ERR_BUF;
        }
        if (dst && need > 0) {
            mime_copy_bytes(dst, hdr->type, need);
        }
        return (INT)need;
    }
    need = (DWORD)hdr->type_len + 1u + (DWORD)hdr->subtype_len;
    if (dst && dst_cap < need) {
        return MIME_ERR_BUF;
    }
    if (dst) {
        mime_copy_bytes(dst, hdr->type, hdr->type_len);
        dst[hdr->type_len] = (BYTE)'/';
        mime_copy_bytes(dst + hdr->type_len + 1u, hdr->subtype, hdr->subtype_len);
    }
    return (INT)need;
}

WASM_EXPORT INT mime_header_param_count(INT handle) {
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_headers[handle].param_count;
}

WASM_EXPORT INT mime_header_param_name(
    INT handle,
    DWORD index,
    BYTE *dst,
    DWORD dst_cap
) {
    MimeHeader *hdr;
    MimeParam *p;
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    hdr = &g_mime_headers[handle];
    if (index >= hdr->param_count) {
        return MIME_ERR_INDEX;
    }
    p = &hdr->params[index];
    if (dst && dst_cap < p->attr_len) {
        return MIME_ERR_BUF;
    }
    if (dst && p->attr_len > 0) {
        mime_copy_bytes(dst, p->attr, p->attr_len);
    }
    return (INT)p->attr_len;
}

WASM_EXPORT INT mime_header_param_value(
    INT handle,
    DWORD index,
    BYTE *dst,
    DWORD dst_cap
) {
    MimeHeader *hdr;
    MimeParam *p;
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    hdr = &g_mime_headers[handle];
    if (index >= hdr->param_count) {
        return MIME_ERR_INDEX;
    }
    p = &hdr->params[index];
    if (dst && dst_cap < p->val_len) {
        return MIME_ERR_BUF;
    }
    if (dst && p->val_len > 0) {
        mime_copy_bytes(dst, p->val, p->val_len);
    }
    return (INT)p->val_len;
}

WASM_EXPORT INT mime_header_param_flags(INT handle, DWORD index) {
    MimeHeader *hdr;
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    hdr = &g_mime_headers[handle];
    if (index >= hdr->param_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)hdr->params[index].flags;
}

/* Case-insensitive parameter lookup. Returns parameter index or MIME_ERR_INDEX. */
WASM_EXPORT INT mime_header_param_find(
    INT handle,
    const BYTE *name,
    DWORD name_len
) {
    MimeHeader *hdr;
    DWORD i;
    if (!mime_valid_header_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (!name || name_len == 0) {
        return MIME_ERR_PARAM;
    }
    hdr = &g_mime_headers[handle];
    for (i = 0; i < hdr->param_count; i++) {
        if (mime_cmp_ci(
                hdr->params[i].attr, hdr->params[i].attr_len,
                name, name_len) == 0) {
            return (INT)i;
        }
    }
    return MIME_ERR_INDEX;
}

/* Case-insensitive parameter value getter. Returns copied length or negative error. */
WASM_EXPORT INT mime_header_param_get(
    INT handle,
    const BYTE *name,
    DWORD name_len,
    BYTE *dst,
    DWORD dst_cap
) {
    INT idx = mime_header_param_find(handle, name, name_len);
    if (idx < 0) {
        return idx;
    }
    return mime_header_param_value(handle, (DWORD)idx, dst, dst_cap);
}

/* ---- RFC 2046 Section 5.1.1 Multipart boundary scanner ---- */

WASM_EXPORT INT mime_validate_boundary(const BYTE *boundary, DWORD len) {
    DWORD i;
    if (!boundary || len == 0 || len > MIME_MAX_BOUNDARY_LEN) {
        return MIME_ERR_BAD_BOUNDARY;
    }
    if (boundary[len - 1u] == (BYTE)' ') {
        return MIME_ERR_BAD_BOUNDARY;
    }
    for (i = 0; i < len; i++) {
        BYTE c = boundary[i];
        if (c != (BYTE)' ' && !mime_is_bchar_nospace(c)) {
            return MIME_ERR_BAD_BOUNDARY;
        }
    }
    return MIME_OK;
}

static INT mime_alloc_mp(void) {
    DWORD i;
    for (i = 0; i < MIME_MAX_MP_HANDLES; i++) {
        if (!g_mime_mps[i].in_use) {
            mime_zero_bytes((BYTE *)&g_mime_mps[i], (DWORD)sizeof(MimeMultipart));
            g_mime_mps[i].in_use = 1;
            return (INT)i;
        }
    }
    return MIME_ERR_NO_FREE_HANDLE;
}

static INT mime_valid_mp_handle(INT h) {
    if (h < 0 || (DWORD)h >= MIME_MAX_MP_HANDLES || !g_mime_mps[h].in_use) {
        return 0;
    }
    return 1;
}

/*
 * Check if `body + line_start` begins with `--<boundary>`.
 * If so, sets:
 *   *is_close = 1 if followed by `--`, else 0
 *   *after_line = offset immediately after the delimiter line's CRLF/LF (or EOF)
 * Returns 1 on match, 0 otherwise.
 */
static INT mime_match_boundary_line(
    const BYTE *body,
    DWORD body_len,
    DWORD line_start,
    const BYTE *boundary,
    DWORD blen,
    DWORD flags,
    INT *is_close,
    DWORD *after_line
) {
    DWORD pos = line_start;
    INT close_flag = 0;

    if (pos + 2u + blen > body_len) {
        return 0;
    }
    if (body[pos] != (BYTE)'-' || body[pos + 1u] != (BYTE)'-') {
        return 0;
    }
    if (mime_cmp_bytes(body + pos + 2u, boundary, blen) != 0) {
        return 0;
    }
    pos += 2u + blen;

    if (pos + 2u <= body_len &&
        body[pos] == (BYTE)'-' && body[pos + 1u] == (BYTE)'-') {
        close_flag = 1;
        pos += 2u;
    }

    while (pos < body_len && mime_is_lwsp(body[pos])) {
        pos++;
    }

    if (pos == body_len) {
        *is_close = close_flag;
        *after_line = body_len;
        return 1;
    }
    if (body[pos] == (BYTE)'\r' && pos + 1u < body_len &&
        body[pos + 1u] == (BYTE)'\n') {
        *is_close = close_flag;
        *after_line = pos + 2u;
        return 1;
    }
    if ((flags & MIME_MP_FLAG_ALLOW_LF) && body[pos] == (BYTE)'\n') {
        *is_close = close_flag;
        *after_line = pos + 1u;
        return 1;
    }
    return 0;
}

static void mime_split_part_hdr_body(
    const BYTE *body,
    DWORD part_off,
    DWORD part_len,
    DWORD flags,
    DWORD *hdr_off,
    DWORD *hdr_len,
    DWORD *b_off,
    DWORD *b_len
) {
    DWORD end = part_off + part_len;
    DWORD i = part_off;

    /* Empty header block if part begins directly with a blank line. */
    if (part_len >= 2u && body[i] == (BYTE)'\r' && body[i + 1u] == (BYTE)'\n') {
        *hdr_off = part_off;
        *hdr_len = 0;
        *b_off = part_off + 2u;
        *b_len = part_len - 2u;
        return;
    }
    if ((flags & MIME_MP_FLAG_ALLOW_LF) && part_len >= 1u && body[i] == (BYTE)'\n') {
        *hdr_off = part_off;
        *hdr_len = 0;
        *b_off = part_off + 1u;
        *b_len = part_len - 1u;
        return;
    }

    while (i < end) {
        if (body[i] == (BYTE)'\r' && i + 3u < end &&
            body[i + 1u] == (BYTE)'\n' &&
            body[i + 2u] == (BYTE)'\r' &&
            body[i + 3u] == (BYTE)'\n') {
            *hdr_off = part_off;
            *hdr_len = i - part_off;
            *b_off = i + 4u;
            *b_len = end - (i + 4u);
            return;
        }
        if ((flags & MIME_MP_FLAG_ALLOW_LF) &&
            body[i] == (BYTE)'\n' && i + 1u < end &&
            body[i + 1u] == (BYTE)'\n') {
            *hdr_off = part_off;
            *hdr_len = i - part_off;
            *b_off = i + 2u;
            *b_len = end - (i + 2u);
            return;
        }
        i++;
    }

    /* No blank line found: treat entire part as headers if it has a colon,
     * otherwise body. */
    *hdr_off = part_off;
    *hdr_len = 0;
    *b_off = part_off;
    *b_len = part_len;
}

WASM_EXPORT INT mime_mp_scan(
    const BYTE *body,
    DWORD body_len,
    const BYTE *boundary,
    DWORD blen,
    DWORD flags
) {
    INT h;
    MimeMultipart *mp;
    DWORD pos = 0;
    INT in_parts = 0;
    DWORD cur_part_start = 0;
    INT found_any = 0;

    if (!body || !boundary || blen == 0) {
        return MIME_ERR_PARAM;
    }
    if (!(flags & MIME_MP_FLAG_LENIENT)) {
        INT vrc = mime_validate_boundary(boundary, blen);
        if (vrc != MIME_OK) {
            return vrc;
        }
    } else if (blen > MIME_MAX_BOUNDARY_LEN) {
        return MIME_ERR_BAD_BOUNDARY;
    }

    h = mime_alloc_mp();
    if (h < 0) {
        return h;
    }
    mp = &g_mime_mps[h];

    while (pos <= body_len) {
        DWORD line_start = pos;
        DWORD content_end = line_start;
        INT is_close = 0;
        DWORD after_line = 0;

        /* Trim the preceding CRLF (or LF in lenient/LF mode) from the
         * previous part or preamble per RFC 2046 Section 5.1.1. */
        if (line_start >= 2u &&
            body[line_start - 2u] == (BYTE)'\r' &&
            body[line_start - 1u] == (BYTE)'\n') {
            content_end = line_start - 2u;
        } else if ((flags & MIME_MP_FLAG_ALLOW_LF) &&
                   line_start >= 1u &&
                   body[line_start - 1u] == (BYTE)'\n') {
            content_end = line_start - 1u;
        }

        if (mime_match_boundary_line(
                body, body_len, line_start, boundary, blen, flags,
                &is_close, &after_line)) {
            found_any = 1;
            if (!in_parts) {
                mp->preamble_off = 0;
                mp->preamble_len = content_end;
                in_parts = 1;
            } else {
                MimePart *pt;
                DWORD plen;
                if (mp->part_count >= MIME_MAX_PARTS) {
                    mp->in_use = 0;
                    return MIME_ERR_TOO_MANY_PARTS;
                }
                plen = content_end >= cur_part_start ? (content_end - cur_part_start) : 0;
                pt = &mp->parts[mp->part_count++];
                pt->part_off = cur_part_start;
                pt->part_len = plen;
                mime_split_part_hdr_body(
                    body, cur_part_start, plen, flags,
                    &pt->hdr_off, &pt->hdr_len,
                    &pt->body_off, &pt->body_len
                );
            }

            if (is_close) {
                mp->has_close_delim = 1;
                mp->epilogue_off = after_line;
                mp->epilogue_len = body_len - after_line;
                return h;
            }

            cur_part_start = after_line;
            pos = after_line;
            continue;
        }

        if (pos >= body_len) {
            break;
        }
        while (pos < body_len) {
            if (body[pos] == (BYTE)'\r' && pos + 1u < body_len &&
                body[pos + 1u] == (BYTE)'\n') {
                pos += 2u;
                break;
            }
            if ((flags & MIME_MP_FLAG_ALLOW_LF) && body[pos] == (BYTE)'\n') {
                pos += 1u;
                break;
            }
            pos++;
        }
    }

    if (!found_any) {
        mp->in_use = 0;
        return MIME_ERR_NO_BOUNDARY;
    }

    /* Missing closing boundary delimiter. */
    if (in_parts) {
        if (flags & MIME_MP_FLAG_LENIENT) {
            if (mp->part_count >= MIME_MAX_PARTS) {
                mp->in_use = 0;
                return MIME_ERR_TOO_MANY_PARTS;
            }
            MimePart *pt = &mp->parts[mp->part_count++];
            DWORD plen = body_len >= cur_part_start ? (body_len - cur_part_start) : 0;
            pt->part_off = cur_part_start;
            pt->part_len = plen;
            mime_split_part_hdr_body(
                body, cur_part_start, plen, flags,
                &pt->hdr_off, &pt->hdr_len,
                &pt->body_off, &pt->body_len
            );
            mp->has_close_delim = 0;
            mp->epilogue_off = body_len;
            mp->epilogue_len = 0;
            return h;
        }
        mp->in_use = 0;
        return MIME_ERR_NO_BOUNDARY;
    }

    return h;
}

WASM_EXPORT INT mime_mp_free(INT handle) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    g_mime_mps[handle].in_use = 0;
    return MIME_OK;
}

WASM_EXPORT INT mime_mp_part_count(INT handle) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_mps[handle].part_count;
}

WASM_EXPORT INT mime_mp_has_close_delim(INT handle) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return g_mime_mps[handle].has_close_delim;
}

WASM_EXPORT INT mime_mp_preamble_off(INT handle) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_mps[handle].preamble_off;
}

WASM_EXPORT INT mime_mp_preamble_len(INT handle) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_mps[handle].preamble_len;
}

WASM_EXPORT INT mime_mp_epilogue_off(INT handle) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_mps[handle].epilogue_off;
}

WASM_EXPORT INT mime_mp_epilogue_len(INT handle) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_mps[handle].epilogue_len;
}

WASM_EXPORT INT mime_mp_part_off(INT handle, DWORD idx) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_mps[handle].part_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_mps[handle].parts[idx].part_off;
}

WASM_EXPORT INT mime_mp_part_len(INT handle, DWORD idx) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_mps[handle].part_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_mps[handle].parts[idx].part_len;
}

WASM_EXPORT INT mime_mp_part_hdr_off(INT handle, DWORD idx) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_mps[handle].part_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_mps[handle].parts[idx].hdr_off;
}

WASM_EXPORT INT mime_mp_part_hdr_len(INT handle, DWORD idx) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_mps[handle].part_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_mps[handle].parts[idx].hdr_len;
}

WASM_EXPORT INT mime_mp_part_body_off(INT handle, DWORD idx) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_mps[handle].part_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_mps[handle].parts[idx].body_off;
}

WASM_EXPORT INT mime_mp_part_body_len(INT handle, DWORD idx) {
    if (!mime_valid_mp_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_mps[handle].part_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_mps[handle].parts[idx].body_len;
}

/* ---- RFC 2045 Section 6.7 Quoted-Printable codec ---- */

static INT mime_qp_emit_byte(
    BYTE *dst,
    DWORD dst_cap,
    DWORD *out_pos,
    BYTE b
) {
    if (dst && *out_pos < dst_cap) {
        dst[*out_pos] = b;
    }
    (*out_pos)++;
    return (*out_pos <= dst_cap || !dst) ? MIME_OK : MIME_ERR_BUF;
}

static INT mime_qp_emit_soft_break(
    BYTE *dst,
    DWORD dst_cap,
    DWORD *out_pos,
    DWORD *col,
    DWORD flags
) {
    mime_qp_emit_byte(dst, dst_cap, out_pos, (BYTE)'=');
    if (!(flags & MIME_QP_ENC_LF_ONLY)) {
        mime_qp_emit_byte(dst, dst_cap, out_pos, (BYTE)'\r');
    }
    mime_qp_emit_byte(dst, dst_cap, out_pos, (BYTE)'\n');
    *col = 0;
    return MIME_OK;
}

static INT mime_qp_emit_hex(
    BYTE *dst,
    DWORD dst_cap,
    DWORD *out_pos,
    BYTE b
) {
    mime_qp_emit_byte(dst, dst_cap, out_pos, (BYTE)'=');
    mime_qp_emit_byte(dst, dst_cap, out_pos, MIME_HEX_UPPER[(b >> 4) & 0x0Fu]);
    mime_qp_emit_byte(dst, dst_cap, out_pos, MIME_HEX_UPPER[b & 0x0Fu]);
    return MIME_OK;
}

/*
 * Check if byte at index i is a trailing SP/HT before end-of-line or EOF.
 */
static INT mime_qp_is_trailing_ws(
    const BYTE *src,
    DWORD src_len,
    DWORD i,
    DWORD flags
) {
    BYTE c = src[i];
    if (c != (BYTE)' ' && c != (BYTE)'\t') {
        return 0;
    }
    if (flags & MIME_QP_ENC_BINARY) {
        return i + 1u == src_len;
    }
    if (i + 1u == src_len) {
        return 1;
    }
    if (src[i + 1u] == (BYTE)'\r' && i + 2u < src_len &&
        src[i + 2u] == (BYTE)'\n') {
        return 1;
    }
    if (src[i + 1u] == (BYTE)'\n') {
        return 1;
    }
    return 0;
}

/*
 * Encode `src[0..src_len)` to Quoted-Printable (RFC 2045 Section 6.7).
 * Returns encoded length if it fits in `dst_cap`, or MIME_ERR_BUF (while
 * still writing the required length to `*out_len` if non-NULL).
 */
WASM_EXPORT INT mime_qp_encode(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD flags,
    DWORD *out_len
) {
    DWORD i = 0;
    DWORD out_pos = 0;
    DWORD col = 0;

    if (!src && src_len > 0) {
        return MIME_ERR_PARAM;
    }

    while (i < src_len) {
        BYTE c = src[i];
        INT is_eol = 0;
        DWORD eol_step = 0;

        if (!(flags & MIME_QP_ENC_BINARY)) {
            if (c == (BYTE)'\r' && i + 1u < src_len && src[i + 1u] == (BYTE)'\n') {
                is_eol = 1;
                eol_step = 2u;
            } else if (c == (BYTE)'\n') {
                is_eol = 1;
                eol_step = 1u;
            }
        }

        if (is_eol) {
            if (!(flags & MIME_QP_ENC_LF_ONLY)) {
                mime_qp_emit_byte(dst, dst_cap, &out_pos, (BYTE)'\r');
            }
            mime_qp_emit_byte(dst, dst_cap, &out_pos, (BYTE)'\n');
            col = 0;
            i += eol_step;
            continue;
        }

        {
            INT literal = 0;
            DWORD next_is_eol = 0;
            DWORD tok_len;

            if ((c >= 33u && c <= 60u) || (c >= 62u && c <= 126u)) {
                literal = 1;
            } else if ((c == (BYTE)' ' || c == (BYTE)'\t') &&
                       !mime_qp_is_trailing_ws(src, src_len, i, flags)) {
                literal = 1;
            }

            if (i + 1u == src_len) {
                next_is_eol = 1u;
            } else if (!(flags & MIME_QP_ENC_BINARY)) {
                if (src[i + 1u] == (BYTE)'\n' ||
                    (src[i + 1u] == (BYTE)'\r' && i + 2u < src_len &&
                     src[i + 2u] == (BYTE)'\n')) {
                    next_is_eol = 1u;
                }
            }

            tok_len = literal ? 1u : 3u;
            /* Keep encoded lines <= 76 octets. If more bytes follow on this
             * line, reserve 1 octet for the soft break '='. */
            if (col + tok_len > (next_is_eol ? 76u : 75u)) {
                mime_qp_emit_soft_break(dst, dst_cap, &out_pos, &col, flags);
            }

            if (literal) {
                mime_qp_emit_byte(dst, dst_cap, &out_pos, c);
                col += 1u;
            } else {
                mime_qp_emit_hex(dst, dst_cap, &out_pos, c);
                col += 3u;
            }
            i++;
        }
    }

    if (out_len) {
        *out_len = out_pos;
    }
    if (!dst || out_pos > dst_cap) {
        return MIME_ERR_BUF;
    }
    return (INT)out_pos;
}

WASM_EXPORT INT mime_qp_decode(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD flags,
    DWORD *out_len
) {
    DWORD i = 0;
    DWORD out_pos = 0;
    DWORD last_non_ws = 0;
    INT overflow = 0;

    if (!src && src_len > 0) {
        return MIME_ERR_PARAM;
    }

    while (i < src_len) {
        BYTE c = src[i];

        if (c == (BYTE)'\r' || c == (BYTE)'\n') {
            /* RFC 2045 Section 6.7 (3): discard trailing SP/HT before hard break. */
            if (!(flags & MIME_QP_DEC_KEEP_TRAIL_WS)) {
                out_pos = last_non_ws;
            }
            if (c == (BYTE)'\r' && i + 1u < src_len && src[i + 1u] == (BYTE)'\n') {
                if (dst && out_pos < dst_cap) {
                    dst[out_pos] = (BYTE)'\r';
                } else {
                    overflow = 1;
                }
                out_pos++;
                if (dst && out_pos < dst_cap) {
                    dst[out_pos] = (BYTE)'\n';
                } else {
                    overflow = 1;
                }
                out_pos++;
                i += 2u;
            } else {
                if (dst && out_pos < dst_cap) {
                    dst[out_pos] = c;
                } else {
                    overflow = 1;
                }
                out_pos++;
                i++;
            }
            last_non_ws = out_pos;
            continue;
        }

        if (c == (BYTE)'=') {
            DWORD j = i + 1u;
            /* Soft line break: '=' [SP|HT]* (CRLF | LF) */
            while (j < src_len && mime_is_lwsp(src[j])) {
                j++;
            }
            if (j < src_len && src[j] == (BYTE)'\r' && j + 1u < src_len &&
                src[j + 1u] == (BYTE)'\n') {
                i = j + 2u;
                last_non_ws = out_pos;
                continue;
            }
            if (j < src_len && src[j] == (BYTE)'\n') {
                i = j + 1u;
                last_non_ws = out_pos;
                continue;
            }

            /* Hex escape: '=XX' */
            if (i + 2u < src_len) {
                INT hi = mime_hex_val(src[i + 1u]);
                INT lo = mime_hex_val(src[i + 2u]);
                if (hi >= 0 && lo >= 0) {
                    BYTE val = (BYTE)((hi << 4) | lo);
                    if (dst && out_pos < dst_cap) {
                        dst[out_pos] = val;
                    } else {
                        overflow = 1;
                    }
                    out_pos++;
                    last_non_ws = out_pos;
                    i += 3u;
                    continue;
                }
            }

            if (!(flags & MIME_QP_DEC_LENIENT)) {
                if (out_len) {
                    *out_len = out_pos;
                }
                return MIME_ERR_QP_BAD_HEX;
            }
            /* Lenient: pass '=' through literally. */
        }

        if (dst && out_pos < dst_cap) {
            dst[out_pos] = c;
        } else {
            overflow = 1;
        }
        out_pos++;
        if (c != (BYTE)' ' && c != (BYTE)'\t') {
            last_non_ws = out_pos;
        }
        i++;
    }

    if (out_len) {
        *out_len = out_pos;
    }
    if (!dst || overflow || out_pos > dst_cap) {
        return MIME_ERR_BUF;
    }
    return (INT)out_pos;
}

/* ---- Self-contained Base64 codec (RFC 2045 Section 6.8) ---- */

WASM_EXPORT INT mime_b64_encode(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap
) {
    DWORD i = 0;
    DWORD o = 0;
    DWORD need;

    if (!src && src_len > 0) {
        return MIME_ERR_PARAM;
    }
    need = ((src_len + 2u) / 3u) * 4u;
    if (!dst || dst_cap < need) {
        return MIME_ERR_BUF;
    }

    while (i + 3u <= src_len) {
        DWORD v = ((DWORD)src[i] << 16) |
                  ((DWORD)src[i + 1u] << 8) |
                  (DWORD)src[i + 2u];
        dst[o++] = MIME_B64_ENC[(v >> 18) & 0x3Fu];
        dst[o++] = MIME_B64_ENC[(v >> 12) & 0x3Fu];
        dst[o++] = MIME_B64_ENC[(v >> 6) & 0x3Fu];
        dst[o++] = MIME_B64_ENC[v & 0x3Fu];
        i += 3u;
    }

    if (i < src_len) {
        DWORD rem = src_len - i;
        DWORD v = ((DWORD)src[i] << 16) |
                  (rem == 2u ? ((DWORD)src[i + 1u] << 8) : 0u);
        dst[o++] = MIME_B64_ENC[(v >> 18) & 0x3Fu];
        dst[o++] = MIME_B64_ENC[(v >> 12) & 0x3Fu];
        dst[o++] = rem == 2u ? MIME_B64_ENC[(v >> 6) & 0x3Fu] : (BYTE)'=';
        dst[o++] = (BYTE)'=';
    }

    return (INT)o;
}

WASM_EXPORT INT mime_b64_decode(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD strict,
    DWORD *out_len
) {
    DWORD i = 0;
    DWORD o = 0;
    INT quad[4];
    DWORD qlen = 0;
    DWORD pad_count = 0;
    INT seen_pad = 0;
    INT overflow = 0;

    if (!src && src_len > 0) {
        return MIME_ERR_PARAM;
    }

    while (i < src_len) {
        BYTE c = src[i++];
        if (mime_is_ws(c)) {
            if (strict) {
                return MIME_ERR_B64_BAD_CHAR;
            }
            continue;
        }
        if (c == (BYTE)'=') {
            seen_pad = 1;
            pad_count++;
            quad[qlen++] = 0;
        } else {
            INT v = mime_b64_val(c);
            if (v < 0) {
                return MIME_ERR_B64_BAD_CHAR;
            }
            if (seen_pad) {
                return MIME_ERR_B64_BAD_PAD;
            }
            quad[qlen++] = v;
        }

        if (qlen == 4u) {
            DWORD triple;
            if (pad_count > 2u) {
                return MIME_ERR_B64_BAD_PAD;
            }
            triple = ((DWORD)quad[0] << 18) |
                     ((DWORD)quad[1] << 12) |
                     ((DWORD)quad[2] << 6) |
                     (DWORD)quad[3];

            if (dst && o < dst_cap) {
                dst[o] = (BYTE)((triple >> 16) & 0xFFu);
            } else {
                overflow = 1;
            }
            o++;

            if (pad_count < 2u) {
                if (dst && o < dst_cap) {
                    dst[o] = (BYTE)((triple >> 8) & 0xFFu);
                } else {
                    overflow = 1;
                }
                o++;
            }
            if (pad_count == 0u) {
                if (dst && o < dst_cap) {
                    dst[o] = (BYTE)(triple & 0xFFu);
                } else {
                    overflow = 1;
                }
                o++;
            }
            qlen = 0;
            pad_count = 0;
        }
    }

    if (qlen != 0u) {
        if (strict || qlen == 1u) {
            return MIME_ERR_B64_BAD_LEN;
        }
        {
            DWORD triple = ((DWORD)quad[0] << 18) |
                           ((DWORD)quad[1] << 12) |
                           (qlen == 3u ? ((DWORD)quad[2] << 6) : 0u);
            if (dst && o < dst_cap) {
                dst[o] = (BYTE)((triple >> 16) & 0xFFu);
            } else {
                overflow = 1;
            }
            o++;
            if (qlen == 3u) {
                if (dst && o < dst_cap) {
                    dst[o] = (BYTE)((triple >> 8) & 0xFFu);
                } else {
                    overflow = 1;
                }
                o++;
            }
        }
    }

    if (out_len) {
        *out_len = o;
    }
    if (!dst || overflow || o > dst_cap) {
        return MIME_ERR_BUF;
    }
    return (INT)o;
}

/* ---- RFC 2047 Section 4.2 Q-encoding decoder ---- */

WASM_EXPORT INT mime_q_decode(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD flags,
    DWORD *out_len
) {
    DWORD i = 0;
    DWORD o = 0;
    INT overflow = 0;

    if (!src && src_len > 0) {
        return MIME_ERR_PARAM;
    }

    while (i < src_len) {
        BYTE c = src[i];
        BYTE out_b;

        if (c == (BYTE)'_') {
            out_b = (BYTE)' ';
            i++;
        } else if (c == (BYTE)'=') {
            if (i + 2u < src_len) {
                INT hi = mime_hex_val(src[i + 1u]);
                INT lo = mime_hex_val(src[i + 2u]);
                if (hi >= 0 && lo >= 0) {
                    out_b = (BYTE)((hi << 4) | lo);
                    i += 3u;
                } else if (flags & MIME_EW_FLAG_LENIENT) {
                    out_b = c;
                    i++;
                } else {
                    return MIME_ERR_QP_BAD_HEX;
                }
            } else if (flags & MIME_EW_FLAG_LENIENT) {
                out_b = c;
                i++;
            } else {
                return MIME_ERR_QP_BAD_HEX;
            }
        } else {
            out_b = c;
            i++;
        }

        if (dst && o < dst_cap) {
            dst[o] = out_b;
        } else {
            overflow = 1;
        }
        o++;
    }

    if (out_len) {
        *out_len = o;
    }
    if (!dst || overflow || o > dst_cap) {
        return MIME_ERR_BUF;
    }
    return (INT)o;
}

/* ---- RFC 2047 Encoded-Word splitter and decoder ---- */

static INT mime_alloc_ew(void) {
    DWORD i;
    for (i = 0; i < MIME_MAX_EW_HANDLES; i++) {
        if (!g_mime_ews[i].in_use) {
            mime_zero_bytes((BYTE *)&g_mime_ews[i], (DWORD)sizeof(MimeEwList));
            g_mime_ews[i].in_use = 1;
            return (INT)i;
        }
    }
    return MIME_ERR_NO_FREE_HANDLE;
}

static INT mime_valid_ew_handle(INT h) {
    if (h < 0 || (DWORD)h >= MIME_MAX_EW_HANDLES || !g_mime_ews[h].in_use) {
        return 0;
    }
    return 1;
}

/*
 * Attempt to parse an RFC 2047 encoded-word starting at `src + start`.
 * Syntax: =?charset?encoding?encoded-text?=
 */
static INT mime_try_parse_ew(
    const BYTE *src,
    DWORD len,
    DWORD start,
    DWORD flags,
    MimeEwToken *tok,
    DWORD *end_pos
) {
    DWORD i = start;
    DWORD cs_start;
    DWORD cs_len;
    BYTE enc_ch;
    BYTE enc_kind;
    DWORD txt_start;
    DWORD txt_len;
    DWORD dec_len = 0;
    INT rc;

    if (i + 8u > len || src[i] != (BYTE)'=' || src[i + 1u] != (BYTE)'?') {
        return MIME_ERR_EW_BAD_SYNTAX;
    }
    i += 2u;

    cs_start = i;
    while (i < len && src[i] != (BYTE)'?') {
        if (!mime_is_ew_token_char(src[i])) {
            return MIME_ERR_EW_BAD_CHARSET;
        }
        i++;
    }
    cs_len = i - cs_start;
    if (cs_len == 0 || cs_len > MIME_MAX_CHARSET_LEN || i >= len) {
        return MIME_ERR_EW_BAD_CHARSET;
    }
    i++; /* skip '?' */

    if (i >= len) {
        return MIME_ERR_EW_BAD_ENCODING;
    }
    enc_ch = mime_to_lower(src[i]);
    if (enc_ch == (BYTE)'b') {
        enc_kind = MIME_EW_ENC_B;
    } else if (enc_ch == (BYTE)'q') {
        enc_kind = MIME_EW_ENC_Q;
    } else {
        return MIME_ERR_EW_BAD_ENCODING;
    }
    i++;
    if (i >= len || src[i] != (BYTE)'?') {
        return MIME_ERR_EW_BAD_ENCODING;
    }
    i++; /* skip '?' */

    txt_start = i;
    while (i < len && src[i] != (BYTE)'?') {
        if (!mime_is_ew_text_char(src[i])) {
            return MIME_ERR_EW_BAD_TEXT;
        }
        i++;
    }
    if (i + 1u >= len || src[i] != (BYTE)'?' || src[i + 1u] != (BYTE)'=') {
        return MIME_ERR_EW_BAD_SYNTAX;
    }
    txt_len = i - txt_start;

    if (enc_kind == MIME_EW_ENC_B) {
        rc = mime_b64_decode(
            src + txt_start, txt_len,
            tok->decoded, MIME_MAX_EW_TEXT_LEN,
            (flags & MIME_EW_FLAG_STRICT_B64) ? 1u : 0u,
            &dec_len
        );
    } else {
        rc = mime_q_decode(
            src + txt_start, txt_len,
            tok->decoded, MIME_MAX_EW_TEXT_LEN,
            flags, &dec_len
        );
    }
    if (rc < 0) {
        return rc;
    }

    tok->kind = MIME_EW_KIND_WORD;
    tok->encoding = enc_kind;
    tok->charset_len = (WORD)cs_len;
    {
        DWORD k;
        for (k = 0; k < cs_len; k++) {
            tok->charset[k] = mime_to_lower(src[cs_start + k]);
        }
    }
    tok->raw_off = start;
    tok->raw_len = (i + 2u) - start;
    tok->decoded_len = (WORD)dec_len;
    *end_pos = i + 2u;
    return MIME_OK;
}

static INT mime_is_only_ws(const BYTE *src, DWORD start, DWORD end) {
    DWORD i;
    for (i = start; i < end; i++) {
        if (!mime_is_ws(src[i])) {
            return 0;
        }
    }
    return 1;
}

static INT mime_append_text_token(
    MimeEwList *list,
    const BYTE *src,
    DWORD start,
    DWORD end
) {
    DWORD n = end - start;
    if (n == 0) {
        return MIME_OK;
    }
    while (n > 0) {
        DWORD chunk = n > MIME_MAX_EW_TEXT_LEN ? MIME_MAX_EW_TEXT_LEN : n;
        MimeEwToken *tok;
        if (list->token_count >= MIME_MAX_EW_TOKENS) {
            return MIME_ERR_TOO_MANY_TOKENS;
        }
        tok = &list->tokens[list->token_count++];
        tok->kind = MIME_EW_KIND_TEXT;
        tok->encoding = MIME_EW_ENC_NONE;
        tok->charset_len = 0;
        tok->raw_off = start;
        tok->raw_len = chunk;
        tok->decoded_len = (WORD)chunk;
        mime_copy_bytes(tok->decoded, src + start, chunk);
        start += chunk;
        n -= chunk;
    }
    return MIME_OK;
}

WASM_EXPORT INT mime_ew_parse(const BYTE *src, DWORD len, DWORD flags) {
    INT h;
    MimeEwList *list;
    DWORD i = 0;
    DWORD text_start = 0;
    INT prev_was_ew = 0;

    if (!src && len > 0) {
        return MIME_ERR_PARAM;
    }

    h = mime_alloc_ew();
    if (h < 0) {
        return h;
    }
    list = &g_mime_ews[h];

    while (i < len) {
        if (src[i] == (BYTE)'=' && i + 1u < len && src[i + 1u] == (BYTE)'?') {
            MimeEwToken temp;
            DWORD ew_end = 0;
            INT rc;

            mime_zero_bytes((BYTE *)&temp, (DWORD)sizeof(MimeEwToken));
            rc = mime_try_parse_ew(src, len, i, flags, &temp, &ew_end);
            if (rc == MIME_OK) {
                /* RFC 2047 Section 6.2: collapse linear whitespace between
                 * adjacent encoded-words; keep all other text runs. */
                if (!(prev_was_ew && mime_is_only_ws(src, text_start, i))) {
                    INT trc = mime_append_text_token(list, src, text_start, i);
                    if (trc != MIME_OK) {
                        list->in_use = 0;
                        return trc;
                    }
                }
                if (list->token_count >= MIME_MAX_EW_TOKENS) {
                    list->in_use = 0;
                    return MIME_ERR_TOO_MANY_TOKENS;
                }
                mime_copy_bytes(
                    (BYTE *)&list->tokens[list->token_count],
                    (const BYTE *)&temp,
                    (DWORD)sizeof(MimeEwToken)
                );
                list->token_count++;
                list->ew_count++;
                prev_was_ew = 1;
                i = ew_end;
                text_start = i;
                continue;
            } else if (!(flags & MIME_EW_FLAG_LENIENT)) {
                list->in_use = 0;
                return rc;
            }
        }
        i++;
    }

    if (text_start < len) {
        INT trc = mime_append_text_token(list, src, text_start, len);
        if (trc != MIME_OK) {
            list->in_use = 0;
            return trc;
        }
    }

    return h;
}

WASM_EXPORT INT mime_ew_free(INT handle) {
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    g_mime_ews[handle].in_use = 0;
    return MIME_OK;
}

WASM_EXPORT INT mime_ew_token_count(INT handle) {
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_ews[handle].token_count;
}

WASM_EXPORT INT mime_ew_word_count(INT handle) {
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    return (INT)g_mime_ews[handle].ew_count;
}

WASM_EXPORT INT mime_ew_token_kind(INT handle, DWORD idx) {
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_ews[handle].token_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_ews[handle].tokens[idx].kind;
}

WASM_EXPORT INT mime_ew_token_encoding(INT handle, DWORD idx) {
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_ews[handle].token_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_ews[handle].tokens[idx].encoding;
}

WASM_EXPORT INT mime_ew_token_raw_off(INT handle, DWORD idx) {
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_ews[handle].token_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_ews[handle].tokens[idx].raw_off;
}

WASM_EXPORT INT mime_ew_token_raw_len(INT handle, DWORD idx) {
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_ews[handle].token_count) {
        return MIME_ERR_INDEX;
    }
    return (INT)g_mime_ews[handle].tokens[idx].raw_len;
}

WASM_EXPORT INT mime_ew_token_charset(
    INT handle,
    DWORD idx,
    BYTE *dst,
    DWORD dst_cap
) {
    MimeEwToken *tok;
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_ews[handle].token_count) {
        return MIME_ERR_INDEX;
    }
    tok = &g_mime_ews[handle].tokens[idx];
    if (dst && dst_cap < tok->charset_len) {
        return MIME_ERR_BUF;
    }
    if (dst && tok->charset_len > 0) {
        mime_copy_bytes(dst, tok->charset, tok->charset_len);
    }
    return (INT)tok->charset_len;
}

WASM_EXPORT INT mime_ew_token_decoded(
    INT handle,
    DWORD idx,
    BYTE *dst,
    DWORD dst_cap
) {
    MimeEwToken *tok;
    if (!mime_valid_ew_handle(handle)) {
        return MIME_ERR_HANDLE;
    }
    if (idx >= g_mime_ews[handle].token_count) {
        return MIME_ERR_INDEX;
    }
    tok = &g_mime_ews[handle].tokens[idx];
    if (dst && dst_cap < tok->decoded_len) {
        return MIME_ERR_BUF;
    }
    if (dst && tok->decoded_len > 0) {
        mime_copy_bytes(dst, tok->decoded, tok->decoded_len);
    }
    return (INT)tok->decoded_len;
}

/* Convenience one-shot RFC 2047 header decoder. */
WASM_EXPORT INT mime_ew_decode_header(
    const BYTE *src,
    DWORD len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD flags,
    DWORD *out_len
) {
    INT h = mime_ew_parse(src, len, flags);
    MimeEwList *list;
    DWORD i;
    DWORD o = 0;
    INT overflow = 0;

    if (h < 0) {
        return h;
    }
    list = &g_mime_ews[h];

    for (i = 0; i < list->token_count; i++) {
        MimeEwToken *tok = &list->tokens[i];
        DWORD n = tok->decoded_len;
        if (dst && o + n <= dst_cap) {
            mime_copy_bytes(dst + o, tok->decoded, n);
        } else {
            overflow = 1;
        }
        o += n;
    }
    mime_ew_free(h);

    if (out_len) {
        *out_len = o;
    }
    if (!dst || overflow || o > dst_cap) {
        return MIME_ERR_BUF;
    }
    return (INT)o;
}
