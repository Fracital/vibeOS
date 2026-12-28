/*
 * NT 5.1 (Windows XP) UDFS (UDF / ECMA-167 / ISO 13346) core driver logic
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/fs/udfs/iso13346.h:  DESTAG, EXTENTAD, NSRLBA, NSRLENGTH,
 *                               SHORTAD, LONGAD, EXTAD, TIMESTAMP, REGID,
 *                               CHARSPEC, VSD_GENERIC, NSR_PVD, NSR_ANCHOR,
 *                               NSR_VDP, NSR_PART, NSR_LVOL, PARTMAP_PHYSICAL,
 *                               NSR_FSD, NSR_FID, NSR_ALLOC, ICBTAG,
 *                               ICBFILE, ICBEXTFILE, DESTAG_ID_*, DESTAG_VER_*
 *   - base/fs/udfs/udf.h:       UDF_VERSION_*, CDRW_PACKET_LENGTH,
 *                               CDRW_RUNOUT_LENGTH, UdfMethod2Transform*,
 *                               PARTMAP_VIRTUAL, PARTMAP_SPARABLE,
 *                               UDF_CHARSETLIST
 *   - base/fs/udfs/udfdata.c:   UdfSerial32, UdfInitializeCrc16,
 *                               UdfComputeCrc16, UdfComputeCrc16Uni, UdfHighBit
 *   - base/fs/udfs/udfinit.c:   CRC-16-ITU polynomial 4129 (0x1021)
 *   - base/fs/udfs/strucsup.c:  UdfVerifyDescriptor
 *   - base/fs/udfs/namesup.c:   UdfCheckLegalCS0Dstring,
 *                               UdfConvertCS0DstringToUnicode,
 *                               UdfCS0DstringUnicodeSize,
 *                               UdfCS0DstringIsLegalFileName,
 *                               UdfIsCharacterLegal,
 *                               UdfCrcChar base41 table
 *   - base/fs/udfs/udfprocs.h:  UdfConvertUdfTimeToNtTime, alignment macros,
 *                               ISOAllocationDescriptorSize, ISONsrFidSize
 *   - base/fs/udfs/fsctrl.c:    UdfRecognizeVolume (VRS scanner for BEA01,
 *                               NSR02, NSR03, TEA01, CD001)
 *   - base/fs/udfs/allocsup.c:  Short/Long/Extended AD extent decoding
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
typedef int16_t  SHORT;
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
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000DU)
#define STATUS_BUFFER_TOO_SMALL     ((NTSTATUS)0xC0000023U)
#define STATUS_CRC_ERROR            ((NTSTATUS)0xC000003FU)
#define STATUS_DISK_CORRUPT_ERROR   ((NTSTATUS)0xC0000032U)
#define STATUS_FILE_CORRUPT_ERROR   ((NTSTATUS)0xC0000102U)
#define STATUS_UNRECOGNIZED_VOLUME  ((NTSTATUS)0xC000014FU)
#define STATUS_END_OF_FILE          ((NTSTATUS)0xC0000011U)

/* ---- ECMA-167 / ISO 13346 constants (base/fs/udfs/iso13346.h) ---- */

#define UDF_SECTOR_SIZE             2048U
#define UDF_VRA_BOUNDARY_LOCATION   32768U
#define UDF_ANCHOR_SECTOR           256U
#define UDF_CRC16_POLYNOMIAL        4129U   /* 0x1021: x^16 + x^12 + x^5 + 1 */

#define DESTAG_SIZE                 16U
#define DESTAG_CHECKSUM_OFFSET      4U

#define DESTAG_ID_NOTSPEC           0U
#define DESTAG_ID_NSR_PVD           1U
#define DESTAG_ID_NSR_ANCHOR        2U
#define DESTAG_ID_NSR_VDP           3U
#define DESTAG_ID_NSR_IMPUSE        4U
#define DESTAG_ID_NSR_PART          5U
#define DESTAG_ID_NSR_LVOL          6U
#define DESTAG_ID_NSR_UASD          7U
#define DESTAG_ID_NSR_TERM          8U
#define DESTAG_ID_NSR_LVINTEG       9U

#define DESTAG_ID_NSR_FSD           256U
#define DESTAG_ID_NSR_FID           257U
#define DESTAG_ID_NSR_ALLOC         258U
#define DESTAG_ID_NSR_ICBIND        259U
#define DESTAG_ID_NSR_ICBTRM        260U
#define DESTAG_ID_NSR_FILE          261U
#define DESTAG_ID_NSR_EA            262U
#define DESTAG_ID_NSR_UASE          263U
#define DESTAG_ID_NSR_SBP           264U
#define DESTAG_ID_NSR_PINTEG        265U
#define DESTAG_ID_NSR_EXT_FILE      266U

#define DESTAG_VER_NSR02            2U
#define DESTAG_VER_NSR03            3U

#define VSD_IDENT_BAD               0U
#define VSD_IDENT_BEA01             1U
#define VSD_IDENT_TEA01             2U
#define VSD_IDENT_CDROM             3U
#define VSD_IDENT_CD001             4U
#define VSD_IDENT_CDW01             5U
#define VSD_IDENT_CDW02             6U
#define VSD_IDENT_NSR01             7U
#define VSD_IDENT_NSR02             8U
#define VSD_IDENT_BOOT2             9U
#define VSD_IDENT_NSR03             10U

#define NSRLENGTH_TYPE_RECORDED     0U
#define NSRLENGTH_TYPE_UNRECORDED   1U
#define NSRLENGTH_TYPE_UNALLOCATED  2U
#define NSRLENGTH_TYPE_CONTINUATION 3U
#define NSRLENGTH_LEN_MASK          0x3FFFFFFFU

#define PARTMAP_TYPE_NOTSPEC        0U
#define PARTMAP_TYPE_PHYSICAL       1U
#define PARTMAP_TYPE_PROXY          2U

#define NSR_FID_F_HIDDEN            0x01U
#define NSR_FID_F_DIRECTORY         0x02U
#define NSR_FID_F_DELETED           0x04U
#define NSR_FID_F_PARENT            0x08U
#define NSR_FID_F_META              0x10U
#define NSR_FID_CONSTANT_SIZE       38U

