/*
 * OpenType / TrueType (sfnt) font table parser and validator
 * for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - dwrite.dll (DirectWrite font file / table / metrics / cmap parser)
 *   - gdi32.dll  (GDI TrueType outline metrics, GetGlyphIndices, GetFontData)
 *
 * Specifications:
 *   - OpenType Specification 1.9 / ISO/IEC 14496-22 (sfnt container):
 *       Offset Table (0x00010000 TrueType, 'OTTO' CFF, 'true' Apple TrueType),
 *       Table Directory records & big-endian 32-bit checksum verification
 *       (including 'head' checkSumAdjustment handling and 0xB1B0AFBA magic),
 *       'head' (magic 0x5F0F3CF5, unitsPerEm, bbox, indexToLocFormat),
 *       'maxp' (v0.5 / v1.0 numGlyphs and TrueType limits),
 *       'hhea' (ascender, descender, lineGap, numberOfHMetrics),
 *       'hmtx' (longHorMetric advanceWidth / leftSideBearing lookup),
 *       'OS/2' (v0..v5 usWeightClass, usWidthClass, fsSelection, metrics),
 *       'name' (platformID / encodingID / languageID / nameID lookup + UTF-8),
 *       'cmap' format 4 (BMP binary search) & format 12 (full Unicode).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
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
typedef int16_t  SHORT;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint64_t QWORD;
typedef int64_t  LONGLONG;

/* ---- Status / error codes ---- */

#define OT_OK                    0
#define OT_ERR_INVALID          -1
#define OT_ERR_TRUNCATED        -2
#define OT_ERR_BAD_SFNT         -3
#define OT_ERR_BAD_TABLE_COUNT  -4
#define OT_ERR_TABLE_NOT_FOUND  -5
#define OT_ERR_BAD_OFFSET       -6
#define OT_ERR_BAD_CHECKSUM     -7
#define OT_ERR_BAD_MAGIC        -8
#define OT_ERR_BAD_VERSION      -9
#define OT_ERR_BAD_FORMAT       -10
#define OT_ERR_BUFFER_SMALL     -11
#define OT_ERR_OUT_OF_RANGE     -12
#define OT_ERR_NO_CMAP          -13
#define OT_ERR_OVERFLOW         -14
#define OT_ERR_NOT_PARSED       -15

/* ---- sfnt constants and table tags ---- */

#define OT_TAG(a, b, c, d) \
    (((DWORD)(BYTE)(a) << 24) | ((DWORD)(BYTE)(b) << 16) | \
     ((DWORD)(BYTE)(c) << 8)  |  (DWORD)(BYTE)(d))

#define OT_SFNT_TRUETYPE        0x00010000u
#define OT_SFNT_OTTO            OT_TAG('O', 'T', 'T', 'O')
#define OT_SFNT_TRUE            OT_TAG('t', 'r', 'u', 'e')

#define OT_SFNT_KIND_UNKNOWN    0u
#define OT_SFNT_KIND_TRUETYPE   1u
#define OT_SFNT_KIND_OTTO       2u
#define OT_SFNT_KIND_TRUE       3u

#define OT_TAG_HEAD             OT_TAG('h', 'e', 'a', 'd')
#define OT_TAG_MAXP             OT_TAG('m', 'a', 'x', 'p')
#define OT_TAG_HHEA             OT_TAG('h', 'h', 'e', 'a')
#define OT_TAG_HMTX             OT_TAG('h', 'm', 't', 'x')
#define OT_TAG_OS2              OT_TAG('O', 'S', '/', '2')
#define OT_TAG_NAME             OT_TAG('n', 'a', 'm', 'e')
#define OT_TAG_CMAP             OT_TAG('c', 'm', 'a', 'p')

#define OT_HEAD_MAGIC           0x5F0F3CF5u
#define OT_CHECKSUM_MAGIC       0xB1B0AFBAu

#define OT_OFFSET_TABLE_SIZE    12u
#define OT_TABLE_RECORD_SIZE    16u
#define OT_HEAD_MIN_SIZE        54u
#define OT_HEAD_ADJ_OFFSET      8u
#define OT_MAXP_V05_SIZE        6u
#define OT_MAXP_V10_SIZE        32u
#define OT_HHEA_MIN_SIZE        36u
#define OT_OS2_V0_SIZE          78u
#define OT_OS2_V1_SIZE          86u
#define OT_OS2_V2_SIZE          96u
#define OT_OS2_V5_SIZE          100u
#define OT_NAME_HEADER_SIZE     6u
#define OT_NAME_RECORD_SIZE     12u
#define OT_CMAP_HEADER_SIZE     4u
#define OT_CMAP_ENCODING_SIZE   8u
#define OT_CMAP_FMT4_MIN_SIZE   16u
#define OT_CMAP_FMT12_MIN_SIZE  16u
#define OT_CMAP_FMT12_GRP_SIZE  12u

#define OT_SCRATCH_IN_CAP       131072u
#define OT_SCRATCH_OUT_CAP      16384u
#define OT_MAX_TABLES           128u

/* ---- Validation flag bits ---- */

#define OT_VAL_BAD_SFNT             (1u << 0)
#define OT_VAL_BAD_DIR_SEARCH       (1u << 1)
#define OT_VAL_BAD_TABLE_BOUNDS     (1u << 2)
#define OT_VAL_BAD_TABLE_CHECKSUM   (1u << 3)
#define OT_VAL_BAD_FONT_CHECKSUM    (1u << 4)
#define OT_VAL_MISSING_HEAD         (1u << 5)
#define OT_VAL_BAD_HEAD             (1u << 6)
#define OT_VAL_MISSING_MAXP         (1u << 7)
#define OT_VAL_BAD_MAXP             (1u << 8)
#define OT_VAL_MISSING_HHEA         (1u << 9)
#define OT_VAL_BAD_HHEA             (1u << 10)
#define OT_VAL_MISSING_HMTX         (1u << 11)
#define OT_VAL_BAD_HMTX             (1u << 12)
#define OT_VAL_MISSING_OS2          (1u << 13)
#define OT_VAL_BAD_OS2              (1u << 14)
#define OT_VAL_MISSING_NAME         (1u << 15)
#define OT_VAL_BAD_NAME             (1u << 16)
#define OT_VAL_MISSING_CMAP         (1u << 17)
#define OT_VAL_BAD_CMAP             (1u << 18)

/* ---- Parsed structures ---- */

typedef struct {
    DWORD sfnt_version;
    DWORD sfnt_kind;
    WORD  num_tables;
    WORD  search_range;
    WORD  entry_selector;
    WORD  range_shift;
    BYTE  search_params_ok;
    BYTE  valid;
    WORD  reserved;
} OtOffsetTable;

typedef struct {
    DWORD tag;
    DWORD check_sum;
    DWORD offset;
    DWORD length;
} OtTableRecord;

typedef struct {
    WORD     major_version;
    WORD     minor_version;
    LONG     font_revision;
    DWORD    checksum_adjustment;
    DWORD    magic_number;
    WORD     flags;
    WORD     units_per_em;
    LONGLONG created;
    LONGLONG modified;
    SHORT    x_min;
    SHORT    y_min;
    SHORT    x_max;
    SHORT    y_max;
    WORD     mac_style;
    WORD     lowest_rec_ppem;
    SHORT    font_direction_hint;
    SHORT    index_to_loc_format;
    SHORT    glyph_data_format;
    BYTE     valid;
    BYTE     reserved[3];
} OtHeadTable;

typedef struct {
    DWORD version;
    WORD  num_glyphs;
    WORD  max_points;
    WORD  max_contours;
    WORD  max_composite_points;
    WORD  max_composite_contours;
    WORD  max_zones;
    WORD  max_twilight_points;
    WORD  max_storage;
    WORD  max_function_defs;
    WORD  max_instruction_defs;
    WORD  max_stack_elements;
    WORD  max_size_of_instructions;
    WORD  max_component_elements;
    WORD  max_component_depth;
    BYTE  valid;
    BYTE  reserved;
} OtMaxpTable;

typedef struct {
    WORD  major_version;
    WORD  minor_version;
    SHORT ascender;
    SHORT descender;
    SHORT line_gap;
    WORD  advance_width_max;
    SHORT min_left_side_bearing;
    SHORT min_right_side_bearing;
    SHORT x_max_extent;
    SHORT caret_slope_rise;
    SHORT caret_slope_run;
    SHORT caret_offset;
    SHORT metric_data_format;
    WORD  number_of_hmetrics;
    BYTE  valid;
    BYTE  reserved[3];
} OtHheaTable;

typedef struct {
    WORD  version;
    SHORT x_avg_char_width;
    WORD  us_weight_class;
    WORD  us_width_class;
    WORD  fs_type;
    WORD  fs_selection;
    WORD  us_first_char_index;
    WORD  us_last_char_index;
    SHORT s_typo_ascender;
    SHORT s_typo_descender;
    SHORT s_typo_line_gap;
    WORD  us_win_ascent;
    WORD  us_win_descent;
    SHORT sx_height;
    SHORT s_cap_height;
    WORD  us_default_char;
    WORD  us_break_char;
    BYTE  has_v2_metrics;
    BYTE  valid;
    WORD  reserved;
} OtOs2Table;

