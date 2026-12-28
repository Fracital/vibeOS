/*
 * Modern Windows virtdisk.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Microsoft Virtual Hard Disk Image Format Specification (MS-VHD v1.0):
 *       Footer format ("conectix", 512 bytes, big-endian, one's-complement checksum)
 *       Appendix CHS geometry calculation (Cylinder/Heads/SectorsPerTrack)
 *       Dynamic Disk Header ("cxsparse", 1024 bytes, big-endian, checksum)
 *       Block Allocation Table (BAT) & sector bitmap lookup (MSB-first)
 *       Disk types: Fixed (2), Dynamic (3), Differencing (4)
 *   - Microsoft Virtual Hard Disk v2 (VHDX) Format Specification (MS-VHDX):
 *       File Type Identifier ("vhdxfile", 64 KiB region)
 *       Header section ("head", 4 KiB, CRC32C Castagnoli, dual-header sequence select)
 *       Region Table ("regi", 64 KiB, CRC32C Castagnoli, BAT/Metadata GUID lookup)
 *       BAT 64-bit entry decoding (state bits, 44-bit 1 MiB file offset)
 *       Metadata Table ("metadata", FileParams/DiskSize/DiskId/SectorSize GUIDs)
 *   - Windows SDK headers:
 *       virtdisk.h (VIRTUAL_STORAGE_TYPE, VIRTUAL_STORAGE_TYPE_DEVICE_*,
 *                   VIRTUAL_STORAGE_TYPE_VENDOR_MICROSOFT,
 *                   VIRTUAL_DISK_INFO_*, VHD/VHDX geometry & size contracts)
 *       winerror.h (ERROR_VHD_*, ERROR_VIRTDISK_*)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t DWORD64;
typedef uint64_t ULONGLONG;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t UINT;
typedef int32_t  BOOL;

typedef struct VHD_GUID {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} VHD_GUID;

/* ---- Win32 / VHD error codes (winerror.h) ---- */

#define ERROR_SUCCESS                               0u
#define ERROR_INVALID_FUNCTION                      1u
#define ERROR_INVALID_HANDLE                        6u
#define ERROR_INVALID_DATA                          13u
#define ERROR_NOT_SUPPORTED                         50u
#define ERROR_INVALID_PARAMETER                     87u
#define ERROR_INSUFFICIENT_BUFFER                   122u

#define ERROR_VHD_DRIVE_FOOTER_MISSING              0xC03A0001u
#define ERROR_VHD_DRIVE_FOOTER_CHECKSUM_MISMATCH    0xC03A0002u
#define ERROR_VHD_DRIVE_FOOTER_CORRUPT              0xC03A0003u
#define ERROR_VHD_FORMAT_UNKNOWN                    0xC03A0004u
#define ERROR_VHD_FORMAT_UNSUPPORTED_VERSION        0xC03A0005u
#define ERROR_VHD_SPARSE_HEADER_CHECKSUM_MISMATCH   0xC03A0006u
#define ERROR_VHD_SPARSE_HEADER_UNSUPPORTED_VERSION 0xC03A0007u
#define ERROR_VHD_SPARSE_HEADER_CORRUPT             0xC03A0008u
#define ERROR_VHD_BLOCK_ALLOCATION_FAILURE          0xC03A0009u
#define ERROR_VHD_BLOCK_ALLOCATION_TABLE_CORRUPT    0xC03A000Au
#define ERROR_VHD_INVALID_BLOCK_SIZE                0xC03A000Bu
#define ERROR_VHD_BITMAP_MISMATCH                   0xC03A000Cu
#define ERROR_VHD_PARENT_VHD_NOT_FOUND              0xC03A000Du
#define ERROR_VHD_CHILD_PARENT_ID_MISMATCH          0xC03A000Eu
#define ERROR_VHD_CHILD_PARENT_TIMESTAMP_MISMATCH   0xC03A000Fu
#define ERROR_VHD_METADATA_READ_FAILURE             0xC03A0010u
#define ERROR_VHD_METADATA_WRITE_FAILURE            0xC03A0011u
#define ERROR_VHD_INVALID_SIZE                      0xC03A0012u
#define ERROR_VHD_INVALID_FILE_SIZE                 0xC03A0013u
#define ERROR_VIRTDISK_PROVIDER_NOT_FOUND           0xC03A0014u
#define ERROR_VIRTDISK_NOT_VIRTUAL_DISK             0xC03A0015u
#define ERROR_VHD_INVALID_TYPE                      0xC03A001Bu
#define ERROR_VHD_INVALID_STATE                     0xC03A001Cu

/* ---- VIRTUAL_STORAGE_TYPE_DEVICE_* (virtdisk.h) ---- */

#define VIRTUAL_STORAGE_TYPE_DEVICE_UNKNOWN  0u
#define VIRTUAL_STORAGE_TYPE_DEVICE_ISO      1u
#define VIRTUAL_STORAGE_TYPE_DEVICE_VHD      2u
#define VIRTUAL_STORAGE_TYPE_DEVICE_VHDX     3u
#define VIRTUAL_STORAGE_TYPE_DEVICE_VHDSET   4u

/* ---- MS-VHD constants ---- */

#define VHD_FOOTER_SIZE            512u
#define VHD_DYNAMIC_HEADER_SIZE    1024u
#define VHD_SECTOR_SIZE            512u
#define VHD_FORMAT_VERSION_1_0     0x00010000u
#define VHD_FEATURE_NONE           0x00000000u
#define VHD_FEATURE_TEMP           0x00000001u
#define VHD_FEATURE_RESERVED       0x00000002u
#define VHD_NO_DATA_OFFSET         0xFFFFFFFFFFFFFFFFULL
#define VHD_BAT_UNUSED             0xFFFFFFFFu

#define VHD_TYPE_NONE              0u
#define VHD_TYPE_FIXED             2u
#define VHD_TYPE_DYNAMIC           3u
#define VHD_TYPE_DIFFERENCING      4u

#define VHD_HOST_OS_WI2K           0x5769326Bu /* "Wi2k" */
#define VHD_HOST_OS_MAC            0x4D616320u /* "Mac " */

#define VHD_MAX_CHS_SECTORS        (65535ULL * 16ULL * 255ULL)
#define VHD_THRESHOLD_CHS_SECTORS  (65535ULL * 16ULL * 63ULL)

/* ---- MS-VHDX constants ---- */

#define VHDX_FILE_ID_SIZE          65536u
#define VHDX_HEADER_SIZE           4096u
#define VHDX_HEADER_1_OFFSET       0x10000u
#define VHDX_HEADER_2_OFFSET       0x20000u
#define VHDX_REGION_TABLE_SIZE     65536u
#define VHDX_REGION_1_OFFSET       0x30000u
#define VHDX_REGION_2_OFFSET       0x40000u
#define VHDX_REGION_MAX_ENTRIES    2047u
#define VHDX_METADATA_MAX_ENTRIES  2047u
#define VHDX_HEADER_VERSION_1      1u
#define VHDX_ONE_MIB               0x100000u

#define VHDX_SIG_HEAD              0x64616568u /* "head" LE */
#define VHDX_SIG_REGI              0x69676572u /* "regi" LE */

