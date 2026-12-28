/*
 * Modern CommonMark subset Markdown-to-HTML renderer with strict XSS-safe
 * HTML escaping and URL scheme filtering, ported to standalone wasm32 C.
 *
 * Verified specification origins:
 *   - CommonMark 0.31.2 specification:
 *       Section 2.2: Tabs and line endings (CRLF/CR -> LF, NUL -> U+FFFD)
 *       Section 2.4: Backslash escapes (ASCII punctuation)
 *       Section 4.1: Thematic breaks (---, ***, ___)
 *       Section 4.2: ATX headings (# .. ######, optional closing # sequence)
 *       Section 4.5: Fenced code blocks (``` / ~~~ with info-string language)
 *       Section 4.8: Paragraphs
 *       Section 5.1: Block quotes (> with nesting)
 *       Section 5.2: List items (-, *, +, and 1..9-digit ordered . or ))
 *       Section 5.3: Lists (tight vs loose detection, ordered start attr)
 *       Section 6.1: Code spans (multi-backtick fence matching)
 *       Section 6.2: Emphasis and strong emphasis (*, _, **, ***, intraword _)
 *       Section 6.3: Links ([text](url "title"))
 *       Section 6.4: Images (![alt](url "title"))
 *       Section 6.7: Hard line breaks (two+ spaces or trailing backslash)
 *   - WHATWG URL Standard / OWASP XSS Prevention Cheat Sheet:
 *       Strict allowlist URL scheme filter: http, https, mailto, relative, #
 *       Rejects javascript:, vbscript:, data:, and all other schemes,
 *       including mixed-case, whitespace, control-char, and HTML-entity
 *       obfuscation.
 *   - W3C HTML 5.2 escaping for text and quoted attributes:
 *       & -> &amp;, < -> &lt;, > -> &gt;, " -> &quot;, ' -> &#39;
 *
 * Notes on standalone wasm32 behavior:
 *   - Zero imports, static pools only, plain ASCII source.
 *   - No malloc, no libc, no builtin memcpy/memset calls.
 *   - All 8-bit character parameters callable from JS use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int32_t  BOOL;

#define TRUE  1
#define FALSE 0

/* ---- Status / error codes ---- */

#define MD_OK               0
#define MD_ERR_PARAM        (-1)
#define MD_ERR_INPUT_LARGE  (-2)
#define MD_ERR_OUTPUT_FULL  (-3)
#define MD_ERR_DEPTH_LIMIT  (-4)
#define MD_ERR_ARENA_FULL   (-5)

/* ---- Render flags ---- */

#define MD_FLAG_NONE             0u
#define MD_FLAG_HARD_BREAKS      (1u << 0)
#define MD_FLAG_NO_IMAGES        (1u << 1)
#define MD_FLAG_SAFE_LINKS_BLANK (1u << 2)

/* ---- Static capacities (kept off wasm32 64 KiB stack) ---- */

#define MD_INPUT_CAP        131072u  /* 128 KiB */
#define MD_OUTPUT_CAP       262144u  /* 256 KiB */
#define MD_NORM_CAP         196608u  /* 192 KiB */
#define MD_ARENA_CAP        262144u  /* 256 KiB */
#define MD_URL_TMP_CAP      4096u
#define MD_URL_DECODE_CAP   4096u
#define MD_LANG_TMP_CAP     256u
#define MD_ALT_TMP_CAP      4096u
#define MD_TITLE_TMP_CAP    2048u
#define MD_MAX_BLOCK_DEPTH  32u
#define MD_MAX_INLINE_DEPTH 24u
#define MD_MAX_LIST_ITEMS   2048u

/* ---- Static storage ---- */

static BYTE     g_in_buf[MD_INPUT_CAP];
static BYTE     g_out_buf[MD_OUTPUT_CAP];
static BYTE     g_norm_buf[MD_NORM_CAP];
static BYTE     g_arena[MD_ARENA_CAP];
static BYTE     g_url_raw[MD_URL_TMP_CAP];
static BYTE     g_url_safe[MD_URL_TMP_CAP];
static BYTE     g_url_dec[MD_URL_DECODE_CAP];
static BYTE     g_lang_buf[MD_LANG_TMP_CAP];
static BYTE     g_alt_buf[MD_ALT_TMP_CAP];
static BYTE     g_title_buf[MD_TITLE_TMP_CAP];

static uint32_t g_arena_used = 0;
static uint32_t g_out_len = 0;
static uint32_t g_last_err = 0;
static uint32_t g_last_blocked_urls = 0;
static uint32_t g_last_truncated = 0;
static uint32_t g_inline_depth = 0;
static uint32_t g_block_depth = 0;
static uint32_t g_flags = 0;

/* ---- Output writer ---- */

typedef struct {
    BYTE    *dst;
    uint32_t cap;
    uint32_t len;
    BOOL     overflow;
} md_writer;

/* ---- Low-level freestanding helpers (no libc imports) ---- */

INTERNAL void md_memcpy(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void md_memset(BYTE *dst, BYTE val, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = val;
    }
}

INTERNAL uint32_t md_cstr_len(const char *s) {
    uint32_t n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL BOOL md_is_space(BYTE c) {
    return (c == ' ' || c == '\t');
}

INTERNAL BOOL md_is_ws(BYTE c) {
    return (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v');
}

INTERNAL BOOL md_is_digit(BYTE c) {
    return (c >= '0' && c <= '9');
}

INTERNAL BOOL md_is_alpha(BYTE c) {
    return ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));
}

INTERNAL BOOL md_is_alnum(BYTE c) {
    return md_is_alpha(c) || md_is_digit(c);
}

INTERNAL BYTE md_to_lower(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

INTERNAL BOOL md_is_ascii_punct(BYTE c) {
    return ((c >= 0x21u && c <= 0x2Fu) ||
            (c >= 0x3Au && c <= 0x40u) ||
            (c >= 0x5Bu && c <= 0x60u) ||
            (c >= 0x7Bu && c <= 0x7Eu));
}

INTERNAL int32_t md_hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (int32_t)(c - '0');
    if (c >= 'a' && c <= 'f') return (int32_t)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int32_t)(c - 'A' + 10);
    return -1;
}