typedef struct {
    WORD platform_id;
    WORD encoding_id;
    WORD language_id;
    WORD name_id;
    WORD length;
    WORD string_offset;
} OtNameRecord;

typedef struct {
    DWORD font_len;
    OtOffsetTable offset_table;
    OtTableRecord head_rec;
    OtTableRecord maxp_rec;
    OtTableRecord hhea_rec;
    OtTableRecord hmtx_rec;
    OtTableRecord os2_rec;
    OtTableRecord name_rec;
    OtTableRecord cmap_rec;
    OtHeadTable head;
    OtMaxpTable maxp;
    OtHheaTable hhea;
    OtOs2Table os2;
    DWORD best_cmap_offset;
    DWORD best_cmap_length;
    WORD  best_cmap_format;
    WORD  best_cmap_platform;
    WORD  best_cmap_encoding;
    BYTE  has_head;
    BYTE  has_maxp;
    BYTE  has_hhea;
    BYTE  has_hmtx;
    BYTE  has_os2;
    BYTE  has_name;
    BYTE  has_cmap;
    BYTE  has_best_cmap;
    BYTE  loaded;
    BYTE  reserved[3];
} OtFontContext;

/* ---- Static scratch buffers (avoid large wasm32 stack frames) ---- */

static BYTE g_ot_in_buf[OT_SCRATCH_IN_CAP];
static BYTE g_ot_out_buf[OT_SCRATCH_OUT_CAP];
static OtFontContext g_ot_ctx;

/* ---- Freestanding helpers (no libc imports) ---- */

INTERNAL void ot_zero(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

INTERNAL WORD ot_read_u16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL SHORT ot_read_i16(const BYTE *p) {
    return (SHORT)ot_read_u16(p);
}

INTERNAL DWORD ot_read_u32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
            (DWORD)p[3];
}

INTERNAL LONG ot_read_i32(const BYTE *p) {
    return (LONG)ot_read_u32(p);
}

INTERNAL LONGLONG ot_read_i64(const BYTE *p) {
    QWORD hi = (QWORD)ot_read_u32(p);
    QWORD lo = (QWORD)ot_read_u32(p + 4);
    return (LONGLONG)((hi << 32) | lo);
}

INTERNAL int ot_range_ok(DWORD total, DWORD offset, DWORD length) {
    return (offset <= total) && (length <= total - offset);
}

INTERNAL DWORD ot_sfnt_kind_from_version(DWORD version) {
    if (version == OT_SFNT_TRUETYPE) return OT_SFNT_KIND_TRUETYPE;
    if (version == OT_SFNT_OTTO)     return OT_SFNT_KIND_OTTO;
    if (version == OT_SFNT_TRUE)     return OT_SFNT_KIND_TRUE;
    return OT_SFNT_KIND_UNKNOWN;
}

INTERNAL void ot_compute_search_params(WORD num_tables,
                                       WORD *out_search_range,
                                       WORD *out_entry_selector,
                                       WORD *out_range_shift) {
    WORD max_pow2 = 1;
    WORD sel = 0;
    while ((DWORD)max_pow2 * 2u <= (DWORD)num_tables) {
        max_pow2 = (WORD)(max_pow2 * 2u);
        sel++;
    }
    *out_search_range = (WORD)(max_pow2 * 16u);
    *out_entry_selector = sel;
    *out_range_shift = (WORD)(num_tables * 16u - (WORD)(max_pow2 * 16u));
}

INTERNAL int ot_parse_offset_table_internal(const BYTE *font,
                                            DWORD font_len,
                                            OtOffsetTable *out) {
    DWORD ver;
    DWORD kind;
    WORD num_tables;
    WORD sr, es, rs;
    WORD exp_sr, exp_es, exp_rs;
    DWORD dir_bytes;

    if (!font || !out) return OT_ERR_INVALID;
    ot_zero((BYTE *)out, (DWORD)sizeof(*out));

    if (font_len < OT_OFFSET_TABLE_SIZE) return OT_ERR_TRUNCATED;

    ver = ot_read_u32(font);
    kind = ot_sfnt_kind_from_version(ver);
    if (kind == OT_SFNT_KIND_UNKNOWN) return OT_ERR_BAD_SFNT;

    num_tables = ot_read_u16(font + 4);
    if (num_tables == 0) return OT_ERR_BAD_TABLE_COUNT;

    dir_bytes = (DWORD)num_tables * OT_TABLE_RECORD_SIZE;
    if (!ot_range_ok(font_len, OT_OFFSET_TABLE_SIZE, dir_bytes)) {
        return OT_ERR_TRUNCATED;
    }

    sr = ot_read_u16(font + 6);
    es = ot_read_u16(font + 8);
    rs = ot_read_u16(font + 10);

    ot_compute_search_params(num_tables, &exp_sr, &exp_es, &exp_rs);

    out->sfnt_version = ver;
    out->sfnt_kind = kind;
    out->num_tables = num_tables;
    out->search_range = sr;
    out->entry_selector = es;
    out->range_shift = rs;
    out->search_params_ok = (BYTE)((sr == exp_sr && es == exp_es && rs == exp_rs) ? 1u : 0u);
    out->valid = 1u;
    return OT_OK;
}

INTERNAL int ot_get_table_record_internal(const BYTE *font,
                                          DWORD font_len,
                                          WORD index,
                                          OtTableRecord *out) {
    OtOffsetTable off;
    DWORD rec_pos;
    int rc;

    if (!font || !out) return OT_ERR_INVALID;
    rc = ot_parse_offset_table_internal(font, font_len, &off);
    if (rc != OT_OK) return rc;
    if (index >= off.num_tables) return OT_ERR_OUT_OF_RANGE;

    rec_pos = OT_OFFSET_TABLE_SIZE + (DWORD)index * OT_TABLE_RECORD_SIZE;
    out->tag = ot_read_u32(font + rec_pos);
    out->check_sum = ot_read_u32(font + rec_pos + 4);
    out->offset = ot_read_u32(font + rec_pos + 8);
    out->length = ot_read_u32(font + rec_pos + 12);

    if (!ot_range_ok(font_len, out->offset, out->length)) {
        return OT_ERR_BAD_OFFSET;
    }
    return OT_OK;
}

INTERNAL int ot_find_table_internal(const BYTE *font,
                                    DWORD font_len,
                                    DWORD tag,
                                    OtTableRecord *out) {
    OtOffsetTable off;
    WORD i;
    DWORD rec_pos;
    int rc;

    if (!font || !out) return OT_ERR_INVALID;
    rc = ot_parse_offset_table_internal(font, font_len, &off);
    if (rc != OT_OK) return rc;

    for (i = 0; i < off.num_tables; i++) {
        rec_pos = OT_OFFSET_TABLE_SIZE + (DWORD)i * OT_TABLE_RECORD_SIZE;
        if (ot_read_u32(font + rec_pos) == tag) {
            out->tag = tag;
            out->check_sum = ot_read_u32(font + rec_pos + 4);
            out->offset = ot_read_u32(font + rec_pos + 8);
            out->length = ot_read_u32(font + rec_pos + 12);
            if (!ot_range_ok(font_len, out->offset, out->length)) {
                return OT_ERR_BAD_OFFSET;
            }
            return OT_OK;
        }
    }
    return OT_ERR_TABLE_NOT_FOUND;
}

/* Sum big-endian 32-bit words with zero-padding for the final 1..3 bytes.
 * If skip_offset != 0xFFFFFFFFu, the aligned 4-byte word at skip_offset is
 * treated as 0 (used for 'head' checkSumAdjustment handling). */
INTERNAL DWORD ot_checksum_range(const BYTE *data,
                                 DWORD length,
                                 DWORD skip_offset) {
    DWORD sum = 0;
    DWORD n_longs = length / 4u;
    DWORD rem = length & 3u;
    DWORD i;
    DWORD pos;

    for (i = 0; i < n_longs; i++) {
        pos = i * 4u;
        if (pos == skip_offset) {
            continue;
        }
        sum += ot_read_u32(data + pos);
    }

    if (rem != 0) {
        DWORD tail = 0;
        pos = n_longs * 4u;
        for (i = 0; i < rem; i++) {
            tail |= (DWORD)data[pos + i] << (24u - i * 8u);
        }
        sum += tail;
    }

    return sum;
}

