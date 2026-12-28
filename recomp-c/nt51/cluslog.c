/*
 * nt51-cluslog: Standalone freestanding C->WASM port of NT 5.1 Cluster Log Viewer (cluslog).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/utils/cluslog/:
 *   - cluslog.h / cluslog.cpp: globals, component filter state, resource noise/server name flags
 *   - resource.h: command IDs (IDM_*, IDC_*, IDD_*)
 *   - stdafx.h: WM_FIND_NEXT, WM_MARK_ALL, FIND_UP, FIND_MATCHCASE, FIND_WHOLE_WORD
 *   - filter.txt: 21 default cluster service component filter names
 *   - capplicationwindow.h / capplicationwindow.cpp:
 *       MAX_OPEN_FILES, WARNLEVEL, LINEPOINTER, _RetrieveTimeDate, _FindSequencePoint,
 *       _CombineFiles line parsing, _FindNext / _MarkAll, _GetFilename, per-file color palettes
 *   - cfilewindow.h / cfilewindow.cpp:
 *       LEFT_MARGIN_SIZE, CURSOR_BLINK, BUFFER_GROW_SIZE, field highlight colors
 *   - cfinddialog.h / cfinddialog.cpp:
 *       Find dialog option flag mapping (IDC_R_UP, IDC_C_MATCH_CASE, IDC_C_MATCH_WHOLE_WORD_ONLY)
 *
 * Built freestanding without heap, libc, or 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

/* stdafx.h: Find messages and flags */
#define CLUSLOG_WM_FIND_NEXT       0x0400u /* WM_USER */
#define CLUSLOG_WM_MARK_ALL        0x0401u /* WM_USER + 1 */

#define CLUSLOG_FIND_UP            0x01u   /* FIND_UP */
#define CLUSLOG_FIND_MATCHCASE     0x02u   /* FIND_MATCHCASE */
#define CLUSLOG_FIND_WHOLE_WORD    0x04u   /* FIND_WHOLE_WORD */

/* resource.h: Menu / command IDs */
#define CLUSLOG_IDM_NEW_FILE              1001u
#define CLUSLOG_IDM_CLOSE_FILE            1002u
#define CLUSLOG_IDM_OPEN_FILE             1003u
#define CLUSLOG_IDM_ALL_OFF               1007u
#define CLUSLOG_IDM_EDIT_COPY             1008u
#define CLUSLOG_IDM_EDIT_FIND             1009u
#define CLUSLOG_IDM_SHOW_REAL_LINENUMBERS 1012u
#define CLUSLOG_IDM_FILE_REFRESH          1013u
#define CLUSLOG_IDM_FILTER_RESOURCENOISE  1014u
#define CLUSLOG_IDM_FILTER_SHOWSERVERNAME 1015u
#define CLUSLOG_IDM_ALL_ON                2000u
#define CLUSLOG_IDM_FIRST_CS_FILTER       32000u
#define CLUSLOG_IDM_LAST_CS_FILTER        32050u

/* cfilewindow.cpp constants */
#define CLUSLOG_BUFFER_GROW_SIZE   1024u
#define CLUSLOG_CURSOR_BLINK       1000u
#define CLUSLOG_LEFT_MARGIN_SIZE   40u

/* capplicationwindow.h constants */
#define CLUSLOG_MAX_OPEN_FILES     10u

/* CFileWindow::_OnPaint highlight colors (BGR COLORREF as in Win32) */
#define CLUSLOG_COLOR_PIDTID_BG    0x00FF8080u
#define CLUSLOG_COLOR_TIMESTAMP_BG 0x0080FF80u
#define CLUSLOG_COLOR_COMPONENT_FG 0x00800000u
#define CLUSLOG_COLOR_RESTYPE_FG   0x00008000u

/* WARNLEVEL from capplicationwindow.h */
#define CLUSLOG_WARN_UNKNOWN       0u
#define CLUSLOG_WARN_INFO          1u
#define CLUSLOG_WARN_WARN          2u
#define CLUSLOG_WARN_ERROR         3u

/* Sequence point kinds from CApplicationWindow::_FindSequencePoint */
#define CLUSLOG_SEQ_NONE           0u
#define CLUSLOG_SEQ_DISPATCH_LOWER 1u /* "dispatching seq " -> seq * 3 */
#define CLUSLOG_SEQ_DISPATCH_UPPER 2u /* "Dispatching seq " -> seq * 3 + 1 */
#define CLUSLOG_SEQ_COMPLETED      3u /* "completed update seq " -> seq * 3 + 2 */

/* Static arena sizes (no heap allocation) */
#define CLUSLOG_IO_BUF_SIZE        1024u
#define CLUSLOG_PATTERN_BUF_SIZE   256u
#define CLUSLOG_RING_CAPACITY      64u
#define CLUSLOG_FILTER_COUNT       21u
#define CLUSLOG_MAX_COMP_LEN       16u
#define CLUSLOG_MAX_RESTYPE_LEN    32u

