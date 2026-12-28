/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 tree.com
 * directory-tree formatter, switch parser, glyph sets, and stats tracker.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/tree/tree.hxx
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/tree/tree.cxx
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/ulib/src/rtmsg.mc
 */

#include <stdint.h>

#ifdef __wasm__
#define TREE_EXPORT __attribute__((used, visibility("default")))
#else
#define TREE_EXPORT
#endif

/* Unicode box-drawing code points from tree.cxx lines 58-62 */
#define UNICODE_SINGLE_LEFT_T             0x251Cu
#define UNICODE_SINGLE_BOTTOM_LEFT_CORNER 0x2514u
#define UNICODE_SINGLE_BOTTOM_HORIZONTAL  0x2500u
#define UNICODE_SINGLE_VERTICAL           0x2502u
#define UNICODE_SPACE                     0x0020u

/* OEM CP437 byte equivalents for box-drawing characters */
#define OEM_SINGLE_LEFT_T             0xC3u
#define OEM_SINGLE_BOTTOM_LEFT_CORNER 0xC0u
#define OEM_SINGLE_BOTTOM_HORIZONTAL  0xC4u
#define OEM_SINGLE_VERTICAL           0xB3u
#define OEM_SPACE                     0x20u

/* Glyph selector IDs for tree_get_glyph_* */
#define TREE_GLYPH_LEFT_T             0u
#define TREE_GLYPH_BOTTOM_LEFT_CORNER 1u
#define TREE_GLYPH_BOTTOM_HORIZONTAL  2u
#define TREE_GLYPH_VERTICAL           3u
#define TREE_GLYPH_SPACE              4u

/* Node kind values for prefix and line builders */
#define TREE_NODE_DIR_MID  0u
#define TREE_NODE_DIR_LAST 1u
#define TREE_NODE_FILE     2u

/* Console output code pages treated as DBCS in tree.cxx (FE_SB, lines 158-165) */
#define TREE_CP_US_OEM   437u
#define TREE_CP_JAPANESE 932u
#define TREE_CP_CHS      936u
#define TREE_CP_KOREAN   949u
#define TREE_CP_CHT      950u

/* Message IDs from base/fs/utils/ulib/src/rtmsg.mc (lines 2312-2386) */
#define MSG_TREE_NONE                         0u
#define MSG_TREE_INVALID_SWITCH               11000u
#define MSG_TREE_INVALID_PATH                 11001u
#define MSG_TREE_NO_SUBDIRECTORIES            11002u
#define MSG_TREE_DIR_LISTING_NO_VOLUME_NAME   11003u
#define MSG_TREE_DIR_LISTING_WITH_VOLUME_NAME 11004u
#define MSG_TREE_32_BIT_SERIAL_NUMBER         11005u
#define MSG_TREE_64_BIT_SERIAL_NUMBER         11006u
#define MSG_TREE_HELP_MESSAGE                 11007u
#define MSG_TREE_SINGLE_BOTTOM_LEFT_CORNER    11008u
#define MSG_TREE_SINGLE_BOTTOM_HORIZONTAL     11009u
#define MSG_TREE_SINGLE_LEFT_T                11010u
#define MSG_TREE_PARAMETER_NOT_CORRECT        11011u
#define MSG_TREE_TOO_MANY_PARAMETERS          11012u
#define MSG_TREE_INVALID_DRIVE                11013u

/* FSN_ATTRIBUTE bits used by FsnFilterDirectory / FsnFilterFile (tree.cxx 374-429) */
#define FSN_ATTRIBUTE_HIDDEN    0x0002u
#define FSN_ATTRIBUTE_SYSTEM    0x0004u
#define FSN_ATTRIBUTE_DIRECTORY 0x0010u

/* Buffer sizes (kept static so wasm stack stays well under 64 KiB) */
#define TREE_INPUT_CAP   4096u
#define TREE_OUTPUT_CAP  16384u
#define TREE_PATH_CAP    512u
#define TREE_BAD_ARG_CAP 256u
#define TREE_MAX_DEPTH   32u

