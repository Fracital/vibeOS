/*
 * RFC 6350 vCard and RFC 5545 iCalendar content-line parser, folder/unfolder,
 * text escaper, component nesting validator/walker, and RRULE parser in
 * standalone wasm32 C.
 *
 * Verified specification origins:
 *   - IETF RFC 6350: vCard Format Specification
 *       (content line syntax with optional group prefix, line folding and
 *        unfolding at 75 octets with UTF-8 boundary preservation, TEXT value
 *        escaping and unescaping, BEGIN:VCARD / END:VCARD)
 *   - IETF RFC 5545: Internet Calendaring and Scheduling Core Object
 *       Specification (iCalendar)
 *       (Section 3.1 content line syntax, CRLF+SP/HT folding/unfolding;
 *        Section 3.3.11 TEXT escaping: \n, \N, \,, \;, \\;
 *        Section 3.3.10 Recurrence Rule: FREQ, INTERVAL, COUNT, UNTIL,
 *        BYDAY, BYMONTHDAY, BYMONTH, WKST;
 *        Section 3.4/3.6 component nesting for VCALENDAR, VEVENT, VTODO,
 *        VALARM, VJOURNAL, VFREEBUSY, VTIMEZONE, STANDARD, DAYLIGHT)
 *
 * Standalone freestanding wasm32 build:
 *   - Zero imports, zero warnings, static pools only (safe for 64 KiB stack).
 *   - All 8-bit parameters and byte buffers use BYTE (uint8_t).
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

#define ICAL_OK                     0
#define ICAL_ERR_PARAM             (-1)
#define ICAL_ERR_BUF               (-2)
#define ICAL_ERR_HANDLE            (-3)
#define ICAL_ERR_NO_FREE_HANDLE    (-4)
#define ICAL_ERR_BAD_LINE          (-5)
#define ICAL_ERR_BAD_NAME          (-6)
#define ICAL_ERR_BAD_PARAM         (-7)
#define ICAL_ERR_UNCLOSED_QUOTE    (-8)
#define ICAL_ERR_BAD_ESCAPE        (-9)
#define ICAL_ERR_TOO_MANY_PARAMS   (-10)
#define ICAL_ERR_LINE_TOO_LONG     (-11)
#define ICAL_ERR_NESTING           (-12)
#define ICAL_ERR_MISMATCH_END      (-13)
#define ICAL_ERR_UNCLOSED_COMP     (-14)
#define ICAL_ERR_EMPTY_COMP_NAME   (-15)
#define ICAL_ERR_RRULE_NO_FREQ     (-16)
#define ICAL_ERR_RRULE_BAD_FREQ    (-17)
#define ICAL_ERR_RRULE_BAD_PART    (-18)
#define ICAL_ERR_RRULE_DUP_PART    (-19)
#define ICAL_ERR_RRULE_BAD_INT     (-20)
#define ICAL_ERR_RRULE_CONFLICT    (-21)
#define ICAL_ERR_RRULE_BAD_UNTIL   (-22)
#define ICAL_ERR_RRULE_BAD_BYDAY   (-23)
#define ICAL_ERR_RRULE_BAD_BYMDAY  (-24)
#define ICAL_ERR_RRULE_BAD_BYMONTH (-25)
#define ICAL_ERR_RRULE_BAD_WKST    (-26)
#define ICAL_ERR_RRULE_OVERFLOW    (-27)
#define ICAL_ERR_MAX_DEPTH         (-28)
#define ICAL_ERR_FOLD_WIDTH        (-29)

/* ---- Flags ---- */

#define ICAL_FLAG_ALLOW_LF_FOLD     0x0001u
#define ICAL_FLAG_LENIENT           0x0002u
#define ICAL_FLAG_ALLOW_EMPTY_LINE  0x0004u

/* ---- Parameter metadata flags ---- */

#define ICAL_PARAM_QUOTED           0x0001u
#define ICAL_PARAM_HAS_VALUE        0x0002u
#define ICAL_PARAM_MULTI_VALUE      0x0004u

/* ---- Walker event codes (non-negative) ---- */

#define ICAL_EVT_EOF                0
#define ICAL_EVT_BEGIN              1
#define ICAL_EVT_END                2
#define ICAL_EVT_PROP               3

/* ---- Component identifiers ---- */

#define ICAL_COMP_UNKNOWN           0u
#define ICAL_COMP_VCARD             1u
#define ICAL_COMP_VCALENDAR         2u
#define ICAL_COMP_VEVENT            3u
#define ICAL_COMP_VTODO             4u
#define ICAL_COMP_VALARM            5u
#define ICAL_COMP_VJOURNAL          6u
#define ICAL_COMP_VFREEBUSY         7u
#define ICAL_COMP_VTIMEZONE         8u
#define ICAL_COMP_STANDARD          9u
#define ICAL_COMP_DAYLIGHT          10u

/* ---- RRULE frequency identifiers ---- */

#define ICAL_FREQ_NONE              0u
#define ICAL_FREQ_SECONDLY          1u
#define ICAL_FREQ_MINUTELY          2u
#define ICAL_FREQ_HOURLY            3u
#define ICAL_FREQ_DAILY             4u
#define ICAL_FREQ_WEEKLY            5u
#define ICAL_FREQ_MONTHLY           6u
#define ICAL_FREQ_YEARLY            7u

/* ---- RRULE weekday identifiers ---- */

#define ICAL_WD_SU                  0u
#define ICAL_WD_MO                  1u
#define ICAL_WD_TU                  2u
#define ICAL_WD_WE                  3u
#define ICAL_WD_TH                  4u
#define ICAL_WD_FR                  5u
#define ICAL_WD_SA                  6u

/* ---- RRULE seen field bitmask ---- */

#define ICAL_SEEN_FREQ              0x0001u
#define ICAL_SEEN_INTERVAL          0x0002u
#define ICAL_SEEN_COUNT             0x0004u
#define ICAL_SEEN_UNTIL             0x0008u
#define ICAL_SEEN_BYDAY             0x0010u
#define ICAL_SEEN_BYMONTHDAY        0x0020u
#define ICAL_SEEN_BYMONTH           0x0040u
#define ICAL_SEEN_WKST              0x0080u

/* ---- Static pool capacities ---- */

#define ICAL_IN_BUF_CAP             (64u * 1024u)
#define ICAL_OUT_BUF_CAP            (64u * 1024u)
#define ICAL_AUX_BUF_CAP            (16u * 1024u)
#define ICAL_MAX_PARAMS             32u
#define ICAL_MAX_WALKERS            4u
#define ICAL_MAX_DEPTH              8u
#define ICAL_WALK_LINE_CAP          (16u * 1024u)
#define ICAL_MAX_BYDAY              64u
#define ICAL_MAX_BYMONTHDAY         32u
#define ICAL_MAX_BYMONTH            12u
#define ICAL_DEFAULT_FOLD_OCTETS    75u

/* ---- Internal freestanding byte helpers ---- */

static void ic_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static BYTE ic_upper(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - 32u);
    }
    return c;
}

static INT ic_is_alpha(BYTE c) {
    return ((c >= (BYTE)'A' && c <= (BYTE)'Z') ||
            (c >= (BYTE)'a' && c <= (BYTE)'z')) ? 1 : 0;
}

static INT ic_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? 1 : 0;
}