typedef struct CluslogParsedLine {
    uint32_t pid;
    uint32_t tid;
    uint32_t year;
    uint32_t month;
    uint32_t day;
    uint32_t hour;
    uint32_t minute;
    uint32_t second;
    uint32_t millis;
    uint32_t node_file;
    uint32_t line_num;
    uint32_t filter_id;     /* 0 = none, 1..21 = filter.txt component, 22 = resource type */
    uint32_t warn_level;    /* CLUSLOG_WARN_* */
    uint32_t seq_number;    /* raw seq * 3 + kind offset */
    uint32_t seq_kind;      /* CLUSLOG_SEQ_* */
    uint32_t msg_offset;    /* byte offset of message text within input buffer */
    uint32_t msg_len;
    uint32_t comp_offset;   /* byte offset of component/restype start (0 if absent) */
    uint32_t comp_len;
    uint8_t  has_timestamp;
    uint8_t  has_component;
    uint8_t  has_restype;
    uint8_t  filtered;
    uint8_t  marked;
    uint8_t  sync_point;
    uint8_t  pad0;
    uint8_t  pad1;
    uint8_t  comp_name[CLUSLOG_MAX_COMP_LEN];
} CluslogParsedLine;

#define CLUSLOG_EXPORT __attribute__((used, visibility("default")))

/* Static buffers accessible from JS via exported pointers */
static uint8_t g_line_buf[CLUSLOG_IO_BUF_SIZE];
static uint8_t g_pattern_buf[CLUSLOG_PATTERN_BUF_SIZE];
static uint8_t g_out_buf[CLUSLOG_IO_BUF_SIZE];

/* Static line-index ring buffer (replaces heap LINEPOINTER list for bounded WASM state) */
static CluslogParsedLine g_ring[CLUSLOG_RING_CAPACITY];
static uint32_t g_ring_head = 0u;
static uint32_t g_ring_count = 0u;

/* Global filter state mirroring cluslog.cpp */
static uint32_t g_selected_mask = 0u; /* bit i = 1 means component i is filtered out */
static uint8_t  g_filter_resource_noise = 0u; /* g_fResourceNoise */
static uint8_t  g_show_server_names = 0u;     /* g_fShowServerNames */
static uint8_t  g_show_real_linenums = 1u;    /* IDM_SHOW_REAL_LINENUMBERS */
static uint32_t g_last_find_index = 0u;
static uint32_t g_last_find_offset = 0u;
static uint32_t g_last_find_len = 0u;

/* Exact 21 component names from base/cluster/utils/cluslog/filter.txt */
static const char *const g_filter_names[CLUSLOG_FILTER_COUNT] = {
    "CS",
    "DM",
    "FM",
    "ClMsg",
    "GUM",
    "EVT",
    "NM",
    "INIT",
    "MM",
    "RGP",
    "LM",
    "EP",
    "API",
    "JOIN",
    "RM",
    "NMJOIN",
    "ClNet",
    "OM",
    "CP",
    "ClSend",
    "FMX"
};

/* Per-file background palettes from CApplicationWindow::_OnPaint (MAX_OPEN_FILES = 10) */
static const uint32_t g_bk_color[CLUSLOG_MAX_OPEN_FILES] = {
    0xFFE0E0u, 0xE0FFE0u, 0xE0E0FFu, 0xFFFFE0u, 0xE0FFFFu,
    0xFFE0FFu, 0xE0E0E0u, 0xC0C0C0u, 0x909090u, 0x000000u
};

static const uint32_t g_bk_color_darker[CLUSLOG_MAX_OPEN_FILES] = {
    0xFFC0C0u, 0xC0FF00u + 0x0000C0u, 0xC0C0FFu, 0xFFFFC0u, 0xC0FFFFu,
    0xFFC0FFu, 0xC0C0C0u, 0xA0A0A0u, 0x707070u, 0x101010u
};

static const uint32_t g_bk_color_highlight[CLUSLOG_MAX_OPEN_FILES] = {
    0xFF0000u, 0x00FF00u, 0x0000FFu, 0xFFFF00u, 0x00FFFFu,
    0xFF00FFu, 0x101010u, 0x404040u, 0x606060u, 0xFFFFFFu
};

/* Freestanding byte helpers (no libc / no struct memcpy) */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint8_t is_ascii_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint8_t is_ascii_alnum(uint8_t c) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') return 1u;
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') return 1u;
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') return 1u;
    return 0u;
}

static uint8_t hex_digit_val(uint8_t c, uint32_t *out) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        *out = (uint32_t)(c - (uint8_t)'0');
        return 1u;
    }
    if (c >= (uint8_t)'a' && c <= (uint8_t)'f') {
        *out = (uint32_t)(c - (uint8_t)'a') + 10u;
        return 1u;
    }
    if (c >= (uint8_t)'A' && c <= (uint8_t)'F') {
        *out = (uint32_t)(c - (uint8_t)'A') + 10u;
        return 1u;
    }
    return 0u;
}