/* Static buffers and TREE class state */
static uint8_t g_input_buf[TREE_INPUT_CAP];
static uint8_t g_output_buf[TREE_OUTPUT_CAP];
static uint8_t g_path_buf[TREE_PATH_CAP];
static uint8_t g_bad_arg_buf[TREE_BAD_ARG_CAP];

static uint32_t g_output_len = 0u;
static uint32_t g_path_len = 0u;
static uint32_t g_bad_arg_len = 0u;

static uint32_t g_codepage = TREE_CP_US_OEM;
static uint32_t g_flag_display_files = 0u;       /* _FlagDisplayFiles (/F) */
static uint32_t g_flag_use_ascii = 0u;           /* _FlagUseAsciiCharacters (/A) */
static uint32_t g_flag_display_help = 0u;        /* _FlagDisplayHelp (/?) */
static uint32_t g_flag_path_supplied = 0u;       /* _FlagPathSupplied */
static uint32_t g_flag_at_least_one_subdir = 0u; /* _FlagAtLeastOneSubdir */
static uint32_t g_last_msg = MSG_TREE_NONE;

static uint32_t g_dir_count = 0u;
static uint32_t g_file_count = 0u;
static uint32_t g_max_depth = 0u;
static uint32_t g_total_bytes_lo = 0u;
static uint32_t g_total_bytes_hi = 0u;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint32_t is_sep(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t');
}

static uint32_t is_alpha_ascii(uint8_t c) {
    uint8_t u = to_upper_ascii(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z');
}

static void out_reset(void) {
    g_output_len = 0u;
}

static void out_byte(uint8_t b) {
    if (g_output_len < TREE_OUTPUT_CAP) {
        g_output_buf[g_output_len] = b;
        g_output_len++;
    }
}

static void out_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        out_byte((uint8_t)s[i]);
        i++;
    }
}

static void out_bytes(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_byte(src[i]);
    }
}

static void out_bytes_upper(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_byte(to_upper_ascii(src[i]));
    }
}

static void out_utf8_codepoint(uint32_t cp) {
    if (cp < 0x80u) {
        out_byte((uint8_t)cp);
    } else if (cp < 0x800u) {
        out_byte((uint8_t)(0xC0u | (cp >> 6)));
        out_byte((uint8_t)(0x80u | (cp & 0x3Fu)));
    } else {
        out_byte((uint8_t)(0xE0u | (cp >> 12)));
        out_byte((uint8_t)(0x80u | ((cp >> 6) & 0x3Fu)));
        out_byte((uint8_t)(0x80u | (cp & 0x3Fu)));
    }
}

static void out_hex_fixed(uint32_t val, uint32_t digits) {
    static const char hex[] = "0123456789ABCDEF";
    uint32_t i;
    for (i = 0u; i < digits; i++) {
        uint32_t shift = (digits - 1u - i) * 4u;
        out_byte((uint8_t)hex[(val >> shift) & 0xFu]);
    }
}

static void copy_bad_arg(const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t n = len;
    if (n > TREE_BAD_ARG_CAP) {
        n = TREE_BAD_ARG_CAP;
    }
    for (i = 0u; i < n; i++) {
        g_bad_arg_buf[i] = src[i];
    }
    g_bad_arg_len = n;
}

static void copy_path(const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t n = len;
    if (n > TREE_PATH_CAP) {
        n = TREE_PATH_CAP;
    }
    for (i = 0u; i < n; i++) {
        g_path_buf[i] = to_upper_ascii(src[i]);
    }
    g_path_len = n;
}

/* Check if path is just a drive specification like "C:" or "C:\" */
static uint32_t is_drive_only(const uint8_t *p, uint32_t len) {
    if (len == 2u && is_alpha_ascii(p[0]) && p[1] == (uint8_t)':') {
        return 1u;
    }
    if (len == 3u && is_alpha_ascii(p[0]) && p[1] == (uint8_t)':' &&
        (p[2] == (uint8_t)'\\' || p[2] == (uint8_t)'/')) {
        return 1u;
    }
    return 0u;
}