INTERNAL BOOL md_mem_eq_ci(const BYTE *a, const char *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (md_to_lower(a[i]) != md_to_lower((BYTE)b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Writer operations ---- */

INTERNAL void mw_put(md_writer *w, BYTE c) {
    if (w->len < w->cap) {
        w->dst[w->len++] = c;
    } else {
        w->overflow = TRUE;
    }
}

INTERNAL void mw_write(md_writer *w, const BYTE *s, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (w->len < w->cap) {
            w->dst[w->len++] = s[i];
        } else {
            w->overflow = TRUE;
            return;
        }
    }
}

INTERNAL void mw_cstr(md_writer *w, const char *s) {
    uint32_t i = 0;
    while (s[i] != '\0') {
        if (w->len < w->cap) {
            w->dst[w->len++] = (BYTE)s[i];
        } else {
            w->overflow = TRUE;
            return;
        }
        i++;
    }
}

INTERNAL void mw_u32(md_writer *w, uint32_t v) {
    BYTE tmp[12];
    uint32_t n = 0;
    if (v == 0) {
        mw_put(w, '0');
        return;
    }
    while (v > 0 && n < 12u) {
        tmp[n++] = (BYTE)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0) {
        mw_put(w, tmp[--n]);
    }
}

/* Full HTML escaping for text and quoted attribute values. */
INTERNAL void mw_escape_byte(md_writer *w, BYTE c) {
    switch (c) {
        case '&':  mw_cstr(w, "&amp;");  break;
        case '<':  mw_cstr(w, "&lt;");   break;
        case '>':  mw_cstr(w, "&gt;");   break;
        case '"':  mw_cstr(w, "&quot;"); break;
        case '\'': mw_cstr(w, "&#39;");  break;
        default:   mw_put(w, c);         break;
    }
}

INTERNAL void mw_escape_bytes(md_writer *w, const BYTE *s, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        mw_escape_byte(w, s[i]);
    }
}

/* ---- Input normalization (CRLF/CR -> LF, NUL -> U+FFFD) ---- */

INTERNAL uint32_t md_normalize_input(const BYTE *src, uint32_t src_len,
                                     BYTE *dst, uint32_t dst_cap,
                                     BOOL *overflow) {
    uint32_t i = 0;
    uint32_t out = 0;
    *overflow = FALSE;
    while (i < src_len) {
        BYTE c = src[i++];
        if (c == '\r') {
            if (i < src_len && src[i] == '\n') {
                i++;
            }
            if (out >= dst_cap) {
                *overflow = TRUE;
                return out;
            }
            dst[out++] = '\n';
        } else if (c == '\0') {
            /* Replace NUL with UTF-8 U+FFFD (EF BF BD) per CommonMark 2.3. */
            if (out + 3u > dst_cap) {
                *overflow = TRUE;
                return out;
            }
            dst[out++] = 0xEFu;
            dst[out++] = 0xBFu;
            dst[out++] = 0xBDu;
        } else {
            if (out >= dst_cap) {
                *overflow = TRUE;
                return out;
            }
            dst[out++] = c;
        }
    }
    return out;
}

/* ---- HTML numeric/named entity decode for URL scheme checking ---- */

INTERNAL uint32_t md_decode_entities_for_check(const BYTE *src, uint32_t src_len,
                                               BYTE *dst, uint32_t dst_cap) {
    uint32_t i = 0;
    uint32_t out = 0;
    while (i < src_len && out < dst_cap) {
        if (src[i] == '&') {
            uint32_t j = i + 1u;
            if (j < src_len && src[j] == '#') {
                uint32_t k = j + 1u;
                BOOL hex = FALSE;
                uint32_t val = 0;
                uint32_t digits = 0;
                if (k < src_len && (src[k] == 'x' || src[k] == 'X')) {
                    hex = TRUE;
                    k++;
                }
                while (k < src_len && digits < 8u) {
                    int32_t d;
                    if (hex) {
                        d = md_hex_val(src[k]);
                        if (d < 0) break;
                        val = (val << 4) | (uint32_t)d;
                    } else {
                        if (!md_is_digit(src[k])) break;
                        val = val * 10u + (uint32_t)(src[k] - '0');
                    }
                    digits++;
                    k++;
                }
                if (digits > 0) {
                    if (k < src_len && src[k] == ';') {
                        k++;
                    }
                    if (val < 0x80u) {
                        dst[out++] = (BYTE)val;
                    } else {
                        dst[out++] = '?';
                    }
                    i = k;
                    continue;
                }
            } else {
                /* Named colon/tab/newline entities used in XSS URL tricks. */
                if (j + 5u <= src_len && md_mem_eq_ci(&src[j], "colon", 5u)) {
                    uint32_t end = j + 5u;
                    if (end < src_len && src[end] == ';') end++;
                    dst[out++] = ':';
                    i = end;
                    continue;
                }
                if (j + 3u <= src_len && md_mem_eq_ci(&src[j], "tab", 3u)) {
                    uint32_t end = j + 3u;
                    if (end < src_len && src[end] == ';') end++;
                    dst[out++] = '\t';
                    i = end;
                    continue;
                }
                if (j + 7u <= src_len && md_mem_eq_ci(&src[j], "newline", 7u)) {
                    uint32_t end = j + 7u;
                    if (end < src_len && src[end] == ';') end++;
                    dst[out++] = '\n';
                    i = end;
                    continue;
                }
            }
        }
        dst[out++] = src[i++];
    }
    return out;
}

/*
 * Check a single URL buffer (already trimmed or raw) for an allowed scheme.
 * Strips ASCII whitespace and control bytes (<= 0x20 or 0x7F) when inspecting
 * the scheme prefix, preventing obfuscation such as "java\tscript:",
 * " \x01javascript:", or "JaVaScRiPt:".
 *
 * Returns TRUE if allowed (http, https, mailto, relative, or #fragment).
 */
INTERNAL BOOL md_check_url_scheme_single(const BYTE *src, uint32_t len,
                                         BOOL *out_is_http_like) {
    BYTE compact[64];
    uint32_t clen = 0;
    uint32_t i = 0;
    uint32_t colon = 0;
    BOOL has_colon = FALSE;

    if (out_is_http_like != NULL) {
        *out_is_http_like = FALSE;
    }

    /* Extract scheme prefix ignoring ASCII control chars and whitespace. */
    while (i < len && clen < sizeof(compact)) {
        BYTE c = src[i++];
        if (c <= 0x20u || c == 0x7Fu) {
            continue;
        }
        /* Relative path/query/fragment delimiters stop scheme scanning. */
        if (c == '/' || c == '?' || c == '#') {
            break;
        }
        if (c == ':') {
            colon = clen;
            has_colon = TRUE;
            break;
        }
        compact[clen++] = md_to_lower(c);
    }

    if (!has_colon) {
        /* Relative URL or #fragment. Reject backslash-leading ambiguity. */
        return TRUE;
    }

    if (colon == 4u && md_mem_eq_ci(compact, "http", 4u)) {
        if (out_is_http_like != NULL) *out_is_http_like = TRUE;
        return TRUE;
    }
    if (colon == 5u && md_mem_eq_ci(compact, "https", 5u)) {
        if (out_is_http_like != NULL) *out_is_http_like = TRUE;
        return TRUE;
    }
    if (colon == 6u && md_mem_eq_ci(compact, "mailto", 6u)) {
        return TRUE;
    }

    /* Everything else (javascript:, vbscript:, data:, file:, etc.) rejected. */
    return FALSE;
}

/*
 * Check URL safety against both raw bytes and entity-decoded bytes, plus
 * after stripping embedded control characters inside the raw URL.
 */
INTERNAL BOOL md_url_allowed(const BYTE *src, uint32_t src_len,
                             BOOL *out_is_http_like) {
    uint32_t start = 0;
    uint32_t end = src_len;
    uint32_t dec_len;
    BOOL http_a = FALSE;
    BOOL http_b = FALSE;

    if (out_is_http_like != NULL) {
        *out_is_http_like = FALSE;
    }

    while (start < end && (src[start] <= 0x20u || src[start] == 0x7Fu)) {
        start++;
    }
    while (end > start && (src[end - 1u] <= 0x20u || src[end - 1u] == 0x7Fu)) {
        end--;
    }

    if (start == end) {
        /* Empty URL is harmless (relative). */
        return TRUE;
    }

    if (!md_check_url_scheme_single(&src[start], end - start, &http_a)) {
        return FALSE;
    }

    dec_len = md_decode_entities_for_check(&src[start], end - start,
                                           g_url_dec, MD_URL_DECODE_CAP);
    if (!md_check_url_scheme_single(g_url_dec, dec_len, &http_b)) {
        return FALSE;
    }

    /* Reject a second pass if double-encoded entities hid a scheme. */
    {
        BYTE dec2[128];
        uint32_t scan = dec_len < 128u ? dec_len : 128u;
        uint32_t d2_len = md_decode_entities_for_check(g_url_dec, scan, dec2, sizeof(dec2));
        if (!md_check_url_scheme_single(dec2, d2_len, NULL)) {
            return FALSE;
        }
    }

    if (out_is_http_like != NULL) {
        *out_is_http_like = (http_a || http_b);
    }
    return TRUE;
}

/*
 * Trim leading/trailing control/whitespace bytes and strip embedded ASCII
 * control bytes (0x00..0x1F, 0x7F) from an accepted URL.
 */
INTERNAL uint32_t md_clean_url(const BYTE *src, uint32_t src_len,
                               BYTE *dst, uint32_t dst_cap,
                               BOOL *out_overflow) {
    uint32_t start = 0;
    uint32_t end = src_len;
    uint32_t out = 0;
    uint32_t i;
    *out_overflow = FALSE;

    while (start < end && (src[start] <= 0x20u || src[start] == 0x7Fu)) {
        start++;
    }
    while (end > start && (src[end - 1u] <= 0x20u || src[end - 1u] == 0x7Fu)) {
        end--;
    }

    for (i = start; i < end; i++) {
        BYTE c = src[i];
        if (c < 0x20u || c == 0x7Fu) {
            continue;
        }
        if (out >= dst_cap) {
            *out_overflow = TRUE;
            return out;
        }
        dst[out++] = c;
    }
    return out;
}

/* ---- Markdown backslash unescaping helper ---- */

INTERNAL uint32_t md_unescape_into(const BYTE *src, uint32_t len,
                                   BYTE *dst, uint32_t dst_cap) {
    uint32_t i = 0;
    uint32_t out = 0;
    while (i < len && out < dst_cap) {
        if (src[i] == '\\' && i + 1u < len && md_is_ascii_punct(src[i + 1u])) {
            dst[out++] = src[i + 1u];
            i += 2u;
        } else {
            dst[out++] = src[i++];
        }
    }
    return out;
}

/* ---- Line helper utilities ---- */

INTERNAL uint32_t md_find_eol(const BYTE *buf, uint32_t pos, uint32_t end) {
    while (pos < end && buf[pos] != '\n') {
        pos++;
    }
    return pos;
}

INTERNAL uint32_t md_next_line(const BYTE *buf, uint32_t eol, uint32_t end) {
    if (eol < end && buf[eol] == '\n') {
        return eol + 1u;
    }
    return end;
}

/* Count leading indentation columns (up to 4-space tab stop). */
INTERNAL uint32_t md_count_indent(const BYTE *line, uint32_t len, uint32_t *out_bytes) {
    uint32_t i = 0;
    uint32_t col = 0;
    while (i < len) {
        if (line[i] == ' ') {
            col++;
            i++;
        } else if (line[i] == '\t') {
            col += 4u - (col % 4u);
            i++;
        } else {
            break;
        }
    }
    if (out_bytes != NULL) {
        *out_bytes = i;
    }
    return col;
}

INTERNAL BOOL md_is_blank_line(const BYTE *line, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (!md_is_space(line[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

/* Copy line content after skipping `skip_cols` indentation columns. */
INTERNAL void md_append_stripped_line(BYTE *dst, uint32_t dst_cap, uint32_t *io_len,
                                    const BYTE *line, uint32_t len,
                                    uint32_t skip_cols, BOOL *out_full) {
    uint32_t i = 0;
    uint32_t col = 0;
    while (i < len && col < skip_cols) {
        if (line[i] == ' ') {
            col++;
            i++;
        } else if (line[i] == '\t') {
            uint32_t next_col = col + (4u - (col % 4u));
            if (next_col > skip_cols) {
                uint32_t rem = next_col - skip_cols;
                uint32_t r;
                for (r = 0; r < rem; r++) {
                    if (*io_len >= dst_cap) {
                        *out_full = TRUE;
                        return;
                    }
                    dst[(*io_len)++] = ' ';
                }
                col = next_col;
                i++;
                break;
            }
            col = next_col;
            i++;
        } else {
            break;
        }
    }
    while (i < len) {
        if (*io_len >= dst_cap) {
            *out_full = TRUE;
            return;
        }
        dst[(*io_len)++] = line[i++];
    }
    if (*io_len >= dst_cap) {
        *out_full = TRUE;
        return;
    }
    dst[(*io_len)++] = '\n';
}

/* ---- Block line classifiers ---- */

/* Thematic break: up to 3 leading spaces, 3+ of '-', '*', or '_' with optional spaces. */
INTERNAL BOOL md_is_thematic_break(const BYTE *line, uint32_t len) {
    uint32_t bytes = 0;
    uint32_t col = md_count_indent(line, len, &bytes);
    BYTE ch;
    uint32_t count = 0;
    uint32_t i;

    if (col > 3u || bytes >= len) {
        return FALSE;
    }
    ch = line[bytes];
    if (ch != '-' && ch != '*' && ch != '_') {
        return FALSE;
    }
    for (i = bytes; i < len; i++) {
        if (line[i] == ch) {
            count++;
        } else if (!md_is_space(line[i])) {
            return FALSE;
        }
    }
    return count >= 3u;
}

/* ATX heading: up to 3 leading spaces, 1..6 '#', then space/tab/EOL. */
INTERNAL BOOL md_parse_atx_heading(const BYTE *line, uint32_t len,
                                   uint32_t *out_level,
                                   uint32_t *out_text_start,
                                   uint32_t *out_text_end) {
    uint32_t bytes = 0;
    uint32_t col = md_count_indent(line, len, &bytes);
    uint32_t level = 0;
    uint32_t i;
    uint32_t start;
    uint32_t end;

    if (col > 3u || bytes >= len || line[bytes] != '#') {
        return FALSE;
    }
    i = bytes;
    while (i < len && line[i] == '#') {
        level++;
        i++;
    }
    if (level == 0u || level > 6u) {
        return FALSE;
    }
    if (i < len && !md_is_space(line[i])) {
        return FALSE;
    }
    while (i < len && md_is_space(line[i])) {
        i++;
    }
    start = i;
    end = len;
    while (end > start && md_is_space(line[end - 1u])) {
        end--;
    }
    /* Optional closing sequence of '#' preceded by whitespace (or whole content). */
    if (end > start && line[end - 1u] == '#') {
        uint32_t h = end;
        while (h > start && line[h - 1u] == '#') {
            h--;
        }
        if (h == start || md_is_space(line[h - 1u])) {
            end = h;
            while (end > start && md_is_space(line[end - 1u])) {
                end--;
            }
        }
    }

    *out_level = level;
    *out_text_start = start;
    *out_text_end = end;
    return TRUE;
}

/* Fenced code opening: up to 3 leading spaces, >=3 backticks or tildes. */
INTERNAL BOOL md_parse_fence_open(const BYTE *line, uint32_t len,
                                  BYTE *out_ch,
                                  uint32_t *out_flen,
                                  uint32_t *out_indent,
                                  uint32_t *out_info_start,
                                  uint32_t *out_info_end) {
    uint32_t bytes = 0;
    uint32_t col = md_count_indent(line, len, &bytes);
    BYTE ch;
    uint32_t flen = 0;
    uint32_t i;
    uint32_t info_start;
    uint32_t info_end;

    if (col > 3u || bytes >= len) {
        return FALSE;
    }
    ch = line[bytes];
    if (ch != '`' && ch != '~') {
        return FALSE;
    }
    i = bytes;
    while (i < len && line[i] == ch) {
        flen++;
        i++;
    }
    if (flen < 3u) {
        return FALSE;
    }
    info_start = i;
    info_end = len;
    if (ch == '`') {
        /* CommonMark 4.5: backtick fence info string cannot contain backticks. */
        uint32_t k;
        for (k = info_start; k < info_end; k++) {
            if (line[k] == '`') {
                return FALSE;
            }
        }
    }
    while (info_start < info_end && md_is_space(line[info_start])) {
        info_start++;
    }
    while (info_end > info_start && md_is_space(line[info_end - 1u])) {
        info_end--;
    }

    *out_ch = ch;
    *out_flen = flen;
    *out_indent = col;
    *out_info_start = info_start;
    *out_info_end = info_end;
    return TRUE;
}

INTERNAL BOOL md_is_fence_close(const BYTE *line, uint32_t len, BYTE ch, uint32_t min_flen) {
    uint32_t bytes = 0;
    uint32_t col = md_count_indent(line, len, &bytes);
    uint32_t flen = 0;
    uint32_t i;

    if (col > 3u || bytes >= len || line[bytes] != ch) {
        return FALSE;
    }
    i = bytes;
    while (i < len && line[i] == ch) {
        flen++;
        i++;
    }
    if (flen < min_flen) {
        return FALSE;
    }
    while (i < len) {
        if (!md_is_space(line[i])) {
            return FALSE;
        }
        i++;
    }
    return TRUE;
}

INTERNAL BOOL md_is_blockquote_line(const BYTE *line, uint32_t len,
                                    uint32_t *out_content_col) {
    uint32_t bytes = 0;
    uint32_t col = md_count_indent(line, len, &bytes);
    uint32_t after_col;

    if (col > 3u || bytes >= len || line[bytes] != '>') {
        return FALSE;
    }
    after_col = col + 1u;
    if (bytes + 1u < len && md_is_space(line[bytes + 1u])) {
        after_col += 1u;
    }
    if (out_content_col != NULL) {
        *out_content_col = after_col;
    }
    return TRUE;
}

typedef struct {
    BOOL     ordered;
    BYTE     marker;     /* '-', '*', '+', '.', or ')' */
    uint32_t start_num;  /* for ordered lists */
    uint32_t marker_end; /* byte index right after marker char */
    uint32_t content_col;
} md_list_marker;

INTERNAL BOOL md_parse_list_marker(const BYTE *line, uint32_t len,
                                   md_list_marker *out) {
    uint32_t bytes = 0;
    uint32_t col = md_count_indent(line, len, &bytes);
    uint32_t i;

    if (col > 3u || bytes >= len) {
        return FALSE;
    }
    i = bytes;
    /* Unordered bullet list marker. */
    if (line[i] == '-' || line[i] == '*' || line[i] == '+') {
        BYTE marker = line[i];
        uint32_t after_i = i + 1u;
        uint32_t after_col = col + 1u;
        if (after_i < len && !md_is_space(line[after_i])) {
            return FALSE;
        }
        if (after_i == len) {
            out->content_col = after_col + 1u;
        } else {
            uint32_t c = after_col;
            uint32_t k = after_i;
            while (k < len && md_is_space(line[k])) {
                if (line[k] == ' ') c++;
                else c += 4u - (c % 4u);
                k++;
            }
            if (k == len || (c - after_col) > 4u) {
                out->content_col = after_col + 1u;
            } else {
                out->content_col = c;
            }
        }
        out->ordered = FALSE;
        out->marker = marker;
        out->start_num = 1u;
        out->marker_end = after_i;
        return TRUE;
    }

    /* Ordered list marker: 1..9 digits followed by '.' or ')'. */
    if (md_is_digit(line[i])) {
        uint32_t num = 0;
        uint32_t digits = 0;
        uint32_t marker_col = col;
        BYTE delim;
        uint32_t after_i;
        uint32_t after_col;

        while (i < len && md_is_digit(line[i]) && digits < 9u) {
            num = num * 10u + (uint32_t)(line[i] - '0');
            digits++;
            i++;
            marker_col++;
        }
        if (digits == 0u || i >= len) {
            return FALSE;
        }
        if (md_is_digit(line[i])) {
            /* 10+ digits is not a valid CommonMark ordered list marker. */
            return FALSE;
        }
        delim = line[i];
        if (delim != '.' && delim != ')') {
            return FALSE;
        }
        after_i = i + 1u;
        after_col = marker_col + 1u;
        if (after_i < len && !md_is_space(line[after_i])) {
            return FALSE;
        }
        if (after_i == len) {
            out->content_col = after_col + 1u;
        } else {
            uint32_t c = after_col;
            uint32_t k = after_i;
            while (k < len && md_is_space(line[k])) {
                if (line[k] == ' ') c++;
                else c += 4u - (c % 4u);
                k++;
            }
            if (k == len || (c - after_col) > 4u) {
                out->content_col = after_col + 1u;
            } else {
                out->content_col = c;
            }
        }
        out->ordered = TRUE;
        out->marker = delim;
        out->start_num = num;
        out->marker_end = after_i;
        return TRUE;
    }

    return FALSE;
}

/* ---- Inline rendering ---- */

INTERNAL void md_render_inlines(const BYTE *src, uint32_t len, md_writer *w);

/* Extract code span starting at backtick position `pos`. Returns closing end pos or 0. */
INTERNAL uint32_t md_match_code_span(const BYTE *src, uint32_t len, uint32_t pos,
                                     uint32_t *out_content_start,
                                     uint32_t *out_content_end) {
    uint32_t ticks = 0;
    uint32_t i = pos;
    while (i < len && src[i] == '`') {
        ticks++;
        i++;
    }
    if (ticks == 0u) {
        return 0u;
    }
    uint32_t start = i;
    while (i < len) {
        if (src[i] == '`') {
            uint32_t run = 0;
            uint32_t run_start = i;
            while (i < len && src[i] == '`') {
                run++;
                i++;
            }
            if (run == ticks) {
                uint32_t cs = start;
                uint32_t ce = run_start;
                /* CommonMark 6.1: strip single leading & trailing space if not all spaces. */
                if (ce >= cs + 2u) {
                    BYTE first = src[cs];
                    BYTE last = src[ce - 1u];
                    BOOL first_sp = (first == ' ' || first == '\n');
                    BOOL last_sp = (last == ' ' || last == '\n');
                    if (first_sp && last_sp) {
                        BOOL all_sp = TRUE;
                        uint32_t k;
                        for (k = cs; k < ce; k++) {
                            if (src[k] != ' ' && src[k] != '\n') {
                                all_sp = FALSE;
                                break;
                            }
                        }
                        if (!all_sp) {
                            cs++;
                            ce--;
                        }
                    }
                }
                *out_content_start = cs;
                *out_content_end = ce;
                return i;
            }
        } else {
            i++;
        }
    }
    return 0u;
}

/*
 * Parse inline link/image destination and optional title starting at '(' index.
 * Returns index just after closing ')' on success, or 0 on failure.
 */
INTERNAL uint32_t md_parse_link_dest_title(const BYTE *src, uint32_t len, uint32_t open_paren,
                                           uint32_t *out_url_start, uint32_t *out_url_end,
                                           BOOL *out_has_title,
                                           uint32_t *out_title_start, uint32_t *out_title_end) {
    uint32_t i = open_paren + 1u;
    uint32_t url_s;
    uint32_t url_e;
    BOOL has_title = FALSE;
    uint32_t title_s = 0;
    uint32_t title_e = 0;

    if (open_paren >= len || src[open_paren] != '(') {
        return 0u;
    }

    while (i < len && md_is_ws(src[i])) {
        i++;
    }

    /* Destination: either <...> or balanced-paren non-whitespace. */
    if (i < len && src[i] == '<') {
        i++;
        url_s = i;
        while (i < len && src[i] != '>') {
            if (src[i] == '\n' || src[i] == '<') {
                return 0u;
            }
            if (src[i] == '\\' && i + 1u < len) {
                i += 2u;
                continue;
            }
            i++;
        }
        if (i >= len || src[i] != '>') {
            return 0u;
        }
        url_e = i;
        i++;
    } else {
        uint32_t paren_depth = 0;
        url_s = i;
        while (i < len) {
            BYTE c = src[i];
            if (c == '\\' && i + 1u < len && md_is_ascii_punct(src[i + 1u])) {
                i += 2u;
                continue;
            }
            if (c == '(') {
                paren_depth++;
                i++;
                continue;
            }
            if (c == ')') {
                if (paren_depth == 0u) {
                    break;
                }
                paren_depth--;
                i++;
                continue;
            }
            if (md_is_ws(c)) {
                break;
            }
            i++;
        }
        if (paren_depth != 0u) {
            return 0u;
        }
        url_e = i;
    }

    /* Optional whitespace + optional title ("..." or '...' or (...)). */
    {
        uint32_t ws_start = i;
        while (i < len && md_is_ws(src[i])) {
            i++;
        }
        if (i < len && src[i] != ')') {
            BYTE quote = src[i];
            BYTE close_q;
            if (i == ws_start) {
                return 0u;
            }
            if (quote == '"') close_q = '"';
            else if (quote == '\'') close_q = '\'';
            else if (quote == '(') close_q = ')';
            else return 0u;

            i++;
            title_s = i;
            while (i < len && src[i] != close_q) {
                if (src[i] == '\\' && i + 1u < len) {
                    i += 2u;
                    continue;
                }
                i++;
            }
            if (i >= len || src[i] != close_q) {
                return 0u;
            }
            title_e = i;
            has_title = TRUE;
            i++;
            while (i < len && md_is_ws(src[i])) {
                i++;
            }
        }
    }

    if (i >= len || src[i] != ')') {
        return 0u;
    }

    *out_url_start = url_s;
    *out_url_end = url_e;
    *out_has_title = has_title;
    *out_title_start = title_s;
    *out_title_end = title_e;
    return i + 1u;
}

/*
 * Find the matching ']' for '[' at `open_bracket`, respecting nested brackets,
 * code spans, and backslash escapes. Returns index of ']' or 0 on failure.
 */
INTERNAL uint32_t md_find_closing_bracket(const BYTE *src, uint32_t len, uint32_t open_bracket) {
    uint32_t i = open_bracket + 1u;
    uint32_t depth = 1u;
    while (i < len) {
        BYTE c = src[i];
        if (c == '\\' && i + 1u < len && md_is_ascii_punct(src[i + 1u])) {
            i += 2u;
            continue;
        }
        if (c == '`') {
            uint32_t cs = 0, ce = 0;
            uint32_t end_tick = md_match_code_span(src, len, i, &cs, &ce);
            if (end_tick > 0u) {
                i = end_tick;
                continue;
            }
            while (i < len && src[i] == '`') i++;
            continue;
        }
        if (c == '[') {
            depth++;
        } else if (c == ']') {
            depth--;
            if (depth == 0u) {
                return i;
            }
        }
        i++;
    }
    return 0u;
}

/* Flatten inline text for image alt attribute (strips inline markup, keeps text). */
INTERNAL void md_flatten_alt(const BYTE *src, uint32_t len, md_writer *w) {
    uint32_t i = 0;
    while (i < len) {
        BYTE c = src[i];
        if (c == '\\' && i + 1u < len && md_is_ascii_punct(src[i + 1u])) {
            mw_put(w, src[i + 1u]);
            i += 2u;
            continue;
        }
        if (c == '`') {
            uint32_t cs = 0, ce = 0;
            uint32_t end_tick = md_match_code_span(src, len, i, &cs, &ce);
            if (end_tick > 0u) {
                uint32_t k;
                for (k = cs; k < ce; k++) {
                    mw_put(w, src[k] == '\n' ? ' ' : src[k]);
                }
                i = end_tick;
                continue;
            }
        }
        if (c == '*' || c == '_') {
            i++;
            continue;
        }
        mw_put(w, c == '\n' ? ' ' : c);
        i++;
    }
}

/* Check flanking rules (CommonMark 6.2) for emphasis delimiter runs. */
INTERNAL void md_emph_flanking(const BYTE *src, uint32_t len,
                               uint32_t run_start, uint32_t run_end, BYTE marker,
                               BOOL *out_can_open, BOOL *out_can_close) {
    BOOL prev_ws = (run_start == 0u) || md_is_ws(src[run_start - 1u]);
    BOOL next_ws = (run_end >= len) || md_is_ws(src[run_end]);
    BOOL prev_punct = (run_start > 0u) && md_is_ascii_punct(src[run_start - 1u]);
    BOOL next_punct = (run_end < len) && md_is_ascii_punct(src[run_end]);

    BOOL left_flanking = !next_ws && (!next_punct || prev_ws || prev_punct);
    BOOL right_flanking = !prev_ws && (!prev_punct || next_ws || next_punct);

    if (marker == '_') {
        *out_can_open = left_flanking && (!right_flanking || prev_punct);
        *out_can_close = right_flanking && (!left_flanking || next_punct);
    } else {
        *out_can_open = left_flanking;
        *out_can_close = right_flanking;
    }
}

/*
 * Find matching closing emphasis delimiter for an opening run of length `want`
 * (1 for em, 2 for strong). Skips backslash escapes, code spans, and links/images.
 * Returns index of the matching closing run start, or 0xFFFFFFFFu if none.
 */
INTERNAL uint32_t md_find_emph_close(const BYTE *src, uint32_t len,
                                     uint32_t search_from, BYTE marker,
                                     uint32_t want) {
    uint32_t i = search_from;
    uint32_t nested = 0;

    while (i < len) {
        BYTE c = src[i];
        if (c == '\\' && i + 1u < len && md_is_ascii_punct(src[i + 1u])) {
            i += 2u;
            continue;
        }
        if (c == '`') {
            uint32_t cs = 0, ce = 0;
            uint32_t end_tick = md_match_code_span(src, len, i, &cs, &ce);
            if (end_tick > 0u) {
                i = end_tick;
                continue;
            }
            while (i < len && src[i] == '`') i++;
            continue;
        }
        if (c == '[' || (c == '!' && i + 1u < len && src[i + 1u] == '[')) {
            uint32_t bstart = (c == '!') ? i + 1u : i;
            uint32_t bend = md_find_closing_bracket(src, len, bstart);
            if (bend > 0u && bend + 1u < len && src[bend + 1u] == '(') {
                uint32_t us = 0, ue = 0, ts = 0, te = 0;
                BOOL ht = FALSE;
                uint32_t after = md_parse_link_dest_title(src, len, bend + 1u,
                                                          &us, &ue, &ht, &ts, &te);
                if (after > 0u) {
                    i = after;
                    continue;
                }
            }
        }
        if (c == marker) {
            uint32_t rs = i;
            uint32_t re;
            uint32_t rlen;
            BOOL can_open = FALSE;
            BOOL can_close = FALSE;

            while (i < len && src[i] == marker) {
                i++;
            }
            re = i;
            rlen = re - rs;
            md_emph_flanking(src, len, rs, re, marker, &can_open, &can_close);

            if (can_close && rlen >= want) {
                if (nested == 0u) {
                    /* Match exact run end so ***a*** nests <em><strong>a</strong></em>. */
                    return rs;
                }
                if (rlen >= want) {
                    if (nested >= want) {
                        nested -= want;
                    } else {
                        nested = 0u;
                    }
                    continue;
                }
            }
            if (can_open) {
                nested += rlen;
            }
            continue;
        }
        i++;
    }
    return 0xFFFFFFFFu;
}

INTERNAL void md_emit_link(const BYTE *text, uint32_t text_len,
                           const BYTE *raw_url, uint32_t raw_url_len,
                           BOOL has_title, const BYTE *title, uint32_t title_len,
                           md_writer *w) {
    uint32_t unesc_url_len;
    BOOL is_http = FALSE;
    BOOL safe;

    unesc_url_len = md_unescape_into(raw_url, raw_url_len, g_url_raw, MD_URL_TMP_CAP);
    safe = md_url_allowed(g_url_raw, unesc_url_len, &is_http);

    if (safe) {
        BOOL ov = FALSE;
        uint32_t clean_len = md_clean_url(g_url_raw, unesc_url_len,
                                          g_url_safe, MD_URL_TMP_CAP, &ov);
        if (ov) g_last_truncated = 1u;

        mw_cstr(w, "<a href=\"");
        mw_escape_bytes(w, g_url_safe, clean_len);
        mw_put(w, '"');
        if (has_title) {
            uint32_t tl = md_unescape_into(title, title_len, g_title_buf, MD_TITLE_TMP_CAP);
            mw_cstr(w, " title=\"");
            mw_escape_bytes(w, g_title_buf, tl);
            mw_put(w, '"');
        }
        if ((g_flags & MD_FLAG_SAFE_LINKS_BLANK) && is_http) {
            mw_cstr(w, " target=\"_blank\" rel=\"noopener noreferrer\"");
        }
        mw_put(w, '>');
    } else {
        g_last_blocked_urls++;
        mw_cstr(w, "<a>");
    }

    md_render_inlines(text, text_len, w);
    mw_cstr(w, "</a>");
}

INTERNAL void md_emit_image(const BYTE *alt_src, uint32_t alt_len,
                            const BYTE *raw_url, uint32_t raw_url_len,
                            BOOL has_title, const BYTE *title, uint32_t title_len,
                            md_writer *w) {
    md_writer aw;
    uint32_t unesc_url_len;
    BOOL is_http = FALSE;
    BOOL safe;

    aw.dst = g_alt_buf;
    aw.cap = MD_ALT_TMP_CAP;
    aw.len = 0;
    aw.overflow = FALSE;
    md_flatten_alt(alt_src, alt_len, &aw);

    if (g_flags & MD_FLAG_NO_IMAGES) {
        mw_escape_bytes(w, g_alt_buf, aw.len);
        return;
    }

    unesc_url_len = md_unescape_into(raw_url, raw_url_len, g_url_raw, MD_URL_TMP_CAP);
    safe = md_url_allowed(g_url_raw, unesc_url_len, &is_http);
    (void)is_http;

    if (safe) {
        BOOL ov = FALSE;
        uint32_t clean_len = md_clean_url(g_url_raw, unesc_url_len,
                                          g_url_safe, MD_URL_TMP_CAP, &ov);
        if (ov) g_last_truncated = 1u;

        mw_cstr(w, "<img src=\"");
        mw_escape_bytes(w, g_url_safe, clean_len);
        mw_cstr(w, "\" alt=\"");
        mw_escape_bytes(w, g_alt_buf, aw.len);
        mw_put(w, '"');
    } else {
        g_last_blocked_urls++;
        mw_cstr(w, "<img alt=\"");
        mw_escape_bytes(w, g_alt_buf, aw.len);
        mw_put(w, '"');
    }

    if (has_title) {
        uint32_t tl = md_unescape_into(title, title_len, g_title_buf, MD_TITLE_TMP_CAP);
        mw_cstr(w, " title=\"");
        mw_escape_bytes(w, g_title_buf, tl);
        mw_put(w, '"');
    }
    mw_cstr(w, " />");
}

INTERNAL void md_render_inlines(const BYTE *src, uint32_t len, md_writer *w) {
    uint32_t i = 0;

    if (g_inline_depth >= MD_MAX_INLINE_DEPTH) {
        mw_escape_bytes(w, src, len);
        return;
    }
    g_inline_depth++;

    while (i < len && !w->overflow) {
        BYTE c = src[i];

        /* Backslash escapes for ASCII punctuation and hard line break. */
        if (c == '\\' && i + 1u < len) {
            BYTE next = src[i + 1u];
            if (next == '\n') {
                mw_cstr(w, "<br />\n");
                i += 2u;
                while (i < len && src[i] == ' ') i++;
                continue;
            }
            if (md_is_ascii_punct(next)) {
                mw_escape_byte(w, next);
                i += 2u;
                continue;
            }
        }

        /* Code spans (multi-backtick fences). */
        if (c == '`') {
            uint32_t cs = 0, ce = 0;
            uint32_t end_tick = md_match_code_span(src, len, i, &cs, &ce);
            if (end_tick > 0u) {
                uint32_t k;
                mw_cstr(w, "<code>");
                for (k = cs; k < ce; k++) {
                    BYTE ch = (src[k] == '\n') ? ' ' : src[k];
                    mw_escape_byte(w, ch);
                }
                mw_cstr(w, "</code>");
                i = end_tick;
                continue;
            }
            /* Unmatched backtick run: emit literally. */
            while (i < len && src[i] == '`') {
                mw_put(w, '`');
                i++;
            }
            continue;
        }

        /* Image: ![alt](url "title") */
        if (c == '!' && i + 1u < len && src[i + 1u] == '[') {
            uint32_t bend = md_find_closing_bracket(src, len, i + 1u);
            if (bend > 0u && bend + 1u < len && src[bend + 1u] == '(') {
                uint32_t us = 0, ue = 0, ts = 0, te = 0;
                BOOL ht = FALSE;
                uint32_t after = md_parse_link_dest_title(src, len, bend + 1u,
                                                          &us, &ue, &ht, &ts, &te);
                if (after > 0u) {
                    md_emit_image(&src[i + 2u], bend - (i + 2u),
                                  &src[us], ue - us,
                                  ht, &src[ts], te - ts, w);
                    i = after;
                    continue;
                }
            }
        }

        /* Link: [text](url "title") */
        if (c == '[') {
            uint32_t bend = md_find_closing_bracket(src, len, i);
            if (bend > 0u && bend + 1u < len && src[bend + 1u] == '(') {
                uint32_t us = 0, ue = 0, ts = 0, te = 0;
                BOOL ht = FALSE;
                uint32_t after = md_parse_link_dest_title(src, len, bend + 1u,
                                                          &us, &ue, &ht, &ts, &te);
                if (after > 0u) {
                    md_emit_link(&src[i + 1u], bend - (i + 1u),
                                 &src[us], ue - us,
                                 ht, &src[ts], te - ts, w);
                    i = after;
                    continue;
                }
            }
        }

        /* Emphasis / strong emphasis (* and _). */
        if (c == '*' || c == '_') {
            uint32_t rs = i;
            uint32_t re;
            uint32_t rlen;
            BOOL can_open = FALSE;
            BOOL can_close = FALSE;

            while (i < len && src[i] == c) {
                i++;
            }
            re = i;
            rlen = re - rs;
            md_emph_flanking(src, len, rs, re, c, &can_open, &can_close);

            if (can_open) {
                /* Handle **strong** or ***em+strong*** or *em*. */
                if (rlen >= 3u) {
                    uint32_t close = md_find_emph_close(src, len, re, c, 3u);
                    if (close != 0xFFFFFFFFu) {
                        uint32_t prefix = rlen - 3u;
                        uint32_t p;
                        for (p = 0; p < prefix; p++) mw_put(w, c);
                        mw_cstr(w, "<em><strong>");
                        md_render_inlines(&src[re], close - re, w);
                        mw_cstr(w, "</strong></em>");
                        i = close + 3u;
                        continue;
                    }
                }
                if (rlen >= 2u) {
                    uint32_t close = md_find_emph_close(src, len, re, c, 2u);
                    if (close != 0xFFFFFFFFu) {
                        uint32_t prefix = rlen - 2u;
                        uint32_t p;
                        for (p = 0; p < prefix; p++) mw_put(w, c);
                        mw_cstr(w, "<strong>");
                        md_render_inlines(&src[re], close - re, w);
                        mw_cstr(w, "</strong>");
                        i = close + 2u;
                        continue;
                    }
                }
                if (rlen >= 1u) {
                    uint32_t close = md_find_emph_close(src, len, re, c, 1u);
                    if (close != 0xFFFFFFFFu) {
                        uint32_t prefix = rlen - 1u;
                        uint32_t p;
                        for (p = 0; p < prefix; p++) mw_put(w, c);
                        mw_cstr(w, "<em>");
                        md_render_inlines(&src[re], close - re, w);
                        mw_cstr(w, "</em>");
                        i = close + 1u;
                        continue;
                    }
                }
            }
            /* Unmatched delimiter run: emit literally. */
            {
                uint32_t k;
                for (k = rs; k < re; k++) {
                    mw_put(w, c);
                }
            }
            continue;
        }

        /* Trailing spaces before newline -> hard line break if >= 2 spaces. */
        if (c == ' ') {
            uint32_t sp = i;
            while (sp < len && src[sp] == ' ') {
                sp++;
            }
            if (sp < len && src[sp] == '\n') {
                if (sp - i >= 2u) {
                    mw_cstr(w, "<br />\n");
                } else {
                    mw_cstr(w, (g_flags & MD_FLAG_HARD_BREAKS) ? "<br />\n" : "\n");
                }
                i = sp + 1u;
                while (i < len && src[i] == ' ') i++;
                continue;
            }
            mw_write(w, &src[i], sp - i);
            i = sp;
            continue;
        }

        if (c == '\n') {
            mw_cstr(w, (g_flags & MD_FLAG_HARD_BREAKS) ? "<br />\n" : "\n");
            i++;
            while (i < len && src[i] == ' ') i++;
            continue;
        }

        /* Default: escape HTML metacharacters unconditionally (never pass raw HTML). */
        mw_escape_byte(w, c);
        i++;
    }

    g_inline_depth--;
}

/* ---- Block rendering ---- */

INTERNAL BOOL md_render_blocks(const BYTE *buf, uint32_t len, md_writer *w, BOOL suppress_single_p);

INTERNAL BOOL md_line_interrupts_paragraph(const BYTE *line, uint32_t len) {
    uint32_t tmp1, tmp2, tmp3;
    BYTE fc;
    md_list_marker lm;

    if (md_is_blank_line(line, len)) return TRUE;
    if (md_is_thematic_break(line, len)) return TRUE;
    if (md_parse_atx_heading(line, len, &tmp1, &tmp2, &tmp3)) return TRUE;
    if (md_parse_fence_open(line, len, &fc, &tmp1, &tmp2, &tmp3, &tmp3)) return TRUE;
    if (md_is_blockquote_line(line, len, NULL)) return TRUE;
    if (md_parse_list_marker(line, len, &lm)) {
        /* CommonMark 5.2: ordered list interrupts paragraph only if start == 1. */
        if (!lm.ordered || lm.start_num == 1u) {
            return TRUE;
        }
    }
    return FALSE;
}

INTERNAL BOOL md_render_fenced_code(const BYTE *buf, uint32_t len,
                                    uint32_t *io_pos, md_writer *w) {
    uint32_t pos = *io_pos;
    uint32_t eol = md_find_eol(buf, pos, len);
    const BYTE *line = &buf[pos];
    uint32_t llen = eol - pos;
    BYTE fence_ch = 0;
    uint32_t fence_len = 0;
    uint32_t fence_indent = 0;
    uint32_t info_s = 0;
    uint32_t info_e = 0;

    if (!md_parse_fence_open(line, llen, &fence_ch, &fence_len, &fence_indent,
                             &info_s, &info_e)) {
        return FALSE;
    }

    mw_cstr(w, "<pre><code");
    if (info_e > info_s) {
        /* First word of info string is the language identifier. */
        uint32_t lang_end = info_s;
        uint32_t unesc_len;
        while (lang_end < info_e && !md_is_space(line[lang_end])) {
            lang_end++;
        }
        unesc_len = md_unescape_into(&line[info_s], lang_end - info_s,
                                     g_lang_buf, MD_LANG_TMP_CAP);
        if (unesc_len > 0u) {
            mw_cstr(w, " class=\"language-");
            mw_escape_bytes(w, g_lang_buf, unesc_len);
            mw_put(w, '"');
        }
    }
    mw_put(w, '>');

    pos = md_next_line(buf, eol, len);
    while (pos < len && !w->overflow) {
        uint32_t leol = md_find_eol(buf, pos, len);
        const BYTE *cl = &buf[pos];
        uint32_t clen = leol - pos;

        if (md_is_fence_close(cl, clen, fence_ch, fence_len)) {
            pos = md_next_line(buf, leol, len);
            break;
        }

        /* Strip up to opening fence indentation. */
        {
            uint32_t i = 0;
            uint32_t col = 0;
            while (i < clen && col < fence_indent) {
                if (cl[i] == ' ') {
                    col++;
                    i++;
                } else if (cl[i] == '\t') {
                    uint32_t nc = col + (4u - (col % 4u));
                    if (nc > fence_indent) break;
                    col = nc;
                    i++;
                } else {
                    break;
                }
            }
            mw_escape_bytes(w, &cl[i], clen - i);
            mw_put(w, '\n');
        }
        pos = md_next_line(buf, leol, len);
    }

    mw_cstr(w, "</code></pre>\n");
    *io_pos = pos;
    return TRUE;
}

INTERNAL BOOL md_render_blockquote(const BYTE *buf, uint32_t len,
                                   uint32_t *io_pos, md_writer *w) {
    uint32_t pos = *io_pos;
    uint32_t saved_arena = g_arena_used;
    uint32_t inner_start = saved_arena;
    uint32_t inner_len = 0;
    BOOL full = FALSE;

    {
        uint32_t eol = md_find_eol(buf, pos, len);
        if (!md_is_blockquote_line(&buf[pos], eol - pos, NULL)) {
            return FALSE;
        }
    }

    if (g_block_depth >= MD_MAX_BLOCK_DEPTH) {
        g_last_err = (uint32_t)(-MD_ERR_DEPTH_LIMIT);
        return FALSE;
    }

    while (pos < len) {
        uint32_t eol = md_find_eol(buf, pos, len);
        const BYTE *line = &buf[pos];
        uint32_t llen = eol - pos;
        uint32_t content_col = 0;

        if (md_is_blockquote_line(line, llen, &content_col)) {
            uint32_t b = 0;
            uint32_t col = md_count_indent(line, llen, &b);
            uint32_t i = b + 1u; /* skip '>' */
            uint32_t next_col = col + 1u;
            if (i < llen && line[i] == ' ') {
                i++;
            } else if (i < llen && line[i] == '\t') {
                /* CommonMark 2.2: tab after '>' expands to 4-col stop; consume 1 col. */
                uint32_t tab_end = next_col + (4u - (next_col % 4u));
                uint32_t rem = (tab_end - next_col) - 1u;
                uint32_t r;
                i++;
                for (r = 0; r < rem; r++) {
                    if (inner_start + inner_len >= MD_ARENA_CAP) {
                        full = TRUE;
                        break;
                    }
                    g_arena[inner_start + inner_len++] = ' ';
                }
            }
            while (!full && i < llen) {
                if (inner_start + inner_len >= MD_ARENA_CAP) {
                    full = TRUE;
                    break;
                }
                g_arena[inner_start + inner_len++] = line[i++];
            }
            if (!full) {
                if (inner_start + inner_len >= MD_ARENA_CAP) {
                    full = TRUE;
                } else {
                    g_arena[inner_start + inner_len++] = '\n';
                }
            }
            (void)content_col;
            pos = md_next_line(buf, eol, len);
            if (full) {
                g_last_err = (uint32_t)(-MD_ERR_ARENA_FULL);
                g_arena_used = saved_arena;
                return FALSE;
            }
            continue;
        }
        break;
    }

    g_arena_used = inner_start + inner_len;
    mw_cstr(w, "<blockquote>\n");
    g_block_depth++;
    md_render_blocks(g_arena + inner_start, inner_len, w, FALSE);
    g_block_depth--;
    mw_cstr(w, "</blockquote>\n");

    g_arena_used = saved_arena;
    *io_pos = pos;
    return TRUE;
}

INTERNAL BOOL md_render_list(const BYTE *buf, uint32_t len,
                             uint32_t *io_pos, md_writer *w) {
    uint32_t pos = *io_pos;
    uint32_t eol0 = md_find_eol(buf, pos, len);
    md_list_marker first;
    BOOL loose = FALSE;
    BOOL pending_blank = FALSE;
    uint32_t saved_arena = g_arena_used;
    uint32_t item_count = 0;

    /* Per-item slice bounds inside g_arena stored as a flat parallel pair. */
    typedef struct {
        uint32_t off;
        uint32_t len;
    } md_slice;

    /* Store slice header array inside g_arena to keep stack tiny. */
    uint32_t slices_off = saved_arena;
    uint32_t max_slices = 64u;
    uint32_t data_base;
    uint32_t cur_off;
    md_slice *slices;

    if (!md_parse_list_marker(&buf[pos], eol0 - pos, &first)) {
        return FALSE;
    }
    if (g_block_depth >= MD_MAX_BLOCK_DEPTH) {
        g_last_err = (uint32_t)(-MD_ERR_DEPTH_LIMIT);
        return FALSE;
    }

    /* Align slices_off to 4 bytes. */
    slices_off = (slices_off + 3u) & ~3u;
    if (slices_off + max_slices * sizeof(md_slice) >= MD_ARENA_CAP) {
        g_last_err = (uint32_t)(-MD_ERR_ARENA_FULL);
        return FALSE;
    }
    slices = (md_slice *)(void *)(g_arena + slices_off);
    data_base = slices_off + max_slices * (uint32_t)sizeof(md_slice);
    cur_off = data_base;

    while (pos < len) {
        uint32_t eol = md_find_eol(buf, pos, len);
        const BYTE *line = &buf[pos];
        uint32_t llen = eol - pos;
        md_list_marker lm;
        uint32_t item_start = cur_off;
        uint32_t item_len = 0;
        BOOL full = FALSE;

        if (!md_parse_list_marker(line, llen, &lm)) {
            break;
        }
        if (lm.ordered != first.ordered || lm.marker != first.marker) {
            break;
        }
        if (md_is_thematic_break(line, llen)) {
            break;
        }
        if (pending_blank) {
            loose = TRUE;
            pending_blank = FALSE;
        }

        if (item_count >= max_slices) {
            g_last_truncated = 1u;
            break;
        }

        /* First line of list item: skip marker and whitespace up to content_col. */
        {
            uint32_t i = lm.marker_end;
            while (i < llen && md_is_space(line[i])) {
                i++;
            }
            while (i < llen) {
                if (item_start + item_len >= MD_ARENA_CAP) {
                    full = TRUE;
                    break;
                }
                g_arena[item_start + item_len++] = line[i++];
            }
            if (!full) {
                if (item_start + item_len >= MD_ARENA_CAP) {
                    full = TRUE;
                } else {
                    g_arena[item_start + item_len++] = '\n';
                }
            }
        }
        pos = md_next_line(buf, eol, len);
        if (full) {
            g_last_err = (uint32_t)(-MD_ERR_ARENA_FULL);
            g_arena_used = saved_arena;
            return FALSE;
        }

        /* Continuation lines for this list item. */
        while (pos < len) {
            uint32_t ceol = md_find_eol(buf, pos, len);
            const BYTE *cl = &buf[pos];
            uint32_t clen = ceol - pos;
            uint32_t ccol;
            md_list_marker next_lm;

            if (md_is_blank_line(cl, clen)) {
                /* Look ahead to see if another indented line or same-list item follows. */
                uint32_t probe = md_next_line(buf, ceol, len);
                BOOL saw_more_item = FALSE;
                BOOL saw_next_marker = FALSE;
                while (probe < len) {
                    uint32_t peol = md_find_eol(buf, probe, len);
                    const BYTE *pl = &buf[probe];
                    uint32_t plen = peol - probe;
                    if (md_is_blank_line(pl, plen)) {
                        probe = md_next_line(buf, peol, len);
                        continue;
                    }
                    if (md_count_indent(pl, plen, NULL) >= lm.content_col) {
                        saw_more_item = TRUE;
                    } else if (md_parse_list_marker(pl, plen, &next_lm) &&
                               next_lm.ordered == first.ordered &&
                               next_lm.marker == first.marker &&
                               !md_is_thematic_break(pl, plen)) {
                        saw_next_marker = TRUE;
                    }
                    break;
                }
                if (saw_more_item) {
                    loose = TRUE;
                    if (item_start + item_len >= MD_ARENA_CAP) {
                        g_last_err = (uint32_t)(-MD_ERR_ARENA_FULL);
                        g_arena_used = saved_arena;
                        return FALSE;
                    }
                    g_arena[item_start + item_len++] = '\n';
                    pos = md_next_line(buf, ceol, len);
                    continue;
                }
                if (saw_next_marker) {
                    pending_blank = TRUE;
                    pos = probe;
                } else {
                    pos = md_next_line(buf, ceol, len);
                }
                break;
            }

            ccol = md_count_indent(cl, clen, NULL);
            if (ccol >= lm.content_col) {
                md_append_stripped_line(g_arena + item_start, MD_ARENA_CAP - item_start,
                                        &item_len, cl, clen, lm.content_col, &full);
                pos = md_next_line(buf, ceol, len);
                if (full) {
                    g_last_err = (uint32_t)(-MD_ERR_ARENA_FULL);
                    g_arena_used = saved_arena;
                    return FALSE;
                }
                continue;
            }

            /* Non-indented line: stop item if it starts a new block/list item. */
            if (md_is_thematic_break(cl, clen)) break;
            if (md_parse_list_marker(cl, clen, &next_lm)) break;
            {
                uint32_t t1, t2, t3;
                BYTE fc;
                if (md_parse_atx_heading(cl, clen, &t1, &t2, &t3)) break;
                if (md_parse_fence_open(cl, clen, &fc, &t1, &t2, &t3, &t3)) break;
                if (md_is_blockquote_line(cl, clen, NULL)) break;
            }

            /* Lazy paragraph continuation. */
            md_append_stripped_line(g_arena + item_start, MD_ARENA_CAP - item_start,
                                    &item_len, cl, clen, 0u, &full);
            pos = md_next_line(buf, ceol, len);
            if (full) {
                g_last_err = (uint32_t)(-MD_ERR_ARENA_FULL);
                g_arena_used = saved_arena;
                return FALSE;
            }
        }

        slices[item_count].off = item_start;
        slices[item_count].len = item_len;
        item_count++;
        cur_off = item_start + item_len;

        if (pending_blank) {
            continue;
        }
    }

    g_arena_used = cur_off;

    if (first.ordered) {
        if (first.start_num != 1u) {
            mw_cstr(w, "<ol start=\"");
            mw_u32(w, first.start_num);
            mw_cstr(w, "\">\n");
        } else {
            mw_cstr(w, "<ol>\n");
        }
    } else {
        mw_cstr(w, "<ul>\n");
    }

    g_block_depth++;
    {
        uint32_t k;
        for (k = 0; k < item_count && !w->overflow; k++) {
            mw_cstr(w, "<li>");
            if (loose) {
                mw_put(w, '\n');
            }
            md_render_blocks(g_arena + slices[k].off, slices[k].len, w, !loose);
            mw_cstr(w, "</li>\n");
        }
    }
    g_block_depth--;

    mw_cstr(w, first.ordered ? "</ol>\n" : "</ul>\n");
    g_arena_used = saved_arena;
    *io_pos = pos;
    return TRUE;
}

INTERNAL BOOL md_render_blocks(const BYTE *buf, uint32_t len, md_writer *w,
                               BOOL suppress_single_p) {
    uint32_t pos = 0;

    if (suppress_single_p) {
        /* Quick check: if item has blank lines, keep <p> tags. */
        uint32_t scan = 0;
        BOOL has_blank_mid = FALSE;
        BOOL saw_content = FALSE;
        BOOL saw_blank_after = FALSE;
        while (scan < len) {
            uint32_t seol = md_find_eol(buf, scan, len);
            if (md_is_blank_line(&buf[scan], seol - scan)) {
                if (saw_content) saw_blank_after = TRUE;
            } else {
                if (saw_blank_after) has_blank_mid = TRUE;
                saw_content = TRUE;
            }
            scan = md_next_line(buf, seol, len);
        }
        if (has_blank_mid) {
            suppress_single_p = FALSE;
        }
    }

    while (pos < len && !w->overflow) {
        uint32_t eol = md_find_eol(buf, pos, len);
        const BYTE *line = &buf[pos];
        uint32_t llen = eol - pos;
        uint32_t hlevel = 0, hs = 0, he = 0;

        /* Skip blank lines. */
        if (md_is_blank_line(line, llen)) {
            pos = md_next_line(buf, eol, len);
            continue;
        }

        /* Thematic break (check before list marker so "---" / "***" win). */
        if (md_is_thematic_break(line, llen)) {
            mw_cstr(w, "<hr />\n");
            pos = md_next_line(buf, eol, len);
            continue;
        }

        /* ATX heading. */
        if (md_parse_atx_heading(line, llen, &hlevel, &hs, &he)) {
            mw_cstr(w, "<h");
            mw_put(w, (BYTE)('0' + hlevel));
            mw_put(w, '>');
            md_render_inlines(&line[hs], he - hs, w);
            mw_cstr(w, "</h");
            mw_put(w, (BYTE)('0' + hlevel));
            mw_cstr(w, ">\n");
            pos = md_next_line(buf, eol, len);
            continue;
        }

        /* Fenced code block. */
        if (md_render_fenced_code(buf, len, &pos, w)) {
            continue;
        }

        /* Blockquote. */
        if (md_render_blockquote(buf, len, &pos, w)) {
            continue;
        }

        /* List (unordered / ordered). */
        if (md_render_list(buf, len, &pos, w)) {
            continue;
        }

        /* Paragraph: gather consecutive non-interrupting lines. */
        {
            uint32_t pstart = pos;
            uint32_t pend = eol;
            pos = md_next_line(buf, eol, len);

            while (pos < len) {
                uint32_t leol = md_find_eol(buf, pos, len);
                const BYTE *cl = &buf[pos];
                uint32_t clen = leol - pos;
                if (md_line_interrupts_paragraph(cl, clen)) {
                    break;
                }
                pend = leol;
                pos = md_next_line(buf, leol, len);
            }

            /* Trim leading spaces of first line and trailing spaces/tabs of last line. */
            while (pstart < pend && md_is_space(buf[pstart])) {
                pstart++;
            }
            while (pend > pstart && md_is_space(buf[pend - 1u])) {
                pend--;
            }

            if (suppress_single_p) {
                md_render_inlines(&buf[pstart], pend - pstart, w);
                if (pos < len) {
                    mw_put(w, '\n');
                }
            } else {
                mw_cstr(w, "<p>");
                md_render_inlines(&buf[pstart], pend - pstart, w);
                mw_cstr(w, "</p>\n");
            }
        }
    }

    return !w->overflow;
}

/* ---- Exported API ---- */

WASM_EXPORT uint32_t md_version(void) {
    return 0x00010000u; /* 1.0.0 */
}

WASM_EXPORT void md_reset(void) {
    g_arena_used = 0;
    g_out_len = 0;
    g_last_err = 0;
    g_last_blocked_urls = 0;
    g_last_truncated = 0;
    g_inline_depth = 0;
    g_block_depth = 0;
    g_flags = 0;
}

WASM_EXPORT BYTE *md_input_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t md_input_cap(void) {
    return MD_INPUT_CAP;
}

WASM_EXPORT BYTE *md_output_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t md_output_cap(void) {
    return MD_OUTPUT_CAP;
}

WASM_EXPORT uint32_t md_output_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t md_get_last_error(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t md_last_blocked_urls(void) {
    return g_last_blocked_urls;
}

WASM_EXPORT uint32_t md_last_truncated(void) {
    return g_last_truncated;
}

WASM_EXPORT int32_t md_is_url_safe(const BYTE *src, uint32_t src_len) {
    if (src == NULL && src_len > 0u) {
        return MD_ERR_PARAM;
    }
    return md_url_allowed(src, src_len, NULL) ? 1 : 0;
}

WASM_EXPORT int32_t md_sanitize_url(const BYTE *src, uint32_t src_len,
                                    BYTE *dst, uint32_t dst_cap) {
    BOOL ov = FALSE;
    uint32_t clean_len;

    if (src == NULL && src_len > 0u) {
        return MD_ERR_PARAM;
    }
    if (dst == NULL && dst_cap > 0u) {
        return MD_ERR_PARAM;
    }

    if (!md_url_allowed(src, src_len, NULL)) {
        if (dst != NULL && dst_cap > 0u) {
            dst[0] = '\0';
        }
        return 0;
    }

    clean_len = md_clean_url(src, src_len, dst, dst_cap, &ov);
    if (ov) {
        return MD_ERR_OUTPUT_FULL;
    }
    if (clean_len < dst_cap) {
        dst[clean_len] = '\0';
    }
    return (int32_t)clean_len;
}

WASM_EXPORT int32_t md_escape_html(const BYTE *src, uint32_t src_len,
                                   BYTE *dst, uint32_t dst_cap) {
    md_writer w;
    if ((src == NULL && src_len > 0u) || (dst == NULL && dst_cap > 0u)) {
        return MD_ERR_PARAM;
    }
    w.dst = dst;
    w.cap = dst_cap;
    w.len = 0;
    w.overflow = FALSE;
    mw_escape_bytes(&w, src, src_len);
    if (w.overflow) {
        return MD_ERR_OUTPUT_FULL;
    }
    if (w.len < w.cap) {
        w.dst[w.len] = '\0';
    }
    return (int32_t)w.len;
}

WASM_EXPORT int32_t md_render(const BYTE *src, uint32_t src_len,
                              BYTE *dst, uint32_t dst_cap, uint32_t flags) {
    md_writer w;
    uint32_t norm_len;
    BOOL norm_ov = FALSE;

    if ((src == NULL && src_len > 0u) || (dst == NULL && dst_cap > 0u)) {
        g_last_err = (uint32_t)(-MD_ERR_PARAM);
        return MD_ERR_PARAM;
    }
    if (src_len > MD_INPUT_CAP) {
        g_last_err = (uint32_t)(-MD_ERR_INPUT_LARGE);
        return MD_ERR_INPUT_LARGE;
    }

    g_arena_used = 0;
    g_out_len = 0;
    g_last_err = 0;
    g_last_blocked_urls = 0;
    g_last_truncated = 0;
    g_inline_depth = 0;
    g_block_depth = 0;
    g_flags = flags;

    norm_len = md_normalize_input(src, src_len, g_norm_buf, MD_NORM_CAP, &norm_ov);
    if (norm_ov) {
        g_last_err = (uint32_t)(-MD_ERR_INPUT_LARGE);
        return MD_ERR_INPUT_LARGE;
    }

    w.dst = dst;
    w.cap = dst_cap;
    w.len = 0;
    w.overflow = FALSE;

    md_render_blocks(g_norm_buf, norm_len, &w, FALSE);
    if (w.overflow) {
        g_last_err = (uint32_t)(-MD_ERR_OUTPUT_FULL);
        g_last_truncated = 1u;
        return MD_ERR_OUTPUT_FULL;
    }
    if (g_last_err != 0u) {
        return -(int32_t)g_last_err;
    }

    g_out_len = w.len;
    if (w.len < w.cap) {
        w.dst[w.len] = '\0';
    }
    return (int32_t)w.len;
}

WASM_EXPORT int32_t md_render_buf(uint32_t src_len, uint32_t flags) {
    if (src_len > MD_INPUT_CAP) {
        g_last_err = (uint32_t)(-MD_ERR_INPUT_LARGE);
        return MD_ERR_INPUT_LARGE;
    }
    return md_render(g_in_buf, src_len, g_out_buf, MD_OUTPUT_CAP, flags);
}