INTERNAL int ot_parse_head_internal(const BYTE *font,
                                    DWORD font_len,
                                    const OtTableRecord *rec,
                                    OtHeadTable *out) {
    const BYTE *p;
    if (!font || !rec || !out) return OT_ERR_INVALID;
    ot_zero((BYTE *)out, (DWORD)sizeof(*out));

    if (!ot_range_ok(font_len, rec->offset, rec->length)) return OT_ERR_BAD_OFFSET;
    if (rec->length < OT_HEAD_MIN_SIZE) return OT_ERR_TRUNCATED;

    p = font + rec->offset;
    out->major_version = ot_read_u16(p + 0);
    out->minor_version = ot_read_u16(p + 2);
    out->font_revision = ot_read_i32(p + 4);
    out->checksum_adjustment = ot_read_u32(p + 8);
    out->magic_number = ot_read_u32(p + 12);
    out->flags = ot_read_u16(p + 16);
    out->units_per_em = ot_read_u16(p + 18);
    out->created = ot_read_i64(p + 20);
    out->modified = ot_read_i64(p + 28);
    out->x_min = ot_read_i16(p + 36);
    out->y_min = ot_read_i16(p + 38);
    out->x_max = ot_read_i16(p + 40);
    out->y_max = ot_read_i16(p + 42);
    out->mac_style = ot_read_u16(p + 44);
    out->lowest_rec_ppem = ot_read_u16(p + 46);
    out->font_direction_hint = ot_read_i16(p + 48);
    out->index_to_loc_format = ot_read_i16(p + 50);
    out->glyph_data_format = ot_read_i16(p + 52);

    if (out->major_version != 1u) return OT_ERR_BAD_VERSION;
    if (out->magic_number != OT_HEAD_MAGIC) return OT_ERR_BAD_MAGIC;
    if (out->units_per_em < 16u || out->units_per_em > 16384u) {
        return OT_ERR_OUT_OF_RANGE;
    }
    if (out->index_to_loc_format != 0 && out->index_to_loc_format != 1) {
        return OT_ERR_BAD_FORMAT;
    }

    out->valid = 1u;
    return OT_OK;
}

INTERNAL int ot_parse_maxp_internal(const BYTE *font,
                                    DWORD font_len,
                                    const OtTableRecord *rec,
                                    OtMaxpTable *out) {
    const BYTE *p;
    DWORD ver;

    if (!font || !rec || !out) return OT_ERR_INVALID;
    ot_zero((BYTE *)out, (DWORD)sizeof(*out));

    if (!ot_range_ok(font_len, rec->offset, rec->length)) return OT_ERR_BAD_OFFSET;
    if (rec->length < OT_MAXP_V05_SIZE) return OT_ERR_TRUNCATED;

    p = font + rec->offset;
    ver = ot_read_u32(p);
    out->version = ver;
    out->num_glyphs = ot_read_u16(p + 4);

    if (ver == 0x00005000u) {
        out->valid = 1u;
        return OT_OK;
    }
    if (ver == 0x00010000u) {
        if (rec->length < OT_MAXP_V10_SIZE) return OT_ERR_TRUNCATED;
        out->max_points = ot_read_u16(p + 6);
        out->max_contours = ot_read_u16(p + 8);
        out->max_composite_points = ot_read_u16(p + 10);
        out->max_composite_contours = ot_read_u16(p + 12);
        out->max_zones = ot_read_u16(p + 14);
        out->max_twilight_points = ot_read_u16(p + 16);
        out->max_storage = ot_read_u16(p + 18);
        out->max_function_defs = ot_read_u16(p + 20);
        out->max_instruction_defs = ot_read_u16(p + 22);
        out->max_stack_elements = ot_read_u16(p + 24);
        out->max_size_of_instructions = ot_read_u16(p + 26);
        out->max_component_elements = ot_read_u16(p + 28);
        out->max_component_depth = ot_read_u16(p + 30);
        out->valid = 1u;
        return OT_OK;
    }
    return OT_ERR_BAD_VERSION;
}

INTERNAL int ot_parse_hhea_internal(const BYTE *font,
                                    DWORD font_len,
                                    const OtTableRecord *rec,
                                    OtHheaTable *out) {
    const BYTE *p;
    if (!font || !rec || !out) return OT_ERR_INVALID;
    ot_zero((BYTE *)out, (DWORD)sizeof(*out));

    if (!ot_range_ok(font_len, rec->offset, rec->length)) return OT_ERR_BAD_OFFSET;
    if (rec->length < OT_HHEA_MIN_SIZE) return OT_ERR_TRUNCATED;

    p = font + rec->offset;
    out->major_version = ot_read_u16(p + 0);
    out->minor_version = ot_read_u16(p + 2);
    out->ascender = ot_read_i16(p + 4);
    out->descender = ot_read_i16(p + 6);
    out->line_gap = ot_read_i16(p + 8);
    out->advance_width_max = ot_read_u16(p + 10);
    out->min_left_side_bearing = ot_read_i16(p + 12);
    out->min_right_side_bearing = ot_read_i16(p + 14);
    out->x_max_extent = ot_read_i16(p + 16);
    out->caret_slope_rise = ot_read_i16(p + 18);
    out->caret_slope_run = ot_read_i16(p + 20);
    out->caret_offset = ot_read_i16(p + 22);
    out->metric_data_format = ot_read_i16(p + 32);
    out->number_of_hmetrics = ot_read_u16(p + 34);

    if (out->major_version != 1u) return OT_ERR_BAD_VERSION;
    if (out->metric_data_format != 0) return OT_ERR_BAD_FORMAT;

    out->valid = 1u;
    return OT_OK;
}

INTERNAL int ot_parse_os2_internal(const BYTE *font,
                                   DWORD font_len,
                                   const OtTableRecord *rec,
                                   OtOs2Table *out) {
    const BYTE *p;
    WORD ver;

    if (!font || !rec || !out) return OT_ERR_INVALID;
    ot_zero((BYTE *)out, (DWORD)sizeof(*out));

    if (!ot_range_ok(font_len, rec->offset, rec->length)) return OT_ERR_BAD_OFFSET;
    if (rec->length < OT_OS2_V0_SIZE) return OT_ERR_TRUNCATED;

    p = font + rec->offset;
    ver = ot_read_u16(p + 0);
    if (ver > 5u) return OT_ERR_BAD_VERSION;
    if (ver == 1u && rec->length < OT_OS2_V1_SIZE) return OT_ERR_TRUNCATED;
    if (ver >= 2u && ver <= 4u && rec->length < OT_OS2_V2_SIZE) return OT_ERR_TRUNCATED;
    if (ver == 5u && rec->length < OT_OS2_V5_SIZE) return OT_ERR_TRUNCATED;

    out->version = ver;
    out->x_avg_char_width = ot_read_i16(p + 2);
    out->us_weight_class = ot_read_u16(p + 4);
    out->us_width_class = ot_read_u16(p + 6);
    out->fs_type = ot_read_u16(p + 8);
    out->fs_selection = ot_read_u16(p + 62);
    out->us_first_char_index = ot_read_u16(p + 64);
    out->us_last_char_index = ot_read_u16(p + 66);
    out->s_typo_ascender = ot_read_i16(p + 68);
    out->s_typo_descender = ot_read_i16(p + 70);
    out->s_typo_line_gap = ot_read_i16(p + 72);
    out->us_win_ascent = ot_read_u16(p + 74);
    out->us_win_descent = ot_read_u16(p + 76);

    if (ver >= 2u) {
        out->sx_height = ot_read_i16(p + 86);
        out->s_cap_height = ot_read_i16(p + 88);
        out->us_default_char = ot_read_u16(p + 90);
        out->us_break_char = ot_read_u16(p + 92);
        out->has_v2_metrics = 1u;
    }

    out->valid = 1u;
    return OT_OK;
}

INTERNAL int ot_get_hmetrics_internal(const BYTE *font,
                                      DWORD font_len,
                                      const OtTableRecord *hmtx_rec,
                                      WORD num_hmetrics,
                                      WORD num_glyphs,
                                      WORD glyph_id,
                                      WORD *out_advance,
                                      SHORT *out_lsb) {
    const BYTE *p;
    DWORD hmetrics_bytes;
    DWORD extra_glyphs;
    DWORD need_bytes;
    WORD adv;
    SHORT lsb;

    if (!font || !hmtx_rec || !out_advance || !out_lsb) return OT_ERR_INVALID;
    if (num_hmetrics == 0 || num_hmetrics > num_glyphs) return OT_ERR_BAD_FORMAT;
    if (glyph_id >= num_glyphs) return OT_ERR_OUT_OF_RANGE;
    if (!ot_range_ok(font_len, hmtx_rec->offset, hmtx_rec->length)) {
        return OT_ERR_BAD_OFFSET;
    }

    hmetrics_bytes = (DWORD)num_hmetrics * 4u;
    extra_glyphs = (DWORD)(num_glyphs - num_hmetrics);
    need_bytes = hmetrics_bytes + extra_glyphs * 2u;
    if (hmtx_rec->length < need_bytes) return OT_ERR_TRUNCATED;

    p = font + hmtx_rec->offset;
    if (glyph_id < num_hmetrics) {
        DWORD pos = (DWORD)glyph_id * 4u;
        adv = ot_read_u16(p + pos);
        lsb = ot_read_i16(p + pos + 2u);
    } else {
        DWORD last_pos = (DWORD)(num_hmetrics - 1u) * 4u;
        DWORD lsb_pos = hmetrics_bytes + (DWORD)(glyph_id - num_hmetrics) * 2u;
        adv = ot_read_u16(p + last_pos);
        lsb = ot_read_i16(p + lsb_pos);
    }

    *out_advance = adv;
    *out_lsb = lsb;
    return OT_OK;
}