static uint32_t parse_hex_u32(const uint8_t *buf, uint32_t pos, uint32_t end, uint32_t *out) {
    uint32_t v = 0u;
    uint32_t d = 0u;
    uint32_t count = 0u;
    while (pos < end && hex_digit_val(buf[pos], &d)) {
        v = (v << 4) | d;
        pos++;
        count++;
    }
    if (count > 0u) {
        *out = v;
    }
    return pos;
}

static uint32_t parse_dec_u32(const uint8_t *buf, uint32_t pos, uint32_t end, uint32_t *out) {
    uint32_t v = 0u;
    uint32_t count = 0u;
    while (pos < end && is_ascii_digit(buf[pos])) {
        v = v * 10u + (uint32_t)(buf[pos] - (uint8_t)'0');
        pos++;
        count++;
    }
    if (count > 0u) {
        *out = v;
    }
    return pos;
}

static uint8_t str_eq_ci_slice(const uint8_t *a, uint32_t alen, const char *b) {
    uint32_t i = 0u;
    while (i < alen && b[i] != '\0') {
        if (ascii_upper(a[i]) != ascii_upper((uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    return (i == alen && b[i] == '\0') ? 1u : 0u;
}

static uint8_t prefix_eq_cs(const uint8_t *buf, uint32_t pos, uint32_t end, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (pos + i >= end) return 0u;
        if (buf[pos + i] != (uint8_t)lit[i]) return 0u;
        i++;
    }
    return 1u;
}

static uint8_t prefix_eq_ci(const uint8_t *buf, uint32_t pos, uint32_t end, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (pos + i >= end) return 0u;
        if (ascii_upper(buf[pos + i]) != ascii_upper((uint8_t)lit[i])) return 0u;
        i++;
    }
    return 1u;
}

static void zero_parsed_line(CluslogParsedLine *entry) {
    zero_bytes((uint8_t *)entry, (uint32_t)sizeof(CluslogParsedLine));
}

static void copy_parsed_line(CluslogParsedLine *dst, const CluslogParsedLine *src) {
    uint32_t i;
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (i = 0u; i < (uint32_t)sizeof(CluslogParsedLine); i++) {
        d[i] = s[i];
    }
}

/* Match a component name (without brackets) against filter.txt. Returns 1..21 or 0. */
static uint32_t find_component_filter_id(const uint8_t *name, uint32_t len) {
    uint32_t i;
    if (len == 0u) return 0u;
    for (i = 0u; i < CLUSLOG_FILTER_COUNT; i++) {
        if (str_eq_ci_slice(name, len, g_filter_names[i])) {
            return i + 1u;
        }
    }
    return 0u;
}

/* Detect GUM sequence points per CApplicationWindow::_FindSequencePoint */
static uint32_t detect_sequence_point(const uint8_t *buf, uint32_t start, uint32_t end,
                                      uint32_t *out_seq, uint32_t *out_kind) {
    uint32_t i;
    static const char k_disp_lower[] = "dispatching seq ";
    static const char k_disp_upper[] = "Dispatching seq ";
    static const char k_completed[]  = "completed update seq ";
    uint32_t raw = 0u;

    for (i = start; i < end; i++) {
        if (prefix_eq_cs(buf, i, end, k_disp_lower)) {
            uint32_t p = i + cstr_len(k_disp_lower);
            uint32_t np = parse_dec_u32(buf, p, end, &raw);
            if (np > p) {
                *out_seq = raw * 3u;
                *out_kind = CLUSLOG_SEQ_DISPATCH_LOWER;
                return 1u;
            }
        } else if (prefix_eq_cs(buf, i, end, k_disp_upper)) {
            uint32_t p = i + cstr_len(k_disp_upper);
            uint32_t np = parse_dec_u32(buf, p, end, &raw);
            if (np > p) {
                *out_seq = raw * 3u + 1u;
                *out_kind = CLUSLOG_SEQ_DISPATCH_UPPER;
                return 1u;
            }
        } else if (prefix_eq_cs(buf, i, end, k_completed)) {
            uint32_t p = i + cstr_len(k_completed);
            uint32_t np = parse_dec_u32(buf, p, end, &raw);
            if (np > p) {
                *out_seq = raw * 3u + 2u;
                *out_kind = CLUSLOG_SEQ_COMPLETED;
                return 1u;
            }
        }
    }
    *out_seq = 0u;
    *out_kind = CLUSLOG_SEQ_NONE;
    return 0u;
}

static uint8_t eval_line_filtered(const CluslogParsedLine *entry) {
    if (entry->has_component && entry->filter_id >= 1u && entry->filter_id <= CLUSLOG_FILTER_COUNT) {
        uint32_t bit = 1u << (entry->filter_id - 1u);
        if ((g_selected_mask & bit) != 0u) {
            return 1u;
        }
    }
    if (entry->has_restype && g_filter_resource_noise != 0u) {
        return 1u;
    }
    return 0u;
}

/*
 * Parse a single cluster.log line into CluslogParsedLine.
 * Mirrors CApplicationWindow::_RetrieveTimeDate + _CombineFiles + CFileWindow::_OnPaint.
 * Note: NT 5.1 _CombineFiles wrote `if (_stricmp("INFO", pszCurrent))` (inverted result),
 * so here we check explicit case-insensitive prefixes for INFO, WARN, and ERR.
 */
static void parse_cluster_line(const uint8_t *buf, uint32_t len, uint32_t node_file,
                               uint32_t line_num, CluslogParsedLine *out) {
    uint32_t pos = 0u;
    uint32_t end = len;
    uint32_t p;

    zero_parsed_line(out);
    out->node_file = node_file;
    out->line_num = line_num;

    /* Trim trailing CR/LF */
    while (end > 0u && (buf[end - 1u] == (uint8_t)'\n' || buf[end - 1u] == (uint8_t)'\r')) {
        end--;
    }

    /* Parse optional PID.TID:: */
    p = pos;
    while (p < end && buf[p] != (uint8_t)':' && buf[p] >= 32u) {
        p++;
    }
    if (p + 1u < end && buf[p] == (uint8_t)':' && buf[p + 1u] == (uint8_t)':') {
        uint32_t hp = parse_hex_u32(buf, pos, p, &out->pid);
        if (hp < p && buf[hp] == (uint8_t)'.') {
            (void)parse_hex_u32(buf, hp + 1u, p, &out->tid);
        }
        pos = p + 2u;

        /* Parse timestamp: YYYY/MM/DD-HH:MM:SS.mmm or DD-HH:MM:SS.mmm */
        {
            uint32_t tp = pos;
            uint32_t v0 = 0u;
            uint32_t v1 = 0u;
            uint32_t v2 = 0u;
            uint32_t next;
            next = parse_dec_u32(buf, tp, end, &v0);
            if (next > tp && next < end) {
                if (buf[next] == (uint8_t)'-') {
                    /* Short form per _RetrieveTimeDate: day only, year=0, month=1 */
                    out->year = 0u;
                    out->month = 1u;
                    out->day = v0;
                    tp = next + 1u;
                } else if (buf[next] == (uint8_t)'/') {
                    tp = next + 1u;
                    next = parse_dec_u32(buf, tp, end, &v1);
                    if (next > tp && next < end && buf[next] == (uint8_t)'/') {
                        tp = next + 1u;
                        next = parse_dec_u32(buf, tp, end, &v2);
                        if (next > tp && next < end && buf[next] == (uint8_t)'-') {
                            out->year = v0;
                            out->month = v1;
                            out->day = v2;
                            tp = next + 1u;
                        }
                    }
                }
                if (out->day > 0u) {
                    uint32_t h = 0u, m = 0u, s = 0u, ms = 0u;
                    next = parse_dec_u32(buf, tp, end, &h);
                    if (next > tp && next < end && buf[next] == (uint8_t)':') {
                        tp = next + 1u;
                        next = parse_dec_u32(buf, tp, end, &m);
                        if (next > tp && next < end && buf[next] == (uint8_t)':') {
                            tp = next + 1u;
                            next = parse_dec_u32(buf, tp, end, &s);
                            if (next > tp && next < end && buf[next] == (uint8_t)'.') {
                                tp = next + 1u;
                                next = parse_dec_u32(buf, tp, end, &ms);
                                out->hour = h;
                                out->minute = m;
                                out->second = s;
                                out->millis = ms;
                                out->has_timestamp = 1u;
                                pos = next;
                            }
                        }
                    }
                }
            }
        }

        /* Advance past timestamp token if not already at space */
        while (pos < end && buf[pos] != (uint8_t)' ' && buf[pos] >= 32u) {
            pos++;
        }
        while (pos < end && buf[pos] == (uint8_t)' ') {
            pos++;
        }
    }

    /* Optional severity tag: INFO / WARN / ERR */
    if (prefix_eq_ci(buf, pos, end, "INFO") &&
        (pos + 4u == end || buf[pos + 4u] == (uint8_t)' ' || buf[pos + 4u] == (uint8_t)'\t')) {
        out->warn_level = CLUSLOG_WARN_INFO;
        pos += 4u;
        while (pos < end && buf[pos] == (uint8_t)' ') pos++;
    } else if (prefix_eq_ci(buf, pos, end, "WARN") &&
               (pos + 4u == end || buf[pos + 4u] == (uint8_t)' ' || buf[pos + 4u] == (uint8_t)'\t')) {
        out->warn_level = CLUSLOG_WARN_WARN;
        pos += 4u;
        while (pos < end && buf[pos] == (uint8_t)' ') pos++;
    } else if (prefix_eq_ci(buf, pos, end, "ERR") &&
               (pos + 3u == end || buf[pos + 3u] == (uint8_t)' ' || buf[pos + 3u] == (uint8_t)'\t')) {
        out->warn_level = CLUSLOG_WARN_ERROR;
        pos += 3u;
        while (pos < end && buf[pos] == (uint8_t)' ') pos++;
    } else {
        out->warn_level = CLUSLOG_WARN_UNKNOWN;
    }

    /* Optional [COMPONENT] tag or Resource Type: prefix */
    if (pos < end && buf[pos] == (uint8_t)'[') {
        uint32_t close = pos + 1u;
        while (close < end && buf[close] != (uint8_t)']' && buf[close] >= 32u) {
            close++;
        }
        if (close < end && buf[close] == (uint8_t)']') {
            uint32_t clen = close - (pos + 1u);
            uint32_t copy_len = (clen < CLUSLOG_MAX_COMP_LEN - 1u) ? clen : (CLUSLOG_MAX_COMP_LEN - 1u);
            uint32_t i;
            out->has_component = 1u;
            out->comp_offset = pos;
            out->comp_len = (close + 1u) - pos;
            for (i = 0u; i < copy_len; i++) {
                out->comp_name[i] = buf[pos + 1u + i];
            }
            out->comp_name[copy_len] = 0u;
            out->filter_id = find_component_filter_id(buf + pos + 1u, clen);
            pos = close + 1u;
            while (pos < end && buf[pos] == (uint8_t)' ') pos++;
        }
    } else {
        uint32_t colon = pos;
        while (colon < end && buf[colon] != (uint8_t)':' && buf[colon] >= 32u) {
            colon++;
        }
        if (colon < end && buf[colon] == (uint8_t)':' && (colon - pos) > 0u &&
            (colon - pos) < CLUSLOG_MAX_RESTYPE_LEN) {
            uint32_t rlen = colon - pos;
            uint32_t copy_len = (rlen < CLUSLOG_MAX_COMP_LEN - 1u) ? rlen : (CLUSLOG_MAX_COMP_LEN - 1u);
            uint32_t i;
            out->has_restype = 1u;
            out->comp_offset = pos;
            out->comp_len = (colon + 1u) - pos;
            out->filter_id = CLUSLOG_FILTER_COUNT + 1u;
            for (i = 0u; i < copy_len; i++) {
                out->comp_name[i] = buf[pos + i];
            }
            out->comp_name[copy_len] = 0u;
            pos = colon + 1u;
            while (pos < end && buf[pos] == (uint8_t)' ') pos++;
        }
    }

    out->msg_offset = pos;
    out->msg_len = (end > pos) ? (end - pos) : 0u;

    /* Check GUM sequence point for multi-node synchronization */
    if (detect_sequence_point(buf, pos, end, &out->seq_number, &out->seq_kind)) {
        out->sync_point = 1u;
    }

    out->filtered = eval_line_filtered(out);
}

/* Substring match helper implementing FIND_MATCHCASE and FIND_WHOLE_WORD */
static int32_t search_slice(const uint8_t *hay, uint32_t hay_len,
                            const uint8_t *pat, uint32_t pat_len,
                            uint32_t start_pos, uint32_t flags) {
    uint32_t i;
    uint32_t j;
    uint8_t match_case = (flags & CLUSLOG_FIND_MATCHCASE) ? 1u : 0u;
    uint8_t whole_word = (flags & CLUSLOG_FIND_WHOLE_WORD) ? 1u : 0u;

    if (pat_len == 0u || pat_len > hay_len || start_pos > hay_len - pat_len) {
        return -1;
    }

    if ((flags & CLUSLOG_FIND_UP) != 0u) {
        uint32_t pos = hay_len - pat_len;
        if (start_pos < pos) {
            pos = start_pos;
        }
        for (;;) {
            uint8_t ok = 1u;
            for (j = 0u; j < pat_len; j++) {
                uint8_t a = hay[pos + j];
                uint8_t b = pat[j];
                if (!match_case) {
                    a = ascii_upper(a);
                    b = ascii_upper(b);
                }
                if (a != b) {
                    ok = 0u;
                    break;
                }
            }
            if (ok && whole_word) {
                if (pos > 0u && is_ascii_alnum(hay[pos - 1u])) ok = 0u;
                if (pos + pat_len < hay_len && is_ascii_alnum(hay[pos + pat_len])) ok = 0u;
            }
            if (ok) return (int32_t)pos;
            if (pos == 0u) break;
            pos--;
        }
        return -1;
    }

    for (i = start_pos; i <= hay_len - pat_len; i++) {
        uint8_t ok = 1u;
        for (j = 0u; j < pat_len; j++) {
            uint8_t a = hay[i + j];
            uint8_t b = pat[j];
            if (!match_case) {
                a = ascii_upper(a);
                b = ascii_upper(b);
            }
            if (a != b) {
                ok = 0u;
                break;
            }
        }
        if (ok && whole_word) {
            if (i > 0u && is_ascii_alnum(hay[i - 1u])) ok = 0u;
            if (i + pat_len < hay_len && is_ascii_alnum(hay[i + pat_len])) ok = 0u;
        }
        if (ok) return (int32_t)i;
    }
    return -1;
}

/* ---------- Exported buffer accessors ---------- */

CLUSLOG_EXPORT uint32_t cluslog_line_buf_ptr(void) { return (uint32_t)(unsigned long)g_line_buf; }
CLUSLOG_EXPORT uint32_t cluslog_line_buf_cap(void) { return CLUSLOG_IO_BUF_SIZE; }
CLUSLOG_EXPORT uint32_t cluslog_pattern_buf_ptr(void) { return (uint32_t)(unsigned long)g_pattern_buf; }
CLUSLOG_EXPORT uint32_t cluslog_pattern_buf_cap(void) { return CLUSLOG_PATTERN_BUF_SIZE; }
CLUSLOG_EXPORT uint32_t cluslog_out_buf_ptr(void) { return (uint32_t)(unsigned long)g_out_buf; }
CLUSLOG_EXPORT uint32_t cluslog_out_buf_cap(void) { return CLUSLOG_IO_BUF_SIZE; }

/* ---------- Exported constants and color tables ---------- */

CLUSLOG_EXPORT uint32_t cluslog_get_max_open_files(void) { return CLUSLOG_MAX_OPEN_FILES; }
CLUSLOG_EXPORT uint32_t cluslog_get_left_margin_size(void) { return CLUSLOG_LEFT_MARGIN_SIZE; }
CLUSLOG_EXPORT uint32_t cluslog_get_cursor_blink_ms(void) { return CLUSLOG_CURSOR_BLINK; }
CLUSLOG_EXPORT uint32_t cluslog_get_buffer_grow_size(void) { return CLUSLOG_BUFFER_GROW_SIZE; }
CLUSLOG_EXPORT uint32_t cluslog_get_filter_count(void) { return CLUSLOG_FILTER_COUNT; }
CLUSLOG_EXPORT uint32_t cluslog_get_ring_capacity(void) { return CLUSLOG_RING_CAPACITY; }

CLUSLOG_EXPORT uint32_t cluslog_get_file_bg_color(uint32_t file_id, uint32_t shade) {
    if (file_id >= CLUSLOG_MAX_OPEN_FILES) return 0xFFFFFFu;
    if (shade == 1u) return g_bk_color_darker[file_id];
    if (shade == 2u) return g_bk_color_highlight[file_id];
    return g_bk_color[file_id];
}

CLUSLOG_EXPORT uint32_t cluslog_get_field_color(uint32_t field_id) {
    if (field_id == 0u) return CLUSLOG_COLOR_PIDTID_BG;
    if (field_id == 1u) return CLUSLOG_COLOR_TIMESTAMP_BG;
    if (field_id == 2u) return CLUSLOG_COLOR_COMPONENT_FG;
    if (field_id == 3u) return CLUSLOG_COLOR_RESTYPE_FG;
    return 0x000000u;
}

CLUSLOG_EXPORT uint32_t cluslog_get_filter_name(uint32_t index) {
    uint32_t i;
    const char *s;
    if (index >= CLUSLOG_FILTER_COUNT) {
        g_out_buf[0] = 0u;
        return 0u;
    }
    s = g_filter_names[index];
    for (i = 0u; s[i] != '\0' && i < CLUSLOG_IO_BUF_SIZE - 1u; i++) {
        g_out_buf[i] = (uint8_t)s[i];
    }
    g_out_buf[i] = 0u;
    return i;
}

/* ---------- Exported state reset & filter rules ---------- */

CLUSLOG_EXPORT void cluslog_reset(void) {
    uint32_t i;
    g_ring_head = 0u;
    g_ring_count = 0u;
    g_selected_mask = 0u;
    g_filter_resource_noise = 0u;
    g_show_server_names = 0u;
    g_show_real_linenums = 1u;
    g_last_find_index = 0u;
    g_last_find_offset = 0u;
    g_last_find_len = 0u;
    for (i = 0u; i < CLUSLOG_RING_CAPACITY; i++) {
        zero_parsed_line(&g_ring[i]);
    }
}

static void reapply_all_filters(void) {
    uint32_t i;
    for (i = 0u; i < g_ring_count; i++) {
        uint32_t idx = (g_ring_head + i) % CLUSLOG_RING_CAPACITY;
        g_ring[idx].filtered = eval_line_filtered(&g_ring[idx]);
    }
}

CLUSLOG_EXPORT uint32_t cluslog_set_component_filter(uint32_t index, uint8_t filtered_out) {
    uint32_t bit;
    if (index >= CLUSLOG_FILTER_COUNT) return 0u;
    bit = 1u << index;
    if (filtered_out != 0u) {
        g_selected_mask |= bit;
    } else {
        g_selected_mask &= ~bit;
    }
    reapply_all_filters();
    return 1u;
}

CLUSLOG_EXPORT uint32_t cluslog_get_component_filter(uint32_t index) {
    if (index >= CLUSLOG_FILTER_COUNT) return 0u;
    return ((g_selected_mask & (1u << index)) != 0u) ? 1u : 0u;
}

CLUSLOG_EXPORT void cluslog_set_all_filters(uint8_t filtered_out) {
    if (filtered_out != 0u) {
        g_selected_mask = (1u << CLUSLOG_FILTER_COUNT) - 1u;
    } else {
        g_selected_mask = 0u;
    }
    reapply_all_filters();
}

CLUSLOG_EXPORT void cluslog_set_resource_noise_filter(uint8_t filtered_out) {
    g_filter_resource_noise = (filtered_out != 0u) ? 1u : 0u;
    reapply_all_filters();
}

CLUSLOG_EXPORT void cluslog_set_show_server_names(uint8_t enabled) {
    g_show_server_names = (enabled != 0u) ? 1u : 0u;
}

CLUSLOG_EXPORT uint32_t cluslog_handle_command(uint32_t cmd_id) {
    if (cmd_id == CLUSLOG_IDM_ALL_ON) {
        cluslog_set_all_filters(0u);
        return 1u;
    }
    if (cmd_id == CLUSLOG_IDM_ALL_OFF) {
        cluslog_set_all_filters(1u);
        return 1u;
    }
    if (cmd_id == CLUSLOG_IDM_FILTER_RESOURCENOISE) {
        cluslog_set_resource_noise_filter(g_filter_resource_noise ? 0u : 1u);
        return 1u;
    }
    if (cmd_id == CLUSLOG_IDM_FILTER_SHOWSERVERNAME) {
        cluslog_set_show_server_names(g_show_server_names ? 0u : 1u);
        return 1u;
    }
    if (cmd_id == CLUSLOG_IDM_SHOW_REAL_LINENUMBERS) {
        g_show_real_linenums = g_show_real_linenums ? 0u : 1u;
        return 1u;
    }
    if (cmd_id >= CLUSLOG_IDM_FIRST_CS_FILTER && cmd_id < CLUSLOG_IDM_FIRST_CS_FILTER + CLUSLOG_FILTER_COUNT) {
        uint32_t idx = cmd_id - CLUSLOG_IDM_FIRST_CS_FILTER;
        uint8_t cur = (uint8_t)cluslog_get_component_filter(idx);
        return cluslog_set_component_filter(idx, cur ? 0u : 1u);
    }
    return 0u;
}

CLUSLOG_EXPORT uint32_t cluslog_match_filter_name(uint32_t len) {
    if (len > CLUSLOG_PATTERN_BUF_SIZE) len = CLUSLOG_PATTERN_BUF_SIZE;
    return find_component_filter_id(g_pattern_buf, len);
}

/* ---------- Exported line parsing & ring buffer ---------- */

/* Parses g_line_buf[0..len) and pushes it onto the ring buffer. Returns ring slot index. */
CLUSLOG_EXPORT uint32_t cluslog_push_line(uint32_t len, uint32_t node_file, uint32_t line_num) {
    CluslogParsedLine parsed;
    uint32_t slot;
    if (len > CLUSLOG_IO_BUF_SIZE) len = CLUSLOG_IO_BUF_SIZE;
    if (node_file >= CLUSLOG_MAX_OPEN_FILES) node_file = CLUSLOG_MAX_OPEN_FILES - 1u;

    parse_cluster_line(g_line_buf, len, node_file, line_num, &parsed);

    if (g_ring_count < CLUSLOG_RING_CAPACITY) {
        slot = (g_ring_head + g_ring_count) % CLUSLOG_RING_CAPACITY;
        g_ring_count++;
    } else {
        slot = g_ring_head;
        g_ring_head = (g_ring_head + 1u) % CLUSLOG_RING_CAPACITY;
    }

    copy_parsed_line(&g_ring[slot], &parsed);
    return slot;
}

CLUSLOG_EXPORT uint32_t cluslog_ring_count(void) { return g_ring_count; }

CLUSLOG_EXPORT uint32_t cluslog_ring_visible_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < g_ring_count; i++) {
        uint32_t idx = (g_ring_head + i) % CLUSLOG_RING_CAPACITY;
        if (g_ring[idx].filtered == 0u) {
            count++;
        }
    }
    return count;
}

