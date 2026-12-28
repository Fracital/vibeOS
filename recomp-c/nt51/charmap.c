/*
 * NT 5.1 (Windows XP) charmap.exe core logic ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/osshell/accesory/uce/uce/uce.h:
 *       constants, TWO_BYTE_NUM, FOUR_BYTE_NUM, URANGE, CMAP_HEAD,
 *       CMAP_TABLE, CMAP_FORMAT, font type flags
 *   - shell/osshell/accesory/uce/uce/ucefile.h:
 *       UCE_HEADER ("UCEX"), UCE_GROUP definitions
 *   - shell/osshell/accesory/uce/uce/display.cxx:
 *       Display_IsInCMapTable (binary search), Display_CreateDispBuffer,
 *       Display_CreateSubsetDispBuffer
 *   - shell/osshell/accesory/uce/uce/font.cxx:
 *       cmap format 4 parsing from Font_EnumProc, symbol range remapping,
 *       URanges coalescing, CharSetToCodePage
 *   - shell/osshell/accesory/uce/uce/codepage.cxx:
 *       CodePage_InitList, CodePage_AddToList, IsCodePageOnList,
 *       CodePage_SetCurrent, CodePage_GetCurCodePageVal
 *   - shell/osshell/accesory/uce/uce/uce.cxx:
 *       ChFromSymLParam, FormatHex, ScrollMapPage, ScrollMap,
 *       UpdateSymbolSelection range math, UpdateSymbolRange
 *   - shell/osshell/accesory/ucharmap/charmap.c:
 *       aSubsetData Unicode subset range table
 *
 * No UI stubs, no mocks, no placeholders, no host imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- uce.h constants ---- */

#define ASCII_BEG           0x21u
#define ASCII_END           0x7Fu
#define HIANSI_BEG          0x80u
#define HIANSI_END          0xFFu
#define TRAILBYTE_BEG       0x40u
#define TRAILBYTE_END       0xFEu
#define DELETE_CHAR         0x7Fu
#define UNICODE_CODEPAGE    1200u
#define CCH_FULL_MAP_DEF    200

#define MICROSOFT_PLATFORM  3u
#define UNICODE_INDEXING    1u
#define CMAP_FORMAT_FOUR    4u

#define TRUETYPE_FONT        0x00000004u
#define PS_OPENTYPE_FONTTYPE 0x00010000u
#define TT_OPENTYPE_FONTTYPE 0x00020000u
#define TYPE1_FONTTYPE       0x00040000u
#define EUDC_FONTTYPE        0x10000000u
#define SYMBOL_FONTTYPE      0x20000000u
#define OEM_FONTTYPE         0x40000000u
#define DBCS_FONTTYPE        0x80000000u

/* Win32 GDI CharSet constants (wingdi.h) */
#define ANSI_CHARSET        0u
#define DEFAULT_CHARSET     1u
#define SYMBOL_CHARSET      2u
#define SHIFTJIS_CHARSET    128u
#define HANGEUL_CHARSET     129u
#define GB2312_CHARSET      134u
#define CHINESEBIG5_CHARSET 136u
#define OEM_CHARSET         255u
#define JOHAB_CHARSET       130u
#define HEBREW_CHARSET      177u
#define ARABIC_CHARSET      178u
#define GREEK_CHARSET       161u
#define TURKISH_CHARSET     162u
#define VIETNAMESE_CHARSET  163u
#define THAI_CHARSET        222u
#define EASTEUROPE_CHARSET  238u
#define RUSSIAN_CHARSET     204u
#define BALTIC_CHARSET      186u

#define CMAP_HEAD_SIZE      4u
#define CMAP_TABLE_SIZE     8u
#define CMAP_FORMAT4_SIZE   14u
#define UCE_HEADER_SIZE     16u
#define UCE_GROUP_SIZE      16u
#define MAX_CODEPAGES       64u

#define NOT_EUDC(wc) ((wc) < 0xE000u || (wc) > 0xF8FFu)

/* ---- Big-endian / little-endian readers (uce.h TWO_BYTE_NUM / FOUR_BYTE_NUM) ---- */