/*
 * Emit one branch segment according to tree.cxx lines 121-194 and 440-453.
 * kind:
 *   0 = middle branch    ("+---" / L"\u251c\u2500\u2500\u2500" / DBCS L"\u251c\u2500")
 *   1 = bottom branch    ("\---" / L"\u2514\u2500\u2500\u2500" / DBCS L"\u2514\u2500")
 *   2 = vertical connect ("|   " / L"\u2502   " / DBCS L"\u2502  ")
 *   3 = empty padding    ("    ")
 */
static void emit_segment(uint32_t kind, uint32_t use_ascii, uint32_t use_oem, uint32_t is_dbcs) {
    if (kind == 3u) {
        out_cstr("    ");
        return;
    }
    if (use_ascii != 0u) {
        if (kind == 0u) {
            out_cstr("+---");
        } else if (kind == 1u) {
            out_cstr("\\---");
        } else {
            out_cstr("|   ");
        }
        return;
    }
    if (use_oem != 0u) {
        if (kind == 0u) {
            out_byte(OEM_SINGLE_LEFT_T);
            out_byte(OEM_SINGLE_BOTTOM_HORIZONTAL);
            if (is_dbcs == 0u) {
                out_byte(OEM_SINGLE_BOTTOM_HORIZONTAL);
                out_byte(OEM_SINGLE_BOTTOM_HORIZONTAL);
            }
        } else if (kind == 1u) {
            out_byte(OEM_SINGLE_BOTTOM_LEFT_CORNER);
            out_byte(OEM_SINGLE_BOTTOM_HORIZONTAL);
            if (is_dbcs == 0u) {
                out_byte(OEM_SINGLE_BOTTOM_HORIZONTAL);
                out_byte(OEM_SINGLE_BOTTOM_HORIZONTAL);
            }
        } else {
            out_byte(OEM_SINGLE_VERTICAL);
            out_byte(OEM_SPACE);
            out_byte(OEM_SPACE);
            if (is_dbcs == 0u) {
                out_byte(OEM_SPACE);
            }
        }
        return;
    }
    /* UTF-8 encoding of tree.cxx Unicode box-drawing characters */
    if (kind == 0u) {
        out_utf8_codepoint(UNICODE_SINGLE_LEFT_T);
        out_utf8_codepoint(UNICODE_SINGLE_BOTTOM_HORIZONTAL);
        if (is_dbcs == 0u) {
            out_utf8_codepoint(UNICODE_SINGLE_BOTTOM_HORIZONTAL);
            out_utf8_codepoint(UNICODE_SINGLE_BOTTOM_HORIZONTAL);
        }
    } else if (kind == 1u) {
        out_utf8_codepoint(UNICODE_SINGLE_BOTTOM_LEFT_CORNER);
        out_utf8_codepoint(UNICODE_SINGLE_BOTTOM_HORIZONTAL);
        if (is_dbcs == 0u) {
            out_utf8_codepoint(UNICODE_SINGLE_BOTTOM_HORIZONTAL);
            out_utf8_codepoint(UNICODE_SINGLE_BOTTOM_HORIZONTAL);
        }
    } else {
        out_utf8_codepoint(UNICODE_SINGLE_VERTICAL);
        out_utf8_codepoint(UNICODE_SPACE);
        out_utf8_codepoint(UNICODE_SPACE);
        if (is_dbcs == 0u) {
            out_utf8_codepoint(UNICODE_SPACE);
        }
    }
}

