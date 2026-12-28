/*
 * PKWARE APPNOTE.TXT ZIP and ZIP64 archive format core ported to standalone
 * C for wasm32-freestanding (backing zipfldr.dll / Explorer Compressed Folders).
 *
 * Specification origins:
 *   - PKWARE APPNOTE.TXT 6.3.10:
 *       Local File Header signature:                    0x04034b50 (30 bytes)
 *       Central Directory File Header signature:        0x02014b50 (46 bytes)
 *       End of Central Directory (EOCD) signature:      0x06054b50 (22 bytes)
 *       ZIP64 End of Central Directory signature:       0x06064b50 (56 bytes)
 *       ZIP64 EOCD Locator signature:                   0x07064b50 (20 bytes)
 *       Data Descriptor signature (optional):           0x08074b50 (16 bytes)
 *       Extra Field TLV: header_id (u16), data_size (u16), payload
 *       ZIP64 Extended Information Extra Field ID:      0x0001
 *       Compression method STORE:                       0
 *       General purpose bit flag 11 (UTF-8 encoding):   0x0800
 *       MS-DOS date/time bit-packed format (FAT epoch 1980-01-01)
 *   - IEEE 802.3 / ISO 3309 CRC-32 (polynomial 0xEDB88320, reflected 0x04C11DB7)
 *
 * Notes on standalone behavior:
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - All multi-byte reads/writes are unaligned little-endian and bounds-checked.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- PKWARE APPNOTE.TXT signatures ---- */

#define ZIP_SIG_LOCAL_FILE_HDR       0x04034B50u
#define ZIP_SIG_DATA_DESCRIPTOR      0x08074B50u
#define ZIP_SIG_CENTRAL_DIR_HDR      0x02014B50u
#define ZIP_SIG_EOCD                 0x06054B50u
#define ZIP_SIG_ZIP64_EOCD           0x06064B50u
#define ZIP_SIG_ZIP64_EOCD_LOCATOR   0x07064B50u

/* ---- Fixed header sizes ---- */

#define ZIP_LFH_FIXED_SIZE           30u
#define ZIP_CDH_FIXED_SIZE           46u
#define ZIP_EOCD_FIXED_SIZE          22u
#define ZIP_ZIP64_EOCD_FIXED_SIZE    56u
#define ZIP_ZIP64_LOC_FIXED_SIZE     20u
#define ZIP_MAX_COMMENT_LEN          65535u

/* ---- Sentinel values indicating ZIP64 overflow ---- */

#define ZIP_SENTINEL_U16             0xFFFFu
#define ZIP_SENTINEL_U32             0xFFFFFFFFu

/* ---- Extra field IDs ---- */

#define ZIP_EXTRA_ZIP64              0x0001u
#define ZIP_EXTRA_NTFS               0x000Au
#define ZIP_EXTRA_EXT_TIMESTAMP      0x5455u
#define ZIP_EXTRA_UNICODE_PATH       0x7075u

/* ---- Compression methods & flags ---- */

#define ZIP_METHOD_STORE             0u
#define ZIP_METHOD_DEFLATE           8u
#define ZIP_FLAG_ENCRYPTED           0x0001u
#define ZIP_FLAG_DATA_DESCRIPTOR     0x0008u
#define ZIP_FLAG_UTF8                0x0800u

/* ---- DOS file attribute bits ---- */

#define ZIP_DOS_ATTR_DIR             0x00000010u

/* ---- Default version fields ---- */

#define ZIP_VERSION_MADE_UNIX        0x0314u /* Unix, spec 2.0 */
#define ZIP_VERSION_MADE_DOS         0x0014u /* MS-DOS, spec 2.0 */
#define ZIP_VERSION_NEEDED_STORE     20u     /* 2.0 */
#define ZIP_VERSION_NEEDED_ZIP64     45u     /* 4.5 */

/* ---- Error / status codes ---- */

#define ZIP_OK                       0
#define ZIP_ERR_NULL_PTR            -1
#define ZIP_ERR_TRUNCATED           -2
#define ZIP_ERR_BAD_SIGNATURE       -3
#define ZIP_ERR_BAD_FORMAT          -4
#define ZIP_ERR_NO_EOCD             -5
#define ZIP_ERR_BAD_ZIP64           -6
#define ZIP_ERR_NOT_FOUND           -7
#define ZIP_ERR_UNSUPPORTED_METHOD  -8
#define ZIP_ERR_CRC_MISMATCH        -9
#define ZIP_ERR_BUFFER_TOO_SMALL    -10
#define ZIP_ERR_POOL_FULL           -11
#define ZIP_ERR_PATH_EMPTY          -12
#define ZIP_ERR_PATH_ABSOLUTE       -13
#define ZIP_ERR_PATH_DRIVE          -14
#define ZIP_ERR_PATH_TRAVERSAL      -15
#define ZIP_ERR_PATH_BAD_CHAR       -16
#define ZIP_ERR_BAD_STATE           -17
#define ZIP_ERR_BAD_INDEX           -18
#define ZIP_ERR_BAD_DATETIME        -19
#define ZIP_ERR_OVERFLOW            -20

/* ---- Static pool capacities ---- */

#define ZIP_MAX_BUILDER_ENTRIES      256u
#define ZIP_MAX_PATH_LEN             256u
#define ZIP_MAX_EXTRA_LEN            256u
#define ZIP_MAX_COMMENT_STORE        256u
#define ZIP_SCRATCH_SIZE             (256u * 1024u)

/* ---- Internal struct definitions ---- */

typedef struct {
    WORD  version_needed;
    WORD  flags;
    WORD  method;
    WORD  mod_time;
    WORD  mod_date;
    DWORD crc32;
    QWORD comp_size;
    QWORD uncomp_size;
    DWORD name_off;
    WORD  name_len;
    DWORD extra_off;
    WORD  extra_len;
    DWORD data_off;
    WORD  has_zip64_extra;
} zip_lfh_t;

typedef struct {
    WORD  version_made;
    WORD  version_needed;
    WORD  flags;
    WORD  method;
    WORD  mod_time;
    WORD  mod_date;
    DWORD crc32;
    QWORD comp_size;
    QWORD uncomp_size;
    DWORD name_off;
    WORD  name_len;
    DWORD extra_off;
    WORD  extra_len;
    DWORD comment_off;
    WORD  comment_len;
    DWORD disk_start;
    WORD  int_attr;
    DWORD ext_attr;
    QWORD local_header_off;
    WORD  has_zip64_extra;
} zip_cdh_t;

typedef struct {
    WORD  disk_num;
    WORD  cd_disk_num;
    WORD  entries_this_disk;
    WORD  total_entries;
    DWORD cd_size;
    DWORD cd_offset;
    WORD  comment_len;
    DWORD comment_off;
} zip_eocd_t;

typedef struct {
    QWORD eocd64_size;
    WORD  version_made;
    WORD  version_needed;
    DWORD disk_num;
    DWORD cd_disk_num;
    QWORD entries_this_disk;
    QWORD total_entries;
    QWORD cd_size;
    QWORD cd_offset;
    DWORD ext_data_off;
    QWORD ext_data_len;
} zip_eocd64_t;

typedef struct {
    DWORD cd_disk_num;
    QWORD eocd64_offset;
    DWORD total_disks;
} zip_eocd64_loc_t;

typedef struct {
    WORD  has_uncomp_size;
    WORD  has_comp_size;
    WORD  has_local_hdr_off;
    WORD  has_disk_start;
    QWORD uncomp_size;
    QWORD comp_size;
    QWORD local_hdr_off;
    DWORD disk_start;
} zip_zip64_extra_t;

typedef struct {
    const BYTE *buf;
    DWORD       len;
    int32_t     is_open;
    int32_t     is_zip64;
    DWORD       disk_num;
    DWORD       cd_disk_num;
    QWORD       total_entries;
    QWORD       cd_size;
    QWORD       cd_offset;
    DWORD       comment_off;
    WORD        comment_len;
    /* Walker cursor */
    QWORD       walk_index;
    QWORD       walk_offset;
    int32_t     has_current;
    zip_cdh_t   current;
    int32_t     last_error;
} zip_reader_t;

typedef struct {
    WORD  name_len;
    WORD  flags;
    WORD  mod_time;
    WORD  mod_date;
    DWORD crc32;
    QWORD size;
    DWORD ext_attr;
    QWORD local_header_off;
    BYTE  name[ZIP_MAX_PATH_LEN];
} zip_builder_entry_t;

typedef struct {
    BYTE               *out;
    DWORD               cap;
    DWORD               pos;
    DWORD               entry_count;
    int32_t             finished;
    int32_t             force_zip64;
    int32_t             last_error;
    zip_builder_entry_t entries[ZIP_MAX_BUILDER_ENTRIES];
} zip_builder_t;

/* ---- Static state (kept off the 64 KiB wasm32 stack) ---- */

static zip_reader_t   g_reader;
static zip_builder_t  g_builder;
static zip_lfh_t      g_tmp_lfh;
static zip_cdh_t      g_tmp_cdh;
static zip_eocd_t     g_tmp_eocd;
static zip_eocd64_t   g_tmp_eocd64;
static zip_eocd64_loc_t g_tmp_loc;
static zip_zip64_extra_t g_tmp_z64_extra;
static BYTE           g_norm_path_buf[ZIP_MAX_PATH_LEN];
static BYTE           g_scratch[ZIP_SCRATCH_SIZE];

/* ---- Precomputed IEEE CRC-32 lookup table (polynomial 0xEDB88320) ---- */

