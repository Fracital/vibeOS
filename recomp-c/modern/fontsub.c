/*
 * Modern Windows fontsub.dll core (OpenType/TrueType SFNT table directory
 * builder, checksum and head.checkSumAdjustment recompute, short/long loca
 * offset table math, glyph-set retention bitmap and composite closure) ported
 * to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - OpenType Specification 1.8 / TrueType Reference Manual:
 *       * SFNT 12-byte Offset Table (big-endian):
 *           sfntVersion (u32), numTables (u16), searchRange (u16),
 *           entrySelector (u16), rangeShift (u16).
 *       * SFNT 16-byte Table Record (big-endian):
 *           tableTag (u32), checkSum (u32), offset (u32), length (u32).
 *           Records sorted in ascending unsigned 32-bit tableTag order.
 *       * Table checksum: sum of big-endian u32 words, zero-padded to 4 bytes.
 *       * head.checkSumAdjustment at head.offset + 8:
 *           0xB1B0AFBA - wholeFontChecksum (computed with adj field zeroed).
 *       * loca table: short format (u16 * 2, indexToLocFormat == 0) and
 *           long format (u32, indexToLocFormat == 1), numGlyphs + 1 entries.
 *       * glyf composite glyph header (numberOfContours < 0) and component
 *           flags (ARG_1_AND_2_ARE_WORDS, WE_HAVE_A_SCALE, MORE_COMPONENTS,
 *           WE_HAVE_AN_X_AND_Y_SCALE, WE_HAVE_A_TWO_BY_TWO).
 *   - Windows SDK fontsub.h:
 *       * Error codes (NO_ERROR, ERR_MEM, ERR_INVALID_FORMAT, etc.)
 *       * Subset flag constants (TTFCFP_FLAGS_*, TTFCFP_SUBSET_*).
 *
 * Notes on standalone behavior:
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 *   - All reads and writes are unaligned big-endian and strictly bounds-checked.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT32;

/* ---- Windows SDK fontsub.h status / error codes ---- */

#define FONTSUB_NO_ERROR            0
#define FONTSUB_ERR_GENERIC         1000
#define FONTSUB_ERR_MEM             1005
#define FONTSUB_ERR_FORMAT          1010
#define FONTSUB_ERR_BOUNDS          1011
#define FONTSUB_ERR_NOT_FOUND       1012
#define FONTSUB_ERR_OVERFLOW        1013
#define FONTSUB_ERR_ALIGNMENT       1014
#define FONTSUB_ERR_INVALID_ARG     1015
#define FONTSUB_ERR_TABLE_LIMIT     1016

/* ---- Windows SDK fontsub.h flags ---- */

#define TTFCFP_SUBSET               0x0000u
#define TTFCFP_SUBSET1              0x0001u
#define TTFCFP_DELTA                0x0002u

#define TTFCFP_FLAGS_SUBSET         0x0001u
#define TTFCFP_FLAGS_COMPRESS       0x0002u
#define TTFCFP_FLAGS_TTC            0x0004u
#define TTFCFP_FLAGS_GLYPHLIST      0x0008u

/* ---- OpenType 1.8 / TrueType SFNT constants ---- */

#define SFNT_VERSION_TRUETYPE       0x00010000u
#define SFNT_VERSION_OTTO           0x4F54544Fu /* 'OTTO' */
#define SFNT_VERSION_APPLE_TRUE     0x74727565u /* 'true' */
#define SFNT_VERSION_TTC            0x74746366u /* 'ttcf' */

#define SFNT_TAG_HEAD               0x68656164u /* 'head' */
#define SFNT_TAG_MAXP               0x6D617870u /* 'maxp' */
#define SFNT_TAG_LOCA               0x6C6F6361u /* 'loca' */
#define SFNT_TAG_GLYF               0x676C7966u /* 'glyf' */
#define SFNT_TAG_CMAP               0x636D6170u /* 'cmap' */
#define SFNT_TAG_HHEA               0x68686561u /* 'hhea' */
#define SFNT_TAG_HMTX               0x686D7478u /* 'hmtx' */
#define SFNT_TAG_NAME               0x6E616D65u /* 'name' */
#define SFNT_TAG_POST               0x706F7374u /* 'post' */
#define SFNT_TAG_OS2                0x4F532F32u /* 'OS/2' */

#define SFNT_OFFSET_TABLE_SIZE      12u
#define SFNT_TABLE_RECORD_SIZE      16u
#define SFNT_HEAD_ADJ_OFFSET        8u
#define SFNT_HEAD_MIN_SIZE          54u
#define SFNT_HEAD_INDEX_LOC_OFFSET  50u
#define SFNT_CHECKSUM_MAGIC         0xB1B0AFBAu

#define LOCA_SHORT_MAX_OFFSET       0x0001FFFEu