static void append_prefix(
    uint32_t depth,
    uint32_t ancestor_last_mask,
    uint32_t node_kind,
    uint32_t has_subdirs,
    uint32_t use_ascii,
    uint32_t use_oem
) {
    uint32_t is_dbcs = (g_codepage == TREE_CP_JAPANESE ||
                        g_codepage == TREE_CP_CHS ||
                        g_codepage == TREE_CP_KOREAN ||
                        g_codepage == TREE_CP_CHT) ? 1u : 0u;
    uint32_t d;
    uint32_t clamped = depth;
    if (clamped > TREE_MAX_DEPTH) {
        clamped = TREE_MAX_DEPTH;
    }
    for (d = 0u; d < clamped; d++) {
        uint32_t is_last = (ancestor_last_mask >> d) & 1u;
        emit_segment(is_last != 0u ? 3u : 2u, use_ascii, use_oem, is_dbcs);
    }
    if (node_kind == TREE_NODE_DIR_MID) {
        emit_segment(0u, use_ascii, use_oem, is_dbcs);
    } else if (node_kind == TREE_NODE_DIR_LAST) {
        emit_segment(1u, use_ascii, use_oem, is_dbcs);
    } else {
        /* TREE_NODE_FILE: tree.cxx lines 776-790 */
        emit_segment(has_subdirs != 0u ? 2u : 3u, use_ascii, use_oem, is_dbcs);
    }
}

static void add_size_bytes(uint32_t size_bytes) {
    uint32_t next_lo = g_total_bytes_lo + size_bytes;
    if (next_lo < g_total_bytes_lo) {
        g_total_bytes_hi++;
    }
    g_total_bytes_lo = next_lo;
}

/* Buffer accessors */
TREE_EXPORT uint32_t tree_get_input_ptr(void)  { return (uint32_t)(uintptr_t)g_input_buf; }
TREE_EXPORT uint32_t tree_get_input_cap(void)  { return TREE_INPUT_CAP; }
TREE_EXPORT uint32_t tree_get_output_ptr(void) { return (uint32_t)(uintptr_t)g_output_buf; }
TREE_EXPORT uint32_t tree_get_output_len(void) { return g_output_len; }
TREE_EXPORT uint32_t tree_get_output_cap(void) { return TREE_OUTPUT_CAP; }
TREE_EXPORT uint32_t tree_get_path_ptr(void)   { return (uint32_t)(uintptr_t)g_path_buf; }
TREE_EXPORT uint32_t tree_get_path_len(void)   { return g_path_len; }
TREE_EXPORT uint32_t tree_get_bad_arg_ptr(void){ return (uint32_t)(uintptr_t)g_bad_arg_buf; }
TREE_EXPORT uint32_t tree_get_bad_arg_len(void){ return g_bad_arg_len; }

TREE_EXPORT void tree_reset(void) {
    zero_bytes(g_path_buf, TREE_PATH_CAP);
    zero_bytes(g_bad_arg_buf, TREE_BAD_ARG_CAP);
    g_output_len = 0u;
    g_path_len = 0u;
    g_bad_arg_len = 0u;
    g_codepage = TREE_CP_US_OEM;
    g_flag_display_files = 0u;
    g_flag_use_ascii = 0u;
    g_flag_display_help = 0u;
    g_flag_path_supplied = 0u;
    g_flag_at_least_one_subdir = 0u;
    g_last_msg = MSG_TREE_NONE;
    g_dir_count = 0u;
    g_file_count = 0u;
    g_max_depth = 0u;
    g_total_bytes_lo = 0u;
    g_total_bytes_hi = 0u;
}

TREE_EXPORT uint32_t tree_is_dbcs_cp(uint32_t codepage) {
    switch (codepage) {
        case TREE_CP_JAPANESE:
        case TREE_CP_CHS:
        case TREE_CP_KOREAN:
        case TREE_CP_CHT:
            return 1u;
        default:
            return 0u;
    }
}

TREE_EXPORT void tree_set_codepage(uint32_t codepage) {
    g_codepage = codepage;
}

TREE_EXPORT uint32_t tree_get_codepage(void) {
    return g_codepage;
}

