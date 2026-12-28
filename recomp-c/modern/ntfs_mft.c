/*
 * Standalone freestanding wasm32 Microsoft NTFS on-disk parser and verifier.
 *
 * Implements:
 *   1. NTFS BPB boot sector parser (OEM "NTFS    ", 0x55AA signature,
 *      bytes/sector, sectors/cluster, total sectors, MFT & MFTMirr LCNs,
 *      signed clusters-per-file-record and clusters-per-index-block
 *      decoding, volume serial number).
 *   2. MFT "FILE" record header parser and USA (Update Sequence Array)
 *      fixup verifier, applicator, and encoder (supports "FILE" and "INDX"
 *      multi-sector records with 512-byte stride fixups).
 *   3. Resident and non-resident attribute header walker with dedicated
 *      decoders for:
 *        - $STANDARD_INFORMATION (0x10)
 *        - $FILE_NAME            (0x30, full UTF-16LE -> UTF-8 with surrogates)
 *        - $DATA                 (0x80, resident slice or non-resident runs)
 *        - $INDEX_ROOT           (0x90, header + index entry walker)
 *        - $INDEX_ALLOCATION     (0xA0, non-resident runs)
 *   4. NTFS data-run list decoder (variable-length cluster count, signed
 *      delta LCN sign extension, sparse runs, VCN -> LCN lookup).
 *
 * Origins and specifications:
 *   - Microsoft NTFS on-disk structure specification (BPB, FILE/INDX USA
 *     fixup, attribute record headers, mapping pairs array data-run format).
 *   - src/storage/fs/ntfs.ts in this repository.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;
typedef int64_t  INT64;

#ifndef NULL
#define NULL ((void *)0)
#endif

#define NTFS_MODULE_VERSION             0x00010000u

/* ---- Status / error codes ---- */

#define NTFS_OK                         0
#define NTFS_ERR_NULL                   (-1)
#define NTFS_ERR_SIZE                   (-2)
#define NTFS_ERR_SIGNATURE              (-3)
#define NTFS_ERR_FORMAT                 (-4)
#define NTFS_ERR_BOUNDS                 (-5)
#define NTFS_ERR_USA_MISMATCH           (-6)
#define NTFS_ERR_INDEX                  (-7)
#define NTFS_ERR_CAPACITY               (-8)
#define NTFS_ERR_NOT_FOUND              (-9)
#define NTFS_ERR_ATTR_TYPE              (-10)

/* ---- On-disk constants ---- */

#define NTFS_SECTOR_STRIDE              512u
#define NTFS_BOOT_SIG                   0xAA55u
#define NTFS_BOOT_SIG_OFFSET            0x1FEu
#define NTFS_BPB_MIN_SIZE               84u
#define NTFS_BPB_SECTOR_SIZE            512u

/* "FILE" and "INDX" in little-endian u32 */
#define NTFS_SIG_FILE                   0x454C4946u
#define NTFS_SIG_INDX                   0x58444E49u
#define NTFS_SIG_BAAD                   0x44414142u

/* MFT record flags */
#define NTFS_MFT_FLAG_IN_USE            0x0001u
#define NTFS_MFT_FLAG_DIRECTORY         0x0002u
#define NTFS_MFT_FLAG_EXTENSION         0x0004u
#define NTFS_MFT_FLAG_SPECIAL_INDEX     0x0008u

/* Attribute type codes */
#define NTFS_ATTR_STANDARD_INFO         0x00000010u
#define NTFS_ATTR_ATTRIBUTE_LIST        0x00000020u
#define NTFS_ATTR_FILE_NAME             0x00000030u
#define NTFS_ATTR_OBJECT_ID             0x00000040u
#define NTFS_ATTR_SECURITY_DESCRIPTOR   0x00000050u
#define NTFS_ATTR_VOLUME_NAME           0x00000060u
#define NTFS_ATTR_VOLUME_INFO           0x00000070u
#define NTFS_ATTR_DATA                  0x00000080u
#define NTFS_ATTR_INDEX_ROOT            0x00000090u
#define NTFS_ATTR_INDEX_ALLOCATION      0x000000A0u
#define NTFS_ATTR_BITMAP                0x000000B0u
#define NTFS_ATTR_REPARSE_POINT         0x000000C0u
#define NTFS_ATTR_END                   0xFFFFFFFFu

/* $FILE_NAME namespaces */
#define NTFS_FN_NS_POSIX                0u
#define NTFS_FN_NS_WIN32                1u
#define NTFS_FN_NS_DOS                  2u
#define NTFS_FN_NS_WIN32_AND_DOS        3u

/* Index header / entry flags */
#define NTFS_INDEX_LARGE                0x01u
#define NTFS_INDEX_ENTRY_SUBNODE        0x01u
#define NTFS_INDEX_ENTRY_LAST           0x02u

/* Windows FILETIME epoch offset to Unix epoch in milliseconds */
#define NTFS_FILETIME_TO_UNIX_MS        11644473600000ULL

/* Static capacities */
#define NTFS_SCRATCH_SIZE               65536u
#define NTFS_OUTPUT_SIZE                16384u
#define NTFS_MAX_ATTRS                  64u
#define NTFS_MAX_ATTR_NAME_UTF8         128u
#define NTFS_MAX_FILENAME_UTF8          1024u
#define NTFS_MAX_DATA_RUNS              256u
#define NTFS_MAX_INDEX_ENTRIES          64u

/* ---- Static buffers (no large stack allocations) ---- */

static BYTE g_scratch[NTFS_SCRATCH_SIZE];
static BYTE g_output[NTFS_OUTPUT_SIZE];

/* ---- Parsed state structs ---- */

typedef struct {
    WORD  bytes_per_sector;
    BYTE  sectors_per_cluster;
    BYTE  media_descriptor;
    WORD  reserved_sectors;
    WORD  sectors_per_track;
    WORD  num_heads;
    DWORD hidden_sectors;
    DWORD bytes_per_cluster;
    QWORD total_sectors;
    QWORD total_clusters;
    QWORD mft_lcn;
    QWORD mft_mirr_lcn;
    BYTE  raw_clusters_per_mft;
    BYTE  raw_clusters_per_index;
    DWORD mft_record_size;
    DWORD index_block_size;
    QWORD volume_serial;
    DWORD checksum;
    BYTE  valid;
} NtfsBpb;

typedef struct {
    DWORD signature;
    WORD  usa_offset;
    WORD  usa_count;
    QWORD lsn;
    WORD  sequence_number;
    WORD  hard_link_count;
    WORD  first_attr_offset;
    WORD  flags;
    DWORD bytes_in_use;
    DWORD bytes_allocated;
    QWORD base_file_record;
    WORD  next_attr_id;
    DWORD mft_record_number;
    INT32 usa_bad_sector;
    BYTE  usa_applied;
    BYTE  valid;
} NtfsMftHeader;

