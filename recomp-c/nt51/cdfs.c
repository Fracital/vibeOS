/*
 * NT 5.1 (Windows XP) CDFS (ISO 9660 + Joliet + HSG) core driver logic
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/cdfs/cd.h:       SECTOR_SIZE, SECTOR_SHIFT, FIRST_VD_SECTOR,
 *                              VD_PRIMARY/SECONDARY/TERMINATOR, ISO_VOL_ID,
 *                              HSG_VOL_ID, RAW_ISO_VD, RAW_HSG_VD, RAW_DIRENT,
 *                              RAW_PATH_ISO, RAW_PATH_HSG, SYSTEM_USE_XA,
 *                              CdConvertCdTimeToNtTime
 *   - base/fs/cdfs/cddata.c:   CdJolietEscape, CdSerial32
 *   - base/fs/cdfs/cdprocs.h:  SectorAlign, SectorTruncate, BytesFromSectors,
 *                              SectorsFromBytes, LlBytesFromSectors,
 *                              LlSectorsFromBytes, SectorOffset,
 *                              RawSectorAlign, CopyUchar*
 *   - base/fs/cdfs/cdstruc.h:  VCB_STATE_HSG/ISO/JOLIET flags
 *   - base/fs/cdfs/fsctrl.c:   CdFindPrimaryVd, CdFindActiveVolDescriptor
 *   - base/fs/cdfs/dirsup.c:   CdCheckRawDirentBounds, CdCheckForXAExtent,
 *                              CdUpdateDirentFromRawDirent
 *   - base/fs/cdfs/namesup.c:  CdConvertNameToCdName,
 *                              CdConvertBigToLittleEndian, CdIs8dot3Name,
 *                              CdShortNameDirentOffset, CdFullCompareNames
 *   - public/sdk/inc/ntstatus.h: NTSTATUS codes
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
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t NTSTATUS;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

#define NT_SUCCESS(Status) (((int32_t)(Status)) >= 0)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000U)
#define STATUS_NO_MORE_FILES        ((NTSTATUS)0x80000006U)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000DU)
#define STATUS_FILE_CORRUPT_ERROR   ((NTSTATUS)0xC0000102U)
#define STATUS_DISK_CORRUPT_ERROR   ((NTSTATUS)0xC0000032U)
#define STATUS_UNRECOGNIZED_VOLUME  ((NTSTATUS)0xC000014FU)
#define STATUS_BUFFER_TOO_SMALL     ((NTSTATUS)0xC0000023U)

/* ---- CDFS on-disk constants (base/fs/cdfs/cd.h) ---- */

#define SECTOR_SIZE                 2048U
#define RAW_SECTOR_SIZE             2352U
#define SECTOR_MASK                 (SECTOR_SIZE - 1U)
#define SECTOR_SHIFT                11U

#define FIRST_VD_SECTOR             16U
#define VOL_ID_LEN                  5U
#define ESC_SEQ_LEN                 3U
#define VERSION_1                   1U

#define VD_PRIMARY                  1U
#define VD_SECONDARY                2U
#define VD_TERMINATOR               255U

#define VOLUME_ID_LENGTH            32U
#define LEN_ROOT_DE                 34U
#define MAX_FILE_ID_LENGTH          255U
#define MIN_RAW_DIRENT_LEN          34U
#define MIN_RAW_PATH_ENTRY_LEN      9U
#define PATH_ENTRY_HEADER_LEN       8U

#define CD_ATTRIBUTE_HIDDEN         0x01U
#define CD_ATTRIBUTE_DIRECTORY      0x02U
#define CD_ATTRIBUTE_ASSOC          0x04U
#define CD_ATTRIBUTE_MULTI          0x80U

#define CD_BASE_YEAR                1900

#define SYSTEM_USE_XA_FORM1         0x0008U
#define SYSTEM_USE_XA_FORM2         0x0010U
#define SYSTEM_USE_XA_DA            0x0040U
#define SYSTEM_XA_SIGNATURE         0x4158U /* 'XA' little-endian */
#define SYSTEM_USE_XA_SIZE          14U

#define VCB_STATE_HSG               0x0001U
#define VCB_STATE_ISO               0x0002U
#define VCB_STATE_JOLIET            0x0004U

#define XA_EXTENT_FORM1_DATA        0U
#define XA_EXTENT_MODE2_FORM2_DATA  1U
#define XA_EXTENT_CD_AUDIO          2U

#define COMPARE_LESS_THAN           (-1)
#define COMPARE_EQUAL_TO            0
#define COMPARE_GREATER_THAN        1

#define GMT_OFFSET_MIN              (-48)
#define GMT_OFFSET_MAX              52
#define GMT_OFFSET_TO_NT            ((LONGLONG)15 * 60 * 1000 * 1000 * 10)

#define SCRATCH_BUF_SIZE            8192U
#define NAME_BUF_SIZE               512U

/* ---- Parsed structures for JS/C interop ---- */

typedef struct _CD_VD_INFO {
    ULONG  vd_flags;         /* VCB_STATE_HSG | VCB_STATE_ISO | VCB_STATE_JOLIET */
    BYTE   desc_type;        /* VD_PRIMARY (1), VD_SECONDARY (2), VD_TERMINATOR (255) */
    BYTE   version;          /* VERSION_1 (1) */
    BYTE   file_struct_ver;  /* FileStructVer (1) */
    BYTE   joliet_level;     /* 0, 1 ("%/@"), 2 ("%/C"), or 3 ("%/E") */
    ULONG  sector_offset;    /* Sector index relative to FIRST_VD_SECTOR or scan base */
    ULONG  vol_space_lbn;    /* Size of volume in logical blocks */
    USHORT vol_set_size;
    USHORT vol_seq_num;
    USHORT logical_blk_sz;   /* Usually 2048 */
    USHORT pad0;
    ULONG  path_table_sz;    /* Bytes */
    ULONG  path_tab_loc_l;   /* First L-table (LE) LBN */
    ULONG  path_tab_loc_m;   /* First M-table (BE) LBN */
    ULONG  root_de_lba;      /* Root directory extent LBA */
    ULONG  root_de_len;      /* Root directory extent byte length */
    ULONG  serial32;         /* CdSerial32(sector, 2048) */
    BYTE   volume_id[VOLUME_ID_LENGTH];
} CD_VD_INFO;

