/*
 * NT 5.1 uudf.dll (UDF / ISO-13346 Utility Library) standalone C -> WASM port.
 *
 * Sources referenced from NT 5.1 XPSP1:
 *   base/fs/utils/uudf/src/crc.cxx      (CalculateCrc, CalculateTagChecksum)
 *   base/fs/utils/uudf/src/readvol.cxx  (GetLengthOfDescriptor, VerifyDescriptorTag,
 *                                        VerifyDescriptor, CompareAnchorVolumeDescriptorPointers)
 *   base/fs/utils/uudf/src/readvrs.cxx  (VerifyVolRecVSD, VsdTable)
 *   base/fs/utils/uudf/src/unicode.cxx  (UncompressUnicode compression ID checks)
 *   base/fs/udfs/iso13346.h             (DESTAG, DESTAG_ID_*, DESTAG_VER_*, VSD_IDENT_*, ANCHOR_SECTOR)
 *
 * Freestanding constraints:
 *   - No libc, no memcpy/memset, no 64-bit multiplies (__multi3).
 *   - uint32_t exported ABI parameters and return values.
 *   - Static scratch buffers instead of large stack allocations.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

/* ISO 13346 / ECMA-167 constants from base/fs/udfs/iso13346.h */
#define DESTAG_SIZE                    16u
#define ANCHOR_SECTOR                  256u

#define DESTAG_ID_NOTSPEC              0u
#define DESTAG_ID_NSR_PVD              1u
#define DESTAG_ID_NSR_ANCHOR           2u
#define DESTAG_ID_NSR_VDP              3u
#define DESTAG_ID_NSR_IMPUSE           4u
#define DESTAG_ID_NSR_PART             5u
#define DESTAG_ID_NSR_LVOL             6u
#define DESTAG_ID_NSR_UASD             7u
#define DESTAG_ID_NSR_TERM             8u
#define DESTAG_ID_NSR_LVINTEG          9u

#define DESTAG_ID_MINIMUM_PART3        1u
#define DESTAG_ID_MAXIMUM_PART3        9u

#define DESTAG_ID_NSR_FSD              256u
#define DESTAG_ID_NSR_FID              257u
#define DESTAG_ID_NSR_ALLOC            258u
#define DESTAG_ID_NSR_ICBIND           259u
#define DESTAG_ID_NSR_ICBTRM           260u
#define DESTAG_ID_NSR_FILE             261u
#define DESTAG_ID_NSR_EA               262u
#define DESTAG_ID_NSR_UASE             263u
#define DESTAG_ID_NSR_SBP              264u
#define DESTAG_ID_NSR_PINTEG           265u
#define DESTAG_ID_NSR_EXT_FILE         266u

#define DESTAG_ID_MINIMUM_PART4        256u
#define DESTAG_ID_MAXIMUM_PART4_NSR03  266u

#define DESTAG_VER_NSR02               2u
#define DESTAG_VER_NSR03               3u

/* Descriptor verification error codes */
#define UUDF_OK                        0u
#define UUDF_ERR_SHORT_BUFFER          1u
#define UUDF_ERR_BAD_TAG_ID            2u
#define UUDF_ERR_CHECKSUM              3u
#define UUDF_ERR_LENGTH                4u
#define UUDF_ERR_CRC                   5u

/* Compact tag classifier return values */
#define UUDF_CLASS_INVALID             0u
#define UUDF_CLASS_PVD                 1u
#define UUDF_CLASS_AVDP                2u
#define UUDF_CLASS_VDP                 3u
#define UUDF_CLASS_IUVD                4u
#define UUDF_CLASS_PD                  5u
#define UUDF_CLASS_LVD                 6u
#define UUDF_CLASS_UASD                7u
#define UUDF_CLASS_TERM                8u
#define UUDF_CLASS_LVID                9u
#define UUDF_CLASS_FSD                 10u
#define UUDF_CLASS_FID                 11u
#define UUDF_CLASS_AED                 12u
#define UUDF_CLASS_ICBIND              13u
#define UUDF_CLASS_ICBTRM              14u
#define UUDF_CLASS_FE                  15u
#define UUDF_CLASS_EAH                 16u
#define UUDF_CLASS_UASE                17u
#define UUDF_CLASS_SBD                 18u
#define UUDF_CLASS_EFE                 19u