#define ICBTAG_F_ALLOC_MASK         0x0007U
#define ICBTAG_F_ALLOC_SHORT        0U
#define ICBTAG_F_ALLOC_LONG         1U
#define ICBTAG_F_ALLOC_EXTENDED     2U
#define ICBTAG_F_ALLOC_IMMEDIATE    3U

#define ICBTAG_FILE_T_DIRECTORY     4U
#define ICBTAG_FILE_T_FILE          5U
#define ICBTAG_FILE_T_VAT           248U
#define ICBTAG_FILE_T_REALTIME      249U

#define SHORTAD_SIZE                8U
#define LONGAD_SIZE                 16U
#define EXTAD_SIZE                  20U

#define ICBFILE_FIXED_SIZE          176U
#define ICBEXTFILE_FIXED_SIZE       216U
#define NSR_FSD_MIN_SIZE            464U
#define NSR_ANCHOR_MIN_SIZE         32U
#define NSR_PVD_MIN_SIZE            490U
#define NSR_PART_MIN_SIZE           356U
#define NSR_LVOL_MIN_SIZE           440U

#define TIMESTAMP_T_CUT             0U
#define TIMESTAMP_T_LOCAL           1U
#define TIMESTAMP_T_AGREEMENT       2U
#define TIMESTAMP_Z_MIN             (-1440)
#define TIMESTAMP_Z_MAX             1440
#define TIMESTAMP_Z_NONE            (-2047)

#define CDRW_PACKET_LENGTH          32U
#define CDRW_RUNOUT_LENGTH          7U

#define SCRATCH_BUF_SIZE            8192U
#define NAME_BUF_SIZE               1024U
#define RESULT_BUF_SIZE             1024U

/* ---- Static pools (zero imports, no heap) ---- */

static USHORT g_crc_table[256];
static BOOLEAN g_crc_initialized = FALSE;

static BYTE g_scratch_buf[SCRATCH_BUF_SIZE];
static BYTE g_name_buf[NAME_BUF_SIZE];
static BYTE g_result_buf[RESULT_BUF_SIZE];

/* ---- Parsed result structures for JS/C interop (little-endian natural) ---- */

typedef struct _UDF_ANCHOR_INFO {
    USHORT tag_ident;
    USHORT tag_version;
    USHORT tag_serial;
    ULONG  tag_lbn;
    ULONG  main_vds_len;
    ULONG  main_vds_lsn;
    ULONG  reserve_vds_len;
    ULONG  reserve_vds_lsn;
} UDF_ANCHOR_INFO;

typedef struct _UDF_PVD_INFO {
    ULONG  vol_desc_seq_num;
    ULONG  pvd_number;
    USHORT vol_set_seq;
    USHORT vol_set_seq_max;
    USHORT interchange_level;
    USHORT interchange_level_max;
    ULONG  charset_list;
    ULONG  predecessor_lbn;
    USHORT flags;
    USHORT vol_id_chars;     /* UTF-16LE code unit count written to g_name_buf */
    LONGLONG record_time_nt; /* NT FILETIME (100ns ticks since 1601-01-01) */
} UDF_PVD_INFO;

typedef struct _UDF_PART_INFO {
    ULONG  vol_desc_seq_num;
    USHORT flags;
    USHORT number;
    ULONG  access_type;
    ULONG  start_sector;
    ULONG  length_sectors;
} UDF_PART_INFO;

typedef struct _UDF_LVOL_INFO {
    ULONG  vol_desc_seq_num;
    ULONG  block_size;
    ULONG  fsd_len;
    ULONG  fsd_lbn;
    USHORT fsd_partition;
    USHORT reserved0;
    ULONG  map_table_length;
    ULONG  map_table_count;
    ULONG  integrity_len;
    ULONG  integrity_lsn;
    USHORT vol_id_chars;     /* UTF-16LE code unit count written to g_name_buf */
    USHORT reserved1;
} UDF_LVOL_INFO;

typedef struct _UDF_FSD_INFO {
    ULONG  file_set_number;
    ULONG  file_set_desc_number;
    ULONG  root_icb_len;
    ULONG  root_icb_lbn;
    USHORT root_icb_partition;
    USHORT level;
    ULONG  next_fsd_len;
    ULONG  next_fsd_lbn;
    USHORT next_fsd_partition;
    USHORT file_set_id_chars; /* UTF-16LE code unit count written to g_name_buf */
    LONGLONG record_time_nt;
} UDF_FSD_INFO;

typedef struct _UDF_FID_INFO {
    USHORT version;
    BYTE   flags;
    BYTE   file_id_len;
    USHORT imp_use_len;
    USHORT icb_partition;
    ULONG  icb_len;
    ULONG  icb_lbn;
    ULONG  total_size;       /* LongAlign(38 + FileIDLen + ImpUseLen) */
    USHORT name_chars;       /* UTF-16LE code unit count written to g_name_buf */
    USHORT reserved0;
} UDF_FID_INFO;

typedef struct _UDF_FE_INFO {
    USHORT tag_ident;        /* 261 (FE) or 266 (EXT FE) */
    USHORT icb_flags;
    BYTE   file_type;
    BYTE   alloc_type;       /* 0=short, 1=long, 2=extended, 3=immediate */
    USHORT link_count;
    ULONG  uid;
    ULONG  gid;
    ULONG  permissions;
    ULONG  ea_length;
    ULONG  alloc_length;
    ULONG  alloc_offset;     /* byte offset from start of FE to Allocs[] */
    ULONG  reserved0;
    ULONGLONG info_length;
    ULONGLONG blocks_recorded;
    ULONGLONG unique_id;
    LONGLONG access_time_nt;
    LONGLONG modify_time_nt;
} UDF_FE_INFO;

typedef struct _UDF_AD_INFO {
    BYTE   ad_type;          /* NSRLENGTH_TYPE_* (0..3) */
    BYTE   reserved0;
    USHORT partition;        /* 0 for short AD */
    ULONG  length_bytes;     /* Length & 0x3FFFFFFF */
    ULONG  lbn;
    ULONG  recorded_len;     /* EXTAD recorded len or length_bytes */
} UDF_AD_INFO;

/* ---- Minimal freestanding helpers (no libc imports) ---- */

static void udfs_zero(void *dst, size_t len) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static USHORT rd_u16_le(const BYTE *p) {
    return (USHORT)((USHORT)p[0] | ((USHORT)p[1] << 8));
}

