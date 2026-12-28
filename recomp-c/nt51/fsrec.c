/*
 * NT 5.1 (Windows XP SP1) File System Recognizer (fsrec.sys)
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fsrec/fs_rec.h:   FILE_SYSTEM_TYPE (CdfsFileSystem=1, FatFileSystem=2,
 *                            HpfsFileSystem=3, NtfsFileSystem=4, UdfsFileSystem=5),
 *                            FSREC_POOL_TAG ('crsF'), FSREC_DEBUG_LEVEL_*
 *   - base/fsrec/fs_rec.c:   FsRecFsControl, FsRecGetDeviceSectorSize,
 *                            FsRecGetDeviceSectors, FsRecReadBlock
 *   - base/fsrec/ntfs_rec.h: PACKED_BIOS_PARAMETER_BLOCK, PACKED_BOOT_SECTOR
 *                            (0x200 bytes), additive Checksum over bytes 0..0x4F
 *   - base/fsrec/ntfs_rec.c: NtfsRecFsControl, IsNtfsVolume
 *   - base/fsrec/fat_rec.h:  PACKED_BIOS_PARAMETER_BLOCK, PACKED_BOOT_SECTOR,
 *                            BIOS_PARAMETER_BLOCK
 *   - base/fsrec/fat_rec.c:  FatRecFsControl, IsFatVolume, UnpackBiosParameterBlock
 *   - base/fsrec/cdfs_rec.c: CdfsRecFsControl
 *   - base/fsrec/udfs_rec.h: VRA_BOUNDARY_LOCATION (32768), VSD_GENERIC,
 *                            VSD_LENGTH_IDENT (5), VSD_IDENT_*, SectorAlignN
 *   - base/fsrec/udfs_rec.c: UdfsRecFsControl, IsUdfsVolume, UdfsFindInParseTable,
 *                            VsdIdentParseTable
 *   - public/sdk/inc/ntstatus.h:
 *                            STATUS_SUCCESS (0x00000000),
 *                            STATUS_INVALID_DEVICE_REQUEST (0xC0000010),
 *                            STATUS_UNRECOGNIZED_VOLUME (0xC000014F),
 *                            STATUS_FS_DRIVER_REQUIRED (0xC000019C)
 *
 * Zero imports, static scratch buffer, no stubs, plain ASCII only.
 * All exported parameters use uint8_t/uint32_t to avoid wasm32 signext issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                0x00000000U
#define STATUS_INVALID_DEVICE_REQUEST 0xC0000010U
#define STATUS_UNRECOGNIZED_VOLUME    0xC000014FU
#define STATUS_FS_DRIVER_REQUIRED     0xC000019CU

/* ---- IRP minor functions (public/ddk/inc/ntddk.h) ---- */

#define IRP_MN_MOUNT_VOLUME           0x01U
#define IRP_MN_LOAD_FILE_SYSTEM       0x04U

/* ---- NT 5.1 constants (base/fsrec/) ---- */

#define FSREC_PAGE_SIZE               4096U
#define FSREC_SECTOR_SIZE_DEFAULT     512U
#define FSREC_CDFS_SECTOR_SIZE        2048U

/* base/fsrec/fs_rec.h */
#define FSREC_POOL_TAG                0x46737263U /* 'crsF' little-endian */
#define FSREC_DEBUG_LEVEL_FSREC       0x00000001U
#define FSREC_DEBUG_LEVEL_NTFS        0x00000002U
#define FSREC_DEBUG_LEVEL_CDFS        0x00000004U
#define FSREC_DEBUG_LEVEL_UDFS        0x00000008U
#define FSREC_DEBUG_LEVEL_FAT         0x00000010U

/* NT 5.1 FILE_SYSTEM_TYPE (base/fsrec/fs_rec.h) */
#define NT_FS_CDFS                    1U
#define NT_FS_FAT                     2U
#define NT_FS_HPFS                    3U
#define NT_FS_NTFS                    4U
#define NT_FS_UDFS                    5U

/* Unified FS_TYPE enum returned by fsrec_identify_volume() */
#define FS_TYPE_UNKNOWN               0U
#define FS_TYPE_FAT12                 1U
#define FS_TYPE_FAT16                 2U
#define FS_TYPE_FAT32                 3U
#define FS_TYPE_NTFS                  4U
#define FS_TYPE_CDFS                  5U
#define FS_TYPE_UDFS                  6U

/* base/fsrec/ntfs_rec.h */
#define NTFS_BOOT_SECTOR_SIZE         0x200U
#define NTFS_CHECKSUM_OFFSET          0x50U