/* VSD_IDENT classification values from base/fs/utils/uudf/src/readvrs.cxx */
#define UUDF_VSD_BAD                   0u
#define UUDF_VSD_BEA01                 1u
#define UUDF_VSD_BOOT2                 2u
#define UUDF_VSD_CD001                 3u
#define UUDF_VSD_CDW02                 4u
#define UUDF_VSD_NSR02                 5u
#define UUDF_VSD_NSR03                 6u
#define UUDF_VSD_TEA01                 7u

/* Static CRC-ITU-T table (X^16 + X^12 + X^5 + 1) from base/fs/utils/uudf/src/crc.cxx */
static const uint16_t g_crc_table[256] = {
    0x0000, 0x1021, 0x2042, 0x3063, 0x4084, 0x50A5, 0x60C6, 0x70E7,
    0x8108, 0x9129, 0xA14A, 0xB16B, 0xC18C, 0xD1AD, 0xE1CE, 0xF1EF,
    0x1231, 0x0210, 0x3273, 0x2252, 0x52B5, 0x4294, 0x72F7, 0x62D6,
    0x9339, 0x8318, 0xB37B, 0xA35A, 0xD3BD, 0xC39C, 0xF3FF, 0xE3DE,
    0x2462, 0x3443, 0x0420, 0x1401, 0x64E6, 0x74C7, 0x44A4, 0x5485,
    0xA56A, 0xB54B, 0x8528, 0x9509, 0xE5EE, 0xF5CF, 0xC5AC, 0xD58D,
    0x3653, 0x2672, 0x1611, 0x0630, 0x76D7, 0x66F6, 0x5695, 0x46B4,
    0xB75B, 0xA77A, 0x9719, 0x8738, 0xF7DF, 0xE7FE, 0xD79D, 0xC7BC,
    0x48C4, 0x58E5, 0x6886, 0x78A7, 0x0840, 0x1861, 0x2802, 0x3823,
    0xC9CC, 0xD9ED, 0xE98E, 0xF9AF, 0x8948, 0x9969, 0xA90A, 0xB92B,
    0x5AF5, 0x4AD4, 0x7AB7, 0x6A96, 0x1A71, 0x0A50, 0x3A33, 0x2A12,
    0xDBFD, 0xCBDC, 0xFBBF, 0xEB9E, 0x9B79, 0x8B58, 0xBB3B, 0xAB1A,
    0x6CA6, 0x7C87, 0x4CE4, 0x5CC5, 0x2C22, 0x3C03, 0x0C60, 0x1C41,
    0xEDAE, 0xFD8F, 0xCDEC, 0xDDCD, 0xAD2A, 0xBD0B, 0x8D68, 0x9D49,
    0x7E97, 0x6EB6, 0x5ED5, 0x4EF4, 0x3E13, 0x2E32, 0x1E51, 0x0E70,
    0xFF9F, 0xEFBE, 0xDFDD, 0xCFFC, 0xBF1B, 0xAF3A, 0x9F59, 0x8F78,
    0x9188, 0x81A9, 0xB1CA, 0xA1EB, 0xD10C, 0xC12D, 0xF14E, 0xE16F,
    0x1080, 0x00A1, 0x30C2, 0x20E3, 0x5004, 0x4025, 0x7046, 0x6067,
    0x83B9, 0x9398, 0xA3FB, 0xB3DA, 0xC33D, 0xD31C, 0xE37F, 0xF35E,
    0x02B1, 0x1290, 0x22F3, 0x32D2, 0x4235, 0x5214, 0x6277, 0x7256,
    0xB5EA, 0xA5CB, 0x95A8, 0x8589, 0xF56E, 0xE54F, 0xD52C, 0xC50D,
    0x34E2, 0x24C3, 0x14A0, 0x0481, 0x7466, 0x6447, 0x5424, 0x4405,
    0xA7DB, 0xB7FA, 0x8799, 0x97B8, 0xE75F, 0xF77E, 0xC71D, 0xD73C,
    0x26D3, 0x36F2, 0x0691, 0x16B0, 0x6657, 0x7676, 0x4615, 0x5634,
    0xD94C, 0xC96D, 0xF90E, 0xE92F, 0x99C8, 0x89E9, 0xB98A, 0xA9AB,
    0x5844, 0x4865, 0x7806, 0x6827, 0x18C0, 0x08E1, 0x3882, 0x28A3,
    0xCB7D, 0xDB5C, 0xEB3F, 0xFB1E, 0x8BF9, 0x9BD8, 0xABBB, 0xBB9A,
    0x4A75, 0x5A54, 0x6A37, 0x7A16, 0x0AF1, 0x1AD0, 0x2AB3, 0x3A92,
    0xFD2E, 0xED0F, 0xDD6C, 0xCD4D, 0xBDAA, 0xAD8B, 0x9DE8, 0x8DC9,
    0x7C26, 0x6C07, 0x5C64, 0x4C45, 0x3CA2, 0x2C83, 0x1CE0, 0x0CC1,
    0xEF1F, 0xFF3E, 0xCF5D, 0xDF7C, 0xAF9B, 0xBFBA, 0x8FD9, 0x9FF8,
    0x6E17, 0x7E36, 0x4E55, 0x5E74, 0x2E93, 0x3EB2, 0x0ED1, 0x1EF0
};

