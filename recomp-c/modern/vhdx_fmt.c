/*
 * Standalone freestanding wasm32 Microsoft VHD and VHDX virtual hard disk
 * format parser and checksum verifier (backing virtdisk.dll / Hyper-V).
 *
 * Specifications implemented:
 * - Castagnoli CRC-32C (reflected polynomial 0x82F63B78, init ~0, xorout ~0)
 * - Microsoft VHD Image Format Specification v1.0 (big-endian fields):
 *     * 512-byte Hard Disk Footer ("conectix" cookie, features, format version,
 *       data offset, timestamp, creator app/version/OS, original/current size,
 *       CHS geometry, disk type 2/3/4, ones-complement byte-sum checksum,
 *       16-byte Unique ID, saved state)
 *     * 1024-byte Dynamic Disk Header ("cxsparse" cookie, table offset, header
 *       version, max table entries, block size, ones-complement byte-sum
 *       checksum, parent unique ID, parent timestamp)
 *     * CHS geometry calculation per VHD specification Appendix
 * - Microsoft VHDX Format Specification v1.0 / MS-VHDX (little-endian fields):
 *     * File Type Identifier ("vhdxfile" signature + optional UTF-16LE creator)
 *     * 4096-byte Header structure in 64 KiB slot ("head" signature, CRC-32C
 *       checksum verification, sequence number, FileWriteGuid, DataWriteGuid,
 *       LogGuid, LogVersion, Version, LogLength, LogOffset)
 *     * Dual-header active header selector (higher sequence number among valid
 *       headers)
 *     * 64 KiB Region Table ("regi" signature, CRC-32C checksum verification,
 *       EntryCount <= 2047, 32-byte entries, BAT & Metadata region GUID lookup)
 *
 * Build constraints:
 * - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No libc memcpy/memset/memcmp imports (-fno-builtin + volatile loops).
 * - No signed char ABI parameters (BYTE / uint8_t only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- ABI version and status codes ---- */

#define VHDX_FMT_ABI_VERSION        0x00010000u

#define VH_OK                        0
#define VH_ERR_NULL                 -1
#define VH_ERR_TRUNCATED            -2
#define VH_ERR_BAD_MAGIC            -3
#define VH_ERR_BAD_CHECKSUM         -4
#define VH_ERR_BAD_VERSION          -5
#define VH_ERR_BAD_DISK_TYPE        -6
#define VH_ERR_BAD_ENTRY_COUNT      -7
#define VH_ERR_NO_VALID_HEADER      -8
#define VH_ERR_NOT_FOUND            -9
#define VH_ERR_BAD_PARAM            -10
#define VH_ERR_BAD_ALIGNMENT        -11
#define VH_ERR_BAD_INDEX            -12

/* ---- Format constants ---- */

#define VHD_FOOTER_SIZE             512u
#define VHD_DYN_HEADER_SIZE         1024u
#define VHD_FOOTER_CHECKSUM_OFF     64u
#define VHD_DYN_CHECKSUM_OFF        36u
#define VHD_FORMAT_VERSION          0x00010000u
#define VHD_DYN_VERSION             0x00010000u

#define VHD_TYPE_NONE               0u
#define VHD_TYPE_FIXED              2u
#define VHD_TYPE_DYNAMIC            3u
#define VHD_TYPE_DIFFERENCING       4u

#define VHDX_FILE_ID_MIN_SIZE       8u
#define VHDX_FILE_ID_SLOT_SIZE      65536u
#define VHDX_CREATOR_OFF            8u
#define VHDX_CREATOR_MAX_BYTES      512u

#define VHDX_HEADER_CRC_SIZE        4096u
#define VHDX_HEADER_SLOT_SIZE       65536u
#define VHDX_HEADER_CHECKSUM_OFF    4u
#define VHDX_HEADER_VERSION         1u
#define VHDX_HEADER_LOG_VERSION     0u
#define VHDX_MIB                    1048576u

#define VHDX_REGION_TABLE_SIZE      65536u
#define VHDX_REGION_HDR_SIZE        16u
#define VHDX_REGION_ENTRY_SIZE      32u
#define VHDX_REGION_CHECKSUM_OFF    4u
#define VHDX_REGION_MAX_ENTRIES     2047u
#define VHDX_STORED_MAX_REGIONS     128u

#define VHDX_SIG_HEAD               0x64616568u /* "head" LE */
#define VHDX_SIG_REGI               0x69676572u /* "regi" LE */

#define CRC32C_POLY_REFLECTED       0x82F63B78u

/* ---- Well-known VHDX region GUIDs (little-endian Windows GUID layout) ---- */

/* BAT Region: 2DC27766-F623-4200-9D64-115E9BFD4A08 */
static const BYTE k_vhdx_guid_bat[16] = {
    0x66u, 0x77u, 0xC2u, 0x2Du,
    0x23u, 0xF6u,
    0x00u, 0x42u,
    0x9Du, 0x64u,
    0x11u, 0x5Eu, 0x9Bu, 0xFDu, 0x4Au, 0x08u
};

/* Metadata Region: 8B7CA206-4790-4B9A-B8FE-575F050F886E */
static const BYTE k_vhdx_guid_metadata[16] = {
    0x06u, 0xA2u, 0x7Cu, 0x8Bu,
    0x90u, 0x47u,
    0x9Au, 0x4Bu,
    0xB8u, 0xFEu,
    0x57u, 0x5Fu, 0x05u, 0x0Fu, 0x88u, 0x6Eu
};

