/*
 * Standalone SQLite 3 database file format parser (backing winsqlite3.dll)
 * for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - SQLite 3 Database File Format (https://www.sqlite.org/fileformat2.html):
 *       * Section 1.3: 100-byte database file header ("SQLite format 3\0",
 *         page size 512..65536 including 1 -> 65536, write/read format
 *         versions, reserved bytes, payload fractions 64/32/32, file change
 *         counter, database size in pages, freelist trunk/count, schema
 *         cookie, schema format, text encoding UTF-8/UTF-16LE/UTF-16BE,
 *         user version, auto-vacuum, application ID, SQLITE_VERSION_NUMBER).
 *       * Section 1.6: B-tree page header (0x02 interior index, 0x05 interior
 *         table, 0x0A leaf index, 0x0D leaf table), cell pointer array,
 *         freeblock linked list, fragmented free bytes, and cell payload
 *         overflow threshold calculations.
 *       * Section 1.0: Huffman-free big-endian 1-9 byte varint encode/decode.
 *       * Section 2.1: Record format header, serial type classification,
 *         size computation, and integer/IEEE-754 float/BLOB/TEXT decoding.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 warnings (-Wall -Wextra -Werror),
 *     0 imports.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Avoid signed char ABI (all 8-bit parameters use BYTE / uint8_t).
 *   - Avoid libc memcpy/memset/memcmp imports.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;
typedef int64_t  INT64;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and static scratch buffer ---- */

#define SQLITE_FMT_ABI_VERSION          0x00010000u
#define SQLITE_FMT_SCRATCH_SIZE         65536u

static BYTE g_sq_scratch[SQLITE_FMT_SCRATCH_SIZE];

/* ---- Status / error codes ---- */

#define SQLITE_FMT_OK                    0
#define SQLITE_FMT_ERR_BADARGS          (-1)
#define SQLITE_FMT_ERR_TRUNCATED        (-2)
#define SQLITE_FMT_ERR_BAD_MAGIC        (-3)
#define SQLITE_FMT_ERR_BAD_PAGE_SIZE    (-4)
#define SQLITE_FMT_ERR_BAD_VERSION      (-5)
#define SQLITE_FMT_ERR_BAD_PAYLOAD_FRAC (-6)
#define SQLITE_FMT_ERR_BAD_ENCODING     (-7)
#define SQLITE_FMT_ERR_BAD_USABLE_SIZE  (-8)
#define SQLITE_FMT_ERR_BAD_PAGE_TYPE    (-9)
#define SQLITE_FMT_ERR_BAD_CELL_PTR     (-10)
#define SQLITE_FMT_ERR_BAD_FREEBLOCK    (-11)
#define SQLITE_FMT_ERR_BAD_VARINT       (-12)
#define SQLITE_FMT_ERR_BAD_SERIAL_TYPE  (-13)
#define SQLITE_FMT_ERR_BAD_RECORD       (-14)
#define SQLITE_FMT_ERR_OVERFLOW         (-15)
#define SQLITE_FMT_ERR_BOUNDS           (-16)
#define SQLITE_FMT_ERR_CAPACITY         (-17)
#define SQLITE_FMT_ERR_NOT_FOUND        (-18)
#define SQLITE_FMT_ERR_TYPE_MISMATCH    (-19)

/* ---- SQLite 3 format constants ---- */

#define SQLITE_DB_HEADER_SIZE           100u
#define SQLITE_MAGIC_LEN                16u
#define SQLITE_MIN_PAGE_SIZE            512u
#define SQLITE_MAX_PAGE_SIZE            65536u
#define SQLITE_MIN_USABLE_SIZE          480u
#define SQLITE_MAX_FRAG_BYTES           60u

#define SQLITE_ENCODING_UTF8            1u
#define SQLITE_ENCODING_UTF16LE         2u
#define SQLITE_ENCODING_UTF16BE         3u

#define SQLITE_BTREE_INTERIOR_INDEX     0x02u
#define SQLITE_BTREE_INTERIOR_TABLE     0x05u
#define SQLITE_BTREE_LEAF_INDEX         0x0Au
#define SQLITE_BTREE_LEAF_TABLE         0x0Du

#define SQLITE_BTREE_LEAF_HDR_SIZE      8u
#define SQLITE_BTREE_INTERIOR_HDR_SIZE  12u

/* Serial type kinds */
#define SQLITE_ST_KIND_NULL             0u
#define SQLITE_ST_KIND_INT              1u
#define SQLITE_ST_KIND_FLOAT            2u
#define SQLITE_ST_KIND_CONST_ZERO       3u
#define SQLITE_ST_KIND_CONST_ONE        4u
#define SQLITE_ST_KIND_RESERVED         5u
#define SQLITE_ST_KIND_BLOB             6u
#define SQLITE_ST_KIND_TEXT             7u

#define SQLITE_FMT_MAX_FREEBLOCKS       4096u
#define SQLITE_FMT_MAX_RECORD_COLS      1024u

/* "SQLite format 3\0" */
static const BYTE g_sqlite_magic[SQLITE_MAGIC_LEN] = {
    0x53u, 0x51u, 0x4Cu, 0x69u, 0x74u, 0x65u, 0x20u, 0x66u,
    0x6Fu, 0x72u, 0x6Du, 0x61u, 0x74u, 0x20u, 0x33u, 0x00u
};

/* ---- Public structures (explicit widths, wasm32 ILP32 safe) ---- */

typedef struct SqliteDbHeader {
    DWORD page_size;
    DWORD usable_size;
    BYTE  write_version;
    BYTE  read_version;
    BYTE  reserved_bytes;
    BYTE  max_payload_frac;
    BYTE  min_payload_frac;
    BYTE  leaf_payload_frac;
    BYTE  pad0[2];
    DWORD change_counter;
    DWORD db_size_pages;
    DWORD freelist_trunk_page;
    DWORD freelist_page_count;
    DWORD schema_cookie;
    DWORD schema_format;
    DWORD default_cache_size;
    DWORD largest_root_page;
    DWORD text_encoding;
    DWORD user_version;
    DWORD incremental_vacuum;
    DWORD app_id;
    DWORD version_valid_for;
    DWORD sqlite_version_number;
    DWORD reserved_nonzero_bytes;
} SqliteDbHeader;

typedef struct SqliteBtreeHeader {
    BYTE  page_type;
    BYTE  is_interior;
    BYTE  is_table;
    BYTE  fragmented_bytes;
    DWORD header_offset;
    DWORD header_size;
    DWORD first_freeblock;
    DWORD cell_count;
    DWORD cell_content_start;
    DWORD rightmost_ptr;
    DWORD cell_ptr_array_offset;
    DWORD unallocated_bytes;
} SqliteBtreeHeader;