/* base/fsrec/fat_rec.c & FastFAT cluster thresholds */
#define FAT_BOOT_SECTOR_MIN_SIZE      0x200U
#define FAT12_MAX_CLUSTERS            4085U
#define FAT16_MAX_CLUSTERS            65525U

/* ISO-9660 / CDFS descriptor constants */
#define CDFS_PVD_OFFSET               32768U /* sector 16 * 2048 */
#define CDFS_VD_TYPE_BOOT             0U
#define CDFS_VD_TYPE_PRIMARY          1U
#define CDFS_VD_TYPE_SUPPLEMENTARY    2U
#define CDFS_VD_TYPE_TERMINATOR       255U
#define CDFS_VD_VERSION               1U

/* base/fsrec/udfs_rec.h */
#define VRA_BOUNDARY_LOCATION         32768U /* (32767 + 1) */
#define VSD_LENGTH_IDENT              5U
#define VSD_GENERIC_SIZE              2048U

/* ECMA-167 3/10.2 Anchor Volume Descriptor Pointer */
#define UDFS_TAG_AVDP                 2U
#define UDFS_AVDP_SECTOR_PRIMARY      256U

/* base/fsrec/udfs_rec.h: VSD_IDENT */
#define VSD_IDENT_BAD                 0U
#define VSD_IDENT_BEA01               1U
#define VSD_IDENT_TEA01               2U
#define VSD_IDENT_CDROM               3U
#define VSD_IDENT_CD001               4U
#define VSD_IDENT_CDW01               5U
#define VSD_IDENT_CDW02               6U
#define VSD_IDENT_NSR01               7U
#define VSD_IDENT_NSR02               8U
#define VSD_IDENT_BOOT2               9U
#define VSD_IDENT_NSR03               10U

/* Static scratch buffer in .bss (keeps stack well below 64 KiB wasm32 limit) */
#define FSREC_BUFFER_SIZE             (128U * 1024U)
static uint8_t g_fsrec_buf[FSREC_BUFFER_SIZE];