/* ---- Parsed structures ---- */

typedef struct {
    DWORD valid;
    DWORD features;
    DWORD format_version;
    QWORD data_offset;
    DWORD timestamp;
    DWORD creator_app;       /* raw 4 bytes as BE uint32 */
    DWORD creator_version;
    DWORD creator_host_os;   /* raw 4 bytes as BE uint32 */
    QWORD original_size;
    QWORD current_size;
    WORD  cylinders;
    BYTE  heads;
    BYTE  sectors_per_track;
    DWORD disk_type;
    DWORD stored_checksum;
    DWORD computed_checksum;
    BYTE  unique_id[16];
    BYTE  saved_state;
    BYTE  pad[3];
} VhdFooterInfo;

typedef struct {
    DWORD valid;
    QWORD data_offset;
    QWORD table_offset;
    DWORD header_version;
    DWORD max_table_entries;
    DWORD block_size;
    DWORD stored_checksum;
    DWORD computed_checksum;
    BYTE  parent_unique_id[16];
    DWORD parent_timestamp;
} VhdDynHeaderInfo;

typedef struct {
    DWORD valid;
    DWORD stored_checksum;
    DWORD computed_checksum;
    QWORD sequence_number;
    BYTE  file_write_guid[16];
    BYTE  data_write_guid[16];
    BYTE  log_guid[16];
    WORD  log_version;
    WORD  version;
    DWORD log_length;
    QWORD log_offset;
} VhdxHeaderInfo;

typedef struct {
    BYTE  guid[16];
    QWORD file_offset;
    DWORD length;
    DWORD required;
} VhdxRegionEntry;

typedef struct {
    DWORD valid;
    DWORD stored_checksum;
    DWORD computed_checksum;
    DWORD entry_count;
    DWORD stored_count;
    DWORD has_bat;
    DWORD has_metadata;
    QWORD bat_offset;
    DWORD bat_length;
    DWORD bat_required;
    QWORD metadata_offset;
    DWORD metadata_length;
    DWORD metadata_required;
} VhdxRegionTableInfo;

/* ---- Static state (keeps wasm32 stack tiny) ---- */

static DWORD g_crc32c_table[256];
static DWORD g_crc32c_init = 0u;

/* 64 KiB shared I/O staging buffer for JS/wasm interop */
static BYTE g_io_buf[VHDX_REGION_TABLE_SIZE];

static VhdFooterInfo       g_vhd_footer;
static VhdDynHeaderInfo    g_vhd_dyn;
static VhdxHeaderInfo      g_vhdx_hdr[2];
static VhdxHeaderInfo      g_vhdx_active_hdr;
static LONG                g_vhdx_active_idx = -1;
static VhdxRegionTableInfo g_vhdx_rt;
static VhdxRegionEntry     g_vhdx_entries[VHDX_STORED_MAX_REGIONS];

/* ---- Freestanding memory helpers (prevent clang memcpy/memset imports) ---- */

INTERNAL void vh_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void vh_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int vh_memeq(const BYTE *a, const BYTE *b, size_t n) {
    size_t i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int vh_is_zero(const BYTE *p, size_t n) {
    size_t i;
    for (i = 0u; i < n; i++) {
        if (p[i] != 0u) {
            return 0;
        }
    }
    return 1;
}

/* ---- Endian load/store helpers ---- */

INTERNAL WORD vh_load_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD vh_load_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24)
         | ((DWORD)p[1] << 16)
         | ((DWORD)p[2] << 8)
         | ((DWORD)p[3]);
}

INTERNAL QWORD vh_load_be64(const BYTE *p) {
    return ((QWORD)p[0] << 56)
         | ((QWORD)p[1] << 48)
         | ((QWORD)p[2] << 40)
         | ((QWORD)p[3] << 32)
         | ((QWORD)p[4] << 24)
         | ((QWORD)p[5] << 16)
         | ((QWORD)p[6] << 8)
         | ((QWORD)p[7]);
}

INTERNAL void vh_store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)(v >> 16);
    p[2] = (BYTE)(v >> 8);
    p[3] = (BYTE)(v);
}

INTERNAL WORD vh_load_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD vh_load_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD vh_load_le64(const BYTE *p) {
    return ((QWORD)p[0])
         | ((QWORD)p[1] << 8)
         | ((QWORD)p[2] << 16)
         | ((QWORD)p[3] << 24)
         | ((QWORD)p[4] << 32)
         | ((QWORD)p[5] << 40)
         | ((QWORD)p[6] << 48)
         | ((QWORD)p[7] << 56);
}

INTERNAL void vh_store_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v);
    p[1] = (BYTE)(v >> 8);
    p[2] = (BYTE)(v >> 16);
    p[3] = (BYTE)(v >> 24);
}

/* ---- Castagnoli CRC-32C (0x82F63B78) ---- */

INTERNAL void crc32c_init_table(void) {
    DWORD i;
    DWORD j;
    if (g_crc32c_init) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        DWORD c = i;
        for (j = 0u; j < 8u; j++) {
            if (c & 1u) {
                c = (c >> 1) ^ CRC32C_POLY_REFLECTED;
            } else {
                c >>= 1;
            }
        }
        g_crc32c_table[i] = c;
    }
    g_crc32c_init = 1u;
}