static INT ic_is_name_char(BYTE c) {
    return (ic_is_alpha(c) || ic_is_digit(c) || c == (BYTE)'-') ? 1 : 0;
}

static INT ic_is_wsp(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t') ? 1 : 0;
}

static INT ic_eq_ci_lit(const BYTE *s, DWORD slen, const char *lit, DWORD llen) {
    DWORD i;
    if (slen != llen) {
        return 0;
    }
    for (i = 0u; i < llen; ++i) {
        if (ic_upper(s[i]) != ic_upper((BYTE)lit[i])) {
            return 0;
        }
    }
    return 1;
}

static INT ic_eq_ci(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0u; i < alen; ++i) {
        if (ic_upper(a[i]) != ic_upper(b[i])) {
            return 0;
        }
    }
    return 1;
}

static DWORD ic_utf8_seq_len(BYTE lead) {
    if (lead < 0x80u) {
        return 1u;
    }
    if ((lead & 0xE0u) == 0xC0u) {
        return 2u;
    }
    if ((lead & 0xF0u) == 0xE0u) {
        return 3u;
    }
    if ((lead & 0xF8u) == 0xF0u) {
        return 4u;
    }
    return 1u;
}

static INT ic_is_utf8_cont(BYTE b) {
    return ((b & 0xC0u) == 0x80u) ? 1 : 0;
}

static INT ic_is_leap_year(DWORD y) {
    if ((y % 4u) != 0u) {
        return 0;
    }
    if ((y % 100u) != 0u) {
        return 1;
    }
    return ((y % 400u) == 0u) ? 1 : 0;
}

static DWORD ic_days_in_month(DWORD y, DWORD m) {
    static const BYTE mdays[12] = {
        31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
    };
    if (m < 1u || m > 12u) {
        return 0u;
    }
    if (m == 2u && ic_is_leap_year(y)) {
        return 29u;
    }
    return (DWORD)mdays[m - 1u];
}

static INT ic_parse_u32_exact(const BYTE *s, DWORD len, DWORD *out) {
    DWORD i;
    DWORD v = 0u;
    if (len == 0u) {
        return 0;
    }
    for (i = 0u; i < len; ++i) {
        if (!ic_is_digit(s[i])) {
            return 0;
        }
        if (v > 429496729u) {
            return 0;
        }
        v = v * 10u;
        {
            DWORD d = (DWORD)(s[i] - (BYTE)'0');
            if (v > 0xFFFFFFFFu - d) {
                return 0;
            }
            v += d;
        }
    }
    *out = v;
    return 1;
}

/* ---- Static buffers and state ---- */

static BYTE g_in_buf[ICAL_IN_BUF_CAP];
static BYTE g_out_buf[ICAL_OUT_BUF_CAP];
static BYTE g_aux_buf[ICAL_AUX_BUF_CAP];

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD val_off;
    DWORD val_len;
    DWORD flags;
} ICAL_PARAM;

typedef struct {
    DWORD group_off;
    DWORD group_len;
    DWORD name_off;
    DWORD name_len;
    DWORD params_off;
    DWORD params_len;
    DWORD value_off;
    DWORD value_len;
    DWORD param_count;
    ICAL_PARAM params[ICAL_MAX_PARAMS];
} ICAL_LINE_STATE;

static ICAL_LINE_STATE g_line;

typedef struct {
    INT   used;
    const BYTE *src;
    DWORD src_len;
    DWORD pos;
    DWORD flags;
    DWORD line_no;
    DWORD depth;
    DWORD stack[ICAL_MAX_DEPTH];
    DWORD last_comp;
    DWORD last_parent;
    DWORD last_line_no;
    DWORD prop_count;
    DWORD comp_count;
    DWORD line_len;
    BYTE  line_buf[ICAL_WALK_LINE_CAP];
} ICAL_WALKER;

static ICAL_WALKER g_walkers[ICAL_MAX_WALKERS];
static DWORD g_validate_err_line = 0u;

typedef struct {
    DWORD freq;
    DWORD interval;
    DWORD has_count;
    DWORD count;
    DWORD has_until;
    DWORD until_year;
    DWORD until_month;
    DWORD until_day;
    DWORD until_hour;
    DWORD until_min;
    DWORD until_sec;
    DWORD until_is_date;
    DWORD until_is_utc;
    DWORD wkst;
    DWORD seen_mask;
    DWORD byday_count;
    INT   byday_ord[ICAL_MAX_BYDAY];
    BYTE  byday_wd[ICAL_MAX_BYDAY];
    DWORD byday_mask;
    DWORD bymonthday_count;
    INT   bymonthday[ICAL_MAX_BYMONTHDAY];
    DWORD bymonth_count;
    BYTE  bymonth[ICAL_MAX_BYMONTH];
    DWORD bymonth_mask;
} ICAL_RRULE_STATE;

static ICAL_RRULE_STATE g_rrule;

/* ---- Buffer accessors ---- */

WASM_EXPORT BYTE *ical_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD ical_get_in_cap(void) {
    return ICAL_IN_BUF_CAP;
}

WASM_EXPORT BYTE *ical_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD ical_get_out_cap(void) {
    return ICAL_OUT_BUF_CAP;
}

WASM_EXPORT BYTE *ical_get_aux_buf(void) {
    return g_aux_buf;
}

WASM_EXPORT DWORD ical_get_aux_cap(void) {
    return ICAL_AUX_BUF_CAP;
}

WASM_EXPORT void ical_reset(void) {
    DWORD i;
    ic_zero((BYTE *)&g_line, (DWORD)sizeof(g_line));
    ic_zero((BYTE *)&g_rrule, (DWORD)sizeof(g_rrule));
    for (i = 0u; i < ICAL_MAX_WALKERS; ++i) {
        g_walkers[i].used = 0;
        g_walkers[i].src = NULL;
        g_walkers[i].src_len = 0u;
        g_walkers[i].pos = 0u;
        g_walkers[i].depth = 0u;
        g_walkers[i].line_len = 0u;
    }
    g_validate_err_line = 0u;
}

/* ---- 1. Unfolding and 75-octet UTF-8-safe folding ---- */

WASM_EXPORT INT ical_unfold_ex(const BYTE *src, DWORD src_len,
                               BYTE *dst, DWORD dst_cap,
                               DWORD flags, DWORD *out_len) {
    DWORD i = 0u;
    DWORD o = 0u;
    INT allow_lf = ((flags & ICAL_FLAG_ALLOW_LF_FOLD) != 0u) ? 1 : 0;

    if (src == NULL || dst == NULL || out_len == NULL) {
        return ICAL_ERR_PARAM;
    }

    while (i < src_len) {
        BYTE c = src[i];
        if (c == (BYTE)'\r' && (i + 2u) < src_len &&
            src[i + 1u] == (BYTE)'\n' && ic_is_wsp(src[i + 2u])) {
            i += 3u;
            continue;
        }
        if (allow_lf && c == (BYTE)'\n' && (i + 1u) < src_len &&
            ic_is_wsp(src[i + 1u])) {
            i += 2u;
            continue;
        }
        if (o >= dst_cap) {
            *out_len = o;
            return ICAL_ERR_BUF;
        }
        dst[o++] = c;
        i += 1u;
    }

    *out_len = o;
    return ICAL_OK;
}

WASM_EXPORT INT ical_unfold(const BYTE *src, DWORD src_len,
                            BYTE *dst, DWORD dst_cap,
                            DWORD *out_len) {
    return ical_unfold_ex(src, src_len, dst, dst_cap, 0u, out_len);
}

