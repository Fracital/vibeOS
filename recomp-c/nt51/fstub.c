/*
 * NT 5.1 (Windows XP) Fstub (base/ntos/fstub)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/fstub/fstub.h:     INTERNAL_DISK_GEOMETRY
 *   - base/ntos/fstub/drivesup.h:  BOOTABLE_PARTITION..OTHER_PARTITION
 *   - base/ntos/fstub/efi.h:       EFI_PARTITION_TABLE_SIGNATURE,
 *                                  EFI_PARTITION_TABLE_REVISION,
 *                                  EFI_MBR_PARTITION_TYPE,
 *                                  EFI_PARTITION_ENTRY (128 bytes),
 *                                  EFI_PARTITION_HEADER (92 bytes),
 *                                  MBR_PARTITION_RECORD (16 bytes),
 *                                  MASTER_BOOT_RECORD (512 bytes),
 *                                  MBR_SIGNATURE (0xAA55)
 *   - base/ntos/fstub/ex.h:        PARTITION_ENTRY_SIZE (128),
 *                                  MIN_PARTITION_COUNT (128),
 *                                  PRIMARY_PARTITION_TABLE / BACKUP_PARTITION_TABLE,
 *                                  ROUND_TO, IS_NULL_GUID
 *   - base/ntos/fstub/drivesup.c:  HalExamineMBR (0x54 Ontrack / 0x55 EZDrive),
 *                                  HalpCalculateChsValues,
 *                                  IoReadPartitionTable (MBR + extended EBR chain),
 *                                  FstubFixupEfiPartition,
 *                                  HalpIsValidPartitionEntry
 *   - base/ntos/fstub/ex.c:        FstubDetectPartitionStyle,
 *                                  FstubAdjustPartitionCount,
 *                                  FstubReadHeaderEFI,
 *                                  FstubReadPartitionTableEFI,
 *                                  FstubReadPartitionTableMBR,
 *                                  IoReadPartitionTableEx
 *   - base/ntos/fstub/translate.c: xHalGetInterruptTranslator bus check
 *   - base/ntos/rtl/checksum.c:    RtlComputeCrc32 (ISO 3309 / RFC 1952)
 *   - public/sdk/inc/ntdddisk.h:   PARTITION_* types, IsRecognizedPartition,
 *                                  IsContainerPartition, IsFTPartition,
 *                                  PARTITION_STYLE, GPT attributes
 *   - public/sdk/inc/ntstatus.h:   NTSTATUS codes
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
typedef int8_t   CCHAR;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t ULONG32;
typedef uint32_t NTSTATUS;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;
typedef uint64_t ULONG64;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000U)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001U)
#define STATUS_NOT_IMPLEMENTED        ((NTSTATUS)0xC0000002U)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000DU)
#define STATUS_DISK_CORRUPT_ERROR     ((NTSTATUS)0xC0000032U)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023U)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009AU)
#define STATUS_NOT_SUPPORTED          ((NTSTATUS)0xC00000BBU)

/* ---- Partition constants (public/sdk/inc/ntdddisk.h, efi.h, ex.h) ---- */

#define PARTITION_ENTRY_UNUSED    ((BYTE)0x00)
#define PARTITION_FAT_12          ((BYTE)0x01)
#define PARTITION_XENIX_1         ((BYTE)0x02)
#define PARTITION_XENIX_2         ((BYTE)0x03)
#define PARTITION_FAT_16          ((BYTE)0x04)
#define PARTITION_EXTENDED        ((BYTE)0x05)
#define PARTITION_HUGE            ((BYTE)0x06)
#define PARTITION_IFS             ((BYTE)0x07)
#define PARTITION_OS2BOOTMGR      ((BYTE)0x0A)
#define PARTITION_FAT32           ((BYTE)0x0B)
#define PARTITION_FAT32_XINT13    ((BYTE)0x0C)
#define PARTITION_XINT13          ((BYTE)0x0E)
#define PARTITION_XINT13_EXTENDED ((BYTE)0x0F)
#define PARTITION_PREP            ((BYTE)0x41)
#define PARTITION_LDM             ((BYTE)0x42)
#define PARTITION_UNIX            ((BYTE)0x63)

#define VALID_NTFT                ((BYTE)0xC0)
#define PARTITION_NTFT            ((BYTE)0x80)
#define PARTITION_ACTIVE_FLAG     ((BYTE)0x80)

#define EFI_MBR_PARTITION_TYPE    ((BYTE)0xEE)

#define BOOTABLE_PARTITION        0U
#define PRIMARY_PARTITION         1U
#define LOGICAL_PARTITION         2U
#define FT_PARTITION              3U
#define OTHER_PARTITION           4U
#define GPT_PARTITION             5U

#define PARTITION_STYLE_MBR       0U
#define PARTITION_STYLE_GPT       1U
#define PARTITION_STYLE_RAW       2U

#define PRIMARY_PARTITION_TABLE   0U
#define BACKUP_PARTITION_TABLE    1U

#define MBR_SIGNATURE             ((USHORT)0xAA55U)
#define BOOT_SIGNATURE_OFFSET     510U
#define MBR_DISK_SIG_OFFSET       440U
#define MBR_TABLE_OFFSET          446U
#define MAX_MBR_PARTITIONS        4U

#define EFI_PARTITION_TABLE_SIGNATURE 0x5452415020494645ULL /* "EFI PART" */
#define EFI_PARTITION_TABLE_REVISION  0x00010000U
#define EFI_PARTITION_HEADER_SIZE     92U
#define PARTITION_ENTRY_SIZE          128U
#define MIN_PARTITION_COUNT           128U
#define MAX_LAYOUT_PARTITIONS         128U
#define MAX_EBR_HOPS                  64U

#define FSTUB_VIRTUAL_DISK_BYTES      (256U * 512U) /* 128 KiB static disk buffer */
#define FSTUB_SCRATCH_BYTES           4096U

/* Interface types from wdm.h for translate.c */
#define INTERFACE_TYPE_UNDEFINED      0xFFFFFFFFU
#define INTERFACE_TYPE_ISA            1U
#define INTERFACE_TYPE_EISA           2U
#define INTERFACE_TYPE_MICROCHANNEL   3U

/* ---- On-disk packed structures (efi.h) ---- */

typedef struct __attribute__((packed)) _FSTUB_GUID {
    ULONG  Data1;
    USHORT Data2;
    USHORT Data3;
    BYTE   Data4[8];
} FSTUB_GUID;

typedef struct __attribute__((packed)) _EFI_PARTITION_ENTRY {
    FSTUB_GUID PartitionType;
    FSTUB_GUID UniquePartition;
    ULONG64    StartingLBA;
    ULONG64    EndingLBA;
    ULONG64    Attributes;
    WCHAR      Name[36];
} EFI_PARTITION_ENTRY;

typedef struct __attribute__((packed)) _EFI_PARTITION_HEADER {
    ULONG64    Signature;
    ULONG32    Revision;
    ULONG32    HeaderSize;
    ULONG32    HeaderCRC32;
    ULONG32    Reserved;
    ULONG64    MyLBA;
    ULONG64    AlternateLBA;
    ULONG64    FirstUsableLBA;
    ULONG64    LastUsableLBA;
    FSTUB_GUID DiskGUID;
    ULONG64    PartitionEntryLBA;
    ULONG32    NumberOfEntries;
    ULONG32    SizeOfPartitionEntry;
    ULONG32    PartitionEntryCRC32;
} EFI_PARTITION_HEADER;