/* VHDX BAT payload block states (MS-VHDX Section 2.6.1) */
#define VHDX_BAT_NOT_PRESENT       0u
#define VHDX_BAT_UNDEFINED         1u
#define VHDX_BAT_ZERO              2u
#define VHDX_BAT_UNMAPPED          3u
#define VHDX_BAT_FULLY_PRESENT     6u
#define VHDX_BAT_PARTIALLY_PRESENT 7u

/* VHDX region IDs returned by VirtDisk_VhdxClassifyRegionGuid */
#define VHDX_REGION_UNKNOWN        0u
#define VHDX_REGION_BAT            1u
#define VHDX_REGION_METADATA       2u

/* VHDX metadata item IDs returned by VirtDisk_VhdxClassifyMetadataGuid */
#define VHDX_META_UNKNOWN          0u
#define VHDX_META_FILE_PARAMS      1u
#define VHDX_META_DISK_SIZE        2u
#define VHDX_META_PAGE83_DATA      3u
#define VHDX_META_LOGICAL_SECTOR   4u
#define VHDX_META_PHYSICAL_SECTOR  5u
#define VHDX_META_PARENT_LOCATOR   6u

/* VHDX file parameter flags */
#define VHDX_FILE_PARAM_LEAVE_ALLOC 0x01u
#define VHDX_FILE_PARAM_HAS_PARENT  0x02u

/* ---- Well-known GUIDs (little-endian raw bytes) ---- */

/* VIRTUAL_STORAGE_TYPE_VENDOR_MICROSOFT: {EC984AEC-A0F9-47E9-901F-71415A66345B} */
static const BYTE kGuidVendorMicrosoft[16] = {
    0xEC, 0x4A, 0x98, 0xEC, 0xF9, 0xA0, 0xE9, 0x47,
    0x90, 0x1F, 0x71, 0x41, 0x5A, 0x66, 0x34, 0x5B
};

/* VHDX Region BAT: {2DC27766-F623-4200-9D64-115E9BFD4A08} */
static const BYTE kGuidVhdxRegionBat[16] = {
    0x66, 0x77, 0xC2, 0x2D, 0x23, 0xF6, 0x00, 0x42,
    0x9D, 0x64, 0x11, 0x5E, 0x9B, 0xFD, 0x4A, 0x08
};

/* VHDX Region Metadata: {8B7CA206-4790-4B9A-B8FE-575F050F886E} */
static const BYTE kGuidVhdxRegionMetadata[16] = {
    0x06, 0xA2, 0x7C, 0x8B, 0x90, 0x47, 0x9A, 0x4B,
    0xB8, 0xFE, 0x57, 0x5F, 0x05, 0x0F, 0x88, 0x6E
};

/* VHDX Metadata File Parameters: {CAA16737-FA36-4D43-B3B6-33F0AA44E76B} */
static const BYTE kGuidVhdxMetaFileParams[16] = {
    0x37, 0x67, 0xA1, 0xCA, 0x36, 0xFA, 0x43, 0x4D,
    0xB3, 0xB6, 0x33, 0xF0, 0xAA, 0x44, 0xE7, 0x6B
};

/* VHDX Metadata Virtual Disk Size: {2FA54224-CD1B-4876-B211-5DBED83BF4B8} */
static const BYTE kGuidVhdxMetaDiskSize[16] = {
    0x24, 0x42, 0xA5, 0x2F, 0x1B, 0xCD, 0x76, 0x48,
    0xB2, 0x11, 0x5D, 0xBE, 0xD8, 0x3B, 0xF4, 0xB8
};

/* VHDX Metadata Page 83 Data (Virtual Disk ID): {BECA12AB-B2E6-4523-93EF-C309E000C746} */
static const BYTE kGuidVhdxMetaPage83[16] = {
    0xAB, 0x12, 0xCA, 0xBE, 0xE6, 0xB2, 0x23, 0x45,
    0x93, 0xEF, 0xC3, 0x09, 0xE0, 0x00, 0xC7, 0x46
};

/* VHDX Metadata Logical Sector Size: {8141BF1D-A96F-4709-BA47-F233A8FAAB5F} */
static const BYTE kGuidVhdxMetaLogicalSector[16] = {
    0x1D, 0xBF, 0x41, 0x81, 0x6F, 0xA9, 0x09, 0x47,
    0xBA, 0x47, 0xF2, 0x33, 0xA8, 0xFA, 0xAB, 0x5F
};

/* VHDX Metadata Physical Sector Size: {CDA348C7-445D-4471-9CC9-E9885251C556} */
static const BYTE kGuidVhdxMetaPhysicalSector[16] = {
    0xC7, 0x48, 0xA3, 0xCD, 0x5D, 0x44, 0x71, 0x44,
    0x9C, 0xC9, 0xE9, 0x88, 0x52, 0x51, 0xC5, 0x56
};

/* VHDX Metadata Parent Locator: {A8D35F2D-B30B-454D-ABF7-D3D84834AB0C} */
static const BYTE kGuidVhdxMetaParentLocator[16] = {
    0x2D, 0x5F, 0xD3, 0xA8, 0x0B, 0xB3, 0x4D, 0x45,
    0xAB, 0xF7, 0xD3, 0xD8, 0x48, 0x34, 0xAB, 0x0C
};

/* ---- Parsed structures exported via wasm memory ---- */

typedef struct VhdFooterInfo {
    DWORD     features;
    DWORD     format_version;
    ULONGLONG data_offset;
    DWORD     timestamp;
    DWORD     creator_app;
    DWORD     creator_version;
    DWORD     creator_host_os;
    ULONGLONG original_size;
    ULONGLONG current_size;
    WORD      cylinders;
    BYTE      heads;
    BYTE      sectors_per_track;
    DWORD     disk_type;
    DWORD     checksum_stored;
    DWORD     checksum_computed;
    BYTE      unique_id[16];
    BYTE      saved_state;
    BYTE      reserved[3];
} VhdFooterInfo;

typedef struct VhdDynamicHeaderInfo {
    ULONGLONG data_offset;
    ULONGLONG table_offset;
    DWORD     header_version;
    DWORD     max_table_entries;
    DWORD     block_size;
    DWORD     checksum_stored;
    DWORD     checksum_computed;
    BYTE      parent_unique_id[16];
    DWORD     parent_timestamp;
    DWORD     bitmap_sectors;
} VhdDynamicHeaderInfo;

typedef struct VhdParentLocatorInfo {
    DWORD     platform_code;
    DWORD     data_space;
    DWORD     data_length;
    DWORD     reserved;
    ULONGLONG data_offset;
} VhdParentLocatorInfo;

typedef struct VhdxHeaderInfo {
    ULONGLONG sequence_number;
    DWORD     checksum_stored;
    DWORD     checksum_computed;
    BYTE      file_write_guid[16];
    BYTE      data_write_guid[16];
    BYTE      log_guid[16];
    WORD      log_version;
    WORD      version;
    DWORD     log_length;
    ULONGLONG log_offset;
} VhdxHeaderInfo;

typedef struct VhdxRegionEntryInfo {
    BYTE      guid[16];
    ULONGLONG file_offset;
    DWORD     length;
    DWORD     required;
    DWORD     kind;
} VhdxRegionEntryInfo;