INTERNAL DWORD crc32c_update_internal(DWORD crc, const BYTE *data, size_t len) {
    size_t i;
    crc32c_init_table();
    for (i = 0u; i < len; i++) {
        DWORD idx = (crc ^ (DWORD)data[i]) & 0xFFu;
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return crc;
}

INTERNAL DWORD crc32c_with_zero_field(const BYTE *data, size_t len, size_t zero_off) {
    DWORD crc = 0xFFFFFFFFu;
    size_t i;
    crc32c_init_table();
    for (i = 0u; i < len; i++) {
        BYTE b = (i >= zero_off && i < zero_off + 4u) ? 0u : data[i];
        DWORD idx = (crc ^ (DWORD)b) & 0xFFu;
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return ~crc;
}

/* ---- VHD ones-complement byte-sum checksum ---- */

INTERNAL DWORD vhd_checksum_internal(const BYTE *data, size_t len, size_t skip_off) {
    DWORD sum = 0u;
    size_t i;
    for (i = 0u; i < len; i++) {
        if (i >= skip_off && i < skip_off + 4u) {
            continue;
        }
        sum += (DWORD)data[i];
    }
    return ~sum;
}

/* ---- Exported utilities and staging buffer ---- */

WASM_EXPORT DWORD vhdx_fmt_version(void) {
    return VHDX_FMT_ABI_VERSION;
}

WASM_EXPORT BYTE *vhdx_fmt_get_buf(void) {
    return g_io_buf;
}

WASM_EXPORT DWORD vhdx_fmt_get_buf_cap(void) {
    return VHDX_REGION_TABLE_SIZE;
}

WASM_EXPORT DWORD vhdx_fmt_crc32c(const BYTE *data, DWORD len) {
    if (!data && len > 0u) {
        return 0u;
    }
    return ~crc32c_update_internal(0xFFFFFFFFu, data, (size_t)len);
}

WASM_EXPORT DWORD vhdx_fmt_crc32c_update(DWORD prev_crc, const BYTE *data, DWORD len) {
    if (!data && len > 0u) {
        return prev_crc;
    }
    return ~crc32c_update_internal(~prev_crc, data, (size_t)len);
}

WASM_EXPORT DWORD vhdx_fmt_crc32c_buf(DWORD len) {
    if (len > VHDX_REGION_TABLE_SIZE) {
        return 0u;
    }
    return ~crc32c_update_internal(0xFFFFFFFFu, g_io_buf, (size_t)len);
}

WASM_EXPORT DWORD vhdx_fmt_guid_bat_ptr(void) {
    return (DWORD)(uintptr_t)k_vhdx_guid_bat;
}

WASM_EXPORT DWORD vhdx_fmt_guid_metadata_ptr(void) {
    return (DWORD)(uintptr_t)k_vhdx_guid_metadata;
}

/* ---- VHD Footer parser and checksum verifier ---- */

WASM_EXPORT DWORD vhd_footer_checksum(const BYTE *footer, DWORD len) {
    if (!footer || len < VHD_FOOTER_SIZE) {
        return 0u;
    }
    return vhd_checksum_internal(footer, VHD_FOOTER_SIZE, VHD_FOOTER_CHECKSUM_OFF);
}

WASM_EXPORT LONG vhd_footer_stamp_checksum(BYTE *footer, DWORD len) {
    DWORD sum;
    if (!footer || len < VHD_FOOTER_SIZE) {
        return VH_ERR_TRUNCATED;
    }
    sum = vhd_checksum_internal(footer, VHD_FOOTER_SIZE, VHD_FOOTER_CHECKSUM_OFF);
    vh_store_be32(footer + VHD_FOOTER_CHECKSUM_OFF, sum);
    return VH_OK;
}

WASM_EXPORT LONG vhd_parse_footer(const BYTE *data, DWORD len) {
    static const BYTE k_cookie[8] = { 'c', 'o', 'n', 'e', 'c', 't', 'i', 'x' };
    DWORD disk_type;
    DWORD stored_csum;
    DWORD computed_csum;
    DWORD version;

    vh_memzero(&g_vhd_footer, sizeof(g_vhd_footer));
    if (!data) {
        return VH_ERR_NULL;
    }
    if (len < VHD_FOOTER_SIZE) {
        return VH_ERR_TRUNCATED;
    }
    if (!vh_memeq(data, k_cookie, 8u)) {
        return VH_ERR_BAD_MAGIC;
    }

    stored_csum = vh_load_be32(data + VHD_FOOTER_CHECKSUM_OFF);
    computed_csum = vhd_checksum_internal(data, VHD_FOOTER_SIZE, VHD_FOOTER_CHECKSUM_OFF);
    g_vhd_footer.stored_checksum = stored_csum;
    g_vhd_footer.computed_checksum = computed_csum;
    if (stored_csum != computed_csum) {
        return VH_ERR_BAD_CHECKSUM;
    }

    version = vh_load_be32(data + 12u);
    if (version != VHD_FORMAT_VERSION) {
        return VH_ERR_BAD_VERSION;
    }

    disk_type = vh_load_be32(data + 60u);
    if (disk_type != VHD_TYPE_FIXED &&
        disk_type != VHD_TYPE_DYNAMIC &&
        disk_type != VHD_TYPE_DIFFERENCING) {
        return VH_ERR_BAD_DISK_TYPE;
    }

    g_vhd_footer.features          = vh_load_be32(data + 8u);
    g_vhd_footer.format_version    = version;
    g_vhd_footer.data_offset       = vh_load_be64(data + 16u);
    g_vhd_footer.timestamp         = vh_load_be32(data + 24u);
    g_vhd_footer.creator_app       = vh_load_be32(data + 28u);
    g_vhd_footer.creator_version   = vh_load_be32(data + 32u);
    g_vhd_footer.creator_host_os   = vh_load_be32(data + 36u);
    g_vhd_footer.original_size     = vh_load_be64(data + 40u);
    g_vhd_footer.current_size      = vh_load_be64(data + 48u);
    g_vhd_footer.cylinders         = vh_load_be16(data + 56u);
    g_vhd_footer.heads             = data[58u];
    g_vhd_footer.sectors_per_track = data[59u];
    g_vhd_footer.disk_type         = disk_type;
    vh_memcpy(g_vhd_footer.unique_id, data + 68u, 16u);
    g_vhd_footer.saved_state       = data[84u];
    g_vhd_footer.valid             = 1u;

    return VH_OK;
}

WASM_EXPORT LONG vhd_parse_footer_buf(DWORD len) {
    return vhd_parse_footer(g_io_buf, len);
}

WASM_EXPORT DWORD vhd_footer_valid(void)              { return g_vhd_footer.valid; }
WASM_EXPORT DWORD vhd_footer_features(void)           { return g_vhd_footer.features; }
WASM_EXPORT DWORD vhd_footer_version(void)            { return g_vhd_footer.format_version; }
WASM_EXPORT QWORD vhd_footer_data_offset(void)        { return g_vhd_footer.data_offset; }
WASM_EXPORT DWORD vhd_footer_data_offset_lo(void)     { return (DWORD)g_vhd_footer.data_offset; }
WASM_EXPORT DWORD vhd_footer_data_offset_hi(void)     { return (DWORD)(g_vhd_footer.data_offset >> 32); }
WASM_EXPORT DWORD vhd_footer_timestamp(void)          { return g_vhd_footer.timestamp; }
WASM_EXPORT DWORD vhd_footer_creator_app(void)        { return g_vhd_footer.creator_app; }
WASM_EXPORT DWORD vhd_footer_creator_version(void)    { return g_vhd_footer.creator_version; }
WASM_EXPORT DWORD vhd_footer_creator_host_os(void)    { return g_vhd_footer.creator_host_os; }
WASM_EXPORT QWORD vhd_footer_original_size(void)      { return g_vhd_footer.original_size; }
WASM_EXPORT QWORD vhd_footer_current_size(void)       { return g_vhd_footer.current_size; }
WASM_EXPORT DWORD vhd_footer_current_size_lo(void)    { return (DWORD)g_vhd_footer.current_size; }
WASM_EXPORT DWORD vhd_footer_current_size_hi(void)    { return (DWORD)(g_vhd_footer.current_size >> 32); }
WASM_EXPORT DWORD vhd_footer_cylinders(void)          { return (DWORD)g_vhd_footer.cylinders; }
WASM_EXPORT DWORD vhd_footer_heads(void)              { return (DWORD)g_vhd_footer.heads; }
WASM_EXPORT DWORD vhd_footer_sectors(void)            { return (DWORD)g_vhd_footer.sectors_per_track; }
WASM_EXPORT DWORD vhd_footer_disk_type(void)          { return g_vhd_footer.disk_type; }
WASM_EXPORT DWORD vhd_footer_stored_checksum(void)    { return g_vhd_footer.stored_checksum; }
WASM_EXPORT DWORD vhd_footer_computed_checksum(void)  { return g_vhd_footer.computed_checksum; }
WASM_EXPORT DWORD vhd_footer_saved_state(void)        { return (DWORD)g_vhd_footer.saved_state; }
WASM_EXPORT const BYTE *vhd_footer_uuid_ptr(void)     { return g_vhd_footer.unique_id; }

/* ---- VHD CHS geometry calculation (Microsoft VHD Spec Appendix) ---- */

WASM_EXPORT DWORD vhd_calc_chs(QWORD virtual_size_bytes) {
    QWORD total_sectors = virtual_size_bytes / 512u;
    DWORD cyl_times_heads;
    DWORD cylinders;
    DWORD heads;
    DWORD sectors;

    if (total_sectors > 267382800u) { /* 65535 * 16 * 255 */
        total_sectors = 267382800u;
    }

    if (total_sectors >= 66059280u) { /* 65535 * 16 * 63 */
        sectors = 255u;
        heads = 16u;
        cyl_times_heads = (DWORD)(total_sectors / sectors);
    } else {
        sectors = 17u;
        cyl_times_heads = (DWORD)(total_sectors / sectors);
        heads = (cyl_times_heads + 1023u) / 1024u;
        if (heads < 4u) {
            heads = 4u;
        }
        if (cyl_times_heads >= (heads * 1024u) || heads > 16u) {
            sectors = 31u;
            heads = 16u;
            cyl_times_heads = (DWORD)(total_sectors / sectors);
        }
        if (cyl_times_heads >= (heads * 1024u)) {
            sectors = 63u;
            heads = 16u;
            cyl_times_heads = (DWORD)(total_sectors / sectors);
        }
    }

    cylinders = cyl_times_heads / heads;
    if (cylinders > 65535u) {
        cylinders = 65535u;
    }
    /* Packed CHS: (cylinders << 16) | (heads << 8) | sectors */
    return (cylinders << 16) | (heads << 8) | sectors;
}

/* ---- VHD Dynamic Disk Header parser ("cxsparse") ---- */

WASM_EXPORT DWORD vhd_dyn_checksum(const BYTE *hdr, DWORD len) {
    if (!hdr || len < VHD_DYN_HEADER_SIZE) {
        return 0u;
    }
    return vhd_checksum_internal(hdr, VHD_DYN_HEADER_SIZE, VHD_DYN_CHECKSUM_OFF);
}

WASM_EXPORT LONG vhd_dyn_stamp_checksum(BYTE *hdr, DWORD len) {
    DWORD sum;
    if (!hdr || len < VHD_DYN_HEADER_SIZE) {
        return VH_ERR_TRUNCATED;
    }
    sum = vhd_checksum_internal(hdr, VHD_DYN_HEADER_SIZE, VHD_DYN_CHECKSUM_OFF);
    vh_store_be32(hdr + VHD_DYN_CHECKSUM_OFF, sum);
    return VH_OK;
}

WASM_EXPORT LONG vhd_parse_dyn_header(const BYTE *data, DWORD len) {
    static const BYTE k_cookie[8] = { 'c', 'x', 's', 'p', 'a', 'r', 's', 'e' };
    DWORD stored_csum;
    DWORD computed_csum;
    DWORD version;
    DWORD block_size;

    vh_memzero(&g_vhd_dyn, sizeof(g_vhd_dyn));
    if (!data) {
        return VH_ERR_NULL;
    }
    if (len < VHD_DYN_HEADER_SIZE) {
        return VH_ERR_TRUNCATED;
    }
    if (!vh_memeq(data, k_cookie, 8u)) {
        return VH_ERR_BAD_MAGIC;
    }

    stored_csum = vh_load_be32(data + VHD_DYN_CHECKSUM_OFF);
    computed_csum = vhd_checksum_internal(data, VHD_DYN_HEADER_SIZE, VHD_DYN_CHECKSUM_OFF);
    g_vhd_dyn.stored_checksum = stored_csum;
    g_vhd_dyn.computed_checksum = computed_csum;
    if (stored_csum != computed_csum) {
        return VH_ERR_BAD_CHECKSUM;
    }

    version = vh_load_be32(data + 24u);
    if (version != VHD_DYN_VERSION) {
        return VH_ERR_BAD_VERSION;
    }

    block_size = vh_load_be32(data + 32u);
    if (block_size < 512u || (block_size & (block_size - 1u)) != 0u) {
        return VH_ERR_BAD_PARAM;
    }

    g_vhd_dyn.data_offset       = vh_load_be64(data + 8u);
    g_vhd_dyn.table_offset      = vh_load_be64(data + 16u);
    g_vhd_dyn.header_version    = version;
    g_vhd_dyn.max_table_entries = vh_load_be32(data + 28u);
    g_vhd_dyn.block_size        = block_size;
    vh_memcpy(g_vhd_dyn.parent_unique_id, data + 40u, 16u);
    g_vhd_dyn.parent_timestamp  = vh_load_be32(data + 56u);
    g_vhd_dyn.valid             = 1u;

    return VH_OK;
}

WASM_EXPORT LONG vhd_parse_dyn_header_buf(DWORD len) {
    return vhd_parse_dyn_header(g_io_buf, len);
}

WASM_EXPORT DWORD vhd_dyn_valid(void)               { return g_vhd_dyn.valid; }
WASM_EXPORT QWORD vhd_dyn_table_offset(void)        { return g_vhd_dyn.table_offset; }
WASM_EXPORT DWORD vhd_dyn_table_offset_lo(void)     { return (DWORD)g_vhd_dyn.table_offset; }
WASM_EXPORT DWORD vhd_dyn_table_offset_hi(void)     { return (DWORD)(g_vhd_dyn.table_offset >> 32); }
WASM_EXPORT DWORD vhd_dyn_version(void)             { return g_vhd_dyn.header_version; }
WASM_EXPORT DWORD vhd_dyn_max_table_entries(void)   { return g_vhd_dyn.max_table_entries; }
WASM_EXPORT DWORD vhd_dyn_block_size(void)          { return g_vhd_dyn.block_size; }
WASM_EXPORT DWORD vhd_dyn_stored_checksum(void)     { return g_vhd_dyn.stored_checksum; }
WASM_EXPORT DWORD vhd_dyn_computed_checksum(void)   { return g_vhd_dyn.computed_checksum; }
WASM_EXPORT DWORD vhd_dyn_parent_timestamp(void)    { return g_vhd_dyn.parent_timestamp; }
WASM_EXPORT const BYTE *vhd_dyn_parent_uuid_ptr(void) { return g_vhd_dyn.parent_unique_id; }

/* ---- VHDX File Type Identifier ("vhdxfile") ---- */

WASM_EXPORT LONG vhdx_check_file_id(const BYTE *data, DWORD len) {
    static const BYTE k_sig[8] = { 'v', 'h', 'd', 'x', 'f', 'i', 'l', 'e' };
    if (!data) {
        return VH_ERR_NULL;
    }
    if (len < VHDX_FILE_ID_MIN_SIZE) {
        return VH_ERR_TRUNCATED;
    }
    if (!vh_memeq(data, k_sig, 8u)) {
        return VH_ERR_BAD_MAGIC;
    }
    return VH_OK;
}

WASM_EXPORT LONG vhdx_check_file_id_buf(DWORD len) {
    return vhdx_check_file_id(g_io_buf, len);
}

/* ---- VHDX Header parser ("head", CRC-32C over 4096 bytes) ---- */

WASM_EXPORT DWORD vhdx_header_checksum(const BYTE *data, DWORD len) {
    if (!data || len < VHDX_HEADER_CRC_SIZE) {
        return 0u;
    }
    return crc32c_with_zero_field(data, VHDX_HEADER_CRC_SIZE, VHDX_HEADER_CHECKSUM_OFF);
}

WASM_EXPORT LONG vhdx_header_stamp_checksum(BYTE *data, DWORD len) {
    DWORD crc;
    if (!data || len < VHDX_HEADER_CRC_SIZE) {
        return VH_ERR_TRUNCATED;
    }
    crc = crc32c_with_zero_field(data, VHDX_HEADER_CRC_SIZE, VHDX_HEADER_CHECKSUM_OFF);
    vh_store_le32(data + VHDX_HEADER_CHECKSUM_OFF, crc);
    return VH_OK;
}

INTERNAL LONG vhdx_parse_header_into(const BYTE *data, DWORD len, VhdxHeaderInfo *out) {
    DWORD sig;
    DWORD stored_crc;
    DWORD computed_crc;
    WORD  log_version;
    WORD  version;
    DWORD log_length;
    QWORD log_offset;

    vh_memzero(out, sizeof(*out));
    if (!data) {
        return VH_ERR_NULL;
    }
    if (len < VHDX_HEADER_CRC_SIZE) {
        return VH_ERR_TRUNCATED;
    }

    sig = vh_load_le32(data);
    if (sig != VHDX_SIG_HEAD) {
        return VH_ERR_BAD_MAGIC;
    }

    stored_crc = vh_load_le32(data + VHDX_HEADER_CHECKSUM_OFF);
    computed_crc = crc32c_with_zero_field(data, VHDX_HEADER_CRC_SIZE, VHDX_HEADER_CHECKSUM_OFF);
    out->stored_checksum = stored_crc;
    out->computed_checksum = computed_crc;
    if (stored_crc != computed_crc) {
        return VH_ERR_BAD_CHECKSUM;
    }

    log_version = vh_load_le16(data + 64u);
    version = vh_load_le16(data + 66u);
    if (version != VHDX_HEADER_VERSION || log_version != VHDX_HEADER_LOG_VERSION) {
        return VH_ERR_BAD_VERSION;
    }

    log_length = vh_load_le32(data + 68u);
    log_offset = vh_load_le64(data + 72u);
    if ((log_length % VHDX_MIB) != 0u || (log_offset % (QWORD)VHDX_MIB) != 0u) {
        return VH_ERR_BAD_ALIGNMENT;
    }

    out->sequence_number = vh_load_le64(data + 8u);
    vh_memcpy(out->file_write_guid, data + 16u, 16u);
    vh_memcpy(out->data_write_guid, data + 32u, 16u);
    vh_memcpy(out->log_guid, data + 48u, 16u);
    out->log_version = log_version;
    out->version     = version;
    out->log_length  = log_length;
    out->log_offset  = log_offset;
    out->valid       = 1u;

    return VH_OK;
}

WASM_EXPORT LONG vhdx_parse_header_slot(DWORD slot, const BYTE *data, DWORD len) {
    LONG rc;
    if (slot > 1u) {
        return VH_ERR_BAD_INDEX;
    }
    rc = vhdx_parse_header_into(data, len, &g_vhdx_hdr[slot]);
    return rc;
}

WASM_EXPORT LONG vhdx_parse_header_slot_buf(DWORD slot, DWORD len) {
    return vhdx_parse_header_slot(slot, g_io_buf, len);
}

WASM_EXPORT LONG vhdx_select_active_header(void) {
    DWORD v0 = g_vhdx_hdr[0].valid;
    DWORD v1 = g_vhdx_hdr[1].valid;
    LONG chosen = -1;

    if (v0 && v1) {
        if (g_vhdx_hdr[0].sequence_number >= g_vhdx_hdr[1].sequence_number) {
            chosen = 0;
        } else {
            chosen = 1;
        }
    } else if (v0) {
        chosen = 0;
    } else if (v1) {
        chosen = 1;
    } else {
        g_vhdx_active_idx = -1;
        vh_memzero(&g_vhdx_active_hdr, sizeof(g_vhdx_active_hdr));
        return VH_ERR_NO_VALID_HEADER;
    }

    g_vhdx_active_idx = chosen;
    vh_memcpy(&g_vhdx_active_hdr, &g_vhdx_hdr[chosen], sizeof(g_vhdx_active_hdr));
    return chosen;
}

WASM_EXPORT LONG vhdx_parse_header(const BYTE *data, DWORD len) {
    LONG rc = vhdx_parse_header_into(data, len, &g_vhdx_hdr[0]);
    if (rc == VH_OK) {
        g_vhdx_active_idx = 0;
        vh_memcpy(&g_vhdx_active_hdr, &g_vhdx_hdr[0], sizeof(g_vhdx_active_hdr));
    } else {
        g_vhdx_active_idx = -1;
        vh_memzero(&g_vhdx_active_hdr, sizeof(g_vhdx_active_hdr));
    }
    return rc;
}

WASM_EXPORT LONG vhdx_parse_header_buf(DWORD len) {
    return vhdx_parse_header(g_io_buf, len);
}

WASM_EXPORT LONG  vhdx_active_header_index(void)     { return g_vhdx_active_idx; }
WASM_EXPORT DWORD vhdx_hdr_valid(void)               { return g_vhdx_active_hdr.valid; }
WASM_EXPORT QWORD vhdx_hdr_sequence(void)            { return g_vhdx_active_hdr.sequence_number; }
WASM_EXPORT DWORD vhdx_hdr_sequence_lo(void)         { return (DWORD)g_vhdx_active_hdr.sequence_number; }
WASM_EXPORT DWORD vhdx_hdr_sequence_hi(void)         { return (DWORD)(g_vhdx_active_hdr.sequence_number >> 32); }
WASM_EXPORT DWORD vhdx_hdr_version(void)             { return (DWORD)g_vhdx_active_hdr.version; }
WASM_EXPORT DWORD vhdx_hdr_log_version(void)         { return (DWORD)g_vhdx_active_hdr.log_version; }
WASM_EXPORT DWORD vhdx_hdr_log_length(void)          { return g_vhdx_active_hdr.log_length; }
WASM_EXPORT QWORD vhdx_hdr_log_offset(void)          { return g_vhdx_active_hdr.log_offset; }
WASM_EXPORT DWORD vhdx_hdr_log_offset_lo(void)       { return (DWORD)g_vhdx_active_hdr.log_offset; }
WASM_EXPORT DWORD vhdx_hdr_log_offset_hi(void)       { return (DWORD)(g_vhdx_active_hdr.log_offset >> 32); }
WASM_EXPORT DWORD vhdx_hdr_stored_checksum(void)     { return g_vhdx_active_hdr.stored_checksum; }
WASM_EXPORT DWORD vhdx_hdr_computed_checksum(void)   { return g_vhdx_active_hdr.computed_checksum; }
WASM_EXPORT const BYTE *vhdx_hdr_file_write_guid(void) { return g_vhdx_active_hdr.file_write_guid; }
WASM_EXPORT const BYTE *vhdx_hdr_data_write_guid(void) { return g_vhdx_active_hdr.data_write_guid; }
WASM_EXPORT const BYTE *vhdx_hdr_log_guid(void)      { return g_vhdx_active_hdr.log_guid; }
WASM_EXPORT DWORD vhdx_hdr_has_log(void) {
    return (g_vhdx_active_hdr.valid && !vh_is_zero(g_vhdx_active_hdr.log_guid, 16u)) ? 1u : 0u;
}

/* ---- VHDX Region Table parser ("regi", CRC-32C over 64 KiB) ---- */

WASM_EXPORT DWORD vhdx_region_table_checksum(const BYTE *data, DWORD len) {
    if (!data || len < VHDX_REGION_TABLE_SIZE) {
        return 0u;
    }
    return crc32c_with_zero_field(data, VHDX_REGION_TABLE_SIZE, VHDX_REGION_CHECKSUM_OFF);
}

WASM_EXPORT LONG vhdx_region_table_stamp_checksum(BYTE *data, DWORD len) {
    DWORD crc;
    if (!data || len < VHDX_REGION_TABLE_SIZE) {
        return VH_ERR_TRUNCATED;
    }
    crc = crc32c_with_zero_field(data, VHDX_REGION_TABLE_SIZE, VHDX_REGION_CHECKSUM_OFF);
    vh_store_le32(data + VHDX_REGION_CHECKSUM_OFF, crc);
    return VH_OK;
}

WASM_EXPORT LONG vhdx_parse_region_table(const BYTE *data, DWORD len) {
    DWORD sig;
    DWORD stored_crc;
    DWORD computed_crc;
    DWORD entry_count;
    DWORD i;
    DWORD stored_count = 0u;

    vh_memzero(&g_vhdx_rt, sizeof(g_vhdx_rt));
    vh_memzero(g_vhdx_entries, sizeof(g_vhdx_entries));
    if (!data) {
        return VH_ERR_NULL;
    }
    if (len < VHDX_REGION_TABLE_SIZE) {
        return VH_ERR_TRUNCATED;
    }

    sig = vh_load_le32(data);
    if (sig != VHDX_SIG_REGI) {
        return VH_ERR_BAD_MAGIC;
    }

    stored_crc = vh_load_le32(data + VHDX_REGION_CHECKSUM_OFF);
    computed_crc = crc32c_with_zero_field(data, VHDX_REGION_TABLE_SIZE, VHDX_REGION_CHECKSUM_OFF);
    g_vhdx_rt.stored_checksum = stored_crc;
    g_vhdx_rt.computed_checksum = computed_crc;
    if (stored_crc != computed_crc) {
        return VH_ERR_BAD_CHECKSUM;
    }

    entry_count = vh_load_le32(data + 8u);
    if (entry_count > VHDX_REGION_MAX_ENTRIES) {
        return VH_ERR_BAD_ENTRY_COUNT;
    }

    for (i = 0u; i < entry_count; i++) {
        const BYTE *e = data + VHDX_REGION_HDR_SIZE + (size_t)i * VHDX_REGION_ENTRY_SIZE;
        QWORD file_offset = vh_load_le64(e + 16u);
        DWORD length = vh_load_le32(e + 24u);
        DWORD required = vh_load_le32(e + 28u) & 1u;

        if ((file_offset % (QWORD)VHDX_MIB) != 0u || (length % VHDX_MIB) != 0u) {
            return VH_ERR_BAD_ALIGNMENT;
        }

        if (stored_count < VHDX_STORED_MAX_REGIONS) {
            vh_memcpy(g_vhdx_entries[stored_count].guid, e, 16u);
            g_vhdx_entries[stored_count].file_offset = file_offset;
            g_vhdx_entries[stored_count].length = length;
            g_vhdx_entries[stored_count].required = required;
            stored_count++;
        }

        if (vh_memeq(e, k_vhdx_guid_bat, 16u)) {
            g_vhdx_rt.has_bat = 1u;
            g_vhdx_rt.bat_offset = file_offset;
            g_vhdx_rt.bat_length = length;
            g_vhdx_rt.bat_required = required;
        } else if (vh_memeq(e, k_vhdx_guid_metadata, 16u)) {
            g_vhdx_rt.has_metadata = 1u;
            g_vhdx_rt.metadata_offset = file_offset;
            g_vhdx_rt.metadata_length = length;
            g_vhdx_rt.metadata_required = required;
        }
    }

    g_vhdx_rt.entry_count = entry_count;
    g_vhdx_rt.stored_count = stored_count;
    g_vhdx_rt.valid = 1u;
    return VH_OK;
}

WASM_EXPORT LONG vhdx_parse_region_table_buf(DWORD len) {
    return vhdx_parse_region_table(g_io_buf, len);
}

WASM_EXPORT LONG vhdx_find_region_guid(const BYTE *guid16) {
    DWORD i;
    if (!guid16 || !g_vhdx_rt.valid) {
        return VH_ERR_NOT_FOUND;
    }
    for (i = 0u; i < g_vhdx_rt.stored_count; i++) {
        if (vh_memeq(g_vhdx_entries[i].guid, guid16, 16u)) {
            return (LONG)i;
        }
    }
    return VH_ERR_NOT_FOUND;
}

WASM_EXPORT DWORD vhdx_rt_valid(void)              { return g_vhdx_rt.valid; }
WASM_EXPORT DWORD vhdx_rt_entry_count(void)        { return g_vhdx_rt.entry_count; }
WASM_EXPORT DWORD vhdx_rt_stored_count(void)       { return g_vhdx_rt.stored_count; }
WASM_EXPORT DWORD vhdx_rt_stored_checksum(void)    { return g_vhdx_rt.stored_checksum; }
WASM_EXPORT DWORD vhdx_rt_computed_checksum(void)  { return g_vhdx_rt.computed_checksum; }
WASM_EXPORT DWORD vhdx_rt_has_bat(void)            { return g_vhdx_rt.has_bat; }
WASM_EXPORT QWORD vhdx_rt_bat_offset(void)         { return g_vhdx_rt.bat_offset; }
WASM_EXPORT DWORD vhdx_rt_bat_offset_lo(void)      { return (DWORD)g_vhdx_rt.bat_offset; }
WASM_EXPORT DWORD vhdx_rt_bat_offset_hi(void)      { return (DWORD)(g_vhdx_rt.bat_offset >> 32); }
WASM_EXPORT DWORD vhdx_rt_bat_length(void)         { return g_vhdx_rt.bat_length; }
WASM_EXPORT DWORD vhdx_rt_bat_required(void)       { return g_vhdx_rt.bat_required; }
WASM_EXPORT DWORD vhdx_rt_has_metadata(void)       { return g_vhdx_rt.has_metadata; }
WASM_EXPORT QWORD vhdx_rt_metadata_offset(void)    { return g_vhdx_rt.metadata_offset; }
WASM_EXPORT DWORD vhdx_rt_metadata_offset_lo(void) { return (DWORD)g_vhdx_rt.metadata_offset; }
WASM_EXPORT DWORD vhdx_rt_metadata_offset_hi(void) { return (DWORD)(g_vhdx_rt.metadata_offset >> 32); }
WASM_EXPORT DWORD vhdx_rt_metadata_length(void)    { return g_vhdx_rt.metadata_length; }
WASM_EXPORT DWORD vhdx_rt_metadata_required(void)  { return g_vhdx_rt.metadata_required; }

WASM_EXPORT QWORD vhdx_rt_entry_offset(DWORD idx) {
    if (idx >= g_vhdx_rt.stored_count) {
        return 0u;
    }
    return g_vhdx_entries[idx].file_offset;
}

WASM_EXPORT DWORD vhdx_rt_entry_length(DWORD idx) {
    if (idx >= g_vhdx_rt.stored_count) {
        return 0u;
    }
    return g_vhdx_entries[idx].length;
}

WASM_EXPORT DWORD vhdx_rt_entry_required(DWORD idx) {
    if (idx >= g_vhdx_rt.stored_count) {
        return 0u;
    }
    return g_vhdx_entries[idx].required;
}

WASM_EXPORT const BYTE *vhdx_rt_entry_guid_ptr(DWORD idx) {
    if (idx >= g_vhdx_rt.stored_count) {
        return NULL;
    }
    return g_vhdx_entries[idx].guid;
}