TREE_EXPORT uint32_t tree_get_glyph_u16(uint32_t glyph_id) {
    switch (glyph_id) {
        case TREE_GLYPH_LEFT_T:             return UNICODE_SINGLE_LEFT_T;
        case TREE_GLYPH_BOTTOM_LEFT_CORNER: return UNICODE_SINGLE_BOTTOM_LEFT_CORNER;
        case TREE_GLYPH_BOTTOM_HORIZONTAL:  return UNICODE_SINGLE_BOTTOM_HORIZONTAL;
        case TREE_GLYPH_VERTICAL:           return UNICODE_SINGLE_VERTICAL;
        case TREE_GLYPH_SPACE:              return UNICODE_SPACE;
        default:                            return 0u;
    }
}

TREE_EXPORT uint32_t tree_get_glyph_oem(uint32_t glyph_id) {
    switch (glyph_id) {
        case TREE_GLYPH_LEFT_T:             return OEM_SINGLE_LEFT_T;
        case TREE_GLYPH_BOTTOM_LEFT_CORNER: return OEM_SINGLE_BOTTOM_LEFT_CORNER;
        case TREE_GLYPH_BOTTOM_HORIZONTAL:  return OEM_SINGLE_BOTTOM_HORIZONTAL;
        case TREE_GLYPH_VERTICAL:           return OEM_SINGLE_VERTICAL;
        case TREE_GLYPH_SPACE:              return OEM_SPACE;
        default:                            return 0u;
    }
}

TREE_EXPORT uint32_t tree_get_flag_files(void)              { return g_flag_display_files; }
TREE_EXPORT uint32_t tree_get_flag_ascii(void)              { return g_flag_use_ascii; }
TREE_EXPORT uint32_t tree_get_flag_help(void)               { return g_flag_display_help; }
TREE_EXPORT uint32_t tree_get_flag_path_supplied(void)      { return g_flag_path_supplied; }
TREE_EXPORT uint32_t tree_get_flag_at_least_one_subdir(void){ return g_flag_at_least_one_subdir; }
TREE_EXPORT uint32_t tree_get_last_msg(void)                { return g_last_msg; }

/*
 * Parse command-line arguments in g_input_buf[0..len) following TREE::Initialize
 * (tree.cxx lines 225-294, 298-355). Does not include argv[0].
 * Returns 0 on success (ready to walk tree), or the MSG_TREE_* code on help/error.
 */
TREE_EXPORT uint32_t tree_parse_cmdline(uint32_t len) {
    uint32_t n = len;
    uint32_t i = 0u;
    uint32_t have_path = 0u;
    uint8_t tok[TREE_PATH_CAP];

    if (n > TREE_INPUT_CAP) {
        n = TREE_INPUT_CAP;
    }

    g_flag_display_files = 0u;
    g_flag_use_ascii = 0u;
    g_flag_display_help = 0u;
    g_flag_path_supplied = 0u;
    g_flag_at_least_one_subdir = 0u;
    g_path_len = 0u;
    g_bad_arg_len = 0u;
    g_last_msg = MSG_TREE_NONE;

    while (i < n) {
        uint32_t tlen = 0u;
        uint32_t quoted = 0u;

        while (i < n && is_sep(g_input_buf[i]) != 0u) {
            i++;
        }
        if (i >= n) {
            break;
        }

        while (i < n) {
            uint8_t c = g_input_buf[i];
            if (c == (uint8_t)'"') {
                quoted = (quoted == 0u) ? 1u : 0u;
                i++;
                continue;
            }
            if (quoted == 0u && is_sep(c) != 0u) {
                break;
            }
            if (tlen < TREE_PATH_CAP) {
                tok[tlen] = c;
                tlen++;
            }
            i++;
        }

        if (tlen == 0u) {
            continue;
        }

        if (tok[0] == (uint8_t)'/') {
            uint8_t sw = (tlen >= 2u) ? to_upper_ascii(tok[1]) : 0u;
            if (tlen == 2u && sw == (uint8_t)'F') {
                g_flag_display_files = 1u;
            } else if (tlen == 2u && sw == (uint8_t)'A') {
                g_flag_use_ascii = 1u;
            } else if (tlen == 2u && sw == (uint8_t)'?') {
                g_flag_display_help = 1u;
            } else if (tlen > 2u && (sw == (uint8_t)'F' || sw == (uint8_t)'A' || sw == (uint8_t)'?')) {
                copy_bad_arg(tok, tlen);
                g_last_msg = MSG_TREE_PARAMETER_NOT_CORRECT;
                return MSG_TREE_PARAMETER_NOT_CORRECT;
            } else {
                copy_bad_arg(tok, tlen);
                g_last_msg = MSG_TREE_INVALID_SWITCH;
                return MSG_TREE_INVALID_SWITCH;
            }
        } else {
            if (have_path != 0u) {
                copy_bad_arg(tok, tlen);
                g_last_msg = MSG_TREE_TOO_MANY_PARAMETERS;
                return MSG_TREE_TOO_MANY_PARAMETERS;
            }
            have_path = 1u;
            copy_path(tok, tlen);
            if (is_drive_only(tok, tlen) != 0u) {
                g_flag_path_supplied = 0u;
            } else {
                g_flag_path_supplied = 1u;
            }
        }
    }

    if (g_flag_display_help != 0u) {
        g_last_msg = MSG_TREE_HELP_MESSAGE;
        return MSG_TREE_HELP_MESSAGE;
    }

    return 0u;
}