INTERNAL int ot_cmap_lookup_fmt4_internal(const BYTE *sub,
                                          DWORD sub_len,
                                          DWORD codepoint,
                                          WORD *out_glyph) {
    WORD format;
    WORD length;
    WORD seg_count_x2;
    WORD seg_count;
    DWORD end_off;
    DWORD start_off;
    DWORD delta_off;
    DWORD ro_off;
    DWORD table_end;
    DWORD lo, hi, mid;
    WORD cp;

    if (!sub || !out_glyph) return OT_ERR_INVALID;
    *out_glyph = 0;

    if (codepoint > 0xFFFFu) return OT_OK;
    if (sub_len < OT_CMAP_FMT4_MIN_SIZE) return OT_ERR_TRUNCATED;

    format = ot_read_u16(sub + 0);
    if (format != 4u) return OT_ERR_BAD_FORMAT;

    length = ot_read_u16(sub + 2);
    if (length < OT_CMAP_FMT4_MIN_SIZE || length > sub_len) {
        return OT_ERR_TRUNCATED;
    }
    table_end = (DWORD)length;

    seg_count_x2 = ot_read_u16(sub + 6);
    if (seg_count_x2 == 0 || (seg_count_x2 & 1u) != 0) {
        return OT_ERR_BAD_FORMAT;
    }
    seg_count = (WORD)(seg_count_x2 >> 1);

    /* Layout:
     *   14: endCode[segCount]
     *   14 + 2*segCount: reservedPad
     *   16 + 2*segCount: startCode[segCount]
     *   16 + 4*segCount: idDelta[segCount]
     *   16 + 6*segCount: idRangeOffset[segCount]
     *   16 + 8*segCount: glyphIdArray[] */
    end_off   = 14u;
    start_off = 16u + (DWORD)seg_count_x2;
    delta_off = 16u + (DWORD)seg_count_x2 * 2u;
    ro_off    = 16u + (DWORD)seg_count_x2 * 3u;
    if (ro_off + (DWORD)seg_count_x2 > table_end) {
        return OT_ERR_TRUNCATED;
    }

    cp = (WORD)codepoint;
    lo = 0;
    hi = (DWORD)seg_count;
    while (lo < hi) {
        WORD end_code;
        mid = lo + ((hi - lo) >> 1);
        end_code = ot_read_u16(sub + end_off + mid * 2u);
        if (end_code < cp) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }

    if (lo >= (DWORD)seg_count) return OT_OK;

    {
        WORD start_code = ot_read_u16(sub + start_off + lo * 2u);
        WORD end_code = ot_read_u16(sub + end_off + lo * 2u);
        SHORT id_delta;
        WORD id_range_off;

        if (cp < start_code || cp > end_code) return OT_OK;

        id_delta = ot_read_i16(sub + delta_off + lo * 2u);
        id_range_off = ot_read_u16(sub + ro_off + lo * 2u);

        if (id_range_off == 0) {
            *out_glyph = (WORD)((cp + (WORD)id_delta) & 0xFFFFu);
            return OT_OK;
        } else {
            DWORD ro_pos = ro_off + lo * 2u;
            DWORD glyph_pos = ro_pos + (DWORD)id_range_off +
                              (DWORD)(cp - start_code) * 2u;
            WORD raw_glyph;
            if (!ot_range_ok(table_end, glyph_pos, 2u)) {
                return OT_ERR_BAD_OFFSET;
            }
            raw_glyph = ot_read_u16(sub + glyph_pos);
            if (raw_glyph == 0) {
                *out_glyph = 0;
                return OT_OK;
            }
            *out_glyph = (WORD)((raw_glyph + (WORD)id_delta) & 0xFFFFu);
            return OT_OK;
        }
    }
}

INTERNAL int ot_cmap_lookup_fmt12_internal(const BYTE *sub,
                                           DWORD sub_len,
                                           DWORD codepoint,
                                           DWORD *out_glyph) {
    WORD format;
    DWORD length;
    DWORD num_groups;
    DWORD groups_bytes;
    DWORD lo, hi, mid;

    if (!sub || !out_glyph) return OT_ERR_INVALID;
    *out_glyph = 0;

    if (sub_len < OT_CMAP_FMT12_MIN_SIZE) return OT_ERR_TRUNCATED;

    format = ot_read_u16(sub + 0);
    if (format != 12u) return OT_ERR_BAD_FORMAT;

    length = ot_read_u32(sub + 4);
    if (length < OT_CMAP_FMT12_MIN_SIZE || length > sub_len) {
        return OT_ERR_TRUNCATED;
    }

    num_groups = ot_read_u32(sub + 12);
    if (num_groups > (length - OT_CMAP_FMT12_MIN_SIZE) / OT_CMAP_FMT12_GRP_SIZE) {
        return OT_ERR_TRUNCATED;
    }
    groups_bytes = num_groups * OT_CMAP_FMT12_GRP_SIZE;
    if (OT_CMAP_FMT12_MIN_SIZE + groups_bytes > length) {
        return OT_ERR_TRUNCATED;
    }

    lo = 0;
    hi = num_groups;
    while (lo < hi) {
        DWORD grp_pos;
        DWORD end_char;
        mid = lo + ((hi - lo) >> 1);
        grp_pos = OT_CMAP_FMT12_MIN_SIZE + mid * OT_CMAP_FMT12_GRP_SIZE;
        end_char = ot_read_u32(sub + grp_pos + 4u);
        if (end_char < codepoint) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }

    if (lo >= num_groups) return OT_OK;

    {
        DWORD grp_pos = OT_CMAP_FMT12_MIN_SIZE + lo * OT_CMAP_FMT12_GRP_SIZE;
        DWORD start_char = ot_read_u32(sub + grp_pos + 0u);
        DWORD end_char = ot_read_u32(sub + grp_pos + 4u);
        DWORD start_glyph = ot_read_u32(sub + grp_pos + 8u);
        if (codepoint >= start_char && codepoint <= end_char) {
            *out_glyph = start_glyph + (codepoint - start_char);
        }
    }
    return OT_OK;
}

/* Priority ranking for automatic cmap subtable selection (higher = better). */
INTERNAL DWORD ot_cmap_subtable_score(WORD platform_id,
                                      WORD encoding_id,
                                      WORD format) {
    if (format != 12u && format != 4u) return 0u;
    if (format == 12u) {
        if (platform_id == 3u && encoding_id == 10u) return 100u; /* Windows UCS-4 */
        if (platform_id == 0u && encoding_id == 4u)  return 95u;  /* Unicode full */
        if (platform_id == 0u && encoding_id == 6u)  return 90u;  /* Unicode full */
        return 70u;
    }
    /* format == 4 */
    if (platform_id == 3u && encoding_id == 1u) return 60u; /* Windows BMP */
    if (platform_id == 0u && encoding_id == 3u) return 55u; /* Unicode BMP */
    if (platform_id == 0u && encoding_id <= 2u) return 50u;
    return 30u;
}

INTERNAL int ot_cmap_select_best_internal(const BYTE *font,
                                          DWORD font_len,
                                          const OtTableRecord *cmap_rec,
                                          DWORD *out_sub_offset,
                                          DWORD *out_sub_length,
                                          WORD *out_format,
                                          WORD *out_platform,
                                          WORD *out_encoding) {
    const BYTE *cmap;
    WORD version;
    WORD num_tables;
    WORD i;
    DWORD best_score = 0;
    DWORD best_off = 0;
    DWORD best_len = 0;
    WORD best_fmt = 0;
    WORD best_plat = 0;
    WORD best_enc = 0;

    if (!font || !cmap_rec || !out_sub_offset || !out_sub_length ||
        !out_format || !out_platform || !out_encoding) {
        return OT_ERR_INVALID;
    }
    if (!ot_range_ok(font_len, cmap_rec->offset, cmap_rec->length)) {
        return OT_ERR_BAD_OFFSET;
    }
    if (cmap_rec->length < OT_CMAP_HEADER_SIZE) return OT_ERR_TRUNCATED;

    cmap = font + cmap_rec->offset;
    version = ot_read_u16(cmap + 0);
    if (version != 0u) return OT_ERR_BAD_VERSION;

    num_tables = ot_read_u16(cmap + 2);
    if (OT_CMAP_HEADER_SIZE + (DWORD)num_tables * OT_CMAP_ENCODING_SIZE > cmap_rec->length) {
        return OT_ERR_TRUNCATED;
    }

    for (i = 0; i < num_tables; i++) {
        DWORD rec_pos = OT_CMAP_HEADER_SIZE + (DWORD)i * OT_CMAP_ENCODING_SIZE;
        WORD plat = ot_read_u16(cmap + rec_pos + 0);
        WORD enc = ot_read_u16(cmap + rec_pos + 2);
        DWORD sub_rel = ot_read_u32(cmap + rec_pos + 4);
        WORD fmt;
        DWORD score;

        if (!ot_range_ok(cmap_rec->length, sub_rel, 2u)) continue;
        fmt = ot_read_u16(cmap + sub_rel);
        score = ot_cmap_subtable_score(plat, enc, fmt);
        if (score > best_score) {
            DWORD avail = cmap_rec->length - sub_rel;
            best_score = score;
            best_off = cmap_rec->offset + sub_rel;
            best_len = avail;
            best_fmt = fmt;
            best_plat = plat;
            best_enc = enc;
        }
    }

    if (best_score == 0) return OT_ERR_NO_CMAP;

    *out_sub_offset = best_off;
    *out_sub_length = best_len;
    *out_format = best_fmt;
    *out_platform = best_plat;
    *out_encoding = best_enc;
    return OT_OK;
}