static DWORD ic_measure_utf8_char(const BYTE *src, DWORD pos, DWORD end) {
    DWORD seq = ic_utf8_seq_len(src[pos]);
    DWORD k;
    if (seq == 1u) {
        return 1u;
    }
    if (pos + seq > end) {
        return 1u;
    }
    for (k = 1u; k < seq; ++k) {
        if (!ic_is_utf8_cont(src[pos + k])) {
            return 1u;
        }
    }
    return seq;
}

WASM_EXPORT INT ical_fold(const BYTE *src, DWORD src_len,
                          BYTE *dst, DWORD dst_cap,
                          DWORD max_octets, DWORD *out_len) {
    DWORD i = 0u;
    DWORD o = 0u;
    DWORD limit = (max_octets == 0u) ? ICAL_DEFAULT_FOLD_OCTETS : max_octets;

    if (src == NULL || dst == NULL || out_len == NULL) {
        return ICAL_ERR_PARAM;
    }
    if (limit < 5u) {
        *out_len = 0u;
        return ICAL_ERR_FOLD_WIDTH;
    }

    while (i < src_len) {
        DWORD line_start = i;
        DWORD line_end = i;
        DWORD col = 0u;
        DWORD p;

        while (line_end < src_len &&
               src[line_end] != (BYTE)'\r' &&
               src[line_end] != (BYTE)'\n') {
            line_end += 1u;
        }

        p = line_start;
        while (p < line_end) {
            DWORD ch_len = ic_measure_utf8_char(src, p, line_end);
            DWORD k;
            if (col > 0u && col + ch_len > limit) {
                if (o + 3u > dst_cap) {
                    *out_len = o;
                    return ICAL_ERR_BUF;
                }
                dst[o++] = (BYTE)'\r';
                dst[o++] = (BYTE)'\n';
                dst[o++] = (BYTE)' ';
                col = 1u;
            }
            if (o + ch_len > dst_cap) {
                *out_len = o;
                return ICAL_ERR_BUF;
            }
            for (k = 0u; k < ch_len; ++k) {
                dst[o++] = src[p + k];
            }
            p += ch_len;
            col += ch_len;
        }

        /* Advance past original line break if present and emit CRLF. */
        if (line_end < src_len) {
            if (o + 2u > dst_cap) {
                *out_len = o;
                return ICAL_ERR_BUF;
            }
            dst[o++] = (BYTE)'\r';
            dst[o++] = (BYTE)'\n';
            if (src[line_end] == (BYTE)'\r' &&
                (line_end + 1u) < src_len &&
                src[line_end + 1u] == (BYTE)'\n') {
                i = line_end + 2u;
            } else {
                i = line_end + 1u;
            }
        } else {
            i = line_end;
        }
    }

    *out_len = o;
    return ICAL_OK;
}

/* ---- 2. Content-line parser ---- */

static INT ic_parse_line_into(const BYTE *line, DWORD line_len, ICAL_LINE_STATE *out) {
    DWORD len = line_len;
    DWORD p = 0u;
    DWORD id_start;
    DWORD id_end;

    ic_zero((BYTE *)out, (DWORD)sizeof(*out));

    if (line == NULL) {
        return ICAL_ERR_PARAM;
    }

    /* Strip trailing CRLF or LF. */
    if (len > 0u && line[len - 1u] == (BYTE)'\n') {
        len -= 1u;
    }
    if (len > 0u && line[len - 1u] == (BYTE)'\r') {
        len -= 1u;
    }
    if (len == 0u) {
        return ICAL_ERR_BAD_LINE;
    }

    /* Optional group prefix: [group "."] name */
    id_start = p;
    while (p < len && ic_is_name_char(line[p])) {
        p += 1u;
    }
    id_end = p;
    if (id_end == id_start) {
        return ICAL_ERR_BAD_NAME;
    }

    if (p < len && line[p] == (BYTE)'.') {
        out->group_off = id_start;
        out->group_len = id_end - id_start;
        p += 1u;
        id_start = p;
        while (p < len && ic_is_name_char(line[p])) {
            p += 1u;
        }
        id_end = p;
        if (id_end == id_start) {
            return ICAL_ERR_BAD_NAME;
        }
    }

    out->name_off = id_start;
    out->name_len = id_end - id_start;

    if (p >= len) {
        return ICAL_ERR_BAD_LINE;
    }

    if (line[p] == (BYTE)';') {
        out->params_off = p + 1u;
        while (p < len && line[p] == (BYTE)';') {
            DWORD pn_start;
            DWORD pn_end;
            DWORD pv_start = 0u;
            DWORD pv_end = 0u;
            DWORD pflags = 0u;
            INT in_quote = 0;
            INT has_multi = 0;
            INT saw_quote = 0;

            p += 1u; /* skip ';' */
            pn_start = p;
            while (p < len && ic_is_name_char(line[p])) {
                p += 1u;
            }
            pn_end = p;
            if (pn_end == pn_start) {
                return ICAL_ERR_BAD_PARAM;
            }

            if (p < len && line[p] == (BYTE)'=') {
                pflags |= ICAL_PARAM_HAS_VALUE;
                p += 1u; /* skip '=' */
                pv_start = p;
                while (p < len) {
                    BYTE c = line[p];
                    if (in_quote) {
                        if (c == (BYTE)'"') {
                            in_quote = 0;
                        }
                        p += 1u;
                    } else {
                        if (c == (BYTE)'"') {
                            in_quote = 1;
                            saw_quote = 1;
                            p += 1u;
                        } else if (c == (BYTE)';' || c == (BYTE)':') {
                            break;
                        } else if (c == (BYTE)',') {
                            has_multi = 1;
                            p += 1u;
                        } else {
                            p += 1u;
                        }
                    }
                }
                if (in_quote) {
                    return ICAL_ERR_UNCLOSED_QUOTE;
                }
                pv_end = p;
                if (saw_quote) {
                    pflags |= ICAL_PARAM_QUOTED;
                }
                if (has_multi) {
                    pflags |= ICAL_PARAM_MULTI_VALUE;
                }
            } else if (p < len && line[p] != (BYTE)';' && line[p] != (BYTE)':') {
                return ICAL_ERR_BAD_PARAM;
            }

            if (out->param_count >= ICAL_MAX_PARAMS) {
                return ICAL_ERR_TOO_MANY_PARAMS;
            }
            {
                ICAL_PARAM *pr = &out->params[out->param_count];
                pr->name_off = pn_start;
                pr->name_len = pn_end - pn_start;
                pr->val_off = pv_start;
                pr->val_len = pv_end - pv_start;
                pr->flags = pflags;
                out->param_count += 1u;
            }
        }
        out->params_len = p - out->params_off;
    }

    if (p >= len || line[p] != (BYTE)':') {
        return ICAL_ERR_BAD_LINE;
    }
    p += 1u; /* skip ':' */
    out->value_off = p;
    out->value_len = len - p;
    return ICAL_OK;
}

WASM_EXPORT INT ical_line_parse(const BYTE *line, DWORD line_len) {
    return ic_parse_line_into(line, line_len, &g_line);
}