typedef struct _CD_DIRENT {
    ULONG  dirent_offset;    /* Byte offset within directory stream */
    ULONG  dirent_length;    /* Raw record length */
    ULONG  starting_lba;     /* FileLoc + XarLen */
    ULONG  data_length;      /* Extent size in bytes */
    ULONG  file_unit_size;   /* Interleave file unit size */
    ULONG  interleave_gap;   /* Interleave skip size */
    USHORT vssn;             /* Volume sequence number */
    BYTE   dirent_flags;     /* FlagsISO or FlagsHSG */
    BYTE   xar_len;
    BYTE   file_id_len;
    BYTE   is_self_or_parent;/* 0 = normal, 1 = self ("."), 2 = parent ("..") */
    BYTE   extent_type;      /* XA_EXTENT_* */
    BYTE   xa_file_number;
    USHORT xa_attributes;
    USHORT system_use_offset;
    BYTE   record_time[7];   /* Y-1900, M, D, H, m, s, GMT offset */
    BYTE   pad0;
    ULONG  file_id_offset;   /* Offset of FileId within raw record (33) */
} CD_DIRENT;

typedef struct _CD_PATH_ENTRY {
    ULONG  dir_loc;          /* Logical block number of directory */
    USHORT parent_num;       /* 1-based parent directory number */
    BYTE   dir_id_len;       /* Length of directory name in bytes */
    BYTE   xar_len;          /* Extended attribute record length */
    ULONG  entry_size;       /* Total padded size in bytes */
    ULONG  dir_id_offset;    /* Offset of DirId within entry (8 for ISO, 8 for HSG) */
} CD_PATH_ENTRY;

typedef struct _CD_TIME_FIELDS {
    USHORT year;
    USHORT month;
    USHORT day;
    USHORT hour;
    USHORT minute;
    USHORT second;
    int8_t gmt_offset;       /* Signed 15-minute increments from GMT */
    BYTE   valid;            /* 1 if calendar fields are in range */
} CD_TIME_FIELDS;

typedef struct _CD_WALK_CTX {
    ULONG  data_len;         /* Total directory bytes */
    ULONG  sector_offset;    /* Offset within current sector */
    ULONG  base_offset;      /* Start byte offset of current sector */
    BYTE   is_hsg;
    BYTE   is_joliet;
    BYTE   done;
    BYTE   pad0;
} CD_WALK_CTX;

/* ---- Static pools ---- */

static BYTE           g_scratch_buf[SCRATCH_BUF_SIZE];
static BYTE           g_name_buf[NAME_BUF_SIZE];
static CD_VD_INFO     g_vd_info;
static CD_DIRENT      g_dirent;
static CD_PATH_ENTRY  g_path_entry;
static CD_TIME_FIELDS g_time_fields;
static CD_WALK_CTX    g_walk_ctx;

static const BYTE g_iso_vol_id[VOL_ID_LEN] = { 'C', 'D', '0', '0', '1' };
static const BYTE g_hsg_vol_id[VOL_ID_LEN] = { 'C', 'D', 'R', 'O', 'M' };

/* From base/fs/cdfs/cddata.c: CdJolietEscape[] = { "%/@", "%/C", "%/E" } */
static const BYTE g_joliet_esc[3][ESC_SEQ_LEN] = {
    { '%', '/', '@' },
    { '%', '/', 'C' },
    { '%', '/', 'E' }
};

/* ---- Internal helpers (freestanding, no libc) ---- */