/* Retrieve parsed field from logical ring index (0 = oldest). */
CLUSLOG_EXPORT uint32_t cluslog_ring_get_field(uint32_t logical_idx, uint32_t field) {
    uint32_t idx;
    const CluslogParsedLine *e;
    if (logical_idx >= g_ring_count) return 0u;
    idx = (g_ring_head + logical_idx) % CLUSLOG_RING_CAPACITY;
    e = &g_ring[idx];

    switch (field) {
    case 0u:  return e->pid;
    case 1u:  return e->tid;
    case 2u:  return e->year;
    case 3u:  return e->month;
    case 4u:  return e->day;
    case 5u:  return e->hour;
    case 6u:  return e->minute;
    case 7u:  return e->second;
    case 8u:  return e->millis;
    case 9u:  return e->node_file;
    case 10u: return e->line_num;
    case 11u: return e->filter_id;
    case 12u: return e->warn_level;
    case 13u: return e->seq_number;
    case 14u: return e->seq_kind;
    case 15u: return e->msg_offset;
    case 16u: return e->msg_len;
    case 17u: return e->filtered;
    case 18u: return e->sync_point;
    case 19u: return e->has_component;
    case 20u: return e->has_restype;
    case 21u: return e->marked;
    case 22u: return e->comp_offset;
    case 23u: return e->comp_len;
    default:  return 0u;
    }
}