INTERNAL DWORD ot_append_utf8(BYTE *out, DWORD cap, DWORD pos, DWORD cp) {
    if (cp <= 0x7Fu) {
        if (pos + 1u <= cap) out[pos] = (BYTE)cp;
        return pos + 1u;
    } else if (cp <= 0x7FFu) {
        if (pos + 2u <= cap) {
            out[pos]     = (BYTE)(0xC0u | (cp >> 6));
            out[pos + 1] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
        return pos + 2u;
    } else if (cp <= 0xFFFFu) {
        if (pos + 3u <= cap) {
            out[pos]     = (BYTE)(0xE0u | (cp >> 12));
            out[pos + 1] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            out[pos + 2] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
        return pos + 3u;
    } else if (cp <= 0x10FFFFu) {
        if (pos + 4u <= cap) {
            out[pos]     = (BYTE)(0xF0u | (cp >> 18));
            out[pos + 1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
            out[pos + 2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            out[pos + 3] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
        return pos + 4u;
    }
    return pos;
}

/* ========================================================================
 * Exported API
 * ======================================================================== */

WASM_EXPORT BYTE *ot_get_input_buf(void) {
    return g_ot_in_buf;
}

WASM_EXPORT DWORD ot_get_input_cap(void) {
    return OT_SCRATCH_IN_CAP;
}

WASM_EXPORT BYTE *ot_get_output_buf(void) {
    return g_ot_out_buf;
}

WASM_EXPORT DWORD ot_get_output_cap(void) {
    return OT_SCRATCH_OUT_CAP;
}

WASM_EXPORT void ot_reset(void) {
    ot_zero((BYTE *)&g_ot_ctx, (DWORD)sizeof(g_ot_ctx));
}

WASM_EXPORT DWORD ot_make_tag(BYTE a, BYTE b, BYTE c, BYTE d) {
    return OT_TAG(a, b, c, d);
}

WASM_EXPORT int ot_parse_offset_table(const BYTE *font,
                                      DWORD font_len,
                                      DWORD *out_version,
                                      DWORD *out_kind,
                                      WORD *out_num_tables,
                                      WORD *out_search_range,
                                      WORD *out_entry_selector,
                                      WORD *out_range_shift,
                                      BYTE *out_search_ok) {
    OtOffsetTable off;
    int rc = ot_parse_offset_table_internal(font, font_len, &off);
    if (rc != OT_OK) return rc;

    if (out_version)        *out_version = off.sfnt_version;
    if (out_kind)           *out_kind = off.sfnt_kind;
    if (out_num_tables)     *out_num_tables = off.num_tables;
    if (out_search_range)   *out_search_range = off.search_range;
    if (out_entry_selector) *out_entry_selector = off.entry_selector;
    if (out_range_shift)    *out_range_shift = off.range_shift;
    if (out_search_ok)      *out_search_ok = off.search_params_ok;
    return OT_OK;
}

WASM_EXPORT int ot_table_count(const BYTE *font, DWORD font_len) {
    OtOffsetTable off;
    int rc = ot_parse_offset_table_internal(font, font_len, &off);
    if (rc != OT_OK) return rc;
    return (int)off.num_tables;
}

WASM_EXPORT int ot_get_table_at(const BYTE *font,
                                DWORD font_len,
                                WORD index,
                                DWORD *out_tag,
                                DWORD *out_offset,
                                DWORD *out_length,
                                DWORD *out_checksum) {
    OtTableRecord rec;
    int rc = ot_get_table_record_internal(font, font_len, index, &rec);
    if (rc != OT_OK) return rc;

    if (out_tag)      *out_tag = rec.tag;
    if (out_offset)   *out_offset = rec.offset;
    if (out_length)   *out_length = rec.length;
    if (out_checksum) *out_checksum = rec.check_sum;
    return OT_OK;
}

WASM_EXPORT int ot_find_table(const BYTE *font,
                              DWORD font_len,
                              DWORD tag,
                              DWORD *out_offset,
                              DWORD *out_length,
                              DWORD *out_checksum) {
    OtTableRecord rec;
    int rc = ot_find_table_internal(font, font_len, tag, &rec);
    if (rc != OT_OK) return rc;

    if (out_offset)   *out_offset = rec.offset;
    if (out_length)   *out_length = rec.length;
    if (out_checksum) *out_checksum = rec.check_sum;
    return OT_OK;
}

WASM_EXPORT DWORD ot_calc_checksum(const BYTE *data, DWORD length) {
    if (!data || length == 0) return 0u;
    return ot_checksum_range(data, length, 0xFFFFFFFFu);
}

WASM_EXPORT int ot_verify_table_checksum(const BYTE *font,
                                         DWORD font_len,
                                         DWORD tag,
                                         DWORD *out_expected,
                                         DWORD *out_actual) {
    OtTableRecord rec;
    DWORD skip = 0xFFFFFFFFu;
    DWORD actual;
    int rc = ot_find_table_internal(font, font_len, tag, &rec);
    if (rc != OT_OK) return rc;

    if (tag == OT_TAG_HEAD && rec.length >= 12u) {
        skip = OT_HEAD_ADJ_OFFSET;
    }
    actual = ot_checksum_range(font + rec.offset, rec.length, skip);
    if (out_expected) *out_expected = rec.check_sum;
    if (out_actual)   *out_actual = actual;
    return (actual == rec.check_sum) ? OT_OK : OT_ERR_BAD_CHECKSUM;
}

WASM_EXPORT int ot_verify_font_checksum(const BYTE *font,
                                        DWORD font_len,
                                        DWORD *out_expected_adj,
                                        DWORD *out_actual_adj) {
    OtTableRecord head_rec;
    DWORD adj_pos;
    DWORD actual_adj;
    DWORD sum_no_adj;
    DWORD expected_adj;
    int rc;

    rc = ot_find_table_internal(font, font_len, OT_TAG_HEAD, &head_rec);
    if (rc != OT_OK) return rc;
    if (head_rec.length < OT_HEAD_MIN_SIZE) return OT_ERR_TRUNCATED;

    adj_pos = head_rec.offset + OT_HEAD_ADJ_OFFSET;
    actual_adj = ot_read_u32(font + adj_pos);
    sum_no_adj = ot_checksum_range(font, font_len, adj_pos);
    expected_adj = OT_CHECKSUM_MAGIC - sum_no_adj;

    if (out_expected_adj) *out_expected_adj = expected_adj;
    if (out_actual_adj)   *out_actual_adj = actual_adj;
    return (actual_adj == expected_adj) ? OT_OK : OT_ERR_BAD_CHECKSUM;
}

WASM_EXPORT int ot_verify_all_checksums(const BYTE *font,
                                        DWORD font_len,
                                        DWORD *out_bad_count) {
    OtOffsetTable off;
    WORD i;
    DWORD bad = 0;
    int rc = ot_parse_offset_table_internal(font, font_len, &off);
    if (rc != OT_OK) return rc;

    for (i = 0; i < off.num_tables; i++) {
        OtTableRecord rec;
        DWORD skip = 0xFFFFFFFFu;
        DWORD actual;
        if (ot_get_table_record_internal(font, font_len, i, &rec) != OT_OK) {
            bad++;
            continue;
        }
        if (rec.tag == OT_TAG_HEAD && rec.length >= 12u) {
            skip = OT_HEAD_ADJ_OFFSET;
        }
        actual = ot_checksum_range(font + rec.offset, rec.length, skip);
        if (actual != rec.check_sum) {
            bad++;
        }
    }

    if (out_bad_count) *out_bad_count = bad;
    return (bad == 0) ? OT_OK : OT_ERR_BAD_CHECKSUM;
}

WASM_EXPORT int ot_parse_head(const BYTE *font,
                              DWORD font_len,
                              WORD *out_units_per_em,
                              SHORT *out_x_min,
                              SHORT *out_y_min,
                              SHORT *out_x_max,
                              SHORT *out_y_max,
                              SHORT *out_index_to_loc_format,
                              DWORD *out_magic,
                              DWORD *out_checksum_adj) {
    OtTableRecord rec;
    OtHeadTable head;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_HEAD, &rec);
    if (rc != OT_OK) return rc;
    rc = ot_parse_head_internal(font, font_len, &rec, &head);
    if (rc != OT_OK) return rc;

    if (out_units_per_em)        *out_units_per_em = head.units_per_em;
    if (out_x_min)               *out_x_min = head.x_min;
    if (out_y_min)               *out_y_min = head.y_min;
    if (out_x_max)               *out_x_max = head.x_max;
    if (out_y_max)               *out_y_max = head.y_max;
    if (out_index_to_loc_format) *out_index_to_loc_format = head.index_to_loc_format;
    if (out_magic)               *out_magic = head.magic_number;
    if (out_checksum_adj)        *out_checksum_adj = head.checksum_adjustment;
    return OT_OK;
}

WASM_EXPORT int ot_parse_maxp(const BYTE *font,
                              DWORD font_len,
                              DWORD *out_version,
                              WORD *out_num_glyphs,
                              WORD *out_max_points,
                              WORD *out_max_contours) {
    OtTableRecord rec;
    OtMaxpTable maxp;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_MAXP, &rec);
    if (rc != OT_OK) return rc;
    rc = ot_parse_maxp_internal(font, font_len, &rec, &maxp);
    if (rc != OT_OK) return rc;

    if (out_version)      *out_version = maxp.version;
    if (out_num_glyphs)   *out_num_glyphs = maxp.num_glyphs;
    if (out_max_points)   *out_max_points = maxp.max_points;
    if (out_max_contours) *out_max_contours = maxp.max_contours;
    return OT_OK;
}

WASM_EXPORT int ot_parse_hhea(const BYTE *font,
                              DWORD font_len,
                              SHORT *out_ascender,
                              SHORT *out_descender,
                              SHORT *out_line_gap,
                              WORD *out_advance_width_max,
                              WORD *out_number_of_hmetrics) {
    OtTableRecord rec;
    OtHheaTable hhea;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_HHEA, &rec);
    if (rc != OT_OK) return rc;
    rc = ot_parse_hhea_internal(font, font_len, &rec, &hhea);
    if (rc != OT_OK) return rc;

    if (out_ascender)           *out_ascender = hhea.ascender;
    if (out_descender)          *out_descender = hhea.descender;
    if (out_line_gap)           *out_line_gap = hhea.line_gap;
    if (out_advance_width_max)  *out_advance_width_max = hhea.advance_width_max;
    if (out_number_of_hmetrics) *out_number_of_hmetrics = hhea.number_of_hmetrics;
    return OT_OK;
}

WASM_EXPORT int ot_get_hmetrics(const BYTE *font,
                                DWORD font_len,
                                WORD glyph_id,
                                WORD *out_advance,
                                SHORT *out_lsb) {
    OtTableRecord maxp_rec, hhea_rec, hmtx_rec;
    OtMaxpTable maxp;
    OtHheaTable hhea;
    int rc;

    rc = ot_find_table_internal(font, font_len, OT_TAG_MAXP, &maxp_rec);
    if (rc != OT_OK) return rc;
    rc = ot_parse_maxp_internal(font, font_len, &maxp_rec, &maxp);
    if (rc != OT_OK) return rc;

    rc = ot_find_table_internal(font, font_len, OT_TAG_HHEA, &hhea_rec);
    if (rc != OT_OK) return rc;
    rc = ot_parse_hhea_internal(font, font_len, &hhea_rec, &hhea);
    if (rc != OT_OK) return rc;

    rc = ot_find_table_internal(font, font_len, OT_TAG_HMTX, &hmtx_rec);
    if (rc != OT_OK) return rc;

    return ot_get_hmetrics_internal(font, font_len, &hmtx_rec,
                                    hhea.number_of_hmetrics,
                                    maxp.num_glyphs,
                                    glyph_id,
                                    out_advance,
                                    out_lsb);
}

WASM_EXPORT int ot_parse_os2(const BYTE *font,
                             DWORD font_len,
                             WORD *out_version,
                             WORD *out_weight_class,
                             WORD *out_width_class,
                             WORD *out_fs_selection,
                             WORD *out_fs_type,
                             SHORT *out_typo_asc,
                             SHORT *out_typo_desc,
                             SHORT *out_typo_gap) {
    OtTableRecord rec;
    OtOs2Table os2;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_OS2, &rec);
    if (rc != OT_OK) return rc;
    rc = ot_parse_os2_internal(font, font_len, &rec, &os2);
    if (rc != OT_OK) return rc;

    if (out_version)      *out_version = os2.version;
    if (out_weight_class) *out_weight_class = os2.us_weight_class;
    if (out_width_class)  *out_width_class = os2.us_width_class;
    if (out_fs_selection) *out_fs_selection = os2.fs_selection;
    if (out_fs_type)      *out_fs_type = os2.fs_type;
    if (out_typo_asc)     *out_typo_asc = os2.s_typo_ascender;
    if (out_typo_desc)    *out_typo_desc = os2.s_typo_descender;
    if (out_typo_gap)     *out_typo_gap = os2.s_typo_line_gap;
    return OT_OK;
}

WASM_EXPORT int ot_name_record_count(const BYTE *font, DWORD font_len) {
    OtTableRecord rec;
    const BYTE *p;
    WORD count;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_NAME, &rec);
    if (rc != OT_OK) return rc;
    if (rec.length < OT_NAME_HEADER_SIZE) return OT_ERR_TRUNCATED;
    p = font + rec.offset;
    count = ot_read_u16(p + 2);
    if (OT_NAME_HEADER_SIZE + (DWORD)count * OT_NAME_RECORD_SIZE > rec.length) {
        return OT_ERR_TRUNCATED;
    }
    return (int)count;
}

