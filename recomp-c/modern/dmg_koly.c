/*
 * Standalone freestanding wasm32 Apple UDIF DMG koly trailer and BLKX run
 * table codec.
 *
 * Implements Apple UDIF DMG big-endian on-disk structures and pure C helpers:
 *   - koly Trailer (512 bytes, signature "koly" 0x6B6F6C79, version 4).
 *   - IEEE 802.3 CRC-32 helpers (poly 0xEDB88320) for UDIF checksum type 2.
 *   - BLKX Table Header (204 bytes, signature "mish" 0x6D697368, version 1).
 *   - BLKX Block Chunk Entry (40 bytes) for all standard UDIF entry types:
 *       ZERO_FILL (0x00000000), RAW (0x00000001), IGNORE (0x00000002),
 *       COMMENT (0x7FFFFFFE), ADC (0x80000004), ZLIB (0x80000005),
 *       BZLIB (0x80000006), LZFSE (0x80000007), XZ (0x80000008),
 *       TERM (0xFFFFFFFF).
 *   - BLKX chunk walker and validator (verifies header, known types, sector
 *     contiguity, terminator placement, RAW compressed length, and computes
 *     total uncompressed bytes and compressed bytes).
 *   - BLKX sector-to-chunk lookup helper.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - No 64-bit multiplication that could emit __multi3.
 *   - All 8-bit parameters use uint8_t (BYTE), 32-bit use uint32_t (DWORD).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Module version and format constants ---- */

#define DMG_MODULE_VERSION         0x00010001u

#define DMG_SECTOR_SIZE            512u
#define DMG_SECTOR_SHIFT           9u

#define DMG_KOLY_SIGNATURE         0x6B6F6C79u /* "koly" */
#define DMG_KOLY_VERSION           4u
#define DMG_KOLY_SIZE              512u
#define DMG_SEGMENT_ID_SIZE        16u
#define DMG_CHECKSUM_WORDS         32u
#define DMG_CHECKSUM_BYTES         128u
#define DMG_KOLY_RESERVED1_SIZE    120u

#define DMG_MISH_SIGNATURE         0x6D697368u /* "mish" */
#define DMG_MISH_VERSION           1u
#define DMG_MISH_HEADER_SIZE       204u
#define DMG_MISH_RESERVED_SIZE     24u
#define DMG_BLKX_ENTRY_SIZE        40u

/* Common UDIF checksum type constants */
#define DMG_CHECKSUM_NONE          0u
#define DMG_CHECKSUM_CRC32         2u

/* UDIF BLKX chunk entry types */
#define DMG_BLKX_ZERO_FILL         0x00000000u
#define DMG_BLKX_RAW               0x00000001u
#define DMG_BLKX_IGNORE            0x00000002u
#define DMG_BLKX_COMMENT           0x7FFFFFFEu
#define DMG_BLKX_ADC               0x80000004u
#define DMG_BLKX_ZLIB              0x80000005u
#define DMG_BLKX_BZLIB             0x80000006u
#define DMG_BLKX_LZFSE             0x80000007u
#define DMG_BLKX_XZ                0x80000008u
#define DMG_BLKX_TERM              0xFFFFFFFFu

/* Standard IEEE 802.3 reflected CRC-32 polynomial */
#define DMG_CRC32_POLY             0xEDB88320u
#define DMG_CRC32_INIT             0xFFFFFFFFu

/* koly trailer field offsets */
#define KOLY_OFF_SIGNATURE         0x000u
#define KOLY_OFF_VERSION           0x004u
#define KOLY_OFF_HEADER_SIZE       0x008u
#define KOLY_OFF_FLAGS             0x00Cu
#define KOLY_OFF_RUNNING_OFFSET    0x010u
#define KOLY_OFF_DATA_OFFSET       0x018u
#define KOLY_OFF_DATA_LENGTH       0x020u
#define KOLY_OFF_RSRC_OFFSET       0x028u
#define KOLY_OFF_RSRC_LENGTH       0x030u
#define KOLY_OFF_SEGMENT_NUM       0x038u
#define KOLY_OFF_SEGMENT_COUNT     0x03Cu
#define KOLY_OFF_SEGMENT_ID        0x040u
#define KOLY_OFF_DATA_CKSUM_TYPE   0x050u
#define KOLY_OFF_DATA_CKSUM_SIZE   0x054u
#define KOLY_OFF_DATA_CKSUM_DATA   0x058u
#define KOLY_OFF_XML_OFFSET        0x0D8u
#define KOLY_OFF_XML_LENGTH        0x0E0u
#define KOLY_OFF_RESERVED1         0x0E8u
#define KOLY_OFF_CKSUM_TYPE        0x160u
#define KOLY_OFF_CKSUM_SIZE        0x164u
#define KOLY_OFF_CKSUM_DATA        0x168u
#define KOLY_OFF_IMAGE_VARIANT     0x1E8u
#define KOLY_OFF_SECTOR_COUNT      0x1ECu
#define KOLY_OFF_RESERVED2         0x1F4u
#define KOLY_OFF_RESERVED3         0x1F8u
#define KOLY_OFF_RESERVED4         0x1FCu

/* mish header field offsets */
#define MISH_OFF_SIGNATURE         0x00u
#define MISH_OFF_VERSION           0x04u
#define MISH_OFF_SECTOR_NUMBER     0x08u
#define MISH_OFF_SECTOR_COUNT      0x10u
#define MISH_OFF_DATA_OFFSET       0x18u
#define MISH_OFF_BUFFERS_NEEDED    0x20u
#define MISH_OFF_BLOCK_DESCS       0x24u
#define MISH_OFF_RESERVED          0x28u
#define MISH_OFF_CKSUM_TYPE        0x40u
#define MISH_OFF_CKSUM_SIZE        0x44u
#define MISH_OFF_CKSUM_DATA        0x48u
#define MISH_OFF_NUM_CHUNKS        0xC8u

/* BLKX chunk entry field offsets */
#define CHUNK_OFF_ENTRY_TYPE       0x00u
#define CHUNK_OFF_COMMENT          0x04u
#define CHUNK_OFF_SECTOR_NUMBER    0x08u
#define CHUNK_OFF_SECTOR_COUNT     0x10u
#define CHUNK_OFF_COMP_OFFSET      0x18u
#define CHUNK_OFF_COMP_LENGTH      0x20u