typedef struct SqliteLeafTableCell {
    DWORD payload_size;
    DWORD header_len;
    DWORD local_payload_size;
    DWORD overflow_bytes;
    DWORD payload_offset;
    DWORD overflow_page;
    DWORD total_cell_size;
    INT64 rowid;
} SqliteLeafTableCell;

typedef struct SqliteInteriorTableCell {
    DWORD left_child_page;
    DWORD total_cell_size;
    INT64 rowid;
} SqliteInteriorTableCell;

typedef struct SqliteIndexCell {
    DWORD left_child_page;
    DWORD payload_size;
    DWORD header_len;
    DWORD local_payload_size;
    DWORD overflow_bytes;
    DWORD payload_offset;
    DWORD overflow_page;
    DWORD total_cell_size;
} SqliteIndexCell;

typedef struct SqliteRecordColumn {
    QWORD serial_type;
    DWORD kind;
    DWORD body_offset;
    DWORD body_size;
} SqliteRecordColumn;

/* Static parsed-state scratch for convenience APIs */
static SqliteDbHeader     g_last_db_hdr;
static SqliteBtreeHeader  g_last_btree_hdr;
static SqliteRecordColumn g_last_rec_cols[SQLITE_FMT_MAX_RECORD_COLS];

/* ---- Freestanding internal helpers (no libc imports) ---- */

INTERNAL void sq_mem_zero(BYTE *dst, DWORD len) {
    DWORD i;
    if (!dst) return;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void sq_mem_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    if (!dst || !src || len == 0u) return;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL int sq_mem_eq(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    if (!a || !b) return 0;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) return 0;
    }
    return 1;
}

INTERNAL DWORD sq_read_be16(const BYTE *p) {
    return ((DWORD)p[0] << 8) | (DWORD)p[1];
}

INTERNAL DWORD sq_read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL DWORD sq_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

INTERNAL QWORD sq_read_be48(const BYTE *p) {
    return ((QWORD)p[0] << 40) |
           ((QWORD)p[1] << 32) |
           ((QWORD)p[2] << 24) |
           ((QWORD)p[3] << 16) |
           ((QWORD)p[4] << 8)  |
           (QWORD)p[5];
}

INTERNAL QWORD sq_read_be64(const BYTE *p) {
    return ((QWORD)p[0] << 56) |
           ((QWORD)p[1] << 48) |
           ((QWORD)p[2] << 40) |
           ((QWORD)p[3] << 32) |
           ((QWORD)p[4] << 24) |
           ((QWORD)p[5] << 16) |
           ((QWORD)p[6] << 8)  |
           (QWORD)p[7];
}

INTERNAL void sq_write_be16(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void sq_write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL int sq_is_valid_page_size(DWORD page_size) {
    if (page_size < SQLITE_MIN_PAGE_SIZE || page_size > SQLITE_MAX_PAGE_SIZE) {
        return 0;
    }
    return (page_size & (page_size - 1u)) == 0u;
}

INTERNAL double sq_bits_to_f64(QWORD bits) {
    union {
        QWORD  u;
        double d;
    } conv;
    conv.u = bits;
    return conv.d;
}

/* ---- Module metadata & scratch access ---- */

WASM_EXPORT DWORD sqlite_fmt_abi_version(void) {
    return SQLITE_FMT_ABI_VERSION;
}

WASM_EXPORT BYTE *sqlite_fmt_get_scratch(void) {
    return g_sq_scratch;
}

WASM_EXPORT DWORD sqlite_fmt_scratch_size(void) {
    return SQLITE_FMT_SCRATCH_SIZE;
}

WASM_EXPORT void sqlite_fmt_reset_state(void) {
    sq_mem_zero((BYTE *)&g_last_db_hdr, (DWORD)sizeof(g_last_db_hdr));
    sq_mem_zero((BYTE *)&g_last_btree_hdr, (DWORD)sizeof(g_last_btree_hdr));
    sq_mem_zero(g_sq_scratch, 256u);
}

/* ---- 1. SQLite Huffman-free big-endian 1-9 byte varint codec ---- */

/*
 * Decodes a 1-9 byte SQLite big-endian varint from buf[0..len-1].
 * Bytes 0..7 contribute 7 bits each (MSB 0x80 = continue).
 * Byte 8 (if reached) contributes all 8 bits.
 */
WASM_EXPORT INT32 sqlite_fmt_varint_decode(
    const BYTE *buf,
    DWORD len,
    QWORD *out_val,
    DWORD *out_consumed
) {
    QWORD val = 0u;
    DWORD i;
    BYTE b;

    if (!buf || len == 0u) {
        return SQLITE_FMT_ERR_BADARGS;
    }

    for (i = 0u; i < 8u; i++) {
        if (i >= len) {
            return SQLITE_FMT_ERR_TRUNCATED;
        }
        b = buf[i];
        val = (val << 7) | (QWORD)(b & 0x7Fu);
        if ((b & 0x80u) == 0u) {
            if (out_val) *out_val = val;
            if (out_consumed) *out_consumed = i + 1u;
            return SQLITE_FMT_OK;
        }
    }

    /* 9th byte carries all 8 bits with no continuation bit. */
    if (8u >= len) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }
    val = (val << 8) | (QWORD)buf[8];
    if (out_val) *out_val = val;
    if (out_consumed) *out_consumed = 9u;
    return SQLITE_FMT_OK;
}

WASM_EXPORT DWORD sqlite_fmt_varint_size_of(QWORD val) {
    if (val <= 0x7Full)                return 1u;
    if (val <= 0x3FFFull)              return 2u;
    if (val <= 0x1FFFFFull)            return 3u;
    if (val <= 0x0FFFFFFFull)          return 4u;
    if (val <= 0x07FFFFFFFFull)        return 5u;
    if (val <= 0x03FFFFFFFFFFull)      return 6u;
    if (val <= 0x01FFFFFFFFFFFFull)    return 7u;
    if (val <= 0x00FFFFFFFFFFFFFFull)  return 8u;
    return 9u;
}