typedef struct VhdxMetadataEntryInfo {
    BYTE  item_id[16];
    DWORD offset;
    DWORD length;
    DWORD flags;
    DWORD kind;
} VhdxMetadataEntryInfo;

typedef struct VhdxMetadataSummary {
    DWORD     entry_count;
    DWORD     block_size;
    DWORD     file_param_flags;
    ULONGLONG virtual_disk_size;
    DWORD     logical_sector_size;
    DWORD     physical_sector_size;
    BYTE      virtual_disk_id[16];
    DWORD     has_file_params;
    DWORD     has_disk_size;
    DWORD     has_disk_id;
    DWORD     has_logical_sector;
    DWORD     has_physical_sector;
    DWORD     has_parent_locator;
} VhdxMetadataSummary;

typedef struct VirtDiskSlot {
    BOOL                  in_use;
    DWORD                 storage_device_type;
    VhdFooterInfo         vhd_footer;
    VhdDynamicHeaderInfo  vhd_dyn;
    DWORD                 has_vhd_dyn;
    VhdxHeaderInfo        vhdx_header;
    VhdxMetadataSummary   vhdx_meta;
    DWORD                 active_header_index;
} VirtDiskSlot;

/* ---- Static pools (zero heap, zero imports) ---- */

#define SCRATCH_BUFFER_SIZE (128u * 1024u)
#define MAX_VIRTDISK_SLOTS  16u

static BYTE g_scratch_buffer[SCRATCH_BUFFER_SIZE];
static VirtDiskSlot g_slots[MAX_VIRTDISK_SLOTS];

/* ---- Freestanding memory helpers ---- */

INTERNAL void vd_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n--) {
        *p++ = 0;
    }
}

INTERNAL void vd_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
}

INTERNAL BOOL vd_memeq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    while (n--) {
        if (*pa++ != *pb++) {
            return 0;
        }
    }
    return 1;
}

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  | ((DWORD)p[3]);
}

INTERNAL ULONGLONG read_be64(const BYTE *p) {
    return ((ULONGLONG)read_be32(p) << 32) | (ULONGLONG)read_be32(p + 4);
}

INTERNAL void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be64(BYTE *p, ULONGLONG v) {
    write_be32(p, (DWORD)((v >> 32) & 0xFFFFFFFFu));
    write_be32(p + 4, (DWORD)(v & 0xFFFFFFFFu));
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return ((DWORD)p[0])       | ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24);
}