/* ---- Freestanding byte/endian helpers (no libc imports) ---- */

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint32_t bytes_equal(const uint8_t *a, const char *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (a[i] != (uint8_t)b[i]) {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t is_pow2_u32(uint32_t v) {
    return (v != 0U) && ((v & (v - 1U)) == 0U);
}

static uint32_t log2_pow2_u32(uint32_t v) {
    uint32_t s = 0U;
    while (v > 1U) {
        v >>= 1;
        s++;
    }
    return s;
}

/* base/fsrec/udfs_rec.h: SectorAlignN(SECTORSIZE, L) */
static uint32_t sector_align_n(uint32_t sector_size, uint32_t offset) {
    uint32_t mask = sector_size - 1U;
    return (offset + mask) & ~mask;
}

/* Compare two 64-bit unsigned values given as (lo, hi): returns 1 if a > b. */
static uint32_t u64_gt(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return a_hi > b_hi ? 1U : 0U;
    }
    return a_lo > b_lo ? 1U : 0U;
}

/*
 * Shift a 64-bit unsigned value (lo, hi) left by `shift` bits (0..7).
 * Returns 1 on overflow, 0 otherwise. Avoids 64-bit multiply (__multi3).
 */
static uint32_t u64_shl_checked(uint32_t lo, uint32_t hi, uint32_t shift,
                                uint32_t *out_lo, uint32_t *out_hi) {
    if (shift == 0U) {
        *out_lo = lo;
        *out_hi = hi;
        return 0U;
    }
    if ((hi >> (32U - shift)) != 0U) {
        return 1U;
    }
    *out_hi = (hi << shift) | (lo >> (32U - shift));
    *out_lo = lo << shift;
    return 0U;
}

/* Validate power-of-2 cluster size encoding from base/fsrec/ntfs_rec.c. */
static uint32_t is_valid_ntfs_cluster_encoding(uint8_t raw) {
    int32_t signed_val = (int32_t)(int8_t)raw;
    if (signed_val >= -31 && signed_val <= -9) {
        return 1U;
    }
    if (raw == 0x01U || raw == 0x02U || raw == 0x04U || raw == 0x08U ||
        raw == 0x10U || raw == 0x20U || raw == 0x40U) {
        return 1U;
    }
    return 0U;
}

static uint32_t is_valid_sectors_per_cluster(uint8_t spc) {
    return (spc == 0x01U || spc == 0x02U || spc == 0x04U || spc == 0x08U ||
            spc == 0x10U || spc == 0x20U || spc == 0x40U || spc == 0x80U) ? 1U : 0U;
}

/*
 * Check FAT media descriptor byte (base/fsrec/fat_rec.c lines 277-287).
 * Includes FMR media bytes (0x00, 0x01, 0xFA) alongside standard 0xF0, 0xF8..0xFF.
 */
static uint32_t is_valid_fat_media(uint8_t media) {
    return (media == 0x00U || media == 0x01U || media == 0xF0U ||
            media >= 0xF8U) ? 1U : 0U;
}

/* ---- Buffer accessors for host/WASM callers ---- */

WASM_EXPORT uint32_t fsrec_get_buffer(void) {
    return (uint32_t)(uintptr_t)g_fsrec_buf;
}

WASM_EXPORT uint32_t fsrec_get_buffer_size(void) {
    return FSREC_BUFFER_SIZE;
}

WASM_EXPORT void fsrec_zero_buffer(uint32_t len) {
    uint32_t i;
    if (len > FSREC_BUFFER_SIZE) {
        len = FSREC_BUFFER_SIZE;
    }
    for (i = 0; i < len; i++) {
        g_fsrec_buf[i] = 0U;
    }
}

/* ---- NTFS Recognizer (base/fsrec/ntfs_rec.h, ntfs_rec.c) ---- */

/*
 * Additive checksum over little-endian ULONGs preceding offset 0x50.
 * Documented in base/fsrec/ntfs_rec.h PACKED_BOOT_SECTOR comment:
 * "simple additive checksum of all of the ULONGs which precede the Checksum ULONG."
 */
WASM_EXPORT uint32_t fsrec_ntfs_checksum(uint32_t buf_ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t sum = 0U;
    uint32_t off;
    if (buf == 0 || len < NTFS_CHECKSUM_OFFSET) {
        return 0U;
    }
    for (off = 0U; off < NTFS_CHECKSUM_OFFSET; off += 4U) {
        sum += read_le32(buf + off);
    }
    return sum;
}

/*
 * Port of IsNtfsVolume() from base/fsrec/ntfs_rec.c with optional
 * checksum verification over bytes 0..0x4F against offset 0x50.
 */
WASM_EXPORT uint32_t fsrec_is_ntfs_volume_ex(
    uint32_t buf_ptr,
    uint32_t len,
    uint32_t bytes_per_sector,
    uint32_t num_sectors_lo,
    uint32_t num_sectors_hi,
    uint32_t verify_checksum) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t bpb_bps;
    uint8_t spc;
    uint32_t spc_shift;
    uint32_t total_lo, total_hi;
    uint32_t mft_lo, mft_hi;
    uint32_t mft2_lo, mft2_hi;
    uint32_t mft_sec_lo, mft_sec_hi;
    uint32_t mft2_sec_lo, mft2_sec_hi;
    uint8_t c_per_frs;
    uint8_t c_per_idx;
    uint32_t stored_checksum;
    uint32_t computed_checksum;

    if (buf == 0 || len < NTFS_BOOT_SECTOR_SIZE) {
        return 0U;
    }

    /* PACKED_BOOT_SECTOR.Oem at offset 0x03 must be "NTFS    ". */
    if (!bytes_equal(buf + 0x03U, "NTFS    ", 8U)) {
        return 0U;
    }

    /* Verify additive sector checksum over bytes 0..0x4F when requested. */
    if (verify_checksum != 0U) {
        stored_checksum = read_le32(buf + NTFS_CHECKSUM_OFFSET);
        computed_checksum = fsrec_ntfs_checksum(buf_ptr, len);
        if (stored_checksum != computed_checksum) {
            return 0U;
        }
    }

    /*
     * BytesPerSector (offset 0x0B..0x0C): low byte must be 0, value must be
     * power-of-2 in 512..4096 (<= PAGE_SIZE), and match device sector size
     * when caller supplies one.
     */
    if (buf[0x0BU] != 0U) {
        return 0U;
    }
    bpb_bps = ((uint32_t)buf[0x0CU]) << 8;
    if (bpb_bps < 512U || bpb_bps > FSREC_PAGE_SIZE || !is_pow2_u32(bpb_bps)) {
        return 0U;
    }
    if (bytes_per_sector != 0U && bpb_bps != bytes_per_sector) {
        return 0U;
    }

    /* SectorsPerCluster (offset 0x0D) must be a power of 2 in 0x01..0x80. */
    spc = buf[0x0DU];
    if (!is_valid_sectors_per_cluster(spc)) {
        return 0U;
    }

    /*
     * Fields that must be zero on NTFS (nonzero on FAT/HPFS):
     *   ReservedSectors (0x0E..0x0F), Fats (0x10), RootEntries (0x11..0x12),
     *   Sectors (0x13..0x14), SectorsPerFat (0x16..0x17), LargeSectors (0x20..0x23).
     */
    if (buf[0x0EU] != 0U || buf[0x0FU] != 0U ||
        buf[0x10U] != 0U ||
        buf[0x11U] != 0U || buf[0x12U] != 0U ||
        buf[0x13U] != 0U || buf[0x14U] != 0U ||
        buf[0x16U] != 0U || buf[0x17U] != 0U ||
        buf[0x20U] != 0U || buf[0x21U] != 0U || buf[0x22U] != 0U || buf[0x23U] != 0U) {
        return 0U;
    }

    /* NumberSectors (0x28), MftStartLcn (0x30), Mft2StartLcn (0x38). */
    total_lo = read_le32(buf + 0x28U);
    total_hi = read_le32(buf + 0x2CU);
    mft_lo = read_le32(buf + 0x30U);
    mft_hi = read_le32(buf + 0x34U);
    mft2_lo = read_le32(buf + 0x38U);
    mft2_hi = read_le32(buf + 0x3CU);

    if (total_lo == 0U && total_hi == 0U) {
        return 0U;
    }

    /* If caller did not pass partition sector count, use BPB NumberSectors. */
    if (num_sectors_lo == 0U && num_sectors_hi == 0U) {
        num_sectors_lo = total_lo;
        num_sectors_hi = total_hi;
    } else if (u64_gt(total_lo, total_hi, num_sectors_lo, num_sectors_hi)) {
        return 0U;
    }

    /* Check MftStartLcn and Mft2StartLcn bounds in sectors without __multi3. */
    spc_shift = log2_pow2_u32((uint32_t)spc);
    if (u64_shl_checked(mft_lo, mft_hi, spc_shift, &mft_sec_lo, &mft_sec_hi) ||
        u64_gt(mft_sec_lo, mft_sec_hi, num_sectors_lo, num_sectors_hi)) {
        return 0U;
    }
    if (u64_shl_checked(mft2_lo, mft2_hi, spc_shift, &mft2_sec_lo, &mft2_sec_hi) ||
        u64_gt(mft2_sec_lo, mft2_sec_hi, num_sectors_lo, num_sectors_hi)) {
        return 0U;
    }

    /* ClustersPerFileRecordSegment (0x40) & DefaultClustersPerIndexAllocationBuffer (0x44). */
    c_per_frs = buf[0x40U];
    c_per_idx = buf[0x44U];
    if (!is_valid_ntfs_cluster_encoding(c_per_frs) ||
        !is_valid_ntfs_cluster_encoding(c_per_idx)) {
        return 0U;
    }

    return 1U;
}