/* OpenType glyf composite component flags */
#define GLYF_ARG_1_AND_2_ARE_WORDS      0x0001u
#define GLYF_WE_HAVE_A_SCALE            0x0008u
#define GLYF_MORE_COMPONENTS            0x0020u
#define GLYF_WE_HAVE_AN_X_AND_Y_SCALE   0x0040u
#define GLYF_WE_HAVE_A_TWO_BY_TWO       0x0080u

/* Static pool limits */
#define FS_MAX_TABLES               64u
#define FS_MAX_GLYPHS               65536u
#define FS_GLYPH_BITMAP_WORDS       (FS_MAX_GLYPHS / 32u)
#define FS_GLYPH_BITMAP_BYTES       (FS_MAX_GLYPHS / 8u)
#define FS_SCRATCH_SIZE             32768u

/* ---- Static pools ---- */

typedef struct {
    DWORD tag;
    DWORD checksum;
    DWORD offset;
    DWORD length;
} FsTableRecord;

static DWORD g_sfnt_version = SFNT_VERSION_TRUETYPE;
static DWORD g_table_count = 0u;
static FsTableRecord g_tables[FS_MAX_TABLES];

static DWORD g_glyph_bitmap[FS_GLYPH_BITMAP_WORDS];
static WORD  g_work_queue[FS_MAX_GLYPHS];
static BYTE  g_scratch[FS_SCRATCH_SIZE];

/* ---- Internal helpers ---- */

INTERNAL void fs_zero_bytes(BYTE *dst, DWORD count) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void fs_copy_bytes(BYTE *dst, const BYTE *src, DWORD count) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

INTERNAL DWORD fs_align4(DWORD v) {
    return (v + 3u) & ~3u;
}

