/*
 * NT 5.1 (Windows XP SP1) FastFAT core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/fastfat/:
 *   - fat.h:
 *       PACKED_BIOS_PARAMETER_BLOCK, PACKED_BIOS_PARAMETER_BLOCK_EX,
 *       BIOS_PARAMETER_BLOCK, PACKED_BOOT_SECTOR, PACKED_BOOT_SECTOR_EX,
 *       FSINFO_SECTOR, FAT_TIME, FAT_DATE, FAT_TIME_STAMP, PACKED_DIRENT,
 *       IsBpbFat32, FatUnpackBios, FatBytesPerCluster, FatBytesPerFat,
 *       FatReservedBytes, FatRootDirectorySize, FatRootDirectoryLbo,
 *       FatRootDirectoryLbo32, FatFileAreaLbo, FatNumberOfClusters,
 *       FatIndexBitSize, FatGetLboFromIndex, FatGetIndexFromLbo,
 *       FatLookup12BitEntry, FatSet12BitEntry, FAT_* constants
 *   - lfn.h:
 *       PACKED_LFN_DIRENT, FAT_LAST_LONG_ENTRY, FAT_LONG_NAME_COMP,
 *       MAX_LFN_CHARACTERS, MAX_LFN_DIRENTS, FAT_LFN_DIRENTS_NEEDED
 *   - fatstruc.h:
 *       CLUSTER_TYPE enum
 *   - fsctrl.c:
 *       FatIsBootSectorFat
 *   - allocsup.c:
 *       FatInterpretClusterType (plus FAT12/16/32 table entry get/set and
 *       chain walk/alloc/free helpers over caller or static FAT buffer)
 *   - namesup.c:
 *       FatStringTo8dot3, Fat8dot3ToString
 *   - dirsup.c:
 *       FatComputeLfnChecksum, LFN pack (from FatConstructDirent),
 *       LFN unpack/validate (from FatLocateDirent)
 *   - timesup.c:
 *       DOS date/time and 10ms CreationMSec packing/unpacking
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t ULONG;
typedef uint64_t ULONGLONG;
typedef uint32_t FAT_ENTRY;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Constants from fat.h ---- */

#define FAT_SIZEOF_DIRENT                32U
#define FAT_SIZEOF_PACKED_BPB            25U
#define FAT_SIZEOF_PACKED_BPB_EX         53U
#define FAT_SIZEOF_BOOT_SECTOR           62U
#define FAT_SIZEOF_BOOT_SECTOR_EX        96U
#define FAT_SIZEOF_FSINFO_SECTOR         512U

#define FSINFO_SECTOR_BEGIN_SIGNATURE    0x41615252U
#define FSINFO_SIGNATURE                 0x61417272U
#define FSINFO_SECTOR_END_SIGNATURE      0xAA550000U

#define FAT_BOOT_SECTOR_DIRTY            0x01U
#define FAT_BOOT_SECTOR_TEST_SURFACE     0x02U

#define FAT32_ENTRY_MASK                 0x0FFFFFFFU

#define FAT_CLEAN_ENTRY                  0xFFFFFFFFU
#define FAT12_DIRTY_ENTRY                0x07FFU
#define FAT16_DIRTY_ENTRY                0x7FFFU
#define FAT32_DIRTY_ENTRY                0x7FFFFFFFU

#define FAT_CLUSTER_AVAILABLE            ((FAT_ENTRY)0x00000000U)
#define FAT_CLUSTER_RESERVED             ((FAT_ENTRY)0x0FFFFFF0U)
#define FAT_CLUSTER_BAD                  ((FAT_ENTRY)0x0FFFFFF7U)
#define FAT_CLUSTER_LAST                 ((FAT_ENTRY)0x0FFFFFFFU)

#define FAT_DIRENT_NEVER_USED            0x00U
#define FAT_DIRENT_REALLY_0E5            0x05U
#define FAT_DIRENT_DIRECTORY_ALIAS       0x2EU
#define FAT_DIRENT_DELETED               0xE5U

#define FAT_DIRENT_NT_BYTE_8_LOWER_CASE  0x08U
#define FAT_DIRENT_NT_BYTE_3_LOWER_CASE  0x10U

#define FAT_DIRENT_ATTR_READ_ONLY        0x01U
#define FAT_DIRENT_ATTR_HIDDEN           0x02U
#define FAT_DIRENT_ATTR_SYSTEM           0x04U
#define FAT_DIRENT_ATTR_VOLUME_ID        0x08U
#define FAT_DIRENT_ATTR_DIRECTORY        0x10U
#define FAT_DIRENT_ATTR_ARCHIVE          0x20U
#define FAT_DIRENT_ATTR_DEVICE           0x40U
#define FAT_DIRENT_ATTR_LFN              (FAT_DIRENT_ATTR_READ_ONLY | \
                                          FAT_DIRENT_ATTR_HIDDEN |    \
                                          FAT_DIRENT_ATTR_SYSTEM |    \
                                          FAT_DIRENT_ATTR_VOLUME_ID)

/* ---- Constants from lfn.h ---- */

#define FAT_LAST_LONG_ENTRY              0x40U
#define FAT_LONG_NAME_COMP               0x00U
#define MAX_LFN_CHARACTERS               260U
#define MAX_LFN_DIRENTS                  20U
#define LFN_CHARS_PER_ENTRY              13U

/* ---- CLUSTER_TYPE enum from fatstruc.h ---- */

enum {
    FatClusterAvailable = 0,
    FatClusterReserved  = 1,
    FatClusterBad       = 2,
    FatClusterLast      = 3,
    FatClusterNext      = 4
};

/* ---- Unpacked BPB (fat.h) ---- */

typedef struct _BIOS_PARAMETER_BLOCK {
    USHORT BytesPerSector;        /* offset 0  */
    BYTE   SectorsPerCluster;     /* offset 2  */
    BYTE   Pad0;                  /* offset 3  */
    USHORT ReservedSectors;       /* offset 4  */
    BYTE   Fats;                  /* offset 6  */
    BYTE   Pad1;                  /* offset 7  */
    USHORT RootEntries;           /* offset 8  */
    USHORT Sectors;               /* offset 10 */
    BYTE   Media;                 /* offset 12 */
    BYTE   Pad2;                  /* offset 13 */
    USHORT SectorsPerFat;         /* offset 14 */
    USHORT SectorsPerTrack;       /* offset 16 */
    USHORT Heads;                 /* offset 18 */
    ULONG  HiddenSectors;         /* offset 20 */
    ULONG  LargeSectors;          /* offset 24 */
    ULONG  LargeSectorsPerFat;    /* offset 28 */
    USHORT ExtendedFlags;         /* offset 32 */
    USHORT FsVersion;             /* offset 34 */
    ULONG  RootDirFirstCluster;   /* offset 36 */
    USHORT FsInfoSector;          /* offset 40 */
    USHORT BackupBootSector;      /* offset 42 */
} BIOS_PARAMETER_BLOCK;           /* sizeof = 44 */