/* Filter predicates matching tree.cxx lines 374-377 and 425-429 */
TREE_EXPORT uint32_t tree_filter_match_dir(uint32_t attrs) {
    uint32_t forbidden = FSN_ATTRIBUTE_HIDDEN | FSN_ATTRIBUTE_SYSTEM;
    if ((attrs & FSN_ATTRIBUTE_DIRECTORY) == 0u) {
        return 0u;
    }
    if ((attrs & forbidden) != 0u) {
        return 0u;
    }
    return 1u;
}

TREE_EXPORT uint32_t tree_filter_match_file(uint32_t attrs) {
    uint32_t forbidden = FSN_ATTRIBUTE_DIRECTORY | FSN_ATTRIBUTE_HIDDEN | FSN_ATTRIBUTE_SYSTEM;
    if ((attrs & forbidden) != 0u) {
        return 0u;
    }
    return 1u;
}

/*
 * Format volume header matching TREE::DisplayVolumeInfo (tree.cxx 637-684)
 * and rtmsg.mc MSG_TREE_DIR_LISTING_* / MSG_TREE_*_BIT_SERIAL_NUMBER.
 * Reads volume label bytes from g_input_buf[0..vol_len).
 * Returns output length in g_output_buf.
 */
TREE_EXPORT uint32_t tree_format_volume_header(
    uint32_t vol_len,
    uint32_t serial_high,
    uint32_t serial_low
) {
    uint32_t n = vol_len;
    if (n > TREE_INPUT_CAP) {
        n = TREE_INPUT_CAP;
    }
    out_reset();
    if (n == 0u) {
        out_cstr("Folder PATH listing\r\n");
        g_last_msg = MSG_TREE_DIR_LISTING_NO_VOLUME_NAME;
    } else {
        out_cstr("Folder PATH listing for volume ");
        out_bytes(g_input_buf, n);
        out_cstr("\r\n");
        g_last_msg = MSG_TREE_DIR_LISTING_WITH_VOLUME_NAME;
    }
    out_cstr("Volume serial number is ");
    if (serial_high != 0u) {
        out_hex_fixed(serial_high, 8u);
        out_byte((uint8_t)' ');
        out_hex_fixed(serial_low >> 16, 4u);
        out_byte((uint8_t)':');
        out_hex_fixed(serial_low & 0xFFFFu, 4u);
    } else {
        out_hex_fixed(serial_low >> 16, 4u);
        out_byte((uint8_t)'-');
        out_hex_fixed(serial_low & 0xFFFFu, 4u);
    }
    out_cstr("\r\n");
    return g_output_len;
}

/*
 * Format the root line matching TREE::DisplayName when String == NULL
 * (tree.cxx lines 604-631).
 */
