/*
 * ECMA-167 / OSTA UDF 2.60 descriptor tag, VRS, AVDP, PVD, dstring, and
 * timestamp codec for standalone wasm32-freestanding.
 *
 * Little-endian on-disk format per ECMA-167 (3rd edition) and OSTA UDF 2.60:
 *   - CRC-ITU-T (polynomial 0x1021, initial value 0x0000, non-reflected,
 *     standard check vector "123456789" -> 0x31C3).
 *   - 16-byte Descriptor Tag (checksum skips byte 4, CRC covers payload).
 *   - 2048-byte Volume Recognition Sequence (VRS) descriptor classifier
 *     (BEA01, NSR02, NSR03, TEA01, BOOT2, CD001).
 *   - 512-byte Anchor Volume Descriptor Pointer (AVDP, tag 2).
 *   - 512-byte Primary Volume Descriptor (PVD, tag 1) core fields, extent_ad,
 *     and OSTA CS0 compressed Unicode dstring decoder/encoder.
 *   - 12-byte ECMA-167 Timestamp encode/decode/validate.
 *
 * Zero imports, static buffers, plain ASCII only.
 * Exported 8-bit parameters use uint8_t (BYTE) to avoid wasm32 signext i8.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error and status codes ---- */

#define UDF_OK                      0
#define UDF_ERR_PARAM               (-1)
#define UDF_ERR_FORMAT              (-2)
#define UDF_ERR_CHECKSUM            (-3)
#define UDF_ERR_CRC                 (-4)
#define UDF_ERR_TAG_ID              (-5)
#define UDF_ERR_TAG_LOCATION        (-6)
#define UDF_ERR_BOUNDS              (-7)
#define UDF_ERR_TIMESTAMP           (-8)
#define UDF_ERR_DSTRING             (-9)
#define UDF_ERR_VRS                 (-10)

/* ---- ECMA-167 Descriptor Tag Identifiers ---- */

#define UDF_TAG_PVD                 1u
#define UDF_TAG_AVDP                2u
#define UDF_TAG_VDP                 3u
#define UDF_TAG_IUVD                4u
#define UDF_TAG_PD                  5u
#define UDF_TAG_LVD                 6u
#define UDF_TAG_USD                 7u
#define UDF_TAG_TD                  8u
#define UDF_TAG_LVID                9u
#define UDF_TAG_FSD                 256u
#define UDF_TAG_FE                  261u
#define UDF_TAG_EFE                 266u

/* ---- ECMA-167 / UDF size constants ---- */

#define UDF_TAG_SIZE                16u
#define UDF_EXTENT_AD_SIZE          8u
#define UDF_TIMESTAMP_SIZE          12u
#define UDF_VRS_SECTOR_SIZE         2048u
#define UDF_AVDP_SIZE               512u
#define UDF_PVD_SIZE                512u
#define UDF_PVD_VOL_ID_OFFSET       24u
#define UDF_PVD_VOL_ID_LEN          32u
#define UDF_PVD_VOL_SET_ID_OFFSET   72u
#define UDF_PVD_VOL_SET_ID_LEN      128u
#define UDF_PVD_DESC_CS_OFFSET      200u
#define UDF_PVD_EXPL_CS_OFFSET      264u
#define UDF_PVD_ABSTRACT_OFFSET     328u
#define UDF_PVD_COPYRIGHT_OFFSET    336u
#define UDF_PVD_APP_ID_OFFSET       344u
#define UDF_PVD_TIMESTAMP_OFFSET    376u
#define UDF_PVD_IMPL_ID_OFFSET      388u
#define UDF_PVD_PRED_VDS_OFFSET     484u
#define UDF_PVD_FLAGS_OFFSET        488u

/* ---- VRS descriptor types ---- */

#define UDF_VRS_UNKNOWN             0u
#define UDF_VRS_BEA01               1u
#define UDF_VRS_NSR02               2u
#define UDF_VRS_NSR03               3u
#define UDF_VRS_TEA01               4u
#define UDF_VRS_BOOT2               5u
#define UDF_VRS_CD001               6u

/* ---- OSTA timestamp constants ---- */