WASM_EXPORT INT32 sqlite_fmt_varint_encode(
    QWORD val,
    BYTE *out,
    DWORD out_len,
    DWORD *out_written
) {
    DWORD needed;
    DWORD i;
    BYTE tmp[9];

    if (!out) {
        return SQLITE_FMT_ERR_BADARGS;
    }

    needed = sqlite_fmt_varint_size_of(val);
    if (out_len < needed) {
        return SQLITE_FMT_ERR_CAPACITY;
    }

    if (needed == 9u) {
        /* 9th byte holds bits 0..7; preceding 8 bytes hold 7 bits each. */
        tmp[8] = (BYTE)(val & 0xFFu);
        val >>= 8;
        for (i = 8u; i > 0u; i--) {
            tmp[i - 1u] = (BYTE)((val & 0x7Fu) | 0x80u);
            val >>= 7;
        }
    } else {
        for (i = needed; i > 0u; i--) {
            BYTE b = (BYTE)(val & 0x7Fu);
            if (i != needed) {
                b |= 0x80u;
            }
            tmp[i - 1u] = b;
            val >>= 7;
        }
    }

    sq_mem_copy(out, tmp, needed);
    if (out_written) *out_written = needed;
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_varint_encode_parts(
    DWORD lo,
    DWORD hi,
    BYTE *out,
    DWORD out_len
) {
    QWORD val = ((QWORD)hi << 32) | (QWORD)lo;
    DWORD written = 0u;
    INT32 rc = sqlite_fmt_varint_encode(val, out, out_len, &written);
    if (rc != SQLITE_FMT_OK) return rc;
    return (INT32)written;
}

WASM_EXPORT INT32 sqlite_fmt_varint_read_len(const BYTE *buf, DWORD len) {
    QWORD v = 0u;
    DWORD n = 0u;
    INT32 rc = sqlite_fmt_varint_decode(buf, len, &v, &n);
    if (rc != SQLITE_FMT_OK) return rc;
    return (INT32)n;
}

WASM_EXPORT DWORD sqlite_fmt_varint_decode_lo(const BYTE *buf, DWORD len) {
    QWORD v = 0u;
    if (sqlite_fmt_varint_decode(buf, len, &v, NULL) != SQLITE_FMT_OK) {
        return 0u;
    }
    return (DWORD)(v & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD sqlite_fmt_varint_decode_hi(const BYTE *buf, DWORD len) {
    QWORD v = 0u;
    if (sqlite_fmt_varint_decode(buf, len, &v, NULL) != SQLITE_FMT_OK) {
        return 0u;
    }
    return (DWORD)(v >> 32);
}

/* ---- 2. 100-byte SQLite 3 database header parser & validator ---- */

WASM_EXPORT INT32 sqlite_fmt_parse_db_header(
    const BYTE *buf,
    DWORD len,
    SqliteDbHeader *out
) {
    DWORD raw_page_size;
    DWORD page_size;
    DWORD usable_size;
    DWORD i;
    DWORD nonzero = 0u;
    BYTE wver;
    BYTE rver;
    BYTE reserved;
    BYTE max_frac;
    BYTE min_frac;
    BYTE leaf_frac;
    DWORD encoding;
    SqliteDbHeader hdr;

    if (!buf) {
        return SQLITE_FMT_ERR_BADARGS;
    }
    if (len < SQLITE_DB_HEADER_SIZE) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }
    if (!sq_mem_eq(buf, g_sqlite_magic, SQLITE_MAGIC_LEN)) {
        return SQLITE_FMT_ERR_BAD_MAGIC;
    }

    raw_page_size = sq_read_be16(buf + 16u);
    page_size = (raw_page_size == 1u) ? 65536u : raw_page_size;
    if (!sq_is_valid_page_size(page_size)) {
        return SQLITE_FMT_ERR_BAD_PAGE_SIZE;
    }

    wver = buf[18];
    rver = buf[19];
    if ((wver != 1u && wver != 2u) || (rver != 1u && rver != 2u)) {
        return SQLITE_FMT_ERR_BAD_VERSION;
    }

    reserved = buf[20];
    if (reserved >= page_size) {
        return SQLITE_FMT_ERR_BAD_USABLE_SIZE;
    }
    usable_size = page_size - (DWORD)reserved;
    if (usable_size < SQLITE_MIN_USABLE_SIZE) {
        return SQLITE_FMT_ERR_BAD_USABLE_SIZE;
    }

    max_frac  = buf[21];
    min_frac  = buf[22];
    leaf_frac = buf[23];
    if (max_frac != 64u || min_frac != 32u || leaf_frac != 32u) {
        return SQLITE_FMT_ERR_BAD_PAYLOAD_FRAC;
    }

    encoding = sq_read_be32(buf + 56u);
    if (encoding != SQLITE_ENCODING_UTF8 &&
        encoding != SQLITE_ENCODING_UTF16LE &&
        encoding != SQLITE_ENCODING_UTF16BE) {
        return SQLITE_FMT_ERR_BAD_ENCODING;
    }

    for (i = 72u; i < 92u; i++) {
        if (buf[i] != 0u) {
            nonzero++;
        }
    }

    sq_mem_zero((BYTE *)&hdr, (DWORD)sizeof(hdr));
    hdr.page_size              = page_size;
    hdr.usable_size            = usable_size;
    hdr.write_version          = wver;
    hdr.read_version           = rver;
    hdr.reserved_bytes         = reserved;
    hdr.max_payload_frac       = max_frac;
    hdr.min_payload_frac       = min_frac;
    hdr.leaf_payload_frac      = leaf_frac;
    hdr.change_counter         = sq_read_be32(buf + 24u);
    hdr.db_size_pages          = sq_read_be32(buf + 28u);
    hdr.freelist_trunk_page    = sq_read_be32(buf + 32u);
    hdr.freelist_page_count    = sq_read_be32(buf + 36u);
    hdr.schema_cookie          = sq_read_be32(buf + 40u);
    hdr.schema_format          = sq_read_be32(buf + 44u);
    hdr.default_cache_size     = sq_read_be32(buf + 48u);
    hdr.largest_root_page      = sq_read_be32(buf + 52u);
    hdr.text_encoding          = encoding;
    hdr.user_version           = sq_read_be32(buf + 60u);
    hdr.incremental_vacuum     = sq_read_be32(buf + 64u);
    hdr.app_id                 = sq_read_be32(buf + 68u);
    hdr.version_valid_for      = sq_read_be32(buf + 92u);
    hdr.sqlite_version_number  = sq_read_be32(buf + 96u);
    hdr.reserved_nonzero_bytes = nonzero;

    sq_mem_copy((BYTE *)&g_last_db_hdr, (const BYTE *)&hdr, (DWORD)sizeof(hdr));
    if (out) {
        sq_mem_copy((BYTE *)out, (const BYTE *)&hdr, (DWORD)sizeof(hdr));
    }
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_validate_db_header(const BYTE *buf, DWORD len) {
    return sqlite_fmt_parse_db_header(buf, len, NULL);
}

WASM_EXPORT INT32 sqlite_fmt_build_db_header(
    const SqliteDbHeader *hdr,
    BYTE *out,
    DWORD out_len
) {
    DWORD raw_page_size;

    if (!hdr || !out) {
        return SQLITE_FMT_ERR_BADARGS;
    }
    if (out_len < SQLITE_DB_HEADER_SIZE) {
        return SQLITE_FMT_ERR_CAPACITY;
    }
    if (!sq_is_valid_page_size(hdr->page_size)) {
        return SQLITE_FMT_ERR_BAD_PAGE_SIZE;
    }
    if ((hdr->write_version != 1u && hdr->write_version != 2u) ||
        (hdr->read_version != 1u && hdr->read_version != 2u)) {
        return SQLITE_FMT_ERR_BAD_VERSION;
    }
    if ((DWORD)hdr->reserved_bytes >= hdr->page_size ||
        (hdr->page_size - (DWORD)hdr->reserved_bytes) < SQLITE_MIN_USABLE_SIZE) {
        return SQLITE_FMT_ERR_BAD_USABLE_SIZE;
    }
    if (hdr->text_encoding != SQLITE_ENCODING_UTF8 &&
        hdr->text_encoding != SQLITE_ENCODING_UTF16LE &&
        hdr->text_encoding != SQLITE_ENCODING_UTF16BE) {
        return SQLITE_FMT_ERR_BAD_ENCODING;
    }

    sq_mem_zero(out, SQLITE_DB_HEADER_SIZE);
    sq_mem_copy(out, g_sqlite_magic, SQLITE_MAGIC_LEN);

    raw_page_size = (hdr->page_size == 65536u) ? 1u : hdr->page_size;
    sq_write_be16(out + 16u, raw_page_size);
    out[18] = hdr->write_version;
    out[19] = hdr->read_version;
    out[20] = hdr->reserved_bytes;
    out[21] = 64u;
    out[22] = 32u;
    out[23] = 32u;
    sq_write_be32(out + 24u, hdr->change_counter);
    sq_write_be32(out + 28u, hdr->db_size_pages);
    sq_write_be32(out + 32u, hdr->freelist_trunk_page);
    sq_write_be32(out + 36u, hdr->freelist_page_count);
    sq_write_be32(out + 40u, hdr->schema_cookie);
    sq_write_be32(out + 44u, hdr->schema_format ? hdr->schema_format : 4u);
    sq_write_be32(out + 48u, hdr->default_cache_size);
    sq_write_be32(out + 52u, hdr->largest_root_page);
    sq_write_be32(out + 56u, hdr->text_encoding);
    sq_write_be32(out + 60u, hdr->user_version);
    sq_write_be32(out + 64u, hdr->incremental_vacuum);
    sq_write_be32(out + 68u, hdr->app_id);
    sq_write_be32(out + 92u, hdr->version_valid_for);
    sq_write_be32(out + 96u, hdr->sqlite_version_number);
    return SQLITE_FMT_OK;
}

/* Direct scalar getters for the 100-byte database header (0 on invalid) */

WASM_EXPORT DWORD sqlite_fmt_db_header_page_size(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.page_size;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_usable_size(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.usable_size;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_write_version(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return (DWORD)hdr.write_version;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_read_version(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return (DWORD)hdr.read_version;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_reserved_bytes(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return (DWORD)hdr.reserved_bytes;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_change_counter(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.change_counter;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_db_size_pages(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.db_size_pages;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_freelist_trunk(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.freelist_trunk_page;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_freelist_count(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.freelist_page_count;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_schema_cookie(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.schema_cookie;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_schema_format(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.schema_format;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_encoding(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.text_encoding;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_user_version(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.user_version;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_app_id(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.app_id;
}

WASM_EXPORT DWORD sqlite_fmt_db_header_version_number(const BYTE *buf, DWORD len) {
    SqliteDbHeader hdr;
    if (sqlite_fmt_parse_db_header(buf, len, &hdr) != SQLITE_FMT_OK) return 0u;
    return hdr.sqlite_version_number;
}

/* ---- 3. B-tree page header parser & freeblock walker ---- */

WASM_EXPORT DWORD sqlite_fmt_btree_header_size(BYTE page_type) {
    switch (page_type) {
    case SQLITE_BTREE_INTERIOR_INDEX:
    case SQLITE_BTREE_INTERIOR_TABLE:
        return SQLITE_BTREE_INTERIOR_HDR_SIZE;
    case SQLITE_BTREE_LEAF_INDEX:
    case SQLITE_BTREE_LEAF_TABLE:
        return SQLITE_BTREE_LEAF_HDR_SIZE;
    default:
        return 0u;
    }
}

WASM_EXPORT INT32 sqlite_fmt_parse_btree_header(
    const BYTE *page,
    DWORD page_len,
    DWORD is_page1,
    DWORD usable_size,
    SqliteBtreeHeader *out
) {
    DWORD hdr_off;
    DWORD hdr_size;
    BYTE ptype;
    DWORD first_fb;
    DWORD cell_count;
    DWORD content_start;
    BYTE frag_bytes;
    DWORD rightmost = 0u;
    DWORD ptr_array_off;
    DWORD ptr_array_end;
    DWORD limit;
    SqliteBtreeHeader hdr;

    if (!page) {
        return SQLITE_FMT_ERR_BADARGS;
    }

    hdr_off = is_page1 ? SQLITE_DB_HEADER_SIZE : 0u;
    if (page_len < hdr_off + SQLITE_BTREE_LEAF_HDR_SIZE) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }

    ptype = page[hdr_off];
    hdr_size = sqlite_fmt_btree_header_size(ptype);
    if (hdr_size == 0u) {
        return SQLITE_FMT_ERR_BAD_PAGE_TYPE;
    }
    if (page_len < hdr_off + hdr_size) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }

    limit = (usable_size == 0u) ? page_len : usable_size;
    if (limit > page_len || limit < SQLITE_MIN_USABLE_SIZE) {
        if (usable_size != 0u) {
            return SQLITE_FMT_ERR_BAD_USABLE_SIZE;
        }
        limit = page_len;
    }

    first_fb      = sq_read_be16(page + hdr_off + 1u);
    cell_count    = sq_read_be16(page + hdr_off + 3u);
    content_start = sq_read_be16(page + hdr_off + 5u);
    if (content_start == 0u) {
        content_start = 65536u;
    }
    frag_bytes = page[hdr_off + 7u];

    if (hdr_size == SQLITE_BTREE_INTERIOR_HDR_SIZE) {
        rightmost = sq_read_be32(page + hdr_off + 8u);
    }

    ptr_array_off = hdr_off + hdr_size;
    ptr_array_end = ptr_array_off + cell_count * 2u;
    if (ptr_array_end < ptr_array_off || ptr_array_end > content_start || content_start > limit) {
        return SQLITE_FMT_ERR_BOUNDS;
    }
    if (first_fb != 0u && (first_fb < content_start || first_fb + 4u > limit)) {
        return SQLITE_FMT_ERR_BAD_FREEBLOCK;
    }

    sq_mem_zero((BYTE *)&hdr, (DWORD)sizeof(hdr));
    hdr.page_type             = ptype;
    hdr.is_interior           = (hdr_size == SQLITE_BTREE_INTERIOR_HDR_SIZE) ? 1u : 0u;
    hdr.is_table              = (ptype == SQLITE_BTREE_INTERIOR_TABLE || ptype == SQLITE_BTREE_LEAF_TABLE) ? 1u : 0u;
    hdr.fragmented_bytes      = frag_bytes;
    hdr.header_offset         = hdr_off;
    hdr.header_size           = hdr_size;
    hdr.first_freeblock       = first_fb;
    hdr.cell_count            = cell_count;
    hdr.cell_content_start    = content_start;
    hdr.rightmost_ptr         = rightmost;
    hdr.cell_ptr_array_offset = ptr_array_off;
    hdr.unallocated_bytes     = content_start - ptr_array_end;

    sq_mem_copy((BYTE *)&g_last_btree_hdr, (const BYTE *)&hdr, (DWORD)sizeof(hdr));
    if (out) {
        sq_mem_copy((BYTE *)out, (const BYTE *)&hdr, (DWORD)sizeof(hdr));
    }
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_btree_get_cell_ptr(
    const BYTE *page,
    DWORD page_len,
    DWORD is_page1,
    DWORD index,
    DWORD *out_offset
) {
    SqliteBtreeHeader hdr;
    INT32 rc;
    DWORD ptr_off;
    DWORD cell_off;

    if (!page || !out_offset) {
        return SQLITE_FMT_ERR_BADARGS;
    }
    rc = sqlite_fmt_parse_btree_header(page, page_len, is_page1, 0u, &hdr);
    if (rc != SQLITE_FMT_OK) return rc;
    if (index >= hdr.cell_count) {
        return SQLITE_FMT_ERR_BOUNDS;
    }
    ptr_off = hdr.cell_ptr_array_offset + index * 2u;
    cell_off = sq_read_be16(page + ptr_off);
    *out_offset = cell_off;
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_btree_validate_cell_ptrs(
    const BYTE *page,
    DWORD page_len,
    DWORD is_page1,
    DWORD usable_size
) {
    SqliteBtreeHeader hdr;
    INT32 rc;
    DWORD limit;
    DWORD i;
    DWORD cell_off;

    rc = sqlite_fmt_parse_btree_header(page, page_len, is_page1, usable_size, &hdr);
    if (rc != SQLITE_FMT_OK) return rc;

    limit = (usable_size == 0u) ? page_len : usable_size;
    for (i = 0u; i < hdr.cell_count; i++) {
        cell_off = sq_read_be16(page + hdr.cell_ptr_array_offset + i * 2u);
        if (cell_off < hdr.cell_content_start || cell_off >= limit) {
            return SQLITE_FMT_ERR_BAD_CELL_PTR;
        }
    }
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_btree_walk_freeblocks(
    const BYTE *page,
    DWORD page_len,
    DWORD is_page1,
    DWORD usable_size,
    DWORD *out_count,
    DWORD *out_total_bytes
) {
    SqliteBtreeHeader hdr;
    INT32 rc;
    DWORD limit;
    DWORD cur;
    DWORD count = 0u;
    DWORD total = 0u;

    rc = sqlite_fmt_parse_btree_header(page, page_len, is_page1, usable_size, &hdr);
    if (rc != SQLITE_FMT_OK) return rc;

    limit = (usable_size == 0u) ? page_len : usable_size;
    cur = hdr.first_freeblock;

    while (cur != 0u) {
        DWORD next_fb;
        DWORD fb_size;

        if (count >= SQLITE_FMT_MAX_FREEBLOCKS) {
            return SQLITE_FMT_ERR_BAD_FREEBLOCK;
        }
        if (cur < hdr.cell_content_start || cur > limit - 4u) {
            return SQLITE_FMT_ERR_BAD_FREEBLOCK;
        }
        next_fb = sq_read_be16(page + cur);
        fb_size = sq_read_be16(page + cur + 2u);
        if (fb_size < 4u || cur + fb_size > limit) {
            return SQLITE_FMT_ERR_BAD_FREEBLOCK;
        }
        /* SQLite requires freeblocks to be sorted in strictly ascending order
         * with no overlap (next_fb > cur + fb_size when non-zero). */
        if (next_fb != 0u && next_fb <= cur + fb_size) {
            return SQLITE_FMT_ERR_BAD_FREEBLOCK;
        }

        total += fb_size;
        count++;
        cur = next_fb;
    }

    if (out_count) *out_count = count;
    if (out_total_bytes) *out_total_bytes = total;
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_btree_total_free_bytes(
    const BYTE *page,
    DWORD page_len,
    DWORD is_page1,
    DWORD usable_size,
    DWORD *out_total
) {
    SqliteBtreeHeader hdr;
    DWORD fb_count = 0u;
    DWORD fb_bytes = 0u;
    INT32 rc;

    rc = sqlite_fmt_parse_btree_header(page, page_len, is_page1, usable_size, &hdr);
    if (rc != SQLITE_FMT_OK) return rc;
    rc = sqlite_fmt_btree_walk_freeblocks(page, page_len, is_page1, usable_size, &fb_count, &fb_bytes);
    if (rc != SQLITE_FMT_OK) return rc;

    if (out_total) {
        *out_total = hdr.unallocated_bytes + fb_bytes + (DWORD)hdr.fragmented_bytes;
    }
    return SQLITE_FMT_OK;
}

/* Convenience scalar getters for the last parsed B-tree header */

WASM_EXPORT DWORD sqlite_fmt_btree_last_type(void) {
    return (DWORD)g_last_btree_hdr.page_type;
}

WASM_EXPORT DWORD sqlite_fmt_btree_last_cell_count(void) {
    return g_last_btree_hdr.cell_count;
}

WASM_EXPORT DWORD sqlite_fmt_btree_last_content_start(void) {
    return g_last_btree_hdr.cell_content_start;
}

WASM_EXPORT DWORD sqlite_fmt_btree_last_first_freeblock(void) {
    return g_last_btree_hdr.first_freeblock;
}

WASM_EXPORT DWORD sqlite_fmt_btree_last_fragmented(void) {
    return (DWORD)g_last_btree_hdr.fragmented_bytes;
}

WASM_EXPORT DWORD sqlite_fmt_btree_last_rightmost(void) {
    return g_last_btree_hdr.rightmost_ptr;
}

WASM_EXPORT DWORD sqlite_fmt_btree_last_unallocated(void) {
    return g_last_btree_hdr.unallocated_bytes;
}

/* ---- 4. Cell payload overflow threshold calculator & cell parsers ---- */

WASM_EXPORT DWORD sqlite_fmt_leaf_table_max_local(DWORD usable_size) {
    if (usable_size < SQLITE_MIN_USABLE_SIZE) return 0u;
    return usable_size - 35u;
}

WASM_EXPORT DWORD sqlite_fmt_leaf_table_min_local(DWORD usable_size) {
    if (usable_size < SQLITE_MIN_USABLE_SIZE) return 0u;
    return ((usable_size - 12u) * 32u) / 255u - 23u;
}

WASM_EXPORT DWORD sqlite_fmt_index_max_local(DWORD usable_size) {
    if (usable_size < SQLITE_MIN_USABLE_SIZE) return 0u;
    return ((usable_size - 12u) * 64u) / 255u - 23u;
}

WASM_EXPORT DWORD sqlite_fmt_index_min_local(DWORD usable_size) {
    return sqlite_fmt_leaf_table_min_local(usable_size);
}

/*
 * Computes how many payload bytes are stored locally on the B-tree page
 * before spilling to overflow pages. Returns 0 for invalid page_type or
 * usable_size < 480.
 */
WASM_EXPORT DWORD sqlite_fmt_cell_local_payload(
    BYTE page_type,
    DWORD usable_size,
    DWORD payload_size
) {
    DWORD x;
    DWORD m;
    DWORD k;

    if (usable_size < SQLITE_MIN_USABLE_SIZE) {
        return 0u;
    }

    if (page_type == SQLITE_BTREE_LEAF_TABLE) {
        x = usable_size - 35u;
    } else if (page_type == SQLITE_BTREE_LEAF_INDEX ||
               page_type == SQLITE_BTREE_INTERIOR_INDEX) {
        x = ((usable_size - 12u) * 64u) / 255u - 23u;
    } else {
        return 0u;
    }

    if (payload_size <= x) {
        return payload_size;
    }

    m = ((usable_size - 12u) * 32u) / 255u - 23u;
    k = m + ((payload_size - m) % (usable_size - 4u));
    return (k <= x) ? k : m;
}

WASM_EXPORT DWORD sqlite_fmt_cell_overflow_bytes(
    BYTE page_type,
    DWORD usable_size,
    DWORD payload_size
) {
    DWORD local;
    if (usable_size < SQLITE_MIN_USABLE_SIZE) return 0u;
    if (page_type != SQLITE_BTREE_LEAF_TABLE &&
        page_type != SQLITE_BTREE_LEAF_INDEX &&
        page_type != SQLITE_BTREE_INTERIOR_INDEX) {
        return 0u;
    }
    local = sqlite_fmt_cell_local_payload(page_type, usable_size, payload_size);
    return (payload_size > local) ? (payload_size - local) : 0u;
}

WASM_EXPORT DWORD sqlite_fmt_cell_overflow_pages(
    BYTE page_type,
    DWORD usable_size,
    DWORD payload_size
) {
    DWORD ovf = sqlite_fmt_cell_overflow_bytes(page_type, usable_size, payload_size);
    DWORD per_page;
    if (ovf == 0u) return 0u;
    per_page = usable_size - 4u;
    return (ovf + per_page - 1u) / per_page;
}

WASM_EXPORT INT32 sqlite_fmt_parse_leaf_table_cell(
    const BYTE *page,
    DWORD page_len,
    DWORD cell_offset,
    DWORD usable_size,
    SqliteLeafTableCell *out
) {
    DWORD pos = cell_offset;
    QWORD payload_q = 0u;
    QWORD rowid_q = 0u;
    DWORD n1 = 0u;
    DWORD n2 = 0u;
    DWORD payload_size;
    DWORD local;
    DWORD ovf_bytes;
    DWORD ovf_page = 0u;
    DWORD cell_end;
    INT32 rc;

    if (!page || cell_offset >= page_len || usable_size < SQLITE_MIN_USABLE_SIZE) {
        return SQLITE_FMT_ERR_BADARGS;
    }

    rc = sqlite_fmt_varint_decode(page + pos, page_len - pos, &payload_q, &n1);
    if (rc != SQLITE_FMT_OK) return rc;
    if (payload_q > 0xFFFFFFFFull) return SQLITE_FMT_ERR_OVERFLOW;
    pos += n1;

    rc = sqlite_fmt_varint_decode(page + pos, page_len - pos, &rowid_q, &n2);
    if (rc != SQLITE_FMT_OK) return rc;
    pos += n2;

    payload_size = (DWORD)payload_q;
    local = sqlite_fmt_cell_local_payload(SQLITE_BTREE_LEAF_TABLE, usable_size, payload_size);
    ovf_bytes = payload_size - local;

    if (pos + local < pos || pos + local > page_len) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }
    cell_end = pos + local;

    if (ovf_bytes > 0u) {
        if (cell_end + 4u < cell_end || cell_end + 4u > page_len) {
            return SQLITE_FMT_ERR_TRUNCATED;
        }
        ovf_page = sq_read_be32(page + cell_end);
        cell_end += 4u;
    }

    if (out) {
        out->payload_size       = payload_size;
        out->header_len         = n1 + n2;
        out->local_payload_size = local;
        out->overflow_bytes     = ovf_bytes;
        out->payload_offset     = pos;
        out->overflow_page      = ovf_page;
        out->total_cell_size    = cell_end - cell_offset;
        out->rowid              = (INT64)rowid_q;
    }
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_parse_interior_table_cell(
    const BYTE *page,
    DWORD page_len,
    DWORD cell_offset,
    SqliteInteriorTableCell *out
) {
    DWORD left_child;
    QWORD rowid_q = 0u;
    DWORD n = 0u;
    INT32 rc;

    if (!page || cell_offset >= page_len) {
        return SQLITE_FMT_ERR_BADARGS;
    }
    if (page_len - cell_offset < 5u) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }

    left_child = sq_read_be32(page + cell_offset);
    rc = sqlite_fmt_varint_decode(
        page + cell_offset + 4u,
        page_len - (cell_offset + 4u),
        &rowid_q,
        &n
    );
    if (rc != SQLITE_FMT_OK) return rc;

    if (out) {
        out->left_child_page = left_child;
        out->total_cell_size = 4u + n;
        out->rowid           = (INT64)rowid_q;
    }
    return SQLITE_FMT_OK;
}

INTERNAL INT32 sq_parse_index_cell_common(
    const BYTE *page,
    DWORD page_len,
    DWORD cell_offset,
    DWORD usable_size,
    BYTE page_type,
    SqliteIndexCell *out
) {
    DWORD pos = cell_offset;
    DWORD left_child = 0u;
    QWORD payload_q = 0u;
    DWORD n = 0u;
    DWORD payload_size;
    DWORD local;
    DWORD ovf_bytes;
    DWORD ovf_page = 0u;
    DWORD cell_end;
    INT32 rc;

    if (!page || cell_offset >= page_len || usable_size < SQLITE_MIN_USABLE_SIZE) {
        return SQLITE_FMT_ERR_BADARGS;
    }

    if (page_type == SQLITE_BTREE_INTERIOR_INDEX) {
        if (page_len - pos < 5u) {
            return SQLITE_FMT_ERR_TRUNCATED;
        }
        left_child = sq_read_be32(page + pos);
        pos += 4u;
    }

    rc = sqlite_fmt_varint_decode(page + pos, page_len - pos, &payload_q, &n);
    if (rc != SQLITE_FMT_OK) return rc;
    if (payload_q > 0xFFFFFFFFull) return SQLITE_FMT_ERR_OVERFLOW;
    pos += n;

    payload_size = (DWORD)payload_q;
    local = sqlite_fmt_cell_local_payload(page_type, usable_size, payload_size);
    ovf_bytes = payload_size - local;

    if (pos + local < pos || pos + local > page_len) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }
    cell_end = pos + local;

    if (ovf_bytes > 0u) {
        if (cell_end + 4u < cell_end || cell_end + 4u > page_len) {
            return SQLITE_FMT_ERR_TRUNCATED;
        }
        ovf_page = sq_read_be32(page + cell_end);
        cell_end += 4u;
    }

    if (out) {
        out->left_child_page    = left_child;
        out->payload_size       = payload_size;
        out->header_len         = pos - cell_offset;
        out->local_payload_size = local;
        out->overflow_bytes     = ovf_bytes;
        out->payload_offset     = pos;
        out->overflow_page      = ovf_page;
        out->total_cell_size    = cell_end - cell_offset;
    }
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_parse_leaf_index_cell(
    const BYTE *page,
    DWORD page_len,
    DWORD cell_offset,
    DWORD usable_size,
    SqliteIndexCell *out
) {
    return sq_parse_index_cell_common(
        page, page_len, cell_offset, usable_size, SQLITE_BTREE_LEAF_INDEX, out
    );
}

WASM_EXPORT INT32 sqlite_fmt_parse_interior_index_cell(
    const BYTE *page,
    DWORD page_len,
    DWORD cell_offset,
    DWORD usable_size,
    SqliteIndexCell *out
) {
    return sq_parse_index_cell_common(
        page, page_len, cell_offset, usable_size, SQLITE_BTREE_INTERIOR_INDEX, out
    );
}

/* ---- 5. Record header & serial type size/decoder ---- */

WASM_EXPORT DWORD sqlite_fmt_serial_type_kind(QWORD serial_type) {
    if (serial_type == 0u) return SQLITE_ST_KIND_NULL;
    if (serial_type >= 1u && serial_type <= 6u) return SQLITE_ST_KIND_INT;
    if (serial_type == 7u) return SQLITE_ST_KIND_FLOAT;
    if (serial_type == 8u) return SQLITE_ST_KIND_CONST_ZERO;
    if (serial_type == 9u) return SQLITE_ST_KIND_CONST_ONE;
    if (serial_type == 10u || serial_type == 11u) return SQLITE_ST_KIND_RESERVED;
    return ((serial_type & 1u) == 0u) ? SQLITE_ST_KIND_BLOB : SQLITE_ST_KIND_TEXT;
}

WASM_EXPORT INT32 sqlite_fmt_serial_type_size(QWORD serial_type, DWORD *out_size) {
    QWORD sz;

    switch (serial_type) {
    case 0u:
    case 8u:
    case 9u:
        sz = 0u;
        break;
    case 1u:
        sz = 1u;
        break;
    case 2u:
        sz = 2u;
        break;
    case 3u:
        sz = 3u;
        break;
    case 4u:
        sz = 4u;
        break;
    case 5u:
        sz = 6u;
        break;
    case 6u:
    case 7u:
        sz = 8u;
        break;
    case 10u:
    case 11u:
        return SQLITE_FMT_ERR_BAD_SERIAL_TYPE;
    default:
        sz = (serial_type - ((serial_type & 1u) ? 13u : 12u)) >> 1;
        break;
    }

    if (sz > 0xFFFFFFFFull) {
        return SQLITE_FMT_ERR_OVERFLOW;
    }
    if (out_size) {
        *out_size = (DWORD)sz;
    }
    return SQLITE_FMT_OK;
}

/* Returns byte size or -1 on reserved/overflow serial type. */
WASM_EXPORT INT32 sqlite_fmt_serial_type_size_i32(DWORD serial_type) {
    DWORD sz = 0u;
    INT32 rc = sqlite_fmt_serial_type_size((QWORD)serial_type, &sz);
    if (rc != SQLITE_FMT_OK || sz > 0x7FFFFFFFu) {
        return -1;
    }
    return (INT32)sz;
}

WASM_EXPORT DWORD sqlite_fmt_serial_type_is_blob(DWORD serial_type) {
    return (serial_type >= 12u && (serial_type & 1u) == 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD sqlite_fmt_serial_type_is_text(DWORD serial_type) {
    return (serial_type >= 13u && (serial_type & 1u) == 1u) ? 1u : 0u;
}

/*
 * Parses a SQLite record header and computes each column's serial type,
 * kind, body offset, and byte length.
 */
WASM_EXPORT INT32 sqlite_fmt_parse_record(
    const BYTE *buf,
    DWORD len,
    SqliteRecordColumn *cols,
    DWORD max_cols,
    DWORD *out_col_count,
    DWORD *out_header_size,
    DWORD *out_total_size
) {
    QWORD hdr_size_q = 0u;
    DWORD hdr_size;
    DWORD hdr_pos = 0u;
    DWORD body_pos;
    DWORD col_count = 0u;
    DWORD n = 0u;
    INT32 rc;

    if (!buf || len == 0u) {
        return SQLITE_FMT_ERR_BADARGS;
    }

    rc = sqlite_fmt_varint_decode(buf, len, &hdr_size_q, &n);
    if (rc != SQLITE_FMT_OK) return rc;
    if (hdr_size_q < (QWORD)n || hdr_size_q > (QWORD)len) {
        return SQLITE_FMT_ERR_BAD_RECORD;
    }

    hdr_size = (DWORD)hdr_size_q;
    hdr_pos = n;
    body_pos = hdr_size;

    while (hdr_pos < hdr_size) {
        QWORD st = 0u;
        DWORD st_len = 0u;
        DWORD col_size = 0u;

        rc = sqlite_fmt_varint_decode(buf + hdr_pos, hdr_size - hdr_pos, &st, &st_len);
        if (rc != SQLITE_FMT_OK) {
            return SQLITE_FMT_ERR_BAD_RECORD;
        }
        hdr_pos += st_len;

        rc = sqlite_fmt_serial_type_size(st, &col_size);
        if (rc != SQLITE_FMT_OK) return rc;

        if (body_pos + col_size < body_pos || body_pos + col_size > len) {
            return SQLITE_FMT_ERR_TRUNCATED;
        }

        if (cols) {
            if (col_count >= max_cols) {
                return SQLITE_FMT_ERR_CAPACITY;
            }
            cols[col_count].serial_type = st;
            cols[col_count].kind        = sqlite_fmt_serial_type_kind(st);
            cols[col_count].body_offset = body_pos;
            cols[col_count].body_size   = col_size;
        }

        body_pos += col_size;
        col_count++;
    }

    if (out_col_count)   *out_col_count   = col_count;
    if (out_header_size) *out_header_size = hdr_size;
    if (out_total_size)  *out_total_size  = body_pos;
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_decode_record_int(
    const BYTE *buf,
    DWORD len,
    QWORD serial_type,
    INT64 *out_val
) {
    INT64 v = 0;

    if (!out_val) {
        return SQLITE_FMT_ERR_BADARGS;
    }

    switch (serial_type) {
    case 8u:
        v = 0;
        break;
    case 9u:
        v = 1;
        break;
    case 1u:
        if (!buf || len < 1u) return SQLITE_FMT_ERR_TRUNCATED;
        v = (INT64)(int8_t)buf[0];
        break;
    case 2u:
        if (!buf || len < 2u) return SQLITE_FMT_ERR_TRUNCATED;
        v = (INT64)(int16_t)sq_read_be16(buf);
        break;
    case 3u: {
        DWORD raw;
        if (!buf || len < 3u) return SQLITE_FMT_ERR_TRUNCATED;
        raw = sq_read_be24(buf);
        if (raw & 0x800000u) {
            raw |= 0xFF000000u;
        }
        v = (INT64)(INT32)raw;
        break;
    }
    case 4u:
        if (!buf || len < 4u) return SQLITE_FMT_ERR_TRUNCATED;
        v = (INT64)(INT32)sq_read_be32(buf);
        break;
    case 5u: {
        QWORD raw;
        if (!buf || len < 6u) return SQLITE_FMT_ERR_TRUNCATED;
        raw = sq_read_be48(buf);
        if (raw & 0x800000000000ull) {
            raw |= 0xFFFF000000000000ull;
        }
        v = (INT64)raw;
        break;
    }
    case 6u:
        if (!buf || len < 8u) return SQLITE_FMT_ERR_TRUNCATED;
        v = (INT64)sq_read_be64(buf);
        break;
    default:
        return SQLITE_FMT_ERR_TYPE_MISMATCH;
    }

    *out_val = v;
    return SQLITE_FMT_OK;
}

WASM_EXPORT INT32 sqlite_fmt_decode_record_f64(
    const BYTE *buf,
    DWORD len,
    QWORD serial_type,
    double *out_val
) {
    QWORD bits;
    if (!buf || !out_val) {
        return SQLITE_FMT_ERR_BADARGS;
    }
    if (serial_type != 7u) {
        return SQLITE_FMT_ERR_TYPE_MISMATCH;
    }
    if (len < 8u) {
        return SQLITE_FMT_ERR_TRUNCATED;
    }
    bits = sq_read_be64(buf);
    *out_val = sq_bits_to_f64(bits);
    return SQLITE_FMT_OK;
}

/* Convenience random-access record helpers for JS callers */

WASM_EXPORT INT32 sqlite_fmt_get_record_column_count(const BYTE *buf, DWORD len) {
    DWORD count = 0u;
    INT32 rc = sqlite_fmt_parse_record(buf, len, NULL, 0u, &count, NULL, NULL);
    if (rc != SQLITE_FMT_OK) return rc;
    return (INT32)count;
}

WASM_EXPORT INT32 sqlite_fmt_parse_record_to_state(const BYTE *buf, DWORD len) {
    DWORD count = 0u;
    DWORD hdr_sz = 0u;
    DWORD tot_sz = 0u;
    INT32 rc = sqlite_fmt_parse_record(
        buf,
        len,
        g_last_rec_cols,
        SQLITE_FMT_MAX_RECORD_COLS,
        &count,
        &hdr_sz,
        &tot_sz
    );
    if (rc != SQLITE_FMT_OK) return rc;
    return (INT32)count;
}

WASM_EXPORT DWORD sqlite_fmt_record_col_kind(DWORD col_idx) {
    if (col_idx >= SQLITE_FMT_MAX_RECORD_COLS) return SQLITE_ST_KIND_RESERVED;
    return g_last_rec_cols[col_idx].kind;
}

WASM_EXPORT DWORD sqlite_fmt_record_col_serial_type(DWORD col_idx) {
    if (col_idx >= SQLITE_FMT_MAX_RECORD_COLS) return 0u;
    return (DWORD)(g_last_rec_cols[col_idx].serial_type & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD sqlite_fmt_record_col_offset(DWORD col_idx) {
    if (col_idx >= SQLITE_FMT_MAX_RECORD_COLS) return 0u;
    return g_last_rec_cols[col_idx].body_offset;
}

WASM_EXPORT DWORD sqlite_fmt_record_col_size(DWORD col_idx) {
    if (col_idx >= SQLITE_FMT_MAX_RECORD_COLS) return 0u;
    return g_last_rec_cols[col_idx].body_size;
}

WASM_EXPORT INT32 sqlite_fmt_record_col_int_lo(const BYTE *buf, DWORD len, DWORD col_idx) {
    INT64 v = 0;
    const SqliteRecordColumn *c;
    if (!buf || col_idx >= SQLITE_FMT_MAX_RECORD_COLS) return 0;
    c = &g_last_rec_cols[col_idx];
    if (c->body_offset > len) return 0;
    if (sqlite_fmt_decode_record_int(buf + c->body_offset, len - c->body_offset, c->serial_type, &v) != SQLITE_FMT_OK) {
        return 0;
    }
    return (INT32)((QWORD)v & 0xFFFFFFFFu);
}

WASM_EXPORT INT32 sqlite_fmt_record_col_int_hi(const BYTE *buf, DWORD len, DWORD col_idx) {
    INT64 v = 0;
    const SqliteRecordColumn *c;
    if (!buf || col_idx >= SQLITE_FMT_MAX_RECORD_COLS) return 0;
    c = &g_last_rec_cols[col_idx];
    if (c->body_offset > len) return 0;
    if (sqlite_fmt_decode_record_int(buf + c->body_offset, len - c->body_offset, c->serial_type, &v) != SQLITE_FMT_OK) {
        return 0;
    }
    return (INT32)((QWORD)v >> 32);
}

WASM_EXPORT double sqlite_fmt_record_col_f64(const BYTE *buf, DWORD len, DWORD col_idx) {
    double v = 0.0;
    const SqliteRecordColumn *c;
    if (!buf || col_idx >= SQLITE_FMT_MAX_RECORD_COLS) return 0.0;
    c = &g_last_rec_cols[col_idx];
    if (c->body_offset > len) return 0.0;
    if (sqlite_fmt_decode_record_f64(buf + c->body_offset, len - c->body_offset, c->serial_type, &v) != SQLITE_FMT_OK) {
        return 0.0;
    }
    return v;
}