static ULONG rd_u32_le(const BYTE *p) {
    return ((ULONG)p[0])
         | ((ULONG)p[1] << 8)
         | ((ULONG)p[2] << 16)
         | ((ULONG)p[3] << 24);
}

static ULONGLONG rd_u64_le(const BYTE *p) {
    return (ULONGLONG)rd_u32_le(p) | ((ULONGLONG)rd_u32_le(p + 4) << 32);
}

static BOOLEAN eq_ascii5(const BYTE *p, const char *s) {
    return (BOOLEAN)(p[0] == (BYTE)s[0] &&
                     p[1] == (BYTE)s[1] &&
                     p[2] == (BYTE)s[2] &&
                     p[3] == (BYTE)s[3] &&
                     p[4] == (BYTE)s[4]);
}

static ULONG long_align(ULONG v) {
    return (v + 3U) & ~3U;
}

/* ---- Buffer accessors ---- */

WASM_EXPORT BYTE *udf_get_scratch_buf(void) { return g_scratch_buf; }
WASM_EXPORT ULONG udf_get_scratch_size(void) { return SCRATCH_BUF_SIZE; }
WASM_EXPORT BYTE *udf_get_name_buf(void) { return g_name_buf; }
WASM_EXPORT ULONG udf_get_name_buf_size(void) { return NAME_BUF_SIZE; }
WASM_EXPORT BYTE *udf_get_result_buf(void) { return g_result_buf; }
WASM_EXPORT ULONG udf_get_result_size(void) { return RESULT_BUF_SIZE; }

/* ---- CRC-16-ITU & checksum (base/fs/udfs/udfdata.c, udfinit.c) ---- */

WASM_EXPORT void udf_init_crc16(ULONG polynomial) {
    ULONG n, i, crc;
    if (polynomial == 0U) {
        polynomial = UDF_CRC16_POLYNOMIAL;
    }
    for (n = 0; n < 256U; n++) {
        crc = n << 8;
        for (i = 0; i < 8U; i++) {
            if (crc & 0x8000U) {
                crc = (crc << 1) ^ polynomial;
            } else {
                crc <<= 1;
            }
            crc &= 0xFFFFU;
        }
        g_crc_table[n] = (USHORT)crc;
    }
    g_crc_initialized = TRUE;
}

static void ensure_crc_table(void) {
    if (!g_crc_initialized) {
        udf_init_crc16(UDF_CRC16_POLYNOMIAL);
    }
}

WASM_EXPORT USHORT udf_compute_crc16(const BYTE *buf, ULONG byte_count) {
    USHORT crc = 0;
    ULONG i;
    ensure_crc_table();
    if (!buf) {
        return 0;
    }
    for (i = 0; i < byte_count; i++) {
        crc = (USHORT)(g_crc_table[((crc >> 8) ^ buf[i]) & 0xFFU] ^ (crc << 8));
    }
    return crc;
}

WASM_EXPORT USHORT udf_compute_crc16_uni(const WCHAR *buf, ULONG char_count) {
    USHORT crc = 0;
    ULONG i;
    ensure_crc_table();
    if (!buf) {
        return 0;
    }
    for (i = 0; i < char_count; i++) {
        USHORT ch = buf[i];
        crc = (USHORT)(g_crc_table[((crc >> 8) ^ ((ch >> 8) & 0xFFU)) & 0xFFU] ^ (crc << 8));
        crc = (USHORT)(g_crc_table[((crc >> 8) ^ (ch & 0xFFU)) & 0xFFU] ^ (crc << 8));
    }
    return crc;
}

WASM_EXPORT BYTE udf_compute_tag_checksum(const BYTE *tag16) {
    BYTE sum = 0;
    ULONG i;
    if (!tag16) {
        return 0;
    }
    for (i = 0; i < DESTAG_SIZE; i++) {
        if (i == DESTAG_CHECKSUM_OFFSET) {
            continue;
        }
        sum = (BYTE)(sum + tag16[i]);
    }
    return sum;
}

WASM_EXPORT ULONG udf_serial32(const BYTE *buf, ULONG byte_count) {
    BYTE bytes[4] = { 0, 0, 0, 0 };
    ULONG i = 0;
    if (!buf) {
        return 0;
    }
    while (byte_count--) {
        bytes[byte_count & 0x3U] = (BYTE)(bytes[byte_count & 0x3U] + buf[i++]);
    }
    return rd_u32_le(bytes);
}

WASM_EXPORT ULONG udf_high_bit(ULONG word) {
    ULONG offset = 31U;
    ULONG mask = 0x80000000U;
    if (word == 0U) {
        return 0U;
    }
    while ((word & mask) == 0U) {
        offset--;
        mask >>= 1;
    }
    return offset;
}

/* ---- Descriptor Tag validator (base/fs/udfs/strucsup.c: UdfVerifyDescriptor) ---- */

WASM_EXPORT NTSTATUS udf_verify_descriptor(
    const BYTE *desc,
    USHORT expected_tag,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    USHORT tag_ident;
    USHORT tag_version;
    BYTE   tag_checksum;
    USHORT tag_crc;
    USHORT tag_crc_len;
    ULONG  tag_lbn;
    BYTE   calc_checksum;
    USHORT calc_crc;

    if (!desc || buf_size < DESTAG_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }

    tag_ident    = rd_u16_le(desc + 0);
    tag_version  = rd_u16_le(desc + 2);
    tag_checksum = desc[4];
    tag_crc      = rd_u16_le(desc + 8);
    tag_crc_len  = rd_u16_le(desc + 10);
    tag_lbn      = rd_u32_le(desc + 12);

    if (!(tag_version == DESTAG_VER_NSR02 ||
          (tag_version == DESTAG_VER_NSR03 && allow_nsr03))) {
        return STATUS_CRC_ERROR;
    }

    if (tag_lbn != expected_lbn) {
        return STATUS_CRC_ERROR;
    }

    if (tag_ident != expected_tag) {
        return STATUS_CRC_ERROR;
    }

    calc_checksum = udf_compute_tag_checksum(desc);
    if (calc_checksum != tag_checksum) {
        return STATUS_CRC_ERROR;
    }

    if (tag_crc_len == 0U || tag_crc_len > (buf_size - DESTAG_SIZE)) {
        return STATUS_CRC_ERROR;
    }

    calc_crc = udf_compute_crc16(desc + DESTAG_SIZE, tag_crc_len);
    if (calc_crc != tag_crc) {
        return STATUS_CRC_ERROR;
    }

    return STATUS_SUCCESS;
}

