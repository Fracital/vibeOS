/*
 * Standalone freestanding C -> WASM port of NT 5.1 findstr.exe regex and
 * QuickSearch literal search engine.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/findstr/findstr.c
 *   base/fs/utils/findstr/qmatch.c
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/findstr/findstr.c */
#define LG2SECLEN           10u
#define SECTORLEN           (1u << LG2SECLEN)
#define FILBUFLEN           (SECTORLEN * 2u)
#define OUTBUFLEN           (SECTORLEN * 2u)
#define LNOLEN              12u
#define MAXSTRLEN           128u
#define TRTABLEN            256u
#define MAX_SLASH_C_OPTION  100u
#define EOS                 ((uint8_t)'\r')
#define EOS2                ((uint8_t)'\n')

/* Bit flag definitions from base/fs/utils/findstr/findstr.c */
#define SHOWNAME            0x001u
#define NAMEONLY            0x002u
#define LINENOS             0x004u
#define BEGLINE             0x008u
#define ENDLINE             0x010u
#define DEBUG               0x020u
#define TIMER               0x040u
#define SEEKOFF             0x080u
#define PRINTABLE_ONLY      0x100u
#define OFFLINE_FILES       0x200u

/* Constants from base/fs/utils/findstr/qmatch.c */
#define ASCLEN              256u
#define BUFLEN              256u
#define PATMAX              512u
#define CLASS_BYTES         (ASCLEN / 8u)

/* Token types from base/fs/utils/findstr/qmatch.c */
#define T_END               0u
#define T_STRING            1u
#define T_SINGLE            2u
#define T_CLASS             3u
#define T_ANY               4u
#define T_STAR              5u

/* Error codes mirroring MSG_FINDSTR_* cases in findstr.c */
#define FS_ERR_NONE                 0u
#define FS_ERR_CONFLICT_LR          1u
#define FS_ERR_MISSING_ARG          2u
#define FS_ERR_TOO_MANY_SLASH_C     3u
#define FS_ERR_STRING_TOO_LONG      4u
#define FS_ERR_TOO_MANY_LISTS       5u
#define FS_ERR_INVALID_PATTERN      6u
#define FS_ERR_NO_SEARCH_STRINGS    7u
#define FS_ERR_POOL_EXHAUSTED       8u

/* Static pool and buffer capacities (64 KiB wasm stack budget). */
#define MAX_CMD_BUF         1024u
#define MAX_PAT_BUF         512u
#define MAX_DATA_BUF        65536u
#define MAX_OUT_BUF         16384u
#define MAX_EXPR_NODES      1024u
#define MAX_EXPR_ARENA      16384u
#define MAX_LIT_STRINGS     128u
#define MAX_LIT_TEXT        8192u
#define MAX_MATCH_DEPTH     128u

/* Token length table from base/fs/utils/findstr/qmatch.c */
static const uint32_t g_toklen[6] = {
    32767u,                 /* T_END: invalid */
    32767u,                 /* T_STRING: invalid */
    2u,                     /* T_SINGLE */
    CLASS_BYTES + 1u,       /* T_CLASS */
    1u,                     /* T_ANY */
    32767u                  /* T_STAR: invalid */
};

/* Expression node from base/fs/utils/findstr/qmatch.c */
typedef struct {
    uint32_t ex_next;       /* 1-based index into g_expr_nodes, 0 = NULL */
    uint32_t ex_pat_off;    /* offset into g_expr_arena */
} ExprNode;

/* Literal string entry (flat pool replacing heap STRINGNODE in findstr.c) */
typedef struct {
    uint32_t off;
    uint32_t len;
    uint32_t next;          /* 1-based index into g_lit_nodes, 0 = NULL */
} LitNode;

/* Global state mirroring findstr.c and qmatch.c globals */
static uint8_t g_cmd_buf[MAX_CMD_BUF];
static uint8_t g_pat_buf[MAX_PAT_BUF];
static uint8_t g_data_buf[MAX_DATA_BUF];
static uint8_t g_out_buf[MAX_OUT_BUF];
static uint8_t g_tmp_parse[PATMAX];
static uint8_t g_tmp_token[BUFLEN];
static uint8_t g_tmp_target[MAXSTRLEN + 2u];
static uint8_t g_tmp_bitvec[CLASS_BYTES];

static uint8_t g_td1[TRTABLEN];
static uint8_t g_transtab[TRTABLEN];

static ExprNode g_expr_nodes[MAX_EXPR_NODES];
static uint32_t g_expr_node_used;
static uint8_t g_expr_arena[MAX_EXPR_ARENA];
static uint32_t g_expr_arena_used;
static uint32_t g_expr_lists[ASCLEN];
static uint32_t g_expr_clists;

static LitNode g_lit_nodes[MAX_LIT_STRINGS];
static uint32_t g_lit_node_used;
static uint8_t g_lit_arena[MAX_LIT_TEXT];
static uint32_t g_lit_arena_used;
static uint32_t g_lit_lists[ASCLEN];
static uint32_t g_lit_clists;

static uint32_t g_flags;
static uint32_t g_casesen;
static uint32_t g_literal_mode;     /* 0 = unset, 1 = /L literal, 2 = /R regex */
static uint32_t g_invert;           /* /V grepvbuffer */
static uint32_t g_fsubdirs;         /* /S */
static uint32_t g_attrib;           /* /A:hex */
static uint32_t g_option_l;
static uint32_t g_option_r;
static uint32_t g_slash_c_count;
static uint32_t g_find_all;         /* find == findall in qmatch.c */

static uint32_t g_strcnt;
static uint32_t g_cchmin;
static uint32_t g_chmin;
static uint32_t g_chmax;
static uint32_t g_single_target_off;
static uint32_t g_single_target_len;

static uint32_t g_status;           /* 0 = match found, 1 = no match, 2 = error */
static uint32_t g_error_code;
static uint32_t g_out_len;
static uint32_t g_match_count;
static uint32_t g_line_count;
static uint32_t g_first_match_line;
static uint32_t g_first_match_offset;
static uint32_t g_last_match_offset;
static uint32_t g_search_finalized;

