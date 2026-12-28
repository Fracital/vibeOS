/*
 * Standalone freestanding C->WASM port of NT 5.1 fc.exe file-compare engine.
 *
 * Source references:
 *   base/fs/utils/fc/fc.hxx  (MAXFNAME, MAXLINESIZE, exit codes, LINETYPE, FC)
 *   base/fs/utils/fc/fc.cxx  (ExtBin, Initialize, ParseArguments, BinaryCompare,
 *                             compare, RealLineCompare, xfill, adjust, dump,
 *                             pline, fgetl)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Exit codes from base/fs/utils/fc/fc.hxx */
#define FC_FAILURE              0xFFFFFFFFu
#define FC_SUCCESS              0x0u
#define FC_FILES_ARE_DIFFERENT  0x1u
#define FC_FILES_NOT_FOUND      0x2u
#define FC_FILES_OFFLINE        0x4u

/* Limits from base/fs/utils/fc/fc.hxx */
#define FC_MAXFNAME             80u
#define FC_MAXLINESIZE          128u
#define FC_DEFAULT_SYNC         2u
#define FC_DEFAULT_CLINE        100u
#define FC_MAX_CLINE            256u
#define FC_TAB_WIDTH            8u

/* Internal static buffer sizes (kept static due to 64 KiB wasm stack) */
#define FC_INPUT_CAP            65536u
#define FC_CMD_CAP              512u
#define FC_OUT_CAP              4096u
#define FC_MAX_BIN_DIFFS        256u
#define FC_MAX_HUNKS            128u

/* ParseArguments status bits */
#define FC_PARSE_OK             0u
#define FC_PARSE_HELP           1u
#define FC_PARSE_INCOMPATIBLE   2u
#define FC_PARSE_INSUFFICIENT   3u
#define FC_PARSE_INVALID_SWITCH 4u

/* Option flags bitmask */
#define FC_FLAG_UNICODE         (1u << 0)
#define FC_FLAG_ABBREV          (1u << 1)
#define FC_FLAG_BINARY          (1u << 2)
#define FC_FLAG_LINE            (1u << 3)
#define FC_FLAG_NUMB            (1u << 4)
#define FC_FLAG_CASE_SENSITIVE  (1u << 5)
#define FC_FLAG_IGNORE_WS       (1u << 6)
#define FC_FLAG_EXPAND_TABS     (1u << 7)
#define FC_FLAG_SKIP_OFFLINE    (1u << 8)
#define FC_FLAG_HELP            (1u << 9)
#define FC_FLAG_INVALID_SW      (1u << 10)
#define FC_FLAG_INCOMPATIBLE    (1u << 11)
#define FC_FLAG_INSUFFICIENT    (1u << 12)

/* LINETYPE equivalent from base/fs/utils/fc/fc.hxx (ASCII mode) */
typedef struct fc_line_s {
    uint32_t line;
    uint8_t  text[FC_MAXLINESIZE];
} fc_line_t;

/* Binary difference entry (offset, byte1, byte2) */
typedef struct fc_bin_diff_s {
    uint32_t offset;
    uint32_t b1;
    uint32_t b2;
} fc_bin_diff_t;

/* Line-compare difference hunk summary */
typedef struct fc_hunk_s {
    uint32_t f1_start_line;
    uint32_t f1_count;
    uint32_t f2_start_line;
    uint32_t f2_count;
    uint32_t f1_end_line;
    uint32_t f2_end_line;
    uint32_t abbreviated;
} fc_hunk_t;

/* Static memory pools (no heap, no memcpy/memset emission) */
static uint8_t g_input1[FC_INPUT_CAP];
static uint8_t g_input2[FC_INPUT_CAP];
static uint8_t g_cmd[FC_CMD_CAP];
static uint8_t g_out[FC_OUT_CAP];
static uint8_t g_file1[FC_MAXFNAME];
static uint8_t g_file2[FC_MAXFNAME];

