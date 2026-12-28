/*
 * NT 5.1 (Windows XP SP1) NTFS core (base/fs/ntfs)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/ntfs/ntfs.h:     PACKED_BIOS_PARAMETER_BLOCK, BIOS_PARAMETER_BLOCK,
 *                              PACKED_BOOT_SECTOR, MULTI_SECTOR_HEADER,
 *                              FILE_RECORD_SEGMENT_HEADER, ATTRIBUTE_RECORD_HEADER,
 *                              FILE_NAME, DUPLICATED_INFORMATION, attribute codes,
 *                              UpdateSequenceArraySize, UpdateSequenceStructureSize,
 *                              NtfsMaximumAttributeSize, mapping pairs spec
 *   - base/fs/ntfs/fsctrl.c:   NtfsIsBootSectorNtfs (OEM "NTFS    ", BPB checks,
 *                              MFT/MFT2 bounds, negative cluster shift encoding)
 *   - base/fs/ntfs/deviosup.c: NtfsVerifyAndRevertUsaBlock, NtfsTransformUsaBlock
 *                              (USA fixup undo/apply, USN wrap skipping 0/0xFFFF,
 *                              FirstFreeByte check, BAAD/HOLE/CHKD signatures)
 *   - base/fs/ntfs/allocsup.c: mapping pairs decoder (lines 442-515),
 *                              NtfsBuildMappingPairs (lines 3441-3660),
 *                              highest VCN scan (line 3669)
 *   - base/fs/ntfs/namesup.c:  NtfsCollateNames, NtfsIsFileNameValid,
 *                              NtfsIsFatNameValid
 *   - base/fs/ntfs/colatsup.c: NtfsFileCompareValues, wildcard/namespace rules
 *   - base/fs/ntfs/mftsup.c:   FRS flags and segment numbering conventions
 *   - base/fs/ntfs/attrsup.c:  Attribute record header sizing and lookup rules
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef int8_t   SCHAR;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;
typedef uint32_t NTSTATUS;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000U)
#define STATUS_NO_MORE_ENTRIES        ((NTSTATUS)0x8000001AU)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000DU)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023U)
#define STATUS_OBJECT_NAME_NOT_FOUND  ((NTSTATUS)0xC0000034U)
#define STATUS_DATA_ERROR             ((NTSTATUS)0xC000003EU)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009AU)
#define STATUS_DISK_CORRUPT_ERROR     ((NTSTATUS)0xC0000032U)
#define STATUS_FILE_CORRUPT_ERROR     ((NTSTATUS)0xC0000102U)
#define STATUS_NOT_FOUND              ((NTSTATUS)0xC0000225U)

/* ---- NTFS core constants (base/fs/ntfs/ntfs.h) ---- */

#define NTFS_MAJOR_VERSION 3U
#define NTFS_MINOR_VERSION 1U

#define NTFS_PAGE_SIZE          4096U
#define SEQUENCE_NUMBER_STRIDE  512U

#define NTFS_SIG_FILE  0x454C4946U  /* "FILE" */
#define NTFS_SIG_INDX  0x58444E49U  /* "INDX" */
#define NTFS_SIG_BAAD  0x44414142U  /* "BAAD" */
#define NTFS_SIG_HOLE  0x454C4F48U  /* "HOLE" */
#define NTFS_SIG_CHKD  0x444B4843U  /* "CHKD" */

/* System file numbers in MFT */
#define NTFS_MFT_FILE_NUMBER        0U
#define NTFS_MFT2_FILE_NUMBER       1U
#define NTFS_LOG_FILE_NUMBER        2U
#define NTFS_VOLUME_DASD_NUMBER     3U
#define NTFS_ATTR_DEF_TABLE_NUMBER  4U
#define NTFS_ROOT_FILE_NAME_INDEX   5U
#define NTFS_BIT_MAP_FILE_NUMBER    6U
#define NTFS_BOOT_FILE_NUMBER       7U
#define NTFS_BAD_CLUSTER_FILE       8U
#define NTFS_SECURITY_FILE_NUMBER   9U
#define NTFS_UPCASE_TABLE_NUMBER    10U
#define NTFS_EXTEND_FILE_NUMBER     11U
#define NTFS_FIRST_USER_FILE_NUMBER 16U

/* Attribute type codes */
#define ATTR_UNUSED                        0x00000000U
#define ATTR_STANDARD_INFORMATION          0x00000010U
#define ATTR_ATTRIBUTE_LIST                0x00000020U
#define ATTR_FILE_NAME                     0x00000030U
#define ATTR_OBJECT_ID                     0x00000040U
#define ATTR_SECURITY_DESCRIPTOR           0x00000050U
#define ATTR_VOLUME_NAME                   0x00000060U
#define ATTR_VOLUME_INFORMATION            0x00000070U
#define ATTR_DATA                          0x00000080U
#define ATTR_INDEX_ROOT                    0x00000090U
#define ATTR_INDEX_ALLOCATION              0x000000A0U
#define ATTR_BITMAP                        0x000000B0U
#define ATTR_REPARSE_POINT                 0x000000C0U
#define ATTR_EA_INFORMATION                0x000000D0U
#define ATTR_EA                            0x000000E0U
#define ATTR_FIRST_USER_DEFINED_ATTRIBUTE  0x00001000U
#define ATTR_END                           0xFFFFFFFFU

/* Attribute form codes */
#define RESIDENT_FORM     ((BYTE)0x00U)
#define NONRESIDENT_FORM  ((BYTE)0x01U)

/* Attribute flags */
#define ATTRIBUTE_FLAG_COMPRESSION_MASK  0x00FFU
#define ATTRIBUTE_FLAG_ENCRYPTED         0x4000U
#define ATTRIBUTE_FLAG_SPARSE            0x8000U
#define RESIDENT_FORM_INDEXED            0x01U

/* Attribute header sizes (from ntfs.h) */
#define SIZEOF_RESIDENT_ATTRIBUTE_HEADER    0x18U
#define SIZEOF_PARTIAL_NONRES_ATTR_HEADER   0x40U
#define SIZEOF_FULL_NONRES_ATTR_HEADER      0x48U

/* FILE_RECORD_SEGMENT_HEADER offsets & flags */
#define SIZEOF_FRS_HEADER_V1  0x30U
#define SIZEOF_FRS_HEADER_V0  0x2AU

#define FILE_RECORD_SEGMENT_IN_USE    0x0001U
#define FILE_FILE_NAME_INDEX_PRESENT  0x0002U
#define FILE_SYSTEM_FILE              0x0004U
#define FILE_VIEW_INDEX_PRESENT       0x0008U

/* FILE_NAME flags / namespaces */
#define FILE_NAME_POSIX            ((BYTE)0x00U)
#define FILE_NAME_NTFS             ((BYTE)0x01U)
#define FILE_NAME_DOS              ((BYTE)0x02U)
#define FILE_NAME_IGNORE_DOS_ONLY  ((BYTE)0x80U)
#define NTFS_MAX_FILE_NAME_LENGTH  255U
#define NTFS_MAX_ATTR_NAME_LEN     255U
#define NTFS_MAX_CHARS_8_DOT_3     12U

/* Collation rules */
#define COLLATION_BINARY          0U
#define COLLATION_FILE_NAME       1U
#define COLLATION_UNICODE_STRING  2U

/* FSRTL_COMPARISON_RESULT */
#define CMP_LESS_THAN     (-1)
#define CMP_EQUAL_TO      (0)
#define CMP_GREATER_THAN  (1)

/* UNUSED_LCN sentinel for sparse runs */
#define UNUSED_LCN  ((LONGLONG)-1)

/* Static pool limits */
#define NTFS_SCRATCH_SIZE       16384U
#define NTFS_MAX_DATA_RUNS      256U
#define NTFS_MAX_UPCASE_CHARS   256U

/* ---- Freestanding helpers ---- */