WASM_EXPORT DWORD ical_line_get_group_off(void) { return g_line.group_off; }
WASM_EXPORT DWORD ical_line_get_group_len(void) { return g_line.group_len; }
WASM_EXPORT DWORD ical_line_get_name_off(void)  { return g_line.name_off; }
WASM_EXPORT DWORD ical_line_get_name_len(void)  { return g_line.name_len; }
WASM_EXPORT DWORD ical_line_get_params_off(void){ return g_line.params_off; }
WASM_EXPORT DWORD ical_line_get_params_len(void){ return g_line.params_len; }
WASM_EXPORT DWORD ical_line_get_value_off(void) { return g_line.value_off; }
WASM_EXPORT DWORD ical_line_get_value_len(void) { return g_line.value_len; }
WASM_EXPORT DWORD ical_line_get_param_count(void) { return g_line.param_count; }

WASM_EXPORT DWORD ical_line_get_param_name_off(DWORD idx) {
    return (idx < g_line.param_count) ? g_line.params[idx].name_off : 0u;
}
WASM_EXPORT DWORD ical_line_get_param_name_len(DWORD idx) {
    return (idx < g_line.param_count) ? g_line.params[idx].name_len : 0u;
}
WASM_EXPORT DWORD ical_line_get_param_val_off(DWORD idx) {
    return (idx < g_line.param_count) ? g_line.params[idx].val_off : 0u;
}
WASM_EXPORT DWORD ical_line_get_param_val_len(DWORD idx) {
    return (idx < g_line.param_count) ? g_line.params[idx].val_len : 0u;
}
WASM_EXPORT DWORD ical_line_get_param_flags(DWORD idx) {
    return (idx < g_line.param_count) ? g_line.params[idx].flags : 0u;
}

WASM_EXPORT INT ical_line_find_param(const BYTE *line,
                                     const BYTE *name, DWORD name_len) {
    DWORD i;
    if (line == NULL || name == NULL || name_len == 0u) {
        return -1;
    }
    for (i = 0u; i < g_line.param_count; ++i) {
        const ICAL_PARAM *pr = &g_line.params[i];
        if (ic_eq_ci(line + pr->name_off, pr->name_len, name, name_len)) {
            return (INT)i;
        }
    }
    return -1;
}

/*
 * Splits a parameter's raw value into comma-separated items while respecting
 * double quotes. Returns the next cursor (>= 0) or 0 when exhausted.
 * If out_off/out_len are written, strips surrounding quotes for a single
 * quoted item.
 */
WASM_EXPORT INT ical_param_next_value(const BYTE *line, DWORD idx,
                                      DWORD cursor,
                                      DWORD *out_off, DWORD *out_len) {
    const ICAL_PARAM *pr;
    DWORD p;
    DWORD end;
    DWORD start;
    INT in_quote = 0;

    if (line == NULL || out_off == NULL || out_len == NULL) {
        return ICAL_ERR_PARAM;
    }
    if (idx >= g_line.param_count) {
        return ICAL_ERR_PARAM;
    }
    pr = &g_line.params[idx];
    if (cursor >= pr->val_len) {
        *out_off = 0u;
        *out_len = 0u;
        return 0;
    }
    p = pr->val_off + cursor;
    end = pr->val_off + pr->val_len;
    start = p;

    while (p < end) {
        BYTE c = line[p];
        if (in_quote) {
            if (c == (BYTE)'"') {
                in_quote = 0;
            }
            p += 1u;
        } else {
            if (c == (BYTE)'"') {
                in_quote = 1;
                p += 1u;
            } else if (c == (BYTE)',') {
                break;
            } else {
                p += 1u;
            }
        }
    }

    {
        DWORD s = start;
        DWORD e = p;
        if (e - s >= 2u && line[s] == (BYTE)'"' && line[e - 1u] == (BYTE)'"') {
            s += 1u;
            e -= 1u;
        }
        *out_off = s;
        *out_len = e - s;
    }

    if (p < end && line[p] == (BYTE)',') {
        return (INT)((p + 1u) - pr->val_off);
    }
    return (INT)pr->val_len;
}

/* ---- 3. TEXT escape / unescape ---- */

WASM_EXPORT INT ical_text_escape(const BYTE *src, DWORD src_len,
                                 BYTE *dst, DWORD dst_cap,
                                 DWORD *out_len) {
    DWORD i = 0u;
    DWORD o = 0u;

    if (src == NULL || dst == NULL || out_len == NULL) {
        return ICAL_ERR_PARAM;
    }

    while (i < src_len) {
        BYTE c = src[i];
        if (c == (BYTE)'\\' || c == (BYTE)';' || c == (BYTE)',') {
            if (o + 2u > dst_cap) {
                *out_len = o;
                return ICAL_ERR_BUF;
            }
            dst[o++] = (BYTE)'\\';
            dst[o++] = c;
            i += 1u;
        } else if (c == (BYTE)'\r') {
            if (o + 2u > dst_cap) {
                *out_len = o;
                return ICAL_ERR_BUF;
            }
            dst[o++] = (BYTE)'\\';
            dst[o++] = (BYTE)'n';
            if ((i + 1u) < src_len && src[i + 1u] == (BYTE)'\n') {
                i += 2u;
            } else {
                i += 1u;
            }
        } else if (c == (BYTE)'\n') {
            if (o + 2u > dst_cap) {
                *out_len = o;
                return ICAL_ERR_BUF;
            }
            dst[o++] = (BYTE)'\\';
            dst[o++] = (BYTE)'n';
            i += 1u;
        } else {
            if (o >= dst_cap) {
                *out_len = o;
                return ICAL_ERR_BUF;
            }
            dst[o++] = c;
            i += 1u;
        }
    }

    *out_len = o;
    return ICAL_OK;
}

WASM_EXPORT INT ical_text_unescape_ex(const BYTE *src, DWORD src_len,
                                      BYTE *dst, DWORD dst_cap,
                                      DWORD flags, DWORD *out_len) {
    DWORD i = 0u;
    DWORD o = 0u;
    INT lenient = ((flags & ICAL_FLAG_LENIENT) != 0u) ? 1 : 0;

    if (src == NULL || dst == NULL || out_len == NULL) {
        return ICAL_ERR_PARAM;
    }

    while (i < src_len) {
        BYTE c = src[i];
        if (c == (BYTE)'\\') {
            if ((i + 1u) >= src_len) {
                if (lenient) {
                    if (o >= dst_cap) {
                        *out_len = o;
                        return ICAL_ERR_BUF;
                    }
                    dst[o++] = c;
                    i += 1u;
                    continue;
                }
                *out_len = o;
                return ICAL_ERR_BAD_ESCAPE;
            }
            {
                BYTE n = src[i + 1u];
                BYTE out_c;
                if (n == (BYTE)'n' || n == (BYTE)'N') {
                    out_c = (BYTE)'\n';
                } else if (n == (BYTE)',' || n == (BYTE)';' || n == (BYTE)'\\') {
                    out_c = n;
                } else if (lenient) {
                    out_c = n;
                } else {
                    *out_len = o;
                    return ICAL_ERR_BAD_ESCAPE;
                }
                if (o >= dst_cap) {
                    *out_len = o;
                    return ICAL_ERR_BUF;
                }
                dst[o++] = out_c;
                i += 2u;
            }
        } else {
            if (o >= dst_cap) {
                *out_len = o;
                return ICAL_ERR_BUF;
            }
            dst[o++] = c;
            i += 1u;
        }
    }

    *out_len = o;
    return ICAL_OK;
}