TREE_EXPORT uint32_t tree_format_root_line(uint32_t path_len, uint32_t path_supplied) {
    uint32_t n = path_len;
    if (n > TREE_INPUT_CAP) {
        n = TREE_INPUT_CAP;
    }
    out_reset();
    if (path_supplied != 0u) {
        out_bytes_upper(g_input_buf, n);
        out_cstr("\r\n");
    } else {
        out_bytes_upper(g_input_buf, n);
        out_cstr(".\r\n");
    }
    return g_output_len;
}

/*
 * Build only the tree branch prefix string into g_output_buf.
 * Returns prefix byte length.
 */
TREE_EXPORT uint32_t tree_build_prefix(
    uint32_t depth,
    uint32_t ancestor_last_mask,
    uint32_t node_kind,
    uint32_t has_subdirs,
    uint32_t use_ascii,
    uint32_t use_oem
) {
    out_reset();
    append_prefix(depth, ancestor_last_mask, node_kind, has_subdirs, use_ascii, use_oem);
    return g_output_len;
}

/*
 * Build a full node line (prefix + entry name + "\r\n") into g_output_buf.
 * Name is read from g_input_buf[0..name_len). Also updates directory/file stats.
 */
TREE_EXPORT uint32_t tree_format_node_line(
    uint32_t depth,
    uint32_t ancestor_last_mask,
    uint32_t node_kind,
    uint32_t has_subdirs,
    uint32_t name_len,
    uint32_t use_ascii,
    uint32_t use_oem
) {
    uint32_t n = name_len;
    if (n > TREE_INPUT_CAP) {
        n = TREE_INPUT_CAP;
    }
    out_reset();
    append_prefix(depth, ancestor_last_mask, node_kind, has_subdirs, use_ascii, use_oem);
    out_bytes(g_input_buf, n);
    out_cstr("\r\n");

    if (node_kind == TREE_NODE_FILE) {
        g_file_count++;
    } else {
        g_dir_count++;
        g_flag_at_least_one_subdir = 1u;
    }
    if (depth + 1u > g_max_depth) {
        g_max_depth = depth + 1u;
    }
    return g_output_len;
}

/*
 * Emit the blank connector line printed after the last file in a directory
 * (tree.cxx lines 801-804).
 */
TREE_EXPORT uint32_t tree_format_file_gap_line(
    uint32_t depth,
    uint32_t ancestor_last_mask,
    uint32_t has_subdirs,
    uint32_t use_ascii,
    uint32_t use_oem
) {
    out_reset();
    append_prefix(depth, ancestor_last_mask, TREE_NODE_FILE, has_subdirs, use_ascii, use_oem);
    out_cstr("\r\n");
    return g_output_len;
}

/*
 * Emit MSG_TREE_NO_SUBDIRECTORIES (rtmsg.mc line 2322) when no subdirectories exist
 * (tree.cxx lines 534-537).
 */
TREE_EXPORT uint32_t tree_format_no_subdirs(void) {
    out_reset();
    if (g_flag_at_least_one_subdir == 0u) {
        out_cstr("No subfolders exist \r\n\r\n");
        g_last_msg = MSG_TREE_NO_SUBDIRECTORIES;
    }
    return g_output_len;
}

TREE_EXPORT void tree_record_stats(uint32_t is_dir, uint32_t depth, uint32_t size_bytes) {
    if (is_dir != 0u) {
        g_dir_count++;
        g_flag_at_least_one_subdir = 1u;
    } else {
        g_file_count++;
        add_size_bytes(size_bytes);
    }
    if (depth > g_max_depth) {
        g_max_depth = depth;
    }
}

TREE_EXPORT uint32_t tree_get_dir_count(void)      { return g_dir_count; }
TREE_EXPORT uint32_t tree_get_file_count(void)     { return g_file_count; }
TREE_EXPORT uint32_t tree_get_max_depth(void)      { return g_max_depth; }
TREE_EXPORT uint32_t tree_get_total_bytes_lo(void) { return g_total_bytes_lo; }
TREE_EXPORT uint32_t tree_get_total_bytes_hi(void) { return g_total_bytes_hi; }