/* ---- Method 2 CD-RW packet/runout transforms (base/fs/udfs/udf.h) ---- */

WASM_EXPORT ULONG udf_method2_transform_sector(ULONG sector) {
    return sector + ((sector / CDRW_PACKET_LENGTH) * CDRW_RUNOUT_LENGTH);
}

WASM_EXPORT ULONG udf_method2_next_runout_sectors(ULONG sector) {
    return CDRW_PACKET_LENGTH - (sector % CDRW_PACKET_LENGTH);
}

WASM_EXPORT ULONGLONG udf_method2_transform_byte_offset(ULONGLONG byte_offset, ULONG sector_shift) {
    ULONGLONG sector = byte_offset >> sector_shift;
    ULONGLONG extra_sectors = (sector / CDRW_PACKET_LENGTH) * CDRW_RUNOUT_LENGTH;
    return byte_offset + (extra_sectors << sector_shift);
}

/* ---- Volume Recognition Sequence classifier (base/fs/udfs/fsctrl.c) ---- */

WASM_EXPORT ULONG udf_classify_vsd(const BYTE *vsd2048) {
    const BYTE *ident;
    if (!vsd2048) {
        return VSD_IDENT_BAD;
    }
    ident = vsd2048 + 1;
    if (eq_ascii5(ident, "BEA01")) return VSD_IDENT_BEA01;
    if (eq_ascii5(ident, "TEA01")) return VSD_IDENT_TEA01;
    if (eq_ascii5(ident, "CDROM")) return VSD_IDENT_CDROM;
    if (eq_ascii5(ident, "CD001")) return VSD_IDENT_CD001;
    if (eq_ascii5(ident, "CDW01")) return VSD_IDENT_CDW01;
    if (eq_ascii5(ident, "CDW02")) return VSD_IDENT_CDW02;
    if (eq_ascii5(ident, "NSR01")) return VSD_IDENT_NSR01;
    if (eq_ascii5(ident, "NSR02")) return VSD_IDENT_NSR02;
    if (eq_ascii5(ident, "BOOT2")) return VSD_IDENT_BOOT2;
    if (eq_ascii5(ident, "NSR03")) return VSD_IDENT_NSR03;
    return VSD_IDENT_BAD;
}

/*
 * Scan a buffer of consecutive 2048-byte VSD sectors starting at offset 0.
 * Returns NSR version found (VSD_IDENT_NSR02 / VSD_IDENT_NSR03), or 0 if not UDF.
 * Sets *out_bridge = 1 if CD001 was seen before BEA01.
 */
WASM_EXPORT ULONG udf_recognize_vrs(const BYTE *buf, ULONG buf_size, BYTE *out_bridge) {
    BOOLEAN found_bea = FALSE;
    ULONG nsr_ver = 0U;
    BOOLEAN bridge = FALSE;
    ULONG off;

    if (out_bridge) {
        *out_bridge = 0;
    }
    if (!buf || buf_size < UDF_SECTOR_SIZE) {
        return 0U;
    }

    for (off = 0U; off + UDF_SECTOR_SIZE <= buf_size; off += UDF_SECTOR_SIZE) {
        const BYTE *vsd = buf + off;
        BYTE type = vsd[0];
        ULONG id = udf_classify_vsd(vsd);

        if (id == VSD_IDENT_CD001) {
            if (!found_bea) {
                bridge = TRUE;
            }
            if (type == 255U) {
                continue;
            }
        } else if (id == VSD_IDENT_BEA01 && type == 0U) {
            found_bea = TRUE;
        } else if (found_bea && type == 0U &&
                   (id == VSD_IDENT_NSR02 || id == VSD_IDENT_NSR03)) {
            nsr_ver = id;
        } else if (found_bea && type == 0U && id == VSD_IDENT_TEA01) {
            break;
        } else if (id == VSD_IDENT_BAD && type == 0U) {
            break;
        }
    }

    if (out_bridge) {
        *out_bridge = bridge ? (BYTE)1 : (BYTE)0;
    }
    return nsr_ver;
}

/* ---- Timestamp conversion (base/fs/udfs/udfprocs.h: UdfConvertUdfTimeToNtTime) ---- */

static BOOLEAN is_leap_year(ULONG y) {
    return (BOOLEAN)((y % 4U == 0U && y % 100U != 0U) || (y % 400U == 0U));
}

static ULONG days_in_month(ULONG y, ULONG m) {
    static const BYTE mdays[12] = { 31,28,31,30,31,30,31,31,30,31,30,31 };
    if (m < 1U || m > 12U) {
        return 0U;
    }
    if (m == 2U && is_leap_year(y)) {
        return 29U;
    }
    return (ULONG)mdays[m - 1U];
}

static LONGLONG days_before_year(ULONG year) {
    LONGLONG y = (LONGLONG)year - 1601;
    LONGLONG d = y * 365;
    d += y / 4;
    d -= y / 100;
    d += y / 400;
    return d;
}