WASM_EXPORT int ot_get_name_record(const BYTE *font,
                                   DWORD font_len,
                                   WORD index,
                                   WORD *out_platform,
                                   WORD *out_encoding,
                                   WORD *out_language,
                                   WORD *out_name_id,
                                   DWORD *out_data_offset,
                                   WORD *out_length) {
    OtTableRecord rec;
    const BYTE *p;
    WORD count, storage_off;
    DWORD rec_pos;
    WORD str_off, str_len;
    DWORD abs_rel;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_NAME, &rec);
    if (rc != OT_OK) return rc;
    if (rec.length < OT_NAME_HEADER_SIZE) return OT_ERR_TRUNCATED;

    p = font + rec.offset;
    count = ot_read_u16(p + 2);
    storage_off = ot_read_u16(p + 4);
    if (index >= count) return OT_ERR_OUT_OF_RANGE;
    if (OT_NAME_HEADER_SIZE + (DWORD)count * OT_NAME_RECORD_SIZE > rec.length) {
        return OT_ERR_TRUNCATED;
    }

    rec_pos = OT_NAME_HEADER_SIZE + (DWORD)index * OT_NAME_RECORD_SIZE;
    str_len = ot_read_u16(p + rec_pos + 8);
    str_off = ot_read_u16(p + rec_pos + 10);
    abs_rel = (DWORD)storage_off + (DWORD)str_off;
    if (!ot_range_ok(rec.length, abs_rel, (DWORD)str_len)) {
        return OT_ERR_BAD_OFFSET;
    }

    if (out_platform)    *out_platform = ot_read_u16(p + rec_pos + 0);
    if (out_encoding)    *out_encoding = ot_read_u16(p + rec_pos + 2);
    if (out_language)    *out_language = ot_read_u16(p + rec_pos + 4);
    if (out_name_id)     *out_name_id = ot_read_u16(p + rec_pos + 6);
    if (out_data_offset) *out_data_offset = rec.offset + abs_rel;
    if (out_length)      *out_length = str_len;
    return OT_OK;
}

/* Match platform_id, encoding_id, language_id, name_id (0xFFFF = wildcard). */
WASM_EXPORT int ot_find_name_record(const BYTE *font,
                                    DWORD font_len,
                                    WORD platform_id,
                                    WORD encoding_id,
                                    WORD language_id,
                                    WORD name_id,
                                    DWORD *out_data_offset,
                                    WORD *out_length) {
    OtTableRecord rec;
    const BYTE *p;
    WORD count, storage_off;
    WORD i;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_NAME, &rec);
    if (rc != OT_OK) return rc;
    if (rec.length < OT_NAME_HEADER_SIZE) return OT_ERR_TRUNCATED;

    p = font + rec.offset;
    count = ot_read_u16(p + 2);
    storage_off = ot_read_u16(p + 4);
    if (OT_NAME_HEADER_SIZE + (DWORD)count * OT_NAME_RECORD_SIZE > rec.length) {
        return OT_ERR_TRUNCATED;
    }

    for (i = 0; i < count; i++) {
        DWORD rec_pos = OT_NAME_HEADER_SIZE + (DWORD)i * OT_NAME_RECORD_SIZE;
        WORD plat = ot_read_u16(p + rec_pos + 0);
        WORD enc  = ot_read_u16(p + rec_pos + 2);
        WORD lang = ot_read_u16(p + rec_pos + 4);
        WORD nid  = ot_read_u16(p + rec_pos + 6);
        WORD str_len, str_off;
        DWORD abs_rel;

        if (platform_id != 0xFFFFu && plat != platform_id) continue;
        if (encoding_id != 0xFFFFu && enc  != encoding_id) continue;
        if (language_id != 0xFFFFu && lang != language_id) continue;
        if (name_id     != 0xFFFFu && nid  != name_id)     continue;

        str_len = ot_read_u16(p + rec_pos + 8);
        str_off = ot_read_u16(p + rec_pos + 10);
        abs_rel = (DWORD)storage_off + (DWORD)str_off;
        if (!ot_range_ok(rec.length, abs_rel, (DWORD)str_len)) {
            return OT_ERR_BAD_OFFSET;
        }
        if (out_data_offset) *out_data_offset = rec.offset + abs_rel;
        if (out_length)      *out_length = str_len;
        return (int)i;
    }
    return OT_ERR_TABLE_NOT_FOUND;
}