CLUSLOG_EXPORT uint32_t cluslog_ring_get_component(uint32_t logical_idx) {
    uint32_t idx;
    uint32_t i;
    const CluslogParsedLine *e;
    if (logical_idx >= g_ring_count) {
        g_out_buf[0] = 0u;
        return 0u;
    }
    idx = (g_ring_head + logical_idx) % CLUSLOG_RING_CAPACITY;
    e = &g_ring[idx];
    for (i = 0u; i < CLUSLOG_MAX_COMP_LEN && e->comp_name[i] != 0u; i++) {
        g_out_buf[i] = e->comp_name[i];
    }
    g_out_buf[i] = 0u;
    return i;
}

CLUSLOG_EXPORT uint32_t cluslog_ring_mark(uint32_t logical_idx, uint8_t marked) {
    uint32_t idx;
    if (logical_idx >= g_ring_count) return 0u;
    idx = (g_ring_head + logical_idx) % CLUSLOG_RING_CAPACITY;
    g_ring[idx].marked = marked ? 1u : 0u;
    return 1u;
}

/* ---------- Exported search & path helpers ---------- */

/*
 * Search g_line_buf[0..line_len) for g_pattern_buf[0..pat_len).
 * flags: CLUSLOG_FIND_UP | CLUSLOG_FIND_MATCHCASE | CLUSLOG_FIND_WHOLE_WORD.
 * Returns match offset (>= 0) or -1 if not found.
 */