/* Status / error codes */
#define DMG_OK                     0
#define DMG_ERR_NULL               (-1)
#define DMG_ERR_SIZE               (-2)
#define DMG_ERR_SIGNATURE          (-3)
#define DMG_ERR_VERSION            (-4)
#define DMG_ERR_HEADER_SIZE        (-5)
#define DMG_ERR_CHECKSUM           (-6)
#define DMG_ERR_UNKNOWN_TYPE       (-7)
#define DMG_ERR_NON_CONTIGUOUS     (-8)
#define DMG_ERR_OVERFLOW           (-9)
#define DMG_ERR_MISSING_TERM       (-10)
#define DMG_ERR_TERM_NOT_LAST      (-11)
#define DMG_ERR_SECTOR_MISMATCH    (-12)
#define DMG_ERR_RAW_LENGTH         (-13)
#define DMG_ERR_DATA_BOUNDS        (-14)
#define DMG_ERR_NOT_FOUND          (-15)
#define DMG_ERR_INDEX              (-16)
#define DMG_ERR_SEGMENT            (-17)

/* Static scratch buffer size for JS/WASM callers */
#define DMG_IO_BUF_SIZE            16384u

/* ---- Data structures ---- */

typedef struct {
    DWORD signature;
    DWORD version;
    DWORD header_size;
    DWORD flags;
    QWORD running_data_fork_offset;
    QWORD data_fork_offset;
    QWORD data_fork_length;
    QWORD rsrc_fork_offset;
    QWORD rsrc_fork_length;
    DWORD segment_number;
    DWORD segment_count;
    BYTE  segment_id[DMG_SEGMENT_ID_SIZE];
    DWORD data_checksum_type;
    DWORD data_checksum_size;
    BYTE  data_checksum_data[DMG_CHECKSUM_BYTES];
    QWORD xml_offset;
    QWORD xml_length;
    DWORD checksum_type;
    DWORD checksum_size;
    BYTE  checksum_data[DMG_CHECKSUM_BYTES];
    DWORD image_variant;
    QWORD sector_count;
    DWORD reserved2;
    DWORD reserved3;
    DWORD reserved4;
} dmg_koly_t;

typedef struct {
    DWORD signature;
    DWORD version;
    QWORD sector_number;
    QWORD sector_count;
    QWORD data_offset;
    DWORD buffers_needed;
    DWORD block_descriptors;
    DWORD checksum_type;
    DWORD checksum_size;
    BYTE  checksum_data[DMG_CHECKSUM_BYTES];
    DWORD num_block_chunks;
} dmg_mish_t;

typedef struct {
    DWORD entry_type;
    DWORD comment;
    QWORD sector_number;
    QWORD sector_count;
    QWORD compressed_offset;
    QWORD compressed_length;
} dmg_blkx_chunk_t;

typedef struct {
    DWORD total_chunks;
    DWORD data_chunks;
    DWORD raw_chunks;
    DWORD zero_chunks;
    DWORD ignore_chunks;
    DWORD compressed_chunks;
    DWORD comment_chunks;
    DWORD has_terminator;
    QWORD total_sectors;
    QWORD total_uncompressed_bytes;
    QWORD total_compressed_bytes;
    INT32 error_chunk_index;
} dmg_walk_result_t;

/* ---- Static state (avoids wasm32 64 KiB stack pressure) ---- */

static BYTE              g_io_buf[DMG_IO_BUF_SIZE];
static dmg_koly_t        g_koly;
static dmg_mish_t        g_mish;
static dmg_blkx_chunk_t  g_chunk;
static dmg_walk_result_t g_walk;
static DWORD             g_crc32_table[256];
static DWORD             g_crc32_table_ready = 0u;

/* ---- Freestanding memory helpers (volatile prevents libc lowering) ---- */

