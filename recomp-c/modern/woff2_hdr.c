/*
 * Standalone wasm32 W3C WOFF 1.0 ("wOFF") and WOFF 2.0 ("wOF2") webfont
 * container header, table directory, UIntBase128, 255UInt16, and known-tag
 * parser and validator.
 *
 * Specifications implemented:
 * - W3C WOFF File Format 1.0 (https://www.w3.org/TR/WOFF/):
 *     - 44-byte big-endian header ("wOFF", flavor, length, numTables,
 *       reserved, totalSfntSize, major/minor, meta/priv bounds)
 *     - 20-byte TableDirectory walker (tag, offset, compLength, origLength,
 *       origChecksum) with alignment, compLength <= origLength, overflow-safe
 *       bounds, duplicate/ordering, non-overlap, and totalSfntSize validation
 * - W3C WOFF File Format 2.0 (https://www.w3.org/TR/WOFF2/):
 *     - 48-byte big-endian header ("wOF2", flavor, length, numTables,
 *       reserved, totalSfntSize, totalCompressedSize, major/minor, meta/priv)
 *     - UIntBase128 encode/decode with strict leading-0x80, max-5-byte, and
 *       uint32 overflow checks
 *     - 255UInt16 encode/decode
 *     - 63-entry WOFF2 known-tag table (indices 0..62, 63 = custom 4-byte tag)
 *     - Table directory entry parser (flags, tag, transform version rules for
 *       glyf/loca/hmtx, origLength, conditional transformLength)
 *
 * Build constraints:
 * - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and limits ---- */

#define WOFF_ABI_VERSION          0x00010000u
#define WOFF_IO_BUF_SIZE          65536u
#define WOFF_MAX_TABLES           256u

#define WOFF1_HEADER_SIZE         44u
#define WOFF1_DIR_ENTRY_SIZE      20u
#define WOFF2_HEADER_SIZE         48u

#define WOFF1_SIGNATURE           0x774F4646u /* "wOFF" */
#define WOFF2_SIGNATURE           0x774F4632u /* "wOF2" */

#define SFNT_FLAVOR_TTF           0x00010000u
#define SFNT_FLAVOR_OTTO          0x4F54544Fu /* "OTTO" */
#define SFNT_FLAVOR_TRUE          0x74727565u /* "true" */
#define SFNT_FLAVOR_TYP1          0x74797031u /* "typ1" */
#define SFNT_FLAVOR_TTCF          0x74746366u /* "ttcf" */

#define WOFF2_TAG_INDEX_HMTX      3u
#define WOFF2_TAG_INDEX_GLYF      10u
#define WOFF2_TAG_INDEX_LOCA      11u
#define WOFF2_KNOWN_TAG_COUNT     63u
#define WOFF2_ARBITRARY_TAG_FLAG  63u

/* ---- Format detection codes ---- */

#define WOFF_FMT_UNKNOWN          0
#define WOFF_FMT_WOFF1            1
#define WOFF_FMT_WOFF2            2
#define WOFF_FMT_SFNT             3

/* ---- Validation flags ---- */

#define WOFF_FLAG_NONE            0x00u
#define WOFF_FLAG_ALLOW_UNSORTED  0x01u
#define WOFF_FLAG_ALLOW_PREFIX    0x02u
#define WOFF_FLAG_SKIP_SFNT_SIZE  0x04u
#define WOFF_FLAG_SKIP_OVERLAP    0x08u

/* ---- Error codes ---- */

#define WOFF_OK                   0
#define WOFF_ERR_NULL             -1
#define WOFF_ERR_TRUNCATED        -2
#define WOFF_ERR_BAD_SIGNATURE    -3
#define WOFF_ERR_RESERVED_NONZERO -4
#define WOFF_ERR_ZERO_TABLES      -5
#define WOFF_ERR_TOO_MANY_TABLES  -6
#define WOFF_ERR_LENGTH_MISMATCH  -7
#define WOFF_ERR_OVERFLOW         -8
#define WOFF_ERR_BAD_ALIGNMENT    -9
#define WOFF_ERR_COMP_GT_ORIG     -10
#define WOFF_ERR_TABLE_BOUNDS     -11
#define WOFF_ERR_TABLE_OVERLAP    -12
#define WOFF_ERR_TABLE_ORDER      -13
#define WOFF_ERR_DUPLICATE_TAG    -14
#define WOFF_ERR_SFNT_SIZE        -15
#define WOFF_ERR_META_BOUNDS      -16
#define WOFF_ERR_PRIV_BOUNDS      -17
#define WOFF_ERR_LEADING_ZERO     -18
#define WOFF_ERR_VARINT_TOO_LONG  -19
#define WOFF_ERR_VARINT_OVERFLOW  -20
#define WOFF_ERR_BAD_TRANSFORM    -21
#define WOFF_ERR_LOCA_TRANSFORM   -22
#define WOFF_ERR_GLYF_LOCA_PAIR   -23
#define WOFF_ERR_COMPRESSED_LEN   -24
#define WOFF_ERR_BUF_FULL         -25
#define WOFF_ERR_BAD_INDEX        -26

/* ---- Helper macros ---- */

#define MAKE_TAG(a, b, c, d) \
    (((uint32_t)(uint8_t)(a) << 24) | \
     ((uint32_t)(uint8_t)(b) << 16) | \
     ((uint32_t)(uint8_t)(c) << 8)  | \
     ((uint32_t)(uint8_t)(d)))

/* ---- W3C WOFF 2.0 Known Table Tags (Section 5, Table 1: 63 entries) ---- */