WASM_EXPORT INT ical_text_unescape(const BYTE *src, DWORD src_len,
                                   BYTE *dst, DWORD dst_cap,
                                   DWORD *out_len) {
    return ical_text_unescape_ex(src, src_len, dst, dst_cap, 0u, out_len);
}

/* ---- 4. Component nesting validator and walker ---- */

static DWORD ic_comp_from_name(const BYTE *s, DWORD len) {
    if (ic_eq_ci_lit(s, len, "VCARD", 5u))     return ICAL_COMP_VCARD;
    if (ic_eq_ci_lit(s, len, "VCALENDAR", 9u)) return ICAL_COMP_VCALENDAR;
    if (ic_eq_ci_lit(s, len, "VEVENT", 6u))    return ICAL_COMP_VEVENT;
    if (ic_eq_ci_lit(s, len, "VTODO", 5u))     return ICAL_COMP_VTODO;
    if (ic_eq_ci_lit(s, len, "VALARM", 6u))    return ICAL_COMP_VALARM;
    if (ic_eq_ci_lit(s, len, "VJOURNAL", 8u))  return ICAL_COMP_VJOURNAL;
    if (ic_eq_ci_lit(s, len, "VFREEBUSY", 9u)) return ICAL_COMP_VFREEBUSY;
    if (ic_eq_ci_lit(s, len, "VTIMEZONE", 9u)) return ICAL_COMP_VTIMEZONE;
    if (ic_eq_ci_lit(s, len, "STANDARD", 8u))  return ICAL_COMP_STANDARD;
    if (ic_eq_ci_lit(s, len, "DAYLIGHT", 8u))  return ICAL_COMP_DAYLIGHT;
    return ICAL_COMP_UNKNOWN;
}

static INT ic_nesting_allowed(DWORD parent, DWORD child, DWORD flags) {
    INT lenient = ((flags & ICAL_FLAG_LENIENT) != 0u) ? 1 : 0;

    if (child == ICAL_COMP_VCARD || child == ICAL_COMP_VCALENDAR) {
        return (parent == ICAL_COMP_UNKNOWN) ? 1 : 0;
    }
    if (child == ICAL_COMP_VEVENT ||
        child == ICAL_COMP_VTODO ||
        child == ICAL_COMP_VJOURNAL ||
        child == ICAL_COMP_VFREEBUSY ||
        child == ICAL_COMP_VTIMEZONE) {
        return (parent == ICAL_COMP_VCALENDAR) ? 1 : 0;
    }
    if (child == ICAL_COMP_VALARM) {
        return (parent == ICAL_COMP_VEVENT || parent == ICAL_COMP_VTODO) ? 1 : 0;
    }
    if (child == ICAL_COMP_STANDARD || child == ICAL_COMP_DAYLIGHT) {
        return (parent == ICAL_COMP_VTIMEZONE) ? 1 : 0;
    }
    return lenient ? 1 : 0;
}

WASM_EXPORT INT ical_walk_open(const BYTE *src, DWORD len, DWORD flags) {
    DWORD i;
    if (src == NULL) {
        return ICAL_ERR_PARAM;
    }
    for (i = 0u; i < ICAL_MAX_WALKERS; ++i) {
        if (!g_walkers[i].used) {
            ICAL_WALKER *w = &g_walkers[i];
            w->used = 1;
            w->src = src;
            w->src_len = len;
            w->pos = 0u;
            w->flags = flags;
            w->line_no = 0u;
            w->depth = 0u;
            w->last_comp = ICAL_COMP_UNKNOWN;
            w->last_parent = ICAL_COMP_UNKNOWN;
            w->last_line_no = 0u;
            w->prop_count = 0u;
            w->comp_count = 0u;
            w->line_len = 0u;
            return (INT)i;
        }
    }
    return ICAL_ERR_NO_FREE_HANDLE;
}

WASM_EXPORT INT ical_walk_close(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS) {
        return ICAL_ERR_HANDLE;
    }
    if (!g_walkers[handle].used) {
        return ICAL_ERR_HANDLE;
    }
    g_walkers[handle].used = 0;
    g_walkers[handle].src = NULL;
    g_walkers[handle].src_len = 0u;
    return ICAL_OK;
}

static INT ic_walk_read_logical_line(ICAL_WALKER *w) {
    DWORD o = 0u;
    INT allow_lf = ((w->flags & ICAL_FLAG_ALLOW_LF_FOLD) != 0u) ? 1 : 0;

    w->last_line_no = w->line_no + 1u;

    while (w->pos < w->src_len) {
        BYTE c = w->src[w->pos];
        if (c == (BYTE)'\r' && (w->pos + 1u) < w->src_len &&
            w->src[w->pos + 1u] == (BYTE)'\n') {
            w->line_no += 1u;
            if ((w->pos + 2u) < w->src_len && ic_is_wsp(w->src[w->pos + 2u])) {
                /* Continuation line: unfold CRLF+WSP. */
                w->pos += 3u;
                continue;
            }
            w->pos += 2u;
            w->line_len = o;
            return 1;
        }
        if (c == (BYTE)'\n') {
            w->line_no += 1u;
            if (allow_lf && (w->pos + 1u) < w->src_len &&
                ic_is_wsp(w->src[w->pos + 1u])) {
                w->pos += 2u;
                continue;
            }
            w->pos += 1u;
            w->line_len = o;
            return 1;
        }
        if (o >= ICAL_WALK_LINE_CAP) {
            return ICAL_ERR_LINE_TOO_LONG;
        }
        w->line_buf[o++] = c;
        w->pos += 1u;
    }

    if (o > 0u) {
        w->line_no += 1u;
        w->line_len = o;
        return 1;
    }
    w->line_len = 0u;
    return 0;
}

WASM_EXPORT INT ical_walk_next(INT handle) {
    ICAL_WALKER *w;
    INT rc;
    const BYTE *name;
    DWORD name_len;
    const BYTE *val;
    DWORD val_len;

    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS) {
        return ICAL_ERR_HANDLE;
    }
    w = &g_walkers[handle];
    if (!w->used) {
        return ICAL_ERR_HANDLE;
    }

    for (;;) {
        rc = ic_walk_read_logical_line(w);
        if (rc < 0) {
            return rc;
        }
        if (rc == 0) {
            if (w->depth != 0u) {
                return ICAL_ERR_UNCLOSED_COMP;
            }
            w->last_comp = ICAL_COMP_UNKNOWN;
            w->last_parent = ICAL_COMP_UNKNOWN;
            return ICAL_EVT_EOF;
        }
        if (w->line_len == 0u) {
            /* Skip empty trailing/blank lines. */
            continue;
        }
        break;
    }

    rc = ic_parse_line_into(w->line_buf, w->line_len, &g_line);
    if (rc != ICAL_OK) {
        return rc;
    }

    name = w->line_buf + g_line.name_off;
    name_len = g_line.name_len;
    val = w->line_buf + g_line.value_off;
    val_len = g_line.value_len;

    if (g_line.group_len == 0u && ic_eq_ci_lit(name, name_len, "BEGIN", 5u)) {
        DWORD comp;
        DWORD parent = (w->depth > 0u) ? w->stack[w->depth - 1u] : ICAL_COMP_UNKNOWN;
        if (val_len == 0u) {
            return ICAL_ERR_EMPTY_COMP_NAME;
        }
        comp = ic_comp_from_name(val, val_len);
        if (!ic_nesting_allowed(parent, comp, w->flags)) {
            return ICAL_ERR_NESTING;
        }
        if (w->depth >= ICAL_MAX_DEPTH) {
            return ICAL_ERR_MAX_DEPTH;
        }
        w->stack[w->depth++] = comp;
        w->last_parent = parent;
        w->last_comp = comp;
        w->comp_count += 1u;
        return ICAL_EVT_BEGIN;
    }

    if (g_line.group_len == 0u && ic_eq_ci_lit(name, name_len, "END", 3u)) {
        DWORD comp;
        if (val_len == 0u) {
            return ICAL_ERR_EMPTY_COMP_NAME;
        }
        if (w->depth == 0u) {
            return ICAL_ERR_MISMATCH_END;
        }
        comp = ic_comp_from_name(val, val_len);
        if (comp != w->stack[w->depth - 1u]) {
            return ICAL_ERR_MISMATCH_END;
        }
        w->depth -= 1u;
        w->last_comp = comp;
        w->last_parent = (w->depth > 0u) ? w->stack[w->depth - 1u] : ICAL_COMP_UNKNOWN;
        return ICAL_EVT_END;
    }

    w->last_comp = (w->depth > 0u) ? w->stack[w->depth - 1u] : ICAL_COMP_UNKNOWN;
    w->last_parent = (w->depth > 1u) ? w->stack[w->depth - 2u] : ICAL_COMP_UNKNOWN;
    w->prop_count += 1u;
    return ICAL_EVT_PROP;
}