#define UDF_TS_TZ_UNSPECIFIED       (-2047)
#define UDF_TS_TZ_MIN               (-1440)
#define UDF_TS_TZ_MAX               1440
#define UDF_TS_TYPE_CUT             0u
#define UDF_TS_TYPE_LOCAL           1u
#define UDF_TS_TYPE_AGREEMENT       2u

/* ---- Static scratch buffer for host/WASM interchange ---- */

#define UDF_SCRATCH_SIZE            8192u
static BYTE g_scratch[UDF_SCRATCH_SIZE];

/* ---- Freestanding byte and little-endian helpers ---- */

static void udf_zero_bytes(BYTE *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void udf_copy_bytes(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint16_t udf_read_u16_le(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t udf_read_u32_le(const BYTE *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static void udf_write_u16_le(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void udf_write_u32_le(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ---- CRC-ITU-T (CCITT poly 0x1021, init 0x0000) ---- */

static uint16_t g_crc_table[256];
static uint32_t g_crc_table_init = 0u;

static void udf_crc_init_table(void) {
    uint32_t i;
    uint32_t j;
    if (g_crc_table_init != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint16_t crc = (uint16_t)(i << 8);
        for (j = 0u; j < 8u; j++) {
            if ((crc & 0x8000u) != 0u) {
                crc = (uint16_t)((crc << 1) ^ 0x1021u);
            } else {
                crc = (uint16_t)(crc << 1);
            }
        }
        g_crc_table[i] = crc;
    }
    g_crc_table_init = 1u;
}

WASM_EXPORT uint32_t udf_crc_itu_t(const BYTE *data, uint32_t len) {
    uint16_t crc = 0u;
    uint32_t i;
    if (data == NULL && len > 0u) {
        return 0u;
    }
    udf_crc_init_table();
    for (i = 0u; i < len; i++) {
        uint32_t idx = (uint32_t)(((crc >> 8) ^ data[i]) & 0xFFu);
        crc = (uint16_t)((crc << 8) ^ g_crc_table[idx]);
    }
    return (uint32_t)crc;
}

WASM_EXPORT int32_t udf_crc_itu_t_verify(const BYTE *data, uint32_t len, uint32_t expected_crc) {
    if (data == NULL && len > 0u) {
        return UDF_ERR_PARAM;
    }
    if (udf_crc_itu_t(data, len) != (expected_crc & 0xFFFFu)) {
        return UDF_ERR_CRC;
    }
    return UDF_OK;
}

/* ---- Scratch buffer accessors ---- */

WASM_EXPORT BYTE *udf_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t udf_get_scratch_size(void) {
    return UDF_SCRATCH_SIZE;
}

/* ---- ECMA-167 extent_ad (8 bytes) ---- */

WASM_EXPORT int32_t udf_extent_ad_encode(BYTE *out, uint32_t len, uint32_t loc) {
    if (out == NULL) {
        return UDF_ERR_PARAM;
    }
    udf_write_u32_le(out + 0u, len);
    udf_write_u32_le(out + 4u, loc);
    return UDF_OK;
}

WASM_EXPORT int32_t udf_extent_ad_decode(const BYTE *in, uint32_t *out_len, uint32_t *out_loc) {
    if (in == NULL || out_len == NULL || out_loc == NULL) {
        return UDF_ERR_PARAM;
    }
    *out_len = udf_read_u32_le(in + 0u);
    *out_loc = udf_read_u32_le(in + 4u);
    return UDF_OK;
}

/* ---- ECMA-167 Descriptor Tag (16 bytes) ---- */

WASM_EXPORT uint32_t udf_tag_compute_checksum(const BYTE *tag16) {
    uint32_t sum = 0u;
    uint32_t i;
    if (tag16 == NULL) {
        return 0u;
    }
    for (i = 0u; i < 4u; i++) {
        sum += (uint32_t)tag16[i];
    }
    for (i = 5u; i < UDF_TAG_SIZE; i++) {
        sum += (uint32_t)tag16[i];
    }
    return sum & 0xFFu;
}

WASM_EXPORT int32_t udf_tag_is_known_id(uint32_t tag_id) {
    switch (tag_id) {
        case UDF_TAG_PVD:
        case UDF_TAG_AVDP:
        case UDF_TAG_VDP:
        case UDF_TAG_IUVD:
        case UDF_TAG_PD:
        case UDF_TAG_LVD:
        case UDF_TAG_USD:
        case UDF_TAG_TD:
        case UDF_TAG_LVID:
        case UDF_TAG_FSD:
        case UDF_TAG_FE:
        case UDF_TAG_EFE:
            return 1;
        default:
            return 0;
    }
}

WASM_EXPORT int32_t udf_tag_encode(
    BYTE *out,
    uint32_t out_len,
    uint32_t tag_id,
    uint32_t desc_version,
    uint32_t tag_serial,
    uint32_t crc_len,
    uint32_t tag_location
) {
    uint32_t crc;
    if (out == NULL || out_len < UDF_TAG_SIZE) {
        return UDF_ERR_PARAM;
    }
    if (crc_len > 0xFFFFu || (UDF_TAG_SIZE + crc_len) > out_len) {
        return UDF_ERR_BOUNDS;
    }
    crc = udf_crc_itu_t(out + UDF_TAG_SIZE, crc_len);
    udf_write_u16_le(out + 0u, (uint16_t)(tag_id & 0xFFFFu));
    udf_write_u16_le(out + 2u, (uint16_t)(desc_version & 0xFFFFu));
    out[4u] = 0u;
    out[5u] = 0u;
    udf_write_u16_le(out + 6u, (uint16_t)(tag_serial & 0xFFFFu));
    udf_write_u16_le(out + 8u, (uint16_t)(crc & 0xFFFFu));
    udf_write_u16_le(out + 10u, (uint16_t)(crc_len & 0xFFFFu));
    udf_write_u32_le(out + 12u, tag_location);
    out[4u] = (BYTE)udf_tag_compute_checksum(out);
    return UDF_OK;
}

/*
 * Decodes the 16-byte descriptor tag into out_fields[6]:
 *   [0] TagIdentifier
 *   [1] DescriptorVersion
 *   [2] TagChecksum
 *   [3] TagSerialNumber
 *   [4] DescriptorCRC
 *   [5] DescriptorCRCLength
 *   [6] TagLocation
 * Requires out_fields to hold at least 7 uint32_t values.
 */
WASM_EXPORT int32_t udf_tag_decode(const BYTE *buf, uint32_t buf_len, uint32_t *out_fields) {
    if (buf == NULL || out_fields == NULL || buf_len < UDF_TAG_SIZE) {
        return UDF_ERR_PARAM;
    }
    out_fields[0] = (uint32_t)udf_read_u16_le(buf + 0u);
    out_fields[1] = (uint32_t)udf_read_u16_le(buf + 2u);
    out_fields[2] = (uint32_t)buf[4u];
    out_fields[3] = (uint32_t)udf_read_u16_le(buf + 6u);
    out_fields[4] = (uint32_t)udf_read_u16_le(buf + 8u);
    out_fields[5] = (uint32_t)udf_read_u16_le(buf + 10u);
    out_fields[6] = udf_read_u32_le(buf + 12u);
    return UDF_OK;
}

WASM_EXPORT int32_t udf_tag_verify(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t expected_tag_id,
    uint32_t check_location,
    uint32_t expected_location
) {
    uint32_t tag_id;
    uint32_t checksum;
    uint32_t stored_crc;
    uint32_t crc_len;
    uint32_t tag_loc;
    if (buf == NULL || buf_len < UDF_TAG_SIZE) {
        return UDF_ERR_PARAM;
    }
    checksum = udf_tag_compute_checksum(buf);
    if ((uint32_t)buf[4u] != checksum) {
        return UDF_ERR_CHECKSUM;
    }
    tag_id = (uint32_t)udf_read_u16_le(buf + 0u);
    if (expected_tag_id != 0u && tag_id != expected_tag_id) {
        return UDF_ERR_TAG_ID;
    }
    crc_len = (uint32_t)udf_read_u16_le(buf + 10u);
    if ((UDF_TAG_SIZE + crc_len) > buf_len) {
        return UDF_ERR_BOUNDS;
    }
    stored_crc = (uint32_t)udf_read_u16_le(buf + 8u);
    if (crc_len > 0u) {
        if (udf_crc_itu_t(buf + UDF_TAG_SIZE, crc_len) != stored_crc) {
            return UDF_ERR_CRC;
        }
    } else if (stored_crc != 0u) {
        return UDF_ERR_CRC;
    }
    tag_loc = udf_read_u32_le(buf + 12u);
    if (check_location != 0u && tag_loc != expected_location) {
        return UDF_ERR_TAG_LOCATION;
    }
    return UDF_OK;
}

/* ---- Volume Recognition Sequence (VRS) 2048-byte classifier ---- */

static int32_t udf_match_id5(const BYTE *p, BYTE c0, BYTE c1, BYTE c2, BYTE c3, BYTE c4) {
    return (p[0] == c0 && p[1] == c1 && p[2] == c2 && p[3] == c3 && p[4] == c4) ? 1 : 0;
}

WASM_EXPORT uint32_t udf_vrs_classify(const BYTE *sector, uint32_t len) {
    const BYTE *id;
    if (sector == NULL || len < UDF_VRS_SECTOR_SIZE) {
        return UDF_VRS_UNKNOWN;
    }
    id = sector + 1u;
    if (udf_match_id5(id, 'B', 'E', 'A', '0', '1')) {
        return UDF_VRS_BEA01;
    }
    if (udf_match_id5(id, 'N', 'S', 'R', '0', '2')) {
        return UDF_VRS_NSR02;
    }
    if (udf_match_id5(id, 'N', 'S', 'R', '0', '3')) {
        return UDF_VRS_NSR03;
    }
    if (udf_match_id5(id, 'T', 'E', 'A', '0', '1')) {
        return UDF_VRS_TEA01;
    }
    if (udf_match_id5(id, 'B', 'O', 'O', 'T', '2')) {
        return UDF_VRS_BOOT2;
    }
    if (udf_match_id5(id, 'C', 'D', '0', '0', '1')) {
        return UDF_VRS_CD001;
    }
    return UDF_VRS_UNKNOWN;
}

WASM_EXPORT int32_t udf_vrs_encode(
    BYTE *out,
    uint32_t out_len,
    uint32_t vrs_kind,
    BYTE struct_type,
    BYTE struct_version
) {
    const BYTE *id = NULL;
    if (out == NULL || out_len < UDF_VRS_SECTOR_SIZE) {
        return UDF_ERR_PARAM;
    }
    udf_zero_bytes(out, UDF_VRS_SECTOR_SIZE);
    switch (vrs_kind) {
        case UDF_VRS_BEA01: id = (const BYTE *)"BEA01"; break;
        case UDF_VRS_NSR02: id = (const BYTE *)"NSR02"; break;
        case UDF_VRS_NSR03: id = (const BYTE *)"NSR03"; break;
        case UDF_VRS_TEA01: id = (const BYTE *)"TEA01"; break;
        case UDF_VRS_BOOT2: id = (const BYTE *)"BOOT2"; break;
        case UDF_VRS_CD001: id = (const BYTE *)"CD001"; break;
        default: return UDF_ERR_VRS;
    }
    out[0] = struct_type;
    udf_copy_bytes(out + 1u, id, 5u);
    out[6] = struct_version;
    return UDF_OK;
}

/*
 * Validates a contiguous sequence of 2048-byte VRS descriptors.
 * Returns the NSR kind (UDF_VRS_NSR02 or UDF_VRS_NSR03) on a valid
 * BEA01 ... NSR02/NSR03 ... TEA01 sequence, or a negative error code.
 */
WASM_EXPORT int32_t udf_vrs_validate_sequence(const BYTE *buf, uint32_t buf_len) {
    uint32_t count;
    uint32_t i;
    int32_t saw_bea = 0;
    int32_t saw_tea = 0;
    uint32_t nsr_kind = UDF_VRS_UNKNOWN;
    if (buf == NULL || buf_len < (UDF_VRS_SECTOR_SIZE * 3u)) {
        return UDF_ERR_PARAM;
    }
    count = buf_len / UDF_VRS_SECTOR_SIZE;
    for (i = 0u; i < count; i++) {
        uint32_t kind = udf_vrs_classify(buf + (i * UDF_VRS_SECTOR_SIZE), UDF_VRS_SECTOR_SIZE);
        if (kind == UDF_VRS_BEA01) {
            saw_bea = 1;
        } else if (kind == UDF_VRS_NSR02 || kind == UDF_VRS_NSR03) {
            if (saw_bea == 0) {
                return UDF_ERR_VRS;
            }
            nsr_kind = kind;
        } else if (kind == UDF_VRS_TEA01) {
            if (saw_bea != 0) {
                saw_tea = 1;
            }
            break;
        }
    }
    if (saw_bea == 0 || nsr_kind == UDF_VRS_UNKNOWN || saw_tea == 0) {
        return UDF_ERR_VRS;
    }
    return (int32_t)nsr_kind;
}

/* ---- Anchor Volume Descriptor Pointer (AVDP, tag 2, 512 bytes) ---- */

WASM_EXPORT int32_t udf_avdp_encode(
    BYTE *out,
    uint32_t out_len,
    uint32_t desc_version,
    uint32_t tag_serial,
    uint32_t tag_location,
    uint32_t main_vds_len,
    uint32_t main_vds_loc,
    uint32_t reserve_vds_len,
    uint32_t reserve_vds_loc
) {
    if (out == NULL || out_len < UDF_AVDP_SIZE) {
        return UDF_ERR_PARAM;
    }
    udf_zero_bytes(out, UDF_AVDP_SIZE);
    udf_extent_ad_encode(out + 16u, main_vds_len, main_vds_loc);
    udf_extent_ad_encode(out + 24u, reserve_vds_len, reserve_vds_loc);
    return udf_tag_encode(
        out,
        out_len,
        UDF_TAG_AVDP,
        desc_version,
        tag_serial,
        UDF_AVDP_SIZE - UDF_TAG_SIZE,
        tag_location
    );
}

/*
 * Verifies and decodes a 512-byte AVDP into out_fields[4]:
 *   [0] MainVolumeDescriptorSequenceExtent.len
 *   [1] MainVolumeDescriptorSequenceExtent.loc
 *   [2] ReserveVolumeDescriptorSequenceExtent.len
 *   [3] ReserveVolumeDescriptorSequenceExtent.loc
 */
WASM_EXPORT int32_t udf_avdp_decode(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t check_location,
    uint32_t expected_location,
    uint32_t *out_fields
) {
    int32_t rc;
    if (buf == NULL || out_fields == NULL || buf_len < UDF_AVDP_SIZE) {
        return UDF_ERR_PARAM;
    }
    rc = udf_tag_verify(buf, buf_len, UDF_TAG_AVDP, check_location, expected_location);
    if (rc != UDF_OK) {
        return rc;
    }
    udf_extent_ad_decode(buf + 16u, &out_fields[0], &out_fields[1]);
    udf_extent_ad_decode(buf + 24u, &out_fields[2], &out_fields[3]);
    return UDF_OK;
}

/* ---- ECMA-167 Timestamp (12 bytes) ---- */

static int32_t udf_is_leap_year(int32_t year) {
    if ((year % 4) != 0) {
        return 0;
    }
    if ((year % 100) != 0) {
        return 1;
    }
    return ((year % 400) == 0) ? 1 : 0;
}

static uint32_t udf_days_in_month(int32_t year, uint32_t month) {
    static const BYTE days[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (month == 2u && udf_is_leap_year(year)) {
        return 29u;
    }
    return (uint32_t)days[month - 1u];
}

static int32_t udf_tz_sign_extend_12(uint32_t raw12) {
    uint32_t v = raw12 & 0x0FFFu;
    if ((v & 0x0800u) != 0u) {
        return (int32_t)(v | 0xFFFFF000u);
    }
    return (int32_t)v;
}

WASM_EXPORT int32_t udf_timestamp_validate(const BYTE *ts) {
    uint16_t type_and_tz;
    uint32_t ts_type;
    int32_t tz_min;
    int32_t year;
    uint32_t month;
    uint32_t day;
    uint32_t hour;
    uint32_t minute;
    uint32_t second;
    uint32_t centisec;
    uint32_t husec;
    uint32_t usec;
    if (ts == NULL) {
        return UDF_ERR_PARAM;
    }
    type_and_tz = udf_read_u16_le(ts + 0u);
    ts_type = (uint32_t)((type_and_tz >> 12) & 0x0Fu);
    if (ts_type > UDF_TS_TYPE_AGREEMENT) {
        return UDF_ERR_TIMESTAMP;
    }
    tz_min = udf_tz_sign_extend_12((uint32_t)(type_and_tz & 0x0FFFu));
    if (tz_min != UDF_TS_TZ_UNSPECIFIED && (tz_min < UDF_TS_TZ_MIN || tz_min > UDF_TS_TZ_MAX)) {
        return UDF_ERR_TIMESTAMP;
    }
    year = (int32_t)(int16_t)udf_read_u16_le(ts + 2u);
    if (year < 1 || year > 9999) {
        return UDF_ERR_TIMESTAMP;
    }
    month = (uint32_t)ts[4u];
    day = (uint32_t)ts[5u];
    if (month < 1u || month > 12u || day < 1u || day > udf_days_in_month(year, month)) {
        return UDF_ERR_TIMESTAMP;
    }
    hour = (uint32_t)ts[6u];
    minute = (uint32_t)ts[7u];
    second = (uint32_t)ts[8u];
    centisec = (uint32_t)ts[9u];
    husec = (uint32_t)ts[10u];
    usec = (uint32_t)ts[11u];
    if (hour > 23u || minute > 59u || second > 59u) {
        return UDF_ERR_TIMESTAMP;
    }
    if (centisec > 99u || husec > 99u || usec > 99u) {
        return UDF_ERR_TIMESTAMP;
    }
    return UDF_OK;
}

WASM_EXPORT int32_t udf_timestamp_encode(
    BYTE *out,
    uint32_t ts_type,
    int32_t tz_offset_min,
    uint32_t year,
    BYTE month,
    BYTE day,
    BYTE hour,
    BYTE minute,
    BYTE second,
    BYTE centisec,
    BYTE husec,
    BYTE usec
) {
    uint16_t type_and_tz;
    if (out == NULL) {
        return UDF_ERR_PARAM;
    }
    type_and_tz = (uint16_t)(((ts_type & 0x0Fu) << 12) | ((uint32_t)tz_offset_min & 0x0FFFu));
    udf_write_u16_le(out + 0u, type_and_tz);
    udf_write_u16_le(out + 2u, (uint16_t)(year & 0xFFFFu));
    out[4u] = month;
    out[5u] = day;
    out[6u] = hour;
    out[7u] = minute;
    out[8u] = second;
    out[9u] = centisec;
    out[10u] = husec;
    out[11u] = usec;
    return udf_timestamp_validate(out);
}

/*
 * Decodes a 12-byte ECMA-167 timestamp into out_fields[11]:
 *   [0] Type (0=CUT, 1=local, 2=agreement)
 *   [1] TimeZone offset minutes (signed int32, -2047 = unspecified)
 *   [2] Year
 *   [3] Month
 *   [4] Day
 *   [5] Hour
 *   [6] Minute
 *   [7] Second
 *   [8] Centiseconds
 *   [9] HundredsOfMicroseconds
 *  [10] Microseconds
 */
WASM_EXPORT int32_t udf_timestamp_decode(const BYTE *ts, int32_t *out_fields) {
    uint16_t type_and_tz;
    int32_t rc;
    if (ts == NULL || out_fields == NULL) {
        return UDF_ERR_PARAM;
    }
    rc = udf_timestamp_validate(ts);
    if (rc != UDF_OK) {
        return rc;
    }
    type_and_tz = udf_read_u16_le(ts + 0u);
    out_fields[0] = (int32_t)((type_and_tz >> 12) & 0x0Fu);
    out_fields[1] = udf_tz_sign_extend_12((uint32_t)(type_and_tz & 0x0FFFu));
    out_fields[2] = (int32_t)(int16_t)udf_read_u16_le(ts + 2u);
    out_fields[3] = (int32_t)ts[4u];
    out_fields[4] = (int32_t)ts[5u];
    out_fields[5] = (int32_t)ts[6u];
    out_fields[6] = (int32_t)ts[7u];
    out_fields[7] = (int32_t)ts[8u];
    out_fields[8] = (int32_t)ts[9u];
    out_fields[9] = (int32_t)ts[10u];
    out_fields[10] = (int32_t)ts[11u];
    return UDF_OK;
}

/* ---- OSTA CS0 Compressed Unicode dstring codec ---- */

static int32_t udf_utf8_append(BYTE *out, uint32_t out_cap, uint32_t *pos, uint32_t cp) {
    uint32_t p = *pos;
    if (cp <= 0x7Fu) {
        if (p + 1u > out_cap) {
            return UDF_ERR_BOUNDS;
        }
        out[p++] = (BYTE)cp;
    } else if (cp <= 0x7FFu) {
        if (p + 2u > out_cap) {
            return UDF_ERR_BOUNDS;
        }
        out[p++] = (BYTE)(0xC0u | (cp >> 6));
        out[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else {
        if (p + 3u > out_cap) {
            return UDF_ERR_BOUNDS;
        }
        out[p++] = (BYTE)(0xE0u | (cp >> 12));
        out[p++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    }
    *pos = p;
    return UDF_OK;
}

/*
 * Decodes an ECMA-167 / OSTA UDF CS0 dstring field of field_len bytes into UTF-8.
 * Returns number of UTF-8 bytes written (excluding optional NUL), or negative error.
 */
WASM_EXPORT int32_t udf_dstring_decode_utf8(
    const BYTE *dstr,
    uint32_t field_len,
    BYTE *out_utf8,
    uint32_t out_cap
) {
    uint32_t used_len;
    BYTE comp_id;
    uint32_t pos = 0u;
    uint32_t i;
    int32_t rc;
    if (dstr == NULL || out_utf8 == NULL || field_len < 2u || out_cap == 0u) {
        return UDF_ERR_PARAM;
    }
    used_len = (uint32_t)dstr[field_len - 1u];
    if (used_len == 0u) {
        out_utf8[0] = 0u;
        return 0;
    }
    if (used_len >= field_len) {
        return UDF_ERR_DSTRING;
    }
    comp_id = dstr[0];
    if (comp_id == 8u) {
        for (i = 1u; i < used_len; i++) {
            rc = udf_utf8_append(out_utf8, out_cap - 1u, &pos, (uint32_t)dstr[i]);
            if (rc != UDF_OK) {
                return rc;
            }
        }
    } else if (comp_id == 16u) {
        if (((used_len - 1u) & 1u) != 0u) {
            return UDF_ERR_DSTRING;
        }
        for (i = 1u; i + 1u < used_len; i += 2u) {
            uint32_t cp = ((uint32_t)dstr[i] << 8) | (uint32_t)dstr[i + 1u];
            rc = udf_utf8_append(out_utf8, out_cap - 1u, &pos, cp);
            if (rc != UDF_OK) {
                return rc;
            }
        }
    } else {
        return UDF_ERR_DSTRING;
    }
    out_utf8[pos] = 0u;
    return (int32_t)pos;
}

/*
 * Encodes an 8-bit CS0 string into an ECMA-167 dstring buffer of field_len bytes.
 */
WASM_EXPORT int32_t udf_dstring_encode_cs0_8(
    const BYTE *src,
    uint32_t src_len,
    BYTE *out_dstr,
    uint32_t field_len
) {
    if (out_dstr == NULL || field_len < 2u || (src == NULL && src_len > 0u)) {
        return UDF_ERR_PARAM;
    }
    if (src_len > (field_len - 2u)) {
        return UDF_ERR_BOUNDS;
    }
    udf_zero_bytes(out_dstr, field_len);
    if (src_len == 0u) {
        return UDF_OK;
    }
    out_dstr[0] = 8u;
    udf_copy_bytes(out_dstr + 1u, src, src_len);
    out_dstr[field_len - 1u] = (BYTE)(src_len + 1u);
    return UDF_OK;
}

/* ---- Primary Volume Descriptor (PVD, tag 1, 512 bytes) ---- */

WASM_EXPORT int32_t udf_pvd_encode(
    BYTE *out,
    uint32_t out_len,
    uint32_t desc_version,
    uint32_t tag_serial,
    uint32_t tag_location,
    uint32_t vds_seq_num,
    uint32_t pvd_num,
    const BYTE *vol_id_ascii,
    uint32_t vol_id_len,
    uint32_t vol_seq_num,
    uint32_t max_vol_seq_num,
    uint32_t abstract_len,
    uint32_t abstract_loc,
    uint32_t copyright_len,
    uint32_t copyright_loc,
    const BYTE *timestamp12
) {
    int32_t rc;
    if (out == NULL || out_len < UDF_PVD_SIZE) {
        return UDF_ERR_PARAM;
    }
    udf_zero_bytes(out, UDF_PVD_SIZE);
    udf_write_u32_le(out + 16u, vds_seq_num);
    udf_write_u32_le(out + 20u, pvd_num);
    rc = udf_dstring_encode_cs0_8(
        vol_id_ascii,
        vol_id_len,
        out + UDF_PVD_VOL_ID_OFFSET,
        UDF_PVD_VOL_ID_LEN
    );
    if (rc != UDF_OK) {
        return rc;
    }
    udf_write_u16_le(out + 56u, (uint16_t)(vol_seq_num & 0xFFFFu));
    udf_write_u16_le(out + 58u, (uint16_t)(max_vol_seq_num & 0xFFFFu));
    udf_write_u16_le(out + 60u, 2u); /* InterchangeLevel = 2 */
    udf_write_u16_le(out + 62u, 3u); /* MaximumInterchangeLevel = 3 */
    udf_write_u32_le(out + 64u, 1u); /* CharacterSetList = CS0 */
    udf_write_u32_le(out + 68u, 1u); /* MaximumCharacterSetList = CS0 */
    udf_extent_ad_encode(out + UDF_PVD_ABSTRACT_OFFSET, abstract_len, abstract_loc);
    udf_extent_ad_encode(out + UDF_PVD_COPYRIGHT_OFFSET, copyright_len, copyright_loc);
    if (timestamp12 != NULL) {
        rc = udf_timestamp_validate(timestamp12);
        if (rc != UDF_OK) {
            return rc;
        }
        udf_copy_bytes(out + UDF_PVD_TIMESTAMP_OFFSET, timestamp12, UDF_TIMESTAMP_SIZE);
    }
    return udf_tag_encode(
        out,
        out_len,
        UDF_TAG_PVD,
        desc_version,
        tag_serial,
        UDF_PVD_SIZE - UDF_TAG_SIZE,
        tag_location
    );
}

/*
 * Verifies and decodes core fields of a 512-byte PVD into out_fields[10]:
 *   [0] VolumeDescriptorSequenceNumber
 *   [1] PrimaryVolumeDescriptorNumber
 *   [2] VolumeSequenceNumber
 *   [3] MaximumVolumeSequenceNumber
 *   [4] InterchangeLevel
 *   [5] MaximumInterchangeLevel
 *   [6] VolumeAbstract.len
 *   [7] VolumeAbstract.loc
 *   [8] VolumeCopyrightNotice.len
 *   [9] VolumeCopyrightNotice.loc
 */
WASM_EXPORT int32_t udf_pvd_decode_core(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t check_location,
    uint32_t expected_location,
    uint32_t *out_fields
) {
    int32_t rc;
    if (buf == NULL || out_fields == NULL || buf_len < UDF_PVD_SIZE) {
        return UDF_ERR_PARAM;
    }
    rc = udf_tag_verify(buf, buf_len, UDF_TAG_PVD, check_location, expected_location);
    if (rc != UDF_OK) {
        return rc;
    }
    out_fields[0] = udf_read_u32_le(buf + 16u);
    out_fields[1] = udf_read_u32_le(buf + 20u);
    out_fields[2] = (uint32_t)udf_read_u16_le(buf + 56u);
    out_fields[3] = (uint32_t)udf_read_u16_le(buf + 58u);
    out_fields[4] = (uint32_t)udf_read_u16_le(buf + 60u);
    out_fields[5] = (uint32_t)udf_read_u16_le(buf + 62u);
    udf_extent_ad_decode(buf + UDF_PVD_ABSTRACT_OFFSET, &out_fields[6], &out_fields[7]);
    udf_extent_ad_decode(buf + UDF_PVD_COPYRIGHT_OFFSET, &out_fields[8], &out_fields[9]);
    return UDF_OK;
}

WASM_EXPORT int32_t udf_pvd_get_volume_id_utf8(
    const BYTE *buf,
    uint32_t buf_len,
    BYTE *out_utf8,
    uint32_t out_cap
) {
    if (buf == NULL || out_utf8 == NULL || buf_len < UDF_PVD_SIZE) {
        return UDF_ERR_PARAM;
    }
    return udf_dstring_decode_utf8(
        buf + UDF_PVD_VOL_ID_OFFSET,
        UDF_PVD_VOL_ID_LEN,
        out_utf8,
        out_cap
    );
}