typedef struct {
    DWORD type;
    DWORD record_offset;
    DWORD length;
    BYTE  non_resident;
    BYTE  name_len_utf16;
    WORD  name_offset;
    WORD  flags;
    WORD  attr_id;
    /* Resident fields */
    DWORD value_len;
    WORD  value_offset;
    BYTE  indexed_flag;
    /* Non-resident fields */
    QWORD start_vcn;
    QWORD end_vcn;
    WORD  data_runs_offset;
    WORD  compression_unit;
    QWORD alloc_size;
    QWORD real_size;
    QWORD init_size;
    /* Decoded attribute name (UTF-8, NUL-terminated) */
    BYTE  name_utf8[NTFS_MAX_ATTR_NAME_UTF8];
    DWORD name_utf8_len;
} NtfsAttrInfo;

typedef struct {
    QWORD creation_time;
    QWORD modification_time;
    QWORD mft_change_time;
    QWORD access_time;
    DWORD file_attributes;
    DWORD owner_id;
    DWORD security_id;
    QWORD quota_charged;
    QWORD usn;
    BYTE  has_v3_fields;
    BYTE  valid;
} NtfsStdInfo;

typedef struct {
    QWORD parent_ref;
    QWORD creation_time;
    QWORD modification_time;
    QWORD mft_change_time;
    QWORD access_time;
    QWORD alloc_size;
    QWORD real_size;
    DWORD file_attributes;
    DWORD reparse_value;
    BYTE  name_len_utf16;
    BYTE  name_space;
    BYTE  name_utf8[NTFS_MAX_FILENAME_UTF8];
    DWORD name_utf8_len;
    BYTE  valid;
} NtfsFileName;

typedef struct {
    QWORD vcn_start;
    QWORD length_clusters;
    INT64 delta_lcn;
    INT64 lcn;
    BYTE  is_sparse;
} NtfsDataRun;

typedef struct {
    QWORD mft_ref;
    WORD  entry_len;
    WORD  key_len;
    DWORD flags;
    BYTE  has_filename;
    BYTE  name_space;
    BYTE  name_utf8[NTFS_MAX_ATTR_NAME_UTF8];
    DWORD name_utf8_len;
    QWORD real_size;
    DWORD file_attributes;
} NtfsIndexEntry;

typedef struct {
    DWORD attr_type;
    DWORD collation_rule;
    DWORD index_alloc_entry_size;
    BYTE  raw_clusters_per_index;
    DWORD entries_offset;
    DWORD index_length;
    DWORD alloc_size;
    BYTE  flags;
    DWORD entry_count;
    BYTE  valid;
} NtfsIndexRoot;

static NtfsBpb        g_bpb;
static NtfsMftHeader  g_mft;
static NtfsAttrInfo   g_attrs[NTFS_MAX_ATTRS];
static DWORD          g_attr_count = 0u;
static NtfsStdInfo    g_std_info;
static NtfsFileName   g_file_name;
static NtfsDataRun    g_runs[NTFS_MAX_DATA_RUNS];
static DWORD          g_run_count = 0u;
static NtfsIndexRoot  g_index_root;
static NtfsIndexEntry g_index_entries[NTFS_MAX_INDEX_ENTRIES];

/* ---- Freestanding memory helpers (volatile to prevent libcall emission) ---- */

INTERNAL void ntfs_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void ntfs_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0]
        | ((DWORD)p[1] << 8)
        | ((DWORD)p[2] << 16)
        | ((DWORD)p[3] << 24);
}

INTERNAL QWORD read_le64(const BYTE *p) {
    return (QWORD)read_le32(p) | ((QWORD)read_le32(p + 4) << 32);
}