INTERNAL ULONGLONG read_le64(const BYTE *p) {
    return (ULONGLONG)read_le32(p) | ((ULONGLONG)read_le32(p + 4) << 32);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL BOOL is_power_of_two_u32(DWORD v) {
    return v != 0u && (v & (v - 1u)) == 0u;
}

/* ---- CRC32C (Castagnoli, reflected polynomial 0x82F63B78) ---- */

static DWORD g_crc32c_table[256];
static BYTE  g_crc32c_init = 0;

INTERNAL void crc32c_ensure_table(void) {
    if (g_crc32c_init) {
        return;
    }
    for (DWORD i = 0; i < 256u; i++) {
        DWORD crc = i;
        for (DWORD j = 0; j < 8u; j++) {
            if (crc & 1u) {
                crc = (crc >> 1) ^ 0x82F63B78u;
            } else {
                crc >>= 1;
            }
        }
        g_crc32c_table[i] = crc;
    }
    g_crc32c_init = 1;
}

WASM_EXPORT DWORD VirtDisk_Crc32cUpdate(DWORD crc, const BYTE *data, DWORD len) {
    if (!data && len > 0u) {
        return crc;
    }
    crc32c_ensure_table();
    for (DWORD i = 0; i < len; i++) {
        BYTE idx = (BYTE)((crc ^ data[i]) & 0xFFu);
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return crc;
}

WASM_EXPORT DWORD VirtDisk_Crc32c(const BYTE *data, DWORD len) {
    DWORD crc = 0xFFFFFFFFu;
    crc = VirtDisk_Crc32cUpdate(crc, data, len);
    return crc ^ 0xFFFFFFFFu;
}

INTERNAL DWORD vhdx_crc32c_skip_checksum(const BYTE *buf, DWORD len, DWORD csum_off) {
    crc32c_ensure_table();
    DWORD crc = 0xFFFFFFFFu;
    for (DWORD i = 0; i < len; i++) {
        BYTE b = (i >= csum_off && i < csum_off + 4u) ? 0u : buf[i];
        BYTE idx = (BYTE)((crc ^ b) & 0xFFu);
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return crc ^ 0xFFFFFFFFu;
}

/* ---- Scratch buffer and module info exports ---- */

WASM_EXPORT BYTE *VirtDisk_GetBufferPtr(void) {
    return g_scratch_buffer;
}

WASM_EXPORT DWORD VirtDisk_GetBufferSize(void) {
    return SCRATCH_BUFFER_SIZE;
}

WASM_EXPORT void VirtDisk_ResetPools(void) {
    vd_zero(g_slots, sizeof(g_slots));
    vd_zero(g_scratch_buffer, sizeof(g_scratch_buffer));
}

/* ---- GUID & disk type helpers ---- */

WASM_EXPORT DWORD VirtDisk_GetVendorMicrosoftGuid(BYTE *out16) {
    if (!out16) {
        return ERROR_INVALID_PARAMETER;
    }
    vd_copy(out16, kGuidVendorMicrosoft, 16);
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL VirtDisk_IsMicrosoftVendorGuid(const BYTE *guid16) {
    if (!guid16) {
        return 0;
    }
    return vd_memeq(guid16, kGuidVendorMicrosoft, 16);
}

WASM_EXPORT BOOL VirtDisk_IsValidVhdDiskType(DWORD disk_type) {
    return (disk_type == VHD_TYPE_FIXED ||
            disk_type == VHD_TYPE_DYNAMIC ||
            disk_type == VHD_TYPE_DIFFERENCING);
}

WASM_EXPORT BOOL VirtDisk_IsValidStorageDeviceType(DWORD device_type) {
    return (device_type == VIRTUAL_STORAGE_TYPE_DEVICE_ISO ||
            device_type == VIRTUAL_STORAGE_TYPE_DEVICE_VHD ||
            device_type == VIRTUAL_STORAGE_TYPE_DEVICE_VHDX ||
            device_type == VIRTUAL_STORAGE_TYPE_DEVICE_VHDSET);
}

/* ---- MS-VHD checksum helper ---- */

INTERNAL DWORD vhd_ones_complement_checksum(const BYTE *buf, DWORD len, DWORD csum_off) {
    DWORD sum = 0;
    for (DWORD i = 0; i < len; i++) {
        if (i >= csum_off && i < csum_off + 4u) {
            continue;
        }
        sum += (DWORD)buf[i];
    }
    return ~sum;
}

WASM_EXPORT DWORD VirtDisk_VhdComputeFooterChecksum(const BYTE *footer512) {
    if (!footer512) {
        return 0;
    }
    return vhd_ones_complement_checksum(footer512, VHD_FOOTER_SIZE, 0x40u);
}

WASM_EXPORT DWORD VirtDisk_VhdComputeDynamicHeaderChecksum(const BYTE *hdr1024) {
    if (!hdr1024) {
        return 0;
    }
    return vhd_ones_complement_checksum(hdr1024, VHD_DYNAMIC_HEADER_SIZE, 0x24u);
}

/* ---- MS-VHD Appendix exact CHS geometry calculation ---- */

WASM_EXPORT DWORD VirtDisk_VhdCalculateChs(ULONGLONG disk_size_bytes,
                                           WORD *out_cylinders,
                                           BYTE *out_heads,
                                           BYTE *out_sectors_per_track) {
    if (!out_cylinders || !out_heads || !out_sectors_per_track) {
        return ERROR_INVALID_PARAMETER;
    }

    ULONGLONG total_sectors = disk_size_bytes / VHD_SECTOR_SIZE;
    if (total_sectors == 0ULL) {
        *out_cylinders = 0;
        *out_heads = 0;
        *out_sectors_per_track = 0;
        return ERROR_VHD_INVALID_SIZE;
    }

    if (total_sectors > VHD_MAX_CHS_SECTORS) {
        total_sectors = VHD_MAX_CHS_SECTORS;
    }

    DWORD cylinder_times_heads;
    DWORD heads;
    DWORD sectors_per_track;

    if (total_sectors >= VHD_THRESHOLD_CHS_SECTORS) {
        sectors_per_track = 255u;
        heads = 16u;
        cylinder_times_heads = (DWORD)(total_sectors / sectors_per_track);
    } else {
        sectors_per_track = 17u;
        cylinder_times_heads = (DWORD)(total_sectors / sectors_per_track);

        heads = (cylinder_times_heads + 1023u) / 1024u;
        if (heads < 4u) {
            heads = 4u;
        }
        if (cylinder_times_heads >= (heads * 1024u) || heads > 16u) {
            sectors_per_track = 31u;
            heads = 16u;
            cylinder_times_heads = (DWORD)(total_sectors / sectors_per_track);
        }
        if (cylinder_times_heads >= (heads * 1024u)) {
            sectors_per_track = 63u;
            heads = 16u;
            cylinder_times_heads = (DWORD)(total_sectors / sectors_per_track);
        }
    }

    *out_cylinders = (WORD)(cylinder_times_heads / heads);
    *out_heads = (BYTE)heads;
    *out_sectors_per_track = (BYTE)sectors_per_track;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_VhdPackChs(ULONGLONG disk_size_bytes) {
    WORD c = 0;
    BYTE h = 0;
    BYTE s = 0;
    if (VirtDisk_VhdCalculateChs(disk_size_bytes, &c, &h, &s) != ERROR_SUCCESS) {
        return 0u;
    }
    return ((DWORD)c << 16) | ((DWORD)h << 8) | (DWORD)s;
}

/* ---- MS-VHD Footer pack / parse / validate ---- */

static const BYTE kVhdFooterCookie[8] = { 'c', 'o', 'n', 'e', 'c', 't', 'i', 'x' };
static const BYTE kVhdDynCookie[8]    = { 'c', 'x', 's', 'p', 'a', 'r', 's', 'e' };
static const BYTE kVhdxFileIdSig[8]   = { 'v', 'h', 'd', 'x', 'f', 'i', 'l', 'e' };
static const BYTE kVhdxMetadataSig[8] = { 'm', 'e', 't', 'a', 'd', 'a', 't', 'a' };

WASM_EXPORT DWORD VirtDisk_VhdPackFooter(BYTE *out512,
                                         ULONGLONG virtual_size_bytes,
                                         DWORD disk_type,
                                         ULONGLONG data_offset,
                                         DWORD timestamp,
                                         DWORD creator_app,
                                         DWORD creator_version,
                                         DWORD creator_host_os,
                                         const BYTE *unique_id16,
                                         BYTE saved_state) {
    if (!out512) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!VirtDisk_IsValidVhdDiskType(disk_type)) {
        return ERROR_VHD_INVALID_TYPE;
    }
    if (virtual_size_bytes < VHD_SECTOR_SIZE || (virtual_size_bytes % VHD_SECTOR_SIZE) != 0ULL) {
        return ERROR_VHD_INVALID_SIZE;
    }

    WORD cyl = 0;
    BYTE heads = 0;
    BYTE spt = 0;
    DWORD err = VirtDisk_VhdCalculateChs(virtual_size_bytes, &cyl, &heads, &spt);
    if (err != ERROR_SUCCESS) {
        return err;
    }

    if (disk_type == VHD_TYPE_FIXED) {
        data_offset = VHD_NO_DATA_OFFSET;
    } else if (data_offset == 0ULL || data_offset == VHD_NO_DATA_OFFSET) {
        data_offset = (ULONGLONG)VHD_FOOTER_SIZE;
    }

    vd_zero(out512, VHD_FOOTER_SIZE);
    vd_copy(out512 + 0x00, kVhdFooterCookie, 8);
    write_be32(out512 + 0x08, VHD_FEATURE_RESERVED);
    write_be32(out512 + 0x0C, VHD_FORMAT_VERSION_1_0);
    write_be64(out512 + 0x10, data_offset);
    write_be32(out512 + 0x18, timestamp);
    write_be32(out512 + 0x1C, creator_app ? creator_app : 0x76696265u); /* "vibe" */
    write_be32(out512 + 0x20, creator_version ? creator_version : 0x00010000u);
    write_be32(out512 + 0x24, creator_host_os ? creator_host_os : VHD_HOST_OS_WI2K);
    write_be64(out512 + 0x28, virtual_size_bytes);
    write_be64(out512 + 0x30, virtual_size_bytes);
    write_be16(out512 + 0x38, cyl);
    out512[0x3A] = heads;
    out512[0x3B] = spt;
    write_be32(out512 + 0x3C, disk_type);
    if (unique_id16) {
        vd_copy(out512 + 0x44, unique_id16, 16);
    }
    out512[0x54] = saved_state ? 1u : 0u;

    DWORD checksum = vhd_ones_complement_checksum(out512, VHD_FOOTER_SIZE, 0x40u);
    write_be32(out512 + 0x40, checksum);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_VhdParseFooter(const BYTE *buf,
                                          DWORD len,
                                          VhdFooterInfo *out_info) {
    if (!buf || !out_info) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len < VHD_FOOTER_SIZE) {
        return ERROR_VHD_DRIVE_FOOTER_MISSING;
    }
    if (!vd_memeq(buf, kVhdFooterCookie, 8)) {
        return ERROR_VHD_DRIVE_FOOTER_MISSING;
    }

    vd_zero(out_info, sizeof(*out_info));
    out_info->features          = read_be32(buf + 0x08);
    out_info->format_version    = read_be32(buf + 0x0C);
    out_info->data_offset       = read_be64(buf + 0x10);
    out_info->timestamp         = read_be32(buf + 0x18);
    out_info->creator_app       = read_be32(buf + 0x1C);
    out_info->creator_version   = read_be32(buf + 0x20);
    out_info->creator_host_os   = read_be32(buf + 0x24);
    out_info->original_size     = read_be64(buf + 0x28);
    out_info->current_size      = read_be64(buf + 0x30);
    out_info->cylinders         = read_be16(buf + 0x38);
    out_info->heads             = buf[0x3A];
    out_info->sectors_per_track = buf[0x3B];
    out_info->disk_type         = read_be32(buf + 0x3C);
    out_info->checksum_stored   = read_be32(buf + 0x40);
    out_info->checksum_computed = vhd_ones_complement_checksum(buf, VHD_FOOTER_SIZE, 0x40u);
    vd_copy(out_info->unique_id, buf + 0x44, 16);
    out_info->saved_state       = buf[0x54];

    if (out_info->checksum_stored != out_info->checksum_computed) {
        return ERROR_VHD_DRIVE_FOOTER_CHECKSUM_MISMATCH;
    }
    if ((out_info->format_version & 0xFFFF0000u) != VHD_FORMAT_VERSION_1_0) {
        return ERROR_VHD_FORMAT_UNSUPPORTED_VERSION;
    }
    if (!VirtDisk_IsValidVhdDiskType(out_info->disk_type)) {
        return ERROR_VHD_INVALID_TYPE;
    }
    if (out_info->disk_type == VHD_TYPE_FIXED) {
        if (out_info->data_offset != VHD_NO_DATA_OFFSET) {
            return ERROR_VHD_DRIVE_FOOTER_CORRUPT;
        }
    } else {
        if (out_info->data_offset == VHD_NO_DATA_OFFSET ||
            out_info->data_offset < VHD_FOOTER_SIZE) {
            return ERROR_VHD_DRIVE_FOOTER_CORRUPT;
        }
    }
    if (out_info->current_size == 0ULL || (out_info->current_size % VHD_SECTOR_SIZE) != 0ULL) {
        return ERROR_VHD_INVALID_SIZE;
    }
    return ERROR_SUCCESS;
}

/* ---- MS-VHD Dynamic Disk Header ("cxsparse") parser & validator ---- */

WASM_EXPORT DWORD VirtDisk_VhdComputeBitmapBytes(DWORD block_size) {
    if (!is_power_of_two_u32(block_size) || block_size < VHD_SECTOR_SIZE) {
        return 0u;
    }
    DWORD sectors_per_block = block_size / VHD_SECTOR_SIZE;
    DWORD raw_bytes = (sectors_per_block + 7u) / 8u;
    return (raw_bytes + (VHD_SECTOR_SIZE - 1u)) & ~(VHD_SECTOR_SIZE - 1u);
}

WASM_EXPORT DWORD VirtDisk_VhdPackDynamicHeader(BYTE *out1024,
                                                ULONGLONG table_offset,
                                                DWORD max_table_entries,
                                                DWORD block_size,
                                                const BYTE *parent_unique_id16,
                                                DWORD parent_timestamp) {
    if (!out1024) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!is_power_of_two_u32(block_size) || block_size < VHD_SECTOR_SIZE) {
        return ERROR_VHD_INVALID_BLOCK_SIZE;
    }
    if (max_table_entries == 0u) {
        return ERROR_VHD_BLOCK_ALLOCATION_TABLE_CORRUPT;
    }
    if (table_offset < (ULONGLONG)(VHD_FOOTER_SIZE + VHD_DYNAMIC_HEADER_SIZE)) {
        return ERROR_VHD_SPARSE_HEADER_CORRUPT;
    }

    vd_zero(out1024, VHD_DYNAMIC_HEADER_SIZE);
    vd_copy(out1024 + 0x00, kVhdDynCookie, 8);
    write_be64(out1024 + 0x08, VHD_NO_DATA_OFFSET);
    write_be64(out1024 + 0x10, table_offset);
    write_be32(out1024 + 0x18, VHD_FORMAT_VERSION_1_0);
    write_be32(out1024 + 0x1C, max_table_entries);
    write_be32(out1024 + 0x20, block_size);
    if (parent_unique_id16) {
        vd_copy(out1024 + 0x28, parent_unique_id16, 16);
    }
    write_be32(out1024 + 0x38, parent_timestamp);

    DWORD checksum = vhd_ones_complement_checksum(out1024, VHD_DYNAMIC_HEADER_SIZE, 0x24u);
    write_be32(out1024 + 0x24, checksum);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_VhdParseDynamicHeader(const BYTE *buf,
                                                 DWORD len,
                                                 VhdDynamicHeaderInfo *out_info) {
    if (!buf || !out_info) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len < VHD_DYNAMIC_HEADER_SIZE) {
        return ERROR_VHD_SPARSE_HEADER_CORRUPT;
    }
    if (!vd_memeq(buf, kVhdDynCookie, 8)) {
        return ERROR_VHD_SPARSE_HEADER_CORRUPT;
    }

    vd_zero(out_info, sizeof(*out_info));
    out_info->data_offset       = read_be64(buf + 0x08);
    out_info->table_offset      = read_be64(buf + 0x10);
    out_info->header_version    = read_be32(buf + 0x18);
    out_info->max_table_entries = read_be32(buf + 0x1C);
    out_info->block_size        = read_be32(buf + 0x20);
    out_info->checksum_stored   = read_be32(buf + 0x24);
    out_info->checksum_computed = vhd_ones_complement_checksum(buf, VHD_DYNAMIC_HEADER_SIZE, 0x24u);
    vd_copy(out_info->parent_unique_id, buf + 0x28, 16);
    out_info->parent_timestamp  = read_be32(buf + 0x38);

    if (out_info->checksum_stored != out_info->checksum_computed) {
        return ERROR_VHD_SPARSE_HEADER_CHECKSUM_MISMATCH;
    }
    if ((out_info->header_version & 0xFFFF0000u) != VHD_FORMAT_VERSION_1_0) {
        return ERROR_VHD_SPARSE_HEADER_UNSUPPORTED_VERSION;
    }
    if (out_info->data_offset != VHD_NO_DATA_OFFSET) {
        return ERROR_VHD_SPARSE_HEADER_CORRUPT;
    }
    if (!is_power_of_two_u32(out_info->block_size) || out_info->block_size < VHD_SECTOR_SIZE) {
        return ERROR_VHD_INVALID_BLOCK_SIZE;
    }
    if (out_info->max_table_entries == 0u) {
        return ERROR_VHD_BLOCK_ALLOCATION_TABLE_CORRUPT;
    }
    out_info->bitmap_sectors = VirtDisk_VhdComputeBitmapBytes(out_info->block_size) / VHD_SECTOR_SIZE;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_VhdParseParentLocator(const BYTE *dyn_hdr1024,
                                                 DWORD index,
                                                 VhdParentLocatorInfo *out_loc) {
    if (!dyn_hdr1024 || !out_loc || index >= 8u) {
        return ERROR_INVALID_PARAMETER;
    }
    const BYTE *p = dyn_hdr1024 + 0x240u + (index * 24u);
    out_loc->platform_code = read_be32(p + 0x00);
    out_loc->data_space    = read_be32(p + 0x04);
    out_loc->data_length   = read_be32(p + 0x08);
    out_loc->reserved      = read_be32(p + 0x0C);
    out_loc->data_offset   = read_be64(p + 0x10);
    return ERROR_SUCCESS;
}

/* ---- MS-VHD BAT lookup & sector bitmap test ---- */

WASM_EXPORT DWORD VirtDisk_VhdBatLookup(const BYTE *bat,
                                        DWORD max_table_entries,
                                        DWORD block_size,
                                        ULONGLONG guest_offset,
                                        ULONGLONG *out_phys_offset,
                                        DWORD *out_is_allocated) {
    if (!bat || !out_phys_offset || !out_is_allocated) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!is_power_of_two_u32(block_size) || block_size < VHD_SECTOR_SIZE) {
        return ERROR_VHD_INVALID_BLOCK_SIZE;
    }
    ULONGLONG block_index = guest_offset / (ULONGLONG)block_size;
    if (block_index >= (ULONGLONG)max_table_entries) {
        return ERROR_VHD_BLOCK_ALLOCATION_TABLE_CORRUPT;
    }

    DWORD entry = read_be32(bat + ((DWORD)block_index * 4u));
    if (entry == VHD_BAT_UNUSED) {
        *out_phys_offset = 0ULL;
        *out_is_allocated = 0u;
        return ERROR_SUCCESS;
    }

    DWORD bitmap_bytes = VirtDisk_VhdComputeBitmapBytes(block_size);
    ULONGLONG offset_in_block = guest_offset % (ULONGLONG)block_size;
    *out_phys_offset = ((ULONGLONG)entry * (ULONGLONG)VHD_SECTOR_SIZE) +
                       (ULONGLONG)bitmap_bytes + offset_in_block;
    *out_is_allocated = 1u;
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL VirtDisk_VhdIsSectorAllocated(const BYTE *bitmap,
                                               DWORD bitmap_bytes,
                                               DWORD sector_in_block) {
    if (!bitmap) {
        return 0;
    }
    DWORD byte_index = sector_in_block >> 3;
    if (byte_index >= bitmap_bytes) {
        return 0;
    }
    BYTE bit_mask = (BYTE)(0x80u >> (sector_in_block & 7u));
    return (bitmap[byte_index] & bit_mask) != 0u;
}

/* ---- MS-VHDX File Identifier ("vhdxfile") validator ---- */

WASM_EXPORT DWORD VirtDisk_VhdxValidateFileId(const BYTE *buf, DWORD len) {
    if (!buf) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len < 8u) {
        return ERROR_VIRTDISK_NOT_VIRTUAL_DISK;
    }
    if (!vd_memeq(buf, kVhdxFileIdSig, 8)) {
        return ERROR_VHD_FORMAT_UNKNOWN;
    }
    return ERROR_SUCCESS;
}

/* ---- MS-VHDX Header ("head", 4 KiB) parser & dual-header selector ---- */

WASM_EXPORT DWORD VirtDisk_VhdxComputeHeaderChecksum(const BYTE *hdr4096) {
    if (!hdr4096) {
        return 0u;
    }
    return vhdx_crc32c_skip_checksum(hdr4096, VHDX_HEADER_SIZE, 0x04u);
}

WASM_EXPORT DWORD VirtDisk_VhdxParseHeader(const BYTE *buf,
                                           DWORD len,
                                           VhdxHeaderInfo *out_info) {
    if (!buf || !out_info) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len < VHDX_HEADER_SIZE) {
        return ERROR_VHD_DRIVE_FOOTER_MISSING;
    }
    if (read_le32(buf + 0x00) != VHDX_SIG_HEAD) {
        return ERROR_VHD_FORMAT_UNKNOWN;
    }

    vd_zero(out_info, sizeof(*out_info));
    out_info->checksum_stored   = read_le32(buf + 0x04);
    out_info->checksum_computed = vhdx_crc32c_skip_checksum(buf, VHDX_HEADER_SIZE, 0x04u);
    out_info->sequence_number   = read_le64(buf + 0x08);
    vd_copy(out_info->file_write_guid, buf + 0x10, 16);
    vd_copy(out_info->data_write_guid, buf + 0x20, 16);
    vd_copy(out_info->log_guid, buf + 0x30, 16);
    out_info->log_version       = read_le16(buf + 0x40);
    out_info->version           = read_le16(buf + 0x42);
    out_info->log_length        = read_le32(buf + 0x44);
    out_info->log_offset        = read_le64(buf + 0x48);

    if (out_info->checksum_stored != out_info->checksum_computed) {
        return ERROR_VHD_DRIVE_FOOTER_CHECKSUM_MISMATCH;
    }
    if (out_info->version != VHDX_HEADER_VERSION_1) {
        return ERROR_VHD_FORMAT_UNSUPPORTED_VERSION;
    }
    if (out_info->log_length == 0u || (out_info->log_length % VHDX_ONE_MIB) != 0u) {
        return ERROR_VHD_DRIVE_FOOTER_CORRUPT;
    }
    if (out_info->log_offset < VHDX_ONE_MIB || (out_info->log_offset % VHDX_ONE_MIB) != 0u) {
        return ERROR_VHD_DRIVE_FOOTER_CORRUPT;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_VhdxSelectActiveHeader(const BYTE *hdr1,
                                                  const BYTE *hdr2,
                                                  VhdxHeaderInfo *out_info,
                                                  DWORD *out_selected_index) {
    if (!out_info || !out_selected_index) {
        return ERROR_INVALID_PARAMETER;
    }
    VhdxHeaderInfo h1, h2;
    DWORD e1 = hdr1 ? VirtDisk_VhdxParseHeader(hdr1, VHDX_HEADER_SIZE, &h1) : ERROR_INVALID_PARAMETER;
    DWORD e2 = hdr2 ? VirtDisk_VhdxParseHeader(hdr2, VHDX_HEADER_SIZE, &h2) : ERROR_INVALID_PARAMETER;

    if (e1 == ERROR_SUCCESS && e2 == ERROR_SUCCESS) {
        if (h2.sequence_number > h1.sequence_number) {
            vd_copy(out_info, &h2, sizeof(h2));
            *out_selected_index = 2u;
        } else {
            vd_copy(out_info, &h1, sizeof(h1));
            *out_selected_index = 1u;
        }
        return ERROR_SUCCESS;
    }
    if (e1 == ERROR_SUCCESS) {
        vd_copy(out_info, &h1, sizeof(h1));
        *out_selected_index = 1u;
        return ERROR_SUCCESS;
    }
    if (e2 == ERROR_SUCCESS) {
        vd_copy(out_info, &h2, sizeof(h2));
        *out_selected_index = 2u;
        return ERROR_SUCCESS;
    }
    *out_selected_index = 0u;
    return e1;
}

/* ---- MS-VHDX Region Table ("regi", 64 KiB) parser & validator ---- */

WASM_EXPORT DWORD VirtDisk_VhdxClassifyRegionGuid(const BYTE *guid16) {
    if (!guid16) {
        return VHDX_REGION_UNKNOWN;
    }
    if (vd_memeq(guid16, kGuidVhdxRegionBat, 16)) {
        return VHDX_REGION_BAT;
    }
    if (vd_memeq(guid16, kGuidVhdxRegionMetadata, 16)) {
        return VHDX_REGION_METADATA;
    }
    return VHDX_REGION_UNKNOWN;
}

WASM_EXPORT DWORD VirtDisk_VhdxComputeRegionTableChecksum(const BYTE *tbl65536) {
    if (!tbl65536) {
        return 0u;
    }
    return vhdx_crc32c_skip_checksum(tbl65536, VHDX_REGION_TABLE_SIZE, 0x04u);
}

WASM_EXPORT DWORD VirtDisk_VhdxValidateRegionTable(const BYTE *tbl,
                                                    DWORD len,
                                                    DWORD *out_entry_count) {
    if (!tbl || !out_entry_count) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len < VHDX_REGION_TABLE_SIZE) {
        return ERROR_VHD_METADATA_READ_FAILURE;
    }
    if (read_le32(tbl + 0x00) != VHDX_SIG_REGI) {
        return ERROR_VHD_FORMAT_UNKNOWN;
    }

    DWORD stored = read_le32(tbl + 0x04);
    DWORD computed = vhdx_crc32c_skip_checksum(tbl, VHDX_REGION_TABLE_SIZE, 0x04u);
    if (stored != computed) {
        return ERROR_VHD_DRIVE_FOOTER_CHECKSUM_MISMATCH;
    }

    DWORD count = read_le32(tbl + 0x08);
    if (count > VHDX_REGION_MAX_ENTRIES) {
        return ERROR_VHD_METADATA_READ_FAILURE;
    }

    for (DWORD i = 0; i < count; i++) {
        const BYTE *e = tbl + 0x10u + (i * 32u);
        ULONGLONG offset = read_le64(e + 0x10);
        DWORD rlen       = read_le32(e + 0x18);
        if (offset < VHDX_ONE_MIB || (offset % VHDX_ONE_MIB) != 0u) {
            return ERROR_VHD_METADATA_READ_FAILURE;
        }
        if (rlen == 0u || (rlen % VHDX_ONE_MIB) != 0u) {
            return ERROR_VHD_METADATA_READ_FAILURE;
        }
    }

    *out_entry_count = count;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_VhdxGetRegionEntry(const BYTE *tbl,
                                              DWORD len,
                                              DWORD index,
                                              VhdxRegionEntryInfo *out_entry) {
    if (!tbl || !out_entry || len < VHDX_REGION_TABLE_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (read_le32(tbl + 0x00) != VHDX_SIG_REGI) {
        return ERROR_VHD_FORMAT_UNKNOWN;
    }
    DWORD count = read_le32(tbl + 0x08);
    if (count > VHDX_REGION_MAX_ENTRIES || index >= count) {
        return ERROR_INVALID_PARAMETER;
    }

    const BYTE *e = tbl + 0x10u + (index * 32u);
    vd_copy(out_entry->guid, e + 0x00, 16);
    out_entry->file_offset = read_le64(e + 0x10);
    out_entry->length      = read_le32(e + 0x18);
    out_entry->required    = read_le32(e + 0x1C);
    out_entry->kind        = VirtDisk_VhdxClassifyRegionGuid(out_entry->guid);
    return ERROR_SUCCESS;
}

/* ---- MS-VHDX BAT entry decoder (64-bit LE) ---- */

WASM_EXPORT DWORD VirtDisk_VhdxDecodeBatEntry(ULONGLONG entry,
                                              DWORD *out_state,
                                              ULONGLONG *out_file_offset) {
    if (!out_state || !out_file_offset) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD state = (DWORD)(entry & 0x07ULL);
    ULONGLONG file_offset_mb = (entry >> 20) & 0x00000FFFFFFFFFFFULL;
    *out_state = state;
    if (state == VHDX_BAT_FULLY_PRESENT || state == VHDX_BAT_PARTIALLY_PRESENT) {
        *out_file_offset = file_offset_mb << 20;
    } else {
        *out_file_offset = 0ULL;
    }
    return ERROR_SUCCESS;
}

/* ---- MS-VHDX Metadata Table ("metadata") parser ---- */

WASM_EXPORT DWORD VirtDisk_VhdxClassifyMetadataGuid(const BYTE *guid16) {
    if (!guid16) {
        return VHDX_META_UNKNOWN;
    }
    if (vd_memeq(guid16, kGuidVhdxMetaFileParams, 16)) {
        return VHDX_META_FILE_PARAMS;
    }
    if (vd_memeq(guid16, kGuidVhdxMetaDiskSize, 16)) {
        return VHDX_META_DISK_SIZE;
    }
    if (vd_memeq(guid16, kGuidVhdxMetaPage83, 16)) {
        return VHDX_META_PAGE83_DATA;
    }
    if (vd_memeq(guid16, kGuidVhdxMetaLogicalSector, 16)) {
        return VHDX_META_LOGICAL_SECTOR;
    }
    if (vd_memeq(guid16, kGuidVhdxMetaPhysicalSector, 16)) {
        return VHDX_META_PHYSICAL_SECTOR;
    }
    if (vd_memeq(guid16, kGuidVhdxMetaParentLocator, 16)) {
        return VHDX_META_PARENT_LOCATOR;
    }
    return VHDX_META_UNKNOWN;
}

WASM_EXPORT DWORD VirtDisk_VhdxParseMetadataTable(const BYTE *meta,
                                                  DWORD len,
                                                  VhdxMetadataSummary *out_summary) {
    if (!meta || !out_summary) {
        return ERROR_INVALID_PARAMETER;
    }
    if (len < 32u) {
        return ERROR_VHD_METADATA_READ_FAILURE;
    }
    if (!vd_memeq(meta, kVhdxMetadataSig, 8)) {
        return ERROR_VHD_FORMAT_UNKNOWN;
    }

    DWORD count = (DWORD)read_le16(meta + 0x0A);
    if (count > VHDX_METADATA_MAX_ENTRIES) {
        return ERROR_VHD_METADATA_READ_FAILURE;
    }
    DWORD table_bytes = 32u + (count * 32u);
    if (table_bytes > len) {
        return ERROR_VHD_METADATA_READ_FAILURE;
    }

    vd_zero(out_summary, sizeof(*out_summary));
    out_summary->entry_count = count;

    for (DWORD i = 0; i < count; i++) {
        const BYTE *e = meta + 32u + (i * 32u);
        DWORD item_off = read_le32(e + 0x10);
        DWORD item_len = read_le32(e + 0x14);
        DWORD kind     = VirtDisk_VhdxClassifyMetadataGuid(e + 0x00);

        if ((ULONGLONG)item_off + (ULONGLONG)item_len > (ULONGLONG)len) {
            return ERROR_VHD_METADATA_READ_FAILURE;
        }

        const BYTE *val = meta + item_off;
        switch (kind) {
        case VHDX_META_FILE_PARAMS:
            if (item_len >= 8u) {
                out_summary->block_size = read_le32(val + 0);
                out_summary->file_param_flags = read_le32(val + 4);
                out_summary->has_file_params = 1u;
            }
            break;
        case VHDX_META_DISK_SIZE:
            if (item_len >= 8u) {
                out_summary->virtual_disk_size = read_le64(val);
                out_summary->has_disk_size = 1u;
            }
            break;
        case VHDX_META_PAGE83_DATA:
            if (item_len >= 16u) {
                vd_copy(out_summary->virtual_disk_id, val, 16);
                out_summary->has_disk_id = 1u;
            }
            break;
        case VHDX_META_LOGICAL_SECTOR:
            if (item_len >= 4u) {
                out_summary->logical_sector_size = read_le32(val);
                out_summary->has_logical_sector = 1u;
            }
            break;
        case VHDX_META_PHYSICAL_SECTOR:
            if (item_len >= 4u) {
                out_summary->physical_sector_size = read_le32(val);
                out_summary->has_physical_sector = 1u;
            }
            break;
        case VHDX_META_PARENT_LOCATOR:
            out_summary->has_parent_locator = 1u;
            break;
        default:
            break;
        }
    }

    return ERROR_SUCCESS;
}

/* ---- Format detection helper ---- */

WASM_EXPORT DWORD VirtDisk_DetectFormat(const BYTE *buf, DWORD len) {
    if (!buf || len < 8u) {
        return VIRTUAL_STORAGE_TYPE_DEVICE_UNKNOWN;
    }
    if (vd_memeq(buf, kVhdxFileIdSig, 8)) {
        return VIRTUAL_STORAGE_TYPE_DEVICE_VHDX;
    }
    if (len >= VHD_FOOTER_SIZE && vd_memeq(buf + (len - VHD_FOOTER_SIZE), kVhdFooterCookie, 8)) {
        return VIRTUAL_STORAGE_TYPE_DEVICE_VHD;
    }
    if (vd_memeq(buf, kVhdFooterCookie, 8)) {
        return VIRTUAL_STORAGE_TYPE_DEVICE_VHD;
    }
    return VIRTUAL_STORAGE_TYPE_DEVICE_UNKNOWN;
}

/* ---- Static handle pool for stateful inspect/query ---- */

WASM_EXPORT DWORD VirtDisk_OpenVhdFromMemory(const BYTE *footer512,
                                             DWORD footer_len,
                                             const BYTE *dyn_hdr1024,
                                             DWORD dyn_len,
                                             DWORD *out_handle) {
    if (!footer512 || !out_handle) {
        return ERROR_INVALID_PARAMETER;
    }
    VhdFooterInfo fi;
    DWORD err = VirtDisk_VhdParseFooter(footer512, footer_len, &fi);
    if (err != ERROR_SUCCESS) {
        return err;
    }

    VhdDynamicHeaderInfo di;
    DWORD has_dyn = 0u;
    vd_zero(&di, sizeof(di));
    if (fi.disk_type == VHD_TYPE_DYNAMIC || fi.disk_type == VHD_TYPE_DIFFERENCING) {
        if (dyn_hdr1024) {
            err = VirtDisk_VhdParseDynamicHeader(dyn_hdr1024, dyn_len, &di);
            if (err != ERROR_SUCCESS) {
                return err;
            }
            has_dyn = 1u;
        }
    }

    for (DWORD i = 0; i < MAX_VIRTDISK_SLOTS; i++) {
        if (!g_slots[i].in_use) {
            vd_zero(&g_slots[i], sizeof(g_slots[i]));
            g_slots[i].in_use = 1;
            g_slots[i].storage_device_type = VIRTUAL_STORAGE_TYPE_DEVICE_VHD;
            vd_copy(&g_slots[i].vhd_footer, &fi, sizeof(fi));
            vd_copy(&g_slots[i].vhd_dyn, &di, sizeof(di));
            g_slots[i].has_vhd_dyn = has_dyn;
            *out_handle = i + 1u;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_VIRTDISK_PROVIDER_NOT_FOUND;
}

WASM_EXPORT DWORD VirtDisk_OpenVhdxFromMemory(const BYTE *file_id,
                                              DWORD file_id_len,
                                              const BYTE *hdr1,
                                              const BYTE *hdr2,
                                              DWORD *out_handle) {
    if (!file_id || !out_handle) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD err = VirtDisk_VhdxValidateFileId(file_id, file_id_len);
    if (err != ERROR_SUCCESS) {
        return err;
    }

    VhdxHeaderInfo hi;
    DWORD selected = 0u;
    err = VirtDisk_VhdxSelectActiveHeader(hdr1, hdr2, &hi, &selected);
    if (err != ERROR_SUCCESS) {
        return err;
    }

    for (DWORD i = 0; i < MAX_VIRTDISK_SLOTS; i++) {
        if (!g_slots[i].in_use) {
            vd_zero(&g_slots[i], sizeof(g_slots[i]));
            g_slots[i].in_use = 1;
            g_slots[i].storage_device_type = VIRTUAL_STORAGE_TYPE_DEVICE_VHDX;
            vd_copy(&g_slots[i].vhdx_header, &hi, sizeof(hi));
            g_slots[i].active_header_index = selected;
            *out_handle = i + 1u;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_VIRTDISK_PROVIDER_NOT_FOUND;
}

WASM_EXPORT DWORD VirtDisk_Close(DWORD handle) {
    if (handle == 0u || handle > MAX_VIRTDISK_SLOTS) {
        return ERROR_INVALID_HANDLE;
    }
    VirtDiskSlot *s = &g_slots[handle - 1u];
    if (!s->in_use) {
        return ERROR_INVALID_HANDLE;
    }
    vd_zero(s, sizeof(*s));
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_GetStorageType(DWORD handle, DWORD *out_device_type) {
    if (!out_device_type) {
        return ERROR_INVALID_PARAMETER;
    }
    if (handle == 0u || handle > MAX_VIRTDISK_SLOTS || !g_slots[handle - 1u].in_use) {
        return ERROR_INVALID_HANDLE;
    }
    *out_device_type = g_slots[handle - 1u].storage_device_type;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_GetVirtualSize(DWORD handle, ULONGLONG *out_size_bytes) {
    if (!out_size_bytes) {
        return ERROR_INVALID_PARAMETER;
    }
    if (handle == 0u || handle > MAX_VIRTDISK_SLOTS || !g_slots[handle - 1u].in_use) {
        return ERROR_INVALID_HANDLE;
    }
    const VirtDiskSlot *s = &g_slots[handle - 1u];
    if (s->storage_device_type == VIRTUAL_STORAGE_TYPE_DEVICE_VHD) {
        *out_size_bytes = s->vhd_footer.current_size;
        return ERROR_SUCCESS;
    }
    if (s->storage_device_type == VIRTUAL_STORAGE_TYPE_DEVICE_VHDX && s->vhdx_meta.has_disk_size) {
        *out_size_bytes = s->vhdx_meta.virtual_disk_size;
        return ERROR_SUCCESS;
    }
    return ERROR_VHD_INVALID_STATE;
}

/* ---- Build helper: stamp checksum into VHDX header or region table ---- */

WASM_EXPORT DWORD VirtDisk_VhdxStampHeaderChecksum(BYTE *hdr4096) {
    if (!hdr4096) {
        return ERROR_INVALID_PARAMETER;
    }
    if (read_le32(hdr4096 + 0x00) != VHDX_SIG_HEAD) {
        return ERROR_VHD_FORMAT_UNKNOWN;
    }
    DWORD crc = vhdx_crc32c_skip_checksum(hdr4096, VHDX_HEADER_SIZE, 0x04u);
    write_le32(hdr4096 + 0x04, crc);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD VirtDisk_VhdxStampRegionTableChecksum(BYTE *tbl65536) {
    if (!tbl65536) {
        return ERROR_INVALID_PARAMETER;
    }
    if (read_le32(tbl65536 + 0x00) != VHDX_SIG_REGI) {
        return ERROR_VHD_FORMAT_UNKNOWN;
    }
    DWORD crc = vhdx_crc32c_skip_checksum(tbl65536, VHDX_REGION_TABLE_SIZE, 0x04u);
    write_le32(tbl65536 + 0x04, crc);
    return ERROR_SUCCESS;
}