static void cd_zero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void cd_copy(BYTE *dst, const BYTE *src, ULONG len) {
    ULONG i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static BOOLEAN cd_equal(const BYTE *a, const BYTE *b, ULONG len) {
    ULONG i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static BYTE cd_ascii_upper(BYTE c) {
    if (c >= 'a' && c <= 'z') {
        return (BYTE)(c - ('a' - 'A'));
    }
    return c;
}

static USHORT cd_wchar_upper(USHORT c) {
    if (c >= 'a' && c <= 'z') {
        return (USHORT)(c - ('a' - 'A'));
    }
    return c;
}

static ULONG cd_word_align(ULONG v) {
    return (v + 1U) & ~1U;
}

/* ---- Static pool getters ---- */

WASM_EXPORT BYTE *CdGetScratchBuffer(void) {
    return g_scratch_buf;
}

WASM_EXPORT ULONG CdGetScratchSize(void) {
    return SCRATCH_BUF_SIZE;
}

WASM_EXPORT BYTE *CdGetNameBuffer(void) {
    return g_name_buf;
}

WASM_EXPORT ULONG CdGetNameBufferSize(void) {
    return NAME_BUF_SIZE;
}

WASM_EXPORT CD_VD_INFO *CdGetVdInfoPtr(void) {
    return &g_vd_info;
}

WASM_EXPORT CD_DIRENT *CdGetDirentPtr(void) {
    return &g_dirent;
}

WASM_EXPORT CD_PATH_ENTRY *CdGetPathEntryPtr(void) {
    return &g_path_entry;
}

WASM_EXPORT CD_TIME_FIELDS *CdGetTimeFieldsPtr(void) {
    return &g_time_fields;
}

/* ---- Unaligned & both-endian integer helpers (ISO 9660 7.2.3 / 7.3.3) ---- */

WASM_EXPORT ULONG CdReadU16LE(const BYTE *buf) {
    if (!buf) {
        return 0;
    }
    return (ULONG)buf[0] | ((ULONG)buf[1] << 8);
}

WASM_EXPORT ULONG CdReadU16BE(const BYTE *buf) {
    if (!buf) {
        return 0;
    }
    return ((ULONG)buf[0] << 8) | (ULONG)buf[1];
}

WASM_EXPORT ULONG CdReadU32LE(const BYTE *buf) {
    if (!buf) {
        return 0;
    }
    return (ULONG)buf[0]
         | ((ULONG)buf[1] << 8)
         | ((ULONG)buf[2] << 16)
         | ((ULONG)buf[3] << 24);
}

WASM_EXPORT ULONG CdReadU32BE(const BYTE *buf) {
    if (!buf) {
        return 0;
    }
    return ((ULONG)buf[0] << 24)
         | ((ULONG)buf[1] << 16)
         | ((ULONG)buf[2] << 8)
         | (ULONG)buf[3];
}

WASM_EXPORT NTSTATUS CdReadBothEndianU16(const BYTE *buf, ULONG *out_val) {
    ULONG le;
    ULONG be;
    if (!buf || !out_val) {
        return STATUS_INVALID_PARAMETER;
    }
    le = CdReadU16LE(buf);
    be = CdReadU16BE(buf + 2);
    *out_val = le;
    if (le != be) {
        return STATUS_FILE_CORRUPT_ERROR;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS CdReadBothEndianU32(const BYTE *buf, ULONG *out_val) {
    ULONG le;
    ULONG be;
    if (!buf || !out_val) {
        return STATUS_INVALID_PARAMETER;
    }
    le = CdReadU32LE(buf);
    be = CdReadU32BE(buf + 4);
    *out_val = le;
    if (le != be) {
        return STATUS_FILE_CORRUPT_ERROR;
    }
    return STATUS_SUCCESS;
}

/* Port of base/fs/cdfs/namesup.c: CdConvertBigToLittleEndian */
WASM_EXPORT NTSTATUS CdConvertBigToLittleEndian(
    const BYTE *big_endian,
    ULONG byte_count,
    BYTE *little_endian
) {
    ULONG i;
    if (!big_endian || !little_endian) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((byte_count & 1U) != 0U) {
        return STATUS_DISK_CORRUPT_ERROR;
    }
    for (i = 0; i < byte_count; i += 2) {
        BYTE hi = big_endian[i];
        BYTE lo = big_endian[i + 1];
        little_endian[i] = lo;
        little_endian[i + 1] = hi;
    }
    return STATUS_SUCCESS;
}

/* ---- LBA / sector / block math (base/fs/cdfs/cdprocs.h) ---- */

WASM_EXPORT ULONG CdSectorAlign(ULONG len) {
    return (len + (SECTOR_SIZE - 1U)) & ~(SECTOR_SIZE - 1U);
}

WASM_EXPORT ULONG CdSectorTruncate(ULONG len) {
    return len & ~(SECTOR_SIZE - 1U);
}

WASM_EXPORT ULONG CdBytesFromSectors(ULONG sectors) {
    return sectors << SECTOR_SHIFT;
}

WASM_EXPORT ULONG CdSectorsFromBytes(ULONG bytes) {
    return bytes >> SECTOR_SHIFT;
}

WASM_EXPORT ULONGLONG CdLlBytesFromSectors(ULONG sectors) {
    return ((ULONGLONG)sectors) << SECTOR_SHIFT;
}

WASM_EXPORT ULONG CdLlSectorsFromBytes(ULONGLONG bytes) {
    return (ULONG)(bytes >> SECTOR_SHIFT);
}

WASM_EXPORT ULONG CdSectorOffset(ULONG offset) {
    return offset & SECTOR_MASK;
}

WASM_EXPORT ULONG CdRawSectorAlign(ULONG bytes) {
    return ((bytes + (RAW_SECTOR_SIZE - 1U)) / RAW_SECTOR_SIZE) * RAW_SECTOR_SIZE;
}

/* Convert LBA to packed MSF (0x00MMSSFF), 150-frame lead-in, 75 frames/sec. */
WASM_EXPORT ULONG CdLbaToMsf(ULONG lba) {
    ULONG abs_frames = lba + 150U;
    ULONG minute = abs_frames / (60U * 75U);
    ULONG rem = abs_frames % (60U * 75U);
    ULONG second = rem / 75U;
    ULONG frame = rem % 75U;
    return ((minute & 0xFFU) << 16) | ((second & 0xFFU) << 8) | (frame & 0xFFU);
}

/* Convert MSF to LBA. Returns 0xFFFFFFFF if out of range or before lead-in. */
WASM_EXPORT ULONG CdMsfToLba(BYTE minute, BYTE second, BYTE frame) {
    ULONG abs_frames;
    if (second >= 60U || frame >= 75U) {
        return 0xFFFFFFFFU;
    }
    abs_frames = ((ULONG)minute * 60U + (ULONG)second) * 75U + (ULONG)frame;
    if (abs_frames < 150U) {
        return 0xFFFFFFFFU;
    }
    return abs_frames - 150U;
}

/* ---- Serial number & Joliet escape detection (cddata.c, fsctrl.c) ---- */

/* Exact port of base/fs/cdfs/cddata.c: CdSerial32 */
WASM_EXPORT ULONG CdSerial32(const BYTE *buf, ULONG byte_count) {
    BYTE bytes[4] = { 0, 0, 0, 0 };
    if (!buf) {
        return 0;
    }
    while (byte_count--) {
        bytes[byte_count & 0x3U] = (BYTE)(bytes[byte_count & 0x3U] + *buf++);
    }
    return (ULONG)bytes[0]
         | ((ULONG)bytes[1] << 8)
         | ((ULONG)bytes[2] << 16)
         | ((ULONG)bytes[3] << 24);
}

/* Returns 1 ("%/@"), 2 ("%/C"), 3 ("%/E"), or 0 if not a Joliet escape. */
WASM_EXPORT ULONG CdIsJolietEscape(const BYTE *esc3) {
    ULONG i;
    if (!esc3) {
        return 0;
    }
    for (i = 0; i < 3U; i++) {
        if (cd_equal(esc3, g_joliet_esc[i], ESC_SEQ_LEN)) {
            return i + 1U;
        }
    }
    return 0;
}

/* ---- Volume Descriptor validation & discovery (cd.h, fsctrl.c) ---- */

static NTSTATUS cd_parse_root_de(const BYTE *root_de, BYTE is_hsg, ULONG *out_lba, ULONG *out_len) {
    ULONG lba;
    ULONG len;
    if (root_de[0] < MIN_RAW_DIRENT_LEN) {
        return STATUS_FILE_CORRUPT_ERROR;
    }
    if (is_hsg) {
        lba = CdReadU32LE(root_de + 2);
        len = CdReadU32LE(root_de + 10);
    } else {
        if (!NT_SUCCESS(CdReadBothEndianU32(root_de + 2, &lba))) {
            return STATUS_FILE_CORRUPT_ERROR;
        }
        if (!NT_SUCCESS(CdReadBothEndianU32(root_de + 10, &len))) {
            return STATUS_FILE_CORRUPT_ERROR;
        }
    }
    *out_lba = lba + (ULONG)root_de[1]; /* + XarLen */
    *out_len = len;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS CdValidateVolumeDescriptor(
    const BYTE *sector,
    ULONG sector_len,
    CD_VD_INFO *out_info
) {
    BYTE is_hsg = FALSE;
    ULONG tmp;
    NTSTATUS status;

    if (!sector || !out_info) {
        return STATUS_INVALID_PARAMETER;
    }
    if (sector_len < SECTOR_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    cd_zero(out_info, sizeof(CD_VD_INFO));

    /* Check ISO 9660 "CD001" at offset 1 (RAW_ISO_VD.StandardId). */
    if (cd_equal(sector + 1, g_iso_vol_id, VOL_ID_LEN)) {
        is_hsg = FALSE;
        out_info->desc_type = sector[0];
        out_info->version = sector[6];
        out_info->vd_flags = VCB_STATE_ISO;
    } else if (cd_equal(sector + 9, g_hsg_vol_id, VOL_ID_LEN)) {
        /* Check High Sierra "CDROM" at offset 9 (RAW_HSG_VD.StandardId). */
        is_hsg = TRUE;
        out_info->desc_type = sector[8];
        out_info->version = sector[14];
        out_info->vd_flags = VCB_STATE_HSG;
    } else {
        return STATUS_UNRECOGNIZED_VOLUME;
    }

    if (out_info->version != VERSION_1) {
        return STATUS_UNRECOGNIZED_VOLUME;
    }

    if (out_info->desc_type == VD_TERMINATOR) {
        out_info->serial32 = CdSerial32(sector, SECTOR_SIZE);
        return STATUS_SUCCESS;
    }

    if (out_info->desc_type != VD_PRIMARY && out_info->desc_type != VD_SECONDARY) {
        return STATUS_UNRECOGNIZED_VOLUME;
    }

    if (!is_hsg) {
        /* RAW_ISO_VD offsets (cd.h):
         *   40: VolumeId[32]
         *   80: VolSpaceI/M (both-endian u32)
         *   88: CharSet[32] (Joliet escape sequence at offset 88)
         *  120: VolSetSizeI/M (both-endian u16)
         *  124: VolSeqNumI/M (both-endian u16)
         *  128: LogicalBlkSzI/M (both-endian u16)
         *  132: PathTableSzI/M (both-endian u32)
         *  140: PathTabLocI[2] (LE u32)
         *  148: PathTabLocM[2] (BE u32)
         *  156: RootDe[34]
         *  881: FileStructVer
         */
        cd_copy(out_info->volume_id, sector + 40, VOLUME_ID_LENGTH);

        status = CdReadBothEndianU32(sector + 80, &out_info->vol_space_lbn);
        if (!NT_SUCCESS(status)) {
            return status;
        }
        status = CdReadBothEndianU16(sector + 120, &tmp);
        if (!NT_SUCCESS(status)) {
            return status;
        }
        out_info->vol_set_size = (USHORT)tmp;

        status = CdReadBothEndianU16(sector + 124, &tmp);
        if (!NT_SUCCESS(status)) {
            return status;
        }
        out_info->vol_seq_num = (USHORT)tmp;

        status = CdReadBothEndianU16(sector + 128, &tmp);
        if (!NT_SUCCESS(status)) {
            return status;
        }
        out_info->logical_blk_sz = (USHORT)tmp;

        status = CdReadBothEndianU32(sector + 132, &out_info->path_table_sz);
        if (!NT_SUCCESS(status)) {
            return status;
        }

        out_info->path_tab_loc_l = CdReadU32LE(sector + 140);
        out_info->path_tab_loc_m = CdReadU32BE(sector + 148);
        out_info->file_struct_ver = sector[881];

        if (out_info->desc_type == VD_SECONDARY) {
            ULONG jl = CdIsJolietEscape(sector + 88);
            if (jl != 0) {
                out_info->joliet_level = (BYTE)jl;
                out_info->vd_flags = VCB_STATE_JOLIET;
            }
        }

        status = cd_parse_root_de(
            sector + 156,
            FALSE,
            &out_info->root_de_lba,
            &out_info->root_de_len
        );
        if (!NT_SUCCESS(status)) {
            return status;
        }
    } else {
        /* RAW_HSG_VD offsets (cd.h):
         *   48: VolumeId[32]
         *   88: VolSpaceI/M (both-endian u32)
         *  128: VolSetSizeI/M (both-endian u16)
         *  132: VolSeqNumI/M (both-endian u16)
         *  136: LogicalBlkSzI/M (both-endian u16)
         *  140: PathTableSzI/M (both-endian u32)
         *  148: PathTabLocI[4] (LE u32)
         *  164: PathTabLocM[4] (BE u32)
         *  180: RootDe[34]
         *  885: FileStructVer
         */
        cd_copy(out_info->volume_id, sector + 48, VOLUME_ID_LENGTH);
        out_info->vol_space_lbn = CdReadU32LE(sector + 88);
        out_info->vol_set_size = (USHORT)CdReadU16LE(sector + 128);
        out_info->vol_seq_num = (USHORT)CdReadU16LE(sector + 132);
        out_info->logical_blk_sz = (USHORT)CdReadU16LE(sector + 136);
        out_info->path_table_sz = CdReadU32LE(sector + 140);
        out_info->path_tab_loc_l = CdReadU32LE(sector + 148);
        out_info->path_tab_loc_m = CdReadU32BE(sector + 164);
        out_info->file_struct_ver = sector[885];

        status = cd_parse_root_de(
            sector + 180,
            TRUE,
            &out_info->root_de_lba,
            &out_info->root_de_len
        );
        if (!NT_SUCCESS(status)) {
            return status;
        }
    }

    if (out_info->logical_blk_sz == 0 ||
        (out_info->logical_blk_sz & (out_info->logical_blk_sz - 1U)) != 0 ||
        out_info->logical_blk_sz > SECTOR_SIZE) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    out_info->serial32 = CdSerial32(sector, SECTOR_SIZE);
    return STATUS_SUCCESS;
}

/*
 * Port of base/fs/cdfs/fsctrl.c: CdFindActiveVolDescriptor.
 * Scans consecutive 2048-byte descriptors in `sectors`.
 * Prefers a Joliet SVD (VD_SECONDARY with "%/@", "%/C", or "%/E").
 * Falls back to the first valid PVD (VD_PRIMARY).
 */
WASM_EXPORT NTSTATUS CdFindActiveVolDescriptor(
    const BYTE *sectors,
    ULONG sector_count,
    ULONG start_lba,
    CD_VD_INFO *out_info
) {
    ULONG i;
    BOOLEAN have_primary = FALSE;
    CD_VD_INFO primary;
    CD_VD_INFO cur;

    if (!sectors || !out_info || sector_count == 0) {
        return STATUS_INVALID_PARAMETER;
    }

    cd_zero(&primary, sizeof(primary));
    cd_zero(out_info, sizeof(*out_info));

    for (i = 0; i < sector_count; i++) {
        NTSTATUS st = CdValidateVolumeDescriptor(
            sectors + (i * SECTOR_SIZE),
            SECTOR_SIZE,
            &cur
        );
        if (!NT_SUCCESS(st)) {
            break;
        }
        cur.sector_offset = start_lba + i;

        if (cur.desc_type == VD_TERMINATOR) {
            break;
        }
        if (cur.desc_type == VD_PRIMARY && !have_primary) {
            cd_copy((BYTE *)&primary, (const BYTE *)&cur, sizeof(primary));
            have_primary = TRUE;
        } else if (cur.desc_type == VD_SECONDARY && cur.joliet_level != 0) {
            cd_copy((BYTE *)out_info, (const BYTE *)&cur, sizeof(*out_info));
            return STATUS_SUCCESS;
        }
    }

    if (have_primary) {
        cd_copy((BYTE *)out_info, (const BYTE *)&primary, sizeof(*out_info));
        return STATUS_SUCCESS;
    }
    return STATUS_UNRECOGNIZED_VOLUME;
}

/* ---- 7-byte recording date-time parser (cd.h CdConvertCdTimeToNtTime) ---- */

static int32_t cd_is_leap_year(int32_t y) {
    return ((y % 4 == 0) && (y % 100 != 0)) || (y % 400 == 0);
}

static int64_t cd_days_since_1601(int32_t year, int32_t month, int32_t day) {
    static const int16_t mdays[12] = { 31,28,31,30,31,30,31,31,30,31,30,31 };
    int32_t y;
    int32_t m;
    int64_t days = 0;

    for (y = 1601; y < year; y++) {
        days += cd_is_leap_year(y) ? 366 : 365;
    }
    for (m = 1; m < month; m++) {
        days += mdays[m - 1];
        if (m == 2 && cd_is_leap_year(year)) {
            days += 1;
        }
    }
    days += (int64_t)(day - 1);
    return days;
}

WASM_EXPORT NTSTATUS CdParseRecordTime(
    const BYTE *cd_time,
    BYTE is_hsg,
    CD_TIME_FIELDS *out_time
) {
    int32_t year;
    BYTE month;
    BYTE day;
    BYTE hour;
    BYTE minute;
    BYTE second;
    int8_t gmt_offset;

    if (!cd_time || !out_time) {
        return STATUS_INVALID_PARAMETER;
    }

    cd_zero(out_time, sizeof(*out_time));

    year = (int32_t)cd_time[0] + CD_BASE_YEAR;
    month = cd_time[1];
    day = cd_time[2];
    hour = cd_time[3];
    minute = cd_time[4];
    second = cd_time[5];
    gmt_offset = is_hsg ? (int8_t)0 : (int8_t)cd_time[6];

    out_time->year = (USHORT)year;
    out_time->month = month;
    out_time->day = day;
    out_time->hour = hour;
    out_time->minute = minute;
    out_time->second = second;
    out_time->gmt_offset = gmt_offset;

    if (month < 1 || month > 12 ||
        day < 1 || day > 31 ||
        hour > 23 || minute > 59 || second > 59) {
        out_time->valid = FALSE;
        return STATUS_FILE_CORRUPT_ERROR;
    }

    out_time->valid = TRUE;
    return STATUS_SUCCESS;
}

/* Exact port of base/fs/cdfs/cd.h: CdConvertCdTimeToNtTime */
WASM_EXPORT LONGLONG CdConvertCdTimeToNtTime(const BYTE *cd_time, BYTE is_hsg) {
    CD_TIME_FIELDS tf;
    LONGLONG days;
    LONGLONG secs;
    LONGLONG nt_time;

    if (!NT_SUCCESS(CdParseRecordTime(cd_time, is_hsg, &tf))) {
        return 0;
    }
    days = cd_days_since_1601((int32_t)tf.year, (int32_t)tf.month, (int32_t)tf.day);
    secs = days * 86400LL
         + (LONGLONG)tf.hour * 3600LL
         + (LONGLONG)tf.minute * 60LL
         + (LONGLONG)tf.second;
    nt_time = secs * 10000000LL;

    if (!is_hsg && tf.gmt_offset != 0 &&
        tf.gmt_offset >= GMT_OFFSET_MIN && tf.gmt_offset <= GMT_OFFSET_MAX) {
        nt_time += -(LONGLONG)tf.gmt_offset * GMT_OFFSET_TO_NT;
    }
    return nt_time;
}

/* ---- Raw directory record bounds, XA check & walker (dirsup.c) ---- */

/*
 * Exact port of base/fs/cdfs/dirsup.c: CdCheckRawDirentBounds.
 * Sets *out_next_offset to DirLen if another dirent may follow in this sector,
 * or 0 if caller should advance to the next sector.
 */
WASM_EXPORT NTSTATUS CdCheckRawDirentBounds(
    const BYTE *sector,
    ULONG data_len,
    ULONG sector_offset,
    ULONG *out_next_offset
) {
    ULONG avail;
    BYTE dir_len;
    BYTE file_id_len;

    if (!sector || !out_next_offset || sector_offset >= data_len) {
        return STATUS_INVALID_PARAMETER;
    }

    avail = data_len - sector_offset;
    dir_len = sector[sector_offset];

    if (dir_len == 0) {
        *out_next_offset = 0;
        return STATUS_SUCCESS;
    }

    if ((ULONG)dir_len > avail || (ULONG)dir_len < MIN_RAW_DIRENT_LEN) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    file_id_len = sector[sector_offset + 32];
    if ((ULONG)dir_len < (MIN_RAW_DIRENT_LEN - 1U + (ULONG)file_id_len)) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    if ((ULONG)dir_len == avail) {
        *out_next_offset = 0;
    } else {
        *out_next_offset = (ULONG)dir_len;
    }
    return STATUS_SUCCESS;
}

/*
 * Port of base/fs/cdfs/dirsup.c: CdUpdateDirentFromRawDirent + CdCheckForXAExtent.
 */
WASM_EXPORT NTSTATUS CdParseRawDirent(
    const BYTE *raw,
    ULONG avail_len,
    BYTE is_hsg,
    CD_DIRENT *out_dirent
) {
    ULONG dir_len;
    ULONG file_id_len;
    ULONG lba;
    ULONG data_len;
    ULONG sys_off;
    ULONG i;

    if (!raw || !out_dirent) {
        return STATUS_INVALID_PARAMETER;
    }
    if (avail_len < 1U) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    dir_len = (ULONG)raw[0];
    if (dir_len == 0) {
        return STATUS_NO_MORE_FILES;
    }
    if (dir_len > avail_len || dir_len < MIN_RAW_DIRENT_LEN) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    file_id_len = (ULONG)raw[32];
    if (file_id_len == 0 || dir_len < (MIN_RAW_DIRENT_LEN - 1U + file_id_len)) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    cd_zero(out_dirent, sizeof(*out_dirent));

    if (is_hsg) {
        lba = CdReadU32LE(raw + 2);
        data_len = CdReadU32LE(raw + 10);
        out_dirent->vssn = (USHORT)CdReadU16LE(raw + 28);
        out_dirent->dirent_flags = raw[24];
    } else {
        if (!NT_SUCCESS(CdReadBothEndianU32(raw + 2, &lba))) {
            return STATUS_FILE_CORRUPT_ERROR;
        }
        if (!NT_SUCCESS(CdReadBothEndianU32(raw + 10, &data_len))) {
            return STATUS_FILE_CORRUPT_ERROR;
        }
        out_dirent->vssn = (USHORT)CdReadU16LE(raw + 28);
        out_dirent->dirent_flags = raw[25];
    }

    out_dirent->dirent_length = dir_len;
    out_dirent->xar_len = raw[1];
    out_dirent->starting_lba = lba + (ULONG)raw[1];
    out_dirent->data_length = data_len;

    for (i = 0; i < 7U; i++) {
        out_dirent->record_time[i] = raw[18 + i];
    }

    if (raw[26] != 0) {
        out_dirent->file_unit_size = (ULONG)raw[26];
        out_dirent->interleave_gap = (ULONG)raw[27];
    }

    out_dirent->file_id_len = (BYTE)file_id_len;
    out_dirent->file_id_offset = 33U;

    if (file_id_len == 1U && (out_dirent->dirent_flags & CD_ATTRIBUTE_DIRECTORY) != 0) {
        if (raw[33] == 0U) {
            out_dirent->is_self_or_parent = 1U;
        } else if (raw[33] == 1U) {
            out_dirent->is_self_or_parent = 2U;
        }
    }

    out_dirent->extent_type = XA_EXTENT_FORM1_DATA;
    if ((out_dirent->dirent_flags & CD_ATTRIBUTE_DIRECTORY) == 0 &&
        dir_len > (33U + file_id_len + 1U)) {
        sys_off = cd_word_align(33U + file_id_len);
        out_dirent->system_use_offset = (USHORT)sys_off;

        if (dir_len >= sys_off + SYSTEM_USE_XA_SIZE) {
            const BYTE *xa = raw + sys_off;
            USHORT sig = (USHORT)CdReadU16LE(xa + 6);
            if (sig == SYSTEM_XA_SIGNATURE) {
                USHORT attr = (USHORT)CdReadU16LE(xa + 4);
                if (attr & SYSTEM_USE_XA_DA) {
                    out_dirent->extent_type = XA_EXTENT_CD_AUDIO;
                } else if (attr & SYSTEM_USE_XA_FORM2) {
                    out_dirent->extent_type = XA_EXTENT_MODE2_FORM2_DATA;
                }
                out_dirent->xa_attributes = attr;
                out_dirent->xa_file_number = xa[8];
            }
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT void CdWalkInit(ULONG data_len, BYTE is_hsg, BYTE is_joliet) {
    cd_zero(&g_walk_ctx, sizeof(g_walk_ctx));
    g_walk_ctx.data_len = data_len;
    g_walk_ctx.is_hsg = is_hsg;
    g_walk_ctx.is_joliet = is_joliet;
}

WASM_EXPORT NTSTATUS CdWalkNext(const BYTE *buf, ULONG buf_len, CD_DIRENT *out_dirent) {
    ULONG total_len;
    ULONG sector_end;
    ULONG cur_off;
    ULONG next_off = 0;
    NTSTATUS status;

    if (!buf || !out_dirent) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_walk_ctx.done) {
        return STATUS_NO_MORE_FILES;
    }

    total_len = g_walk_ctx.data_len;
    if (total_len > buf_len) {
        total_len = buf_len;
    }

    while (g_walk_ctx.base_offset < total_len) {
        sector_end = g_walk_ctx.base_offset + SECTOR_SIZE;
        if (sector_end > total_len) {
            sector_end = total_len;
        }
        cur_off = g_walk_ctx.base_offset + g_walk_ctx.sector_offset;
        if (cur_off >= sector_end) {
            g_walk_ctx.base_offset += SECTOR_SIZE;
            g_walk_ctx.sector_offset = 0;
            continue;
        }

        if (buf[cur_off] == 0) {
            g_walk_ctx.base_offset += SECTOR_SIZE;
            g_walk_ctx.sector_offset = 0;
            continue;
        }

        status = CdCheckRawDirentBounds(
            buf + g_walk_ctx.base_offset,
            sector_end - g_walk_ctx.base_offset,
            g_walk_ctx.sector_offset,
            &next_off
        );
        if (!NT_SUCCESS(status)) {
            g_walk_ctx.done = TRUE;
            return status;
        }

        status = CdParseRawDirent(
            buf + cur_off,
            sector_end - cur_off,
            g_walk_ctx.is_hsg,
            out_dirent
        );
        if (!NT_SUCCESS(status)) {
            g_walk_ctx.done = TRUE;
            return status;
        }

        out_dirent->dirent_offset = cur_off;

        if (next_off == 0) {
            g_walk_ctx.base_offset += SECTOR_SIZE;
            g_walk_ctx.sector_offset = 0;
        } else {
            g_walk_ctx.sector_offset += next_off;
        }
        return STATUS_SUCCESS;
    }

    g_walk_ctx.done = TRUE;
    return STATUS_NO_MORE_FILES;
}

/* ---- Name helpers, version strip, comparison (namesup.c) ---- */

/*
 * Splits an ISO 9660 ASCII filename into base name and optional ";version".
 * Copies the stripped base name into out_buf (if non-NULL).
 * Returns the base name length in bytes.
 */
WASM_EXPORT ULONG CdStripVersionA(
    const BYTE *name,
    ULONG name_len,
    BYTE *out_buf,
    ULONG out_cap,
    ULONG *out_ver_offset,
    ULONG *out_ver_len
) {
    ULONG base_len = 0;
    ULONG ver_off = 0;
    ULONG ver_len = 0;

    if (!name) {
        if (out_ver_offset) *out_ver_offset = 0;
        if (out_ver_len) *out_ver_len = 0;
        return 0;
    }

    while (base_len < name_len && name[base_len] != ';') {
        base_len++;
    }

    if (base_len + 1U < name_len) {
        ver_off = base_len + 1U;
        ver_len = name_len - ver_off;
    }

    if (out_ver_offset) {
        *out_ver_offset = ver_off;
    }
    if (out_ver_len) {
        *out_ver_len = ver_len;
    }

    if (out_buf && out_cap > 0) {
        ULONG copy_len = base_len < out_cap ? base_len : out_cap;
        cd_copy(out_buf, name, copy_len);
    }

    return base_len;
}

/* Exact port of base/fs/cdfs/namesup.c: CdConvertNameToCdName */
WASM_EXPORT void CdConvertNameToCdNameW(
    const USHORT *name_w,
    ULONG byte_len,
    ULONG *out_base_bytes,
    ULONG *out_ver_offset_bytes,
    ULONG *out_ver_bytes
) {
    ULONG name_len = 0;
    ULONG ver_off = 0;
    ULONG ver_len = 0;

    if (!name_w) {
        if (out_base_bytes) *out_base_bytes = 0;
        if (out_ver_offset_bytes) *out_ver_offset_bytes = 0;
        if (out_ver_bytes) *out_ver_bytes = 0;
        return;
    }

    while (name_len + 2U <= byte_len && name_w[name_len / 2U] != (USHORT)';') {
        name_len += 2U;
    }

    if (name_len + 2U < byte_len) {
        ver_off = name_len + 2U;
        ver_len = byte_len - ver_off;
    }

    if (out_base_bytes) *out_base_bytes = name_len;
    if (out_ver_offset_bytes) *out_ver_offset_bytes = ver_off;
    if (out_ver_bytes) *out_ver_bytes = ver_len;
}

WASM_EXPORT int32_t CdFullCompareNamesA(
    const BYTE *a,
    ULONG a_len,
    const BYTE *b,
    ULONG b_len,
    BYTE ignore_case
) {
    ULONG min_len = a_len < b_len ? a_len : b_len;
    ULONG i;

    for (i = 0; i < min_len; i++) {
        BYTE ca = ignore_case ? cd_ascii_upper(a[i]) : a[i];
        BYTE cb = ignore_case ? cd_ascii_upper(b[i]) : b[i];
        if (ca < cb) return COMPARE_LESS_THAN;
        if (ca > cb) return COMPARE_GREATER_THAN;
    }

    if (a_len < b_len) return COMPARE_LESS_THAN;
    if (a_len > b_len) return COMPARE_GREATER_THAN;
    return COMPARE_EQUAL_TO;
}

/* Port of base/fs/cdfs/namesup.c: CdFullCompareNames */
WASM_EXPORT int32_t CdFullCompareNamesW(
    const USHORT *a,
    ULONG a_bytes,
    const USHORT *b,
    ULONG b_bytes,
    BYTE ignore_case
) {
    ULONG a_chars = a_bytes / 2U;
    ULONG b_chars = b_bytes / 2U;
    ULONG min_chars = a_chars < b_chars ? a_chars : b_chars;
    ULONG i;

    for (i = 0; i < min_chars; i++) {
        USHORT ca = ignore_case ? cd_wchar_upper(a[i]) : a[i];
        USHORT cb = ignore_case ? cd_wchar_upper(b[i]) : b[i];
        if (ca < cb) return COMPARE_LESS_THAN;
        if (ca > cb) return COMPARE_GREATER_THAN;
    }

    if (a_chars < b_chars) return COMPARE_LESS_THAN;
    if (a_chars > b_chars) return COMPARE_GREATER_THAN;
    return COMPARE_EQUAL_TO;
}

WASM_EXPORT int32_t CdCompareIsoNamesA(
    const BYTE *a,
    ULONG a_len,
    const BYTE *b,
    ULONG b_len,
    BYTE check_version,
    BYTE ignore_case
) {
    ULONG a_ver_off = 0, a_ver_len = 0;
    ULONG b_ver_off = 0, b_ver_len = 0;
    ULONG a_base = CdStripVersionA(a, a_len, NULL, 0, &a_ver_off, &a_ver_len);
    ULONG b_base = CdStripVersionA(b, b_len, NULL, 0, &b_ver_off, &b_ver_len);
    int32_t cmp = CdFullCompareNamesA(a, a_base, b, b_base, ignore_case);

    if (cmp != COMPARE_EQUAL_TO || !check_version) {
        return cmp;
    }
    return CdFullCompareNamesA(a + a_ver_off, a_ver_len, b + b_ver_off, b_ver_len, ignore_case);
}

/* Exact port of base/fs/cdfs/namesup.c: CdShortNameDirentOffset */
WASM_EXPORT ULONG CdShortNameDirentOffsetW(const USHORT *name_w, ULONG byte_len) {
    ULONG result = 0xFFFFFFFFU;
    ULONG rem = byte_len;
    BOOLEAN found_tilde = FALSE;
    const USHORT *p = name_w;

    if (!name_w) {
        return 0xFFFFFFFFU;
    }

    while (rem >= 2U) {
        USHORT ch = *p;
        if (ch == (USHORT)'.') {
            break;
        }
        if (found_tilde) {
            if (ch < '0' || ch > 'F' || (ch > '9' && ch < 'A')) {
                return 0xFFFFFFFFU;
            }
            result <<= 4;
            if (ch < 'A') {
                result += (ULONG)(ch - '0');
            } else {
                result += (ULONG)(ch - 'A' + 10);
            }
        } else if (ch == (USHORT)'~') {
            found_tilde = TRUE;
            result = 0;
        }
        p++;
        rem -= 2U;
    }

    return result;
}

/* ISO/FAT 8.3 name legality check (simplified ASCII form of CdIs8dot3Name) */
WASM_EXPORT BOOLEAN CdIs8dot3NameA(const BYTE *name, ULONG name_len) {
    ULONG i;
    ULONG dot_count = 0;
    ULONG base_len = 0;
    ULONG ext_len = 0;

    if (!name || name_len == 0 || name_len > 12U) {
        return FALSE;
    }

    for (i = 0; i < name_len; i++) {
        BYTE c = name[i];
        if (c == ' ' || c == '\\' || c == '/' || c == ':' || c == '*' ||
            c == '?' || c == '"' || c == '<' || c == '>' || c == '|' ||
            c == ';') {
            return FALSE;
        }
        if (c == '.') {
            if (dot_count > 0 || i == 0 || i > 8U) {
                return FALSE;
            }
            dot_count++;
        } else if (dot_count == 0) {
            base_len++;
            if (base_len > 8U) {
                return FALSE;
            }
        } else {
            ext_len++;
            if (ext_len > 3U) {
                return FALSE;
            }
        }
    }

    return TRUE;
}

/* Decode Joliet UCS-2 big-endian bytes to UTF-16LE USHORT buffer. */
WASM_EXPORT int32_t CdDecodeJolietName(
    const BYTE *be_bytes,
    ULONG byte_len,
    USHORT *out_le,
    ULONG out_cap_chars
) {
    ULONG char_count;
    ULONG i;

    if (!be_bytes || !out_le || (byte_len & 1U) != 0U) {
        return -1;
    }
    char_count = byte_len / 2U;
    if (char_count > out_cap_chars) {
        return -1;
    }
    for (i = 0; i < char_count; i++) {
        out_le[i] = (USHORT)(((ULONG)be_bytes[i * 2U] << 8) | (ULONG)be_bytes[i * 2U + 1U]);
    }
    return (int32_t)char_count;
}

/* ---- Path Table entry parser (cd.h RAW_PATH_ISO / RAW_PATH_HSG) ---- */

WASM_EXPORT NTSTATUS CdParsePathTableEntry(
    const BYTE *buf,
    ULONG avail_len,
    BYTE is_hsg,
    BYTE big_endian,
    CD_PATH_ENTRY *out_entry
) {
    ULONG id_len;
    ULONG xar_len;
    ULONG dir_loc;
    ULONG parent_num;
    ULONG total_size;

    if (!buf || !out_entry) {
        return STATUS_INVALID_PARAMETER;
    }
    if (avail_len < PATH_ENTRY_HEADER_LEN) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    if (is_hsg) {
        dir_loc = big_endian ? CdReadU32BE(buf) : CdReadU32LE(buf);
        xar_len = (ULONG)buf[4];
        id_len = (ULONG)buf[5];
        parent_num = big_endian ? CdReadU16BE(buf + 6) : CdReadU16LE(buf + 6);
    } else {
        id_len = (ULONG)buf[0];
        xar_len = (ULONG)buf[1];
        dir_loc = big_endian ? CdReadU32BE(buf + 2) : CdReadU32LE(buf + 2);
        parent_num = big_endian ? CdReadU16BE(buf + 6) : CdReadU16LE(buf + 6);
    }

    if (id_len == 0) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    total_size = PATH_ENTRY_HEADER_LEN + id_len + (id_len & 1U);
    if (total_size > avail_len) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    out_entry->dir_loc = dir_loc + xar_len;
    out_entry->parent_num = (USHORT)parent_num;
    out_entry->dir_id_len = (BYTE)id_len;
    out_entry->xar_len = (BYTE)xar_len;
    out_entry->entry_size = total_size;
    out_entry->dir_id_offset = PATH_ENTRY_HEADER_LEN;
    return STATUS_SUCCESS;
}