INTERNAL void dmg_zero_mem(void *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void dmg_copy_mem(void *dst, const void *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

/* ---- Big-endian integer helpers ---- */

INTERNAL DWORD dmg_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL QWORD dmg_read_be64(const BYTE *p) {
    DWORD hi = dmg_read_be32(p);
    DWORD lo = dmg_read_be32(p + 4u);
    return ((QWORD)hi << 32) | (QWORD)lo;
}

INTERNAL void dmg_write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void dmg_write_be64(BYTE *p, QWORD v) {
    dmg_write_be32(p,      (DWORD)(v >> 32));
    dmg_write_be32(p + 4u, (DWORD)(v & 0xFFFFFFFFu));
}

INTERNAL int dmg_sectors_to_bytes(QWORD sectors, QWORD *out_bytes) {
    /* Shift avoids 64-bit multiply (__multi3). */
    QWORD max_sectors = (~(QWORD)0u) >> DMG_SECTOR_SHIFT;
    if (sectors > max_sectors) {
        return DMG_ERR_OVERFLOW;
    }
    *out_bytes = sectors << DMG_SECTOR_SHIFT;
    return DMG_OK;
}

INTERNAL int dmg_add_u64_checked(QWORD a, QWORD b, QWORD *out) {
    if (a > (~(QWORD)0u) - b) {
        return DMG_ERR_OVERFLOW;
    }
    *out = a + b;
    return DMG_OK;
}

/* ---- CRC-32 helpers (IEEE 802.3, poly 0xEDB88320) ---- */

WASM_EXPORT void dmg_crc32_init_table(void) {
    DWORD i;
    DWORD j;
    if (g_crc32_table_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        DWORD c = i;
        for (j = 0u; j < 8u; j++) {
            if ((c & 1u) != 0u) {
                c = (c >> 1) ^ DMG_CRC32_POLY;
            } else {
                c >>= 1;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_table_ready = 1u;
}

WASM_EXPORT DWORD dmg_crc32_update(DWORD crc, const BYTE *buf, DWORD len) {
    DWORD i;
    if (buf == 0 || len == 0u) {
        return crc;
    }
    if (g_crc32_table_ready == 0u) {
        dmg_crc32_init_table();
    }
    for (i = 0u; i < len; i++) {
        crc = g_crc32_table[(crc ^ buf[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

WASM_EXPORT DWORD dmg_crc32_finalize(DWORD crc) {
    return crc ^ DMG_CRC32_INIT;
}

WASM_EXPORT DWORD dmg_crc32_compute(const BYTE *buf, DWORD len) {
    DWORD crc = DMG_CRC32_INIT;
    if (buf == 0 || len == 0u) {
        return 0u;
    }
    crc = dmg_crc32_update(crc, buf, len);
    return dmg_crc32_finalize(crc);
}

/* ---- Module info and scratch buffer exports ---- */

WASM_EXPORT DWORD dmg_module_version(void) {
    return DMG_MODULE_VERSION;
}

WASM_EXPORT BYTE *dmg_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT DWORD dmg_get_io_buf_size(void) {
    return DMG_IO_BUF_SIZE;
}

WASM_EXPORT void dmg_reset_state(void) {
    dmg_zero_mem(&g_koly, (DWORD)sizeof(g_koly));
    dmg_zero_mem(&g_mish, (DWORD)sizeof(g_mish));
    dmg_zero_mem(&g_chunk, (DWORD)sizeof(g_chunk));
    dmg_zero_mem(&g_walk, (DWORD)sizeof(g_walk));
}

/* ---- Chunk type classifier ---- */

WASM_EXPORT INT32 dmg_blkx_is_known_type(DWORD entry_type) {
    switch (entry_type) {
        case DMG_BLKX_ZERO_FILL:
        case DMG_BLKX_RAW:
        case DMG_BLKX_IGNORE:
        case DMG_BLKX_COMMENT:
        case DMG_BLKX_ADC:
        case DMG_BLKX_ZLIB:
        case DMG_BLKX_BZLIB:
        case DMG_BLKX_LZFSE:
        case DMG_BLKX_XZ:
        case DMG_BLKX_TERM:
            return 1;
        default:
            return 0;
    }
}

WASM_EXPORT INT32 dmg_blkx_is_compressed_type(DWORD entry_type) {
    switch (entry_type) {
        case DMG_BLKX_ADC:
        case DMG_BLKX_ZLIB:
        case DMG_BLKX_BZLIB:
        case DMG_BLKX_LZFSE:
        case DMG_BLKX_XZ:
            return 1;
        default:
            return 0;
    }
}

/* ---- koly trailer codec (512 bytes BE) ---- */

WASM_EXPORT INT32 dmg_koly_parse(const BYTE *buf, DWORD len) {
    if (buf == 0) {
        return DMG_ERR_NULL;
    }
    if (len < DMG_KOLY_SIZE) {
        return DMG_ERR_SIZE;
    }

    dmg_zero_mem(&g_koly, (DWORD)sizeof(g_koly));

    g_koly.signature                = dmg_read_be32(buf + KOLY_OFF_SIGNATURE);
    g_koly.version                  = dmg_read_be32(buf + KOLY_OFF_VERSION);
    g_koly.header_size              = dmg_read_be32(buf + KOLY_OFF_HEADER_SIZE);

    if (g_koly.signature != DMG_KOLY_SIGNATURE) {
        return DMG_ERR_SIGNATURE;
    }
    if (g_koly.version != DMG_KOLY_VERSION) {
        return DMG_ERR_VERSION;
    }
    if (g_koly.header_size != DMG_KOLY_SIZE) {
        return DMG_ERR_HEADER_SIZE;
    }

    g_koly.flags                    = dmg_read_be32(buf + KOLY_OFF_FLAGS);
    g_koly.running_data_fork_offset = dmg_read_be64(buf + KOLY_OFF_RUNNING_OFFSET);
    g_koly.data_fork_offset         = dmg_read_be64(buf + KOLY_OFF_DATA_OFFSET);
    g_koly.data_fork_length         = dmg_read_be64(buf + KOLY_OFF_DATA_LENGTH);
    g_koly.rsrc_fork_offset         = dmg_read_be64(buf + KOLY_OFF_RSRC_OFFSET);
    g_koly.rsrc_fork_length         = dmg_read_be64(buf + KOLY_OFF_RSRC_LENGTH);
    g_koly.segment_number           = dmg_read_be32(buf + KOLY_OFF_SEGMENT_NUM);
    g_koly.segment_count            = dmg_read_be32(buf + KOLY_OFF_SEGMENT_COUNT);
    dmg_copy_mem(g_koly.segment_id, buf + KOLY_OFF_SEGMENT_ID, DMG_SEGMENT_ID_SIZE);
    g_koly.data_checksum_type       = dmg_read_be32(buf + KOLY_OFF_DATA_CKSUM_TYPE);
    g_koly.data_checksum_size       = dmg_read_be32(buf + KOLY_OFF_DATA_CKSUM_SIZE);
    dmg_copy_mem(g_koly.data_checksum_data, buf + KOLY_OFF_DATA_CKSUM_DATA, DMG_CHECKSUM_BYTES);
    g_koly.xml_offset               = dmg_read_be64(buf + KOLY_OFF_XML_OFFSET);
    g_koly.xml_length               = dmg_read_be64(buf + KOLY_OFF_XML_LENGTH);
    g_koly.checksum_type            = dmg_read_be32(buf + KOLY_OFF_CKSUM_TYPE);
    g_koly.checksum_size            = dmg_read_be32(buf + KOLY_OFF_CKSUM_SIZE);
    dmg_copy_mem(g_koly.checksum_data, buf + KOLY_OFF_CKSUM_DATA, DMG_CHECKSUM_BYTES);
    g_koly.image_variant            = dmg_read_be32(buf + KOLY_OFF_IMAGE_VARIANT);
    g_koly.sector_count             = dmg_read_be64(buf + KOLY_OFF_SECTOR_COUNT);
    g_koly.reserved2                = dmg_read_be32(buf + KOLY_OFF_RESERVED2);
    g_koly.reserved3                = dmg_read_be32(buf + KOLY_OFF_RESERVED3);
    g_koly.reserved4                = dmg_read_be32(buf + KOLY_OFF_RESERVED4);

    if (g_koly.segment_count != 0u &&
        (g_koly.segment_number == 0u || g_koly.segment_number > g_koly.segment_count)) {
        return DMG_ERR_SEGMENT;
    }

    return DMG_OK;
}

WASM_EXPORT void dmg_koly_init_default(void) {
    dmg_zero_mem(&g_koly, (DWORD)sizeof(g_koly));
    g_koly.signature          = DMG_KOLY_SIGNATURE;
    g_koly.version            = DMG_KOLY_VERSION;
    g_koly.header_size        = DMG_KOLY_SIZE;
    g_koly.segment_number     = 1u;
    g_koly.segment_count      = 1u;
    g_koly.data_checksum_type = DMG_CHECKSUM_CRC32;
    g_koly.data_checksum_size = 32u;
    g_koly.checksum_type      = DMG_CHECKSUM_CRC32;
    g_koly.checksum_size      = 32u;
    g_koly.image_variant      = 1u;
}

WASM_EXPORT INT32 dmg_koly_encode(BYTE *out, DWORD out_len) {
    if (out == 0) {
        return DMG_ERR_NULL;
    }
    if (out_len < DMG_KOLY_SIZE) {
        return DMG_ERR_SIZE;
    }

    dmg_zero_mem(out, DMG_KOLY_SIZE);

    dmg_write_be32(out + KOLY_OFF_SIGNATURE,      g_koly.signature);
    dmg_write_be32(out + KOLY_OFF_VERSION,        g_koly.version);
    dmg_write_be32(out + KOLY_OFF_HEADER_SIZE,    g_koly.header_size);
    dmg_write_be32(out + KOLY_OFF_FLAGS,          g_koly.flags);
    dmg_write_be64(out + KOLY_OFF_RUNNING_OFFSET, g_koly.running_data_fork_offset);
    dmg_write_be64(out + KOLY_OFF_DATA_OFFSET,    g_koly.data_fork_offset);
    dmg_write_be64(out + KOLY_OFF_DATA_LENGTH,    g_koly.data_fork_length);
    dmg_write_be64(out + KOLY_OFF_RSRC_OFFSET,    g_koly.rsrc_fork_offset);
    dmg_write_be64(out + KOLY_OFF_RSRC_LENGTH,    g_koly.rsrc_fork_length);
    dmg_write_be32(out + KOLY_OFF_SEGMENT_NUM,    g_koly.segment_number);
    dmg_write_be32(out + KOLY_OFF_SEGMENT_COUNT,  g_koly.segment_count);
    dmg_copy_mem(out + KOLY_OFF_SEGMENT_ID,       g_koly.segment_id, DMG_SEGMENT_ID_SIZE);
    dmg_write_be32(out + KOLY_OFF_DATA_CKSUM_TYPE, g_koly.data_checksum_type);
    dmg_write_be32(out + KOLY_OFF_DATA_CKSUM_SIZE, g_koly.data_checksum_size);
    dmg_copy_mem(out + KOLY_OFF_DATA_CKSUM_DATA,  g_koly.data_checksum_data, DMG_CHECKSUM_BYTES);
    dmg_write_be64(out + KOLY_OFF_XML_OFFSET,     g_koly.xml_offset);
    dmg_write_be64(out + KOLY_OFF_XML_LENGTH,     g_koly.xml_length);
    dmg_write_be32(out + KOLY_OFF_CKSUM_TYPE,     g_koly.checksum_type);
    dmg_write_be32(out + KOLY_OFF_CKSUM_SIZE,     g_koly.checksum_size);
    dmg_copy_mem(out + KOLY_OFF_CKSUM_DATA,       g_koly.checksum_data, DMG_CHECKSUM_BYTES);
    dmg_write_be32(out + KOLY_OFF_IMAGE_VARIANT,  g_koly.image_variant);
    dmg_write_be64(out + KOLY_OFF_SECTOR_COUNT,   g_koly.sector_count);
    dmg_write_be32(out + KOLY_OFF_RESERVED2,      g_koly.reserved2);
    dmg_write_be32(out + KOLY_OFF_RESERVED3,      g_koly.reserved3);
    dmg_write_be32(out + KOLY_OFF_RESERVED4,      g_koly.reserved4);

    return (INT32)DMG_KOLY_SIZE;
}

/* koly field setters / getters */

WASM_EXPORT void dmg_koly_set_flags(DWORD v)          { g_koly.flags = v; }
WASM_EXPORT void dmg_koly_set_running_offset(QWORD v) { g_koly.running_data_fork_offset = v; }
WASM_EXPORT void dmg_koly_set_data_fork(QWORD off, QWORD len) {
    g_koly.data_fork_offset = off;
    g_koly.data_fork_length = len;
}
WASM_EXPORT void dmg_koly_set_rsrc_fork(QWORD off, QWORD len) {
    g_koly.rsrc_fork_offset = off;
    g_koly.rsrc_fork_length = len;
}
WASM_EXPORT void dmg_koly_set_segment(DWORD num, DWORD count) {
    g_koly.segment_number = num;
    g_koly.segment_count = count;
}
WASM_EXPORT INT32 dmg_koly_set_segment_id(const BYTE *id, DWORD len) {
    if (id == 0) {
        return DMG_ERR_NULL;
    }
    if (len != DMG_SEGMENT_ID_SIZE) {
        return DMG_ERR_SIZE;
    }
    dmg_copy_mem(g_koly.segment_id, id, DMG_SEGMENT_ID_SIZE);
    return DMG_OK;
}
WASM_EXPORT void dmg_koly_set_xml(QWORD off, QWORD len) {
    g_koly.xml_offset = off;
    g_koly.xml_length = len;
}
WASM_EXPORT void dmg_koly_set_data_checksum_crc32(DWORD crc) {
    dmg_zero_mem(g_koly.data_checksum_data, DMG_CHECKSUM_BYTES);
    g_koly.data_checksum_type = DMG_CHECKSUM_CRC32;
    g_koly.data_checksum_size = 32u;
    dmg_write_be32(g_koly.data_checksum_data, crc);
}
WASM_EXPORT void dmg_koly_set_master_checksum_crc32(DWORD crc) {
    dmg_zero_mem(g_koly.checksum_data, DMG_CHECKSUM_BYTES);
    g_koly.checksum_type = DMG_CHECKSUM_CRC32;
    g_koly.checksum_size = 32u;
    dmg_write_be32(g_koly.checksum_data, crc);
}
WASM_EXPORT void dmg_koly_set_image_variant(DWORD v)  { g_koly.image_variant = v; }
WASM_EXPORT void dmg_koly_set_sector_count(QWORD v)   { g_koly.sector_count = v; }

WASM_EXPORT DWORD dmg_koly_get_signature(void)          { return g_koly.signature; }
WASM_EXPORT DWORD dmg_koly_get_version(void)            { return g_koly.version; }
WASM_EXPORT DWORD dmg_koly_get_header_size(void)        { return g_koly.header_size; }
WASM_EXPORT DWORD dmg_koly_get_flags(void)              { return g_koly.flags; }
WASM_EXPORT QWORD dmg_koly_get_running_offset(void)     { return g_koly.running_data_fork_offset; }
WASM_EXPORT QWORD dmg_koly_get_data_offset(void)        { return g_koly.data_fork_offset; }
WASM_EXPORT QWORD dmg_koly_get_data_length(void)        { return g_koly.data_fork_length; }
WASM_EXPORT QWORD dmg_koly_get_rsrc_offset(void)        { return g_koly.rsrc_fork_offset; }
WASM_EXPORT QWORD dmg_koly_get_rsrc_length(void)        { return g_koly.rsrc_fork_length; }
WASM_EXPORT DWORD dmg_koly_get_segment_number(void)     { return g_koly.segment_number; }
WASM_EXPORT DWORD dmg_koly_get_segment_count(void)      { return g_koly.segment_count; }
WASM_EXPORT BYTE *dmg_koly_get_segment_id_ptr(void)     { return g_koly.segment_id; }
WASM_EXPORT DWORD dmg_koly_get_data_checksum_type(void) { return g_koly.data_checksum_type; }
WASM_EXPORT DWORD dmg_koly_get_data_checksum_size(void) { return g_koly.data_checksum_size; }
WASM_EXPORT DWORD dmg_koly_get_data_checksum_u32(void)  { return dmg_read_be32(g_koly.data_checksum_data); }
WASM_EXPORT QWORD dmg_koly_get_xml_offset(void)         { return g_koly.xml_offset; }
WASM_EXPORT QWORD dmg_koly_get_xml_length(void)         { return g_koly.xml_length; }
WASM_EXPORT DWORD dmg_koly_get_checksum_type(void)      { return g_koly.checksum_type; }
WASM_EXPORT DWORD dmg_koly_get_checksum_size(void)      { return g_koly.checksum_size; }
WASM_EXPORT DWORD dmg_koly_get_checksum_u32(void)       { return dmg_read_be32(g_koly.checksum_data); }
WASM_EXPORT DWORD dmg_koly_get_image_variant(void)      { return g_koly.image_variant; }
WASM_EXPORT QWORD dmg_koly_get_sector_count(void)       { return g_koly.sector_count; }

WASM_EXPORT INT32 dmg_koly_verify_data_crc32(const BYTE *data, DWORD len) {
    DWORD expected;
    DWORD actual;
    if (data == 0 && len != 0u) {
        return DMG_ERR_NULL;
    }
    if (g_koly.data_checksum_type != DMG_CHECKSUM_CRC32 || g_koly.data_checksum_size != 32u) {
        return DMG_ERR_CHECKSUM;
    }
    expected = dmg_read_be32(g_koly.data_checksum_data);
    actual = dmg_crc32_compute(data, len);
    return (actual == expected) ? DMG_OK : DMG_ERR_CHECKSUM;
}

WASM_EXPORT INT32 dmg_koly_verify_master_crc32(const BYTE *data, DWORD len) {
    DWORD expected;
    DWORD actual;
    if (data == 0 && len != 0u) {
        return DMG_ERR_NULL;
    }
    if (g_koly.checksum_type != DMG_CHECKSUM_CRC32 || g_koly.checksum_size != 32u) {
        return DMG_ERR_CHECKSUM;
    }
    expected = dmg_read_be32(g_koly.checksum_data);
    actual = dmg_crc32_compute(data, len);
    return (actual == expected) ? DMG_OK : DMG_ERR_CHECKSUM;
}

/* ---- BLKX mish table header codec (204 bytes BE) ---- */

WASM_EXPORT INT32 dmg_mish_parse(const BYTE *buf, DWORD len) {
    if (buf == 0) {
        return DMG_ERR_NULL;
    }
    if (len < DMG_MISH_HEADER_SIZE) {
        return DMG_ERR_SIZE;
    }

    dmg_zero_mem(&g_mish, (DWORD)sizeof(g_mish));

    g_mish.signature = dmg_read_be32(buf + MISH_OFF_SIGNATURE);
    g_mish.version   = dmg_read_be32(buf + MISH_OFF_VERSION);

    if (g_mish.signature != DMG_MISH_SIGNATURE) {
        return DMG_ERR_SIGNATURE;
    }
    if (g_mish.version != DMG_MISH_VERSION) {
        return DMG_ERR_VERSION;
    }

    g_mish.sector_number     = dmg_read_be64(buf + MISH_OFF_SECTOR_NUMBER);
    g_mish.sector_count      = dmg_read_be64(buf + MISH_OFF_SECTOR_COUNT);
    g_mish.data_offset       = dmg_read_be64(buf + MISH_OFF_DATA_OFFSET);
    g_mish.buffers_needed    = dmg_read_be32(buf + MISH_OFF_BUFFERS_NEEDED);
    g_mish.block_descriptors = dmg_read_be32(buf + MISH_OFF_BLOCK_DESCS);
    g_mish.checksum_type     = dmg_read_be32(buf + MISH_OFF_CKSUM_TYPE);
    g_mish.checksum_size     = dmg_read_be32(buf + MISH_OFF_CKSUM_SIZE);
    dmg_copy_mem(g_mish.checksum_data, buf + MISH_OFF_CKSUM_DATA, DMG_CHECKSUM_BYTES);
    g_mish.num_block_chunks  = dmg_read_be32(buf + MISH_OFF_NUM_CHUNKS);

    return DMG_OK;
}

WASM_EXPORT void dmg_mish_init_default(void) {
    dmg_zero_mem(&g_mish, (DWORD)sizeof(g_mish));
    g_mish.signature      = DMG_MISH_SIGNATURE;
    g_mish.version        = DMG_MISH_VERSION;
    g_mish.buffers_needed = 1u;
    g_mish.checksum_type  = DMG_CHECKSUM_CRC32;
    g_mish.checksum_size  = 32u;
}

WASM_EXPORT INT32 dmg_mish_encode(BYTE *out, DWORD out_len) {
    if (out == 0) {
        return DMG_ERR_NULL;
    }
    if (out_len < DMG_MISH_HEADER_SIZE) {
        return DMG_ERR_SIZE;
    }

    dmg_zero_mem(out, DMG_MISH_HEADER_SIZE);

    dmg_write_be32(out + MISH_OFF_SIGNATURE,      g_mish.signature);
    dmg_write_be32(out + MISH_OFF_VERSION,        g_mish.version);
    dmg_write_be64(out + MISH_OFF_SECTOR_NUMBER,  g_mish.sector_number);
    dmg_write_be64(out + MISH_OFF_SECTOR_COUNT,   g_mish.sector_count);
    dmg_write_be64(out + MISH_OFF_DATA_OFFSET,    g_mish.data_offset);
    dmg_write_be32(out + MISH_OFF_BUFFERS_NEEDED, g_mish.buffers_needed);
    dmg_write_be32(out + MISH_OFF_BLOCK_DESCS,    g_mish.block_descriptors);
    dmg_write_be32(out + MISH_OFF_CKSUM_TYPE,     g_mish.checksum_type);
    dmg_write_be32(out + MISH_OFF_CKSUM_SIZE,     g_mish.checksum_size);
    dmg_copy_mem(out + MISH_OFF_CKSUM_DATA,       g_mish.checksum_data, DMG_CHECKSUM_BYTES);
    dmg_write_be32(out + MISH_OFF_NUM_CHUNKS,     g_mish.num_block_chunks);

    return (INT32)DMG_MISH_HEADER_SIZE;
}

/* mish field setters / getters */

WASM_EXPORT void dmg_mish_set_sectors(QWORD start, QWORD count) {
    g_mish.sector_number = start;
    g_mish.sector_count  = count;
}
WASM_EXPORT void dmg_mish_set_data_offset(QWORD off)      { g_mish.data_offset = off; }
WASM_EXPORT void dmg_mish_set_buffers_needed(DWORD n)     { g_mish.buffers_needed = n; }
WASM_EXPORT void dmg_mish_set_block_descriptors(DWORD n)  { g_mish.block_descriptors = n; }
WASM_EXPORT void dmg_mish_set_num_chunks(DWORD n)         { g_mish.num_block_chunks = n; }
WASM_EXPORT void dmg_mish_set_checksum_crc32(DWORD crc) {
    dmg_zero_mem(g_mish.checksum_data, DMG_CHECKSUM_BYTES);
    g_mish.checksum_type = DMG_CHECKSUM_CRC32;
    g_mish.checksum_size = 32u;
    dmg_write_be32(g_mish.checksum_data, crc);
}

WASM_EXPORT DWORD dmg_mish_get_signature(void)         { return g_mish.signature; }
WASM_EXPORT DWORD dmg_mish_get_version(void)           { return g_mish.version; }
WASM_EXPORT QWORD dmg_mish_get_sector_number(void)     { return g_mish.sector_number; }
WASM_EXPORT QWORD dmg_mish_get_sector_count(void)      { return g_mish.sector_count; }
WASM_EXPORT QWORD dmg_mish_get_data_offset(void)       { return g_mish.data_offset; }
WASM_EXPORT DWORD dmg_mish_get_buffers_needed(void)    { return g_mish.buffers_needed; }
WASM_EXPORT DWORD dmg_mish_get_block_descriptors(void) { return g_mish.block_descriptors; }
WASM_EXPORT DWORD dmg_mish_get_checksum_type(void)     { return g_mish.checksum_type; }
WASM_EXPORT DWORD dmg_mish_get_checksum_size(void)     { return g_mish.checksum_size; }
WASM_EXPORT DWORD dmg_mish_get_checksum_u32(void)      { return dmg_read_be32(g_mish.checksum_data); }
WASM_EXPORT DWORD dmg_mish_get_num_chunks(void)        { return g_mish.num_block_chunks; }

/* ---- BLKX chunk entry codec (40 bytes BE) ---- */

INTERNAL void dmg_chunk_decode_raw(const BYTE *p, dmg_blkx_chunk_t *out) {
    out->entry_type        = dmg_read_be32(p + CHUNK_OFF_ENTRY_TYPE);
    out->comment           = dmg_read_be32(p + CHUNK_OFF_COMMENT);
    out->sector_number     = dmg_read_be64(p + CHUNK_OFF_SECTOR_NUMBER);
    out->sector_count      = dmg_read_be64(p + CHUNK_OFF_SECTOR_COUNT);
    out->compressed_offset = dmg_read_be64(p + CHUNK_OFF_COMP_OFFSET);
    out->compressed_length = dmg_read_be64(p + CHUNK_OFF_COMP_LENGTH);
}

WASM_EXPORT INT32 dmg_chunk_parse(const BYTE *buf, DWORD len) {
    if (buf == 0) {
        return DMG_ERR_NULL;
    }
    if (len < DMG_BLKX_ENTRY_SIZE) {
        return DMG_ERR_SIZE;
    }
    dmg_chunk_decode_raw(buf, &g_chunk);
    return DMG_OK;
}

WASM_EXPORT INT32 dmg_chunk_encode(
    BYTE *out,
    DWORD out_len,
    DWORD entry_type,
    DWORD comment,
    QWORD sector_number,
    QWORD sector_count,
    QWORD compressed_offset,
    QWORD compressed_length
) {
    if (out == 0) {
        return DMG_ERR_NULL;
    }
    if (out_len < DMG_BLKX_ENTRY_SIZE) {
        return DMG_ERR_SIZE;
    }
    dmg_write_be32(out + CHUNK_OFF_ENTRY_TYPE,    entry_type);
    dmg_write_be32(out + CHUNK_OFF_COMMENT,       comment);
    dmg_write_be64(out + CHUNK_OFF_SECTOR_NUMBER, sector_number);
    dmg_write_be64(out + CHUNK_OFF_SECTOR_COUNT,  sector_count);
    dmg_write_be64(out + CHUNK_OFF_COMP_OFFSET,   compressed_offset);
    dmg_write_be64(out + CHUNK_OFF_COMP_LENGTH,   compressed_length);
    return (INT32)DMG_BLKX_ENTRY_SIZE;
}

WASM_EXPORT DWORD dmg_chunk_get_type(void)              { return g_chunk.entry_type; }
WASM_EXPORT DWORD dmg_chunk_get_comment(void)           { return g_chunk.comment; }
WASM_EXPORT QWORD dmg_chunk_get_sector_number(void)     { return g_chunk.sector_number; }
WASM_EXPORT QWORD dmg_chunk_get_sector_count(void)      { return g_chunk.sector_count; }
WASM_EXPORT QWORD dmg_chunk_get_compressed_offset(void) { return g_chunk.compressed_offset; }
WASM_EXPORT QWORD dmg_chunk_get_compressed_length(void) { return g_chunk.compressed_length; }

/* ---- BLKX chunk walker and validator ---- */

INTERNAL INT32 dmg_blkx_table_bytes(DWORD num_chunks, DWORD *out_bytes) {
    DWORD max_chunks = (0xFFFFFFFFu - DMG_MISH_HEADER_SIZE) / DMG_BLKX_ENTRY_SIZE;
    if (num_chunks > max_chunks) {
        return DMG_ERR_OVERFLOW;
    }
    *out_bytes = DMG_MISH_HEADER_SIZE + num_chunks * DMG_BLKX_ENTRY_SIZE;
    return DMG_OK;
}

/*
 * Walk and validate a complete BLKX table (204-byte mish header followed by
 * num_block_chunks 40-byte entries).
 *
 * When check_data_bounds != 0, every chunk with compressed_length > 0 must
 * satisfy compressed_offset + compressed_length <= data_fork_len.
 */
WASM_EXPORT INT32 dmg_blkx_walk_validate(
    const BYTE *buf,
    DWORD len,
    QWORD data_fork_len,
    DWORD check_data_bounds
) {
    dmg_mish_t hdr;
    dmg_blkx_chunk_t c;
    DWORD needed = 0u;
    DWORD i;
    QWORD expected_sector = 0u;
    INT32 rc;

    dmg_zero_mem(&g_walk, (DWORD)sizeof(g_walk));
    g_walk.error_chunk_index = -1;

    if (buf == 0) {
        return DMG_ERR_NULL;
    }
    if (len < DMG_MISH_HEADER_SIZE) {
        return DMG_ERR_SIZE;
    }

    dmg_zero_mem(&hdr, (DWORD)sizeof(hdr));
    hdr.signature        = dmg_read_be32(buf + MISH_OFF_SIGNATURE);
    hdr.version          = dmg_read_be32(buf + MISH_OFF_VERSION);
    hdr.sector_number    = dmg_read_be64(buf + MISH_OFF_SECTOR_NUMBER);
    hdr.sector_count     = dmg_read_be64(buf + MISH_OFF_SECTOR_COUNT);
    hdr.data_offset      = dmg_read_be64(buf + MISH_OFF_DATA_OFFSET);
    hdr.buffers_needed   = dmg_read_be32(buf + MISH_OFF_BUFFERS_NEEDED);
    hdr.block_descriptors = dmg_read_be32(buf + MISH_OFF_BLOCK_DESCS);
    hdr.checksum_type    = dmg_read_be32(buf + MISH_OFF_CKSUM_TYPE);
    hdr.checksum_size    = dmg_read_be32(buf + MISH_OFF_CKSUM_SIZE);
    dmg_copy_mem(hdr.checksum_data, buf + MISH_OFF_CKSUM_DATA, DMG_CHECKSUM_BYTES);
    hdr.num_block_chunks = dmg_read_be32(buf + MISH_OFF_NUM_CHUNKS);

    if (hdr.signature != DMG_MISH_SIGNATURE) {
        return DMG_ERR_SIGNATURE;
    }
    if (hdr.version != DMG_MISH_VERSION) {
        return DMG_ERR_VERSION;
    }
    if (hdr.num_block_chunks == 0u) {
        return DMG_ERR_MISSING_TERM;
    }

    rc = dmg_blkx_table_bytes(hdr.num_block_chunks, &needed);
    if (rc != DMG_OK) {
        return rc;
    }
    if (len < needed) {
        return DMG_ERR_SIZE;
    }

    /* Update g_mish to reflect the parsed header. */
    dmg_copy_mem(&g_mish, &hdr, (DWORD)sizeof(g_mish));
    g_walk.total_chunks = hdr.num_block_chunks;

    for (i = 0u; i < hdr.num_block_chunks; i++) {
        const BYTE *entry_ptr = buf + DMG_MISH_HEADER_SIZE + (i * DMG_BLKX_ENTRY_SIZE);
        dmg_chunk_decode_raw(entry_ptr, &c);

        if (!dmg_blkx_is_known_type(c.entry_type)) {
            g_walk.error_chunk_index = (INT32)i;
            return DMG_ERR_UNKNOWN_TYPE;
        }

        if (c.entry_type == DMG_BLKX_COMMENT) {
            g_walk.comment_chunks++;
            continue;
        }

        if (c.entry_type == DMG_BLKX_TERM) {
            if (i + 1u != hdr.num_block_chunks) {
                g_walk.error_chunk_index = (INT32)i;
                return DMG_ERR_TERM_NOT_LAST;
            }
            g_walk.has_terminator = 1u;
            break;
        }

        if (c.sector_number != expected_sector) {
            g_walk.error_chunk_index = (INT32)i;
            return DMG_ERR_NON_CONTIGUOUS;
        }

        rc = dmg_add_u64_checked(expected_sector, c.sector_count, &expected_sector);
        if (rc != DMG_OK) {
            g_walk.error_chunk_index = (INT32)i;
            return rc;
        }

        if (c.entry_type == DMG_BLKX_RAW) {
            QWORD raw_bytes = 0u;
            rc = dmg_sectors_to_bytes(c.sector_count, &raw_bytes);
            if (rc != DMG_OK) {
                g_walk.error_chunk_index = (INT32)i;
                return rc;
            }
            if (c.compressed_length != raw_bytes) {
                g_walk.error_chunk_index = (INT32)i;
                return DMG_ERR_RAW_LENGTH;
            }
            g_walk.raw_chunks++;
        } else if (c.entry_type == DMG_BLKX_ZERO_FILL) {
            g_walk.zero_chunks++;
        } else if (c.entry_type == DMG_BLKX_IGNORE) {
            g_walk.ignore_chunks++;
        } else if (dmg_blkx_is_compressed_type(c.entry_type)) {
            g_walk.compressed_chunks++;
        }

        if (check_data_bounds != 0u && c.compressed_length > 0u) {
            QWORD end_off = 0u;
            rc = dmg_add_u64_checked(c.compressed_offset, c.compressed_length, &end_off);
            if (rc != DMG_OK) {
                g_walk.error_chunk_index = (INT32)i;
                return rc;
            }
            if (end_off > data_fork_len) {
                g_walk.error_chunk_index = (INT32)i;
                return DMG_ERR_DATA_BOUNDS;
            }
        }

        rc = dmg_add_u64_checked(
            g_walk.total_compressed_bytes,
            c.compressed_length,
            &g_walk.total_compressed_bytes
        );
        if (rc != DMG_OK) {
            g_walk.error_chunk_index = (INT32)i;
            return rc;
        }

        g_walk.data_chunks++;
    }

    if (g_walk.has_terminator == 0u) {
        return DMG_ERR_MISSING_TERM;
    }

    if (expected_sector != hdr.sector_count) {
        return DMG_ERR_SECTOR_MISMATCH;
    }

    g_walk.total_sectors = expected_sector;
    rc = dmg_sectors_to_bytes(expected_sector, &g_walk.total_uncompressed_bytes);
    if (rc != DMG_OK) {
        return rc;
    }

    return DMG_OK;
}

/*
 * Find the chunk index covering a relative sector within a BLKX table.
 * Populates g_chunk with the matching entry on success.
 */
WASM_EXPORT INT32 dmg_blkx_find_sector(const BYTE *buf, DWORD len, QWORD rel_sector) {
    DWORD num_chunks;
    DWORD needed = 0u;
    DWORD i;
    INT32 rc;

    if (buf == 0) {
        return DMG_ERR_NULL;
    }
    if (len < DMG_MISH_HEADER_SIZE) {
        return DMG_ERR_SIZE;
    }
    if (dmg_read_be32(buf + MISH_OFF_SIGNATURE) != DMG_MISH_SIGNATURE) {
        return DMG_ERR_SIGNATURE;
    }
    if (dmg_read_be32(buf + MISH_OFF_VERSION) != DMG_MISH_VERSION) {
        return DMG_ERR_VERSION;
    }

    num_chunks = dmg_read_be32(buf + MISH_OFF_NUM_CHUNKS);
    rc = dmg_blkx_table_bytes(num_chunks, &needed);
    if (rc != DMG_OK) {
        return rc;
    }
    if (len < needed) {
        return DMG_ERR_SIZE;
    }

    for (i = 0u; i < num_chunks; i++) {
        dmg_blkx_chunk_t c;
        QWORD end_sector = 0u;
        const BYTE *entry_ptr = buf + DMG_MISH_HEADER_SIZE + (i * DMG_BLKX_ENTRY_SIZE);
        dmg_chunk_decode_raw(entry_ptr, &c);

        if (c.entry_type == DMG_BLKX_TERM) {
            break;
        }
        if (c.entry_type == DMG_BLKX_COMMENT) {
            continue;
        }
        rc = dmg_add_u64_checked(c.sector_number, c.sector_count, &end_sector);
        if (rc != DMG_OK) {
            return rc;
        }
        if (rel_sector >= c.sector_number && rel_sector < end_sector) {
            dmg_copy_mem(&g_chunk, &c, (DWORD)sizeof(g_chunk));
            return (INT32)i;
        }
    }

    return DMG_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 dmg_blkx_read_chunk_at(const BYTE *buf, DWORD len, DWORD index) {
    DWORD num_chunks;
    DWORD needed = 0u;
    INT32 rc;

    if (buf == 0) {
        return DMG_ERR_NULL;
    }
    if (len < DMG_MISH_HEADER_SIZE) {
        return DMG_ERR_SIZE;
    }
    num_chunks = dmg_read_be32(buf + MISH_OFF_NUM_CHUNKS);
    if (index >= num_chunks) {
        return DMG_ERR_INDEX;
    }
    rc = dmg_blkx_table_bytes(num_chunks, &needed);
    if (rc != DMG_OK) {
        return rc;
    }
    if (len < needed) {
        return DMG_ERR_SIZE;
    }

    dmg_chunk_decode_raw(
        buf + DMG_MISH_HEADER_SIZE + (index * DMG_BLKX_ENTRY_SIZE),
        &g_chunk
    );
    return DMG_OK;
}

/* Walk result getters */

WASM_EXPORT DWORD dmg_walk_get_total_chunks(void)            { return g_walk.total_chunks; }
WASM_EXPORT DWORD dmg_walk_get_data_chunks(void)             { return g_walk.data_chunks; }
WASM_EXPORT DWORD dmg_walk_get_raw_chunks(void)              { return g_walk.raw_chunks; }
WASM_EXPORT DWORD dmg_walk_get_zero_chunks(void)             { return g_walk.zero_chunks; }
WASM_EXPORT DWORD dmg_walk_get_ignore_chunks(void)           { return g_walk.ignore_chunks; }
WASM_EXPORT DWORD dmg_walk_get_compressed_chunks(void)       { return g_walk.compressed_chunks; }
WASM_EXPORT DWORD dmg_walk_get_comment_chunks(void)          { return g_walk.comment_chunks; }
WASM_EXPORT DWORD dmg_walk_get_has_terminator(void)          { return g_walk.has_terminator; }
WASM_EXPORT QWORD dmg_walk_get_total_sectors(void)           { return g_walk.total_sectors; }
WASM_EXPORT QWORD dmg_walk_get_total_uncompressed_bytes(void){ return g_walk.total_uncompressed_bytes; }
WASM_EXPORT QWORD dmg_walk_get_total_compressed_bytes(void)  { return g_walk.total_compressed_bytes; }
WASM_EXPORT INT32 dmg_walk_get_error_chunk_index(void)       { return g_walk.error_chunk_index; }