WASM_EXPORT DWORD ical_walk_get_depth(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return 0u;
    }
    return g_walkers[handle].depth;
}

WASM_EXPORT DWORD ical_walk_get_comp(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return ICAL_COMP_UNKNOWN;
    }
    return g_walkers[handle].last_comp;
}

WASM_EXPORT DWORD ical_walk_get_parent_comp(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return ICAL_COMP_UNKNOWN;
    }
    return g_walkers[handle].last_parent;
}

WASM_EXPORT DWORD ical_walk_get_line_no(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return 0u;
    }
    return g_walkers[handle].last_line_no;
}

WASM_EXPORT BYTE *ical_walk_get_line_buf(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return NULL;
    }
    return g_walkers[handle].line_buf;
}

WASM_EXPORT DWORD ical_walk_get_line_len(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return 0u;
    }
    return g_walkers[handle].line_len;
}

WASM_EXPORT DWORD ical_walk_get_prop_count(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return 0u;
    }
    return g_walkers[handle].prop_count;
}

WASM_EXPORT DWORD ical_walk_get_comp_count(INT handle) {
    if (handle < 0 || (DWORD)handle >= ICAL_MAX_WALKERS || !g_walkers[handle].used) {
        return 0u;
    }
    return g_walkers[handle].comp_count;
}

WASM_EXPORT INT ical_validate(const BYTE *src, DWORD len, DWORD flags) {
    INT h = ical_walk_open(src, len, flags);
    INT evt;
    g_validate_err_line = 0u;
    if (h < 0) {
        return h;
    }
    for (;;) {
        evt = ical_walk_next(h);
        if (evt == ICAL_EVT_EOF) {
            ical_walk_close(h);
            return ICAL_OK;
        }
        if (evt < 0) {
            g_validate_err_line = g_walkers[h].last_line_no;
            ical_walk_close(h);
            return evt;
        }
    }
}

WASM_EXPORT DWORD ical_validate_get_error_line(void) {
    return g_validate_err_line;
}

/* ---- 5. RFC 5545 RRULE parser ---- */

static INT ic_parse_weekday(const BYTE *s, DWORD len, BYTE *out_wd) {
    if (len != 2u) {
        return 0;
    }
    if (ic_eq_ci_lit(s, 2u, "SU", 2u)) { *out_wd = (BYTE)ICAL_WD_SU; return 1; }
    if (ic_eq_ci_lit(s, 2u, "MO", 2u)) { *out_wd = (BYTE)ICAL_WD_MO; return 1; }
    if (ic_eq_ci_lit(s, 2u, "TU", 2u)) { *out_wd = (BYTE)ICAL_WD_TU; return 1; }
    if (ic_eq_ci_lit(s, 2u, "WE", 2u)) { *out_wd = (BYTE)ICAL_WD_WE; return 1; }
    if (ic_eq_ci_lit(s, 2u, "TH", 2u)) { *out_wd = (BYTE)ICAL_WD_TH; return 1; }
    if (ic_eq_ci_lit(s, 2u, "FR", 2u)) { *out_wd = (BYTE)ICAL_WD_FR; return 1; }
    if (ic_eq_ci_lit(s, 2u, "SA", 2u)) { *out_wd = (BYTE)ICAL_WD_SA; return 1; }
    return 0;
}

static INT ic_parse_freq(const BYTE *s, DWORD len, DWORD *out_freq) {
    if (ic_eq_ci_lit(s, len, "SECONDLY", 8u)) { *out_freq = ICAL_FREQ_SECONDLY; return 1; }
    if (ic_eq_ci_lit(s, len, "MINUTELY", 8u)) { *out_freq = ICAL_FREQ_MINUTELY; return 1; }
    if (ic_eq_ci_lit(s, len, "HOURLY",   6u)) { *out_freq = ICAL_FREQ_HOURLY;   return 1; }
    if (ic_eq_ci_lit(s, len, "DAILY",    5u)) { *out_freq = ICAL_FREQ_DAILY;    return 1; }
    if (ic_eq_ci_lit(s, len, "WEEKLY",   6u)) { *out_freq = ICAL_FREQ_WEEKLY;   return 1; }
    if (ic_eq_ci_lit(s, len, "MONTHLY",  7u)) { *out_freq = ICAL_FREQ_MONTHLY;  return 1; }
    if (ic_eq_ci_lit(s, len, "YEARLY",   6u)) { *out_freq = ICAL_FREQ_YEARLY;   return 1; }
    return 0;
}

static INT ic_parse_until(const BYTE *s, DWORD len, ICAL_RRULE_STATE *r) {
    DWORD y, m, d, hh = 0u, mm = 0u, ss = 0u;
    DWORD is_date = 0u;
    DWORD is_utc = 0u;

    if (len == 8u) {
        is_date = 1u;
    } else if (len == 15u || len == 16u) {
        if (s[8] != (BYTE)'T' && s[8] != (BYTE)'t') {
            return 0;
        }
        if (len == 16u) {
            if (s[15] != (BYTE)'Z' && s[15] != (BYTE)'z') {
                return 0;
            }
            is_utc = 1u;
        }
    } else {
        return 0;
    }

    if (!ic_parse_u32_exact(s, 4u, &y) ||
        !ic_parse_u32_exact(s + 4u, 2u, &m) ||
        !ic_parse_u32_exact(s + 6u, 2u, &d)) {
        return 0;
    }
    if (m < 1u || m > 12u) {
        return 0;
    }
    if (d < 1u || d > ic_days_in_month(y, m)) {
        return 0;
    }

    if (!is_date) {
        if (!ic_parse_u32_exact(s + 9u, 2u, &hh) ||
            !ic_parse_u32_exact(s + 11u, 2u, &mm) ||
            !ic_parse_u32_exact(s + 13u, 2u, &ss)) {
            return 0;
        }
        if (hh > 23u || mm > 59u || ss > 60u) {
            return 0;
        }
    }

    r->has_until = 1u;
    r->until_year = y;
    r->until_month = m;
    r->until_day = d;
    r->until_hour = hh;
    r->until_min = mm;
    r->until_sec = ss;
    r->until_is_date = is_date;
    r->until_is_utc = is_utc;
    return 1;
}