WASM_EXPORT uint32_t fsrec_is_ntfs_volume(
    uint32_t buf_ptr,
    uint32_t len,
    uint32_t bytes_per_sector,
    uint32_t num_sectors_lo,
    uint32_t num_sectors_hi) {
    return fsrec_is_ntfs_volume_ex(
        buf_ptr, len, bytes_per_sector, num_sectors_lo, num_sectors_hi, 1U);
}

WASM_EXPORT uint32_t fsrec_ntfs_rec_fs_control(
    uint32_t minor_function,
    uint32_t buf_ptr,
    uint32_t len,
    uint32_t bytes_per_sector,
    uint32_t num_sectors_lo,
    uint32_t num_sectors_hi) {
    if (minor_function == IRP_MN_LOAD_FILE_SYSTEM) {
        return STATUS_SUCCESS;
    }
    if (minor_function != IRP_MN_MOUNT_VOLUME) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    return fsrec_is_ntfs_volume(buf_ptr, len, bytes_per_sector,
                                num_sectors_lo, num_sectors_hi)
        ? STATUS_FS_DRIVER_REQUIRED
        : STATUS_UNRECOGNIZED_VOLUME;
}

/* ---- FAT12/FAT16/FAT32 Recognizer (base/fsrec/fat_rec.h, fat_rec.c) ---- */

/*
 * Port of IsFatVolume() from base/fsrec/fat_rec.c.
 * Returns 1 if the buffer contains a valid FAT12/16/32 boot sector, else 0.
 */