/* ---- Static pools ---- */

#define FASTFAT_SCRATCH_BYTES      8192U
#define FASTFAT_DIRENT_POOL_COUNT  64U
#define FASTFAT_FAT_BUFFER_BYTES   65536U

static BYTE g_scratch[FASTFAT_SCRATCH_BYTES];
static BIOS_PARAMETER_BLOCK g_bpb;
static BYTE g_dirent_pool[FASTFAT_DIRENT_POOL_COUNT * FAT_SIZEOF_DIRENT];
static BYTE g_fat_buffer[FASTFAT_FAT_BUFFER_BYTES];

/* ---- Freestanding helpers ---- */

static void ff_zero(void *dst, ULONG n) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void ff_copy(void *dst, const void *src, ULONG n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void ff_fill(void *dst, ULONG n, BYTE val) {
    BYTE *d = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < n; i++) {
        d[i] = val;
    }
}

static USHORT ff_read_u16_le(const BYTE *p) {
    return (USHORT)((USHORT)p[0] | ((USHORT)p[1] << 8));
}

static ULONG ff_read_u32_le(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static void ff_write_u16_le(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

static void ff_write_u32_le(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static ULONG ff_total_sectors_internal(const BIOS_PARAMETER_BLOCK *bpb) {
    return bpb->Sectors ? (ULONG)bpb->Sectors : bpb->LargeSectors;
}

/* ---- Pool accessors ---- */

WASM_EXPORT BYTE *FatWasmGetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT ULONG FatWasmGetScratchSize(void) {
    return FASTFAT_SCRATCH_BYTES;
}

WASM_EXPORT BIOS_PARAMETER_BLOCK *FatWasmGetBpbPtr(void) {
    return &g_bpb;
}

WASM_EXPORT ULONG FatWasmGetBpbSize(void) {
    return (ULONG)sizeof(BIOS_PARAMETER_BLOCK);
}

WASM_EXPORT BYTE *FatWasmGetDirentPoolPtr(void) {
    return g_dirent_pool;
}

WASM_EXPORT ULONG FatWasmGetDirentPoolSize(void) {
    return (ULONG)sizeof(g_dirent_pool);
}

WASM_EXPORT BYTE *FatWasmGetFatBufferPtr(void) {
    return g_fat_buffer;
}

WASM_EXPORT ULONG FatWasmGetFatBufferSize(void) {
    return FASTFAT_FAT_BUFFER_BYTES;
}

/* ---- BPB unpacking and validation (fat.h, fsctrl.c) ---- */

WASM_EXPORT void FatUnpackBios(BIOS_PARAMETER_BLOCK *bios, const BYTE *pbios) {
    if (bios == NULL || pbios == NULL) {
        return;
    }

    ff_zero(bios, (ULONG)sizeof(BIOS_PARAMETER_BLOCK));

    bios->BytesPerSector    = ff_read_u16_le(&pbios[0]);
    bios->SectorsPerCluster = pbios[2];
    bios->ReservedSectors   = ff_read_u16_le(&pbios[3]);
    bios->Fats              = pbios[5];
    bios->RootEntries       = ff_read_u16_le(&pbios[6]);
    bios->Sectors           = ff_read_u16_le(&pbios[8]);
    bios->Media             = pbios[10];
    bios->SectorsPerFat     = ff_read_u16_le(&pbios[11]);
    bios->SectorsPerTrack   = ff_read_u16_le(&pbios[13]);
    bios->Heads             = ff_read_u16_le(&pbios[15]);
    bios->HiddenSectors     = ff_read_u32_le(&pbios[17]);
    bios->LargeSectors      = ff_read_u32_le(&pbios[21]);

    if (bios->SectorsPerFat == 0) {
        bios->LargeSectorsPerFat  = ff_read_u32_le(&pbios[25]);
        bios->ExtendedFlags       = ff_read_u16_le(&pbios[29]);
        bios->FsVersion           = ff_read_u16_le(&pbios[31]);
        bios->RootDirFirstCluster = ff_read_u32_le(&pbios[33]);
        bios->FsInfoSector        = ff_read_u16_le(&pbios[37]);
        bios->BackupBootSector    = ff_read_u16_le(&pbios[39]);
    }
}

WASM_EXPORT ULONG FatIsBpbFat32(const BIOS_PARAMETER_BLOCK *bios) {
    if (bios == NULL) {
        return 0;
    }
    return bios->SectorsPerFat == 0 ? 1U : 0U;
}

WASM_EXPORT ULONG FatIsBootSectorFatEx(const BYTE *boot_sector, ULONG fujitsu_fmr) {
    BIOS_PARAMETER_BLOCK bpb;
    BYTE jump0;
    ULONG mirror_disabled;

    if (boot_sector == NULL) {
        return 0;
    }

    /* Unpack the BPB starting at offset 0x0B (PACKED_BOOT_SECTOR.PackedBpb). */
    FatUnpackBios(&bpb, &boot_sector[11]);
    if (bpb.Sectors != 0) {
        bpb.LargeSectors = 0;
    }

    jump0 = boot_sector[0];
    if (jump0 != 0xE9U && jump0 != 0xEBU && jump0 != 0x49U) {
        return 0;
    }

    if (bpb.BytesPerSector != 128U &&
        bpb.BytesPerSector != 256U &&
        bpb.BytesPerSector != 512U &&
        bpb.BytesPerSector != 1024U &&
        bpb.BytesPerSector != 2048U &&
        bpb.BytesPerSector != 4096U) {
        return 0;
    }

    if (bpb.SectorsPerCluster != 1U &&
        bpb.SectorsPerCluster != 2U &&
        bpb.SectorsPerCluster != 4U &&
        bpb.SectorsPerCluster != 8U &&
        bpb.SectorsPerCluster != 16U &&
        bpb.SectorsPerCluster != 32U &&
        bpb.SectorsPerCluster != 64U &&
        bpb.SectorsPerCluster != 128U) {
        return 0;
    }

    if (bpb.ReservedSectors == 0U) {
        return 0;
    }

    if (bpb.Fats == 0U) {
        return 0;
    }

    if (bpb.Sectors == 0U && bpb.LargeSectors == 0U) {
        return 0;
    }

    if (bpb.SectorsPerFat == 0U && (bpb.LargeSectorsPerFat == 0U || bpb.FsVersion != 0U)) {
        return 0;
    }

    if (bpb.Media != 0xF0U &&
        bpb.Media != 0xF8U &&
        bpb.Media != 0xF9U &&
        bpb.Media != 0xFBU &&
        bpb.Media != 0xFCU &&
        bpb.Media != 0xFDU &&
        bpb.Media != 0xFEU &&
        bpb.Media != 0xFFU &&
        (!fujitsu_fmr || (bpb.Media != 0x00U &&
                          bpb.Media != 0x01U &&
                          bpb.Media != 0xFAU))) {
        return 0;
    }

    if (bpb.SectorsPerFat != 0U && bpb.RootEntries == 0U) {
        return 0;
    }

    /* ExtendedFlags bit 7 is MirrorDisabled in fat.h. */
    mirror_disabled = (bpb.ExtendedFlags >> 7) & 1U;
    if (bpb.SectorsPerFat == 0U && mirror_disabled) {
        return 0;
    }

    return 1U;
}

WASM_EXPORT ULONG FatIsBootSectorFat(const BYTE *boot_sector) {
    return FatIsBootSectorFatEx(boot_sector, 0U);
}

WASM_EXPORT ULONG FatValidateFsInfoSector(const BYTE *fsinfo_sector) {
    ULONG begin_sig;
    ULONG fsinfo_sig;
    ULONG end_sig;

    if (fsinfo_sector == NULL) {
        return 0;
    }

    begin_sig  = ff_read_u32_le(&fsinfo_sector[0]);
    fsinfo_sig = ff_read_u32_le(&fsinfo_sector[0x1E4]);
    end_sig    = ff_read_u32_le(&fsinfo_sector[0x1FC]);

    if (begin_sig == FSINFO_SECTOR_BEGIN_SIGNATURE &&
        fsinfo_sig == FSINFO_SIGNATURE &&
        end_sig == FSINFO_SECTOR_END_SIGNATURE) {
        return 1U;
    }

    return 0;
}

/* ---- BPB geometry macros from fat.h ---- */

WASM_EXPORT ULONG FatTotalSectors(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    return ff_total_sectors_internal(bpb);
}

WASM_EXPORT ULONG FatBytesPerCluster(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    return (ULONG)bpb->BytesPerSector * (ULONG)bpb->SectorsPerCluster;
}

WASM_EXPORT ULONG FatBytesPerFat(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    if (bpb->SectorsPerFat == 0U) {
        return (ULONG)bpb->BytesPerSector * bpb->LargeSectorsPerFat;
    }
    return (ULONG)bpb->BytesPerSector * (ULONG)bpb->SectorsPerFat;
}

WASM_EXPORT ULONG FatReservedBytes(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    return (ULONG)bpb->BytesPerSector * (ULONG)bpb->ReservedSectors;
}

WASM_EXPORT ULONG FatRootDirectorySize(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    return (ULONG)bpb->RootEntries * FAT_SIZEOF_DIRENT;
}

WASM_EXPORT ULONGLONG FatRootDirectoryLbo(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    return (ULONGLONG)FatReservedBytes(bpb) +
           ((ULONGLONG)bpb->Fats * (ULONGLONG)FatBytesPerFat(bpb));
}

WASM_EXPORT ULONGLONG FatFileAreaLbo(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    return FatRootDirectoryLbo(bpb) + (ULONGLONG)FatRootDirectorySize(bpb);
}

WASM_EXPORT ULONGLONG FatRootDirectoryLbo32(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL || bpb->RootDirFirstCluster < 2U) {
        return 0;
    }
    return FatFileAreaLbo(bpb) +
           ((ULONGLONG)(bpb->RootDirFirstCluster - 2U) * (ULONGLONG)FatBytesPerCluster(bpb));
}

WASM_EXPORT ULONG FatFirstDataSector(const BIOS_PARAMETER_BLOCK *bpb) {
    ULONG root_sectors;
    ULONG fat_sectors;

    if (bpb == NULL || bpb->BytesPerSector == 0U) {
        return 0;
    }

    if (bpb->SectorsPerFat == 0U) {
        fat_sectors = bpb->LargeSectorsPerFat;
        root_sectors = 0U;
    } else {
        fat_sectors = (ULONG)bpb->SectorsPerFat;
        root_sectors = ((ULONG)bpb->RootEntries * FAT_SIZEOF_DIRENT) / (ULONG)bpb->BytesPerSector;
    }

    return (ULONG)bpb->ReservedSectors + ((ULONG)bpb->Fats * fat_sectors) + root_sectors;
}

WASM_EXPORT ULONG FatNumberOfClusters(const BIOS_PARAMETER_BLOCK *bpb) {
    ULONG total;
    ULONG first_data;

    if (bpb == NULL || bpb->BytesPerSector == 0U || bpb->SectorsPerCluster == 0U) {
        return 0;
    }

    total = ff_total_sectors_internal(bpb);
    first_data = FatFirstDataSector(bpb);

    if (total <= first_data) {
        return 0;
    }

    return (total - first_data) / (ULONG)bpb->SectorsPerCluster;
}

WASM_EXPORT ULONG FatIndexBitSize(const BIOS_PARAMETER_BLOCK *bpb) {
    if (bpb == NULL) {
        return 0;
    }
    if (bpb->SectorsPerFat == 0U) {
        return 32U;
    }
    /* Exact threshold from NT 5.1 fat.h: FatNumberOfClusters(B) < 4087 ? 12 : 16. */
    return FatNumberOfClusters(bpb) < 4087U ? 12U : 16U;
}

WASM_EXPORT ULONG FatParseAndValidateBootSector(const BYTE *boot_sector, BIOS_PARAMETER_BLOCK *bpb_out) {
    BIOS_PARAMETER_BLOCK *dst = bpb_out != NULL ? bpb_out : &g_bpb;

    if (boot_sector == NULL) {
        return 0;
    }

    if (!FatIsBootSectorFat(boot_sector)) {
        ff_zero(dst, (ULONG)sizeof(BIOS_PARAMETER_BLOCK));
        return 0;
    }

    FatUnpackBios(dst, &boot_sector[11]);
    if (dst->Sectors != 0U) {
        dst->LargeSectors = 0U;
    }

    return FatIndexBitSize(dst);
}

/* ---- Cluster <-> LBO / LBA math (fat.h) ---- */

WASM_EXPORT ULONG FatLog2U32(ULONG value) {
    ULONG shift = 0;
    if (value == 0U) {
        return 0;
    }
    while ((value >> shift) > 1U && shift < 31U) {
        shift++;
    }
    return shift;
}

WASM_EXPORT ULONG FatIsClusterIndexValid(ULONG cluster, ULONG number_of_clusters) {
    if (cluster < 2U || cluster > (number_of_clusters + 1U)) {
        return 0;
    }
    return 1U;
}

WASM_EXPORT ULONGLONG FatClusterToLbo(ULONGLONG file_area_lbo, ULONG log2_bytes_per_cluster, ULONG cluster) {
    if (cluster < 2U) {
        return 0;
    }
    return file_area_lbo + (((ULONGLONG)(cluster - 2U)) << log2_bytes_per_cluster);
}

WASM_EXPORT ULONG FatLboToCluster(ULONGLONG file_area_lbo, ULONG log2_bytes_per_cluster, ULONGLONG lbo) {
    if (lbo < file_area_lbo) {
        return 0;
    }
    return (ULONG)(((lbo - file_area_lbo) >> log2_bytes_per_cluster) + 2U);
}

WASM_EXPORT ULONG FatClusterToLba(ULONG first_data_lba, ULONG sectors_per_cluster, ULONG cluster) {
    if (cluster < 2U || sectors_per_cluster == 0U) {
        return 0;
    }
    return first_data_lba + (cluster - 2U) * sectors_per_cluster;
}

WASM_EXPORT ULONG FatLbaToCluster(ULONG first_data_lba, ULONG sectors_per_cluster, ULONG lba) {
    if (lba < first_data_lba || sectors_per_cluster == 0U) {
        return 0;
    }
    return ((lba - first_data_lba) / sectors_per_cluster) + 2U;
}

WASM_EXPORT ULONG FatClusterToLbaFromBpb(const BIOS_PARAMETER_BLOCK *bpb, ULONG cluster) {
    if (bpb == NULL) {
        return 0;
    }
    return FatClusterToLba(FatFirstDataSector(bpb), (ULONG)bpb->SectorsPerCluster, cluster);
}

WASM_EXPORT ULONG FatLbaToClusterFromBpb(const BIOS_PARAMETER_BLOCK *bpb, ULONG lba) {
    if (bpb == NULL) {
        return 0;
    }
    return FatLbaToCluster(FatFirstDataSector(bpb), (ULONG)bpb->SectorsPerCluster, lba);
}

/* ---- FAT12 / FAT16 / FAT32 table entry access & classification (fat.h, allocsup.c) ---- */

WASM_EXPORT FAT_ENTRY FatLookup12BitEntry(const BYTE *fat, ULONG index) {
    USHORT raw;
    ULONG off;

    if (fat == NULL) {
        return 0;
    }

    off = (index * 3U) / 2U;
    raw = ff_read_u16_le(&fat[off]);
    if (index & 1U) {
        return (FAT_ENTRY)((raw >> 4) & 0x0FFFU);
    }
    return (FAT_ENTRY)(raw & 0x0FFFU);
}

WASM_EXPORT void FatSet12BitEntry(BYTE *fat, ULONG index, FAT_ENTRY entry) {
    USHORT tmp;
    ULONG off;

    if (fat == NULL) {
        return;
    }

    entry &= 0x0FFFU;
    off = (index * 3U) / 2U;
    tmp = ff_read_u16_le(&fat[off]);

    if (index & 1U) {
        tmp = (USHORT)((entry << 4) | (tmp & 0x000FU));
    } else {
        tmp = (USHORT)(entry | (tmp & 0xF000U));
    }

    ff_write_u16_le(&fat[off], tmp);
}

WASM_EXPORT FAT_ENTRY FatGetEntry(const BYTE *fat, ULONG bit_size, ULONG index) {
    if (fat == NULL) {
        return 0;
    }

    switch (bit_size) {
    case 12U:
        return FatLookup12BitEntry(fat, index);
    case 16U:
        return (FAT_ENTRY)ff_read_u16_le(&fat[index * 2U]);
    case 32U:
        return ff_read_u32_le(&fat[index * 4U]) & FAT32_ENTRY_MASK;
    default:
        return 0;
    }
}

WASM_EXPORT void FatSetEntry(BYTE *fat, ULONG bit_size, ULONG index, FAT_ENTRY entry) {
    ULONG existing;

    if (fat == NULL) {
        return;
    }

    switch (bit_size) {
    case 12U:
        FatSet12BitEntry(fat, index, entry);
        break;
    case 16U:
        ff_write_u16_le(&fat[index * 2U], (USHORT)(entry & 0xFFFFU));
        break;
    case 32U:
        /* Preserve the reserved upper 4 bits on FAT32. */
        existing = ff_read_u32_le(&fat[index * 4U]);
        ff_write_u32_le(&fat[index * 4U], (existing & ~FAT32_ENTRY_MASK) | (entry & FAT32_ENTRY_MASK));
        break;
    default:
        break;
    }
}

WASM_EXPORT ULONG FatInterpretClusterType(ULONG bit_size, FAT_ENTRY entry) {
    /* Exact logic from NT 5.1 allocsup.c FatInterpretClusterType. */
    switch (bit_size) {
    case 32U:
        entry &= FAT32_ENTRY_MASK;
        break;
    case 12U:
        entry &= 0x0FFFU;
        if (entry >= 0x0FF0U) {
            entry |= 0x0FFFF000U;
        }
        break;
    default:
    case 16U:
        entry &= 0xFFFFU;
        if (entry >= 0xFFF0U) {
            entry |= 0x0FFF0000U;
        }
        break;
    }

    if (entry == FAT_CLUSTER_AVAILABLE) {
        return FatClusterAvailable;
    } else if (entry < FAT_CLUSTER_RESERVED) {
        return FatClusterNext;
    } else if (entry < FAT_CLUSTER_BAD) {
        return FatClusterReserved;
    } else if (entry == FAT_CLUSTER_BAD) {
        return FatClusterBad;
    } else {
        return FatClusterLast;
    }
}

WASM_EXPORT ULONG FatIsClusterFree(ULONG bit_size, FAT_ENTRY entry) {
    return FatInterpretClusterType(bit_size, entry) == FatClusterAvailable ? 1U : 0U;
}

WASM_EXPORT ULONG FatIsClusterEoc(ULONG bit_size, FAT_ENTRY entry) {
    return FatInterpretClusterType(bit_size, entry) == FatClusterLast ? 1U : 0U;
}

WASM_EXPORT ULONG FatIsClusterBad(ULONG bit_size, FAT_ENTRY entry) {
    return FatInterpretClusterType(bit_size, entry) == FatClusterBad ? 1U : 0U;
}

WASM_EXPORT ULONG FatIsClusterReserved(ULONG bit_size, FAT_ENTRY entry) {
    return FatInterpretClusterType(bit_size, entry) == FatClusterReserved ? 1U : 0U;
}

WASM_EXPORT ULONG FatIsClusterNext(ULONG bit_size, FAT_ENTRY entry) {
    return FatInterpretClusterType(bit_size, entry) == FatClusterNext ? 1U : 0U;
}

static ULONG ff_fat_entry_in_bounds(ULONG fat_bytes, ULONG bit_size, ULONG index) {
    switch (bit_size) {
    case 12U:
        return ((index * 3U) / 2U + 2U) <= fat_bytes ? 1U : 0U;
    case 16U:
        return ((index + 1U) * 2U) <= fat_bytes ? 1U : 0U;
    case 32U:
        return ((index + 1U) * 4U) <= fat_bytes ? 1U : 0U;
    default:
        return 0U;
    }
}

static FAT_ENTRY ff_eoc_value(ULONG bit_size) {
    switch (bit_size) {
    case 12U:
        return 0x0FFFU;
    case 16U:
        return 0xFFFFU;
    case 32U:
        return FAT_CLUSTER_LAST;
    default:
        return 0U;
    }
}

/*
 * Walks a cluster chain starting at start_cluster.
 * Returns number of clusters written to out_clusters (0 if start_cluster invalid),
 * or negative error code:
 *   -1: invalid argument
 *   -2: out-of-range cluster index / truncated FAT buffer
 *   -3: corrupted entry (free/reserved/bad mid-chain)
 *   -4: loop detected (exceeded num_clusters steps)
 */
WASM_EXPORT int32_t FatWalkClusterChain(
    const BYTE *fat,
    ULONG bit_size,
    ULONG fat_bytes,
    ULONG start_cluster,
    ULONG num_clusters,
    ULONG *out_clusters,
    ULONG max_clusters
) {
    ULONG current = start_cluster;
    ULONG count = 0;

    if (fat == NULL || (bit_size != 12U && bit_size != 16U && bit_size != 32U)) {
        return -1;
    }

    if (start_cluster == 0U) {
        return 0;
    }

    while (1) {
        FAT_ENTRY next;
        ULONG ctype;

        if (!FatIsClusterIndexValid(current, num_clusters) ||
            !ff_fat_entry_in_bounds(fat_bytes, bit_size, current)) {
            return -2;
        }

        if (out_clusters != NULL && count < max_clusters) {
            out_clusters[count] = current;
        }
        count++;

        if (count > num_clusters) {
            return -4;
        }

        next = FatGetEntry(fat, bit_size, current);
        ctype = FatInterpretClusterType(bit_size, next);

        if (ctype == FatClusterLast) {
            break;
        } else if (ctype == FatClusterNext) {
            current = next;
        } else {
            return -3;
        }
    }

    return (int32_t)count;
}

/*
 * Allocates `count` free clusters in `fat`, links them together, terminates
 * the final cluster with EOC, and writes the first cluster to *out_first_cluster.
 * Returns number of clusters allocated (equals `count` on success), or 0 if
 * insufficient free clusters or invalid arguments.
 */
WASM_EXPORT ULONG FatAllocateChain(
    BYTE *fat,
    ULONG bit_size,
    ULONG num_clusters,
    ULONG count,
    ULONG hint_cluster,
    ULONG *out_first_cluster
) {
    ULONG max_cluster;
    ULONG start;
    ULONG scanned = 0;
    ULONG idx;
    ULONG prev = 0;
    ULONG first = 0;
    ULONG allocated = 0;
    FAT_ENTRY eoc;

    if (fat == NULL || out_first_cluster == NULL || count == 0U || num_clusters == 0U ||
        (bit_size != 12U && bit_size != 16U && bit_size != 32U)) {
        return 0;
    }

    max_cluster = num_clusters + 1U;
    start = (hint_cluster >= 2U && hint_cluster <= max_cluster) ? hint_cluster : 2U;
    idx = start;
    eoc = ff_eoc_value(bit_size);

    while (scanned < num_clusters && allocated < count) {
        FAT_ENTRY val = FatGetEntry(fat, bit_size, idx);
        if (FatInterpretClusterType(bit_size, val) == FatClusterAvailable) {
            FatSetEntry(fat, bit_size, idx, eoc);
            if (prev != 0U) {
                FatSetEntry(fat, bit_size, prev, idx);
            } else {
                first = idx;
            }
            prev = idx;
            allocated++;
        }

        idx++;
        if (idx > max_cluster) {
            idx = 2U;
        }
        scanned++;
    }

    if (allocated < count) {
        /* Roll back partial allocation. */
        ULONG cur = first;
        while (cur != 0U) {
            FAT_ENTRY nxt = FatGetEntry(fat, bit_size, cur);
            ULONG ctype = FatInterpretClusterType(bit_size, nxt);
            FatSetEntry(fat, bit_size, cur, FAT_CLUSTER_AVAILABLE);
            if (ctype == FatClusterNext) {
                cur = nxt;
            } else {
                break;
            }
        }
        *out_first_cluster = 0;
        return 0;
    }

    *out_first_cluster = first;
    return allocated;
}

/*
 * Frees a cluster chain starting at start_cluster.
 * Returns the number of clusters freed.
 */
WASM_EXPORT ULONG FatFreeChain(
    BYTE *fat,
    ULONG bit_size,
    ULONG num_clusters,
    ULONG start_cluster
) {
    ULONG cur = start_cluster;
    ULONG freed = 0;

    if (fat == NULL || (bit_size != 12U && bit_size != 16U && bit_size != 32U)) {
        return 0;
    }

    while (FatIsClusterIndexValid(cur, num_clusters) && freed < num_clusters) {
        FAT_ENTRY next = FatGetEntry(fat, bit_size, cur);
        ULONG ctype = FatInterpretClusterType(bit_size, next);
        FatSetEntry(fat, bit_size, cur, FAT_CLUSTER_AVAILABLE);
        freed++;
        if (ctype == FatClusterNext) {
            cur = next;
        } else {
            break;
        }
    }

    return freed;
}

/* ---- 8.3 short-name helpers & LFN checksum (namesup.c, dirsup.c) ---- */

WASM_EXPORT BYTE FatComputeLfnChecksum(const BYTE *name11) {
    ULONG i;
    BYTE checksum;

    if (name11 == NULL) {
        return 0;
    }

    checksum = name11[0];
    for (i = 1; i < 11U; i++) {
        checksum = (BYTE)(((checksum & 1U) ? 0x80U : 0U) + (checksum >> 1) + name11[i]);
    }
    return checksum;
}

WASM_EXPORT ULONG FatStringTo8dot3(const BYTE *input, ULONG input_len, BYTE *out11) {
    ULONG i;
    ULONG j;

    if (out11 == NULL || (input == NULL && input_len > 0U)) {
        return 0;
    }
    if (input_len > 12U) {
        return 0;
    }

    ff_fill(out11, 11U, (BYTE)' ');

    for (i = 0; i < input_len && input[i] != (BYTE)'.'; i++) {
        if (i >= 8U) {
            return 0;
        }
        out11[i] = input[i];
    }

    if (i < input_len) {
        if ((input_len - i) > 4U || input[i] != (BYTE)'.') {
            return 0;
        }
        i++;
        for (j = 8U; i < input_len; j++, i++) {
            out11[j] = input[i];
        }
    }

    if (out11[0] == FAT_DIRENT_DELETED) {
        out11[0] = FAT_DIRENT_REALLY_0E5;
    }

    return 1U;
}

WASM_EXPORT ULONG Fat8dot3ToString(const BYTE *dirent, ULONG restore_case, BYTE *out) {
    ULONG base_len;
    ULONG ext_len;
    ULONG i;
    BYTE nt_byte;
    ULONG out_len = 0;

    if (dirent == NULL || out == NULL) {
        return 0;
    }

    nt_byte = dirent[12];

    for (base_len = 8U; base_len > 0U; base_len--) {
        if (dirent[base_len - 1U] != (BYTE)' ') {
            break;
        }
    }

    for (ext_len = 3U; ext_len > 0U; ext_len--) {
        if (dirent[8U + ext_len - 1U] != (BYTE)' ') {
            break;
        }
    }

    if (base_len != 0U) {
        ff_copy(out, dirent, base_len);
        if (out[0] == FAT_DIRENT_REALLY_0E5) {
            out[0] = FAT_DIRENT_DELETED;
        }
        if (restore_case && (nt_byte & FAT_DIRENT_NT_BYTE_8_LOWER_CASE)) {
            for (i = 0; i < base_len; i++) {
                if (out[i] >= (BYTE)'A' && out[i] <= (BYTE)'Z') {
                    out[i] = (BYTE)(out[i] + ((BYTE)'a' - (BYTE)'A'));
                }
            }
        }
        out_len = base_len;
    }

    if (ext_len != 0U) {
        out[out_len++] = (BYTE)'.';
        for (i = 0; i < ext_len; i++) {
            BYTE c = dirent[8U + i];
            if (restore_case && (nt_byte & FAT_DIRENT_NT_BYTE_3_LOWER_CASE) &&
                c >= (BYTE)'A' && c <= (BYTE)'Z') {
                c = (BYTE)(c + ((BYTE)'a' - (BYTE)'A'));
            }
            out[out_len++] = c;
        }
    }

    return out_len;
}

/* ---- LFN entry sequence pack/unpack (lfn.h, dirsup.c) ---- */

WASM_EXPORT ULONG FatLfnDirentsNeeded(ULONG char_count) {
    if (char_count == 0U) {
        return 0;
    }
    return (char_count + 12U) / LFN_CHARS_PER_ENTRY;
}

/*
 * Packs a UTF-16LE long filename into LFN directory entries matching
 * NT 5.1 dirsup.c FatConstructDirent. Entries are emitted in reverse ordinal
 * order (first entry in buffer has FAT_LAST_LONG_ENTRY | N, last has 1).
 * Returns the number of 32-byte LFN dirents written, or 0 on error.
 */
WASM_EXPORT ULONG FatPackLfnEntries(
    const WCHAR *utf16_name,
    ULONG char_count,
    const BYTE *name11,
    BYTE *out_dirents,
    ULONG max_entries
) {
    BYTE checksum;
    ULONG entries_needed;
    ULONG ordinal;
    ULONG name_offset;
    ULONG entry_idx;

    if (utf16_name == NULL || name11 == NULL || out_dirents == NULL || char_count == 0U) {
        return 0;
    }
    if (char_count > MAX_LFN_CHARACTERS) {
        return 0;
    }

    entries_needed = FatLfnDirentsNeeded(char_count);
    if (entries_needed == 0U || entries_needed > MAX_LFN_DIRENTS || entries_needed > max_entries) {
        return 0;
    }

    checksum = FatComputeLfnChecksum(name11);
    ordinal = entries_needed;
    name_offset = (entries_needed - 1U) * LFN_CHARS_PER_ENTRY;

    for (entry_idx = 0; entry_idx < entries_needed; entry_idx++, ordinal--, name_offset -= LFN_CHARS_PER_ENTRY) {
        BYTE *lfn = &out_dirents[entry_idx * FAT_SIZEOF_DIRENT];
        WCHAR slot[LFN_CHARS_PER_ENTRY];
        ULONG i;

        if (ordinal == entries_needed) {
            ULONG rem = char_count % LFN_CHARS_PER_ENTRY;
            lfn[0] = (BYTE)(ordinal | FAT_LAST_LONG_ENTRY);
            if (rem != 0U) {
                for (i = 0; i < rem; i++) {
                    slot[i] = utf16_name[name_offset + i];
                }
                slot[rem] = 0x0000U;
                for (i = rem + 1U; i < LFN_CHARS_PER_ENTRY; i++) {
                    slot[i] = 0xFFFFU;
                }
            } else {
                for (i = 0; i < LFN_CHARS_PER_ENTRY; i++) {
                    slot[i] = utf16_name[name_offset + i];
                }
            }
        } else {
            lfn[0] = (BYTE)ordinal;
            for (i = 0; i < LFN_CHARS_PER_ENTRY; i++) {
                slot[i] = utf16_name[name_offset + i];
            }
        }

        /* Name1 (5 WCHARs at offset 1, unaligned). */
        for (i = 0; i < 5U; i++) {
            ff_write_u16_le(&lfn[1U + i * 2U], slot[i]);
        }

        lfn[11] = FAT_DIRENT_ATTR_LFN;
        lfn[12] = FAT_LONG_NAME_COMP;
        lfn[13] = checksum;

        /* Name2 (6 WCHARs at offset 14). */
        for (i = 0; i < 6U; i++) {
            ff_write_u16_le(&lfn[14U + i * 2U], slot[5U + i]);
        }

        /* MustBeZero at offset 26. */
        ff_write_u16_le(&lfn[26], 0U);

        /* Name3 (2 WCHARs at offset 28). */
        for (i = 0; i < 2U; i++) {
            ff_write_u16_le(&lfn[28U + i * 2U], slot[11U + i]);
        }
    }

    return entries_needed;
}

/*
 * Unpacks and validates an LFN directory entry sequence into UTF-16LE WCHARs,
 * following NT 5.1 dirsup.c FatLocateDirent rules.
 * If out_checksum is non-NULL, stores the LFN checksum byte.
 * If the entry following the LFN sequence is a short dirent within entry_count,
 * verifies FatComputeLfnChecksum against the LFN checksum.
 * Returns the decoded UTF-16LE character count (>= 1), or negative on error:
 *   -1: invalid argument
 *   -2: missing FAT_LAST_LONG_ENTRY or invalid attribute/type/MustBeZero
 *   -3: ordinal out of range (0 or > MAX_LFN_DIRENTS)
 *   -4: ordinal sequence mismatch
 *   -5: checksum mismatch between LFN entries or trailing short dirent
 *   -6: invalid terminator/tail padding (expected 0xFFFF after 0x0000)
 *   -7: output buffer too small
 *   -8: incomplete LFN sequence (did not reach ordinal 1)
 */
WASM_EXPORT int32_t FatUnpackLfnEntries(
    const BYTE *dirents,
    ULONG entry_count,
    WCHAR *out_utf16,
    ULONG max_chars,
    BYTE *out_checksum
) {
    const BYTE *first;
    ULONG expected_ordinal;
    ULONG total_entries;
    ULONG lfn_size;
    ULONG found_null = 0U;
    BYTE checksum;
    ULONG i;
    ULONG j;

    if (dirents == NULL || out_utf16 == NULL || entry_count == 0U) {
        return -1;
    }

    first = &dirents[0];
    if (first[11] != FAT_DIRENT_ATTR_LFN || first[12] != FAT_LONG_NAME_COMP ||
        ff_read_u16_le(&first[26]) != 0U) {
        return -2;
    }
    if ((first[0] & FAT_LAST_LONG_ENTRY) == 0U) {
        return -2;
    }

    total_entries = (ULONG)(first[0] & ~FAT_LAST_LONG_ENTRY);
    if (total_entries == 0U || total_entries > MAX_LFN_DIRENTS) {
        return -3;
    }
    if (entry_count < total_entries) {
        return -8;
    }

    lfn_size = total_entries * LFN_CHARS_PER_ENTRY;
    if (max_chars < lfn_size) {
        return -7;
    }

    checksum = first[13];
    expected_ordinal = total_entries;

    for (i = 0; i < total_entries; i++) {
        const BYTE *lfn = &dirents[i * FAT_SIZEOF_DIRENT];
        ULONG ord;
        ULONG base_char;
        WCHAR slot[LFN_CHARS_PER_ENTRY];

        if (lfn[11] != FAT_DIRENT_ATTR_LFN || lfn[12] != FAT_LONG_NAME_COMP ||
            ff_read_u16_le(&lfn[26]) != 0U) {
            return -2;
        }

        ord = (i == 0U) ? (ULONG)(lfn[0] & ~FAT_LAST_LONG_ENTRY) : (ULONG)lfn[0];
        if (ord != expected_ordinal) {
            return -4;
        }

        if (lfn[13] != checksum) {
            return -5;
        }

        for (j = 0; j < 5U; j++) {
            slot[j] = ff_read_u16_le(&lfn[1U + j * 2U]);
        }
        for (j = 0; j < 6U; j++) {
            slot[5U + j] = ff_read_u16_le(&lfn[14U + j * 2U]);
        }
        for (j = 0; j < 2U; j++) {
            slot[11U + j] = ff_read_u16_le(&lfn[28U + j * 2U]);
        }

        base_char = (ord - 1U) * LFN_CHARS_PER_ENTRY;
        for (j = 0; j < LFN_CHARS_PER_ENTRY; j++) {
            out_utf16[base_char + j] = slot[j];
        }

        /* Validate terminator and 0xFFFF tail in the final (highest-ordinal) entry. */
        if (i == 0U) {
            for (j = 0; j < LFN_CHARS_PER_ENTRY; j++) {
                if (!found_null) {
                    if (slot[j] == 0x0000U) {
                        lfn_size = base_char + j;
                        found_null = 1U;
                    }
                } else {
                    if (slot[j] != 0xFFFFU) {
                        return -6;
                    }
                }
            }
        }

        expected_ordinal--;
    }

    /* If caller passed the following short dirent as well, verify checksum. */
    if (entry_count > total_entries) {
        const BYTE *short_dirent = &dirents[total_entries * FAT_SIZEOF_DIRENT];
        if (short_dirent[11] != FAT_DIRENT_ATTR_LFN) {
            if (FatComputeLfnChecksum(short_dirent) != checksum) {
                return -5;
            }
        }
    }

    if (out_checksum != NULL) {
        *out_checksum = checksum;
    }

    return (int32_t)lfn_size;
}

/* ---- DIRENT helpers (fat.h) ---- */

WASM_EXPORT ULONG FatDirentIsDeleted(BYTE first_byte) {
    return first_byte == FAT_DIRENT_DELETED ? 1U : 0U;
}

WASM_EXPORT ULONG FatDirentIsNeverUsed(BYTE first_byte) {
    return first_byte == FAT_DIRENT_NEVER_USED ? 1U : 0U;
}

WASM_EXPORT ULONG FatDirentIsLfn(BYTE attr) {
    return (attr & FAT_DIRENT_ATTR_LFN) == FAT_DIRENT_ATTR_LFN ? 1U : 0U;
}

WASM_EXPORT ULONG FatDirentIsDirectory(BYTE attr) {
    return (attr & FAT_DIRENT_ATTR_DIRECTORY) != 0U ? 1U : 0U;
}

WASM_EXPORT ULONG FatDirentIsVolumeId(BYTE attr) {
    return (attr & FAT_DIRENT_ATTR_VOLUME_ID) != 0U ? 1U : 0U;
}

WASM_EXPORT ULONG FatDirentGetFirstCluster(const BYTE *dirent, ULONG is_fat32) {
    ULONG lo;
    ULONG hi;

    if (dirent == NULL) {
        return 0;
    }

    lo = (ULONG)ff_read_u16_le(&dirent[26]);
    hi = is_fat32 ? (ULONG)ff_read_u16_le(&dirent[20]) : 0U;
    return lo | (hi << 16);
}

WASM_EXPORT void FatDirentSetFirstCluster(BYTE *dirent, ULONG cluster, ULONG is_fat32) {
    if (dirent == NULL) {
        return;
    }

    ff_write_u16_le(&dirent[26], (USHORT)(cluster & 0xFFFFU));
    if (is_fat32) {
        ff_write_u16_le(&dirent[20], (USHORT)((cluster >> 16) & 0xFFFFU));
    }
}

WASM_EXPORT ULONG FatDirentGetFileSize(const BYTE *dirent) {
    if (dirent == NULL) {
        return 0;
    }
    return ff_read_u32_le(&dirent[28]);
}

WASM_EXPORT void FatDirentSetFileSize(BYTE *dirent, ULONG size) {
    if (dirent == NULL) {
        return;
    }
    ff_write_u32_le(&dirent[28], size);
}

/* ---- DOS date/time pack/unpack (fat.h, timesup.c) ---- */

WASM_EXPORT USHORT FatPackDosTime(ULONG hour, ULONG minute, ULONG second) {
    ULONG dbl_sec = second / 2U;
    if (hour > 23U || minute > 59U || second > 59U) {
        return 0;
    }
    return (USHORT)((dbl_sec & 0x1FU) | ((minute & 0x3FU) << 5) | ((hour & 0x1FU) << 11));
}

WASM_EXPORT USHORT FatPackDosDate(ULONG year, ULONG month, ULONG day) {
    ULONG rel_year;
    if (year < 1980U || year > (1980U + 127U) || month < 1U || month > 12U || day < 1U || day > 31U) {
        return 0;
    }
    rel_year = year - 1980U;
    return (USHORT)((day & 0x1FU) | ((month & 0x0FU) << 5) | ((rel_year & 0x7FU) << 9));
}

WASM_EXPORT void FatUnpackDosTime(USHORT dos_time, ULONG *out_hms) {
    if (out_hms == NULL) {
        return;
    }
    out_hms[0] = (ULONG)((dos_time >> 11) & 0x1FU);
    out_hms[1] = (ULONG)((dos_time >> 5) & 0x3FU);
    out_hms[2] = (ULONG)((dos_time & 0x1FU) * 2U);
}

WASM_EXPORT void FatUnpackDosDate(USHORT dos_date, ULONG *out_ymd) {
    if (out_ymd == NULL) {
        return;
    }
    out_ymd[0] = (ULONG)(((dos_date >> 9) & 0x7FU) + 1980U);
    out_ymd[1] = (ULONG)((dos_date >> 5) & 0x0FU);
    out_ymd[2] = (ULONG)(dos_date & 0x1FU);
}

WASM_EXPORT ULONG FatPackDosDateTime(
    ULONG year,
    ULONG month,
    ULONG day,
    ULONG hour,
    ULONG minute,
    ULONG second
) {
    USHORT t = FatPackDosTime(hour, minute, second);
    USHORT d = FatPackDosDate(year, month, day);
    return (ULONG)t | ((ULONG)d << 16);
}

WASM_EXPORT BYTE FatPackDosCreationMsec(ULONG second, ULONG milliseconds) {
    if (milliseconds >= 1000U) {
        milliseconds = 999U;
    }
    return (BYTE)((milliseconds / 10U) + ((second % 2U) * 100U));
}

WASM_EXPORT void FatUnpackDosCreationMsec(BYTE creation_msec, ULONG *out_sec_ms) {
    if (out_sec_ms == NULL) {
        return;
    }
    out_sec_ms[0] = (ULONG)(creation_msec / 100U);
    out_sec_ms[1] = (ULONG)((creation_msec % 100U) * 10U);
}

WASM_EXPORT void FatBuildDirent(
    BYTE *dirent,
    const BYTE *name11,
    BYTE attr,
    BYTE nt_byte,
    ULONG first_cluster,
    ULONG file_size,
    USHORT dos_time,
    USHORT dos_date,
    ULONG is_fat32
) {
    if (dirent == NULL || name11 == NULL) {
        return;
    }

    ff_zero(dirent, FAT_SIZEOF_DIRENT);
    ff_copy(&dirent[0], name11, 11U);
    dirent[11] = attr;
    dirent[12] = nt_byte;
    dirent[13] = 0U;

    /* CreationTime, LastAccessDate, LastWriteTime. */
    ff_write_u16_le(&dirent[14], dos_time);
    ff_write_u16_le(&dirent[16], dos_date);
    ff_write_u16_le(&dirent[18], dos_date);
    ff_write_u16_le(&dirent[22], dos_time);
    ff_write_u16_le(&dirent[24], dos_date);

    FatDirentSetFirstCluster(dirent, first_cluster, is_fat32);
    FatDirentSetFileSize(dirent, file_size);
}