static INT ic_parse_byday_list(const BYTE *s, DWORD len, ICAL_RRULE_STATE *r) {
    DWORD p = 0u;
    if (len == 0u) {
        return ICAL_ERR_RRULE_BAD_BYDAY;
    }
    while (p < len) {
        DWORD start = p;
        DWORD end;
        DWORD ilen;
        INT sign = 1;
        INT ord = 0;
        BYTE wd = 0u;
        DWORD q;

        while (p < len && s[p] != (BYTE)',') {
            p += 1u;
        }
        end = p;
        ilen = end - start;
        if (ilen < 2u) {
            return ICAL_ERR_RRULE_BAD_BYDAY;
        }
        if (!ic_parse_weekday(s + end - 2u, 2u, &wd)) {
            return ICAL_ERR_RRULE_BAD_BYDAY;
        }
        q = start;
        if (ilen > 2u) {
            DWORD mag = 0u;
            if (s[q] == (BYTE)'+') {
                sign = 1;
                q += 1u;
            } else if (s[q] == (BYTE)'-') {
                sign = -1;
                q += 1u;
            }
            if (q >= end - 2u) {
                return ICAL_ERR_RRULE_BAD_BYDAY;
            }
            if (!ic_parse_u32_exact(s + q, (end - 2u) - q, &mag)) {
                return ICAL_ERR_RRULE_BAD_BYDAY;
            }
            if (mag < 1u || mag > 53u) {
                return ICAL_ERR_RRULE_BAD_BYDAY;
            }
            ord = sign * (INT)mag;
        }
        if (r->byday_count >= ICAL_MAX_BYDAY) {
            return ICAL_ERR_RRULE_OVERFLOW;
        }
        r->byday_ord[r->byday_count] = ord;
        r->byday_wd[r->byday_count] = wd;
        r->byday_count += 1u;
        r->byday_mask |= (1u << (DWORD)wd);

        if (p < len && s[p] == (BYTE)',') {
            p += 1u;
            if (p >= len) {
                return ICAL_ERR_RRULE_BAD_BYDAY;
            }
        }
    }
    return ICAL_OK;
}

static INT ic_parse_bymonthday_list(const BYTE *s, DWORD len, ICAL_RRULE_STATE *r) {
    DWORD p = 0u;
    if (len == 0u) {
        return ICAL_ERR_RRULE_BAD_BYMDAY;
    }
    while (p < len) {
        DWORD start = p;
        DWORD end;
        INT sign = 1;
        DWORD mag = 0u;
        DWORD q;

        while (p < len && s[p] != (BYTE)',') {
            p += 1u;
        }
        end = p;
        q = start;
        if (q >= end) {
            return ICAL_ERR_RRULE_BAD_BYMDAY;
        }
        if (s[q] == (BYTE)'+') {
            sign = 1;
            q += 1u;
        } else if (s[q] == (BYTE)'-') {
            sign = -1;
            q += 1u;
        }
        if (q >= end || !ic_parse_u32_exact(s + q, end - q, &mag)) {
            return ICAL_ERR_RRULE_BAD_BYMDAY;
        }
        if (mag < 1u || mag > 31u) {
            return ICAL_ERR_RRULE_BAD_BYMDAY;
        }
        if (r->bymonthday_count >= ICAL_MAX_BYMONTHDAY) {
            return ICAL_ERR_RRULE_OVERFLOW;
        }
        r->bymonthday[r->bymonthday_count++] = sign * (INT)mag;

        if (p < len && s[p] == (BYTE)',') {
            p += 1u;
            if (p >= len) {
                return ICAL_ERR_RRULE_BAD_BYMDAY;
            }
        }
    }
    return ICAL_OK;
}

static INT ic_parse_bymonth_list(const BYTE *s, DWORD len, ICAL_RRULE_STATE *r) {
    DWORD p = 0u;
    if (len == 0u) {
        return ICAL_ERR_RRULE_BAD_BYMONTH;
    }
    while (p < len) {
        DWORD start = p;
        DWORD end;
        DWORD val = 0u;

        while (p < len && s[p] != (BYTE)',') {
            p += 1u;
        }
        end = p;
        if (!ic_parse_u32_exact(s + start, end - start, &val)) {
            return ICAL_ERR_RRULE_BAD_BYMONTH;
        }
        if (val < 1u || val > 12u) {
            return ICAL_ERR_RRULE_BAD_BYMONTH;
        }
        if (r->bymonth_count >= ICAL_MAX_BYMONTH) {
            return ICAL_ERR_RRULE_OVERFLOW;
        }
        r->bymonth[r->bymonth_count++] = (BYTE)val;
        r->bymonth_mask |= (1u << (val - 1u));

        if (p < len && s[p] == (BYTE)',') {
            p += 1u;
            if (p >= len) {
                return ICAL_ERR_RRULE_BAD_BYMONTH;
            }
        }
    }
    return ICAL_OK;
}