/* Decode a matched 'name' record into UTF-8 in out_buf (NUL-terminated if space).
 * Returns byte length written (excluding NUL), or negative OT_ERR_*. */
WASM_EXPORT int ot_lookup_name_utf8(const BYTE *font,
                                    DWORD font_len,
                                    WORD platform_id,
                                    WORD encoding_id,
                                    WORD language_id,
                                    WORD name_id,
                                    BYTE *out_buf,
                                    DWORD out_cap) {
    DWORD data_off = 0;
    WORD data_len = 0;
    int idx;
    WORD actual_plat = 0, actual_enc = 0, actual_lang = 0, actual_nid = 0;
    const BYTE *src;
    DWORD pos = 0;

    if (!out_buf || out_cap == 0) return OT_ERR_INVALID;

    idx = ot_find_name_record(font, font_len, platform_id, encoding_id,
                              language_id, name_id, &data_off, &data_len);
    if (idx < 0) return idx;

    (void)ot_get_name_record(font, font_len, (WORD)idx,
                             &actual_plat, &actual_enc, &actual_lang,
                             &actual_nid, &data_off, &data_len);
    src = font + data_off;

    if (actual_plat == 3u || actual_plat == 0u) {
        /* UTF-16BE (with surrogate pair handling). */
        DWORD i = 0;
        while (i + 1u < (DWORD)data_len) {
            DWORD w1 = ot_read_u16(src + i);
            DWORD cp = w1;
            i += 2u;
            if (w1 >= 0xD800u && w1 <= 0xDBFFu && i + 1u < (DWORD)data_len) {
                DWORD w2 = ot_read_u16(src + i);
                if (w2 >= 0xDC00u && w2 <= 0xDFFFu) {
                    cp = 0x10000u + (((w1 - 0xD800u) << 10) | (w2 - 0xDC00u));
                    i += 2u;
                }
            }
            pos = ot_append_utf8(out_buf, out_cap - 1u, pos, cp);
            if (pos >= out_cap - 1u) {
                pos = out_cap - 1u;
                break;
            }
        }
    } else {
        /* Platform 1 (Macintosh Roman / ASCII) or byte string. */
        DWORD i;
        for (i = 0; i < (DWORD)data_len; i++) {
            BYTE c = src[i];
            if (c < 0x80u) {
                if (pos + 1u >= out_cap) break;
                out_buf[pos++] = c;
            } else {
                DWORD next = ot_append_utf8(out_buf, out_cap - 1u, pos, (DWORD)c);
                if (next >= out_cap) break;
                pos = next;
            }
        }
    }

    out_buf[pos] = 0;
    return (int)pos;
}

WASM_EXPORT int ot_cmap_subtable_count(const BYTE *font, DWORD font_len) {
    OtTableRecord rec;
    const BYTE *cmap;
    WORD num_tables;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_CMAP, &rec);
    if (rc != OT_OK) return rc;
    if (rec.length < OT_CMAP_HEADER_SIZE) return OT_ERR_TRUNCATED;
    cmap = font + rec.offset;
    if (ot_read_u16(cmap + 0) != 0u) return OT_ERR_BAD_VERSION;
    num_tables = ot_read_u16(cmap + 2);
    if (OT_CMAP_HEADER_SIZE + (DWORD)num_tables * OT_CMAP_ENCODING_SIZE > rec.length) {
        return OT_ERR_TRUNCATED;
    }
    return (int)num_tables;
}

WASM_EXPORT int ot_cmap_get_subtable(const BYTE *font,
                                     DWORD font_len,
                                     WORD index,
                                     WORD *out_platform,
                                     WORD *out_encoding,
                                     WORD *out_format,
                                     DWORD *out_offset,
                                     DWORD *out_length) {
    OtTableRecord rec;
    const BYTE *cmap;
    WORD num_tables;
    DWORD rec_pos, sub_rel;
    int rc = ot_find_table_internal(font, font_len, OT_TAG_CMAP, &rec);
    if (rc != OT_OK) return rc;
    if (rec.length < OT_CMAP_HEADER_SIZE) return OT_ERR_TRUNCATED;

    cmap = font + rec.offset;
    if (ot_read_u16(cmap + 0) != 0u) return OT_ERR_BAD_VERSION;
    num_tables = ot_read_u16(cmap + 2);
    if (index >= num_tables) return OT_ERR_OUT_OF_RANGE;
    if (OT_CMAP_HEADER_SIZE + (DWORD)num_tables * OT_CMAP_ENCODING_SIZE > rec.length) {
        return OT_ERR_TRUNCATED;
    }

    rec_pos = OT_CMAP_HEADER_SIZE + (DWORD)index * OT_CMAP_ENCODING_SIZE;
    sub_rel = ot_read_u32(cmap + rec_pos + 4);
    if (!ot_range_ok(rec.length, sub_rel, 2u)) return OT_ERR_BAD_OFFSET;

    if (out_platform) *out_platform = ot_read_u16(cmap + rec_pos + 0);
    if (out_encoding) *out_encoding = ot_read_u16(cmap + rec_pos + 2);
    if (out_format)   *out_format = ot_read_u16(cmap + sub_rel);
    if (out_offset)   *out_offset = rec.offset + sub_rel;
    if (out_length)   *out_length = rec.length - sub_rel;
    return OT_OK;
}

WASM_EXPORT int ot_cmap_lookup_format4(const BYTE *font,
                                       DWORD font_len,
                                       DWORD subtable_offset,
                                       DWORD subtable_length,
                                       DWORD codepoint,
                                       WORD *out_glyph) {
    if (!font || !out_glyph) return OT_ERR_INVALID;
    if (!ot_range_ok(font_len, subtable_offset, subtable_length)) {
        return OT_ERR_BAD_OFFSET;
    }
    return ot_cmap_lookup_fmt4_internal(font + subtable_offset,
                                        subtable_length,
                                        codepoint,
                                        out_glyph);
}

WASM_EXPORT int ot_cmap_lookup_format12(const BYTE *font,
                                        DWORD font_len,
                                        DWORD subtable_offset,
                                        DWORD subtable_length,
                                        DWORD codepoint,
                                        DWORD *out_glyph) {
    if (!font || !out_glyph) return OT_ERR_INVALID;
    if (!ot_range_ok(font_len, subtable_offset, subtable_length)) {
        return OT_ERR_BAD_OFFSET;
    }
    return ot_cmap_lookup_fmt12_internal(font + subtable_offset,
                                         subtable_length,
                                         codepoint,
                                         out_glyph);
}

WASM_EXPORT int ot_cmap_lookup(const BYTE *font,
                               DWORD font_len,
                               DWORD codepoint) {
    OtTableRecord cmap_rec;
    DWORD sub_off = 0, sub_len = 0;
    WORD fmt = 0, plat = 0, enc = 0;
    int rc;

    rc = ot_find_table_internal(font, font_len, OT_TAG_CMAP, &cmap_rec);
    if (rc != OT_OK) return rc;

    rc = ot_cmap_select_best_internal(font, font_len, &cmap_rec,
                                      &sub_off, &sub_len, &fmt, &plat, &enc);
    if (rc != OT_OK) return rc;

    if (fmt == 12u) {
        DWORD glyph = 0;
        rc = ot_cmap_lookup_fmt12_internal(font + sub_off, sub_len,
                                           codepoint, &glyph);
        if (rc != OT_OK) return rc;
        return (int)glyph;
    }
    if (fmt == 4u) {
        WORD glyph = 0;
        rc = ot_cmap_lookup_fmt4_internal(font + sub_off, sub_len,
                                          codepoint, &glyph);
        if (rc != OT_OK) return rc;
        return (int)glyph;
    }
    return OT_ERR_NO_CMAP;
}

/* Load and parse core tables into the static font context. */
WASM_EXPORT int ot_load_font(const BYTE *font, DWORD font_len) {
    int rc;
    ot_reset();
    if (!font || font_len == 0) return OT_ERR_INVALID;

    rc = ot_parse_offset_table_internal(font, font_len, &g_ot_ctx.offset_table);
    if (rc != OT_OK) return rc;
    g_ot_ctx.font_len = font_len;

    if (ot_find_table_internal(font, font_len, OT_TAG_HEAD, &g_ot_ctx.head_rec) == OT_OK) {
        g_ot_ctx.has_head = 1u;
        (void)ot_parse_head_internal(font, font_len, &g_ot_ctx.head_rec, &g_ot_ctx.head);
    }
    if (ot_find_table_internal(font, font_len, OT_TAG_MAXP, &g_ot_ctx.maxp_rec) == OT_OK) {
        g_ot_ctx.has_maxp = 1u;
        (void)ot_parse_maxp_internal(font, font_len, &g_ot_ctx.maxp_rec, &g_ot_ctx.maxp);
    }
    if (ot_find_table_internal(font, font_len, OT_TAG_HHEA, &g_ot_ctx.hhea_rec) == OT_OK) {
        g_ot_ctx.has_hhea = 1u;
        (void)ot_parse_hhea_internal(font, font_len, &g_ot_ctx.hhea_rec, &g_ot_ctx.hhea);
    }
    if (ot_find_table_internal(font, font_len, OT_TAG_HMTX, &g_ot_ctx.hmtx_rec) == OT_OK) {
        g_ot_ctx.has_hmtx = 1u;
    }
    if (ot_find_table_internal(font, font_len, OT_TAG_OS2, &g_ot_ctx.os2_rec) == OT_OK) {
        g_ot_ctx.has_os2 = 1u;
        (void)ot_parse_os2_internal(font, font_len, &g_ot_ctx.os2_rec, &g_ot_ctx.os2);
    }
    if (ot_find_table_internal(font, font_len, OT_TAG_NAME, &g_ot_ctx.name_rec) == OT_OK) {
        g_ot_ctx.has_name = 1u;
    }
    if (ot_find_table_internal(font, font_len, OT_TAG_CMAP, &g_ot_ctx.cmap_rec) == OT_OK) {
        g_ot_ctx.has_cmap = 1u;
        if (ot_cmap_select_best_internal(font, font_len, &g_ot_ctx.cmap_rec,
                                         &g_ot_ctx.best_cmap_offset,
                                         &g_ot_ctx.best_cmap_length,
                                         &g_ot_ctx.best_cmap_format,
                                         &g_ot_ctx.best_cmap_platform,
                                         &g_ot_ctx.best_cmap_encoding) == OT_OK) {
            g_ot_ctx.has_best_cmap = 1u;
        }
    }

    g_ot_ctx.loaded = 1u;
    return OT_OK;
}