WASM_EXPORT LONGLONG udf_timestamp_to_nt_time(const BYTE *ts12) {
    USHORT type_and_zone;
    SHORT  zone;
    USHORT type;
    USHORT year;
    BYTE   month, day, hour, minute, second, centisec, usec100, usec;
    ULONG  m;
    LONGLONG days;
    LONGLONG ticks;

    if (!ts12) {
        return 0;
    }

    type_and_zone = rd_u16_le(ts12 + 0);
    type = (USHORT)((type_and_zone >> 12) & 0x0FU);
    /* Sign-extend 12-bit zone field */
    zone = (SHORT)(type_and_zone & 0x0FFFU);
    if (zone & 0x0800) {
        zone = (SHORT)(zone | (SHORT)0xF000);
    }

    year     = rd_u16_le(ts12 + 2);
    month    = ts12[4];
    day      = ts12[5];
    hour     = ts12[6];
    minute   = ts12[7];
    second   = ts12[8];
    centisec = ts12[9];
    usec100  = ts12[10];
    usec     = ts12[11];

    if (type > TIMESTAMP_T_LOCAL) {
        return 0;
    }
    if (!((zone >= TIMESTAMP_Z_MIN && zone <= TIMESTAMP_Z_MAX) ||
          zone == TIMESTAMP_Z_NONE)) {
        return 0;
    }
    if (year < 1601U || year > 9999U) {
        return 0;
    }
    if (month < 1U || month > 12U) {
        return 0;
    }
    if (day < 1U || day > days_in_month(year, month)) {
        return 0;
    }
    if (hour > 23U || minute > 59U || second > 59U) {
        return 0;
    }

    days = days_before_year(year);
    for (m = 1U; m < month; m++) {
        days += (LONGLONG)days_in_month(year, m);
    }
    days += (LONGLONG)(day - 1U);

    ticks = (((days * 24 + (LONGLONG)hour) * 60 + (LONGLONG)minute) * 60 + (LONGLONG)second) * 10000000LL;
    ticks += ((LONGLONG)centisec * 10000LL + (LONGLONG)usec100 * 100LL + (LONGLONG)usec) * 10LL;

    if (type == TIMESTAMP_T_LOCAL && zone != TIMESTAMP_Z_NONE) {
        ticks += (LONGLONG)(-zone) * (60LL * 10000000LL);
    }

    return ticks;
}

/* ---- CS0 OSTA Compressed Unicode decoder (base/fs/udfs/namesup.c) ---- */

WASM_EXPORT BOOLEAN udf_check_legal_cs0_dstring(
    const BYTE *dstring,
    BYTE length,
    BYTE field_length
) {
    BYTE name_length;
    BYTE comp_id;

    if (!dstring || (length == 0U && field_length == 0U)) {
        return FALSE;
    }

    if (length != 0U) {
        name_length = length;
        field_length = length;
    } else {
        name_length = dstring[field_length - 1U];
    }

    if (name_length <= 1U || name_length > field_length) {
        return FALSE;
    }

    comp_id = dstring[0];
    if (comp_id != 8U && comp_id != 16U) {
        return FALSE;
    }

    if (comp_id == 16U && (name_length & 1U) == 0U) {
        return FALSE;
    }

    return TRUE;
}

WASM_EXPORT USHORT udf_cs0_unicode_bytes(BYTE comp_id, BYTE dstring_len) {
    if (dstring_len <= 1U) {
        return 0U;
    }
    if (comp_id == 8U) {
        return (USHORT)(2U * (ULONG)(dstring_len - 1U));
    }
    if (comp_id == 16U) {
        return (USHORT)(dstring_len - 1U);
    }
    return 0U;
}

/*
 * Decode OSTA CS0 dstring to UTF-16LE in out_utf16 (capacity out_max_chars WCHARs).
 * If length != 0, treats dstring[0..length-1] as uncounted CS0 bytes.
 * If length == 0, reads dstring[field_length-1] as the ECMA-167 1/7.2.12 length.
 * Returns number of UTF-16LE WCHARs written, or 0xFFFFFFFF on invalid CS0.
 */
WASM_EXPORT ULONG udf_decode_cs0_to_utf16le(
    const BYTE *dstring,
    BYTE length,
    BYTE field_length,
    WCHAR *out_utf16,
    ULONG out_max_chars
) {
    BYTE comp_id;
    BYTE name_len;
    ULONG char_count;
    ULONG i;

    if (!udf_check_legal_cs0_dstring(dstring, length, field_length)) {
        return 0xFFFFFFFFU;
    }

    comp_id = dstring[0];
    name_len = (length != 0U) ? length : dstring[field_length - 1U];

    if (comp_id == 8U) {
        char_count = (ULONG)(name_len - 1U);
    } else {
        char_count = (ULONG)(name_len - 1U) / 2U;
    }

    if (out_utf16 && out_max_chars > 0U) {
        if (char_count > out_max_chars) {
            char_count = out_max_chars;
        }
        if (comp_id == 8U) {
            for (i = 0; i < char_count; i++) {
                out_utf16[i] = (WCHAR)dstring[1U + i];
            }
        } else {
            for (i = 0; i < char_count; i++) {
                BYTE hi = dstring[1U + i * 2U];
                BYTE lo = dstring[1U + i * 2U + 1U];
                out_utf16[i] = (WCHAR)(((USHORT)hi << 8) | (USHORT)lo);
            }
        }
    }

    return char_count;
}