static const uint32_t g_woff2_known_tags[WOFF2_KNOWN_TAG_COUNT] = {
    MAKE_TAG('c', 'm', 'a', 'p'), /*  0 */
    MAKE_TAG('h', 'e', 'a', 'd'), /*  1 */
    MAKE_TAG('h', 'h', 'e', 'a'), /*  2 */
    MAKE_TAG('h', 'm', 't', 'x'), /*  3 */
    MAKE_TAG('m', 'a', 'x', 'p'), /*  4 */
    MAKE_TAG('n', 'a', 'm', 'e'), /*  5 */
    MAKE_TAG('O', 'S', '/', '2'), /*  6 */
    MAKE_TAG('p', 'o', 's', 't'), /*  7 */
    MAKE_TAG('c', 'v', 't', ' '), /*  8 */
    MAKE_TAG('f', 'p', 'g', 'm'), /*  9 */
    MAKE_TAG('g', 'l', 'y', 'f'), /* 10 */
    MAKE_TAG('l', 'o', 'c', 'a'), /* 11 */
    MAKE_TAG('p', 'r', 'e', 'p'), /* 12 */
    MAKE_TAG('C', 'F', 'F', ' '), /* 13 */
    MAKE_TAG('V', 'O', 'R', 'G'), /* 14 */
    MAKE_TAG('E', 'B', 'D', 'T'), /* 15 */
    MAKE_TAG('E', 'B', 'L', 'C'), /* 16 */
    MAKE_TAG('g', 'a', 's', 'p'), /* 17 */
    MAKE_TAG('h', 'd', 'm', 'x'), /* 18 */
    MAKE_TAG('k', 'e', 'r', 'n'), /* 19 */
    MAKE_TAG('L', 'T', 'S', 'H'), /* 20 */
    MAKE_TAG('P', 'C', 'L', 'T'), /* 21 */
    MAKE_TAG('V', 'D', 'M', 'X'), /* 22 */
    MAKE_TAG('v', 'h', 'e', 'a'), /* 23 */
    MAKE_TAG('v', 'm', 't', 'x'), /* 24 */
    MAKE_TAG('B', 'A', 'S', 'E'), /* 25 */
    MAKE_TAG('G', 'D', 'E', 'F'), /* 26 */
    MAKE_TAG('G', 'P', 'O', 'S'), /* 27 */
    MAKE_TAG('G', 'S', 'U', 'B'), /* 28 */
    MAKE_TAG('E', 'B', 'S', 'C'), /* 29 */
    MAKE_TAG('J', 'S', 'T', 'F'), /* 30 */
    MAKE_TAG('M', 'A', 'T', 'H'), /* 31 */
    MAKE_TAG('C', 'B', 'D', 'T'), /* 32 */
    MAKE_TAG('C', 'B', 'L', 'C'), /* 33 */
    MAKE_TAG('C', 'O', 'L', 'R'), /* 34 */
    MAKE_TAG('C', 'P', 'A', 'L'), /* 35 */
    MAKE_TAG('S', 'V', 'G', ' '), /* 36 */
    MAKE_TAG('s', 'b', 'i', 'x'), /* 37 */
    MAKE_TAG('a', 'c', 'n', 't'), /* 38 */
    MAKE_TAG('a', 'v', 'a', 'r'), /* 39 */
    MAKE_TAG('b', 'd', 'a', 't'), /* 40 */
    MAKE_TAG('b', 'l', 'o', 'c'), /* 41 */
    MAKE_TAG('b', 's', 'l', 'n'), /* 42 */
    MAKE_TAG('c', 'v', 'a', 'r'), /* 43 */
    MAKE_TAG('f', 'd', 's', 'c'), /* 44 */
    MAKE_TAG('f', 'e', 'a', 't'), /* 45 */
    MAKE_TAG('f', 'm', 't', 'x'), /* 46 */
    MAKE_TAG('f', 'v', 'a', 'r'), /* 47 */
    MAKE_TAG('g', 'v', 'a', 'r'), /* 48 */
    MAKE_TAG('h', 's', 't', 'y'), /* 49 */
    MAKE_TAG('j', 'u', 's', 't'), /* 50 */
    MAKE_TAG('l', 'c', 'a', 'r'), /* 51 */
    MAKE_TAG('m', 'o', 'r', 't'), /* 52 */
    MAKE_TAG('m', 'o', 'r', 'x'), /* 53 */
    MAKE_TAG('o', 'p', 'b', 'd'), /* 54 */
    MAKE_TAG('p', 'r', 'o', 'p'), /* 55 */
    MAKE_TAG('t', 'r', 'a', 'k'), /* 56 */
    MAKE_TAG('Z', 'a', 'p', 'f'), /* 57 */
    MAKE_TAG('S', 'i', 'l', 'f'), /* 58 */
    MAKE_TAG('G', 'l', 'a', 't'), /* 59 */
    MAKE_TAG('G', 'l', 'o', 'c'), /* 60 */
    MAKE_TAG('F', 'e', 'a', 't'), /* 61 */
    MAKE_TAG('S', 'i', 'l', 'l')  /* 62 */
};

/* ---- Parsed structures ---- */

typedef struct {
    uint32_t signature;
    uint32_t flavor;
    uint32_t length;
    uint16_t num_tables;
    uint16_t reserved;
    uint32_t total_sfnt_size;
    uint16_t major_version;
    uint16_t minor_version;
    uint32_t meta_offset;
    uint32_t meta_length;
    uint32_t meta_orig_length;
    uint32_t priv_offset;
    uint32_t priv_length;
    uint32_t dir_end;
    uint32_t table_data_end;
    uint32_t valid;
} Woff1Header;

typedef struct {
    uint32_t tag;
    uint32_t offset;
    uint32_t comp_length;
    uint32_t orig_length;
    uint32_t orig_checksum;
} Woff1TableEntry;

typedef struct {
    uint32_t start;
    uint32_t end;
} ByteSpan;

typedef struct {
    uint32_t signature;
    uint32_t flavor;
    uint32_t length;
    uint16_t num_tables;
    uint16_t reserved;
    uint32_t total_sfnt_size;
    uint32_t total_compressed_size;
    uint16_t major_version;
    uint16_t minor_version;
    uint32_t meta_offset;
    uint32_t meta_length;
    uint32_t meta_orig_length;
    uint32_t priv_offset;
    uint32_t priv_length;
    uint32_t dir_end;
    uint32_t compressed_offset;
    uint32_t compressed_end;
    uint32_t valid;
} Woff2Header;

typedef struct {
    uint32_t tag;
    uint8_t flags;
    uint8_t tag_index;
    uint8_t transform_version;
    uint8_t has_transform;
    uint32_t orig_length;
    uint32_t transform_length;
} Woff2TableEntry;

/* ---- Static state and IO buffers ---- */

static BYTE g_in_buf[WOFF_IO_BUF_SIZE];
static BYTE g_out_buf[WOFF_IO_BUF_SIZE];

static Woff1Header g_w1_hdr;
static Woff1TableEntry g_w1_tables[WOFF_MAX_TABLES];
static ByteSpan g_w1_spans[WOFF_MAX_TABLES];

static Woff2Header g_w2_hdr;
static Woff2TableEntry g_w2_tables[WOFF_MAX_TABLES];

static int32_t g_last_err = WOFF_OK;
static uint32_t g_last_err_pos = 0u;
static uint32_t g_last_decoded_u32 = 0u;
static uint32_t g_last_decoded_consumed = 0u;

/* ---- Internal big-endian and overflow-safe helpers ---- */