CLUSLOG_EXPORT int32_t cluslog_find_in_line(uint32_t line_len, uint32_t pat_len, uint32_t start_pos, uint32_t flags) {
    int32_t pos;
    if (line_len > CLUSLOG_IO_BUF_SIZE) line_len = CLUSLOG_IO_BUF_SIZE;
    if (pat_len > CLUSLOG_PATTERN_BUF_SIZE) pat_len = CLUSLOG_PATTERN_BUF_SIZE;
    pos = search_slice(g_line_buf, line_len, g_pattern_buf, pat_len, start_pos, flags);
    if (pos >= 0) {
        g_last_find_offset = (uint32_t)pos;
        g_last_find_len = pat_len;
    }
    return pos;
}

CLUSLOG_EXPORT uint32_t cluslog_get_last_find_offset(void) { return g_last_find_offset; }
CLUSLOG_EXPORT uint32_t cluslog_get_last_find_len(void) { return g_last_find_len; }

/*
 * Extract display filename mirroring CApplicationWindow::_GetFilename.
 * Input in g_line_buf[0..len), output in g_out_buf, returns output length.
 */
CLUSLOG_EXPORT uint32_t cluslog_get_display_filename(uint32_t len) {
    uint32_t start = 0u;
    uint32_t out_len = 0u;
    uint32_t i;
    uint32_t last_slash = 0u;
    uint8_t has_slash = 0u;

    if (len > CLUSLOG_IO_BUF_SIZE) len = CLUSLOG_IO_BUF_SIZE;

    if (g_show_server_names && len >= 2u && g_line_buf[0] == (uint8_t)'\\' && g_line_buf[1] == (uint8_t)'\\') {
        uint32_t p = 2u;
        while (p < len && g_line_buf[p] != (uint8_t)'\\' && g_line_buf[p] != 0u) {
            p++;
        }
        start = 0u;
        out_len = p;
    } else {
        for (i = 0u; i < len && g_line_buf[i] != 0u; i++) {
            if (g_line_buf[i] == (uint8_t)'\\' || g_line_buf[i] == (uint8_t)'/') {
                last_slash = i;
                has_slash = 1u;
            }
        }
        if (has_slash) {
            start = last_slash + 1u;
            out_len = (i > start) ? (i - start) : 0u;
        } else {
            start = 0u;
            out_len = i;
        }
    }

    if (out_len >= CLUSLOG_IO_BUF_SIZE) out_len = CLUSLOG_IO_BUF_SIZE - 1u;
    for (i = 0u; i < out_len; i++) {
        g_out_buf[i] = g_line_buf[start + i];
    }
    g_out_buf[out_len] = 0u;
    return out_len;
}

/* Format line number into g_out_buf (5-digit for CFileWindow or 7-digit for CApplicationWindow). */
CLUSLOG_EXPORT uint32_t cluslog_format_line_number(uint32_t line_num, uint32_t width) {
    uint32_t w = (width == 5u) ? 5u : 7u;
    uint32_t v = line_num;
    uint32_t i;
    for (i = w; i > 0u; i--) {
        g_out_buf[i - 1u] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    g_out_buf[w] = 0u;
    return w;
}