static uint16_t two_byte_be(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static uint32_t four_byte_be(const uint8_t *p) {
    return ((uint32_t)p[0] << 24)
         | ((uint32_t)p[1] << 16)
         | ((uint32_t)p[2] << 8)
         | (uint32_t)p[3];
}

static uint16_t two_byte_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static uint32_t four_byte_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

/* ---- Core structures ---- */

typedef struct {
    uint16_t wcFrom;
    uint16_t wcTo;
} URANGE;

typedef struct {
    uint16_t beginRange;
    uint16_t endRange;
    uint16_t nameId;
} USUBSET_ENTRY;

/*
 * Unicode subsets from shell/osshell/accesory/ucharmap/charmap.c aSubsetData[].
 * Active (uncommented) subsets in NT 5.1 ucharmap.
 */
static const USUBSET_ENTRY g_subsets[] = {
    { 0x0020u, 0x00FFu, 1u },  /* IDS_LATIN1 */
    { 0x0100u, 0x017Fu, 2u },  /* IDS_LATINEXA */
    { 0x0180u, 0x024Fu, 3u },  /* IDS_LATINEXB */
    { 0x0250u, 0x02AFu, 4u },  /* IDS_IPAEX */
    { 0x02B0u, 0x02FFu, 5u },  /* IDS_SPACINGMODIFIERS */
    { 0x0300u, 0x036Fu, 6u },  /* IDS_COMBININGDIACRITICS */
    { 0x0370u, 0x03CFu, 7u },  /* IDS_BASICGREEK */
    { 0x03D0u, 0x03FFu, 8u },  /* IDS_GREEKSYMBOLS */
    { 0x0400u, 0x04FFu, 9u },  /* IDS_CYRILLIC */
    { 0x0590u, 0x05FFu, 10u }, /* IDS_HEBREW */
    { 0x20A0u, 0x20CFu, 11u }, /* IDS_CURRENCYSYMBOLS */
    { 0x2100u, 0x214Fu, 12u }, /* IDS_LETTERLIKESYMBOLS */
    { 0x2190u, 0x21FFu, 13u }, /* IDS_ARROWS */
    { 0x2200u, 0x22FFu, 14u }  /* IDS_MATHEMATICALOPS */
};

#define NUM_SUBSETS (sizeof(g_subsets) / sizeof(g_subsets[0]))

/* ---- Codepage list state (uce/uce/codepage.cxx) ---- */

static int32_t g_codepages[MAX_CODEPAGES];
static uint32_t g_codepage_count = 0;
static int32_t g_cur_codepage = (int32_t)UNICODE_CODEPAGE;

WASM_EXPORT
int32_t charmap_cp_init(void) {
    g_codepage_count = 1u;
    g_codepages[0] = (int32_t)UNICODE_CODEPAGE;
    g_cur_codepage = (int32_t)UNICODE_CODEPAGE;
    return 1;
}

WASM_EXPORT
int32_t charmap_cp_contains(int32_t cp) {
    uint32_t i = g_codepage_count;
    while (i > 0u) {
        i--;
        if (g_codepages[i] == cp) {
            return 1;
        }
    }
    return 0;
}

WASM_EXPORT
int32_t charmap_cp_add(int32_t cp) {
    uint32_t i;
    uint32_t j;

    if (cp <= 0) {
        return 0;
    }
    if (charmap_cp_contains(cp)) {
        return 1;
    }
    if (g_codepage_count == 0u) {
        charmap_cp_init();
    }
    if (g_codepage_count >= MAX_CODEPAGES) {
        return 0;
    }

    /* Keep UNICODE_CODEPAGE at slot 0; insert remaining entries sorted by id. */
    i = 1u;
    while (i < g_codepage_count && g_codepages[i] < cp) {
        i++;
    }
    for (j = g_codepage_count; j > i; j--) {
        g_codepages[j] = g_codepages[j - 1u];
    }
    g_codepages[i] = cp;
    g_codepage_count++;
    return 1;
}

WASM_EXPORT
uint32_t charmap_cp_count(void) {
    return g_codepage_count;
}

WASM_EXPORT
int32_t charmap_cp_get(uint32_t index) {
    if (index >= g_codepage_count) {
        return 0;
    }
    return g_codepages[index];
}

WASM_EXPORT
int32_t charmap_cp_set_current(int32_t cp) {
    if (!charmap_cp_contains(cp)) {
        return 0;
    }
    g_cur_codepage = cp;
    return 1;
}

WASM_EXPORT
int32_t charmap_cp_get_current(void) {
    return g_cur_codepage;
}

/* ---- Unicode subset table accessors (ucharmap/charmap.c) ---- */

WASM_EXPORT
uint32_t charmap_subset_count(void) {
    return (uint32_t)NUM_SUBSETS;
}

WASM_EXPORT
int32_t charmap_subset_begin(uint32_t index) {
    if (index >= (uint32_t)NUM_SUBSETS) {
        return -1;
    }
    return (int32_t)g_subsets[index].beginRange;
}

WASM_EXPORT
int32_t charmap_subset_end(uint32_t index) {
    if (index >= (uint32_t)NUM_SUBSETS) {
        return -1;
    }
    return (int32_t)g_subsets[index].endRange;
}

WASM_EXPORT
int32_t charmap_subset_name_id(uint32_t index) {
    if (index >= (uint32_t)NUM_SUBSETS) {
        return -1;
    }
    return (int32_t)g_subsets[index].nameId;
}

WASM_EXPORT
int32_t charmap_subset_find_for_char(uint32_t wc) {
    uint32_t i;
    for (i = 0; i < (uint32_t)NUM_SUBSETS; i++) {
        if (wc >= g_subsets[i].beginRange && wc <= g_subsets[i].endRange) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* ---- CharSetToCodePage (uce/uce/font.cxx) ---- */

WASM_EXPORT
uint32_t charmap_charset_to_codepage(uint8_t charset) {
    switch (charset) {
        case OEM_CHARSET:
        case ANSI_CHARSET:
            return 1252u;
        case SHIFTJIS_CHARSET:
            return 932u;
        case CHINESEBIG5_CHARSET:
            return 950u;
        case HANGEUL_CHARSET:
            return 949u;
        case GB2312_CHARSET:
            return 936u;
        case EASTEUROPE_CHARSET:
            return 1250u;
        case GREEK_CHARSET:
            return 1253u;
        case RUSSIAN_CHARSET:
            return 1251u;
        case TURKISH_CHARSET:
            return 1254u;
        case BALTIC_CHARSET:
            return 1257u;
        case VIETNAMESE_CHARSET:
            return 1258u;
        case THAI_CHARSET:
            return 874u;
        case ARABIC_CHARSET:
            return 1255u;
        case HEBREW_CHARSET:
            return 1256u;
        default:
            return 0u;
    }
}

/* ---- Display_IsInCMapTable (uce/uce/display.cxx) ---- */

WASM_EXPORT
int32_t charmap_is_in_cmap(uint16_t wc, const URANGE *ranges, uint32_t count) {
    int32_t first;
    int32_t last;
    int32_t middle;

    if (!ranges || count == 0u) {
        return 0;
    }

    first = 0;
    last = (int32_t)(count - 1u);

    while (first <= last) {
        middle = first + ((last - first) / 2);
        if (wc >= ranges[middle].wcFrom && wc <= ranges[middle].wcTo) {
            return 1;
        }
        if (ranges[middle].wcFrom < wc) {
            first = middle + 1;
        } else {
            last = middle - 1;
        }
    }

    return 0;
}

/* ---- Display_CreateDispBuffer (uce/uce/display.cxx) ---- */

WASM_EXPORT
int32_t charmap_create_disp_buffer(
    const uint16_t *subset_chars,
    int32_t n_subset,
    const URANGE *ranges,
    uint32_t n_ranges,
    int32_t substitute,
    int32_t cch_sym_row,
    int32_t is_list_window,
    uint16_t *out_buf,
    int32_t max_out
) {
    int32_t i;
    int32_t j = 0;

    if (!out_buf || max_out <= 0) {
        return -1;
    }
    if (!subset_chars || n_subset <= 0) {
        out_buf[0] = 0;
        return 0;
    }

    if (!substitute) {
        for (i = 0; i < n_subset && j < max_out - 1; i++) {
            if (charmap_is_in_cmap(subset_chars[i], ranges, n_ranges)) {
                out_buf[j++] = subset_chars[i];
            }
        }
    } else {
        for (i = 0; i < n_subset && j < max_out - 1; i++) {
            if (subset_chars[i] != 0x0020u &&
                charmap_is_in_cmap(subset_chars[i], ranges, n_ranges)) {
                out_buf[j++] = subset_chars[i];
            } else if (is_list_window && subset_chars[i] == 0x0020u && cch_sym_row > 0) {
                int32_t left = j % cch_sym_row;
                if (left != 0) {
                    left = cch_sym_row - left;
                    while (left > 0 && j < max_out - 1) {
                        out_buf[j++] = 0x0020u;
                        left--;
                    }
                    while (i < n_subset && subset_chars[i] == 0x0020u) {
                        i++;
                    }
                    i--;
                }
            }
        }
    }

    out_buf[j] = 0;
    return j;
}

/* ---- Display_CreateSubsetDispBuffer (uce/uce/display.cxx) ---- */

WASM_EXPORT
int32_t charmap_create_subset_disp_buffer(
    const uint16_t *subset_chars,
    int32_t n_subset,
    const URANGE *ranges,
    uint32_t n_ranges,
    int32_t substitute,
    int32_t is_list_window,
    int32_t i_from,
    int32_t i_to,
    uint16_t *out_buf,
    int32_t max_out
) {
    int32_t i = 0;
    int32_t j = 0;

    if (!out_buf || max_out <= 0) {
        return -1;
    }
    if (!subset_chars || n_subset <= 0 || i_from > i_to) {
        out_buf[0] = 0;
        return 0;
    }

    while (i < n_subset && (int32_t)subset_chars[i] < i_from) {
        i++;
    }

    while (i < n_subset && (int32_t)subset_chars[i] <= i_to && j < max_out - 1) {
        if (charmap_is_in_cmap(subset_chars[i], ranges, n_ranges)) {
            out_buf[j++] = subset_chars[i];
        } else if (substitute && is_list_window) {
            out_buf[j++] = 0x0020u;
        }
        i++;
    }

    out_buf[j] = 0;
    return j;
}

/* ---- OpenType/TrueType cmap format 4 parser (uce/uce/font.cxx Font_EnumProc) ---- */

WASM_EXPORT
int32_t charmap_is_symbol_cmap_range(uint16_t wc_from, uint16_t wc_to, uint32_t num_ranges) {
    (void)wc_to;
    if (num_ranges <= 2u && wc_from >= 0xF000u && wc_from <= 0xF0FFu) {
        return 1;
    }
    return 0;
}

WASM_EXPORT
int32_t charmap_parse_cmap_format4(
    const uint8_t *cmap_data,
    uint32_t cmap_len,
    URANGE *out_ranges,
    uint32_t max_ranges
) {
    uint16_t num_tables;
    uint16_t i;
    const uint8_t *tbl_ptr;
    const uint8_t *sub_ptr = 0;
    uint32_t sub_off = 0;
    uint16_t seg_count_x2;
    uint32_t seg_count;
    const uint8_t *end_ptr;
    const uint8_t *start_ptr;
    uint32_t count = 0;

    if (!cmap_data || cmap_len < CMAP_HEAD_SIZE) {
        return -1;
    }

    num_tables = two_byte_be(cmap_data + 2);
    if (CMAP_HEAD_SIZE + (uint32_t)num_tables * CMAP_TABLE_SIZE > cmap_len) {
        return -2;
    }

    tbl_ptr = cmap_data + CMAP_HEAD_SIZE;
    for (i = 0; i < num_tables; i++) {
        uint16_t platform = two_byte_be(tbl_ptr);
        uint32_t offset = four_byte_be(tbl_ptr + 4);
        if (platform == MICROSOFT_PLATFORM && offset + CMAP_FORMAT4_SIZE <= cmap_len) {
            const uint8_t *cand = cmap_data + offset;
            if (two_byte_be(cand) == CMAP_FORMAT_FOUR) {
                sub_ptr = cand;
                sub_off = offset;
                break;
            }
        }
        tbl_ptr += CMAP_TABLE_SIZE;
    }

    if (!sub_ptr) {
        return -3;
    }

    seg_count_x2 = two_byte_be(sub_ptr + 6);
    if ((seg_count_x2 & 1u) != 0u || seg_count_x2 == 0u) {
        return -4;
    }

    seg_count = (uint32_t)(seg_count_x2 >> 1);
    if (sub_off + CMAP_FORMAT4_SIZE + (uint32_t)seg_count_x2 + 2u + (uint32_t)seg_count_x2 > cmap_len) {
        return -5;
    }

    end_ptr = sub_ptr + CMAP_FORMAT4_SIZE;
    start_ptr = end_ptr + seg_count_x2 + 2u;

    for (i = 0; i < seg_count; i++) {
        uint16_t wc_from = two_byte_be(start_ptr + ((uint32_t)i * 2u));
        uint16_t wc_to = two_byte_be(end_ptr + ((uint32_t)i * 2u));
        /* Match NT 5.1 Font_EnumProc: keep real segments and remap 0xF000-0xF0FF symbol fonts. */
        if (count < max_ranges && out_ranges) {
            out_ranges[count].wcFrom = wc_from;
            out_ranges[count].wcTo = wc_to;
        }
        count++;
    }

    if (out_ranges && count > 0u && max_ranges > 0u &&
        charmap_is_symbol_cmap_range(out_ranges[0].wcFrom, out_ranges[0].wcTo, count)) {
        if (out_ranges[0].wcFrom < 0xF021u) {
            out_ranges[0].wcFrom = 0x0021u;
        } else {
            out_ranges[0].wcFrom = (uint16_t)(out_ranges[0].wcFrom - 0xF000u);
        }
        if (out_ranges[0].wcTo > 0xF0FFu) {
            out_ranges[0].wcTo = 0x00FFu;
        } else {
            out_ranges[0].wcTo = (uint16_t)(out_ranges[0].wcTo - 0xF000u);
        }
    }

    return (int32_t)count;
}

/* ---- URanges coalescing algorithm (uce/uce/font.cxx URanges) ---- */

WASM_EXPORT
int32_t charmap_coalesce_uranges(
    const uint16_t *sorted_chars,
    uint32_t count,
    URANGE *out_ranges,
    uint32_t max_ranges
) {
    uint32_t i = 0;
    uint32_t n_ur = 0;

    if (!sorted_chars || count == 0u) {
        return 0;
    }

    while (i < count) {
        uint16_t start = sorted_chars[i];
        uint16_t end = start;
        uint32_t j = i;

        while (j + 1u < count) {
            uint16_t next = sorted_chars[j + 1u];
            if (next == end || (uint32_t)next == (uint32_t)end + 1u) {
                end = next;
                j++;
            } else {
                break;
            }
        }

        if (out_ranges && n_ur < max_ranges) {
            out_ranges[n_ur].wcFrom = start;
            out_ranges[n_ur].wcTo = end;
        }
        n_ur++;
        i = j + 1u;
    }

    return (int32_t)n_ur;
}

/* ---- UCE file format header/group parsers (uce/uce/ucefile.h) ---- */

WASM_EXPORT
int32_t charmap_validate_uce_header(const uint8_t *data, uint32_t len) {
    uint32_t offset_name;
    if (!data || len < UCE_HEADER_SIZE) {
        return 0;
    }
    if (data[0] != 'U' || data[1] != 'C' || data[2] != 'E' || data[3] != 'X') {
        return 0;
    }
    offset_name = four_byte_le(data + 4);
    if (offset_name >= len) {
        return 0;
    }
    return 1;
}

WASM_EXPORT
int32_t charmap_uce_get_codepage(const uint8_t *data, uint32_t len) {
    if (!charmap_validate_uce_header(data, len)) {
        return -1;
    }
    return (int32_t)two_byte_le(data + 8);
}

WASM_EXPORT
int32_t charmap_uce_get_num_groups(const uint8_t *data, uint32_t len) {
    if (!charmap_validate_uce_header(data, len)) {
        return -1;
    }
    return (int32_t)two_byte_le(data + 10);
}

WASM_EXPORT
int32_t charmap_uce_get_row(const uint8_t *data, uint32_t len) {
    if (!charmap_validate_uce_header(data, len)) {
        return -1;
    }
    return (int32_t)two_byte_le(data + 12);
}

WASM_EXPORT
int32_t charmap_uce_get_col(const uint8_t *data, uint32_t len) {
    if (!charmap_validate_uce_header(data, len)) {
        return -1;
    }
    return (int32_t)two_byte_le(data + 14);
}

WASM_EXPORT
int32_t charmap_uce_get_table_name_offset(const uint8_t *data, uint32_t len) {
    if (!charmap_validate_uce_header(data, len)) {
        return -1;
    }
    return (int32_t)four_byte_le(data + 4);
}

WASM_EXPORT
int32_t charmap_uce_get_group_char_offset(const uint8_t *data, uint32_t len, uint32_t group_idx) {
    int32_t num_groups = charmap_uce_get_num_groups(data, len);
    uint32_t entry_off;
    uint32_t char_off;
    if (num_groups <= 0 || group_idx >= (uint32_t)num_groups) {
        return -1;
    }
    entry_off = UCE_HEADER_SIZE + group_idx * UCE_GROUP_SIZE;
    if (entry_off + UCE_GROUP_SIZE > len) {
        return -1;
    }
    char_off = four_byte_le(data + entry_off + 4);
    if (char_off >= len) {
        return -1;
    }
    return (int32_t)char_off;
}

WASM_EXPORT
int32_t charmap_uce_get_group_num_chars(const uint8_t *data, uint32_t len, uint32_t group_idx) {
    int32_t num_groups = charmap_uce_get_num_groups(data, len);
    uint32_t entry_off;
    if (num_groups <= 0 || group_idx >= (uint32_t)num_groups) {
        return -1;
    }
    entry_off = UCE_HEADER_SIZE + group_idx * UCE_GROUP_SIZE;
    if (entry_off + UCE_GROUP_SIZE > len) {
        return -1;
    }
    return (int32_t)four_byte_le(data + entry_off + 8);
}

/* ---- ChFromSymLParam (uce/uce/uce.cxx) ---- */

WASM_EXPORT
uint32_t charmap_ch_from_pos(
    int32_t x,
    int32_t y,
    int32_t dxp_box,
    int32_t dyp_box,
    int32_t cch_sym_row,
    int32_t cch_sym_col,
    uint32_t ch_sym_first
) {
    int32_t col;
    int32_t row;

    if (dxp_box <= 0 || dyp_box <= 0 || cch_sym_row <= 0 || cch_sym_col <= 0) {
        return ch_sym_first;
    }

    col = (x - 1) / dxp_box;
    if (col < 0) {
        col = 0;
    } else if (col > cch_sym_row - 1) {
        col = cch_sym_row - 1;
    }

    row = (y - 1) / dyp_box;
    if (row < 0) {
        row = 0;
    } else if (row > cch_sym_col - 1) {
        row = cch_sym_col - 1;
    }

    return (uint32_t)(col + row * cch_sym_row) + ch_sym_first;
}

/* ---- FormatHex (uce/uce/uce.cxx) ---- */

WASM_EXPORT
int32_t charmap_format_hex(
    const uint16_t *src,
    int32_t src_len,
    uint16_t *dst,
    int32_t n_len
) {
    int32_t i;
    int32_t j;
    int32_t pad;

    if (!src || !dst || n_len <= 0 || src_len < 0) {
        return -1;
    }

    if (src_len > n_len) {
        src_len = n_len;
    }
    pad = n_len - src_len;

    for (i = 0; i < pad; i++) {
        dst[i] = (uint16_t)'0';
    }
    for (j = 0; j < src_len; j++) {
        uint16_t ch = src[j];
        if (ch >= (uint16_t)'a' && ch <= (uint16_t)'z') {
            ch = (uint16_t)(ch - ('a' - 'A'));
        }
        dst[i + j] = ch;
    }
    dst[n_len] = 0;
    return 0;
}

/* ---- Grid selection and scroll state machine (uce/uce/uce.cxx) ---- */

typedef struct {
    int32_t cch_sym_row;
    int32_t cch_sym_col;
    int32_t cch_full_map;
    int32_t ch_range_first;
    int32_t ch_range_last;
    int32_t ch_sym_first;
    int32_t ch_sym_last;
    int32_t ch_curr;
    int32_t scroll_pos;
    int32_t scroll_max;
    int32_t show_scrollbar;
} CHARMAP_GRID_STATE;

static CHARMAP_GRID_STATE g_grid = {
    20, 10, CCH_FULL_MAP_DEF,
    0, 0, 0, 0, 0,
    0, 0, 0
};

WASM_EXPORT
void charmap_grid_init(int32_t total_chars, int32_t cch_sym_row, int32_t cch_sym_col) {
    int32_t ch_last;

    if (cch_sym_row <= 0) {
        cch_sym_row = 20;
    }
    if (cch_sym_col <= 0) {
        cch_sym_col = 10;
    }

    g_grid.cch_sym_row = cch_sym_row;
    g_grid.cch_sym_col = cch_sym_col;
    g_grid.cch_full_map = cch_sym_row * cch_sym_col;
    g_grid.ch_range_first = 0;
    g_grid.ch_range_last = (total_chars > 0) ? (total_chars - 1) : 0;

    ch_last = g_grid.ch_range_first + g_grid.cch_full_map - 1;
    if (ch_last > g_grid.ch_range_last) {
        ch_last = g_grid.ch_range_last;
    }

    g_grid.ch_sym_first = g_grid.ch_range_first;
    g_grid.ch_sym_last = ch_last;
    g_grid.ch_curr = g_grid.ch_sym_first;
    g_grid.scroll_pos = 0;

    if (ch_last != g_grid.ch_range_last) {
        int32_t rem = (g_grid.ch_range_last - g_grid.ch_range_first + 1) - g_grid.cch_full_map;
        g_grid.show_scrollbar = 1;
        if (rem < g_grid.cch_sym_row) {
            g_grid.scroll_max = 1;
        } else {
            g_grid.scroll_max = (rem + g_grid.cch_sym_row - 1) / g_grid.cch_sym_row;
        }
    } else {
        g_grid.show_scrollbar = 0;
        g_grid.scroll_max = 0;
    }
}

WASM_EXPORT
int32_t charmap_scroll_map(int32_t cch_scroll) {
    int32_t ch_first = g_grid.ch_sym_first + cch_scroll;
    int32_t ch_last = g_grid.ch_sym_last + cch_scroll;
    int32_t offset;

    if (ch_first < g_grid.ch_range_first ||
        ch_last > g_grid.ch_range_last + g_grid.cch_sym_row - 1) {
        return 0;
    }

    offset = g_grid.ch_curr - g_grid.ch_sym_first;
    g_grid.ch_sym_first = ch_first;
    g_grid.ch_sym_last = ch_last;
    g_grid.ch_curr = offset + g_grid.ch_sym_first;
    if (g_grid.ch_curr > g_grid.ch_sym_last) {
        g_grid.ch_curr = g_grid.ch_sym_first;
    }
    g_grid.scroll_pos = (ch_first - g_grid.ch_range_first) / g_grid.cch_sym_row;
    return 1;
}

WASM_EXPORT
int32_t charmap_scroll_map_page(int32_t f_up) {
    int32_t cch_scroll = g_grid.cch_full_map;
    if (f_up) {
        cch_scroll = -cch_scroll;
    }

    if ((g_grid.ch_sym_first + cch_scroll) < g_grid.ch_range_first) {
        cch_scroll = g_grid.ch_range_first - g_grid.ch_sym_first;
    } else if ((g_grid.ch_sym_last + cch_scroll) > g_grid.ch_range_last) {
        int32_t diff = g_grid.ch_range_last - g_grid.ch_sym_last - 1;
        int32_t rows;
        if (diff >= 0) {
            rows = 1 + (diff / g_grid.cch_sym_row);
        } else {
            rows = 0;
        }
        cch_scroll = rows * g_grid.cch_sym_row;
    }

    return charmap_scroll_map(cch_scroll) ? cch_scroll : 0;
}

WASM_EXPORT
int32_t charmap_move_sel(int32_t ch_new) {
    if (ch_new < g_grid.ch_sym_first) {
        ch_new = g_grid.ch_sym_first;
    } else if (ch_new > g_grid.ch_sym_last) {
        ch_new = g_grid.ch_sym_last;
    }
    g_grid.ch_curr = ch_new;
    return g_grid.ch_curr;
}

WASM_EXPORT
int32_t charmap_grid_get(uint32_t field_id) {
    switch (field_id) {
        case 0u:  return g_grid.cch_sym_row;
        case 1u:  return g_grid.cch_sym_col;
        case 2u:  return g_grid.cch_full_map;
        case 3u:  return g_grid.ch_range_first;
        case 4u:  return g_grid.ch_range_last;
        case 5u:  return g_grid.ch_sym_first;
        case 6u:  return g_grid.ch_sym_last;
        case 7u:  return g_grid.ch_curr;
        case 8u:  return g_grid.scroll_pos;
        case 9u:  return g_grid.scroll_max;
        case 10u: return g_grid.show_scrollbar;
        default:  return -1;
    }
}

WASM_EXPORT
int32_t charmap_is_not_eudc(uint16_t wc) {
    return NOT_EUDC(wc) ? 1 : 0;
}