static const DWORD g_crc32_table[256] = {
    0x00000000u, 0x77073096u, 0xEE0E612Cu, 0x990951BAu,
    0x076DC419u, 0x706AF48Fu, 0xE963A535u, 0x9E6495A3u,
    0x0EDB8832u, 0x79DCB8A4u, 0xE0D5E91Eu, 0x97D2D988u,
    0x09B64C2Bu, 0x7EB17CBDu, 0xE7B82D07u, 0x90BF1D91u,
    0x1DB71064u, 0x6AB020F2u, 0xF3B97148u, 0x84BE41DEu,
    0x1ADAD47Du, 0x6DDDE4EBu, 0xF4D4B551u, 0x83D385C7u,
    0x136C9856u, 0x646BA8C0u, 0xFD62F97Au, 0x8A65C9ECu,
    0x14015C4Fu, 0x63066CD9u, 0xFA0F3D63u, 0x8D080DF5u,
    0x3B6E20C8u, 0x4C69105Eu, 0xD56041E4u, 0xA2677172u,
    0x3C03E4D1u, 0x4B04D447u, 0xD20D85FDu, 0xA50AB56Bu,
    0x35B5A8FAu, 0x42B2986Cu, 0xDBBBC9D6u, 0xACBCF940u,
    0x32D86CE3u, 0x45DF5C75u, 0xDCD60DCFu, 0xABD13D59u,
    0x26D930ACu, 0x51DE003Au, 0xC8D75180u, 0xBFD06116u,
    0x21B4F4B5u, 0x56B3C423u, 0xCFBA9599u, 0xB8BDA50Fu,
    0x2802B89Eu, 0x5F058808u, 0xC60CD9B2u, 0xB10BE924u,
    0x2F6F7C87u, 0x58684C11u, 0xC1611DABu, 0xB6662D3Du,
    0x76DC4190u, 0x01DB7106u, 0x98D220BCu, 0xEFD5102Au,
    0x71B18589u, 0x06B6B51Fu, 0x9FBFE4A5u, 0xE8B8D433u,
    0x7807C9A2u, 0x0F00F934u, 0x9609A88Eu, 0xE10E9818u,
    0x7F6A0DBBu, 0x086D3D2Du, 0x91646C97u, 0xE6635C01u,
    0x6B6B51F4u, 0x1C6C6162u, 0x856530D8u, 0xF262004Eu,
    0x6C0695EDu, 0x1B01A57Bu, 0x8208F4C1u, 0xF50FC457u,
    0x65B0D9C6u, 0x12B7E950u, 0x8BBEB8EAu, 0xFCB9887Cu,
    0x62DD1DDFu, 0x15DA2D49u, 0x8CD37CF3u, 0xFBD44C65u,
    0x4DB26158u, 0x3AB551CEu, 0xA3BC0074u, 0xD4BB30E2u,
    0x4ADFA541u, 0x3DD895D7u, 0xA4D1C46Du, 0xD3D6F4FBu,
    0x4369E96Au, 0x346ED9FCu, 0xAD678846u, 0xDA60B8D0u,
    0x44042D73u, 0x33031DE5u, 0xAA0A4C5Fu, 0xDD0D7CC9u,
    0x5005713Cu, 0x270241AAu, 0xBE0B1010u, 0xC90C2086u,
    0x5768B525u, 0x206F85B3u, 0xB966D409u, 0xCE61E49Fu,
    0x5EDEF90Eu, 0x29D9C998u, 0xB0D09822u, 0xC7D7A8B4u,
    0x59B33D17u, 0x2EB40D81u, 0xB7BD5C3Bu, 0xC0BA6CADu,
    0xEDB88320u, 0x9ABFB3B6u, 0x03B6E20Cu, 0x74B1D29Au,
    0xEAD54739u, 0x9DD277AFu, 0x04DB2615u, 0x73DC1683u,
    0xE3630B12u, 0x94643B84u, 0x0D6D6A3Eu, 0x7A6A5AA8u,
    0xE40ECF0Bu, 0x9309FF9Du, 0x0A00AE27u, 0x7D079EB1u,
    0xF00F9344u, 0x8708A3D2u, 0x1E01F268u, 0x6906C2FEu,
    0xF762575Du, 0x806567CBu, 0x196C3671u, 0x6E6B06E7u,
    0xFED41B76u, 0x89D32BE0u, 0x10DA7A5Au, 0x67DD4ACCu,
    0xF9B9DF6Fu, 0x8EBEEFF9u, 0x17B7BE43u, 0x60B08ED5u,
    0xD6D6A3E8u, 0xA1D1937Eu, 0x38D8C2C4u, 0x4FDFF252u,
    0xD1BB67F1u, 0xA6BC5767u, 0x3FB506DDu, 0x48B2364Bu,
    0xD80D2BDAu, 0xAF0A1B4Cu, 0x36034AF6u, 0x41047A60u,
    0xDF60EFC3u, 0xA867DF55u, 0x316E8EEFu, 0x4669BE79u,
    0xCB61B38Cu, 0xBC66831Au, 0x256FD2A0u, 0x5268E236u,
    0xCC0C7795u, 0xBB0B4703u, 0x220216B9u, 0x5505262Fu,
    0xC5BA3BBEu, 0xB2BD0B28u, 0x2BB45A92u, 0x5CB36A04u,
    0xC2D7FFA7u, 0xB5D0CF31u, 0x2CD99E8Bu, 0x5BDEAE1Du,
    0x9B64C2B0u, 0xEC63F226u, 0x756AA39Cu, 0x026D930Au,
    0x9C0906A9u, 0xEB0E363Fu, 0x72076785u, 0x05005713u,
    0x95BF4A82u, 0xE2B87A14u, 0x7BB12BAEu, 0x0CB61B38u,
    0x92D28E9Bu, 0xE5D5BE0Du, 0x7CDCEFB7u, 0x0BDBDF21u,
    0x86D3D2D4u, 0xF1D4E242u, 0x68DDB3F8u, 0x1FDA836Eu,
    0x81BE16CDu, 0xF6B9265Bu, 0x6FB077E1u, 0x18B74777u,
    0x88085AE6u, 0xFF0F6A70u, 0x66063BCAu, 0x11010B5Cu,
    0x8F659EFFu, 0xF862AE69u, 0x616BFFD3u, 0x166CCF45u,
    0xA00AE278u, 0xD70DD2EEu, 0x4E048354u, 0x3903B3C2u,
    0xA7672661u, 0xD06016F7u, 0x4969474Du, 0x3E6E77DBu,
    0xAED16A4Au, 0xD9D65ADCu, 0x40DF0B66u, 0x37D83BF0u,
    0xA9BCAE53u, 0xDEBB9EC5u, 0x47B2CF7Fu, 0x30B5FFE9u,
    0xBDBDF21Cu, 0xCABAC28Au, 0x53B39330u, 0x24B4A3A6u,
    0xBAD03605u, 0xCDD70693u, 0x54DE5729u, 0x23D967BFu,
    0xB3667A2Eu, 0xC4614AB8u, 0x5D681B02u, 0x2A6F2B94u,
    0xB40BBE37u, 0xC30C8EA1u, 0x5A05DF1Bu, 0x2D02EF8Du
};

/* ---- Safe no-libc memory/byte helpers (avoid memcpy/memset imports) ---- */

static void z_zero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static void z_copy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static WORD z_read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static DWORD z_read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

static QWORD z_read_le64(const BYTE *p) {
    QWORD lo = (QWORD)z_read_le32(p);
    QWORD hi = (QWORD)z_read_le32(p + 4);
    return lo | (hi << 32);
}