WASM_EXPORT uint32_t fsrec_is_fat_volume(uint32_t buf_ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint8_t jump0;
    uint32_t bytes_per_sector;
    uint8_t spc;
    uint32_t reserved_sectors;
    uint8_t fats;
    uint32_t root_entries;
    uint32_t sectors;
    uint8_t media;
    uint32_t sectors_per_fat;
    uint32_t large_sectors;
    uint32_t fat_size32;

    if (buf == 0 || len < FAT_BOOT_SECTOR_MIN_SIZE) {
        return 0U;
    }

    /* Jump opcode: 0x49 (FMR 'IPL1'), 0xE9 (near jmp), 0xEB (short jmp .. 0x90). */
    jump0 = buf[0];
    if (jump0 != 0x49U && jump0 != 0xE9U && jump0 != 0xEBU) {
        return 0U;
    }
    if (jump0 == 0xEBU && buf[2] != 0x90U) {
        return 0U;
    }

    /* Unpack PACKED_BIOS_PARAMETER_BLOCK at offset 0x0B. */
    bytes_per_sector = (uint32_t)read_le16(buf + 0x0BU);
    spc              = buf[0x0DU];
    reserved_sectors = (uint32_t)read_le16(buf + 0x0EU);
    fats             = buf[0x10U];
    root_entries     = (uint32_t)read_le16(buf + 0x11U);
    sectors          = (uint32_t)read_le16(buf + 0x13U);
    media            = buf[0x15U];
    sectors_per_fat  = (uint32_t)read_le16(buf + 0x16U);
    large_sectors    = read_le32(buf + 0x20U);

    if (sectors != 0U) {
        large_sectors = 0U;
    }

    if (bytes_per_sector != 128U && bytes_per_sector != 256U &&
        bytes_per_sector != 512U && bytes_per_sector != 1024U &&
        bytes_per_sector != 2048U && bytes_per_sector != 4096U) {
        return 0U;
    }

    if (!is_valid_sectors_per_cluster(spc)) {
        return 0U;
    }

    if (reserved_sectors == 0U || fats == 0U) {
        return 0U;
    }

    if (sectors == 0U && large_sectors == 0U) {
        return 0U;
    }

    if (!is_valid_fat_media(media)) {
        return 0U;
    }

    /* FAT12/16 must have RootEntries != 0 when SectorsPerFat != 0. */
    if (sectors_per_fat != 0U && root_entries == 0U) {
        return 0U;
    }

    /* FAT32 must have a non-zero 32-bit FATSz32 at offset 0x24. */
    if (sectors_per_fat == 0U) {
        fat_size32 = read_le32(buf + 0x24U);
        if (fat_size32 == 0U) {
            return 0U;
        }
    }

    return 1U;
}

/*
 * Classify a validated FAT boot sector into FS_TYPE_FAT12, FS_TYPE_FAT16,
 * or FS_TYPE_FAT32 using cluster count (FastFAT / Microsoft FAT spec).
 * Returns FS_TYPE_UNKNOWN if invalid.
 */
WASM_EXPORT uint32_t fsrec_fat_classify(uint32_t buf_ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t bytes_per_sector;
    uint32_t spc;
    uint32_t reserved_sectors;
    uint32_t fats;
    uint32_t root_entries;
    uint32_t total_sectors;
    uint32_t fat_size;
    uint32_t root_dir_sectors;
    uint32_t non_data_sectors;
    uint32_t data_sectors;
    uint32_t cluster_count;

    if (!fsrec_is_fat_volume(buf_ptr, len)) {
        return FS_TYPE_UNKNOWN;
    }

    bytes_per_sector = (uint32_t)read_le16(buf + 0x0BU);
    spc              = (uint32_t)buf[0x0DU];
    reserved_sectors = (uint32_t)read_le16(buf + 0x0EU);
    fats             = (uint32_t)buf[0x10U];
    root_entries     = (uint32_t)read_le16(buf + 0x11U);
    total_sectors    = (uint32_t)read_le16(buf + 0x13U);
    if (total_sectors == 0U) {
        total_sectors = read_le32(buf + 0x20U);
    }

    fat_size = (uint32_t)read_le16(buf + 0x16U);
    if (fat_size == 0U) {
        fat_size = read_le32(buf + 0x24U);
    }
    if (fat_size == 0U) {
        return FS_TYPE_UNKNOWN;
    }

    root_dir_sectors = ((root_entries * 32U) + (bytes_per_sector - 1U)) / bytes_per_sector;
    non_data_sectors = reserved_sectors + (fats * fat_size) + root_dir_sectors;
    if (total_sectors <= non_data_sectors) {
        return FS_TYPE_UNKNOWN;
    }

    data_sectors = total_sectors - non_data_sectors;
    cluster_count = data_sectors / spc;

    if (cluster_count < FAT12_MAX_CLUSTERS) {
        return FS_TYPE_FAT12;
    }
    if (cluster_count < FAT16_MAX_CLUSTERS) {
        return FS_TYPE_FAT16;
    }
    return FS_TYPE_FAT32;
}