typedef struct __attribute__((packed)) _MBR_PARTITION_RECORD {
    BYTE    BootIndicator;
    BYTE    StartHead;
    BYTE    StartSector;
    BYTE    StartTrack;
    BYTE    OSIndicator;
    BYTE    EndHead;
    BYTE    EndSector;
    BYTE    EndTrack;
    ULONG32 StartingLBA;
    ULONG32 SizeInLBA;
} MBR_PARTITION_RECORD;

typedef struct __attribute__((packed)) _MASTER_BOOT_RECORD {
    BYTE                 BootStrapCode[440];
    ULONG32              DiskSignature;
    USHORT               Unused;
    MBR_PARTITION_RECORD Partition[MAX_MBR_PARTITIONS];
    USHORT               Signature;
} MASTER_BOOT_RECORD;

/* Compile-time layout checks matching NT 5.1 efi.h C_ASSERTs */
_Static_assert(sizeof(EFI_PARTITION_ENTRY) == 128U, "EFI_PARTITION_ENTRY size");
_Static_assert(sizeof(EFI_PARTITION_HEADER) == 92U, "EFI_PARTITION_HEADER size");
_Static_assert(sizeof(MBR_PARTITION_RECORD) == 16U, "MBR_PARTITION_RECORD size");
_Static_assert(sizeof(MASTER_BOOT_RECORD) == 512U, "MASTER_BOOT_RECORD size");

/* ---- In-memory drive layout structures (ntdddisk.h, fstub.h) ---- */

typedef struct _DISK_GEOMETRY {
    LONGLONG Cylinders;
    ULONG    MediaType;
    ULONG    TracksPerCylinder;
    ULONG    SectorsPerTrack;
    ULONG    BytesPerSector;
} DISK_GEOMETRY;

typedef struct _INTERNAL_DISK_GEOMETRY {
    DISK_GEOMETRY Geometry;
    LONGLONG      DiskSize;
} INTERNAL_DISK_GEOMETRY;

typedef struct _PARTITION_INFORMATION {
    LONGLONG StartingOffset;
    LONGLONG PartitionLength;
    ULONG    HiddenSectors;
    ULONG    PartitionNumber;
    BYTE     PartitionType;
    BOOLEAN  BootIndicator;
    BOOLEAN  RecognizedPartition;
    BOOLEAN  RewritePartition;
} PARTITION_INFORMATION;

typedef struct _DRIVE_LAYOUT_INFORMATION {
    ULONG                 PartitionCount;
    ULONG                 Signature;
    PARTITION_INFORMATION PartitionEntry[MAX_LAYOUT_PARTITIONS];
} DRIVE_LAYOUT_INFORMATION;

typedef struct _PARTITION_INFORMATION_MBR {
    BYTE    PartitionType;
    BOOLEAN BootIndicator;
    BOOLEAN RecognizedPartition;
    BYTE    Reserved;
    ULONG   HiddenSectors;
} PARTITION_INFORMATION_MBR;

typedef struct _PARTITION_INFORMATION_GPT {
    FSTUB_GUID PartitionType;
    FSTUB_GUID PartitionId;
    ULONG64    Attributes;
    WCHAR      Name[36];
} PARTITION_INFORMATION_GPT;

typedef struct _PARTITION_INFORMATION_EX {
    ULONG    PartitionStyle;
    LONGLONG StartingOffset;
    LONGLONG PartitionLength;
    ULONG    PartitionNumber;
    BOOLEAN  RewritePartition;
    BYTE     Pad[3];
    union {
        PARTITION_INFORMATION_MBR Mbr;
        PARTITION_INFORMATION_GPT Gpt;
    } u;
} PARTITION_INFORMATION_EX;

typedef struct _DRIVE_LAYOUT_INFORMATION_EX {
    ULONG PartitionStyle;
    ULONG PartitionCount;
    union {
        struct {
            ULONG Signature;
        } Mbr;
        struct {
            FSTUB_GUID DiskId;
            LONGLONG   StartingUsableOffset;
            LONGLONG   UsableLength;
            ULONG      MaxPartitionCount;
        } Gpt;
    } u;
    PARTITION_INFORMATION_EX PartitionEntry[MAX_LAYOUT_PARTITIONS];
} DRIVE_LAYOUT_INFORMATION_EX;

/* ---- Static pools (zero heap, zero imports) ---- */

static uint32_t g_crc32_table[256];
static uint8_t  g_crc32_ready = 0;

static uint8_t g_scratch_buf[FSTUB_SCRATCH_BYTES];
static uint8_t g_virtual_disk[FSTUB_VIRTUAL_DISK_BYTES];
static uint32_t g_disk_sector_size = 512U;
static uint64_t g_disk_sector_count = FSTUB_VIRTUAL_DISK_BYTES / 512U;

static INTERNAL_DISK_GEOMETRY      g_geometry;
static DRIVE_LAYOUT_INFORMATION    g_layout;
static DRIVE_LAYOUT_INFORMATION_EX g_layout_ex;
static EFI_PARTITION_HEADER        g_gpt_header;
static EFI_PARTITION_ENTRY         g_gpt_entries[MAX_LAYOUT_PARTITIONS];

static uint32_t g_last_ebr_hops = 0;
static uint8_t  g_last_ebr_loop_detected = 0;
static uint64_t g_ebr_visited[MAX_EBR_HOPS];

/* ---- Freestanding memory helpers ---- */