static uint16_t read_le16(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_le32(const BYTE *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint64_t read_le64(const BYTE *p) {
    return (uint64_t)read_le32(p) | ((uint64_t)read_le32(p + 4) << 32);
}

static void write_le16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

static void write_le32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static uint32_t quad_align(uint32_t n) {
    return (n + 7U) & ~7U;
}

static int is_power_of_2_u32(uint32_t v) {
    return (v != 0U) && ((v & (v - 1U)) == 0U);
}

static uint32_t log2_u32(uint32_t v) {
    uint32_t shift = 0U;
    while (v > 1U) {
        v >>= 1U;
        shift++;
    }
    return shift;
}

static void ntfs_memset_zero(BYTE *dst, uint32_t len) {
    for (uint32_t i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

/* ---- Static state & pools ---- */

typedef struct NtfsDataRun {
    LONGLONG vcn;
    LONGLONG lcn;   /* UNUSED_LCN (-1) for sparse hole */
    LONGLONG count;
} NtfsDataRun;

typedef struct NtfsVolumeGeom {
    uint32_t valid;
    uint32_t bytes_per_sector;
    uint32_t sectors_per_cluster;
    uint32_t bytes_per_cluster;
    uint32_t bytes_per_frs;
    uint32_t bytes_per_index_buf;
    uint32_t sector_shift;
    uint32_t cluster_shift;
    uint64_t number_sectors;
    uint64_t total_clusters;
    uint64_t mft_start_lcn;
    uint64_t mft2_start_lcn;
    uint64_t serial_number;
    uint32_t checksum;
} NtfsVolumeGeom;

static BYTE g_scratch[NTFS_SCRATCH_SIZE];
static NtfsVolumeGeom g_geom;
static NtfsDataRun g_runs[NTFS_MAX_DATA_RUNS];
static uint32_t g_run_count = 0U;
static uint16_t g_upcase[NTFS_MAX_UPCASE_CHARS];
static uint32_t g_upcase_size = 0U;

static void init_default_upcase_internal(void) {
    for (uint32_t i = 0U; i < NTFS_MAX_UPCASE_CHARS; i++) {
        if (i >= (uint32_t)'a' && i <= (uint32_t)'z') {
            g_upcase[i] = (uint16_t)(i - 32U);
        } else if (i >= 0xE0U && i <= 0xFEU && i != 0xF7U) {
            g_upcase[i] = (uint16_t)(i - 32U);
        } else {
            g_upcase[i] = (uint16_t)i;
        }
    }
    g_upcase_size = NTFS_MAX_UPCASE_CHARS;
}

WASM_EXPORT BYTE *ntfs_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t ntfs_get_scratch_size(void) {
    return NTFS_SCRATCH_SIZE;
}

WASM_EXPORT void ntfs_reset(void) {
    ntfs_memset_zero((BYTE *)&g_geom, (uint32_t)sizeof(g_geom));
    g_run_count = 0U;
    init_default_upcase_internal();
}

WASM_EXPORT void ntfs_init_default_upcase(void) {
    init_default_upcase_internal();
}

WASM_EXPORT uint32_t ntfs_set_upcase_table(const uint16_t *table, uint32_t char_count) {
    if (table == NULL || char_count == 0U) {
        init_default_upcase_internal();
        return g_upcase_size;
    }
    uint32_t n = char_count;
    if (n > NTFS_MAX_UPCASE_CHARS) {
        n = NTFS_MAX_UPCASE_CHARS;
    }
    for (uint32_t i = 0U; i < n; i++) {
        g_upcase[i] = table[i];
    }
    g_upcase_size = n;
    return n;
}

/* ============================================================================
 * 1. Boot Sector & BPB Validation (base/fs/ntfs/ntfs.h, fsctrl.c)
 * ============================================================================ */

WASM_EXPORT BYTE ntfs_is_valid_cluster_factor(BYTE raw_signed) {
    SCHAR v = (SCHAR)raw_signed;
    if (v >= -31 && v <= -9) {
        return TRUE;
    }
    switch (v) {
        case 1:
        case 2:
        case 4:
        case 8:
        case 16:
        case 32:
        case 64:
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT uint32_t ntfs_decode_cluster_size_factor(BYTE raw_signed, uint32_t bytes_per_cluster) {
    SCHAR v = (SCHAR)raw_signed;
    if (v >= -31 && v <= -9) {
        uint32_t shift = (uint32_t)(-(int32_t)v);
        if (shift >= 32U) {
            return 0U;
        }
        return (1U << shift);
    }
    switch (v) {
        case 1:
        case 2:
        case 4:
        case 8:
        case 16:
        case 32:
        case 64:
            if (bytes_per_cluster == 0U) {
                return 0U;
            }
            if ((uint32_t)v > (0xFFFFFFFFU / bytes_per_cluster)) {
                return 0U;
            }
            return (uint32_t)v * bytes_per_cluster;
        default:
            return 0U;
    }
}

WASM_EXPORT uint32_t ntfs_boot_checksum(const BYTE *boot_sector) {
    if (boot_sector == NULL) {
        return 0U;
    }
    uint32_t sum = 0U;
    for (uint32_t off = 0U; off < 0x50U; off += 4U) {
        sum += read_le32(boot_sector + off);
    }
    return sum;
}

/*
 * Mirrors base/fs/ntfs/fsctrl.c:NtfsIsBootSectorNtfs.
 * If device_bytes_per_sector == 0, validates BPB sector size is power of 2 in [256, 4096].
 * If device_number_sectors == 0, validates MFT/MFT2 LCNs against BootSector->NumberSectors.
 */
WASM_EXPORT BYTE ntfs_validate_boot_sector(
    const BYTE *boot_sector,
    uint32_t boot_len,
    uint32_t device_bytes_per_sector,
    uint64_t device_number_sectors
) {
    if (boot_sector == NULL || boot_len < 0x54U) {
        return FALSE;
    }

    /* OEM identifier at offset 0x03 must be "NTFS    " */
    if (boot_sector[3] != 'N' ||
        boot_sector[4] != 'T' ||
        boot_sector[5] != 'F' ||
        boot_sector[6] != 'S' ||
        boot_sector[7] != ' ' ||
        boot_sector[8] != ' ' ||
        boot_sector[9] != ' ' ||
        boot_sector[10] != ' ') {
        return FALSE;
    }

    /* PACKED_BIOS_PARAMETER_BLOCK starts at offset 0x0B */
    const BYTE *bpb = boot_sector + 0x0BU;
    BYTE bps_lo = bpb[0];
    BYTE bps_hi = bpb[1];
    BYTE spc = bpb[2];

    if (bps_lo != 0U) {
        return FALSE;
    }
    uint32_t bytes_per_sector = (uint32_t)bps_hi << 8;
    if (bytes_per_sector == 0U || bytes_per_sector > NTFS_PAGE_SIZE || !is_power_of_2_u32(bytes_per_sector)) {
        return FALSE;
    }
    if (device_bytes_per_sector != 0U && bytes_per_sector != device_bytes_per_sector) {
        return FALSE;
    }

    if (!(spc == 0x01U || spc == 0x02U || spc == 0x04U || spc == 0x08U ||
          spc == 0x10U || spc == 0x20U || spc == 0x40U || spc == 0x80U)) {
        return FALSE;
    }

    /* ReservedSectors (0x03..0x04), Fats (0x05), RootEntries (0x06..0x07),
     * Sectors (0x08..0x09), SectorsPerFat (0x0B..0x0C), LargeSectors (0x15..0x18)
     * must all be zero. */
    if (bpb[3] != 0U || bpb[4] != 0U || bpb[5] != 0U ||
        bpb[6] != 0U || bpb[7] != 0U ||
        bpb[8] != 0U || bpb[9] != 0U ||
        bpb[11] != 0U || bpb[12] != 0U ||
        bpb[21] != 0U || bpb[22] != 0U || bpb[23] != 0U || bpb[24] != 0U) {
        return FALSE;
    }

    int64_t num_sectors = (int64_t)read_le64(boot_sector + 0x28U);
    int64_t mft_lcn = (int64_t)read_le64(boot_sector + 0x30U);
    int64_t mft2_lcn = (int64_t)read_le64(boot_sector + 0x38U);

    if (num_sectors <= 0 || mft_lcn < 0 || mft2_lcn < 0) {
        return FALSE;
    }

    uint64_t sector_limit = (uint64_t)num_sectors;
    if (device_number_sectors != 0U) {
        if ((uint64_t)num_sectors > device_number_sectors) {
            return FALSE;
        }
        sector_limit = device_number_sectors;
    }

    if ((uint64_t)mft_lcn > (sector_limit / (uint64_t)spc)) {
        return FALSE;
    }
    if ((uint64_t)mft2_lcn > (sector_limit / (uint64_t)spc)) {
        return FALSE;
    }

    BYTE frs_factor = boot_sector[0x40U];
    BYTE idx_factor = boot_sector[0x44U];

    if (!ntfs_is_valid_cluster_factor(frs_factor)) {
        return FALSE;
    }
    if (!ntfs_is_valid_cluster_factor(idx_factor)) {
        return FALSE;
    }

    return TRUE;
}

/*
 * Validates and unpacks the boot sector into g_geom and optional out_info[18]:
 *   [0]  bytes_per_sector
 *   [1]  sectors_per_cluster
 *   [2]  bytes_per_cluster
 *   [3]  bytes_per_frs
 *   [4]  bytes_per_index_buf
 *   [5]  sector_shift
 *   [6]  cluster_shift
 *   [7]  checksum
 *   [8]  number_sectors_lo
 *   [9]  number_sectors_hi
 *   [10] total_clusters_lo
 *   [11] total_clusters_hi
 *   [12] mft_start_lcn_lo
 *   [13] mft_start_lcn_hi
 *   [14] mft2_start_lcn_lo
 *   [15] mft2_start_lcn_hi
 *   [16] serial_lo
 *   [17] serial_hi
 */
WASM_EXPORT NTSTATUS ntfs_parse_boot_sector(
    const BYTE *boot_sector,
    uint32_t boot_len,
    uint32_t device_bytes_per_sector,
    uint64_t device_number_sectors,
    uint32_t *out_info
) {
    if (!ntfs_validate_boot_sector(boot_sector, boot_len, device_bytes_per_sector, device_number_sectors)) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    const BYTE *bpb = boot_sector + 0x0BU;
    uint32_t bps = (uint32_t)read_le16(bpb);
    uint32_t spc = (uint32_t)bpb[2];
    uint32_t bpc = bps * spc;
    uint32_t frs_bytes = ntfs_decode_cluster_size_factor(boot_sector[0x40U], bpc);
    uint32_t idx_bytes = ntfs_decode_cluster_size_factor(boot_sector[0x44U], bpc);

    if (frs_bytes == 0U || idx_bytes == 0U) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    uint64_t num_sectors = read_le64(boot_sector + 0x28U);
    uint64_t total_clusters = num_sectors / (uint64_t)spc;
    uint64_t mft_lcn = read_le64(boot_sector + 0x30U);
    uint64_t mft2_lcn = read_le64(boot_sector + 0x38U);
    uint64_t serial = read_le64(boot_sector + 0x48U);
    uint32_t checksum = read_le32(boot_sector + 0x50U);

    g_geom.valid = 1U;
    g_geom.bytes_per_sector = bps;
    g_geom.sectors_per_cluster = spc;
    g_geom.bytes_per_cluster = bpc;
    g_geom.bytes_per_frs = frs_bytes;
    g_geom.bytes_per_index_buf = idx_bytes;
    g_geom.sector_shift = log2_u32(bps);
    g_geom.cluster_shift = log2_u32(bpc);
    g_geom.number_sectors = num_sectors;
    g_geom.total_clusters = total_clusters;
    g_geom.mft_start_lcn = mft_lcn;
    g_geom.mft2_start_lcn = mft2_lcn;
    g_geom.serial_number = serial;
    g_geom.checksum = checksum;

    if (out_info != NULL) {
        out_info[0]  = bps;
        out_info[1]  = spc;
        out_info[2]  = bpc;
        out_info[3]  = frs_bytes;
        out_info[4]  = idx_bytes;
        out_info[5]  = g_geom.sector_shift;
        out_info[6]  = g_geom.cluster_shift;
        out_info[7]  = checksum;
        out_info[8]  = (uint32_t)(num_sectors & 0xFFFFFFFFULL);
        out_info[9]  = (uint32_t)(num_sectors >> 32);
        out_info[10] = (uint32_t)(total_clusters & 0xFFFFFFFFULL);
        out_info[11] = (uint32_t)(total_clusters >> 32);
        out_info[12] = (uint32_t)(mft_lcn & 0xFFFFFFFFULL);
        out_info[13] = (uint32_t)(mft_lcn >> 32);
        out_info[14] = (uint32_t)(mft2_lcn & 0xFFFFFFFFULL);
        out_info[15] = (uint32_t)(mft2_lcn >> 32);
        out_info[16] = (uint32_t)(serial & 0xFFFFFFFFULL);
        out_info[17] = (uint32_t)(serial >> 32);
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ntfs_geom_bytes_per_sector(void) {
    return g_geom.valid ? g_geom.bytes_per_sector : 0U;
}

WASM_EXPORT uint32_t ntfs_geom_bytes_per_cluster(void) {
    return g_geom.valid ? g_geom.bytes_per_cluster : 0U;
}

WASM_EXPORT uint32_t ntfs_geom_bytes_per_frs(void) {
    return g_geom.valid ? g_geom.bytes_per_frs : 0U;
}

WASM_EXPORT uint32_t ntfs_geom_bytes_per_index_buf(void) {
    return g_geom.valid ? g_geom.bytes_per_index_buf : 0U;
}

/* ============================================================================
 * 2. MULTI_SECTOR_HEADER & USA Fixups (base/fs/ntfs/ntfs.h, deviosup.c)
 * ============================================================================ */

WASM_EXPORT uint32_t ntfs_usa_array_size(uint32_t struct_size) {
    return (struct_size / SEQUENCE_NUMBER_STRIDE) + 1U;
}

WASM_EXPORT uint32_t ntfs_usa_struct_size(const BYTE *buf, uint32_t buf_len) {
    if (buf == NULL || buf_len < 8U) {
        return 0U;
    }
    uint16_t usa_size = read_le16(buf + 6U);
    if (usa_size < 2U) {
        return 0U;
    }
    return (uint32_t)(usa_size - 1U) * SEQUENCE_NUMBER_STRIDE;
}

WASM_EXPORT BYTE ntfs_is_signature_valid(const BYTE *buf, uint32_t buf_len, uint32_t expected_sig) {
    if (buf == NULL || buf_len < 4U) {
        return FALSE;
    }
    return (read_le32(buf) == expected_sig) ? TRUE : FALSE;
}

/*
 * Mirrors base/fs/ntfs/deviosup.c:NtfsVerifyAndRevertUsaBlock.
 * Verifies USN at the tail of every 512-byte sector and restores original
 * uint16 values from the Update Sequence Array.
 * On mismatch (outside FirstFreeByte tail), replaces signature with "BAAD"
 * and returns STATUS_DISK_CORRUPT_ERROR.
 */
WASM_EXPORT NTSTATUS ntfs_usa_verify_and_revert(BYTE *buf, uint32_t buf_len, uint32_t struct_size) {
    if (buf == NULL || buf_len == 0U || struct_size < SEQUENCE_NUMBER_STRIDE) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((struct_size % SEQUENCE_NUMBER_STRIDE) != 0U || (buf_len % struct_size) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    uint32_t count_blocks = struct_size / SEQUENCE_NUMBER_STRIDE;
    uint32_t usa_bytes = (count_blocks + 1U) * 2U;
    NTSTATUS result = STATUS_SUCCESS;

    uint32_t offset = 0U;
    while (offset < buf_len) {
        BYTE *block = buf + offset;
        uint32_t sig = read_le32(block);
        uint16_t usa_off = read_le16(block + 4U);
        uint16_t usa_cnt = read_le16(block + 6U);

        if (sig == 0xFFFFFFFFU || sig == 0U) {
            /* Uninitialized block: leave untouched, matches XP SP1 deviosup.c */
        } else if (usa_cnt == (uint16_t)(count_blocks + 1U) &&
                   (usa_off & 1U) == 0U &&
                   usa_off >= 8U &&
                   (uint32_t)usa_off < (struct_size - usa_bytes)) {
            uint16_t seq_num = read_le16(block + usa_off);
            uint32_t arr_off = (uint32_t)usa_off + 2U;
            uint32_t first_free = 0xFFFFFFFFU;
            BYTE has_first_free = FALSE;

            if (sig == NTFS_SIG_FILE && struct_size >= 0x1CU) {
                first_free = read_le32(block + 0x18U);
                has_first_free = TRUE;
            } else if (sig == NTFS_SIG_INDX && struct_size >= 0x24U) {
                /* IndexHeader begins at offset 0x18; FirstFreeByte at +0x08 -> 0x20 */
                first_free = read_le32(block + 0x20U);
                has_first_free = TRUE;
            }

            for (uint32_t i = 0U; i < count_blocks; i++) {
                uint32_t tail_off = ((i + 1U) * SEQUENCE_NUMBER_STRIDE) - 2U;
                uint16_t disk_word = read_le16(block + tail_off);

                if (disk_word != seq_num) {
                    if (has_first_free && first_free < (i * SEQUENCE_NUMBER_STRIDE)) {
                        continue;
                    }
                    write_le32(block, NTFS_SIG_BAAD);
                    result = STATUS_DISK_CORRUPT_ERROR;
                    break;
                }

                uint16_t saved_word = read_le16(block + arr_off + (i * 2U));
                write_le16(block + tail_off, saved_word);
            }
        } else {
            write_le32(block, NTFS_SIG_BAAD);
            result = STATUS_DISK_CORRUPT_ERROR;
        }

        offset += struct_size;
    }

    return result;
}

/*
 * Mirrors base/fs/ntfs/deviosup.c:NtfsTransformUsaBlock.
 * Increments the sequence number (skipping 0x0000 and 0xFFFF), saves the last
 * uint16 of each 512-byte sector into the USA, and writes the new USN into each
 * sector tail.
 */
WASM_EXPORT NTSTATUS ntfs_usa_apply(BYTE *buf, uint32_t buf_len, uint32_t struct_size) {
    if (buf == NULL || buf_len == 0U || struct_size < SEQUENCE_NUMBER_STRIDE) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((struct_size % SEQUENCE_NUMBER_STRIDE) != 0U || (buf_len % struct_size) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    uint32_t count_blocks = struct_size / SEQUENCE_NUMBER_STRIDE;
    uint32_t usa_bytes = (count_blocks + 1U) * 2U;

    uint32_t offset = 0U;
    while (offset < buf_len) {
        BYTE *block = buf + offset;
        uint32_t sig = read_le32(block);
        uint16_t usa_off = read_le16(block + 4U);

        if (sig != NTFS_SIG_BAAD &&
            sig != NTFS_SIG_HOLE &&
            sig != 0xFFFFFFFFU &&
            (usa_off & 1U) == 0U &&
            usa_off >= 8U &&
            (uint32_t)usa_off < (struct_size - usa_bytes)) {
            uint16_t seq_num = read_le16(block + usa_off);
            do {
                seq_num = (uint16_t)(seq_num + 1U);
            } while (seq_num == 0U || seq_num == 0xFFFFU);
            write_le16(block + usa_off, seq_num);

            uint32_t arr_off = (uint32_t)usa_off + 2U;
            for (uint32_t i = 0U; i < count_blocks; i++) {
                uint32_t tail_off = ((i + 1U) * SEQUENCE_NUMBER_STRIDE) - 2U;
                uint16_t orig = read_le16(block + tail_off);
                write_le16(block + arr_off + (i * 2U), orig);
                write_le16(block + tail_off, seq_num);
            }
        }

        offset += struct_size;
    }

    return STATUS_SUCCESS;
}

/* ============================================================================
 * 3. MFT Record & Attribute Record Headers (ntfs.h, mftsup.c, attrsup.c)
 * ============================================================================ */

WASM_EXPORT uint32_t ntfs_max_attribute_size(uint32_t frs_size) {
    uint32_t usa_bytes = (frs_size / SEQUENCE_NUMBER_STRIDE) * 2U;
    uint32_t overhead = quad_align(SIZEOF_FRS_HEADER_V1) + quad_align(usa_bytes) + quad_align(4U);
    if (frs_size <= overhead) {
        return 0U;
    }
    return frs_size - overhead;
}

WASM_EXPORT BYTE ntfs_frs_validate(const BYTE *frs, uint32_t frs_len) {
    if (frs == NULL || frs_len < SIZEOF_FRS_HEADER_V0) {
        return FALSE;
    }
    if (read_le32(frs) != NTFS_SIG_FILE) {
        return FALSE;
    }

    uint16_t usa_off = read_le16(frs + 0x04U);
    uint16_t usa_cnt = read_le16(frs + 0x06U);
    uint16_t first_attr = read_le16(frs + 0x14U);
    uint32_t first_free = read_le32(frs + 0x18U);
    uint32_t bytes_avail = read_le32(frs + 0x1CU);

    if (usa_cnt < 2U || (usa_off & 1U) != 0U) {
        return FALSE;
    }
    if ((uint32_t)usa_off + ((uint32_t)usa_cnt * 2U) > frs_len) {
        return FALSE;
    }
    if (bytes_avail < SIZEOF_FRS_HEADER_V0 || bytes_avail > frs_len) {
        return FALSE;
    }
    if ((first_attr & 7U) != 0U || first_attr < SIZEOF_FRS_HEADER_V0 || first_attr >= bytes_avail) {
        return FALSE;
    }
    if (first_free < first_attr || first_free > bytes_avail) {
        return FALSE;
    }
    return TRUE;
}

/*
 * Unpacks FILE_RECORD_SEGMENT_HEADER into out_info[15]:
 *   [0]  signature
 *   [1]  lsn_lo
 *   [2]  lsn_hi
 *   [3]  sequence_number
 *   [4]  reference_count
 *   [5]  first_attribute_offset
 *   [6]  flags
 *   [7]  first_free_byte
 *   [8]  bytes_available
 *   [9]  base_frs_segment_lo
 *   [10] base_frs_segment_hi (16-bit high part of 48-bit segment number)
 *   [11] base_frs_sequence
 *   [12] next_attribute_instance
 *   [13] self_segment_lo (NT 5.1)
 *   [14] self_segment_hi (NT 5.1)
 */
WASM_EXPORT NTSTATUS ntfs_frs_get_info(const BYTE *frs, uint32_t frs_len, uint32_t *out_info) {
    if (!ntfs_frs_validate(frs, frs_len) || out_info == NULL) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    uint64_t base_ref = read_le64(frs + 0x20U);
    out_info[0]  = read_le32(frs + 0x00U);
    out_info[1]  = read_le32(frs + 0x08U);
    out_info[2]  = read_le32(frs + 0x0CU);
    out_info[3]  = (uint32_t)read_le16(frs + 0x10U);
    out_info[4]  = (uint32_t)read_le16(frs + 0x12U);
    out_info[5]  = (uint32_t)read_le16(frs + 0x14U);
    out_info[6]  = (uint32_t)read_le16(frs + 0x16U);
    out_info[7]  = read_le32(frs + 0x18U);
    out_info[8]  = read_le32(frs + 0x1CU);
    out_info[9]  = (uint32_t)(base_ref & 0xFFFFFFFFULL);
    out_info[10] = (uint32_t)((base_ref >> 32) & 0xFFFFULL);
    out_info[11] = (uint32_t)((base_ref >> 48) & 0xFFFFULL);
    out_info[12] = (uint32_t)read_le16(frs + 0x28U);
    if (frs_len >= SIZEOF_FRS_HEADER_V1) {
        out_info[13] = read_le32(frs + 0x2CU);
        out_info[14] = (uint32_t)read_le16(frs + 0x2AU);
    } else {
        out_info[13] = 0U;
        out_info[14] = 0U;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT BYTE ntfs_frs_is_in_use(const BYTE *frs, uint32_t frs_len) {
    if (!ntfs_frs_validate(frs, frs_len)) {
        return FALSE;
    }
    return (read_le16(frs + 0x16U) & FILE_RECORD_SEGMENT_IN_USE) ? TRUE : FALSE;
}

WASM_EXPORT BYTE ntfs_frs_is_directory(const BYTE *frs, uint32_t frs_len) {
    if (!ntfs_frs_validate(frs, frs_len)) {
        return FALSE;
    }
    return (read_le16(frs + 0x16U) & FILE_FILE_NAME_INDEX_PRESENT) ? TRUE : FALSE;
}

WASM_EXPORT BYTE ntfs_attr_header_validate(const BYTE *attr, uint32_t remaining) {
    if (attr == NULL || remaining < 4U) {
        return FALSE;
    }
    uint32_t type_code = read_le32(attr);
    if (type_code == ATTR_END) {
        return TRUE;
    }
    if (remaining < 16U) {
        return FALSE;
    }

    uint32_t rec_len = read_le32(attr + 0x04U);
    BYTE form = attr[0x08U];
    BYTE name_len = attr[0x09U];
    uint16_t name_off = read_le16(attr + 0x0AU);

    if (rec_len < 16U || (rec_len & 7U) != 0U || rec_len > remaining) {
        return FALSE;
    }

    if (name_len > 0U) {
        uint32_t name_end = (uint32_t)name_off + ((uint32_t)name_len * 2U);
        if ((name_off & 1U) != 0U || name_end > rec_len) {
            return FALSE;
        }
    }

    if (form == RESIDENT_FORM) {
        if (rec_len < SIZEOF_RESIDENT_ATTRIBUTE_HEADER) {
            return FALSE;
        }
        uint32_t val_len = read_le32(attr + 0x10U);
        uint16_t val_off = read_le16(attr + 0x14U);
        if ((uint32_t)val_off > rec_len || val_len > (rec_len - (uint32_t)val_off)) {
            return FALSE;
        }
        return TRUE;
    }

    if (form == NONRESIDENT_FORM) {
        if (rec_len < SIZEOF_PARTIAL_NONRES_ATTR_HEADER) {
            return FALSE;
        }
        int64_t lowest_vcn = (int64_t)read_le64(attr + 0x10U);
        int64_t highest_vcn = (int64_t)read_le64(attr + 0x18U);
        uint16_t mp_off = read_le16(attr + 0x20U);

        if (lowest_vcn < 0 || lowest_vcn - 1 > highest_vcn) {
            return FALSE;
        }
        if ((uint32_t)mp_off >= rec_len) {
            return FALSE;
        }
        return TRUE;
    }

    return FALSE;
}

/*
 * Unpacks ATTRIBUTE_RECORD_HEADER into out_info[20]:
 *   [0]  type_code
 *   [1]  record_length
 *   [2]  form_code (0=resident, 1=nonresident)
 *   [3]  name_length (chars)
 *   [4]  name_offset
 *   [5]  flags
 *   [6]  instance
 *   If resident:
 *     [7]  value_length
 *     [8]  value_offset
 *     [9]  resident_flags
 *     [10..19] = 0
 *   If nonresident:
 *     [7]  lowest_vcn_lo
 *     [8]  lowest_vcn_hi
 *     [9]  highest_vcn_lo
 *     [10] highest_vcn_hi
 *     [11] mapping_pairs_offset
 *     [12] compression_unit
 *     [13] allocated_length_lo
 *     [14] allocated_length_hi
 *     [15] file_size_lo
 *     [16] file_size_hi
 *     [17] valid_data_length_lo
 *     [18] valid_data_length_hi
 *     [19] total_allocated_lo (0 if compression_unit == 0 or rec_len < 0x48)
 */
WASM_EXPORT NTSTATUS ntfs_attr_parse(const BYTE *attr, uint32_t remaining, uint32_t *out_info) {
    if (!ntfs_attr_header_validate(attr, remaining) || out_info == NULL) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    for (uint32_t i = 0U; i < 20U; i++) {
        out_info[i] = 0U;
    }

    uint32_t type_code = read_le32(attr);
    out_info[0] = type_code;
    if (type_code == ATTR_END) {
        return STATUS_NO_MORE_ENTRIES;
    }

    uint32_t rec_len = read_le32(attr + 0x04U);
    BYTE form = attr[0x08U];
    out_info[1] = rec_len;
    out_info[2] = (uint32_t)form;
    out_info[3] = (uint32_t)attr[0x09U];
    out_info[4] = (uint32_t)read_le16(attr + 0x0AU);
    out_info[5] = (uint32_t)read_le16(attr + 0x0CU);
    out_info[6] = (uint32_t)read_le16(attr + 0x0EU);

    if (form == RESIDENT_FORM) {
        out_info[7] = read_le32(attr + 0x10U);
        out_info[8] = (uint32_t)read_le16(attr + 0x14U);
        out_info[9] = (uint32_t)attr[0x16U];
    } else {
        uint64_t lowest_vcn = read_le64(attr + 0x10U);
        uint64_t highest_vcn = read_le64(attr + 0x18U);
        uint16_t mp_off = read_le16(attr + 0x20U);
        BYTE comp_unit = attr[0x22U];
        uint64_t alloc_len = read_le64(attr + 0x28U);
        uint64_t file_size = read_le64(attr + 0x30U);
        uint64_t vdl = read_le64(attr + 0x38U);

        out_info[7]  = (uint32_t)(lowest_vcn & 0xFFFFFFFFULL);
        out_info[8]  = (uint32_t)(lowest_vcn >> 32);
        out_info[9]  = (uint32_t)(highest_vcn & 0xFFFFFFFFULL);
        out_info[10] = (uint32_t)(highest_vcn >> 32);
        out_info[11] = (uint32_t)mp_off;
        out_info[12] = (uint32_t)comp_unit;
        out_info[13] = (uint32_t)(alloc_len & 0xFFFFFFFFULL);
        out_info[14] = (uint32_t)(alloc_len >> 32);
        out_info[15] = (uint32_t)(file_size & 0xFFFFFFFFULL);
        out_info[16] = (uint32_t)(file_size >> 32);
        out_info[17] = (uint32_t)(vdl & 0xFFFFFFFFULL);
        out_info[18] = (uint32_t)(vdl >> 32);
        if (comp_unit != 0U && rec_len >= SIZEOF_FULL_NONRES_ATTR_HEADER) {
            out_info[19] = (uint32_t)(read_le64(attr + 0x40U) & 0xFFFFFFFFULL);
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ntfs_frs_enum_attrs(
    const BYTE *frs,
    uint32_t frs_len,
    uint32_t *out_offsets,
    uint32_t max_entries
) {
    if (!ntfs_frs_validate(frs, frs_len)) {
        return 0U;
    }

    uint32_t pos = (uint32_t)read_le16(frs + 0x14U);
    uint32_t limit = read_le32(frs + 0x1CU);
    uint32_t count = 0U;

    while (pos + 4U <= limit) {
        uint32_t type_code = read_le32(frs + pos);
        if (type_code == ATTR_END) {
            break;
        }
        if (!ntfs_attr_header_validate(frs + pos, limit - pos)) {
            break;
        }
        if (out_offsets != NULL && count < max_entries) {
            out_offsets[count] = pos;
        }
        count++;
        uint32_t rec_len = read_le32(frs + pos + 0x04U);
        if (rec_len == 0U || rec_len > limit - pos) {
            break;
        }
        pos += rec_len;
    }

    return count;
}

static int attr_name_equals(
    const BYTE *attr,
    const uint16_t *name_utf16,
    uint32_t name_chars
) {
    BYTE attr_name_len = attr[0x09U];
    if ((uint32_t)attr_name_len != name_chars) {
        return 0;
    }
    if (name_chars == 0U) {
        return 1;
    }
    if (name_utf16 == NULL) {
        return 0;
    }
    uint16_t name_off = read_le16(attr + 0x0AU);
    for (uint32_t i = 0U; i < name_chars; i++) {
        uint16_t ch = read_le16(attr + name_off + (i * 2U));
        if (ch != name_utf16[i]) {
            return 0;
        }
    }
    return 1;
}

WASM_EXPORT uint32_t ntfs_frs_find_attr(
    const BYTE *frs,
    uint32_t frs_len,
    uint32_t type_code,
    const uint16_t *name_utf16,
    uint32_t name_chars,
    uint32_t start_offset
) {
    if (!ntfs_frs_validate(frs, frs_len)) {
        return 0U;
    }

    uint32_t pos = start_offset;
    if (pos == 0U) {
        pos = (uint32_t)read_le16(frs + 0x14U);
    }
    uint32_t limit = read_le32(frs + 0x1CU);

    while (pos + 4U <= limit) {
        uint32_t cur_type = read_le32(frs + pos);
        if (cur_type == ATTR_END) {
            break;
        }
        if (!ntfs_attr_header_validate(frs + pos, limit - pos)) {
            break;
        }
        if (cur_type == type_code && attr_name_equals(frs + pos, name_utf16, name_chars)) {
            return pos;
        }
        uint32_t rec_len = read_le32(frs + pos + 0x04U);
        if (rec_len == 0U || rec_len > limit - pos) {
            break;
        }
        pos += rec_len;
    }

    return 0U;
}

/* ============================================================================
 * 4. Mapping-Pairs Data-Run Decoder/Encoder & VCN<->LCN (ntfs.h, allocsup.c)
 * ============================================================================ */

static int64_t read_signed_le_bytes(const BYTE *p, uint32_t nbytes) {
    uint64_t raw = 0ULL;
    for (uint32_t i = 0U; i < nbytes; i++) {
        raw |= ((uint64_t)p[i] << (i * 8U));
    }
    if (nbytes > 0U && nbytes < 8U && (p[nbytes - 1U] & 0x80U) != 0U) {
        raw |= (~0ULL << (nbytes * 8U));
    }
    return (int64_t)raw;
}

static uint32_t signed_byte_width(int64_t val) {
    if (val >= 0) {
        uint64_t u = (uint64_t)val;
        uint32_t width = 1U;
        while (width < 8U) {
            uint64_t max_pos = (1ULL << ((width * 8U) - 1U)) - 1ULL;
            if (u <= max_pos) {
                return width;
            }
            width++;
        }
        return 8U;
    } else {
        uint32_t width = 1U;
        while (width < 8U) {
            int64_t min_neg = -(1LL << ((width * 8U) - 1U));
            if (val >= min_neg) {
                return width;
            }
            width++;
        }
        return 8U;
    }
}

/*
 * Decodes an NTFS mapping-pairs byte stream into static pool g_runs[].
 * Mirrors base/fs/ntfs/allocsup.c lines 442-515.
 */
WASM_EXPORT NTSTATUS ntfs_decode_mapping_pairs(
    const BYTE *mp,
    uint32_t mp_len,
    LONGLONG lowest_vcn,
    uint32_t *out_run_count
) {
    if (mp == NULL || mp_len == 0U || lowest_vcn < 0) {
        return STATUS_INVALID_PARAMETER;
    }

    g_run_count = 0U;
    LONGLONG current_vcn = lowest_vcn;
    LONGLONG current_lcn = 0;
    uint32_t pos = 0U;

    while (pos < mp_len) {
        BYTE hdr = mp[pos++];
        if (hdr == 0U) {
            if (out_run_count != NULL) {
                *out_run_count = g_run_count;
            }
            return STATUS_SUCCESS;
        }

        uint32_t vcn_bytes = (uint32_t)(hdr & 0x0FU);
        uint32_t lcn_bytes = (uint32_t)(hdr >> 4);

        if (vcn_bytes == 0U || vcn_bytes > 8U || lcn_bytes > 8U) {
            return STATUS_FILE_CORRUPT_ERROR;
        }
        if ((vcn_bytes + lcn_bytes) > (mp_len - pos)) {
            return STATUS_FILE_CORRUPT_ERROR;
        }
        if (current_vcn < 0) {
            return STATUS_FILE_CORRUPT_ERROR;
        }

        /* VCN run length must be positive (top bit clear) */
        if ((mp[pos + vcn_bytes - 1U] & 0x80U) != 0U) {
            return STATUS_FILE_CORRUPT_ERROR;
        }

        LONGLONG run_len = read_signed_le_bytes(mp + pos, vcn_bytes);
        pos += vcn_bytes;
        if (run_len <= 0) {
            return STATUS_FILE_CORRUPT_ERROR;
        }

        LONGLONG run_lcn = UNUSED_LCN;
        if (lcn_bytes != 0U) {
            LONGLONG lcn_delta = read_signed_le_bytes(mp + pos, lcn_bytes);
            pos += lcn_bytes;
            current_lcn += lcn_delta;
            if (current_lcn < 0) {
                return STATUS_FILE_CORRUPT_ERROR;
            }
            run_lcn = current_lcn;
        }

        if (g_run_count >= NTFS_MAX_DATA_RUNS) {
            return STATUS_INSUFFICIENT_RESOURCES;
        }

        g_runs[g_run_count].vcn = current_vcn;
        g_runs[g_run_count].lcn = run_lcn;
        g_runs[g_run_count].count = run_len;
        g_run_count++;

        current_vcn += run_len;
    }

    /* Missing terminating 0x00 byte */
    return STATUS_FILE_CORRUPT_ERROR;
}

WASM_EXPORT NTSTATUS ntfs_decode_attr_data_runs(
    const BYTE *attr,
    uint32_t attr_len,
    uint32_t *out_run_count
) {
    if (!ntfs_attr_header_validate(attr, attr_len)) {
        return STATUS_FILE_CORRUPT_ERROR;
    }
    if (read_le32(attr) == ATTR_END || attr[0x08U] != NONRESIDENT_FORM) {
        return STATUS_INVALID_PARAMETER;
    }
    uint32_t rec_len = read_le32(attr + 0x04U);
    LONGLONG lowest_vcn = (LONGLONG)read_le64(attr + 0x10U);
    uint16_t mp_off = read_le16(attr + 0x20U);
    if ((uint32_t)mp_off >= rec_len) {
        return STATUS_FILE_CORRUPT_ERROR;
    }
    return ntfs_decode_mapping_pairs(attr + mp_off, rec_len - (uint32_t)mp_off, lowest_vcn, out_run_count);
}

WASM_EXPORT uint32_t ntfs_get_run_count(void) {
    return g_run_count;
}

WASM_EXPORT LONGLONG ntfs_get_run_vcn(uint32_t idx) {
    if (idx >= g_run_count) {
        return -1;
    }
    return g_runs[idx].vcn;
}

WASM_EXPORT LONGLONG ntfs_get_run_lcn(uint32_t idx) {
    if (idx >= g_run_count) {
        return UNUSED_LCN;
    }
    return g_runs[idx].lcn;
}

WASM_EXPORT LONGLONG ntfs_get_run_len(uint32_t idx) {
    if (idx >= g_run_count) {
        return 0;
    }
    return g_runs[idx].count;
}

/*
 * Translates VCN to LCN using decoded runs in g_runs[].
 * Returns:
 *   >= 0 : mapped LCN
 *   -1   : sparse (unallocated hole)
 *   -2   : VCN not present in decoded runs
 */
WASM_EXPORT LONGLONG ntfs_vcn_to_lcn(LONGLONG vcn) {
    if (vcn < 0) {
        return -2;
    }
    for (uint32_t i = 0U; i < g_run_count; i++) {
        LONGLONG start = g_runs[i].vcn;
        LONGLONG end = start + g_runs[i].count;
        if (vcn >= start && vcn < end) {
            if (g_runs[i].lcn == UNUSED_LCN) {
                return -1;
            }
            return g_runs[i].lcn + (vcn - start);
        }
    }
    return -2;
}

/*
 * Reverse lookup: translates LCN to VCN using decoded runs in g_runs[].
 * Returns >= 0 on match, or -1 if not mapped.
 */
WASM_EXPORT LONGLONG ntfs_lcn_to_vcn(LONGLONG lcn) {
    if (lcn < 0) {
        return -1;
    }
    for (uint32_t i = 0U; i < g_run_count; i++) {
        if (g_runs[i].lcn == UNUSED_LCN) {
            continue;
        }
        LONGLONG start = g_runs[i].lcn;
        LONGLONG end = start + g_runs[i].count;
        if (lcn >= start && lcn < end) {
            return g_runs[i].vcn + (lcn - start);
        }
    }
    return -1;
}

/*
 * Mirrors base/fs/ntfs/allocsup.c line 3669.
 * Scans a mapping-pairs array and returns HighestVcn covered (or lowest_vcn - 1 if empty).
 */
WASM_EXPORT LONGLONG ntfs_mapping_pairs_highest_vcn(
    const BYTE *mp,
    uint32_t mp_len,
    LONGLONG lowest_vcn
) {
    if (mp == NULL || mp_len == 0U || lowest_vcn < 0) {
        return -1;
    }
    LONGLONG next_vcn = lowest_vcn;
    uint32_t pos = 0U;

    while (pos < mp_len) {
        BYTE hdr = mp[pos++];
        if (hdr == 0U) {
            return next_vcn - 1;
        }
        uint32_t vcn_bytes = (uint32_t)(hdr & 0x0FU);
        uint32_t lcn_bytes = (uint32_t)(hdr >> 4);
        if (vcn_bytes == 0U || vcn_bytes > 8U || lcn_bytes > 8U ||
            (vcn_bytes + lcn_bytes) > (mp_len - pos)) {
            return -1;
        }
        if ((mp[pos + vcn_bytes - 1U] & 0x80U) != 0U) {
            return -1;
        }
        LONGLONG run_len = read_signed_le_bytes(mp + pos, vcn_bytes);
        if (run_len <= 0) {
            return -1;
        }
        next_vcn += run_len;
        pos += vcn_bytes + lcn_bytes;
    }
    return -1;
}

/*
 * Encodes an array of { lcn, count } pairs (2 int64_t per run, lcn == -1 for sparse)
 * into an NTFS mapping-pairs byte stream. Mirrors allocsup.c:NtfsBuildMappingPairs.
 * Returns total bytes written (including trailing 0x00), or 0 on error.
 */
WASM_EXPORT uint32_t ntfs_encode_mapping_pairs(
    const LONGLONG *runs_lcn_count,
    uint32_t run_count,
    BYTE *out_mp,
    uint32_t out_cap
) {
    if (out_mp == NULL || out_cap == 0U) {
        return 0U;
    }
    if (run_count > 0U && runs_lcn_count == NULL) {
        return 0U;
    }

    uint32_t pos = 0U;
    LONGLONG current_lcn = 0;

    for (uint32_t i = 0U; i < run_count; i++) {
        LONGLONG run_lcn = runs_lcn_count[i * 2U];
        LONGLONG run_len = runs_lcn_count[i * 2U + 1U];
        if (run_len <= 0 || run_lcn < UNUSED_LCN) {
            return 0U;
        }

        uint32_t size_v = signed_byte_width(run_len);
        uint32_t size_l = 0U;
        LONGLONG delta_l = 0;

        if (run_lcn != UNUSED_LCN) {
            delta_l = run_lcn - current_lcn;
            size_l = signed_byte_width(delta_l);
            current_lcn = run_lcn;
        }

        /* Need header + size_v + size_l + at least 1 byte for terminator */
        if (pos + 1U + size_v + size_l + 1U > out_cap) {
            return 0U;
        }

        out_mp[pos++] = (BYTE)(size_v | (size_l << 4));

        uint64_t uv = (uint64_t)run_len;
        for (uint32_t b = 0U; b < size_v; b++) {
            out_mp[pos++] = (BYTE)(uv & 0xFFULL);
            uv >>= 8U;
        }

        uint64_t ul = (uint64_t)delta_l;
        for (uint32_t b = 0U; b < size_l; b++) {
            out_mp[pos++] = (BYTE)(ul & 0xFFULL);
            ul >>= 8U;
        }
    }

    if (pos + 1U > out_cap) {
        return 0U;
    }
    out_mp[pos++] = 0U;
    return pos;
}

/* ============================================================================
 * 5. File Name Collation, Validation & Namespace Rules (namesup.c, colatsup.c)
 * ============================================================================ */

WASM_EXPORT BYTE ntfs_is_unicode_char_wild(uint16_t ch) {
    return (ch == '*' || ch == '?' || ch == '<' || ch == '>' || ch == '"') ? TRUE : FALSE;
}

WASM_EXPORT BYTE ntfs_is_ansi_char_legal_ntfs(BYTE ch, BYTE wild_ok) {
    if (ch < 0x20U || ch == '/' || ch == ':' || ch == '\\' || ch == '|') {
        return FALSE;
    }
    if (!wild_ok && (ch == '"' || ch == '*' || ch == '<' || ch == '>' || ch == '?')) {
        return FALSE;
    }
    return TRUE;
}

static uint16_t upcase_char_internal(uint16_t ch) {
    if (g_upcase_size == 0U) {
        init_default_upcase_internal();
    }
    if ((uint32_t)ch < g_upcase_size) {
        return g_upcase[ch];
    }
    return ch;
}

WASM_EXPORT uint16_t ntfs_upcase_char(uint16_t ch) {
    return upcase_char_internal(ch);
}

WASM_EXPORT void ntfs_upcase_name(uint16_t *name, uint32_t char_count) {
    if (name == NULL) {
        return;
    }
    for (uint32_t i = 0U; i < char_count; i++) {
        name[i] = upcase_char_internal(name[i]);
    }
}

WASM_EXPORT BYTE ntfs_name_contains_wildcards(const uint16_t *name, uint32_t char_count) {
    if (name == NULL) {
        return FALSE;
    }
    for (uint32_t i = 0U; i < char_count; i++) {
        if (ntfs_is_unicode_char_wild(name[i])) {
            return TRUE;
        }
    }
    return FALSE;
}

/*
 * Mirrors base/fs/ntfs/namesup.c:NtfsCollateNames.
 */
WASM_EXPORT int32_t ntfs_collate_names(
    const uint16_t *expr,
    uint32_t expr_chars,
    const uint16_t *name,
    uint32_t name_chars,
    int32_t wild_is,
    BYTE ignore_case
) {
    uint32_t len = (expr_chars < name_chars) ? expr_chars : name_chars;

    for (uint32_t i = 0U; i < len; i++) {
        uint16_t ec = expr[i];
        uint16_t nc = name[i];

        if (ignore_case) {
            ec = upcase_char_internal(ec);
            nc = upcase_char_internal(nc);
        }

        if (ntfs_is_unicode_char_wild(ec)) {
            return wild_is;
        }
        if (ec < nc) {
            return CMP_LESS_THAN;
        }
        if (ec > nc) {
            return CMP_GREATER_THAN;
        }
    }

    if (expr_chars < name_chars) {
        return CMP_LESS_THAN;
    }
    if (expr_chars > name_chars) {
        if (ntfs_is_unicode_char_wild(expr[len])) {
            return wild_is;
        }
        return CMP_GREATER_THAN;
    }
    return CMP_EQUAL_TO;
}

/*
 * Mirrors base/fs/ntfs/namesup.c:NtfsIsFileNameValid.
 */
WASM_EXPORT BYTE ntfs_is_file_name_valid(
    const uint16_t *name,
    uint32_t name_chars,
    BYTE wild_ok
) {
    if (name == NULL || name_chars == 0U || name_chars > NTFS_MAX_FILE_NAME_LENGTH) {
        return FALSE;
    }

    BYTE all_dots = TRUE;
    for (uint32_t i = 0U; i < name_chars; i++) {
        uint16_t ch = name[i];
        if ((ch <= 0xFFU && !ntfs_is_ansi_char_legal_ntfs((BYTE)ch, wild_ok)) ||
            ch == ':' || ch == '\\') {
            return FALSE;
        }
        if (ch != '.') {
            all_dots = FALSE;
        }
    }

    if (all_dots && (name_chars == 1U || name_chars == 2U)) {
        return FALSE;
    }
    return TRUE;
}

/*
 * Mirrors base/fs/ntfs/namesup.c:NtfsIsFatNameValid (8.3 check).
 */
WASM_EXPORT BYTE ntfs_is_fat_name_valid(
    const uint16_t *name,
    uint32_t name_chars,
    BYTE wild_ok
) {
    if (name == NULL || name_chars == 0U || name_chars > NTFS_MAX_CHARS_8_DOT_3) {
        return FALSE;
    }

    int32_t dot_pos = -1;
    for (uint32_t i = 0U; i < name_chars; i++) {
        uint16_t wc = name[i];
        if (wc <= 0x0020U || wc >= 0x007FU || wc == '|') {
            return FALSE;
        }
        if (wc == '+' || wc == ',' || wc == ';' || wc == '=' || wc == '[' || wc == ']' ||
            wc == '/' || wc == '\\' || wc == ':') {
            return FALSE;
        }
        if (!wild_ok && (wc == '"' || wc == '*' || wc == '<' || wc == '>' || wc == '?')) {
            return FALSE;
        }
        if (wc == '.') {
            if (dot_pos >= 0) {
                return FALSE;
            }
            dot_pos = (int32_t)i;
        }
    }

    if (dot_pos == 0 || (dot_pos >= 0 && (uint32_t)dot_pos == name_chars - 1U)) {
        return FALSE;
    }

    uint32_t base_len = (dot_pos >= 0) ? (uint32_t)dot_pos : name_chars;
    uint32_t ext_len = (dot_pos >= 0) ? (name_chars - (uint32_t)dot_pos - 1U) : 0U;

    if (base_len == 0U || base_len > 8U || ext_len > 3U) {
        return FALSE;
    }
    return TRUE;
}

/*
 * Namespace matching rule from ntfs.h:
 *   FILE_NAME_POSIX (0x00), FILE_NAME_NTFS (0x01), FILE_NAME_DOS (0x02).
 *   If filter_flags has FILE_NAME_IGNORE_DOS_ONLY (0x80), entries whose flags
 *   equal FILE_NAME_DOS (only DOS bit set) are skipped.
 */
WASM_EXPORT BYTE ntfs_file_name_namespace_matches(BYTE entry_flags, BYTE filter_flags) {
    if ((filter_flags & FILE_NAME_IGNORE_DOS_ONLY) != 0U) {
        if ((entry_flags & (FILE_NAME_NTFS | FILE_NAME_DOS)) == FILE_NAME_DOS) {
            return FALSE;
        }
    }
    return TRUE;
}

/*
 * Unpacks FILE_NAME attribute body into out_info[8]:
 *   [0] parent_segment_lo
 *   [1] parent_segment_hi (16-bit)
 *   [2] parent_sequence
 *   [3] file_attributes
 *   [4] file_size_lo
 *   [5] file_size_hi
 *   [6] file_name_length (chars)
 *   [7] flags (FILE_NAME_POSIX / NTFS / DOS)
 */
WASM_EXPORT NTSTATUS ntfs_file_name_parse(const BYTE *fn_attr, uint32_t fn_len, uint32_t *out_info) {
    if (fn_attr == NULL || fn_len < 0x42U || out_info == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    BYTE name_len = fn_attr[0x40U];
    if (0x42U + ((uint32_t)name_len * 2U) > fn_len) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    uint64_t parent = read_le64(fn_attr);
    uint64_t file_size = read_le64(fn_attr + 0x30U);

    out_info[0] = (uint32_t)(parent & 0xFFFFFFFFULL);
    out_info[1] = (uint32_t)((parent >> 32) & 0xFFFFULL);
    out_info[2] = (uint32_t)((parent >> 48) & 0xFFFFULL);
    out_info[3] = read_le32(fn_attr + 0x38U);
    out_info[4] = (uint32_t)(file_size & 0xFFFFFFFFULL);
    out_info[5] = (uint32_t)(file_size >> 32);
    out_info[6] = (uint32_t)name_len;
    out_info[7] = (uint32_t)fn_attr[0x41U];
    return STATUS_SUCCESS;
}

/*
 * Mirrors base/fs/ntfs/colatsup.c:NtfsFileCompareValues.
 * Compares two FILE_NAME attribute bodies. Uses the embedded UTF-16LE names.
 */
WASM_EXPORT int32_t ntfs_compare_file_name_attrs(
    const BYTE *fn_expr,
    uint32_t len_expr,
    const BYTE *fn_index,
    uint32_t len_index,
    int32_t wild_is,
    BYTE ignore_case
) {
    if (fn_expr == NULL || fn_index == NULL || len_expr < 0x42U || len_index < 0x42U) {
        return CMP_LESS_THAN;
    }

    BYTE expr_chars = fn_expr[0x40U];
    BYTE index_chars = fn_index[0x40U];

    if (0x42U + ((uint32_t)expr_chars * 2U) > len_expr ||
        0x42U + ((uint32_t)index_chars * 2U) > len_index) {
        return CMP_LESS_THAN;
    }

    const BYTE *expr_name = fn_expr + 0x42U;
    const BYTE *index_name = fn_index + 0x42U;
    uint32_t n = (expr_chars < index_chars) ? (uint32_t)expr_chars : (uint32_t)index_chars;

    for (uint32_t i = 0U; i < n; i++) {
        uint16_t ec = read_le16(expr_name + (i * 2U));
        uint16_t nc = read_le16(index_name + (i * 2U));

        if (ignore_case) {
            ec = upcase_char_internal(ec);
            nc = upcase_char_internal(nc);
        }

        if (ntfs_is_unicode_char_wild(ec)) {
            return wild_is;
        }
        if (ec < nc) {
            return CMP_LESS_THAN;
        }
        if (ec > nc) {
            return CMP_GREATER_THAN;
        }
    }

    if (expr_chars < index_chars) {
        return CMP_LESS_THAN;
    }
    if (expr_chars > index_chars) {
        uint16_t tail = read_le16(expr_name + (n * 2U));
        if (ntfs_is_unicode_char_wild(tail)) {
            return wild_is;
        }
        return CMP_GREATER_THAN;
    }
    return CMP_EQUAL_TO;
}