WASM_EXPORT uint32_t fsrec_fat_rec_fs_control(
    uint32_t minor_function,
    uint32_t buf_ptr,
    uint32_t len) {
    if (minor_function == IRP_MN_LOAD_FILE_SYSTEM) {
        return STATUS_SUCCESS;
    }
    if (minor_function != IRP_MN_MOUNT_VOLUME) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    return fsrec_is_fat_volume(buf_ptr, len)
        ? STATUS_FS_DRIVER_REQUIRED
        : STATUS_UNRECOGNIZED_VOLUME;
}

/* ---- CDFS (ISO-9660) Recognizer (base/fsrec/cdfs_rec.c) ---- */

/* Check a single 2048-byte ISO-9660 volume descriptor at vd_ptr. */
WASM_EXPORT uint32_t fsrec_is_cdfs_vd(uint32_t vd_ptr, uint32_t len) {
    const uint8_t *vd = (const uint8_t *)(uintptr_t)vd_ptr;
    uint8_t vd_type;
    uint8_t version;

    if (vd == 0 || len < 7U) {
        return 0U;
    }

    vd_type = vd[0];
    version = vd[6];

    /* Must be Boot (0), Primary (1), or Supplementary (2) descriptor. */
    if (vd_type != CDFS_VD_TYPE_BOOT &&
        vd_type != CDFS_VD_TYPE_PRIMARY &&
        vd_type != CDFS_VD_TYPE_SUPPLEMENTARY) {
        return 0U;
    }

    /* Standard identifier at offset +1 must be "CD001". */
    if (!bytes_equal(vd + 1U, "CD001", 5U)) {
        return 0U;
    }

    /* Version at offset +6 must be 1. */
    if (version != CDFS_VD_VERSION) {
        return 0U;
    }

    return 1U;
}

/* Check ISO-9660 Volume Descriptor at sector 16 (offset 32768). */
WASM_EXPORT uint32_t fsrec_is_cdfs_volume(uint32_t buf_ptr, uint32_t len) {
    if (buf_ptr == 0 || len < (CDFS_PVD_OFFSET + 7U)) {
        return 0U;
    }
    return fsrec_is_cdfs_vd(buf_ptr + CDFS_PVD_OFFSET, len - CDFS_PVD_OFFSET);
}

/*
 * CdfsRecFsControl: note real NT 5.1 base/fsrec/cdfs_rec.c unconditionally
 * returns STATUS_FS_DRIVER_REQUIRED on IRP_MN_MOUNT_VOLUME; when a volume
 * buffer is supplied (len > 0), this helper also validates the ISO-9660
 * descriptor at sector 16 (offset 32768).
 */
WASM_EXPORT uint32_t fsrec_cdfs_rec_fs_control(
    uint32_t minor_function,
    uint32_t buf_ptr,
    uint32_t len) {
    if (minor_function == IRP_MN_LOAD_FILE_SYSTEM) {
        return STATUS_SUCCESS;
    }
    if (minor_function != IRP_MN_MOUNT_VOLUME) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    if (buf_ptr == 0 || len == 0U) {
        return STATUS_FS_DRIVER_REQUIRED;
    }
    return fsrec_is_cdfs_volume(buf_ptr, len)
        ? STATUS_FS_DRIVER_REQUIRED
        : STATUS_UNRECOGNIZED_VOLUME;
}

/* ---- UDFS (ECMA-167 / ISO 13346) Recognizer (base/fsrec/udfs_rec.h, udfs_rec.c) ---- */

