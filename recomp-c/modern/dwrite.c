/*
 * Modern Windows (Win7 / Win8.1 / Win10 / Win11) dwrite.dll core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified origins and specs:
 *   - Windows DirectWrite SDK contract (dwrite.h, dwrite_1.h):
 *       HRESULT error codes (DWRITE_E_*), font/text enums, DWRITE_FONT_METRICS,
 *       DWRITE_FONT_METRICS1, DWRITE_TEXT_METRICS, DWRITE_LINE_METRICS,
 *       DWRITE_HIT_TEST_METRICS, IDWriteFactory / IDWriteTextFormat /
 *       IDWriteTextLayout pool lifecycle, word wrapping, trimming, alignment,
 *       and hit testing.
 *   - OpenType Specification 1.8 (SFNT container & tables):
 *       Offset Table / Table Record directory validator, big-endian 32-bit
 *       checksum & checkSumAdjustment verification, head, hhea, maxp, OS/2,
 *       post, hmtx, cmap format 4 segment lookup, and kern format 0 pair lookup.
 *   - rust/crates/vibe-win/src/d2d_dwrite/dwrite.rs:
 *       DWriteFactory default system font families, DWriteFontWeight clamp,
 *       DWriteTextFormat line_spacing_multiplier (1.25) and baseline (0.85),
 *       word-wrapping modes, trimming, horizontal/paragraph alignment, and
 *       hit-test point/text-position semantics.
 *   - rust/crates/vibe-win/src/d2d_dwrite/usp10.rs:
 *       Unicode script classification, combining mark detection, simplified
 *       UAX #9 BiDi embedding levels, proportional glyph base advances, and
 *       pair kerning adjustments.
 *
 * Zero imports, static pools only, no mocks/stubs/coexec, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / DirectWrite types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t UINT16;
typedef int16_t  INT16;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t UINT32;
typedef int32_t  INT;
typedef int32_t  INT32;
typedef int32_t  HRESULT;
typedef uint64_t UINT64;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h / dwrite.h) ---- */

#define S_OK                                 ((HRESULT)0x00000000)
#define S_FALSE                              ((HRESULT)0x00000001)
#define E_POINTER                            ((HRESULT)0x80004003)
#define E_FAIL                               ((HRESULT)0x80004005)
#define E_HANDLE                             ((HRESULT)0x80070006)
#define E_OUTOFMEMORY                        ((HRESULT)0x8007000E)
#define E_INVALIDARG                         ((HRESULT)0x80070057)

#define DWRITE_E_FILEFORMAT                  ((HRESULT)0x88985000)
#define DWRITE_E_UNEXPECTED                  ((HRESULT)0x88985001)
#define DWRITE_E_NOFONT                      ((HRESULT)0x88985002)
#define DWRITE_E_FILENOTFOUND                ((HRESULT)0x88985003)
#define DWRITE_E_FILEACCESS                  ((HRESULT)0x88985004)
#define DWRITE_E_FONTCOLLECTIONOBSOLETE      ((HRESULT)0x88985005)
#define DWRITE_E_ALREADYREGISTERED           ((HRESULT)0x88985006)
#define DWRITE_E_CACHEFORMAT                 ((HRESULT)0x88985007)
#define DWRITE_E_CACHEVERSION                ((HRESULT)0x88985008)
#define DWRITE_E_UNSUPPORTEDOPERATION        ((HRESULT)0x88985009)
#define DWRITE_E_TEXTRENDERERNOTFOUND        ((HRESULT)0x8898500A)
#define DWRITE_E_FLOWDIRECTIONCONFLICT       ((HRESULT)0x8898500B)
#define DWRITE_E_REMOTEFONT                  ((HRESULT)0x8898500C)
#define DWRITE_E_DOWNLOADCANCELLED           ((HRESULT)0x8898500D)
#define DWRITE_E_DOWNLOADFAILED              ((HRESULT)0x8898500E)
#define DWRITE_E_TOOMANYDOWNLOADS            ((HRESULT)0x8898500F)

/* ---- DirectWrite enumerations (dwrite.h) ---- */

#define DWRITE_FACTORY_TYPE_SHARED           0u
#define DWRITE_FACTORY_TYPE_ISOLATED         1u

#define DWRITE_FONT_WEIGHT_THIN              100u
#define DWRITE_FONT_WEIGHT_EXTRA_LIGHT       200u
#define DWRITE_FONT_WEIGHT_LIGHT             300u
#define DWRITE_FONT_WEIGHT_REGULAR           400u
#define DWRITE_FONT_WEIGHT_MEDIUM            500u
#define DWRITE_FONT_WEIGHT_SEMI_BOLD         600u
#define DWRITE_FONT_WEIGHT_BOLD              700u
#define DWRITE_FONT_WEIGHT_EXTRA_BOLD        800u
#define DWRITE_FONT_WEIGHT_BLACK             900u
#define DWRITE_FONT_WEIGHT_ULTRA_BLACK       950u

#define DWRITE_FONT_STYLE_NORMAL             0u
#define DWRITE_FONT_STYLE_OBLIQUE            1u
#define DWRITE_FONT_STYLE_ITALIC             2u

#define DWRITE_FONT_STRETCH_UNDEFINED        0u
#define DWRITE_FONT_STRETCH_ULTRA_CONDENSED  1u
#define DWRITE_FONT_STRETCH_NORMAL           5u
#define DWRITE_FONT_STRETCH_ULTRA_EXPANDED   9u

#define DWRITE_TEXT_ALIGNMENT_LEADING        0u
#define DWRITE_TEXT_ALIGNMENT_TRAILING       1u
#define DWRITE_TEXT_ALIGNMENT_CENTER         2u
#define DWRITE_TEXT_ALIGNMENT_JUSTIFIED      3u

#define DWRITE_PARAGRAPH_ALIGNMENT_NEAR      0u
#define DWRITE_PARAGRAPH_ALIGNMENT_FAR       1u
#define DWRITE_PARAGRAPH_ALIGNMENT_CENTER    2u

#define DWRITE_WORD_WRAPPING_WRAP            0u
#define DWRITE_WORD_WRAPPING_NO_WRAP         1u
#define DWRITE_WORD_WRAPPING_EMERGENCY_BREAK 2u
#define DWRITE_WORD_WRAPPING_WHOLE_WORD      3u
#define DWRITE_WORD_WRAPPING_CHARACTER       4u

#define DWRITE_TRIMMING_GRANULARITY_NONE      0u
#define DWRITE_TRIMMING_GRANULARITY_CHARACTER 1u
#define DWRITE_TRIMMING_GRANULARITY_WORD      2u

#define DWRITE_READING_DIRECTION_LEFT_TO_RIGHT 0u
#define DWRITE_READING_DIRECTION_RIGHT_TO_LEFT 1u
#define DWRITE_READING_DIRECTION_TOP_TO_BOTTOM 2u
#define DWRITE_READING_DIRECTION_BOTTOM_TO_TOP 3u

#define DWRITE_FLOW_DIRECTION_TOP_TO_BOTTOM  0u
#define DWRITE_FLOW_DIRECTION_BOTTOM_TO_TOP  1u
#define DWRITE_FLOW_DIRECTION_LEFT_TO_RIGHT  2u
#define DWRITE_FLOW_DIRECTION_RIGHT_TO_LEFT  3u

#define DWRITE_LINE_SPACING_METHOD_DEFAULT   0u
#define DWRITE_LINE_SPACING_METHOD_UNIFORM   1u

/* Script IDs matching rust/crates/vibe-win/src/d2d_dwrite/usp10.rs */
#define DW_SCRIPT_UNDEFINED   0u
#define DW_SCRIPT_LATIN       1u
#define DW_SCRIPT_CYRILLIC    2u
#define DW_SCRIPT_GREEK       3u
#define DW_SCRIPT_ARABIC      4u
#define DW_SCRIPT_HEBREW      5u
#define DW_SCRIPT_CJK         6u
#define DW_SCRIPT_DIGITS      7u
#define DW_SCRIPT_PUNCTUATION 8u
#define DW_SCRIPT_WHITESPACE  9u

/* OpenType 1.8 SFNT constants */
#define SFNT_VERSION_TRUETYPE 0x00010000u
#define SFNT_VERSION_OTTO     0x4F54544Fu /* 'OTTO' */
#define SFNT_VERSION_TRUE     0x74727565u /* 'true' */
#define SFNT_CHECKSUM_MAGIC   0xB1B0AFBAu

#define SFNT_TAG(a, b, c, d) \
    (((UINT32)(BYTE)(a) << 24) | ((UINT32)(BYTE)(b) << 16) | \
     ((UINT32)(BYTE)(c) << 8)  |  (UINT32)(BYTE)(d))

#define SFNT_TAG_HEAD SFNT_TAG('h','e','a','d')
#define SFNT_TAG_HHEA SFNT_TAG('h','h','e','a')
#define SFNT_TAG_HMTX SFNT_TAG('h','m','t','x')
#define SFNT_TAG_MAXP SFNT_TAG('m','a','x','p')
#define SFNT_TAG_OS2  SFNT_TAG('O','S','/','2')
#define SFNT_TAG_CMAP SFNT_TAG('c','m','a','p')
#define SFNT_TAG_POST SFNT_TAG('p','o','s','t')
#define SFNT_TAG_KERN SFNT_TAG('k','e','r','n')
#define SFNT_TAG_NAME SFNT_TAG('n','a','m','e')

/* ---- Public structures (dwrite.h / dwrite_1.h) ---- */

typedef struct DWRITE_FONT_METRICS {
    UINT16 designUnitsPerEm;
    UINT16 ascent;
    UINT16 descent;
    INT16  lineGap;
    UINT16 capHeight;
    UINT16 xHeight;
    INT16  underlinePosition;
    UINT16 underlineThickness;
    INT16  strikethroughPosition;
    UINT16 strikethroughThickness;
} DWRITE_FONT_METRICS;

typedef struct DWRITE_FONT_METRICS1 {
    UINT16 designUnitsPerEm;
    UINT16 ascent;
    UINT16 descent;
    INT16  lineGap;
    UINT16 capHeight;
    UINT16 xHeight;
    INT16  underlinePosition;
    UINT16 underlineThickness;
    INT16  strikethroughPosition;
    UINT16 strikethroughThickness;
    INT16  glyphBoxLeft;
    INT16  glyphBoxTop;
    INT16  glyphBoxRight;
    INT16  glyphBoxBottom;
    INT16  subscriptPositionX;
    INT16  subscriptPositionY;
    INT16  subscriptSizeX;
    INT16  subscriptSizeY;
    INT16  superscriptPositionX;
    INT16  superscriptPositionY;
    INT16  superscriptSizeX;
    INT16  superscriptSizeY;
    INT32  hasTypographicMetrics;
} DWRITE_FONT_METRICS1;

typedef struct DWRITE_SFNT_HEAD_INFO {
    UINT32 fontRevision;
    UINT32 checkSumAdjustment;
    UINT32 magicNumber;
    UINT16 flags;
    UINT16 unitsPerEm;
    INT16  xMin;
    INT16  yMin;
    INT16  xMax;
    INT16  yMax;
    UINT16 macStyle;
    UINT16 lowestRecPPEM;
    INT16  indexToLocFormat;
    UINT16 reserved;
} DWRITE_SFNT_HEAD_INFO;

typedef struct DWRITE_SFNT_HHEA_INFO {
    INT16  ascender;
    INT16  descender;
    INT16  lineGap;
    UINT16 advanceWidthMax;
    INT16  minLeftSideBearing;
    INT16  minRightSideBearing;
    INT16  xMaxExtent;
    UINT16 numberOfHMetrics;
} DWRITE_SFNT_HHEA_INFO;

typedef struct DWRITE_SFNT_OS2_INFO {
    UINT16 version;
    INT16  xAvgCharWidth;
    UINT16 usWeightClass;
    UINT16 usWidthClass;
    UINT16 fsType;
    INT16  ySubscriptXSize;
    INT16  ySubscriptYSize;
    INT16  ySubscriptXOffset;
    INT16  ySubscriptYOffset;
    INT16  ySuperscriptXSize;
    INT16  ySuperscriptYSize;
    INT16  ySuperscriptXOffset;
    INT16  ySuperscriptYOffset;
    INT16  yStrikeoutSize;
    INT16  yStrikeoutPosition;
    UINT16 fsSelection;
    INT16  sTypoAscender;
    INT16  sTypoDescender;
    INT16  sTypoLineGap;
    UINT16 usWinAscent;
    UINT16 usWinDescent;
    INT16  sxHeight;
    INT16  sCapHeight;
    UINT16 reserved;
} DWRITE_SFNT_OS2_INFO;