/* NT FsRtlIsAnsiCharacterLegalHpfs (without wildcards) check from UdfIsCharacterLegal */
WASM_EXPORT BOOLEAN udf_is_char_legal(USHORT ch) {
    if (ch < 0x20U) {
        return FALSE;
    }
    if (ch == '"' || ch == '*' || ch == '/' || ch == ':' ||
        ch == '<' || ch == '>' || ch == '?' || ch == '\\' || ch == '|') {
        return FALSE;
    }
    if (ch == 0x7FU) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOLEAN udf_cs0_is_legal_filename(const BYTE *dstring, BYTE length) {
    BYTE comp_id;
    ULONG step;
    ULONG pos;
    USHORT ch = 0;

    if (!udf_check_legal_cs0_dstring(dstring, length, length)) {
        return FALSE;
    }

    comp_id = dstring[0];
    step = (comp_id == 16U) ? 2U : 1U;

    for (pos = 1U; pos + step <= (ULONG)length; pos += step) {
        if (step == 2U) {
            ch = (USHORT)(((USHORT)dstring[pos] << 8) | (USHORT)dstring[pos + 1U]);
        } else {
            ch = (USHORT)dstring[pos];
        }
        if (!udf_is_char_legal(ch)) {
            return FALSE;
        }
    }

    if (ch == (USHORT)'.' || ch == (USHORT)' ') {
        return FALSE;
    }

    return TRUE;
}

/* Base-41 CRC suffix alphabet from base/fs/udfs/namesup.c */
WASM_EXPORT BYTE udf_crc_char(BYTE index) {
    static const char k_crc_chars[42] = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ#_~-@";
    return (index < 41U) ? (BYTE)k_crc_chars[index] : (BYTE)0;
}

/* ---- Descriptor parsers (output written to g_result_buf / g_name_buf) ---- */

WASM_EXPORT NTSTATUS udf_parse_anchor_vdp(
    const BYTE *buf,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    NTSTATUS st;
    UDF_ANCHOR_INFO *out = (UDF_ANCHOR_INFO *)g_result_buf;

    if (!buf || buf_size < NSR_ANCHOR_MIN_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    st = udf_verify_descriptor(buf, DESTAG_ID_NSR_ANCHOR, buf_size, expected_lbn, allow_nsr03);
    if (!NT_SUCCESS(st)) {
        return st;
    }

    udfs_zero(out, sizeof(*out));
    out->tag_ident       = rd_u16_le(buf + 0);
    out->tag_version     = rd_u16_le(buf + 2);
    out->tag_serial      = rd_u16_le(buf + 6);
    out->tag_lbn         = rd_u32_le(buf + 12);
    out->main_vds_len    = rd_u32_le(buf + 16);
    out->main_vds_lsn    = rd_u32_le(buf + 20);
    out->reserve_vds_len = rd_u32_le(buf + 24);
    out->reserve_vds_lsn = rd_u32_le(buf + 28);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS udf_parse_pvd(
    const BYTE *buf,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    NTSTATUS st;
    UDF_PVD_INFO *out = (UDF_PVD_INFO *)g_result_buf;
    ULONG nchars;

    if (!buf || buf_size < NSR_PVD_MIN_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    st = udf_verify_descriptor(buf, DESTAG_ID_NSR_PVD, buf_size, expected_lbn, allow_nsr03);
    if (!NT_SUCCESS(st)) {
        return st;
    }

    udfs_zero(out, sizeof(*out));
    out->vol_desc_seq_num      = rd_u32_le(buf + 16);
    out->pvd_number            = rd_u32_le(buf + 20);
    out->vol_set_seq           = rd_u16_le(buf + 56);
    out->vol_set_seq_max       = rd_u16_le(buf + 58);
    out->interchange_level     = rd_u16_le(buf + 60);
    out->interchange_level_max = rd_u16_le(buf + 62);
    out->charset_list          = rd_u32_le(buf + 64);
    out->record_time_nt        = udf_timestamp_to_nt_time(buf + 376);
    out->predecessor_lbn       = rd_u32_le(buf + 484);
    out->flags                 = rd_u16_le(buf + 488);

    nchars = udf_decode_cs0_to_utf16le(buf + 24, 0, 32,
                                       (WCHAR *)g_name_buf,
                                       NAME_BUF_SIZE / 2U);
    out->vol_id_chars = (nchars == 0xFFFFFFFFU) ? 0U : (USHORT)nchars;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS udf_parse_partition_desc(
    const BYTE *buf,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    NTSTATUS st;
    UDF_PART_INFO *out = (UDF_PART_INFO *)g_result_buf;

    if (!buf || buf_size < NSR_PART_MIN_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    st = udf_verify_descriptor(buf, DESTAG_ID_NSR_PART, buf_size, expected_lbn, allow_nsr03);
    if (!NT_SUCCESS(st)) {
        return st;
    }

    udfs_zero(out, sizeof(*out));
    out->vol_desc_seq_num = rd_u32_le(buf + 16);
    out->flags            = rd_u16_le(buf + 20);
    out->number           = rd_u16_le(buf + 22);
    out->access_type      = rd_u32_le(buf + 184);
    out->start_sector     = rd_u32_le(buf + 188);
    out->length_sectors   = rd_u32_le(buf + 192);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS udf_parse_lvol_desc(
    const BYTE *buf,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    NTSTATUS st;
    UDF_LVOL_INFO *out = (UDF_LVOL_INFO *)g_result_buf;
    ULONG map_len;
    ULONG nchars;

    if (!buf || buf_size < NSR_LVOL_MIN_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    st = udf_verify_descriptor(buf, DESTAG_ID_NSR_LVOL, buf_size, expected_lbn, allow_nsr03);
    if (!NT_SUCCESS(st)) {
        return st;
    }

    map_len = rd_u32_le(buf + 264);
    if (map_len > buf_size - NSR_LVOL_MIN_SIZE) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    udfs_zero(out, sizeof(*out));
    out->vol_desc_seq_num = rd_u32_le(buf + 16);
    out->block_size       = rd_u32_le(buf + 212);
    out->fsd_len          = rd_u32_le(buf + 248);
    out->fsd_lbn          = rd_u32_le(buf + 252);
    out->fsd_partition    = rd_u16_le(buf + 256);
    out->map_table_length = map_len;
    out->map_table_count  = rd_u32_le(buf + 268);
    out->integrity_len    = rd_u32_le(buf + 432);
    out->integrity_lsn    = rd_u32_le(buf + 436);

    nchars = udf_decode_cs0_to_utf16le(buf + 84, 0, 128,
                                       (WCHAR *)g_name_buf,
                                       NAME_BUF_SIZE / 2U);
    out->vol_id_chars = (nchars == 0xFFFFFFFFU) ? 0U : (USHORT)nchars;
    return STATUS_SUCCESS;
}

/*
 * Parse a partition map entry at offset `entry_offset` inside an LVD MapTable.
 * Writes:
 *   result[0] = map type (1=physical, 2=virtual/sparable/proxy)
 *   result[1] = map length in bytes (6 for type 1, 64 for type 2)
 *   result[2] = vol_set_seq (type 1) or 0
 *   result[3] = partition number (type 1) or 0
 * Returns STATUS_SUCCESS or STATUS_DISK_CORRUPT_ERROR.
 */
WASM_EXPORT NTSTATUS udf_parse_partition_map(
    const BYTE *map_table,
    ULONG map_table_len,
    ULONG entry_offset
) {
    ULONG *out = (ULONG *)g_result_buf;
    BYTE type;
    BYTE len;
    const BYTE *p;

    if (!map_table || entry_offset + 2U > map_table_len) {
        return STATUS_END_OF_FILE;
    }

    p = map_table + entry_offset;
    type = p[0];
    len  = p[1];

    if (len < 2U || entry_offset + (ULONG)len > map_table_len) {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    udfs_zero(out, 16U);
    out[0] = (ULONG)type;
    out[1] = (ULONG)len;

    if (type == PARTMAP_TYPE_PHYSICAL) {
        if (len != 6U) {
            return STATUS_DISK_CORRUPT_ERROR;
        }
        out[2] = (ULONG)rd_u16_le(p + 2);
        out[3] = (ULONG)rd_u16_le(p + 4);
    } else if (type == PARTMAP_TYPE_PROXY) {
        if (len != 64U) {
            return STATUS_DISK_CORRUPT_ERROR;
        }
        /* PARTMAP_VIRTUAL / PARTMAP_SPARABLE carry VolSetSeq at +36, Partition at +38 */
        out[2] = (ULONG)rd_u16_le(p + 36);
        out[3] = (ULONG)rd_u16_le(p + 38);
    } else {
        return STATUS_DISK_CORRUPT_ERROR;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS udf_parse_fsd(
    const BYTE *buf,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    NTSTATUS st;
    UDF_FSD_INFO *out = (UDF_FSD_INFO *)g_result_buf;
    ULONG nchars;

    if (!buf || buf_size < NSR_FSD_MIN_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    st = udf_verify_descriptor(buf, DESTAG_ID_NSR_FSD, buf_size, expected_lbn, allow_nsr03);
    if (!NT_SUCCESS(st)) {
        return st;
    }

    udfs_zero(out, sizeof(*out));
    out->record_time_nt       = udf_timestamp_to_nt_time(buf + 16);
    out->level                = rd_u16_le(buf + 28);
    out->file_set_number      = rd_u32_le(buf + 40);
    out->file_set_desc_number = rd_u32_le(buf + 44);
    out->root_icb_len         = rd_u32_le(buf + 400);
    out->root_icb_lbn         = rd_u32_le(buf + 404);
    out->root_icb_partition   = rd_u16_le(buf + 408);
    out->next_fsd_len         = rd_u32_le(buf + 448);
    out->next_fsd_lbn         = rd_u32_le(buf + 452);
    out->next_fsd_partition   = rd_u16_le(buf + 456);

    nchars = udf_decode_cs0_to_utf16le(buf + 304, 0, 32,
                                       (WCHAR *)g_name_buf,
                                       NAME_BUF_SIZE / 2U);
    out->file_set_id_chars = (nchars == 0xFFFFFFFFU) ? 0U : (USHORT)nchars;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG udf_fid_total_size(BYTE file_id_len, USHORT imp_use_len) {
    return long_align(NSR_FID_CONSTANT_SIZE + (ULONG)file_id_len + (ULONG)imp_use_len);
}

WASM_EXPORT NTSTATUS udf_parse_fid(
    const BYTE *buf,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    NTSTATUS st;
    UDF_FID_INFO *out = (UDF_FID_INFO *)g_result_buf;
    BYTE   fid_len;
    USHORT imp_len;
    ULONG  total;
    ULONG  nchars = 0U;

    if (!buf || buf_size < NSR_FID_CONSTANT_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    fid_len = buf[19];
    imp_len = rd_u16_le(buf + 36);
    total   = udf_fid_total_size(fid_len, imp_len);
    if (total > buf_size) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    st = udf_verify_descriptor(buf, DESTAG_ID_NSR_FID, total, expected_lbn, allow_nsr03);
    if (!NT_SUCCESS(st)) {
        return st;
    }

    udfs_zero(out, sizeof(*out));
    out->version       = rd_u16_le(buf + 16);
    out->flags         = buf[18];
    out->file_id_len   = fid_len;
    out->imp_use_len   = imp_len;
    out->icb_len       = rd_u32_le(buf + 20);
    out->icb_lbn       = rd_u32_le(buf + 24);
    out->icb_partition = rd_u16_le(buf + 28);
    out->total_size    = total;

    if (fid_len > 0U && !(out->flags & NSR_FID_F_PARENT)) {
        ULONG decoded = udf_decode_cs0_to_utf16le(
            buf + NSR_FID_CONSTANT_SIZE + imp_len,
            fid_len,
            fid_len,
            (WCHAR *)g_name_buf,
            NAME_BUF_SIZE / 2U
        );
        if (decoded == 0xFFFFFFFFU) {
            return STATUS_FILE_CORRUPT_ERROR;
        }
        nchars = decoded;
    }
    out->name_chars = (USHORT)nchars;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS udf_parse_file_entry(
    const BYTE *buf,
    ULONG buf_size,
    ULONG expected_lbn,
    BOOLEAN allow_nsr03
) {
    USHORT tag_ident;
    BOOLEAN is_ext;
    ULONG fixed_size;
    NTSTATUS st;
    UDF_FE_INFO *out = (UDF_FE_INFO *)g_result_buf;
    ULONG ea_len;
    ULONG alloc_len;

    if (!buf || buf_size < ICBFILE_FIXED_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    tag_ident = rd_u16_le(buf + 0);
    if (tag_ident == DESTAG_ID_NSR_FILE) {
        is_ext = FALSE;
        fixed_size = ICBFILE_FIXED_SIZE;
    } else if (tag_ident == DESTAG_ID_NSR_EXT_FILE && allow_nsr03) {
        is_ext = TRUE;
        fixed_size = ICBEXTFILE_FIXED_SIZE;
        if (buf_size < fixed_size) {
            return STATUS_BUFFER_TOO_SMALL;
        }
    } else {
        return STATUS_CRC_ERROR;
    }

    st = udf_verify_descriptor(buf, tag_ident, buf_size, expected_lbn, allow_nsr03);
    if (!NT_SUCCESS(st)) {
        return st;
    }

    udfs_zero(out, sizeof(*out));
    out->tag_ident   = tag_ident;
    out->file_type   = buf[27];
    out->icb_flags   = rd_u16_le(buf + 34);
    out->alloc_type  = (BYTE)(out->icb_flags & ICBTAG_F_ALLOC_MASK);
    out->uid         = rd_u32_le(buf + 36);
    out->gid         = rd_u32_le(buf + 40);
    out->permissions = rd_u32_le(buf + 44);
    out->link_count  = rd_u16_le(buf + 48);
    out->info_length = rd_u64_le(buf + 56);

    if (!is_ext) {
        out->blocks_recorded = rd_u64_le(buf + 64);
        out->access_time_nt  = udf_timestamp_to_nt_time(buf + 72);
        out->modify_time_nt  = udf_timestamp_to_nt_time(buf + 84);
        out->unique_id       = rd_u64_le(buf + 160);
        ea_len               = rd_u32_le(buf + 168);
        alloc_len            = rd_u32_le(buf + 172);
    } else {
        out->blocks_recorded = rd_u64_le(buf + 72);
        out->access_time_nt  = udf_timestamp_to_nt_time(buf + 80);
        out->modify_time_nt  = udf_timestamp_to_nt_time(buf + 92);
        out->unique_id       = rd_u64_le(buf + 200);
        ea_len               = rd_u32_le(buf + 208);
        alloc_len            = rd_u32_le(buf + 212);
    }

    if (ea_len > buf_size - fixed_size || alloc_len > buf_size - fixed_size - ea_len) {
        return STATUS_FILE_CORRUPT_ERROR;
    }

    out->ea_length    = ea_len;
    out->alloc_length = alloc_len;
    out->alloc_offset = fixed_size + ea_len;
    return STATUS_SUCCESS;
}

/* ---- Allocation Descriptor math (base/fs/udfs/iso13346.h, allocsup.c) ---- */

WASM_EXPORT ULONG udf_ad_size(BYTE alloc_type) {
    if (alloc_type == ICBTAG_F_ALLOC_SHORT)    return SHORTAD_SIZE;
    if (alloc_type == ICBTAG_F_ALLOC_LONG)     return LONGAD_SIZE;
    if (alloc_type == ICBTAG_F_ALLOC_EXTENDED) return EXTAD_SIZE;
    return 0U;
}

WASM_EXPORT NTSTATUS udf_parse_ad(const BYTE *buf, ULONG buf_size, BYTE alloc_type) {
    UDF_AD_INFO *out = (UDF_AD_INFO *)g_result_buf;
    ULONG need = udf_ad_size(alloc_type);
    ULONG raw_len;

    if (!buf || need == 0U || buf_size < need) {
        return STATUS_INVALID_PARAMETER;
    }

    udfs_zero(out, sizeof(*out));
    if (alloc_type == ICBTAG_F_ALLOC_SHORT) {
        raw_len = rd_u32_le(buf + 0);
        out->ad_type      = (BYTE)(raw_len >> 30);
        out->length_bytes = raw_len & NSRLENGTH_LEN_MASK;
        out->lbn          = rd_u32_le(buf + 4);
        out->partition    = 0U;
        out->recorded_len = out->length_bytes;
    } else if (alloc_type == ICBTAG_F_ALLOC_LONG) {
        raw_len = rd_u32_le(buf + 0);
        out->ad_type      = (BYTE)(raw_len >> 30);
        out->length_bytes = raw_len & NSRLENGTH_LEN_MASK;
        out->lbn          = rd_u32_le(buf + 4);
        out->partition    = rd_u16_le(buf + 8);
        out->recorded_len = out->length_bytes;
    } else {
        raw_len = rd_u32_le(buf + 0);
        out->ad_type      = (BYTE)(raw_len >> 30);
        out->length_bytes = raw_len & NSRLENGTH_LEN_MASK;
        out->recorded_len = rd_u32_le(buf + 4) & NSRLENGTH_LEN_MASK;
        out->lbn          = rd_u32_le(buf + 12);
        out->partition    = rd_u16_le(buf + 16);
    }

    return STATUS_SUCCESS;
}

/*
 * Resolve a logical file byte offset against an array of short/long/extended
 * allocation descriptors inside a File Entry.
 * Writes matched physical sector (part_start + lbn + delta_sectors) and
 * contiguous byte count remaining in that extent to g_result_buf:
 *   u32[0] = ad_type (0=recorded, 1=unrecorded, 2=unallocated, 3=continuation)
 *   u32[1] = physical_sector (for type 0/1; 0 for type 2)
 *   u32[2] = remaining_bytes_in_extent
 *   u32[3] = extent_partition (0 for short AD)
 *   u32[4] = extent_lbn
 */
WASM_EXPORT NTSTATUS udf_lookup_extent(
    const BYTE *allocs,
    ULONG alloc_len,
    BYTE alloc_type,
    ULONG block_size,
    ULONG part_start_sector,
    ULONGLONG file_offset
) {
    ULONG step = udf_ad_size(alloc_type);
    ULONG pos = 0U;
    ULONGLONG cur_off = 0ULL;
    ULONG *out = (ULONG *)g_result_buf;

    if (!allocs || step == 0U || block_size == 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    while (pos + step <= alloc_len) {
        ULONG raw_len = rd_u32_le(allocs + pos);
        BYTE  ad_type = (BYTE)(raw_len >> 30);
        ULONG ext_len = raw_len & NSRLENGTH_LEN_MASK;
        ULONG ext_lbn;
        USHORT ext_part = 0U;

        if (ext_len == 0U) {
            break;
        }

        if (alloc_type == ICBTAG_F_ALLOC_SHORT) {
            ext_lbn = rd_u32_le(allocs + pos + 4);
        } else if (alloc_type == ICBTAG_F_ALLOC_LONG) {
            ext_lbn  = rd_u32_le(allocs + pos + 4);
            ext_part = rd_u16_le(allocs + pos + 8);
        } else {
            ext_lbn  = rd_u32_le(allocs + pos + 12);
            ext_part = rd_u16_le(allocs + pos + 16);
        }

        if (ad_type == NSRLENGTH_TYPE_CONTINUATION) {
            udfs_zero(out, 20U);
            out[0] = (ULONG)ad_type;
            out[1] = part_start_sector + ext_lbn;
            out[2] = ext_len;
            out[3] = (ULONG)ext_part;
            out[4] = ext_lbn;
            return STATUS_SUCCESS;
        }

        if (file_offset >= cur_off && file_offset < cur_off + (ULONGLONG)ext_len) {
            ULONGLONG delta = file_offset - cur_off;
            ULONGLONG delta_sectors = delta / (ULONGLONG)block_size;
            ULONG remaining = (ULONG)((ULONGLONG)ext_len - delta);
            udfs_zero(out, 20U);
            out[0] = (ULONG)ad_type;
            out[1] = (ad_type == NSRLENGTH_TYPE_UNALLOCATED)
                         ? 0U
                         : (part_start_sector + ext_lbn + (ULONG)delta_sectors);
            out[2] = remaining;
            out[3] = (ULONG)ext_part;
            out[4] = ext_lbn;
            return STATUS_SUCCESS;
        }

        cur_off += (ULONGLONG)ext_len;
        pos += step;
    }

    return STATUS_END_OF_FILE;
}