/* Matches VsdIdentParseTable in base/fsrec/udfs_rec.c. */
static uint32_t udfs_parse_vsd_ident(const uint8_t *ident) {
    if (bytes_equal(ident, "BEA01", VSD_LENGTH_IDENT)) { return VSD_IDENT_BEA01; }
    if (bytes_equal(ident, "TEA01", VSD_LENGTH_IDENT)) { return VSD_IDENT_TEA01; }
    if (bytes_equal(ident, "CDROM", VSD_LENGTH_IDENT)) { return VSD_IDENT_CDROM; }
    if (bytes_equal(ident, "CD001", VSD_LENGTH_IDENT)) { return VSD_IDENT_CD001; }
    if (bytes_equal(ident, "CDW01", VSD_LENGTH_IDENT)) { return VSD_IDENT_CDW01; }
    if (bytes_equal(ident, "CDW02", VSD_LENGTH_IDENT)) { return VSD_IDENT_CDW02; }
    if (bytes_equal(ident, "NSR01", VSD_LENGTH_IDENT)) { return VSD_IDENT_NSR01; }
    if (bytes_equal(ident, "NSR02", VSD_LENGTH_IDENT)) { return VSD_IDENT_NSR02; }
    if (bytes_equal(ident, "BOOT2", VSD_LENGTH_IDENT)) { return VSD_IDENT_BOOT2; }
    if (bytes_equal(ident, "NSR03", VSD_LENGTH_IDENT)) { return VSD_IDENT_NSR03; }
    return VSD_IDENT_BAD;
}

WASM_EXPORT uint32_t fsrec_udfs_find_ident(uint32_t ident_ptr) {
    const uint8_t *ident = (const uint8_t *)(uintptr_t)ident_ptr;
    if (ident == 0) {
        return VSD_IDENT_BAD;
    }
    return udfs_parse_vsd_ident(ident);
}

/*
 * Verify ECMA-167 3/7.2 descriptor tag checksum:
 * sum of bytes 0..3 and 5..15 modulo 256 must equal byte 4.
 */
static uint32_t udfs_verify_tag_checksum(const uint8_t *tag) {
    uint32_t sum = 0U;
    uint32_t i;
    for (i = 0U; i < 4U; i++) {
        sum += (uint32_t)tag[i];
    }
    for (i = 5U; i < 16U; i++) {
        sum += (uint32_t)tag[i];
    }
    return ((sum & 0xFFU) == (uint32_t)tag[4]) ? 1U : 0U;
}

/*
 * FindAnchorVolumeDescriptorPointer helper: checks sector 256,
 * last sector, and (last - 256) for an ECMA-167 AVDP (tag id == 2).
 * Returns the byte offset of the AVDP if found, or 0xFFFFFFFF if not found.
 */
WASM_EXPORT uint32_t fsrec_udfs_find_avdp(
    uint32_t buf_ptr,
    uint32_t len,
    uint32_t sector_size) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t num_sectors;
    uint32_t candidates[3];
    uint32_t count = 0U;
    uint32_t i;

    if (buf == 0 || sector_size == 0U || !is_pow2_u32(sector_size)) {
        return 0xFFFFFFFFU;
    }
    num_sectors = len / sector_size;
    if (num_sectors > UDFS_AVDP_SECTOR_PRIMARY) {
        candidates[count++] = UDFS_AVDP_SECTOR_PRIMARY;
    }
    if (num_sectors > 0U) {
        candidates[count++] = num_sectors - 1U;
    }
    if (num_sectors > UDFS_AVDP_SECTOR_PRIMARY + 1U) {
        candidates[count++] = (num_sectors - 1U) - UDFS_AVDP_SECTOR_PRIMARY;
    }

    for (i = 0U; i < count; i++) {
        uint32_t off = candidates[i] * sector_size;
        if (off + 16U <= len) {
            const uint8_t *tag = buf + off;
            if (read_le16(tag) == UDFS_TAG_AVDP && udfs_verify_tag_checksum(tag)) {
                return off;
            }
        }
    }

    return 0xFFFFFFFFU;
}

/*
 * Port of IsUdfsVolume() VRS walk from base/fsrec/udfs_rec.c.
 * Walks 2048-byte Volume Structure Descriptors starting at
 * SectorAlignN(sector_size, VRA_BOUNDARY_LOCATION).
 */