typedef struct DWRITE_TEXT_METRICS {
    float  left;
    float  top;
    float  width;
    float  widthIncludingTrailingWhitespace;
    float  height;
    float  layoutWidth;
    float  layoutHeight;
    UINT32 maxBidiReorderingDepth;
    UINT32 lineCount;
} DWRITE_TEXT_METRICS;

typedef struct DWRITE_LINE_METRICS {
    UINT32 length;
    UINT32 trailingWhitespaceLength;
    UINT32 newlineLength;
    float  height;
    float  baseline;
    INT32  isTrimmed;
} DWRITE_LINE_METRICS;

typedef struct DWRITE_HIT_TEST_METRICS {
    UINT32 textPosition;
    UINT32 length;
    float  left;
    float  top;
    float  width;
    float  height;
    UINT32 bidiLevel;
    INT32  isText;
    INT32  isTrimmed;
} DWRITE_HIT_TEST_METRICS;

/* ---- Static pool capacities ---- */

#define DW_MAX_FACTORIES    8u
#define DW_MAX_FAMILIES     24u
#define DW_MAX_FAMILY_LEN   64u
#define DW_MAX_LOCALE_LEN   32u
#define DW_MAX_FORMATS      32u
#define DW_MAX_LAYOUTS      16u
#define DW_MAX_TEXT_LEN     512u
#define DW_MAX_LINES        64u
#define DW_MAX_SPANS        32u
#define DW_MAX_GLYPHS_TOTAL 520u
#define DW_SCRATCH_SIZE     16384u

#define DW_HANDLE_FACTORY_BASE 0x44570100u
#define DW_HANDLE_FORMAT_BASE  0x44571000u
#define DW_HANDLE_LAYOUT_BASE  0x44572000u

/* ---- Internal pool structs ---- */

typedef struct DwFactorySlot {
    BYTE   in_use;
    BYTE   reserved[3];
    UINT32 factory_type;
    UINT32 family_count;
    UINT16 families[DW_MAX_FAMILIES][DW_MAX_FAMILY_LEN];
    UINT16 family_lens[DW_MAX_FAMILIES];
    BYTE   has_metrics[DW_MAX_FAMILIES];
    DWRITE_FONT_METRICS1 metrics[DW_MAX_FAMILIES];
} DwFactorySlot;

typedef struct DwTextFormatSlot {
    BYTE   in_use;
    BYTE   reserved[3];
    UINT32 factory_idx;
    UINT16 family[DW_MAX_FAMILY_LEN];
    UINT16 family_len;
    UINT16 locale[DW_MAX_LOCALE_LEN];
    UINT16 locale_len;
    UINT32 font_weight;
    UINT32 font_style;
    UINT32 font_stretch;
    float  font_size;
    UINT32 text_alignment;
    UINT32 paragraph_alignment;
    UINT32 word_wrapping;
    UINT32 trimming_granularity;
    UINT32 trimming_delimiter;
    UINT32 trimming_delimiter_count;
    UINT32 reading_direction;
    UINT32 flow_direction;
    UINT32 line_spacing_method;
    float  line_spacing;
    float  baseline;
    float  line_spacing_multiplier;
} DwTextFormatSlot;

typedef struct DwStyleSpan {
    UINT32 start_pos;
    UINT32 length;
    BYTE   has_weight;
    BYTE   has_style;
    BYTE   has_size;
    BYTE   has_underline;
    BYTE   has_strikethrough;
    BYTE   underline;
    BYTE   strikethrough;
    BYTE   pad;
    UINT32 font_weight;
    UINT32 font_style;
    float  font_size;
} DwStyleSpan;

typedef struct DwGlyphCell {
    UINT32 text_position;
    UINT32 codepoint;
    float  x;
    float  advance;
    BYTE   bidi_level;
    BYTE   is_ellipsis;
    BYTE   is_whitespace;
    BYTE   pad;
} DwGlyphCell;

typedef struct DwLayoutLine {
    UINT32 start_position;
    UINT32 length;
    UINT32 trailing_ws_length;
    UINT32 newline_length;
    float  left;
    float  top;
    float  width;
    float  width_inc_ws;
    float  height;
    float  baseline;
    BYTE   is_trimmed;
    BYTE   pad[3];
    UINT32 glyph_start;
    UINT32 glyph_count;
} DwLayoutLine;

typedef struct DwTextLayoutSlot {
    BYTE   in_use;
    BYTE   dirty;
    BYTE   pad[2];
    UINT32 factory_idx;
    UINT16 text[DW_MAX_TEXT_LEN];
    UINT32 text_len;
    UINT32 scalar_count;
    BYTE   bidi_levels[DW_MAX_TEXT_LEN];
    UINT32 font_weight;
    UINT32 font_style;
    UINT32 font_stretch;
    float  font_size;
    UINT32 text_alignment;
    UINT32 paragraph_alignment;
    UINT32 word_wrapping;
    UINT32 trimming_granularity;
    UINT32 trimming_delimiter;
    UINT32 trimming_delimiter_count;
    UINT32 reading_direction;
    UINT32 flow_direction;
    UINT32 line_spacing_method;
    float  line_spacing;
    float  baseline;
    float  line_spacing_multiplier;
    float  max_width;
    float  max_height;
    UINT32 span_count;
    DwStyleSpan spans[DW_MAX_SPANS];
    UINT32 line_count;
    DwLayoutLine lines[DW_MAX_LINES];
    UINT32 glyph_count;
    DwGlyphCell glyphs[DW_MAX_GLYPHS_TOTAL];
} DwTextLayoutSlot;

static DwFactorySlot    g_factories[DW_MAX_FACTORIES];
static DwTextFormatSlot g_formats[DW_MAX_FORMATS];
static DwTextLayoutSlot g_layouts[DW_MAX_LAYOUTS];
static BYTE             g_scratch[DW_SCRATCH_SIZE];

/* ---- Freestanding helpers ---- */

static void dw_zero(void *dst, UINT32 bytes) {
    BYTE *p = (BYTE *)dst;
    for (UINT32 i = 0; i < bytes; i++) {
        p[i] = 0;
    }
}

static UINT16 dw_read_be16(const BYTE *p) {
    return (UINT16)(((UINT16)p[0] << 8) | (UINT16)p[1]);
}

static INT16 dw_read_be16s(const BYTE *p) {
    return (INT16)dw_read_be16(p);
}

static UINT32 dw_read_be32(const BYTE *p) {
    return ((UINT32)p[0] << 24) |
           ((UINT32)p[1] << 16) |
           ((UINT32)p[2] << 8)  |
            (UINT32)p[3];
}

static UINT16 dw_ascii_lower(UINT16 ch) {
    if (ch >= 'A' && ch <= 'Z') {
        return (UINT16)(ch + 32u);
    }
    return ch;
}