static fc_line_t g_buf1[FC_MAX_CLINE];
static fc_line_t g_buf2[FC_MAX_CLINE];
static fc_bin_diff_t g_bin_diffs[FC_MAX_BIN_DIFFS];
static fc_hunk_t g_hunks[FC_MAX_HUNKS];

/* FC class state from base/fs/utils/fc/fc.hxx */
static uint32_t g_ct_sync;
static uint32_t g_c_line;
static uint32_t g_flags;
static uint32_t g_parse_status;
static uint32_t g_exit_code;
static uint32_t g_diff_count;
static uint32_t g_len_mismatch;
static uint32_t g_resync_failed;
static uint32_t g_lines1_read;
static uint32_t g_lines2_read;
static uint32_t g_bytes1_read;
static uint32_t g_bytes2_read;
static uint32_t g_hunk_count;
static uint32_t g_bin_diff_stored;
static uint32_t g_out_len;

/* Binary file extensions table from base/fs/utils/fc/fc.cxx (ExtBin[]) */
static const char *const g_ext_bin[] = {
    "EXE", "OBJ", "LIB", "COM", "BIN", "SYS", (const char *)0
};

/* Freestanding byte utilities (avoid libc/compiler builtins) */
static void fc_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void fc_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t fc_strlen(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static uint8_t fc_toupper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint32_t fc_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t fc_is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t fc_min_u32(uint32_t a, uint32_t b) {
    return (a < b) ? a : b;
}

static int32_t fc_stricmp_cstr(const uint8_t *a, const char *b) {
    uint32_t i = 0u;
    while (a[i] != 0u && b[i] != 0) {
        uint8_t ca = fc_toupper(a[i]);
        uint8_t cb = fc_toupper((uint8_t)b[i]);
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
        i++;
    }
    return (int32_t)fc_toupper(a[i]) - (int32_t)fc_toupper((uint8_t)b[i]);
}

/* Match MBSTR::Strcmp / Stricmp / Strcmps / Strcmpis semantics */
static int32_t fc_cmp_lines(const uint8_t *a, const uint8_t *b, uint32_t case_sensitive, uint32_t ignore_ws) {
    uint32_t i = 0u;
    uint32_t j = 0u;

    if (!ignore_ws) {
        while (a[i] != 0u && b[j] != 0u) {
            uint8_t ca = case_sensitive ? a[i] : fc_toupper(a[i]);
            uint8_t cb = case_sensitive ? b[j] : fc_toupper(b[j]);
            if (ca != cb) {
                return (int32_t)ca - (int32_t)cb;
            }
            i++;
            j++;
        }
        {
            uint8_t ca = case_sensitive ? a[i] : fc_toupper(a[i]);
            uint8_t cb = case_sensitive ? b[j] : fc_toupper(b[j]);
            return (int32_t)ca - (int32_t)cb;
        }
    }

    /* /W: skip leading whitespace, collapse internal runs to single space, ignore trailing */
    while (a[i] != 0u && fc_is_space(a[i])) {
        i++;
    }
    while (b[j] != 0u && fc_is_space(b[j])) {
        j++;
    }

    while (a[i] != 0u || b[j] != 0u) {
        uint32_t sa = 0u;
        uint32_t sb = 0u;
        uint8_t ca;
        uint8_t cb;

        while (a[i] != 0u && fc_is_space(a[i])) {
            sa = 1u;
            i++;
        }
        while (b[j] != 0u && fc_is_space(b[j])) {
            sb = 1u;
            j++;
        }

        if (a[i] == 0u && b[j] == 0u) {
            return 0;
        }

        if (sa != sb) {
            return sa ? -1 : 1;
        }

        ca = case_sensitive ? a[i] : fc_toupper(a[i]);
        cb = case_sensitive ? b[j] : fc_toupper(b[j]);
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
        i++;
        j++;
    }

    return 0;
}

/* Check if filename extension matches ExtBin[] from base/fs/utils/fc/fc.cxx */
static uint32_t fc_has_binary_ext(const uint8_t *fname) {
    uint32_t len = fc_strlen(fname);
    uint32_t i;
    uint32_t dot = len;

    for (i = len; i > 0u; i--) {
        uint8_t c = fname[i - 1u];
        if (c == (uint8_t)'\\' || c == (uint8_t)'/') {
            break;
        }
        if (c == (uint8_t)'.') {
            dot = i - 1u;
            break;
        }
    }

    if (dot >= len || dot + 1u >= len) {
        return 0u;
    }

    for (i = 0u; g_ext_bin[i] != (const char *)0; i++) {
        if (fc_stricmp_cstr(&fname[dot + 1u], g_ext_bin[i]) == 0) {
            return 1u;
        }
    }
    return 0u;
}

/* Reset all state to FC::Initialize() defaults */
WASM_EXPORT void fc_reset(void) {
    g_ct_sync = FC_DEFAULT_SYNC;
    g_c_line = FC_DEFAULT_CLINE;
    g_flags = FC_FLAG_CASE_SENSITIVE | FC_FLAG_EXPAND_TABS | FC_FLAG_SKIP_OFFLINE;
    g_parse_status = FC_PARSE_OK;
    g_exit_code = FC_SUCCESS;
    g_diff_count = 0u;
    g_len_mismatch = 0u;
    g_resync_failed = 0u;
    g_lines1_read = 0u;
    g_lines2_read = 0u;
    g_bytes1_read = 0u;
    g_bytes2_read = 0u;
    g_hunk_count = 0u;
    g_bin_diff_stored = 0u;
    g_out_len = 0u;
    fc_zero_bytes(g_file1, FC_MAXFNAME);
    fc_zero_bytes(g_file2, FC_MAXFNAME);
    fc_zero_bytes(g_out, FC_OUT_CAP);
}

/* Parse a switch token starting after '/' */
static void fc_parse_switch(const uint8_t *tok, uint32_t len, uint32_t *saw_file_mode) {
    uint8_t c0;
    uint8_t c1;
    uint8_t c2;
    uint32_t i;
    uint32_t val;

    if (len == 0u) {
        g_flags |= FC_FLAG_INVALID_SW;
        return;
    }

    c0 = fc_toupper(tok[0]);
    if (len == 1u) {
        switch (c0) {
        case (uint8_t)'A':
            g_flags |= FC_FLAG_ABBREV;
            return;
        case (uint8_t)'L':
            g_flags |= FC_FLAG_LINE;
            *saw_file_mode = 1u;
            return;
        case (uint8_t)'B':
            g_flags |= FC_FLAG_BINARY;
            return;
        case (uint8_t)'C':
            g_flags &= ~FC_FLAG_CASE_SENSITIVE;
            return;
        case (uint8_t)'W':
            g_flags |= FC_FLAG_IGNORE_WS;
            return;
        case (uint8_t)'T':
            g_flags &= ~FC_FLAG_EXPAND_TABS;
            return;
        case (uint8_t)'N':
            g_flags |= FC_FLAG_NUMB;
            return;
        case (uint8_t)'U':
            g_flags |= FC_FLAG_UNICODE;
            return;
        case (uint8_t)'?':
            g_flags |= FC_FLAG_HELP;
            return;
        default:
            break;
        }
    }

    /* /LBn (line buffer size) */
    if (len >= 3u) {
        c1 = fc_toupper(tok[1]);
        if (c0 == (uint8_t)'L' && c1 == (uint8_t)'B') {
            val = 0u;
            for (i = 2u; i < len; i++) {
                if (!fc_is_digit(tok[i])) {
                    g_flags |= FC_FLAG_INVALID_SW;
                    return;
                }
                val = val * 10u + (uint32_t)(tok[i] - (uint8_t)'0');
                if (val > FC_MAX_CLINE) {
                    val = FC_MAX_CLINE;
                }
            }
            if (val == 0u) {
                val = FC_DEFAULT_CLINE;
            }
            g_c_line = val;
            g_flags |= FC_FLAG_LINE;
            *saw_file_mode = 1u;
            return;
        }
    }

    /* /OFF and /OFFLINE */
    if (len == 3u) {
        c1 = fc_toupper(tok[1]);
        c2 = fc_toupper(tok[2]);
        if (c0 == (uint8_t)'O' && c1 == (uint8_t)'F' && c2 == (uint8_t)'F') {
            g_flags &= ~FC_FLAG_SKIP_OFFLINE;
            return;
        }
    }
    if (len == 7u &&
        c0 == (uint8_t)'O' &&
        fc_toupper(tok[1]) == (uint8_t)'F' &&
        fc_toupper(tok[2]) == (uint8_t)'F' &&
        fc_toupper(tok[3]) == (uint8_t)'L' &&
        fc_toupper(tok[4]) == (uint8_t)'I' &&
        fc_toupper(tok[5]) == (uint8_t)'N' &&
        fc_toupper(tok[6]) == (uint8_t)'E') {
        g_flags &= ~FC_FLAG_SKIP_OFFLINE;
        return;
    }

    /* /nnnn (resync line count) */
    val = 0u;
    for (i = 0u; i < len; i++) {
        if (!fc_is_digit(tok[i])) {
            g_flags |= FC_FLAG_INVALID_SW;
            return;
        }
        val = val * 10u + (uint32_t)(tok[i] - (uint8_t)'0');
        if (val > FC_MAX_CLINE) {
            val = FC_MAX_CLINE;
        }
    }
    if (val == 0u) {
        val = FC_DEFAULT_SYNC;
    }
    g_ct_sync = val;
    g_flags |= FC_FLAG_LINE;
    *saw_file_mode = 1u;
}

/*
 * Parse command line stored in g_cmd (length cmd_len).
 * Follows FC::ParseArguments() in base/fs/utils/fc/fc.cxx.
 */
WASM_EXPORT uint32_t fc_parse_args(uint32_t cmd_len) {
    uint32_t i = 0u;
    uint32_t file_count = 0u;
    uint32_t saw_line_mode = 0u;
    uint8_t tok[FC_MAXFNAME];

    if (cmd_len > FC_CMD_CAP) {
        cmd_len = FC_CMD_CAP;
    }

    fc_reset();

    while (i < cmd_len) {
        uint32_t tlen = 0u;
        uint32_t quoted = 0u;

        while (i < cmd_len && (g_cmd[i] == (uint8_t)' ' || g_cmd[i] == (uint8_t)'\t')) {
            i++;
        }
        if (i >= cmd_len) {
            break;
        }

        if (g_cmd[i] == (uint8_t)'"') {
            quoted = 1u;
            i++;
        }

        while (i < cmd_len) {
            uint8_t c = g_cmd[i];
            if (quoted) {
                if (c == (uint8_t)'"') {
                    i++;
                    break;
                }
            } else {
                if (c == (uint8_t)' ' || c == (uint8_t)'\t') {
                    break;
                }
            }
            if (tlen + 1u < FC_MAXFNAME) {
                tok[tlen++] = c;
            }
            i++;
        }
        tok[tlen] = 0u;

        if (!quoted && tlen > 0u && tok[0] == (uint8_t)'/') {
            fc_parse_switch(&tok[1], tlen - 1u, &saw_line_mode);
        } else {
            uint32_t k;
            if (file_count == 0u) {
                for (k = 0u; k < tlen && k + 1u < FC_MAXFNAME; k++) {
                    g_file1[k] = fc_toupper(tok[k]);
                }
                g_file1[k] = 0u;
                file_count = 1u;
            } else if (file_count == 1u) {
                for (k = 0u; k < tlen && k + 1u < FC_MAXFNAME; k++) {
                    g_file2[k] = fc_toupper(tok[k]);
                }
                g_file2[k] = 0u;
                file_count = 2u;
            }
        }
    }

    if ((g_flags & FC_FLAG_HELP) != 0u) {
        g_parse_status = FC_PARSE_HELP;
        g_exit_code = FC_FAILURE;
        return g_parse_status;
    }

    /* /B is incompatible with /L and /N (base/fs/utils/fc/fc.cxx) */
    if ((g_flags & FC_FLAG_BINARY) != 0u &&
        ((g_flags & FC_FLAG_LINE) != 0u || (g_flags & FC_FLAG_NUMB) != 0u)) {
        g_flags |= FC_FLAG_INCOMPATIBLE;
        g_parse_status = FC_PARSE_INCOMPATIBLE;
        g_exit_code = FC_FAILURE;
        return g_parse_status;
    }

    if (file_count < 2u) {
        g_flags |= FC_FLAG_INSUFFICIENT;
        g_parse_status = FC_PARSE_INSUFFICIENT;
        g_exit_code = FC_FAILURE;
        return g_parse_status;
    }

    if ((g_flags & FC_FLAG_BINARY) == 0u && !saw_line_mode) {
        if (fc_has_binary_ext(g_file1)) {
            g_flags |= FC_FLAG_BINARY;
        } else {
            g_flags |= FC_FLAG_LINE;
        }
    }

    if ((g_flags & FC_FLAG_INVALID_SW) != 0u) {
        g_parse_status = FC_PARSE_INVALID_SWITCH;
    } else {
        g_parse_status = FC_PARSE_OK;
    }
    return g_parse_status;
}

/*
 * Read up to ct lines from src[pos..src_len] into pl[].
 * Mirrors FC::xfill() and FC::fgetl() in base/fs/utils/fc/fc.cxx.
 */
static uint32_t fc_xfill(
    fc_line_t *pl,
    const uint8_t *src,
    uint32_t src_len,
    uint32_t *pos,
    uint32_t ct,
    uint32_t *plnum,
    uint32_t expand_tabs,
    uint32_t ignore_ws
) {
    uint32_t count = 0u;

    while (ct > 0u && *pos < src_len) {
        uint32_t col = 0u;
        uint32_t limit = FC_MAXLINESIZE - 1u;

        while (*pos < src_len) {
            uint8_t c = src[*pos];
            (*pos)++;

            if (c == (uint8_t)'\n') {
                break;
            }
            if (c == (uint8_t)'\r') {
                continue;
            }
            if (c == (uint8_t)'\t' && expand_tabs) {
                uint32_t spaces = FC_TAB_WIDTH - (col & (FC_TAB_WIDTH - 1u));
                uint32_t s;
                for (s = 0u; s < spaces && col < limit; s++) {
                    pl[count].text[col++] = (uint8_t)' ';
                }
            } else {
                if (col < limit) {
                    pl[count].text[col++] = c;
                }
            }
        }
        pl[count].text[col] = 0u;

        if (ignore_ws && fc_cmp_lines(pl[count].text, (const uint8_t *)"", 1u, 1u) == 0) {
            pl[count].text[0] = 0u;
            (*plnum)++;
            ct--;
            continue;
        }

        if (col != 0u || !ignore_ws) {
            (*plnum)++;
            pl[count].line = *plnum;
            count++;
        }
        ct--;
    }

    return count;
}

/* Shift remaining lines down to index 0 (FC::adjust in base/fs/utils/fc/fc.cxx) */
static uint32_t fc_adjust(fc_line_t *pl, uint32_t ml, uint32_t lt) {
    uint32_t rem;
    uint32_t i;

    if (ml <= lt) {
        return 0u;
    }

    rem = ml - lt;
    for (i = 0u; i < rem; i++) {
        pl[i].line = pl[i + lt].line;
        fc_copy_bytes(pl[i].text, pl[i + lt].text, FC_MAXLINESIZE);
    }
    return rem;
}

/* Compare ct consecutive lines starting at s1/s2 (FC::compare in base/fs/utils/fc/fc.cxx) */
static uint32_t fc_compare_range(
    uint32_t l1,
    uint32_t s1,
    uint32_t l2,
    uint32_t s2,
    uint32_t ct,
    uint32_t case_sensitive,
    uint32_t ignore_ws
) {
    uint32_t k;

    if (ct == 0u || s1 + ct > l1 || s2 + ct > l2) {
        return 0u;
    }

    for (k = 0u; k < ct; k++) {
        if (fc_cmp_lines(g_buf1[s1 + k].text, g_buf2[s2 + k].text, case_sensitive, ignore_ws) != 0) {
            return 0u;
        }
    }
    return 1u;
}

static void fc_record_hunk(const fc_line_t *b1, uint32_t end1, const fc_line_t *b2, uint32_t end2, uint32_t abbrev) {
    if (g_hunk_count >= FC_MAX_HUNKS) {
        return;
    }
    {
        fc_hunk_t *h = &g_hunks[g_hunk_count];
        h->f1_start_line = (end1 > 0u) ? b1[0].line : 0u;
        h->f1_count = end1;
        h->f1_end_line = (end1 > 0u) ? b1[end1 - 1u].line : 0u;
        h->f2_start_line = (end2 > 0u) ? b2[0].line : 0u;
        h->f2_count = end2;
        h->f2_end_line = (end2 > 0u) ? b2[end2 - 1u].line : 0u;
        h->abbreviated = (abbrev && (end1 > 3u || end2 > 3u)) ? 1u : 0u;
        g_hunk_count++;
    }
}

/*
 * Binary byte-by-byte compare on g_input1[0..len1] and g_input2[0..len2].
 * Follows FC::BinaryCompare() in base/fs/utils/fc/fc.cxx.
 */
WASM_EXPORT uint32_t fc_binary_compare(uint32_t len1, uint32_t len2) {
    uint32_t common;
    uint32_t i;
    uint32_t f_same = 1u;

    if (len1 > FC_INPUT_CAP) {
        len1 = FC_INPUT_CAP;
    }
    if (len2 > FC_INPUT_CAP) {
        len2 = FC_INPUT_CAP;
    }

    g_bytes1_read = len1;
    g_bytes2_read = len2;
    g_diff_count = 0u;
    g_bin_diff_stored = 0u;
    g_len_mismatch = 0u;
    g_hunk_count = 0u;
    g_resync_failed = 0u;

    common = fc_min_u32(len1, len2);
    for (i = 0u; i < common; i++) {
        if (g_input1[i] != g_input2[i]) {
            f_same = 0u;
            g_diff_count++;
            if (g_bin_diff_stored < FC_MAX_BIN_DIFFS) {
                g_bin_diffs[g_bin_diff_stored].offset = i;
                g_bin_diffs[g_bin_diff_stored].b1 = (uint32_t)g_input1[i];
                g_bin_diffs[g_bin_diff_stored].b2 = (uint32_t)g_input2[i];
                g_bin_diff_stored++;
            }
        }
    }

    if (len1 != len2) {
        f_same = 0u;
        g_len_mismatch = (len1 > len2) ? 1u : 2u;
    }

    g_exit_code = f_same ? FC_SUCCESS : FC_FILES_ARE_DIFFERENT;
    return g_exit_code;
}

/*
 * ASCII line-by-line compare with resync window matching.
 * Follows FC::RealLineCompare() in base/fs/utils/fc/fc.cxx.
 */
WASM_EXPORT uint32_t fc_line_compare(uint32_t len1, uint32_t len2) {
    uint32_t pos1 = 0u;
    uint32_t pos2 = 0u;
    uint32_t l1 = 0u;
    uint32_t l2 = 0u;
    uint32_t line1 = 0u;
    uint32_t line2 = 0u;
    uint32_t f_same = 1u;
    uint32_t c_line = g_c_line;
    uint32_t ct_sync = g_ct_sync;
    uint32_t case_sensitive = (g_flags & FC_FLAG_CASE_SENSITIVE) ? 1u : 0u;
    uint32_t ignore_ws = (g_flags & FC_FLAG_IGNORE_WS) ? 1u : 0u;
    uint32_t expand_tabs = (g_flags & FC_FLAG_EXPAND_TABS) ? 1u : 0u;
    uint32_t abbrev = (g_flags & FC_FLAG_ABBREV) ? 1u : 0u;

    if (len1 > FC_INPUT_CAP) {
        len1 = FC_INPUT_CAP;
    }
    if (len2 > FC_INPUT_CAP) {
        len2 = FC_INPUT_CAP;
    }
    if (c_line == 0u || c_line > FC_MAX_CLINE) {
        c_line = FC_DEFAULT_CLINE;
    }
    if (ct_sync == 0u) {
        ct_sync = FC_DEFAULT_SYNC;
    }

    g_bytes1_read = len1;
    g_bytes2_read = len2;
    g_diff_count = 0u;
    g_len_mismatch = 0u;
    g_hunk_count = 0u;
    g_resync_failed = 0u;

    for (;;) {
        uint32_t xc;
        uint32_t yc;
        uint32_t xp;
        uint32_t yp;
        uint32_t xd;
        uint32_t yd;
        uint32_t i;
        uint32_t matched = 0u;

        l1 += fc_xfill(&g_buf1[l1], g_input1, len1, &pos1, c_line - l1, &line1, expand_tabs, ignore_ws);
        l2 += fc_xfill(&g_buf2[l2], g_input2, len2, &pos2, c_line - l2, &line2, expand_tabs, ignore_ws);

        if (l1 == 0u && l2 == 0u) {
            break;
        }

        xc = fc_min_u32(l1, l2);
        for (i = 0u; i < xc; i++) {
            if (!fc_compare_range(l1, i, l2, i, 1u, case_sensitive, ignore_ws)) {
                break;
            }
        }

        if (i != xc) {
            i = (i > 1u) ? (i - 1u) : 0u;
        }

        l1 = fc_adjust(g_buf1, l1, i);
        l2 = fc_adjust(g_buf2, l2, i);

        if (l1 == 0u && l2 == 0u) {
            continue;
        }

        l1 += fc_xfill(&g_buf1[l1], g_input1, len1, &pos1, c_line - l1, &line1, expand_tabs, ignore_ws);
        l2 += fc_xfill(&g_buf2[l2], g_input2, len2, &pos2, c_line - l2, &line2, expand_tabs, ignore_ws);

        xd = 0u;
        yd = 0u;
        xc = 1u;
        yc = 1u;
        xp = 1u;
        yp = 1u;

        for (;;) {
            uint32_t m;

            if (xc <= l1 && yp <= l2) {
                m = fc_min_u32(l1 - xc, l2 - yp);
                m = fc_min_u32(m, ct_sync);
                if (fc_compare_range(l1, xc, l2, yp, m, case_sensitive, ignore_ws)) {
                    f_same = 0u;
                    g_diff_count++;
                    fc_record_hunk(g_buf1, xc, g_buf2, yp, abbrev);
                    l1 = fc_adjust(g_buf1, l1, xc);
                    l2 = fc_adjust(g_buf2, l2, yp);
                    matched = 1u;
                    break;
                }
            }

            if (xp <= l1 && yc <= l2) {
                m = fc_min_u32(l1 - xp, l2 - yc);
                m = fc_min_u32(m, ct_sync);
                if (fc_compare_range(l1, xp, l2, yc, m, case_sensitive, ignore_ws)) {
                    f_same = 0u;
                    g_diff_count++;
                    fc_record_hunk(g_buf1, xp, g_buf2, yc, abbrev);
                    l1 = fc_adjust(g_buf1, l1, xp);
                    l2 = fc_adjust(g_buf2, l2, yc);
                    matched = 1u;
                    break;
                }
            }

            xp++;
            if (xp > xc) {
                xp = 1u;
                xc++;
                if (xc >= l1) {
                    xc = l1;
                    xd = 1u;
                }
            }

            yp++;
            if (yp > yc) {
                yp = 1u;
                yc++;
                if (yc >= l2) {
                    yc = l2;
                    yd = 1u;
                }
            }

            if (xd && yd) {
                break;
            }
        }

        if (!matched) {
            f_same = 0u;
            g_diff_count++;
            if (l1 >= c_line || l2 >= c_line) {
                g_resync_failed = 1u;
            }
            fc_record_hunk(g_buf1, l1, g_buf2, l2, abbrev);
            break;
        }
    }

    g_lines1_read = line1;
    g_lines2_read = line2;
    g_exit_code = f_same ? FC_SUCCESS : FC_FILES_ARE_DIFFERENT;
    return g_exit_code;
}

/* Dispatch comparison based on parsed flags (FC::comp in base/fs/utils/fc/fc.cxx) */
WASM_EXPORT uint32_t fc_run(uint32_t len1, uint32_t len2) {
    if (g_parse_status == FC_PARSE_HELP ||
        g_parse_status == FC_PARSE_INCOMPATIBLE ||
        g_parse_status == FC_PARSE_INSUFFICIENT) {
        return g_exit_code;
    }

    if ((g_flags & FC_FLAG_BINARY) != 0u) {
        return fc_binary_compare(len1, len2);
    }
    return fc_line_compare(len1, len2);
}

/* Buffer pointer getters for zero-copy JS/WASM interop */
WASM_EXPORT uint32_t fc_get_input1_ptr(void) { return (uint32_t)(uintptr_t)g_input1; }
WASM_EXPORT uint32_t fc_get_input2_ptr(void) { return (uint32_t)(uintptr_t)g_input2; }
WASM_EXPORT uint32_t fc_get_input_cap(void)  { return FC_INPUT_CAP; }
WASM_EXPORT uint32_t fc_get_cmd_ptr(void)    { return (uint32_t)(uintptr_t)g_cmd; }
WASM_EXPORT uint32_t fc_get_cmd_cap(void)    { return FC_CMD_CAP; }
WASM_EXPORT uint32_t fc_get_file1_ptr(void)  { return (uint32_t)(uintptr_t)g_file1; }
WASM_EXPORT uint32_t fc_get_file2_ptr(void)  { return (uint32_t)(uintptr_t)g_file2; }
WASM_EXPORT uint32_t fc_get_out_ptr(void)    { return (uint32_t)(uintptr_t)g_out; }

/* Stats & state getters */
WASM_EXPORT uint32_t fc_get_flags(void)         { return g_flags; }
WASM_EXPORT uint32_t fc_get_ct_sync(void)       { return g_ct_sync; }
WASM_EXPORT uint32_t fc_get_c_line(void)        { return g_c_line; }
WASM_EXPORT uint32_t fc_get_parse_status(void)  { return g_parse_status; }
WASM_EXPORT uint32_t fc_get_exit_code(void)     { return g_exit_code; }
WASM_EXPORT uint32_t fc_get_diff_count(void)    { return g_diff_count; }
WASM_EXPORT uint32_t fc_get_len_mismatch(void)  { return g_len_mismatch; }
WASM_EXPORT uint32_t fc_get_resync_failed(void) { return g_resync_failed; }
WASM_EXPORT uint32_t fc_get_lines1(void)        { return g_lines1_read; }
WASM_EXPORT uint32_t fc_get_lines2(void)        { return g_lines2_read; }
WASM_EXPORT uint32_t fc_get_bytes1(void)        { return g_bytes1_read; }
WASM_EXPORT uint32_t fc_get_bytes2(void)        { return g_bytes2_read; }
WASM_EXPORT uint32_t fc_get_hunk_count(void)    { return g_hunk_count; }
WASM_EXPORT uint32_t fc_get_bin_diff_count(void){ return g_bin_diff_stored; }
WASM_EXPORT uint32_t fc_get_bin_diff_ptr(void)  { return (uint32_t)(uintptr_t)g_bin_diffs; }
WASM_EXPORT uint32_t fc_get_hunks_ptr(void)     { return (uint32_t)(uintptr_t)g_hunks; }
WASM_EXPORT uint32_t fc_get_out_len(void)       { return g_out_len; }