WASM_EXPORT uint32_t fsrec_is_udfs_volume(
    uint32_t buf_ptr,
    uint32_t len,
    uint32_t sector_size) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t offset;
    uint32_t found_bea = 0U;
    uint32_t found_nsr = 0U;
    uint32_t resolved = 0U;

    if (buf == 0) {
        return 0U;
    }
    if (sector_size == 0U) {
        sector_size = FSREC_CDFS_SECTOR_SIZE;
    }
    if (!is_pow2_u32(sector_size)) {
        return 0U;
    }

    offset = sector_align_n(sector_size, VRA_BOUNDARY_LOCATION);

    while (!resolved && (offset + 7U <= len)) {
        const uint8_t *vsd = buf + offset;
        uint8_t type = vsd[0];
        uint8_t version = vsd[6];
        uint32_t ident = udfs_parse_vsd_ident(vsd + 1U);

        if (type == 0U) {
            switch (ident) {
            case VSD_IDENT_BEA01:
                if (found_bea != 0U || version != 1U) {
                    resolved = 1U;
                    break;
                }
                found_bea = 1U;
                break;

            case VSD_IDENT_TEA01:
                resolved = 1U;
                break;

            case VSD_IDENT_NSR02:
            case VSD_IDENT_NSR03:
                if (found_bea != 0U && version == 1U) {
                    found_nsr = 1U;
                    resolved = 1U;
                }
                break;

            case VSD_IDENT_CD001:
            case VSD_IDENT_CDW01:
            case VSD_IDENT_NSR01:
            case VSD_IDENT_CDW02:
            case VSD_IDENT_BOOT2:
                break;

            default:
                resolved = 1U;
                break;
            }
        } else if (found_bea == 0U && (type < 3U || type == 255U)) {
            if (ident != VSD_IDENT_CDROM && ident != VSD_IDENT_CD001) {
                resolved = 1U;
            }
        } else {
            break;
        }

        if (len - offset < VSD_GENERIC_SIZE) {
            break;
        }
        offset += VSD_GENERIC_SIZE;
    }

    return found_nsr;
}

WASM_EXPORT uint32_t fsrec_udfs_rec_fs_control(
    uint32_t minor_function,
    uint32_t buf_ptr,
    uint32_t len,
    uint32_t sector_size) {
    if (minor_function == IRP_MN_LOAD_FILE_SYSTEM) {
        return STATUS_SUCCESS;
    }
    if (minor_function != IRP_MN_MOUNT_VOLUME) {
        return STATUS_INVALID_DEVICE_REQUEST;
    }
    return fsrec_is_udfs_volume(buf_ptr, len, sector_size)
        ? STATUS_FS_DRIVER_REQUIRED
        : STATUS_UNRECOGNIZED_VOLUME;
}

/* ---- Unified Volume Recognizer ---- */

/*
 * Identify a volume image and return FS_TYPE_*:
 *   0 = Unknown, 1 = FAT12, 2 = FAT16, 3 = FAT32,
 *   4 = NTFS, 5 = CDFS, 6 = UDFS.
 *
 * UDFS is checked before CDFS because hybrid UDF/ISO-9660 discs carry a
 * CD001 descriptor before the BEA01/NSR02/TEA01 sequence.
 */
WASM_EXPORT uint32_t fsrec_identify_volume(
    uint32_t buf_ptr,
    uint32_t len,
    uint32_t bytes_per_sector) {
    uint32_t fat_type;

    if (buf_ptr == 0 || len == 0U) {
        return FS_TYPE_UNKNOWN;
    }

    if (len >= VRA_BOUNDARY_LOCATION + 7U) {
        uint32_t optical_bps = (bytes_per_sector != 0U) ? bytes_per_sector : FSREC_CDFS_SECTOR_SIZE;
        if (fsrec_is_udfs_volume(buf_ptr, len, optical_bps)) {
            return FS_TYPE_UDFS;
        }
        if (fsrec_is_cdfs_volume(buf_ptr, len)) {
            return FS_TYPE_CDFS;
        }
    }

    if (len >= NTFS_BOOT_SECTOR_SIZE) {
        uint32_t disk_bps = (bytes_per_sector != 0U) ? bytes_per_sector : FSREC_SECTOR_SIZE_DEFAULT;
        if (fsrec_is_ntfs_volume(buf_ptr, len, disk_bps, 0U, 0U)) {
            return FS_TYPE_NTFS;
        }
    }

    if (len >= FAT_BOOT_SECTOR_MIN_SIZE) {
        fat_type = fsrec_fat_classify(buf_ptr, len);
        if (fat_type != FS_TYPE_UNKNOWN) {
            return fat_type;
        }
    }

    return FS_TYPE_UNKNOWN;
}

/* Map unified FS_TYPE_* to NT 5.1 FILE_SYSTEM_TYPE (base/fsrec/fs_rec.h). */
WASM_EXPORT uint32_t fsrec_to_nt_fs_type(uint32_t fs_type) {
    switch (fs_type) {
    case FS_TYPE_FAT12:
    case FS_TYPE_FAT16:
    case FS_TYPE_FAT32:
        return NT_FS_FAT;
    case FS_TYPE_NTFS:
        return NT_FS_NTFS;
    case FS_TYPE_CDFS:
        return NT_FS_CDFS;
    case FS_TYPE_UDFS:
        return NT_FS_UDFS;
    default:
        return 0U;
    }
}