static uint16_t read_u16_be(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t read_u32_be(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void write_u16_be(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static void write_u32_be(BYTE *p, uint32_t v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static int32_t add_u32_checked(uint32_t a, uint32_t b, uint32_t *out) {
    if (a > 0xFFFFFFFFu - b) {
        return 0;
    }
    *out = a + b;
    return 1;
}

static int32_t align4_u32_checked(uint32_t v, uint32_t *out) {
    uint32_t rem = v & 3u;
    if (rem == 0u) {
        *out = v;
        return 1;
    }
    return add_u32_checked(v, 4u - rem, out);
}

static int32_t set_err(int32_t err, uint32_t pos) {
    g_last_err = err;
    g_last_err_pos = pos;
    return err;
}

static void zero_w1_header(void) {
    g_w1_hdr.signature = 0u;
    g_w1_hdr.flavor = 0u;
    g_w1_hdr.length = 0u;
    g_w1_hdr.num_tables = 0u;
    g_w1_hdr.reserved = 0u;
    g_w1_hdr.total_sfnt_size = 0u;
    g_w1_hdr.major_version = 0u;
    g_w1_hdr.minor_version = 0u;
    g_w1_hdr.meta_offset = 0u;
    g_w1_hdr.meta_length = 0u;
    g_w1_hdr.meta_orig_length = 0u;
    g_w1_hdr.priv_offset = 0u;
    g_w1_hdr.priv_length = 0u;
    g_w1_hdr.dir_end = 0u;
    g_w1_hdr.table_data_end = 0u;
    g_w1_hdr.valid = 0u;
}

static void zero_w2_header(void) {
    g_w2_hdr.signature = 0u;
    g_w2_hdr.flavor = 0u;
    g_w2_hdr.length = 0u;
    g_w2_hdr.num_tables = 0u;
    g_w2_hdr.reserved = 0u;
    g_w2_hdr.total_sfnt_size = 0u;
    g_w2_hdr.total_compressed_size = 0u;
    g_w2_hdr.major_version = 0u;
    g_w2_hdr.minor_version = 0u;
    g_w2_hdr.meta_offset = 0u;
    g_w2_hdr.meta_length = 0u;
    g_w2_hdr.meta_orig_length = 0u;
    g_w2_hdr.priv_offset = 0u;
    g_w2_hdr.priv_length = 0u;
    g_w2_hdr.dir_end = 0u;
    g_w2_hdr.compressed_offset = 0u;
    g_w2_hdr.compressed_end = 0u;
    g_w2_hdr.valid = 0u;
}

/* Validate optional meta and priv blocks following min_offset up to file_len. */
static int32_t validate_meta_priv(
    uint32_t min_offset,
    uint32_t file_len,
    uint32_t meta_off,
    uint32_t meta_len,
    uint32_t meta_orig_len,
    uint32_t priv_off,
    uint32_t priv_len
) {
    uint32_t cursor = min_offset;

    if (meta_off == 0u) {
        if (meta_len != 0u || meta_orig_len != 0u) {
            return set_err(WOFF_ERR_META_BOUNDS, meta_off);
        }
    } else {
        uint32_t meta_end = 0u;
        if (meta_len == 0u || meta_orig_len == 0u) {
            return set_err(WOFF_ERR_META_BOUNDS, meta_off);
        }
        if ((meta_off & 3u) != 0u || meta_off < cursor) {
            return set_err(WOFF_ERR_META_BOUNDS, meta_off);
        }
        if (!add_u32_checked(meta_off, meta_len, &meta_end) || meta_end > file_len) {
            return set_err(WOFF_ERR_META_BOUNDS, meta_off);
        }
        cursor = meta_end;
    }

    if (priv_off == 0u) {
        if (priv_len != 0u) {
            return set_err(WOFF_ERR_PRIV_BOUNDS, priv_off);
        }
    } else {
        uint32_t priv_end = 0u;
        if (priv_len == 0u) {
            return set_err(WOFF_ERR_PRIV_BOUNDS, priv_off);
        }
        if ((priv_off & 3u) != 0u || priv_off < cursor) {
            return set_err(WOFF_ERR_PRIV_BOUNDS, priv_off);
        }
        if (!add_u32_checked(priv_off, priv_len, &priv_end) || priv_end > file_len) {
            return set_err(WOFF_ERR_PRIV_BOUNDS, priv_off);
        }
    }

    return WOFF_OK;
}

/* Insertion sort of ByteSpan array by start offset (no libc qsort). */
static void sort_spans(ByteSpan *spans, uint32_t count) {
    uint32_t i;
    for (i = 1u; i < count; i++) {
        ByteSpan key = spans[i];
        uint32_t j = i;
        while (j > 0u && spans[j - 1u].start > key.start) {
            spans[j] = spans[j - 1u];
            j--;
        }
        spans[j] = key;
    }
}

/* ---- Exported ABI and IO buffer helpers ---- */

WASM_EXPORT uint32_t woff_abi_version(void) {
    return WOFF_ABI_VERSION;
}

WASM_EXPORT BYTE *woff_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT BYTE *woff_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t woff_get_in_buf_cap(void) {
    return WOFF_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t woff_get_out_buf_cap(void) {
    return WOFF_IO_BUF_SIZE;
}

WASM_EXPORT int32_t woff_get_last_err(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t woff_get_last_err_pos(void) {
    return g_last_err_pos;
}

WASM_EXPORT uint32_t woff2_last_decoded_u32(void) {
    return g_last_decoded_u32;
}

WASM_EXPORT uint32_t woff2_last_decoded_consumed(void) {
    return g_last_decoded_consumed;
}

WASM_EXPORT uint32_t woff2_tag_from_ascii(uint32_t c0, uint32_t c1, uint32_t c2, uint32_t c3) {
    return MAKE_TAG(c0 & 0xFFu, c1 & 0xFFu, c2 & 0xFFu, c3 & 0xFFu);
}

WASM_EXPORT int32_t woff_detect_format(const BYTE *data, uint32_t len) {
    uint32_t sig;
    if (data == NULL || len < 4u) {
        return WOFF_FMT_UNKNOWN;
    }
    sig = read_u32_be(data);
    if (sig == WOFF1_SIGNATURE) {
        return WOFF_FMT_WOFF1;
    }
    if (sig == WOFF2_SIGNATURE) {
        return WOFF_FMT_WOFF2;
    }
    if (sig == SFNT_FLAVOR_TTF ||
        sig == SFNT_FLAVOR_OTTO ||
        sig == SFNT_FLAVOR_TRUE ||
        sig == SFNT_FLAVOR_TYP1 ||
        sig == SFNT_FLAVOR_TTCF) {
        return WOFF_FMT_SFNT;
    }
    return WOFF_FMT_UNKNOWN;
}

WASM_EXPORT uint32_t woff_calc_sfnt_checksum(const BYTE *data, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i = 0u;
    if (data == NULL) {
        return 0u;
    }
    while (i + 4u <= len) {
        sum += read_u32_be(data + i);
        i += 4u;
    }
    if (i < len) {
        uint32_t tail = 0u;
        uint32_t shift = 24u;
        while (i < len) {
            tail |= ((uint32_t)data[i]) << shift;
            shift -= 8u;
            i++;
        }
        sum += tail;
    }
    return sum;
}

/* ---- WOFF 2.0 Known-Tag Table API ---- */

WASM_EXPORT uint32_t woff2_known_tag_count(void) {
    return WOFF2_KNOWN_TAG_COUNT;
}

WASM_EXPORT uint32_t woff2_known_tag(uint32_t index) {
    if (index >= WOFF2_KNOWN_TAG_COUNT) {
        return 0u;
    }
    return g_woff2_known_tags[index];
}

WASM_EXPORT int32_t woff2_known_tag_index(uint32_t tag) {
    uint32_t i;
    for (i = 0u; i < WOFF2_KNOWN_TAG_COUNT; i++) {
        if (g_woff2_known_tags[i] == tag) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* ---- WOFF 2.0 UIntBase128 Codec ---- */

WASM_EXPORT int32_t woff2_encode_uint_base128(uint32_t value, BYTE *out, uint32_t cap) {
    BYTE tmp[5];
    uint32_t count = 0u;
    uint32_t v = value;
    uint32_t i;

    if (out == NULL) {
        return set_err(WOFF_ERR_NULL, 0u);
    }

    do {
        tmp[count++] = (BYTE)(v & 0x7Fu);
        v >>= 7;
    } while (v != 0u);

    if (count > cap) {
        return set_err(WOFF_ERR_BUF_FULL, 0u);
    }

    for (i = 0u; i < count; i++) {
        BYTE b = tmp[count - 1u - i];
        if (i + 1u < count) {
            b = (BYTE)(b | 0x80u);
        }
        out[i] = b;
    }

    g_last_err = WOFF_OK;
    g_last_err_pos = 0u;
    return (int32_t)count;
}

WASM_EXPORT int32_t woff2_decode_uint_base128(
    const BYTE *data,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_val,
    uint32_t *out_consumed
) {
    uint32_t accum = 0u;
    uint32_t i;

    if (data == NULL || out_val == NULL || out_consumed == NULL) {
        return set_err(WOFF_ERR_NULL, offset);
    }
    if (offset >= len) {
        return set_err(WOFF_ERR_TRUNCATED, offset);
    }

    for (i = 0u; i < 5u; i++) {
        uint32_t pos = offset + i;
        BYTE byte;

        if (pos >= len) {
            return set_err(WOFF_ERR_TRUNCATED, pos);
        }
        byte = data[pos];

        /* W3C WOFF2: reject leading 0x80 (non-canonical leading zero byte). */
        if (i == 0u && byte == 0x80u) {
            return set_err(WOFF_ERR_LEADING_ZERO, pos);
        }
        /* Overflow check before shifting accum left by 7 bits. */
        if ((accum & 0xFE000000u) != 0u) {
            return set_err(WOFF_ERR_VARINT_OVERFLOW, pos);
        }

        accum = (accum << 7) | (uint32_t)(byte & 0x7Fu);

        if ((byte & 0x80u) == 0u) {
            *out_val = accum;
            *out_consumed = i + 1u;
            g_last_decoded_u32 = accum;
            g_last_decoded_consumed = i + 1u;
            g_last_err = WOFF_OK;
            g_last_err_pos = pos + 1u;
            return WOFF_OK;
        }
    }

    return set_err(WOFF_ERR_VARINT_TOO_LONG, offset + 5u);
}

WASM_EXPORT int32_t woff2_decode_uint_base128_buf(const BYTE *data, uint32_t len, uint32_t offset) {
    uint32_t val = 0u;
    uint32_t consumed = 0u;
    return woff2_decode_uint_base128(data, len, offset, &val, &consumed);
}

/* ---- WOFF 2.0 255UInt16 Codec ---- */

WASM_EXPORT int32_t woff2_encode_255uint16(uint16_t value, BYTE *out, uint32_t cap) {
    if (out == NULL) {
        return set_err(WOFF_ERR_NULL, 0u);
    }
    if (value < 253u) {
        if (cap < 1u) {
            return set_err(WOFF_ERR_BUF_FULL, 0u);
        }
        out[0] = (BYTE)value;
        g_last_err = WOFF_OK;
        return 1;
    }
    if (value < 506u) {
        if (cap < 2u) {
            return set_err(WOFF_ERR_BUF_FULL, 0u);
        }
        out[0] = 255u;
        out[1] = (BYTE)(value - 253u);
        g_last_err = WOFF_OK;
        return 2;
    }
    if (value < 762u) {
        if (cap < 2u) {
            return set_err(WOFF_ERR_BUF_FULL, 0u);
        }
        out[0] = 254u;
        out[1] = (BYTE)(value - 506u);
        g_last_err = WOFF_OK;
        return 2;
    }
    if (cap < 3u) {
        return set_err(WOFF_ERR_BUF_FULL, 0u);
    }
    out[0] = 253u;
    write_u16_be(out + 1u, value);
    g_last_err = WOFF_OK;
    return 3;
}

WASM_EXPORT int32_t woff2_decode_255uint16(
    const BYTE *data,
    uint32_t len,
    uint32_t offset,
    uint16_t *out_val,
    uint32_t *out_consumed
) {
    BYTE code;
    uint16_t val;
    uint32_t consumed;

    if (data == NULL || out_val == NULL || out_consumed == NULL) {
        return set_err(WOFF_ERR_NULL, offset);
    }
    if (offset >= len) {
        return set_err(WOFF_ERR_TRUNCATED, offset);
    }

    code = data[offset];
    if (code == 253u) {
        if (len - offset < 3u) {
            return set_err(WOFF_ERR_TRUNCATED, offset);
        }
        val = read_u16_be(data + offset + 1u);
        consumed = 3u;
    } else if (code == 255u) {
        if (len - offset < 2u) {
            return set_err(WOFF_ERR_TRUNCATED, offset);
        }
        val = (uint16_t)(253u + (uint16_t)data[offset + 1u]);
        consumed = 2u;
    } else if (code == 254u) {
        if (len - offset < 2u) {
            return set_err(WOFF_ERR_TRUNCATED, offset);
        }
        val = (uint16_t)(506u + (uint16_t)data[offset + 1u]);
        consumed = 2u;
    } else {
        val = (uint16_t)code;
        consumed = 1u;
    }

    *out_val = val;
    *out_consumed = consumed;
    g_last_decoded_u32 = (uint32_t)val;
    g_last_decoded_consumed = consumed;
    g_last_err = WOFF_OK;
    g_last_err_pos = offset + consumed;
    return WOFF_OK;
}

WASM_EXPORT int32_t woff2_decode_255uint16_buf(const BYTE *data, uint32_t len, uint32_t offset) {
    uint16_t val = 0u;
    uint32_t consumed = 0u;
    return woff2_decode_255uint16(data, len, offset, &val, &consumed);
}

/* ---- WOFF 1.0 Header & Table Directory Parser/Validator ---- */

static int32_t parse_w1_header_internal(const BYTE *data, uint32_t len, uint32_t flags) {
    uint32_t dir_bytes;
    uint32_t dir_end = 0u;

    zero_w1_header();
    if (data == NULL) {
        return set_err(WOFF_ERR_NULL, 0u);
    }
    if (len < WOFF1_HEADER_SIZE) {
        return set_err(WOFF_ERR_TRUNCATED, len);
    }

    g_w1_hdr.signature = read_u32_be(data + 0u);
    if (g_w1_hdr.signature != WOFF1_SIGNATURE) {
        return set_err(WOFF_ERR_BAD_SIGNATURE, 0u);
    }

    g_w1_hdr.flavor = read_u32_be(data + 4u);
    g_w1_hdr.length = read_u32_be(data + 8u);
    g_w1_hdr.num_tables = read_u16_be(data + 12u);
    g_w1_hdr.reserved = read_u16_be(data + 14u);
    g_w1_hdr.total_sfnt_size = read_u32_be(data + 16u);
    g_w1_hdr.major_version = read_u16_be(data + 20u);
    g_w1_hdr.minor_version = read_u16_be(data + 22u);
    g_w1_hdr.meta_offset = read_u32_be(data + 24u);
    g_w1_hdr.meta_length = read_u32_be(data + 28u);
    g_w1_hdr.meta_orig_length = read_u32_be(data + 32u);
    g_w1_hdr.priv_offset = read_u32_be(data + 36u);
    g_w1_hdr.priv_length = read_u32_be(data + 40u);

    if (g_w1_hdr.reserved != 0u) {
        return set_err(WOFF_ERR_RESERVED_NONZERO, 14u);
    }
    if (g_w1_hdr.num_tables == 0u) {
        return set_err(WOFF_ERR_ZERO_TABLES, 12u);
    }
    if (g_w1_hdr.num_tables > WOFF_MAX_TABLES) {
        return set_err(WOFF_ERR_TOO_MANY_TABLES, 12u);
    }
    if ((flags & WOFF_FLAG_ALLOW_PREFIX) == 0u) {
        if (g_w1_hdr.length != len) {
            return set_err(WOFF_ERR_LENGTH_MISMATCH, 8u);
        }
    } else {
        if (g_w1_hdr.length < WOFF1_HEADER_SIZE) {
            return set_err(WOFF_ERR_LENGTH_MISMATCH, 8u);
        }
    }

    dir_bytes = (uint32_t)g_w1_hdr.num_tables * WOFF1_DIR_ENTRY_SIZE;
    if (!add_u32_checked(WOFF1_HEADER_SIZE, dir_bytes, &dir_end)) {
        return set_err(WOFF_ERR_OVERFLOW, 12u);
    }
    if (dir_end > g_w1_hdr.length || dir_end > len) {
        return set_err(WOFF_ERR_TRUNCATED, dir_end);
    }

    g_w1_hdr.dir_end = dir_end;
    g_w1_hdr.table_data_end = dir_end;
    g_last_err = WOFF_OK;
    g_last_err_pos = WOFF1_HEADER_SIZE;
    return WOFF_OK;
}

WASM_EXPORT int32_t woff1_parse_header(const BYTE *data, uint32_t len) {
    int32_t rc = parse_w1_header_internal(data, len, WOFF_FLAG_ALLOW_PREFIX);
    if (rc != WOFF_OK) {
        return rc;
    }
    rc = validate_meta_priv(
        g_w1_hdr.dir_end,
        g_w1_hdr.length,
        g_w1_hdr.meta_offset,
        g_w1_hdr.meta_length,
        g_w1_hdr.meta_orig_length,
        g_w1_hdr.priv_offset,
        g_w1_hdr.priv_length
    );
    if (rc != WOFF_OK) {
        return rc;
    }
    g_w1_hdr.valid = 1u;
    return WOFF_OK;
}

WASM_EXPORT int32_t woff1_parse_and_validate(const BYTE *data, uint32_t len, uint32_t flags) {
    int32_t rc;
    uint32_t i;
    uint32_t j;
    uint32_t prev_tag = 0u;
    uint32_t sfnt_size = 0u;
    uint32_t max_table_end = 0u;
    uint32_t file_bound;

    rc = parse_w1_header_internal(data, len, flags);
    if (rc != WOFF_OK) {
        return rc;
    }

    file_bound = (flags & WOFF_FLAG_ALLOW_PREFIX) != 0u ? len : g_w1_hdr.length;
    max_table_end = g_w1_hdr.dir_end;

    /* SFNT header (12 bytes) + 16 * numTables directory entries. */
    sfnt_size = 12u + (uint32_t)g_w1_hdr.num_tables * 16u;

    for (i = 0u; i < g_w1_hdr.num_tables; i++) {
        uint32_t entry_off = WOFF1_HEADER_SIZE + i * WOFF1_DIR_ENTRY_SIZE;
        uint32_t tag = read_u32_be(data + entry_off + 0u);
        uint32_t off = read_u32_be(data + entry_off + 4u);
        uint32_t comp_len = read_u32_be(data + entry_off + 8u);
        uint32_t orig_len = read_u32_be(data + entry_off + 12u);
        uint32_t orig_cksum = read_u32_be(data + entry_off + 16u);
        uint32_t table_end = 0u;
        uint32_t padded_orig = 0u;
        uint32_t padded_comp_end = 0u;

        if (i > 0u) {
            if ((flags & WOFF_FLAG_ALLOW_UNSORTED) == 0u) {
                if (tag == prev_tag) {
                    return set_err(WOFF_ERR_DUPLICATE_TAG, entry_off);
                }
                if (tag < prev_tag) {
                    return set_err(WOFF_ERR_TABLE_ORDER, entry_off);
                }
            } else {
                for (j = 0u; j < i; j++) {
                    if (g_w1_tables[j].tag == tag) {
                        return set_err(WOFF_ERR_DUPLICATE_TAG, entry_off);
                    }
                }
            }
        }
        prev_tag = tag;

        if ((off & 3u) != 0u) {
            return set_err(WOFF_ERR_BAD_ALIGNMENT, entry_off + 4u);
        }
        if (off < g_w1_hdr.dir_end) {
            return set_err(WOFF_ERR_TABLE_BOUNDS, entry_off + 4u);
        }
        if (comp_len > orig_len) {
            return set_err(WOFF_ERR_COMP_GT_ORIG, entry_off + 8u);
        }
        if (!add_u32_checked(off, comp_len, &table_end)) {
            return set_err(WOFF_ERR_OVERFLOW, entry_off + 4u);
        }
        if (table_end > g_w1_hdr.length || table_end > file_bound) {
            return set_err(WOFF_ERR_TABLE_BOUNDS, entry_off + 4u);
        }

        if (!align4_u32_checked(orig_len, &padded_orig) ||
            !add_u32_checked(sfnt_size, padded_orig, &sfnt_size)) {
            return set_err(WOFF_ERR_OVERFLOW, entry_off + 12u);
        }

        if (!align4_u32_checked(table_end, &padded_comp_end)) {
            padded_comp_end = table_end;
        }
        if (padded_comp_end > max_table_end) {
            max_table_end = padded_comp_end;
        }

        g_w1_tables[i].tag = tag;
        g_w1_tables[i].offset = off;
        g_w1_tables[i].comp_length = comp_len;
        g_w1_tables[i].orig_length = orig_len;
        g_w1_tables[i].orig_checksum = orig_cksum;

        g_w1_spans[i].start = off;
        g_w1_spans[i].end = table_end;
    }

    if ((flags & WOFF_FLAG_SKIP_OVERLAP) == 0u && g_w1_hdr.num_tables > 1u) {
        sort_spans(g_w1_spans, g_w1_hdr.num_tables);
        for (i = 1u; i < g_w1_hdr.num_tables; i++) {
            if (g_w1_spans[i].start < g_w1_spans[i - 1u].end) {
                return set_err(WOFF_ERR_TABLE_OVERLAP, g_w1_spans[i].start);
            }
        }
    }

    if ((flags & WOFF_FLAG_SKIP_SFNT_SIZE) == 0u) {
        if (g_w1_hdr.total_sfnt_size != sfnt_size) {
            return set_err(WOFF_ERR_SFNT_SIZE, 16u);
        }
    }

    rc = validate_meta_priv(
        max_table_end,
        g_w1_hdr.length,
        g_w1_hdr.meta_offset,
        g_w1_hdr.meta_length,
        g_w1_hdr.meta_orig_length,
        g_w1_hdr.priv_offset,
        g_w1_hdr.priv_length
    );
    if (rc != WOFF_OK) {
        return rc;
    }

    g_w1_hdr.table_data_end = max_table_end;
    g_w1_hdr.valid = 1u;
    g_last_err = WOFF_OK;
    g_last_err_pos = max_table_end;
    return (int32_t)g_w1_hdr.num_tables;
}

/* ---- WOFF 1.0 Getters ---- */

WASM_EXPORT uint32_t woff1_hdr_flavor(void) { return g_w1_hdr.flavor; }
WASM_EXPORT uint32_t woff1_hdr_length(void) { return g_w1_hdr.length; }
WASM_EXPORT uint32_t woff1_hdr_num_tables(void) { return g_w1_hdr.num_tables; }
WASM_EXPORT uint32_t woff1_hdr_total_sfnt_size(void) { return g_w1_hdr.total_sfnt_size; }
WASM_EXPORT uint32_t woff1_hdr_major_version(void) { return g_w1_hdr.major_version; }
WASM_EXPORT uint32_t woff1_hdr_minor_version(void) { return g_w1_hdr.minor_version; }
WASM_EXPORT uint32_t woff1_hdr_meta_offset(void) { return g_w1_hdr.meta_offset; }
WASM_EXPORT uint32_t woff1_hdr_meta_length(void) { return g_w1_hdr.meta_length; }
WASM_EXPORT uint32_t woff1_hdr_meta_orig_length(void) { return g_w1_hdr.meta_orig_length; }
WASM_EXPORT uint32_t woff1_hdr_priv_offset(void) { return g_w1_hdr.priv_offset; }
WASM_EXPORT uint32_t woff1_hdr_priv_length(void) { return g_w1_hdr.priv_length; }
WASM_EXPORT uint32_t woff1_hdr_dir_end(void) { return g_w1_hdr.dir_end; }
WASM_EXPORT uint32_t woff1_hdr_valid(void) { return g_w1_hdr.valid; }

WASM_EXPORT uint32_t woff1_table_count(void) {
    return g_w1_hdr.valid ? (uint32_t)g_w1_hdr.num_tables : 0u;
}

WASM_EXPORT int32_t woff1_find_table(uint32_t tag) {
    uint32_t i;
    if (!g_w1_hdr.valid) {
        return -1;
    }
    for (i = 0u; i < g_w1_hdr.num_tables; i++) {
        if (g_w1_tables[i].tag == tag) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT uint32_t woff1_table_tag(uint32_t idx) {
    return idx < g_w1_hdr.num_tables ? g_w1_tables[idx].tag : 0u;
}

WASM_EXPORT uint32_t woff1_table_offset(uint32_t idx) {
    return idx < g_w1_hdr.num_tables ? g_w1_tables[idx].offset : 0u;
}

WASM_EXPORT uint32_t woff1_table_comp_length(uint32_t idx) {
    return idx < g_w1_hdr.num_tables ? g_w1_tables[idx].comp_length : 0u;
}

WASM_EXPORT uint32_t woff1_table_orig_length(uint32_t idx) {
    return idx < g_w1_hdr.num_tables ? g_w1_tables[idx].orig_length : 0u;
}

WASM_EXPORT uint32_t woff1_table_orig_checksum(uint32_t idx) {
    return idx < g_w1_hdr.num_tables ? g_w1_tables[idx].orig_checksum : 0u;
}

WASM_EXPORT uint32_t woff1_table_is_compressed(uint32_t idx) {
    if (idx >= g_w1_hdr.num_tables) {
        return 0u;
    }
    return g_w1_tables[idx].comp_length < g_w1_tables[idx].orig_length ? 1u : 0u;
}

/* ---- WOFF 1.0 Writers (round-trip / serializer helpers) ---- */

WASM_EXPORT int32_t woff1_write_header(
    BYTE *out,
    uint32_t cap,
    uint32_t flavor,
    uint32_t total_len,
    uint32_t num_tables,
    uint32_t total_sfnt_size,
    uint32_t major,
    uint32_t minor,
    uint32_t meta_off,
    uint32_t meta_len,
    uint32_t meta_orig_len,
    uint32_t priv_off,
    uint32_t priv_len
) {
    if (out == NULL) {
        return set_err(WOFF_ERR_NULL, 0u);
    }
    if (cap < WOFF1_HEADER_SIZE) {
        return set_err(WOFF_ERR_BUF_FULL, 0u);
    }
    write_u32_be(out + 0u, WOFF1_SIGNATURE);
    write_u32_be(out + 4u, flavor);
    write_u32_be(out + 8u, total_len);
    write_u16_be(out + 12u, (uint16_t)(num_tables & 0xFFFFu));
    write_u16_be(out + 14u, 0u);
    write_u32_be(out + 16u, total_sfnt_size);
    write_u16_be(out + 20u, (uint16_t)(major & 0xFFFFu));
    write_u16_be(out + 22u, (uint16_t)(minor & 0xFFFFu));
    write_u32_be(out + 24u, meta_off);
    write_u32_be(out + 28u, meta_len);
    write_u32_be(out + 32u, meta_orig_len);
    write_u32_be(out + 36u, priv_off);
    write_u32_be(out + 40u, priv_len);
    return (int32_t)WOFF1_HEADER_SIZE;
}

WASM_EXPORT int32_t woff1_write_dir_entry(
    BYTE *out,
    uint32_t cap,
    uint32_t idx,
    uint32_t tag,
    uint32_t offset,
    uint32_t comp_len,
    uint32_t orig_len,
    uint32_t orig_checksum
) {
    uint32_t pos = WOFF1_HEADER_SIZE + idx * WOFF1_DIR_ENTRY_SIZE;
    if (out == NULL) {
        return set_err(WOFF_ERR_NULL, 0u);
    }
    if (idx >= WOFF_MAX_TABLES) {
        return set_err(WOFF_ERR_BAD_INDEX, idx);
    }
    if (pos + WOFF1_DIR_ENTRY_SIZE > cap) {
        return set_err(WOFF_ERR_BUF_FULL, pos);
    }
    write_u32_be(out + pos + 0u, tag);
    write_u32_be(out + pos + 4u, offset);
    write_u32_be(out + pos + 8u, comp_len);
    write_u32_be(out + pos + 12u, orig_len);
    write_u32_be(out + pos + 16u, orig_checksum);
    return (int32_t)WOFF1_DIR_ENTRY_SIZE;
}

/* ---- WOFF 2.0 Header & Table Directory Parser/Validator ---- */

static int32_t parse_w2_header_internal(const BYTE *data, uint32_t len, uint32_t flags) {
    zero_w2_header();
    if (data == NULL) {
        return set_err(WOFF_ERR_NULL, 0u);
    }
    if (len < WOFF2_HEADER_SIZE) {
        return set_err(WOFF_ERR_TRUNCATED, len);
    }

    g_w2_hdr.signature = read_u32_be(data + 0u);
    if (g_w2_hdr.signature != WOFF2_SIGNATURE) {
        return set_err(WOFF_ERR_BAD_SIGNATURE, 0u);
    }

    g_w2_hdr.flavor = read_u32_be(data + 4u);
    g_w2_hdr.length = read_u32_be(data + 8u);
    g_w2_hdr.num_tables = read_u16_be(data + 12u);
    g_w2_hdr.reserved = read_u16_be(data + 14u);
    g_w2_hdr.total_sfnt_size = read_u32_be(data + 16u);
    g_w2_hdr.total_compressed_size = read_u32_be(data + 20u);
    g_w2_hdr.major_version = read_u16_be(data + 24u);
    g_w2_hdr.minor_version = read_u16_be(data + 26u);
    g_w2_hdr.meta_offset = read_u32_be(data + 28u);
    g_w2_hdr.meta_length = read_u32_be(data + 32u);
    g_w2_hdr.meta_orig_length = read_u32_be(data + 36u);
    g_w2_hdr.priv_offset = read_u32_be(data + 40u);
    g_w2_hdr.priv_length = read_u32_be(data + 44u);

    if (g_w2_hdr.reserved != 0u) {
        return set_err(WOFF_ERR_RESERVED_NONZERO, 14u);
    }
    if (g_w2_hdr.num_tables == 0u) {
        return set_err(WOFF_ERR_ZERO_TABLES, 12u);
    }
    if (g_w2_hdr.num_tables > WOFF_MAX_TABLES) {
        return set_err(WOFF_ERR_TOO_MANY_TABLES, 12u);
    }
    if ((flags & WOFF_FLAG_ALLOW_PREFIX) == 0u) {
        if (g_w2_hdr.length != len) {
            return set_err(WOFF_ERR_LENGTH_MISMATCH, 8u);
        }
    } else {
        if (g_w2_hdr.length < WOFF2_HEADER_SIZE) {
            return set_err(WOFF_ERR_LENGTH_MISMATCH, 8u);
        }
    }

    g_w2_hdr.dir_end = WOFF2_HEADER_SIZE;
    g_w2_hdr.compressed_offset = WOFF2_HEADER_SIZE;
    g_w2_hdr.compressed_end = WOFF2_HEADER_SIZE;
    g_last_err = WOFF_OK;
    g_last_err_pos = WOFF2_HEADER_SIZE;
    return WOFF_OK;
}

WASM_EXPORT int32_t woff2_parse_header(const BYTE *data, uint32_t len) {
    int32_t rc = parse_w2_header_internal(data, len, WOFF_FLAG_ALLOW_PREFIX);
    if (rc != WOFF_OK) {
        return rc;
    }
    rc = validate_meta_priv(
        WOFF2_HEADER_SIZE,
        g_w2_hdr.length,
        g_w2_hdr.meta_offset,
        g_w2_hdr.meta_length,
        g_w2_hdr.meta_orig_length,
        g_w2_hdr.priv_offset,
        g_w2_hdr.priv_length
    );
    if (rc != WOFF_OK) {
        return rc;
    }
    g_w2_hdr.valid = 1u;
    return WOFF_OK;
}

WASM_EXPORT int32_t woff2_parse_and_validate(const BYTE *data, uint32_t len, uint32_t flags) {
    int32_t rc;
    uint32_t pos;
    uint32_t i;
    uint32_t j;
    uint32_t file_bound;
    uint32_t comp_end = 0u;
    uint32_t padded_comp_end = 0u;
    uint32_t has_glyf = 0u;
    uint32_t has_loca = 0u;
    uint32_t glyf_transformed = 0u;
    uint32_t loca_transformed = 0u;
    uint32_t sfnt_size = 0u;

    rc = parse_w2_header_internal(data, len, flags);
    if (rc != WOFF_OK) {
        return rc;
    }

    file_bound = (flags & WOFF_FLAG_ALLOW_PREFIX) != 0u ? len : g_w2_hdr.length;
    pos = WOFF2_HEADER_SIZE;
    sfnt_size = 12u + (uint32_t)g_w2_hdr.num_tables * 16u;

    for (i = 0u; i < g_w2_hdr.num_tables; i++) {
        BYTE entry_flags;
        uint8_t tag_idx;
        uint8_t xform_ver;
        uint8_t has_xform = 0u;
        uint32_t tag;
        uint32_t orig_len = 0u;
        uint32_t xform_len = 0u;
        uint32_t consumed = 0u;
        uint32_t padded_orig = 0u;

        if (pos >= file_bound || pos >= g_w2_hdr.length) {
            return set_err(WOFF_ERR_TRUNCATED, pos);
        }

        entry_flags = data[pos++];
        tag_idx = (uint8_t)(entry_flags & 0x3Fu);
        xform_ver = (uint8_t)((entry_flags >> 6) & 0x03u);

        if (tag_idx == WOFF2_ARBITRARY_TAG_FLAG) {
            if (file_bound - pos < 4u || g_w2_hdr.length - pos < 4u) {
                return set_err(WOFF_ERR_TRUNCATED, pos);
            }
            tag = read_u32_be(data + pos);
            pos += 4u;
        } else {
            tag = g_woff2_known_tags[tag_idx];
        }

        for (j = 0u; j < i; j++) {
            if (g_w2_tables[j].tag == tag) {
                return set_err(WOFF_ERR_DUPLICATE_TAG, pos);
            }
        }

        /*
         * W3C WOFF2 Section 5.1 transform version rules:
         * - glyf/loca: version 0 = transformed (transformLength present),
         *   version 3 = null transform (absent). Versions 1, 2 reserved.
         * - hmtx: version 0 = untransformed (absent),
         *   version 1 = transformed (transformLength present). Versions 2, 3 reserved.
         * - all other tables: version 0 = untransformed (absent). 1..3 reserved.
         */
        if (tag == g_woff2_known_tags[WOFF2_TAG_INDEX_GLYF] ||
            tag == g_woff2_known_tags[WOFF2_TAG_INDEX_LOCA]) {
            if (xform_ver == 0u) {
                has_xform = 1u;
            } else if (xform_ver == 3u) {
                has_xform = 0u;
            } else {
                return set_err(WOFF_ERR_BAD_TRANSFORM, pos - 1u);
            }
        } else if (tag == g_woff2_known_tags[WOFF2_TAG_INDEX_HMTX]) {
            if (xform_ver == 0u) {
                has_xform = 0u;
            } else if (xform_ver == 1u) {
                has_xform = 1u;
            } else {
                return set_err(WOFF_ERR_BAD_TRANSFORM, pos - 1u);
            }
        } else {
            if (xform_ver != 0u) {
                return set_err(WOFF_ERR_BAD_TRANSFORM, pos - 1u);
            }
            has_xform = 0u;
        }

        rc = woff2_decode_uint_base128(data, file_bound, pos, &orig_len, &consumed);
        if (rc != WOFF_OK) {
            return rc;
        }
        pos += consumed;

        if (has_xform) {
            rc = woff2_decode_uint_base128(data, file_bound, pos, &xform_len, &consumed);
            if (rc != WOFF_OK) {
                return rc;
            }
            pos += consumed;
        } else {
            xform_len = orig_len;
        }

        if (tag == g_woff2_known_tags[WOFF2_TAG_INDEX_GLYF]) {
            has_glyf = 1u;
            glyf_transformed = has_xform;
        } else if (tag == g_woff2_known_tags[WOFF2_TAG_INDEX_LOCA]) {
            has_loca = 1u;
            loca_transformed = has_xform;
            if (has_xform && xform_len != 0u) {
                return set_err(WOFF_ERR_LOCA_TRANSFORM, pos);
            }
        }

        if (!align4_u32_checked(orig_len, &padded_orig) ||
            !add_u32_checked(sfnt_size, padded_orig, &sfnt_size)) {
            return set_err(WOFF_ERR_OVERFLOW, pos);
        }

        g_w2_tables[i].tag = tag;
        g_w2_tables[i].flags = entry_flags;
        g_w2_tables[i].tag_index = tag_idx;
        g_w2_tables[i].transform_version = xform_ver;
        g_w2_tables[i].has_transform = has_xform;
        g_w2_tables[i].orig_length = orig_len;
        g_w2_tables[i].transform_length = xform_len;
    }

    if (has_glyf && has_loca && glyf_transformed != loca_transformed) {
        return set_err(WOFF_ERR_GLYF_LOCA_PAIR, pos);
    }

    if (g_w2_hdr.total_compressed_size == 0u) {
        return set_err(WOFF_ERR_COMPRESSED_LEN, 20u);
    }
    if (!add_u32_checked(pos, g_w2_hdr.total_compressed_size, &comp_end) ||
        comp_end > g_w2_hdr.length) {
        return set_err(WOFF_ERR_COMPRESSED_LEN, pos);
    }
    if ((flags & WOFF_FLAG_ALLOW_PREFIX) == 0u && comp_end > len) {
        return set_err(WOFF_ERR_COMPRESSED_LEN, pos);
    }

    if ((flags & WOFF_FLAG_SKIP_SFNT_SIZE) == 0u && g_w2_hdr.flavor != SFNT_FLAVOR_TTCF) {
        if (g_w2_hdr.total_sfnt_size != sfnt_size) {
            return set_err(WOFF_ERR_SFNT_SIZE, 16u);
        }
    }

    if (!align4_u32_checked(comp_end, &padded_comp_end)) {
        padded_comp_end = comp_end;
    }
    rc = validate_meta_priv(
        padded_comp_end,
        g_w2_hdr.length,
        g_w2_hdr.meta_offset,
        g_w2_hdr.meta_length,
        g_w2_hdr.meta_orig_length,
        g_w2_hdr.priv_offset,
        g_w2_hdr.priv_length
    );
    if (rc != WOFF_OK) {
        return rc;
    }

    g_w2_hdr.dir_end = pos;
    g_w2_hdr.compressed_offset = pos;
    g_w2_hdr.compressed_end = comp_end;
    g_w2_hdr.valid = 1u;
    g_last_err = WOFF_OK;
    g_last_err_pos = pos;
    return (int32_t)g_w2_hdr.num_tables;
}

/* ---- WOFF 2.0 Getters ---- */

WASM_EXPORT uint32_t woff2_hdr_flavor(void) { return g_w2_hdr.flavor; }
WASM_EXPORT uint32_t woff2_hdr_length(void) { return g_w2_hdr.length; }
WASM_EXPORT uint32_t woff2_hdr_num_tables(void) { return g_w2_hdr.num_tables; }
WASM_EXPORT uint32_t woff2_hdr_total_sfnt_size(void) { return g_w2_hdr.total_sfnt_size; }
WASM_EXPORT uint32_t woff2_hdr_total_compressed_size(void) { return g_w2_hdr.total_compressed_size; }
WASM_EXPORT uint32_t woff2_hdr_major_version(void) { return g_w2_hdr.major_version; }
WASM_EXPORT uint32_t woff2_hdr_minor_version(void) { return g_w2_hdr.minor_version; }
WASM_EXPORT uint32_t woff2_hdr_meta_offset(void) { return g_w2_hdr.meta_offset; }
WASM_EXPORT uint32_t woff2_hdr_meta_length(void) { return g_w2_hdr.meta_length; }
WASM_EXPORT uint32_t woff2_hdr_meta_orig_length(void) { return g_w2_hdr.meta_orig_length; }
WASM_EXPORT uint32_t woff2_hdr_priv_offset(void) { return g_w2_hdr.priv_offset; }
WASM_EXPORT uint32_t woff2_hdr_priv_length(void) { return g_w2_hdr.priv_length; }
WASM_EXPORT uint32_t woff2_hdr_dir_end(void) { return g_w2_hdr.dir_end; }
WASM_EXPORT uint32_t woff2_hdr_compressed_offset(void) { return g_w2_hdr.compressed_offset; }
WASM_EXPORT uint32_t woff2_hdr_compressed_end(void) { return g_w2_hdr.compressed_end; }
WASM_EXPORT uint32_t woff2_hdr_valid(void) { return g_w2_hdr.valid; }

WASM_EXPORT uint32_t woff2_table_count(void) {
    return g_w2_hdr.valid ? (uint32_t)g_w2_hdr.num_tables : 0u;
}

WASM_EXPORT int32_t woff2_find_table(uint32_t tag) {
    uint32_t i;
    if (!g_w2_hdr.valid) {
        return -1;
    }
    for (i = 0u; i < g_w2_hdr.num_tables; i++) {
        if (g_w2_tables[i].tag == tag) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT uint32_t woff2_table_tag(uint32_t idx) {
    return idx < g_w2_hdr.num_tables ? g_w2_tables[idx].tag : 0u;
}

WASM_EXPORT uint32_t woff2_table_flags(uint32_t idx) {
    return idx < g_w2_hdr.num_tables ? (uint32_t)g_w2_tables[idx].flags : 0u;
}

WASM_EXPORT uint32_t woff2_table_tag_index(uint32_t idx) {
    return idx < g_w2_hdr.num_tables ? (uint32_t)g_w2_tables[idx].tag_index : 0u;
}

WASM_EXPORT uint32_t woff2_table_transform_version(uint32_t idx) {
    return idx < g_w2_hdr.num_tables ? (uint32_t)g_w2_tables[idx].transform_version : 0u;
}

WASM_EXPORT uint32_t woff2_table_has_transform(uint32_t idx) {
    return idx < g_w2_hdr.num_tables ? (uint32_t)g_w2_tables[idx].has_transform : 0u;
}

WASM_EXPORT uint32_t woff2_table_orig_length(uint32_t idx) {
    return idx < g_w2_hdr.num_tables ? g_w2_tables[idx].orig_length : 0u;
}

WASM_EXPORT uint32_t woff2_table_transform_length(uint32_t idx) {
    return idx < g_w2_hdr.num_tables ? g_w2_tables[idx].transform_length : 0u;
}

/* ---- WOFF 2.0 Header Writer ---- */

WASM_EXPORT int32_t woff2_write_header(
    BYTE *out,
    uint32_t cap,
    uint32_t flavor,
    uint32_t total_len,
    uint32_t num_tables,
    uint32_t total_sfnt_size,
    uint32_t total_compressed_size,
    uint32_t major,
    uint32_t minor,
    uint32_t meta_off,
    uint32_t meta_len,
    uint32_t meta_orig_len,
    uint32_t priv_off,
    uint32_t priv_len
) {
    if (out == NULL) {
        return set_err(WOFF_ERR_NULL, 0u);
    }
    if (cap < WOFF2_HEADER_SIZE) {
        return set_err(WOFF_ERR_BUF_FULL, 0u);
    }
    write_u32_be(out + 0u, WOFF2_SIGNATURE);
    write_u32_be(out + 4u, flavor);
    write_u32_be(out + 8u, total_len);
    write_u16_be(out + 12u, (uint16_t)(num_tables & 0xFFFFu));
    write_u16_be(out + 14u, 0u);
    write_u32_be(out + 16u, total_sfnt_size);
    write_u32_be(out + 20u, total_compressed_size);
    write_u16_be(out + 24u, (uint16_t)(major & 0xFFFFu));
    write_u16_be(out + 26u, (uint16_t)(minor & 0xFFFFu));
    write_u32_be(out + 28u, meta_off);
    write_u32_be(out + 32u, meta_len);
    write_u32_be(out + 36u, meta_orig_len);
    write_u32_be(out + 40u, priv_off);
    write_u32_be(out + 44u, priv_len);
    return (int32_t)WOFF2_HEADER_SIZE;
}