WASM_EXPORT INT ical_rrule_parse(const BYTE *src, DWORD len, DWORD flags) {
    DWORD p = 0u;
    DWORD end = len;
    INT lenient = ((flags & ICAL_FLAG_LENIENT) != 0u) ? 1 : 0;

    ic_zero((BYTE *)&g_rrule, (DWORD)sizeof(g_rrule));
    g_rrule.interval = 1u;
    g_rrule.wkst = ICAL_WD_MO;

    if (src == NULL || len == 0u) {
        return ICAL_ERR_PARAM;
    }

    /* Strip trailing CRLF or LF. */
    if (end > 0u && src[end - 1u] == (BYTE)'\n') end -= 1u;
    if (end > 0u && src[end - 1u] == (BYTE)'\r') end -= 1u;

    /* Accept optional "RRULE:" prefix. */
    if (end >= 6u && ic_eq_ci_lit(src, 6u, "RRULE:", 6u)) {
        p = 6u;
    }
    if (p >= end) {
        return ICAL_ERR_RRULE_NO_FREQ;
    }

    while (p < end) {
        DWORD eq_pos = p;
        DWORD part_end;
        const BYTE *key;
        DWORD key_len;
        const BYTE *val;
        DWORD val_len;

        while (eq_pos < end && src[eq_pos] != (BYTE)'=' && src[eq_pos] != (BYTE)';') {
            eq_pos += 1u;
        }
        if (eq_pos >= end || src[eq_pos] != (BYTE)'=') {
            return ICAL_ERR_RRULE_BAD_PART;
        }
        key = src + p;
        key_len = eq_pos - p;
        part_end = eq_pos + 1u;
        while (part_end < end && src[part_end] != (BYTE)';') {
            part_end += 1u;
        }
        val = src + eq_pos + 1u;
        val_len = part_end - (eq_pos + 1u);

        if (key_len == 0u || val_len == 0u) {
            return ICAL_ERR_RRULE_BAD_PART;
        }

        if (ic_eq_ci_lit(key, key_len, "FREQ", 4u)) {
            DWORD freq = 0u;
            if ((g_rrule.seen_mask & ICAL_SEEN_FREQ) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            if (!ic_parse_freq(val, val_len, &freq)) {
                return ICAL_ERR_RRULE_BAD_FREQ;
            }
            g_rrule.freq = freq;
            g_rrule.seen_mask |= ICAL_SEEN_FREQ;
        } else if (ic_eq_ci_lit(key, key_len, "INTERVAL", 8u)) {
            DWORD iv = 0u;
            if ((g_rrule.seen_mask & ICAL_SEEN_INTERVAL) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            if (!ic_parse_u32_exact(val, val_len, &iv) || iv == 0u) {
                return ICAL_ERR_RRULE_BAD_INT;
            }
            g_rrule.interval = iv;
            g_rrule.seen_mask |= ICAL_SEEN_INTERVAL;
        } else if (ic_eq_ci_lit(key, key_len, "COUNT", 5u)) {
            DWORD cnt = 0u;
            if ((g_rrule.seen_mask & ICAL_SEEN_COUNT) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            if ((g_rrule.seen_mask & ICAL_SEEN_UNTIL) != 0u) {
                return ICAL_ERR_RRULE_CONFLICT;
            }
            if (!ic_parse_u32_exact(val, val_len, &cnt) || cnt == 0u) {
                return ICAL_ERR_RRULE_BAD_INT;
            }
            g_rrule.has_count = 1u;
            g_rrule.count = cnt;
            g_rrule.seen_mask |= ICAL_SEEN_COUNT;
        } else if (ic_eq_ci_lit(key, key_len, "UNTIL", 5u)) {
            if ((g_rrule.seen_mask & ICAL_SEEN_UNTIL) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            if ((g_rrule.seen_mask & ICAL_SEEN_COUNT) != 0u) {
                return ICAL_ERR_RRULE_CONFLICT;
            }
            if (!ic_parse_until(val, val_len, &g_rrule)) {
                return ICAL_ERR_RRULE_BAD_UNTIL;
            }
            g_rrule.seen_mask |= ICAL_SEEN_UNTIL;
        } else if (ic_eq_ci_lit(key, key_len, "BYDAY", 5u)) {
            INT rc;
            if ((g_rrule.seen_mask & ICAL_SEEN_BYDAY) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            rc = ic_parse_byday_list(val, val_len, &g_rrule);
            if (rc != ICAL_OK) {
                return rc;
            }
            g_rrule.seen_mask |= ICAL_SEEN_BYDAY;
        } else if (ic_eq_ci_lit(key, key_len, "BYMONTHDAY", 10u)) {
            INT rc;
            if ((g_rrule.seen_mask & ICAL_SEEN_BYMONTHDAY) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            rc = ic_parse_bymonthday_list(val, val_len, &g_rrule);
            if (rc != ICAL_OK) {
                return rc;
            }
            g_rrule.seen_mask |= ICAL_SEEN_BYMONTHDAY;
        } else if (ic_eq_ci_lit(key, key_len, "BYMONTH", 7u)) {
            INT rc;
            if ((g_rrule.seen_mask & ICAL_SEEN_BYMONTH) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            rc = ic_parse_bymonth_list(val, val_len, &g_rrule);
            if (rc != ICAL_OK) {
                return rc;
            }
            g_rrule.seen_mask |= ICAL_SEEN_BYMONTH;
        } else if (ic_eq_ci_lit(key, key_len, "WKST", 4u)) {
            BYTE wd = 0u;
            if ((g_rrule.seen_mask & ICAL_SEEN_WKST) != 0u) {
                return ICAL_ERR_RRULE_DUP_PART;
            }
            if (!ic_parse_weekday(val, val_len, &wd)) {
                return ICAL_ERR_RRULE_BAD_WKST;
            }
            g_rrule.wkst = (DWORD)wd;
            g_rrule.seen_mask |= ICAL_SEEN_WKST;
        } else {
            if (!lenient) {
                return ICAL_ERR_RRULE_BAD_PART;
            }
        }

        if (part_end < end && src[part_end] == (BYTE)';') {
            p = part_end + 1u;
            if (p >= end) {
                return ICAL_ERR_RRULE_BAD_PART;
            }
        } else {
            p = part_end;
        }
    }

    if ((g_rrule.seen_mask & ICAL_SEEN_FREQ) == 0u) {
        return ICAL_ERR_RRULE_NO_FREQ;
    }
    return ICAL_OK;
}

WASM_EXPORT DWORD ical_rrule_get_freq(void)          { return g_rrule.freq; }
WASM_EXPORT DWORD ical_rrule_get_interval(void)      { return g_rrule.interval; }
WASM_EXPORT DWORD ical_rrule_get_has_count(void)     { return g_rrule.has_count; }
WASM_EXPORT DWORD ical_rrule_get_count(void)         { return g_rrule.count; }
WASM_EXPORT DWORD ical_rrule_get_has_until(void)     { return g_rrule.has_until; }
WASM_EXPORT DWORD ical_rrule_get_until_year(void)    { return g_rrule.until_year; }
WASM_EXPORT DWORD ical_rrule_get_until_month(void)   { return g_rrule.until_month; }
WASM_EXPORT DWORD ical_rrule_get_until_day(void)     { return g_rrule.until_day; }
WASM_EXPORT DWORD ical_rrule_get_until_hour(void)    { return g_rrule.until_hour; }
WASM_EXPORT DWORD ical_rrule_get_until_min(void)     { return g_rrule.until_min; }
WASM_EXPORT DWORD ical_rrule_get_until_sec(void)     { return g_rrule.until_sec; }
WASM_EXPORT DWORD ical_rrule_get_until_is_date(void) { return g_rrule.until_is_date; }
WASM_EXPORT DWORD ical_rrule_get_until_is_utc(void)  { return g_rrule.until_is_utc; }
WASM_EXPORT DWORD ical_rrule_get_wkst(void)          { return g_rrule.wkst; }
WASM_EXPORT DWORD ical_rrule_get_seen_mask(void)     { return g_rrule.seen_mask; }

WASM_EXPORT DWORD ical_rrule_get_byday_count(void)   { return g_rrule.byday_count; }
WASM_EXPORT INT   ical_rrule_get_byday_ord(DWORD idx) {
    return (idx < g_rrule.byday_count) ? g_rrule.byday_ord[idx] : 0;
}
WASM_EXPORT DWORD ical_rrule_get_byday_wd(DWORD idx) {
    return (idx < g_rrule.byday_count) ? (DWORD)g_rrule.byday_wd[idx] : 0u;
}
WASM_EXPORT DWORD ical_rrule_get_byday_mask(void)    { return g_rrule.byday_mask; }

WASM_EXPORT DWORD ical_rrule_get_bymonthday_count(void) { return g_rrule.bymonthday_count; }
WASM_EXPORT INT   ical_rrule_get_bymonthday(DWORD idx) {
    return (idx < g_rrule.bymonthday_count) ? g_rrule.bymonthday[idx] : 0;
}

WASM_EXPORT DWORD ical_rrule_get_bymonth_count(void) { return g_rrule.bymonth_count; }
WASM_EXPORT DWORD ical_rrule_get_bymonth(DWORD idx) {
    return (idx < g_rrule.bymonth_count) ? (DWORD)g_rrule.bymonth[idx] : 0u;
}
WASM_EXPORT DWORD ical_rrule_get_bymonth_mask(void)  { return g_rrule.bymonth_mask; }