INTERNAL INT32 is_pow2_u32(DWORD v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

/* ---- UTF-16LE -> UTF-8 decoder (with full surrogate pair support) ---- */

INTERNAL INT32 ntfs_utf16le_to_utf8_internal(
    const BYTE *src,
    DWORD byte_len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD *out_len
) {
    DWORD i = 0u;
    DWORD o = 0u;
    if (out_len == NULL) {
        return NTFS_ERR_NULL;
    }
    *out_len = 0u;
    if (dst == NULL || dst_cap == 0u) {
        return NTFS_ERR_BOUNDS;
    }
    if (byte_len > 0u && src == NULL) {
        return NTFS_ERR_NULL;
    }
    if ((byte_len & 1u) != 0u) {
        byte_len -= 1u;
    }

    while (i + 2u <= byte_len) {
        DWORD cp = (DWORD)read_le16(src + i);
        i += 2u;

        /* Handle UTF-16 surrogate pairs */
        if (cp >= 0xD800u && cp <= 0xDBFFu) {
            if (i + 2u <= byte_len) {
                DWORD low = (DWORD)read_le16(src + i);
                if (low >= 0xDC00u && low <= 0xDFFFu) {
                    cp = 0x10000u + (((cp - 0xD800u) << 10) | (low - 0xDC00u));
                    i += 2u;
                } else {
                    cp = 0xFFFDu;
                }
            } else {
                cp = 0xFFFDu;
            }
        } else if (cp >= 0xDC00u && cp <= 0xDFFFu) {
            cp = 0xFFFDu;
        }

        if (cp <= 0x7Fu) {
            if (o + 1u >= dst_cap) {
                break;
            }
            dst[o++] = (BYTE)cp;
        } else if (cp <= 0x7FFu) {
            if (o + 2u >= dst_cap) {
                break;
            }
            dst[o++] = (BYTE)(0xC0u | (cp >> 6));
            dst[o++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else if (cp <= 0xFFFFu) {
            if (o + 3u >= dst_cap) {
                break;
            }
            dst[o++] = (BYTE)(0xE0u | (cp >> 12));
            dst[o++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            dst[o++] = (BYTE)(0x80u | (cp & 0x3Fu));
        } else {
            if (o + 4u >= dst_cap) {
                break;
            }
            dst[o++] = (BYTE)(0xF0u | (cp >> 18));
            dst[o++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
            dst[o++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
            dst[o++] = (BYTE)(0x80u | (cp & 0x3Fu));
        }
    }

    dst[o] = 0u;
    *out_len = o;
    return (INT32)o;
}

/* ---- Signed cluster-size field decoding ---- */

/*
 * NTFS stores clusters_per_file_record (0x40) and clusters_per_index_block (0x44)
 * as signed 8-bit integers:
 *   - If positive (> 0): size = value * bytes_per_cluster.
 *   - If negative (< 0): size = 1 << (-value), e.g., -10 (0xF6) -> 1024 bytes.
 * Parameter uses BYTE (uint8_t) to avoid wasm32 signed-char ABI signext issues.
 */
WASM_EXPORT DWORD ntfs_decode_cluster_size(BYTE raw_val, DWORD bytes_per_cluster) {
    if (raw_val == 0u) {
        return 0u;
    }
    if ((raw_val & 0x80u) != 0u) {
        DWORD shift = (DWORD)(256u - (DWORD)raw_val);
        if (shift < 9u || shift > 24u) {
            return 0u;
        }
        return 1u << shift;
    }
    if (bytes_per_cluster == 0u) {
        return 0u;
    }
    if ((DWORD)raw_val > (0x1000000u / bytes_per_cluster)) {
        return 0u;
    }
    return (DWORD)raw_val * bytes_per_cluster;
}

/* ---- Module metadata & static buffer accessors ---- */

WASM_EXPORT DWORD ntfs_module_version(void) {
    return NTFS_MODULE_VERSION;
}

WASM_EXPORT BYTE *ntfs_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ntfs_get_scratch_size(void) {
    return NTFS_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *ntfs_get_output_ptr(void) {
    return g_output;
}

WASM_EXPORT DWORD ntfs_get_output_size(void) {
    return NTFS_OUTPUT_SIZE;
}

WASM_EXPORT QWORD ntfs_filetime_to_unix_ms(QWORD filetime) {
    QWORD ms;
    if (filetime == 0ULL) {
        return 0ULL;
    }
    ms = filetime / 10000ULL;
    if (ms <= NTFS_FILETIME_TO_UNIX_MS) {
        return 0ULL;
    }
    return ms - NTFS_FILETIME_TO_UNIX_MS;
}

WASM_EXPORT INT32 ntfs_utf16le_to_utf8(
    const BYTE *src,
    DWORD byte_len,
    BYTE *dst,
    DWORD dst_cap
) {
    DWORD out_len = 0u;
    return ntfs_utf16le_to_utf8_internal(src, byte_len, dst, dst_cap, &out_len);
}

/* ---- 1. NTFS BPB Boot Sector Parser ---- */

WASM_EXPORT INT32 ntfs_parse_bpb(const BYTE *buf, DWORD len) {
    static const BYTE NTFS_OEM[8] = { 'N', 'T', 'F', 'S', ' ', ' ', ' ', ' ' };
    DWORD i;
    WORD  bps;
    BYTE  spc;
    DWORD bpc;
    QWORD total_sec;
    QWORD total_clus;
    QWORD mft_lcn;
    QWORD mft_mirr_lcn;
    BYTE  raw_mft;
    BYTE  raw_idx;
    DWORD mft_rec_size;
    DWORD idx_blk_size;

    ntfs_zero(&g_bpb, sizeof(g_bpb));

    if (buf == NULL) {
        return NTFS_ERR_NULL;
    }
    if (len < NTFS_BPB_SECTOR_SIZE) {
        return NTFS_ERR_SIZE;
    }

    /* Check OEM ID "NTFS    " at offset 0x03 */
    for (i = 0u; i < 8u; i++) {
        if (buf[3u + i] != NTFS_OEM[i]) {
            return NTFS_ERR_SIGNATURE;
        }
    }

    /* Check 0x55 0xAA boot signature at offset 0x1FE */
    if (read_le16(buf + NTFS_BOOT_SIG_OFFSET) != NTFS_BOOT_SIG) {
        return NTFS_ERR_SIGNATURE;
    }

    bps = read_le16(buf + 0x0Bu);
    if (!is_pow2_u32((DWORD)bps) || bps < 512u || bps > 4096u) {
        return NTFS_ERR_FORMAT;
    }

    spc = buf[0x0Du];
    if (spc == 0u) {
        return NTFS_ERR_FORMAT;
    }
    if (spc <= 128u) {
        if (!is_pow2_u32((DWORD)spc)) {
            return NTFS_ERR_FORMAT;
        }
        bpc = (DWORD)bps * (DWORD)spc;
    } else {
        /* NTFS extended cluster size encoding for >= 244 */
        DWORD shift = (DWORD)(256u - (DWORD)spc);
        if (shift > 12u) {
            return NTFS_ERR_FORMAT;
        }
        bpc = (DWORD)bps << shift;
    }

    total_sec = read_le64(buf + 0x28u);
    if (total_sec == 0ULL) {
        return NTFS_ERR_FORMAT;
    }

    if (spc <= 128u) {
        total_clus = total_sec / (QWORD)spc;
    } else {
        DWORD shift = (DWORD)(256u - (DWORD)spc);
        total_clus = total_sec >> shift;
    }
    if (total_clus == 0ULL) {
        return NTFS_ERR_FORMAT;
    }

    mft_lcn = read_le64(buf + 0x30u);
    mft_mirr_lcn = read_le64(buf + 0x38u);
    if (mft_lcn >= total_clus || mft_mirr_lcn >= total_clus) {
        return NTFS_ERR_BOUNDS;
    }

    raw_mft = buf[0x40u];
    mft_rec_size = ntfs_decode_cluster_size(raw_mft, bpc);
    if (mft_rec_size == 0u || mft_rec_size < NTFS_SECTOR_STRIDE) {
        return NTFS_ERR_FORMAT;
    }

    raw_idx = buf[0x44u];
    idx_blk_size = ntfs_decode_cluster_size(raw_idx, bpc);
    if (idx_blk_size == 0u || idx_blk_size < NTFS_SECTOR_STRIDE) {
        return NTFS_ERR_FORMAT;
    }

    g_bpb.bytes_per_sector = bps;
    g_bpb.sectors_per_cluster = spc;
    g_bpb.reserved_sectors = read_le16(buf + 0x0Eu);
    g_bpb.media_descriptor = buf[0x15u];
    g_bpb.sectors_per_track = read_le16(buf + 0x18u);
    g_bpb.num_heads = read_le16(buf + 0x1Au);
    g_bpb.hidden_sectors = read_le32(buf + 0x1Cu);
    g_bpb.bytes_per_cluster = bpc;
    g_bpb.total_sectors = total_sec;
    g_bpb.total_clusters = total_clus;
    g_bpb.mft_lcn = mft_lcn;
    g_bpb.mft_mirr_lcn = mft_mirr_lcn;
    g_bpb.raw_clusters_per_mft = raw_mft;
    g_bpb.raw_clusters_per_index = raw_idx;
    g_bpb.mft_record_size = mft_rec_size;
    g_bpb.index_block_size = idx_blk_size;
    g_bpb.volume_serial = read_le64(buf + 0x48u);
    g_bpb.checksum = read_le32(buf + 0x50u);
    g_bpb.valid = 1u;

    return NTFS_OK;
}

WASM_EXPORT DWORD ntfs_bpb_is_valid(void)              { return (DWORD)g_bpb.valid; }
WASM_EXPORT DWORD ntfs_bpb_bytes_per_sector(void)      { return (DWORD)g_bpb.bytes_per_sector; }
WASM_EXPORT DWORD ntfs_bpb_sectors_per_cluster(void)   { return (DWORD)g_bpb.sectors_per_cluster; }
WASM_EXPORT DWORD ntfs_bpb_bytes_per_cluster(void)     { return g_bpb.bytes_per_cluster; }
WASM_EXPORT QWORD ntfs_bpb_total_sectors(void)         { return g_bpb.total_sectors; }
WASM_EXPORT QWORD ntfs_bpb_total_clusters(void)        { return g_bpb.total_clusters; }
WASM_EXPORT QWORD ntfs_bpb_mft_lcn(void)               { return g_bpb.mft_lcn; }
WASM_EXPORT QWORD ntfs_bpb_mft_mirr_lcn(void)          { return g_bpb.mft_mirr_lcn; }
WASM_EXPORT DWORD ntfs_bpb_mft_record_size(void)       { return g_bpb.mft_record_size; }
WASM_EXPORT DWORD ntfs_bpb_index_block_size(void)      { return g_bpb.index_block_size; }
WASM_EXPORT QWORD ntfs_bpb_volume_serial(void)         { return g_bpb.volume_serial; }
WASM_EXPORT DWORD ntfs_bpb_media_descriptor(void)      { return (DWORD)g_bpb.media_descriptor; }
WASM_EXPORT DWORD ntfs_bpb_raw_clusters_per_mft(void)  { return (DWORD)g_bpb.raw_clusters_per_mft; }
WASM_EXPORT DWORD ntfs_bpb_raw_clusters_per_index(void){ return (DWORD)g_bpb.raw_clusters_per_index; }
WASM_EXPORT DWORD ntfs_bpb_hidden_sectors(void)        { return g_bpb.hidden_sectors; }
WASM_EXPORT DWORD ntfs_bpb_sectors_per_track(void)     { return (DWORD)g_bpb.sectors_per_track; }
WASM_EXPORT DWORD ntfs_bpb_num_heads(void)             { return (DWORD)g_bpb.num_heads; }

/* ---- 2. USA (Update Sequence Array) Fixup & MFT "FILE" Header ---- */

WASM_EXPORT INT32 ntfs_usa_verify(
    const BYTE *buf,
    DWORD len,
    DWORD usa_offset,
    DWORD usa_count
) {
    DWORD usa_bytes;
    DWORD sector_count;
    WORD  usn;
    DWORD i;

    if (buf == NULL) {
        return NTFS_ERR_NULL;
    }
    if (usa_count < 2u || usa_offset < 8u) {
        return NTFS_ERR_FORMAT;
    }
    if (usa_count > (0xFFFFFFFFu / 2u)) {
        return NTFS_ERR_BOUNDS;
    }
    usa_bytes = usa_count * 2u;
    if (usa_offset > len || usa_bytes > (len - usa_offset)) {
        return NTFS_ERR_BOUNDS;
    }
    sector_count = usa_count - 1u;
    if (sector_count > (len / NTFS_SECTOR_STRIDE)) {
        return NTFS_ERR_BOUNDS;
    }

    usn = read_le16(buf + usa_offset);
    for (i = 1u; i < usa_count; i++) {
        DWORD sec_end = i * NTFS_SECTOR_STRIDE - 2u;
        WORD  actual = read_le16(buf + sec_end);
        if (actual != usn) {
            g_mft.usa_bad_sector = (INT32)(i - 1u);
            return NTFS_ERR_USA_MISMATCH;
        }
    }

    g_mft.usa_bad_sector = -1;
    return NTFS_OK;
}

WASM_EXPORT INT32 ntfs_usa_apply(
    BYTE *buf,
    DWORD len,
    DWORD usa_offset,
    DWORD usa_count
) {
    INT32 rc;
    DWORD i;

    rc = ntfs_usa_verify(buf, len, usa_offset, usa_count);
    if (rc != NTFS_OK) {
        return rc;
    }

    for (i = 1u; i < usa_count; i++) {
        DWORD sec_end = i * NTFS_SECTOR_STRIDE - 2u;
        WORD  orig = read_le16(buf + usa_offset + i * 2u);
        write_le16(buf + sec_end, orig);
    }

    return NTFS_OK;
}

WASM_EXPORT INT32 ntfs_usa_encode(
    BYTE *buf,
    DWORD len,
    DWORD usa_offset,
    DWORD usa_count,
    WORD  usn
) {
    DWORD usa_bytes;
    DWORD sector_count;
    DWORD i;

    if (buf == NULL) {
        return NTFS_ERR_NULL;
    }
    if (usa_count < 2u || usa_offset < 8u) {
        return NTFS_ERR_FORMAT;
    }
    usa_bytes = usa_count * 2u;
    if (usa_offset > len || usa_bytes > (len - usa_offset)) {
        return NTFS_ERR_BOUNDS;
    }
    sector_count = usa_count - 1u;
    if (sector_count > (len / NTFS_SECTOR_STRIDE)) {
        return NTFS_ERR_BOUNDS;
    }

    write_le16(buf + usa_offset, usn);
    for (i = 1u; i < usa_count; i++) {
        DWORD sec_end = i * NTFS_SECTOR_STRIDE - 2u;
        WORD  orig = read_le16(buf + sec_end);
        write_le16(buf + usa_offset + i * 2u, orig);
        write_le16(buf + sec_end, usn);
    }

    return NTFS_OK;
}

WASM_EXPORT INT32 ntfs_parse_mft_header(
    BYTE *buf,
    DWORD len,
    INT32 apply_fixup
) {
    DWORD sig;
    WORD  usa_off;
    WORD  usa_cnt;
    WORD  first_attr;
    DWORD used;
    DWORD alloc;

    ntfs_zero(&g_mft, sizeof(g_mft));
    g_mft.usa_bad_sector = -1;

    if (buf == NULL) {
        return NTFS_ERR_NULL;
    }
    if (len < 0x30u) {
        return NTFS_ERR_SIZE;
    }

    sig = read_le32(buf + 0x00u);
    if (sig != NTFS_SIG_FILE) {
        return NTFS_ERR_SIGNATURE;
    }

    usa_off = read_le16(buf + 0x04u);
    usa_cnt = read_le16(buf + 0x06u);
    first_attr = read_le16(buf + 0x14u);
    used = read_le32(buf + 0x18u);
    alloc = read_le32(buf + 0x1Cu);

    if (first_attr < 0x2Au || (DWORD)first_attr >= len) {
        return NTFS_ERR_FORMAT;
    }
    if (alloc != 0u && alloc > len) {
        return NTFS_ERR_BOUNDS;
    }
    if (used != 0u && (used < (DWORD)first_attr || used > len)) {
        return NTFS_ERR_BOUNDS;
    }

    if (apply_fixup != 0) {
        INT32 rc = ntfs_usa_apply(buf, len, (DWORD)usa_off, (DWORD)usa_cnt);
        if (rc != NTFS_OK) {
            return rc;
        }
        g_mft.usa_applied = 1u;
    }

    g_mft.signature = sig;
    g_mft.usa_offset = usa_off;
    g_mft.usa_count = usa_cnt;
    g_mft.lsn = read_le64(buf + 0x08u);
    g_mft.sequence_number = read_le16(buf + 0x10u);
    g_mft.hard_link_count = read_le16(buf + 0x12u);
    g_mft.first_attr_offset = first_attr;
    g_mft.flags = read_le16(buf + 0x16u);
    g_mft.bytes_in_use = used;
    g_mft.bytes_allocated = alloc;
    g_mft.base_file_record = read_le64(buf + 0x20u);
    g_mft.next_attr_id = read_le16(buf + 0x28u);
    if (first_attr >= 0x30u) {
        g_mft.mft_record_number = read_le32(buf + 0x2Cu);
    } else {
        g_mft.mft_record_number = 0u;
    }
    g_mft.valid = 1u;

    return NTFS_OK;
}

WASM_EXPORT DWORD ntfs_mft_is_valid(void)              { return (DWORD)g_mft.valid; }
WASM_EXPORT DWORD ntfs_mft_signature(void)             { return g_mft.signature; }
WASM_EXPORT DWORD ntfs_mft_usa_offset(void)            { return (DWORD)g_mft.usa_offset; }
WASM_EXPORT DWORD ntfs_mft_usa_count(void)             { return (DWORD)g_mft.usa_count; }
WASM_EXPORT QWORD ntfs_mft_lsn(void)                   { return g_mft.lsn; }
WASM_EXPORT DWORD ntfs_mft_seq(void)                   { return (DWORD)g_mft.sequence_number; }
WASM_EXPORT DWORD ntfs_mft_hard_links(void)            { return (DWORD)g_mft.hard_link_count; }
WASM_EXPORT DWORD ntfs_mft_first_attr_offset(void)     { return (DWORD)g_mft.first_attr_offset; }
WASM_EXPORT DWORD ntfs_mft_flags(void)                 { return (DWORD)g_mft.flags; }
WASM_EXPORT DWORD ntfs_mft_is_in_use(void)             { return (g_mft.flags & NTFS_MFT_FLAG_IN_USE) ? 1u : 0u; }
WASM_EXPORT DWORD ntfs_mft_is_directory(void)          { return (g_mft.flags & NTFS_MFT_FLAG_DIRECTORY) ? 1u : 0u; }
WASM_EXPORT DWORD ntfs_mft_bytes_in_use(void)          { return g_mft.bytes_in_use; }
WASM_EXPORT DWORD ntfs_mft_bytes_allocated(void)       { return g_mft.bytes_allocated; }
WASM_EXPORT QWORD ntfs_mft_base_record(void)           { return g_mft.base_file_record; }
WASM_EXPORT DWORD ntfs_mft_next_attr_id(void)          { return (DWORD)g_mft.next_attr_id; }
WASM_EXPORT DWORD ntfs_mft_record_number(void)         { return g_mft.mft_record_number; }
WASM_EXPORT INT32 ntfs_mft_usa_bad_sector(void)        { return g_mft.usa_bad_sector; }
WASM_EXPORT DWORD ntfs_mft_usa_applied(void)           { return (DWORD)g_mft.usa_applied; }

/* ---- 3. Data-Run List Decoder ---- */

WASM_EXPORT INT32 ntfs_decode_data_runs(const BYTE *buf, DWORD len) {
    DWORD off = 0u;
    INT64 current_lcn = 0;
    QWORD current_vcn = 0ULL;
    DWORD count = 0u;

    ntfs_zero(g_runs, sizeof(g_runs));
    g_run_count = 0u;

    if (buf == NULL && len > 0u) {
        return NTFS_ERR_NULL;
    }

    while (off < len) {
        BYTE  header = buf[off++];
        DWORD len_bytes;
        DWORD off_bytes;
        QWORD run_len = 0ULL;
        DWORD i;

        if (header == 0u) {
            break;
        }
        len_bytes = (DWORD)(header & 0x0Fu);
        off_bytes = (DWORD)((header >> 4) & 0x0Fu);

        if (len_bytes == 0u || len_bytes > 8u || off_bytes > 8u) {
            return NTFS_ERR_FORMAT;
        }
        if (len_bytes + off_bytes > (len - off)) {
            return NTFS_ERR_BOUNDS;
        }
        if (count >= NTFS_MAX_DATA_RUNS) {
            return NTFS_ERR_CAPACITY;
        }

        for (i = 0u; i < len_bytes; i++) {
            run_len |= ((QWORD)buf[off + i]) << (i * 8u);
        }
        off += len_bytes;
        if (run_len == 0ULL) {
            return NTFS_ERR_FORMAT;
        }

        g_runs[count].vcn_start = current_vcn;
        g_runs[count].length_clusters = run_len;

        if (off_bytes == 0u) {
            g_runs[count].delta_lcn = 0;
            g_runs[count].lcn = -1;
            g_runs[count].is_sparse = 1u;
        } else {
            QWORD raw = 0ULL;
            INT64 delta;
            for (i = 0u; i < off_bytes; i++) {
                raw |= ((QWORD)buf[off + i]) << (i * 8u);
            }
            /* Sign-extend from the highest byte's MSB */
            if ((buf[off + off_bytes - 1u] & 0x80u) != 0u && off_bytes < 8u) {
                QWORD mask = ~((1ULL << (off_bytes * 8u)) - 1ULL);
                raw |= mask;
            }
            off += off_bytes;
            delta = (INT64)raw;
            if (delta < 0 && (-delta) > current_lcn) {
                return NTFS_ERR_FORMAT;
            }
            current_lcn += delta;
            g_runs[count].delta_lcn = delta;
            g_runs[count].lcn = current_lcn;
            g_runs[count].is_sparse = 0u;
        }

        current_vcn += run_len;
        count++;
    }

    g_run_count = count;
    return (INT32)count;
}

WASM_EXPORT DWORD ntfs_run_count(void) {
    return g_run_count;
}

WASM_EXPORT QWORD ntfs_run_vcn_start(DWORD idx) {
    if (idx >= g_run_count) return 0ULL;
    return g_runs[idx].vcn_start;
}

WASM_EXPORT QWORD ntfs_run_length(DWORD idx) {
    if (idx >= g_run_count) return 0ULL;
    return g_runs[idx].length_clusters;
}

WASM_EXPORT INT64 ntfs_run_lcn(DWORD idx) {
    if (idx >= g_run_count) return -1;
    return g_runs[idx].lcn;
}

WASM_EXPORT INT64 ntfs_run_delta_lcn(DWORD idx) {
    if (idx >= g_run_count) return 0;
    return g_runs[idx].delta_lcn;
}

WASM_EXPORT DWORD ntfs_run_is_sparse(DWORD idx) {
    if (idx >= g_run_count) return 0u;
    return (DWORD)g_runs[idx].is_sparse;
}

WASM_EXPORT INT64 ntfs_vcn_to_lcn(QWORD vcn) {
    DWORD i;
    for (i = 0u; i < g_run_count; i++) {
        QWORD start = g_runs[i].vcn_start;
        QWORD rlen = g_runs[i].length_clusters;
        if (vcn >= start && (vcn - start) < rlen) {
            if (g_runs[i].is_sparse != 0u) {
                return -1;
            }
            return g_runs[i].lcn + (INT64)(vcn - start);
        }
    }
    return -2;
}

/* ---- 4. Attribute Header Walker & Attribute Decoders ---- */

INTERNAL void ntfs_decode_std_info(const BYTE *val, DWORD val_len) {
    ntfs_zero(&g_std_info, sizeof(g_std_info));
    if (val == NULL || val_len < 48u) {
        return;
    }
    g_std_info.creation_time = read_le64(val + 0x00u);
    g_std_info.modification_time = read_le64(val + 0x08u);
    g_std_info.mft_change_time = read_le64(val + 0x10u);
    g_std_info.access_time = read_le64(val + 0x18u);
    g_std_info.file_attributes = read_le32(val + 0x20u);
    if (val_len >= 72u) {
        g_std_info.owner_id = read_le32(val + 0x30u);
        g_std_info.security_id = read_le32(val + 0x34u);
        g_std_info.quota_charged = read_le64(val + 0x38u);
        g_std_info.usn = read_le64(val + 0x40u);
        g_std_info.has_v3_fields = 1u;
    }
    g_std_info.valid = 1u;
}

INTERNAL INT32 ntfs_decode_file_name(const BYTE *val, DWORD val_len) {
    BYTE  name_len;
    DWORD name_bytes;
    DWORD out_len = 0u;

    ntfs_zero(&g_file_name, sizeof(g_file_name));
    if (val == NULL || val_len < 66u) {
        return NTFS_ERR_SIZE;
    }
    name_len = val[0x40u];
    name_bytes = (DWORD)name_len * 2u;
    if (66u + name_bytes > val_len) {
        return NTFS_ERR_BOUNDS;
    }

    g_file_name.parent_ref = read_le64(val + 0x00u);
    g_file_name.creation_time = read_le64(val + 0x08u);
    g_file_name.modification_time = read_le64(val + 0x10u);
    g_file_name.mft_change_time = read_le64(val + 0x18u);
    g_file_name.access_time = read_le64(val + 0x20u);
    g_file_name.alloc_size = read_le64(val + 0x28u);
    g_file_name.real_size = read_le64(val + 0x30u);
    g_file_name.file_attributes = read_le32(val + 0x38u);
    g_file_name.reparse_value = read_le32(val + 0x3Cu);
    g_file_name.name_len_utf16 = name_len;
    g_file_name.name_space = val[0x41u];

    if (name_bytes > 0u) {
        ntfs_utf16le_to_utf8_internal(
            val + 0x42u,
            name_bytes,
            g_file_name.name_utf8,
            NTFS_MAX_FILENAME_UTF8,
            &out_len
        );
    }
    g_file_name.name_utf8_len = out_len;
    g_file_name.valid = 1u;
    return NTFS_OK;
}

INTERNAL INT32 ntfs_decode_index_root(const BYTE *val, DWORD val_len) {
    DWORD entries_off;
    DWORD idx_len;
    DWORD alloc_size;
    DWORD off;
    DWORD limit;
    DWORD count = 0u;

    ntfs_zero(&g_index_root, sizeof(g_index_root));
    ntfs_zero(g_index_entries, sizeof(g_index_entries));

    if (val == NULL || val_len < 32u) {
        return NTFS_ERR_SIZE;
    }

    g_index_root.attr_type = read_le32(val + 0x00u);
    g_index_root.collation_rule = read_le32(val + 0x04u);
    g_index_root.index_alloc_entry_size = read_le32(val + 0x08u);
    g_index_root.raw_clusters_per_index = val[0x0Cu];

    /* Index node header starts at offset 0x10 inside $INDEX_ROOT */
    entries_off = read_le32(val + 0x10u);
    idx_len = read_le32(val + 0x14u);
    alloc_size = read_le32(val + 0x18u);
    g_index_root.entries_offset = entries_off;
    g_index_root.index_length = idx_len;
    g_index_root.alloc_size = alloc_size;
    g_index_root.flags = val[0x1Cu];

    if (16u + entries_off > val_len) {
        return NTFS_ERR_BOUNDS;
    }
    off = 16u + entries_off;
    limit = 16u + idx_len;
    if (limit > val_len || limit < off) {
        limit = val_len;
    }

    while (off + 16u <= limit && count < NTFS_MAX_INDEX_ENTRIES) {
        QWORD mft_ref = read_le64(val + off);
        WORD  entry_len = read_le16(val + off + 8u);
        WORD  key_len = read_le16(val + off + 10u);
        DWORD eflags = read_le32(val + off + 12u);

        if (entry_len < 16u || (DWORD)entry_len > (limit - off)) {
            break;
        }

        g_index_entries[count].mft_ref = mft_ref;
        g_index_entries[count].entry_len = entry_len;
        g_index_entries[count].key_len = key_len;
        g_index_entries[count].flags = eflags;

        if ((eflags & NTFS_INDEX_ENTRY_LAST) == 0u &&
            key_len >= 66u &&
            (DWORD)(16u + key_len) <= (DWORD)entry_len) {
            const BYTE *fn = val + off + 16u;
            BYTE  fn_len = fn[0x40u];
            DWORD fn_bytes = (DWORD)fn_len * 2u;
            if (66u + fn_bytes <= (DWORD)key_len) {
                DWORD out_len = 0u;
                g_index_entries[count].has_filename = 1u;
                g_index_entries[count].name_space = fn[0x41u];
                g_index_entries[count].real_size = read_le64(fn + 0x30u);
                g_index_entries[count].file_attributes = read_le32(fn + 0x38u);
                if (fn_bytes > 0u) {
                    ntfs_utf16le_to_utf8_internal(
                        fn + 0x42u,
                        fn_bytes,
                        g_index_entries[count].name_utf8,
                        NTFS_MAX_ATTR_NAME_UTF8,
                        &out_len
                    );
                }
                g_index_entries[count].name_utf8_len = out_len;
            }
        }

        count++;
        off += (DWORD)entry_len;
        if ((eflags & NTFS_INDEX_ENTRY_LAST) != 0u) {
            break;
        }
    }

    g_index_root.entry_count = count;
    g_index_root.valid = 1u;
    return NTFS_OK;
}

WASM_EXPORT INT32 ntfs_walk_attributes(
    const BYTE *buf,
    DWORD len,
    DWORD first_attr_offset
) {
    DWORD off = first_attr_offset;
    DWORD limit = len;
    DWORD count = 0u;

    ntfs_zero(g_attrs, sizeof(g_attrs));
    g_attr_count = 0u;
    ntfs_zero(&g_std_info, sizeof(g_std_info));
    ntfs_zero(&g_file_name, sizeof(g_file_name));
    ntfs_zero(&g_index_root, sizeof(g_index_root));
    ntfs_zero(g_index_entries, sizeof(g_index_entries));

    if (buf == NULL) {
        return NTFS_ERR_NULL;
    }
    if (first_attr_offset >= len) {
        return NTFS_ERR_BOUNDS;
    }

    while (off + 4u <= limit) {
        DWORD type = read_le32(buf + off);
        DWORD attr_len;
        BYTE  non_res;
        BYTE  name_len;
        WORD  name_off;
        NtfsAttrInfo *a;

        if (type == NTFS_ATTR_END || type == 0u) {
            break;
        }
        if (off + 16u > limit) {
            return NTFS_ERR_BOUNDS;
        }
        attr_len = read_le32(buf + off + 4u);
        if (attr_len < 16u || attr_len > (limit - off)) {
            return NTFS_ERR_BOUNDS;
        }
        if (count >= NTFS_MAX_ATTRS) {
            return NTFS_ERR_CAPACITY;
        }

        non_res = buf[off + 8u];
        name_len = buf[off + 9u];
        name_off = read_le16(buf + off + 10u);

        a = &g_attrs[count];
        a->type = type;
        a->record_offset = off;
        a->length = attr_len;
        a->non_resident = (non_res != 0u) ? 1u : 0u;
        a->name_len_utf16 = name_len;
        a->name_offset = name_off;
        a->flags = read_le16(buf + off + 12u);
        a->attr_id = read_le16(buf + off + 14u);

        if (name_len > 0u) {
            DWORD nbytes = (DWORD)name_len * 2u;
            if ((DWORD)name_off + nbytes <= attr_len) {
                DWORD out_len = 0u;
                ntfs_utf16le_to_utf8_internal(
                    buf + off + name_off,
                    nbytes,
                    a->name_utf8,
                    NTFS_MAX_ATTR_NAME_UTF8,
                    &out_len
                );
                a->name_utf8_len = out_len;
            }
        }

        if (a->non_resident == 0u) {
            DWORD vlen;
            WORD  voff;
            if (attr_len < 24u) {
                return NTFS_ERR_FORMAT;
            }
            vlen = read_le32(buf + off + 16u);
            voff = read_le16(buf + off + 20u);
            if ((DWORD)voff > attr_len || vlen > (attr_len - (DWORD)voff)) {
                return NTFS_ERR_BOUNDS;
            }
            a->value_len = vlen;
            a->value_offset = voff;
            a->indexed_flag = buf[off + 22u];
            a->real_size = (QWORD)vlen;

            if (type == NTFS_ATTR_STANDARD_INFO && !g_std_info.valid) {
                ntfs_decode_std_info(buf + off + voff, vlen);
            } else if (type == NTFS_ATTR_FILE_NAME) {
                /* Prefer Win32/Win32&DOS namespace over DOS-only 8.3 names */
                const BYTE *val = buf + off + voff;
                if (!g_file_name.valid ||
                    (g_file_name.name_space == NTFS_FN_NS_DOS &&
                     vlen >= 66u &&
                     val[0x41u] != NTFS_FN_NS_DOS)) {
                    ntfs_decode_file_name(val, vlen);
                }
            } else if (type == NTFS_ATTR_INDEX_ROOT && !g_index_root.valid) {
                ntfs_decode_index_root(buf + off + voff, vlen);
            }
        } else {
            WORD runs_off;
            if (attr_len < 64u) {
                return NTFS_ERR_FORMAT;
            }
            a->start_vcn = read_le64(buf + off + 0x10u);
            a->end_vcn = read_le64(buf + off + 0x18u);
            runs_off = read_le16(buf + off + 0x20u);
            a->compression_unit = read_le16(buf + off + 0x22u);
            a->alloc_size = read_le64(buf + off + 0x28u);
            a->real_size = read_le64(buf + off + 0x30u);
            a->init_size = read_le64(buf + off + 0x38u);
            if ((DWORD)runs_off > attr_len) {
                return NTFS_ERR_BOUNDS;
            }
            a->data_runs_offset = runs_off;
        }

        count++;
        off += attr_len;
    }

    g_attr_count = count;
    return (INT32)count;
}

WASM_EXPORT INT32 ntfs_find_attr(DWORD type) {
    DWORD i;
    for (i = 0u; i < g_attr_count; i++) {
        if (g_attrs[i].type == type) {
            return (INT32)i;
        }
    }
    return NTFS_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 ntfs_decode_attr_data_runs(
    const BYTE *record_buf,
    DWORD record_len,
    DWORD attr_idx
) {
    const NtfsAttrInfo *a;
    DWORD runs_abs;
    if (record_buf == NULL) {
        return NTFS_ERR_NULL;
    }
    if (attr_idx >= g_attr_count) {
        return NTFS_ERR_INDEX;
    }
    a = &g_attrs[attr_idx];
    if (a->non_resident == 0u) {
        return NTFS_ERR_ATTR_TYPE;
    }
    if (a->record_offset > record_len || a->length > (record_len - a->record_offset)) {
        return NTFS_ERR_BOUNDS;
    }
    if ((DWORD)a->data_runs_offset > a->length) {
        return NTFS_ERR_BOUNDS;
    }
    runs_abs = a->record_offset + (DWORD)a->data_runs_offset;
    return ntfs_decode_data_runs(record_buf + runs_abs, a->length - (DWORD)a->data_runs_offset);
}

WASM_EXPORT INT32 ntfs_read_attr_name_utf8(DWORD attr_idx, BYTE *dst, DWORD dst_cap) {
    const NtfsAttrInfo *a;
    DWORD copy_len;
    if (dst == NULL || dst_cap == 0u) {
        return NTFS_ERR_BOUNDS;
    }
    if (attr_idx >= g_attr_count) {
        return NTFS_ERR_INDEX;
    }
    a = &g_attrs[attr_idx];
    copy_len = a->name_utf8_len;
    if (copy_len >= dst_cap) {
        copy_len = dst_cap - 1u;
    }
    if (copy_len > 0u) {
        ntfs_copy(dst, a->name_utf8, copy_len);
    }
    dst[copy_len] = 0u;
    return (INT32)copy_len;
}

WASM_EXPORT INT32 ntfs_read_attr_resident_data(
    const BYTE *record_buf,
    DWORD record_len,
    DWORD attr_idx,
    BYTE *dst,
    DWORD dst_cap
) {
    const NtfsAttrInfo *a;
    DWORD val_abs;
    DWORD copy_len;
    if (record_buf == NULL || dst == NULL) {
        return NTFS_ERR_NULL;
    }
    if (attr_idx >= g_attr_count) {
        return NTFS_ERR_INDEX;
    }
    a = &g_attrs[attr_idx];
    if (a->non_resident != 0u) {
        return NTFS_ERR_ATTR_TYPE;
    }
    val_abs = a->record_offset + (DWORD)a->value_offset;
    if (val_abs > record_len || a->value_len > (record_len - val_abs)) {
        return NTFS_ERR_BOUNDS;
    }
    copy_len = a->value_len;
    if (copy_len > dst_cap) {
        copy_len = dst_cap;
    }
    if (copy_len > 0u) {
        ntfs_copy(dst, record_buf + val_abs, copy_len);
    }
    return (INT32)copy_len;
}

/* ---- Attribute header getters ---- */

WASM_EXPORT DWORD ntfs_attr_count(void) { return g_attr_count; }
WASM_EXPORT DWORD ntfs_attr_type(DWORD i) { return (i < g_attr_count) ? g_attrs[i].type : 0u; }
WASM_EXPORT DWORD ntfs_attr_offset(DWORD i) { return (i < g_attr_count) ? g_attrs[i].record_offset : 0u; }
WASM_EXPORT DWORD ntfs_attr_length(DWORD i) { return (i < g_attr_count) ? g_attrs[i].length : 0u; }
WASM_EXPORT DWORD ntfs_attr_is_non_resident(DWORD i) { return (i < g_attr_count) ? (DWORD)g_attrs[i].non_resident : 0u; }
WASM_EXPORT DWORD ntfs_attr_id(DWORD i) { return (i < g_attr_count) ? (DWORD)g_attrs[i].attr_id : 0u; }
WASM_EXPORT DWORD ntfs_attr_flags(DWORD i) { return (i < g_attr_count) ? (DWORD)g_attrs[i].flags : 0u; }
WASM_EXPORT DWORD ntfs_attr_name_len(DWORD i) { return (i < g_attr_count) ? g_attrs[i].name_utf8_len : 0u; }
WASM_EXPORT DWORD ntfs_attr_value_len(DWORD i) { return (i < g_attr_count) ? g_attrs[i].value_len : 0u; }
WASM_EXPORT DWORD ntfs_attr_value_offset(DWORD i) { return (i < g_attr_count) ? (DWORD)g_attrs[i].value_offset : 0u; }
WASM_EXPORT QWORD ntfs_attr_start_vcn(DWORD i) { return (i < g_attr_count) ? g_attrs[i].start_vcn : 0ULL; }
WASM_EXPORT QWORD ntfs_attr_end_vcn(DWORD i) { return (i < g_attr_count) ? g_attrs[i].end_vcn : 0ULL; }
WASM_EXPORT QWORD ntfs_attr_alloc_size(DWORD i) { return (i < g_attr_count) ? g_attrs[i].alloc_size : 0ULL; }
WASM_EXPORT QWORD ntfs_attr_real_size(DWORD i) { return (i < g_attr_count) ? g_attrs[i].real_size : 0ULL; }
WASM_EXPORT QWORD ntfs_attr_init_size(DWORD i) { return (i < g_attr_count) ? g_attrs[i].init_size : 0ULL; }
WASM_EXPORT DWORD ntfs_attr_runs_offset(DWORD i) { return (i < g_attr_count) ? (DWORD)g_attrs[i].data_runs_offset : 0u; }

/* ---- $STANDARD_INFORMATION (0x10) getters ---- */

WASM_EXPORT DWORD ntfs_stdinfo_is_valid(void)       { return (DWORD)g_std_info.valid; }
WASM_EXPORT QWORD ntfs_stdinfo_ctime(void)          { return g_std_info.creation_time; }
WASM_EXPORT QWORD ntfs_stdinfo_mtime(void)          { return g_std_info.modification_time; }
WASM_EXPORT QWORD ntfs_stdinfo_mft_time(void)       { return g_std_info.mft_change_time; }
WASM_EXPORT QWORD ntfs_stdinfo_atime(void)          { return g_std_info.access_time; }
WASM_EXPORT DWORD ntfs_stdinfo_file_attrs(void)     { return g_std_info.file_attributes; }
WASM_EXPORT DWORD ntfs_stdinfo_owner_id(void)       { return g_std_info.owner_id; }
WASM_EXPORT DWORD ntfs_stdinfo_security_id(void)    { return g_std_info.security_id; }
WASM_EXPORT QWORD ntfs_stdinfo_usn(void)            { return g_std_info.usn; }

/* ---- $FILE_NAME (0x30) getters ---- */

WASM_EXPORT DWORD ntfs_filename_is_valid(void)      { return (DWORD)g_file_name.valid; }
WASM_EXPORT QWORD ntfs_filename_parent_ref(void)    { return g_file_name.parent_ref; }
WASM_EXPORT QWORD ntfs_filename_real_size(void)     { return g_file_name.real_size; }
WASM_EXPORT QWORD ntfs_filename_alloc_size(void)    { return g_file_name.alloc_size; }
WASM_EXPORT DWORD ntfs_filename_file_attrs(void)    { return g_file_name.file_attributes; }
WASM_EXPORT DWORD ntfs_filename_namespace(void)     { return (DWORD)g_file_name.name_space; }
WASM_EXPORT DWORD ntfs_filename_utf8_len(void)      { return g_file_name.name_utf8_len; }

WASM_EXPORT INT32 ntfs_read_filename_utf8(BYTE *dst, DWORD dst_cap) {
    DWORD copy_len;
    if (dst == NULL || dst_cap == 0u) {
        return NTFS_ERR_BOUNDS;
    }
    if (!g_file_name.valid) {
        return NTFS_ERR_NOT_FOUND;
    }
    copy_len = g_file_name.name_utf8_len;
    if (copy_len >= dst_cap) {
        copy_len = dst_cap - 1u;
    }
    if (copy_len > 0u) {
        ntfs_copy(dst, g_file_name.name_utf8, copy_len);
    }
    dst[copy_len] = 0u;
    return (INT32)copy_len;
}

/* ---- $INDEX_ROOT (0x90) getters ---- */

WASM_EXPORT DWORD ntfs_index_root_is_valid(void)      { return (DWORD)g_index_root.valid; }
WASM_EXPORT DWORD ntfs_index_root_attr_type(void)     { return g_index_root.attr_type; }
WASM_EXPORT DWORD ntfs_index_root_collation(void)     { return g_index_root.collation_rule; }
WASM_EXPORT DWORD ntfs_index_root_entry_size(void)    { return g_index_root.index_alloc_entry_size; }
WASM_EXPORT DWORD ntfs_index_root_flags(void)         { return (DWORD)g_index_root.flags; }
WASM_EXPORT DWORD ntfs_index_root_entry_count(void)   { return g_index_root.entry_count; }

WASM_EXPORT QWORD ntfs_index_entry_mft_ref(DWORD i) {
    return (i < g_index_root.entry_count) ? g_index_entries[i].mft_ref : 0ULL;
}

WASM_EXPORT DWORD ntfs_index_entry_flags(DWORD i) {
    return (i < g_index_root.entry_count) ? g_index_entries[i].flags : 0u;
}

WASM_EXPORT DWORD ntfs_index_entry_has_filename(DWORD i) {
    return (i < g_index_root.entry_count) ? (DWORD)g_index_entries[i].has_filename : 0u;
}

WASM_EXPORT QWORD ntfs_index_entry_real_size(DWORD i) {
    return (i < g_index_root.entry_count) ? g_index_entries[i].real_size : 0ULL;
}

WASM_EXPORT DWORD ntfs_index_entry_file_attrs(DWORD i) {
    return (i < g_index_root.entry_count) ? g_index_entries[i].file_attributes : 0u;
}

WASM_EXPORT INT32 ntfs_read_index_entry_name_utf8(DWORD i, BYTE *dst, DWORD dst_cap) {
    DWORD copy_len;
    if (dst == NULL || dst_cap == 0u) {
        return NTFS_ERR_BOUNDS;
    }
    if (i >= g_index_root.entry_count) {
        return NTFS_ERR_INDEX;
    }
    if (!g_index_entries[i].has_filename) {
        return NTFS_ERR_NOT_FOUND;
    }
    copy_len = g_index_entries[i].name_utf8_len;
    if (copy_len >= dst_cap) {
        copy_len = dst_cap - 1u;
    }
    if (copy_len > 0u) {
        ntfs_copy(dst, g_index_entries[i].name_utf8, copy_len);
    }
    dst[copy_len] = 0u;
    return (INT32)copy_len;
}