/* Byte helpers to avoid libc memcpy/memset emission */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void fill_bytes(uint8_t *dst, uint8_t val, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = val;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static void move_bytes_fwd(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    if (dst <= src) {
        for (i = 0u; i < n; i++) {
            dst[i] = src[i];
        }
    } else {
        i = n;
        while (i > 0u) {
            i--;
            dst[i] = src[i];
        }
    }
}

static uint32_t is_alpha(uint8_t c) {
    return ((c >= (uint8_t)'A' && c <= (uint8_t)'Z') ||
            (c >= (uint8_t)'a' && c <= (uint8_t)'z')) ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_alnum(uint8_t c) {
    return (is_alpha(c) || is_digit(c)) ? 1u : 0u;
}

static uint32_t is_upper(uint8_t c) {
    return (c >= (uint8_t)'A' && c <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t is_lower(uint8_t c) {
    return (c >= (uint8_t)'a' && c <= (uint8_t)'z') ? 1u : 0u;
}

static uint8_t to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint8_t to_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static int32_t hex_digit_val(uint8_t c) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        return (int32_t)(c - (uint8_t)'0');
    }
    if (c >= (uint8_t)'a' && c <= (uint8_t)'f') {
        return (int32_t)(c - (uint8_t)'a' + 10);
    }
    if (c >= (uint8_t)'A' && c <= (uint8_t)'F') {
        return (int32_t)(c - (uint8_t)'A' + 10);
    }
    return -1;
}

static void strnupr_buf(uint8_t *pch, uint32_t cch) {
    uint32_t i;
    for (i = 0u; i < cch; i++) {
        pch[i] = to_upper(pch[i]);
    }
}

static uint32_t cmp_bytes(const uint8_t *a, const uint8_t *b, uint32_t n, uint32_t casesen) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        uint8_t ca = a[i];
        uint8_t cb = b[i];
        if (!casesen) {
            ca = to_upper(ca);
            cb = to_upper(cb);
        }
        if (ca != cb) {
            return 0u;
        }
    }
    return 1u;
}

/* bitset from base/fs/utils/findstr/qmatch.c */
static void bitset(uint8_t *bitvec, uint32_t first, uint32_t last, uint32_t bitval) {
    uint32_t bitno;
    uint32_t idx;
    if (first > last || last >= ASCLEN) {
        return;
    }
    idx = first >> 3u;
    bitno = first & 7u;
    while (first <= last) {
        if (bitno == 0u && first + 8u <= last) {
            bitvec[idx++] = bitval ? 0xFFu : 0x00u;
            first += 8u;
            continue;
        }
        bitvec[idx] = (uint8_t)((bitvec[idx] & (uint8_t)(~(1u << bitno))) |
                                (uint8_t)(bitval << bitno));
        bitno++;
        if (bitno == 8u) {
            idx++;
            bitno = 0u;
        }
        first++;
    }
}

static uint32_t is_special_meta(uint8_t c) {
    return (c == (uint8_t)'.' || c == (uint8_t)'\\' ||
            c == (uint8_t)'[' || c == (uint8_t)'*') ? 1u : 0u;
}

/* istoken from base/fs/utils/findstr/qmatch.c */
static uint32_t istoken_impl(const uint8_t *s, uint32_t n) {
    uint32_t i;
    if (n >= 2u && s[0] == (uint8_t)'\\' && s[1] == (uint8_t)'<') {
        return 1u;
    }
    i = 0u;
    while (i < n) {
        if (s[i] == (uint8_t)'\\') {
            if (i + 1u < n && i + 2u == n && s[i + 1u] == (uint8_t)'>') {
                return 1u;
            }
            i += 2u;
        } else {
            i++;
        }
    }
    return 0u;
}

/*
 * exprparse from base/fs/utils/findstr/qmatch.c.
 * Parses raw pattern at p[0..plen) into g_tmp_parse[0..*out_len).
 * Returns 1 on success, 0 on malformed pattern or overflow.
 */