static void z_write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void z_write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static void z_write_le64(BYTE *p, QWORD v) {
    z_write_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    z_write_le32(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

static BYTE z_to_lower_ascii(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static int32_t z_is_alpha_ascii(BYTE c) {
    return (c >= (BYTE)'A' && c <= (BYTE)'Z') || (c >= (BYTE)'a' && c <= (BYTE)'z');
}

static BYTE z_norm_slash(BYTE c) {
    return (c == (BYTE)'\\') ? (BYTE)'/' : c;
}

/* ---- Scratch buffer accessors for JS/wasm callers ---- */

WASM_EXPORT BYTE *zip_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD zip_get_scratch_size(void) {
    return ZIP_SCRATCH_SIZE;
}

/* ---- IEEE CRC-32 ---- */

WASM_EXPORT DWORD zip_crc32_init(void) {
    return 0xFFFFFFFFu;
}

WASM_EXPORT DWORD zip_crc32_update(DWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    if (data == NULL && len > 0u) {
        return crc;
    }
    for (i = 0; i < len; i++) {
        DWORD idx = (crc ^ (DWORD)data[i]) & 0xFFu;
        crc = (crc >> 8) ^ g_crc32_table[idx];
    }
    return crc;
}

WASM_EXPORT DWORD zip_crc32_final(DWORD crc) {
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT DWORD zip_crc32(const BYTE *data, DWORD len) {
    return zip_crc32_final(zip_crc32_update(zip_crc32_init(), data, len));
}

/* ---- MS-DOS date/time encode and decode ---- */

static int32_t z_is_leap_year(DWORD year) {
    if ((year % 4u) != 0u) return 0;
    if ((year % 100u) != 0u) return 1;
    return ((year % 400u) == 0u) ? 1 : 0;
}

static DWORD z_days_in_month(DWORD year, DWORD month) {
    static const BYTE days[12] = {
        31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
    };
    if (month < 1u || month > 12u) return 0u;
    if (month == 2u && z_is_leap_year(year)) return 29u;
    return (DWORD)days[month - 1u];
}

/* Encode date to 16-bit MS-DOS date: bits 15..9 = year-1980, 8..5 = month, 4..0 = day. */
WASM_EXPORT int32_t zip_dos_encode_date(DWORD year, DWORD month, DWORD day, WORD *out_date) {
    DWORD y;
    if (out_date == NULL) return ZIP_ERR_NULL_PTR;
    if (year < 1980u || year > 2107u) return ZIP_ERR_BAD_DATETIME;
    if (month < 1u || month > 12u) return ZIP_ERR_BAD_DATETIME;
    if (day < 1u || day > z_days_in_month(year, month)) return ZIP_ERR_BAD_DATETIME;
    y = year - 1980u;
    *out_date = (WORD)((y << 9) | (month << 5) | day);
    return ZIP_OK;
}

/* Encode time to 16-bit MS-DOS time: bits 15..11 = hour, 10..5 = minute, 4..0 = second/2. */
WASM_EXPORT int32_t zip_dos_encode_time(DWORD hour, DWORD minute, DWORD second, WORD *out_time) {
    if (out_time == NULL) return ZIP_ERR_NULL_PTR;
    if (hour > 23u || minute > 59u || second > 59u) return ZIP_ERR_BAD_DATETIME;
    *out_time = (WORD)((hour << 11) | (minute << 5) | (second >> 1));
    return ZIP_OK;
}

/* Decode 16-bit MS-DOS date to year, month, day. */
WASM_EXPORT int32_t zip_dos_decode_date(WORD dos_date, DWORD *out_year, DWORD *out_month, DWORD *out_day) {
    DWORD year  = 1980u + (DWORD)((dos_date >> 9) & 0x7Fu);
    DWORD month = (DWORD)((dos_date >> 5) & 0x0Fu);
    DWORD day   = (DWORD)(dos_date & 0x1Fu);
    if (month < 1u || month > 12u) return ZIP_ERR_BAD_DATETIME;
    if (day < 1u || day > z_days_in_month(year, month)) return ZIP_ERR_BAD_DATETIME;
    if (out_year  != NULL) *out_year  = year;
    if (out_month != NULL) *out_month = month;
    if (out_day   != NULL) *out_day   = day;
    return ZIP_OK;
}

/* Decode 16-bit MS-DOS time to hour, minute, second (even seconds 0..58). */
WASM_EXPORT int32_t zip_dos_decode_time(WORD dos_time, DWORD *out_hour, DWORD *out_minute, DWORD *out_second) {
    DWORD hour   = (DWORD)((dos_time >> 11) & 0x1Fu);
    DWORD minute = (DWORD)((dos_time >> 5) & 0x3Fu);
    DWORD sec2   = (DWORD)(dos_time & 0x1Fu);
    if (hour > 23u || minute > 59u || sec2 > 29u) return ZIP_ERR_BAD_DATETIME;
    if (out_hour   != NULL) *out_hour   = hour;
    if (out_minute != NULL) *out_minute = minute;
    if (out_second != NULL) *out_second = sec2 * 2u;
    return ZIP_OK;
}

/* ---- Path-traversal safety validator and normalizer ---- */

/*
 * Validates an archive entry path and optionally writes the backslash-normalized
 * form into out_buf (size out_cap). Rejects:
 *   - empty paths
 *   - embedded NUL or ASCII control characters (0x00..0x1F)
 *   - absolute paths starting with '/' or '\'
 *   - drive letters (e.g. "C:foo", "c:/bar") and ':' in any segment (ADS)
 *   - any ".." path segment
 * Collapses repeated slashes and skips "." segments while preserving a
 * trailing '/' for directory entries.
 */
WASM_EXPORT int32_t zip_path_validate_and_normalize(
    const BYTE *path,
    DWORD       path_len,
    BYTE       *out_buf,
    DWORD       out_cap,
    DWORD      *out_len
) {
    DWORD i = 0u;
    DWORD w = 0u;
    DWORD seg_start;
    DWORD seg_len;
    DWORD seg_count = 0u;
    int32_t trailing_slash = 0;

    if (path == NULL) return ZIP_ERR_NULL_PTR;
    if (path_len == 0u) return ZIP_ERR_PATH_EMPTY;

    /* Check control chars and NUL before anything else. */
    for (i = 0u; i < path_len; i++) {
        if (path[i] < 0x20u) {
            return ZIP_ERR_PATH_BAD_CHAR;
        }
    }

    /* Reject leading slash or backslash (covers absolute paths and UNC). */
    if (path[0] == (BYTE)'/' || path[0] == (BYTE)'\\') {
        return ZIP_ERR_PATH_ABSOLUTE;
    }

    /* Reject Windows drive prefix like "C:" or "c:\". */
    if (path_len >= 2u && z_is_alpha_ascii(path[0]) && path[1] == (BYTE)':') {
        return ZIP_ERR_PATH_DRIVE;
    }

    if (path[path_len - 1u] == (BYTE)'/' || path[path_len - 1u] == (BYTE)'\\') {
        trailing_slash = 1;
    }

    i = 0u;
    while (i < path_len) {
        /* Skip repeated slashes between segments. */
        while (i < path_len && (path[i] == (BYTE)'/' || path[i] == (BYTE)'\\')) {
            i++;
        }
        if (i >= path_len) break;

        seg_start = i;
        while (i < path_len && path[i] != (BYTE)'/' && path[i] != (BYTE)'\\') {
            if (path[i] == (BYTE)':') {
                return ZIP_ERR_PATH_DRIVE;
            }
            i++;
        }
        seg_len = i - seg_start;

        /* Reject parent-directory traversal segment "..". */
        if (seg_len == 2u && path[seg_start] == (BYTE)'.' && path[seg_start + 1u] == (BYTE)'.') {
            return ZIP_ERR_PATH_TRAVERSAL;
        }

        /* Skip redundant "." segments. */
        if (seg_len == 1u && path[seg_start] == (BYTE)'.') {
            continue;
        }

        if (seg_count > 0u) {
            if (out_buf != NULL) {
                if (w >= out_cap) return ZIP_ERR_BUFFER_TOO_SMALL;
                out_buf[w] = (BYTE)'/';
            }
            w++;
        }

        if (out_buf != NULL) {
            if (w + seg_len > out_cap) return ZIP_ERR_BUFFER_TOO_SMALL;
            z_copy(out_buf + w, path + seg_start, seg_len);
        }
        w += seg_len;
        seg_count++;
    }

    if (seg_count == 0u) {
        /* Path consisted only of "." segments (e.g. "." or "./"). */
        return ZIP_ERR_PATH_EMPTY;
    }

    if (trailing_slash) {
        if (out_buf != NULL) {
            if (w >= out_cap) return ZIP_ERR_BUFFER_TOO_SMALL;
            out_buf[w] = (BYTE)'/';
        }
        w++;
    }

    if (out_len != NULL) {
        *out_len = w;
    }
    return ZIP_OK;
}

WASM_EXPORT int32_t zip_path_is_safe(const BYTE *path, DWORD path_len) {
    DWORD norm_len = 0u;
    return (zip_path_validate_and_normalize(path, path_len, NULL, 0u, &norm_len) == ZIP_OK) ? 1 : 0;
}

/* ---- Extra field parser (TLV) and ZIP64 extended info (0x0001) ---- */

/*
 * Finds the first extra field record matching target_id in [extra, extra+extra_len).
 * On match, writes payload offset (relative to extra) and payload size.
 */
WASM_EXPORT int32_t zip_extra_find(
    const BYTE *extra,
    DWORD       extra_len,
    WORD        target_id,
    DWORD      *out_payload_off,
    WORD       *out_payload_len
) {
    DWORD pos = 0u;
    if (extra == NULL && extra_len > 0u) return ZIP_ERR_NULL_PTR;

    while (pos + 4u <= extra_len) {
        WORD hdr_id = z_read_le16(extra + pos);
        WORD sz     = z_read_le16(extra + pos + 2u);
        pos += 4u;
        if (sz > extra_len - pos) {
            return ZIP_ERR_TRUNCATED;
        }
        if (hdr_id == target_id) {
            if (out_payload_off != NULL) *out_payload_off = pos;
            if (out_payload_len != NULL) *out_payload_len = sz;
            return ZIP_OK;
        }
        pos += (DWORD)sz;
    }
    return ZIP_ERR_NOT_FOUND;
}

/*
 * Returns the number of well-formed TLV extra field records.
 * Returns negative error code if truncated.
 */
WASM_EXPORT int32_t zip_extra_count(const BYTE *extra, DWORD extra_len) {
    DWORD pos = 0u;
    int32_t count = 0;
    if (extra == NULL && extra_len > 0u) return ZIP_ERR_NULL_PTR;

    while (pos + 4u <= extra_len) {
        WORD sz = z_read_le16(extra + pos + 2u);
        pos += 4u;
        if (sz > extra_len - pos) {
            return ZIP_ERR_TRUNCATED;
        }
        pos += (DWORD)sz;
        count++;
    }
    if (pos != extra_len) {
        return ZIP_ERR_TRUNCATED;
    }
    return count;
}

/*
 * Parses ZIP64 Extended Information Extra Field (ID 0x0001) per APPNOTE.TXT 4.5.3.
 * Fields appear strictly in order ONLY when the corresponding standard header field
 * holds its sentinel value (0xFFFFFFFF for sizes/offset, 0xFFFF for disk_start).
 */
static int32_t z_parse_zip64_extra(
    const BYTE        *extra,
    DWORD              extra_len,
    int32_t            need_uncomp,
    int32_t            need_comp,
    int32_t            need_local_off,
    int32_t            need_disk_start,
    zip_zip64_extra_t *out
) {
    DWORD off = 0u;
    WORD  len = 0u;
    DWORD p;
    int32_t rc;

    z_zero(out, (DWORD)sizeof(*out));
    rc = zip_extra_find(extra, extra_len, ZIP_EXTRA_ZIP64, &off, &len);
    if (rc != ZIP_OK) {
        return rc;
    }

    p = off;
    if (need_uncomp) {
        if ((p - off) + 8u > (DWORD)len) return ZIP_ERR_TRUNCATED;
        out->uncomp_size = z_read_le64(extra + p);
        out->has_uncomp_size = 1u;
        p += 8u;
    }
    if (need_comp) {
        if ((p - off) + 8u > (DWORD)len) return ZIP_ERR_TRUNCATED;
        out->comp_size = z_read_le64(extra + p);
        out->has_comp_size = 1u;
        p += 8u;
    }
    if (need_local_off) {
        if ((p - off) + 8u > (DWORD)len) return ZIP_ERR_TRUNCATED;
        out->local_hdr_off = z_read_le64(extra + p);
        out->has_local_hdr_off = 1u;
        p += 8u;
    }
    if (need_disk_start) {
        if ((p - off) + 4u > (DWORD)len) return ZIP_ERR_TRUNCATED;
        out->disk_start = z_read_le32(extra + p);
        out->has_disk_start = 1u;
        p += 4u;
    }
    return ZIP_OK;
}

WASM_EXPORT int32_t zip_extra_parse_zip64(
    const BYTE *extra,
    DWORD       extra_len,
    int32_t     need_uncomp,
    int32_t     need_comp,
    int32_t     need_local_off,
    int32_t     need_disk_start
) {
    return z_parse_zip64_extra(
        extra,
        extra_len,
        need_uncomp,
        need_comp,
        need_local_off,
        need_disk_start,
        &g_tmp_z64_extra
    );
}

WASM_EXPORT QWORD zip_extra_zip64_uncomp_size(void)   { return g_tmp_z64_extra.uncomp_size; }
WASM_EXPORT QWORD zip_extra_zip64_comp_size(void)     { return g_tmp_z64_extra.comp_size; }
WASM_EXPORT QWORD zip_extra_zip64_local_offset(void)  { return g_tmp_z64_extra.local_hdr_off; }
WASM_EXPORT DWORD zip_extra_zip64_disk_start(void)    { return g_tmp_z64_extra.disk_start; }

/* Encodes a ZIP64 Extended Information Extra Field (ID 0x0001). Returns bytes written or error. */
WASM_EXPORT int32_t zip_extra_encode_zip64(
    BYTE   *out,
    DWORD   out_cap,
    int32_t include_uncomp,
    QWORD   uncomp_size,
    int32_t include_comp,
    QWORD   comp_size,
    int32_t include_local_off,
    QWORD   local_hdr_off,
    int32_t include_disk_start,
    DWORD   disk_start
) {
    DWORD payload_len = 0u;
    DWORD pos = 4u;

    if (out == NULL) return ZIP_ERR_NULL_PTR;
    if (include_uncomp)     payload_len += 8u;
    if (include_comp)       payload_len += 8u;
    if (include_local_off)  payload_len += 8u;
    if (include_disk_start) payload_len += 4u;
    if (4u + payload_len > out_cap) return ZIP_ERR_BUFFER_TOO_SMALL;

    z_write_le16(out, ZIP_EXTRA_ZIP64);
    z_write_le16(out + 2u, (WORD)payload_len);
    if (include_uncomp) {
        z_write_le64(out + pos, uncomp_size);
        pos += 8u;
    }
    if (include_comp) {
        z_write_le64(out + pos, comp_size);
        pos += 8u;
    }
    if (include_local_off) {
        z_write_le64(out + pos, local_hdr_off);
        pos += 8u;
    }
    if (include_disk_start) {
        z_write_le32(out + pos, disk_start);
        pos += 4u;
    }
    return (int32_t)pos;
}

/* ---- Local File Header (0x04034b50) parse / encode ---- */

static int32_t z_parse_lfh(const BYTE *buf, DWORD len, DWORD off, zip_lfh_t *out) {
    const BYTE *p;
    DWORD avail;
    WORD name_len, extra_len;
    DWORD comp32, uncomp32;

    if (buf == NULL || out == NULL) return ZIP_ERR_NULL_PTR;
    if (off > len || len - off < ZIP_LFH_FIXED_SIZE) return ZIP_ERR_TRUNCATED;

    p = buf + off;
    avail = len - off;
    if (z_read_le32(p) != ZIP_SIG_LOCAL_FILE_HDR) {
        return ZIP_ERR_BAD_SIGNATURE;
    }

    z_zero(out, (DWORD)sizeof(*out));
    out->version_needed = z_read_le16(p + 4u);
    out->flags          = z_read_le16(p + 6u);
    out->method         = z_read_le16(p + 8u);
    out->mod_time       = z_read_le16(p + 10u);
    out->mod_date       = z_read_le16(p + 12u);
    out->crc32          = z_read_le32(p + 14u);
    comp32              = z_read_le32(p + 18u);
    uncomp32            = z_read_le32(p + 22u);
    name_len            = z_read_le16(p + 26u);
    extra_len           = z_read_le16(p + 28u);

    if ((DWORD)ZIP_LFH_FIXED_SIZE + (DWORD)name_len + (DWORD)extra_len > avail) {
        return ZIP_ERR_TRUNCATED;
    }

    out->comp_size   = (QWORD)comp32;
    out->uncomp_size = (QWORD)uncomp32;
    out->name_off    = off + ZIP_LFH_FIXED_SIZE;
    out->name_len    = name_len;
    out->extra_off   = out->name_off + (DWORD)name_len;
    out->extra_len   = extra_len;
    out->data_off    = out->extra_off + (DWORD)extra_len;

    if (comp32 == ZIP_SENTINEL_U32 || uncomp32 == ZIP_SENTINEL_U32) {
        zip_zip64_extra_t z64;
        int32_t rc = z_parse_zip64_extra(
            buf + out->extra_off,
            (DWORD)extra_len,
            (uncomp32 == ZIP_SENTINEL_U32) ? 1 : 0,
            (comp32   == ZIP_SENTINEL_U32) ? 1 : 0,
            0,
            0,
            &z64
        );
        if (rc != ZIP_OK) return rc;
        if (z64.has_uncomp_size) out->uncomp_size = z64.uncomp_size;
        if (z64.has_comp_size)   out->comp_size   = z64.comp_size;
        out->has_zip64_extra = 1u;
    }

    return ZIP_OK;
}

WASM_EXPORT int32_t zip_parse_local_header(const BYTE *buf, DWORD len, DWORD off) {
    return z_parse_lfh(buf, len, off, &g_tmp_lfh);
}

WASM_EXPORT WORD  zip_lfh_version_needed(void) { return g_tmp_lfh.version_needed; }
WASM_EXPORT WORD  zip_lfh_flags(void)          { return g_tmp_lfh.flags; }
WASM_EXPORT WORD  zip_lfh_method(void)         { return g_tmp_lfh.method; }
WASM_EXPORT WORD  zip_lfh_mod_time(void)       { return g_tmp_lfh.mod_time; }
WASM_EXPORT WORD  zip_lfh_mod_date(void)       { return g_tmp_lfh.mod_date; }
WASM_EXPORT DWORD zip_lfh_crc32(void)          { return g_tmp_lfh.crc32; }
WASM_EXPORT QWORD zip_lfh_comp_size(void)      { return g_tmp_lfh.comp_size; }
WASM_EXPORT QWORD zip_lfh_uncomp_size(void)    { return g_tmp_lfh.uncomp_size; }
WASM_EXPORT DWORD zip_lfh_name_off(void)       { return g_tmp_lfh.name_off; }
WASM_EXPORT WORD  zip_lfh_name_len(void)       { return g_tmp_lfh.name_len; }
WASM_EXPORT DWORD zip_lfh_extra_off(void)      { return g_tmp_lfh.extra_off; }
WASM_EXPORT WORD  zip_lfh_extra_len(void)      { return g_tmp_lfh.extra_len; }
WASM_EXPORT DWORD zip_lfh_data_off(void)       { return g_tmp_lfh.data_off; }
WASM_EXPORT WORD  zip_lfh_has_zip64(void)      { return g_tmp_lfh.has_zip64_extra; }

WASM_EXPORT int32_t zip_encode_local_header(
    BYTE       *out,
    DWORD       out_cap,
    WORD        version_needed,
    WORD        flags,
    WORD        method,
    WORD        mod_time,
    WORD        mod_date,
    DWORD       crc32,
    DWORD       comp_size,
    DWORD       uncomp_size,
    const BYTE *name,
    WORD        name_len,
    const BYTE *extra,
    WORD        extra_len
) {
    DWORD total = ZIP_LFH_FIXED_SIZE + (DWORD)name_len + (DWORD)extra_len;
    if (out == NULL) return ZIP_ERR_NULL_PTR;
    if (name == NULL && name_len > 0u) return ZIP_ERR_NULL_PTR;
    if (extra == NULL && extra_len > 0u) return ZIP_ERR_NULL_PTR;
    if (total > out_cap) return ZIP_ERR_BUFFER_TOO_SMALL;

    z_write_le32(out, ZIP_SIG_LOCAL_FILE_HDR);
    z_write_le16(out + 4u, version_needed);
    z_write_le16(out + 6u, flags);
    z_write_le16(out + 8u, method);
    z_write_le16(out + 10u, mod_time);
    z_write_le16(out + 12u, mod_date);
    z_write_le32(out + 14u, crc32);
    z_write_le32(out + 18u, comp_size);
    z_write_le32(out + 22u, uncomp_size);
    z_write_le16(out + 26u, name_len);
    z_write_le16(out + 28u, extra_len);
    if (name_len > 0u)  z_copy(out + ZIP_LFH_FIXED_SIZE, name, (DWORD)name_len);
    if (extra_len > 0u) z_copy(out + ZIP_LFH_FIXED_SIZE + (DWORD)name_len, extra, (DWORD)extra_len);
    return (int32_t)total;
}

/* ---- Central Directory File Header (0x02014b50) parse / encode ---- */

static int32_t z_parse_cdh(const BYTE *buf, DWORD len, DWORD off, zip_cdh_t *out, DWORD *out_next_off) {
    const BYTE *p;
    DWORD avail;
    DWORD comp32, uncomp32, lfh_off32;
    WORD disk16, name_len, extra_len, comment_len;
    DWORD total;

    if (buf == NULL || out == NULL) return ZIP_ERR_NULL_PTR;
    if (off > len || len - off < ZIP_CDH_FIXED_SIZE) return ZIP_ERR_TRUNCATED;

    p = buf + off;
    avail = len - off;
    if (z_read_le32(p) != ZIP_SIG_CENTRAL_DIR_HDR) {
        return ZIP_ERR_BAD_SIGNATURE;
    }

    z_zero(out, (DWORD)sizeof(*out));
    out->version_made   = z_read_le16(p + 4u);
    out->version_needed = z_read_le16(p + 6u);
    out->flags          = z_read_le16(p + 8u);
    out->method         = z_read_le16(p + 10u);
    out->mod_time       = z_read_le16(p + 12u);
    out->mod_date       = z_read_le16(p + 14u);
    out->crc32          = z_read_le32(p + 16u);
    comp32              = z_read_le32(p + 20u);
    uncomp32            = z_read_le32(p + 24u);
    name_len            = z_read_le16(p + 28u);
    extra_len           = z_read_le16(p + 30u);
    comment_len         = z_read_le16(p + 32u);
    disk16              = z_read_le16(p + 34u);
    out->int_attr       = z_read_le16(p + 36u);
    out->ext_attr       = z_read_le32(p + 38u);
    lfh_off32           = z_read_le32(p + 42u);

    total = ZIP_CDH_FIXED_SIZE + (DWORD)name_len + (DWORD)extra_len + (DWORD)comment_len;
    if (total > avail) {
        return ZIP_ERR_TRUNCATED;
    }

    out->comp_size        = (QWORD)comp32;
    out->uncomp_size      = (QWORD)uncomp32;
    out->disk_start       = (DWORD)disk16;
    out->local_header_off = (QWORD)lfh_off32;
    out->name_off         = off + ZIP_CDH_FIXED_SIZE;
    out->name_len         = name_len;
    out->extra_off        = out->name_off + (DWORD)name_len;
    out->extra_len        = extra_len;
    out->comment_off      = out->extra_off + (DWORD)extra_len;
    out->comment_len      = comment_len;

    if (uncomp32 == ZIP_SENTINEL_U32 || comp32 == ZIP_SENTINEL_U32 ||
        lfh_off32 == ZIP_SENTINEL_U32 || disk16 == ZIP_SENTINEL_U16) {
        zip_zip64_extra_t z64;
        int32_t rc = z_parse_zip64_extra(
            buf + out->extra_off,
            (DWORD)extra_len,
            (uncomp32  == ZIP_SENTINEL_U32) ? 1 : 0,
            (comp32    == ZIP_SENTINEL_U32) ? 1 : 0,
            (lfh_off32 == ZIP_SENTINEL_U32) ? 1 : 0,
            (disk16    == ZIP_SENTINEL_U16) ? 1 : 0,
            &z64
        );
        if (rc != ZIP_OK) return rc;
        if (z64.has_uncomp_size)   out->uncomp_size      = z64.uncomp_size;
        if (z64.has_comp_size)     out->comp_size        = z64.comp_size;
        if (z64.has_local_hdr_off) out->local_header_off = z64.local_hdr_off;
        if (z64.has_disk_start)    out->disk_start       = z64.disk_start;
        out->has_zip64_extra = 1u;
    }

    if (out_next_off != NULL) {
        *out_next_off = off + total;
    }
    return ZIP_OK;
}

WASM_EXPORT int32_t zip_parse_cd_header(const BYTE *buf, DWORD len, DWORD off) {
    return z_parse_cdh(buf, len, off, &g_tmp_cdh, NULL);
}

WASM_EXPORT WORD  zip_cdh_version_made(void)    { return g_tmp_cdh.version_made; }
WASM_EXPORT WORD  zip_cdh_version_needed(void)  { return g_tmp_cdh.version_needed; }
WASM_EXPORT WORD  zip_cdh_flags(void)           { return g_tmp_cdh.flags; }
WASM_EXPORT WORD  zip_cdh_method(void)          { return g_tmp_cdh.method; }
WASM_EXPORT WORD  zip_cdh_mod_time(void)        { return g_tmp_cdh.mod_time; }
WASM_EXPORT WORD  zip_cdh_mod_date(void)        { return g_tmp_cdh.mod_date; }
WASM_EXPORT DWORD zip_cdh_crc32(void)           { return g_tmp_cdh.crc32; }
WASM_EXPORT QWORD zip_cdh_comp_size(void)       { return g_tmp_cdh.comp_size; }
WASM_EXPORT QWORD zip_cdh_uncomp_size(void)     { return g_tmp_cdh.uncomp_size; }
WASM_EXPORT QWORD zip_cdh_local_offset(void)    { return g_tmp_cdh.local_header_off; }
WASM_EXPORT DWORD zip_cdh_disk_start(void)      { return g_tmp_cdh.disk_start; }
WASM_EXPORT WORD  zip_cdh_int_attr(void)        { return g_tmp_cdh.int_attr; }
WASM_EXPORT DWORD zip_cdh_ext_attr(void)        { return g_tmp_cdh.ext_attr; }
WASM_EXPORT DWORD zip_cdh_name_off(void)        { return g_tmp_cdh.name_off; }
WASM_EXPORT WORD  zip_cdh_name_len(void)        { return g_tmp_cdh.name_len; }
WASM_EXPORT DWORD zip_cdh_extra_off(void)       { return g_tmp_cdh.extra_off; }
WASM_EXPORT WORD  zip_cdh_extra_len(void)       { return g_tmp_cdh.extra_len; }
WASM_EXPORT DWORD zip_cdh_comment_off(void)     { return g_tmp_cdh.comment_off; }
WASM_EXPORT WORD  zip_cdh_comment_len(void)     { return g_tmp_cdh.comment_len; }
WASM_EXPORT WORD  zip_cdh_has_zip64(void)       { return g_tmp_cdh.has_zip64_extra; }

WASM_EXPORT int32_t zip_encode_cd_header(
    BYTE       *out,
    DWORD       out_cap,
    WORD        version_made,
    WORD        version_needed,
    WORD        flags,
    WORD        method,
    WORD        mod_time,
    WORD        mod_date,
    DWORD       crc32,
    DWORD       comp_size,
    DWORD       uncomp_size,
    WORD        disk_start,
    WORD        int_attr,
    DWORD       ext_attr,
    DWORD       local_header_off,
    const BYTE *name,
    WORD        name_len,
    const BYTE *extra,
    WORD        extra_len,
    const BYTE *comment,
    WORD        comment_len
) {
    DWORD total = ZIP_CDH_FIXED_SIZE + (DWORD)name_len + (DWORD)extra_len + (DWORD)comment_len;
    DWORD p;
    if (out == NULL) return ZIP_ERR_NULL_PTR;
    if (name == NULL && name_len > 0u) return ZIP_ERR_NULL_PTR;
    if (extra == NULL && extra_len > 0u) return ZIP_ERR_NULL_PTR;
    if (comment == NULL && comment_len > 0u) return ZIP_ERR_NULL_PTR;
    if (total > out_cap) return ZIP_ERR_BUFFER_TOO_SMALL;

    z_write_le32(out, ZIP_SIG_CENTRAL_DIR_HDR);
    z_write_le16(out + 4u, version_made);
    z_write_le16(out + 6u, version_needed);
    z_write_le16(out + 8u, flags);
    z_write_le16(out + 10u, method);
    z_write_le16(out + 12u, mod_time);
    z_write_le16(out + 14u, mod_date);
    z_write_le32(out + 16u, crc32);
    z_write_le32(out + 20u, comp_size);
    z_write_le32(out + 24u, uncomp_size);
    z_write_le16(out + 28u, name_len);
    z_write_le16(out + 30u, extra_len);
    z_write_le16(out + 32u, comment_len);
    z_write_le16(out + 34u, disk_start);
    z_write_le16(out + 36u, int_attr);
    z_write_le32(out + 38u, ext_attr);
    z_write_le32(out + 42u, local_header_off);
    p = ZIP_CDH_FIXED_SIZE;
    if (name_len > 0u)    { z_copy(out + p, name, (DWORD)name_len);       p += (DWORD)name_len; }
    if (extra_len > 0u)   { z_copy(out + p, extra, (DWORD)extra_len);     p += (DWORD)extra_len; }
    if (comment_len > 0u) { z_copy(out + p, comment, (DWORD)comment_len); p += (DWORD)comment_len; }
    return (int32_t)p;
}

/* ---- EOCD (0x06054b50), ZIP64 EOCD (0x06064b50), ZIP64 Locator (0x07064b50) ---- */

static int32_t z_find_eocd(const BYTE *buf, DWORD len, DWORD *out_off, zip_eocd_t *out) {
    DWORD max_back;
    DWORD back;

    if (buf == NULL || out == NULL) return ZIP_ERR_NULL_PTR;
    if (len < ZIP_EOCD_FIXED_SIZE) return ZIP_ERR_NO_EOCD;

    max_back = ZIP_EOCD_FIXED_SIZE + ZIP_MAX_COMMENT_LEN;
    if (max_back > len) max_back = len;

    for (back = ZIP_EOCD_FIXED_SIZE; back <= max_back; back++) {
        DWORD off = len - back;
        if (z_read_le32(buf + off) == ZIP_SIG_EOCD) {
            WORD comment_len = z_read_le16(buf + off + 20u);
            if (off + ZIP_EOCD_FIXED_SIZE + (DWORD)comment_len == len) {
                z_zero(out, (DWORD)sizeof(*out));
                out->disk_num          = z_read_le16(buf + off + 4u);
                out->cd_disk_num       = z_read_le16(buf + off + 6u);
                out->entries_this_disk = z_read_le16(buf + off + 8u);
                out->total_entries     = z_read_le16(buf + off + 10u);
                out->cd_size           = z_read_le32(buf + off + 12u);
                out->cd_offset         = z_read_le32(buf + off + 16u);
                out->comment_len       = comment_len;
                out->comment_off       = off + ZIP_EOCD_FIXED_SIZE;
                if (out_off != NULL) *out_off = off;
                return ZIP_OK;
            }
        }
    }
    return ZIP_ERR_NO_EOCD;
}

static int32_t z_parse_zip64_loc(const BYTE *buf, DWORD len, DWORD off, zip_eocd64_loc_t *out) {
    if (buf == NULL || out == NULL) return ZIP_ERR_NULL_PTR;
    if (off > len || len - off < ZIP_ZIP64_LOC_FIXED_SIZE) return ZIP_ERR_TRUNCATED;
    if (z_read_le32(buf + off) != ZIP_SIG_ZIP64_EOCD_LOCATOR) return ZIP_ERR_BAD_SIGNATURE;

    out->cd_disk_num   = z_read_le32(buf + off + 4u);
    out->eocd64_offset = z_read_le64(buf + off + 8u);
    out->total_disks   = z_read_le32(buf + off + 16u);
    return ZIP_OK;
}

static int32_t z_parse_zip64_eocd(const BYTE *buf, DWORD len, DWORD off, zip_eocd64_t *out) {
    QWORD rec_size;
    DWORD avail;
    if (buf == NULL || out == NULL) return ZIP_ERR_NULL_PTR;
    if (off > len || len - off < ZIP_ZIP64_EOCD_FIXED_SIZE) return ZIP_ERR_TRUNCATED;
    if (z_read_le32(buf + off) != ZIP_SIG_ZIP64_EOCD) return ZIP_ERR_BAD_SIGNATURE;

    rec_size = z_read_le64(buf + off + 4u);
    /* Size of remaining record excluding leading 12 bytes (sig + size) must be >= 44. */
    if (rec_size < 44u) return ZIP_ERR_BAD_ZIP64;
    avail = len - off;
    if (12u + rec_size > (QWORD)avail) return ZIP_ERR_TRUNCATED;

    z_zero(out, (DWORD)sizeof(*out));
    out->eocd64_size       = rec_size;
    out->version_made      = z_read_le16(buf + off + 12u);
    out->version_needed    = z_read_le16(buf + off + 14u);
    out->disk_num          = z_read_le32(buf + off + 16u);
    out->cd_disk_num       = z_read_le32(buf + off + 20u);
    out->entries_this_disk = z_read_le64(buf + off + 24u);
    out->total_entries     = z_read_le64(buf + off + 32u);
    out->cd_size           = z_read_le64(buf + off + 40u);
    out->cd_offset         = z_read_le64(buf + off + 48u);
    out->ext_data_off      = off + ZIP_ZIP64_EOCD_FIXED_SIZE;
    out->ext_data_len      = rec_size - 44u;
    return ZIP_OK;
}

WASM_EXPORT int32_t zip_find_eocd(const BYTE *buf, DWORD len) {
    DWORD off = 0u;
    int32_t rc = z_find_eocd(buf, len, &off, &g_tmp_eocd);
    return (rc == ZIP_OK) ? (int32_t)off : rc;
}

WASM_EXPORT WORD  zip_eocd_disk_num(void)          { return g_tmp_eocd.disk_num; }
WASM_EXPORT WORD  zip_eocd_cd_disk_num(void)       { return g_tmp_eocd.cd_disk_num; }
WASM_EXPORT WORD  zip_eocd_entries_disk(void)      { return g_tmp_eocd.entries_this_disk; }
WASM_EXPORT WORD  zip_eocd_total_entries(void)     { return g_tmp_eocd.total_entries; }
WASM_EXPORT DWORD zip_eocd_cd_size(void)           { return g_tmp_eocd.cd_size; }
WASM_EXPORT DWORD zip_eocd_cd_offset(void)         { return g_tmp_eocd.cd_offset; }
WASM_EXPORT WORD  zip_eocd_comment_len(void)       { return g_tmp_eocd.comment_len; }
WASM_EXPORT DWORD zip_eocd_comment_off(void)       { return g_tmp_eocd.comment_off; }

WASM_EXPORT int32_t zip_parse_zip64_locator(const BYTE *buf, DWORD len, DWORD off) {
    return z_parse_zip64_loc(buf, len, off, &g_tmp_loc);
}

WASM_EXPORT DWORD zip_z64loc_cd_disk_num(void)     { return g_tmp_loc.cd_disk_num; }
WASM_EXPORT QWORD zip_z64loc_eocd64_offset(void)   { return g_tmp_loc.eocd64_offset; }
WASM_EXPORT DWORD zip_z64loc_total_disks(void)     { return g_tmp_loc.total_disks; }

WASM_EXPORT int32_t zip_parse_zip64_eocd(const BYTE *buf, DWORD len, DWORD off) {
    return z_parse_zip64_eocd(buf, len, off, &g_tmp_eocd64);
}

WASM_EXPORT QWORD zip_z64eocd_size(void)           { return g_tmp_eocd64.eocd64_size; }
WASM_EXPORT WORD  zip_z64eocd_version_made(void)   { return g_tmp_eocd64.version_made; }
WASM_EXPORT WORD  zip_z64eocd_version_needed(void) { return g_tmp_eocd64.version_needed; }
WASM_EXPORT QWORD zip_z64eocd_total_entries(void)  { return g_tmp_eocd64.total_entries; }
WASM_EXPORT QWORD zip_z64eocd_cd_size(void)        { return g_tmp_eocd64.cd_size; }
WASM_EXPORT QWORD zip_z64eocd_cd_offset(void)      { return g_tmp_eocd64.cd_offset; }

WASM_EXPORT int32_t zip_encode_eocd(
    BYTE       *out,
    DWORD       out_cap,
    WORD        disk_num,
    WORD        cd_disk_num,
    WORD        entries_this_disk,
    WORD        total_entries,
    DWORD       cd_size,
    DWORD       cd_offset,
    const BYTE *comment,
    WORD        comment_len
) {
    DWORD total = ZIP_EOCD_FIXED_SIZE + (DWORD)comment_len;
    if (out == NULL) return ZIP_ERR_NULL_PTR;
    if (comment == NULL && comment_len > 0u) return ZIP_ERR_NULL_PTR;
    if (total > out_cap) return ZIP_ERR_BUFFER_TOO_SMALL;

    z_write_le32(out, ZIP_SIG_EOCD);
    z_write_le16(out + 4u, disk_num);
    z_write_le16(out + 6u, cd_disk_num);
    z_write_le16(out + 8u, entries_this_disk);
    z_write_le16(out + 10u, total_entries);
    z_write_le32(out + 12u, cd_size);
    z_write_le32(out + 16u, cd_offset);
    z_write_le16(out + 20u, comment_len);
    if (comment_len > 0u) {
        z_copy(out + ZIP_EOCD_FIXED_SIZE, comment, (DWORD)comment_len);
    }
    return (int32_t)total;
}

WASM_EXPORT int32_t zip_encode_zip64_eocd(
    BYTE *out,
    DWORD out_cap,
    WORD  version_made,
    WORD  version_needed,
    DWORD disk_num,
    DWORD cd_disk_num,
    QWORD entries_this_disk,
    QWORD total_entries,
    QWORD cd_size,
    QWORD cd_offset
) {
    if (out == NULL) return ZIP_ERR_NULL_PTR;
    if (out_cap < ZIP_ZIP64_EOCD_FIXED_SIZE) return ZIP_ERR_BUFFER_TOO_SMALL;

    z_write_le32(out, ZIP_SIG_ZIP64_EOCD);
    z_write_le64(out + 4u, 44u);
    z_write_le16(out + 12u, version_made);
    z_write_le16(out + 14u, version_needed);
    z_write_le32(out + 16u, disk_num);
    z_write_le32(out + 20u, cd_disk_num);
    z_write_le64(out + 24u, entries_this_disk);
    z_write_le64(out + 32u, total_entries);
    z_write_le64(out + 40u, cd_size);
    z_write_le64(out + 48u, cd_offset);
    return (int32_t)ZIP_ZIP64_EOCD_FIXED_SIZE;
}

WASM_EXPORT int32_t zip_encode_zip64_locator(
    BYTE *out,
    DWORD out_cap,
    DWORD cd_disk_num,
    QWORD eocd64_offset,
    DWORD total_disks
) {
    if (out == NULL) return ZIP_ERR_NULL_PTR;
    if (out_cap < ZIP_ZIP64_LOC_FIXED_SIZE) return ZIP_ERR_BUFFER_TOO_SMALL;

    z_write_le32(out, ZIP_SIG_ZIP64_EOCD_LOCATOR);
    z_write_le32(out + 4u, cd_disk_num);
    z_write_le64(out + 8u, eocd64_offset);
    z_write_le32(out + 16u, total_disks);
    return (int32_t)ZIP_ZIP64_LOC_FIXED_SIZE;
}

/* ---- Archive reader, multi-entry walker, lookup, and STORE extraction ---- */

WASM_EXPORT void zip_archive_close(void) {
    z_zero(&g_reader, (DWORD)sizeof(g_reader));
}

WASM_EXPORT int32_t zip_archive_open(const BYTE *buf, DWORD len) {
    DWORD eocd_off = 0u;
    zip_eocd_t eocd;
    int32_t rc;
    int32_t want_z64 = 0;

    zip_archive_close();
    if (buf == NULL) {
        g_reader.last_error = ZIP_ERR_NULL_PTR;
        return ZIP_ERR_NULL_PTR;
    }

    rc = z_find_eocd(buf, len, &eocd_off, &eocd);
    if (rc != ZIP_OK) {
        g_reader.last_error = rc;
        return rc;
    }

    g_reader.buf           = buf;
    g_reader.len           = len;
    g_reader.disk_num      = (DWORD)eocd.disk_num;
    g_reader.cd_disk_num   = (DWORD)eocd.cd_disk_num;
    g_reader.total_entries = (QWORD)eocd.total_entries;
    g_reader.cd_size       = (QWORD)eocd.cd_size;
    g_reader.cd_offset     = (QWORD)eocd.cd_offset;
    g_reader.comment_off   = eocd.comment_off;
    g_reader.comment_len   = eocd.comment_len;

    if (eocd.total_entries == ZIP_SENTINEL_U16 ||
        eocd.entries_this_disk == ZIP_SENTINEL_U16 ||
        eocd.cd_size == ZIP_SENTINEL_U32 ||
        eocd.cd_offset == ZIP_SENTINEL_U32 ||
        eocd.disk_num == ZIP_SENTINEL_U16 ||
        eocd.cd_disk_num == ZIP_SENTINEL_U16) {
        want_z64 = 1;
    }

    /* Also recognize ZIP64 locator immediately before EOCD even if counts fit in 16/32 bits. */
    if (eocd_off >= ZIP_ZIP64_LOC_FIXED_SIZE &&
        z_read_le32(buf + eocd_off - ZIP_ZIP64_LOC_FIXED_SIZE) == ZIP_SIG_ZIP64_EOCD_LOCATOR) {
        zip_eocd64_loc_t loc;
        zip_eocd64_t e64;
        rc = z_parse_zip64_loc(buf, len, eocd_off - ZIP_ZIP64_LOC_FIXED_SIZE, &loc);
        if (rc != ZIP_OK) {
            g_reader.last_error = rc;
            return rc;
        }
        if (loc.eocd64_offset > (QWORD)(eocd_off - ZIP_ZIP64_LOC_FIXED_SIZE)) {
            g_reader.last_error = ZIP_ERR_BAD_ZIP64;
            return ZIP_ERR_BAD_ZIP64;
        }
        rc = z_parse_zip64_eocd(buf, len, (DWORD)loc.eocd64_offset, &e64);
        if (rc != ZIP_OK) {
            g_reader.last_error = rc;
            return rc;
        }
        g_reader.is_zip64      = 1;
        g_reader.disk_num      = e64.disk_num;
        g_reader.cd_disk_num   = e64.cd_disk_num;
        g_reader.total_entries = e64.total_entries;
        g_reader.cd_size       = e64.cd_size;
        g_reader.cd_offset     = e64.cd_offset;
    } else if (want_z64) {
        g_reader.last_error = ZIP_ERR_BAD_ZIP64;
        return ZIP_ERR_BAD_ZIP64;
    }

    if (g_reader.cd_offset > (QWORD)len ||
        g_reader.cd_size > (QWORD)len - g_reader.cd_offset) {
        g_reader.last_error = ZIP_ERR_TRUNCATED;
        return ZIP_ERR_TRUNCATED;
    }

    g_reader.is_open     = 1;
    g_reader.walk_index  = 0u;
    g_reader.walk_offset = g_reader.cd_offset;
    g_reader.has_current = 0;
    g_reader.last_error  = ZIP_OK;
    return ZIP_OK;
}

WASM_EXPORT int32_t zip_archive_is_open(void)          { return g_reader.is_open; }
WASM_EXPORT int32_t zip_archive_is_zip64(void)         { return g_reader.is_zip64; }
WASM_EXPORT QWORD   zip_archive_get_entry_count(void)  { return g_reader.total_entries; }
WASM_EXPORT QWORD   zip_archive_get_cd_offset(void)    { return g_reader.cd_offset; }
WASM_EXPORT QWORD   zip_archive_get_cd_size(void)      { return g_reader.cd_size; }
WASM_EXPORT DWORD   zip_archive_get_comment_off(void)  { return g_reader.comment_off; }
WASM_EXPORT WORD    zip_archive_get_comment_len(void)  { return g_reader.comment_len; }
WASM_EXPORT int32_t zip_archive_get_last_error(void)   { return g_reader.last_error; }

WASM_EXPORT void zip_archive_reset(void) {
    if (!g_reader.is_open) return;
    g_reader.walk_index  = 0u;
    g_reader.walk_offset = g_reader.cd_offset;
    g_reader.has_current = 0;
}

/* Advances the walker to the next central directory entry. Returns 1 on entry, 0 at end, <0 on error. */
WASM_EXPORT int32_t zip_archive_next(void) {
    DWORD next_off = 0u;
    QWORD cd_end;
    int32_t rc;

    if (!g_reader.is_open) {
        g_reader.last_error = ZIP_ERR_BAD_STATE;
        return ZIP_ERR_BAD_STATE;
    }
    if (g_reader.walk_index >= g_reader.total_entries) {
        g_reader.has_current = 0;
        return 0;
    }
    cd_end = g_reader.cd_offset + g_reader.cd_size;
    if (g_reader.walk_offset >= cd_end || cd_end > (QWORD)g_reader.len) {
        g_reader.has_current = 0;
        g_reader.last_error = ZIP_ERR_TRUNCATED;
        return ZIP_ERR_TRUNCATED;
    }

    rc = z_parse_cdh(g_reader.buf, (DWORD)cd_end, (DWORD)g_reader.walk_offset, &g_reader.current, &next_off);
    if (rc != ZIP_OK) {
        g_reader.has_current = 0;
        g_reader.last_error = rc;
        return rc;
    }
    g_reader.walk_index++;
    g_reader.walk_offset = (QWORD)next_off;
    g_reader.has_current = 1;
    g_reader.last_error  = ZIP_OK;
    return 1;
}

/* Seeks the walker to entry index (0-based) and loads it as current. */
WASM_EXPORT int32_t zip_archive_seek_entry(QWORD index) {
    QWORD i;
    int32_t rc;
    if (!g_reader.is_open) return ZIP_ERR_BAD_STATE;
    if (index >= g_reader.total_entries) return ZIP_ERR_BAD_INDEX;

    zip_archive_reset();
    for (i = 0u; i <= index; i++) {
        rc = zip_archive_next();
        if (rc <= 0) return (rc == 0) ? ZIP_ERR_TRUNCATED : rc;
    }
    return ZIP_OK;
}

/* Current walked entry accessors */
WASM_EXPORT DWORD zip_entry_name_off(void)      { return g_reader.has_current ? g_reader.current.name_off : 0u; }
WASM_EXPORT WORD  zip_entry_name_len(void)      { return g_reader.has_current ? g_reader.current.name_len : 0u; }
WASM_EXPORT WORD  zip_entry_method(void)        { return g_reader.has_current ? g_reader.current.method : 0u; }
WASM_EXPORT WORD  zip_entry_flags(void)         { return g_reader.has_current ? g_reader.current.flags : 0u; }
WASM_EXPORT WORD  zip_entry_mod_time(void)      { return g_reader.has_current ? g_reader.current.mod_time : 0u; }
WASM_EXPORT WORD  zip_entry_mod_date(void)      { return g_reader.has_current ? g_reader.current.mod_date : 0u; }
WASM_EXPORT DWORD zip_entry_crc32(void)         { return g_reader.has_current ? g_reader.current.crc32 : 0u; }
WASM_EXPORT QWORD zip_entry_comp_size(void)     { return g_reader.has_current ? g_reader.current.comp_size : 0u; }
WASM_EXPORT QWORD zip_entry_uncomp_size(void)   { return g_reader.has_current ? g_reader.current.uncomp_size : 0u; }
WASM_EXPORT QWORD zip_entry_local_offset(void)  { return g_reader.has_current ? g_reader.current.local_header_off : 0u; }
WASM_EXPORT DWORD zip_entry_disk_start(void)    { return g_reader.has_current ? g_reader.current.disk_start : 0u; }
WASM_EXPORT DWORD zip_entry_ext_attr(void)      { return g_reader.has_current ? g_reader.current.ext_attr : 0u; }
WASM_EXPORT WORD  zip_entry_int_attr(void)      { return g_reader.has_current ? g_reader.current.int_attr : 0u; }
WASM_EXPORT DWORD zip_entry_extra_off(void)     { return g_reader.has_current ? g_reader.current.extra_off : 0u; }
WASM_EXPORT WORD  zip_entry_extra_len(void)     { return g_reader.has_current ? g_reader.current.extra_len : 0u; }
WASM_EXPORT DWORD zip_entry_comment_off(void)   { return g_reader.has_current ? g_reader.current.comment_off : 0u; }
WASM_EXPORT WORD  zip_entry_comment_len(void)   { return g_reader.has_current ? g_reader.current.comment_len : 0u; }
WASM_EXPORT WORD  zip_entry_version_made(void)  { return g_reader.has_current ? g_reader.current.version_made : 0u; }
WASM_EXPORT WORD  zip_entry_version_needed(void){ return g_reader.has_current ? g_reader.current.version_needed : 0u; }
WASM_EXPORT WORD  zip_entry_has_zip64(void)     { return g_reader.has_current ? g_reader.current.has_zip64_extra : 0u; }

WASM_EXPORT int32_t zip_entry_is_dir(void) {
    if (!g_reader.has_current) return 0;
    if (g_reader.current.name_len > 0u) {
        BYTE last = g_reader.buf[g_reader.current.name_off + (DWORD)g_reader.current.name_len - 1u];
        if (last == (BYTE)'/' || last == (BYTE)'\\') return 1;
    }
    if ((g_reader.current.ext_attr & ZIP_DOS_ATTR_DIR) != 0u) return 1;
    return 0;
}

WASM_EXPORT int32_t zip_entry_is_safe_path(void) {
    if (!g_reader.has_current) return 0;
    return zip_path_is_safe(g_reader.buf + g_reader.current.name_off, (DWORD)g_reader.current.name_len);
}

static int32_t z_names_match(
    const BYTE *a,
    DWORD       a_len,
    const BYTE *b,
    DWORD       b_len,
    int32_t     case_insensitive
) {
    DWORD i;
    if (a_len != b_len) return 0;
    for (i = 0u; i < a_len; i++) {
        BYTE ca = z_norm_slash(a[i]);
        BYTE cb = z_norm_slash(b[i]);
        if (case_insensitive) {
            ca = z_to_lower_ascii(ca);
            cb = z_to_lower_ascii(cb);
        }
        if (ca != cb) return 0;
    }
    return 1;
}

/*
 * Looks up an entry by name (normalizing '\' and '/'). On match, leaves the
 * walker positioned at that entry and returns its 0-based index. Returns
 * ZIP_ERR_NOT_FOUND (-7) if absent or a negative error code on failure.
 */
WASM_EXPORT int32_t zip_archive_find_entry(const BYTE *name, DWORD name_len, int32_t case_insensitive) {
    DWORD idx = 0u;
    int32_t rc;
    DWORD norm_len = 0u;

    if (!g_reader.is_open) return ZIP_ERR_BAD_STATE;
    if (name == NULL) return ZIP_ERR_NULL_PTR;

    if (zip_path_validate_and_normalize(name, name_len, g_norm_path_buf, ZIP_MAX_PATH_LEN, &norm_len) != ZIP_OK) {
        /* Fallback to raw comparison with slash normalization when query is non-normalized. */
        norm_len = 0u;
    }

    zip_archive_reset();
    while ((rc = zip_archive_next()) == 1) {
        const BYTE *ename = g_reader.buf + g_reader.current.name_off;
        DWORD elen = (DWORD)g_reader.current.name_len;
        if (z_names_match(ename, elen, name, name_len, case_insensitive)) {
            return (int32_t)idx;
        }
        if (norm_len > 0u && z_names_match(ename, elen, g_norm_path_buf, norm_len, case_insensitive)) {
            return (int32_t)idx;
        }
        idx++;
    }
    if (rc < 0) return rc;
    return ZIP_ERR_NOT_FOUND;
}

/*
 * Reads and CRC-verifies a STORE (method 0) entry payload by 0-based index.
 * Writes payload bytes to out (if out != NULL) up to out_cap.
 * Returns number of bytes copied/verified, or negative error code.
 */
WASM_EXPORT int32_t zip_archive_extract_store(QWORD index, BYTE *out, DWORD out_cap) {
    int32_t rc;
    zip_lfh_t lfh;
    DWORD crc;

    rc = zip_archive_seek_entry(index);
    if (rc != ZIP_OK) return rc;

    if (g_reader.current.method != ZIP_METHOD_STORE) {
        return ZIP_ERR_UNSUPPORTED_METHOD;
    }
    if (g_reader.current.local_header_off > (QWORD)g_reader.len) {
        return ZIP_ERR_TRUNCATED;
    }

    rc = z_parse_lfh(g_reader.buf, g_reader.len, (DWORD)g_reader.current.local_header_off, &lfh);
    if (rc != ZIP_OK) return rc;

    if (lfh.method != ZIP_METHOD_STORE) {
        return ZIP_ERR_UNSUPPORTED_METHOD;
    }
    if (g_reader.current.comp_size != g_reader.current.uncomp_size) {
        return ZIP_ERR_BAD_FORMAT;
    }
    if (g_reader.current.comp_size > (QWORD)(g_reader.len - lfh.data_off)) {
        return ZIP_ERR_TRUNCATED;
    }
    if (g_reader.current.comp_size > 0x7FFFFFFFu) {
        return ZIP_ERR_OVERFLOW;
    }

    crc = zip_crc32(g_reader.buf + lfh.data_off, (DWORD)g_reader.current.comp_size);
    if (crc != g_reader.current.crc32) {
        return ZIP_ERR_CRC_MISMATCH;
    }

    if (out != NULL) {
        if ((QWORD)out_cap < g_reader.current.comp_size) {
            return ZIP_ERR_BUFFER_TOO_SMALL;
        }
        if (g_reader.current.comp_size > 0u) {
            z_copy(out, g_reader.buf + lfh.data_off, (DWORD)g_reader.current.comp_size);
        }
    }

    return (int32_t)g_reader.current.comp_size;
}

/* ---- Archive builder (STORE method 0, optional ZIP64 EOCD/locator) ---- */

WASM_EXPORT int32_t zip_builder_init(BYTE *out, DWORD cap) {
    z_zero(&g_builder, (DWORD)sizeof(g_builder));
    if (out == NULL) {
        g_builder.last_error = ZIP_ERR_NULL_PTR;
        return ZIP_ERR_NULL_PTR;
    }
    g_builder.out = out;
    g_builder.cap = cap;
    g_builder.pos = 0u;
    g_builder.entry_count = 0u;
    g_builder.finished = 0;
    g_builder.force_zip64 = 0;
    g_builder.last_error = ZIP_OK;
    return ZIP_OK;
}

WASM_EXPORT void zip_builder_set_force_zip64(int32_t enable) {
    g_builder.force_zip64 = enable ? 1 : 0;
}

WASM_EXPORT int32_t zip_builder_add_entry_ex(
    const BYTE *name,
    DWORD       name_len,
    const BYTE *data,
    DWORD       data_len,
    WORD        mod_time,
    WORD        mod_date,
    DWORD       ext_attr,
    WORD        flags
) {
    DWORD norm_len = 0u;
    DWORD crc;
    DWORD needed;
    int32_t rc;
    int32_t written;
    zip_builder_entry_t *ent;

    if (g_builder.out == NULL || g_builder.finished) {
        g_builder.last_error = ZIP_ERR_BAD_STATE;
        return ZIP_ERR_BAD_STATE;
    }
    if (g_builder.entry_count >= ZIP_MAX_BUILDER_ENTRIES) {
        g_builder.last_error = ZIP_ERR_POOL_FULL;
        return ZIP_ERR_POOL_FULL;
    }
    if (name == NULL) {
        g_builder.last_error = ZIP_ERR_NULL_PTR;
        return ZIP_ERR_NULL_PTR;
    }
    if (data == NULL && data_len > 0u) {
        g_builder.last_error = ZIP_ERR_NULL_PTR;
        return ZIP_ERR_NULL_PTR;
    }

    rc = zip_path_validate_and_normalize(name, name_len, g_norm_path_buf, ZIP_MAX_PATH_LEN, &norm_len);
    if (rc != ZIP_OK) {
        g_builder.last_error = rc;
        return rc;
    }
    if (norm_len > ZIP_MAX_PATH_LEN) {
        g_builder.last_error = ZIP_ERR_BUFFER_TOO_SMALL;
        return ZIP_ERR_BUFFER_TOO_SMALL;
    }

    needed = ZIP_LFH_FIXED_SIZE + norm_len + data_len;
    if (needed < data_len || needed > g_builder.cap - g_builder.pos) {
        g_builder.last_error = ZIP_ERR_BUFFER_TOO_SMALL;
        return ZIP_ERR_BUFFER_TOO_SMALL;
    }

    crc = zip_crc32(data, data_len);

    ent = &g_builder.entries[g_builder.entry_count];
    z_zero(ent, (DWORD)sizeof(*ent));
    ent->name_len         = (WORD)norm_len;
    ent->flags            = flags;
    ent->mod_time         = mod_time;
    ent->mod_date         = mod_date;
    ent->crc32            = crc;
    ent->size             = (QWORD)data_len;
    ent->ext_attr         = ext_attr;
    ent->local_header_off = (QWORD)g_builder.pos;
    z_copy(ent->name, g_norm_path_buf, norm_len);

    written = zip_encode_local_header(
        g_builder.out + g_builder.pos,
        g_builder.cap - g_builder.pos,
        ZIP_VERSION_NEEDED_STORE,
        flags,
        ZIP_METHOD_STORE,
        mod_time,
        mod_date,
        crc,
        data_len,
        data_len,
        g_norm_path_buf,
        (WORD)norm_len,
        NULL,
        0u
    );
    if (written < 0) {
        g_builder.last_error = written;
        return written;
    }
    g_builder.pos += (DWORD)written;
    if (data_len > 0u) {
        z_copy(g_builder.out + g_builder.pos, data, data_len);
        g_builder.pos += data_len;
    }

    g_builder.entry_count++;
    g_builder.last_error = ZIP_OK;
    return ZIP_OK;
}

WASM_EXPORT int32_t zip_builder_add_entry(
    const BYTE *name,
    DWORD       name_len,
    const BYTE *data,
    DWORD       data_len
) {
    WORD default_date = 0u;
    WORD default_time = 0u;
    (void)zip_dos_encode_date(1980u, 1u, 1u, &default_date);
    (void)zip_dos_encode_time(0u, 0u, 0u, &default_time);
    return zip_builder_add_entry_ex(name, name_len, data, data_len, default_time, default_date, 0u, ZIP_FLAG_UTF8);
}

WASM_EXPORT int32_t zip_builder_add_dir(
    const BYTE *name,
    DWORD       name_len,
    WORD        mod_time,
    WORD        mod_date
) {
    DWORD norm_len = 0u;
    int32_t rc;
    if (name == NULL) return ZIP_ERR_NULL_PTR;
    rc = zip_path_validate_and_normalize(name, name_len, g_norm_path_buf, ZIP_MAX_PATH_LEN - 1u, &norm_len);
    if (rc != ZIP_OK) return rc;
    if (norm_len > 0u && g_norm_path_buf[norm_len - 1u] != (BYTE)'/') {
        g_norm_path_buf[norm_len++] = (BYTE)'/';
    }
    return zip_builder_add_entry_ex(g_norm_path_buf, norm_len, NULL, 0u, mod_time, mod_date, ZIP_DOS_ATTR_DIR, ZIP_FLAG_UTF8);
}

/* Finalizes the archive by writing Central Directory headers, optional ZIP64 EOCD/locator, and EOCD. */
WASM_EXPORT int32_t zip_builder_finish(void) {
    DWORD cd_start;
    DWORD cd_size;
    DWORD i;
    int32_t written;
    int32_t use_zip64;

    if (g_builder.out == NULL || g_builder.finished) {
        g_builder.last_error = ZIP_ERR_BAD_STATE;
        return ZIP_ERR_BAD_STATE;
    }

    cd_start = g_builder.pos;
    use_zip64 = g_builder.force_zip64;

    for (i = 0u; i < g_builder.entry_count; i++) {
        zip_builder_entry_t *ent = &g_builder.entries[i];
        written = zip_encode_cd_header(
            g_builder.out + g_builder.pos,
            g_builder.cap - g_builder.pos,
            ZIP_VERSION_MADE_DOS,
            use_zip64 ? ZIP_VERSION_NEEDED_ZIP64 : ZIP_VERSION_NEEDED_STORE,
            ent->flags,
            ZIP_METHOD_STORE,
            ent->mod_time,
            ent->mod_date,
            ent->crc32,
            (DWORD)ent->size,
            (DWORD)ent->size,
            0u,
            0u,
            ent->ext_attr,
            (DWORD)ent->local_header_off,
            ent->name,
            ent->name_len,
            NULL,
            0u,
            NULL,
            0u
        );
        if (written < 0) {
            g_builder.last_error = written;
            return written;
        }
        g_builder.pos += (DWORD)written;
    }

    cd_size = g_builder.pos - cd_start;

    if (use_zip64) {
        DWORD eocd64_off = g_builder.pos;
        written = zip_encode_zip64_eocd(
            g_builder.out + g_builder.pos,
            g_builder.cap - g_builder.pos,
            ZIP_VERSION_MADE_DOS,
            ZIP_VERSION_NEEDED_ZIP64,
            0u,
            0u,
            (QWORD)g_builder.entry_count,
            (QWORD)g_builder.entry_count,
            (QWORD)cd_size,
            (QWORD)cd_start
        );
        if (written < 0) {
            g_builder.last_error = written;
            return written;
        }
        g_builder.pos += (DWORD)written;

        written = zip_encode_zip64_locator(
            g_builder.out + g_builder.pos,
            g_builder.cap - g_builder.pos,
            0u,
            (QWORD)eocd64_off,
            1u
        );
        if (written < 0) {
            g_builder.last_error = written;
            return written;
        }
        g_builder.pos += (DWORD)written;
    }

    written = zip_encode_eocd(
        g_builder.out + g_builder.pos,
        g_builder.cap - g_builder.pos,
        0u,
        0u,
        use_zip64 ? ZIP_SENTINEL_U16 : (WORD)g_builder.entry_count,
        use_zip64 ? ZIP_SENTINEL_U16 : (WORD)g_builder.entry_count,
        use_zip64 ? ZIP_SENTINEL_U32 : cd_size,
        use_zip64 ? ZIP_SENTINEL_U32 : cd_start,
        NULL,
        0u
    );
    if (written < 0) {
        g_builder.last_error = written;
        return written;
    }
    g_builder.pos += (DWORD)written;
    g_builder.finished = 1;
    g_builder.last_error = ZIP_OK;
    return (int32_t)g_builder.pos;
}

WASM_EXPORT DWORD   zip_builder_get_size(void)        { return g_builder.pos; }
WASM_EXPORT DWORD   zip_builder_get_entry_count(void) { return g_builder.entry_count; }
WASM_EXPORT int32_t zip_builder_get_last_error(void)  { return g_builder.last_error; }