INTERNAL WORD fs_u16_be(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD fs_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void fs_put_u16_be(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void fs_put_u32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void fs_sort_tables(void) {
    DWORD i;
    DWORD j;
    FsTableRecord key;
    if (g_table_count < 2u) {
        return;
    }
    for (i = 1u; i < g_table_count; i++) {
        key = g_tables[i];
        j = i;
        while (j > 0u && g_tables[j - 1u].tag > key.tag) {
            g_tables[j] = g_tables[j - 1u];
            j--;
        }
        g_tables[j] = key;
    }
}

INTERNAL INT32 fs_bsearch_pool(DWORD tag) {
    DWORD lo = 0u;
    DWORD hi = g_table_count;
    while (lo < hi) {
        DWORD mid = lo + ((hi - lo) >> 1);
        DWORD cur = g_tables[mid].tag;
        if (cur == tag) {
            return (INT32)mid;
        }
        if (cur < tag) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }
    return -1;
}

/* ---- Exported scratch / pool accessors ---- */

WASM_EXPORT BYTE *fs_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD fs_get_scratch_size(void) {
    return FS_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *fs_get_bitmap_ptr(void) {
    return (BYTE *)g_glyph_bitmap;
}

WASM_EXPORT DWORD fs_get_bitmap_size(void) {
    return FS_GLYPH_BITMAP_BYTES;
}

/* ---- Exported tag and big-endian helpers ---- */

WASM_EXPORT DWORD fs_make_tag(BYTE c0, BYTE c1, BYTE c2, BYTE c3) {
    return ((DWORD)c0 << 24) |
           ((DWORD)c1 << 16) |
           ((DWORD)c2 << 8)  |
           ((DWORD)c3);
}

WASM_EXPORT DWORD fs_read_be16(const BYTE *buf, DWORD len, DWORD offset) {
    if (!buf || offset > len || (len - offset) < 2u) {
        return 0xFFFFFFFFu;
    }
    return (DWORD)fs_u16_be(buf + offset);
}

WASM_EXPORT DWORD fs_read_be32(const BYTE *buf, DWORD len, DWORD offset) {
    if (!buf || offset > len || (len - offset) < 4u) {
        return 0xFFFFFFFFu;
    }
    return fs_u32_be(buf + offset);
}

WASM_EXPORT INT32 fs_write_be16(BYTE *buf, DWORD len, DWORD offset, WORD val) {
    if (!buf || offset > len || (len - offset) < 2u) {
        return FONTSUB_ERR_BOUNDS;
    }
    fs_put_u16_be(buf + offset, val);
    return FONTSUB_NO_ERROR;
}

WASM_EXPORT INT32 fs_write_be32(BYTE *buf, DWORD len, DWORD offset, DWORD val) {
    if (!buf || offset > len || (len - offset) < 4u) {
        return FONTSUB_ERR_BOUNDS;
    }
    fs_put_u32_be(buf + offset, val);
    return FONTSUB_NO_ERROR;
}

/* ---- Exported SFNT offset table math ---- */

WASM_EXPORT DWORD fs_is_valid_sfnt_version(DWORD version) {
    return (version == SFNT_VERSION_TRUETYPE ||
            version == SFNT_VERSION_OTTO ||
            version == SFNT_VERSION_APPLE_TRUE) ? 1u : 0u;
}

WASM_EXPORT WORD fs_compute_entry_selector(WORD num_tables) {
    WORD selector = 0u;
    WORD pow2 = 1u;
    if (num_tables == 0u) {
        return 0u;
    }
    while ((DWORD)pow2 * 2u <= (DWORD)num_tables) {
        pow2 = (WORD)(pow2 << 1);
        selector++;
    }
    return selector;
}

WASM_EXPORT WORD fs_compute_search_range(WORD num_tables) {
    WORD pow2 = 1u;
    if (num_tables == 0u) {
        return 0u;
    }
    while ((DWORD)pow2 * 2u <= (DWORD)num_tables) {
        pow2 = (WORD)(pow2 << 1);
    }
    return (WORD)(pow2 * 16u);
}

WASM_EXPORT WORD fs_compute_range_shift(WORD num_tables) {
    WORD sr = fs_compute_search_range(num_tables);
    DWORD total = (DWORD)num_tables * 16u;
    if (total < (DWORD)sr) {
        return 0u;
    }
    return (WORD)(total - (DWORD)sr);
}

/* ---- Exported checksum and head.checkSumAdjustment math ---- */

WASM_EXPORT DWORD fs_calc_table_checksum(const BYTE *data, DWORD length) {
    DWORD sum = 0u;
    DWORD full_words;
    DWORD i;
    DWORD tail = 0u;
    DWORD rem;

    if (!data || length == 0u) {
        return 0u;
    }

    full_words = length >> 2;
    for (i = 0u; i < full_words; i++) {
        sum += fs_u32_be(data + (i << 2));
    }

    rem = length & 3u;
    if (rem != 0u) {
        DWORD base = full_words << 2;
        if (rem >= 1u) {
            tail |= ((DWORD)data[base] << 24);
        }
        if (rem >= 2u) {
            tail |= ((DWORD)data[base + 1u] << 16);
        }
        if (rem >= 3u) {
            tail |= ((DWORD)data[base + 2u] << 8);
        }
        sum += tail;
    }
    return sum;
}

WASM_EXPORT DWORD fs_calc_table_checksum_skip4(
    const BYTE *data,
    DWORD length,
    DWORD skip_offset
) {
    DWORD sum = 0u;
    DWORD aligned_len;
    DWORD i;
    DWORD skip_end;

    if (!data || length == 0u) {
        return 0u;
    }
    if (skip_offset >= length) {
        return fs_calc_table_checksum(data, length);
    }

    aligned_len = fs_align4(length);
    skip_end = skip_offset + 4u;

    for (i = 0u; i < aligned_len; i += 4u) {
        DWORD word = 0u;
        DWORD b;
        for (b = 0u; b < 4u; b++) {
            DWORD pos = i + b;
            BYTE ch = 0u;
            if (pos < length && !(pos >= skip_offset && pos < skip_end)) {
                ch = data[pos];
            }
            word |= ((DWORD)ch << (24u - (b * 8u)));
        }
        sum += word;
    }
    return sum;
}

WASM_EXPORT DWORD fs_calc_head_checksum_adjustment(DWORD whole_font_checksum) {
    return SFNT_CHECKSUM_MAGIC - whole_font_checksum;
}

WASM_EXPORT INT32 fs_recompute_sfnt_checksums(BYTE *font, DWORD font_len) {
    DWORD version;
    WORD num_tables;
    DWORD dir_end;
    DWORD i;
    DWORD head_offset = 0u;
    DWORD head_length = 0u;
    DWORD has_head = 0u;
    DWORD whole_sum;
    DWORD adj;

    if (!font || font_len < SFNT_OFFSET_TABLE_SIZE) {
        return FONTSUB_ERR_FORMAT;
    }
    version = fs_u32_be(font);
    if (!fs_is_valid_sfnt_version(version)) {
        return FONTSUB_ERR_FORMAT;
    }
    num_tables = fs_u16_be(font + 4u);
    dir_end = SFNT_OFFSET_TABLE_SIZE + ((DWORD)num_tables * SFNT_TABLE_RECORD_SIZE);
    if (dir_end > font_len) {
        return FONTSUB_ERR_BOUNDS;
    }

    for (i = 0u; i < (DWORD)num_tables; i++) {
        DWORD rec_off = SFNT_OFFSET_TABLE_SIZE + (i * SFNT_TABLE_RECORD_SIZE);
        DWORD tag = fs_u32_be(font + rec_off);
        DWORD off = fs_u32_be(font + rec_off + 8u);
        DWORD len = fs_u32_be(font + rec_off + 12u);
        DWORD csum;

        if (off > font_len || len > (font_len - off)) {
            return FONTSUB_ERR_BOUNDS;
        }
        if (tag == SFNT_TAG_HEAD) {
            if (len < (SFNT_HEAD_ADJ_OFFSET + 4u)) {
                return FONTSUB_ERR_FORMAT;
            }
            head_offset = off;
            head_length = len;
            has_head = 1u;
            csum = fs_calc_table_checksum_skip4(
                font + off,
                len,
                SFNT_HEAD_ADJ_OFFSET
            );
        } else {
            csum = fs_calc_table_checksum(font + off, len);
        }
        fs_put_u32_be(font + rec_off + 4u, csum);
    }

    if (has_head) {
        if (head_offset + SFNT_HEAD_ADJ_OFFSET + 4u > font_len ||
            head_length < (SFNT_HEAD_ADJ_OFFSET + 4u)) {
            return FONTSUB_ERR_BOUNDS;
        }
        fs_put_u32_be(font + head_offset + SFNT_HEAD_ADJ_OFFSET, 0u);
        whole_sum = fs_calc_table_checksum(font, font_len);
        adj = fs_calc_head_checksum_adjustment(whole_sum);
        fs_put_u32_be(font + head_offset + SFNT_HEAD_ADJ_OFFSET, adj);
    }

    return FONTSUB_NO_ERROR;
}

/* ---- Exported SFNT table directory pool builder & lookup ---- */

WASM_EXPORT void fs_dir_reset(DWORD sfnt_version) {
    g_sfnt_version = sfnt_version ? sfnt_version : SFNT_VERSION_TRUETYPE;
    g_table_count = 0u;
    fs_zero_bytes((BYTE *)g_tables, sizeof(g_tables));
}

WASM_EXPORT INT32 fs_dir_add_table(
    DWORD tag,
    DWORD checksum,
    DWORD offset,
    DWORD length
) {
    DWORD i;
    for (i = 0u; i < g_table_count; i++) {
        if (g_tables[i].tag == tag) {
            g_tables[i].checksum = checksum;
            g_tables[i].offset = offset;
            g_tables[i].length = length;
            return (INT32)i;
        }
    }
    if (g_table_count >= FS_MAX_TABLES) {
        return -FONTSUB_ERR_TABLE_LIMIT;
    }
    g_tables[g_table_count].tag = tag;
    g_tables[g_table_count].checksum = checksum;
    g_tables[g_table_count].offset = offset;
    g_tables[g_table_count].length = length;
    g_table_count++;
    return (INT32)(g_table_count - 1u);
}

WASM_EXPORT void fs_dir_sort(void) {
    fs_sort_tables();
}

WASM_EXPORT DWORD fs_dir_get_version(void) {
    return g_sfnt_version;
}

WASM_EXPORT DWORD fs_dir_count(void) {
    return g_table_count;
}

WASM_EXPORT DWORD fs_dir_get_tag(DWORD index) {
    if (index >= g_table_count) {
        return 0u;
    }
    return g_tables[index].tag;
}

WASM_EXPORT DWORD fs_dir_get_checksum(DWORD index) {
    if (index >= g_table_count) {
        return 0u;
    }
    return g_tables[index].checksum;
}

WASM_EXPORT DWORD fs_dir_get_offset(DWORD index) {
    if (index >= g_table_count) {
        return 0u;
    }
    return g_tables[index].offset;
}

WASM_EXPORT DWORD fs_dir_get_length(DWORD index) {
    if (index >= g_table_count) {
        return 0u;
    }
    return g_tables[index].length;
}

WASM_EXPORT INT32 fs_dir_find_table(DWORD tag) {
    fs_sort_tables();
    return fs_bsearch_pool(tag);
}

WASM_EXPORT DWORD fs_dir_build(BYTE *out, DWORD out_cap) {
    WORD num_tables;
    DWORD needed;
    DWORD i;

    if (!out || g_table_count > 0xFFFFu) {
        return 0u;
    }
    fs_sort_tables();
    num_tables = (WORD)g_table_count;
    needed = SFNT_OFFSET_TABLE_SIZE + ((DWORD)num_tables * SFNT_TABLE_RECORD_SIZE);
    if (out_cap < needed) {
        return 0u;
    }

    fs_put_u32_be(out + 0u, g_sfnt_version);
    fs_put_u16_be(out + 4u, num_tables);
    fs_put_u16_be(out + 6u, fs_compute_search_range(num_tables));
    fs_put_u16_be(out + 8u, fs_compute_entry_selector(num_tables));
    fs_put_u16_be(out + 10u, fs_compute_range_shift(num_tables));

    for (i = 0u; i < g_table_count; i++) {
        DWORD rec_off = SFNT_OFFSET_TABLE_SIZE + (i * SFNT_TABLE_RECORD_SIZE);
        fs_put_u32_be(out + rec_off + 0u, g_tables[i].tag);
        fs_put_u32_be(out + rec_off + 4u, g_tables[i].checksum);
        fs_put_u32_be(out + rec_off + 8u, g_tables[i].offset);
        fs_put_u32_be(out + rec_off + 12u, g_tables[i].length);
    }

    return needed;
}

WASM_EXPORT INT32 fs_dir_parse(const BYTE *font, DWORD font_len) {
    DWORD version;
    WORD num_tables;
    DWORD dir_end;
    DWORD i;

    if (!font || font_len < SFNT_OFFSET_TABLE_SIZE) {
        return FONTSUB_ERR_FORMAT;
    }
    version = fs_u32_be(font);
    if (!fs_is_valid_sfnt_version(version)) {
        return FONTSUB_ERR_FORMAT;
    }
    num_tables = fs_u16_be(font + 4u);
    if ((DWORD)num_tables > FS_MAX_TABLES) {
        return FONTSUB_ERR_TABLE_LIMIT;
    }
    dir_end = SFNT_OFFSET_TABLE_SIZE + ((DWORD)num_tables * SFNT_TABLE_RECORD_SIZE);
    if (dir_end > font_len) {
        return FONTSUB_ERR_BOUNDS;
    }

    fs_dir_reset(version);
    for (i = 0u; i < (DWORD)num_tables; i++) {
        DWORD rec_off = SFNT_OFFSET_TABLE_SIZE + (i * SFNT_TABLE_RECORD_SIZE);
        DWORD tag = fs_u32_be(font + rec_off + 0u);
        DWORD csum = fs_u32_be(font + rec_off + 4u);
        DWORD off = fs_u32_be(font + rec_off + 8u);
        DWORD len = fs_u32_be(font + rec_off + 12u);

        if (off > font_len || len > (font_len - off)) {
            return FONTSUB_ERR_BOUNDS;
        }
        g_tables[i].tag = tag;
        g_tables[i].checksum = csum;
        g_tables[i].offset = off;
        g_tables[i].length = len;
        g_table_count++;
    }
    fs_sort_tables();
    return FONTSUB_NO_ERROR;
}

INTERNAL INT32 fs_bsearch_raw(
    const BYTE *font,
    DWORD font_len,
    DWORD tag,
    DWORD *out_offset,
    DWORD *out_length
) {
    DWORD version;
    WORD num_tables;
    DWORD dir_end;
    DWORD lo;
    DWORD hi;

    if (!font || font_len < SFNT_OFFSET_TABLE_SIZE) {
        return FONTSUB_ERR_FORMAT;
    }
    version = fs_u32_be(font);
    if (!fs_is_valid_sfnt_version(version)) {
        return FONTSUB_ERR_FORMAT;
    }
    num_tables = fs_u16_be(font + 4u);
    dir_end = SFNT_OFFSET_TABLE_SIZE + ((DWORD)num_tables * SFNT_TABLE_RECORD_SIZE);
    if (dir_end > font_len) {
        return FONTSUB_ERR_BOUNDS;
    }

    lo = 0u;
    hi = (DWORD)num_tables;
    while (lo < hi) {
        DWORD mid = lo + ((hi - lo) >> 1);
        DWORD rec_off = SFNT_OFFSET_TABLE_SIZE + (mid * SFNT_TABLE_RECORD_SIZE);
        DWORD cur_tag = fs_u32_be(font + rec_off);
        if (cur_tag == tag) {
            DWORD off = fs_u32_be(font + rec_off + 8u);
            DWORD len = fs_u32_be(font + rec_off + 12u);
            if (off > font_len || len > (font_len - off)) {
                return FONTSUB_ERR_BOUNDS;
            }
            if (out_offset) {
                *out_offset = off;
            }
            if (out_length) {
                *out_length = len;
            }
            return FONTSUB_NO_ERROR;
        }
        if (cur_tag < tag) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }
    return FONTSUB_ERR_NOT_FOUND;
}

WASM_EXPORT DWORD fs_find_table_offset(
    const BYTE *font,
    DWORD font_len,
    DWORD tag
) {
    DWORD off = 0u;
    DWORD len = 0u;
    if (fs_bsearch_raw(font, font_len, tag, &off, &len) != FONTSUB_NO_ERROR) {
        return 0xFFFFFFFFu;
    }
    return off;
}

WASM_EXPORT DWORD fs_find_table_length(
    const BYTE *font,
    DWORD font_len,
    DWORD tag
) {
    DWORD off = 0u;
    DWORD len = 0u;
    if (fs_bsearch_raw(font, font_len, tag, &off, &len) != FONTSUB_NO_ERROR) {
        return 0u;
    }
    return len;
}

/*
 * Builds a complete SFNT file in `out` from the tables currently registered in
 * the static directory pool, reading each table payload from `src_font` at its
 * pool offset/length. Tables are copied 4-byte padded, directory records are
 * written sorted by tag, and all checksums plus head.checkSumAdjustment are
 * recomputed. Returns output byte length, or 0 on error.
 */
WASM_EXPORT DWORD fs_build_sfnt_from_pool(
    BYTE *out,
    DWORD out_cap,
    const BYTE *src_font,
    DWORD src_len
) {
    DWORD dir_size;
    DWORD cursor;
    DWORD i;
    DWORD saved_offsets[FS_MAX_TABLES];

    if (!out || !src_font || g_table_count == 0u || g_table_count > FS_MAX_TABLES) {
        return 0u;
    }
    fs_sort_tables();
    dir_size = SFNT_OFFSET_TABLE_SIZE + (g_table_count * SFNT_TABLE_RECORD_SIZE);
    if (out_cap < dir_size) {
        return 0u;
    }

    fs_zero_bytes(out, dir_size);
    cursor = dir_size;

    for (i = 0u; i < g_table_count; i++) {
        DWORD src_off = g_tables[i].offset;
        DWORD tbl_len = g_tables[i].length;
        DWORD padded_len = fs_align4(tbl_len);

        if (src_off > src_len || tbl_len > (src_len - src_off)) {
            return 0u;
        }
        if (padded_len > (out_cap - cursor)) {
            return 0u;
        }

        fs_copy_bytes(out + cursor, src_font + src_off, tbl_len);
        if (padded_len > tbl_len) {
            fs_zero_bytes(out + cursor + tbl_len, padded_len - tbl_len);
        }

        saved_offsets[i] = g_tables[i].offset;
        g_tables[i].offset = cursor;
        cursor += padded_len;
    }

    if (fs_dir_build(out, out_cap) == 0u) {
        for (i = 0u; i < g_table_count; i++) {
            g_tables[i].offset = saved_offsets[i];
        }
        return 0u;
    }

    if (fs_recompute_sfnt_checksums(out, cursor) != FONTSUB_NO_ERROR) {
        return 0u;
    }

    /* Keep pool checksums synced with output. */
    for (i = 0u; i < g_table_count; i++) {
        DWORD rec_off = SFNT_OFFSET_TABLE_SIZE + (i * SFNT_TABLE_RECORD_SIZE);
        g_tables[i].checksum = fs_u32_be(out + rec_off + 4u);
    }

    return cursor;
}

/* ---- Exported short/long loca table math ---- */

WASM_EXPORT DWORD fs_loca_size_bytes(DWORD num_glyphs, DWORD is_long) {
    DWORD entries = num_glyphs + 1u;
    if (entries < num_glyphs) {
        return 0u;
    }
    return is_long ? (entries * 4u) : (entries * 2u);
}

WASM_EXPORT DWORD fs_loca_choose_format(const DWORD *offsets, DWORD num_glyphs) {
    DWORD entries;
    DWORD i;
    if (!offsets) {
        return 1u;
    }
    entries = num_glyphs + 1u;
    for (i = 0u; i < entries; i++) {
        DWORD off = offsets[i];
        if ((off & 1u) != 0u || off > LOCA_SHORT_MAX_OFFSET) {
            return 1u; /* long format required */
        }
    }
    return 0u; /* short format fits */
}

WASM_EXPORT DWORD fs_loca_read_entry(
    const BYTE *loca,
    DWORD loca_len,
    DWORD glyph_id,
    DWORD is_long
) {
    if (!loca) {
        return 0xFFFFFFFFu;
    }
    if (is_long) {
        DWORD pos = glyph_id * 4u;
        if (pos > loca_len || (loca_len - pos) < 4u) {
            return 0xFFFFFFFFu;
        }
        return fs_u32_be(loca + pos);
    } else {
        DWORD pos = glyph_id * 2u;
        if (pos > loca_len || (loca_len - pos) < 2u) {
            return 0xFFFFFFFFu;
        }
        return ((DWORD)fs_u16_be(loca + pos)) * 2u;
    }
}

WASM_EXPORT DWORD fs_loca_get_glyph_length(
    const BYTE *loca,
    DWORD loca_len,
    DWORD glyph_id,
    DWORD is_long
) {
    DWORD start = fs_loca_read_entry(loca, loca_len, glyph_id, is_long);
    DWORD end = fs_loca_read_entry(loca, loca_len, glyph_id + 1u, is_long);
    if (start == 0xFFFFFFFFu || end == 0xFFFFFFFFu || end < start) {
        return 0xFFFFFFFFu;
    }
    return end - start;
}

WASM_EXPORT INT32 fs_loca_write_entry(
    BYTE *loca,
    DWORD loca_len,
    DWORD glyph_id,
    DWORD is_long,
    DWORD byte_offset
) {
    if (!loca) {
        return FONTSUB_ERR_INVALID_ARG;
    }
    if (is_long) {
        DWORD pos = glyph_id * 4u;
        if (pos > loca_len || (loca_len - pos) < 4u) {
            return FONTSUB_ERR_BOUNDS;
        }
        fs_put_u32_be(loca + pos, byte_offset);
        return FONTSUB_NO_ERROR;
    } else {
        DWORD pos = glyph_id * 2u;
        if ((byte_offset & 1u) != 0u) {
            return FONTSUB_ERR_ALIGNMENT;
        }
        if (byte_offset > LOCA_SHORT_MAX_OFFSET) {
            return FONTSUB_ERR_OVERFLOW;
        }
        if (pos > loca_len || (loca_len - pos) < 2u) {
            return FONTSUB_ERR_BOUNDS;
        }
        fs_put_u16_be(loca + pos, (WORD)(byte_offset >> 1));
        return FONTSUB_NO_ERROR;
    }
}

WASM_EXPORT INT32 fs_loca_convert_format(
    const BYTE *src,
    DWORD src_len,
    DWORD src_is_long,
    BYTE *dst,
    DWORD dst_cap,
    DWORD dst_is_long,
    DWORD num_glyphs
) {
    DWORD entries = num_glyphs + 1u;
    DWORD i;
    DWORD needed = fs_loca_size_bytes(num_glyphs, dst_is_long);

    if (!src || !dst || needed == 0u || dst_cap < needed) {
        return FONTSUB_ERR_BOUNDS;
    }
    for (i = 0u; i < entries; i++) {
        DWORD off = fs_loca_read_entry(src, src_len, i, src_is_long);
        INT32 rc;
        if (off == 0xFFFFFFFFu) {
            return FONTSUB_ERR_BOUNDS;
        }
        rc = fs_loca_write_entry(dst, dst_cap, i, dst_is_long, off);
        if (rc != FONTSUB_NO_ERROR) {
            return rc;
        }
    }
    return FONTSUB_NO_ERROR;
}

/* ---- Exported glyph retention bitmap and composite closure ---- */

WASM_EXPORT void fs_glyph_clear_all(void) {
    fs_zero_bytes((BYTE *)g_glyph_bitmap, sizeof(g_glyph_bitmap));
}

WASM_EXPORT DWORD fs_glyph_mark(DWORD glyph_id) {
    DWORD word_idx;
    DWORD mask;
    if (glyph_id >= FS_MAX_GLYPHS) {
        return 0u;
    }
    word_idx = glyph_id >> 5;
    mask = 1u << (glyph_id & 31u);
    if ((g_glyph_bitmap[word_idx] & mask) != 0u) {
        return 0u;
    }
    g_glyph_bitmap[word_idx] |= mask;
    return 1u;
}

WASM_EXPORT DWORD fs_glyph_unmark(DWORD glyph_id) {
    DWORD word_idx;
    DWORD mask;
    if (glyph_id >= FS_MAX_GLYPHS) {
        return 0u;
    }
    word_idx = glyph_id >> 5;
    mask = 1u << (glyph_id & 31u);
    if ((g_glyph_bitmap[word_idx] & mask) == 0u) {
        return 0u;
    }
    g_glyph_bitmap[word_idx] &= ~mask;
    return 1u;
}

WASM_EXPORT DWORD fs_glyph_is_marked(DWORD glyph_id) {
    if (glyph_id >= FS_MAX_GLYPHS) {
        return 0u;
    }
    return (g_glyph_bitmap[glyph_id >> 5] >> (glyph_id & 31u)) & 1u;
}

WASM_EXPORT DWORD fs_glyph_mark_range(DWORD start_gid, DWORD end_gid) {
    DWORD gid;
    DWORD added = 0u;
    if (start_gid >= FS_MAX_GLYPHS || start_gid > end_gid) {
        return 0u;
    }
    if (end_gid >= FS_MAX_GLYPHS) {
        end_gid = FS_MAX_GLYPHS - 1u;
    }
    for (gid = start_gid; gid <= end_gid; gid++) {
        added += fs_glyph_mark(gid);
    }
    return added;
}

WASM_EXPORT DWORD fs_glyph_count_marked(void) {
    DWORD i;
    DWORD total = 0u;
    for (i = 0u; i < FS_GLYPH_BITMAP_WORDS; i++) {
        DWORD v = g_glyph_bitmap[i];
        while (v != 0u) {
            v &= (v - 1u);
            total++;
        }
    }
    return total;
}

/*
 * Walks TrueType composite glyph records in `glyf` (indexed by `loca`) starting
 * from all currently marked glyphs, marking every referenced component glyph ID
 * until closure is reached. Returns total marked glyph count, or negative error.
 */
WASM_EXPORT INT32 fs_glyph_expand_composite_closure(
    const BYTE *loca,
    DWORD loca_len,
    DWORD is_long,
    const BYTE *glyf,
    DWORD glyf_len,
    DWORD num_glyphs
) {
    DWORD head = 0u;
    DWORD tail = 0u;
    DWORD gid;

    if (!loca || !glyf) {
        return -FONTSUB_ERR_INVALID_ARG;
    }
    if (num_glyphs > FS_MAX_GLYPHS) {
        num_glyphs = FS_MAX_GLYPHS;
    }

    for (gid = 0u; gid < num_glyphs; gid++) {
        if (fs_glyph_is_marked(gid)) {
            g_work_queue[tail++] = (WORD)gid;
        }
    }

    while (head < tail) {
        DWORD cur_gid = (DWORD)g_work_queue[head++];
        DWORD g_off = fs_loca_read_entry(loca, loca_len, cur_gid, is_long);
        DWORD g_end = fs_loca_read_entry(loca, loca_len, cur_gid + 1u, is_long);
        DWORD g_len;
        WORD raw_contours;
        DWORD pos;

        if (g_off == 0xFFFFFFFFu || g_end == 0xFFFFFFFFu || g_end < g_off) {
            return -FONTSUB_ERR_BOUNDS;
        }
        g_len = g_end - g_off;
        if (g_len < 10u) {
            continue;
        }
        if (g_off > glyf_len || g_len > (glyf_len - g_off)) {
            return -FONTSUB_ERR_BOUNDS;
        }

        raw_contours = fs_u16_be(glyf + g_off);
        /* Negative signed 16-bit numberOfContours means composite glyph. */
        if ((raw_contours & 0x8000u) == 0u) {
            continue;
        }

        pos = 10u; /* skip glyph header (numContours, xMin, yMin, xMax, yMax) */
        for (;;) {
            WORD flags;
            WORD comp_gid;
            DWORD arg_bytes;

            if (pos + 4u > g_len) {
                break;
            }
            flags = fs_u16_be(glyf + g_off + pos);
            comp_gid = fs_u16_be(glyf + g_off + pos + 2u);
            pos += 4u;

            if (comp_gid < num_glyphs && fs_glyph_mark(comp_gid)) {
                if (tail < FS_MAX_GLYPHS) {
                    g_work_queue[tail++] = comp_gid;
                }
            }

            if ((flags & GLYF_MORE_COMPONENTS) == 0u) {
                break;
            }

            arg_bytes = (flags & GLYF_ARG_1_AND_2_ARE_WORDS) ? 4u : 2u;
            if (flags & GLYF_WE_HAVE_A_SCALE) {
                arg_bytes += 2u;
            } else if (flags & GLYF_WE_HAVE_AN_X_AND_Y_SCALE) {
                arg_bytes += 4u;
            } else if (flags & GLYF_WE_HAVE_A_TWO_BY_TWO) {
                arg_bytes += 8u;
            }

            if (pos + arg_bytes > g_len) {
                break;
            }
            pos += arg_bytes;
        }
    }

    return (INT32)fs_glyph_count_marked();
}

/*
 * Packs retained glyphs into `out_glyf` and writes the matching `out_loca`
 * table preserving original glyph IDs (unretained glyphs become zero-length
 * entries). When `out_is_long == 0`, each retained glyph payload is padded to
 * an even byte boundary so short loca offsets stay exact.
 * Returns total bytes written to `out_glyf`, or 0xFFFFFFFF on error.
 */
WASM_EXPORT DWORD fs_pack_retained_glyphs(
    BYTE *out_glyf,
    DWORD out_glyf_cap,
    BYTE *out_loca,
    DWORD out_loca_cap,
    DWORD out_is_long,
    const BYTE *src_glyf,
    DWORD src_glyf_len,
    const BYTE *src_loca,
    DWORD src_loca_len,
    DWORD src_is_long,
    DWORD num_glyphs
) {
    DWORD needed_loca = fs_loca_size_bytes(num_glyphs, out_is_long);
    DWORD cursor = 0u;
    DWORD gid;

    if (!out_glyf || !out_loca || !src_glyf || !src_loca) {
        return 0xFFFFFFFFu;
    }
    if (needed_loca == 0u || out_loca_cap < needed_loca) {
        return 0xFFFFFFFFu;
    }

    for (gid = 0u; gid < num_glyphs; gid++) {
        if (fs_loca_write_entry(out_loca, out_loca_cap, gid, out_is_long, cursor) != FONTSUB_NO_ERROR) {
            return 0xFFFFFFFFu;
        }
        if (fs_glyph_is_marked(gid)) {
            DWORD g_off = fs_loca_read_entry(src_loca, src_loca_len, gid, src_is_long);
            DWORD g_end = fs_loca_read_entry(src_loca, src_loca_len, gid + 1u, src_is_long);
            DWORD g_len;
            DWORD pad = 0u;

            if (g_off == 0xFFFFFFFFu || g_end == 0xFFFFFFFFu || g_end < g_off) {
                return 0xFFFFFFFFu;
            }
            g_len = g_end - g_off;
            if (g_len > 0u) {
                if (g_off > src_glyf_len || g_len > (src_glyf_len - g_off)) {
                    return 0xFFFFFFFFu;
                }
                if (!out_is_long && (g_len & 1u) != 0u) {
                    pad = 1u;
                }
                if ((g_len + pad) > (out_glyf_cap - cursor)) {
                    return 0xFFFFFFFFu;
                }
                fs_copy_bytes(out_glyf + cursor, src_glyf + g_off, g_len);
                if (pad != 0u) {
                    out_glyf[cursor + g_len] = 0u;
                }
                cursor += g_len + pad;
            }
        }
    }

    if (fs_loca_write_entry(out_loca, out_loca_cap, num_glyphs, out_is_long, cursor) != FONTSUB_NO_ERROR) {
        return 0xFFFFFFFFu;
    }
    return cursor;
}