WASM_EXPORT int ot_load_scratch(DWORD font_len) {
    if (font_len > OT_SCRATCH_IN_CAP) return OT_ERR_BUFFER_SMALL;
    return ot_load_font(g_ot_in_buf, font_len);
}

WASM_EXPORT DWORD ot_validate_font(const BYTE *font, DWORD font_len) {
    DWORD flags = 0;
    OtOffsetTable off;
    OtTableRecord head_rec, maxp_rec, hhea_rec, hmtx_rec, os2_rec, name_rec, cmap_rec;
    OtHeadTable head;
    OtMaxpTable maxp;
    OtHheaTable hhea;
    OtOs2Table os2;
    WORD i;
    DWORD bad_chk = 0;

    if (!font || ot_parse_offset_table_internal(font, font_len, &off) != OT_OK) {
        return OT_VAL_BAD_SFNT;
    }
    if (!off.search_params_ok) flags |= OT_VAL_BAD_DIR_SEARCH;

    for (i = 0; i < off.num_tables; i++) {
        OtTableRecord rec;
        DWORD skip = 0xFFFFFFFFu;
        if (ot_get_table_record_internal(font, font_len, i, &rec) != OT_OK) {
            flags |= OT_VAL_BAD_TABLE_BOUNDS;
            continue;
        }
        if (rec.tag == OT_TAG_HEAD && rec.length >= 12u) {
            skip = OT_HEAD_ADJ_OFFSET;
        }
        if (ot_checksum_range(font + rec.offset, rec.length, skip) != rec.check_sum) {
            bad_chk++;
        }
    }
    if (bad_chk != 0) flags |= OT_VAL_BAD_TABLE_CHECKSUM;

    if (ot_find_table_internal(font, font_len, OT_TAG_HEAD, &head_rec) != OT_OK) {
        flags |= OT_VAL_MISSING_HEAD;
    } else {
        if (ot_parse_head_internal(font, font_len, &head_rec, &head) != OT_OK) {
            flags |= OT_VAL_BAD_HEAD;
        } else {
            DWORD sum_no_adj = ot_checksum_range(font, font_len,
                                                 head_rec.offset + OT_HEAD_ADJ_OFFSET);
            DWORD expected = OT_CHECKSUM_MAGIC - sum_no_adj;
            if (head.checksum_adjustment != expected) {
                flags |= OT_VAL_BAD_FONT_CHECKSUM;
            }
        }
    }

    if (ot_find_table_internal(font, font_len, OT_TAG_MAXP, &maxp_rec) != OT_OK) {
        flags |= OT_VAL_MISSING_MAXP;
    } else if (ot_parse_maxp_internal(font, font_len, &maxp_rec, &maxp) != OT_OK) {
        flags |= OT_VAL_BAD_MAXP;
    }

    if (ot_find_table_internal(font, font_len, OT_TAG_HHEA, &hhea_rec) != OT_OK) {
        flags |= OT_VAL_MISSING_HHEA;
    } else if (ot_parse_hhea_internal(font, font_len, &hhea_rec, &hhea) != OT_OK) {
        flags |= OT_VAL_BAD_HHEA;
    }

    if (ot_find_table_internal(font, font_len, OT_TAG_HMTX, &hmtx_rec) != OT_OK) {
        flags |= OT_VAL_MISSING_HMTX;
    } else if ((flags & (OT_VAL_MISSING_MAXP | OT_VAL_BAD_MAXP |
                         OT_VAL_MISSING_HHEA | OT_VAL_BAD_HHEA)) == 0) {
        DWORD need = (DWORD)hhea.number_of_hmetrics * 4u +
                     (DWORD)(maxp.num_glyphs >= hhea.number_of_hmetrics
                             ? (maxp.num_glyphs - hhea.number_of_hmetrics)
                             : 0u) * 2u;
        if (hhea.number_of_hmetrics == 0 ||
            hhea.number_of_hmetrics > maxp.num_glyphs ||
            hmtx_rec.length < need) {
            flags |= OT_VAL_BAD_HMTX;
        }
    }

    if (ot_find_table_internal(font, font_len, OT_TAG_OS2, &os2_rec) != OT_OK) {
        flags |= OT_VAL_MISSING_OS2;
    } else if (ot_parse_os2_internal(font, font_len, &os2_rec, &os2) != OT_OK) {
        flags |= OT_VAL_BAD_OS2;
    }

    if (ot_find_table_internal(font, font_len, OT_TAG_NAME, &name_rec) != OT_OK) {
        flags |= OT_VAL_MISSING_NAME;
    } else if (ot_name_record_count(font, font_len) < 0) {
        flags |= OT_VAL_BAD_NAME;
    }

    if (ot_find_table_internal(font, font_len, OT_TAG_CMAP, &cmap_rec) != OT_OK) {
        flags |= OT_VAL_MISSING_CMAP;
    } else {
        DWORD sub_off, sub_len;
        WORD fmt, plat, enc;
        if (ot_cmap_select_best_internal(font, font_len, &cmap_rec,
                                         &sub_off, &sub_len, &fmt, &plat, &enc) != OT_OK) {
            flags |= OT_VAL_BAD_CMAP;
        }
    }

    return flags;
}

/* ---- Context scalar getters (after ot_load_font / ot_load_scratch) ---- */

WASM_EXPORT DWORD ot_ctx_sfnt_version(void) {
    return g_ot_ctx.loaded ? g_ot_ctx.offset_table.sfnt_version : 0u;
}

WASM_EXPORT DWORD ot_ctx_sfnt_kind(void) {
    return g_ot_ctx.loaded ? g_ot_ctx.offset_table.sfnt_kind : 0u;
}

WASM_EXPORT WORD ot_ctx_num_tables(void) {
    return g_ot_ctx.loaded ? g_ot_ctx.offset_table.num_tables : 0u;
}

WASM_EXPORT WORD ot_ctx_units_per_em(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.head.valid) ? g_ot_ctx.head.units_per_em : 0u;
}

WASM_EXPORT SHORT ot_ctx_index_to_loc_format(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.head.valid) ? g_ot_ctx.head.index_to_loc_format : -1;
}

WASM_EXPORT WORD ot_ctx_num_glyphs(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.maxp.valid) ? g_ot_ctx.maxp.num_glyphs : 0u;
}

WASM_EXPORT SHORT ot_ctx_ascender(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.hhea.valid) ? g_ot_ctx.hhea.ascender : 0;
}

WASM_EXPORT SHORT ot_ctx_descender(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.hhea.valid) ? g_ot_ctx.hhea.descender : 0;
}

WASM_EXPORT SHORT ot_ctx_line_gap(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.hhea.valid) ? g_ot_ctx.hhea.line_gap : 0;
}

WASM_EXPORT WORD ot_ctx_number_of_hmetrics(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.hhea.valid) ? g_ot_ctx.hhea.number_of_hmetrics : 0u;
}

WASM_EXPORT WORD ot_ctx_weight_class(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.os2.valid) ? g_ot_ctx.os2.us_weight_class : 0u;
}

WASM_EXPORT WORD ot_ctx_width_class(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.os2.valid) ? g_ot_ctx.os2.us_width_class : 0u;
}

WASM_EXPORT WORD ot_ctx_fs_selection(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.os2.valid) ? g_ot_ctx.os2.fs_selection : 0u;
}

WASM_EXPORT WORD ot_ctx_best_cmap_format(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.has_best_cmap) ? g_ot_ctx.best_cmap_format : 0u;
}

WASM_EXPORT WORD ot_ctx_best_cmap_platform(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.has_best_cmap) ? g_ot_ctx.best_cmap_platform : 0u;
}

WASM_EXPORT WORD ot_ctx_best_cmap_encoding(void) {
    return (g_ot_ctx.loaded && g_ot_ctx.has_best_cmap) ? g_ot_ctx.best_cmap_encoding : 0u;
}