static void fstub_zero(void *dst, size_t len) {
    uint8_t *p = (uint8_t *)dst;
    for (size_t i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void fstub_copy(void *dst, const void *src, size_t len) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (size_t i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint64_t read_le64(const uint8_t *p) {
    return (uint64_t)read_le32(p) | ((uint64_t)read_le32(p + 4) << 32);
}

static void write_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static void write_le64(uint8_t *p, uint64_t v) {
    write_le32(p, (uint32_t)(v & 0xFFFFFFFFULL));
    write_le32(p + 4, (uint32_t)(v >> 32));
}

static uint32_t is_valid_sector_size(uint32_t sector_size) {
    if (sector_size < 512U || sector_size > FSTUB_SCRATCH_BYTES) {
        return 0;
    }
    return (sector_size & (sector_size - 1U)) == 0U;
}

static uint64_t round_up_u64(uint64_t val, uint64_t factor) {
    if (factor == 0) {
        return val;
    }
    return ((val + factor - 1ULL) / factor) * factor;
}

/* ---- CRC32 (base/ntos/rtl/checksum.c: RtlComputeCrc32) ---- */

static void ensure_crc32_table(void) {
    if (g_crc32_ready) {
        return;
    }
    for (uint32_t i = 0; i < 256U; i++) {
        uint32_t c = i;
        for (uint32_t j = 0; j < 8U; j++) {
            if (c & 1U) {
                c = 0xEDB88320U ^ (c >> 1);
            } else {
                c >>= 1;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = 1;
}

WASM_EXPORT
uint32_t fstub_crc32(uint32_t partial_crc, const uint8_t *buffer, uint32_t length) {
    ensure_crc32_table();
    if (!buffer) {
        return partial_crc;
    }
    uint32_t crc = partial_crc ^ 0xFFFFFFFFU;
    for (uint32_t i = 0; i < length; i++) {
        crc = g_crc32_table[(crc ^ buffer[i]) & 0xFFU] ^ (crc >> 8);
    }
    return crc ^ 0xFFFFFFFFU;
}

/* ---- Partition type macros (public/sdk/inc/ntdddisk.h) ---- */

WASM_EXPORT
uint32_t fstub_is_recognized_partition(BYTE partition_type) {
    if ((partition_type & PARTITION_NTFT) != 0) {
        BYTE base = (BYTE)(partition_type & (BYTE)(~VALID_NTFT));
        if (base == PARTITION_FAT_12 ||
            base == PARTITION_IFS ||
            base == PARTITION_HUGE ||
            base == PARTITION_FAT32 ||
            base == PARTITION_FAT32_XINT13 ||
            base == PARTITION_XINT13) {
            return 1U;
        }
    }
    return (partition_type == PARTITION_FAT_12 ||
            partition_type == PARTITION_FAT_16 ||
            partition_type == PARTITION_IFS ||
            partition_type == PARTITION_HUGE ||
            partition_type == PARTITION_FAT32 ||
            partition_type == PARTITION_FAT32_XINT13 ||
            partition_type == PARTITION_XINT13) ? 1U : 0U;
}

WASM_EXPORT
uint32_t fstub_is_container_partition(BYTE partition_type) {
    return (partition_type == PARTITION_EXTENDED ||
            partition_type == PARTITION_XINT13_EXTENDED) ? 1U : 0U;
}

WASM_EXPORT
uint32_t fstub_is_ft_partition(BYTE partition_type) {
    return ((partition_type & PARTITION_NTFT) != 0 &&
            fstub_is_recognized_partition(partition_type)) ? 1U : 0U;
}

WASM_EXPORT
uint32_t fstub_classify_partition(BYTE partition_type, BYTE boot_indicator, BYTE is_logical) {
    if (partition_type == EFI_MBR_PARTITION_TYPE) {
        return GPT_PARTITION;
    }
    if (fstub_is_ft_partition(partition_type)) {
        return FT_PARTITION;
    }
    if (is_logical) {
        return LOGICAL_PARTITION;
    }
    if ((boot_indicator & PARTITION_ACTIVE_FLAG) != 0 &&
        fstub_is_recognized_partition(partition_type)) {
        return BOOTABLE_PARTITION;
    }
    if (fstub_is_recognized_partition(partition_type)) {
        return PRIMARY_PARTITION;
    }
    return OTHER_PARTITION;
}

/* ---- Disk geometry & sector math (fstub.h, ex.c) ---- */

WASM_EXPORT
int32_t fstub_sector_shift_count(uint32_t sector_size) {
    if (sector_size == 0 || (sector_size & (sector_size - 1U)) != 0) {
        return -1;
    }
    int32_t shift = 0;
    while ((sector_size >> shift) > 1U) {
        shift++;
    }
    return shift;
}

WASM_EXPORT
NTSTATUS fstub_set_geometry(
    uint64_t cylinders,
    uint32_t media_type,
    uint32_t tracks_per_cylinder,
    uint32_t sectors_per_track,
    uint32_t bytes_per_sector
) {
    if (!is_valid_sector_size(bytes_per_sector) ||
        tracks_per_cylinder == 0 ||
        sectors_per_track == 0 ||
        cylinders == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    uint64_t sectors_per_cyl = (uint64_t)tracks_per_cylinder * (uint64_t)sectors_per_track;
    uint64_t total_sectors = cylinders * sectors_per_cyl;
    uint64_t disk_size = total_sectors * (uint64_t)bytes_per_sector;

    g_geometry.Geometry.Cylinders = (LONGLONG)cylinders;
    g_geometry.Geometry.MediaType = media_type;
    g_geometry.Geometry.TracksPerCylinder = tracks_per_cylinder;
    g_geometry.Geometry.SectorsPerTrack = sectors_per_track;
    g_geometry.Geometry.BytesPerSector = bytes_per_sector;
    g_geometry.DiskSize = (LONGLONG)disk_size;

    g_disk_sector_size = bytes_per_sector;
    g_disk_sector_count = total_sectors;
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t fstub_get_geometry_ptr(void) {
    return (uint32_t)(uintptr_t)&g_geometry;
}

WASM_EXPORT
uint64_t fstub_get_disk_size(void) {
    return (uint64_t)g_geometry.DiskSize;
}

WASM_EXPORT
uint64_t fstub_get_sector_count(void) {
    return g_disk_sector_count;
}

WASM_EXPORT
uint32_t fstub_get_sector_size(void) {
    return g_disk_sector_size;
}

/* Exact port of FstubAdjustPartitionCount (ex.c:2198) */
WASM_EXPORT
uint32_t fstub_adjust_partition_count(uint32_t sector_size, uint32_t partition_count) {
    if (sector_size == 0) {
        return 0;
    }
    uint32_t count = partition_count < MIN_PARTITION_COUNT ? MIN_PARTITION_COUNT : partition_count;
    uint64_t bytes = round_up_u64((uint64_t)PARTITION_ENTRY_SIZE * (uint64_t)count, (uint64_t)sector_size);
    return (uint32_t)(bytes / (uint64_t)PARTITION_ENTRY_SIZE);
}

/* ---- CHS <-> LBA conversion (drivesup.c: HalpCalculateChsValues) ---- */

WASM_EXPORT
void fstub_pack_chs(uint32_t cyl, uint32_t head, uint32_t sec_1based, uint8_t *out_chs3) {
    if (!out_chs3) {
        return;
    }
    if (cyl > 1023U) {
        cyl = 1023U;
    }
    if (head > 255U) {
        head = 255U;
    }
    if (sec_1based < 1U) {
        sec_1based = 1U;
    }
    if (sec_1based > 63U) {
        sec_1based = 63U;
    }
    out_chs3[0] = (uint8_t)head;
    out_chs3[1] = (uint8_t)((sec_1based & 0x3FU) | ((cyl >> 2) & 0xC0U));
    out_chs3[2] = (uint8_t)(cyl & 0xFFU);
}

WASM_EXPORT
void fstub_unpack_chs(const uint8_t *chs3, uint32_t *out_cyl, uint32_t *out_head, uint32_t *out_sec) {
    if (!chs3) {
        return;
    }
    uint32_t head = chs3[0];
    uint32_t sec = (uint32_t)(chs3[1] & 0x3FU);
    uint32_t cyl = (uint32_t)chs3[2] | (((uint32_t)(chs3[1] & 0xC0U)) << 2);
    if (out_cyl) {
        *out_cyl = cyl;
    }
    if (out_head) {
        *out_head = head;
    }
    if (out_sec) {
        *out_sec = sec;
    }
}

WASM_EXPORT
uint32_t fstub_chs_to_lba(
    uint32_t cyl,
    uint32_t head,
    uint32_t sec_1based,
    uint32_t sectors_per_track,
    uint32_t heads
) {
    if (sectors_per_track == 0 || heads == 0 || sec_1based == 0 ||
        head >= heads || sec_1based > sectors_per_track) {
        return 0xFFFFFFFFU;
    }
    return ((cyl * heads) + head) * sectors_per_track + (sec_1based - 1U);
}

WASM_EXPORT
NTSTATUS fstub_lba_to_chs(
    uint32_t lba,
    uint32_t sectors_per_track,
    uint32_t heads,
    uint32_t conventional_cylinders,
    uint8_t *out_chs3
) {
    if (!out_chs3 || sectors_per_track == 0 || heads == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    if (conventional_cylinders == 0) {
        conventional_cylinders = 1024U;
    }
    uint32_t sectors_per_cyl = sectors_per_track * heads;
    uint32_t cyl = lba / sectors_per_cyl;
    uint32_t rem = lba % sectors_per_cyl;
    uint32_t head = rem / sectors_per_track;
    uint32_t sec = (rem % sectors_per_track) + 1U;
    if (cyl >= conventional_cylinders) {
        cyl = conventional_cylinders - 1U;
    }
    fstub_pack_chs(cyl, head, sec, out_chs3);
    return STATUS_SUCCESS;
}

/* Exact port of HalpCalculateChsValues (drivesup.c:567) */
WASM_EXPORT
NTSTATUS fstub_calculate_chs_values(
    uint64_t part_offset_bytes,
    uint64_t part_length_bytes,
    uint32_t shift_count,
    uint32_t sectors_per_track,
    uint32_t number_of_tracks,
    uint32_t conventional_cylinders,
    uint8_t *out_desc16
) {
    if (!out_desc16 || sectors_per_track == 0 || number_of_tracks == 0 || shift_count >= 64U) {
        return STATUS_INVALID_PARAMETER;
    }
    uint32_t sectors_per_cyl = sectors_per_track * number_of_tracks;
    uint32_t start_sector = (uint32_t)(part_offset_bytes >> shift_count);
    uint32_t sector_count = (uint32_t)(part_length_bytes >> shift_count);
    uint32_t end_sector = sector_count > 0 ? (start_sector + sector_count - 1U) : start_sector;

    uint32_t start_c = start_sector / sectors_per_cyl;
    uint32_t end_c = end_sector / sectors_per_cyl;

    if (conventional_cylinders == 0) {
        conventional_cylinders = 1024U;
    }
    if (start_c >= conventional_cylinders) {
        start_c = conventional_cylinders - 1U;
    }
    if (end_c >= conventional_cylinders) {
        end_c = conventional_cylinders - 1U;
    }

    uint32_t rem = start_sector % sectors_per_cyl;
    uint32_t start_h = rem / sectors_per_track;
    uint32_t start_s = rem % sectors_per_track;

    rem = end_sector % sectors_per_cyl;
    uint32_t end_h = rem / sectors_per_track;
    uint32_t end_s = rem % sectors_per_track;

    /* MBR_PARTITION_RECORD CHS fields: head(1/5), sector+cyl_hi(2/6), cyl_lo(3/7) */
    out_desc16[1] = (uint8_t)start_h;
    out_desc16[2] = (uint8_t)(((start_s + 1U) & 0x3FU) | ((start_c >> 2) & 0xC0U));
    out_desc16[3] = (uint8_t)(start_c & 0xFFU);

    out_desc16[5] = (uint8_t)end_h;
    out_desc16[6] = (uint8_t)(((end_s + 1U) & 0x3FU) | ((end_c >> 2) & 0xC0U));
    out_desc16[7] = (uint8_t)(end_c & 0xFFU);
    return STATUS_SUCCESS;
}

/* ---- MBR helpers (drivesup.c, efi.h, ex.c) ---- */

WASM_EXPORT
uint32_t fstub_mbr_validate(const uint8_t *sector512) {
    if (!sector512) {
        return 0U;
    }
    return read_le16(sector512 + BOOT_SIGNATURE_OFFSET) == MBR_SIGNATURE ? 1U : 0U;
}

WASM_EXPORT
uint32_t fstub_mbr_get_disk_signature(const uint8_t *sector512) {
    if (!sector512) {
        return 0U;
    }
    return read_le32(sector512 + MBR_DISK_SIG_OFFSET);
}

WASM_EXPORT
void fstub_mbr_set_disk_signature(uint8_t *sector512, uint32_t signature) {
    if (!sector512) {
        return;
    }
    write_le32(sector512 + MBR_DISK_SIG_OFFSET, signature);
}

/* Exact port of FstubDetectPartitionStyle (ex.c:1241) */
WASM_EXPORT
uint32_t fstub_mbr_detect_partition_style(const uint8_t *sector512) {
    if (!fstub_mbr_validate(sector512)) {
        return PARTITION_STYLE_RAW;
    }
    const uint8_t *p = sector512 + MBR_TABLE_OFFSET;
    BYTE t0 = p[0 * 16U + 4U];
    BYTE t1 = p[1 * 16U + 4U];
    BYTE t2 = p[2 * 16U + 4U];
    BYTE t3 = p[3 * 16U + 4U];

    if (t0 == EFI_MBR_PARTITION_TYPE && t1 == 0 && t2 == 0 && t3 == 0) {
        return PARTITION_STYLE_GPT;
    }
    return PARTITION_STYLE_MBR;
}

/* HalExamineMBR check for Ontrack DM (0x54) and EZDrive (0x55) */
WASM_EXPORT
uint32_t fstub_mbr_has_ezdrive(const uint8_t *sector512) {
    if (!fstub_mbr_validate(sector512)) {
        return 0U;
    }
    BYTE t0 = sector512[MBR_TABLE_OFFSET + 4U];
    return (t0 == 0x55U) ? 1U : 0U;
}

WASM_EXPORT
uint32_t fstub_mbr_has_ontrack_dm(const uint8_t *sector512) {
    if (!fstub_mbr_validate(sector512)) {
        return 0U;
    }
    BYTE t0 = sector512[MBR_TABLE_OFFSET + 4U];
    return (t0 == 0x54U) ? 1U : 0U;
}

/* Exact port of FstubFixupEfiPartition (drivesup.c:3606) */
WASM_EXPORT
void fstub_mbr_fixup_efi_partition(uint8_t *entry16, uint64_t max_sector) {
    if (!entry16) {
        return;
    }
    uint32_t start = read_le32(entry16 + 8U);
    uint32_t len = read_le32(entry16 + 12U);
    uint64_t end = (uint64_t)start + (uint64_t)len;
    if (end > max_sector) {
        uint64_t fixed = (max_sector > (uint64_t)start) ? (max_sector - (uint64_t)start) : 0ULL;
        if (fixed > 0xFFFFFFFFULL) {
            fixed = 0xFFFFFFFFULL;
        }
        write_le32(entry16 + 12U, (uint32_t)fixed);
    }
}

/* Exact port of HalpIsValidPartitionEntry (drivesup.c:3650) */
WASM_EXPORT
uint32_t fstub_mbr_is_valid_entry(const uint8_t *entry16, uint64_t max_offset, uint64_t max_sector) {
    if (!entry16) {
        return 0U;
    }
    BYTE type = entry16[4U];
    if (type == PARTITION_ENTRY_UNUSED) {
        return 1U;
    }
    uint32_t start = read_le32(entry16 + 8U);
    uint32_t len = read_le32(entry16 + 12U);
    uint64_t end = (uint64_t)start + (uint64_t)len;
    if (end > max_sector) {
        return 0U;
    }
    if ((uint64_t)start > max_offset) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT
void fstub_mbr_init_empty(uint8_t *sector512, uint32_t signature) {
    if (!sector512) {
        return;
    }
    fstub_zero(sector512, 512U);
    write_le32(sector512 + MBR_DISK_SIG_OFFSET, signature);
    write_le16(sector512 + BOOT_SIGNATURE_OFFSET, MBR_SIGNATURE);
}

WASM_EXPORT
NTSTATUS fstub_mbr_write_entry(
    uint8_t *sector512,
    uint32_t index,
    BYTE boot_flag,
    BYTE os_type,
    uint32_t start_lba,
    uint32_t size_lba,
    uint32_t sectors_per_track,
    uint32_t heads,
    uint32_t conventional_cylinders
) {
    if (!sector512 || index >= MAX_MBR_PARTITIONS) {
        return STATUS_INVALID_PARAMETER;
    }
    uint8_t *e = sector512 + MBR_TABLE_OFFSET + index * 16U;
    fstub_zero(e, 16U);
    e[0] = boot_flag;
    e[4] = os_type;
    write_le32(e + 8U, start_lba);
    write_le32(e + 12U, size_lba);

    if (os_type != PARTITION_ENTRY_UNUSED && sectors_per_track > 0 && heads > 0) {
        uint8_t chs_start[3];
        uint8_t chs_end[3];
        uint32_t end_lba = size_lba > 0 ? (start_lba + size_lba - 1U) : start_lba;
        fstub_lba_to_chs(start_lba, sectors_per_track, heads, conventional_cylinders, chs_start);
        fstub_lba_to_chs(end_lba, sectors_per_track, heads, conventional_cylinders, chs_end);
        e[1] = chs_start[0];
        e[2] = chs_start[1];
        e[3] = chs_start[2];
        e[5] = chs_end[0];
        e[6] = chs_end[1];
        e[7] = chs_end[2];
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS fstub_mbr_read_entry(const uint8_t *sector512, uint32_t index, uint8_t *out_entry16) {
    if (!sector512 || !out_entry16 || index >= MAX_MBR_PARTITIONS) {
        return STATUS_INVALID_PARAMETER;
    }
    fstub_copy(out_entry16, sector512 + MBR_TABLE_OFFSET + index * 16U, 16U);
    return STATUS_SUCCESS;
}

/* ---- Virtual disk buffer for multi-sector EBR / GPT reading ---- */

WASM_EXPORT
void fstub_disk_reset(void) {
    fstub_zero(g_virtual_disk, sizeof(g_virtual_disk));
    g_disk_sector_size = 512U;
    g_disk_sector_count = FSTUB_VIRTUAL_DISK_BYTES / 512U;
    g_last_ebr_hops = 0;
    g_last_ebr_loop_detected = 0;
}

WASM_EXPORT
uint32_t fstub_disk_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_virtual_disk;
}

WASM_EXPORT
uint32_t fstub_disk_get_buf_capacity(void) {
    return FSTUB_VIRTUAL_DISK_BYTES;
}

WASM_EXPORT
NTSTATUS fstub_disk_set_sector_size(uint32_t sector_size) {
    if (!is_valid_sector_size(sector_size)) {
        return STATUS_INVALID_PARAMETER;
    }
    g_disk_sector_size = sector_size;
    g_disk_sector_count = FSTUB_VIRTUAL_DISK_BYTES / sector_size;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS fstub_disk_write_sector(uint32_t lba, const uint8_t *src) {
    if (!src) {
        return STATUS_INVALID_PARAMETER;
    }
    uint64_t off = (uint64_t)lba * (uint64_t)g_disk_sector_size;
    if (off + g_disk_sector_size > FSTUB_VIRTUAL_DISK_BYTES) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    fstub_copy(g_virtual_disk + off, src, g_disk_sector_size);
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS fstub_disk_read_sector(uint32_t lba, uint8_t *dst) {
    if (!dst) {
        return STATUS_INVALID_PARAMETER;
    }
    uint64_t off = (uint64_t)lba * (uint64_t)g_disk_sector_size;
    if (off + g_disk_sector_size > FSTUB_VIRTUAL_DISK_BYTES) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    fstub_copy(dst, g_virtual_disk + off, g_disk_sector_size);
    return STATUS_SUCCESS;
}

/* ---- Layout sync helper ---- */

static void sync_layout_to_ex(void) {
    fstub_zero(&g_layout_ex, sizeof(g_layout_ex));
    g_layout_ex.PartitionStyle = PARTITION_STYLE_MBR;
    g_layout_ex.PartitionCount = g_layout.PartitionCount;
    g_layout_ex.u.Mbr.Signature = g_layout.Signature;
    for (ULONG i = 0; i < g_layout.PartitionCount && i < MAX_LAYOUT_PARTITIONS; i++) {
        PARTITION_INFORMATION *src = &g_layout.PartitionEntry[i];
        PARTITION_INFORMATION_EX *dst = &g_layout_ex.PartitionEntry[i];
        dst->PartitionStyle = PARTITION_STYLE_MBR;
        dst->StartingOffset = src->StartingOffset;
        dst->PartitionLength = src->PartitionLength;
        dst->PartitionNumber = src->PartitionNumber;
        dst->RewritePartition = src->RewritePartition;
        dst->u.Mbr.PartitionType = src->PartitionType;
        dst->u.Mbr.BootIndicator = src->BootIndicator;
        dst->u.Mbr.RecognizedPartition = src->RecognizedPartition;
        dst->u.Mbr.HiddenSectors = src->HiddenSectors;
    }
}

/* ---- Parse single MBR buffer into g_layout/g_layout_ex ---- */

WASM_EXPORT
int32_t fstub_mbr_parse(
    const uint8_t *sector512,
    uint32_t sector_size,
    uint64_t max_disk_sectors,
    BYTE recognized_only
) {
    if (!sector512 || !is_valid_sector_size(sector_size)) {
        return -1;
    }
    if (!fstub_mbr_validate(sector512)) {
        return -2;
    }
    fstub_zero(&g_layout, sizeof(g_layout));
    g_layout.Signature = read_le32(sector512 + MBR_DISK_SIG_OFFSET);

    uint64_t max_sector = max_disk_sectors * 2ULL;
    uint32_t container_count = 0;
    uint32_t out_count = 0;

    for (uint32_t i = 0; i < MAX_MBR_PARTITIONS; i++) {
        uint8_t entry[16];
        fstub_copy(entry, sector512 + MBR_TABLE_OFFSET + i * 16U, 16U);

        if (entry[4] == EFI_MBR_PARTITION_TYPE) {
            fstub_mbr_fixup_efi_partition(entry, max_disk_sectors);
        }
        if (!fstub_mbr_is_valid_entry(entry, max_disk_sectors, max_sector)) {
            return -3;
        }
        if (fstub_is_container_partition(entry[4])) {
            container_count++;
            if (container_count > 1U) {
                return -4;
            }
        }
        if (recognized_only) {
            if (entry[4] == PARTITION_ENTRY_UNUSED || fstub_is_container_partition(entry[4])) {
                continue;
            }
        }
        PARTITION_INFORMATION *pi = &g_layout.PartitionEntry[out_count];
        pi->PartitionType = entry[4];
        pi->RewritePartition = FALSE;
        pi->PartitionNumber = out_count + 1U;
        if (entry[4] != PARTITION_ENTRY_UNUSED) {
            uint32_t start = read_le32(entry + 8U);
            uint32_t len = read_le32(entry + 12U);
            pi->BootIndicator = (entry[0] & PARTITION_ACTIVE_FLAG) ? TRUE : FALSE;
            pi->RecognizedPartition = fstub_is_container_partition(entry[4]) ? FALSE : TRUE;
            pi->StartingOffset = (LONGLONG)((uint64_t)start * (uint64_t)sector_size);
            pi->PartitionLength = (LONGLONG)((uint64_t)len * (uint64_t)sector_size);
            pi->HiddenSectors = start;
        } else {
            pi->BootIndicator = FALSE;
            pi->RecognizedPartition = FALSE;
            pi->StartingOffset = 0;
            pi->PartitionLength = 0;
            pi->HiddenSectors = 0;
        }
        out_count++;
    }
    g_layout.PartitionCount = out_count;
    sync_layout_to_ex();
    return (int32_t)out_count;
}

/* ---- IoReadPartitionTable with extended EBR chain walker & loop guard (drivesup.c:1921) ---- */

WASM_EXPORT
NTSTATUS fstub_io_read_partition_table(
    uint32_t sector_size,
    uint64_t max_disk_sectors,
    BYTE return_recognized_only
) {
    if (!is_valid_sector_size(sector_size) || max_disk_sectors == 0) {
        return STATUS_INVALID_PARAMETER;
    }

    uint32_t read_size = sector_size >= 512U ? sector_size : 512U;
    if (read_size > FSTUB_VIRTUAL_DISK_BYTES) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    fstub_zero(&g_layout, sizeof(g_layout));
    g_last_ebr_hops = 0;
    g_last_ebr_loop_detected = 0;

    uint64_t max_offset = max_disk_sectors;
    uint64_t max_sector = max_disk_sectors * 2ULL;

    /* Check EZDrive hook at sector 0 -> real MBR at sector 1 */
    uint8_t found_ez = 0;
    uint64_t table_offset = 0;
    if (fstub_mbr_has_ezdrive(g_virtual_disk)) {
        found_ez = 1;
        table_offset = 512ULL;
    }

    uint64_t volume_start_offset = 0;
    uint8_t primary_table = 1;
    uint32_t part_count = 0;
    uint32_t table_counter = 0;
    uint8_t mbr_sig_found = 0;

    do {
        if (table_offset + read_size > FSTUB_VIRTUAL_DISK_BYTES) {
            break;
        }

        /* Loop guard for extended EBR chain */
        if (!primary_table) {
            for (uint32_t v = 0; v < g_last_ebr_hops; v++) {
                if (g_ebr_visited[v] == table_offset) {
                    g_last_ebr_loop_detected = 1;
                    sync_layout_to_ex();
                    return STATUS_DISK_CORRUPT_ERROR;
                }
            }
            if (g_last_ebr_hops >= MAX_EBR_HOPS) {
                g_last_ebr_loop_detected = 1;
                break;
            }
            g_ebr_visited[g_last_ebr_hops++] = table_offset;
        }

        const uint8_t *sec = g_virtual_disk + table_offset;

        if (found_ez && table_offset == 512ULL) {
            table_offset = 0;
        }

        if (!fstub_mbr_validate(sec)) {
            break;
        }
        mbr_sig_found = 1;

        if (table_offset == 0) {
            g_layout.Signature = read_le32(sec + MBR_DISK_SIG_OFFSET);
        }

        uint8_t table_valid = 1;
        uint32_t container_count = 0;
        uint8_t local_entries[MAX_MBR_PARTITIONS][16];

        for (uint32_t i = 0; i < MAX_MBR_PARTITIONS; i++) {
            fstub_copy(local_entries[i], sec + MBR_TABLE_OFFSET + i * 16U, 16U);

            if (local_entries[i][4] == EFI_MBR_PARTITION_TYPE) {
                fstub_mbr_fixup_efi_partition(local_entries[i], max_offset);
            }

            if (!fstub_mbr_is_valid_entry(local_entries[i], max_offset, max_sector) &&
                table_counter == 0) {
                table_valid = 0;
                break;
            }

            if (fstub_is_container_partition(local_entries[i][4])) {
                container_count++;
                if (container_count != 1U) {
                    table_valid = 0;
                    break;
                }
            }

            if (return_recognized_only) {
                if (local_entries[i][4] == PARTITION_ENTRY_UNUSED ||
                    fstub_is_container_partition(local_entries[i][4])) {
                    continue;
                }
            }

            if (part_count >= MAX_LAYOUT_PARTITIONS) {
                break;
            }

            PARTITION_INFORMATION *pi = &g_layout.PartitionEntry[part_count];
            pi->PartitionType = local_entries[i][4];
            pi->RewritePartition = FALSE;
            pi->PartitionNumber = part_count + 1U;

            if (local_entries[i][4] != PARTITION_ENTRY_UNUSED) {
                uint64_t base_off = fstub_is_container_partition(local_entries[i][4])
                                  ? volume_start_offset
                                  : table_offset;
                uint32_t start_lba = read_le32(local_entries[i] + 8U);
                uint32_t len_lba = read_le32(local_entries[i] + 12U);

                pi->BootIndicator = (local_entries[i][0] & PARTITION_ACTIVE_FLAG) ? TRUE : FALSE;
                pi->RecognizedPartition = fstub_is_container_partition(local_entries[i][4]) ? FALSE : TRUE;
                pi->StartingOffset = (LONGLONG)(base_off + (uint64_t)start_lba * (uint64_t)sector_size);
                pi->HiddenSectors = start_lba;
                pi->PartitionLength = (LONGLONG)((uint64_t)len_lba * (uint64_t)sector_size);
            } else {
                pi->BootIndicator = FALSE;
                pi->RecognizedPartition = FALSE;
                pi->StartingOffset = 0;
                pi->PartitionLength = 0;
                pi->HiddenSectors = 0;
            }
            part_count++;
        }

        if (!table_valid) {
            break;
        }

        /* Find single link entry for next EBR */
        uint64_t next_offset = 0;
        for (uint32_t i = 0; i < MAX_MBR_PARTITIONS; i++) {
            if (fstub_is_container_partition(local_entries[i][4])) {
                uint32_t rel_lba = read_le32(local_entries[i] + 8U);
                uint32_t ext_len = read_le32(local_entries[i] + 12U);
                next_offset = volume_start_offset + (uint64_t)rel_lba * (uint64_t)sector_size;
                if (primary_table) {
                    volume_start_offset = next_offset;
                }
                max_sector = (uint64_t)ext_len;
                break;
            }
        }

        table_offset = next_offset;
        primary_table = 0;
        table_counter++;
    } while (table_offset != 0);

    g_layout.PartitionCount = part_count;
    sync_layout_to_ex();

    if (!mbr_sig_found) {
        return STATUS_UNSUCCESSFUL;
    }
    return STATUS_SUCCESS;
}

/* ---- GPT helpers (efi.h, ex.c: FstubReadHeaderEFI, FstubReadPartitionTableEFI) ---- */

WASM_EXPORT
uint32_t fstub_gpt_is_null_guid(const uint8_t *guid16) {
    if (!guid16) {
        return 1U;
    }
    for (uint32_t i = 0; i < 16U; i++) {
        if (guid16[i] != 0) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT
NTSTATUS fstub_gpt_build_protective_mbr(uint8_t *mbr_sector512, uint64_t disk_sectors) {
    if (!mbr_sector512 || disk_sectors < 2ULL) {
        return STATUS_INVALID_PARAMETER;
    }
    fstub_mbr_init_empty(mbr_sector512, 0U);
    uint64_t span = disk_sectors - 1ULL;
    if (span > 0xFFFFFFFFULL) {
        span = 0xFFFFFFFFULL;
    }
    uint8_t *e = mbr_sector512 + MBR_TABLE_OFFSET;
    e[0] = 0x00;
    e[1] = 0x00;
    e[2] = 0x02;
    e[3] = 0x00;
    e[4] = EFI_MBR_PARTITION_TYPE;
    e[5] = 0xFF;
    e[6] = 0xFF;
    e[7] = 0xFF;
    write_le32(e + 8U, 1U);
    write_le32(e + 12U, (uint32_t)span);
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS fstub_gpt_write_entry(
    uint8_t *entry128,
    const uint8_t *type_guid16,
    const uint8_t *unique_guid16,
    uint64_t start_lba,
    uint64_t end_lba,
    uint64_t attributes,
    const uint16_t *name_utf16,
    uint32_t name_chars
) {
    if (!entry128 || !type_guid16 || !unique_guid16) {
        return STATUS_INVALID_PARAMETER;
    }
    fstub_zero(entry128, PARTITION_ENTRY_SIZE);
    fstub_copy(entry128 + 0U, type_guid16, 16U);
    fstub_copy(entry128 + 16U, unique_guid16, 16U);
    write_le64(entry128 + 32U, start_lba);
    write_le64(entry128 + 40U, end_lba);
    write_le64(entry128 + 48U, attributes);
    if (name_utf16) {
        uint32_t n = name_chars > 36U ? 36U : name_chars;
        for (uint32_t i = 0; i < n; i++) {
            write_le16(entry128 + 56U + i * 2U, name_utf16[i]);
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS fstub_gpt_build_header(
    uint8_t *header_buf,
    uint64_t my_lba,
    uint64_t alt_lba,
    uint64_t first_usable_lba,
    uint64_t last_usable_lba,
    const uint8_t *disk_guid16,
    uint64_t entry_lba,
    uint32_t num_entries,
    uint32_t entry_size,
    uint32_t entries_crc32
) {
    if (!header_buf || !disk_guid16) {
        return STATUS_INVALID_PARAMETER;
    }
    fstub_zero(header_buf, EFI_PARTITION_HEADER_SIZE);
    write_le64(header_buf + 0U, EFI_PARTITION_TABLE_SIGNATURE);
    write_le32(header_buf + 8U, EFI_PARTITION_TABLE_REVISION);
    write_le32(header_buf + 12U, EFI_PARTITION_HEADER_SIZE);
    write_le32(header_buf + 16U, 0U); /* HeaderCRC32 zeroed during compute */
    write_le32(header_buf + 20U, 0U); /* Reserved */
    write_le64(header_buf + 24U, my_lba);
    write_le64(header_buf + 32U, alt_lba);
    write_le64(header_buf + 40U, first_usable_lba);
    write_le64(header_buf + 48U, last_usable_lba);
    fstub_copy(header_buf + 56U, disk_guid16, 16U);
    write_le64(header_buf + 72U, entry_lba);
    write_le32(header_buf + 80U, num_entries);
    write_le32(header_buf + 84U, entry_size);
    write_le32(header_buf + 88U, entries_crc32);

    uint32_t hcrc = fstub_crc32(0U, header_buf, EFI_PARTITION_HEADER_SIZE);
    write_le32(header_buf + 16U, hcrc);
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS fstub_gpt_validate_header(
    const uint8_t *header_sector,
    uint32_t sector_size,
    uint64_t expected_lba
) {
    if (!header_sector || !is_valid_sector_size(sector_size)) {
        return STATUS_INVALID_PARAMETER;
    }

    uint64_t sig = read_le64(header_sector + 0U);
    uint32_t rev = read_le32(header_sector + 8U);
    uint32_t hsize = read_le32(header_sector + 12U);
    uint32_t hcrc = read_le32(header_sector + 16U);
    uint64_t my_lba = read_le64(header_sector + 24U);
    uint32_t num_entries = read_le32(header_sector + 80U);
    uint32_t entry_size = read_le32(header_sector + 84U);

    if (sig != EFI_PARTITION_TABLE_SIGNATURE ||
        rev != EFI_PARTITION_TABLE_REVISION ||
        hsize < EFI_PARTITION_HEADER_SIZE ||
        hsize > sector_size) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    /* Copy to scratch, zero HeaderCRC32, recompute ISO 3309 CRC32 */
    fstub_copy(g_scratch_buf, header_sector, hsize);
    write_le32(g_scratch_buf + 16U, 0U);
    uint32_t computed = fstub_crc32(0U, g_scratch_buf, hsize);
    if (computed != hcrc) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    if (my_lba != expected_lba) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    if (entry_size != PARTITION_ENTRY_SIZE || num_entries == 0U) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS fstub_gpt_validate_entries_crc(
    const uint8_t *header_sector,
    const uint8_t *entries_buf,
    uint32_t entries_bytes
) {
    if (!header_sector || !entries_buf) {
        return STATUS_INVALID_PARAMETER;
    }
    uint32_t num_entries = read_le32(header_sector + 80U);
    uint32_t entry_size = read_le32(header_sector + 84U);
    uint32_t expected_crc = read_le32(header_sector + 88U);

    uint64_t total_bytes = (uint64_t)num_entries * (uint64_t)entry_size;
    if (total_bytes > (uint64_t)entries_bytes) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    uint32_t actual_crc = fstub_crc32(0U, entries_buf, (uint32_t)total_bytes);
    return (actual_crc == expected_crc) ? STATUS_SUCCESS : STATUS_DISK_CORRUPT_ERROR;
}

/* Port of FstubReadHeaderEFI + FstubReadPartitionTableEFI (ex.c:2838, ex.c:3114) */
WASM_EXPORT
NTSTATUS fstub_gpt_read_partition_table(
    uint32_t sector_size,
    uint64_t disk_sectors,
    uint32_t table_which
) {
    if (!is_valid_sector_size(sector_size) || disk_sectors < 3ULL) {
        return STATUS_INVALID_PARAMETER;
    }

    uint64_t my_lba = (table_which == PRIMARY_PARTITION_TABLE) ? 1ULL : (disk_sectors - 1ULL);
    uint64_t hdr_off = my_lba * (uint64_t)sector_size;
    if (hdr_off + sector_size > FSTUB_VIRTUAL_DISK_BYTES) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    const uint8_t *hdr = g_virtual_disk + hdr_off;
    NTSTATUS st = fstub_gpt_validate_header(hdr, sector_size, my_lba);
    if (st != STATUS_SUCCESS) {
        return st;
    }

    uint32_t num_entries = read_le32(hdr + 80U);
    uint32_t entry_size = read_le32(hdr + 84U);
    uint64_t entry_lba = read_le64(hdr + 72U);
    uint32_t expected_array_crc = read_le32(hdr + 88U);

    uint64_t total_entry_bytes = (uint64_t)num_entries * (uint64_t)entry_size;
    uint64_t entry_off = entry_lba * (uint64_t)sector_size;
    if (entry_off + total_entry_bytes > FSTUB_VIRTUAL_DISK_BYTES) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    uint32_t actual_array_crc = fstub_crc32(0U, g_virtual_disk + entry_off, (uint32_t)total_entry_bytes);
    if (actual_array_crc != expected_array_crc) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    fstub_copy(&g_gpt_header, hdr, EFI_PARTITION_HEADER_SIZE);
    fstub_zero(&g_layout_ex, sizeof(g_layout_ex));

    g_layout_ex.PartitionStyle = PARTITION_STYLE_GPT;
    fstub_copy(&g_layout_ex.u.Gpt.DiskId, hdr + 56U, 16U);
    uint64_t first_usable = read_le64(hdr + 40U);
    uint64_t last_usable = read_le64(hdr + 48U);
    g_layout_ex.u.Gpt.StartingUsableOffset = (LONGLONG)(first_usable * (uint64_t)sector_size);
    g_layout_ex.u.Gpt.UsableLength = (LONGLONG)((last_usable >= first_usable ? (last_usable - first_usable) : 0ULL) * (uint64_t)sector_size);
    g_layout_ex.u.Gpt.MaxPartitionCount = num_entries;

    uint32_t out_count = 0;
    for (uint32_t i = 0; i < num_entries; i++) {
        const uint8_t *e = g_virtual_disk + entry_off + (uint64_t)i * (uint64_t)entry_size;
        if (fstub_gpt_is_null_guid(e)) {
            continue;
        }
        if (out_count >= MAX_LAYOUT_PARTITIONS) {
            break;
        }
        fstub_copy(&g_gpt_entries[out_count], e, PARTITION_ENTRY_SIZE);

        uint64_t start_lba = read_le64(e + 32U);
        uint64_t end_lba = read_le64(e + 40U);
        uint64_t attrs = read_le64(e + 48U);

        PARTITION_INFORMATION_EX *dst = &g_layout_ex.PartitionEntry[out_count];
        dst->PartitionStyle = PARTITION_STYLE_GPT;
        dst->StartingOffset = (LONGLONG)(start_lba * (uint64_t)sector_size);
        dst->PartitionLength = (LONGLONG)((end_lba >= start_lba ? (end_lba - start_lba + 1ULL) : 0ULL) * (uint64_t)sector_size);
        dst->PartitionNumber = out_count + 1U;
        dst->RewritePartition = FALSE;
        fstub_copy(&dst->u.Gpt.PartitionType, e + 0U, 16U);
        fstub_copy(&dst->u.Gpt.PartitionId, e + 16U, 16U);
        dst->u.Gpt.Attributes = attrs;
        fstub_copy(dst->u.Gpt.Name, e + 56U, sizeof(dst->u.Gpt.Name));

        out_count++;
    }
    g_layout_ex.PartitionCount = out_count;
    return STATUS_SUCCESS;
}

/* Port of IoReadPartitionTableEx (ex.c:370) */
WASM_EXPORT
NTSTATUS fstub_io_read_partition_table_ex(
    uint32_t sector_size,
    uint64_t disk_sectors,
    BYTE return_recognized_only
) {
    if (!is_valid_sector_size(sector_size) || disk_sectors == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    uint32_t style = fstub_mbr_detect_partition_style(g_virtual_disk);
    if (style == PARTITION_STYLE_GPT) {
        NTSTATUS st = fstub_gpt_read_partition_table(sector_size, disk_sectors, PRIMARY_PARTITION_TABLE);
        if (st == STATUS_SUCCESS) {
            return STATUS_SUCCESS;
        }
        st = fstub_gpt_read_partition_table(sector_size, disk_sectors, BACKUP_PARTITION_TABLE);
        if (st == STATUS_SUCCESS) {
            return STATUS_SUCCESS;
        }
    }
    return fstub_io_read_partition_table(sector_size, disk_sectors, return_recognized_only);
}

/* ---- IRQ translator helper (translate.c: xHalGetInterruptTranslator) ---- */

WASM_EXPORT
uint32_t fstub_translate_irq_is_supported_bus(uint32_t interface_type) {
    return (interface_type == INTERFACE_TYPE_EISA ||
            interface_type == INTERFACE_TYPE_ISA ||
            interface_type == INTERFACE_TYPE_MICROCHANNEL ||
            interface_type == INTERFACE_TYPE_UNDEFINED) ? 1U : 0U;
}

/* ---- Buffer / field accessors for JS wasm callers ---- */

WASM_EXPORT
uint32_t fstub_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch_buf;
}

WASM_EXPORT
uint32_t fstub_get_layout_ptr(void) {
    return (uint32_t)(uintptr_t)&g_layout;
}

WASM_EXPORT
uint32_t fstub_get_layout_ex_ptr(void) {
    return (uint32_t)(uintptr_t)&g_layout_ex;
}

WASM_EXPORT
uint32_t fstub_get_gpt_header_ptr(void) {
    return (uint32_t)(uintptr_t)&g_gpt_header;
}

WASM_EXPORT
uint32_t fstub_get_gpt_entries_ptr(void) {
    return (uint32_t)(uintptr_t)g_gpt_entries;
}

WASM_EXPORT
uint32_t fstub_get_layout_style(void) {
    return g_layout_ex.PartitionStyle;
}

WASM_EXPORT
uint32_t fstub_get_layout_count(void) {
    return g_layout_ex.PartitionCount;
}

WASM_EXPORT
uint32_t fstub_get_layout_signature(void) {
    return g_layout_ex.u.Mbr.Signature;
}

WASM_EXPORT
uint64_t fstub_get_layout_ex_entry_offset(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0ULL;
    }
    return (uint64_t)g_layout_ex.PartitionEntry[index].StartingOffset;
}

WASM_EXPORT
uint64_t fstub_get_layout_ex_entry_length(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0ULL;
    }
    return (uint64_t)g_layout_ex.PartitionEntry[index].PartitionLength;
}

WASM_EXPORT
uint32_t fstub_get_layout_ex_entry_number(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0U;
    }
    return g_layout_ex.PartitionEntry[index].PartitionNumber;
}

WASM_EXPORT
uint32_t fstub_get_layout_ex_entry_type(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0U;
    }
    return g_layout_ex.PartitionEntry[index].u.Mbr.PartitionType;
}

WASM_EXPORT
uint32_t fstub_get_layout_ex_entry_bootable(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0U;
    }
    return g_layout_ex.PartitionEntry[index].u.Mbr.BootIndicator;
}

WASM_EXPORT
uint32_t fstub_get_layout_ex_entry_recognized(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0U;
    }
    return g_layout_ex.PartitionEntry[index].u.Mbr.RecognizedPartition;
}

WASM_EXPORT
uint32_t fstub_get_layout_ex_entry_hidden(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0U;
    }
    return g_layout_ex.PartitionEntry[index].u.Mbr.HiddenSectors;
}

WASM_EXPORT
uint64_t fstub_get_layout_ex_entry_gpt_attrs(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0ULL;
    }
    return g_layout_ex.PartitionEntry[index].u.Gpt.Attributes;
}

WASM_EXPORT
uint32_t fstub_get_layout_ex_entry_gpt_name_ptr(uint32_t index) {
    if (index >= g_layout_ex.PartitionCount || index >= MAX_LAYOUT_PARTITIONS) {
        return 0U;
    }
    return (uint32_t)(uintptr_t)g_layout_ex.PartitionEntry[index].u.Gpt.Name;
}

WASM_EXPORT
uint32_t fstub_get_last_ebr_hops(void) {
    return g_last_ebr_hops;
}

WASM_EXPORT
uint32_t fstub_get_last_ebr_loop_detected(void) {
    return (uint32_t)g_last_ebr_loop_detected;
}