static UINT32 dw_copy_wstr(UINT16 *dst, UINT32 cap, const UINT16 *src, UINT32 len) {
    UINT32 i = 0;
    if (cap == 0 || src == NULL) {
        return 0;
    }
    UINT32 max_copy = len;
    if (max_copy >= cap) {
        max_copy = cap - 1u;
    }
    while (i < max_copy && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}

static BOOL dw_wstr_eq_ci(const UINT16 *a, UINT32 a_len, const UINT16 *b, UINT32 b_len) {
    if (a_len != b_len) {
        return FALSE;
    }
    for (UINT32 i = 0; i < a_len; i++) {
        if (dw_ascii_lower(a[i]) != dw_ascii_lower(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static float dw_round_pos(float x) {
    if (x <= 0.0f) {
        return 0.0f;
    }
    return (float)(INT32)(x + 0.5f);
}

static BOOL dw_is_whitespace(UINT32 cp) {
    return cp == 0x0020u || cp == 0x0009u || cp == 0x000Au || cp == 0x000Du ||
           cp == 0x000Bu || cp == 0x000Cu || cp == 0x00A0u ||
           cp == 0x1680u || (cp >= 0x2000u && cp <= 0x200Au) ||
           cp == 0x2028u || cp == 0x2029u || cp == 0x202Fu ||
           cp == 0x205Fu || cp == 0x3000u;
}

static void dw_add_default_family(DwFactorySlot *f, const char *ascii) {
    if (f->family_count >= DW_MAX_FAMILIES) {
        return;
    }
    UINT32 idx = f->family_count;
    UINT32 i = 0;
    while (ascii[i] != 0 && i < DW_MAX_FAMILY_LEN - 1u) {
        f->families[idx][i] = (UINT16)(BYTE)ascii[i];
        i++;
    }
    f->families[idx][i] = 0;
    f->family_lens[idx] = (UINT16)i;
    f->has_metrics[idx] = 0;
    f->family_count++;
}

static BOOL dw_decode_utf16(
    const UINT16 *utf16,
    UINT32 len,
    UINT32 pos,
    UINT32 *out_cp,
    UINT32 *out_units
) {
    if (pos >= len) {
        return FALSE;
    }
    UINT16 u0 = utf16[pos];
    if (u0 >= 0xD800u && u0 <= 0xDBFFu && pos + 1u < len) {
        UINT16 u1 = utf16[pos + 1u];
        if (u1 >= 0xDC00u && u1 <= 0xDFFFu) {
            *out_cp = 0x10000u + (((UINT32)(u0 - 0xD800u) << 10) | (UINT32)(u1 - 0xDC00u));
            *out_units = 2u;
            return TRUE;
        }
    }
    *out_cp = (UINT32)u0;
    *out_units = 1u;
    return TRUE;
}

/* ---- Scratch buffer & state helpers ---- */

WASM_EXPORT UINT32 DWrite_GetScratchPtr(void) {
    return (UINT32)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT UINT32 DWrite_GetScratchSize(void) {
    return DW_SCRATCH_SIZE;
}

WASM_EXPORT void DWrite_ResetAllState(void) {
    dw_zero(g_factories, sizeof(g_factories));
    dw_zero(g_formats, sizeof(g_formats));
    dw_zero(g_layouts, sizeof(g_layouts));
}

WASM_EXPORT HRESULT DWrite_GetPoolStats(
    UINT32 *out_factories,
    UINT32 *out_formats,
    UINT32 *out_layouts
) {
    UINT32 nf = 0, nfmt = 0, nlay = 0;
    for (UINT32 i = 0; i < DW_MAX_FACTORIES; i++) {
        if (g_factories[i].in_use) nf++;
    }
    for (UINT32 i = 0; i < DW_MAX_FORMATS; i++) {
        if (g_formats[i].in_use) nfmt++;
    }
    for (UINT32 i = 0; i < DW_MAX_LAYOUTS; i++) {
        if (g_layouts[i].in_use) nlay++;
    }
    if (out_factories) *out_factories = nf;
    if (out_formats) *out_formats = nfmt;
    if (out_layouts) *out_layouts = nlay;
    return S_OK;
}

/* ---- OpenType 1.8 SFNT parser & validator ---- */

WASM_EXPORT UINT32 DWrite_CalcTableChecksum(const BYTE *data, UINT32 length) {
    if (data == NULL) {
        return 0;
    }
    UINT32 sum = 0;
    UINT32 full_words = length >> 2;
    for (UINT32 i = 0; i < full_words; i++) {
        sum += dw_read_be32(data + (i << 2));
    }
    UINT32 rem = length & 3u;
    if (rem != 0) {
        UINT32 tail = 0;
        UINT32 base = full_words << 2;
        for (UINT32 j = 0; j < rem; j++) {
            tail |= ((UINT32)data[base + j]) << (24u - (j << 3));
        }
        sum += tail;
    }
    return sum;
}

WASM_EXPORT HRESULT DWrite_ValidateSfntHeader(
    const BYTE *data,
    UINT32 size,
    UINT32 *out_num_tables,
    UINT32 *out_sfnt_version
) {
    if (data == NULL) {
        return E_POINTER;
    }
    if (size < 12u) {
        return DWRITE_E_FILEFORMAT;
    }
    UINT32 sfnt_version = dw_read_be32(data);
    if (sfnt_version != SFNT_VERSION_TRUETYPE &&
        sfnt_version != SFNT_VERSION_OTTO &&
        sfnt_version != SFNT_VERSION_TRUE) {
        return DWRITE_E_FILEFORMAT;
    }
    UINT16 num_tables = dw_read_be16(data + 4);
    if (num_tables == 0u) {
        return DWRITE_E_FILEFORMAT;
    }
    UINT32 dir_end = 12u + ((UINT32)num_tables * 16u);
    if (dir_end > size) {
        return DWRITE_E_FILEFORMAT;
    }
    for (UINT32 i = 0; i < num_tables; i++) {
        const BYTE *rec = data + 12u + (i * 16u);
        UINT32 offset = dw_read_be32(rec + 8);
        UINT32 length = dw_read_be32(rec + 12);
        if (offset < dir_end || offset > size || length > size - offset) {
            return DWRITE_E_FILEFORMAT;
        }
    }
    if (out_num_tables) *out_num_tables = (UINT32)num_tables;
    if (out_sfnt_version) *out_sfnt_version = sfnt_version;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_FindSfntTable(
    const BYTE *data,
    UINT32 size,
    UINT32 tag,
    UINT32 *out_offset,
    UINT32 *out_length,
    UINT32 *out_checksum
) {
    UINT32 num_tables = 0;
    HRESULT hr = DWrite_ValidateSfntHeader(data, size, &num_tables, NULL);
    if (hr < 0) {
        return hr;
    }
    for (UINT32 i = 0; i < num_tables; i++) {
        const BYTE *rec = data + 12u + (i * 16u);
        UINT32 rec_tag = dw_read_be32(rec);
        if (rec_tag == tag) {
            if (out_checksum) *out_checksum = dw_read_be32(rec + 4);
            if (out_offset) *out_offset = dw_read_be32(rec + 8);
            if (out_length) *out_length = dw_read_be32(rec + 12);
            return S_OK;
        }
    }
    return DWRITE_E_FILEFORMAT;
}

WASM_EXPORT HRESULT DWrite_VerifySfntChecksums(
    const BYTE *data,
    UINT32 size,
    UINT32 *out_bad_tables
) {
    UINT32 num_tables = 0;
    HRESULT hr = DWrite_ValidateSfntHeader(data, size, &num_tables, NULL);
    if (hr < 0) {
        return hr;
    }
    UINT32 bad = 0;
    for (UINT32 i = 0; i < num_tables; i++) {
        const BYTE *rec = data + 12u + (i * 16u);
        UINT32 tag = dw_read_be32(rec);
        UINT32 expected = dw_read_be32(rec + 4);
        UINT32 offset = dw_read_be32(rec + 8);
        UINT32 length = dw_read_be32(rec + 12);
        UINT32 calc = DWrite_CalcTableChecksum(data + offset, length);
        if (tag == SFNT_TAG_HEAD && length >= 12u) {
            /* OpenType 1.8: head.checkSumAdjustment at bytes 8..11 is treated as 0. */
            calc -= dw_read_be32(data + offset + 8);
        }
        if (calc != expected) {
            bad++;
        }
    }
    if (out_bad_tables) *out_bad_tables = bad;
    return (bad == 0u) ? S_OK : S_FALSE;
}

WASM_EXPORT HRESULT DWrite_ParseHeadTable(
    const BYTE *data,
    UINT32 size,
    DWRITE_SFNT_HEAD_INFO *out_head
) {
    if (out_head == NULL) {
        return E_POINTER;
    }
    UINT32 off = 0, len = 0;
    HRESULT hr = DWrite_FindSfntTable(data, size, SFNT_TAG_HEAD, &off, &len, NULL);
    if (hr < 0 || len < 54u) {
        return DWRITE_E_FILEFORMAT;
    }
    const BYTE *t = data + off;
    UINT32 units = dw_read_be16(t + 18);
    if (units < 16u || units > 16384u) {
        return DWRITE_E_FILEFORMAT;
    }
    out_head->fontRevision       = dw_read_be32(t + 4);
    out_head->checkSumAdjustment = dw_read_be32(t + 8);
    out_head->magicNumber        = dw_read_be32(t + 12);
    out_head->flags              = dw_read_be16(t + 16);
    out_head->unitsPerEm         = (UINT16)units;
    out_head->xMin               = dw_read_be16s(t + 36);
    out_head->yMin               = dw_read_be16s(t + 38);
    out_head->xMax               = dw_read_be16s(t + 40);
    out_head->yMax               = dw_read_be16s(t + 42);
    out_head->macStyle           = dw_read_be16(t + 44);
    out_head->lowestRecPPEM      = dw_read_be16(t + 46);
    out_head->indexToLocFormat   = dw_read_be16s(t + 50);
    out_head->reserved           = 0;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_ParseHheaTable(
    const BYTE *data,
    UINT32 size,
    DWRITE_SFNT_HHEA_INFO *out_hhea
) {
    if (out_hhea == NULL) {
        return E_POINTER;
    }
    UINT32 off = 0, len = 0;
    HRESULT hr = DWrite_FindSfntTable(data, size, SFNT_TAG_HHEA, &off, &len, NULL);
    if (hr < 0 || len < 36u) {
        return DWRITE_E_FILEFORMAT;
    }
    const BYTE *t = data + off;
    out_hhea->ascender            = dw_read_be16s(t + 4);
    out_hhea->descender           = dw_read_be16s(t + 6);
    out_hhea->lineGap             = dw_read_be16s(t + 8);
    out_hhea->advanceWidthMax     = dw_read_be16(t + 10);
    out_hhea->minLeftSideBearing  = dw_read_be16s(t + 12);
    out_hhea->minRightSideBearing = dw_read_be16s(t + 14);
    out_hhea->xMaxExtent          = dw_read_be16s(t + 16);
    out_hhea->numberOfHMetrics    = dw_read_be16(t + 34);
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_ParseMaxpTable(
    const BYTE *data,
    UINT32 size,
    UINT32 *out_version,
    UINT32 *out_num_glyphs
) {
    UINT32 off = 0, len = 0;
    HRESULT hr = DWrite_FindSfntTable(data, size, SFNT_TAG_MAXP, &off, &len, NULL);
    if (hr < 0 || len < 6u) {
        return DWRITE_E_FILEFORMAT;
    }
    const BYTE *t = data + off;
    if (out_version) *out_version = dw_read_be32(t);
    if (out_num_glyphs) *out_num_glyphs = (UINT32)dw_read_be16(t + 4);
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_ParseOs2Table(
    const BYTE *data,
    UINT32 size,
    DWRITE_SFNT_OS2_INFO *out_os2
) {
    if (out_os2 == NULL) {
        return E_POINTER;
    }
    UINT32 off = 0, len = 0;
    HRESULT hr = DWrite_FindSfntTable(data, size, SFNT_TAG_OS2, &off, &len, NULL);
    if (hr < 0 || len < 78u) {
        return DWRITE_E_FILEFORMAT;
    }
    dw_zero(out_os2, sizeof(*out_os2));
    const BYTE *t = data + off;
    out_os2->version             = dw_read_be16(t + 0);
    out_os2->xAvgCharWidth       = dw_read_be16s(t + 2);
    out_os2->usWeightClass       = dw_read_be16(t + 4);
    out_os2->usWidthClass        = dw_read_be16(t + 6);
    out_os2->fsType              = dw_read_be16(t + 8);
    out_os2->ySubscriptXSize     = dw_read_be16s(t + 10);
    out_os2->ySubscriptYSize     = dw_read_be16s(t + 12);
    out_os2->ySubscriptXOffset   = dw_read_be16s(t + 14);
    out_os2->ySubscriptYOffset   = dw_read_be16s(t + 16);
    out_os2->ySuperscriptXSize   = dw_read_be16s(t + 18);
    out_os2->ySuperscriptYSize   = dw_read_be16s(t + 20);
    out_os2->ySuperscriptXOffset = dw_read_be16s(t + 22);
    out_os2->ySuperscriptYOffset = dw_read_be16s(t + 24);
    out_os2->yStrikeoutSize      = dw_read_be16s(t + 26);
    out_os2->yStrikeoutPosition  = dw_read_be16s(t + 28);
    out_os2->fsSelection         = dw_read_be16(t + 62);
    out_os2->sTypoAscender       = dw_read_be16s(t + 68);
    out_os2->sTypoDescender      = dw_read_be16s(t + 70);
    out_os2->sTypoLineGap        = dw_read_be16s(t + 72);
    out_os2->usWinAscent         = dw_read_be16(t + 74);
    out_os2->usWinDescent        = dw_read_be16(t + 76);
    if (out_os2->version >= 2u && len >= 90u) {
        out_os2->sxHeight   = dw_read_be16s(t + 86);
        out_os2->sCapHeight = dw_read_be16s(t + 88);
    }
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_ParseFontMetricsFromSfnt(
    const BYTE *data,
    UINT32 size,
    DWRITE_FONT_METRICS1 *out_metrics
) {
    if (out_metrics == NULL) {
        return E_POINTER;
    }
    dw_zero(out_metrics, sizeof(*out_metrics));
    DWRITE_SFNT_HEAD_INFO head;
    HRESULT hr = DWrite_ParseHeadTable(data, size, &head);
    if (hr < 0) {
        return hr;
    }
    DWRITE_SFNT_HHEA_INFO hhea;
    hr = DWrite_ParseHheaTable(data, size, &hhea);
    if (hr < 0) {
        return hr;
    }
    out_metrics->designUnitsPerEm = head.unitsPerEm;
    out_metrics->glyphBoxLeft     = head.xMin;
    out_metrics->glyphBoxTop      = head.yMax;
    out_metrics->glyphBoxRight    = head.xMax;
    out_metrics->glyphBoxBottom   = head.yMin;

    DWRITE_SFNT_OS2_INFO os2;
    if (DWrite_ParseOs2Table(data, size, &os2) == S_OK) {
        BOOL use_typo = (os2.fsSelection & 0x0080u) != 0; /* USE_TYPO_METRICS */
        if (use_typo && os2.sTypoAscender > 0) {
            out_metrics->ascent  = (UINT16)os2.sTypoAscender;
            out_metrics->descent = (UINT16)(os2.sTypoDescender < 0 ? -os2.sTypoDescender : os2.sTypoDescender);
            out_metrics->lineGap = os2.sTypoLineGap;
            out_metrics->hasTypographicMetrics = TRUE;
        } else if (os2.usWinAscent > 0 || os2.usWinDescent > 0) {
            out_metrics->ascent  = os2.usWinAscent;
            out_metrics->descent = os2.usWinDescent;
            out_metrics->lineGap = 0;
            out_metrics->hasTypographicMetrics = FALSE;
        } else {
            out_metrics->ascent  = (UINT16)(hhea.ascender > 0 ? hhea.ascender : 0);
            out_metrics->descent = (UINT16)(hhea.descender < 0 ? -hhea.descender : hhea.descender);
            out_metrics->lineGap = hhea.lineGap;
        }
        out_metrics->xHeight   = (os2.sxHeight > 0) ? (UINT16)os2.sxHeight : (UINT16)(head.unitsPerEm / 2u);
        out_metrics->capHeight = (os2.sCapHeight > 0) ? (UINT16)os2.sCapHeight : (UINT16)((head.unitsPerEm * 7u) / 10u);
        out_metrics->strikethroughPosition  = os2.yStrikeoutPosition;
        out_metrics->strikethroughThickness = (os2.yStrikeoutSize > 0) ? (UINT16)os2.yStrikeoutSize : (UINT16)(head.unitsPerEm / 20u);
        out_metrics->subscriptPositionX     = os2.ySubscriptXOffset;
        out_metrics->subscriptPositionY     = os2.ySubscriptYOffset;
        out_metrics->subscriptSizeX         = os2.ySubscriptXSize;
        out_metrics->subscriptSizeY         = os2.ySubscriptYSize;
        out_metrics->superscriptPositionX   = os2.ySuperscriptXOffset;
        out_metrics->superscriptPositionY   = os2.ySuperscriptYOffset;
        out_metrics->superscriptSizeX       = os2.ySuperscriptXSize;
        out_metrics->superscriptSizeY       = os2.ySuperscriptYSize;
    } else {
        out_metrics->ascent    = (UINT16)(hhea.ascender > 0 ? hhea.ascender : 0);
        out_metrics->descent   = (UINT16)(hhea.descender < 0 ? -hhea.descender : hhea.descender);
        out_metrics->lineGap   = hhea.lineGap;
        out_metrics->xHeight   = (UINT16)(head.unitsPerEm / 2u);
        out_metrics->capHeight = (UINT16)((head.unitsPerEm * 7u) / 10u);
        out_metrics->strikethroughPosition  = (INT16)(out_metrics->xHeight / 2u);
        out_metrics->strikethroughThickness = (UINT16)(head.unitsPerEm / 20u);
    }

    UINT32 post_off = 0, post_len = 0;
    if (DWrite_FindSfntTable(data, size, SFNT_TAG_POST, &post_off, &post_len, NULL) == S_OK && post_len >= 12u) {
        out_metrics->underlinePosition  = dw_read_be16s(data + post_off + 8);
        UINT16 ut = dw_read_be16(data + post_off + 10);
        out_metrics->underlineThickness = (ut > 0) ? ut : (UINT16)(head.unitsPerEm / 20u);
    } else {
        out_metrics->underlinePosition  = (INT16)(-((INT32)head.unitsPerEm / 10));
        out_metrics->underlineThickness = (UINT16)(head.unitsPerEm / 20u);
    }
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_GetHmtxAdvance(
    const BYTE *data,
    UINT32 size,
    UINT16 glyph_index,
    UINT16 *out_advance,
    INT16 *out_lsb
) {
    DWRITE_SFNT_HHEA_INFO hhea;
    HRESULT hr = DWrite_ParseHheaTable(data, size, &hhea);
    if (hr < 0 || hhea.numberOfHMetrics == 0u) {
        return DWRITE_E_FILEFORMAT;
    }
    UINT32 num_glyphs = 0;
    hr = DWrite_ParseMaxpTable(data, size, NULL, &num_glyphs);
    if (hr < 0 || glyph_index >= num_glyphs) {
        return E_INVALIDARG;
    }
    UINT32 off = 0, len = 0;
    hr = DWrite_FindSfntTable(data, size, SFNT_TAG_HMTX, &off, &len, NULL);
    if (hr < 0) {
        return DWRITE_E_FILEFORMAT;
    }
    UINT32 n_hm = (UINT32)hhea.numberOfHMetrics;
    UINT32 min_len = n_hm * 4u;
    if (len < min_len) {
        return DWRITE_E_FILEFORMAT;
    }
    const BYTE *t = data + off;
    if ((UINT32)glyph_index < n_hm) {
        UINT32 pos = (UINT32)glyph_index * 4u;
        if (out_advance) *out_advance = dw_read_be16(t + pos);
        if (out_lsb) *out_lsb = dw_read_be16s(t + pos + 2u);
    } else {
        UINT32 last_adv_pos = (n_hm - 1u) * 4u;
        UINT32 lsb_idx = (UINT32)glyph_index - n_hm;
        UINT32 lsb_pos = min_len + lsb_idx * 2u;
        if (lsb_pos + 2u > len) {
            return DWRITE_E_FILEFORMAT;
        }
        if (out_advance) *out_advance = dw_read_be16(t + last_adv_pos);
        if (out_lsb) *out_lsb = dw_read_be16s(t + lsb_pos);
    }
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_CmapFormat4Lookup(
    const BYTE *data,
    UINT32 size,
    UINT16 codepoint,
    UINT16 *out_glyph_index
) {
    if (out_glyph_index == NULL) {
        return E_POINTER;
    }
    *out_glyph_index = 0;
    UINT32 off = 0, len = 0;
    HRESULT hr = DWrite_FindSfntTable(data, size, SFNT_TAG_CMAP, &off, &len, NULL);
    if (hr < 0 || len < 4u) {
        return DWRITE_E_FILEFORMAT;
    }
    const BYTE *cmap = data + off;
    UINT16 num_sub = dw_read_be16(cmap + 2);
    if (4u + (UINT32)num_sub * 8u > len) {
        return DWRITE_E_FILEFORMAT;
    }

    UINT32 sub_off = 0;
    int found_sub = 0;
    /* Prefer Windows Unicode BMP (3, 1); fallback to Unicode (0, 3) or (0, 4). */
    for (UINT32 i = 0; i < num_sub; i++) {
        const BYTE *rec = cmap + 4u + i * 8u;
        UINT16 plat = dw_read_be16(rec);
        UINT16 enc  = dw_read_be16(rec + 2);
        UINT32 soff = dw_read_be32(rec + 4);
        if (soff + 16u > len) {
            continue;
        }
        if (dw_read_be16(cmap + soff) != 4u) {
            continue;
        }
        if (plat == 3u && enc == 1u) {
            sub_off = soff;
            found_sub = 1;
            break;
        }
        if (plat == 0u && (enc == 3u || enc == 4u) && !found_sub) {
            sub_off = soff;
            found_sub = 1;
        }
    }
    if (!found_sub) {
        return DWRITE_E_FILEFORMAT;
    }

    const BYTE *sub = cmap + sub_off;
    UINT16 sub_len = dw_read_be16(sub + 2);
    if (sub_len < 16u || sub_off + sub_len > len) {
        return DWRITE_E_FILEFORMAT;
    }
    UINT16 seg_count_x2 = dw_read_be16(sub + 6);
    if (seg_count_x2 == 0u || (seg_count_x2 & 1u) != 0u) {
        return DWRITE_E_FILEFORMAT;
    }
    UINT32 seg_count = (UINT32)seg_count_x2 >> 1;
    UINT32 end_codes_off     = 14u;
    UINT32 start_codes_off   = end_codes_off + seg_count_x2 + 2u;
    UINT32 id_delta_off      = start_codes_off + seg_count_x2;
    UINT32 id_range_off_base = id_delta_off + seg_count_x2;
    if (id_range_off_base + seg_count_x2 > sub_len) {
        return DWRITE_E_FILEFORMAT;
    }

    for (UINT32 i = 0; i < seg_count; i++) {
        UINT16 end_code = dw_read_be16(sub + end_codes_off + i * 2u);
        if (codepoint <= end_code) {
            UINT16 start_code = dw_read_be16(sub + start_codes_off + i * 2u);
            if (codepoint < start_code) {
                return S_OK; /* glyph 0 (.notdef) */
            }
            INT16  id_delta = dw_read_be16s(sub + id_delta_off + i * 2u);
            UINT32 roff_pos = id_range_off_base + i * 2u;
            UINT16 roff     = dw_read_be16(sub + roff_pos);
            if (roff == 0u) {
                *out_glyph_index = (UINT16)((INT32)codepoint + (INT32)id_delta);
                return S_OK;
            }
            UINT32 glyph_pos = roff_pos + (UINT32)roff + ((UINT32)(codepoint - start_code) * 2u);
            if (glyph_pos + 2u > sub_len) {
                return DWRITE_E_FILEFORMAT;
            }
            UINT16 gid = dw_read_be16(sub + glyph_pos);
            if (gid != 0u) {
                gid = (UINT16)((INT32)gid + (INT32)id_delta);
            }
            *out_glyph_index = gid;
            return S_OK;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_ParseKernPair(
    const BYTE *data,
    UINT32 size,
    UINT16 left_glyph,
    UINT16 right_glyph,
    INT16 *out_adjust
) {
    if (out_adjust == NULL) {
        return E_POINTER;
    }
    *out_adjust = 0;
    UINT32 off = 0, len = 0;
    HRESULT hr = DWrite_FindSfntTable(data, size, SFNT_TAG_KERN, &off, &len, NULL);
    if (hr < 0 || len < 4u) {
        return S_FALSE;
    }
    const BYTE *kern = data + off;
    UINT16 n_tables = dw_read_be16(kern + 2);
    UINT32 pos = 4u;
    UINT32 target_key = ((UINT32)left_glyph << 16) | (UINT32)right_glyph;
    for (UINT32 t = 0; t < n_tables; t++) {
        if (pos + 6u > len) {
            break;
        }
        UINT16 sub_len  = dw_read_be16(kern + pos + 2);
        UINT16 coverage = dw_read_be16(kern + pos + 4);
        BYTE   format   = (BYTE)(coverage >> 8);
        BYTE   horiz    = (BYTE)(coverage & 1u);
        if (sub_len < 6u || pos + sub_len > len) {
            break;
        }
        if (format == 0u && horiz == 1u && sub_len >= 14u) {
            UINT16 n_pairs = dw_read_be16(kern + pos + 6);
            UINT32 pairs_pos = pos + 14u;
            if (pairs_pos + (UINT32)n_pairs * 6u <= pos + sub_len) {
                /* Binary search sorted (left, right) pairs. */
                INT32 lo = 0;
                INT32 hi = (INT32)n_pairs - 1;
                while (lo <= hi) {
                    INT32 mid = lo + ((hi - lo) >> 1);
                    const BYTE *p = kern + pairs_pos + ((UINT32)mid * 6u);
                    UINT32 key = dw_read_be32(p);
                    if (key == target_key) {
                        *out_adjust = dw_read_be16s(p + 4);
                        return S_OK;
                    } else if (key < target_key) {
                        lo = mid + 1;
                    } else {
                        hi = mid - 1;
                    }
                }
            }
        }
        pos += sub_len;
    }
    return S_FALSE;
}

/* ---- Design-unit <-> DIP conversions & font math ---- */

WASM_EXPORT float DWrite_DesignUnitsToDips(
    INT32 design_units,
    UINT16 units_per_em,
    float font_size_dip
) {
    if (units_per_em == 0u) {
        return 0.0f;
    }
    return ((float)design_units * font_size_dip) / (float)units_per_em;
}

WASM_EXPORT INT32 DWrite_DipsToDesignUnits(
    float dips,
    UINT16 units_per_em,
    float font_size_dip
) {
    if (units_per_em == 0u || font_size_dip == 0.0f) {
        return 0;
    }
    float v = (dips * (float)units_per_em) / font_size_dip;
    return (v >= 0.0f) ? (INT32)(v + 0.5f) : (INT32)(v - 0.5f);
}

WASM_EXPORT float DWrite_PointsToDips(float points) {
    return points * (96.0f / 72.0f);
}

WASM_EXPORT float DWrite_DipsToPoints(float dips) {
    return dips * (72.0f / 96.0f);
}

WASM_EXPORT UINT32 DWrite_ClampFontWeight(UINT32 weight) {
    if (weight < DWRITE_FONT_WEIGHT_THIN) return DWRITE_FONT_WEIGHT_THIN;
    if (weight > DWRITE_FONT_WEIGHT_BLACK) return DWRITE_FONT_WEIGHT_BLACK;
    return weight;
}

WASM_EXPORT HRESULT DWrite_ComputeLineHeight(
    const DWRITE_FONT_METRICS *metrics,
    float font_size_dip,
    float *out_height,
    float *out_baseline
) {
    if (metrics == NULL || out_height == NULL || out_baseline == NULL) {
        return E_POINTER;
    }
    if (metrics->designUnitsPerEm == 0u || font_size_dip <= 0.0f) {
        return E_INVALIDARG;
    }
    float scale = font_size_dip / (float)metrics->designUnitsPerEm;
    float asc   = (float)metrics->ascent * scale;
    float desc  = (float)metrics->descent * scale;
    float gap   = (float)metrics->lineGap * scale;
    *out_height   = asc + desc + gap;
    *out_baseline = asc + (gap > 0.0f ? gap * 0.5f : 0.0f);
    return S_OK;
}

/* ---- Script, BiDi, advance, and kerning math (usp10.rs parity) ---- */

WASM_EXPORT BOOL DWrite_IsCombiningMark(UINT32 cp) {
    return (cp >= 0x0300u && cp <= 0x036Fu) ||
           (cp >= 0x0483u && cp <= 0x0489u) ||
           (cp >= 0x0591u && cp <= 0x05BDu) ||
            cp == 0x05BFu || cp == 0x05C1u || cp == 0x05C2u ||
            cp == 0x05C4u || cp == 0x05C5u || cp == 0x05C7u ||
           (cp >= 0x0610u && cp <= 0x061Au) ||
           (cp >= 0x064Bu && cp <= 0x065Fu) ||
            cp == 0x0670u ||
           (cp >= 0x1AB0u && cp <= 0x1AFFu) ||
           (cp >= 0x1DC0u && cp <= 0x1DFFu) ||
           (cp >= 0x20D0u && cp <= 0x20FFu) ||
           (cp >= 0xFE20u && cp <= 0xFE2Fu);
}

WASM_EXPORT UINT32 DWrite_ClassifyScript(UINT32 cp) {
    if (dw_is_whitespace(cp)) {
        return DW_SCRIPT_WHITESPACE;
    }
    if ((cp >= '0' && cp <= '9') ||
        (cp >= 0x0660u && cp <= 0x0669u) ||
        (cp >= 0x06F0u && cp <= 0x06F9u)) {
        return DW_SCRIPT_DIGITS;
    }
    if ((cp >= 0x0041u && cp <= 0x005Au) ||
        (cp >= 0x0061u && cp <= 0x007Au) ||
        (cp >= 0x00C0u && cp <= 0x00D6u) ||
        (cp >= 0x00D8u && cp <= 0x00F6u) ||
        (cp >= 0x00F8u && cp <= 0x024Fu) ||
        (cp >= 0x1E00u && cp <= 0x1EFFu)) {
        return DW_SCRIPT_LATIN;
    }
    if ((cp >= 0x0370u && cp <= 0x03FFu) || (cp >= 0x1F00u && cp <= 0x1FFFu)) {
        return DW_SCRIPT_GREEK;
    }
    if ((cp >= 0x0400u && cp <= 0x052Fu) ||
        (cp >= 0x2DE0u && cp <= 0x2DFFu) ||
        (cp >= 0xA640u && cp <= 0xA69Fu)) {
        return DW_SCRIPT_CYRILLIC;
    }
    if ((cp >= 0x0590u && cp <= 0x05FFu) || (cp >= 0xFB1Du && cp <= 0xFB4Fu)) {
        return DW_SCRIPT_HEBREW;
    }
    if ((cp >= 0x0600u && cp <= 0x06FFu) ||
        (cp >= 0x0750u && cp <= 0x077Fu) ||
        (cp >= 0x08A0u && cp <= 0x08FFu) ||
        (cp >= 0xFB50u && cp <= 0xFDFFu) ||
        (cp >= 0xFE70u && cp <= 0xFEFFu)) {
        return DW_SCRIPT_ARABIC;
    }
    if ((cp >= 0x3000u && cp <= 0x303Fu) ||
        (cp >= 0x3040u && cp <= 0x309Fu) ||
        (cp >= 0x30A0u && cp <= 0x30FFu) ||
        (cp >= 0x3400u && cp <= 0x4DBFu) ||
        (cp >= 0x4E00u && cp <= 0x9FFFu) ||
        (cp >= 0xAC00u && cp <= 0xD7AFu) ||
        (cp >= 0xF900u && cp <= 0xFAFFu) ||
        (cp >= 0xFF00u && cp <= 0xFFEFu)) {
        return DW_SCRIPT_CJK;
    }
    if ((cp >= 0x0021u && cp <= 0x002Fu) ||
        (cp >= 0x003Au && cp <= 0x0040u) ||
        (cp >= 0x005Bu && cp <= 0x0060u) ||
        (cp >= 0x007Bu && cp <= 0x007Eu) ||
        (cp >= 0x2000u && cp <= 0x206Fu) ||
        (cp >= 0x2190u && cp <= 0x23FFu) ||
        (cp >= 0x2500u && cp <= 0x27BFu)) {
        return DW_SCRIPT_PUNCTUATION;
    }
    return DW_SCRIPT_UNDEFINED;
}

WASM_EXPORT INT32 DWrite_GlyphBaseAdvance(UINT16 cp, INT32 font_size_px) {
    INT32 em = (font_size_px < 1) ? 1 : font_size_px;
    INT32 adv = 0;
    if ((cp >= 0x200Bu && cp <= 0x200Fu) || cp == 0xFEFFu) {
        return 1;
    } else if (cp == 0x0020u) {
        adv = (em * 32 + 50) / 100;
    } else if (cp == '!' || cp == '\'' || cp == ',' || cp == '.' ||
               cp == ':' || cp == ';' || cp == 'i' || cp == 'l' || cp == '|') {
        adv = (em * 28 + 50) / 100;
    } else if (cp == 'I' || cp == 'f' || cp == 'j' || cp == 'r' || cp == 't' ||
               cp == '(' || cp == ')' || cp == '[' || cp == ']') {
        adv = (em * 36 + 50) / 100;
    } else if (cp == 'M' || cp == 'W' || cp == 'm' || cp == 'w') {
        adv = (em * 82 + 50) / 100;
    } else if (cp >= 'A' && cp <= 'Z') {
        adv = (em * 66 + 50) / 100;
    } else if ((cp >= '0' && cp <= '9') || (cp >= 'a' && cp <= 'z')) {
        adv = (em * 54 + 50) / 100;
    } else if (cp == 0xFB01u || cp == 0xFB02u) {
        adv = (em * 58 + 50) / 100;
    } else if (cp == 0xFB00u) {
        adv = (em * 64 + 50) / 100;
    } else if (cp == 0xFB03u || cp == 0xFB04u) {
        adv = (em * 86 + 50) / 100;
    } else if ((cp >= 0x3000u && cp <= 0x9FFFu) ||
               (cp >= 0xAC00u && cp <= 0xD7AFu) ||
               (cp >= 0xF900u && cp <= 0xFAFFu) ||
               (cp >= 0xFF00u && cp <= 0xFFEFu)) {
        adv = em;
    } else if (cp >= 0x0590u && cp <= 0x06FFu) {
        adv = (em * 52 + 50) / 100;
    } else {
        adv = (em * 56 + 50) / 100;
    }
    return (adv < 1) ? 1 : adv;
}

WASM_EXPORT INT32 DWrite_KerningPairAdjust(UINT16 left, UINT16 right, INT32 font_size_px) {
    INT32 em = (font_size_px < 1) ? 1 : font_size_px;
    INT32 pct = 0;
    if ((left == 'A' && right == 'V') || (left == 'V' && right == 'A')) pct = -10;
    else if ((left == 'A' && right == 'W') || (left == 'W' && right == 'A')) pct = -8;
    else if ((left == 'A' && right == 'Y') || (left == 'Y' && right == 'A')) pct = -10;
    else if (left == 'T' && (right == 'o' || right == 'a' || right == 'e')) pct = -8;
    else if (left == 'L' && (right == 'T' || right == 'Y' || right == 'V')) pct = -9;
    else if ((left == 'Y' || left == 'V' || left == 'W') && right == 'o') pct = -7;
    else if ((left == 'F' || left == 'P' || left == 'T') && right == '.') pct = -10;
    if (pct == 0) {
        return 0;
    }
    return (em * pct) / 100;
}

static BYTE dw_bidi_class(UINT32 script) {
    /* 0 = L, 1 = R, 2 = En, 3 = Neutral */
    if (script == DW_SCRIPT_LATIN || script == DW_SCRIPT_CYRILLIC ||
        script == DW_SCRIPT_GREEK || script == DW_SCRIPT_CJK) {
        return 0u;
    }
    if (script == DW_SCRIPT_ARABIC || script == DW_SCRIPT_HEBREW) {
        return 1u;
    }
    if (script == DW_SCRIPT_DIGITS) {
        return 2u;
    }
    return 3u;
}

WASM_EXPORT HRESULT DWrite_ComputeBidiLevels(
    const UINT16 *utf16,
    UINT32 utf16_len,
    BYTE base_rtl,
    BYTE *out_levels,
    UINT32 out_cap
) {
    if (utf16 == NULL || out_levels == NULL) {
        return E_POINTER;
    }
    if (utf16_len > out_cap) {
        return E_INVALIDARG;
    }
    if (utf16_len == 0u) {
        return S_OK;
    }
    BYTE classes[DW_MAX_TEXT_LEN];
    UINT32 n = utf16_len;
    if (n > DW_MAX_TEXT_LEN) {
        return E_INVALIDARG;
    }
    UINT32 prev_script = DW_SCRIPT_UNDEFINED;
    for (UINT32 i = 0; i < n; ) {
        UINT32 cp = 0, units = 1;
        dw_decode_utf16(utf16, n, i, &cp, &units);
        UINT32 script = DWrite_ClassifyScript(cp);
        if (i > 0u && DWrite_IsCombiningMark(cp)) {
            script = prev_script;
        }
        BYTE cls = dw_bidi_class(script);
        for (UINT32 u = 0; u < units && i + u < n; u++) {
            classes[i + u] = cls;
        }
        prev_script = script;
        i += units;
    }
    BYTE base_level = base_rtl ? 1u : 0u;
    BYTE last_strong = base_rtl ? 1u : 0u;
    for (UINT32 i = 0; i < n; i++) {
        BYTE c = classes[i];
        if (c == 0u) {
            out_levels[i] = base_rtl ? 2u : 0u;
            last_strong = 0u;
        } else if (c == 1u) {
            out_levels[i] = 1u;
            last_strong = 1u;
        } else if (c == 2u) {
            out_levels[i] = (last_strong == 1u || base_rtl) ? 2u : 0u;
        } else {
            BYTE next_strong = base_rtl ? 1u : 0u;
            for (UINT32 j = i + 1u; j < n; j++) {
                if (classes[j] == 0u || classes[j] == 1u) {
                    next_strong = classes[j];
                    break;
                }
            }
            if (last_strong == next_strong) {
                out_levels[i] = (last_strong == 1u) ? 1u : (base_rtl ? 2u : 0u);
            } else {
                out_levels[i] = base_level;
            }
        }
    }
    return S_OK;
}

/* ---- Factory pool (IDWriteFactory) ---- */

static DwFactorySlot *dw_get_factory(UINT32 handle) {
    if (handle < DW_HANDLE_FACTORY_BASE) return NULL;
    UINT32 idx = handle - DW_HANDLE_FACTORY_BASE;
    if (idx >= DW_MAX_FACTORIES || !g_factories[idx].in_use) return NULL;
    return &g_factories[idx];
}

static DwTextFormatSlot *dw_get_format(UINT32 handle) {
    if (handle < DW_HANDLE_FORMAT_BASE) return NULL;
    UINT32 idx = handle - DW_HANDLE_FORMAT_BASE;
    if (idx >= DW_MAX_FORMATS || !g_formats[idx].in_use) return NULL;
    return &g_formats[idx];
}

static DwTextLayoutSlot *dw_get_layout(UINT32 handle) {
    if (handle < DW_HANDLE_LAYOUT_BASE) return NULL;
    UINT32 idx = handle - DW_HANDLE_LAYOUT_BASE;
    if (idx >= DW_MAX_LAYOUTS || !g_layouts[idx].in_use) return NULL;
    return &g_layouts[idx];
}

WASM_EXPORT HRESULT DWrite_CreateFactory(UINT32 factory_type, UINT32 *out_handle) {
    if (out_handle == NULL) {
        return E_POINTER;
    }
    if (factory_type != DWRITE_FACTORY_TYPE_SHARED &&
        factory_type != DWRITE_FACTORY_TYPE_ISOLATED) {
        return E_INVALIDARG;
    }
    for (UINT32 i = 0; i < DW_MAX_FACTORIES; i++) {
        if (!g_factories[i].in_use) {
            DwFactorySlot *f = &g_factories[i];
            dw_zero(f, sizeof(*f));
            f->in_use = 1;
            f->factory_type = factory_type;
            /* Default families matching rust/crates/vibe-win/src/d2d_dwrite/dwrite.rs */
            dw_add_default_family(f, "Segoe UI");
            dw_add_default_family(f, "Arial");
            dw_add_default_family(f, "Consolas");
            dw_add_default_family(f, "Tahoma");
            dw_add_default_family(f, "Times New Roman");
            dw_add_default_family(f, "MS Shell Dlg");
            *out_handle = DW_HANDLE_FACTORY_BASE + i;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT DWrite_ReleaseFactory(UINT32 handle) {
    DwFactorySlot *f = dw_get_factory(handle);
    if (f == NULL) {
        return E_HANDLE;
    }
    dw_zero(f, sizeof(*f));
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_GetSystemFontFamilyCount(UINT32 factory_handle, UINT32 *out_count) {
    if (out_count == NULL) {
        return E_POINTER;
    }
    DwFactorySlot *f = dw_get_factory(factory_handle);
    if (f == NULL) {
        return E_HANDLE;
    }
    *out_count = f->family_count;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_RegisterFontFamily(
    UINT32 factory_handle,
    const UINT16 *family_w,
    UINT32 family_len
) {
    if (family_w == NULL || family_len == 0u) {
        return E_INVALIDARG;
    }
    DwFactorySlot *f = dw_get_factory(factory_handle);
    if (f == NULL) {
        return E_HANDLE;
    }
    for (UINT32 i = 0; i < f->family_count; i++) {
        if (dw_wstr_eq_ci(f->families[i], f->family_lens[i], family_w, family_len)) {
            return DWRITE_E_ALREADYREGISTERED;
        }
    }
    if (f->family_count >= DW_MAX_FAMILIES) {
        return E_OUTOFMEMORY;
    }
    UINT32 idx = f->family_count;
    f->family_lens[idx] = (UINT16)dw_copy_wstr(f->families[idx], DW_MAX_FAMILY_LEN, family_w, family_len);
    f->has_metrics[idx] = 0;
    f->family_count++;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_FindFontFamily(
    UINT32 factory_handle,
    const UINT16 *family_w,
    UINT32 family_len,
    UINT32 *out_index
) {
    if (family_w == NULL || out_index == NULL) {
        return E_POINTER;
    }
    DwFactorySlot *f = dw_get_factory(factory_handle);
    if (f == NULL) {
        return E_HANDLE;
    }
    for (UINT32 i = 0; i < f->family_count; i++) {
        if (dw_wstr_eq_ci(f->families[i], f->family_lens[i], family_w, family_len)) {
            *out_index = i;
            return S_OK;
        }
    }
    return DWRITE_E_NOFONT;
}

WASM_EXPORT HRESULT DWrite_RegisterSfntFont(
    UINT32 factory_handle,
    const UINT16 *family_w,
    UINT32 family_len,
    const BYTE *sfnt_data,
    UINT32 sfnt_len,
    UINT32 *out_index
) {
    if (family_w == NULL || family_len == 0u || sfnt_data == NULL) {
        return E_INVALIDARG;
    }
    DwFactorySlot *f = dw_get_factory(factory_handle);
    if (f == NULL) {
        return E_HANDLE;
    }
    DWRITE_FONT_METRICS1 fm;
    HRESULT hr = DWrite_ParseFontMetricsFromSfnt(sfnt_data, sfnt_len, &fm);
    if (hr < 0) {
        return hr;
    }
    UINT32 idx = 0;
    if (DWrite_FindFontFamily(factory_handle, family_w, family_len, &idx) != S_OK) {
        if (f->family_count >= DW_MAX_FAMILIES) {
            return E_OUTOFMEMORY;
        }
        idx = f->family_count;
        f->family_lens[idx] = (UINT16)dw_copy_wstr(f->families[idx], DW_MAX_FAMILY_LEN, family_w, family_len);
        f->family_count++;
    }
    f->has_metrics[idx] = 1;
    f->metrics[idx] = fm;
    if (out_index) *out_index = idx;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_GetFactoryFontMetrics(
    UINT32 factory_handle,
    UINT32 index,
    DWRITE_FONT_METRICS1 *out_metrics
) {
    if (out_metrics == NULL) {
        return E_POINTER;
    }
    DwFactorySlot *f = dw_get_factory(factory_handle);
    if (f == NULL) {
        return E_HANDLE;
    }
    if (index >= f->family_count || !f->has_metrics[index]) {
        return DWRITE_E_NOFONT;
    }
    *out_metrics = f->metrics[index];
    return S_OK;
}

/* ---- TextFormat pool (IDWriteTextFormat) ---- */

WASM_EXPORT HRESULT DWrite_CreateTextFormat(
    UINT32 factory_handle,
    const UINT16 *family_w,
    UINT32 family_len,
    UINT32 font_weight,
    UINT32 font_style,
    UINT32 font_stretch,
    float font_size,
    const UINT16 *locale_w,
    UINT32 locale_len,
    UINT32 *out_handle
) {
    if (out_handle == NULL || family_w == NULL || family_len == 0u) {
        return E_INVALIDARG;
    }
    DwFactorySlot *f = dw_get_factory(factory_handle);
    if (f == NULL) {
        return E_HANDLE;
    }
    for (UINT32 i = 0; i < DW_MAX_FORMATS; i++) {
        if (!g_formats[i].in_use) {
            DwTextFormatSlot *fmt = &g_formats[i];
            dw_zero(fmt, sizeof(*fmt));
            fmt->in_use = 1;
            fmt->factory_idx = factory_handle - DW_HANDLE_FACTORY_BASE;
            fmt->family_len = (UINT16)dw_copy_wstr(fmt->family, DW_MAX_FAMILY_LEN, family_w, family_len);
            if (locale_w != NULL && locale_len > 0u) {
                fmt->locale_len = (UINT16)dw_copy_wstr(fmt->locale, DW_MAX_LOCALE_LEN, locale_w, locale_len);
            }
            fmt->font_weight = DWrite_ClampFontWeight(font_weight);
            fmt->font_style = (font_style <= DWRITE_FONT_STYLE_ITALIC) ? font_style : DWRITE_FONT_STYLE_NORMAL;
            fmt->font_stretch = (font_stretch <= DWRITE_FONT_STRETCH_ULTRA_EXPANDED) ? font_stretch : DWRITE_FONT_STRETCH_NORMAL;
            fmt->font_size = (font_size < 1.0f) ? 1.0f : font_size;
            fmt->text_alignment = DWRITE_TEXT_ALIGNMENT_LEADING;
            fmt->paragraph_alignment = DWRITE_PARAGRAPH_ALIGNMENT_NEAR;
            fmt->word_wrapping = DWRITE_WORD_WRAPPING_WRAP;
            fmt->trimming_granularity = DWRITE_TRIMMING_GRANULARITY_NONE;
            fmt->reading_direction = DWRITE_READING_DIRECTION_LEFT_TO_RIGHT;
            fmt->flow_direction = DWRITE_FLOW_DIRECTION_TOP_TO_BOTTOM;
            fmt->line_spacing_method = DWRITE_LINE_SPACING_METHOD_DEFAULT;
            fmt->line_spacing_multiplier = 1.25f;
            fmt->line_spacing = fmt->font_size * 1.25f;
            fmt->baseline = fmt->font_size * 0.85f;
            *out_handle = DW_HANDLE_FORMAT_BASE + i;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT DWrite_ReleaseTextFormat(UINT32 handle) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) {
        return E_HANDLE;
    }
    dw_zero(fmt, sizeof(*fmt));
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatSetTextAlignment(UINT32 handle, UINT32 alignment) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    if (alignment > DWRITE_TEXT_ALIGNMENT_JUSTIFIED) return E_INVALIDARG;
    fmt->text_alignment = alignment;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatSetParagraphAlignment(UINT32 handle, UINT32 alignment) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    if (alignment > DWRITE_PARAGRAPH_ALIGNMENT_CENTER) return E_INVALIDARG;
    fmt->paragraph_alignment = alignment;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatSetWordWrapping(UINT32 handle, UINT32 wrapping) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    if (wrapping > DWRITE_WORD_WRAPPING_CHARACTER) return E_INVALIDARG;
    fmt->word_wrapping = wrapping;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatSetTrimming(
    UINT32 handle,
    UINT32 granularity,
    UINT32 delimiter,
    UINT32 delimiter_count
) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    if (granularity > DWRITE_TRIMMING_GRANULARITY_WORD) return E_INVALIDARG;
    fmt->trimming_granularity = granularity;
    fmt->trimming_delimiter = delimiter;
    fmt->trimming_delimiter_count = delimiter_count;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatSetLineSpacing(
    UINT32 handle,
    UINT32 method,
    float line_spacing,
    float baseline
) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    if (method > DWRITE_LINE_SPACING_METHOD_UNIFORM) return E_INVALIDARG;
    if (method == DWRITE_LINE_SPACING_METHOD_UNIFORM && line_spacing <= 0.0f) return E_INVALIDARG;
    fmt->line_spacing_method = method;
    fmt->line_spacing = line_spacing;
    fmt->baseline = baseline;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatSetReadingDirection(UINT32 handle, UINT32 direction) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    if (direction > DWRITE_READING_DIRECTION_BOTTOM_TO_TOP) return E_INVALIDARG;
    fmt->reading_direction = direction;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatSetFlowDirection(UINT32 handle, UINT32 direction) {
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    if (direction > DWRITE_FLOW_DIRECTION_RIGHT_TO_LEFT) return E_INVALIDARG;
    fmt->flow_direction = direction;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextFormatGetFontSize(UINT32 handle, float *out_size) {
    if (out_size == NULL) return E_POINTER;
    DwTextFormatSlot *fmt = dw_get_format(handle);
    if (fmt == NULL) return E_HANDLE;
    *out_size = fmt->font_size;
    return S_OK;
}

/* ---- TextLayout pool & word-wrap layout engine (IDWriteTextLayout) ---- */

static void dw_resolve_style(
    const DwTextLayoutSlot *lay,
    UINT32 pos,
    UINT32 *out_weight,
    UINT32 *out_style,
    float  *out_size,
    BYTE   *out_underline,
    BYTE   *out_strikethrough
) {
    UINT32 w = lay->font_weight;
    UINT32 st = lay->font_style;
    float  sz = lay->font_size;
    BYTE   ul = 0;
    BYTE   so = 0;
    for (UINT32 i = 0; i < lay->span_count; i++) {
        const DwStyleSpan *sp = &lay->spans[i];
        UINT32 end = sp->start_pos + sp->length;
        if (pos >= sp->start_pos && pos < end) {
            if (sp->has_weight)        w  = sp->font_weight;
            if (sp->has_style)         st = sp->font_style;
            if (sp->has_size)          sz = sp->font_size;
            if (sp->has_underline)     ul = sp->underline;
            if (sp->has_strikethrough) so = sp->strikethrough;
        }
    }
    if (out_weight)        *out_weight = w;
    if (out_style)         *out_style = st;
    if (out_size)          *out_size = sz;
    if (out_underline)     *out_underline = ul;
    if (out_strikethrough) *out_strikethrough = so;
}

static float dw_char_advance(const DwTextLayoutSlot *lay, UINT32 cp, UINT32 weight, float font_size) {
    if (cp == '\n' || cp == '\r') {
        return 0.0f;
    }
    INT32 px = (INT32)dw_round_pos(font_size);
    if (px < 1) px = 1;
    UINT16 bmp = (cp <= 0xFFFFu) ? (UINT16)cp : 0x004Du;
    float base = (float)DWrite_GlyphBaseAdvance(bmp, px);
    if (weight >= DWRITE_FONT_WEIGHT_BOLD) {
        base *= 1.06f;
    }
    (void)lay;
    return (base < 1.0f) ? 1.0f : base;
}

static void dw_line_heights(const DwTextLayoutSlot *lay, float max_font_size, float *out_h, float *out_base) {
    if (lay->line_spacing_method == DWRITE_LINE_SPACING_METHOD_UNIFORM && lay->line_spacing > 0.0f) {
        *out_h = lay->line_spacing;
        *out_base = lay->baseline;
    } else {
        *out_h = max_font_size * lay->line_spacing_multiplier;
        *out_base = max_font_size * 0.85f;
    }
}

static void dw_build_line(
    DwTextLayoutSlot *lay,
    UINT32 start,
    UINT32 end,
    UINT32 newline_len
) {
    if (lay->line_count >= DW_MAX_LINES) {
        return;
    }
    DwLayoutLine *line = &lay->lines[lay->line_count];
    dw_zero(line, sizeof(*line));
    line->start_position = start;
    line->newline_length = newline_len;
    line->length = (end - start) + newline_len;
    line->glyph_start = lay->glyph_count;

    float x = 0.0f;
    float max_sz = lay->font_size;
    UINT32 glyphs_added = 0;

    for (UINT32 pos = start; pos < end; ) {
        UINT32 cp = 0, units = 1;
        dw_decode_utf16(lay->text, end, pos, &cp, &units);
        UINT32 w = 0, st = 0;
        float sz = lay->font_size;
        dw_resolve_style(lay, pos, &w, &st, &sz, NULL, NULL);
        if (sz > max_sz) max_sz = sz;
        float adv = dw_char_advance(lay, cp, w, sz);
        if (lay->glyph_count < DW_MAX_GLYPHS_TOTAL) {
            DwGlyphCell *g = &lay->glyphs[lay->glyph_count++];
            g->text_position = pos;
            g->codepoint = cp;
            g->x = x;
            g->advance = adv;
            g->bidi_level = (pos < DW_MAX_TEXT_LEN) ? lay->bidi_levels[pos] : 0u;
            g->is_ellipsis = 0;
            g->is_whitespace = (BYTE)dw_is_whitespace(cp);
            g->pad = 0;
            glyphs_added++;
        }
        x += adv;
        pos += units;
    }

    /* Ellipsis trimming when configured and line exceeds max_width. */
    BYTE is_trimmed = 0;
    if (lay->trimming_granularity != DWRITE_TRIMMING_GRANULARITY_NONE &&
        lay->max_width > 0.0f && x > lay->max_width) {
        is_trimmed = 1;
        UINT32 bw = 0;
        float bsz = lay->font_size;
        dw_resolve_style(lay, start, &bw, NULL, &bsz, NULL, NULL);
        float dot_adv = dw_char_advance(lay, '.', bw, bsz);
        float ell_w = dot_adv * 3.0f;
        float budget = lay->max_width - ell_w;
        if (budget < 0.0f) budget = 0.0f;

        UINT32 keep = 0;
        float acc = 0.0f;
        for (UINT32 i = 0; i < glyphs_added; i++) {
            DwGlyphCell *g = &lay->glyphs[line->glyph_start + i];
            if (acc + g->advance <= budget) {
                acc += g->advance;
                keep = i + 1u;
            } else {
                break;
            }
        }
        if (lay->trimming_granularity == DWRITE_TRIMMING_GRANULARITY_WORD && keep > 0u) {
            while (keep > 0u && keep < glyphs_added &&
                   !lay->glyphs[line->glyph_start + keep - 1u].is_whitespace &&
                   !lay->glyphs[line->glyph_start + keep].is_whitespace) {
                keep--;
            }
            while (keep > 0u && lay->glyphs[line->glyph_start + keep - 1u].is_whitespace) {
                keep--;
            }
        }
        lay->glyph_count = line->glyph_start + keep;
        glyphs_added = keep;
        float ex = (keep > 0u)
            ? (lay->glyphs[line->glyph_start + keep - 1u].x + lay->glyphs[line->glyph_start + keep - 1u].advance)
            : 0.0f;
        UINT32 ell_pos = (keep > 0u)
            ? (lay->glyphs[line->glyph_start + keep - 1u].text_position + 1u)
            : start;
        for (UINT32 k = 0; k < 3u; k++) {
            if (lay->glyph_count < DW_MAX_GLYPHS_TOTAL) {
                DwGlyphCell *g = &lay->glyphs[lay->glyph_count++];
                g->text_position = ell_pos;
                g->codepoint = '.';
                g->x = ex;
                g->advance = dot_adv;
                g->bidi_level = 0;
                g->is_ellipsis = 1;
                g->is_whitespace = 0;
                g->pad = 0;
                glyphs_added++;
            }
            ex += dot_adv;
        }
        x = ex;
    }

    UINT32 trailing_ws = 0;
    if (!is_trimmed) {
        UINT32 idx = glyphs_added;
        while (idx > 0u && lay->glyphs[line->glyph_start + idx - 1u].is_whitespace) {
            trailing_ws++;
            idx--;
        }
    }
    float width_no_ws = x;
    if (trailing_ws > 0u) {
        UINT32 cut = glyphs_added - trailing_ws;
        width_no_ws = (cut > 0u)
            ? (lay->glyphs[line->glyph_start + cut - 1u].x + lay->glyphs[line->glyph_start + cut - 1u].advance)
            : 0.0f;
    }

    float lh = 0.0f, lb = 0.0f;
    dw_line_heights(lay, max_sz, &lh, &lb);
    line->glyph_count = glyphs_added;
    line->trailing_ws_length = trailing_ws;
    line->width = width_no_ws;
    line->width_inc_ws = x;
    line->height = lh;
    line->baseline = lb;
    line->is_trimmed = is_trimmed;
    lay->line_count++;
}

static void dw_layout_paragraph(DwTextLayoutSlot *lay, UINT32 start, UINT32 end, UINT32 newline_len) {
    if (start == end) {
        dw_build_line(lay, start, end, newline_len);
        return;
    }
    BOOL wrap_enabled = (lay->word_wrapping != DWRITE_WORD_WRAPPING_NO_WRAP) && (lay->max_width > 0.0f);
    UINT32 line_start = start;

    while (line_start < end && lay->line_count < DW_MAX_LINES) {
        float cursor_x = 0.0f;
        UINT32 last_soft_break = 0;
        BOOL has_soft_break = FALSE;
        UINT32 pos = line_start;
        BOOL overflowed = FALSE;
        UINT32 prev_cp = 0;

        while (pos < end) {
            UINT32 cp = 0, units = 1;
            dw_decode_utf16(lay->text, end, pos, &cp, &units);
            if (pos > line_start && !DWrite_IsCombiningMark(cp)) {
                UINT32 s_cur = DWrite_ClassifyScript(cp);
                UINT32 s_prev = DWrite_ClassifyScript(prev_cp);
                if (dw_is_whitespace(prev_cp) || prev_cp == '-' ||
                    s_cur == DW_SCRIPT_CJK || s_prev == DW_SCRIPT_CJK) {
                    last_soft_break = pos;
                    has_soft_break = TRUE;
                }
            }
            UINT32 w = 0;
            float sz = lay->font_size;
            dw_resolve_style(lay, pos, &w, NULL, &sz, NULL, NULL);
            float adv = dw_char_advance(lay, cp, w, sz);
            if (wrap_enabled && cursor_x + adv > lay->max_width && pos > line_start) {
                overflowed = TRUE;
                break;
            }
            cursor_x += adv;
            prev_cp = cp;
            pos += units;
        }

        UINT32 actual_end = pos;
        if (overflowed) {
            if (lay->word_wrapping == DWRITE_WORD_WRAPPING_CHARACTER) {
                /* Break before overflowing char. */
            } else if (lay->word_wrapping == DWRITE_WORD_WRAPPING_WHOLE_WORD) {
                if (has_soft_break) {
                    actual_end = last_soft_break;
                } else {
                    while (actual_end < end) {
                        UINT32 cp2 = 0, u2 = 1;
                        dw_decode_utf16(lay->text, end, actual_end, &cp2, &u2);
                        if (dw_is_whitespace(cp2)) {
                            actual_end += u2;
                            break;
                        }
                        actual_end += u2;
                    }
                }
            } else if (lay->word_wrapping == DWRITE_WORD_WRAPPING_WRAP ||
                       lay->word_wrapping == DWRITE_WORD_WRAPPING_EMERGENCY_BREAK) {
                if (has_soft_break) {
                    actual_end = last_soft_break;
                }
            } else {
                actual_end = end;
            }
        }
        if (actual_end <= line_start) {
            UINT32 cp0 = 0, u0 = 1;
            dw_decode_utf16(lay->text, end, line_start, &cp0, &u0);
            actual_end = line_start + u0;
            if (actual_end > end) actual_end = end;
        }
        UINT32 nl = (actual_end == end) ? newline_len : 0u;
        dw_build_line(lay, line_start, actual_end, nl);
        line_start = actual_end;
    }
}

static void dw_ensure_layout(DwTextLayoutSlot *lay) {
    if (!lay->dirty) {
        return;
    }
    lay->dirty = 0;
    lay->line_count = 0;
    lay->glyph_count = 0;

    BYTE base_rtl = (lay->reading_direction == DWRITE_READING_DIRECTION_RIGHT_TO_LEFT) ? 1u : 0u;
    if (lay->text_len > 0u) {
        DWrite_ComputeBidiLevels(lay->text, lay->text_len, base_rtl, lay->bidi_levels, DW_MAX_TEXT_LEN);
    }

    if (lay->text_len == 0u) {
        dw_build_line(lay, 0u, 0u, 0u);
    } else {
        UINT32 para_start = 0;
        while (para_start <= lay->text_len && lay->line_count < DW_MAX_LINES) {
            UINT32 para_end = para_start;
            UINT32 nl_len = 0;
            while (para_end < lay->text_len) {
                if (lay->text[para_end] == '\r') {
                    nl_len = (para_end + 1u < lay->text_len && lay->text[para_end + 1u] == '\n') ? 2u : 1u;
                    break;
                } else if (lay->text[para_end] == '\n') {
                    nl_len = 1u;
                    break;
                }
                para_end++;
            }
            dw_layout_paragraph(lay, para_start, para_end, nl_len);
            if (nl_len == 0u) {
                break;
            }
            para_start = para_end + nl_len;
            if (para_start == lay->text_len) {
                dw_build_line(lay, para_start, para_start, 0u);
                break;
            }
        }
    }

    float y = 0.0f;
    for (UINT32 i = 0; i < lay->line_count; i++) {
        lay->lines[i].top = y;
        y += lay->lines[i].height;
    }

    /* Horizontal alignment */
    if (lay->max_width > 0.0f) {
        for (UINT32 i = 0; i < lay->line_count; i++) {
            DwLayoutLine *line = &lay->lines[i];
            float extra = lay->max_width - line->width;
            if (extra < 0.0f) extra = 0.0f;
            if (lay->text_alignment == DWRITE_TEXT_ALIGNMENT_TRAILING) {
                line->left = extra;
                for (UINT32 j = 0; j < line->glyph_count; j++) {
                    lay->glyphs[line->glyph_start + j].x += extra;
                }
            } else if (lay->text_alignment == DWRITE_TEXT_ALIGNMENT_CENTER) {
                float off = extra * 0.5f;
                line->left = off;
                for (UINT32 j = 0; j < line->glyph_count; j++) {
                    lay->glyphs[line->glyph_start + j].x += off;
                }
            } else if (lay->text_alignment == DWRITE_TEXT_ALIGNMENT_JUSTIFIED) {
                BOOL is_last = (i + 1u == lay->line_count) || (line->newline_length > 0u);
                if (!is_last && extra > 0.0f) {
                    UINT32 spaces = 0;
                    for (UINT32 j = 0; j < line->glyph_count; j++) {
                        if (lay->glyphs[line->glyph_start + j].is_whitespace) spaces++;
                    }
                    if (spaces > 0u) {
                        float add = extra / (float)spaces;
                        float shift = 0.0f;
                        for (UINT32 j = 0; j < line->glyph_count; j++) {
                            DwGlyphCell *g = &lay->glyphs[line->glyph_start + j];
                            g->x += shift;
                            if (g->is_whitespace) {
                                g->advance += add;
                                shift += add;
                            }
                        }
                        line->width += extra;
                        line->width_inc_ws += extra;
                    }
                }
            }
        }
    }

    /* Paragraph alignment */
    if (lay->max_height > 0.0f && lay->line_count > 0u) {
        float extra = lay->max_height - y;
        if (extra > 0.0f) {
            float shift = 0.0f;
            if (lay->paragraph_alignment == DWRITE_PARAGRAPH_ALIGNMENT_CENTER) {
                shift = extra * 0.5f;
            } else if (lay->paragraph_alignment == DWRITE_PARAGRAPH_ALIGNMENT_FAR) {
                shift = extra;
            }
            if (shift > 0.0f) {
                for (UINT32 i = 0; i < lay->line_count; i++) {
                    lay->lines[i].top += shift;
                }
            }
        }
    }
}

WASM_EXPORT HRESULT DWrite_CreateTextLayout(
    UINT32 factory_handle,
    const UINT16 *utf16,
    UINT32 utf16_len,
    UINT32 format_handle,
    float max_width,
    float max_height,
    UINT32 *out_handle
) {
    if (out_handle == NULL || (utf16 == NULL && utf16_len > 0u)) {
        return E_INVALIDARG;
    }
    DwFactorySlot *f = dw_get_factory(factory_handle);
    if (f == NULL) return E_HANDLE;
    DwTextFormatSlot *fmt = dw_get_format(format_handle);
    if (fmt == NULL) return E_HANDLE;
    if (utf16_len >= DW_MAX_TEXT_LEN) {
        return E_INVALIDARG;
    }
    for (UINT32 i = 0; i < DW_MAX_LAYOUTS; i++) {
        if (!g_layouts[i].in_use) {
            DwTextLayoutSlot *lay = &g_layouts[i];
            dw_zero(lay, sizeof(*lay));
            lay->in_use = 1;
            lay->dirty = 1;
            lay->factory_idx = factory_handle - DW_HANDLE_FACTORY_BASE;
            for (UINT32 j = 0; j < utf16_len; j++) {
                lay->text[j] = utf16[j];
            }
            lay->text[utf16_len] = 0;
            lay->text_len = utf16_len;
            lay->font_weight = fmt->font_weight;
            lay->font_style = fmt->font_style;
            lay->font_stretch = fmt->font_stretch;
            lay->font_size = fmt->font_size;
            lay->text_alignment = fmt->text_alignment;
            lay->paragraph_alignment = fmt->paragraph_alignment;
            lay->word_wrapping = fmt->word_wrapping;
            lay->trimming_granularity = fmt->trimming_granularity;
            lay->trimming_delimiter = fmt->trimming_delimiter;
            lay->trimming_delimiter_count = fmt->trimming_delimiter_count;
            lay->reading_direction = fmt->reading_direction;
            lay->flow_direction = fmt->flow_direction;
            lay->line_spacing_method = fmt->line_spacing_method;
            lay->line_spacing = fmt->line_spacing;
            lay->baseline = fmt->baseline;
            lay->line_spacing_multiplier = fmt->line_spacing_multiplier;
            lay->max_width = (max_width < 0.0f) ? 0.0f : max_width;
            lay->max_height = (max_height < 0.0f) ? 0.0f : max_height;
            dw_ensure_layout(lay);
            *out_handle = DW_HANDLE_LAYOUT_BASE + i;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT DWrite_ReleaseTextLayout(UINT32 handle) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    dw_zero(lay, sizeof(*lay));
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetMaxWidth(UINT32 handle, float max_width) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    lay->max_width = (max_width < 0.0f) ? 0.0f : max_width;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetMaxHeight(UINT32 handle, float max_height) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    lay->max_height = (max_height < 0.0f) ? 0.0f : max_height;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetTextAlignment(UINT32 handle, UINT32 alignment) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    if (alignment > DWRITE_TEXT_ALIGNMENT_JUSTIFIED) return E_INVALIDARG;
    lay->text_alignment = alignment;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetWordWrapping(UINT32 handle, UINT32 wrapping) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    if (wrapping > DWRITE_WORD_WRAPPING_CHARACTER) return E_INVALIDARG;
    lay->word_wrapping = wrapping;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetTrimming(
    UINT32 handle,
    UINT32 granularity,
    UINT32 delimiter,
    UINT32 delimiter_count
) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    if (granularity > DWRITE_TRIMMING_GRANULARITY_WORD) return E_INVALIDARG;
    lay->trimming_granularity = granularity;
    lay->trimming_delimiter = delimiter;
    lay->trimming_delimiter_count = delimiter_count;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetFontWeight(
    UINT32 handle,
    UINT32 weight,
    UINT32 start_pos,
    UINT32 length
) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    if (lay->span_count >= DW_MAX_SPANS) return E_OUTOFMEMORY;
    DwStyleSpan *sp = &lay->spans[lay->span_count++];
    dw_zero(sp, sizeof(*sp));
    sp->start_pos = start_pos;
    sp->length = length;
    sp->has_weight = 1;
    sp->font_weight = DWrite_ClampFontWeight(weight);
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetFontSize(
    UINT32 handle,
    float size,
    UINT32 start_pos,
    UINT32 length
) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    if (lay->span_count >= DW_MAX_SPANS) return E_OUTOFMEMORY;
    DwStyleSpan *sp = &lay->spans[lay->span_count++];
    dw_zero(sp, sizeof(*sp));
    sp->start_pos = start_pos;
    sp->length = length;
    sp->has_size = 1;
    sp->font_size = (size < 1.0f) ? 1.0f : size;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetUnderline(
    UINT32 handle,
    BYTE has_underline,
    UINT32 start_pos,
    UINT32 length
) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    if (lay->span_count >= DW_MAX_SPANS) return E_OUTOFMEMORY;
    DwStyleSpan *sp = &lay->spans[lay->span_count++];
    dw_zero(sp, sizeof(*sp));
    sp->start_pos = start_pos;
    sp->length = length;
    sp->has_underline = 1;
    sp->underline = has_underline ? 1u : 0u;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutSetStrikethrough(
    UINT32 handle,
    BYTE has_strikethrough,
    UINT32 start_pos,
    UINT32 length
) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    if (lay->span_count >= DW_MAX_SPANS) return E_OUTOFMEMORY;
    DwStyleSpan *sp = &lay->spans[lay->span_count++];
    dw_zero(sp, sizeof(*sp));
    sp->start_pos = start_pos;
    sp->length = length;
    sp->has_strikethrough = 1;
    sp->strikethrough = has_strikethrough ? 1u : 0u;
    lay->dirty = 1;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutGetMetrics(
    UINT32 handle,
    DWRITE_TEXT_METRICS *out_metrics
) {
    if (out_metrics == NULL) return E_POINTER;
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    dw_ensure_layout(lay);

    float min_left = 0.0f;
    float max_w = 0.0f;
    float max_ws = 0.0f;
    float total_h = 0.0f;
    UINT32 max_bidi = 0;

    for (UINT32 i = 0; i < lay->line_count; i++) {
        const DwLayoutLine *l = &lay->lines[i];
        if (i == 0u || l->left < min_left) min_left = l->left;
        if (l->width > max_w) max_w = l->width;
        if (l->width_inc_ws > max_ws) max_ws = l->width_inc_ws;
        total_h += l->height;
        for (UINT32 j = 0; j < l->glyph_count; j++) {
            UINT32 b = (UINT32)lay->glyphs[l->glyph_start + j].bidi_level;
            if (b > max_bidi) max_bidi = b;
        }
    }

    out_metrics->left = min_left;
    out_metrics->top = (lay->line_count > 0u) ? lay->lines[0].top : 0.0f;
    out_metrics->width = max_w;
    out_metrics->widthIncludingTrailingWhitespace = max_ws;
    out_metrics->height = total_h;
    out_metrics->layoutWidth = lay->max_width;
    out_metrics->layoutHeight = lay->max_height;
    out_metrics->maxBidiReorderingDepth = max_bidi + 1u;
    out_metrics->lineCount = lay->line_count;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutGetLineMetrics(
    UINT32 handle,
    DWRITE_LINE_METRICS *out_lines,
    UINT32 max_line_count,
    UINT32 *out_actual_line_count
) {
    if (out_actual_line_count == NULL) return E_POINTER;
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    dw_ensure_layout(lay);
    *out_actual_line_count = lay->line_count;
    if (out_lines != NULL) {
        UINT32 copy = (lay->line_count < max_line_count) ? lay->line_count : max_line_count;
        for (UINT32 i = 0; i < copy; i++) {
            const DwLayoutLine *l = &lay->lines[i];
            out_lines[i].length = l->length;
            out_lines[i].trailingWhitespaceLength = l->trailing_ws_length;
            out_lines[i].newlineLength = l->newline_length;
            out_lines[i].height = l->height;
            out_lines[i].baseline = l->baseline;
            out_lines[i].isTrimmed = l->is_trimmed ? TRUE : FALSE;
        }
    }
    return (max_line_count < lay->line_count) ? ((HRESULT)0x8007007A) : S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutHitTestPoint(
    UINT32 handle,
    float point_x,
    float point_y,
    BYTE *out_is_trailing_hit,
    BYTE *out_is_inside,
    DWRITE_HIT_TEST_METRICS *out_metrics
) {
    if (out_is_trailing_hit == NULL || out_is_inside == NULL || out_metrics == NULL) {
        return E_POINTER;
    }
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    dw_ensure_layout(lay);

    if (lay->line_count == 0u) {
        dw_zero(out_metrics, sizeof(*out_metrics));
        *out_is_trailing_hit = 0;
        *out_is_inside = 0;
        return S_OK;
    }

    UINT32 line_idx = lay->line_count - 1u;
    if (point_y < lay->lines[0].top) {
        line_idx = 0u;
    } else {
        for (UINT32 i = 0; i < lay->line_count; i++) {
            if (point_y >= lay->lines[i].top && point_y < lay->lines[i].top + lay->lines[i].height) {
                line_idx = i;
                break;
            }
        }
    }
    const DwLayoutLine *line = &lay->lines[line_idx];
    BOOL y_inside = (point_y >= line->top && point_y < line->top + line->height);

    if (line->glyph_count == 0u) {
        *out_is_trailing_hit = 0;
        *out_is_inside = 0;
        out_metrics->textPosition = line->start_position;
        out_metrics->length = 0u;
        out_metrics->left = line->left;
        out_metrics->top = line->top;
        out_metrics->width = 0.0f;
        out_metrics->height = line->height;
        out_metrics->bidiLevel = 0u;
        out_metrics->isText = FALSE;
        out_metrics->isTrimmed = line->is_trimmed ? TRUE : FALSE;
        return S_OK;
    }

    const DwGlyphCell *first = &lay->glyphs[line->glyph_start];
    const DwGlyphCell *last  = &lay->glyphs[line->glyph_start + line->glyph_count - 1u];

    if (point_x < first->x) {
        *out_is_trailing_hit = 0;
        *out_is_inside = 0;
        out_metrics->textPosition = first->text_position;
        out_metrics->length = 1u;
        out_metrics->left = first->x;
        out_metrics->top = line->top;
        out_metrics->width = first->advance;
        out_metrics->height = line->height;
        out_metrics->bidiLevel = first->bidi_level;
        out_metrics->isText = TRUE;
        out_metrics->isTrimmed = line->is_trimmed ? TRUE : FALSE;
        return S_OK;
    }
    if (point_x >= last->x + last->advance) {
        *out_is_trailing_hit = 1;
        *out_is_inside = 0;
        out_metrics->textPosition = last->text_position;
        out_metrics->length = 1u;
        out_metrics->left = last->x;
        out_metrics->top = line->top;
        out_metrics->width = last->advance;
        out_metrics->height = line->height;
        out_metrics->bidiLevel = last->bidi_level;
        out_metrics->isText = TRUE;
        out_metrics->isTrimmed = line->is_trimmed ? TRUE : FALSE;
        return S_OK;
    }

    for (UINT32 j = 0; j < line->glyph_count; j++) {
        const DwGlyphCell *g = &lay->glyphs[line->glyph_start + j];
        if (point_x >= g->x && point_x < g->x + g->advance) {
            *out_is_trailing_hit = ((point_x - g->x) >= g->advance * 0.5f) ? 1u : 0u;
            *out_is_inside = y_inside ? 1u : 0u;
            out_metrics->textPosition = g->text_position;
            out_metrics->length = 1u;
            out_metrics->left = g->x;
            out_metrics->top = line->top;
            out_metrics->width = g->advance;
            out_metrics->height = line->height;
            out_metrics->bidiLevel = g->bidi_level;
            out_metrics->isText = TRUE;
            out_metrics->isTrimmed = line->is_trimmed ? TRUE : FALSE;
            return S_OK;
        }
    }

    *out_is_trailing_hit = 1;
    *out_is_inside = y_inside ? 1u : 0u;
    out_metrics->textPosition = last->text_position;
    out_metrics->length = 1u;
    out_metrics->left = last->x;
    out_metrics->top = line->top;
    out_metrics->width = last->advance;
    out_metrics->height = line->height;
    out_metrics->bidiLevel = last->bidi_level;
    out_metrics->isText = TRUE;
    out_metrics->isTrimmed = line->is_trimmed ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutHitTestTextPosition(
    UINT32 handle,
    UINT32 text_position,
    BYTE is_trailing_hit,
    float *out_point_x,
    float *out_point_y,
    DWRITE_HIT_TEST_METRICS *out_metrics
) {
    if (out_point_x == NULL || out_point_y == NULL || out_metrics == NULL) {
        return E_POINTER;
    }
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    dw_ensure_layout(lay);

    for (UINT32 i = 0; i < lay->line_count; i++) {
        const DwLayoutLine *line = &lay->lines[i];
        for (UINT32 j = 0; j < line->glyph_count; j++) {
            const DwGlyphCell *g = &lay->glyphs[line->glyph_start + j];
            if (g->text_position == text_position && !g->is_ellipsis) {
                *out_point_x = is_trailing_hit ? (g->x + g->advance) : g->x;
                *out_point_y = line->top;
                out_metrics->textPosition = g->text_position;
                out_metrics->length = 1u;
                out_metrics->left = g->x;
                out_metrics->top = line->top;
                out_metrics->width = g->advance;
                out_metrics->height = line->height;
                out_metrics->bidiLevel = g->bidi_level;
                out_metrics->isText = TRUE;
                out_metrics->isTrimmed = line->is_trimmed ? TRUE : FALSE;
                return S_OK;
            }
        }
    }

    const DwLayoutLine *last_line = &lay->lines[lay->line_count - 1u];
    float x = last_line->left;
    if (last_line->glyph_count > 0u) {
        const DwGlyphCell *lg = &lay->glyphs[last_line->glyph_start + last_line->glyph_count - 1u];
        x = lg->x + lg->advance;
    }
    *out_point_x = x;
    *out_point_y = last_line->top;
    out_metrics->textPosition = lay->text_len;
    out_metrics->length = 0u;
    out_metrics->left = x;
    out_metrics->top = last_line->top;
    out_metrics->width = 0.0f;
    out_metrics->height = last_line->height;
    out_metrics->bidiLevel = 0u;
    out_metrics->isText = FALSE;
    out_metrics->isTrimmed = last_line->is_trimmed ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutGetStyleAt(
    UINT32 handle,
    UINT32 text_position,
    UINT32 *out_weight,
    UINT32 *out_style,
    float  *out_size,
    BYTE   *out_underline,
    BYTE   *out_strikethrough
) {
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    dw_resolve_style(lay, text_position, out_weight, out_style, out_size, out_underline, out_strikethrough);
    return S_OK;
}

WASM_EXPORT HRESULT DWrite_TextLayoutGetBidiLevelAt(
    UINT32 handle,
    UINT32 text_position,
    BYTE *out_level
) {
    if (out_level == NULL) return E_POINTER;
    DwTextLayoutSlot *lay = dw_get_layout(handle);
    if (lay == NULL) return E_HANDLE;
    dw_ensure_layout(lay);
    if (text_position >= lay->text_len) return E_INVALIDARG;
    *out_level = lay->bidi_levels[text_position];
    return S_OK;
}