static uint32_t exprparse_into_tmp(const uint8_t *p_in, uint32_t plen,
                                   uint32_t casesen, uint32_t *out_len) {
    uint8_t raw[PATMAX];
    uint32_t pi;
    uint32_t cp;
    uint32_t i;
    uint32_t j;
    uint32_t n;
    uint32_t bitval;
    uint32_t x;
    int32_t last_esc;

    if (plen >= PATMAX) {
        g_error_code = FS_ERR_INVALID_PATTERN;
        return 0u;
    }
    copy_bytes(raw, p_in, plen);
    raw[plen] = 0u;
    if (!casesen) {
        strnupr_buf(raw, plen);
    }

    pi = 0u;
    cp = 0u;
    if (pi < plen && raw[pi] == (uint8_t)'^') {
        g_tmp_parse[cp++] = raw[pi++];
    }

    while (pi < plen) {
        last_esc = -2;
        n = 0u;
        for (;;) {
            while (pi + n < plen && !is_special_meta(raw[pi + n])) {
                n++;
            }
            if (pi + n >= plen || raw[pi + n] != (uint8_t)'\\') {
                break;
            }
            last_esc = (int32_t)n;
            n++;
            if (pi + n >= plen) {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
            n++;
        }

        if (pi + n < plen && raw[pi + n] == (uint8_t)'*') {
            if (n == 0u) {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
            n--;
            if (last_esc == (int32_t)n - 1) {
                n = (uint32_t)last_esc;
            }
        }

        if (n > 0u) {
            if (cp + n + 2u >= PATMAX) {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
            if (n == 1u || (n == 2u && raw[pi] == (uint8_t)'\\')) {
                g_tmp_parse[cp++] = (uint8_t)T_SINGLE;
                if (raw[pi] == (uint8_t)'\\') {
                    pi++;
                }
                g_tmp_parse[cp++] = raw[pi++];
            } else {
                uint32_t len_pos;
                uint32_t rem = n;
                g_tmp_parse[cp++] = (uint8_t)T_STRING;
                len_pos = cp++;
                while (rem > 0u) {
                    if (raw[pi] == (uint8_t)'\\') {
                        pi++;
                        rem--;
                        if (rem == 0u) {
                            break;
                        }
                    }
                    g_tmp_parse[cp++] = raw[pi++];
                    rem--;
                }
                g_tmp_parse[len_pos] = (uint8_t)(cp - len_pos - 1u);
            }
        }

        if (pi >= plen) {
            break;
        }

        if (raw[pi] == (uint8_t)'.') {
            if (cp + 2u >= PATMAX) {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
            pi++;
            if (pi < plen && raw[pi] == (uint8_t)'*') {
                pi++;
                g_tmp_parse[cp++] = (uint8_t)T_STAR;
            }
            g_tmp_parse[cp++] = (uint8_t)T_ANY;
            continue;
        }

        if (raw[pi] == (uint8_t)'[') {
            uint32_t class_tok_pos;
            pi++;
            if (pi >= plen) {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
            if (cp + 2u + CLASS_BYTES >= PATMAX) {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
            class_tok_pos = cp;
            g_tmp_parse[cp++] = (uint8_t)T_CLASS;
            zero_bytes(&g_tmp_parse[cp], CLASS_BYTES);
            bitval = 1u;
            if (raw[pi] == (uint8_t)'^') {
                pi++;
                fill_bytes(&g_tmp_parse[cp], 0xFFu, CLASS_BYTES);
                bitset(&g_tmp_parse[cp], EOS, EOS, 0u);
                bitset(&g_tmp_parse[cp], EOS2, EOS2, 0u);
                bitval = 0u;
            }
            while (pi < plen && raw[pi] != (uint8_t)']') {
                if (raw[pi] == (uint8_t)'\\') {
                    pi++;
                    if (pi >= plen) {
                        g_error_code = FS_ERR_INVALID_PATTERN;
                        return 0u;
                    }
                }
                i = raw[pi++];
                if (pi < plen && raw[pi] == (uint8_t)'-' &&
                    pi + 1u < plen && raw[pi + 1u] != (uint8_t)']') {
                    pi++;
                    if (raw[pi] == (uint8_t)'\\' && pi + 1u < plen) {
                        pi++;
                    }
                    j = raw[pi++];
                } else {
                    j = i;
                }
                if (i <= j) {
                    for (x = i; x <= j && x < ASCLEN; x++) {
                        bitset(&g_tmp_parse[cp], x, x, bitval);
                        if (!casesen) {
                            if (is_upper((uint8_t)x)) {
                                uint32_t lx = (uint32_t)to_lower((uint8_t)x);
                                bitset(&g_tmp_parse[cp], lx, lx, bitval);
                            } else if (is_lower((uint8_t)x)) {
                                uint32_t ux = (uint32_t)to_upper((uint8_t)x);
                                bitset(&g_tmp_parse[cp], ux, ux, bitval);
                            }
                        }
                    }
                }
            }
            if (pi >= plen || raw[pi] != (uint8_t)']') {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
            pi++;
            if (pi < plen && raw[pi] == (uint8_t)'*') {
                move_bytes_fwd(&g_tmp_parse[class_tok_pos + 1u],
                               &g_tmp_parse[class_tok_pos],
                               CLASS_BYTES + 1u);
                g_tmp_parse[class_tok_pos] = (uint8_t)T_STAR;
                cp++;
                pi++;
            }
            cp += CLASS_BYTES;
            continue;
        }

        /* Repeated single character: x* */
        if (cp + 3u >= PATMAX) {
            g_error_code = FS_ERR_INVALID_PATTERN;
            return 0u;
        }
        g_tmp_parse[cp++] = (uint8_t)T_STAR;
        g_tmp_parse[cp++] = (uint8_t)T_SINGLE;
        if (raw[pi] == (uint8_t)'\\') {
            pi++;
            if (pi >= plen) {
                g_error_code = FS_ERR_INVALID_PATTERN;
                return 0u;
            }
        }
        g_tmp_parse[cp++] = raw[pi++];
        if (pi >= plen || raw[pi] != (uint8_t)'*') {
            g_error_code = FS_ERR_INVALID_PATTERN;
            return 0u;
        }
        pi++;
    }

    if (cp >= PATMAX) {
        g_error_code = FS_ERR_INVALID_PATTERN;
        return 0u;
    }
    g_tmp_parse[cp++] = (uint8_t)T_END;
    *out_len = cp;
    return 1u;
}

/* isexpr from base/fs/utils/findstr/qmatch.c */
static uint32_t isexpr_impl(const uint8_t *s, uint32_t n) {
    uint32_t parsed_len = 0u;
    uint32_t cp;
    uint32_t status = 1u;
    if (istoken_impl(s, n)) {
        return 1u;
    }
    if (n > 0u && s[n - 1u] == (uint8_t)'$') {
        return 1u;
    }
    if (!exprparse_into_tmp(s, n, g_casesen, &parsed_len)) {
        return 0u;
    }
    if (parsed_len > 0u && g_tmp_parse[0] != (uint8_t)'^' && g_tmp_parse[0] != (uint8_t)T_END) {
        status = 0u;
        cp = 0u;
        while (!status && g_tmp_parse[cp] != (uint8_t)T_END) {
            uint8_t tok = g_tmp_parse[cp++];
            switch (tok) {
                case T_STAR:
                case T_CLASS:
                case T_ANY:
                    status = 1u;
                    break;
                case T_SINGLE:
                    cp++;
                    break;
                case T_STRING:
                    cp += (uint32_t)g_tmp_parse[cp] + 1u;
                    break;
                default:
                    return status;
            }
        }
    }
    return status;
}

/* simpleprefix from base/fs/utils/findstr/qmatch.c */
static uint32_t simpleprefix(const uint8_t *buf, uint32_t buf_len,
                             uint32_t s_pos, const uint8_t *pat,
                             uint32_t *pp_pos, uint32_t casesen,
                             uint32_t *out_pos) {
    uint32_t p = *pp_pos;
    uint32_t s = s_pos;
    while (pat[p] != (uint8_t)T_END && pat[p] != (uint8_t)T_STAR) {
        uint8_t tok = pat[p++];
        switch (tok) {
            case T_STRING: {
                uint32_t slen = pat[p++];
                if (s + slen > buf_len) {
                    return 0u;
                }
                if (!cmp_bytes(&buf[s], &pat[p], slen, casesen)) {
                    return 0u;
                }
                s += slen;
                p += slen;
                break;
            }
            case T_SINGLE: {
                uint8_t c;
                if (s >= buf_len) {
                    return 0u;
                }
                c = buf[s++];
                if (!casesen) {
                    c = to_upper(c);
                }
                if (c != pat[p++]) {
                    return 0u;
                }
                break;
            }
            case T_CLASS: {
                uint8_t c;
                if (s >= buf_len) {
                    return 0u;
                }
                c = buf[s];
                if (!(pat[p + (c >> 3u)] & (uint8_t)(1u << (c & 7u)))) {
                    return 0u;
                }
                p += CLASS_BYTES;
                s++;
                break;
            }
            case T_ANY: {
                uint8_t c;
                if (s >= buf_len) {
                    return 0u;
                }
                c = buf[s];
                if (c == EOS || c == EOS2) {
                    return 0u;
                }
                s++;
                break;
            }
            default:
                return 0u;
        }
    }
    *pp_pos = p;
    *out_pos = s;
    return 1u;
}

/* Bounded recursive match from base/fs/utils/findstr/qmatch.c */
static uint32_t match_pattern(const uint8_t *buf, uint32_t buf_len,
                              uint32_t s_pos, const uint8_t *pat,
                              uint32_t p_pos, uint32_t casesen,
                              uint32_t depth) {
    uint32_t s = s_pos;
    uint32_t p = p_pos;
    uint32_t q;
    uint32_t r;
    uint8_t tok;

    if (depth > MAX_MATCH_DEPTH) {
        return 0u;
    }

    if (pat[p] != (uint8_t)T_END && pat[p] != (uint8_t)T_STAR) {
        if (!simpleprefix(buf, buf_len, s, pat, &p, casesen, &s)) {
            return 0u;
        }
    }

    if (pat[p++] == (uint8_t)T_END) {
        return 1u;
    }

    q = p;
    tok = pat[q++];
    if (tok >= 6u) {
        return 0u;
    }
    r = p + g_toklen[tok];

    switch (tok) {
        case T_ANY:
            while (!match_pattern(buf, buf_len, s, pat, r, casesen, depth + 1u)) {
                if (s >= buf_len || buf[s] == EOS || buf[s] == EOS2) {
                    return 0u;
                }
                s++;
            }
            return 1u;
        case T_SINGLE:
            while (!match_pattern(buf, buf_len, s, pat, r, casesen, depth + 1u)) {
                uint8_t c;
                if (s >= buf_len) {
                    return 0u;
                }
                c = buf[s++];
                if (!casesen) {
                    c = to_upper(c);
                }
                if (c != pat[q]) {
                    return 0u;
                }
            }
            return 1u;
        case T_CLASS:
            while (!match_pattern(buf, buf_len, s, pat, r, casesen, depth + 1u)) {
                uint8_t c;
                if (s >= buf_len) {
                    return 0u;
                }
                c = buf[s];
                if (!(pat[q + (c >> 3u)] & (uint8_t)(1u << (c & 7u)))) {
                    return 0u;
                }
                s++;
            }
            return 1u;
        default:
            return 0u;
    }
}

/* get1stcharset from base/fs/utils/findstr/qmatch.c */
static uint32_t get1stcharset(const uint8_t *pat, uint32_t start_off, uint8_t *bitvec) {
    uint32_t e = start_off;
    uint32_t cp;
    uint32_t i;
    uint32_t star;
    if (pat[e] == (uint8_t)'^') {
        e++;
    }
    zero_bytes(bitvec, CLASS_BYTES);
    cp = e;
    while (pat[e] != (uint8_t)T_END) {
        star = 0u;
        if (pat[e] == (uint8_t)T_STAR) {
            star = 1u;
            e++;
        }
        switch (pat[e++]) {
            case T_STRING:
                if (star || pat[e] == 0u) {
                    return cp;
                }
                e++;
                bitset(bitvec, pat[e], pat[e], 1u);
                e++;
                break;
            case T_SINGLE:
                bitset(bitvec, pat[e], pat[e], 1u);
                e++;
                break;
            case T_ANY:
                fill_bytes(bitvec, 0xFFu, CLASS_BYTES);
                bitset(bitvec, EOS, EOS, 0u);
                bitset(bitvec, EOS2, EOS2, 0u);
                break;
            case T_CLASS:
                for (i = 0u; i < CLASS_BYTES; i++) {
                    bitvec[i] |= pat[e++];
                }
                break;
            default:
                return cp;
        }
        if (!star) {
            break;
        }
        cp = e;
    }
    return cp;
}

static void addexpr_impl(const uint8_t *e, uint32_t n);

/* addtoken from base/fs/utils/findstr/qmatch.c */
static void addtoken_impl(const uint8_t *e, uint32_t n) {
    static const uint8_t achpref[] = "^";
    static const uint8_t achprefsuf[] = "[^A-Za-z0-9_]";
    static const uint8_t achsuf[] = "$";
    uint32_t prefsuf_len = 13u;

    if (n < 2u || n + prefsuf_len >= BUFLEN) {
        g_error_code = FS_ERR_INVALID_PATTERN;
        return;
    }

    if (e[0] == (uint8_t)'\\' && e[1] == (uint8_t)'<') {
        if (!(g_flags & BEGLINE)) {
            copy_bytes(g_tmp_token, achprefsuf, prefsuf_len);
            copy_bytes(&g_tmp_token[prefsuf_len], &e[2], n - 2u);
            addexpr_impl(g_tmp_token, prefsuf_len + n - 2u);
        }
        copy_bytes(g_tmp_token, achpref, 1u);
        copy_bytes(&g_tmp_token[1], &e[2], n - 2u);
        addexpr_impl(g_tmp_token, n - 1u);
        return;
    }

    if (e[n - 2u] == (uint8_t)'\\' && e[n - 1u] == (uint8_t)'>') {
        if (!(g_flags & ENDLINE)) {
            copy_bytes(g_tmp_token, e, n - 2u);
            copy_bytes(&g_tmp_token[n - 2u], achprefsuf, prefsuf_len);
            addexpr_impl(g_tmp_token, n - 2u + prefsuf_len);
        }
        copy_bytes(g_tmp_token, e, n - 2u);
        copy_bytes(&g_tmp_token[n - 2u], achsuf, 1u);
        addexpr_impl(g_tmp_token, n - 1u);
    }
}

/* addexpr from base/fs/utils/findstr/qmatch.c */
static void addexpr_impl(const uint8_t *e, uint32_t n) {
    uint32_t i;
    int32_t last_esc;
    uint32_t locflags;
    uint32_t work_len;
    uint32_t parsed_len = 0u;
    uint32_t pat_off;
    uint32_t first_off;
    uint32_t j;
    uint8_t work[BUFLEN];

    if (g_find_all) {
        return;
    }
    if (istoken_impl(e, n)) {
        addtoken_impl(e, n);
        return;
    }

    locflags = g_flags;
    if (n > 0u && e[0] == (uint8_t)'^') {
        locflags |= BEGLINE;
    }

    last_esc = -2;
    for (i = 0u; i + 1u < n; i++) {
        if (e[i] == (uint8_t)'\\') {
            last_esc = (int32_t)i;
            i++;
        }
    }
    if (n > 0u && e[n - 1u] == (uint8_t)'$' && last_esc != (int32_t)n - 2) {
        n--;
        locflags |= ENDLINE;
    }
    if (n + 2u >= BUFLEN) {
        g_error_code = FS_ERR_STRING_TOO_LONG;
        return;
    }
    copy_bytes(work, e, n);
    work_len = n;
    if (locflags & ENDLINE) {
        work[work_len++] = EOS;
    }
    work[work_len] = 0u;

    if (!exprparse_into_tmp(work, work_len, g_casesen, &parsed_len)) {
        return;
    }
    if (g_expr_arena_used + parsed_len > MAX_EXPR_ARENA) {
        g_error_code = FS_ERR_POOL_EXHAUSTED;
        return;
    }
    pat_off = g_expr_arena_used;
    copy_bytes(&g_expr_arena[pat_off], g_tmp_parse, parsed_len);
    g_expr_arena_used += parsed_len;

    g_strcnt++;
    first_off = pat_off;
    if (!(locflags & BEGLINE)) {
        first_off = get1stcharset(g_expr_arena, pat_off, g_tmp_bitvec);
    }
    get1stcharset(g_expr_arena, first_off, g_tmp_bitvec);
    if (g_expr_arena[first_off] == (uint8_t)T_END) {
        g_find_all = 1u;
        return;
    }

    for (j = 0u; j < ASCLEN; j++) {
        if (g_tmp_bitvec[j >> 3u] & (uint8_t)(1u << (j & 7u))) {
            uint32_t list_idx = (uint32_t)g_transtab[j];
            uint32_t node_idx;
            if (g_expr_node_used >= MAX_EXPR_NODES) {
                g_error_code = FS_ERR_POOL_EXHAUSTED;
                return;
            }
            if (list_idx == 0u) {
                if (g_expr_clists >= ASCLEN) {
                    g_error_code = FS_ERR_TOO_MANY_LISTS;
                    return;
                }
                list_idx = g_expr_clists++;
                g_expr_lists[list_idx] = 0u;
                g_transtab[j] = (uint8_t)list_idx;
                if (!g_casesen && is_alpha((uint8_t)j)) {
                    uint8_t other = is_upper((uint8_t)j) ? to_lower((uint8_t)j) : to_upper((uint8_t)j);
                    g_transtab[other] = (uint8_t)list_idx;
                }
            }
            node_idx = ++g_expr_node_used;
            g_expr_nodes[node_idx - 1u].ex_pat_off = first_off;
            g_expr_nodes[node_idx - 1u].ex_next = g_expr_lists[list_idx];
            g_expr_lists[list_idx] = node_idx;
        }
    }
}

/* maketd1 from base/fs/utils/findstr/findstr.c (Daniel Sunday QuickSearch) */
static void maketd1(const uint8_t *pch, uint32_t cch) {
    uint32_t i;
    if (cch > g_cchmin) {
        cch = g_cchmin;
    }
    for (i = 0u; i < cch; i++) {
        uint8_t ch = pch[i];
        uint32_t shift = g_cchmin - i;
        for (;;) {
            if ((uint32_t)ch < g_chmin) {
                g_chmin = (uint32_t)ch;
            }
            if ((uint32_t)ch > g_chmax) {
                g_chmax = (uint32_t)ch;
            }
            if (shift < (uint32_t)g_td1[ch]) {
                g_td1[ch] = (uint8_t)shift;
            }
            if (g_casesen || !is_alpha(ch) || is_lower(ch)) {
                break;
            }
            ch = to_lower(ch);
        }
    }
}

/* addstring from base/fs/utils/findstr/findstr.c */
static void addstring_impl(const uint8_t *s, uint32_t n) {
    uint32_t si = 0u;
    uint32_t ti = 0u;
    uint32_t list_idx;
    uint32_t node_idx;
    uint8_t first;

    if (n >= MAXSTRLEN) {
        g_error_code = FS_ERR_STRING_TOO_LONG;
        return;
    }
    while (si < n) {
        uint8_t c = s[si++];
        if (c == (uint8_t)'\\' && si < n && !is_alnum(s[si])) {
            c = s[si++];
        }
        g_tmp_target[ti++] = c;
    }
    if (g_flags & ENDLINE) {
        g_tmp_target[ti++] = EOS;
    }
    if (ti == 0u) {
        return;
    }
    if (!g_casesen) {
        strnupr_buf(g_tmp_target, ti);
    }
    if (g_lit_node_used >= MAX_LIT_STRINGS ||
        g_lit_arena_used + ti > MAX_LIT_TEXT) {
        g_error_code = FS_ERR_POOL_EXHAUSTED;
        return;
    }

    if (ti < g_cchmin) {
        g_cchmin = ti;
    }
    g_single_target_off = g_lit_arena_used;
    g_single_target_len = ti;
    copy_bytes(&g_lit_arena[g_lit_arena_used], g_tmp_target, ti);
    g_lit_arena_used += ti;

    first = g_tmp_target[0];
    list_idx = (uint32_t)g_transtab[first];
    if (list_idx == 0u) {
        if (g_lit_clists >= TRTABLEN / 2u) {
            g_error_code = FS_ERR_TOO_MANY_LISTS;
            return;
        }
        list_idx = g_lit_clists++;
        g_lit_lists[list_idx] = 0u;
        g_transtab[first] = (uint8_t)list_idx;
        if (!g_casesen && is_alpha(first)) {
            uint8_t other = is_upper(first) ? to_lower(first) : to_upper(first);
            g_transtab[other] = (uint8_t)list_idx;
        }
    }

    node_idx = ++g_lit_node_used;
    g_lit_nodes[node_idx - 1u].off = g_single_target_off;
    g_lit_nodes[node_idx - 1u].len = ti;
    g_lit_nodes[node_idx - 1u].next = g_lit_lists[list_idx];
    g_lit_lists[list_idx] = node_idx;
    g_strcnt++;
}

/* findone from base/fs/utils/findstr/findstr.c (QuickSearch single literal) */
static uint32_t findone_impl(const uint8_t *buf, uint32_t start, uint32_t end,
                             uint32_t *out_pos) {
    uint32_t pos = start;
    uint32_t tlen = g_single_target_len;
    const uint8_t *tgt = &g_lit_arena[g_single_target_off];

    if (tlen == 0u || end < start || (end - start) < tlen) {
        return 0u;
    }
    while (pos + tlen <= end) {
        uint32_t k;
        for (k = 0u; k < tlen; k++) {
            if (buf[pos + k] != tgt[k]) {
                break;
            }
        }
        if (k == tlen) {
            *out_pos = pos;
            return 1u;
        }
        if (pos + tlen < end) {
            uint32_t step = (uint32_t)g_td1[buf[pos + tlen]];
            pos += (step > 0u) ? step : 1u;
        } else {
            break;
        }
    }
    return 0u;
}

/* findlist from base/fs/utils/findstr/findstr.c (QuickSearch multi-string) */
static uint32_t findlist_impl(const uint8_t *buf, uint32_t start, uint32_t end,
                              uint32_t *out_pos) {
    uint32_t pos = start;
    if (g_cchmin == 0xFFFFFFFFu || g_cchmin == 0u || end < start ||
        (end - start) < g_cchmin) {
        return 0u;
    }
    while (pos + g_cchmin <= end) {
        uint32_t list_idx = (uint32_t)g_transtab[buf[pos]];
        if (list_idx != 0u) {
            uint32_t node_idx = g_lit_lists[list_idx];
            while (node_idx != 0u) {
                const LitNode *nd = &g_lit_nodes[node_idx - 1u];
                if (pos + nd->len <= end &&
                    cmp_bytes(&buf[pos], &g_lit_arena[nd->off], nd->len, g_casesen)) {
                    *out_pos = pos;
                    return 1u;
                }
                node_idx = nd->next;
            }
        }
        if (pos + g_cchmin < end) {
            uint32_t step = (uint32_t)g_td1[buf[pos + g_cchmin]];
            pos += (step > 0u) ? step : 1u;
        } else {
            break;
        }
    }
    return 0u;
}

/* findexpr from base/fs/utils/findstr/qmatch.c */
static uint32_t findexpr_impl(const uint8_t *buf, uint32_t buf_begin,
                              uint32_t start, uint32_t end,
                              uint32_t *out_pos) {
    uint32_t pos = start;
    if (g_find_all) {
        if (start < end) {
            *out_pos = start;
            return 1u;
        }
        return 0u;
    }
    while (pos < end) {
        uint32_t list_idx = (uint32_t)g_transtab[buf[pos]];
        if (list_idx != 0u) {
            uint32_t node_idx = g_expr_lists[list_idx];
            while (node_idx != 0u) {
                const ExprNode *ex = &g_expr_nodes[node_idx - 1u];
                uint32_t p_off = ex->ex_pat_off;
                node_idx = ex->ex_next;
                if (g_expr_arena[p_off] == (uint8_t)'^') {
                    p_off++;
                    if (pos > buf_begin && buf[pos - 1u] != EOS2) {
                        continue;
                    }
                }
                if (match_pattern(buf, end, pos, g_expr_arena, p_off, g_casesen, 0u)) {
                    *out_pos = pos;
                    return 1u;
                }
            }
        }
        pos++;
    }
    return 0u;
}

static uint32_t find_next(const uint8_t *buf, uint32_t buf_begin,
                          uint32_t start, uint32_t end, uint32_t *out_pos) {
    if (g_literal_mode == 2u) {
        return findexpr_impl(buf, buf_begin, start, end, out_pos);
    }
    if (g_strcnt == 1u && g_casesen) {
        return findone_impl(buf, start, end, out_pos);
    }
    return findlist_impl(buf, start, end, out_pos);
}

static void out_append_bytes(const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n && g_out_len < MAX_OUT_BUF; i++) {
        g_out_buf[g_out_len++] = src[i];
    }
}

static void out_append_u32(uint32_t v) {
    uint8_t tmp[12];
    uint32_t len = 0u;
    uint32_t i;
    if (v == 0u) {
        tmp[len++] = (uint8_t)'0';
    } else {
        while (v > 0u && len < 12u) {
            tmp[len++] = (uint8_t)((uint8_t)'0' + (uint8_t)(v % 10u));
            v /= 10u;
        }
    }
    for (i = len; i > 0u; i--) {
        if (g_out_len < MAX_OUT_BUF) {
            g_out_buf[g_out_len++] = tmp[i - 1u];
        }
    }
}

static void out_append_char(uint8_t c) {
    if (g_out_len < MAX_OUT_BUF) {
        g_out_buf[g_out_len++] = c;
    }
}

static uint32_t check_printable(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        uint8_t c = buf[i];
        if (c < 32u) {
            if (c != (uint8_t)'\b' && c != (uint8_t)'\t' &&
                c != (uint8_t)'\v' && c != (uint8_t)'\r' &&
                c != (uint8_t)'\n' && c != (uint8_t)'\f' &&
                c != 0x1Au) {
                return 0u;
            }
        }
    }
    return 1u;
}

static uint32_t line_start_of(const uint8_t *buf, uint32_t pos) {
    while (pos > 0u && buf[pos - 1u] != EOS2) {
        pos--;
    }
    return pos;
}

static uint32_t line_end_after(const uint8_t *buf, uint32_t pos, uint32_t end) {
    while (pos < end && buf[pos] != EOS2) {
        pos++;
    }
    if (pos < end && buf[pos] == EOS2) {
        pos++;
    }
    return pos;
}

static uint32_t count_lines_range(const uint8_t *buf, uint32_t a, uint32_t b) {
    uint32_t cnt = 0u;
    uint32_t i;
    for (i = a; i < b; i++) {
        if (buf[i] == EOS2) {
            cnt++;
        }
    }
    return cnt;
}

static void emit_matched_line(const uint8_t *buf, uint32_t lstart,
                              uint32_t lend, uint32_t lineno) {
    if (g_flags & LINENOS) {
        out_append_u32(lineno);
        out_append_char((uint8_t)':');
    }
    if (g_flags & SEEKOFF) {
        out_append_u32(lstart);
        out_append_char((uint8_t)':');
    }
    out_append_bytes(&buf[lstart], lend - lstart);
}

static uint32_t streq_ci(const uint8_t *s, uint32_t slen, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= slen) {
            return 0u;
        }
        if (to_upper(s[i]) != to_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

/* ==================== Exported WASM API ==================== */

WASM_EXPORT uint32_t findstr_get_cmd_buf(void) {
    return (uint32_t)(uintptr_t)g_cmd_buf;
}

WASM_EXPORT uint32_t findstr_get_pat_buf(void) {
    return (uint32_t)(uintptr_t)g_pat_buf;
}

WASM_EXPORT uint32_t findstr_get_data_buf(void) {
    return (uint32_t)(uintptr_t)g_data_buf;
}

WASM_EXPORT uint32_t findstr_get_out_buf(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT void findstr_reset(void) {
    uint32_t i;
    fill_bytes(g_td1, 1u, TRTABLEN);
    zero_bytes(g_transtab, TRTABLEN);
    for (i = 0u; i < ASCLEN; i++) {
        g_expr_lists[i] = 0u;
        g_lit_lists[i] = 0u;
    }
    g_expr_node_used = 0u;
    g_expr_arena_used = 0u;
    g_expr_clists = 1u;
    g_lit_node_used = 0u;
    g_lit_arena_used = 0u;
    g_lit_clists = 1u;

    g_flags = 0u;
    g_casesen = 1u;
    g_literal_mode = 0u;
    g_invert = 0u;
    g_fsubdirs = 0u;
    g_attrib = 0u;
    g_option_l = 0u;
    g_option_r = 0u;
    g_slash_c_count = 0u;
    g_find_all = 0u;

    g_strcnt = 0u;
    g_cchmin = 0xFFFFFFFFu;
    g_chmin = 0xFFFFFFFFu;
    g_chmax = 0u;
    g_single_target_off = 0u;
    g_single_target_len = 0u;

    g_status = 1u;
    g_error_code = FS_ERR_NONE;
    g_out_len = 0u;
    g_match_count = 0u;
    g_line_count = 0u;
    g_first_match_line = 0u;
    g_first_match_offset = 0u;
    g_last_match_offset = 0u;
    g_search_finalized = 0u;
}

/*
 * Parse findstr.exe switches from g_cmd_buf[0..cmd_len).
 * Returns 0 on success, 1 on /? help request, 2 on error.
 */
WASM_EXPORT uint32_t findstr_parse_switches(uint32_t cmd_len) {
    uint32_t pos = 0u;
    if (cmd_len > MAX_CMD_BUF) {
        cmd_len = MAX_CMD_BUF;
    }

    while (pos < cmd_len) {
        uint32_t tok_start;
        uint32_t tok_end;
        uint32_t p;

        while (pos < cmd_len && is_space(g_cmd_buf[pos])) {
            pos++;
        }
        if (pos >= cmd_len) {
            break;
        }
        if (g_cmd_buf[pos] != (uint8_t)'/' && g_cmd_buf[pos] != (uint8_t)'-') {
            break;
        }
        tok_start = pos;
        while (pos < cmd_len && !is_space(g_cmd_buf[pos])) {
            pos++;
        }
        tok_end = pos;
        p = tok_start + 1u;
        while (p < tok_end) {
            uint8_t ch = g_cmd_buf[p];
            switch (ch) {
                case '?':
                    return 1u;
                case 'b': case 'B':
                    g_flags |= BEGLINE;
                    p++;
                    break;
                case 'e': case 'E':
                    g_flags |= ENDLINE;
                    p++;
                    break;
                case 'i': case 'I':
                    g_casesen = 0u;
                    p++;
                    break;
                case 'l': case 'L':
                    g_literal_mode = 1u;
                    g_option_l = 1u;
                    p++;
                    break;
                case 'm': case 'M':
                    g_flags |= NAMEONLY;
                    p++;
                    break;
                case 'n': case 'N':
                    g_flags |= LINENOS;
                    p++;
                    break;
                case 'o': case 'O':
                    if (streq_ci(&g_cmd_buf[p], tok_end - p, "OFFLINE")) {
                        g_flags |= OFFLINE_FILES;
                        p += 7u;
                    } else if (streq_ci(&g_cmd_buf[p], tok_end - p, "OFF")) {
                        g_flags |= OFFLINE_FILES;
                        p += 3u;
                    } else {
                        g_flags |= SEEKOFF;
                        p++;
                    }
                    break;
                case 'p': case 'P':
                    g_flags |= PRINTABLE_ONLY;
                    p++;
                    break;
                case 'r': case 'R':
                    g_literal_mode = 2u;
                    g_option_r = 1u;
                    p++;
                    break;
                case 's': case 'S':
                    g_fsubdirs = 1u;
                    p++;
                    break;
                case 'v': case 'V':
                    g_invert = 1u;
                    p++;
                    break;
                case 'x': case 'X':
                    g_flags |= (BEGLINE | ENDLINE);
                    p++;
                    break;
                default:
                    if (p + 1u < tok_end && g_cmd_buf[p + 1u] == (uint8_t)':') {
                        uint8_t sw = to_upper(ch);
                        p += 2u;
                        if (p >= tok_end) {
                            g_error_code = FS_ERR_MISSING_ARG;
                            return 2u;
                        }
                        if (sw == (uint8_t)'C') {
                            if (g_slash_c_count >= MAX_SLASH_C_OPTION) {
                                g_error_code = FS_ERR_TOO_MANY_SLASH_C;
                                return 2u;
                            }
                            g_slash_c_count++;
                            g_literal_mode = 1u;
                            p = tok_end;
                        } else if (sw == (uint8_t)'A') {
                            uint32_t val = 0u;
                            while (p < tok_end) {
                                int32_t dv = hex_digit_val(g_cmd_buf[p]);
                                if (dv < 0) {
                                    break;
                                }
                                val = (val << 4u) + (uint32_t)dv;
                                p++;
                            }
                            g_attrib = val;
                        } else {
                            p = tok_end;
                        }
                    } else {
                        p++;
                    }
                    break;
            }
        }
    }

    if (g_option_l && g_option_r) {
        g_error_code = FS_ERR_CONFLICT_LR;
        return 2u;
    }
    if (g_option_l) {
        g_literal_mode = 1u;
    } else if (g_option_r) {
        g_literal_mode = 2u;
    }
    return 0u;
}

WASM_EXPORT void findstr_set_flags(uint32_t flags, uint32_t casesen,
                                   uint32_t literal_mode, uint32_t invert_mode) {
    g_flags = flags;
    g_casesen = casesen ? 1u : 0u;
    g_literal_mode = literal_mode;
    g_invert = invert_mode ? 1u : 0u;
}

WASM_EXPORT uint32_t findstr_add_pattern(uint32_t pat_len) {
    uint32_t prev_err = g_error_code;
    if (pat_len > MAX_PAT_BUF) {
        pat_len = MAX_PAT_BUF;
    }
    if (g_literal_mode == 0u) {
        g_literal_mode = isexpr_impl(g_pat_buf, pat_len) ? 2u : 1u;
    }
    g_error_code = FS_ERR_NONE;
    if (g_literal_mode == 2u) {
        addexpr_impl(g_pat_buf, pat_len);
    } else {
        addstring_impl(g_pat_buf, pat_len);
    }
    if (g_error_code != FS_ERR_NONE) {
        return 0u;
    }
    g_error_code = prev_err;
    g_search_finalized = 0u;
    return 1u;
}

WASM_EXPORT uint32_t findstr_finalize_patterns(void) {
    uint32_t i;
    if (g_strcnt == 0u && !g_find_all) {
        g_error_code = FS_ERR_NO_SEARCH_STRINGS;
        return 0u;
    }
    if (g_literal_mode != 2u) {
        uint8_t init_shift = (g_cchmin < 254u) ? (uint8_t)(g_cchmin + 1u) : 255u;
        fill_bytes(g_td1, init_shift, TRTABLEN);
        for (i = 0u; i < g_lit_node_used; i++) {
            maketd1(&g_lit_arena[g_lit_nodes[i].off], g_lit_nodes[i].len);
        }
    }
    g_search_finalized = 1u;
    return g_strcnt;
}

/*
 * Search g_data_buf[0..data_len) using grepbuffer / grepvbuffer semantics.
 * Returns 0 if match found, 1 if no match, 2 on error.
 */
WASM_EXPORT uint32_t findstr_search(uint32_t data_len) {
    uint32_t cp = 0u;
    uint32_t lastmatch = 0u;
    uint32_t lineno = 1u;
    uint32_t found_pos = 0u;

    if (data_len > MAX_DATA_BUF) {
        data_len = MAX_DATA_BUF;
    }
    g_out_len = 0u;
    g_match_count = 0u;
    g_first_match_line = 0u;
    g_first_match_offset = 0u;
    g_last_match_offset = 0u;
    g_status = 1u;

    if (!g_search_finalized) {
        if (findstr_finalize_patterns() == 0u && !g_find_all) {
            return 2u;
        }
    }

    if ((g_flags & PRINTABLE_ONLY) && !check_printable(g_data_buf, data_len)) {
        g_line_count = 0u;
        return 1u;
    }

    if (!g_invert) {
        /* grepbuffer */
        while (find_next(g_data_buf, 0u, cp, data_len, &found_pos)) {
            uint32_t lstart;
            uint32_t lend;
            if ((g_flags & BEGLINE) && found_pos > 0u && g_data_buf[found_pos - 1u] != EOS2) {
                cp = line_end_after(g_data_buf, found_pos, data_len);
                continue;
            }
            lstart = line_start_of(g_data_buf, found_pos);
            lend = line_end_after(g_data_buf, lstart, data_len);
            lineno += count_lines_range(g_data_buf, lastmatch, lstart);
            lastmatch = lstart;

            g_status = 0u;
            g_match_count++;
            if (g_match_count == 1u) {
                g_first_match_line = lineno;
                g_first_match_offset = found_pos;
            }
            g_last_match_offset = found_pos;

            if (!(g_flags & NAMEONLY)) {
                emit_matched_line(g_data_buf, lstart, lend, lineno);
            }
            cp = lend;
        }
        lineno += count_lines_range(g_data_buf, lastmatch, data_len);
        g_line_count = lineno;
    } else {
        /* grepvbuffer */
        while (find_next(g_data_buf, 0u, cp, data_len, &found_pos)) {
            uint32_t lstart;
            uint32_t lend;
            if ((g_flags & BEGLINE) && found_pos > 0u && g_data_buf[found_pos - 1u] != EOS2) {
                cp = line_end_after(g_data_buf, found_pos, data_len);
                continue;
            }
            lstart = line_start_of(g_data_buf, found_pos);
            lend = line_end_after(g_data_buf, lstart, data_len);
            if (lstart > lastmatch) {
                uint32_t u = lastmatch;
                while (u < lstart) {
                    uint32_t uend = line_end_after(g_data_buf, u, lstart);
                    g_status = 0u;
                    g_match_count++;
                    if (g_match_count == 1u) {
                        g_first_match_line = lineno;
                        g_first_match_offset = u;
                    }
                    g_last_match_offset = u;
                    if (!(g_flags & NAMEONLY)) {
                        emit_matched_line(g_data_buf, u, uend, lineno);
                    }
                    lineno++;
                    u = uend;
                }
            }
            cp = lend;
            lastmatch = lend;
            lineno++;
        }
        if (data_len > lastmatch) {
            uint32_t u = lastmatch;
            while (u < data_len) {
                uint32_t uend = line_end_after(g_data_buf, u, data_len);
                g_status = 0u;
                g_match_count++;
                if (g_match_count == 1u) {
                    g_first_match_line = lineno;
                    g_first_match_offset = u;
                }
                g_last_match_offset = u;
                if (!(g_flags & NAMEONLY)) {
                    emit_matched_line(g_data_buf, u, uend, lineno);
                }
                lineno++;
                u = uend;
            }
        }
        g_line_count = lineno;
    }

    return g_status;
}

WASM_EXPORT uint32_t findstr_match_line(uint32_t pat_len, uint32_t line_len,
                                        uint32_t is_regex, uint32_t case_sensitive) {
    uint32_t found = 0u;
    uint32_t pos = 0u;
    findstr_reset();
    g_casesen = case_sensitive ? 1u : 0u;
    g_literal_mode = is_regex ? 2u : 1u;
    if (!findstr_add_pattern(pat_len)) {
        return 0u;
    }
    if (findstr_finalize_patterns() == 0u && !g_find_all) {
        return 0u;
    }
    found = find_next(g_data_buf, 0u, 0u, line_len, &pos);
    if (found) {
        g_first_match_offset = pos;
        g_last_match_offset = pos;
    }
    return found;
}

WASM_EXPORT uint32_t findstr_is_expr(uint32_t pat_len) {
    if (pat_len > MAX_PAT_BUF) {
        pat_len = MAX_PAT_BUF;
    }
    return isexpr_impl(g_pat_buf, pat_len);
}

WASM_EXPORT uint32_t findstr_is_token(uint32_t pat_len) {
    if (pat_len > MAX_PAT_BUF) {
        pat_len = MAX_PAT_BUF;
    }
    return istoken_impl(g_pat_buf, pat_len);
}

WASM_EXPORT uint32_t findstr_get_flags(void) { return g_flags; }
WASM_EXPORT uint32_t findstr_get_casesen(void) { return g_casesen; }
WASM_EXPORT uint32_t findstr_get_invert(void) { return g_invert; }
WASM_EXPORT uint32_t findstr_get_fsubdirs(void) { return g_fsubdirs; }
WASM_EXPORT uint32_t findstr_get_literal_mode(void) { return g_literal_mode; }
WASM_EXPORT uint32_t findstr_get_attrib(void) { return g_attrib; }
WASM_EXPORT uint32_t findstr_get_strcnt(void) { return g_strcnt; }
WASM_EXPORT uint32_t findstr_get_match_count(void) { return g_match_count; }
WASM_EXPORT uint32_t findstr_get_line_count(void) { return g_line_count; }
WASM_EXPORT uint32_t findstr_get_first_match_line(void) { return g_first_match_line; }
WASM_EXPORT uint32_t findstr_get_first_match_offset(void) { return g_first_match_offset; }
WASM_EXPORT uint32_t findstr_get_last_match_offset(void) { return g_last_match_offset; }
WASM_EXPORT uint32_t findstr_get_out_len(void) { return g_out_len; }
WASM_EXPORT uint32_t findstr_get_error_code(void) { return g_error_code; }
WASM_EXPORT uint32_t findstr_get_td1(uint32_t ch) { return (uint32_t)g_td1[ch & 0xFFu]; }