#define WASM_EXPORT __attribute__((visibility("default")))

/* Static scratch buffer for callers operating inside WASM linear memory. */
#define UUDF_SCRATCH_SIZE 2048u
static uint8_t g_scratch[UUDF_SCRATCH_SIZE];

/* Cumulative scan statistics. */
static uint32_t g_stat_valid = 0u;
static uint32_t g_stat_errors = 0u;
static uint32_t g_stat_part3 = 0u;
static uint32_t g_stat_part4 = 0u;
static uint32_t g_stat_crc_bytes = 0u;
static uint32_t g_stat_last_error = UUDF_OK;

static uint32_t read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t match5(const uint8_t *p, const char *s) {
    uint32_t i;
    for (i = 0u; i < 5u; i++) {
        if (p[i] != (uint8_t)s[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t round_up_div(uint32_t val, uint32_t align) {
    uint32_t q;
    if (align == 0u) {
        return 0u;
    }
    q = val / align;
    if ((val % align) != 0u) {
        q += 1u;
    }
    return q;
}

WASM_EXPORT uint32_t uudf_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t uudf_get_scratch_size(void) {
    return UUDF_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t uudf_anchor_sector(void) {
    return ANCHOR_SECTOR;
}

/* Exact port of CalculateCrc in base/fs/utils/uudf/src/crc.cxx. */
WASM_EXPORT uint32_t uudf_crc_itu_t(uint32_t ptr, uint32_t size) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint32_t crc = 0u;
    uint32_t i;
    for (i = 0u; i < size; i++) {
        crc = (uint32_t)(g_crc_table[((crc >> 8) ^ p[i]) & 0xFFu] ^ ((crc << 8) & 0xFFFFu));
    }
    return crc & 0xFFFFu;
}

/* Exact port of CalculateTagChecksum in base/fs/utils/uudf/src/crc.cxx. */
WASM_EXPORT uint32_t uudf_tag_checksum(uint32_t ptr) {
    const uint8_t *b = (const uint8_t *)(uintptr_t)ptr;
    uint32_t sum = 0u;
    uint32_t i;
    for (i = 0u; i <= 3u; i++) {
        sum = (sum + b[i]) & 0xFFu;
    }
    for (i = 5u; i <= 15u; i++) {
        sum = (sum + b[i]) & 0xFFu;
    }
    return sum;
}

WASM_EXPORT uint32_t uudf_tag_checksum_write(uint32_t ptr) {
    uint8_t *b = (uint8_t *)(uintptr_t)ptr;
    uint32_t sum = uudf_tag_checksum(ptr);
    b[4] = (uint8_t)sum;
    return sum;
}

/* Exact validity check from VerifyDescriptorTag in base/fs/utils/uudf/src/readvol.cxx. */
WASM_EXPORT uint32_t uudf_is_valid_tag_id(uint32_t tag_id) {
    if (tag_id < DESTAG_ID_MINIMUM_PART3 ||
        (tag_id > DESTAG_ID_MAXIMUM_PART3 && tag_id < DESTAG_ID_MINIMUM_PART4) ||
        tag_id > DESTAG_ID_MAXIMUM_PART4_NSR03 ||
        tag_id == DESTAG_ID_NSR_PINTEG) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t uudf_classify_tag(uint32_t tag_id) {
    switch (tag_id) {
        case DESTAG_ID_NSR_PVD:      return UUDF_CLASS_PVD;
        case DESTAG_ID_NSR_ANCHOR:   return UUDF_CLASS_AVDP;
        case DESTAG_ID_NSR_VDP:      return UUDF_CLASS_VDP;
        case DESTAG_ID_NSR_IMPUSE:   return UUDF_CLASS_IUVD;
        case DESTAG_ID_NSR_PART:     return UUDF_CLASS_PD;
        case DESTAG_ID_NSR_LVOL:     return UUDF_CLASS_LVD;
        case DESTAG_ID_NSR_UASD:     return UUDF_CLASS_UASD;
        case DESTAG_ID_NSR_TERM:     return UUDF_CLASS_TERM;
        case DESTAG_ID_NSR_LVINTEG:  return UUDF_CLASS_LVID;
        case DESTAG_ID_NSR_FSD:      return UUDF_CLASS_FSD;
        case DESTAG_ID_NSR_FID:      return UUDF_CLASS_FID;
        case DESTAG_ID_NSR_ALLOC:    return UUDF_CLASS_AED;
        case DESTAG_ID_NSR_ICBIND:   return UUDF_CLASS_ICBIND;
        case DESTAG_ID_NSR_ICBTRM:   return UUDF_CLASS_ICBTRM;
        case DESTAG_ID_NSR_FILE:     return UUDF_CLASS_FE;
        case DESTAG_ID_NSR_EA:       return UUDF_CLASS_EAH;
        case DESTAG_ID_NSR_UASE:     return UUDF_CLASS_UASE;
        case DESTAG_ID_NSR_SBP:      return UUDF_CLASS_SBD;
        case DESTAG_ID_NSR_EXT_FILE: return UUDF_CLASS_EFE;
        default:                     return UUDF_CLASS_INVALID;
    }
}

/*
 * Exact port of GetLengthOfDescriptor in base/fs/utils/uudf/src/readvol.cxx.
 * Struct sizes and offsets match the NT 5.1 ASSERT values in readvol.cxx.
 * Returns 0 on unknown tag or buffer too short to read length fields.
 */
WASM_EXPORT uint32_t uudf_descriptor_min_length(uint32_t ptr, uint32_t buf_len) {
    const uint8_t *d = (const uint8_t *)(uintptr_t)ptr;
    uint32_t tag_id;

    if (buf_len < DESTAG_SIZE) {
        return 0u;
    }
    tag_id = read_le16(d);

    switch (tag_id) {
        case DESTAG_ID_NSR_PVD:
        case DESTAG_ID_NSR_ANCHOR:
        case DESTAG_ID_NSR_VDP:
        case DESTAG_ID_NSR_IMPUSE:
        case DESTAG_ID_NSR_PART:
        case DESTAG_ID_NSR_TERM:
        case DESTAG_ID_NSR_FSD:
            return 512u;

        case DESTAG_ID_NSR_LVOL:
            /* offsetof(NSR_LVOL, MapTable) == 440, MapTableLength at 416 (ULONG) */
            if (buf_len < 420u) {
                return 0u;
            }
            return 440u + read_le32(d + 416u);

        case DESTAG_ID_NSR_UASD:
            /* offsetof(NSR_UASD, Extents) == 24, ExtentCount at 20 (ULONG) */
            if (buf_len < 24u) {
                return 0u;
            }
            return 24u + (read_le32(d + 20u) * 8u);

        case DESTAG_ID_NSR_LVINTEG:
            /* NSR_INTEG fixed header through ImpUseLen at offset 76 + PartCount at 72 */
            if (buf_len < 80u) {
                return 0u;
            }
            return 80u + (read_le32(d + 72u) * 8u) + read_le32(d + 76u);

        case DESTAG_ID_NSR_FID: {
            /* sizeof(NSR_FID) == 38: FileIDLen at byte 19, ImpUseLen at byte 36 (USHORT) */
            uint32_t raw;
            if (buf_len < 38u) {
                return 0u;
            }
            raw = 38u + (uint32_t)d[19] + read_le16(d + 36u);
            return 4u * round_up_div(raw, 4u);
        }

        case DESTAG_ID_NSR_ALLOC:
            /* sizeof(NSR_ALLOC) == 24, AllocLen at offset 20 (ULONG) */
            if (buf_len < 24u) {
                return 0u;
            }
            return 24u + read_le32(d + 20u);

        case DESTAG_ID_NSR_ICBIND:
            return 52u;

        case DESTAG_ID_NSR_ICBTRM:
            return 36u;

        case DESTAG_ID_NSR_FILE:
            /* sizeof(ICBFILE) == 176, EALength at 168, AllocLength at 172 */
            if (buf_len < 176u) {
                return 0u;
            }
            return 176u + read_le32(d + 168u) + read_le32(d + 172u);

        case DESTAG_ID_NSR_EXT_FILE:
            /* FeEasFieldOffset(efe) == 216, EALength at 208, AllocLength at 212 */
            if (buf_len < 216u) {
                return 0u;
            }
            return 216u + read_le32(d + 208u) + read_le32(d + 212u);

        case DESTAG_ID_NSR_EA:
            return 24u;

        case DESTAG_ID_NSR_UASE:
            /* sizeof(ICBUASE) == 40, AllocLen at 36 */
            if (buf_len < 40u) {
                return 0u;
            }
            return 40u + read_le32(d + 36u);

        case DESTAG_ID_NSR_SBP:
            /* offsetof(NSR_SBD, Bits) == 24, ByteCount at 20 */
            if (buf_len < 24u) {
                return 0u;
            }
            return 24u + read_le32(d + 20u);

        default:
            return 0u;
    }
}

/* Exact port of VerifyDescriptorTag in base/fs/utils/uudf/src/readvol.cxx. */
WASM_EXPORT uint32_t uudf_verify_descriptor_tag(uint32_t ptr, uint32_t buf_len, uint32_t expected_tag_id) {
    const uint8_t *d = (const uint8_t *)(uintptr_t)ptr;
    uint32_t tag_id;
    uint32_t sum;

    if (buf_len < DESTAG_SIZE) {
        return UUDF_ERR_SHORT_BUFFER;
    }

    tag_id = read_le16(d);
    if (expected_tag_id == DESTAG_ID_NOTSPEC) {
        if (!uudf_is_valid_tag_id(tag_id)) {
            return UUDF_ERR_BAD_TAG_ID;
        }
    } else if (tag_id != expected_tag_id) {
        return UUDF_ERR_BAD_TAG_ID;
    }

    sum = uudf_tag_checksum(ptr);
    if (d[4] != (uint8_t)sum) {
        return UUDF_ERR_CHECKSUM;
    }

    return UUDF_OK;
}

/* Exact port of VerifyDescriptor in base/fs/utils/uudf/src/readvol.cxx. */
WASM_EXPORT uint32_t uudf_verify_descriptor(uint32_t ptr, uint32_t buf_len, uint32_t expected_tag_id) {
    const uint8_t *d = (const uint8_t *)(uintptr_t)ptr;
    uint32_t err;
    uint32_t min_len;
    uint32_t crc_len;
    uint32_t stored_crc;
    uint32_t calc_crc;

    err = uudf_verify_descriptor_tag(ptr, buf_len, expected_tag_id);
    if (err != UUDF_OK) {
        return err;
    }

    min_len = uudf_descriptor_min_length(ptr, buf_len);
    if (min_len == 0u || buf_len < min_len) {
        return UUDF_ERR_LENGTH;
    }

    stored_crc = read_le16(d + 8u);
    crc_len = read_le16(d + 10u);
    if (crc_len > buf_len - DESTAG_SIZE) {
        return UUDF_ERR_LENGTH;
    }

    calc_crc = uudf_crc_itu_t(ptr + DESTAG_SIZE, crc_len);
    if (calc_crc != stored_crc) {
        return UUDF_ERR_CRC;
    }

    return UUDF_OK;
}

/* Build a valid 16-byte ECMA-167 DESTAG header over payload bytes at ptr + 16. */
WASM_EXPORT uint32_t uudf_init_descriptor_tag(
    uint32_t ptr,
    uint32_t tag_id,
    uint32_t version,
    uint32_t serial,
    uint32_t lbn,
    uint32_t crc_len
) {
    uint8_t *d = (uint8_t *)(uintptr_t)ptr;
    uint32_t crc = uudf_crc_itu_t(ptr + DESTAG_SIZE, crc_len);

    write_le16(d + 0u, tag_id);
    write_le16(d + 2u, version);
    d[4] = 0u;
    d[5] = 0u;
    write_le16(d + 6u, serial);
    write_le16(d + 8u, crc);
    write_le16(d + 10u, crc_len);
    write_le32(d + 12u, lbn);

    return uudf_tag_checksum_write(ptr);
}

/* Exact VSD table classification from base/fs/utils/uudf/src/readvrs.cxx. */
WASM_EXPORT uint32_t uudf_classify_vsd(uint32_t ptr) {
    const uint8_t *vsd = (const uint8_t *)(uintptr_t)ptr;
    const uint8_t *ident = vsd + 1u;

    if (match5(ident, "BEA01")) return UUDF_VSD_BEA01;
    if (match5(ident, "BOOT2")) return UUDF_VSD_BOOT2;
    if (match5(ident, "CD001")) return UUDF_VSD_CD001;
    if (match5(ident, "CDW02")) return UUDF_VSD_CDW02;
    if (match5(ident, "NSR02")) return UUDF_VSD_NSR02;
    if (match5(ident, "NSR03")) return UUDF_VSD_NSR03;
    if (match5(ident, "TEA01")) return UUDF_VSD_TEA01;
    return UUDF_VSD_BAD;
}

/*
 * Validate an EXTENTAD (Len in bytes, Lsn in logical sectors) against volume geometry.
 * Returns: 0 = invalid, 1 = valid non-empty extent, 2 = valid empty extent.
 */
WASM_EXPORT uint32_t uudf_validate_extent(
    uint32_t len_bytes,
    uint32_t lsn,
    uint32_t sector_size,
    uint32_t total_sectors
) {
    uint32_t blocks;
    if (sector_size == 0u) {
        return 0u;
    }
    if (len_bytes == 0u) {
        return (lsn == 0u) ? 2u : 0u;
    }
    blocks = round_up_div(len_bytes, sector_size);
    if (blocks == 0u || lsn >= total_sectors) {
        return 0u;
    }
    if (blocks > total_sectors - lsn) {
        return 0u;
    }
    return 1u;
}

/*
 * Mirror CompareAnchorVolumeDescriptorPointers in base/fs/utils/uudf/src/readvol.cxx.
 * Compares Main (offset 16, 8 bytes) and Reserve (offset 24, 8 bytes) EXTENTAD fields.
 */
WASM_EXPORT uint32_t uudf_compare_avdp_extents(uint32_t ptr1, uint32_t ptr2) {
    const uint8_t *a = (const uint8_t *)(uintptr_t)ptr1;
    const uint8_t *b = (const uint8_t *)(uintptr_t)ptr2;
    uint32_t i;
    for (i = 16u; i < 32u; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Inspect OSTA CS0 compressed unicode length from base/fs/utils/uudf/src/unicode.cxx.
 * Returns decoded character count, or 0xFFFFFFFF if compression ID or length is invalid.
 */
WASM_EXPORT uint32_t uudf_dstring_uncompress_len(uint32_t ptr, uint32_t dstring_size) {
    const uint8_t *d = (const uint8_t *)(uintptr_t)ptr;
    uint32_t byte_len;
    uint32_t cid;

    if (dstring_size == 0u) {
        return 0xFFFFFFFFu;
    }
    byte_len = (uint32_t)d[dstring_size - 1u];
    if (byte_len == 0u) {
        return 0u;
    }
    if (byte_len > dstring_size - 1u) {
        return 0xFFFFFFFFu;
    }
    cid = (uint32_t)d[0];
    if (cid == 8u) {
        return byte_len - 1u;
    }
    if (cid == 16u) {
        if ((byte_len & 1u) != 1u) {
            return 0xFFFFFFFFu;
        }
        return (byte_len - 1u) >> 1;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT void uudf_stats_reset(void) {
    g_stat_valid = 0u;
    g_stat_errors = 0u;
    g_stat_part3 = 0u;
    g_stat_part4 = 0u;
    g_stat_crc_bytes = 0u;
    g_stat_last_error = UUDF_OK;
}

WASM_EXPORT uint32_t uudf_stats_record_descriptor(uint32_t ptr, uint32_t buf_len) {
    const uint8_t *d = (const uint8_t *)(uintptr_t)ptr;
    uint32_t err = uudf_verify_descriptor(ptr, buf_len, DESTAG_ID_NOTSPEC);
    g_stat_last_error = err;
    if (err != UUDF_OK) {
        g_stat_errors += 1u;
        return err;
    }
    g_stat_valid += 1u;
    if (read_le16(d) <= DESTAG_ID_MAXIMUM_PART3) {
        g_stat_part3 += 1u;
    } else {
        g_stat_part4 += 1u;
    }
    g_stat_crc_bytes += read_le16(d + 10u);
    return UUDF_OK;
}

WASM_EXPORT uint32_t uudf_stats_get_valid_count(void) { return g_stat_valid; }
WASM_EXPORT uint32_t uudf_stats_get_error_count(void) { return g_stat_errors; }
WASM_EXPORT uint32_t uudf_stats_get_part3_count(void) { return g_stat_part3; }
WASM_EXPORT uint32_t uudf_stats_get_part4_count(void) { return g_stat_part4; }
WASM_EXPORT uint32_t uudf_stats_get_total_crc_bytes(void) { return g_stat_crc_bytes; }
WASM_EXPORT uint32_t uudf_stats_get_last_error(void) { return g_stat_last_error; }
